// Harness for the Connect config validator and the group id validator.
//
// The group id half is checkable against Java itself, which is what makes it worth
// asserting hard: String.hashCode has published values for well-known strings, and
// "polygenelubricants" hashes to exactly Integer.MIN_VALUE, which is the one input
// that tells Kafka's masking apart from Math.abs. Getting that wrong would put every
// group whose hash is negative on the wrong coordinator, and nothing about the output
// would look suspicious.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. String.hashCode against published values    including the Aa/BB collision
//   2. Integer.MIN_VALUE through the mask          Math.abs gives 48 and the mask
//                                                   gives 0, so the two are
//                                                   distinguishable on this input
//                                                   and on almost nothing else
//   3. a Filter with no predicate                  drops every record while the
//                                                   connector reports healthy
//   4. a transform configured but not listed       valid, inert and silent
//   5. tolerance=all with no dead letter queue     silent data loss
//   6. no credential value is ever printed         the names are, the values are not
//   7. plugin keys are not called mistakes         they cannot be checked here
//   8. hostile input returns a verdict
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-validate.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/validate.mjs" \
//     && node "$TEMP/validate.mjs"

import {
  analyzeConnectorConfig,
  analyzeGroupIds,
  javaHashCode,
  offsetsPartitionFor,
  parseConnectorConfig,
} from "./kafka-validate";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

const eq = (label: string, actual: number, expected: number) =>
  check(label, actual === expected, `got ${actual}, expected ${expected}`);

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const sev = (r: AnalysisResult, id: string): string =>
  r.findings.find((f) => f.id === id)?.severity ?? "(absent)";
const body = (r: AnalysisResult): string => r.formatted ?? "";
const everything = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.id, f.title, f.detail, f.fix, f.resource, f.evidence ?? ""]),
  ].join("\n");

// ---------------------------------------------------------------------------
// 1. Java's String.hashCode, against published values
// ---------------------------------------------------------------------------

eq('hashCode("") is 0', javaHashCode(""), 0);
eq('hashCode("a") is 97', javaHashCode("a"), 97);
// 97*31^2 + 98*31 + 99 = 93217 + 3038 + 99
eq('hashCode("abc") is 96354', javaHashCode("abc"), 96354);
eq('hashCode("test") is 3556498', javaHashCode("test"), 3556498);
eq('hashCode("hello") is 99162322', javaHashCode("hello"), 99162322);

// The famous two-character collision. Any implementation that is not exactly
// Java's 31-multiplier will separate these, so it is a cheap sanity check on the
// whole function rather than on one value.
eq('hashCode("Aa") is 2112', javaHashCode("Aa"), 2112);
eq('hashCode("BB") is 2112', javaHashCode("BB"), 2112);
check("Aa and BB collide, as they do in Java", javaHashCode("Aa") === javaHashCode("BB"));

// Overflow has to wrap as a 32-bit int. A long string is where a naive `* 31`
// silently loses precision above 2^53 and starts producing a different answer.
check("a long id still hashes to a 32-bit value", Number.isInteger(javaHashCode("a".repeat(500))));
check(
  "and within the signed 32-bit range",
  javaHashCode("a".repeat(500)) >= -2147483648 && javaHashCode("a".repeat(500)) <= 2147483647,
  String(javaHashCode("a".repeat(500))),
);

// ---------------------------------------------------------------------------
// 2. Integer.MIN_VALUE, which separates the mask from Math.abs
// ---------------------------------------------------------------------------
//
// "polygenelubricants" hashes to exactly Integer.MIN_VALUE. Kafka uses
// `Utils.abs`, which is `n & 0x7fffffff`, giving 0. `Math.abs` in JavaScript gives
// 2147483648, because a JS number is not a 32-bit int, and 2147483648 % 50 is 48.
// So this single input tells a correct implementation from the obvious wrong one.

eq('hashCode("polygenelubricants") is Integer.MIN_VALUE', javaHashCode("polygenelubricants"), -2147483648);
eq("masking MIN_VALUE gives partition 0", offsetsPartitionFor("polygenelubricants", 50), 0);
check(
  "which is not what Math.abs would give",
  Math.abs(-2147483648) % 50 === 48 && offsetsPartitionFor("polygenelubricants", 50) !== 48,
  `Math.abs route gives ${Math.abs(-2147483648) % 50}`,
);

// Ordinary placements, computed the same way the broker does.
eq("orders-consumer lands where the mask puts it", offsetsPartitionFor("orders-consumer", 50), (javaHashCode("orders-consumer") & 0x7fffffff) % 50);
check("every placement is inside the partition range", ["a", "b", "orders", "x".repeat(300), "Aa", "BB"].every((id) => {
  const partition = offsetsPartitionFor(id, 50);
  return partition >= 0 && partition < 50;
}));
check("Aa and BB share a coordinator, since they share a hash", offsetsPartitionFor("Aa", 50) === offsetsPartitionFor("BB", 50));
// The partition count is a real input, not a constant.
check(
  "a different partition count moves the placement",
  offsetsPartitionFor("orders-consumer", 1) === 0,
  String(offsetsPartitionFor("orders-consumer", 1)),
);
eq("a zero partition count falls back to 50 rather than dividing by zero", offsetsPartitionFor("orders", 0), (javaHashCode("orders") & 0x7fffffff) % 50);

// ---------------------------------------------------------------------------
// 3. Group id findings
// ---------------------------------------------------------------------------

const groups = (ids: string[], partitions = 50) =>
  analyzeGroupIds({ ids, offsetsPartitions: partitions, brokers: 3 });

const clean = groups(["orders-consumer"]);
check("a plain group id passes", clean.verdict.ok, `${clean.verdict.title} ${ids(clean).join(", ")}`);
check("and the verdict names the partition", /partition \d+/.test(clean.verdict.title), clean.verdict.title);
check("the report shows the hashCode", body(clean).includes(String(javaHashCode("orders-consumer"))), body(clean));
check(
  "and explains that the partition leader is the coordinator",
  body(clean).includes("group coordinator"),
  body(clean),
);
check(
  "the only finding is that Kafka does not restrict the characters",
  ids(clean).join(",") === "KGID_NO_SERVER_RULES",
  ids(clean).join(", "),
);

const jmx = groups(["bad,group=id"]);
check("a comma and equals sign are flagged", has(jmx, "KGID_JMX_UNSAFE"), ids(jmx).join(", "));
check("at high", sev(jmx, "KGID_JMX_UNSAFE") === "high", sev(jmx, "KGID_JMX_UNSAFE"));
check(
  "as breaking metrics rather than Kafka",
  (jmx.findings.find((f) => f.id === "KGID_JMX_UNSAFE")?.detail ?? "").includes("ObjectName"),
);
// One case per character. The first version of this used "bad,group=id", which
// contains both a comma and an equals sign, so removing either one from the
// character class still tripped the other and the mutation survived.
for (const [name, id] of [
  ["a comma", "a,b"],
  ["an equals sign", "a=b"],
  ["a colon", "a:b"],
  ["a quote", 'a"b'],
  ["an asterisk", "a*b"],
  ["a question mark", "a?b"],
] as Array<[string, string]>) {
  check(`${name} alone is flagged`, has(groups([id]), "KGID_JMX_UNSAFE"), `${id}: ${ids(groups([id])).join(", ")}`);
}
check("a plain id with dots and dashes is not", !has(groups(["reporting.etl-v2"]), "KGID_JMX_UNSAFE"), ids(groups(["reporting.etl-v2"])).join(", "));

const console_ = groups(["console-consumer-91723"]);
check("a console consumer group is flagged", has(console_, "KGID_CONSOLE"), ids(console_).join(", "));
check(
  "with the accumulation explained",
  (console_.findings.find((f) => f.id === "KGID_CONSOLE")?.detail ?? "").includes("accumulate"),
);

const empty = analyzeGroupIds({ ids: ["orders", "", ""], offsetsPartitions: 50, brokers: 3 });
check("blank ids are counted rather than silently dropped", has(empty, "KGID_EMPTY"), ids(empty).join(", "));
check("and the count is right", (empty.findings.find((f) => f.id === "KGID_EMPTY")?.title ?? "").includes("2 blank"), empty.findings.find((f) => f.id === "KGID_EMPTY")?.title);

// A shared coordinator is reported as information, not a problem.
const collide = groups(["Aa", "BB"]);
check("two ids on one partition are reported", has(collide, "KGID_SHARED_COORDINATOR"), ids(collide).join(", "));
check("as info", sev(collide, "KGID_SHARED_COORDINATOR") === "info", sev(collide, "KGID_SHARED_COORDINATOR"));
check(
  "explaining that they rebalance together",
  (collide.findings.find((f) => f.id === "KGID_SHARED_COORDINATOR")?.detail ?? "").includes("rebalance together"),
);
// With a single id there is nothing to share, so the finding must not fire.
check("one id alone raises no sharing finding", !has(groups(["Aa"]), "KGID_SHARED_COORDINATOR"));
// The same id twice is one group, not two groups sharing a coordinator.
check(
  "a repeated id is not reported as colliding with itself",
  !has(groups(["Aa", "Aa"]), "KGID_SHARED_COORDINATOR"),
  ids(groups(["Aa", "Aa"])).join(", "),
);
check("and appears once in the table", (body(groups(["Aa", "Aa"])).match(/^Aa\s/gm) ?? []).length === 1, body(groups(["Aa", "Aa"])));

// An equivalent mutant, recorded so the surviving count is not read as a gap.
// The `ids.length > 1` guard on the shared-coordinator finding is provably
// redundant: a collision requires a partition holding two ids, ids are
// de-duplicated above, and two distinct ids means the length is at least two. It
// stays as documentation of the intent rather than as a load-bearing condition.
check(
  "a single id can never produce a collision, whatever the guard says",
  ["a", "orders", "Aa", "x".repeat(200)].every((id) => !has(groups([id]), "KGID_SHARED_COORDINATOR")),
);

check("no ids at all is refused", !groups([]).verdict.ok, groups([]).verdict.title);

// ---------------------------------------------------------------------------
// 4. Connector config parsing, in all three shapes
// ---------------------------------------------------------------------------

const envelope = parseConnectorConfig('{"name":"s","config":{"connector.class":"X","tasks.max":"2"}}');
check("the REST envelope is recognised", "form" in envelope && envelope.form === "rest-envelope", JSON.stringify(envelope));
check("and its name is read", "envelopeName" in envelope && envelope.envelopeName === "s");
check("and the inner config is flattened", "entries" in envelope && envelope.entries.get("tasks.max") === "2");

const flat = parseConnectorConfig('{"connector.class":"X","tasks.max":"2"}');
check("a flat JSON object is recognised", "form" in flat && flat.form === "flat-json", JSON.stringify(flat));

const props = parseConnectorConfig("connector.class=X\ntasks.max=2");
check("a properties file is recognised", "form" in props && props.form === "properties", JSON.stringify(props));
check("and read through the shared parser", "entries" in props && props.entries.get("connector.class") === "X");

check("broken JSON is refused with a reason", "error" in parseConnectorConfig("{not json"), JSON.stringify(parseConnectorConfig("{not json")));
check("a JSON array is refused", "error" in parseConnectorConfig("[1,2,3]"));
check("empty input is refused", "error" in parseConnectorConfig("   "));

// ---------------------------------------------------------------------------
// 5. Connector config findings
// ---------------------------------------------------------------------------

const connect = (config: Record<string, string>, partitions = 0, brokers = 3) =>
  analyzeConnectorConfig({ src: JSON.stringify(config), partitions, brokers });

const HEALTHY_SINK = {
  name: "orders-sink",
  "connector.class": "io.confluent.connect.jdbc.JdbcSinkConnector",
  "tasks.max": "3",
  topics: "orders",
  "value.converter": "org.apache.kafka.connect.json.JsonConverter",
  "value.converter.schemas.enable": "false",
  "errors.tolerance": "all",
  "errors.deadletterqueue.topic.name": "orders-sink-dlq",
  "errors.deadletterqueue.context.headers.enable": "true",
  "connection.password": "${file:/opt/secrets/db.properties:password}",
};

const healthy = connect(HEALTHY_SINK);
check("a well-formed sink passes", healthy.verdict.ok, `${healthy.verdict.title}  ${ids(healthy).join(", ")}`);
check("with only informational findings", healthy.findings.every((f) => f.severity === "info"), ids(healthy).join(", "));
check("and the kind is guessed from the class name", body(healthy).includes("sink, guessed"), body(healthy));

// Required keys.
check("a missing class is critical", sev(connect({ name: "x" }), "KCONN_NO_CLASS") === "critical");
check("a missing name is critical", sev(connect({ "connector.class": "X" }), "KCONN_NO_NAME") === "critical");
check(
  "a name from the envelope counts",
  !has(analyzeConnectorConfig({ src: '{"name":"s","config":{"connector.class":"XSink","topics":"t"}}', partitions: 0, brokers: 3 }), "KCONN_NO_NAME"),
);
check("a name needing URL escaping is flagged", has(connect({ ...HEALTHY_SINK, name: "orders sink/1" }), "KCONN_AWKWARD_NAME"));

// Topics, which are a sink concern.
check("a sink with no topics is critical", sev(connect({ name: "s", "connector.class": "XSink" }), "KCONN_SINK_NO_TOPICS") === "critical");
check(
  "a sink with both is critical",
  sev(connect({ ...HEALTHY_SINK, "topics.regex": "orders.*" }), "KCONN_SINK_BOTH_TOPICS") === "critical",
);
check(
  "a source with topics is flagged as ignoring them",
  has(connect({ name: "s", "connector.class": "XSourceConnector", topics: "orders" }), "KCONN_SOURCE_HAS_TOPICS"),
);
check(
  "and a source with no topics is not",
  !has(connect({ name: "s", "connector.class": "XSourceConnector" }), "KCONN_SOURCE_HAS_TOPICS"),
);

// tasks.max against partitions, with the boundary exercised both ways.
check("tasks.max over the partition count is flagged", has(connect({ ...HEALTHY_SINK, "tasks.max": "8" }, 4), "KCONN_TASKS_OVER_PARTITIONS"));
check("tasks.max equal to it is not", !has(connect({ ...HEALTHY_SINK, "tasks.max": "4" }, 4), "KCONN_TASKS_OVER_PARTITIONS"));
check("and a zero partition count skips the check", !has(connect({ ...HEALTHY_SINK, "tasks.max": "99" }, 0), "KCONN_TASKS_OVER_PARTITIONS"));
check("a non-numeric tasks.max is critical", sev(connect({ ...HEALTHY_SINK, "tasks.max": "lots" }), "KCONN_BAD_TASKS") === "critical");

// Converters.
check(
  "an Avro converter with no registry url is critical",
  sev(connect({ ...HEALTHY_SINK, "value.converter": "io.confluent.connect.avro.AvroConverter" }), "KCONN_NO_REGISTRY_URL") === "critical",
);
check(
  "and with one is fine",
  !has(
    connect({
      ...HEALTHY_SINK,
      "value.converter": "io.confluent.connect.avro.AvroConverter",
      "value.converter.schema.registry.url": "http://registry:8081",
    }),
    "KCONN_NO_REGISTRY_URL",
  ),
);
check(
  "JsonConverter with schemas left at the default is flagged",
  has(connect({ ...HEALTHY_SINK, "value.converter.schemas.enable": "true" }), "KCONN_JSON_SCHEMAS_ENABLED"),
);
check("and turned off it is not", !has(connect(HEALTHY_SINK), "KCONN_JSON_SCHEMAS_ENABLED"), ids(connect(HEALTHY_SINK)).join(", "));
check(
  "an absent schemas.enable is treated as the default of true",
  has(
    analyzeConnectorConfig({
      src: JSON.stringify({ name: "s", "connector.class": "XSink", topics: "t", "value.converter": "org.apache.kafka.connect.json.JsonConverter" }),
      partitions: 0,
      brokers: 3,
    }),
    "KCONN_JSON_SCHEMAS_ENABLED",
  ),
);

// Transforms: the two opposite failures.
check(
  "a listed transform with no type is critical",
  sev(connect({ ...HEALTHY_SINK, transforms: "route" }), "KCONN_TRANSFORM_NO_TYPE") === "critical",
);
check(
  "a configured transform absent from the list is high",
  sev(
    connect({ ...HEALTHY_SINK, transforms: "route", "transforms.route.type": "R", "transforms.other.type": "R" }),
    "KCONN_TRANSFORM_NOT_LISTED",
  ) === "high",
);
check(
  "and the reason given is that it silently never runs",
  (connect({ ...HEALTHY_SINK, transforms: "route", "transforms.route.type": "R", "transforms.other.type": "R" }).findings.find(
    (f) => f.id === "KCONN_TRANSFORM_NOT_LISTED",
  )?.detail ?? "").includes("never applied"),
);
check(
  "a correct chain raises neither",
  !has(connect({ ...HEALTHY_SINK, transforms: "route", "transforms.route.type": "R" }), "KCONN_TRANSFORM_NOT_LISTED") &&
    !has(connect({ ...HEALTHY_SINK, transforms: "route", "transforms.route.type": "R" }), "KCONN_TRANSFORM_NO_TYPE"),
);

// The Filter with no predicate, which is the most destructive silent config.
const filterNoPredicate = connect({
  ...HEALTHY_SINK,
  transforms: "drop",
  "transforms.drop.type": "org.apache.kafka.connect.transforms.Filter",
});
check("a Filter with no predicate is critical", sev(filterNoPredicate, "KCONN_FILTER_NO_PREDICATE") === "critical", sev(filterNoPredicate, "KCONN_FILTER_NO_PREDICATE"));
check(
  "and is described as dropping every record while looking healthy",
  (filterNoPredicate.findings.find((f) => f.id === "KCONN_FILTER_NO_PREDICATE")?.detail ?? "").includes("destination stays empty"),
);
const filterWithPredicate = connect({
  ...HEALTHY_SINK,
  transforms: "drop",
  "transforms.drop.type": "org.apache.kafka.connect.transforms.Filter",
  "transforms.drop.predicate": "isTest",
  predicates: "isTest",
  "predicates.isTest.type": "org.apache.kafka.connect.transforms.predicates.TopicNameMatches",
});
check("a Filter with a predicate is not flagged", !has(filterWithPredicate, "KCONN_FILTER_NO_PREDICATE"), ids(filterWithPredicate).join(", "));
check(
  "a predicate not in the list is critical",
  sev(
    connect({
      ...HEALTHY_SINK,
      transforms: "drop",
      "transforms.drop.type": "F",
      "transforms.drop.predicate": "missing",
    }),
    "KCONN_PREDICATE_NOT_LISTED",
  ) === "critical",
);
check(
  "a listed predicate with no type is critical",
  sev(connect({ ...HEALTHY_SINK, predicates: "p" }), "KCONN_PREDICATE_NO_TYPE") === "critical",
);

// Error handling.
const noDlq = connect({ name: "s", "connector.class": "XSink", topics: "t", "errors.tolerance": "all" });
check("tolerance all with no dead letter queue is critical", sev(noDlq, "KCONN_TOLERANCE_NO_DLQ") === "critical");
check(
  "and named as data loss that looks like health",
  (noDlq.findings.find((f) => f.id === "KCONN_TOLERANCE_NO_DLQ")?.detail ?? "").includes("looks like health"),
);
// errors.tolerance defaults to none, so a config mentioning neither it nor a dead
// letter queue is fine: the task fails on a bad record rather than dropping it.
// Every other case here sets the tolerance explicitly, which is how a mutation
// flipping the default to "all" survived.
check(
  "a config with no tolerance and no dead letter queue is not flagged",
  !has(connect({ name: "s", "connector.class": "XSink", topics: "t" }), "KCONN_TOLERANCE_NO_DLQ"),
  ids(connect({ name: "s", "connector.class": "XSink", topics: "t" })).join(", "),
);
check(
  "and a config with no tolerance but a dead letter queue is flagged the other way",
  has(
    connect({ name: "s", "connector.class": "XSink", topics: "t", "errors.deadletterqueue.topic.name": "dlq" }),
    "KCONN_DLQ_WITHOUT_TOLERANCE",
  ),
);
check(
  "a dead letter queue with tolerance none is flagged as never receiving anything",
  has(connect({ ...HEALTHY_SINK, "errors.tolerance": "none" }), "KCONN_DLQ_WITHOUT_TOLERANCE"),
);
check(
  "a source with a dead letter queue is flagged",
  has(connect({ name: "s", "connector.class": "XSourceConnector", "errors.deadletterqueue.topic.name": "dlq" }), "KCONN_SOURCE_DLQ"),
);
check(
  "the dead letter replication factor is flagged on a small cluster",
  has(connect(HEALTHY_SINK, 0, 1), "KCONN_DLQ_RF"),
);
check("and not on a three broker one", !has(connect(HEALTHY_SINK, 0, 3), "KCONN_DLQ_RF"));
check(
  "an explicit replication factor clears it",
  !has(connect({ ...HEALTHY_SINK, "errors.deadletterqueue.topic.replication.factor": "1" }, 0, 1), "KCONN_DLQ_RF"),
);
check(
  "context headers off is flagged",
  has(connect({ ...HEALTHY_SINK, "errors.deadletterqueue.context.headers.enable": "false" }), "KCONN_DLQ_NO_HEADERS"),
);
check(
  "logging record contents is flagged as a security problem",
  connect({ ...HEALTHY_SINK, "errors.log.include.messages": "true" }).findings.find((f) => f.id === "KCONN_LOG_MESSAGES")?.lens === "security",
);

// ---------------------------------------------------------------------------
// 6. Credentials: names yes, values never
// ---------------------------------------------------------------------------

const SECRET = "hunter2-must-never-be-printed";
const leaky = connect({ ...HEALTHY_SINK, "connection.password": SECRET });
check("a literal password is critical", sev(leaky, "KCONN_LITERAL_SECRET") === "critical", sev(leaky, "KCONN_LITERAL_SECRET"));
check("the setting name is reported", everything(leaky).includes("connection.password"));
check("and the value never is", !everything(leaky).includes(SECRET), "the credential leaked into the output");
check(
  "rotation is advised, because it is already in the config topic",
  (leaky.findings.find((f) => f.id === "KCONN_LITERAL_SECRET")?.fix ?? "").includes("Rotate"),
);
// A provider reference is not a leak.
check("a ${file:...} reference is not flagged", !has(connect(HEALTHY_SINK), "KCONN_LITERAL_SECRET"), ids(connect(HEALTHY_SINK)).join(", "));
for (const key of ["db.secret", "api.token", "aws.access.key", "ssl.keystore.password", "private_key"]) {
  const probe = connect({ ...HEALTHY_SINK, [key]: SECRET });
  check(`a literal in ${key} is caught`, has(probe, "KCONN_LITERAL_SECRET"), ids(probe).join(", "));
  check(`and ${key}'s value is not printed`, !everything(probe).includes(SECRET));
}
// An empty value is not a credential, so it must not be reported as one.
check("an empty password is not reported as a literal", !has(connect({ ...HEALTHY_SINK, "connection.password": "" }), "KCONN_LITERAL_SECRET"));

// ---------------------------------------------------------------------------
// 7. Plugin keys are reported as plugin keys
// ---------------------------------------------------------------------------

const withPlugin = connect({ ...HEALTHY_SINK, "connection.url": "jdbc:postgresql://db/app", "insert.mode": "upsert" });
check("plugin settings are reported", has(withPlugin, "KCONN_PLUGIN_KEYS"), ids(withPlugin).join(", "));
check("as info rather than as mistakes", sev(withPlugin, "KCONN_PLUGIN_KEYS") === "info");
check(
  "and the real validate endpoint is named",
  (withPlugin.findings.find((f) => f.id === "KCONN_PLUGIN_KEYS")?.fix ?? "").includes("config/validate"),
);
check(
  "converter-prefixed keys are not called plugin keys",
  !(
    connect({ ...HEALTHY_SINK, "value.converter.schemas.enable": "false" }).findings.find(
      (f) => f.id === "KCONN_PLUGIN_KEYS",
    )?.detail ?? ""
  ).includes("value.converter.schemas.enable"),
);

// ---------------------------------------------------------------------------
// 8. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  " ",
  "{}",
  "[]",
  "null",
  "{\"config\":null}",
  "{\"config\":[]}",
  "{\"config\":{}}",
  "=",
  ":",
  "#",
  "a".repeat(20000),
  "{\"name\":123,\"config\":{\"tasks.max\":null}}",
  "transforms=,,,",
  "transforms=a\ntransforms.a.type=",
  "predicates=x",
  " ",
  "\u0000",
];

for (const src of HOSTILE) {
  const label = JSON.stringify(src.length > 24 ? `${src.slice(0, 21)}...` : src);
  for (const [name, run] of [
    ["connect", () => analyzeConnectorConfig({ src, partitions: 3, brokers: 3 })],
    ["groups", () => analyzeGroupIds({ ids: src.split("\n"), offsetsPartitions: 50, brokers: 3 })],
  ] as Array<[string, () => AnalysisResult]>) {
    let ok = false;
    let detail = "";
    try {
      const result = run();
      const all = everything(result);
      ok = typeof result.verdict.title === "string" && result.verdict.title !== "" && !all.includes("NaN") && !all.includes("undefined");
      if (!ok) detail = all.includes("NaN") ? "NaN in output" : all.includes("undefined") ? "undefined in output" : JSON.stringify(result.verdict);
    } catch (error) {
      detail = `threw ${error instanceof Error ? error.message : String(error)}`;
    }
    check(`${name} survives ${label}`, ok, detail);
  }
}

// Hostile numbers on the two numeric inputs.
for (const n of [0, -1, NaN, Infinity, 1e18]) {
  let threw = "";
  try {
    analyzeConnectorConfig({ src: JSON.stringify(HEALTHY_SINK), partitions: n, brokers: n });
    analyzeGroupIds({ ids: ["orders"], offsetsPartitions: n, brokers: n });
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }
  check(`numeric input ${String(n)} does not throw`, threw === "", threw);
}

// ---------------------------------------------------------------------------
// 9. House rules
// ---------------------------------------------------------------------------

const prose = [healthy, leaky, filterNoPredicate, noDlq, withPlugin, clean, jmx, console_, collide]
  .map(everything)
  .join("\n");
check("no em or en dashes", !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
check("no dash entities", !/&[mn]dash;/.test(prose));
check("no space before a comma", !/ ,/.test(prose));
check(
  "every finding has a fix",
  [healthy, leaky, filterNoPredicate, noDlq, clean, jmx].flatMap((r) => r.findings).every((f) => f.fix.trim() !== ""),
);
check(
  "every finding id is prefixed by its tool",
  [healthy, leaky, filterNoPredicate, noDlq, clean, jmx]
    .flatMap((r) => r.findings)
    .every((f) => /^(KCONN|KGID)_/.test(f.id)),
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-validate checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
