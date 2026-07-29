// Harness for the Avro binary and JSON encodings.
//
// The binary half has **published vectors**, which is why it is asserted hard.
// The Avro specification's own worked example is a record of a long and a
// string, `{"a": 27, "b": "foo"}`, encoding to `36 06 66 6f 6f`, and the
// specification also tabulates the first few zig-zag values (0 as 00, -1 as 01,
// 1 as 02, -64 as 7f, 64 as 80 01). Those are written out below before anything
// else, because a variable-length integer is the one piece of this that every
// other value depends on.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. the specification's zig-zag table    the sign is the low bit, so an
//                                            implementation that shifts without
//                                            it is right for even numbers only
//   2. the specification's record example    the whole binary layout in five bytes
//   3. little-endian floats                  Avro is little-endian and most
//                                            network formats are not
//   4. 64-bit longs                          decoded exactly past 2^53 rather
//                                            than rounded silently
//   5. leftover bytes                        the primary wrong-schema signal,
//                                            since a wrong schema decodes
//                                            rather than failing
//   6. refusals                              an implausible count is refused
//                                            rather than attempted, because
//                                            attempting it hangs the tab
//   7. union wrapping                        the Avro JSON form uses fullnames,
//                                            which is why the console producer
//                                            rejects hand-written lines
//   8. round trips                           encode then decode over generated
//                                            values, including every edge of
//                                            the integer ranges
//
// Run:
//   npx esbuild src/lib/tools/__check-avro-binary.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/avro-binary.mjs" \
//     && node "$TEMP/avro-binary.mjs"

import { parseAvroSchema, type AvroParse } from "./avro-schema";
import {
  ambiguousUnions,
  decodeDatum,
  encodeDatum,
  fromAvroJson,
  fromPlainJson,
  toAvroJson,
  toHex,
  toPlainJson,
  unionBranchFor,
  type AvroValue,
} from "./avro-binary";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

const schemaOf = (src: string): AvroParse => {
  const result = parseAvroSchema(src);
  if (!result.ok) throw new Error(`the harness's own schema did not parse: ${result.error.message}`);
  return result;
};

const encodeHex = (value: AvroValue, parse: AvroParse): string => {
  const result = encodeDatum(value, parse.schema, parse.registry);
  return result.ok ? toHex(result.bytes) : `ERROR: ${result.error}`;
};

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.trim().split(/\s+/).filter(Boolean).map((b) => parseInt(b, 16)));

// ---------------------------------------------------------------------------
// 1. Variable-length zig-zag integers, from the specification's table
// ---------------------------------------------------------------------------

const intSchema = schemaOf('"int"');
const longSchema = schemaOf('"long"');

const ZIGZAG: Array<[number, string]> = [
  [0, "00"],
  [-1, "01"],
  [1, "02"],
  [-2, "03"],
  [2, "04"],
  [-64, "7f"],
  [64, "80 01"],
];
for (const [value, hex] of ZIGZAG) {
  same(`int ${value} encodes to ${hex}`, encodeHex(value, intSchema), hex);
  const decoded = decodeDatum(fromHex(hex), intSchema.schema, intSchema.registry);
  same(`${hex} decodes to int ${value}`, decoded.ok ? decoded.value : "(failed)", value);
}

// Both boundaries of the 32-bit range, because a range check written with the
// wrong comparison is right on one of them and wrong on the other.
same("int 2147483647 round trips", roundTripInt(2147483647), 2147483647);
same("int -2147483648 round trips", roundTripInt(-2147483648), -2147483648);
function roundTripInt(value: number): unknown {
  const encoded = encodeDatum(value, intSchema.schema, intSchema.registry);
  if (!encoded.ok) return `encode failed: ${encoded.error}`;
  const decoded = decodeDatum(encoded.bytes, intSchema.schema, intSchema.registry);
  return decoded.ok ? decoded.value : `decode failed: ${decoded.error}`;
}
check("an int past the 32-bit range is refused on encode", !encodeDatum(2147483648, intSchema.schema, intSchema.registry).ok);

// ---------------------------------------------------------------------------
// 2. The specification's worked example
// ---------------------------------------------------------------------------

const spec = schemaOf(
  '{"type":"record","name":"test","fields":[{"name":"a","type":"long"},{"name":"b","type":"string"}]}',
);
same(
  "the specification's example encodes to 36 06 66 6f 6f",
  encodeHex({ a: 27, b: "foo" }, spec),
  "36 06 66 6f 6f",
);
const specDecoded = decodeDatum(fromHex("36 06 66 6f 6f"), spec.schema, spec.registry);
check("and decodes back", specDecoded.ok);
if (specDecoded.ok) {
  const record = specDecoded.value as Record<string, AvroValue>;
  same("a is 27", record.a, 27);
  same("b is foo", record.b, "foo");
  same("and the schema consumed the whole buffer", specDecoded.bytesRead, 5);
  // The trace is what the decoder page draws its breakdown from, so it has to
  // carry a real offset per field rather than a running total of nothing.
  same("the trace has one entry per field", specDecoded.trace.length, 2);
  same("the string starts at byte 1", specDecoded.trace[1].start, 1);
  same("and takes four bytes", specDecoded.trace[1].length, 4);
}

// ---------------------------------------------------------------------------
// 3. Floats, doubles and booleans
// ---------------------------------------------------------------------------

const floatSchema = schemaOf('"float"');
const doubleSchema = schemaOf('"double"');
const boolSchema = schemaOf('"boolean"');

// IEEE 754 single precision 1.0 is 0x3f800000, little-endian on the wire.
same("float 1.0 is little-endian", encodeHex(1, floatSchema), "00 00 80 3f");
same("double 1.0 is little-endian", encodeHex(1, doubleSchema), "00 00 00 00 00 00 f0 3f");
same("false is one zero byte", encodeHex(false, boolSchema), "00");
same("true is one 01 byte", encodeHex(true, boolSchema), "01");

const badBool = decodeDatum(fromHex("02"), boolSchema.schema, boolSchema.registry);
check("a boolean byte above 1 is refused rather than coerced", !badBool.ok);

// ---------------------------------------------------------------------------
// 4. 64-bit longs
// ---------------------------------------------------------------------------

const big = 4611686018427387904n; // 2^62, well past what a double holds exactly
const encodedBig = encodeDatum(big, longSchema.schema, longSchema.registry);
check("a 2^62 long encodes", encodedBig.ok);
if (encodedBig.ok) {
  const decoded = decodeDatum(encodedBig.bytes, longSchema.schema, longSchema.registry);
  same("and decodes back exactly, as a bigint", decoded.ok ? String(decoded.value) : "(failed)", "4611686018427387904");
  check("as a bigint rather than a rounded number", decoded.ok && typeof decoded.value === "bigint");
}
const smallLong = decodeDatum(fromHex("36"), longSchema.schema, longSchema.registry);
check("a long that fits stays a number", smallLong.ok && typeof smallLong.value === "number");

// Both ends of the signed 64-bit range, and one past each. A BigInt has no
// width, so this is the only place the range can be enforced, and without it an
// out-of-range value zig-zags past 2^64 and the varint loop emits more than ten
// bytes: a payload no Avro reader will accept, produced without complaint.
check("the largest long encodes", encodeDatum(9223372036854775807n, longSchema.schema, longSchema.registry).ok);
check("the smallest long encodes", encodeDatum(-9223372036854775808n, longSchema.schema, longSchema.registry).ok);
check("one past the top is refused", !encodeDatum(9223372036854775808n, longSchema.schema, longSchema.registry).ok);
check("one past the bottom is refused", !encodeDatum(-9223372036854775809n, longSchema.schema, longSchema.registry).ok);

const extreme = encodeDatum(-9223372036854775808n, longSchema.schema, longSchema.registry);
if (extreme.ok) {
  same("and the smallest long is ten bytes, which is the most a varint may be", extreme.bytes.length, 10);
  const back = decodeDatum(extreme.bytes, longSchema.schema, longSchema.registry);
  same("round tripping exactly", back.ok ? String(back.value) : "(failed)", "-9223372036854775808");
}

// ---------------------------------------------------------------------------
// 5. Arrays, maps, enums, fixed and unions
// ---------------------------------------------------------------------------

const collections = schemaOf(`{
  "type":"record","name":"c.C","fields":[
    {"name":"ids","type":{"type":"array","items":"int"}},
    {"name":"labels","type":{"type":"map","values":"string"}},
    {"name":"state","type":{"type":"enum","name":"c.State","symbols":["NEW","DONE"]}},
    {"name":"key","type":{"type":"fixed","name":"c.K","size":2}},
    {"name":"note","type":["null","string"]}
  ]}`);

const collectionValue: AvroValue = {
  ids: [1, 2],
  labels: { a: "b" },
  state: "DONE",
  key: Uint8Array.from([0xde, 0xad]),
  note: "hi",
};
const collEncoded = encodeDatum(collectionValue, collections.schema, collections.registry);
check("a record of collections encodes", collEncoded.ok);
if (collEncoded.ok) {
  // Written out by hand from the specification: array block count 2 (04), items
  // 1 and 2 (02 04), end block (00); map count 1 (02), key "a" (02 61), value
  // "b" (02 62), end (00); enum index 1 (02); fixed two raw bytes; union branch
  // 1 (02) then the string.
  same(
    "and the layout is the specification's",
    toHex(collEncoded.bytes),
    "04 02 04 00 02 02 61 02 62 00 02 de ad 02 04 68 69",
  );
  const decoded = decodeDatum(collEncoded.bytes, collections.schema, collections.registry);
  check("and decodes", decoded.ok);
  if (decoded.ok) {
    const record = decoded.value as Record<string, AvroValue>;
    same("the array survives", JSON.stringify(record.ids), "[1,2]");
    same("the enum decodes to its symbol", record.state, "DONE");
    same("the fixed decodes to its bytes", toHex(record.key as Uint8Array), "de ad");
    same("the union takes its branch", record.note, "hi");
    same("and the whole buffer was consumed", decoded.bytesRead, collEncoded.bytes.length);
  }
}

// An empty array is one zero byte, not an empty block followed by one.
const arrayOnly = schemaOf('{"type":"array","items":"int"}');
same("an empty array is a single zero", encodeHex([], arrayOnly), "00");

// A negative block count carries a byte size that a reader may skip. Written
// out by hand: -1 zig-zags to 01, the block size is 1 byte (02), the item is 1
// (02), then the terminating 00.
const negativeBlock = decodeDatum(fromHex("01 02 02 00"), arrayOnly.schema, arrayOnly.registry);
check("a negative block count is read as a count plus a byte size", negativeBlock.ok);
same("and yields the item", negativeBlock.ok ? JSON.stringify(negativeBlock.value) : "(failed)", "[1]");

// That vector could not tell a correct reader from one that ignores the
// negative count entirely, and mutation testing said so. With one-byte items
// the block size and the item count are the same number, so a reader that skips
// the size read simply picks the size up as the next block's count and lands on
// the same answer. Strings make the two differ: two items, five bytes.
// -2 zig-zags to 03, the size 5 to 0a, then "a" (02 61) and "bb" (04 62 62).
const stringArray = schemaOf('{"type":"array","items":"string"}');
const negativeStringBlock = decodeDatum(fromHex("03 0a 02 61 04 62 62 00"), stringArray.schema, stringArray.registry);
check("a negative block whose size differs from its count is read correctly", negativeStringBlock.ok);
same(
  "and yields both items",
  negativeStringBlock.ok ? JSON.stringify(negativeStringBlock.value) : "(failed)",
  '["a","bb"]',
);
same("consuming the whole buffer", negativeStringBlock.ok ? negativeStringBlock.bytesRead : -1, 8);

// ---------------------------------------------------------------------------
// 6. The wrong-schema signals, which are the product
// ---------------------------------------------------------------------------

// Two ints where the data holds one. The second read finds nothing.
const twoInts = schemaOf('{"type":"record","name":"t.T","fields":[{"name":"a","type":"int"},{"name":"b","type":"int"}]}');
const oneInt = schemaOf('{"type":"record","name":"t.T","fields":[{"name":"a","type":"int"}]}');

const short = decodeDatum(fromHex("02"), twoInts.schema, twoInts.registry);
check("a schema needing more bytes than exist fails", !short.ok);

// The dangerous direction: a schema that reads *less* than the buffer holds
// succeeds and returns a wrong answer, so the leftover count is the only signal.
const over = decodeDatum(fromHex("02 04"), oneInt.schema, oneInt.registry);
check("a schema reading less than the buffer holds still succeeds", over.ok);
same("and leaves the remainder visible", over.ok ? over.bytesRead : -1, 1);

const stringSchema = schemaOf('"string"');
const longString = decodeDatum(fromHex("ff ff ff 07 61"), stringSchema.schema, stringSchema.registry);
check("a negative string length is refused", !longString.ok);

// That one is refused for being negative, so it says nothing about the length
// fitting. A positive length that runs past the end is the case that matters,
// and mutation testing found it uncovered: `slice` truncates silently in
// JavaScript, so without the check a truncated payload decodes into a shorter
// string and reports success. 100 zig-zags to 200, which is c8 01.
const truncatedString = decodeDatum(fromHex("c8 01 61"), stringSchema.schema, stringSchema.registry);
check("a positive length running past the buffer is refused", !truncatedString.ok);
check(
  "rather than silently returning a shorter string",
  !truncatedString.ok && truncatedString.error.includes("remain"),
  truncatedString.ok ? JSON.stringify(truncatedString.value) : truncatedString.error,
);

// An int field reading a value that needs more than 32 bits. The varint decodes
// happily, and the range check is the only thing that reports it: without one
// the value is silently truncated by `Number()` and looks reasonable.
const bigAsLong = encodeDatum(3000000000, longSchema.schema, longSchema.registry);
check("a value past 32 bits encodes as a long", bigAsLong.ok);
if (bigAsLong.ok) {
  const asInt = decodeDatum(bigAsLong.bytes, intSchema.schema, intSchema.registry);
  check("and an int field refuses it rather than truncating", !asInt.ok);
  check(
    "naming the 32-bit range",
    !asInt.ok && asInt.error.includes("32-bit"),
    asInt.ok ? String(asInt.value) : asInt.error,
  );
}

// A random byte read as an array count. Refused rather than attempted: the
// alternative is a loop that does not return.
const hugeArray = decodeDatum(fromHex("fe ff ff ff ff ff ff ff ff 01"), arrayOnly.schema, arrayOnly.registry);
check("an implausible array count is refused rather than attempted", !hugeArray.ok);

const unionOnly = schemaOf('["null","string"]');
const badBranch = decodeDatum(fromHex("08"), unionOnly.schema, unionOnly.registry);
check("a union index outside the branch list is refused", !badBranch.ok);
check(
  "and says so as a schema mismatch",
  !badBranch.ok && badBranch.error.includes("schema"),
  !badBranch.ok ? badBranch.error : "(decoded)",
);

const runaway = decodeDatum(fromHex("ff ff ff ff ff ff ff ff ff ff ff 01"), longSchema.schema, longSchema.registry);
check("a variable-length integer past ten bytes is refused", !runaway.ok);

// ---------------------------------------------------------------------------
// 7. The two JSON encodings
// ---------------------------------------------------------------------------

const jsonSchema = schemaOf(`{
  "type":"record","name":"j.Order","fields":[
    {"name":"id","type":"string"},
    {"name":"note","type":["null","string"],"default":null},
    {"name":"amount","type":["null",{"type":"record","name":"j.Money","fields":[{"name":"cents","type":"long"}]}],"default":null}
  ]}`);

const orderValue: AvroValue = { id: "A1", note: "hello", amount: { cents: 500 } };

const avroJson = toAvroJson(orderValue, jsonSchema.schema, jsonSchema.registry, "");
same(
  "the Avro JSON encoding wraps a union branch in its type name",
  avroJson,
  '{"id":"A1","note":{"string":"hello"},"amount":{"j.Money":{"cents":500}}}',
);
const plainJson = toPlainJson(orderValue, jsonSchema.schema, jsonSchema.registry, "");
same(
  "and the plain form is the same document without the wrapping",
  plainJson,
  '{"id":"A1","note":"hello","amount":{"cents":500}}',
);

const nullNote: AvroValue = { id: "A1", note: null, amount: null };
same(
  "a null branch is written bare in both forms",
  toAvroJson(nullNote, jsonSchema.schema, jsonSchema.registry, ""),
  '{"id":"A1","note":null,"amount":null}',
);

// Reading back. The short name is the mistake the console producer rejects.
const readWrapped = fromAvroJson(JSON.parse(avroJson), jsonSchema.schema, jsonSchema.registry);
check("the wrapped form reads back", readWrapped.ok);
const readBare = fromAvroJson(JSON.parse(plainJson), jsonSchema.schema, jsonSchema.registry);
check("a bare union value is refused by the Avro JSON reader", !readBare.ok);
const shortName = fromAvroJson(
  { id: "A1", note: null, amount: { Money: { cents: 1 } } },
  jsonSchema.schema,
  jsonSchema.registry,
);
check("a short name instead of a fullname is refused", !shortName.ok);
check(
  "and the message names the fullname rule",
  !shortName.ok && shortName.error.includes("fullname"),
  !shortName.ok ? shortName.error : "(accepted)",
);

const readPlain = fromPlainJson(JSON.parse(plainJson), jsonSchema.schema, jsonSchema.registry);
check("the plain form reads back by choosing branches structurally", readPlain.ok);
if (readPlain.ok) {
  same(
    "and re-emits as the wrapped form",
    toAvroJson(readPlain.value, jsonSchema.schema, jsonSchema.registry, ""),
    avroJson,
  );
}

// A field with a default may be omitted from JSON, unlike in binary where every
// field is written in order and there is nothing to omit.
const omitted = fromPlainJson({ id: "A1" }, jsonSchema.schema, jsonSchema.registry);
check("a JSON field with a default may be omitted", omitted.ok);
const missing = fromPlainJson({ note: null, amount: null }, jsonSchema.schema, jsonSchema.registry);
check("a JSON field with no default may not", !missing.ok);

const binaryMissing = encodeDatum({ id: "A1" } as AvroValue, jsonSchema.schema, jsonSchema.registry);
check("and binary refuses an omitted field even when it has a default", !binaryMissing.ok);

// ---------------------------------------------------------------------------
// 8. Ambiguity, which is disclosed rather than resolved
// ---------------------------------------------------------------------------

const ambiguous = schemaOf('{"type":"record","name":"a.R","fields":[{"name":"v","type":["int","long"]}]}');
const found = ambiguousUnions(ambiguous.schema, ambiguous.registry);
same("two numeric branches are one ambiguity", found.length, 1);
same("named on the field it is on", found[0].path, "v");

const unambiguous = ambiguousUnions(jsonSchema.schema, jsonSchema.registry);
same("null plus string is not ambiguous", unambiguous.length, 0);

same(
  "structural selection takes the first matching branch",
  unionBranchFor(5, [
    { kind: "primitive", type: "int", logicalType: null, path: "" },
    { kind: "primitive", type: "long", logicalType: null, path: "" },
  ], new Map()),
  0,
);

// ---------------------------------------------------------------------------
// 9. Round trips over generated values
// ---------------------------------------------------------------------------

const fuzzSchema = schemaOf(`{
  "type":"record","name":"f.F","fields":[
    {"name":"i","type":"int"},
    {"name":"l","type":"long"},
    {"name":"d","type":"double"},
    {"name":"s","type":"string"},
    {"name":"b","type":"bytes"},
    {"name":"flag","type":"boolean"},
    {"name":"list","type":{"type":"array","items":"string"}},
    {"name":"lookup","type":{"type":"map","values":"int"}},
    {"name":"opt","type":["null","int"]}
  ]}`);

// Deterministic rather than random, so a failure reproduces. The interesting
// values are the boundaries: zero, the sign flip, the varint byte boundaries at
// 63 and 64, an empty collection, and a multi-byte UTF-8 string whose character
// count and byte count differ.
const STRINGS = ["", "a", "hello", "héllo", "日本語", "a".repeat(200)];
let roundTrips = 0;
let attempted = 0;
for (let n = 0; n < 60; n++) {
  const value: AvroValue = {
    i: [0, 1, -1, 63, 64, -64, -65, 2147483647, -2147483648][n % 9],
    l: [0, 1, -1, 8191, 8192, 1000000000000][n % 6],
    d: [0, 1.5, -1.5, 1e300, 1e-300][n % 5],
    s: STRINGS[n % STRINGS.length],
    b: Uint8Array.from(Array.from({ length: n % 7 }, (_, i) => (i * 37 + n) & 0xff)),
    flag: n % 2 === 0,
    list: STRINGS.slice(0, n % 4),
    lookup: n % 3 === 0 ? {} : { a: n, b: -n },
    opt: n % 2 === 0 ? null : n,
  };
  attempted += 1;
  const encoded = encodeDatum(value, fuzzSchema.schema, fuzzSchema.registry);
  if (!encoded.ok) {
    failures.push(`round trip ${n} failed to encode: ${encoded.error} at ${encoded.path}`);
    continue;
  }
  const decoded = decodeDatum(encoded.bytes, fuzzSchema.schema, fuzzSchema.registry);
  if (!decoded.ok) {
    failures.push(`round trip ${n} failed to decode: ${decoded.error}`);
    continue;
  }
  if (decoded.bytesRead !== encoded.bytes.length) {
    failures.push(`round trip ${n} left ${encoded.bytes.length - decoded.bytesRead} bytes unread`);
    continue;
  }
  const before = toAvroJson(value, fuzzSchema.schema, fuzzSchema.registry, "");
  const after = toAvroJson(decoded.value, fuzzSchema.schema, fuzzSchema.registry, "");
  if (before !== after) {
    failures.push(`round trip ${n} changed the value\n       before ${before}\n       after  ${after}`);
    continue;
  }
  roundTrips += 1;
}
same("every generated value round trips through binary", roundTrips, attempted);

// And the same values through the JSON encoding, which is a different code path
// with the same obligation.
let jsonTrips = 0;
for (let n = 0; n < 20; n++) {
  const value: AvroValue = {
    i: n,
    l: n * 1000,
    d: n / 3,
    s: STRINGS[n % STRINGS.length],
    b: Uint8Array.from([n & 0xff]),
    flag: n % 2 === 0,
    list: [],
    lookup: {},
    opt: n % 2 === 0 ? null : n,
  };
  const text = toAvroJson(value, fuzzSchema.schema, fuzzSchema.registry, "");
  const read = fromAvroJson(JSON.parse(text), fuzzSchema.schema, fuzzSchema.registry);
  if (read.ok && toAvroJson(read.value, fuzzSchema.schema, fuzzSchema.registry, "") === text) jsonTrips += 1;
}
same("every generated value round trips through Avro JSON", jsonTrips, 20);

// ---------------------------------------------------------------------------
// 10. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE_BYTES = [
  "",
  "00",
  "ff",
  "ff ff ff ff ff ff ff ff ff ff",
  "80 80 80 80 80 80 80 80 80 80 80 80",
  "fe ff ff ff 0f",
  toHex(Uint8Array.from(Array.from({ length: 500 }, (_, i) => i & 0xff))),
];
let survived = 0;
for (const hex of HOSTILE_BYTES) {
  for (const parse of [spec, collections, fuzzSchema, unionOnly]) {
    try {
      const result = decodeDatum(fromHex(hex), parse.schema, parse.registry);
      if (result.ok) toAvroJson(result.value, parse.schema, parse.registry, "");
      survived += 1;
    } catch (error) {
      failures.push(`hostile bytes threw: ${hex.slice(0, 30)}\n       ${String(error)}`);
    }
  }
}
same("every hostile buffer returns rather than throwing", survived, HOSTILE_BYTES.length * 4);

const HOSTILE_JSON: unknown[] = [null, [], {}, 0, "", { id: 1 }, { id: "a", note: {} }, { id: "a", note: { nope: 1 } }];
let jsonSurvived = 0;
for (const json of HOSTILE_JSON) {
  try {
    fromAvroJson(json, jsonSchema.schema, jsonSchema.registry);
    fromPlainJson(json, jsonSchema.schema, jsonSchema.registry);
    jsonSurvived += 1;
  } catch (error) {
    failures.push(`hostile JSON threw: ${JSON.stringify(json)}\n       ${String(error)}`);
  }
}
same("every hostile JSON value returns rather than throwing", jsonSurvived, HOSTILE_JSON.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} avro binary checks passed`
    : `${pass}/${pass + failures.length} avro binary checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
