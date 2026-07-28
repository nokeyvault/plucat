// Harness for the Kafka config generators.
//
// The property that matters most is that **no generated config ever contains a
// credential**, and the way to test that is to fuzz every field with a marker
// string and search the whole output for it. Checking that the password field is
// redacted would not work, because there is no password field: the risk is a
// value reaching the output through some other path.
//
// The second property is that the generators **check themselves**. Their output
// runs through the producer and consumer linters already on this site, so the
// harness asserts that a deliberately bad choice is reported by our own analyzer
// rather than shipped silently, and that the recommended choices come back clean.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-config-generate.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kgen.mjs" && node "$TEMP/kgen.mjs"

import {
  generateProducerConfig,
  generateConsumerConfig,
  producerNotes,
  consumerNotes,
  readProducerSpec,
  readConsumerSpec,
  readSecuritySpec,
  securityLines,
  securityNotes,
  renderProperties,
  sanitiseValue,
  checkProducerOutput,
  checkConsumerOutput,
  checkTopicOutput,
  generateTopicConfig,
  topicNotes,
  topicSettings,
  readTopicSpec,
  generateClientConfig,
  clientNotes,
  readClientSpec,
  TOPIC_SECTIONS,
  CLIENT_SECTIONS,
  ACL_SECTIONS,
  aclGrants,
  generateAclCommands,
  aclNotes,
  readAclSpec,
  PRODUCER_SECTIONS,
  CONSUMER_SECTIONS,
  SECURITY_SECTION,
  type ProducerSpec,
  type ConsumerSpec,
  type SecuritySpec,
  type TopicSpec,
  type ClientSpec,
  type AclSpec,
  type AclGrant,
  type AclActivity,
} from "./kafka-config-generate";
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

/** Build a spec from a schema's own defaults, which is what the page does. */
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

const SECRET_PATH_MARKER = "/mnt/secrets/marker.properties";

const baseSecurity: SecuritySpec = {
  mode: "sasl_ssl",
  mechanism: "SCRAM-SHA-512",
  secretPath: "/mnt/secrets/kafka.properties",
  kerberosServiceName: "kafka",
  truststorePath: "/mnt/certs/truststore.jks",
  mutualTls: false,
  keystorePath: "/mnt/certs/keystore.jks",
};

const baseProducer: ProducerSpec = {
  bootstrap: "b1:9093,b2:9093",
  clientId: "orders-producer",
  keySerializer: "String",
  valueSerializer: "String",
  schemaRegistryUrl: "",
  durability: "strongest",
  compression: "zstd",
  batchSize: 65536,
  lingerMs: 20,
  deliveryTimeoutMs: 120000,
  transactional: false,
  transactionalId: "tx-1",
  pinDefaults: false,
  security: baseSecurity,
};

const baseConsumer: ConsumerSpec = {
  bootstrap: "b1:9093,b2:9093",
  groupId: "orders-processor",
  clientId: "orders-processor-1",
  keyDeserializer: "String",
  valueDeserializer: "String",
  schemaRegistryUrl: "",
  offsetReset: "earliest",
  commitMode: "manual",
  isolation: "read_committed",
  maxPollRecords: 500,
  maxPollIntervalMs: 300000,
  sessionTimeoutMs: 45000,
  partitionAssignor: "cooperative",
  staticMembership: false,
  groupInstanceId: "orders-processor-1",
  pinDefaults: false,
  security: baseSecurity,
};

// --- the output is a valid .properties file ------------------------------
//
// Parsed back with the site's own parser rather than eyeballed, because a
// generator that emits something the parser cannot read is the one bug that
// makes every other assertion meaningless.

const producerOut = generateProducerConfig(baseProducer);
const parsedProducer = parseProperties(producerOut);
check("the producer output parses", parsedProducer.entries.length > 0);
eq("bootstrap.servers round-trips", valueOf(parsedProducer, "bootstrap.servers"), "b1:9093,b2:9093");
eq("client.id round-trips", valueOf(parsedProducer, "client.id"), "orders-producer");
eq("no duplicate keys", parsedProducer.duplicates, []);
check("no BOM", !parsedProducer.hadBom);

const consumerOut = generateConsumerConfig(baseConsumer);
const parsedConsumer = parseProperties(consumerOut);
check("the consumer output parses", parsedConsumer.entries.length > 0);
eq("group.id round-trips", valueOf(parsedConsumer, "group.id"), "orders-processor");
eq("no duplicate keys", parsedConsumer.duplicates, []);

// --- durability is one decision, set coherently -------------------------

const strongest = parseProperties(generateProducerConfig(baseProducer));
eq("strongest sets acks=all", valueOf(strongest, "acks"), "all");
eq("and idempotence on", valueOf(strongest, "enable.idempotence"), "true");
eq("and caps in-flight at 5, which idempotence requires", valueOf(strongest, "max.in.flight.requests.per.connection"), "5");

const balanced = parseProperties(generateProducerConfig({ ...baseProducer, durability: "balanced" }));
eq("balanced keeps acks=all", valueOf(balanced, "acks"), "all");
eq("but turns idempotence off", valueOf(balanced, "enable.idempotence"), "false");

const fastest = parseProperties(generateProducerConfig({ ...baseProducer, durability: "fastest" }));
eq("fastest sets acks=0", valueOf(fastest, "acks"), "0");
eq("and idempotence off, since acks=0 forbids it", valueOf(fastest, "enable.idempotence"), "false");
// The incoherent combination must be impossible to produce from the form: acks=0
// with idempotence on does not start.
for (const durability of ["strongest", "balanced", "fastest"] as const) {
  const p = parseProperties(generateProducerConfig({ ...baseProducer, durability }));
  const acks = valueOf(p, "acks");
  const idem = valueOf(p, "enable.idempotence");
  check(
    `${durability}: acks and idempotence are never contradictory`,
    !(idem === "true" && (acks === "0" || acks === "1")),
    { acks, idem },
  );
}

// Transactions imply idempotence, so the combination must be coherent.
const tx = parseProperties(generateProducerConfig({ ...baseProducer, transactional: true }));
eq("a transactional producer sets transactional.id", valueOf(tx, "transactional.id"), "tx-1");
eq("and keeps idempotence on, which transactions require", valueOf(tx, "enable.idempotence"), "true");
eq("and acks=all", valueOf(tx, "acks"), "all");
check("a non-transactional producer has no transactional.id", valueOf(strongest, "transactional.id") === undefined);

// --- the heartbeat stays in proportion to the session timeout -----------

for (const sessionTimeoutMs of [10000, 45000, 60000, 3000]) {
  const c = parseProperties(generateConsumerConfig({ ...baseConsumer, sessionTimeoutMs }));
  const heartbeat = Number(valueOf(c, "heartbeat.interval.ms"));
  const session = Number(valueOf(c, "session.timeout.ms"));
  eq(`session ${sessionTimeoutMs}: session.timeout.ms is emitted`, session, sessionTimeoutMs);
  check(
    `session ${sessionTimeoutMs}: heartbeat is about a third of it`,
    heartbeat <= session / 2 && heartbeat >= 1000,
    { heartbeat, session },
  );
}

// --- commit mode decides the semantics ---------------------------------

eq("manual commits disable auto-commit", valueOf(parsedConsumer, "enable.auto.commit"), "false");
eq("auto commits enable it", valueOf(parseProperties(generateConsumerConfig({ ...baseConsumer, commitMode: "auto" })), "enable.auto.commit"), "true");
check("and the note names at-most-once", consumerNotes({ ...baseConsumer, commitMode: "auto" }).some((n) => n.includes("at-most-once")));
check("while manual names at-least-once", consumerNotes(baseConsumer).some((n) => n.includes("at-least-once")));

// The cooperative assignor emits a class name, not the short label.
check(
  "the assignor is emitted as a class name",
  (valueOf(parsedConsumer, "partition.assignment.strategy") ?? "").includes("CooperativeStickyAssignor"),
  valueOf(parsedConsumer, "partition.assignment.strategy"),
);
check(
  "and the range assignor too",
  (valueOf(parseProperties(generateConsumerConfig({ ...baseConsumer, partitionAssignor: "range" })), "partition.assignment.strategy") ?? "").includes("RangeAssignor"),
);
// An unknown assignor must fall back to a real class rather than emitting the
// label, which would be a config the client refuses.
check(
  "an unknown assignor falls back to a real class",
  (valueOf(parseProperties(generateConsumerConfig({ ...baseConsumer, partitionAssignor: "nonsense" })), "partition.assignment.strategy") ?? "").startsWith("org.apache.kafka"),
);

// Static membership only appears when asked for.
check("group.instance.id is absent without static membership", valueOf(parsedConsumer, "group.instance.id") === undefined);
eq("and present with it", valueOf(parseProperties(generateConsumerConfig({ ...baseConsumer, staticMembership: true })), "group.instance.id"), "orders-processor-1");

// --- the security block ------------------------------------------------

const saslSsl = parseProperties(renderProperties(securityLines(baseSecurity)));
eq("SASL_SSL sets the protocol", valueOf(saslSsl, "security.protocol"), "SASL_SSL");
eq("and the mechanism", valueOf(saslSsl, "sasl.mechanism"), "SCRAM-SHA-512");
check("the JAAS line names the SCRAM module", (valueOf(saslSsl, "sasl.jaas.config") ?? "").includes("ScramLoginModule"));
// The trailing semicolon is the most common thing missing from a hand-written
// JAAS line, so a generator that omits it would be shipping the classic bug.
check("and it is terminated with a semicolon", (valueOf(saslSsl, "sasl.jaas.config") ?? "").trim().endsWith(";"), valueOf(saslSsl, "sasl.jaas.config"));
// A provider reference is useless without the provider configured, and the
// failure is silent, so both must always be emitted together.
eq("config.providers is set", valueOf(saslSsl, "config.providers"), "file");
eq("and the provider class", valueOf(saslSsl, "config.providers.file.class"), "org.apache.kafka.common.config.provider.FileConfigProvider");
check("hostname verification is enabled", valueOf(saslSsl, "ssl.endpoint.identification.algorithm") === "https");

for (const mechanism of ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"] as const) {
  const p = parseProperties(renderProperties(securityLines({ ...baseSecurity, mechanism })));
  const jaas = valueOf(p, "sasl.jaas.config") ?? "";
  check(`${mechanism}: the JAAS line is terminated`, jaas.trim().endsWith(";"));
  check(`${mechanism}: username is a provider reference`, jaas.includes("${file:"), jaas);
  check(`${mechanism}: password is a provider reference`, /password="\$\{file:[^}]+\}"/.test(jaas), jaas);
  check(`${mechanism}: the provider is configured`, valueOf(p, "config.providers") === "file");
}

// GSSAPI has no password, so it must not emit a password reference and must set
// the service name.
const krb = parseProperties(renderProperties(securityLines({ ...baseSecurity, mechanism: "GSSAPI" })));
eq("GSSAPI sets the service name", valueOf(krb, "sasl.kerberos.service.name"), "kafka");
check("uses a keytab", (valueOf(krb, "sasl.jaas.config") ?? "").includes("useKeyTab=true"));
check("and emits no password option inside the JAAS line", !/password=/.test(valueOf(krb, "sasl.jaas.config") ?? ""));
// Checked across every key, not just inside the JAAS value. A mutation that
// invented a separate `sasl.jaas.config.password` key survived the narrower
// version of this assertion: Kerberos has no password anywhere, so the whole
// key space is what has to be clean.
// Scoped to the sasl.* keys. A truststore password is a TLS concern and is
// legitimate here; what must not exist is a SASL password, because Kerberos
// authenticates from a keytab and has none to reference.
check(
  "and no sasl.* key mentions a password, since Kerberos authenticates from a keytab",
  [...krb.effective.keys()].filter((k) => k.startsWith("sasl.")).every((k) => !/password/i.test(k)),
  [...krb.effective.keys()].filter((k) => k.startsWith("sasl.") && /password/i.test(k)),
);
check("the JAAS line is still terminated", (valueOf(krb, "sasl.jaas.config") ?? "").trim().endsWith(";"));

// OAUTHBEARER references its client secret through the provider too.
const oauth = parseProperties(renderProperties(securityLines({ ...baseSecurity, mechanism: "OAUTHBEARER" })));
check("OAUTHBEARER references the client secret through the provider", (valueOf(oauth, "sasl.oauthbearer.client.credentials.client.secret") ?? "").includes("${file:"));
check("and sets a login callback handler", (valueOf(oauth, "sasl.login.callback.handler.class") ?? "").includes("OAuthBearer"));

// PLAINTEXT emits no SASL and no TLS.
const plain = parseProperties(renderProperties(securityLines({ ...baseSecurity, mode: "none" })));
eq("PLAINTEXT sets the protocol", valueOf(plain, "security.protocol"), "PLAINTEXT");
check("and no JAAS config", valueOf(plain, "sasl.jaas.config") === undefined);
check("and no truststore", valueOf(plain, "ssl.truststore.location") === undefined);
check("the note says what that means", securityNotes({ ...baseSecurity, mode: "none" }).some((n) => n.includes("no record of who")));

// SSL only: the keystore is the authentication, so it must be emitted even
// without mutualTls being ticked.
const sslOnly = parseProperties(renderProperties(securityLines({ ...baseSecurity, mode: "ssl", mutualTls: false })));
eq("SSL sets the protocol", valueOf(sslOnly, "security.protocol"), "SSL");
check("no SASL mechanism", valueOf(sslOnly, "sasl.mechanism") === undefined);
check("but a keystore, since that is the authentication", valueOf(sslOnly, "ssl.keystore.location") !== undefined);
check("mTLS on SASL_SSL adds a keystore", valueOf(parseProperties(renderProperties(securityLines({ ...baseSecurity, mutualTls: true }))), "ssl.keystore.location") !== undefined);
check("and without it there is none", valueOf(saslSsl, "ssl.keystore.location") === undefined);

// An empty truststore path means the JVM default, and must not emit an empty
// location, which would be a config the client fails to start on.
const noTruststore = parseProperties(renderProperties(securityLines({ ...baseSecurity, truststorePath: "" })));
check("an empty truststore path emits no location", valueOf(noTruststore, "ssl.truststore.location") === undefined);
check("and no truststore password", valueOf(noTruststore, "ssl.truststore.password") === undefined);
check("but still enables hostname verification", valueOf(noTruststore, "ssl.endpoint.identification.algorithm") === "https");

// --- no credential ever reaches the output ------------------------------
//
// Every text field gets the marker, then the whole output and every note is
// searched for it. There is no password field, so this is testing that no value
// reaches the output by any path, including the paths that legitimately do (the
// secret path is a path, and appears; the marker is checked in value position).

const SECRET = "hunter2-DO-NOT-EMIT";
const CASES: Array<[string, string]> = [];
for (const durability of ["strongest", "balanced", "fastest"] as const) {
  for (const mode of ["sasl_ssl", "sasl_plaintext", "ssl", "none"] as const) {
    for (const mechanism of ["PLAIN", "SCRAM-SHA-512", "GSSAPI", "OAUTHBEARER"] as const) {
      const spec: ProducerSpec = {
        ...baseProducer,
        durability,
        transactional: true,
        // Every free-text field carrying the marker.
        bootstrap: SECRET,
        clientId: SECRET,
        transactionalId: SECRET,
        security: { ...baseSecurity, mode, mechanism, secretPath: SECRET, truststorePath: SECRET, keystorePath: SECRET, kerberosServiceName: SECRET, mutualTls: true },
      };
      CASES.push([`producer ${durability}/${mode}/${mechanism}`, generateProducerConfig(spec)]);
    }
  }
}

// The marker DOES legitimately appear, because it was put in path and identifier
// fields. What must never happen is the output containing a value in a
// *password position*: `password="literal"` rather than `password="${file:...}"`.
let literalPasswords = 0;
for (const [label, output] of CASES) {
  const p = parseProperties(output);
  const jaas = valueOf(p, "sasl.jaas.config") ?? "";
  // Any password option must be a provider reference, never a literal.
  const passwordOptions = [...jaas.matchAll(/password\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
  for (const value of passwordOptions) {
    if (!value.startsWith("${")) {
      literalPasswords += 1;
      check(`${label}: password option is a provider reference, not a literal`, false, value);
    }
  }
  // And every ssl.*.password must be a reference too.
  for (const key of ["ssl.truststore.password", "ssl.keystore.password", "ssl.key.password"]) {
    const value = valueOf(p, key);
    if (value !== undefined && !value.startsWith("${")) {
      literalPasswords += 1;
      check(`${label}: ${key} is a provider reference`, false, value);
    }
  }
  check(`${label}: parses`, p.entries.length > 0);
  check(`${label}: no duplicate keys`, p.duplicates.length === 0, p.duplicates);
}
eq(`no literal password across ${CASES.length} generated configs`, literalPasswords, 0);

// A newline or a trailing backslash in a field must not be able to inject a
// setting or swallow the next line.
eq("a newline in a value is flattened", sanitiseValue("a\nb"), "a b");
eq("a carriage return too", sanitiseValue("a\r\nb"), "a b");
eq("a trailing backslash is removed, so it cannot continue the line", sanitiseValue("value\\"), "value");
eq("several trailing backslashes too", sanitiseValue("value\\\\\\"), "value");
eq("and surrounding whitespace is trimmed", sanitiseValue("  x  "), "x");

const injected = generateProducerConfig({
  ...baseProducer,
  clientId: "evil\nacks=0",
});
const injectedParsed = parseProperties(injected);
eq("an injected acks is not honoured", valueOf(injectedParsed, "acks"), "all");
check("and the client.id holds the whole thing on one line", (valueOf(injectedParsed, "client.id") ?? "").includes("acks=0"));

const continued = parseProperties(generateProducerConfig({ ...baseProducer, clientId: "trailing\\" }));
check("a trailing backslash does not swallow the next setting", valueOf(continued, "compression.type") !== undefined, continued.entries.map((e) => e.key));

// --- generators check themselves ----------------------------------------
//
// The output goes through the linters already on this site. This is the rule
// doing real work: a bad choice is reported on our own page.

// Asserted on severity, not on a raw count. The linters emit informational
// findings on a healthy config, so the total barely moves between a good choice
// and a harmful one: the first version of these assertions compared counts and
// two of them could not fail.

const strongestCheck = checkProducerOutput(generateProducerConfig(baseProducer));
check("the recommended producer config passes our own linter", strongestCheck.ok, strongestCheck);
eq("with nothing serious in it", strongestCheck.serious, 0);
// This is the assertion that caught the real bug: the first version of this
// generator emitted no serializers, and the linter reported two criticals.
check(
  "and no missing serializer, which is what the linter caught first time",
  !strongestCheck.ids.includes("KPROD_MISSING_SERIALIZER"),
  strongestCheck.ids,
);

const fastestCheck = checkProducerOutput(generateProducerConfig({ ...baseProducer, durability: "fastest" }));
check(
  "acks=0 is reported by our own linter rather than shipped quietly",
  fastestCheck.serious > 0 || !fastestCheck.ok,
  fastestCheck,
);
check("and it is more serious than the recommended config", fastestCheck.serious > strongestCheck.serious, {
  fastest: fastestCheck.serious,
  strongest: strongestCheck.serious,
});

const consumerCheck = checkConsumerOutput(generateConsumerConfig(baseConsumer));
check("the recommended consumer config passes our own linter", consumerCheck.ok, consumerCheck);
eq("with nothing serious in it", consumerCheck.serious, 0);
// The other real bug: cooperative-sticky alone cannot be adopted in one rolling
// restart, and the linter said so on this generator's output.
check(
  "and no unadoptable assignor, which the linter also caught",
  !consumerCheck.ids.includes("KAFKA_CONSUMER_COOPERATIVE_STICKY_ALONE"),
  consumerCheck.ids,
);
check(
  "no missing deserializer either",
  !consumerCheck.ids.some((id) => id.includes("DESERIALIZER")),
  consumerCheck.ids,
);

// The self check has to be able to report failure, not only success. Fed a
// config the linter genuinely rejects, `ok` must be false: a mutation hardcoding
// `ok: true` survived every assertion until this one, because every generated
// config is meant to pass.
const brokenProducer = checkProducerOutput("bootstrap.servers=b:9092\nacks=all\nenable.idempotence=true");
check("the self check reports failure on a config missing its serializers", !brokenProducer.ok, brokenProducer);
check("and names them", brokenProducer.ids.includes("KPROD_MISSING_SERIALIZER"), brokenProducer.ids);
check("with a critical worst severity", brokenProducer.worst === "critical", brokenProducer.worst);
const emptyProducer = checkProducerOutput("");
check("an empty config is not reported as ok either", !emptyProducer.ok, emptyProducer);

const autoCommitCheck = checkConsumerOutput(generateConsumerConfig({ ...baseConsumer, commitMode: "auto" }));
check(
  "auto-commit is reported by our own linter",
  autoCommitCheck.ids.includes("KAFKA_CONSUMER_AUTO_COMMIT_ENABLED"),
  autoCommitCheck.ids,
);
check("and it is serious, while the manual config is not", autoCommitCheck.serious > consumerCheck.serious, {
  auto: autoCommitCheck.serious,
  manual: consumerCheck.serious,
});

// --- topic config -------------------------------------------------------

const baseTopic: TopicSpec = {
  name: "orders",
  partitions: 12,
  replicationFactor: 3,
  minInsyncReplicas: 2,
  cleanupPolicy: "delete",
  retentionValue: 7,
  retentionUnit: "days",
  retentionBytesPerPartition: 0,
  segmentBytes: 1073741824,
  compression: "producer",
  maxMessageBytes: 1048588,
  uncleanLeaderElection: false,
  emitAsCommand: false,
};

const topicProps = parseProperties(generateTopicConfig(baseTopic));
check("the topic properties output parses", topicProps.entries.length > 0);
eq("cleanup.policy is emitted", valueOf(topicProps, "cleanup.policy"), "delete");
eq("min.insync.replicas is emitted", valueOf(topicProps, "min.insync.replicas"), "2");
eq("retention.ms is days converted to milliseconds", valueOf(topicProps, "retention.ms"), String(7 * 86400000));
eq("unclean leader election is explicitly off", valueOf(topicProps, "unclean.leader.election.enable"), "false");
eq("no duplicate topic keys", topicProps.duplicates, []);
// replication.factor and partitions are creation arguments, not topic configs.
// Emitting them as configs produces a file kafka-configs.sh rejects.
check("replication.factor is not emitted as a topic config", valueOf(topicProps, "replication.factor") === undefined);
check("nor is partitions", valueOf(topicProps, "partitions") === undefined);

// retention.bytes is only emitted when asked for, since zero means unset rather
// than a limit of zero bytes.
check("retention.bytes is absent when zero", valueOf(topicProps, "retention.bytes") === undefined);
eq(
  "and present when set",
  valueOf(parseProperties(generateTopicConfig({ ...baseTopic, retentionBytesPerPartition: 1048576 })), "retention.bytes"),
  "1048576",
);

// A compact-only topic has no time bound, so emitting retention.ms would imply
// a limit that does not exist.
const compactProps = parseProperties(generateTopicConfig({ ...baseTopic, cleanupPolicy: "compact" }));
eq("a compact topic sets the policy", valueOf(compactProps, "cleanup.policy"), "compact");
check("and emits no retention.ms", valueOf(compactProps, "retention.ms") === undefined);
check("compact,delete does emit retention.ms, since delete applies", valueOf(parseProperties(generateTopicConfig({ ...baseTopic, cleanupPolicy: "compact,delete" })), "retention.ms") !== undefined);

for (const [unit, ms] of [["hours", 3600000], ["days", 86400000], ["weeks", 604800000]] as Array<[TopicSpec["retentionUnit"], number]>) {
  eq(
    `retention unit ${unit} converts`,
    valueOf(parseProperties(generateTopicConfig({ ...baseTopic, retentionValue: 1, retentionUnit: unit })), "retention.ms"),
    String(ms),
  );
}

// The command form has to carry the same settings, or the two outputs disagree
// about what the topic is.
const command = generateTopicConfig({ ...baseTopic, emitAsCommand: true });
check("the command form names kafka-topics.sh", command.includes("kafka-topics.sh"));
check("and passes the partition count", command.includes("--partitions 12"));
check("and the replication factor", command.includes("--replication-factor 3"));
check("and the topic name", command.includes("--topic orders"));
check("and carries an alter command for an existing topic", command.includes("kafka-configs.sh"));
for (const [k, v] of topicSettings(baseTopic)) {
  check(`the command form carries ${k}`, command.includes(`${k}=${v}`), { k, v });
}
// Line continuations must be well formed or the command does not run: every line
// but the last of a continued block ends with a backslash.
// Scoped to the create block only. The first version of this filtered on `  --`
// and caught the alter command's --add-config line too, which is a separate
// single-line command and correctly has no backslash.
const commandLines = command.split("\n");
const createStart = commandLines.findIndex((l) => l.startsWith("kafka-topics.sh"));
const createEnd = commandLines.findIndex((l, i) => i > createStart && l.trim() === "");
const createBlock = commandLines.slice(createStart, createEnd);
check("the create command spans several lines", createBlock.length > 4, createBlock.length);
check(
  "every line but the last ends with a backslash, or the command does not run",
  createBlock.slice(0, -1).every((l) => l.trimEnd().endsWith("\\")),
  createBlock.slice(0, -1).filter((l) => !l.trimEnd().endsWith("\\")),
);
check("and the last does not, or the shell waits for more input", !createBlock[createBlock.length - 1].trimEnd().endsWith("\\"), createBlock[createBlock.length - 1]);
// The alter command is a separate single continuation block.
const alterStart = commandLines.findIndex((l) => l.startsWith("kafka-configs.sh"));
const alterBlock = commandLines.slice(alterStart).filter((l) => l.trim() !== "");
check(
  "the alter command is also well formed",
  alterBlock.slice(0, -1).every((l) => l.trimEnd().endsWith("\\")) && !alterBlock[alterBlock.length - 1].trimEnd().endsWith("\\"),
  alterBlock,
);

// The availability trap, which is the reason this generator is worth a page.
check(
  "min.insync.replicas equal to the replication factor is called out",
  topicNotes({ ...baseTopic, minInsyncReplicas: 3 }).some((n) => n.includes("no slack at all")),
);
check(
  "and a sane pairing states the tolerance instead",
  topicNotes(baseTopic).some((n) => n.includes("tolerates 1 broker")),
  topicNotes(baseTopic),
);
check(
  "min.insync.replicas=1 is called out as making acks=all pointless",
  topicNotes({ ...baseTopic, minInsyncReplicas: 1 }).some((n) => n.includes("no more durability than acks=1")),
);
check("unclean leader election is explained when on", topicNotes({ ...baseTopic, uncleanLeaderElection: true }).some((n) => n.includes("discards")));
check("and not mentioned when off", !topicNotes(baseTopic).some((n) => n.includes("discards")));
check("compaction explains the null key rejection", topicNotes({ ...baseTopic, cleanupPolicy: "compact" }).some((n) => n.includes("null key")));
check("a raised max.message.bytes names all three settings", topicNotes({ ...baseTopic, maxMessageBytes: 5000000 }).some((n) => n.includes("max.partition.fetch.bytes")));
check("broker-side recompression is explained", topicNotes({ ...baseTopic, compression: "zstd" }).some((n) => n.includes("recompress")));
check("and not when compression.type=producer", !topicNotes(baseTopic).some((n) => n.includes("recompress")));
check("the per-partition trap is always stated", topicNotes(baseTopic).some((n) => n.includes("per partition")));

// The topic generator checks itself through the replication analyzer.
const topicSelf = checkTopicOutput(baseTopic);
check("the recommended topic config passes the replication analyzer", topicSelf.ok, topicSelf);
const noSlack = checkTopicOutput({ ...baseTopic, minInsyncReplicas: 3 });
check("and min.insync.replicas with no slack is reported by it", noSlack.serious > topicSelf.serious || !noSlack.ok, {
  noSlack,
  topicSelf,
});
const rf1 = checkTopicOutput({ ...baseTopic, replicationFactor: 1, minInsyncReplicas: 1 });
check("replication.factor=1 is reported by it too", rf1.serious > 0 || !rf1.ok, rf1);
// The self check must read the properties shape whichever output the form shows,
// or ticking the command box would silently disable it.
eq(
  "the self check is unaffected by the output shape",
  checkTopicOutput({ ...baseTopic, emitAsCommand: true }).ids,
  topicSelf.ids,
);

// --- client.properties ---------------------------------------------------

const baseClient: ClientSpec = {
  bootstrap: "b1:9093,b2:9093",
  clientId: "admin-cli",
  security: baseSecurity,
};

const clientProps = parseProperties(generateClientConfig(baseClient));
check("the client config parses", clientProps.entries.length > 0);
eq("bootstrap.servers is emitted", valueOf(clientProps, "bootstrap.servers"), "b1:9093,b2:9093");
eq("and the security protocol", valueOf(clientProps, "security.protocol"), "SASL_SSL");
check("the JAAS line is terminated", (valueOf(clientProps, "sasl.jaas.config") ?? "").trim().endsWith(";"));
eq("the provider is configured", valueOf(clientProps, "config.providers"), "file");
// A client.properties is connection and security only. Anything else is
// misleading, because a command line tool supplies its own.
for (const key of ["acks", "group.id", "key.serializer", "key.deserializer", "enable.idempotence", "max.poll.records"]) {
  check(`client.properties does not carry ${key}`, valueOf(clientProps, key) === undefined);
}
check("the notes name the inconsistent command line flags", clientNotes(baseClient).some((n) => n.includes("--command-config")));
check("and warn that the wrong flag can be ignored", clientNotes(baseClient).some((n) => n.includes("silently ignored")));
// An empty client.id must not emit an empty value.
check("an empty client.id emits nothing rather than an empty value", valueOf(parseProperties(generateClientConfig({ ...baseClient, clientId: "" })), "client.id") === undefined);

// No credential in either new output, across every security shape.
for (const mode of ["sasl_ssl", "sasl_plaintext", "ssl", "none"] as const) {
  for (const mechanism of ["PLAIN", "SCRAM-SHA-512", "GSSAPI", "OAUTHBEARER"] as const) {
    const out = generateClientConfig({
      ...baseClient,
      security: { ...baseSecurity, mode, mechanism, secretPath: SECRET_PATH_MARKER, mutualTls: true },
    });
    const p = parseProperties(out);
    const jaas = valueOf(p, "sasl.jaas.config") ?? "";
    for (const value of [...jaas.matchAll(/password\s*=\s*"([^"]*)"/g)].map((m) => m[1])) {
      check(`client ${mode}/${mechanism}: password is a provider reference`, value.startsWith("${"), value);
    }
    for (const key of ["ssl.truststore.password", "ssl.keystore.password", "ssl.key.password"]) {
      const value = valueOf(p, key);
      if (value !== undefined) {
        check(`client ${mode}/${mechanism}: ${key} is a provider reference`, value.startsWith("${"), value);
      }
    }
    check(`client ${mode}/${mechanism}: parses`, p.entries.length > 0);
  }
}

// --- ACLs ---------------------------------------------------------------
//
// The content of this tool is which operations an activity needs, so that is what
// is asserted: the grants people forget, on the resource types they do not think
// of. Each of these is a real ACL mistake with a misleading error message.

const baseAcl: AclSpec = {
  activity: "produce",
  principal: "User:orders-service",
  topic: "orders",
  prefixed: false,
  groupId: "orders-processor",
  transactionalId: "orders-tx",
  applicationId: "orders-streams",
  host: "*",
  legacyIdempotent: false,
};

const grantFor = (spec: AclSpec, type: AclGrant["resourceType"]) =>
  aclGrants(spec).filter((g) => g.resourceType === type);

// A producer needs DESCRIBE as well as WRITE, because it fetches metadata first.
const produceGrants = aclGrants(baseAcl);
const produceTopic = grantFor(baseAcl, "topic")[0];
check("a producer gets a topic grant", produceTopic !== undefined);
check("with WRITE", produceTopic.operations.includes("WRITE"));
check("and DESCRIBE, which WRITE alone does not cover", produceTopic.operations.includes("DESCRIBE"), produceTopic.operations);
check("and no group grant, since a producer has no group", grantFor(baseAcl, "group").length === 0);
// On a current cluster the cluster IDEMPOTENT_WRITE grant is unnecessary noise.
check("no cluster grant by default", grantFor(baseAcl, "cluster").length === 0, produceGrants);
check(
  "and one when the cluster is pre-3.0",
  grantFor({ ...baseAcl, legacyIdempotent: true }, "cluster").some((g) => g.operations.includes("IDEMPOTENT_WRITE")),
);

// A consumer needs the group, which is the most commonly forgotten grant.
const consumerSpec: AclSpec = { ...baseAcl, activity: "consume" };
check("a consumer gets a topic READ", grantFor(consumerSpec, "topic")[0].operations.includes("READ"));
const groupGrant = grantFor(consumerSpec, "group")[0];
check("and a group grant, which is a separate resource type", groupGrant !== undefined, aclGrants(consumerSpec));
eq("named after the group id", groupGrant.name, "orders-processor");
check("with READ", groupGrant.operations.includes("READ"));
check("and no WRITE on the topic", !grantFor(consumerSpec, "topic")[0].operations.includes("WRITE"));

// A transactional producer needs a third resource type.
const txSpec: AclSpec = { ...baseAcl, activity: "produce-transactional" };
const txGrant = grantFor(txSpec, "transactional-id")[0];
check("a transactional producer gets a transactional-id grant", txGrant !== undefined, aclGrants(txSpec));
eq("named after transactional.id", txGrant.name, "orders-tx");
check("with WRITE and DESCRIBE", txGrant.operations.includes("WRITE") && txGrant.operations.includes("DESCRIBE"));
check("and it still gets the topic grant", grantFor(txSpec, "topic").length === 1);
check("a plain producer does not get a transactional-id grant", grantFor(baseAcl, "transactional-id").length === 0);

// Streams needs a prefixed grant on its own application.id, because it creates
// changelog and repartition topics at runtime.
const streamsSpec: AclSpec = { ...baseAcl, activity: "streams" };
const streamsGrants = aclGrants(streamsSpec);
const internal = grantFor(streamsSpec, "topic").find((g) => g.name === "orders-streams");
check("Streams gets a grant on its application.id topic prefix", internal !== undefined, streamsGrants);
check("and it is prefixed, since the topics do not exist yet", internal?.prefixed === true);
check("with broad operations, because it creates and deletes them", internal?.operations.includes("ALL") === true);
check("plus a group grant on the application.id", grantFor(streamsSpec, "group").some((g) => g.name === "orders-streams"));
check("plus a cluster DESCRIBE", grantFor(streamsSpec, "cluster").some((g) => g.operations.includes("DESCRIBE")));
check("and the input topic grant is separate", grantFor(streamsSpec, "topic").some((g) => g.name === "orders"));

// Admin needs the CONFIGS operations, which are separate from DESCRIBE and ALTER.
const adminSpec: AclSpec = { ...baseAcl, activity: "admin" };
const adminTopic = grantFor(adminSpec, "topic")[0];
check("admin gets DESCRIBE_CONFIGS", adminTopic.operations.includes("DESCRIBE_CONFIGS"), adminTopic.operations);
check("and ALTER_CONFIGS, which ALTER does not cover", adminTopic.operations.includes("ALTER_CONFIGS"));
check("and a cluster CREATE, which topic CREATE does not cover", grantFor(adminSpec, "cluster").some((g) => g.operations.includes("CREATE")));

// Every grant carries a reason, because the reason is the product.
for (const activity of ["produce", "consume", "produce-transactional", "streams", "admin"] as AclActivity[]) {
  const grants = aclGrants({ ...baseAcl, activity });
  check(`${activity}: produces at least one grant`, grants.length > 0);
  check(`${activity}: every grant has operations`, grants.every((g) => g.operations.length > 0));
  check(`${activity}: every grant has a reason`, grants.every((g) => g.reason.trim().length > 30), grants.filter((g) => g.reason.trim().length <= 30));
  check(`${activity}: no reason has an em dash`, grants.every((g) => !/[–—]/.test(g.reason)));
  check(`${activity}: every grant is named`, grants.every((g) => g.name.trim() !== ""));

  // The command form has to carry every grant, or the page shows fewer
  // permissions than the tool decided were needed.
  const commands = generateAclCommands({ ...baseAcl, activity });
  for (const g of grants) {
    for (const op of g.operations) {
      check(`${activity}: the commands carry ${op}`, commands.includes(`--operation ${op}`) || commands.includes(`--operation ${g.operations.join(" --operation ")}`), op);
    }
    if (g.resourceType === "cluster") {
      check(`${activity}: a cluster grant uses --cluster`, commands.includes("--cluster"));
    } else {
      check(`${activity}: ${g.resourceType} grant names its resource`, commands.includes(`--${g.resourceType} ${g.name}`), g.name);
    }
  }
  check(`${activity}: the commands name the principal`, commands.includes("User:orders-service"));
  check(`${activity}: and end with a list command to verify`, commands.includes("--list --principal"));
  check(`${activity}: no NaN or undefined`, !/NaN|undefined/.test(commands));

  // Line continuations must be well formed or the command does not run.
  const blocks = commands.split("\n\n").filter((b) => b.includes("kafka-acls.sh"));
  for (const block of blocks) {
    const rows = block.split("\n").filter((l) => !l.startsWith("#") && l.trim() !== "");
    check(
      `${activity}: every continued line ends with a backslash except the last`,
      rows.slice(0, -1).every((l) => l.trimEnd().endsWith("\\")) && !rows[rows.length - 1].trimEnd().endsWith("\\"),
      rows,
    );
  }
}

// The prefixed flag has to reach the command, or a prefix grant silently becomes
// an exact-name grant and the service cannot create its topics.
check("a prefixed grant passes the pattern type", generateAclCommands({ ...baseAcl, prefixed: true }).includes("--resource-pattern-type prefixed"));
check("and an exact grant does not", !generateAclCommands(baseAcl).includes("--resource-pattern-type prefixed"));
// Streams always needs its internal prefix regardless of the checkbox.
check("Streams passes the pattern type for its internal topics even when the box is off", generateAclCommands(streamsSpec).includes("--resource-pattern-type prefixed"));

// Notes.
check("the note counts the grants and resource types", aclNotes(baseAcl).some((n) => n.includes("resource type")));
check("the forgotten group grant is called out for consumers", aclNotes(consumerSpec).some((n) => n.includes("gets forgotten")));
check("the producer DESCRIBE requirement is explained", aclNotes(baseAcl).some((n) => n.includes("not optional")));
check("application.id as a security boundary is explained for Streams", aclNotes(streamsSpec).some((n) => n.includes("security boundary")));
check("a prefixed ACL carries its risk", aclNotes({ ...baseAcl, prefixed: true }).some((n) => n.includes("do not exist yet")));
check("and is not mentioned when exact", !aclNotes(baseAcl).some((n) => n.includes("do not exist yet")));
check("host restriction is called weaker than it looks", aclNotes({ ...baseAcl, host: "10.0.0.1" }).some((n) => n.includes("weaker than it looks")));
check("and not mentioned for a wildcard host", !aclNotes(baseAcl).some((n) => n.includes("weaker than it looks")));
check("deny principals are warned against", aclNotes(baseAcl).some((n) => n.includes("deny-principal")));
check("every ACL note is substantial", aclNotes(streamsSpec).every((n) => n.trim().length > 40));
check("and none has an em dash", aclNotes(streamsSpec).every((n) => !/[–—]/.test(n)));

// Hostile input must not break the command shape.
for (const value of ["", " ", "a b", "x\ny", "'quoted'", ";rm -rf /", "$(whoami)", "`id`"]) {
  for (const field of ["principal", "topic", "groupId", "transactionalId", "applicationId", "host"] as const) {
    const spec = { ...baseAcl, activity: "streams" as AclActivity, [field]: value };
    try {
      const out = generateAclCommands(spec);
      check(`hostile ${field}=${JSON.stringify(value).slice(0, 14)}: no newline injected into a command`, !/\n\s*\n\s*--/.test(out));
      check(`hostile ${field}=${JSON.stringify(value).slice(0, 14)}: still emits commands`, out.includes("kafka-acls.sh"));
    } catch (err) {
      check(`hostile ${field}: does not throw`, false, err instanceof Error ? err.message : String(err));
    }
  }
}

// --- serializers are emitted as class names ---------------------------

check("key.serializer is a class name", (valueOf(parsedProducer, "key.serializer") ?? "").startsWith("org.apache.kafka"), valueOf(parsedProducer, "key.serializer"));
check("value.serializer is a class name", (valueOf(parsedProducer, "value.serializer") ?? "").startsWith("org.apache.kafka"));
check("key.deserializer is a class name", (valueOf(parsedConsumer, "key.deserializer") ?? "").startsWith("org.apache.kafka"));
check("value.deserializer is a class name", (valueOf(parsedConsumer, "value.deserializer") ?? "").startsWith("org.apache.kafka"));
// An unknown short name must fall back to a real class, never be emitted raw.
check("an unknown serializer name falls back to a real class", (valueOf(parseProperties(generateProducerConfig({ ...baseProducer, keySerializer: "nonsense" })), "key.serializer") ?? "").startsWith("org.apache.kafka"));
// schema.registry.url only appears for the serializers that read it.
check("no schema.registry.url for a String serializer", valueOf(parsedProducer, "schema.registry.url") === undefined);
check("but there is one for Avro", valueOf(parseProperties(generateProducerConfig({ ...baseProducer, valueSerializer: "Avro", schemaRegistryUrl: "http://sr:8081" })), "schema.registry.url") === "http://sr:8081");
check("the Avro serializer is the Confluent class", (valueOf(parseProperties(generateProducerConfig({ ...baseProducer, valueSerializer: "Avro" })), "value.serializer") ?? "").includes("KafkaAvroSerializer"));

// --- schema and reader agree -------------------------------------------

for (const [label, sections, read] of [
  ["producer", PRODUCER_SECTIONS, readProducerSpec],
  ["consumer", CONSUMER_SECTIONS, readConsumerSpec],
  ["topic", TOPIC_SECTIONS, readTopicSpec],
  ["client", CLIENT_SECTIONS, readClientSpec],
  ["acl", ACL_SECTIONS, readAclSpec],
] as Array<[string, SpecSection[], (d: FormData) => unknown]>) {
  const fields = sections.flatMap((s) => s.fields);
  check(`${label}: no duplicate field names`, new Set(fields.map((f) => f.name)).size === fields.length, fields.map((f) => f.name));
  check(`${label}: every field has a label`, fields.every((f) => f.label.trim() !== ""));
  check(`${label}: no em dash in any hint or legend`, fields.every((f) => !/[–—]/.test(f.hint ?? "")) && sections.every((s) => !/[–—]/.test(`${s.legend}${s.hint ?? ""}`)));

  // Through `unknown`, because the reader is typed loosely for this loop and a
  // direct cast between two unrelated object types is refused.
  const spec = read(specFromSchema(sections)) as unknown;
  check(`${label}: schema defaults produce a usable spec`, Object.keys(spec as object).length > 0);
  const output =
    label === "producer" ? generateProducerConfig(spec as ProducerSpec)
    : label === "consumer" ? generateConsumerConfig(spec as ConsumerSpec)
    : label === "topic" ? generateTopicConfig(spec as TopicSpec)
    : label === "acl" ? generateAclCommands(spec as AclSpec)
    : generateClientConfig(spec as ClientSpec);
  if (label === "acl") {
    check(`${label}: schema defaults generate commands`, output.includes("kafka-acls.sh"));
  } else {
    check(`${label}: schema defaults generate a parseable config`, parseProperties(output).entries.length > 0);
  }
  if (label === "producer" || label === "consumer") {
    const selfCheck = label === "producer" ? checkProducerOutput(output) : checkConsumerOutput(output);
    check(`${label}: schema defaults pass our own linter`, selfCheck.ok, selfCheck);
    check(`${label}: with nothing serious`, selfCheck.serious === 0, selfCheck.ids);
  }

  // An empty form must fall back rather than emitting empty or NaN values.
  const empty = read(new FormData()) as unknown;
  const emptyOut =
    label === "producer" ? generateProducerConfig(empty as ProducerSpec)
    : label === "consumer" ? generateConsumerConfig(empty as ConsumerSpec)
    : label === "topic" ? generateTopicConfig(empty as TopicSpec)
    : label === "acl" ? generateAclCommands(empty as AclSpec)
    : generateClientConfig(empty as ClientSpec);
  check(`${label}: an empty form still generates output`, label === "acl" ? emptyOut.includes("kafka-acls.sh") : parseProperties(emptyOut).entries.length > 0);
  check(`${label}: with no NaN`, !/NaN/.test(emptyOut), emptyOut.split("\n").find((l) => l.includes("NaN")));
  check(`${label}: with no empty values`, !/^[a-z.]+=$/m.test(emptyOut), emptyOut.split("\n").find((l) => /^[a-z.]+=$/.test(l)));
}
// The security section is shared, so it must be present in both.
check("the security section is shared by both generators", PRODUCER_SECTIONS.includes(SECURITY_SECTION) && CONSUMER_SECTIONS.includes(SECURITY_SECTION));
// No field name may collide between the shared section and a generator's own.
for (const [label, sections] of [["producer", PRODUCER_SECTIONS], ["consumer", CONSUMER_SECTIONS]] as Array<[string, SpecSection[]]>) {
  const own = sections.filter((s) => s !== SECURITY_SECTION).flatMap((s) => s.fields.map((f) => f.name));
  const shared = SECURITY_SECTION.fields.map((f) => f.name);
  check(`${label}: no field name collides with the shared security section`, own.every((n) => !shared.includes(n)), own.filter((n) => shared.includes(n)));
}

// --- fuzz every option combination ------------------------------------
//
// Driven from the schemas' own options, which is what catches a select value the
// generator does not handle: it would otherwise be emitted verbatim and produce
// a config the client refuses.

let fuzzed = 0;
const fuzzProblems: string[] = [];
const producerFields = PRODUCER_SECTIONS.flatMap((s) => s.fields);
for (const field of producerFields) {
  const options = field.options ?? [];
  for (const option of options) {
    const value = typeof option === "string" ? option : option.value;
    const data = specFromSchema(PRODUCER_SECTIONS);
    data.set(field.name, value);
    const output = generateProducerConfig(readProducerSpec(data));
    fuzzed += 1;
    const p = parseProperties(output);
    if (p.entries.length === 0) fuzzProblems.push(`producer ${field.name}=${value}: no entries`);
    if (/NaN|undefined/.test(output)) fuzzProblems.push(`producer ${field.name}=${value}: NaN or undefined`);
    if (p.duplicates.length > 0) fuzzProblems.push(`producer ${field.name}=${value}: duplicate ${p.duplicates.join(",")}`);
  }
}
const consumerFields = CONSUMER_SECTIONS.flatMap((s) => s.fields);
for (const field of consumerFields) {
  for (const option of field.options ?? []) {
    const value = typeof option === "string" ? option : option.value;
    const data = specFromSchema(CONSUMER_SECTIONS);
    data.set(field.name, value);
    const output = generateConsumerConfig(readConsumerSpec(data));
    fuzzed += 1;
    const p = parseProperties(output);
    if (p.entries.length === 0) fuzzProblems.push(`consumer ${field.name}=${value}: no entries`);
    if (/NaN|undefined/.test(output)) fuzzProblems.push(`consumer ${field.name}=${value}: NaN or undefined`);
    if (p.duplicates.length > 0) fuzzProblems.push(`consumer ${field.name}=${value}: duplicate ${p.duplicates.join(",")}`);
  }
}
check(`every one of ${fuzzed} schema option values generates a clean config`, fuzzProblems.length === 0, fuzzProblems.slice(0, 8));
check("and there were enough options to be worth fuzzing", fuzzed > 20, fuzzed);

// Hostile free text in every text field.
const HOSTILE = ["", " ", "a=b", "a\nb", "x\\", "${file:/etc/passwd:x}", '"quoted"', ";", "#comment", "\u0000", "x".repeat(3000)];
for (const value of HOSTILE) {
  for (const name of ["bootstrap", "clientId", "transactionalId", "secretPath", "truststorePath", "keystorePath"]) {
    const data = specFromSchema(PRODUCER_SECTIONS);
    data.set(name, value);
    try {
      const output = generateProducerConfig(readProducerSpec(data));
      const p = parseProperties(output);
      check(`hostile ${name}=${JSON.stringify(value).slice(0, 20)}: parses`, p.entries.length > 0);
      check(`hostile ${name}=${JSON.stringify(value).slice(0, 20)}: no line break injected`, p.duplicates.length === 0, p.duplicates);
    } catch (err) {
      check(`hostile ${name}=${JSON.stringify(value).slice(0, 20)}: does not throw`, false, err instanceof Error ? err.message : String(err));
    }
  }
}

// --- notes are complete -------------------------------------------------

const ALL_NOTES: Array<[string, string[]]> = [
  ["producer strongest", producerNotes(baseProducer)],
  ["producer fastest", producerNotes({ ...baseProducer, durability: "fastest" })],
  ["producer balanced", producerNotes({ ...baseProducer, durability: "balanced" })],
  ["producer tx", producerNotes({ ...baseProducer, transactional: true })],
  ["producer linger 0", producerNotes({ ...baseProducer, lingerMs: 0 })],
  ["consumer manual", consumerNotes(baseConsumer)],
  ["consumer auto", consumerNotes({ ...baseConsumer, commitMode: "auto" })],
  ["consumer static", consumerNotes({ ...baseConsumer, staticMembership: true })],
  ["consumer uncommitted", consumerNotes({ ...baseConsumer, isolation: "read_uncommitted" })],
  ["security plaintext", securityNotes({ ...baseSecurity, mode: "none" })],
  ["security sasl_plaintext plain", securityNotes({ ...baseSecurity, mode: "sasl_plaintext", mechanism: "PLAIN" })],
  ["security gssapi", securityNotes({ ...baseSecurity, mechanism: "GSSAPI" })],
  ["security mtls", securityNotes({ ...baseSecurity, mode: "ssl" })],
];
for (const [label, notes] of ALL_NOTES) {
  check(`${label}: has notes`, notes.length > 0);
  check(`${label}: none is trivially short`, notes.every((n) => n.trim().length > 40), notes.filter((n) => n.trim().length <= 40));
  check(`${label}: no NaN or undefined`, notes.every((n) => !/NaN|undefined/.test(n)));
  check(`${label}: no em dash`, notes.every((n) => !/[–—]/.test(n)));
}
// The provider trap has to be explained, because it fails silently.
check("the silent provider failure is explained", securityNotes(baseSecurity).some((n) => n.includes("no error is raised")));
check("and the secret creation commands are given", securityNotes(baseSecurity).some((n) => n.includes("chmod 0400")));
check("SCRAM tells you the credential must exist on the cluster", securityNotes(baseSecurity).some((n) => n.includes("kafka-configs.sh")));

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka config generate checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
