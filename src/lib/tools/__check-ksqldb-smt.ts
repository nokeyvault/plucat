// Harness for the ksqlDB statement builder and the SMT predicate tester.
//
// The load-bearing assertions here are the ones that encode a rule the tool
// exists to teach, because those are the ones a plausible-looking edit breaks:
//
//   1. **`TopicNameMatches` is a FULL match.** Java anchors the whole string,
//      JavaScript's `test` does not, so `orders` must NOT match `orders-eu`.
//      Getting this wrong gives the opposite answer on a very common pattern.
//   2. **`negate` inverts the GATE.** With `negate=true` the transform runs
//      when the predicate does not match. The English reading is backwards.
//   3. **A tombstone is a null VALUE.** Not an empty value, and nothing to do
//      with the key.
//   4. **A stream-stream join must carry WITHIN**, and the generator must emit
//      it, and its own check must catch it if it does not.
//   5. **Every generated statement passes the generator's own check**, which is
//      the rule every generator on this site follows.
//
// Run:
//   npx esbuild src/lib/tools/__check-ksqldb-smt.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ksql.mjs" \
//     && node "$TEMP/ksql.mjs"

import {
  DEFAULT_KSQL_SPEC,
  analyzeKsql,
  generateKsql,
  isStreamStreamJoin,
  ksqlNotes,
  type KsqlSpec,
} from "./ksqldb-query";
import {
  analyzeSmtPredicates,
  evaluatePredicate,
  javaFullMatch,
  parsePredicateConfig,
  parseRecordSpec,
} from "./kafka-smt-predicate";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

const spec = (overrides: Partial<KsqlSpec> = {}): KsqlSpec => ({ ...DEFAULT_KSQL_SPEC, ...overrides });

// ---------------------------------------------------------------------------
// 1. TopicNameMatches is a FULL match
// ---------------------------------------------------------------------------

same("a pattern matching the whole name matches", javaFullMatch("orders", "orders").matched, true);
same("a prefix does NOT match, because Java anchors", javaFullMatch("orders", "orders-eu").matched, false);
same("a suffix does not match either", javaFullMatch("eu", "orders-eu").matched, false);
same("an explicit wildcard does match", javaFullMatch("orders.*", "orders-eu").matched, true);
same("an alternation is anchored as a whole", javaFullMatch("a|b", "ab").matched, false);
same("and each branch still matches on its own", javaFullMatch("a|b", "a").matched, true);
same("an anchored pattern is not double-anchored into nonsense", javaFullMatch("^orders$", "orders").matched, true);
check("an invalid regex is reported rather than thrown", javaFullMatch("[", "x").error !== undefined);

// ---------------------------------------------------------------------------
// 2. negate inverts the GATE
// ---------------------------------------------------------------------------

const PREDICATE_CONFIG = `transforms=drop
transforms.drop.type=org.apache.kafka.connect.transforms.Filter
transforms.drop.predicate=isTombstone
transforms.drop.negate=true
predicates=isTombstone
predicates.isTombstone.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone
`;

{
  const specs = parsePredicateConfig(PREDICATE_CONFIG);
  same("the predicate is read", specs.length, 1);
  same("with its type recognised", specs[0]!.known, "RecordIsTombstone");
  same("and its gating transform found", specs[0]!.usedBy[0]!.alias, "drop");
  same("with negate read", specs[0]!.usedBy[0]!.negate, true);

  // A tombstone: the predicate matches, so with negate the transform is SKIPPED.
  const tombstone = evaluatePredicate(specs[0]!, parseRecordSpec("topic: t\nvalue: null"));
  same("a tombstone matches RecordIsTombstone", tombstone.matched, true);
  same(
    "and with negate=true the gated transform is SKIPPED",
    tombstone.gates[0]!.runs,
    false,
  );

  // A normal record: predicate does not match, so with negate the transform RUNS.
  const normal = evaluatePredicate(specs[0]!, parseRecordSpec("topic: t\nvalue: hello"));
  same("a normal record does not match", normal.matched, false);
  same("and with negate=true the gated transform RUNS", normal.gates[0]!.runs, true);
}

{
  // The same config without negate, which is the opposite behaviour.
  const specs = parsePredicateConfig(PREDICATE_CONFIG.replace("transforms.drop.negate=true\n", ""));
  const tombstone = evaluatePredicate(specs[0]!, parseRecordSpec("topic: t\nvalue: null"));
  same("without negate a matching predicate RUNS the transform", tombstone.gates[0]!.runs, true);
  const normal = evaluatePredicate(specs[0]!, parseRecordSpec("topic: t\nvalue: x"));
  same("and a non-matching one skips it", normal.gates[0]!.runs, false);
}

// ---------------------------------------------------------------------------
// 3. A tombstone is a null VALUE
// ---------------------------------------------------------------------------

const tombstoneSpec = parsePredicateConfig(
  "predicates=t\npredicates.t.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone",
)[0]!;

same("null value is a tombstone", evaluatePredicate(tombstoneSpec, parseRecordSpec("value: null")).matched, true);
same("NULL in capitals too", evaluatePredicate(tombstoneSpec, parseRecordSpec("value: NULL")).matched, true);
same("an EMPTY value is NOT a tombstone", evaluatePredicate(tombstoneSpec, parseRecordSpec("value:")).matched, false);
same("an absent value line is not one either", evaluatePredicate(tombstoneSpec, parseRecordSpec("topic: t")).matched, false);
same("a null KEY is irrelevant", evaluatePredicate(tombstoneSpec, parseRecordSpec("key: null\nvalue: x")).matched, false);
same("and the string 'null ' with space still counts", evaluatePredicate(tombstoneSpec, parseRecordSpec("value:  null  ")).matched, true);

// ---------------------------------------------------------------------------
// 4. HasHeaderKey looks at presence, not value
// ---------------------------------------------------------------------------

const headerSpec = parsePredicateConfig(
  "predicates=h\npredicates.h.type=org.apache.kafka.connect.transforms.predicates.HasHeaderKey\npredicates.h.name=trace-id",
)[0]!;

same("a present header matches", evaluatePredicate(headerSpec, parseRecordSpec("header.trace-id: abc")).matched, true);
same("an EMPTY header value still matches, because presence is what counts", evaluatePredicate(headerSpec, parseRecordSpec("header.trace-id:")).matched, true);
same("a missing header does not", evaluatePredicate(headerSpec, parseRecordSpec("header.other: abc")).matched, false);
same("header names are case-sensitive", evaluatePredicate(headerSpec, parseRecordSpec("header.Trace-Id: abc")).matched, false);

// ---------------------------------------------------------------------------
// 5. The predicate analyzer
// ---------------------------------------------------------------------------

{
  const result = analyzeSmtPredicates({ config: PREDICATE_CONFIG, record: "topic: t\nvalue: null" });
  check("a tombstone gets a matching verdict", result.verdict.title.includes("matches"), result.verdict.title);
  const ids = result.findings.map((f) => f.id);
  check("and the negate reading is spelled out", ids.includes("SMT005"), ids.join(","));
  check("the output shows the gate outcome", (result.formatted ?? "").includes("skipped"), result.formatted);
}
{
  const ids = analyzeSmtPredicates({
    config: "predicates=p\npredicates.p.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone",
    record: "topic: t",
  }).findings.map((f) => f.id);
  check("a predicate gating nothing is reported", ids.includes("SMT004"), ids.join(","));
}
{
  const ids = analyzeSmtPredicates({
    config: "predicates=p\npredicates.p.type=org.apache.kafka.connect.transforms.predicates.TopicNameMatches",
    record: "topic: t",
  }).findings.map((f) => f.id);
  check("TopicNameMatches with no pattern is reported", ids.includes("SMT003"), ids.join(","));
}
{
  const ids = analyzeSmtPredicates({
    config: "predicates=p\npredicates.p.type=com.acme.MyPredicate",
    record: "topic: t",
  }).findings.map((f) => f.id);
  check("a custom predicate class is reported as unevaluable", ids.includes("SMT002"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 6. ksqlDB: a stream-stream join must carry WITHIN
// ---------------------------------------------------------------------------

{
  const streamStream = spec({
    sourceKind: "STREAM", joinKind: "INNER", joinKind2: "STREAM",
    groupBy: "", windowKind: "none", targetKind: "STREAM",
  });
  check("a stream-stream join is recognised", isStreamStreamJoin(streamStream));
  const sql = generateKsql(streamStream);
  check("and the generated statement carries WITHIN", sql.includes("WITHIN"), sql);
  same("so its own check passes", analyzeKsql(sql, streamStream).filter((f) => f.severity === "critical").length, 0);
}
{
  const streamTable = spec({ sourceKind: "STREAM", joinKind: "INNER", joinKind2: "TABLE", groupBy: "", targetKind: "STREAM" });
  check("a stream-table join is not a stream-stream one", !isStreamStreamJoin(streamTable));
  check("and carries no WITHIN", !generateKsql(streamTable).includes("WITHIN"), generateKsql(streamTable));
}
{
  // The check must catch a missing WITHIN, or it is not checking anything.
  const streamStream = spec({ sourceKind: "STREAM", joinKind: "INNER", joinKind2: "STREAM", groupBy: "", targetKind: "STREAM" });
  const stripped = generateKsql(streamStream).replace(/\n\s*WITHIN[^\n]*/g, "");
  const ids = analyzeKsql(stripped, streamStream).map((f) => f.id);
  check("removing WITHIN is caught by the tool's own check", ids.includes("KSQL002"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 7. ksqlDB: every generated statement passes its own check
// ---------------------------------------------------------------------------

const SPECS: Array<[string, KsqlSpec]> = [
  ["default aggregate", spec()],
  ["plain projection", spec({ groupBy: "", columns: "*", targetKind: "STREAM" })],
  ["tumbling window", spec({ windowKind: "TUMBLING" })],
  ["hopping window", spec({ windowKind: "HOPPING" })],
  ["session window", spec({ windowKind: "SESSION" })],
  ["emit final", spec({ windowKind: "TUMBLING", emitFinal: true })],
  ["inner join", spec({ joinKind: "INNER", groupBy: "", targetKind: "STREAM" })],
  ["left join", spec({ joinKind: "LEFT", groupBy: "", targetKind: "STREAM" })],
  ["stream-stream join", spec({ joinKind: "INNER", joinKind2: "STREAM", groupBy: "", targetKind: "STREAM" })],
  ["pull query", spec({ shape: "select", sourceKind: "TABLE", emitChanges: false, groupBy: "" })],
  ["push query", spec({ shape: "select", emitChanges: true, groupBy: "" })],
  ["partition by", spec({ partitionBy: "customer_id", groupBy: "", targetKind: "STREAM" })],
  ["with where", spec({ where: "amount > 100" })],
  ["with having", spec({ havingClause: "COUNT(*) > 5" })],
  ["json format", spec({ valueFormat: "JSON", keyFormat: "JSON" })],
  ["timestamp column", spec({ timestampColumn: "event_time" })],
];

let clean = 0;
for (const [name, candidate] of SPECS) {
  const sql = generateKsql(candidate);
  const critical = analyzeKsql(sql, candidate).filter((f) => f.severity === "critical");
  if (critical.length === 0) clean += 1;
  else failures.push(`generated statement fails its own check: ${name}\n       ${critical.map((f) => f.title).join("; ")}\n       ${sql}`);
}
same("every generated statement passes the tool's own check", clean, SPECS.length);

let terminated = 0;
for (const [, candidate] of SPECS) {
  if (generateKsql(candidate).trimEnd().endsWith(";")) terminated += 1;
}
same("and every one ends with a semicolon", terminated, SPECS.length);

// ---------------------------------------------------------------------------
// 8. ksqlDB: the rules the checks encode
// ---------------------------------------------------------------------------

{
  const pullFromStream = spec({ shape: "select", sourceKind: "STREAM", emitChanges: false, groupBy: "" });
  const ids = analyzeKsql(generateKsql(pullFromStream), pullFromStream).map((f) => f.id);
  check("a pull query against a stream is refused", ids.includes("KSQL003"), ids.join(","));
}
{
  const streamAggregate = spec({ targetKind: "STREAM", groupBy: "customer_id" });
  const ids = analyzeKsql(generateKsql(streamAggregate), streamAggregate).map((f) => f.id);
  check("CREATE STREAM with a GROUP BY is refused", ids.includes("KSQL005"), ids.join(","));
}
{
  const havingNoGroup = spec({ groupBy: "", havingClause: "COUNT(*) > 1", targetKind: "STREAM" });
  const ids = analyzeKsql(generateKsql(havingNoGroup), havingNoGroup).map((f) => f.id);
  check("HAVING with no GROUP BY is refused", ids.includes("KSQL006"), ids.join(","));
}
{
  const finalNoWindow = spec({ emitFinal: true, windowKind: "none", shape: "select", emitChanges: true, groupBy: "" });
  const ids = analyzeKsql(generateKsql(finalNoWindow), finalNoWindow).map((f) => f.id);
  check("EMIT FINAL with no window is refused", ids.includes("KSQL004"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 9. ksqlDB: the generated text says the right things
// ---------------------------------------------------------------------------

{
  // A persistent query is a push query whatever the checkbox says, so the
  // EMIT CHANGES must survive `emitChanges: false`. Without this the assertion
  // below passes on the default spec, where the flag is true anyway, and a
  // mutation removing the forcing survives.
  const forced = generateKsql(spec({ shape: "create", emitChanges: false }));
  check(
    "a CREATE emits EMIT CHANGES even when the flag is off, because it is always a push query",
    forced.includes("EMIT CHANGES"),
    forced,
  );
  const adHoc = generateKsql(spec({ shape: "select", emitChanges: false, sourceKind: "TABLE", groupBy: "" }));
  check(
    "while an ad hoc query with the flag off is a pull query and emits nothing",
    !adHoc.includes("EMIT"),
    adHoc,
  );
}
{
  const sql = generateKsql(spec());
  check("a CREATE always emits EMIT CHANGES", sql.includes("EMIT CHANGES"), sql);
  check("and always writes KEY_FORMAT", sql.includes("KEY_FORMAT="), sql);
  check("and PARTITIONS and REPLICAS", sql.includes("PARTITIONS=6") && sql.includes("REPLICAS=3"), sql);
}
{
  const hopping = generateKsql(spec({ windowKind: "HOPPING" }));
  check("a hopping window has both SIZE and ADVANCE BY", hopping.includes("SIZE") && hopping.includes("ADVANCE BY"), hopping);
  const session = generateKsql(spec({ windowKind: "SESSION" }));
  check("a session window uses GAP rather than SIZE", session.includes("GAP") && !session.includes("SIZE"), session);
}
{
  const notes = ksqlNotes(spec({ keyFormat: "KAFKA", valueFormat: "AVRO" }));
  check("the KEY_FORMAT default trap is noted", notes.some((n) => n.includes("KEY_FORMAT is KAFKA")), notes.join(" | "));
  const matching = ksqlNotes(spec({ keyFormat: "AVRO", valueFormat: "AVRO" }));
  check("and not noted when they agree", !matching.some((n) => n.includes("KEY_FORMAT is KAFKA")));
}
{
  const notes = ksqlNotes(spec({ partitionBy: "customer_id" }));
  check("PARTITION BY is noted as a repartition", notes.some((n) => n.includes("repartition")), notes.join(" | "));
}
{
  // An identifier needing quoting must be quoted, or ksqlDB upper-cases it.
  const sql = generateKsql(spec({ sourceName: "orders-eu" }));
  check("a name with a hyphen is back-quoted", sql.includes("`orders-eu`"), sql);
  const plain = generateKsql(spec({ sourceName: "orders" }));
  check("and a plain one is not", !plain.includes("`orders`"), plain);
}

// ---------------------------------------------------------------------------
// 10. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE_CONFIG = [
  "", "   ", "predicates=", "predicates=a", "predicates=a\npredicates.a.type=",
  "predicates=a,a,a\npredicates.a.type=org.apache.kafka.connect.transforms.predicates.HasHeaderKey",
  "predicates=p\npredicates.p.type=org.apache.kafka.connect.transforms.predicates.TopicNameMatches\npredicates.p.pattern=[",
  "predicates=" + "x,".repeat(500),
  "not a config at all",
];
let survivedSmt = 0;
for (const config of HOSTILE_CONFIG) {
  for (const record of ["", "topic: t", "value: null", "garbage", "header.: x"]) {
    try {
      const result = analyzeSmtPredicates({ config, record });
      if (typeof result.verdict.ok === "boolean") survivedSmt += 1;
    } catch (error) {
      failures.push(`hostile predicate input threw: ${JSON.stringify(config.slice(0, 30))}\n       ${String(error)}`);
    }
  }
}
same("every hostile predicate input returns a verdict", survivedSmt, HOSTILE_CONFIG.length * 5);

const HOSTILE_SPECS: KsqlSpec[] = [
  spec({ sourceName: "", targetName: "", columns: "", groupBy: "" }),
  spec({ sourceName: "a b c", targetName: "1bad" }),
  spec({ columns: "*".repeat(5000) }),
  spec({ partitions: 0, replicas: 0 }),
  spec({ windowKind: "HOPPING", windowSize: "", windowAdvance: "" }),
  spec({ joinKind: "FULL", joinKind2: "STREAM", joinOn: "" }),
];
let survivedKsql = 0;
for (const candidate of HOSTILE_SPECS) {
  try {
    const sql = generateKsql(candidate);
    analyzeKsql(sql, candidate);
    ksqlNotes(candidate);
    survivedKsql += 1;
  } catch (error) {
    failures.push(`hostile ksql spec threw\n       ${String(error)}`);
  }
}
same("every hostile ksql spec generates without throwing", survivedKsql, HOSTILE_SPECS.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} ksqldb and smt checks passed`
    : `${pass}/${pass + failures.length} ksqldb and smt checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
