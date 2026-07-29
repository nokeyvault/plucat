// Harness for the `.proto` to Avro conversion.
//
// The load-bearing assertion here is not any single mapping: it is that
// **every schema this produces parses as Avro**, checked with `parseAvroSchema`,
// the same parser eight Avro pages on this site already read through. A
// converter whose output the next tool rejects is worse than no converter.
//
// What is pinned, and why each is here rather than obvious:
//
//   1. every scalar mapping, including the two that have NO Avro type
//      (`uint64`, `fixed64`) and the two that must widen (`uint32`, `fixed32`)
//   2. presence, which decides nullable-union against defaulted-field, and is
//      the single most consequential difference between the two formats
//   3. the enum ORDINAL problem: Avro enums carry no numbers, so a sparse
//      protobuf enum silently renumbers
//   4. recursion, which is only representable because a second reference emits a
//      name rather than a second definition
//   5. that every finding names a real loss, so the tool is not merely noisy
//   6. hostile input
//
// Run:
//   npx esbuild src/lib/tools/__check-protobuf-to-avro.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/pb-avro.mjs" \
//     && node "$TEMP/pb-avro.mjs"

import { parseAvroSchema } from "./avro-schema";
import { findMessage, parseProto, type ProtoParse } from "./protobuf-schema";
import { convertibleMessages, protoToAvro } from "./protobuf-to-avro";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

const P3 = 'syntax = "proto3";\npackage acme;\n';

const parseOk = (src: string): ProtoParse => {
  const result = parseProto(src);
  if (!result.ok) throw new Error(`the harness's own schema did not parse: ${result.error.message}`);
  return result;
};

const convert = (src: string, messageName = "acme.M") => {
  const parse = parseOk(src);
  const message = findMessage(parse, messageName);
  if (!message) throw new Error(`the harness could not find ${messageName}`);
  return protoToAvro(parse, message);
};

/** The field entry for `name` in a converted record. */
const fieldOf = (schema: unknown, name: string): Record<string, unknown> | undefined => {
  const record = schema as { fields?: Array<Record<string, unknown>> };
  return record.fields?.find((f) => f.name === name);
};

const json = (value: unknown) => JSON.stringify(value);

// ---------------------------------------------------------------------------
// 1. Everything produced must be valid Avro
// ---------------------------------------------------------------------------

const CORPUS: Array<[string, string]> = [
  ["scalars", P3 + "message M { double a = 1; float b = 2; int32 c = 3; int64 d = 4; bool e = 5; string f = 6; bytes g = 7; }"],
  ["unsigned", P3 + "message M { uint32 a = 1; uint64 b = 2; fixed32 c = 3; fixed64 d = 4; }"],
  ["signed variants", P3 + "message M { sint32 a = 1; sint64 b = 2; sfixed32 c = 3; sfixed64 d = 4; }"],
  ["optional", P3 + "message M { optional string a = 1; }"],
  ["repeated", P3 + "message M { repeated string a = 1; }"],
  ["repeated message", P3 + "message N { string s = 1; }\nmessage M { repeated N a = 1; }"],
  ["nested", P3 + "message M { message N { string s = 1; } N n = 1; }"],
  ["enum", P3 + "enum E { E_UNSPECIFIED = 0; A = 1; }\nmessage M { E e = 1; }"],
  ["sparse enum", P3 + "enum E { E_UNSPECIFIED = 0; A = 5; B = 9; }\nmessage M { E e = 1; }"],
  ["string map", P3 + "message M { map<string, int32> m = 1; }"],
  ["int map", P3 + "message M { map<int32, string> m = 1; }"],
  ["message map", P3 + "message N { string s = 1; }\nmessage M { map<string, N> m = 1; }"],
  ["oneof", P3 + "message M { oneof o { string a = 1; int32 b = 2; } }"],
  ["oneof same type", P3 + "message M { oneof o { string a = 1; string b = 2; } }"],
  ["oneof holding a wrapper", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { oneof o { google.protobuf.StringValue s = 1; int32 n = 2; } }'],
  ["repeated wrapper", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { repeated google.protobuf.Int64Value v = 1; }'],
  ["recursive", P3 + "message M { string s = 1; M next = 2; }"],
  ["mutually recursive", P3 + "message A { M m = 1; }\nmessage M { A a = 1; }"],
  ["timestamp", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/timestamp.proto";\nmessage M { google.protobuf.Timestamp t = 1; }'],
  ["duration", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/duration.proto";\nmessage M { google.protobuf.Duration d = 1; }'],
  ["wrappers", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { google.protobuf.StringValue s = 1; google.protobuf.Int64Value i = 2; }'],
  ["struct", 'syntax = "proto3";\npackage acme;\nimport "google/protobuf/struct.proto";\nmessage M { google.protobuf.Struct s = 1; }'],
  ["empty message", P3 + "message M { }"],
  ["no package", 'syntax = "proto3";\nmessage M { string a = 1; }'],
  ["deep nesting", P3 + "message M { message A { message B { message C { string s = 1; } C c = 1; } B b = 1; } A a = 1; }"],
];

let validAvro = 0;
for (const [name, src] of CORPUS) {
  const messageName = src.includes("package acme;") ? "acme.M" : "M";
  const { schema } = convert(src, messageName);
  const verified = parseAvroSchema(JSON.stringify(schema));
  if (verified.ok) validAvro += 1;
  else failures.push(`converted schema is not valid Avro: ${name}\n       ${verified.error.message}\n       ${json(schema).slice(0, 300)}`);
}
same("every converted schema parses as Avro", validAvro, CORPUS.length);
same("and the corpus is the size it should be", CORPUS.length, 25);

{
  // A union may not immediately contain another union, and the wrapper types
  // already ARE a union. Every place that adds nullability has to flatten.
  // Both of these produced `["null",["null","string"]]` before the fix, and the
  // converter's own self check is what caught it.
  const { schema } = convert('syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { oneof o { google.protobuf.StringValue s = 1; int32 n = 2; } }');
  same(
    "a wrapper inside a oneof contributes its branch, not a nested union",
    json(fieldOf(schema, "o")!.type),
    '["null","string","int"]',
  );
}
{
  const { schema } = convert('syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { repeated google.protobuf.Int64Value v = 1; }');
  const verified = parseAvroSchema(JSON.stringify(schema));
  check("a repeated wrapper is still valid Avro", verified.ok, verified.ok ? "" : verified.error.message);
}

// And none of them reports the internal "this is a bug in the tool" finding.
let noSelfFailure = 0;
for (const [, src] of CORPUS) {
  const messageName = src.includes("package acme;") ? "acme.M" : "M";
  if (!convert(src, messageName).findings.some((f) => f.id === "PA000")) noSelfFailure += 1;
}
same("and none trips the converter's own self check", noSelfFailure, CORPUS.length);

// ---------------------------------------------------------------------------
// 2. The scalar mapping, every type
// ---------------------------------------------------------------------------

{
  const { schema } = convert(P3 + "message M { double a = 1; float b = 2; int32 c = 3; int64 d = 4; bool e = 5; string f = 6; bytes g = 7; }");
  same("double maps to double", fieldOf(schema, "a")!.type, "double");
  same("float maps to float", fieldOf(schema, "b")!.type, "float");
  same("int32 maps to int", fieldOf(schema, "c")!.type, "int");
  same("int64 maps to long", fieldOf(schema, "d")!.type, "long");
  same("bool maps to boolean", fieldOf(schema, "e")!.type, "boolean");
  same("string maps to string", fieldOf(schema, "f")!.type, "string");
  same("bytes maps to bytes", fieldOf(schema, "g")!.type, "bytes");
}
{
  const { schema } = convert(P3 + "message M { sint32 a = 1; sint64 b = 2; sfixed32 c = 3; sfixed64 d = 4; }");
  same("sint32 maps to int", fieldOf(schema, "a")!.type, "int");
  same("sint64 maps to long", fieldOf(schema, "b")!.type, "long");
  same("sfixed32 maps to int", fieldOf(schema, "c")!.type, "int");
  same("sfixed64 maps to long", fieldOf(schema, "d")!.type, "long");
}
{
  // The four that do not map cleanly, which is the reason this page exists.
  const { schema, findings } = convert(P3 + "message M { uint32 a = 1; uint64 b = 2; fixed32 c = 3; fixed64 d = 4; }");
  same("uint32 widens to long", fieldOf(schema, "a")!.type, "long");
  same("fixed32 widens to long", fieldOf(schema, "c")!.type, "long");
  check("the widening is reported", findings.some((f) => f.id === "PA002"));

  const unrepresentable = findings.filter((f) => f.id === "PA001");
  same("both 64-bit unsigned types are reported as having no Avro type", unrepresentable.length, 2);
  check(
    "and the detail says why there is no lossless choice",
    unrepresentable[0]!.detail.includes("no unsigned types"),
    unrepresentable[0]!.detail,
  );
}
{
  // A signed 64-bit type must NOT be reported, or the rule is just noise.
  const { findings } = convert(P3 + "message M { int64 a = 1; }");
  check("int64 is not reported as unrepresentable", !findings.some((f) => f.id === "PA001"));
  check("and not as widening either", !findings.some((f) => f.id === "PA002"));
}

// ---------------------------------------------------------------------------
// 3. Presence, which is the most consequential difference
// ---------------------------------------------------------------------------

{
  const { schema, findings } = convert(P3 + "message M { string a = 1; }");
  same("a singular proto3 scalar is NOT a nullable union", json(fieldOf(schema, "a")!.type), '"string"');
  same("it carries the type's default instead", fieldOf(schema, "a")!.default, "");
  check("and the loss is reported", findings.some((f) => f.id === "PA012"));
}
{
  const { schema, findings } = convert(P3 + "message M { optional string a = 1; }");
  same("proto3 optional becomes a nullable union", json(fieldOf(schema, "a")!.type), '["null","string"]');
  same("defaulting to null", fieldOf(schema, "a")!.default, null);
  check("and nothing is reported as lost", !findings.some((f) => f.id === "PA012"));
}
{
  const { schema } = convert(P3 + "message N { string s = 1; }\nmessage M { N n = 1; }");
  const type = fieldOf(schema, "n")!.type as unknown[];
  check("a message field keeps presence as a nullable union", Array.isArray(type) && type[0] === "null", json(type));
}
{
  const { schema } = convert(P3 + "message M { repeated string a = 1; }");
  same("a repeated field becomes an array", json(fieldOf(schema, "a")!.type), '{"type":"array","items":"string"}');
  same("defaulting to empty", json(fieldOf(schema, "a")!.default), "[]");
}
{
  const { schema, findings } = convert('syntax = "proto3";\npackage acme;\nimport "google/protobuf/wrappers.proto";\nmessage M { google.protobuf.StringValue s = 1; }');
  same("a wrapper becomes a nullable union, which maps exactly", json(fieldOf(schema, "s")!.type), '["null","string"]');
  check("with nothing reported as lost", !findings.some((f) => f.severity === "high" || f.severity === "critical"));
}

// ---------------------------------------------------------------------------
// 4. Enums, and the ordinal problem
// ---------------------------------------------------------------------------

{
  const { schema, findings } = convert(P3 + "enum E { E_UNSPECIFIED = 0; A = 1; B = 2; }\nmessage M { E e = 1; }");
  const type = fieldOf(schema, "e")!.type as { type: string; symbols: string[]; default?: string };
  same("an enum becomes an Avro enum", type.type, "enum");
  same("with its symbols in order", json(type.symbols), '["E_UNSPECIFIED","A","B"]');
  same("and the zero value as the default", type.default, "E_UNSPECIFIED");
  check("a dense enum reports no renumbering", !findings.some((f) => f.id === "PA008"));
}
{
  // Avro enums carry no numbers, so a sparse protobuf enum silently changes
  // every value after the first gap. This is the finding that earns the page.
  const { findings } = convert(P3 + "enum E { E_UNSPECIFIED = 0; A = 5; B = 9; }\nmessage M { E e = 1; }");
  const renumber = findings.find((f) => f.id === "PA008");
  check("a sparse enum is reported as renumbering", renumber !== undefined);
  check(
    "and the finding shows the actual numbers",
    renumber !== undefined && renumber.detail.includes("A=5") && renumber.detail.includes("B=9"),
    renumber?.detail,
  );
}
{
  const { findings } = convert(P3 + "enum E { option allow_alias = true; E_UNSPECIFIED = 0; A = 1; B = 1; }\nmessage M { E e = 1; }");
  check("enum aliases are reported as inexpressible", findings.some((f) => f.id === "PA009"));
}

// ---------------------------------------------------------------------------
// 5. Maps and oneofs
// ---------------------------------------------------------------------------

{
  const { schema, findings } = convert(P3 + "message M { map<string, int32> m = 1; }");
  same("a string-keyed map becomes an Avro map", json(fieldOf(schema, "m")!.type), '{"type":"map","values":"int"}');
  check("with nothing reported", !findings.some((f) => f.id === "PA011"));
}
{
  const { schema, findings } = convert(P3 + "message M { map<int32, string> m = 1; }");
  const type = fieldOf(schema, "m")!.type as { type: string };
  same("a non-string-keyed map becomes an array", type.type, "array");
  check("and the shape change is reported", findings.some((f) => f.id === "PA011"));
}
{
  const { schema } = convert(P3 + "message M { oneof o { string a = 1; int32 b = 2; } }");
  const field = fieldOf(schema, "o")!;
  same("a oneof becomes one field", field.name, "o");
  same("holding a union with null first", json(field.type), '["null","string","int"]');
  same("defaulting to null", field.default, null);
}
{
  // Two members of the same type collapse, because Avro unions resolve by type.
  const { schema, findings } = convert(P3 + "message M { oneof o { string a = 1; string b = 2; } }");
  same("two same-typed oneof members collapse to one branch", json(fieldOf(schema, "o")!.type), '["null","string"]');
  check("and the collapse is reported", findings.some((f) => f.id === "PA010"));
}

// ---------------------------------------------------------------------------
// 6. Recursion, which only works because a second reference is a name
// ---------------------------------------------------------------------------

{
  const { schema } = convert(P3 + "message M { string s = 1; M next = 2; }");
  const type = fieldOf(schema, "next")!.type as unknown[];
  same("a recursive reference becomes the type's fullname", json(type), '["null","acme.M"]');
  const verified = parseAvroSchema(JSON.stringify(schema));
  check("and the result is still valid Avro", verified.ok, verified.ok ? "" : verified.error.message);
}
{
  const { schema } = convert(P3 + "message A { M m = 1; }\nmessage M { A a = 1; }");
  const verified = parseAvroSchema(JSON.stringify(schema));
  check("mutual recursion also produces valid Avro", verified.ok, verified.ok ? "" : verified.error.message);
}

// ---------------------------------------------------------------------------
// 7. Well-known types
// ---------------------------------------------------------------------------

{
  const { schema, findings } = convert('syntax = "proto3";\npackage acme;\nimport "google/protobuf/timestamp.proto";\nmessage M { google.protobuf.Timestamp t = 1; }');
  const type = fieldOf(schema, "t")!.type as unknown[];
  check("a timestamp becomes a nullable logical type", json(type).includes("timestamp-micros"), json(type));
  check("and the nanosecond loss is reported", findings.some((f) => f.id === "PA003"));
}
{
  const { findings } = convert('syntax = "proto3";\npackage acme;\nimport "google/protobuf/duration.proto";\nmessage M { google.protobuf.Duration d = 1; }');
  const reported = findings.find((f) => f.id === "PA004");
  check("a duration is reported as having no Avro counterpart", reported !== undefined);
  check(
    "and the detail explains why Avro's own duration does not fit",
    reported !== undefined && reported.detail.includes("months, days and milliseconds"),
    reported?.detail,
  );
}

// ---------------------------------------------------------------------------
// 8. Types the conversion cannot see
// ---------------------------------------------------------------------------

{
  // A mutation dropping this finding survived the first pass. The corpus above
  // could not catch it: an undefined type is refused by `validateProto` before
  // the analyzer ever calls the converter, so PA006 is only reachable by calling
  // `protoToAvro` directly, which is what this does.
  const parse = parseOk(P3 + "message M { Nope n = 1; }");
  const message = findMessage(parse, "acme.M")!;
  const { findings } = protoToAvro(parse, message);
  check("an undefined type is reported by the converter", findings.some((f) => f.id === "PA006"), findings.map((f) => f.id).join(","));
}
{
  const parse = parseOk(P3 + "message M { map<string, Nope> m = 1; }");
  const { findings } = protoToAvro(parse, findMessage(parse, "acme.M")!);
  check("an undefined map value type is reported too", findings.some((f) => f.id === "PA006"), findings.map((f) => f.id).join(","));
}
{
  // And a defined type must NOT be reported, or the rule is just noise.
  const parse = parseOk(P3 + "message N { string s = 1; }\nmessage M { N n = 1; }");
  const { findings } = protoToAvro(parse, findMessage(parse, "acme.M")!);
  check("a defined type is not reported", !findings.some((f) => f.id === "PA006"));
}

// The converter's PA000 self check is a safety net whose failure path cannot be
// reached from any valid input, which is the point of it: it fires only if a
// future edit to this converter starts emitting invalid Avro. A mutation
// removing it therefore survives, and that is the correct result rather than a
// coverage gap, because the property it guards is asserted independently by the
// `parseAvroSchema` pass over the whole corpus above. Recorded here so nobody
// re-derives it from a survivor list.
check("the self check is present and silent on valid input", convert(P3 + "message M { string a = 1; }").findings.every((f) => f.id !== "PA000"));

// ---------------------------------------------------------------------------
// 9. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = [
  P3 + "message M { }",
  P3 + "message M { Nope n = 1; }",
  P3 + "message M { map<string, Nope> m = 1; }",
  P3 + "message M { oneof o { Nope a = 1; } }",
  P3 + "enum E { } message M { E e = 1; }",
  P3 + "message M { " + Array.from({ length: 300 }, (_, i) => `string f${i} = ${i + 1};`).join(" ") + " }",
  'syntax = "proto3";\npackage acme;\nmessage M { google.protobuf.Any a = 1; }',
];

let survived = 0;
for (const src of HOSTILE) {
  try {
    const parsed = parseProto(src);
    if (!parsed.ok) {
      survived += 1;
      continue;
    }
    for (const message of convertibleMessages(parsed)) protoToAvro(parsed, message);
    survived += 1;
  } catch (error) {
    failures.push(`hostile schema threw: ${src.slice(0, 60)}\n       ${String(error)}`);
  }
}
same("every hostile schema converts without throwing", survived, HOSTILE.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} protobuf to Avro checks passed`
    : `${pass}/${pass + failures.length} protobuf to Avro checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
