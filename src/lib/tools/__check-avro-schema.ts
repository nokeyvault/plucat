// Harness for the Avro schema model.
//
// Every expectation here was written from the Avro specification before the
// implementation was read back, which is the rule that makes stage three of the
// pipeline worth running: expectations derived from the code under test agree
// with it while both are wrong.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. name resolution          a dotted name ignores the namespace attribute,
//                                a nested type inherits the enclosing namespace,
//                                and "namespace": "" is not the same as absent
//   2. reference lookup order   the enclosing namespace wins over the null one,
//                                so adding an unrelated top-level type cannot
//                                silently change what an unqualified name means
//   3. union rules              no immediately nested union, one of each
//                                unnamed type, several named ones
//   4. defaults                 the union default belongs to the FIRST branch,
//                                which is the single most common Avro mistake
//                                and is accepted by pre-1.9 parsers
//   5. canonical form           doc, aliases, defaults, logical types and
//                                namespace attributes all disappear, so two
//                                differently written equivalent schemas match
//   6. CRC-64-AVRO              against the specification's EMPTY constant and
//                                a bit-at-a-time oracle
//   7. lint                     a hardened schema produces nothing, and each
//                                rule fires on its own input
//   8. hostile input            every entry point returns rather than throwing
//
// One limit, stated rather than left to be discovered: **no published
// fingerprint vector was used.** The oracle below is a bit-at-a-time
// implementation of the same specified algorithm, so it proves the table
// construction and the byte-at-a-time loop agree with the definition, and it
// would not catch a misreading of the definition itself. The EMPTY constant is
// the one value taken directly from the specification.
//
// Run:
//   npx esbuild src/lib/tools/__check-avro-schema.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/avro-schema.mjs" \
//     && node "$TEMP/avro-schema.mjs"

import {
  canonicalForm,
  checkDefault,
  deref,
  fingerprint64,
  fullnameOf,
  isValidName,
  lintAvroSchema,
  parseAvroSchema,
  schemaFingerprint,
  typeLabel,
  type AvroParse,
  type AvroParseResult,
  type RecordSchema,
} from "./avro-schema";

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
  check(
    label,
    actual === expected,
    `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
  );

/** Parse, asserting success, so the body of a test reads as the point it makes. */
const good = (label: string, src: string): AvroParse => {
  const result = parseAvroSchema(src);
  if (!result.ok) {
    failures.push(`${label}\n       expected a parse, got: ${result.error.path} ${result.error.message}`);
    // A stand-in so the caller can carry on and report its own failures too.
    return { schema: { kind: "primitive", type: "null", logicalType: null, path: "" }, registry: new Map(), named: [] };
  }
  pass += 1;
  return result;
};

const bad = (label: string, src: string, pathContains?: string): AvroParseResult => {
  const result = parseAvroSchema(src);
  if (result.ok) {
    failures.push(`${label}\n       expected a refusal, the schema parsed`);
    return result;
  }
  if (pathContains !== undefined && !result.error.path.includes(pathContains)) {
    failures.push(`${label}\n       path was "${result.error.path}", expected it to contain "${pathContains}"`);
    return result;
  }
  pass += 1;
  return result;
};

const idsOf = (parse: AvroParse): string[] => lintAvroSchema(parse).map((f) => f.id);
const hasId = (parse: AvroParse, id: string): boolean => idsOf(parse).includes(id);
const sevOf = (parse: AvroParse, id: string): string =>
  lintAvroSchema(parse).find((f) => f.id === id)?.severity ?? "(absent)";

// ---------------------------------------------------------------------------
// 1. Names and namespaces
// ---------------------------------------------------------------------------

same("a bare name in the null namespace", fullnameOf("Order", undefined, ""), "Order");
same("an absent namespace inherits the enclosing one", fullnameOf("Order", undefined, "a.b"), "a.b.Order");
same('"namespace": "" means the null namespace', fullnameOf("Order", "", "a.b"), "Order");
same("an explicit namespace overrides the enclosing one", fullnameOf("Order", "x.y", "a.b"), "x.y.Order");
// The specification is explicit: when the name is a fullname the namespace
// attribute is ignored. It is not an error and not a merge, which is why a type
// can quietly land somewhere other than where the namespace attribute says.
same("a dotted name ignores the namespace attribute", fullnameOf("x.y.Order", "ignored", "a.b"), "x.y.Order");

check("a name may not start with a digit", !isValidName("1st"));
check("a name may not contain a hyphen", !isValidName("user-id"));
check("a name may start with an underscore", isValidName("_private"));
check("a name may contain digits after the first character", isValidName("v2Payload"));

const nested = good(
  "a nested record parses",
  `{"type":"record","name":"Outer","namespace":"a.b","fields":[
     {"name":"inner","type":{"type":"record","name":"Inner","fields":[]}}
   ]}`,
);
check("the nested record inherits a.b", nested.registry.has("a.b.Inner"), [...nested.registry.keys()].join(", "));

const escaped = good(
  "a nested record can leave the namespace",
  `{"type":"record","name":"Outer","namespace":"a.b","fields":[
     {"name":"inner","type":{"type":"record","name":"Inner","namespace":"","fields":[]}}
   ]}`,
);
check('"namespace": "" puts the nested type in the null namespace', escaped.registry.has("Inner"));

// The enclosing namespace has to win, or an unqualified reference changes
// meaning the moment somebody adds an unrelated top-level type with that name.
const shadowed = good(
  "an unqualified reference prefers the enclosing namespace",
  `{"type":"record","name":"a.b.Outer","fields":[
     {"name":"first","type":{"type":"record","name":"Inner","fields":[]}},
     {"name":"second","type":"Inner"}
   ]}`,
);
const secondField = (shadowed.schema as RecordSchema).fields[1];
same(
  "the reference resolved into the enclosing namespace",
  secondField.type.kind === "ref" ? secondField.type.fullname : "(not a ref)",
  "a.b.Inner",
);

bad("a name that was never defined is refused", '{"type":"record","name":"R","fields":[{"name":"f","type":"Nope"}]}');
bad(
  "the same name twice is refused",
  `{"type":"record","name":"R","fields":[
     {"name":"a","type":{"type":"enum","name":"E","symbols":["X"]}},
     {"name":"b","type":{"type":"enum","name":"E","symbols":["Y"]}}
   ]}`,
);

// ---------------------------------------------------------------------------
// 2. Structure
// ---------------------------------------------------------------------------

bad("a field name with a hyphen is refused", '{"type":"record","name":"R","fields":[{"name":"user-id","type":"string"}]}', "/name");
bad("a record with no fields array is refused", '{"type":"record","name":"R"}', "/fields");
good("a record with an empty fields array is legal", '{"type":"record","name":"R","fields":[]}');
bad("a duplicated field name is refused", '{"type":"record","name":"R","fields":[{"name":"a","type":"int"},{"name":"a","type":"int"}]}');
bad("an enum with no symbols is refused", '{"type":"enum","name":"E"}', "/symbols");
bad("an enum symbol that is not a name is refused", '{"type":"enum","name":"E","symbols":["not a name"]}');
bad("a repeated enum symbol is refused", '{"type":"enum","name":"E","symbols":["A","A"]}');
bad("an enum default outside its symbols is refused", '{"type":"enum","name":"E","symbols":["A"],"default":"B"}', "/default");
bad("a fixed with no size is refused", '{"type":"fixed","name":"F"}', "/size");
bad("a fixed with a negative size is refused", '{"type":"fixed","name":"F","size":-1}');
bad("a fixed with a fractional size is refused", '{"type":"fixed","name":"F","size":1.5}');
bad("an array with no items is refused", '{"type":"array"}');
bad("a map with no values is refused", '{"type":"map"}');
bad("an unknown order is refused", '{"type":"record","name":"R","fields":[{"name":"a","type":"int","order":"sideways"}]}', "/order");

// A union of unions is the one union rule people trip, because the flattened
// form looks identical in every code generator's output.
bad("a union may not immediately contain a union", '["null",["int","string"]]');
bad("a union may not hold two ints", '["int","int"]');
bad("a union may not hold two arrays", '[{"type":"array","items":"int"},{"type":"array","items":"string"}]');
good(
  "a union may hold two records with different names",
  `[{"type":"record","name":"A","fields":[]},{"type":"record","name":"B","fields":[]}]`,
);
good("an object wrapping a union is legal", '{"type":["null","string"]}');

const recursive = good(
  "a recursive schema parses",
  '{"type":"record","name":"Node","namespace":"n","fields":[{"name":"next","type":["null","Node"],"default":null}]}',
);
check("the recursive reference resolves", recursive.registry.has("n.Node"));
check(
  "the canonical form of a recursive schema terminates",
  canonicalForm(recursive.schema, recursive.registry).includes('"n.Node"'),
);

// ---------------------------------------------------------------------------
// 3. Defaults
// ---------------------------------------------------------------------------

const nullFirst = good(
  "an optional field parses",
  '{"type":"record","name":"a.R","fields":[{"name":"note","type":["null","string"],"default":null}]}',
);
const optionalField = (nullFirst.schema as RecordSchema).fields[0];
same(
  "null is a legal default for [null, string]",
  checkDefault(optionalField.type, null, nullFirst.registry),
  null,
);
check(
  "a string is not a legal default for [null, string]",
  checkDefault(optionalField.type, "hello", nullFirst.registry) !== null,
);
check(
  "the message names the first branch, which is the whole point",
  (checkDefault(optionalField.type, "hello", nullFirst.registry) ?? "").includes("first"),
  checkDefault(optionalField.type, "hello", nullFirst.registry) ?? "(null)",
);

const primitives = good(
  "a record of primitives parses",
  `{"type":"record","name":"a.P","fields":[
     {"name":"i","type":"int"},{"name":"l","type":"long"},{"name":"d","type":"double"},
     {"name":"s","type":"string"},{"name":"by","type":"bytes"},{"name":"b","type":"boolean"},
     {"name":"f","type":{"type":"fixed","name":"a.F","size":4}}
   ]}`,
);
const fieldType = (name: string) =>
  (primitives.schema as RecordSchema).fields.find((f) => f.name === name)!.type;
const okDefault = (label: string, name: string, value: unknown) =>
  same(label, checkDefault(fieldType(name), value, primitives.registry), null);
const noDefault = (label: string, name: string, value: unknown) =>
  check(label, checkDefault(fieldType(name), value, primitives.registry) !== null);

okDefault("an int takes an integer", "i", 42);
noDefault("an int does not take a fraction", "i", 1.5);
// 2^31 is one past the end, which is the boundary a range check that used
// 2^31 inclusive would pass.
noDefault("an int does not take 2147483648", "i", 2147483648);
okDefault("an int takes 2147483647", "i", 2147483647);
okDefault("an int takes -2147483648", "i", -2147483648);
okDefault("a long takes a larger integer", "l", 4294967296);
okDefault("a double takes a fraction", "d", 1.5);
noDefault("a double does not take a string", "d", "1.5");
noDefault("a string does not take a number", "s", 7);
okDefault("bytes takes a latin-1 string", "by", "ÿ\u0000");
noDefault("bytes refuses a character above U+00FF", "by", "Ā");
okDefault("a fixed of 4 takes exactly four bytes", "f", "abcd");
noDefault("a fixed of 4 refuses three bytes", "f", "abc");
noDefault("a boolean does not take the string true", "b", "true");

const nestedDefault = good(
  "a record with a record-typed field parses",
  `{"type":"record","name":"a.Outer","fields":[
     {"name":"inner","type":{"type":"record","name":"a.Inner","fields":[
        {"name":"x","type":"int"},{"name":"y","type":"int"}
     ]}}
   ]}`,
);
const innerType = (nestedDefault.schema as RecordSchema).fields[0].type;
same(
  "a complete record default is legal",
  checkDefault(innerType, { x: 1, y: 2 }, nestedDefault.registry),
  null,
);
// A record default is not merged with the nested fields' own defaults, so a
// partial object is not "the rest defaulted", it is invalid.
check(
  "a partial record default is refused",
  (checkDefault(innerType, { x: 1 }, nestedDefault.registry) ?? "").includes("y"),
);

// ---------------------------------------------------------------------------
// 4. Parsing Canonical Form
// ---------------------------------------------------------------------------

const written = good(
  "a documented schema parses",
  `{"type":"record","name":"Order","namespace":"com.acme","doc":"an order","aliases":["Legacy"],
    "fields":[
      {"name":"id","type":"string","doc":"the id"},
      {"name":"qty","type":{"type":"int","logicalType":"unknown-thing"},"default":1},
      {"name":"tags","type":{"type":"array","items":"string"}}
    ]}`,
);
// Written out by hand from the six transformations in the specification:
// primitives become bare strings, names become fullnames and namespace
// attributes go, everything outside the seven kept attributes is stripped, the
// kept ones are ordered name, type, fields, symbols, items, values, size, and
// all whitespace outside strings goes.
const EXPECTED_PCF =
  '{"name":"com.acme.Order","type":"record","fields":' +
  '[{"name":"id","type":"string"},' +
  '{"name":"qty","type":"int"},' +
  '{"name":"tags","type":{"type":"array","items":"string"}}]}';
same("the canonical form matches the specification's transformations", canonicalForm(written.schema, written.registry), EXPECTED_PCF);

const rewritten = good(
  "the same schema written differently parses",
  `{"type":"record","name":"com.acme.Order","fields":[
      {"name":"id","type":{"type":"string"}},
      {"name":"qty","type":"int","default":7},
      {"name":"tags","type":{"type":"array","items":"string"}}
   ]}`,
);
same(
  "two equivalent schemas have one canonical form",
  canonicalForm(rewritten.schema, rewritten.registry),
  EXPECTED_PCF,
);
same(
  "and therefore one fingerprint, even though the defaults differ",
  schemaFingerprint(rewritten.schema, rewritten.registry),
  schemaFingerprint(written.schema, written.registry),
);

const renamed = good(
  "a renamed schema parses",
  `{"type":"record","name":"com.acme.Order2","fields":[{"name":"id","type":"string"},
     {"name":"qty","type":"int"},{"name":"tags","type":{"type":"array","items":"string"}}]}`,
);
check(
  "a different name is a different fingerprint",
  schemaFingerprint(renamed.schema, renamed.registry) !== schemaFingerprint(written.schema, written.registry),
);

const enumPcf = good("an enum parses", '{"type":"enum","name":"a.E","symbols":["A","B"],"doc":"d","default":"A"}');
same(
  "an enum canonicalises to name, type and symbols only",
  canonicalForm(enumPcf.schema, enumPcf.registry),
  '{"name":"a.E","type":"enum","symbols":["A","B"]}',
);

const fixedPcf = good("a fixed parses", '{"type":"fixed","name":"a.F","size":16,"logicalType":"uuid"}');
same(
  "a fixed canonicalises with an unquoted size and no logical type",
  canonicalForm(fixedPcf.schema, fixedPcf.registry),
  '{"name":"a.F","type":"fixed","size":16}',
);

const twice = good(
  "a schema using one named type twice parses",
  `{"type":"record","name":"a.R","fields":[
     {"name":"one","type":{"type":"fixed","name":"a.F","size":2}},
     {"name":"two","type":"a.F"}
   ]}`,
);
same(
  "the second use canonicalises to the name alone",
  canonicalForm(twice.schema, twice.registry),
  '{"name":"a.R","type":"record","fields":[{"name":"one","type":{"name":"a.F","type":"fixed","size":2}},{"name":"two","type":"a.F"}]}',
);

// ---------------------------------------------------------------------------
// 5. CRC-64-AVRO
// ---------------------------------------------------------------------------

const EMPTY = 0xc15d213aa4d7a795n;
const MASK = 0xffffffffffffffffn;

/**
 * A bit-at-a-time implementation of the same specified algorithm.
 *
 * This is a granularity oracle rather than an independent source: it proves the
 * 256-entry table and the byte-at-a-time loop agree with the definition, which
 * is where a CRC implementation actually goes wrong. It cannot catch a
 * misreading of the definition itself, and no published vector was available to
 * cover that.
 */
const fingerprintBitwise = (text: string): string => {
  let fp = EMPTY;
  for (const byte of new TextEncoder().encode(text)) {
    fp ^= BigInt(byte);
    for (let i = 0; i < 8; i++) {
      fp = ((fp >> 1n) ^ (fp & 1n ? EMPTY : 0n)) & MASK;
    }
  }
  return fp.toString(16).padStart(16, "0");
};

same("the fingerprint of nothing is the specification's EMPTY", fingerprint64(""), "c15d213aa4d7a795");

const VECTORS = [
  "",
  "a",
  "ab",
  "abc",
  '"int"',
  '"string"',
  EXPECTED_PCF,
  "éè",
  "0".repeat(1000),
];
let agreed = 0;
for (const vector of VECTORS) {
  if (fingerprint64(vector) === fingerprintBitwise(vector)) agreed += 1;
}
same("the table and bit-at-a-time fingerprints agree", agreed, VECTORS.length);

// Every fingerprint is 16 hex digits, including one whose leading nibbles are
// zero. A `toString(16)` without the pad would drop them and the value would
// still look plausible.
let padded = 0;
for (let i = 0; i < 500; i++) {
  if (/^[0-9a-f]{16}$/.test(fingerprint64(`schema-${i}`))) padded += 1;
}
same("every fingerprint is 16 lowercase hex digits", padded, 500);

// ---------------------------------------------------------------------------
// 6. Lint
// ---------------------------------------------------------------------------

// The false-positive gate: a schema written the way this site would tell you to
// write one produces nothing at all.
const hardened = good(
  "a hardened schema parses",
  `{"type":"record","name":"Order","namespace":"com.acme.orders","doc":"An order.",
    "fields":[
      {"name":"id","type":"string","default":""},
      {"name":"placedAt","type":{"type":"long","logicalType":"timestamp-millis"},"default":0},
      {"name":"status","type":{"type":"enum","name":"Status","symbols":["NEW","SHIPPED"],"default":"NEW"},"default":"NEW"},
      {"name":"note","type":["null","string"],"default":null}
    ]}`,
);
same("a hardened schema produces no findings", lintAvroSchema(hardened).length, 0, );

const wrongDefault = good(
  "a schema with a misplaced union default parses",
  '{"type":"record","name":"a.R","fields":[{"name":"note","type":["null","string"],"default":"hi"}]}',
);
check("a union default matching the wrong branch is critical", hasId(wrongDefault, "AVRO_BAD_DEFAULT"));
same("and it is reported as critical", sevOf(wrongDefault, "AVRO_BAD_DEFAULT"), "critical");

const nullSecond = good(
  "a null-second union parses",
  '{"type":"record","name":"a.R","fields":[{"name":"note","type":["string","null"]}]}',
);
check("null in second place is reported", hasId(nullSecond, "AVRO_NULL_NOT_FIRST"));

const nullSecondWithDefault = good(
  "a null-second union with a usable default parses",
  '{"type":"record","name":"a.R","fields":[{"name":"note","type":["string","null"],"default":"x"}]}',
);
same(
  "with a usable default it drops to low rather than staying a warning",
  sevOf(nullSecondWithDefault, "AVRO_NULL_NOT_FIRST"),
  "low",
);

const noDefaults = good(
  "a schema with no defaults parses",
  '{"type":"record","name":"a.R","fields":[{"name":"a","type":"int"},{"name":"b","type":"int"},{"name":"c","type":"int"}]}',
);
// One finding for the schema, not one per field: three fields without defaults
// is the normal shape of a first version and a wall of warnings on it would be
// the false-positive problem this site exists to be an alternative to.
same(
  "fields without defaults are reported once",
  idsOf(noDefaults).filter((id) => id === "AVRO_NO_DEFAULT").length,
  1,
);
same("and as info", sevOf(noDefaults, "AVRO_NO_DEFAULT"), "info");

const badLogical = good(
  "timestamp-millis on an int parses",
  '{"type":"record","name":"a.R","fields":[{"name":"t","type":{"type":"int","logicalType":"timestamp-millis"},"default":0}]}',
);
check("a logical type on the wrong base is reported", hasId(badLogical, "AVRO_LOGICAL_MISMATCH"));

const unknownLogical = good(
  "an unknown logical type parses",
  '{"type":"record","name":"a.R","fields":[{"name":"t","type":{"type":"long","logicalType":"timestamp"},"default":0}]}',
);
check("an unknown logical type is reported", hasId(unknownLogical, "AVRO_UNKNOWN_LOGICAL"));
check("and it is not also reported as a mismatch", !hasId(unknownLogical, "AVRO_LOGICAL_MISMATCH"));

const badDecimal = good(
  "a decimal with scale above precision parses",
  '{"type":"record","name":"a.R","fields":[{"name":"amount","type":{"type":"bytes","logicalType":"decimal","precision":4,"scale":6},"default":""}]}',
);
check("scale above precision is reported", hasId(badDecimal, "AVRO_DECIMAL_SCALE"));

const noPrecision = good(
  "a decimal with no precision parses",
  '{"type":"record","name":"a.R","fields":[{"name":"amount","type":{"type":"bytes","logicalType":"decimal"},"default":""}]}',
);
check("a decimal with no precision is reported", hasId(noPrecision, "AVRO_DECIMAL_PRECISION"));

const badDuration = good("a duration on an 8-byte fixed parses", '{"type":"fixed","name":"a.D","size":8,"logicalType":"duration"}');
check("a duration that is not 12 bytes is reported", hasId(badDuration, "AVRO_DURATION_SIZE"));

const noNamespace = good("a namespace-free record parses", '{"type":"record","name":"Order","fields":[{"name":"a","type":"int","default":0}]}');
check("a missing namespace is reported", hasId(noNamespace, "AVRO_NO_NAMESPACE"));

const notARecord = good("a bare string schema parses", '"string"');
check("a non-record top level is reported", hasId(notARecord, "AVRO_NOT_A_RECORD"));
same("the top level of a bare string is a primitive", deref(notARecord.schema, notARecord.registry).kind, "primitive");

const openEnum = good("an enum with no default parses", '{"type":"enum","name":"a.E","symbols":["A","B"]}');
check("an enum without a default is reported", hasId(openEnum, "AVRO_ENUM_NO_DEFAULT"));

const wide = good(
  "a wide union parses",
  '{"type":"record","name":"a.R","fields":[{"name":"v","type":["null","int","string","boolean"],"default":null}]}',
);
check("a union of more than two branches is noted", hasId(wide, "AVRO_WIDE_UNION"));

// ---------------------------------------------------------------------------
// 7. Labels
// ---------------------------------------------------------------------------

same("a primitive labels as itself", typeLabel(fieldType("i")), "int");
same(
  "an optional labels as its branches",
  typeLabel(optionalField.type, nullFirst.registry),
  "[null, string]",
);

// ---------------------------------------------------------------------------
// 8. Hostile input, which must return rather than throw
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  "   ",
  "null",
  "[]",
  "{}",
  "[[[[[",
  '{"type":',
  '{"type":"record","name":"R","fields":[{"name":"a","type":',
  '{"type":"record","name":"\u0000","fields":[]}',
  '{"type":"record","name":"R","fields":{}}',
  '{"type":"record","name":123,"fields":[]}',
  '{"type":"fixed","name":"F","size":"4"}',
  '{"type":"enum","name":"E","symbols":"A"}',
  '"\ud800"',
  `[${"[".repeat(400)}${"]".repeat(400)}]`,
  JSON.stringify({ type: "record", name: "R", fields: Array.from({ length: 500 }, (_, i) => ({ name: `f${i}`, type: "int" })) }),
];
let survived = 0;
for (const src of HOSTILE) {
  try {
    const result = parseAvroSchema(src);
    if (result.ok) {
      // If it parsed, everything downstream has to survive it too.
      lintAvroSchema(result);
      canonicalForm(result.schema, result.registry);
      schemaFingerprint(result.schema, result.registry);
    }
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw: ${JSON.stringify(src.slice(0, 40))}\n       ${String(error)}`);
  }
}
same("every hostile input returns rather than throwing", survived, HOSTILE.length);

// A parse failure carries a line and a column when the JSON itself is wrong,
// because that is the case where the visitor needs a position more than a reason.
const brokenJson = parseAvroSchema('{"type":"record",\n "name":"R",\n "fields":[],}');
check("a trailing comma is refused", !brokenJson.ok);
check(
  "and it reports a line",
  !brokenJson.ok && typeof brokenJson.line === "number",
  !brokenJson.ok ? String(brokenJson.line) : "(parsed)",
);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} avro schema checks passed`
    : `${pass}/${pass + failures.length} avro schema checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
