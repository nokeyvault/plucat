// Harness for the three migration tools.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. the authorizer class is swapped              the most missed migration step,
//                                                    and nothing in the name hints
//                                                    that AclAuthorizer is ZooKeeper
//                                                    specific
//   2. nothing is dropped silently                  a setting with no KRaft
//                                                    equivalent must appear in the
//                                                    output as a comment
//   3. quorum size advice at each boundary          1, 2, 3 and 4 controllers give
//                                                    three different answers
//   4. Strimzi's forbidden keys are separated       an operator-owned key inside
//                                                    spec.kafka.config is rejected,
//                                                    so the split is the product
//   5. compose advertises two addresses             the single most common reason a
//                                                    Compose Kafka is unreachable
//   6. internal topic replication fits the brokers  or the first consumer group
//                                                    cannot commit
//   7. hostile input returns a verdict
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-migrate.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/migrate.mjs" \
//     && node "$TEMP/migrate.mjs"

import {
  COMPOSE_SECTIONS,
  analyzeConfigToStrimzi,
  analyzeZkToKraft,
  composeNotes,
  generateCompose,
  readComposeSpec,
} from "./kafka-migrate";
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

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const sev = (r: AnalysisResult, id: string): string =>
  r.findings.find((f) => f.id === id)?.severity ?? "(absent)";
const body = (r: AnalysisResult): string => r.formatted ?? "";

// ---------------------------------------------------------------------------
// 1. ZooKeeper to KRaft
// ---------------------------------------------------------------------------

const ZK_CONFIG = `broker.id=7
zookeeper.connect=zk-1:2181,zk-2:2181,zk-3:2181
zookeeper.connection.timeout.ms=18000
zookeeper.set.acl=true
listeners=PLAINTEXT://:9092
advertised.listeners=PLAINTEXT://broker-1:9092
log.dirs=/var/lib/kafka/data
num.partitions=6
default.replication.factor=3
min.insync.replicas=2
inter.broker.protocol.version=3.8
log.message.format.version=2.8
authorizer.class.name=kafka.security.authorizer.AclAuthorizer
super.users=User:admin
compression.type=producer`;

const kraft = (src = ZK_CONFIG, controllers = 3, combined = false) =>
  analyzeZkToKraft({ src, controllers, combined });

const converted = kraft();

// The identity rename keeps the value, which is the whole point of a rename.
check("broker.id becomes node.id", body(converted).includes("node.id=7"), body(converted));
check("and broker.id is not emitted", !/^broker\.id=/m.test(body(converted)), body(converted));
check("process.roles is added", body(converted).includes("process.roles=broker"), body(converted));
check("a quorum is written", /controller\.quorum\.voters=1@controller-1:9093,2@/.test(body(converted)), body(converted));
check("with one entry per controller", (body(converted).match(/@controller-\d+:9093/g) ?? []).length === 3);
check("the controller listener is named", body(converted).includes("controller.listener.names=CONTROLLER"));

// The authorizer, which is the finding this tool exists for.
check("the authorizer swap is critical", sev(converted, "KMIG_AUTHORIZER") === "critical", sev(converted, "KMIG_AUTHORIZER"));
check("StandardAuthorizer is emitted", body(converted).includes("org.apache.kafka.metadata.authorizer.StandardAuthorizer"), body(converted));
check("and AclAuthorizer is not", !body(converted).includes("kafka.security.authorizer.AclAuthorizer"), body(converted));
check(
  "the finding says a KRaft broker with it fails to start",
  (converted.findings.find((f) => f.id === "KMIG_AUTHORIZER")?.detail ?? "").includes("fails to start"),
);
check(
  "and warns that converting without migrating denies everything",
  (converted.findings.find((f) => f.id === "KMIG_AUTHORIZER")?.fix ?? "").includes("denies everything"),
);
// A non-ZooKeeper authorizer must be left alone rather than rewritten.
const customAuthorizer = kraft(ZK_CONFIG.replace("kafka.security.authorizer.AclAuthorizer", "com.example.MyAuthorizer"));
check("a custom authorizer is not rewritten", body(customAuthorizer).includes("com.example.MyAuthorizer"), body(customAuthorizer));
check("and raises no authorizer finding", !has(customAuthorizer, "KMIG_AUTHORIZER"), ids(customAuthorizer).join(", "));

// Nothing is dropped silently.
check("no-equivalent settings are reported", has(converted, "KMIG_NO_EQUIVALENT"), ids(converted).join(", "));
for (const key of [
  "zookeeper.connect",
  "zookeeper.connection.timeout.ms",
  "zookeeper.set.acl",
  "inter.broker.protocol.version",
  "log.message.format.version",
]) {
  check(`${key} appears in the output as a comment`, body(converted).includes(`# ${key}`), `missing ${key}`);
}
check(
  "and none of them is emitted as a live setting",
  ["zookeeper.connect=", "zookeeper.set.acl=", "inter.broker.protocol.version="].every(
    (prefix) => !new RegExp(`^${prefix.replace(".", "\\.")}`, "m").test(body(converted)),
  ),
  body(converted),
);

// Settings with nothing to do with ZooKeeper carry across untouched.
for (const line of ["num.partitions=6", "default.replication.factor=3", "min.insync.replicas=2", "compression.type=producer", "super.users=User:admin"]) {
  check(`${line} carries across`, body(converted).includes(line), `missing ${line}`);
}

check("inter.broker.protocol.version is flagged as inert", sev(converted, "KMIG_IBP") === "high", sev(converted, "KMIG_IBP"));
check(
  "naming metadata.version as the replacement",
  (converted.findings.find((f) => f.id === "KMIG_IBP")?.detail ?? "").includes("metadata.version"),
);

// Quorum size, at each boundary. One, two and four all differ from three.
check("one controller is high", sev(kraft(ZK_CONFIG, 1), "KMIG_QUORUM_SIZE") === "high", sev(kraft(ZK_CONFIG, 1), "KMIG_QUORUM_SIZE"));
check("two controllers are flagged", has(kraft(ZK_CONFIG, 2), "KMIG_QUORUM_SIZE"), ids(kraft(ZK_CONFIG, 2)).join(", "));
check(
  "and two are described as tolerating zero failures",
  (kraft(ZK_CONFIG, 2).findings.find((f) => f.id === "KMIG_QUORUM_SIZE")?.title ?? "").includes("0 failures"),
  kraft(ZK_CONFIG, 2).findings.find((f) => f.id === "KMIG_QUORUM_SIZE")?.title,
);
check("three controllers raise no size finding", !has(kraft(ZK_CONFIG, 3), "KMIG_QUORUM_SIZE"), ids(kraft(ZK_CONFIG, 3)).join(", "));
check("four controllers are flagged as even", has(kraft(ZK_CONFIG, 4), "KMIG_QUORUM_EVEN"), ids(kraft(ZK_CONFIG, 4)).join(", "));
check("five raise neither", !has(kraft(ZK_CONFIG, 5), "KMIG_QUORUM_SIZE") && !has(kraft(ZK_CONFIG, 5), "KMIG_QUORUM_EVEN"));

// Combined mode.
check("combined mode is flagged", has(kraft(ZK_CONFIG, 3, true), "KMIG_COMBINED"), ids(kraft(ZK_CONFIG, 3, true)).join(", "));
check("and emits both roles", body(kraft(ZK_CONFIG, 3, true)).includes("process.roles=broker,controller"));
check("with a controller listener in listeners", body(kraft(ZK_CONFIG, 3, true)).includes("CONTROLLER://:9093"));
check("while split mode does not put the controller listener on a broker", !body(converted).includes("CONTROLLER://:9093"), body(converted));

// A config that is already KRaft is noticed rather than converted blindly.
const already = kraft("node.id=1\nprocess.roles=broker\nnum.partitions=6");
check("a config with no zookeeper.connect is flagged", has(already, "KMIG_NOT_ZK"), ids(already).join(", "));

// The two standing reminders are informational rather than problems.
check("the format step is stated", has(converted, "KMIG_FORMAT_REQUIRED"), ids(converted).join(", "));
check("as info", sev(converted, "KMIG_FORMAT_REQUIRED") === "info");
check("the format command is in the output", body(converted).includes("kafka-storage.sh format"), body(converted));
check("with the same cluster id emphasised", body(converted).includes("SAME cluster id"), body(converted));
check("and conversion is distinguished from migration", has(converted, "KMIG_MIGRATION_NOT_CONVERSION"));

// ---------------------------------------------------------------------------
// 2. server.properties to Strimzi
// ---------------------------------------------------------------------------

const strimzi = (src = ZK_CONFIG, replicas = 3) =>
  analyzeConfigToStrimzi({ src, clusterName: "my-cluster", replicas, storageGiB: 100, namespace: "kafka" });

const toStrimzi = strimzi();

// The split is the product.
check("forbidden keys are reported", has(toStrimzi, "KSTRIMZI_FORBIDDEN"), ids(toStrimzi).join(", "));
check("at high", sev(toStrimzi, "KSTRIMZI_FORBIDDEN") === "high");
for (const key of ["listeners", "advertised.listeners", "log.dirs", "authorizer.class.name", "super.users", "broker.id"]) {
  check(`${key} is listed as belonging elsewhere`, body(toStrimzi).includes(`#   ${key}`), `missing ${key}`);
}
// And none of them may appear inside the config block. The block is everything
// between `config:` and the next unindented-by-four key.
const configBlock = body(toStrimzi).split("    config:")[1]?.split("  entityOperator:")[0] ?? "";
check("the config block exists", configBlock.trim() !== "", body(toStrimzi));
for (const key of ["listeners:", "log.dirs:", "authorizer.class.name:", "super.users:", "broker.id:"]) {
  check(`${key} is not inside spec.kafka.config`, !configBlock.includes(key), configBlock);
}
// The settings the operator does not own must be there.
for (const key of ["num.partitions:", "default.replication.factor:", "min.insync.replicas:", "compression.type:"]) {
  check(`${key} is inside spec.kafka.config`, configBlock.includes(key), configBlock);
}

// The header above the forbidden list carries the reason, not just the list. A
// bare list of keys does not tell anyone why they are there.
check(
  "the forbidden section explains that the operator generates them",
  body(toStrimzi).includes("not allowed in spec.kafka.config") && body(toStrimzi).includes("rejected"),
  body(toStrimzi).split("# ---")[2] ?? "",
);
check("ZooKeeper keys get their own finding", has(toStrimzi, "KSTRIMZI_ZOOKEEPER"), ids(toStrimzi).join(", "));
check(
  "explaining that current Strimzi is KRaft",
  (toStrimzi.findings.find((f) => f.id === "KSTRIMZI_ZOOKEEPER")?.detail ?? "").includes("KRaft"),
);

// The resource shape: two node pools and one Kafka, with the annotations.
check("two KafkaNodePool resources are emitted", (body(toStrimzi).match(/kind: KafkaNodePool/g) ?? []).length === 2, body(toStrimzi));
check("one Kafka resource", (body(toStrimzi).match(/^kind: Kafka$/gm) ?? []).length === 1, body(toStrimzi));
check("with the node pools annotation", body(toStrimzi).includes("strimzi.io/node-pools: enabled"));
check("and the kraft annotation", body(toStrimzi).includes("strimzi.io/kraft: enabled"));
check("a broker pool and a controller pool", body(toStrimzi).includes("- broker") && body(toStrimzi).includes("- controller"));
check("the cluster label ties the pools to the Kafka resource", (body(toStrimzi).match(/strimzi\.io\/cluster: my-cluster/g) ?? []).length === 2);
check("the storage size is used", body(toStrimzi).includes("size: 100Gi"), body(toStrimzi));

// Replication factors against the broker count, both directions.
check("a single broker is flagged", has(strimzi(ZK_CONFIG, 1), "KSTRIMZI_REPLICAS"), ids(strimzi(ZK_CONFIG, 1)).join(", "));
check("three brokers are not", !has(strimzi(ZK_CONFIG, 3), "KSTRIMZI_REPLICAS"), ids(strimzi(ZK_CONFIG, 3)).join(", "));
const rfTooHigh = analyzeConfigToStrimzi({
  src: "offsets.topic.replication.factor=3\nnum.partitions=6",
  clusterName: "c",
  replicas: 1,
  storageGiB: 10,
  namespace: "kafka",
});
check("an offsets replication factor above the broker count is critical", sev(rfTooHigh, "KSTRIMZI_OFFSETS_RF") === "critical", sev(rfTooHigh, "KSTRIMZI_OFFSETS_RF"));
check(
  "and named as failing at the first consumer group",
  (rfTooHigh.findings.find((f) => f.id === "KSTRIMZI_OFFSETS_RF")?.detail ?? "").includes("looks healthy"),
);
const rfOk = analyzeConfigToStrimzi({
  src: "offsets.topic.replication.factor=3",
  clusterName: "c",
  replicas: 3,
  storageGiB: 10,
  namespace: "kafka",
});
check("and a matching one is fine", !has(rfOk, "KSTRIMZI_OFFSETS_RF"), ids(rfOk).join(", "));

check("the certificate note is present", has(toStrimzi, "KSTRIMZI_CERTS"));
check("as info", sev(toStrimzi, "KSTRIMZI_CERTS") === "info");

// A value needing YAML quoting must be quoted.
const quoted = analyzeConfigToStrimzi({
  src: "compression.type=producer\nsome.setting=yes\nother.setting=- dash",
  clusterName: "c",
  replicas: 3,
  storageGiB: 10,
  namespace: "kafka",
});
check('a YAML boolean-like value is quoted', body(quoted).includes('some.setting: "yes"'), body(quoted));
check("and a leading dash is quoted", body(quoted).includes('other.setting: "- dash"'), body(quoted));

// ---------------------------------------------------------------------------
// 3. Docker Compose
// ---------------------------------------------------------------------------

const formDataFor = (over: Record<string, string | null> = {}): FormData => {
  const data = new FormData();
  for (const section of COMPOSE_SECTIONS) {
    for (const field of section.fields) {
      if (field.name in over) {
        const value = over[field.name];
        if (value !== null) data.set(field.name, value);
        continue;
      }
      if (field.type === "checkbox") {
        if (field.checked === true) data.set(field.name, "on");
        continue;
      }
      data.set(field.name, String(field.value ?? ""));
    }
  }
  return data;
};

const defaults = readComposeSpec(formDataFor());
check("the compose defaults are three brokers", defaults.brokers === 3, String(defaults.brokers));
check("combined by default", defaults.combined === true);
check("with volumes by default", defaults.dataVolumes === true);
check("and auto-creation off by default", defaults.autoCreate === false);

const compose = generateCompose(defaults);

// The dual listener, which is the point of the tool.
check("three broker services are emitted", (compose.match(/^  kafka-\d:$/gm) ?? []).length === 3, compose);
// Two listeners on DIFFERENT container ports. Sharing 9092 would stop the broker
// from starting, and the first version of the generator did exactly that: the
// harness caught a compose file that could never have come up.
check("two listeners per broker", compose.includes("KAFKA_LISTENERS: INTERNAL://:9092,HOST://:19092"), compose);
check(
  "and they do not share a port",
  (compose.match(/KAFKA_LISTENERS: (\S+)/) ?? ["", ""])[1]
    .split(",")
    .map((entry) => entry.split(":").pop())
    .filter((port, i, all) => all.indexOf(port) !== i).length === 0,
  (compose.match(/KAFKA_LISTENERS: (\S+)/) ?? [])[1],
);
check(
  "advertising a container address and a localhost address",
  compose.includes("INTERNAL://kafka-1:9092,HOST://localhost:9092"),
  compose,
);
check("with both mapped in the protocol map", compose.includes("INTERNAL:PLAINTEXT,HOST:PLAINTEXT"));
check("and the internal one used between brokers", compose.includes("KAFKA_INTER_BROKER_LISTENER_NAME: INTERNAL"));
check("the reason is in a comment", compose.includes("DIFFERENT addresses"), compose.slice(0, 800));
// Each broker gets its own host port, or the second one cannot bind.
check("broker 2 advertises the next host port", compose.includes("HOST://localhost:9093"), compose);
check("broker 3 the one after", compose.includes("HOST://localhost:9094"), compose);
// Distinct host ports, all mapping to the same container port.
check("each broker publishes its own host port", (compose.match(/^      - "909\d:19092"$/gm) ?? []).length === 3, compose);
check(
  "and the published host ports are all different",
  new Set(compose.match(/^      - "(\d+):19092"$/gm) ?? []).size === 3,
  JSON.stringify(compose.match(/^      - "\d+:19092"$/gm)),
);

// Internal topic replication matched to the broker count.
check("three brokers get replication factor 3", compose.includes("KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 3"), compose);
const single = generateCompose(readComposeSpec(formDataFor({ brokers: "1" })));
check("one broker gets replication factor 1", single.includes("KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1"), single);
check("and the transaction log too", single.includes("KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1"));
check("with min ISR at 1 rather than 2", single.includes("KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1"), single);
check("and that limitation is called out", single.includes("caps every replication factor"), single);

// No ZooKeeper anywhere.
check("no zookeeper service is declared", !/^  zookeeper/mi.test(compose), compose);
check("and no zookeeper environment variable", !/KAFKA_ZOOKEEPER/i.test(compose), compose);
check("a cluster id is set", compose.includes("CLUSTER_ID:"), compose);
check("and the example id is called out as an example", compose.includes("cluster id is the example one"), compose);
const ownId = generateCompose(readComposeSpec(formDataFor({ clusterId: "abcdefghijklmnopqrstuv" })));
check("a supplied id clears that warning", !ownId.includes("cluster id is the example one"), ownId);

// Volumes, and their absence.
check("named volumes are declared", compose.includes("volumes:") && compose.includes("kafka-1-data: {}"), compose);
const noVolumes = generateCompose(readComposeSpec(formDataFor({ dataVolumes: null })));
check("without volumes the loss is called out", noVolumes.includes("loses the formatted metadata"), noVolumes);
check("and no volume section is emitted", !noVolumes.includes("kafka-1-data: {}"), noVolumes);

// Split mode adds controllers and dependencies.
const split = generateCompose(readComposeSpec(formDataFor({ combined: null })));
check("split mode adds controller services", (split.match(/^  controller-\d:$/gm) ?? []).length === 3, split);
check("with the controller role", split.includes("KAFKA_PROCESS_ROLES: controller"), split);
check("brokers take only the broker role", split.includes("KAFKA_PROCESS_ROLES: broker\n"), split);
check("and depend on the controllers", split.includes("depends_on:"), split);
check("the quorum points at the controllers", split.includes("101@controller-1:9093"), split);
check("while combined mode points at the brokers", compose.includes("1@kafka-1:9093"), compose);

// Options that change the output.
const withUi = generateCompose(readComposeSpec(formDataFor({ includeUi: "on" })));
check("the UI service is added when asked", withUi.includes("kafka-ui:"), withUi);
check("and reaches brokers over the internal listener", withUi.includes("kafka-1:9092,kafka-2:9092,kafka-3:9092"), withUi);
check("and is absent otherwise", !compose.includes("kafka-ui:"));
const autoCreate = generateCompose(readComposeSpec(formDataFor({ autoCreate: "on" })));
check("auto-creation on is flagged", autoCreate.includes("Topic auto-creation is on"), autoCreate);
check('and emitted as a quoted string, since YAML would read true as a boolean', autoCreate.includes('KAFKA_AUTO_CREATE_TOPICS_ENABLE: "true"'), autoCreate);
check("off is emitted quoted too", compose.includes('KAFKA_AUTO_CREATE_TOPICS_ENABLE: "false"'), compose);

const manyCombined = generateCompose(readComposeSpec(formDataFor({ brokers: "6" })));
check("six combined nodes are flagged as too many voters", manyCombined.includes("more voters than any cluster needs"), manyCombined);

check("notes are produced", composeNotes(defaults).length >= 3);
check("and the dual listener is the first thing said", composeNotes(defaults)[0].includes("Two listeners"), composeNotes(defaults)[0]);

// ---------------------------------------------------------------------------
// 4. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = ["", " ", "\n\n", "=", ":", "#", "a".repeat(20000), "a=b\n".repeat(2000), " ", "﻿broker.id=1", "broker.id=", "=value", "no-separator-here"];

for (const src of HOSTILE) {
  const label = JSON.stringify(src.length > 24 ? `${src.slice(0, 21)}...` : src);
  for (const [name, run] of [
    ["zk to kraft", () => analyzeZkToKraft({ src, controllers: 3, combined: false })],
    ["to strimzi", () => analyzeConfigToStrimzi({ src, clusterName: "c", replicas: 3, storageGiB: 10, namespace: "n" })],
  ] as Array<[string, () => AnalysisResult]>) {
    let ok = false;
    let detail = "";
    try {
      const result = run();
      const all = [result.verdict.title, result.verdict.detail, result.formatted ?? ""].join("\n");
      ok = result.verdict.title !== "" && !all.includes("NaN") && !all.includes("undefined");
      if (!ok) detail = all.slice(0, 160);
    } catch (error) {
      detail = `threw ${error instanceof Error ? error.message : String(error)}`;
    }
    check(`${name} survives ${label}`, ok, detail);
  }
}

for (const n of ["0", "-1", "1e18", "abc", ""]) {
  for (const field of ["brokers", "basePort"]) {
    let threw = "";
    let out = "";
    try {
      out = generateCompose(readComposeSpec(formDataFor({ [field]: n })));
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    check(`compose survives ${field}=${JSON.stringify(n)}`, threw === "" && out.trim() !== "", threw || "empty");
    check(`compose has no NaN at ${field}=${JSON.stringify(n)}`, !out.includes("NaN"), out.slice(0, 200));
  }
}

// ---------------------------------------------------------------------------
// 5. House rules
// ---------------------------------------------------------------------------

const prose = [converted, toStrimzi, rfTooHigh, already]
  .flatMap((r) => [
    r.verdict.title,
    r.verdict.detail,
    r.formatted ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.detail, f.fix, f.resource]),
  ])
  .concat(compose, split, ...composeNotes(defaults))
  .join("\n");

check("no em or en dashes", !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
check("no dash entities", !/&[mn]dash;/.test(prose));
check("no space before a comma", !/ ,/.test(prose));
check("no NaN", !prose.includes("NaN"));
check(
  "every finding id is prefixed by its tool",
  [converted, toStrimzi].flatMap((r) => r.findings).every((f) => /^(KMIG|KSTRIMZI)_/.test(f.id)),
  [converted, toStrimzi].flatMap((r) => r.findings).map((f) => f.id).filter((id) => !/^(KMIG|KSTRIMZI)_/.test(id)).join(", "),
);
check(
  "every finding has a fix",
  [converted, toStrimzi, rfTooHigh].flatMap((r) => r.findings).every((f) => f.fix.trim() !== ""),
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-migrate checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
