// Harness for the Kafka conversion tools.
//
// The expectations are hand-computed from Kafka's documented units, not read out
// of the implementation: `log.retention.hours` takes hours and
// `offsets.retention.minutes` takes minutes, and the whole value of the unit tool
// is knowing which. The interesting assertions are the wrong-unit detections,
// because a value in the wrong unit is a legal number that the broker accepts.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-convert.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kconv.mjs" \
//     && node "$TEMP/kconv.mjs"

import {
  convertDuration,
  convertSize,
  readTimestamp,
  propertiesToYaml,
  yamlValue,
  streamsInternalTopics,
  streamsTopicFindings,
  analyzeKafkaUnits,
  analyzeKafkaTimestamp,
  analyzeKafkaPropertiesToYaml,
  analyzeStreamsTopics,
  analyzeKafkaPayload,
  readPayload,
  decodePayloadInput,
  DURATION_SETTINGS,
  STRIMZI_FORBIDDEN,
  TOPIC_NAME_LIMIT,
} from "./kafka-convert";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};
const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

const ids = (r: { findings: Array<{ id: string }> }) => r.findings.map((f) => f.id);
const has = (r: { findings: Array<{ id: string }> }, id: string) => r.findings.some((f) => f.id === id);
const sev = (r: { findings: Array<{ id: string; severity: string }> }, id: string) =>
  r.findings.find((f) => f.id === id)?.severity;

// --- duration arithmetic --------------------------------------------------

const week = convertDuration(7, "days");
eq("7 days in ms", week.ms, 604800000);
eq("and in hours", week.hours, 168);
eq("and in weeks", week.weeks, 1);
eq("1 hour in ms", convertDuration(1, "hours").ms, 3600000);
eq("1 minute in ms", convertDuration(1, "minutes").ms, 60000);
eq("1 second in ms", convertDuration(1, "s").ms, 1000);
eq("ms passes through", convertDuration(1234, "ms").ms, 1234);
// An unknown unit must not silently produce zero, which would read as "instant".
eq("an unknown unit falls back to milliseconds", convertDuration(500, "fortnights").ms, 500);

// The sentinels are separate meanings, not extreme durations. Treating -1 as a
// duration is how an unlimited retention reads as an expired topic.
check("-1 is named as a sentinel", (convertDuration(-1, "ms").sentinel ?? "").includes("unlimited"));
check("0 is named, and as immediately rather than disabled", (convertDuration(0, "ms").sentinel ?? "").includes("immediately"));
check("-2 is named as the default sentinel", (convertDuration(-2, "ms").sentinel ?? "").includes("default"));
check("an ordinary value has no sentinel", convertDuration(1000, "ms").sentinel === undefined);

// --- size arithmetic ------------------------------------------------------

eq("1 GiB in bytes", convertSize(1, "GiB").bytes, 1073741824);
eq("1073741824 bytes in GiB", convertSize(1073741824, "B").gib, 1);
eq("1 MiB in KiB", convertSize(1, "MiB").kib, 1024);
eq("1 TiB in bytes", convertSize(1, "TiB").bytes, 1099511627776);
// Binary throughout, because every Kafka size setting is binary and mixing in
// decimal GB hides a 7% error.
check("a GiB is not a decimal GB", convertSize(1, "GiB").bytes !== 1000000000);

// --- the unit table -------------------------------------------------------
//
// Written from Kafka's documentation. These are the ones where the name does not
// obviously give the unit away, which is the whole reason the table exists.

eq("log.retention.hours takes hours", DURATION_SETTINGS["log.retention.hours"].unit, "hours");
eq("log.retention.minutes takes minutes", DURATION_SETTINGS["log.retention.minutes"].unit, "minutes");
eq("log.retention.ms takes milliseconds", DURATION_SETTINGS["log.retention.ms"].unit, "ms");
eq("offsets.retention.minutes takes minutes", DURATION_SETTINGS["offsets.retention.minutes"].unit, "minutes");
eq("log.roll.hours takes hours", DURATION_SETTINGS["log.roll.hours"].unit, "hours");
eq("retention.ms takes milliseconds", DURATION_SETTINGS["retention.ms"].unit, "ms");
check("every entry in the table has a note", Object.values(DURATION_SETTINGS).every((v) => v.note.trim().length > 20));
check("and none has an em dash", Object.values(DURATION_SETTINGS).every((v) => !/[–—]/.test(v.note)));
check("the table covers more than a handful", Object.keys(DURATION_SETTINGS).length >= 15, Object.keys(DURATION_SETTINGS).length);

// --- the wrong-unit detections, which are the product ---------------------

// The classic: a milliseconds retention pasted into the hours setting. 604800000
// hours is 69,000 years and the broker accepts it without comment.
const msInHours = analyzeKafkaUnits("log.retention.hours=604800000");
check("a milliseconds value in an hours setting is critical", sev(msInHours, "KAFKA_UNIT_LIKELY_MS_IN_HOURS") === "critical", ids(msInHours));
check("and the verdict is not ok", !msInHours.verdict.ok);
check(
  "and the fix gives both corrections",
  (msInHours.findings.find((f) => f.id === "KAFKA_UNIT_LIKELY_MS_IN_HOURS")?.fix ?? "").includes("log.retention.ms"),
);
// A plausible hours value must not be flagged.
const sensibleHours = analyzeKafkaUnits("log.retention.hours=168");
check("168 hours is not flagged", !has(sensibleHours, "KAFKA_UNIT_LIKELY_MS_IN_HOURS"), ids(sensibleHours));
check("and the verdict is ok", sensibleHours.verdict.ok);
check("but it is still converted", has(sensibleHours, "KAFKA_UNIT_DURATION"));

// The same mistake in the minutes setting.
const msInMinutes = analyzeKafkaUnits("offsets.retention.minutes=604800000");
check("a milliseconds value in a minutes setting is critical", sev(msInMinutes, "KAFKA_UNIT_LIKELY_MS_IN_MINUTES") === "critical", ids(msInMinutes));
check("10080 minutes is not flagged", !has(analyzeKafkaUnits("offsets.retention.minutes=10080"), "KAFKA_UNIT_LIKELY_MS_IN_MINUTES"));

// The reverse: days entered into a milliseconds setting, so retention is under a
// second and everything is deleted as soon as a segment rolls.
const daysInMs = analyzeKafkaUnits("retention.ms=7");
check("a tiny milliseconds retention is high", sev(daysInMs, "KAFKA_UNIT_LIKELY_UNIT_IN_MS") === "high", ids(daysInMs));
check(
  "and the fix gives the days and hours conversions",
  (daysInMs.findings.find((f) => f.id === "KAFKA_UNIT_LIKELY_UNIT_IN_MS")?.fix ?? "").includes("604800000"),
);
check("a real milliseconds retention is not flagged", !has(analyzeKafkaUnits("retention.ms=604800000"), "KAFKA_UNIT_LIKELY_UNIT_IN_MS"));
// A small value on a non-retention millisecond setting is normal.
check("linger.ms=5 is not flagged", !has(analyzeKafkaUnits("linger.ms=5"), "KAFKA_UNIT_LIKELY_UNIT_IN_MS"), ids(analyzeKafkaUnits("linger.ms=5")));

// Sizes.
const sizes = analyzeKafkaUnits("segment.bytes=1073741824\nretention.bytes=536870912");
check("a bytes setting is converted", has(sizes, "KAFKA_UNIT_SIZE"), ids(sizes));
check(
  "and retention.bytes carries the per-partition warning",
  (sizes.findings.find((f) => f.id === "KAFKA_UNIT_SIZE" && f.resource === "retention.bytes")?.fix ?? "").includes("per partition"),
);
check(
  "while segment.bytes carries the no-suffix warning",
  (sizes.findings.find((f) => f.id === "KAFKA_UNIT_SIZE" && f.resource === "segment.bytes")?.fix ?? "").includes("suffix"),
);

// Non-numeric and unrecognised settings.
check("a non-numeric value is reported rather than converted", has(analyzeKafkaUnits("compression.type=zstd"), "KAFKA_UNIT_NOT_A_NUMBER"));
const unknownSetting = analyzeKafkaUnits("some.custom.setting=42");
check("an unrecognised non-duration setting produces no conversion", !has(unknownSetting, "KAFKA_UNIT_DURATION"), ids(unknownSetting));
check("and the verdict says nothing was converted", unknownSetting.verdict.detail.includes("nothing to convert") || unknownSetting.verdict.title.includes("0 of"));
// A setting not in the table but with a recognisable suffix is converted from it.
check("an unknown .ms setting is converted from its suffix", has(analyzeKafkaUnits("custom.thing.ms=60000"), "KAFKA_UNIT_DURATION_BY_SUFFIX"));

eq("empty input has its own verdict", analyzeKafkaUnits("").verdict.title, "Nothing to convert");

// --- timestamps -----------------------------------------------------------

// Digit count is the only signal available, and these boundaries are what decide
// the reading.
eq("a 10 digit value reads as seconds", readTimestamp("1700000000")?.readAs, "seconds");
eq("a 13 digit value reads as milliseconds", readTimestamp("1700000000000")?.readAs, "milliseconds");
eq("a 16 digit value reads as microseconds", readTimestamp("1700000000000000")?.readAs, "microseconds");
eq("a 19 digit value reads as nanoseconds", readTimestamp("1700000000000000000")?.readAs, "nanoseconds");
// All four must land on the same instant, which is the check that the divisors
// are right rather than merely consistent.
const instants = ["1700000000", "1700000000000", "1700000000000000", "1700000000000000000"].map(
  (s) => readTimestamp(s)?.ms,
);
check("all four units resolve to the same instant", new Set(instants).size === 1, instants);
eq("and that instant is correct", readTimestamp("1700000000000")?.iso, "2023-11-14T22:13:20.000Z");

// Forcing overrides the inference, which is the point of the selector.
eq("forcing seconds on a 13 digit value", readTimestamp("1700000000000", "seconds")?.readAs, "seconds");
check("and it lands far in the future", (readTimestamp("1700000000000", "seconds")?.iso ?? "").includes("outside") || Number(readTimestamp("1700000000000", "seconds")?.ms) > 1e15);
check("detection is flagged when inferred", readTimestamp("1700000000")?.detected === true);
check("and not when stated", readTimestamp("1700000000", "seconds")?.detected === false);

// The sentinel.
check("-1 is a sentinel rather than a time", (readTimestamp("-1")?.sentinel ?? "").includes("no timestamp"));
eq("and its ms is -1", readTimestamp("-1")?.ms, -1);

// ISO input.
eq("an ISO string is read", readTimestamp("2023-11-14T22:13:20Z")?.readAs, "iso");
eq("and converts to the right instant", readTimestamp("2023-11-14T22:13:20Z")?.ms, 1700000000000);
check("an unparseable string returns null", readTimestamp("not a date") === null);
check("empty returns null", readTimestamp("") === null);
check("a float returns null, since a timestamp is an integer", readTimestamp("123.456") === null);

const tsResult = analyzeKafkaTimestamp("1700000000000\n1700000000");
check("both lines are converted", tsResult.findings.filter((f) => f.id === "KAFKA_TS_READING").length === 2, ids(tsResult));
check("the CreateTime versus LogAppendTime distinction is always stated", has(tsResult, "KAFKA_TS_TYPE"));
check(
  "and it explains that the broker overwrites under LogAppendTime",
  (tsResult.findings.find((f) => f.id === "KAFKA_TS_TYPE")?.detail ?? "").includes("overwrites"),
);
check("an unreadable line is reported", has(analyzeKafkaTimestamp("nonsense"), "KAFKA_TS_UNREADABLE"));
check("and the verdict is not ok", !analyzeKafkaTimestamp("nonsense").verdict.ok);
eq("empty input has its own verdict", analyzeKafkaTimestamp("").verdict.title, "Nothing to convert");

// --- properties to YAML ---------------------------------------------------

eq("a plain value is quoted", yamlValue("zstd"), '"zstd"');
eq("a number is quoted too, since the map is string valued", yamlValue("8080"), '"8080"');
eq("a boolean is quoted", yamlValue("true"), '"true"');
eq("a quote is escaped", yamlValue('say "hi"'), '"say \\"hi\\""');
eq("a backslash is escaped", yamlValue("C:\\path"), '"C:\\\\path"');

const plain = propertiesToYaml("num.partitions=3\ncompression.type=zstd", { shape: "plain", name: "x" });
// Flat keys are the whole point: nesting num.partitions produces a different
// configuration that both Kafka and Strimzi ignore.
check("dotted keys stay flat", plain.yaml.includes('num.partitions: "3"'), plain.yaml);
check("and are not nested", !/^\s+partitions:/m.test(plain.yaml));
check("values are quoted", plain.yaml.includes('compression.type: "zstd"'));
eq("both entries are read", plain.entries.length, 2);
// Sorted, so two conversions of the same file are byte-identical.
check("keys are sorted", plain.yaml.indexOf("compression.type") < plain.yaml.indexOf("num.partitions"));

const configmap = propertiesToYaml("num.partitions=3", { shape: "configmap", name: "kafka-config" });
check("a ConfigMap has the right kind", configmap.yaml.includes("kind: ConfigMap"));
check("and the given name", configmap.yaml.includes("name: kafka-config"));
// One key holding the whole file, because that is what a client mounts and reads.
check("the file goes in as one block scalar key", configmap.yaml.includes("kafka.properties: |"), configmap.yaml);
check("with the original properties syntax inside, not YAML", configmap.yaml.includes("num.partitions=3"));

const strimzi = propertiesToYaml("num.partitions=3", { shape: "strimzi", name: "my-cluster" });
check("a Strimzi resource has the right apiVersion", strimzi.yaml.includes("kafka.strimzi.io/v1beta2"));
check("and nests the config under spec.kafka.config", strimzi.yaml.includes("    config:"));
check("with flat dotted keys", strimzi.yaml.includes('num.partitions: "3"'));

// Strimzi rejects the settings it manages itself, and the error names the setting
// without explaining why.
const forbidden = analyzeKafkaPropertiesToYaml("listeners=PLAINTEXT://:9092\nnum.partitions=3", {
  shape: "strimzi",
  name: "my-cluster",
});
check("a Strimzi-managed setting is critical", sev(forbidden, "KAFKA_YAML_STRIMZI_FORBIDDEN") === "critical", ids(forbidden));
check("and the verdict is not ok", !forbidden.verdict.ok);
check("and the fix names the resource fields to use instead", (forbidden.findings.find((f) => f.id === "KAFKA_YAML_STRIMZI_FORBIDDEN")?.fix ?? "").includes("spec.kafka.listeners"));
check("the same file as a plain mapping is fine", analyzeKafkaPropertiesToYaml("listeners=PLAINTEXT://:9092", { shape: "plain", name: "x" }).verdict.ok);
check("the forbidden list covers the identity and listener settings", ["listeners", "broker.id", "log.dirs", "process.roles"].every((k) => STRIMZI_FORBIDDEN.includes(k)));

const yamlResult = analyzeKafkaPropertiesToYaml("num.partitions=3", { shape: "plain", name: "x" });
check("the quoting decision is always explained", has(yamlResult, "KAFKA_YAML_QUOTED"));
check("and the flat key rule too", has(yamlResult, "KAFKA_YAML_FLAT_KEYS"));
check("a formatted output is offered", yamlResult.formatted !== undefined);
check("and it is not offered back as input, since it is a different format", yamlResult.formattedApply === false);
check("a BOM is reported", has(analyzeKafkaPropertiesToYaml("\uFEFFnum.partitions=3", { shape: "plain", name: "x" }), "KAFKA_YAML_BOM"));
check("duplicates are reported", has(analyzeKafkaPropertiesToYaml("a=1\na=2", { shape: "plain", name: "x" }), "KAFKA_YAML_DUPLICATES"));
eq("empty input has its own verdict", analyzeKafkaPropertiesToYaml("", { shape: "plain", name: "x" }).verdict.title, "Nothing to convert");

// --- Streams internal topic names ----------------------------------------

const topics = streamsInternalTopics("orders-app", ["counts-store", "totals-store"], ["by-customer"]);
eq("three topics are predicted", topics.length, 3);
eq("a changelog is named after the store", topics[0].name, "orders-app-counts-store-changelog");
eq("and a repartition after the operation", topics[2].name, "orders-app-by-customer-repartition");
eq("a changelog is compacted", topics[0].cleanupPolicy, "compact");
eq("and a repartition is deleted", topics[2].cleanupPolicy, "delete");
check("every topic carries a reason", topics.every((t) => t.reason.length > 40));
check("and none has an em dash", topics.every((t) => !/[–—]/.test(t.reason)));
// Blank lines must not produce a topic named after nothing.
eq("a blank store name is skipped", streamsInternalTopics("app", ["", "  "], []).length, 0);

// The 249 character limit applies to the derived name, not to application.id, so
// an application.id well under the limit still overflows.
const longApp = "a".repeat(230);
const longTopics = streamsInternalTopics(longApp, ["counts-store"], []);
check("a long application.id produces an over-length topic name", longTopics[0].name.length > TOPIC_NAME_LIMIT, longTopics[0].name.length);
const longFindings = streamsTopicFindings(longApp, longTopics, 3);
check("and it is critical", longFindings.some((f) => f.id === "KSTREAMS_TOPIC_TOO_LONG" && f.severity === "critical"), longFindings.map((f) => f.id));
check(
  "the detail explains the limit is on the derived name",
  (longFindings.find((f) => f.id === "KSTREAMS_TOPIC_TOO_LONG")?.detail ?? "").includes("derived name"),
);
check("a short application.id is not flagged", !streamsTopicFindings("app", streamsInternalTopics("app", ["s"], []), 3).some((f) => f.id === "KSTREAMS_TOPIC_TOO_LONG"));

// The dot and underscore metric collision.
check(
  "a mixed dot and underscore application.id is flagged",
  streamsTopicFindings("my.app_name", topics, 3).some((f) => f.id === "KSTREAMS_TOPIC_COLLISION"),
);
check("a hyphenated one is not", !streamsTopicFindings("my-app-name", topics, 3).some((f) => f.id === "KSTREAMS_TOPIC_COLLISION"));

// Replication factor on a changelog is the durability of the state store.
check("rf 1 on internal topics is high", streamsTopicFindings("app", topics, 1).some((f) => f.id === "KSTREAMS_TOPIC_RF" && f.severity === "high"));
check("rf 2 is medium", streamsTopicFindings("app", topics, 2).some((f) => f.id === "KSTREAMS_TOPIC_RF" && f.severity === "medium"));
check("rf 3 is not flagged", !streamsTopicFindings("app", topics, 3).some((f) => f.id === "KSTREAMS_TOPIC_RF"));
check(
  "and the rf 1 detail explains standbys do not help",
  (streamsTopicFindings("app", topics, 1).find((f) => f.id === "KSTREAMS_TOPIC_RF")?.detail ?? "").includes("standby"),
);

// The two cleanup policies are opposite and both matter.
const policyFindings = streamsTopicFindings("app", topics, 3);
check("changelogs are told to compact", policyFindings.some((f) => f.id === "KSTREAMS_TOPIC_COMPACT"));
check("repartitions are told to delete", policyFindings.some((f) => f.id === "KSTREAMS_TOPIC_DELETE"));
check("a store-only topology has no repartition finding", !streamsTopicFindings("app", streamsInternalTopics("app", ["s"], []), 3).some((f) => f.id === "KSTREAMS_TOPIC_DELETE"));
check("a repartition-only topology has no changelog finding", !streamsTopicFindings("app", streamsInternalTopics("app", [], ["r"]), 3).some((f) => f.id === "KSTREAMS_TOPIC_COMPACT"));

// The analyzer, including the trailing-bang convention for a repartition.
const predicted = analyzeStreamsTopics("orders-app", "counts-store\nby-customer!");
check("both kinds are predicted", predicted.verdict.ok, predicted.verdict);
check("and the names are offered as output", (predicted.formatted ?? "").includes("orders-app-counts-store-changelog"));
check("with the repartition named correctly", (predicted.formatted ?? "").includes("orders-app-by-customer-repartition"));
check("the output is not offered back as input", predicted.formattedApply === false);
eq("no application.id has its own verdict", analyzeStreamsTopics("", "s").verdict.title, "No application.id");
eq("no stores has its own verdict", analyzeStreamsTopics("app", "").verdict.title, "No stores or repartitions given");

// --- message payload decoder --------------------------------------------
//
// The five byte Confluent header is the reason a payload does not parse as
// anything else, and identifying it is the whole product of this tool.

// A zero magic byte and a big-endian schema id of 1, then "order-123" as bytes.
const framed = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x01, 0x10, 0x6f, 0x72, 0x64]);
const framedReading = readPayload(framed);
eq("a zero magic byte with a positive id is a Confluent header", framedReading.shape, "confluent-avro");
eq("the schema id is read big-endian", framedReading.schemaId, 1);
eq("and the header is five bytes", framedReading.headerLength, 5);
// A larger id, to prove the big-endian read rather than a coincidence at 1.
eq("a four byte id is read correctly", readPayload(new Uint8Array([0x00, 0x00, 0x01, 0x86, 0xa0, 0x10])).schemaId, 100000);

// Protobuf adds a message-index array after the id, which moves the payload.
const proto = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x07, 0x00, 0x08, 0x01]);
eq("a zero byte after the id reads as protobuf", readPayload(proto).shape, "confluent-protobuf");
eq("and the header is six bytes", readPayload(proto).headerLength, 6);

// Five zero bytes are not a header: the id would be zero, which is not a real
// schema id, and claiming a header there would misread a legitimate payload.
check("five zero bytes are not treated as a header", readPayload(new Uint8Array([0, 0, 0, 0, 0, 1, 2])).shape !== "confluent-avro");
// A payload too short to hold a header is not one.
check("a four byte payload is not a header", readPayload(new Uint8Array([0, 0, 0, 1])).shape !== "confluent-avro");

// JSON, text and binary.
const jsonBytes = new TextEncoder().encode('{"id":1,"name":"test"}');
eq("valid JSON is recognised", readPayload(jsonBytes).shape, "json");
check(
  "and pretty printed, so it is indented across lines",
  (readPayload(jsonBytes).pretty ?? "").split("\n").length > 1,
  readPayload(jsonBytes).pretty,
);
eq("plain text is text", readPayload(new TextEncoder().encode("hello")).shape, "text");
// Looks like JSON and is not, which is worth distinguishing from plain text.
eq("a truncated JSON value is text, not JSON", readPayload(new TextEncoder().encode('{"id":1')).shape, "text");
eq("invalid UTF-8 is binary", readPayload(new Uint8Array([0xff, 0xfe, 0xfd])).shape, "binary");
eq("empty is empty", readPayload(new Uint8Array(0)).shape, "empty");

// Base64 before hex here, which is the opposite of the CRC tool's default and
// deliberate: a payload comes from a console consumer, not a hex dump.
eq("a base64-looking payload reads as base64", decodePayloadInput("AAAAAAEQ").encoding, "base64");
eq("hex that cannot be base64 reads as hex", decodePayloadInput("0a1b2c").encoding, "hex");
eq("forcing hex overrides it", decodePayloadInput("AAAAAAEQ", "hex").encoding, "hex");
check("forcing base64 on nonsense reports an error", decodePayloadInput("!!!", "base64").error !== undefined);
eq("text falls through to utf8", decodePayloadInput("hello world!").encoding, "utf8");

const framedResult = analyzeKafkaPayload("AAAAAAEQb3Jk");
check("the header is reported", has(framedResult, "KAFKA_PAYLOAD_CONFLUENT_HEADER"), ids(framedResult));
eq("at high, because it is why nothing else parses", sev(framedResult, "KAFKA_PAYLOAD_CONFLUENT_HEADER"), "high");
check("the schema id is in the title", (framedResult.findings.find((f) => f.id === "KAFKA_PAYLOAD_CONFLUENT_HEADER")?.title ?? "").includes("schema id 1"));
check("and the registry lookup is given", (framedResult.findings.find((f) => f.id === "KAFKA_PAYLOAD_CONFLUENT_HEADER")?.fix ?? "").includes("schemas/ids/1"));
check("the schema requirement is explained", has(framedResult, "KAFKA_PAYLOAD_NEEDS_SCHEMA"));
check("the leading bytes are always shown", has(framedResult, "KAFKA_PAYLOAD_HEAD"));

const jsonResult = analyzeKafkaPayload("eyJpZCI6MX0=");
check("plain JSON is reported as having no header", has(jsonResult, "KAFKA_PAYLOAD_JSON"), ids(jsonResult));
check("and no header finding", !has(jsonResult, "KAFKA_PAYLOAD_CONFLUENT_HEADER"));
check("with the pretty printed value offered", (jsonResult.formatted ?? "").includes('"id"'));
check("and not offered back as input", jsonResult.formattedApply === false);
check("broken JSON is distinguished from text", has(analyzeKafkaPayload('{"id":1', "utf8"), "KAFKA_PAYLOAD_BROKEN_JSON"));
check("binary is reported as such", has(analyzeKafkaPayload("//79", "base64"), "KAFKA_PAYLOAD_BINARY"));
eq("empty input has its own verdict", analyzeKafkaPayload("").verdict.title, "Nothing to decode");

// --- nothing throws -------------------------------------------------------

const HOSTILE = ["", " ", "=", "a=", "=b", "a", "\uFEFFa=1", "a=1\na=2", "x".repeat(5000), "a=-1", "a=1e400", "a=NaN", "-1", "0", "a\nb\nc"];
for (const [i, src] of HOSTILE.entries()) {
  for (const [name, fn] of [
    ["units", () => analyzeKafkaUnits(src)],
    ["timestamp", () => analyzeKafkaTimestamp(src)],
    ["yaml-plain", () => analyzeKafkaPropertiesToYaml(src, { shape: "plain", name: "x" })],
    ["yaml-configmap", () => analyzeKafkaPropertiesToYaml(src, { shape: "configmap", name: "x" })],
    ["yaml-strimzi", () => analyzeKafkaPropertiesToYaml(src, { shape: "strimzi", name: "x" })],
    ["streams", () => analyzeStreamsTopics(src, src)],
  ] as Array<[string, () => { verdict: { title: string }; findings: unknown[] }]>) {
    try {
      const r = fn();
      check(`${name} hostile ${i}: returns a verdict`, typeof r.verdict?.title === "string" && Array.isArray(r.findings));
    } catch (err) {
      check(`${name} hostile ${i}: returns a verdict`, false, err instanceof Error ? err.message : String(err));
    }
  }
}

// --- every finding is complete -------------------------------------------

const SAMPLES = [
  msInHours,
  daysInMs,
  sizes,
  sensibleHours,
  tsResult,
  analyzeKafkaTimestamp("-1"),
  yamlResult,
  forbidden,
  analyzeKafkaPropertiesToYaml("a=1\na=2", { shape: "configmap", name: "x" }),
  predicted,
  analyzeKafkaUnits(
    ["log.retention.hours=604800000", "retention.ms=7", "segment.bytes=1073741824", "compression.type=zstd"].join("\n"),
  ),
  analyzeStreamsTopics("my.app_name", ["counts-store", "by-customer!"].join("\n")),
  analyzeKafkaTimestamp(["1700000000", "nonsense", "-1"].join("\n")),
];
let cards = 0;
const incomplete: string[] = [];
for (const r of SAMPLES) {
  for (const f of r.findings) {
    cards += 1;
    if (!f.id || !f.title || !f.detail || !f.fix || !f.resource) incomplete.push(f.id || "(no id)");
    if (/[–—]/.test(`${f.title}${f.detail}${f.fix}`)) incomplete.push(`${f.id} em dash`);
    if (/\.$/.test(f.title)) incomplete.push(`${f.id} title ends in a stop`);
    if (/NaN|undefined/.test(`${f.title}${f.detail}${f.fix}`)) incomplete.push(`${f.id} NaN or undefined`);
  }
}
check(`every one of ${cards} findings is complete`, incomplete.length === 0, incomplete.slice(0, 8));
check("and there were enough to be worth checking", cards > 30, cards);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka convert checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
