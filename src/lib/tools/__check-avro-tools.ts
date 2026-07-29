// Harness for the five Avro analyzers and the three Avro generators, which are
// the page-facing halves over `avro-schema.ts`, `avro-binary.ts` and
// `avro-compat.ts`.
//
// Those three are checked against the Avro specification in their own
// harnesses. What is checked here is the layer that turns them into a verdict:
// that the right thing is the headline, that a guess is always reported as a
// guess, and that nothing throws.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. leftover bytes are the headline   a wrong schema decodes rather than
//                                         failing, so the byte count is the
//                                         only signal and it has to be the
//                                         verdict, not a finding down the page
//   2. the wire header                   five bytes of Confluent prefix
//                                         misalign everything, and the payload
//                                         still decodes
//   3. every generated schema parses     the generators are checked by our own
//                                         parser on every run, so this asserts
//                                         the check exists rather than trusting
//                                         it
//   4. optionality needs two samples     a field is optional when it is missing
//                                         from one of them, which one sample
//                                         cannot show
//   5. an illegal field name is critical  Avro cannot carry `user-id` at all,
//                                         and a renamed field means the schema
//                                         does not describe the data
//   6. sample data is deterministic       the same schema twice gives the same
//                                         records, or nothing about it is
//                                         assertable
//   7. every analyzer returns a verdict   including on hostile input
//
// Run:
//   npx esbuild src/lib/tools/__check-avro-tools.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/avro-tools.mjs" \
//     && node "$TEMP/avro-tools.mjs"

import type { AnalysisResult } from "./findings";
import { parseAvroSchema } from "./avro-schema";
import {
  analyzeAvroBinary,
  analyzeAvroJson,
  analyzeAvroSchema,
  analyzeCompatibility,
  analyzeSchemaDiff,
  splitVersions,
} from "./avro-analyze";
import {
  analyzeJsonSchemaToAvro,
  analyzeJsonToAvro,
  analyzeSampleData,
  convertJsonSchema,
  inferSchema,
  readSamples,
  toAvroName,
} from "./avro-generate";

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
  check(label, actual === expected, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const sev = (r: AnalysisResult, id: string): string =>
  r.findings.find((f) => f.id === id)?.severity ?? "(absent)";
const everything = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.formatted ?? "",
    ...r.findings.flatMap((f) => [f.id, f.title, f.detail, f.fix, f.resource, f.evidence ?? ""]),
  ].join("\n");

const ORDER = '{"type":"record","name":"Order","namespace":"com.acme","fields":[{"name":"id","type":"string","default":""}]}';

// ---------------------------------------------------------------------------
// 1. The schema validator
// ---------------------------------------------------------------------------

const emptySchema = analyzeAvroSchema("");
same("an empty box is not a valid schema", emptySchema.verdict.ok, false);

const validSchema = analyzeAvroSchema(ORDER);
same("a good schema passes", validSchema.verdict.ok, true);
check("and the panel carries the fingerprint", (validSchema.formatted ?? "").includes("fingerprint"));
check("and the canonical form", (validSchema.formatted ?? "").includes('"com.acme.Order"'));
check(
  "and says the fingerprint is not the registry id, because that is the obvious wrong assumption",
  (validSchema.formattedNote ?? "").includes("not the Schema Registry's id"),
);

const brokenJson = analyzeAvroSchema('{"type":"record",\n"name":"R",\n"fields":[],}');
same("a trailing comma fails", brokenJson.verdict.ok, false);
check("with a line", typeof brokenJson.verdict.line === "number");

const badPath = analyzeAvroSchema('{"type":"record","name":"R","fields":[{"name":"user-id","type":"string"}]}');
same("an illegal field name fails", badPath.verdict.ok, false);
check("and the message carries the path", badPath.verdict.detail.includes("/fields/0/name"), badPath.verdict.detail);

const wrongDefault = analyzeAvroSchema(
  '{"type":"record","name":"com.acme.R","fields":[{"name":"note","type":["null","string"],"default":"hi"}]}',
);
same("a union default on the wrong branch is a failing verdict", wrongDefault.verdict.ok, false);
check("reported as a bad default", has(wrongDefault, "AVRO_BAD_DEFAULT"));

// ---------------------------------------------------------------------------
// 2. Compatibility
// ---------------------------------------------------------------------------

same("versions split on a line of dashes", splitVersions("a\n---\nb\n----\nc").length, 3);
same("and a document with no separator is one version", splitVersions(ORDER).length, 1);
// A dash inside a schema is not a separator, or every schema with a negative
// default or a hyphenated doc string would split in half.
same("a dash inside a line is not a separator", splitVersions('{"a": "---b"}').length, 1);

const V1 = '{"type":"record","name":"com.acme.Order","fields":[{"name":"id","type":"string"}]}';
const V2_SAFE = '{"type":"record","name":"com.acme.Order","fields":[{"name":"id","type":"string"},{"name":"note","type":"string","default":""}]}';
const V2_BREAKS = '{"type":"record","name":"com.acme.Order","fields":[{"name":"id","type":"string"},{"name":"note","type":"string"}]}';

const safeBackward = analyzeCompatibility({ registered: V1, proposed: V2_SAFE, mode: "BACKWARD" });
same("a defaulted field passes BACKWARD", safeBackward.verdict.ok, true);
check("and the panel shows the check that ran", (safeBackward.formatted ?? "").includes("PASS"));

const breaksBackward = analyzeCompatibility({ registered: V1, proposed: V2_BREAKS, mode: "BACKWARD" });
same("an undefaulted field fails BACKWARD", breaksBackward.verdict.ok, false);
check("reported as the missing-default incompatibility", has(breaksBackward, "AVRO_READER_FIELD_MISSING_DEFAULT_VALUE"));
same("as critical", sev(breaksBackward, "AVRO_READER_FIELD_MISSING_DEFAULT_VALUE"), "critical");
check(
  "and the fix names the null-first rule, which is the part people get wrong",
  everything(breaksBackward).includes("null has to be the first branch"),
);

const forward = analyzeCompatibility({ registered: V1, proposed: V2_BREAKS, mode: "FORWARD" });
same("and the same change passes FORWARD, which is the whole point of the direction", forward.verdict.ok, true);

const noneMode = analyzeCompatibility({ registered: V1, proposed: V2_BREAKS, mode: "NONE" });
same("NONE accepts it", noneMode.verdict.ok, true);
check("and says nothing was checked", has(noneMode, "AVRO_NO_COMPATIBILITY"));

const twoVersions = analyzeCompatibility({ registered: `${V1}\n---\n${V2_SAFE}`, proposed: V2_SAFE, mode: "BACKWARD" });
check("giving two versions to a non-transitive mode is noted", has(twoVersions, "AVRO_NOT_TRANSITIVE"));

const moved = analyzeCompatibility({
  registered: V1,
  proposed: '{"type":"record","name":"com.other.Order","fields":[{"name":"id","type":"string"}]}',
  mode: "FULL",
});
same("a namespace move passes, because Avro compares short names", moved.verdict.ok, true);
check("and is reported anyway", has(moved, "AVRO_NAMESPACE_MOVED"));
same("at a severity somebody will read", sev(moved, "AVRO_NAMESPACE_MOVED"), "medium");

const badRegistered = analyzeCompatibility({ registered: "{", proposed: V1, mode: "BACKWARD" });
same("an unparseable registered schema is a failing verdict", badRegistered.verdict.ok, false);
check("naming which side it was", badRegistered.verdict.title.includes("registered"), badRegistered.verdict.title);

// ---------------------------------------------------------------------------
// 3. The diff
// ---------------------------------------------------------------------------

const sameDiff = analyzeSchemaDiff({ before: V1, after: V1 });
same("a schema against itself has no changes", sameDiff.findings.length, 0);
same("and passes", sameDiff.verdict.ok, true);

const addedDiff = analyzeSchemaDiff({ before: V1, after: V2_BREAKS });
check("an undefaulted field added is reported", has(addedDiff, "AVRO_FIELD_ADDED"));
same("as high", sev(addedDiff, "AVRO_FIELD_ADDED"), "high");
same("and the verdict fails", addedDiff.verdict.ok, false);

const safeDiff = analyzeSchemaDiff({ before: V1, after: V2_SAFE });
same("a defaulted field added does not fail the verdict", safeDiff.verdict.ok, true);
same("and is reported as info", sev(safeDiff, "AVRO_FIELD_ADDED"), "info");

const docDiff = analyzeSchemaDiff({
  before: V1,
  after: '{"type":"record","name":"com.acme.Order","doc":"orders","fields":[{"name":"id","type":"string","doc":"the id"}]}',
});
check("a documentation change is reported", has(docDiff, "AVRO_FIELD_DOC_CHANGED"));
check(
  "and the panel says the fingerprint did not move",
  (docDiff.formatted ?? "").includes("outside the canonical form"),
  docDiff.formatted ?? "",
);

// ---------------------------------------------------------------------------
// 4. The binary decoder
// ---------------------------------------------------------------------------

const SPEC_SCHEMA = '{"type":"record","name":"test","fields":[{"name":"a","type":"long"},{"name":"b","type":"string"}]}';

const decoded = analyzeAvroBinary({ schema: SPEC_SCHEMA, payload: "36 06 66 6f 6f", stripWireHeader: "auto" });
same("the specification's example decodes", decoded.verdict.ok, true);
check("and the panel shows the value", (decoded.formatted ?? "").includes("foo"));
check("with a byte offset per field", (decoded.formatted ?? "").includes("at"));
check("an exact fit is stated as the evidence it is", has(decoded, "AVRO_EXACT_FIT"));

// The dangerous case: a schema that reads less than the buffer holds. It
// succeeds, and the leftover count is the only thing that says otherwise.
const shortSchema = '{"type":"record","name":"test","fields":[{"name":"a","type":"long"}]}';
const leftover = analyzeAvroBinary({ schema: shortSchema, payload: "36 06 66 6f 6f", stripWireHeader: "never" });
check("leftover bytes are reported", has(leftover, "AVRO_TRAILING_BYTES"));
same("as high", sev(leftover, "AVRO_TRAILING_BYTES"), "high");
same("and the verdict itself fails, rather than passing with a note", leftover.verdict.ok, false);
check("with the count in the headline", leftover.verdict.title.includes("4"), leftover.verdict.title);

// Five bytes of Confluent header in front of the same payload.
const wire = analyzeAvroBinary({ schema: SPEC_SCHEMA, payload: "00 00 00 00 2a 36 06 66 6f 6f", stripWireHeader: "auto" });
same("a wire-format payload decodes once the header is removed", wire.verdict.ok, true);
check("and the schema id is reported", has(wire, "AVRO_WIRE_HEADER"));
check("with the id in the title", everything(wire).includes("42"), wire.findings.map((f) => f.title).join("; "));

const wireKept = analyzeAvroBinary({ schema: SPEC_SCHEMA, payload: "00 00 00 00 2a 36 06 66 6f 6f", stripWireHeader: "never" });
check("keeping the header on a wire-format payload is a high finding", has(wireKept, "AVRO_WIRE_HEADER_KEPT"));

const noSchema = analyzeAvroBinary({ schema: "", payload: "36", stripWireHeader: "auto" });
same("no schema is a failing verdict", noSchema.verdict.ok, false);
check("saying why the bytes alone are not enough", noSchema.verdict.detail.includes("no type information"));

const undecodable = analyzeAvroBinary({ schema: SPEC_SCHEMA, payload: "36", stripWireHeader: "never" });
same("bytes that run out fail", undecodable.verdict.ok, false);
check("and the panel shows how far it got", (undecodable.formatted ?? "").includes("before the failure"));

// ---------------------------------------------------------------------------
// 5. The JSON converter
// ---------------------------------------------------------------------------

const CONV_SCHEMA =
  '{"type":"record","name":"j.Order","fields":[{"name":"id","type":"string"},{"name":"note","type":["null","string"],"default":null}]}';

const toPlain = analyzeAvroJson({
  schema: CONV_SCHEMA,
  document: '{"id":"A1","note":{"string":"hi"}}',
  direction: "auto",
});
same("a wrapped document is read as the Avro form", toPlain.verdict.title.includes("Avro JSON encoding"), true);
check("and converted to the plain form", (toPlain.formatted ?? "").includes('"note": "hi"'), toPlain.formatted ?? "");

const toAvro = analyzeAvroJson({
  schema: CONV_SCHEMA,
  document: '{"id":"A1","note":"hi"}',
  direction: "auto",
});
check("a plain document converts to the wrapped form", (toAvro.formatted ?? "").includes('"string": "hi"'), toAvro.formatted ?? "");
check("and the console producer note is attached", has(toAvro, "AVRO_WRAPPED_OUTPUT"));
same("the output can replace the input, since it is a conversion", toAvro.formattedApply, true);

const ambiguous = analyzeAvroJson({
  schema: '{"type":"record","name":"a.R","fields":[{"name":"v","type":["int","long"]}]}',
  document: '{"v":{"int":5}}',
  direction: "auto",
});
check("an unresolvable union is disclosed", has(ambiguous, "AVRO_AMBIGUOUS_UNION"));

const wrongForm = analyzeAvroJson({
  schema: CONV_SCHEMA,
  document: '{"id":"A1","note":{"String":"hi"}}',
  direction: "to-plain",
});
same("a wrong branch name fails when the direction is explicit", wrongForm.verdict.ok, false);

// ---------------------------------------------------------------------------
// 6. Inferring a schema from JSON
// ---------------------------------------------------------------------------

same("a hyphen is not a legal Avro name", toAvroName("user-id"), "user_id");
same("a leading digit gets an underscore", toAvroName("2fa"), "_2fa");
same("a legal name is left alone", toAvroName("order_id"), "order_id");

same("a JSON array is read as several samples", "samples" in readSamples('[{"a":1},{"a":2}]') ? (readSamples('[{"a":1},{"a":2}]') as { samples: unknown[] }).samples.length : -1, 2);
same("one document per line is read as several samples", "samples" in readSamples('{"a":1}\n{"a":2}\n{"a":3}') ? (readSamples('{"a":1}\n{"a":2}\n{"a":3}') as { samples: unknown[] }).samples.length : -1, 3);
same("a single object is one sample", "samples" in readSamples('{"a":1}') ? (readSamples('{"a":1}') as { samples: unknown[] }).samples.length : -1, 1);

const OPTIONS = { recordName: "Order", namespace: "com.acme", allOptional: false, widen: false };

// Optionality is the thing a single sample cannot show, and the reason the
// inferrer takes several.
const bothPresent = inferSchema([{ a: 1 }, { a: 2 }], OPTIONS);
const sometimesMissing = inferSchema([{ a: 1 }, {}], OPTIONS);
check(
  "a key present in every sample is required",
  JSON.stringify(bothPresent.schema).includes('"type":"int"') && !JSON.stringify(bothPresent.schema).includes("null"),
  JSON.stringify(bothPresent.schema),
);
check(
  "a key missing from one sample becomes nullable with a default",
  JSON.stringify(sometimesMissing.schema).includes('["null","int"]') &&
    JSON.stringify(sometimesMissing.schema).includes('"default":null'),
  JSON.stringify(sometimesMissing.schema),
);
// The other order has to behave the same way, and it did not in the first
// version: a key that first appears in a later sample was absent from the
// earlier ones just as surely.
const appearsLater = inferSchema([{}, { a: 1 }], OPTIONS);
check(
  "and so does a key that only appears in a later sample",
  JSON.stringify(appearsLater.schema).includes('["null","int"]'),
  JSON.stringify(appearsLater.schema),
);

const wide = inferSchema([{ n: 3000000000 }], OPTIONS);
check("a value past 32 bits becomes a long", JSON.stringify(wide.schema).includes('"long"'));
const narrow = inferSchema([{ n: 5 }], OPTIONS);
check("a small value becomes an int", JSON.stringify(narrow.schema).includes('"int"'));
check("and the guess is reported", narrow.guesses.some((g) => g.id === "AVRO_INT_FROM_JSON"));
const widened = inferSchema([{ n: 5 }], { ...OPTIONS, widen: true });
check("widening turns it into a long", JSON.stringify(widened.schema).includes('"long"'));

const mixed = inferSchema([{ v: 1 }, { v: "x" }], OPTIONS);
check("mixed types become a union", mixed.guesses.some((g) => g.id === "AVRO_MIXED_TYPES"));
const mixedNullable = inferSchema([{ v: 1 }, { v: "x" }, { v: null }], OPTIONS);
check("and are still reported when null is in the mix", mixedNullable.guesses.some((g) => g.id === "AVRO_MIXED_TYPES"));

const empty = inferSchema([{ list: [] }], OPTIONS);
check("an empty array is a high finding, not a silent guess", empty.guesses.some((g) => g.id === "AVRO_EMPTY_ARRAY" && g.severity === "high"));
check("and a placeholder item type is emitted so the schema is still a schema", JSON.stringify(empty.schema).includes('"items":"string"'));

const alwaysNull = inferSchema([{ v: null }, { v: null }], OPTIONS);
check("an always-null field is a high finding", alwaysNull.guesses.some((g) => g.id === "AVRO_ALWAYS_NULL" && g.severity === "high"));

const renamed = inferSchema([{ "user-id": 1 }], OPTIONS);
check("an illegal key is renamed", JSON.stringify(renamed.schema).includes('"user_id"'));
check(
  "and it is critical, because the schema no longer describes the data",
  renamed.guesses.some((g) => g.id === "AVRO_RENAMED_FIELD" && g.severity === "critical"),
);

const nested = inferSchema([{ inner: { x: 1 } }], OPTIONS);
check("a nested object becomes a nested record", JSON.stringify(nested.schema).includes('"type":"record"'));
same("the root keeps the name it was given", (nested.schema as { name: string }).name, "Order");

// Two nested objects with the same key name would redefine one Avro name,
// which the parser refuses outright.
const collision = inferSchema([{ a: { item: { v: 1 } }, b: { item: { v: 2 } } }], OPTIONS);
const collisionParse = parseAvroSchema(JSON.stringify(collision.schema));
check("colliding nested names are made unique", collisionParse.ok, collisionParse.ok ? "" : collisionParse.error.message);

// Every inferred schema has to be a schema. This is the self check the page
// runs, asserted here so its absence would fail rather than go unnoticed.
let inferredParse = 0;
const SAMPLE_SETS: unknown[][] = [
  [{ a: 1 }],
  [{ a: 1 }, {}],
  [{ list: [1, 2] }],
  [{ list: [] }],
  [{ v: null }],
  [{ "user-id": 1, "2fa": true }],
  [{ nested: { deep: { deeper: [{ x: 1 }] } } }],
  [{ a: 1 }, { a: "x" }, { a: null }],
  [[1, 2, 3]],
  ["a string"],
  [42],
  [{}],
];
for (const samples of SAMPLE_SETS) {
  const result = inferSchema(samples, OPTIONS);
  const parsed = parseAvroSchema(JSON.stringify(result.schema));
  if (parsed.ok) {
    inferredParse += 1;
  } else {
    failures.push(`an inferred schema did not parse for ${JSON.stringify(samples).slice(0, 50)}\n       ${parsed.error.path} ${parsed.error.message}`);
  }
}
same("every inferred schema parses", inferredParse, SAMPLE_SETS.length);

const oneSample = analyzeJsonToAvro({ samples: '{"a":1}', ...OPTIONS });
check("one sample is called out", has(oneSample, "AVRO_ONE_SAMPLE"));
const notJson = analyzeJsonToAvro({ samples: "{", ...OPTIONS });
same("bad JSON is a failing verdict", notJson.verdict.ok, false);

// ---------------------------------------------------------------------------
// 7. JSON Schema to Avro
// ---------------------------------------------------------------------------

const jsConvert = (document: unknown) =>
  convertJsonSchema(document as Record<string, unknown>, { recordName: "Order", namespace: "com.acme" });

const required = jsConvert({
  type: "object",
  properties: { id: { type: "string" }, note: { type: "string" } },
  required: ["id"],
});
check("a required property is not nullable", JSON.stringify(required.schema).includes('{"name":"id","type":"string"}'), JSON.stringify(required.schema));
check(
  "an optional property becomes a nullable union with a default",
  JSON.stringify(required.schema).includes('"type":["null","string"],"default":null'),
  JSON.stringify(required.schema),
);

const integer = jsConvert({ type: "object", properties: { n: { type: "integer" } }, required: ["n"] });
check("an unbounded integer becomes a long", JSON.stringify(integer.schema).includes('"long"'));
const bounded = jsConvert({ type: "object", properties: { n: { type: "integer", maximum: 100 } }, required: ["n"] });
check("a bounded one becomes an int", JSON.stringify(bounded.schema).includes('"int"'));

const dated = jsConvert({ type: "object", properties: { at: { type: "string", format: "date-time" } }, required: ["at"] });
check("date-time becomes timestamp-millis", JSON.stringify(dated.schema).includes("timestamp-millis"));

const enumOk = jsConvert({ type: "object", properties: { s: { enum: ["NEW", "DONE"] } }, required: ["s"] });
check("an enum of legal names becomes an Avro enum", JSON.stringify(enumOk.schema).includes('"type":"enum"'));
const enumBad = jsConvert({ type: "object", properties: { s: { enum: ["in-progress", "done"] } }, required: ["s"] });
check("an enum with illegal symbols becomes a string", enumBad.guesses.some((g) => g.id === "JS_ENUM_NOT_NAMES"));

const constrained = jsConvert({ type: "object", properties: { s: { type: "string", minLength: 3, pattern: "^a" } }, required: ["s"] });
check("dropped constraints are listed", constrained.guesses.some((g) => g.id === "JS_CONSTRAINTS_DROPPED"));

const tuple = jsConvert({ type: "object", properties: { t: { type: "array", items: [{ type: "string" }, { type: "integer" }] } }, required: ["t"] });
check("a tuple is refused rather than approximated", tuple.guesses.some((g) => g.id === "JS_TUPLE"));

const openMap = jsConvert({ type: "object", properties: { m: { type: "object", additionalProperties: { type: "string" } } }, required: ["m"] });
check("additionalProperties alone becomes a map", JSON.stringify(openMap.schema).includes('"type":"map"'));

const anything = jsConvert({ type: "object", properties: { x: {} }, required: ["x"] });
check("a property with no type is a high finding", anything.guesses.some((g) => g.id === "JS_ANY" && g.severity === "high"));

const withRef = jsConvert({
  type: "object",
  properties: { inner: { $ref: "#/definitions/Inner" } },
  required: ["inner"],
  definitions: { Inner: { type: "object", properties: { x: { type: "string" } }, required: ["x"] } },
});
check("a local $ref is followed", JSON.stringify(withRef.schema).includes('"name":"inner"'));
const cycle = jsConvert({
  type: "object",
  properties: { next: { $ref: "#/definitions/Node" } },
  required: ["next"],
  definitions: { Node: { type: "object", properties: { next: { $ref: "#/definitions/Node" } }, required: ["next"] } },
});
check("a $ref cycle is cut and reported rather than followed", cycle.guesses.some((g) => g.id === "JS_REF_CYCLE"));
const missingRef = jsConvert({ type: "object", properties: { x: { $ref: "#/nope" } }, required: ["x"] });
check("an unresolvable $ref is critical", missingRef.guesses.some((g) => g.id === "JS_REF_MISSING" && g.severity === "critical"));

const allOf = jsConvert({ allOf: [{ type: "object", properties: { a: { type: "string" } }, required: ["a"] }, { type: "object", properties: { b: { type: "string" } } }] });
check("allOf is reported as unconvertible", allOf.guesses.some((g) => g.id === "JS_ALLOF"));

const collapsed = jsConvert({ type: "object", properties: { v: { oneOf: [{ type: "string" }, { type: "string", format: "hostname" }] } }, required: ["v"] });
check("two branches that become the same Avro type are reported", collapsed.guesses.some((g) => g.id === "JS_UNION_COLLAPSED"));

let convertedParse = 0;
const JSON_SCHEMAS: unknown[] = [
  { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
  { type: "object", properties: { a: { type: ["string", "null"] } } },
  { type: "array", items: { type: "string" } },
  { type: "string" },
  {},
  { type: "object" },
  { type: "object", properties: { "bad-name": { type: "string" } } },
  { type: "object", properties: { a: { enum: ["A", "B"] }, b: { enum: ["A", "B"] } }, required: ["a", "b"] },
  { type: "object", properties: { nested: { type: "object", properties: { x: { type: "number" } } } } },
];
for (const document of JSON_SCHEMAS) {
  const result = jsConvert(document);
  const parsed = parseAvroSchema(JSON.stringify(result.schema));
  if (parsed.ok) {
    convertedParse += 1;
  } else {
    failures.push(`a converted schema did not parse for ${JSON.stringify(document).slice(0, 60)}\n       ${parsed.error.path} ${parsed.error.message}`);
  }
}
same("every converted schema parses", convertedParse, JSON_SCHEMAS.length);

const jsAnalysis = analyzeJsonSchemaToAvro({ document: '{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]}', recordName: "Order", namespace: "com.acme" });
same("the JSON Schema converter passes on a clean document", jsAnalysis.verdict.ok, true);
const notASchema = analyzeJsonSchemaToAvro({ document: "[1,2]", recordName: "Order", namespace: "" });
same("an array is not a JSON Schema", notASchema.verdict.ok, false);

// ---------------------------------------------------------------------------
// 8. Sample data
// ---------------------------------------------------------------------------

const SAMPLE_TARGET = `{"type":"record","name":"s.Order","fields":[
  {"name":"id","type":"string"},
  {"name":"qty","type":"int"},
  {"name":"at","type":{"type":"long","logicalType":"timestamp-millis"}},
  {"name":"state","type":{"type":"enum","name":"s.State","symbols":["NEW","DONE"],"default":"NEW"}},
  {"name":"tags","type":{"type":"array","items":"string"}},
  {"name":"note","type":["null","string"],"default":null}
]}`;

const samples = analyzeSampleData({ schema: SAMPLE_TARGET, count: 3, format: "avro", fillOptional: false });
same("the generator produces the asked-for number of records", (samples.formatted ?? "").split("\n").length, 3);
same("and passes, because every record was serialized first", samples.verdict.ok, true);
check("the shape caveat is attached", has(samples, "AVRO_SAMPLE_IS_SHAPE"));

const again = analyzeSampleData({ schema: SAMPLE_TARGET, count: 3, format: "avro", fillOptional: false });
same("the same schema gives the same records, every time", samples.formatted, again.formatted);

// Self-consistency is not determinism: two calls in the same process agree
// however the values are derived, and mutation testing proved it by changing
// how the seed is built without failing anything. One golden record pins the
// actual values, so a change to the generator is a deliberate change rather
// than a silent one. Brittle on purpose: this is the page's own claim that the
// output moves only when the schema does.
const golden = analyzeSampleData({
  schema: '{"type":"record","name":"g.G","fields":[{"name":"id","type":"string"},{"name":"n","type":"int"}]}',
  count: 1,
  format: "plain",
  fillOptional: false,
});
// The values are arbitrary by design, so this expectation is measured rather
// than derived: what it asserts is not that "bravo-1" is correct, it is that
// the output does not move unless somebody means it to.
same("the generated values themselves are pinned", golden.formatted, '{"id":"bravo-1","n":330}');

const plainSamples = analyzeSampleData({ schema: SAMPLE_TARGET, count: 1, format: "plain", fillOptional: false });
check("the plain form warns that the console producer will not take it", has(plainSamples, "AVRO_SAMPLE_PLAIN"));
// With every optional left null the two forms are byte for byte identical,
// because a null union branch is written bare in both. They only diverge once a
// union carries a value, which is exactly the point the tool is making.
same(
  "with every optional null, the two forms are the same document",
  plainSamples.formatted,
  analyzeSampleData({ schema: SAMPLE_TARGET, count: 1, format: "avro", fillOptional: false }).formatted,
);
check(
  "and they differ as soon as a union carries a value",
  analyzeSampleData({ schema: SAMPLE_TARGET, count: 1, format: "plain", fillOptional: true }).formatted !==
    analyzeSampleData({ schema: SAMPLE_TARGET, count: 1, format: "avro", fillOptional: true }).formatted,
);

const filled = analyzeSampleData({ schema: SAMPLE_TARGET, count: 1, format: "plain", fillOptional: true });
check("filling optionals puts a value in the nullable field", !(filled.formatted ?? "").includes('"note": null'), filled.formatted ?? "");

const recursiveSamples = analyzeSampleData({
  schema: '{"type":"record","name":"r.Node","fields":[{"name":"next","type":["null","r.Node"],"default":null}]}',
  count: 1,
  format: "plain",
  fillOptional: true,
});
same("a recursive schema terminates rather than generating forever", recursiveSamples.verdict.ok, true);

// The whole loop: infer a schema from data, generate data from that schema, and
// check the generated data serializes. Three tools, one contract between them.
const inferred = inferSchema([{ id: "a", qty: 2 }, { id: "b", qty: 3, extra: "x" }], OPTIONS);
const roundTrip = analyzeSampleData({ schema: JSON.stringify(inferred.schema), count: 2, format: "avro", fillOptional: true });
same("a schema inferred from data can generate data", roundTrip.verdict.ok, true);

// ---------------------------------------------------------------------------
// 9. Contract: every analyzer returns a verdict rather than throwing
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  "   ",
  "null",
  "[]",
  "{}",
  "not json at all",
  '{"type":"record"}',
  '"\u0000"',
  "[".repeat(200),
  JSON.stringify({ type: "record", name: "R", fields: [{ name: "a", type: "int" }] }),
];

let survived = 0;
for (const input of HOSTILE) {
  const attempts: Array<() => AnalysisResult> = [
    () => analyzeAvroSchema(input),
    () => analyzeCompatibility({ registered: input, proposed: input, mode: "FULL_TRANSITIVE" }),
    () => analyzeSchemaDiff({ before: input, after: ORDER }),
    () => analyzeAvroBinary({ schema: input, payload: input, stripWireHeader: "auto" }),
    () => analyzeAvroJson({ schema: input, document: input, direction: "auto" }),
    () => analyzeJsonToAvro({ samples: input, ...OPTIONS }),
    () => analyzeJsonSchemaToAvro({ document: input, recordName: "R", namespace: "" }),
    () => analyzeSampleData({ schema: input, count: 2, format: "avro", fillOptional: false }),
  ];
  for (const attempt of attempts) {
    try {
      const result = attempt();
      if (typeof result.verdict.title === "string" && Array.isArray(result.findings)) survived += 1;
      else failures.push(`an analyzer returned something that is not a result for ${JSON.stringify(input).slice(0, 30)}`);
    } catch (error) {
      failures.push(`an analyzer threw on ${JSON.stringify(input).slice(0, 30)}\n       ${String(error)}`);
    }
  }
}
same("every analyzer returns a verdict on every hostile input", survived, HOSTILE.length * 8);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} avro tool checks passed`
    : `${pass}/${pass + failures.length} avro tool checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
