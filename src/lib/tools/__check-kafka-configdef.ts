// Harness for the versioned ConfigDef dataset and its accessor.
//
// This dataset is the foundation for six pages, so a wrong default here is a
// wrong answer on all of them at once, and worse than no answer because it
// carries Kafka's own authority.
//
// The expectations below were written from Kafka's release history and the
// relevant KIPs BEFORE the dataset was read, which is the only way this file
// tests anything: asserting that the JSON says what the JSON says would pass on
// a dataset scraped entirely wrong. Where the two disagreed, the disagreement
// was chased to a source rather than resolved by editing the expectation.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-configdef.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kconfigdef.mjs" && node "$TEMP/kconfigdef.mjs"

import {
  asConfigDefSet,
  asConfigDefDocs,
  describe,
  compareVersions,
  minorLine,
  presentIn,
  fieldAt,
  changesFor,
  resolve,
  lookup,
  isKnown,
  allNames,
  newestVersion,
  removedBetween,
  addedBetween,
  changedBetween,
  defaultAt,
  isDefaultValue,
  suggestName,
  type ConfigDefSet,
  type ConfigDefDocs,
  type ConfigField,
  type DescriptionBlock,
} from "./kafka-configdef";

import brokerJson from "../../data/kafka-configdef/broker.json";
import topicJson from "../../data/kafka-configdef/topic.json";
import producerJson from "../../data/kafka-configdef/producer.json";
import consumerJson from "../../data/kafka-configdef/consumer.json";
import streamsJson from "../../data/kafka-configdef/streams.json";
import adminJson from "../../data/kafka-configdef/admin.json";
import connectJson from "../../data/kafka-configdef/connect.json";

import brokerDocs from "../../data/kafka-configdef/broker.docs.json";
import producerDocs from "../../data/kafka-configdef/producer.docs.json";
import streamsDocs from "../../data/kafka-configdef/streams.docs.json";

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

const broker = asConfigDefSet(brokerJson, "broker");
const topic = asConfigDefSet(topicJson, "topic");
const producer = asConfigDefSet(producerJson, "producer");
const consumer = asConfigDefSet(consumerJson, "consumer");
const streams = asConfigDefSet(streamsJson, "streams");
const admin = asConfigDefSet(adminJson, "admin");
const connect = asConfigDefSet(connectJson, "connect");

const SETS: Array<[string, ConfigDefSet]> = [
  ["broker", broker],
  ["topic", topic],
  ["producer", producer],
  ["consumer", consumer],
  ["streams", streams],
  ["admin", admin],
  ["connect", connect],
];

// --- version arithmetic ------------------------------------------------------
//
// Kafka has never shipped a 3.10, which is exactly why a string compare here
// survives every test anyone would think to write.

check("3.10 sorts after 3.9", compareVersions("3.10", "3.9") > 0);
check("3.9 sorts before 4.0", compareVersions("3.9", "4.0") < 0);
check("2.8 sorts before 3.0", compareVersions("2.8", "3.0") < 0);
check("equal versions compare equal", compareVersions("3.6", "3.6") === 0);
check("a patch release sorts after its minor", compareVersions("3.9.1", "3.9") > 0);
eq("a patch release reduces to its minor line", minorLine("3.9.1"), "3.9");
eq("a minor line is already reduced", minorLine("4.0"), "4.0");
eq("a bare major reduces with a zero minor", minorLine("4"), "4.0");

// --- the 3.0 producer defaults, which are the reason this dataset exists -----
//
// KIP-679 made the idempotent producer the default in 3.0, which changed both
// `acks` and `enable.idempotence`. A linter that does not know the version
// reports one of the two eras wrong for every config it reads.

const acks = lookup(producer, "acks");
check("acks is a known producer setting", acks !== null);
eq("acks defaulted to 1 in 2.8", fieldAt(acks!, "default", "2.8"), "1");
eq("acks defaults to all from 3.0", fieldAt(acks!, "default", "3.0"), "all");
eq("acks still defaults to all in 4.1", fieldAt(acks!, "default", "4.1"), "all");
eq("the acks default has exactly one change point", changesFor(acks!, "default").length, 2);
eq("and it lands on 3.0", changesFor(acks!, "default")[1][0], "3.0");
// A field that never changed still reports one point, at the version the
// setting arrived. A caller rendering a history must not have to special-case
// the constant field, and an empty list there would read as "never set".
eq(
  "a field that never changed reports one point at its since",
  changesFor(lookup(topic, "retention.ms")!, "default"),
  [["2.5", "604800000"]],
);
eq(
  "a field that was never set at all reports no points",
  changesFor(lookup(producer, "acks")!, "updateMode"),
  [],
);

const idempotence = lookup(producer, "enable.idempotence")!;
eq("enable.idempotence was false in 2.8", fieldAt(idempotence, "default", "2.8"), "false");
eq("enable.idempotence is true from 3.0", fieldAt(idempotence, "default", "3.0"), "true");

// KIP-794 deprecated DefaultPartitioner in 3.3 and the default became null.
const partitioner = lookup(producer, "partitioner.class")!;
check(
  "partitioner.class named DefaultPartitioner before 3.3",
  (fieldAt(partitioner, "default", "3.2") ?? "").includes("DefaultPartitioner"),
  fieldAt(partitioner, "default", "3.2"),
);
eq("partitioner.class defaults to null from 3.3", fieldAt(partitioner, "default", "3.3"), "null");

// KIP-735 raised the consumer session timeout in 3.0.
const session = lookup(consumer, "session.timeout.ms")!;
eq("session.timeout.ms was 10000 in 2.8", fieldAt(session, "default", "2.8"), "10000");
eq("session.timeout.ms is 45000 from 3.0", fieldAt(session, "default", "3.0"), "45000");
// The documentation started annotating durations in 2.6 ("10000 (10 seconds)").
// Left in the default that made 110 settings look like they changed in 2.6, and
// broke every comparison against a configured value. The annotation belongs in
// its own field and the default must be the bare number in every version.
eq("the 2.6 annotation did not become a default change", changesFor(session, "default").length, 2);
check(
  "no default anywhere carries its human reading",
  SETS.every(([, set]) =>
    allNames(set).every((n) =>
      changesFor(set.settings[n], "default").every(([, v]) => v === null || !v.includes("("))
    )
  ),
);
eq("the reading is kept separately", fieldAt(session, "defaultReading", "3.0"), "45 seconds");
eq("and it is absent before 2.6, when Kafka did not publish it", fieldAt(session, "defaultReading", "2.5"), null);
eq("retention.ms reads as 7 days", fieldAt(lookup(topic, "retention.ms")!, "defaultReading", "4.1"), "7 days");
eq("segment.bytes reads as 1 gibibyte", fieldAt(lookup(topic, "segment.bytes")!, "defaultReading", "4.1"), "1 gibibyte");
// A setting whose default is not a duration or a size has no reading at all.
eq("acks has no human reading", fieldAt(acks!, "defaultReading", "4.1"), null);

// Kafka 4.0 changed the producer linger from 0 to 5 milliseconds, which changes
// the latency profile of every default producer and is easy to miss.
eq("linger.ms was 0 before 4.0", fieldAt(lookup(producer, "linger.ms")!, "default", "3.9"), "0");
eq("linger.ms is 5 from 4.0", fieldAt(lookup(producer, "linger.ms")!, "default", "4.0"), "5");

// --- the 4.0 removals -------------------------------------------------------
//
// 4.0 is KRaft only, so ZooKeeper settings stop existing rather than being
// merely deprecated. This is the deprecated-config checker's whole job.

const zkConnect = lookup(broker, "zookeeper.connect")!;
check("zookeeper.connect exists in 3.9", presentIn(zkConnect, "3.9"));
check("zookeeper.connect is gone in 4.0", !presentIn(zkConnect, "4.0"));
eq("and the dataset records 3.9 as its last version", zkConnect.until, "3.9");
// The patch-release trap: 3.9.1 must still report the setting as present.
check("zookeeper.connect exists in 3.9.1", presentIn(zkConnect, "3.9.1"));
check("resolve returns null for a version the setting is absent from", resolve(broker, "zookeeper.connect", "4.0") === null);
check("and a value for one it is present in", resolve(broker, "zookeeper.connect", "3.9") !== null);
eq("fieldAt returns null rather than the nearest value", fieldAt(zkConnect, "default", "4.0"), null);

const messageFormat = lookup(topic, "message.format.version")!;
eq("topic message.format.version was removed after 3.9", messageFormat.until, "3.9");

// KRaft arrived in 3.0, so its settings do not exist before that.
const processRoles = lookup(broker, "process.roles")!;
eq("process.roles arrived in 3.0", processRoles.since, "3.0");
check("process.roles does not exist in 2.8", !presentIn(processRoles, "2.8"));
check("process.roles exists in 4.1", presentIn(processRoles, "4.1"));

const removed = removedBetween(broker, "3.9", "4.0");
check("the 3.9 to 4.0 broker removals include zookeeper.connect", removed.includes("zookeeper.connect"));
check("and there are many of them, not one", removed.length > 20, removed.length);
check(
  "most of them are ZooKeeper settings",
  removed.filter((n) => n.startsWith("zookeeper.")).length >= 10,
  removed.filter((n) => n.startsWith("zookeeper.")).length,
);
eq("nothing is removed between a version and itself", removedBetween(broker, "4.0", "4.0"), []);
eq("nothing is added between a version and itself", addedBetween(broker, "4.0", "4.0"), []);
check("KRaft settings are added between 2.8 and 3.0", addedBetween(broker, "2.8", "3.0").includes("process.roles"));

// The direction has to matter. Removals one way are additions the other.
check(
  "removedBetween is not symmetric",
  addedBetween(broker, "3.9", "4.0").length !== removedBetween(broker, "3.9", "4.0").length
    || !removedBetween(broker, "3.9", "4.0").includes("zookeeper.connect")
    || !addedBetween(broker, "3.9", "4.0").includes("zookeeper.connect"),
);
check("zookeeper.connect is an addition going backwards", addedBetween(broker, "4.0", "3.9").includes("zookeeper.connect"));

// --- a setting that vanished and came back ----------------------------------
//
// Tiered storage shipped a first cut of these in 3.0, they were withdrawn for
// 3.1 through 3.5, and they returned in 3.6. A since/until pair cannot describe
// that, and flattening it would tell someone on 3.3 that a setting they cannot
// configure is available. These five are the reason `gaps` exists.

const remoteStorage = lookup(topic, "remote.storage.enable")!;
eq("remote.storage.enable first appeared in 3.0", remoteStorage.since, "3.0");
eq("and it records the versions it was withdrawn for", remoteStorage.gaps, ["3.1", "3.2", "3.3", "3.4", "3.5"]);
check("it exists in 3.0", presentIn(remoteStorage, "3.0"));
check("it does not exist in 3.3", !presentIn(remoteStorage, "3.3"));
check("it exists again in 3.6", presentIn(remoteStorage, "3.6"));
check("and in 4.1", presentIn(remoteStorage, "4.1"));
eq("resolving it in the gap returns nothing", resolve(topic, "remote.storage.enable", "3.3"), null);
check("resolving it after the gap returns something", resolve(topic, "remote.storage.enable", "3.6") !== null);
// The gap must be visible as a removal and an addition in the right direction.
check("it counts as removed from 3.0 to 3.3", removedBetween(topic, "3.0", "3.3").includes("remote.storage.enable"));
check("and as added from 3.3 to 3.6", addedBetween(topic, "3.3", "3.6").includes("remote.storage.enable"));
// A field must not resolve to a value inside the gap.
eq("no default resolves inside the gap", fieldAt(remoteStorage, "default", "3.3"), null);
check("a default does resolve after it", fieldAt(remoteStorage, "default", "3.6") !== null);

const migrationPolicy = lookup(broker, "group.consumer.migration.policy")!;
eq("a one-version gap is recorded too", migrationPolicy.gaps, ["3.9"]);
check("and the version inside it reports absent", !presentIn(migrationPolicy, "3.9"));
check("while the versions either side do not", presentIn(migrationPolicy, "3.8") && presentIn(migrationPolicy, "4.0"));

// --- defaults across the other kinds ----------------------------------------
//
// Written from memory of the documented values, as a spot check that the scrape
// read the Default column and not the neighbouring one.

const expectedDefaults: Array<[string, ConfigDefSet, string, string]> = [
  ["producer", producer, "batch.size", "16384"],
  ["producer", producer, "buffer.memory", "33554432"],
  ["producer", producer, "max.request.size", "1048576"],
  ["producer", producer, "request.timeout.ms", "30000"],
  ["producer", producer, "delivery.timeout.ms", "120000"],
  ["producer", producer, "max.in.flight.requests.per.connection", "5"],
  ["producer", producer, "retries", "2147483647"],
  ["producer", producer, "compression.type", "none"],
  ["producer", producer, "transaction.timeout.ms", "60000"],
  ["consumer", consumer, "max.poll.records", "500"],
  ["consumer", consumer, "max.poll.interval.ms", "300000"],
  ["consumer", consumer, "auto.offset.reset", "latest"],
  ["consumer", consumer, "enable.auto.commit", "true"],
  ["consumer", consumer, "heartbeat.interval.ms", "3000"],
  ["consumer", consumer, "fetch.min.bytes", "1"],
  ["consumer", consumer, "fetch.max.wait.ms", "500"],
  ["consumer", consumer, "isolation.level", "read_uncommitted"],
  ["topic", topic, "cleanup.policy", "delete"],
  ["topic", topic, "retention.ms", "604800000"],
  ["topic", topic, "min.insync.replicas", "1"],
  ["topic", topic, "segment.bytes", "1073741824"],
  ["topic", topic, "max.message.bytes", "1048588"],
  ["broker", broker, "num.partitions", "1"],
  ["broker", broker, "num.network.threads", "3"],
  ["broker", broker, "num.io.threads", "8"],
  ["broker", broker, "log.retention.hours", "168"],
  ["broker", broker, "default.replication.factor", "1"],
  ["broker", broker, "offsets.topic.replication.factor", "3"],
  ["broker", broker, "transaction.state.log.min.isr", "2"],
  ["broker", broker, "min.insync.replicas", "1"],
  ["broker", broker, "auto.create.topics.enable", "true"],
  ["broker", broker, "unclean.leader.election.enable", "false"],
  ["broker", broker, "group.initial.rebalance.delay.ms", "3000"],
];

for (const [kind, set, name, expected] of expectedDefaults) {
  const entry = lookup(set, name);
  check(`${kind}/${name} is a known setting`, entry !== null);
  if (entry) {
    eq(`${kind}/${name} defaults to ${expected} in 4.1`, fieldAt(entry, "default", "4.1"), expected);
  }
}

// --- types and importance ---------------------------------------------------

eq("acks is typed string, not int", fieldAt(acks!, "type", "4.1"), "string");
eq("batch.size is typed int", fieldAt(lookup(producer, "batch.size")!, "type", "4.1"), "int");
eq("linger.ms is typed long", fieldAt(lookup(producer, "linger.ms")!, "type", "4.1"), "long");
eq("enable.idempotence is typed boolean", fieldAt(idempotence, "type", "4.1"), "boolean");
eq("bootstrap.servers is typed list", fieldAt(lookup(producer, "bootstrap.servers")!, "type", "4.1"), "list");
eq(
  "bootstrap.servers is high importance",
  fieldAt(lookup(producer, "bootstrap.servers")!, "importance", "4.1"),
  "high",
);

// Only the topic kind has a server default, and only the broker kind has an
// update mode. A scrape that put a row under the wrong field would show here.
eq(
  "a topic setting names the broker setting behind it",
  fieldAt(lookup(topic, "cleanup.policy")!, "serverDefault", "4.1"),
  "log.cleanup.policy",
);
eq(
  "a broker setting carries its update mode",
  fieldAt(lookup(broker, "log.retention.hours")!, "updateMode", "4.1"),
  "read-only",
);
check(
  "a cluster-wide broker setting says so",
  fieldAt(lookup(broker, "min.insync.replicas")!, "updateMode", "4.1") === "cluster-wide",
  fieldAt(lookup(broker, "min.insync.replicas")!, "updateMode", "4.1"),
);
check(
  "no producer setting has an update mode",
  allNames(producer).every((n) => fieldAt(lookup(producer, n)!, "updateMode", "4.1") === null),
);
check(
  "no producer setting has a server default",
  allNames(producer).every((n) => fieldAt(lookup(producer, n)!, "serverDefault", "4.1") === null),
);

// --- what a default means ---------------------------------------------------
//
// The documentation writes three different things that all look like "nothing",
// and a linter that conflates them reports a required setting as configured.

// `key.serializer` is documented with an empty Default cell, which means there
// is no default and the client will not start without one. That is a different
// thing from a default of null and from a default of the empty string, and a
// linter that conflates the three reports a missing required setting as fine.
const serializer = lookup(producer, "key.serializer")!;
const serializerDefault = defaultAt(serializer, "4.1");
check("key.serializer has no default and must be supplied", serializerDefault.isRequired);
check("and it is not a null default", !serializerDefault.isNull);
eq("so it has no value", serializerDefault.value, null);
for (const [kind, set, name] of [
  ["producer", producer, "value.serializer"],
  ["consumer", consumer, "key.deserializer"],
  ["consumer", consumer, "value.deserializer"],
  ["broker", broker, "node.id"],
  ["streams", streams, "application.id"],
] as Array<[string, ConfigDefSet, string]>) {
  check(`${kind}/${name} is required`, defaultAt(lookup(set, name)!, "4.1").isRequired);
}

// The same key is required in one kind and defaulted in another, which is real
// and is the kind of thing a single shared list of "required Kafka settings"
// gets wrong. ProducerConfig documents an empty list; StreamsConfig requires it.
const bootstrap = lookup(producer, "bootstrap.servers")!;
check("producer bootstrap.servers is not documented as required", !defaultAt(bootstrap, "4.1").isRequired);
eq("its default is the empty list", defaultAt(bootstrap, "4.1").value, "");
check("but streams bootstrap.servers is required", defaultAt(lookup(streams, "bootstrap.servers")!, "4.1").isRequired);

const clientId = lookup(producer, "client.id")!;
const clientIdDefault = defaultAt(clientId, "4.1");
check("client.id has a default", !clientIdDefault.isRequired);
eq("and it is the empty string, not two quote characters", clientIdDefault.value, "");

const nullDefault = defaultAt(lookup(broker, "advertised.listeners")!, "4.1");
check("advertised.listeners defaults to null", nullDefault.isNull);
eq("and null is not a value", nullDefault.value, null);

check("a configured value equal to the default is recognised", isDefaultValue(lookup(producer, "batch.size")!, "4.1", "16384"));
check("whitespace around it is trimmed first, as parseType does", isDefaultValue(lookup(producer, "batch.size")!, "4.1", "  16384  "));
check("a different value is not the default", !isDefaultValue(lookup(producer, "batch.size")!, "4.1", "32768"));
check("acks=1 is the default in 2.8", isDefaultValue(acks!, "2.8", "1"));
check("acks=1 is NOT the default in 3.0", !isDefaultValue(acks!, "3.0", "1"));
check("acks=all IS the default in 3.0", isDefaultValue(acks!, "3.0", "all"));
// A required setting has no default, so nothing can equal it.
check("nothing equals the default of a required setting", !isDefaultValue(serializer, "4.1", ""));
// An annotated default must compare against the bare number a config carries.
check("session.timeout.ms=45000 is the default in 4.1", isDefaultValue(session, "4.1", "45000"));
check("retention.ms=604800000 is the default", isDefaultValue(lookup(topic, "retention.ms")!, "4.1", "604800000"));

// --- typo suggestions -------------------------------------------------------
//
// The threshold is deliberately tight. A wrong guess on a public tool costs
// more trust than a silent "unknown setting" does.

eq("bootstrap.server suggests bootstrap.servers", suggestName(producer, "bootstrap.server"), "bootstrap.servers");
eq("acks with a typo suggests acks", suggestName(producer, "ack"), "acks");
eq("a plural slip on max.poll.records is caught", suggestName(consumer, "max.poll.record"), "max.poll.records");
check("an unrelated string suggests nothing", suggestName(producer, "this.is.not.a.kafka.setting") === null, suggestName(producer, "this.is.not.a.kafka.setting"));
check("an empty name suggests nothing", suggestName(producer, "") === null, suggestName(producer, ""));
check("a known name is not reported as a typo", isKnown(producer, "acks"));
check("a consumer setting is not known to the producer", !isKnown(producer, "max.poll.records"));
check("and the producer setting is not known to the consumer", !isKnown(consumer, "batch.size"));

// --- changedBetween ---------------------------------------------------------

const changes28to30 = changedBetween(producer, "2.8", "3.0");
check(
  "the 2.8 to 3.0 producer changes include the acks default",
  changes28to30.some((c) => c.name === "acks" && c.field === "default" && c.from === "1" && c.to === "all"),
);
check(
  "and the enable.idempotence default",
  changes28to30.some((c) => c.name === "enable.idempotence" && c.field === "default" && c.to === "true"),
);
eq("nothing changes between a version and itself", changedBetween(producer, "4.1", "4.1"), []);
check(
  "a setting absent from one side is not reported as a change",
  changedBetween(broker, "3.9", "4.0").every((c) => c.name !== "zookeeper.connect"),
);

// --- dataset integrity ------------------------------------------------------
//
// These are the checks that catch a scraper regression rather than a Kafka
// fact. They run over all 930 settings.

const FIELDS: ConfigField[] = [
  "type", "default", "defaultReading", "validValues",
  "importance", "serverDefault", "updateMode",
];
let integrity = 0;
const problems: string[] = [];
const note = (msg: string) => {
  if (problems.length < 12) problems.push(msg);
};

for (const [kind, set] of SETS) {
  const versions = set.meta.versions;
  eq(`${kind}: the dataset spans 2.5 to 4.1`, [versions[0], versions[versions.length - 1]], ["2.5", "4.1"]);
  eq(`${kind}: newestVersion is the last one`, newestVersion(set), "4.1");
  check(`${kind}: has settings`, allNames(set).length > 0);

  for (const name of allNames(set)) {
    const entry = set.settings[name];
    integrity += 1;

    // Every setting must have a type: it is the one row ConfigDef always emits,
    // so a missing one means the table was misread.
    if (fieldAt(entry, "type", entry.until ?? "4.1") === null) note(`${kind}/${name}: no type`);
    // since must be a real version, and until must not precede it.
    if (!versions.includes(entry.since)) note(`${kind}/${name}: since ${entry.since} not a dataset version`);
    if (entry.until !== null && !versions.includes(entry.until)) note(`${kind}/${name}: until ${entry.until} not a dataset version`);
    if (entry.until !== null && compareVersions(entry.until, entry.since) < 0) note(`${kind}/${name}: until precedes since`);
    // A setting present in the newest version must have until null, and one
    // absent from it must not. Otherwise `removed` lies.
    if (entry.until === null && !presentIn(entry, "4.1")) note(`${kind}/${name}: until null but absent from 4.1`);
    if (entry.until !== null && presentIn(entry, "4.1")) note(`${kind}/${name}: until set but present in 4.1`);
    // It must exist in its own first and last version.
    if (!presentIn(entry, entry.since)) note(`${kind}/${name}: absent from its own since`);
    if (entry.until !== null && !presentIn(entry, entry.until)) note(`${kind}/${name}: absent from its own until`);

    for (const field of FIELDS) {
      const points = changesFor(entry, field);
      // Change points must be in release order and must not repeat a version,
      // or fieldAt silently returns the wrong one.
      for (let i = 1; i < points.length; i += 1) {
        if (compareVersions(points[i][0], points[i - 1][0]) <= 0) {
          note(`${kind}/${name}.${field}: change points out of order at ${points[i][0]}`);
        }
      }
      // A change list must never repeat a value at consecutive points. A change
      // point that does not change anything is a claim that something changed,
      // and a page rendering the history states it as fact. This check was
      // originally written to allow a repeat across a version gap, which is
      // exactly the case that was producing them, so it caught nothing.
      for (let i = 1; i < points.length; i += 1) {
        if (points[i][1] === points[i - 1][1]) {
          note(`${kind}/${name}.${field}: change point at ${points[i][0]} changes nothing`);
        }
      }
      // The first change point cannot predate the setting.
      if (points.length && compareVersions(points[0][0], entry.since) < 0) {
        note(`${kind}/${name}.${field}: first change point predates since`);
      }
      // Every version the setting exists in must resolve the field to
      // something, or to null consistently. A field set in one version and
      // undefined in another is fine; a field that throws is not.
      for (const version of versions) {
        if (!presentIn(entry, version)) {
          if (fieldAt(entry, field, version) !== null) {
            note(`${kind}/${name}.${field}: value in ${version} where absent`);
          }
        }
      }
    }
  }
}
check(`integrity: ${integrity} settings, no structural problems`, problems.length === 0, problems);
eq("930 settings across the seven kinds", integrity, 930);

// --- deprecation, read out of the prose -------------------------------------
//
// The narrow pattern is the point. A `/deprecat/i` scan over the descriptions
// flags sixteen still-present settings, and fifteen of them are the
// `sasl.oauthbearer.*` family whose text says a JAAS *option* is deprecated
// while the setting itself is the replacement. Flagging those tells people to
// stop using the setting they should be moving to.

check("log.cleaner.enable is marked deprecated", lookup(broker, "log.cleaner.enable")?.deprecated === true);
eq("and its announced removal is read", lookup(broker, "log.cleaner.enable")?.removalAnnounced, "5.0");
check("it is still present, so removal is pending not done", lookup(broker, "log.cleaner.enable")?.until === null);

for (const [kind, set, name] of [
  ["producer", producer, "sasl.oauthbearer.scope"],
  ["producer", producer, "sasl.oauthbearer.client.credentials.client.id"],
  ["producer", producer, "sasl.oauthbearer.client.credentials.client.secret"],
  ["consumer", consumer, "sasl.oauthbearer.scope"],
  ["broker", broker, "sasl.oauthbearer.scope"],
  ["admin", admin, "sasl.oauthbearer.scope"],
  ["connect", connect, "sasl.oauthbearer.scope"],
] as Array<[string, ConfigDefSet, string]>) {
  const entry = lookup(set, name);
  check(`${kind}/${name} exists`, entry !== null);
  check(
    `${kind}/${name} is NOT flagged deprecated: it is the replacement`,
    entry?.deprecated === undefined,
  );
}

// Two independently derived fields agreeing is the strongest check available
// here. `removalAnnounced` comes from the prose; `until` comes from which
// versions the setting appears in. Where the announced version exists in the
// dataset, the setting must actually be gone by then.
let announced = 0;
let keptPromise = 0;
const brokenPromises: string[] = [];
for (const [kind, set] of SETS) {
  for (const name of allNames(set)) {
    const entry = set.settings[name];
    if (!entry.removalAnnounced) continue;
    announced += 1;
    const inDataset = set.meta.versions.includes(entry.removalAnnounced);
    if (!inDataset) continue; // 5.0 has not shipped, so nothing to check yet
    if (presentIn(entry, entry.removalAnnounced)) {
      brokenPromises.push(`${kind}/${name}: announced ${entry.removalAnnounced}, still present there`);
    } else {
      keptPromise += 1;
    }
  }
}
check("every announced removal inside the dataset actually happened", brokenPromises.length === 0, brokenPromises);
check("and several were checkable rather than all being in the future", keptPromise >= 5, { announced, keptPromise });
// auto.include.jmx.reporter is the worked example: announced for 4.0, gone in 4.0.
const jmx = lookup(producer, "auto.include.jmx.reporter")!;
eq("auto.include.jmx.reporter announced 4.0", jmx.removalAnnounced, "4.0");
eq("and it was last seen in 3.9", jmx.until, "3.9");
check("so it is absent from 4.0", !presentIn(jmx, "4.0"));

// --- house style in the scraped text ---------------------------------------
//
// The prose ships to the page, so it is subject to the same rules as anything
// written here. Kafka's own wording carries em dashes and a space before a
// comma; the scraper normalises both and this is what pins that.

const brokerText = asConfigDefDocs(brokerDocs, "broker.docs");
const producerText = asConfigDefDocs(producerDocs, "producer.docs");
const streamsText = asConfigDefDocs(streamsDocs, "streams.docs");

const proseFiles: Array<[string, ConfigDefDocs]> = [
  ["broker", brokerText],
  ["producer", producerText],
  ["streams", streamsText],
];

let dashes = 0;
let bareEntities = 0;
let spaceBeforePunct = 0;
let leftoverTags = 0;
let emptyBlocks = 0;
let described = 0;

for (const [, docs] of proseFiles) {
  for (const [, doc] of Object.entries(docs.descriptions)) {
    described += 1;
    if (doc.blocks.length === 0) emptyBlocks += 1;
    for (const block of doc.blocks) {
      const texts = block.kind === "p" ? [block.text] : block.items;
      for (const text of texts) {
        if (/[–—]/.test(text) || text.includes("&mdash;") || text.includes("&ndash;")) dashes += 1;
        if (/&(lt|gt|amp|quot|nbsp)\b/.test(text)) bareEntities += 1;
        if (/[^\s] +[,.;:]/.test(text)) spaceBeforePunct += 1;
        // A stray tag would mean the stripper missed a case. Angle brackets on
        // their own are expected: Kafka documents placeholders as <client.id>.
        if (/<\/?(p|ul|ol|li|code|a|b|i|br|table|tr|td|th)\b/i.test(text)) leftoverTags += 1;
      }
    }
  }
}
eq("no em or en dashes survive in the prose", dashes, 0);
eq("no bare entities survive", bareEntities, 0);
eq("no space before punctuation survives", spaceBeforePunct, 0);
eq("no HTML tags survive", leftoverTags, 0);
eq("every setting has at least one block of description", emptyBlocks, 0);
check("the prose files describe hundreds of settings", described > 500, described);

// The text of a block, whatever kind it is, so an assertion does not have to
// know whether the wording landed in a paragraph or a list item.
const blockText = (block: DescriptionBlock) =>
  block.kind === "p" ? block.text : block.items.join(" ");
const firstText = (docs: ConfigDefDocs, name: string) => {
  const doc = describe(docs, name);
  return doc ? blockText(doc.blocks[0]) : "";
};

// The placeholders that a naive tag stripper eats. Both were broken at first.
check(
  "streams client.id keeps its <client.id> placeholder",
  firstText(streamsText, "client.id").includes("<client.id>"),
  firstText(streamsText, "client.id"),
);
eq(
  "and its default keeps both placeholders",
  fieldAt(lookup(streams, "client.id")!, "default", "4.1"),
  "<application.id>-<random-UUID>",
);
check(
  "broker client.quota.callback.class keeps <user> and <client-id>",
  firstText(brokerText, "client.quota.callback.class").includes("<user>")
    && firstText(brokerText, "client.quota.callback.class").includes("<client-id>"),
  firstText(brokerText, "client.quota.callback.class"),
);

// A description carrying a list must keep it as a list, or partitioner.class
// reads as one run-on sentence.
const partitionerDoc = describe(producerText, "partitioner.class")!;
const partitionerList = partitionerDoc.blocks.find(
  (b): b is { kind: "ul" | "ol"; items: string[] } => b.kind === "ul"
);
check("partitioner.class keeps its list as a list", partitionerList !== undefined, partitionerDoc.blocks.map((b) => b.kind));
// partitioner.class is the one description in the whole dataset that nests two
// levels: its first item carries an inner <ol> of two steps. Those steps must
// stay inside their parent item, not become siblings of it. An item count is
// what pins that, because a "some list has at least two items" check passes
// just as well when the nested ones are promoted.
eq("its top-level list has exactly two items", partitionerList?.items.length, 2);
check(
  "and the nested steps are folded into the first item, not promoted",
  (partitionerList?.items[0] ?? "").includes("hash of the key")
    && (partitionerList?.items[0] ?? "").includes("sticky partition"),
  partitionerList?.items[0],
);
check(
  "the second item is the RoundRobinPartitioner, still its own item",
  (partitionerList?.items[1] ?? "").includes("RoundRobinPartitioner"),
  partitionerList?.items[1],
);
check(
  "no list item is blank",
  partitionerDoc.blocks.every(
    (b) => b.kind === "p" || b.items.every((t) => t.trim().length > 0)
  ),
);

// --- the accessor refuses a wrong file --------------------------------------

for (const [label, bad] of [
  ["null", null],
  ["a string", "broker"],
  ["an object with no meta", { settings: {} }],
  ["an object with no settings", { meta: { versions: ["4.1"] } }],
  ["meta with no versions", { meta: { versions: [] }, settings: {} }],
] as Array<[string, unknown]>) {
  let threw = false;
  try {
    asConfigDefSet(bad, "test");
  } catch {
    threw = true;
  }
  check(`asConfigDefSet rejects ${label}`, threw);
}
check("and accepts the real thing", asConfigDefSet(brokerJson, "broker") === (brokerJson as unknown));

// --- unknown settings and versions do not throw -----------------------------

for (const [kind, set] of SETS) {
  check(`${kind}: an unknown name resolves to null`, resolve(set, "no.such.setting", "4.1") === null);
  check(`${kind}: an unknown name looks up to null`, lookup(set, "no.such.setting") === null);
  check(`${kind}: an unknown name is not known`, !isKnown(set, "no.such.setting"));
}
// A version outside the dataset must not throw and must not invent an answer.
check("a version older than the dataset reports absent", !presentIn(acks!, "0.11"));
check("a version newer than the dataset resolves to the newest known values", fieldAt(acks!, "default", "9.9") === "all");
check("a nonsense version string does not throw", resolve(producer, "acks", "not-a-version") === null);
check("an empty version string does not throw", resolve(producer, "acks", "") === null);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka configdef checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
