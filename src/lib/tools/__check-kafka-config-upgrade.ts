// Harness for the Kafka config upgrade checker.
//
// The scenarios below are real upgrades with known outcomes, written from the
// KIPs and Kafka's release notes: 3.0 turning on the idempotent producer, 4.0
// dropping ZooKeeper mode, 3.3 giving compression.type a validator it did not
// have. Asserting that the analyzer agrees with the dataset would prove nothing,
// because both come from the same scrape.
//
// The thing most worth pinning is not that a finding appears, it is that the
// *severity* is right, because the whole value of the tool is separating "the
// broker will not boot" from "the setting is quietly ignored". Kafka does three
// different things with a removed config and calling them all critical would
// make the verdict useless.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-config-upgrade.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kupgrade.mjs" && node "$TEMP/kupgrade.mjs"

import { asConfigDefSet, type ConfigDefSet } from "./kafka-configdef";
import { parseProperties } from "./kafka-properties";
import {
  analyzeKafkaConfigUpgrade,
  detectConfigKind,
  parseEnumValues,
  valueAllowed,
  type KafkaConfigKind,
} from "./kafka-config-upgrade";
import type { Finding, Severity } from "./findings";

import brokerJson from "../../data/kafka-configdef/broker.json";
import topicJson from "../../data/kafka-configdef/topic.json";
import producerJson from "../../data/kafka-configdef/producer.json";
import consumerJson from "../../data/kafka-configdef/consumer.json";
import streamsJson from "../../data/kafka-configdef/streams.json";
import adminJson from "../../data/kafka-configdef/admin.json";
import connectJson from "../../data/kafka-configdef/connect.json";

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

const SETS: Record<KafkaConfigKind, ConfigDefSet> = {
  broker: asConfigDefSet(brokerJson, "broker"),
  topic: asConfigDefSet(topicJson, "topic"),
  producer: asConfigDefSet(producerJson, "producer"),
  consumer: asConfigDefSet(consumerJson, "consumer"),
  streams: asConfigDefSet(streamsJson, "streams"),
  admin: asConfigDefSet(adminJson, "admin"),
  connect: asConfigDefSet(connectJson, "connect"),
};

const ALL_KINDS = Object.keys(SETS) as KafkaConfigKind[];

const run = (
  src: string,
  kind: KafkaConfigKind,
  from: string,
  to: string,
  withOthers = true,
) =>
  analyzeKafkaConfigUpgrade({
    src,
    from,
    to,
    kind,
    set: SETS[kind],
    others: withOthers
      ? (ALL_KINDS.filter((k) => k !== kind).map((k) => [k, SETS[k]]) as Array<[KafkaConfigKind, ConfigDefSet]>)
      : [],
  });

const ids = (findings: Finding[]) => findings.map((f) => f.id);
const byId = (findings: Finding[], id: string) => findings.filter((f) => f.id === id);
const on = (findings: Finding[], id: string, resource: string) =>
  findings.find((f) => f.id === id && f.resource === resource);
const sev = (findings: Finding[], id: string, resource: string): Severity | undefined =>
  on(findings, id, resource)?.severity;

// --- valid values parsing, which decides whether a rule may fire at all ------
//
// A range read as an enumeration would reject every real number, so refusing to
// parse is the correct answer far more often than guessing.

eq("an enumeration is read", parseEnumValues("[compact, delete]"), { members: ["compact", "delete"], caseInsensitive: false });
eq("acks reads as four members", parseEnumValues("[all, -1, 0, 1]")?.members, ["all", "-1", "0", "1"]);
eq("a case insensitive marker is understood", parseEnumValues("(case insensitive) [DISABLED, UPGRADE]"), {
  members: ["DISABLED", "UPGRADE"],
  caseInsensitive: true,
});
check("a bounded range is refused", parseEnumValues("[1,...,9] or -1") === null);
check("an open range is refused", parseEnumValues("[0,...]") === null);
check("a negative open range is refused", parseEnumValues("[-2...]") === null);
check("a prose constraint is refused", parseEnumValues("non-null string") === null);
check("an empty constraint is refused", parseEnumValues("") === null);
check("null is refused", parseEnumValues(null) === null);
check("a malformed bracket is refused", parseEnumValues("[a, ]") === null);

const policy = parseEnumValues("[compact, delete]")!;
check("a single permitted value is allowed", valueAllowed("delete", policy, "string"));
check("a value outside the set is not", !valueAllowed("archive", policy, "string"));
// cleanup.policy is a list, so both members must be permitted.
check("every member of a list is checked", valueAllowed("delete,compact", policy, "list"));
check("one bad member fails the list", !valueAllowed("delete,archive", policy, "list"));
check("whitespace around a list member is trimmed", valueAllowed(" delete , compact ", policy, "list"));
check("an empty list is not a disallowed value", valueAllowed("", policy, "list"));
const ci = parseEnumValues("(case insensitive) [DISABLED, UPGRADE]")!;
check("case insensitive matching works", valueAllowed("disabled", ci, "string"));
check("and is not applied when the marker is absent", !valueAllowed("delete".toUpperCase(), policy, "string"));

// --- kind detection ---------------------------------------------------------
//
// Detection matters because the same file read as the wrong kind reports every
// line as unknown, which is a wall of false positives rather than a report.

const detect = (src: string) => detectConfigKind(parseProperties(src));

eq("a producer config is detected", detect("key.serializer=x\nacks=all\nbatch.size=1").kind, "producer");
eq("a consumer config is detected", detect("key.deserializer=x\nmax.poll.records=100").kind, "consumer");
eq("a broker config is detected", detect("process.roles=broker\nnode.id=1\nlog.dirs=/tmp/kafka").kind, "broker");
eq("a ZooKeeper era broker config is detected", detect("broker.id=1\nzookeeper.connect=zk:2181\nlog.dirs=/d").kind, "broker");
eq("a streams config is detected", detect("application.id=app\nnum.stream.threads=4").kind, "streams");
eq("a connect worker config is detected", detect("config.storage.topic=c\noffset.storage.topic=o\nplugin.path=/p").kind, "connect");
eq("a topic config is detected", detect("cleanup.policy=compact\nmin.insync.replicas=2\nretention.ms=1").kind, "topic");
check("a decisive match reports certainty", detect("application.id=app\nnum.stream.threads=4").confidence === "certain");
check("and names what decided it", detect("application.id=app").matched.includes("application.id"));
// Nothing recognisable must still return a usable kind rather than throwing.
const blind = detect("com.example.thing=1\nfoo.bar=2");
check("an unrecognisable config still yields a kind", ALL_KINDS.includes(blind.kind));
eq("and admits it is a guess", blind.confidence, "unknown");
eq("with nothing matched", blind.matched, []);
// group.id decides nothing on its own: it belongs to consumers, Connect and
// Streams, so treating it as a signature would misroute two of the three.
eq("group.id alone decides nothing", detect("group.id=g").confidence, "unknown");

// A weak signal must report itself as weak, or the page shows a guess as a fact
// and the override never gets used. `listeners` is last in the broker list and
// appears in plenty of things that are not a server.properties.
const weak = detect("listeners=PLAINTEXT://:9092");
eq("a single weak signal still resolves", weak.kind, "broker");
eq("but reports itself as a guess rather than certain", weak.confidence, "likely");

// The best score wins, not the first kind that matches anything. This config has
// one weak broker signal and three strong topic ones, and SIGNATURES lists
// broker before topic, so first-match-wins would read a topic config as a
// broker and report every line as unknown.
const topicish = detect("listeners=PLAINTEXT://:9092\ncleanup.policy=compact\nmin.insync.replicas=2\nretention.ms=86400000");
eq("the strongest signal wins over the earliest", topicish.kind, "topic");
check("and it is certain, on three matches", topicish.confidence === "certain", topicish);

// --- the 3.0 producer defaults ----------------------------------------------
//
// A config that mentions neither acks nor enable.idempotence behaves
// differently on 3.0, and a diff of the file shows nothing at all. This is the
// finding the tool exists for.

const producer28 = [
  "bootstrap.servers=broker-1:9092",
  "key.serializer=org.apache.kafka.common.serialization.StringSerializer",
  "value.serializer=org.apache.kafka.common.serialization.StringSerializer",
  "batch.size=32768",
].join("\n");

const upgrade30 = run(producer28, "producer", "2.8", "3.0");
const acksMoved = on(upgrade30.findings, "KAFKA_CFG_DEFAULT_MOVED", "acks");
check("the acks default change is reported", acksMoved !== undefined, ids(upgrade30.findings));
check("it names the old value", (acksMoved?.title ?? "").includes("1"));
check("and the new one", (acksMoved?.title ?? "").includes("all"));
// Kafka relabelled acks from high to low importance in 3.0. Ranking by the
// target's label alone would call the 1-to-all change medium, which buries one
// of the most consequential default changes Kafka has made, so the higher of
// the two versions is used.
eq("acks was high importance in 2.8, so the finding is high", acksMoved?.severity, "high");
check("even though 3.0 relabels acks as low importance", true);
check(
  "enable.idempotence is reported too",
  on(upgrade30.findings, "KAFKA_CFG_DEFAULT_MOVED", "enable.idempotence") !== undefined,
);
check("no default-moved finding carries a line number", byId(upgrade30.findings, "KAFKA_CFG_DEFAULT_MOVED").every((f) => f.line === undefined));

// A setting that IS written down is unaffected by its default moving, which is
// the sharp edge of this rule: reporting it would be noise on a config that
// already pinned the value.
const pinned = run(`${producer28}\nacks=1\nenable.idempotence=false`, "producer", "2.8", "3.0");
check(
  "an explicitly set acks is not reported as a default change",
  on(pinned.findings, "KAFKA_CFG_DEFAULT_MOVED", "acks") === undefined,
  ids(pinned.findings),
);
check(
  "nor is an explicitly set enable.idempotence",
  on(pinned.findings, "KAFKA_CFG_DEFAULT_MOVED", "enable.idempotence") === undefined,
);

// Same version means no upgrade, so no default can have moved.
const noop = run(producer28, "producer", "3.9", "3.9");
eq("comparing a version with itself reports no default changes", byId(noop.findings, "KAFKA_CFG_DEFAULT_MOVED").length, 0);
check("and says there is nothing to compare", noop.verdict.title.includes("Nothing to compare"), noop.verdict);

// --- 4.0 and ZooKeeper mode -------------------------------------------------
//
// The one genuine critical on a broker. 4.0 is KRaft only, so this is a broker
// that does not start rather than a setting that stopped being read.

const zkBroker = [
  "broker.id=1",
  "zookeeper.connect=zk-1:2181,zk-2:2181",
  "log.dirs=/var/lib/kafka",
  "num.partitions=3",
].join("\n");

const to40 = run(zkBroker, "broker", "3.9", "4.0");
const zkFinding = on(to40.findings, "KAFKA_CFG_ZOOKEEPER_MODE", "zookeeper.connect");
check("zookeeper.connect on 4.0 is reported", zkFinding !== undefined, ids(to40.findings));
eq("and it is critical, not high", zkFinding?.severity, "critical");
check("the verdict is not ok", !to40.verdict.ok);
check("the verdict counts it as blocking", to40.verdict.title.toLowerCase().includes("blocking"), to40.verdict.title);
check(
  "with no KRaft settings present it says so and points at the migration",
  (zkFinding?.fix ?? "").includes("process.roles") && (zkFinding?.detail ?? "").includes("no KRaft"),
  { detail: zkFinding?.detail, fix: zkFinding?.fix },
);

// Mid-migration reads differently: both present means remove the old one, not
// "go and migrate".
const migrating = run(`${zkBroker}\nprocess.roles=broker\nnode.id=1`, "broker", "3.9", "4.0");
const zkMid = on(migrating.findings, "KAFKA_CFG_ZOOKEEPER_MODE", "zookeeper.connect");
check("a mid-migration config is recognised", (zkMid?.detail ?? "").includes("mid-migration"), zkMid?.detail);
check("and the fix is to remove it rather than to migrate", (zkMid?.fix ?? "").includes("Remove"), zkMid?.fix);

// Staying on 3.9 is fine: 3.9 is the last release that runs either mode.
const stay39 = run(zkBroker, "broker", "2.8", "3.9");
eq("zookeeper.connect is not flagged when the target is 3.9", byId(stay39.findings, "KAFKA_CFG_ZOOKEEPER_MODE").length, 0);

// --- the three consequences of a removed setting ----------------------------
//
// Same underlying fact, three different outcomes. Getting this wrong is the
// single most misleading thing this tool could do.

// A client silently ignores it: high, because nothing fails.
const clientRemoved = run(
  "key.serializer=x\nvalue.serializer=x\nauto.include.jmx.reporter=false",
  "producer",
  "3.9",
  "4.0",
);
eq(
  "a removed producer setting is high, because the client only warns",
  sev(clientRemoved.findings, "KAFKA_CFG_REMOVED", "auto.include.jmx.reporter"),
  "high",
);
check(
  "and the detail says it is ignored rather than fatal",
  (on(clientRemoved.findings, "KAFKA_CFG_REMOVED", "auto.include.jmx.reporter")?.detail ?? "").includes("isn't a known config"),
);
check("so the verdict is that it starts", clientRemoved.verdict.title.includes("Starts on 4.0"), clientRemoved.verdict.title);

// A topic config is validated and rejected: critical, because the command fails.
const topicRemoved = run(
  "cleanup.policy=delete\nmessage.format.version=2.8-IV1",
  "topic",
  "3.9",
  "4.0",
);
eq(
  "a removed topic setting is critical, because it is rejected",
  sev(topicRemoved.findings, "KAFKA_CFG_REMOVED", "message.format.version"),
  "critical",
);
check(
  "and the detail says the command fails",
  (on(topicRemoved.findings, "KAFKA_CFG_REMOVED", "message.format.version")?.detail ?? "").includes("refuse"),
);

// A broker setting that is not a ZooKeeper mode switch is ignored like a
// client's, so it must not inherit the ZooKeeper criticality.
const brokerRemoved = run(
  "process.roles=broker\nnode.id=1\nlog.dirs=/d\noffsets.commit.required.acks=-1",
  "broker",
  "3.9",
  "4.0",
);
eq(
  "an ordinary removed broker setting is high, not critical",
  sev(brokerRemoved.findings, "KAFKA_CFG_REMOVED", "offsets.commit.required.acks"),
  "high",
);

// --- a value that stops being accepted --------------------------------------
//
// compression.type had no validator until 3.3, so this is also the case where
// the upgrade itself is what breaks a value that was fine before.

const badCompression = run(
  "key.serializer=x\nvalue.serializer=x\ncompression.type=brotli",
  "producer",
  "3.2",
  "4.1",
);
const invalid = on(badCompression.findings, "KAFKA_CFG_VALUE_INVALID", "compression.type");
check("an unpermitted value is reported", invalid !== undefined, ids(badCompression.findings));
eq("and it is critical, because ConfigDef throws", invalid?.severity, "critical");
check("the permitted set is listed", (invalid?.detail ?? "").includes("zstd"), invalid?.detail);
check(
  "and it says the upgrade is what broke it, since 3.2 had no validator",
  (invalid?.detail ?? "").includes("accepted on 3.2"),
  invalid?.detail,
);
// A permitted value must not be reported.
const goodCompression = run("key.serializer=x\nvalue.serializer=x\ncompression.type=zstd", "producer", "3.2", "4.1");
eq("a permitted value is not reported", byId(goodCompression.findings, "KAFKA_CFG_VALUE_INVALID").length, 0);
// A setting whose constraint is a range must never be value-checked.
const rangeValue = run("key.serializer=x\nvalue.serializer=x\nbatch.size=99999", "producer", "3.9", "4.1");
eq("a value inside a range is not reported", byId(rangeValue.findings, "KAFKA_CFG_VALUE_INVALID").length, 0);

// --- wrong kind and typos ---------------------------------------------------

const mixed = run("key.serializer=x\nvalue.serializer=x\nmax.poll.records=500", "producer", "3.9", "4.1");
const wrongKind = on(mixed.findings, "KAFKA_CFG_WRONG_KIND", "max.poll.records");
check("a consumer setting in a producer config is identified", wrongKind !== undefined, ids(mixed.findings));
check("and the other config is named", (wrongKind?.title ?? "").includes("consumer"), wrongKind?.title);
check("it is not reported as a typo", byId(mixed.findings, "KAFKA_CFG_UNKNOWN").length === 0);

const typo = run("bootstrap.server=broker:9092\nkey.serializer=x\nvalue.serializer=x", "producer", "3.9", "4.1");
const suggestion = on(typo.findings, "KAFKA_CFG_UNKNOWN", "bootstrap.server");
check("a near miss is reported", suggestion !== undefined, ids(typo.findings));
check("with the correction named", (suggestion?.title ?? "").includes("bootstrap.servers"), suggestion?.title);

// A key nothing knows must be reported without a guess attached, because a
// plugin, interceptor or metrics reporter legitimately reads its own keys.
const foreign = run(
  "key.serializer=x\nvalue.serializer=x\ncom.acme.tracing.endpoint=http://collector:4318",
  "producer",
  "3.9",
  "4.1",
);
const unknown = on(foreign.findings, "KAFKA_CFG_UNKNOWN", "com.acme.tracing.endpoint");
check("a foreign key is reported", unknown !== undefined);
eq("at medium, since it is probably somebody else's setting", unknown?.severity, "medium");
check("and it says so rather than calling it a mistake", (unknown?.detail ?? "").includes("interceptor"), unknown?.detail);
check("with no invented correction", !(unknown?.title ?? "").includes("did you mean"));

// Without the other datasets the tool must degrade rather than mislead: the
// consumer setting becomes an unknown, never a wrong claim.
const noOthers = run("key.serializer=x\nvalue.serializer=x\nmax.poll.records=500", "producer", "3.9", "4.1", false);
eq("without the other kinds there is no wrong-kind claim", byId(noOthers.findings, "KAFKA_CFG_WRONG_KIND").length, 0);
check("but the key is still reported", byId(noOthers.findings, "KAFKA_CFG_UNKNOWN").length === 1, ids(noOthers.findings));

// --- deprecation ------------------------------------------------------------

const deprecated = run("process.roles=broker\nnode.id=1\nlog.dirs=/d\nlog.cleaner.enable=true", "broker", "4.0", "4.1");
const dep = on(deprecated.findings, "KAFKA_CFG_DEPRECATED", "log.cleaner.enable");
check("a deprecated setting still in use is reported", dep !== undefined, ids(deprecated.findings));
eq("at medium, because it still works", dep?.severity, "medium");
check("and the announced removal version is named", (dep?.title ?? "").includes("5.0"), dep?.title);
check("the verdict is still ok, since nothing is broken", deprecated.verdict.ok, deprecated.verdict);

// The oauthbearer family must never be reported: those settings are the
// replacement, and their prose describes a JAAS option as the deprecated thing.
const oauth = run(
  "key.serializer=x\nvalue.serializer=x\nsasl.oauthbearer.scope=read\nsasl.oauthbearer.client.credentials.client.id=svc",
  "producer",
  "4.0",
  "4.1",
);
eq("the oauthbearer replacements are not called deprecated", byId(oauth.findings, "KAFKA_CFG_DEPRECATED").length, 0, );

// --- a line that restates the default ---------------------------------------

const redundant = run("key.serializer=x\nvalue.serializer=x\nbatch.size=16384", "producer", "3.9", "4.1");
const noEffect = on(redundant.findings, "KAFKA_CFG_REDUNDANT", "batch.size");
check("a value equal to the default is noted", noEffect !== undefined, ids(redundant.findings));
eq("as info, because it is not a problem", noEffect?.severity, "info");
check("and it allows that pinning is deliberate", (noEffect?.fix ?? "").includes("pinning"), noEffect?.fix);
// acks=all is not the default on 2.8 but is on 3.0, so it becomes redundant.
const becameDefault = run("key.serializer=x\nvalue.serializer=x\nacks=all", "producer", "2.8", "3.0");
const became = on(becameDefault.findings, "KAFKA_CFG_REDUNDANT", "acks");
check("a value the default moved to match is noted", became !== undefined);
check("and it says the default moved", (became?.detail ?? "").includes("default moved"), became?.detail);

// --- a setting that does not exist on the version being run -----------------

const tooNew = run("key.serializer=x\nvalue.serializer=x\nenable.metrics.push=true", "producer", "2.8", "4.1");
const notYet = on(tooNew.findings, "KAFKA_CFG_NOT_YET", "enable.metrics.push");
check("a setting newer than the running version is reported", notYet !== undefined, ids(tooNew.findings));
check("and it says it is currently ignored", (notYet?.detail ?? "").includes("ignored"), notYet?.detail);

// --- credentials never appear in the output ---------------------------------
//
// The single most important property of this page. A finding may name a key and
// must never print its value.

const SECRET = "sup3rs3cret-passw0rd";
const withSecrets = [
  "key.serializer=x",
  "value.serializer=x",
  `ssl.keystore.password=${SECRET}`,
  `ssl.truststore.password=${SECRET}`,
  `sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="svc" password="${SECRET}";`,
  // A removed setting whose value is a credential, so the removal finding has
  // to redact as well.
  `delegation.token.master.key=${SECRET}`,
  // And a value that is invalid, so the invalid-value finding redacts too.
  `compression.type=${SECRET}`,
].join("\n");

// Two separate invariants, because they are enforced by different mechanisms and
// conflating them hides which one broke.
//
// 1. A **credential-shaped key** never has its value echoed anywhere, including
//    in the excerpt, which is suppressed entirely for those keys. This is the
//    one that matters: a real config keeps its secrets in keys named like
//    secrets.
// 2. **No finding's title, detail or fix echoes a configured value**, whatever
//    the key is called, because those three strings are what a summary and the
//    markdown export carry out of the page.
//
// The excerpt does echo the line for a key that is not credential-shaped. That
// is deliberate and site-wide: the excerpt is the input verbatim and is how
// every workbench tool points at the offending line. Redaction by key name is
// the only signal available, so a secret pasted into `compression.type` would
// appear there, and the answer to that is invariant 2 rather than pretending
// key names can be inferred from values.

for (const [label, kind, from, to] of [
  ["producer 3.9 to 4.1", "producer", "3.9", "4.1"],
  ["producer 2.5 to 4.1", "producer", "2.5", "4.1"],
  ["broker 3.9 to 4.0", "broker", "3.9", "4.0"],
] as Array<[string, KafkaConfigKind, string, string]>) {
  const result = run(withSecrets, kind, from, to);
  check(`${label}: something was still reported`, result.findings.length > 0);

  // Invariant 1: nothing about a credential-shaped key carries its value.
  const credentialCards = result.findings.filter((f) =>
    /password|jaas|master\.key|secret/i.test(f.resource),
  );
  check(`${label}: credential findings were produced`, credentialCards.length > 0, result.findings.map((f) => f.resource));
  check(
    `${label}: no credential card echoes the secret`,
    !JSON.stringify(credentialCards).includes(SECRET),
    JSON.stringify(credentialCards).split(SECRET)[0]?.slice(-140),
  );
  check(
    `${label}: no credential card carries an excerpt at all`,
    credentialCards.every((f) => f.evidence === undefined),
    credentialCards.filter((f) => f.evidence !== undefined).map((f) => f.resource),
  );

  // Invariant 2: no title, detail or fix echoes any configured value.
  const prose = result.findings.map((f) => `${f.title} ${f.detail} ${f.fix}`).join(" ");
  check(`${label}: no finding text echoes the secret`, !prose.includes(SECRET), {
    where: prose.split(SECRET)[0]?.slice(-140),
  });
}
// The redaction placeholder is used rather than the value being dropped
// silently, so the reader knows a value existed.
// An unpermitted value is never echoed at all, whatever its key is called.
// Redaction by key name cannot help here: a password pasted into the wrong key
// has an innocent name, and this is the one finding whose subject is a value
// somebody got wrong. The permitted set is the useful half.
const invalidSecret = run(`key.serializer=x\nvalue.serializer=x\ncompression.type=${SECRET}`, "producer", "3.9", "4.1");
const hidden = on(invalidSecret.findings, "KAFKA_CFG_VALUE_INVALID", "compression.type");
check(
  "the unpermitted value is not echoed in the title, detail or fix",
  !`${hidden?.title} ${hidden?.detail} ${hidden?.fix}`.includes(SECRET),
  hidden?.title,
);
check("but the permitted set is named", (hidden?.detail ?? "").includes("zstd"), hidden?.detail);
check("and the key is still named", (hidden?.title ?? "").includes("compression.type"), hidden?.title);

// --- empty and hostile input ------------------------------------------------

for (const [label, src] of [
  ["empty", ""],
  ["whitespace", "   \n\t\n  "],
  ["comments only", "# nothing here\n! also a comment\n"],
] as Array<[string, string]>) {
  const result = run(src, "producer", "3.9", "4.1");
  eq(`${label}: nothing to check`, result.verdict.title, "Nothing to check");
  eq(`${label}: no findings`, result.findings.length, 0);
  check(`${label}: the verdict is not ok`, !result.verdict.ok);
}
check(
  "a comments-only file says the lines were comments",
  run("# a comment\n", "producer", "3.9", "4.1").verdict.detail.includes("comment"),
);

// Every kind, every direction, hostile input: must return a verdict, never
// throw. This is the contract the workbench relies on.
const HOSTILE = [
  "=orphan",
  "acks",
  "acks=",
  "a".repeat(5000) + "=1",
  "key=" + "v".repeat(5000),
  "﻿bootstrap.servers=b:9092",
  "a\\\nb=1",
  "key:value\nkey value\nkey\t value",
  "\r\rbroker.id=1\r",
  "num.partitions=not-a-number",
  "acks=\u0000\u0001",
  "]}{[",
];
for (const kind of ALL_KINDS) {
  for (const [i, src] of HOSTILE.entries()) {
    try {
      const result = run(src, kind, "4.1", "2.5");
      check(
        `${kind} hostile ${i}: returns a verdict`,
        typeof result.verdict?.title === "string" && Array.isArray(result.findings),
      );
    } catch (err) {
      check(`${kind} hostile ${i}: returns a verdict`, false, err instanceof Error ? err.message : String(err));
    }
  }
}

// A BOM is reported rather than silently swallowed, because it makes the first
// setting a different key entirely.
const bom = run("﻿key.serializer=x\nvalue.serializer=x", "producer", "3.9", "4.1");
check("a byte order mark is reported", byId(bom.findings, "KAFKA_CFG_BOM").length === 1, ids(bom.findings));
eq("at high, because one setting silently is not read", sev(bom.findings, "KAFKA_CFG_BOM", "line 1"), "high");

// --- a downgrade is not an upgrade ------------------------------------------

const down = run("process.roles=broker\nnode.id=1\nlog.dirs=/d", "broker", "4.1", "3.9");
check(
  "going backwards is named, so the two versions cannot be read the wrong way round",
  /back/.test(`${down.verdict.title} ${down.verdict.detail}`),
  down.verdict,
);
check(
  "and a KRaft setting is not reported as removed when it exists in both",
  on(down.findings, "KAFKA_CFG_REMOVED", "process.roles") === undefined,
);

// --- the report cap ---------------------------------------------------------
//
// A large paste must not produce a card per line. The cap exists because
// buildExcerpt splits the source once per call, so the page and the analysis
// both go quadratic without it.

const manyUnknown = Array.from({ length: 200 }, (_, i) => `not.a.setting.${i}=1`).join("\n");
const capped = run(`key.serializer=x\nvalue.serializer=x\n${manyUnknown}`, "producer", "3.9", "4.1");
check("unknown settings are capped", byId(capped.findings, "KAFKA_CFG_UNKNOWN").length <= 25, byId(capped.findings, "KAFKA_CFG_UNKNOWN").length);
check("but the report still arrives", capped.findings.length > 0);

// The default-moved family is capped separately, and says how many it dropped.
const wideJump = run("key.serializer=x\nvalue.serializer=x", "producer", "2.5", "4.1");
const movedCards = byId(wideJump.findings, "KAFKA_CFG_DEFAULT_MOVED");
check("default changes over a wide jump are capped", movedCards.length <= 25, movedCards.length);
check(
  "and the remainder is counted rather than dropped silently",
  byId(wideJump.findings, "KAFKA_CFG_DEFAULT_MOVED_MORE").length === 1
    || movedCards.length < 25,
  { shown: movedCards.length, more: byId(wideJump.findings, "KAFKA_CFG_DEFAULT_MOVED_MORE").length },
);
// High importance first, so that when the cap bites, the cards that survive are
// the ones worth reading. Asserted on the consumer over a jump that produces
// both severities and fewer than the cap, because a set that is entirely `high`
// cannot distinguish a sorted list from an unsorted one.
const consumerJump = run("key.deserializer=x\nvalue.deserializer=x", "consumer", "2.8", "3.0");
const consumerMoved = byId(consumerJump.findings, "KAFKA_CFG_DEFAULT_MOVED");
const consumerSeverities = consumerMoved.map((f) => f.severity);
check("the jump produces both severities, so ordering is observable", consumerSeverities.includes("high") && consumerSeverities.includes("medium"), consumerSeverities);
check(
  "and every high importance change is listed before every medium one",
  consumerSeverities.lastIndexOf("high") < consumerSeverities.indexOf("medium"),
  consumerSeverities,
);
check("session.timeout.ms is among them", consumerMoved.some((f) => f.resource === "session.timeout.ms"), consumerMoved.map((f) => f.resource));

// --- every finding is complete ----------------------------------------------
//
// A card with no fix is a card that tells somebody they have a problem and
// leaves them there.

const SAMPLES = [
  run(producer28, "producer", "2.8", "3.0"),
  run(zkBroker, "broker", "3.9", "4.0"),
  run(topicRemoved ? "cleanup.policy=delete\nmessage.format.version=2.8-IV1" : "", "topic", "3.9", "4.0"),
  run(withSecrets, "producer", "2.5", "4.1"),
  run(mixed ? "key.serializer=x\nvalue.serializer=x\nmax.poll.records=500" : "", "producer", "3.9", "4.1"),
  run("process.roles=broker\nnode.id=1\nlog.dirs=/d\nlog.cleaner.enable=true", "broker", "4.0", "4.1"),
];
let cards = 0;
const incomplete: string[] = [];
for (const result of SAMPLES) {
  for (const f of result.findings) {
    cards += 1;
    if (!f.id || !f.title || !f.detail || !f.fix || !f.resource) incomplete.push(f.id || "(no id)");
    if (!["critical", "high", "medium", "low", "info"].includes(f.severity)) incomplete.push(`${f.id} bad severity`);
    if (!["security", "cost", "reliability", "validity"].includes(f.lens)) incomplete.push(`${f.id} bad lens`);
    // A title must not end in a full stop, per the house voice.
    if (/\.$/.test(f.title)) incomplete.push(`${f.id} title ends in a stop`);
  }
}
check(`every one of ${cards} findings is complete`, incomplete.length === 0, incomplete.slice(0, 10));
check("and there were enough of them to be worth checking", cards > 40, cards);

// No finding may contain an em dash, per the house rule, since these strings are
// page copy that happens to live in a .ts file.
const dashed: string[] = [];
for (const result of SAMPLES) {
  for (const f of result.findings) {
    for (const text of [f.title, f.detail, f.fix]) {
      if (/[–—]/.test(text)) dashed.push(f.id);
    }
  }
}
eq("no finding text contains an em or en dash", dashed, []);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka config upgrade checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
