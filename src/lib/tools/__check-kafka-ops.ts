// Harness for the operational generators: reassignment JSON, Strimzi resources,
// mTLS setup, Schema Registry and the exactly-once config set.
//
// The assertions that matter are about the things that make each artefact wrong
// in a way that still looks right: leadership concentrated on one broker while
// replica counts look balanced, a Strimzi resource with no cluster label, an mTLS
// principal nobody wrote an ACL for, and an exactly-once config missing the one
// piece that makes it at-least-once.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-ops.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kops.mjs" \
//     && node "$TEMP/kops.mjs"

import {
  buildAssignments,
  generateReassignJson,
  reassignNotes,
  reassignDiagram,
  readReassignSpec,
  generateStrimziResources,
  strimziNotes,
  readStrimziSpec,
  toObjectName,
  generateMtlsSetup,
  mtlsNotes,
  readMtlsSpec,
  generateRegistryConfig,
  registryNotes,
  readRegistrySpec,
  generateEosConfig,
  eosNotes,
  readEosSpec,
  REASSIGN_SECTIONS,
  STRIMZI_SECTIONS,
  MTLS_SECTIONS,
  REGISTRY_SECTIONS,
  EOS_SECTIONS,
  type ReassignSpec,
  type StrimziSpec,
  type MtlsSpec,
  type RegistrySpec,
  type EosSpec,
} from "./kafka-ops";
import { parseProperties, valueOf } from "./kafka-properties";
import type { SpecSection } from "./spec-form";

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

const specFromSchema = (sections: SpecSection[]): FormData => {
  const data = new FormData();
  for (const section of sections) {
    for (const f of section.fields) {
      if (f.type === "checkbox") {
        if (f.checked) data.set(f.name, "on");
      } else if (f.value !== undefined) {
        data.set(f.name, String(f.value));
      }
    }
  }
  return data;
};

// --- reassignment JSON --------------------------------------------------

const baseReassign: ReassignSpec = {
  topic: "orders",
  partitionCount: 6,
  brokers: "1,2,3",
  replicationFactor: 3,
  throttleMibPerSec: 50,
  avgPartitionGiB: 20,
  rackAware: false,
  racks: "",
};

const assignments = buildAssignments(baseReassign);
eq("one assignment per partition", assignments.length, 6);
check("each has the requested replica count", assignments.every((a) => a.replicas.length === 3), assignments);
check("no partition has a duplicate replica", assignments.every((a) => new Set(a.replicas).size === a.replicas.length), assignments);
check("every replica is a named broker", assignments.every((a) => a.replicas.every((r) => [1, 2, 3].includes(r))));

// The point of the per-partition offset: leadership must spread, or one broker
// takes every write while the replica counts look perfectly balanced.
const leaders = assignments.map((a) => a.replicas[0]);
check("leadership is spread rather than all on one broker", new Set(leaders).size > 1, leaders);
eq("with three brokers and six partitions, each leads twice", new Set(leaders).size, 3);
const perBroker = new Map<number, number>();
for (const l of leaders) perBroker.set(l, (perBroker.get(l) ?? 0) + 1);
check("evenly", [...perBroker.values()].every((v) => v === 2), [...perBroker.entries()]);

// A replication factor above the broker count is capped rather than producing a
// partition with a duplicate replica, which Kafka rejects.
const overRf = buildAssignments({ ...baseReassign, replicationFactor: 5 });
check("a replication factor above the broker count is capped", overRf.every((a) => a.replicas.length === 3), overRf[0]);
check("and still has no duplicates", overRf.every((a) => new Set(a.replicas).size === a.replicas.length));
eq("no brokers produces no assignments", buildAssignments({ ...baseReassign, brokers: "" }).length, 0);
eq("garbage broker ids produce none either", buildAssignments({ ...baseReassign, brokers: "a,b" }).length, 0);

// The fill loop must terminate on its own rather than because the cap above
// happens to make it possible. Mutation testing found that removing the cap made
// the unbounded form loop forever, so the loop is now bounded by the broker count
// and this asserts it completes even when the requested factor is unsatisfiable.
const impossible = buildAssignments({ ...baseReassign, replicationFactor: 99, brokers: "1,2" });
eq("an unsatisfiable replication factor still terminates", impossible.length, 6);
check("and yields at most one replica per broker", impossible.every((a) => a.replicas.length <= 2), impossible[0]);
check("with no duplicates", impossible.every((a) => new Set(a.replicas).size === a.replicas.length));

// Rack awareness: replicas in different racks, which is what makes a zone
// failure survivable rather than merely making the replica count look right.
// Racks are grouped rather than interleaved on purpose. With a,b,c,a,b,c every
// consecutive triple already spans three racks, so the assertion could not tell
// the rack constraint from its absence: mutation testing found exactly that.
// Grouped as a,a,b,b,c,c, a plain round robin would put partition 0 on two
// brokers in rack a.
const racked = buildAssignments({ ...baseReassign, brokers: "1,2,3,4,5,6", rackAware: true, racks: "a,a,b,b,c,c" });
const rackOf: Record<number, string> = { 1: "a", 2: "a", 3: "b", 4: "b", 5: "c", 6: "c" };
check(
  "with three racks and rf 3, every partition spans three racks",
  racked.every((a) => new Set(a.replicas.map((r) => rackOf[r])).size === 3),
  racked.map((a) => a.replicas.map((r) => rackOf[r])),
);
// Fewer racks than the replication factor cannot be satisfied, and the generator
// must still emit the full replica count rather than a short list.
const tooFewRacks = buildAssignments({ ...baseReassign, brokers: "1,2,3", rackAware: true, racks: "a,a,a" });
check("too few racks still yields the full replica count", tooFewRacks.every((a) => a.replicas.length === 3), tooFewRacks[0]);
check("and still no duplicates", tooFewRacks.every((a) => new Set(a.replicas).size === a.replicas.length));

const reassignOut = generateReassignJson(baseReassign);
const reassignJson = JSON.parse(reassignOut.slice(0, reassignOut.indexOf("\n#")).trim()) as {
  version: number;
  partitions: Array<{ topic: string; partition: number; replicas: number[] }>;
};
eq("the version field is 1, which the tool requires", reassignJson.version, 1);
eq("every partition is present", reassignJson.partitions.length, 6);
eq("the topic name is on each entry", reassignJson.partitions[0].topic, "orders");
check("partitions are numbered from zero", reassignJson.partitions[0].partition === 0);

// The throttle is the setting whose absence causes the outage.
check("a throttle is passed when set", reassignOut.includes("--throttle"));
check("and its absence is called out in the command", generateReassignJson({ ...baseReassign, throttleMibPerSec: 0 }).includes("NO THROTTLE SET"));
check("the verify step is always included, because it removes the throttle", reassignOut.includes("--verify"));
check("and the note says that is what it does", reassignNotes(baseReassign).some((n) => n.includes("removes the throttle")));
check("no throttle is a named risk", reassignNotes({ ...baseReassign, throttleMibPerSec: 0 }).some((n) => n.includes("starves ordinary replica")));
check("and not mentioned when one is set", !reassignNotes(baseReassign).some((n) => n.includes("Set a throttle.")));
check("the duration estimate is given", reassignNotes(baseReassign).some((n) => n.includes("GiB of data")));
check("rack awareness off is called out", reassignNotes(baseReassign).some((n) => n.includes("Rack awareness is off")));
check(
  "too few racks for the replication factor is called out",
  reassignNotes({ ...baseReassign, rackAware: true, racks: "a,a,a" }).some((n) => n.includes("share a rack")),
);
check("leadership spread is always reported", reassignNotes(baseReassign).some((n) => n.includes("leader partitions per broker")));
check("changing replication factor is named as the only way", reassignNotes(baseReassign).some((n) => n.includes("only way to change the replication factor")));

const reassignDiag = reassignDiagram(baseReassign);
check("a diagram is produced", reassignDiag !== null);
check("every segment is positive", reassignDiag?.segments.every((s) => s.size > 0) ?? false);
check("and it has tracks for replica counts", (reassignDiag?.tracks?.rows.length ?? 0) > 0);
check("no diagram without brokers", reassignDiagram({ ...baseReassign, brokers: "" }) === null);

// --- Strimzi resources --------------------------------------------------

const baseStrimzi: StrimziSpec = {
  clusterName: "my-cluster",
  namespace: "kafka",
  topicName: "orders",
  partitions: 12,
  replicas: 3,
  minInsyncReplicas: 2,
  retentionDays: 7,
  userName: "orders-service",
  authentication: "scram-sha-512",
  access: "produce",
  consumerGroup: "orders-processor",
  quotaMibPerSec: 0,
};

// A Kubernetes object name is a DNS label; a Kafka topic name is not.
eq("a dotted topic name becomes a valid object name", toObjectName("my.topic_name"), "my-topic-name");
eq("uppercase is lowered", toObjectName("Orders"), "orders");
eq("leading and trailing separators are trimmed", toObjectName("_orders_"), "orders");
eq("an empty result falls back rather than producing an invalid name", toObjectName("___"), "unnamed");
check("the result is at most 63 characters", toObjectName("a".repeat(200)).length <= 63);

const strimziOut = generateStrimziResources(baseStrimzi);
check("both resources are emitted", strimziOut.includes("kind: KafkaTopic") && strimziOut.includes("kind: KafkaUser"));
check("separated by a document marker", strimziOut.includes("\n---\n"));
// The label is what connects the resource to a cluster. Without it, both are
// created by Kubernetes and ignored entirely by the operator, with no error.
check("the cluster label is on the topic", strimziOut.includes("strimzi.io/cluster: my-cluster"));
eq("and it appears twice, once per resource", strimziOut.split("strimzi.io/cluster: my-cluster").length - 1, 2);
check("the note explains a missing label is silent", strimziNotes(baseStrimzi).some((n) => n.includes("ignored entirely by the operator")));
check("partitions and replicas are emitted", strimziOut.includes("partitions: 12") && strimziOut.includes("replicas: 3"));
check("retention is converted to milliseconds", strimziOut.includes(`retention.ms: ${7 * 86400000}`));
check("zero retention omits the setting", !generateStrimziResources({ ...baseStrimzi, retentionDays: 0 }).includes("retention.ms"));

// spec.topicName only appears when it differs from the object name.
check("no spec.topicName when the names match", !strimziOut.includes("topicName:"));
check("and one when they differ", generateStrimziResources({ ...baseStrimzi, topicName: "my.topic" }).includes("topicName: my.topic"));
check("with a note explaining why", strimziNotes({ ...baseStrimzi, topicName: "my.topic" }).some((n) => n.includes("not a valid Kubernetes object name")));

// The ACL asymmetry, same as the standalone ACL generator.
check("produce access grants Write and Describe", strimziOut.includes("operations: [Write, Describe]"));
check("and no group resource", !strimziOut.includes("type: group"));
const consumeOut = generateStrimziResources({ ...baseStrimzi, access: "consume" });
check("consume access grants Read and Describe", consumeOut.includes("operations: [Read, Describe]"));
check("and a group resource, which is separate", consumeOut.includes("type: group"));
check("both grants both", (() => {
  const both = generateStrimziResources({ ...baseStrimzi, access: "both" });
  return both.includes("[Write, Describe]") && both.includes("[Read, Describe]") && both.includes("type: group");
})());

// TLS authentication changes the principal, which is where mTLS authorization
// goes wrong.
check("TLS authentication is emitted", generateStrimziResources({ ...baseStrimzi, authentication: "tls" }).includes("type: tls"));
check("and the note names the CN principal", strimziNotes({ ...baseStrimzi, authentication: "tls" }).some((n) => n.includes("CN=")));
check("SCRAM instead points at the generated Secret", strimziNotes(baseStrimzi).some((n) => n.includes("Secret named after the KafkaUser")));

check("no quota block when zero", !strimziOut.includes("quotas:"));
const quotaOut = generateStrimziResources({ ...baseStrimzi, quotaMibPerSec: 10, access: "both" });
check("a quota block when set", quotaOut.includes("quotas:"));
check("with both byte rates for both access", quotaOut.includes("producerByteRate") && quotaOut.includes("consumerByteRate"));
check("and the per-broker note", strimziNotes({ ...baseStrimzi, quotaMibPerSec: 10 }).some((n) => n.includes("per broker")));
check(
  "min ISR equal to replicas is called out against operator rolling updates",
  strimziNotes({ ...baseStrimzi, minInsyncReplicas: 3 }).some((n) => n.includes("rolling update")),
);
check("and a sane pairing is not", !strimziNotes(baseStrimzi).some((n) => n.includes("no slack")));

// --- mTLS ---------------------------------------------------------------

const baseMtls: MtlsSpec = {
  commonName: "orders-service",
  organisation: "example",
  validityDays: 365,
  keyAlgorithm: "RSA",
  storeType: "PKCS12",
  secretPath: "/mnt/secrets/kafka.properties",
  mappingRule: true,
};

const mtlsOut = generateMtlsSetup(baseMtls);
check("a key pair is generated", mtlsOut.includes("keytool -genkeypair"));
check("a CSR is created", mtlsOut.includes("keytool -certreq"));
check("signed by a CA rather than self-signed", mtlsOut.includes("openssl x509 -req"));
// Import order matters: keytool cannot build a chain to an issuer it lacks.
const caImport = mtlsOut.indexOf("-alias ca -file ca.crt");
const certImport = mtlsOut.indexOf(`-alias ${baseMtls.commonName} -file ${baseMtls.commonName}.crt`);
check("the CA is imported before the signed certificate", caImport >= 0 && certImport >= 0 && caImport < certImport, { caImport, certImport });
check("and the note explains why", mtlsNotes(baseMtls).some((n) => n.includes("cannot build a chain")));
check("a truststore is built from the CA", mtlsOut.includes("truststore.p12"));
check("and the note says the CA rather than the leaf", mtlsNotes(baseMtls).some((n) => n.includes("not the broker")));

// No literal password in the config half.
const mtlsProps = parseProperties(mtlsOut.slice(mtlsOut.indexOf("security.protocol=SSL")));
check("the keystore password is a provider reference", (valueOf(mtlsProps, "ssl.keystore.password") ?? "").startsWith("${file:"));
check("the truststore password too", (valueOf(mtlsProps, "ssl.truststore.password") ?? "").startsWith("${file:"));
check("the key password too", (valueOf(mtlsProps, "ssl.key.password") ?? "").startsWith("${file:"));
check("the provider is configured", valueOf(mtlsProps, "config.providers") === "file");
check("hostname verification is on", valueOf(mtlsProps, "ssl.endpoint.identification.algorithm") === "https");
check("the store type is emitted", valueOf(mtlsProps, "ssl.keystore.type") === "PKCS12");
check("ssl.client.auth=required is on the broker side", mtlsOut.includes("ssl.client.auth=required"));
check("and the note explains that requested is not authentication", mtlsNotes(baseMtls).some((n) => n.includes("anonymous")));

// The principal is the whole difficulty.
check("with a mapping rule the ACL principal is the CN", mtlsOut.includes("User:orders-service"));
check("and the rule itself is emitted", mtlsOut.includes("ssl.principal.mapping.rules"));
const noMapping = generateMtlsSetup({ ...baseMtls, mappingRule: false });
check("without it the principal is the full DN", noMapping.includes("User:CN=orders-service,O=example"));
check("and no rule is emitted", !noMapping.includes("ssl.principal.mapping.rules="));
check("the note explains the authorised-for-nothing failure", mtlsNotes(baseMtls).some((n) => n.includes("authorised for nothing") || n.includes("nobody wrote an ACL for")));
check("JKS is called deprecated", mtlsNotes({ ...baseMtls, storeType: "JKS" }).some((n) => n.includes("deprecated")));
check("and PKCS12 is not", !mtlsNotes(baseMtls).some((n) => n.includes("deprecated")));
check("expiry is called a scheduled outage", mtlsNotes(baseMtls).some((n) => n.includes("scheduled outage")));
check("EC keys are emitted differently from RSA", generateMtlsSetup({ ...baseMtls, keyAlgorithm: "EC" }).includes("-keyalg EC"));

// --- Schema Registry ----------------------------------------------------

const baseRegistry: RegistrySpec = {
  compatibility: "BACKWARD",
  mode: "READWRITE",
  bootstrap: "broker-1:9093",
  topicName: "_schemas",
  replicationFactor: 3,
  authEnabled: true,
  secretPath: "/mnt/secrets/registry.properties",
  subjectStrategy: "TopicNameStrategy",
};

const registry = parseProperties(generateRegistryConfig(baseRegistry));
eq("the compatibility level is emitted", valueOf(registry, "schema.compatibility.level"), "BACKWARD");
eq("the schemas topic is emitted", valueOf(registry, "kafkastore.topic"), "_schemas");
eq("with its replication factor", valueOf(registry, "kafkastore.topic.replication.factor"), "3");
check("the JAAS line is a provider reference", (valueOf(registry, "kafkastore.sasl.jaas.config") ?? "").includes("${file:"));
check("and it is terminated", (valueOf(registry, "kafkastore.sasl.jaas.config") ?? "").trim().endsWith(";"));
check("the provider is configured", valueOf(registry, "config.providers") === "file");
// auto.register.schemas on means any producer can change the contract for every
// consumer, which is why it is off.
eq("auto.register.schemas is off on the client", valueOf(registry, "auto.register.schemas"), "false");
check("and the note explains why", registryNotes(baseRegistry).some((n) => n.includes("shared mutable variable")));
check("the subject strategy is emitted as a class", (valueOf(registry, "value.subject.name.strategy") ?? "").includes("TopicNameStrategy"));
check("authentication is emitted when asked for", valueOf(registry, "authentication.method") === "BASIC");
check("and omitted when not", valueOf(parseProperties(generateRegistryConfig({ ...baseRegistry, authEnabled: false })), "authentication.method") === undefined);
check("with a note about the consequence", registryNotes({ ...baseRegistry, authEnabled: false }).some((n) => n.includes("undecodable")));

// Each compatibility level gets its own explanation, and the deployment order is
// the practical consequence.
for (const level of ["BACKWARD", "BACKWARD_TRANSITIVE", "FORWARD", "FORWARD_TRANSITIVE", "FULL", "FULL_TRANSITIVE", "NONE"] as const) {
  const notes = registryNotes({ ...baseRegistry, compatibility: level });
  check(`${level}: has an explanation`, notes.some((n) => n.includes(level)), notes[0]);
  check(`${level}: every note is substantial`, notes.every((n) => n.trim().length > 40));
}
check("BACKWARD says consumers first", registryNotes(baseRegistry).some((n) => n.includes("consumers first") || n.includes("deploy consumers first")));
check("FORWARD says producers first", registryNotes({ ...baseRegistry, compatibility: "FORWARD" }).some((n) => n.includes("producers first")));
check("the deployment order consequence is always stated", registryNotes(baseRegistry).some((n) => n.includes("deployment order")));
check("losing the schemas topic is called out", registryNotes(baseRegistry).some((n) => n.includes("permanently undecodable")));
check("a thin replication factor is flagged", registryNotes({ ...baseRegistry, replicationFactor: 1 }).some((n) => n.includes("thin")));
check("and not at 3", !registryNotes(baseRegistry).some((n) => n.includes("is thin")));

// --- exactly-once -------------------------------------------------------

const baseEos: EosSpec = {
  shape: "streams",
  applicationId: "orders-eos",
  inputTopic: "orders",
  outputTopic: "orders-enriched",
  groupId: "orders-eos",
  transactionalId: "orders-eos-1",
  brokers: 3,
  transactionTimeoutMs: 60000,
};

const streamsEos = generateEosConfig(baseEos);
check("the broker settings are emitted", streamsEos.includes("transaction.state.log.replication.factor=3"));
check("with min ISR 2", streamsEos.includes("transaction.state.log.min.isr=2"));
check("exactly_once_v2 is used", streamsEos.includes("processing.guarantee=exactly_once_v2"));
// The removed values must be named, because a config using one does not start.
check("and the removed values are named", streamsEos.includes("REMOVED in Kafka 4.0"));
check("the commit interval is set explicitly", streamsEos.includes("commit.interval.ms=100"));
check("read_committed is on the embedded consumer", streamsEos.includes("consumer.isolation.level=read_committed"));

const plainEos = generateEosConfig({ ...baseEos, shape: "consume-transform-produce" });
check("a plain producer gets a transactional id", plainEos.includes("transactional.id=orders-eos-1"));
check("with idempotence and acks=all", plainEos.includes("enable.idempotence=true") && plainEos.includes("acks=all"));
check("the consumer must not auto-commit", plainEos.includes("enable.auto.commit=false"));
check("and reads only committed records", plainEos.includes("isolation.level=read_committed"));
// The part that cannot be configured has to be shown, because every setting can
// be right while the code makes the guarantee impossible.
// The CALL, not merely the word: a comment a few lines above also mentions
// sendOffsetsToTransaction, so an `includes` on the bare name passed even with the
// sketch line removed. Mutation testing found exactly that.
check(
  "the sendOffsetsToTransaction call is shown in the code sketch",
  plainEos.includes("producer.sendOffsetsToTransaction("),
  plainEos.split("\n").filter((l) => l.includes("sendOffsets")),
);
check(
  "and commitSync is not offered as the way to commit offsets",
  !plainEos.includes("consumer.commitSync()"),
);
check("and the note says it cannot be configured", eosNotes({ ...baseEos, shape: "consume-transform-produce" }).some((n) => n.includes("cannot be configured")));

// A small cluster cannot hold the guarantee.
const oneBroker = generateEosConfig({ ...baseEos, brokers: 1 });
check("a one-broker cluster caps the transaction state replication at 1", oneBroker.includes("transaction.state.log.replication.factor=1"));
check("and the note says the guarantee does not hold", eosNotes({ ...baseEos, brokers: 1 }).some((n) => n.includes("does not survive")));
check("and not at three brokers", !eosNotes(baseEos).some((n) => n.includes("does not survive")));
check("the transaction timeout ceiling is named", eosNotes(baseEos).some((n) => n.includes("transaction.max.timeout.ms")));
check("read_committed holding a partition back is explained", eosNotes(baseEos).some((n) => n.includes("last stable offset")));
check("the external-call limit is stated", eosNotes(baseEos).some((n) => n.includes("calls it twice")));
check("Streams cross-cluster limit is stated", eosNotes(baseEos).some((n) => n.includes("cannot span clusters")));
check("and transactional.id fencing for the plain shape", eosNotes({ ...baseEos, shape: "consume-transform-produce" }).some((n) => n.includes("fences the older")));

// --- schemas drive the readers -----------------------------------------

for (const [label, sections, read, generate] of [
  ["reassign", REASSIGN_SECTIONS, readReassignSpec, (s: unknown) => generateReassignJson(s as ReassignSpec)],
  ["strimzi", STRIMZI_SECTIONS, readStrimziSpec, (s: unknown) => generateStrimziResources(s as StrimziSpec)],
  ["mtls", MTLS_SECTIONS, readMtlsSpec, (s: unknown) => generateMtlsSetup(s as MtlsSpec)],
  ["registry", REGISTRY_SECTIONS, readRegistrySpec, (s: unknown) => generateRegistryConfig(s as RegistrySpec)],
  ["eos", EOS_SECTIONS, readEosSpec, (s: unknown) => generateEosConfig(s as EosSpec)],
] as Array<[string, SpecSection[], (d: FormData) => unknown, (s: unknown) => string]>) {
  const fields = sections.flatMap((s) => s.fields);
  check(`${label}: no duplicate field names`, new Set(fields.map((f) => f.name)).size === fields.length, fields.map((f) => f.name));
  check(`${label}: every field has a label`, fields.every((f) => f.label.trim() !== ""));
  check(`${label}: no em dash in a hint or legend`, fields.every((f) => !/[–—]/.test(f.hint ?? "")) && sections.every((s) => !/[–—]/.test(`${s.legend}${s.hint ?? ""}`)));

  const out = generate(read(specFromSchema(sections)));
  check(`${label}: schema defaults produce output`, out.trim() !== "");
  check(`${label}: no NaN or undefined`, !/NaN|undefined/.test(out), out.split("\n").find((l) => /NaN|undefined/.test(l)));
  const emptyOut = generate(read(new FormData()));
  check(`${label}: an empty form still produces output`, emptyOut.trim() !== "");
  check(`${label}: with no NaN`, !/NaN/.test(emptyOut), emptyOut.split("\n").find((l) => l.includes("NaN")));

  for (const field of fields) {
    for (const option of field.options ?? []) {
      const value = typeof option === "string" ? option : option.value;
      const data = specFromSchema(sections);
      data.set(field.name, value);
      const o = generate(read(data));
      check(`${label} ${field.name}=${value}: clean`, o.trim() !== "" && !/NaN|undefined/.test(o), o.split("\n").find((l) => /NaN|undefined/.test(l)));
    }
  }
}

// --- no literal credential anywhere -----------------------------------
//
// Searched across every output, because the whole family emits provider
// references and a regression in any one of them is the same failure.

const SECRET = "hunter2-DO-NOT-EMIT";
const OUTPUTS = [
  generateMtlsSetup({ ...baseMtls, secretPath: `/mnt/${SECRET}.properties` }),
  generateRegistryConfig({ ...baseRegistry, secretPath: `/mnt/${SECRET}.properties` }),
  generateStrimziResources(baseStrimzi),
  generateEosConfig(baseEos),
  generateReassignJson(baseReassign),
];
for (const [i, out] of OUTPUTS.entries()) {
  // The marker appears as part of a path, which is legitimate. What must not
  // appear is a password assignment whose value is not a reference.
  const literalPasswords = [...out.matchAll(/^\s*[\w.]*password\s*[=:]\s*(.+)$/gim)]
    .map((m) => m[1].trim())
    .filter((v) => !v.startsWith("${") && !v.startsWith("$STORE_PASS") && !v.includes("file:"));
  check(`output ${i}: every password is a reference or a shell variable`, literalPasswords.length === 0, literalPasswords);
}

// --- notes are complete ------------------------------------------------

const ALL_NOTES: Array<[string, string[]]> = [
  ["reassign", reassignNotes(baseReassign)],
  ["reassign no throttle", reassignNotes({ ...baseReassign, throttleMibPerSec: 0 })],
  ["reassign racked", reassignNotes({ ...baseReassign, rackAware: true, racks: "a,b,c" })],
  ["strimzi", strimziNotes(baseStrimzi)],
  ["strimzi tls", strimziNotes({ ...baseStrimzi, authentication: "tls", access: "both", quotaMibPerSec: 5 })],
  ["mtls", mtlsNotes(baseMtls)],
  ["mtls no mapping jks", mtlsNotes({ ...baseMtls, mappingRule: false, storeType: "JKS" })],
  ["registry", registryNotes(baseRegistry)],
  ["registry none", registryNotes({ ...baseRegistry, compatibility: "NONE", authEnabled: false })],
  ["eos streams", eosNotes(baseEos)],
  ["eos plain", eosNotes({ ...baseEos, shape: "consume-transform-produce", brokers: 1 })],
];
let noteCount = 0;
for (const [label, notes] of ALL_NOTES) {
  noteCount += notes.length;
  check(`${label}: has notes`, notes.length > 0);
  check(`${label}: none is trivially short`, notes.every((n) => n.trim().length > 40), notes.filter((n) => n.trim().length <= 40));
  check(`${label}: no NaN or undefined`, notes.every((n) => !/NaN|undefined/.test(n)), notes.filter((n) => /NaN|undefined/.test(n)));
  check(`${label}: no em dash`, notes.every((n) => !/[–—]/.test(n)));
}
check(`${noteCount} notes across the family`, noteCount > 60, noteCount);

// --- hostile input ------------------------------------------------------

const HOSTILE = ["", " ", "a b", "x\ny", '"q"', "$(id)", "'", "\\", "x".repeat(2000), "-1", "0"];
for (const value of HOSTILE) {
  try {
    generateReassignJson({ ...baseReassign, topic: value, brokers: value });
    generateStrimziResources({ ...baseStrimzi, topicName: value, userName: value, clusterName: value });
    generateMtlsSetup({ ...baseMtls, commonName: value, organisation: value, secretPath: value });
    generateRegistryConfig({ ...baseRegistry, topicName: value, secretPath: value });
    generateEosConfig({ ...baseEos, applicationId: value, transactionalId: value });
    check(`hostile ${JSON.stringify(value).slice(0, 14)}: nothing throws`, true);
  } catch (err) {
    check(`hostile ${JSON.stringify(value).slice(0, 14)}: nothing throws`, false, err instanceof Error ? err.message : String(err));
  }
}
// A hostile topic name must still produce parseable reassignment JSON, since the
// name goes into a JSON string.
for (const value of ['a"b', "a\\b", "a\nb"]) {
  const out = generateReassignJson({ ...baseReassign, topic: value });
  try {
    JSON.parse(out.slice(0, out.indexOf("\n#")).trim());
    check(`reassignment JSON survives a topic name containing ${JSON.stringify(value)}`, true);
  } catch (err) {
    check(`reassignment JSON survives a topic name containing ${JSON.stringify(value)}`, false, err instanceof Error ? err.message : String(err));
  }
}

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka ops checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
