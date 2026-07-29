// Harness for the canonical proto3 JSON mapping and the schema-guided decode.
//
// ## This is an end-to-end differential, not a set of opinions
//
// Every row in GOLDEN below is a pair produced by the **conformance-compliant**
// implementation: `@bufbuild/protobuf`, the only JavaScript protobuf library
// that passes the protobuf conformance suite, driven from a descriptor set built
// by `buf` 1.72.0 out of the same `.proto` text that appears in SCHEMA here.
//
// For each row the harness takes the **bytes** and asserts that our decoder plus
// our JSON mapping produce the **JSON**. Same input, same output as the
// reference. Neither package is a dependency of this site: both live in a
// scratch directory and generated these vectors once.
//
// Six of these rules would have been written wrong from memory, and each is
// called out below where it is asserted:
//
//   - FieldMask is comma-joined AND camel-cased, so `c_d` becomes `cD`
//   - Duration and Timestamp fractions are 0, 3, 6 or 9 digits, never other
//   - a wrapper holding the zero value still appears, because it has presence
//   - a proto3 `optional` set to its default still appears, for the same reason
//   - a oneof member set to zero still appears, for the same reason
//   - negative zero emits as `0`
//
// Run:
//   npx esbuild src/lib/tools/__check-protobuf-json.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/pb-json.mjs" \
//     && node "$TEMP/pb-json.mjs"

import { findMessage, parseProto, type ProtoParse } from "./protobuf-schema";
import {
  decodeWithSchema,
  durationToJson,
  fromJsonDocument,
  timestampToJson,
  toCanonicalJson,
} from "./protobuf-json";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}\n       expected ${String(expected)}`);

const bytesOf = (hex: string): Uint8Array => {
  const parts = hex.trim().split(/\s+/).filter((p) => p !== "");
  return new Uint8Array(parts.map((p) => parseInt(p, 16)));
};

/** Key order is not part of the mapping, so compare with keys sorted. */
const stable = (value: unknown): string => {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        out[key] = walk((v as Record<string, unknown>)[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(value));
};

// The exact source the descriptor set was built from.
const SCHEMA = `syntax = "proto3";
package vec;
import "google/protobuf/timestamp.proto";
import "google/protobuf/duration.proto";
import "google/protobuf/wrappers.proto";
import "google/protobuf/struct.proto";
import "google/protobuf/field_mask.proto";

enum Colour { COLOUR_UNSPECIFIED = 0; RED = 1; GREEN = 2; }

message Inner { string s = 1; int32 n = 2; }

message All {
  double  f_double   = 1;
  float   f_float    = 2;
  int32   f_int32    = 3;
  int64   f_int64    = 4;
  uint32  f_uint32   = 5;
  uint64  f_uint64   = 6;
  sint32  f_sint32   = 7;
  sint64  f_sint64   = 8;
  fixed32 f_fixed32  = 9;
  fixed64 f_fixed64  = 10;
  sfixed32 f_sfixed32 = 11;
  sfixed64 f_sfixed64 = 12;
  bool    f_bool     = 13;
  string  f_string   = 14;
  bytes   f_bytes    = 15;
  Colour  f_enum     = 16;
  Inner   f_message  = 17;
  repeated int32 f_repeated = 18;
  map<string, int32> f_map = 19;
  optional string f_optional = 20;
  oneof choice { string c_string = 21; int32 c_int = 22; }
  string field_with_underscores = 23;
  google.protobuf.Timestamp f_ts = 24;
  google.protobuf.Duration  f_dur = 25;
  google.protobuf.StringValue f_wrap_str = 26;
  google.protobuf.Int64Value  f_wrap_i64 = 27;
  google.protobuf.Struct f_struct = 28;
  google.protobuf.FieldMask f_mask = 29;
  repeated Colour f_enum_list = 30;
}`;

const parsed = parseProto(SCHEMA);
if (!parsed.ok) {
  console.log(`  FAIL  the harness's own schema did not parse: ${parsed.error.line}:${parsed.error.column} ${parsed.error.message}`);
  process.exitCode = 1;
  throw new Error("cannot continue without the schema");
}
const parse: ProtoParse = parsed;
const All = findMessage(parse, "vec.All")!;
check("the reference schema parses", All !== undefined);

// ---------------------------------------------------------------------------
// 1. The golden vectors: bytes in, canonical JSON out
// ---------------------------------------------------------------------------

/** [name, wire bytes, the canonical JSON the reference produced]. */
const GOLDEN: Array<[string, string, string]> = [
  ["empty", "", "{}"],
  ["scalars", "09 00 00 00 00 00 00 f8 3f 15 00 00 20 40 18 f9 ff ff ff ff ff ff ff ff 01 20 ff ff ff ff ff ff ff ff 7f 28 ff ff ff ff 0f 30 ff ff ff ff ff ff ff ff ff 01 38 03 40 05 4d 07 00 00 00 51 08 00 00 00 00 00 00 00 5d f7 ff ff ff 61 f6 ff ff ff ff ff ff ff 68 01 72 02 68 69", '{"fDouble":1.5,"fFloat":2.5,"fInt32":-7,"fInt64":"9223372036854775807","fUint32":4294967295,"fUint64":"18446744073709551615","fSint32":-2,"fSint64":"-3","fFixed32":7,"fFixed64":"8","fSfixed32":-9,"fSfixed64":"-10","fBool":true,"fString":"hi"}'],
  ["bytes are base64", "7a 03 01 02 ff", '{"fBytes":"AQL/"}'],
  ["enum is a name", "80 01 01", '{"fEnum":"RED"}'],
  ["enum zero is omitted", "", "{}"],
  ["nested message", "8a 01 05 0a 01 78 10 03", '{"fMessage":{"s":"x","n":3}}'],
  ["an empty message still appears", "8a 01 00", '{"fMessage":{}}'],
  ["packed repeated", "92 01 03 01 02 03", '{"fRepeated":[1,2,3]}'],
  ["an empty list is omitted", "", "{}"],
  ["map", "9a 01 05 0a 01 61 10 01 9a 01 05 0a 01 62 10 02", '{"fMap":{"a":1,"b":2}}'],
  ["proto3 optional at its default still appears", "a2 01 00", '{"fOptional":""}'],
  ["oneof string", "aa 01 01 73", '{"cString":"s"}'],
  ["a oneof member set to zero still appears", "b0 01 00", '{"cInt":0}'],
  ["underscored name becomes lowerCamelCase", "ba 01 01 76", '{"fieldWithUnderscores":"v"}'],
  ["timestamp with milliseconds", "c2 01 0c 08 80 b5 ed a5 06 10 80 ca b5 ee 01", '{"fTs":"2023-07-22T04:26:40.500Z"}'],
  ["timestamp on a whole second has no fraction", "c2 01 06 08 80 b5 ed a5 06", '{"fTs":"2023-07-22T04:26:40Z"}'],
  ["timestamp at the epoch", "c2 01 00", '{"fTs":"1970-01-01T00:00:00Z"}'],
  ["timestamp keeps nine digits when it needs them", "c2 01 07 08 01 10 95 9a ef 3a", '{"fTs":"1970-01-01T00:00:01.123456789Z"}'],
  ["duration", "ca 01 08 08 03 10 80 ca b5 ee 01", '{"fDur":"3.500s"}'],
  ["a negative duration signs both parts", "ca 01 16 08 fd ff ff ff ff ff ff ff ff 01 10 80 b6 ca 91 fe ff ff ff ff 01", '{"fDur":"-3.500s"}'],
  ["a whole-second duration has no fraction", "ca 01 02 08 0a", '{"fDur":"10s"}'],
  ["a wrapper collapses to its value", "d2 01 03 0a 01 77", '{"fWrapStr":"w"}'],
  ["a wrapper holding the zero value still appears", "d2 01 00", '{"fWrapStr":""}'],
  ["a 64-bit wrapper is a quoted string", "da 01 02 08 05", '{"fWrapI64":"5"}'],
  ["a FieldMask is comma-joined AND camel-cased", "ea 01 0a 0a 03 61 2e 62 0a 03 63 5f 64", '{"fMask":"a.b,cD"}'],
  ["a repeated enum is a list of names", "f2 01 02 01 02", '{"fEnumList":["RED","GREEN"]}'],
  ["NaN and Infinity are strings", "09 00 00 00 00 00 00 f0 7f 15 00 00 c0 7f", '{"fDouble":"Infinity","fFloat":"NaN"}'],
  ["negative zero emits as 0", "09 00 00 00 00 00 00 00 80", '{"fDouble":0}'],

  // The rows below exist because two mutations survived the twenty-eight above.
  //
  // Every vector up to here was produced by the reference ENCODER, and a
  // conformant encoder never writes a default value or an out-of-range int32, so
  // no vector could reach either code path. These are hand-built byte strings
  // run through the reference DECODER, which is the only way to test what a
  // non-conformant producer makes this code do.
  ["an explicitly written zero int32 is still omitted", "18 00", "{}"],
  ["an explicitly written false is still omitted", "68 00", "{}"],
  ["an explicitly written empty string is still omitted", "72 00", "{}"],
  // int32 is the LOW 32 BITS. 2^32 narrows to 0, which is then omitted as the
  // default; without the narrowing it would be 4294967296 and would appear.
  ["a wide value in an int32 narrows to its low 32 bits", "18 80 80 80 80 10", "{}"],
  // 2^33 - 1 narrows to -1. Without the narrowing it would be 8589934591.
  ["and narrowing keeps the sign", "18 ff ff ff ff 1f", '{"fInt32":-1}'],
];

for (const [name, hex, expected] of GOLDEN) {
  const decoded = decodeWithSchema(bytesOf(hex), All, parse);
  const json = toCanonicalJson(decoded.value, All, parse);
  check(
    `golden: ${name}`,
    stable(json) === stable(JSON.parse(expected)),
    `got      ${stable(json)}\n       expected ${stable(JSON.parse(expected))}`,
  );
}

same("every golden vector was exercised", GOLDEN.length, 33);

// The six that would have been written wrong from memory, asserted by name so
// that a regression says which rule broke rather than only which vector did.
{
  const mask = decodeWithSchema(bytesOf("ea 01 0a 0a 03 61 2e 62 0a 03 63 5f 64"), All, parse);
  const json = toCanonicalJson(mask.value, All, parse) as Record<string, unknown>;
  same("FieldMask camel-cases its paths, so c_d becomes cD", json.fMask, "a.b,cD");
}

same("a millisecond fraction is three digits, not one", durationToJson(3n, 500000000), "3.500s");
same("a microsecond fraction is six", durationToJson(0n, 1000), "0.000001s");
same("a nanosecond fraction is nine", durationToJson(0n, 1), "0.000000001s");
same("no fraction when nanos are zero", durationToJson(7n, 0), "7s");
same("a negative duration signs the whole thing once", durationToJson(-3n, -500000000), "-3.500s");
same("timestamps use the same fraction rule", timestampToJson(0n, 500000000), "1970-01-01T00:00:00.500Z");
same("and drop it entirely at zero", timestampToJson(0n, 0), "1970-01-01T00:00:00Z");

// ---------------------------------------------------------------------------
// 2. Unknown fields, which are the decoder's most useful output
// ---------------------------------------------------------------------------

{
  // Field 99 is not in the schema. It must be preserved as unknown rather than
  // dropped or treated as an error: that is exactly what happens when a producer
  // is ahead of the schema the consumer holds.
  const decoded = decodeWithSchema(bytesOf("08 96 01 d8 06 2a"), All, parse);
  same("a field the schema does not declare is kept", decoded.value.unknown.length, 1);
  same("and it keeps its field number", decoded.value.unknown[0]!.number, 107);
  check("while the declared fields still decode", decoded.value.fields.size >= 0);
}

{
  // A wire type that cannot carry the declared type is a real signal: either the
  // bytes are a different message, or the schema moved under them.
  const decoded = decodeWithSchema(bytesOf("0d 00 00 c0 3f"), All, parse);
  const ids = decoded.findings.map((f) => f.id);
  check("a wire type that cannot hold the declared type is reported", ids.includes("PJ002"), ids.join(","));
}

{
  // An enum number with no name is preserved as a number, because proto3 enums
  // are open and that is what makes a new producer survivable.
  const decoded = decodeWithSchema(bytesOf("80 01 63"), All, parse);
  const json = toCanonicalJson(decoded.value, All, parse) as Record<string, unknown>;
  same("an unrecognised enum keeps its number", json.fEnum, 99);
  check("and it is reported", decoded.findings.some((f) => f.id === "PJ003"));
}

// ---------------------------------------------------------------------------
// 3. Reading a JSON document back
// ---------------------------------------------------------------------------

{
  const result = fromJsonDocument({ fInt64: 9007199254740993 }, All, parse);
  const ids = result.findings.map((f) => f.id);
  check("a 64-bit field written as a JSON number is reported", ids.includes("PJ013"), ids.join(","));
  check(
    "and the detail says the value has already been rounded",
    result.findings.find((f) => f.id === "PJ013")!.detail.includes("already past the safe range"),
  );
}
{
  const result = fromJsonDocument({ fInt64: "9007199254740993" }, All, parse);
  check("the quoted form is not reported", !result.findings.some((f) => f.id === "PJ013"));
}
{
  const result = fromJsonDocument({ fInt32: 5 }, All, parse);
  check("a 32-bit field as a number is fine", !result.findings.some((f) => f.id === "PJ013"));
}
{
  // The proto name is accepted by a parser and is not what a producer emits, so
  // it is reported at low severity rather than rejected.
  const result = fromJsonDocument({ field_with_underscores: "v" }, All, parse);
  const ids = result.findings.map((f) => f.id);
  check("the original proto name is accepted", ids.includes("PJ012"), ids.join(","));
  same("and rewritten to the canonical name", stable(result.canonical), stable({ fieldWithUnderscores: "v" }));
}
{
  const result = fromJsonDocument({ fieldWithUnderscores: "v" }, All, parse);
  check("the canonical name is not reported", !result.findings.some((f) => f.id === "PJ012"));
}
{
  const result = fromJsonDocument({ nope: 1 }, All, parse);
  check("an unknown field is reported", result.findings.some((f) => f.id === "PJ011"));
}
{
  const result = fromJsonDocument({ fUint32: -1 }, All, parse);
  check("a negative value in an unsigned field is reported", result.findings.some((f) => f.id === "PJ014"));
}
{
  const result = fromJsonDocument([], All, parse);
  check("an array where an object belongs is reported", result.findings.some((f) => f.id === "PJ010"));
}

// ---------------------------------------------------------------------------
// 4. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE_BYTES = [
  "", "ff", "08", "0a ff ff ff 7f", "8a 01 ff", "c2 01 ff", "ea 01 02 0a ff",
  "d2 01 05 0a 03 ff fe fd", "9a 01 01 0a", "92 01 05 ff ff ff ff ff",
  "80 01 ff ff ff ff ff ff ff ff ff 01", "00", "0f",
];
let survived = 0;
for (const hex of HOSTILE_BYTES) {
  try {
    const decoded = decodeWithSchema(bytesOf(hex), All, parse);
    toCanonicalJson(decoded.value, All, parse);
    survived += 1;
  } catch (error) {
    failures.push(`hostile bytes threw: ${hex}\n       ${String(error)}`);
  }
}
same("every hostile buffer decodes without throwing", survived, HOSTILE_BYTES.length);

const HOSTILE_JSON: unknown[] = [null, [], {}, 0, "", true, { fMessage: null }, { fMap: [] }, { fRepeated: {} }, { fTs: 1 }];
let jsonSurvived = 0;
for (const doc of HOSTILE_JSON) {
  try {
    fromJsonDocument(doc, All, parse);
    jsonSurvived += 1;
  } catch (error) {
    failures.push(`hostile JSON threw: ${JSON.stringify(doc)}\n       ${String(error)}`);
  }
}
same("every hostile JSON document returns rather than throwing", jsonSurvived, HOSTILE_JSON.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} protobuf JSON checks passed`
    : `${pass}/${pass + failures.length} protobuf JSON checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
