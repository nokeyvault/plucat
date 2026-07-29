// Harness for Avro schema resolution, the Confluent compatibility levels and
// the structural diff.
//
// Every expectation was written from the specification's Schema Resolution
// section and from what the Schema Registry documents about its levels, before
// the implementation was read back. That matters more here than anywhere else
// in this repo: a compatibility checker that is confidently wrong tells somebody
// a deploy is safe, and the failure lands on a consumer at three in the morning
// rather than on the page.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. the direction                BACKWARD makes the NEW schema the reader.
//                                    Reading it the other way inverts every
//                                    answer, and the two are symmetrical enough
//                                    that a wrong implementation looks right on
//                                    half the cases
//   2. defaults                     adding a field with a default is safe and
//                                    without one is not, which is the whole of
//                                    backward compatibility
//   3. promotion is one-way         int to long resolves, long to int does not,
//                                    string and bytes go both ways
//   4. enum defaults                a reader's own default is what saves it
//                                    from a symbol it does not know, so it has
//                                    to be added before the symbol, not with it
//   5. union widening               adding a branch is backward-safe and never
//                                    forward-safe, and removing one is the
//                                    reverse
//   6. the short-name rule          Avro compares short names, so a namespace
//                                    move passes the registry and breaks
//                                    everything downstream
//   7. transitive                   a chain of individually safe versions can
//                                    leave version 1 unreadable, which is the
//                                    entire reason the transitive levels exist
//   8. the diff agrees with the     two implementations of the same rules,
//      checker                       cross-checked against each other
//
// Run:
//   npx esbuild src/lib/tools/__check-avro-compat.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/avro-compat.mjs" \
//     && node "$TEMP/avro-compat.mjs"

import { parseAvroSchema, type AvroParse } from "./avro-schema";
import {
  checkCompatibility,
  checkReaderWriter,
  diffSchemas,
  type ChangeImpact,
  type CompatMode,
  type IncompatibilityType,
} from "./avro-compat";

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

const parse = (src: string): AvroParse => {
  const result = parseAvroSchema(src);
  if (!result.ok) throw new Error(`the harness's own schema did not parse: ${result.error.message} at ${result.error.path}`);
  return result;
};

const record = (fields: string, name = "com.acme.Order"): AvroParse =>
  parse(`{"type":"record","name":"${name}","fields":[${fields}]}`);

/** Can a reader on `reader` read data written with `writer`? */
const reads = (reader: AvroParse, writer: AvroParse): IncompatibilityType[] =>
  checkReaderWriter(
    { schema: reader.schema, registry: reader.registry },
    { schema: writer.schema, registry: writer.registry },
  ).map((item) => item.type);

const compatible = (reader: AvroParse, writer: AvroParse): boolean => reads(reader, writer).length === 0;

const verdict = (registered: AvroParse[], proposed: AvroParse, mode: CompatMode): boolean =>
  checkCompatibility(registered, proposed, mode).compatible;

const impactOf = (before: AvroParse, after: AvroParse, id: string): ChangeImpact | "(absent)" =>
  diffSchemas(before, after).find((change) => change.id === id)?.impact ?? "(absent)";

// ---------------------------------------------------------------------------
// 1. The identity case, and the direction
// ---------------------------------------------------------------------------

const v1 = record('{"name":"id","type":"string"}');
const v1Again = record('{"name":"id","type":"string"}');
check("a schema reads its own data", compatible(v1, v1Again));
same("and the diff of a schema against itself is empty", diffSchemas(v1, v1Again).length, 0);

// A field added with a default. The new schema is the reader for BACKWARD, and
// the default is what it substitutes for records written before the field.
const withDefault = record('{"name":"id","type":"string"},{"name":"note","type":"string","default":""}');
check("a new schema with a defaulted field reads old data", compatible(withDefault, v1));
check("and an old schema reads data from the new one", compatible(v1, withDefault));
same("BACKWARD accepts it", verdict([v1], withDefault, "BACKWARD"), true);
same("FORWARD accepts it", verdict([v1], withDefault, "FORWARD"), true);
same("FULL accepts it", verdict([v1], withDefault, "FULL"), true);

// The same change without a default, which is the case everybody meets first.
const noDefault = record('{"name":"id","type":"string"},{"name":"note","type":"string"}');
same(
  "a field added with no default is the missing-default incompatibility",
  reads(noDefault, v1).join(","),
  "READER_FIELD_MISSING_DEFAULT_VALUE",
);
same("BACKWARD rejects it", verdict([v1], noDefault, "BACKWARD"), false);
// And the direction is not symmetrical: the old consumer is entirely happy,
// because it never looks for a field it does not know about.
same("FORWARD accepts it", verdict([v1], noDefault, "FORWARD"), true);
same("FULL rejects it", verdict([v1], noDefault, "FULL"), false);

// Removal is the mirror image, and the default on the *old* schema is what
// decides the forward direction.
const removedWithDefault = record('{"name":"id","type":"string"}');
same("removing a field that had a default is safe both ways", verdict([withDefault], removedWithDefault, "FULL"), true);
same("removing a field that had no default breaks FORWARD", verdict([noDefault], removedWithDefault, "FORWARD"), false);
same("and is still fine BACKWARD", verdict([noDefault], removedWithDefault, "BACKWARD"), true);

// ---------------------------------------------------------------------------
// 2. Type promotion, which only widens
// ---------------------------------------------------------------------------

const asInt = record('{"name":"n","type":"int"}');
const asLong = record('{"name":"n","type":"long"}');
const asFloat = record('{"name":"n","type":"float"}');
const asDouble = record('{"name":"n","type":"double"}');
const asString = record('{"name":"n","type":"string"}');
const asBytes = record('{"name":"n","type":"bytes"}');

check("a long reader reads int data", compatible(asLong, asInt));
check("an int reader does not read long data", !compatible(asInt, asLong));
check("a float reader reads int and long data", compatible(asFloat, asInt) && compatible(asFloat, asLong));
check("a double reader reads float data", compatible(asDouble, asFloat));
check("a float reader does not read double data", !compatible(asFloat, asDouble));
check("string and bytes resolve both ways", compatible(asString, asBytes) && compatible(asBytes, asString));
check("an int reader does not read string data", !compatible(asInt, asString));
same("and says so as a type mismatch", reads(asInt, asString).join(","), "TYPE_MISMATCH");

same("int to long breaks FORWARD only", verdict([asInt], asLong, "BACKWARD"), true);
same("int to long is not FORWARD compatible", verdict([asInt], asLong, "FORWARD"), false);
same("long to int breaks BACKWARD", verdict([asLong], asInt, "BACKWARD"), false);

// ---------------------------------------------------------------------------
// 3. Unions
// ---------------------------------------------------------------------------

const plain = record('{"name":"note","type":"string"}');
const nullable = record('{"name":"note","type":["null","string"],"default":null}');

// Making a field nullable is backward safe: the reader's union has a branch
// that accepts everything the old writer could produce.
check("a nullable reader reads non-null data", compatible(nullable, plain));
check("a non-null reader cannot read data that might be null", !compatible(plain, nullable));
// Reported as a type mismatch rather than a missing branch, and that is Avro's
// own answer: when the writer is a union and the reader is not, every branch is
// checked against the reader, so the failure is null against string.
same("and it is reported per branch, as a type mismatch", reads(plain, nullable).join(","), "TYPE_MISMATCH");

const threeWay = record('{"name":"note","type":["null","string","int"],"default":null}');
check("widening a union is backward safe", compatible(threeWay, nullable));
check("narrowing it is not", !compatible(nullable, threeWay));
same(
  "and a lost branch is named as one",
  reads(nullable, threeWay).join(","),
  "MISSING_UNION_BRANCH",
);

// A branch that fails should not report the failures of the branches that were
// simply the wrong ones, or every union looks broken several ways at once.
same("a union reports one incompatibility, not one per branch", reads(nullable, threeWay).length, 1);

// ---------------------------------------------------------------------------
// 4. Enums
// ---------------------------------------------------------------------------

const enumOld = record('{"name":"state","type":{"type":"enum","name":"com.acme.State","symbols":["NEW","DONE"]}}');
const enumNew = record('{"name":"state","type":{"type":"enum","name":"com.acme.State","symbols":["NEW","DONE","HELD"]}}');
const enumOldWithDefault = record(
  '{"name":"state","type":{"type":"enum","name":"com.acme.State","symbols":["NEW","DONE"],"default":"NEW"}}',
);

check("a reader that knows every symbol is fine", compatible(enumNew, enumOld));
check("a reader missing a symbol is not", !compatible(enumOld, enumNew));
same("and it is the missing-symbols incompatibility", reads(enumOld, enumNew).join(","), "MISSING_ENUM_SYMBOLS");
// The escape hatch has to be in the schema the *reader* is already using, which
// is why adding a default at the same time as the symbol does not help anybody.
check("a reader with a default survives an unknown symbol", compatible(enumOldWithDefault, enumNew));
same("so adding a symbol breaks FORWARD without a default", verdict([enumOld], enumNew, "FORWARD"), false);
same("and does not with one", verdict([enumOldWithDefault], enumNew, "FORWARD"), true);

// ---------------------------------------------------------------------------
// 5. Names, and the short-name rule
// ---------------------------------------------------------------------------

const inV1 = record('{"name":"id","type":"string"}', "com.acme.v1.Order");
const inV2 = record('{"name":"id","type":"string"}', "com.acme.v2.Order");
const renamed = record('{"name":"id","type":"string"}', "com.acme.Invoice");

// Avro compares the short name, so this passes. It is reproduced rather than
// corrected, because a tool that disagrees with the registry it predicts is
// worse than one that reports the surprise.
check("a namespace-only move resolves, because Avro compares short names", compatible(inV2, inV1));
same("so the registry accepts it", verdict([inV1], inV2, "FULL"), true);
same("and the diff calls it out anyway", impactOf(inV1, inV2, "NAMESPACE_CHANGED"), "cosmetic");
check(
  "with a detail that says it passes the check and breaks everything else",
  (diffSchemas(inV1, inV2).find((c) => c.id === "NAMESPACE_CHANGED")?.detail ?? "").includes("passes the check"),
);

check("a genuine rename does not resolve", !compatible(renamed, inV1));
same("and is a name mismatch", reads(renamed, inV1).join(","), "NAME_MISMATCH");

const aliased = parse(
  '{"type":"record","name":"com.acme.Invoice","aliases":["com.acme.v1.Order"],"fields":[{"name":"id","type":"string"}]}',
);
check("a reader alias carries a rename", compatible(aliased, inV1));

const fieldAliased = parse(
  '{"type":"record","name":"com.acme.v1.Order","fields":[{"name":"identifier","type":"string","aliases":["id"]}]}',
);
check("a field alias carries a field rename", compatible(fieldAliased, inV1));
check("and without the alias it is a missing field", !compatible(record('{"name":"identifier","type":"string"}', "com.acme.v1.Order"), inV1));

const fixedOld = record('{"name":"k","type":{"type":"fixed","name":"com.acme.K","size":4}}');
const fixedNew = record('{"name":"k","type":{"type":"fixed","name":"com.acme.K","size":8}}');
same("a fixed that changed size is a size mismatch", reads(fixedNew, fixedOld).join(","), "FIXED_SIZE_MISMATCH");

// ---------------------------------------------------------------------------
// 6. Nested types, arrays, maps and recursion
// ---------------------------------------------------------------------------

const nestedOld = record(
  '{"name":"lines","type":{"type":"array","items":{"type":"record","name":"com.acme.Line","fields":[{"name":"sku","type":"string"}]}}}',
);
const nestedNew = record(
  '{"name":"lines","type":{"type":"array","items":{"type":"record","name":"com.acme.Line","fields":[{"name":"sku","type":"string"},{"name":"qty","type":"int"}]}}}',
);
same(
  "a field added inside an array's item record is found",
  reads(nestedNew, nestedOld).join(","),
  "READER_FIELD_MISSING_DEFAULT_VALUE",
);

const mapOld = record('{"name":"m","type":{"type":"map","values":"int"}}');
const mapNew = record('{"name":"m","type":{"type":"map","values":"long"}}');
check("a map's value type is resolved", compatible(mapNew, mapOld) && !compatible(mapOld, mapNew));

const recursiveA = parse(
  '{"type":"record","name":"n.Node","fields":[{"name":"next","type":["null","n.Node"],"default":null}]}',
);
const recursiveB = parse(
  '{"type":"record","name":"n.Node","fields":[{"name":"next","type":["null","n.Node"],"default":null},{"name":"label","type":"string","default":""}]}',
);
check("a recursive schema terminates", compatible(recursiveA, recursiveA));
check("and resolves against a changed version of itself", compatible(recursiveB, recursiveA));
same("and the diff of one terminates too", diffSchemas(recursiveA, recursiveB).length > 0, true);

// ---------------------------------------------------------------------------
// 7. Transitive, which is the reason those levels exist
// ---------------------------------------------------------------------------

// Version 1 has an int, version 2 drops the field entirely, version 3 brings it
// back as a string with a default. Each step is backward compatible with the
// one before it, and version 3 cannot read version 1's data at all.
const t1 = record('{"name":"a","type":"int"}', "com.acme.T");
const t2 = record("", "com.acme.T");
const t3 = record('{"name":"a","type":"string","default":""}', "com.acme.T");

same("each step is backward compatible with the one before", verdict([t1], t2, "BACKWARD") && verdict([t2], t3, "BACKWARD"), true);
same("so BACKWARD, which looks only at the latest, accepts version 3", verdict([t1, t2], t3, "BACKWARD"), true);
same("and BACKWARD_TRANSITIVE refuses it", verdict([t1, t2], t3, "BACKWARD_TRANSITIVE"), false);

const transitiveReport = checkCompatibility([t1, t2], t3, "BACKWARD_TRANSITIVE");
same("the transitive check looked at both versions", transitiveReport.versionsChecked, 2);
same(
  "and names the version that failed",
  transitiveReport.results.find((r) => r.incompatibilities.length > 0)?.version,
  1,
);

const latestOnly = checkCompatibility([t1, t2], t3, "BACKWARD");
same("the non-transitive check looked at one version", latestOnly.versionsChecked, 1);
same("and it was the latest", latestOnly.results[0].version, 2);

const none = checkCompatibility([t1, t2], t3, "NONE");
same("NONE checks nothing", none.versionsChecked, 0);
same("and accepts everything", none.compatible, true);

same("FULL_TRANSITIVE runs both directions against every version", checkCompatibility([t1, t2], t3, "FULL_TRANSITIVE").results.length, 4);
same("and FULL runs both against one", checkCompatibility([t1, t2], t3, "FULL").results.length, 2);

// ---------------------------------------------------------------------------
// 8. The diff, and its agreement with the checker
// ---------------------------------------------------------------------------

same("a field added with a default is safe", impactOf(v1, withDefault, "FIELD_ADDED"), "safe");
same("a field added without one breaks backward", impactOf(v1, noDefault, "FIELD_ADDED"), "breaks-backward");
same("a field removed that had no default breaks forward", impactOf(noDefault, removedWithDefault, "FIELD_REMOVED"), "breaks-forward");
same("a field removed that had a default is safe", impactOf(withDefault, removedWithDefault, "FIELD_REMOVED"), "safe");
same("int to long breaks forward only", impactOf(asInt, asLong, "PRIMITIVE_CHANGED"), "breaks-forward");
same("long to int breaks backward only", impactOf(asLong, asInt, "PRIMITIVE_CHANGED"), "breaks-backward");
same("string to bytes is safe both ways", impactOf(asString, asBytes, "PRIMITIVE_CHANGED"), "safe");
same("a union branch added breaks forward", impactOf(nullable, threeWay, "UNION_BRANCH_ADDED"), "breaks-forward");
same("a union branch removed breaks backward", impactOf(threeWay, nullable, "UNION_BRANCH_REMOVED"), "breaks-backward");
same("an enum symbol added with no reader default breaks forward", impactOf(enumOld, enumNew, "ENUM_SYMBOL_ADDED"), "breaks-forward");
same("and is safe when the old schema had a default", impactOf(enumOldWithDefault, enumNew, "ENUM_SYMBOL_ADDED"), "safe");
same("a fixed size change breaks both", impactOf(fixedOld, fixedNew, "FIXED_SIZE_CHANGED"), "breaks-both");

const reordered = record('{"name":"note","type":"string","default":""},{"name":"id","type":"string"}');
const inOrder = record('{"name":"id","type":"string"},{"name":"note","type":"string","default":""}');
same("reordering fields is safe", impactOf(inOrder, reordered, "FIELD_ORDER_CHANGED"), "safe");
check("and it really is, by the checker as well", compatible(reordered, inOrder) && compatible(inOrder, reordered));

const documented = record('{"name":"id","type":"string","doc":"the id"}');
same("a documentation change has no wire effect", impactOf(v1, documented, "FIELD_DOC_CHANGED"), "cosmetic");

const logicalBefore = record('{"name":"t","type":"long"}');
const logicalAfter = record('{"name":"t","type":{"type":"long","logicalType":"timestamp-millis"}}');
same("adding a logical type has no wire effect", impactOf(logicalBefore, logicalAfter, "LOGICAL_TYPE_CHANGED"), "cosmetic");
check("and the checker agrees it resolves", compatible(logicalAfter, logicalBefore));

// The cross-check: wherever the diff says a change breaks a direction, the
// checker has to refuse that direction, and wherever it says safe, the checker
// has to accept both. Two implementations of the same rules, so a drift in
// either one shows up here rather than on a page.
const PAIRS: Array<[string, AvroParse, AvroParse]> = [
  ["a defaulted field added", v1, withDefault],
  ["a field added with no default", v1, noDefault],
  ["a field removed with no default", noDefault, removedWithDefault],
  ["int widened to long", asInt, asLong],
  ["long narrowed to int", asLong, asInt],
  ["a union widened", nullable, threeWay],
  ["a union narrowed", threeWay, nullable],
  ["an enum symbol added", enumOld, enumNew],
  ["a fixed resized", fixedOld, fixedNew],
  ["fields reordered", inOrder, reordered],
];
let agreements = 0;
for (const [label, before, after] of PAIRS) {
  const changes = diffSchemas(before, after);
  const worst = changes.map((change) => change.impact);
  const backwardBroken = worst.some((impact) => impact === "breaks-backward" || impact === "breaks-both");
  const forwardBroken = worst.some((impact) => impact === "breaks-forward" || impact === "breaks-both");
  const backwardOk = verdict([before], after, "BACKWARD");
  const forwardOk = verdict([before], after, "FORWARD");
  if (backwardBroken === !backwardOk && forwardBroken === !forwardOk) {
    agreements += 1;
  } else {
    failures.push(
      `the diff and the checker disagree on ${label}\n       diff says backward ${backwardBroken ? "broken" : "fine"}, forward ${forwardBroken ? "broken" : "fine"}; checker says backward ${backwardOk ? "fine" : "broken"}, forward ${forwardOk ? "fine" : "broken"}`,
    );
  }
}
same("the diff and the checker agree on every pair", agreements, PAIRS.length);

// ---------------------------------------------------------------------------
// 9. Hostile input
// ---------------------------------------------------------------------------

const ODD = [
  '"null"',
  '"string"',
  "[]",
  '{"type":"record","name":"E","fields":[]}',
  '{"type":"array","items":{"type":"array","items":{"type":"array","items":"int"}}}',
  '{"type":"record","name":"r.R","fields":[{"name":"self","type":["null","r.R"],"default":null}]}',
];
let survived = 0;
for (const a of ODD) {
  for (const b of ODD) {
    try {
      const left = parseAvroSchema(a);
      const right = parseAvroSchema(b);
      if (left.ok && right.ok) {
        checkReaderWriter({ schema: left.schema, registry: left.registry }, { schema: right.schema, registry: right.registry });
        diffSchemas(left, right);
        checkCompatibility([left], right, "FULL_TRANSITIVE");
      }
      survived += 1;
    } catch (error) {
      failures.push(`comparing ${a} with ${b} threw\n       ${String(error)}`);
    }
  }
}
same("every pair of odd schemas returns rather than throwing", survived, ODD.length * ODD.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} avro compatibility checks passed`
    : `${pass}/${pass + failures.length} avro compatibility checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
