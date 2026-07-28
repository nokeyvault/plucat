// Kafka client and topic configuration generators.
//
// ## Why one module
//
// Eleven roadmap rows are config generators: producer, consumer, topic, broker,
// client.properties, SASL/SCRAM, mTLS, ACL, quota, Streams and exactly-once. Most
// of what they emit is the same **security block**, and the rest is a short list
// of settings per kind. Writing eleven generators would mean eleven copies of the
// SASL and TLS logic, which is the half where getting it wrong actually hurts.
//
// So the security block is written once here and every generator composes it.
//
// ## The rule this module exists to enforce: it never emits a secret
//
// There is no password field anywhere in these forms, and that is deliberate
// rather than an omission. The roadmap decided it for the SASL and mTLS
// generators and it applies to all of them: a page that helps you paste a
// password into a config file is smoothing exactly the workflow that ends with a
// credential in a git history, an image layer and a Helm values file.
//
// Instead the generator emits a **config provider reference**:
//
//   config.providers=file
//   config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider
//   sasl.jaas.config=...PlainLoginModule required \
//     username="${file:/mnt/secrets/kafka.properties:username}" \
//     password="${file:/mnt/secrets/kafka.properties:password}";
//
// and the commands to create the file it reads. The value lives in a mounted
// secret and never in the config. This is the same stance as the Kubernetes
// generator emitting a `secretKeyRef` and no `Secret`, and the same reason.
//
// ## Generators check themselves
//
// The producer and consumer generators run their own output back through
// `kafka-producer-lint.ts` and `kafka-consumer-lint.ts`, which are the analyzers
// already shipped on this site. That turns "our defaults are good" into a claim
// checked in front of the visitor: pick `acks=1` with idempotence on and the
// producer linter reports the conflict on our own page, immediately.

import type { AnalysisResult } from "./findings";
import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText } from "./spec-form";
import { analyzeKafkaProducerConfig } from "./kafka-producer-lint";
import { analyzeKafkaConsumerConfig } from "./kafka-consumer-lint";
import { analyzeKafkaReplication } from "./kafka-replication";

// --- emitting .properties -------------------------------------------------

export type Line = { key: string; value: string } | { comment: string } | { blank: true };

/**
 * Renders lines as a `.properties` file.
 *
 * Values are emitted verbatim, and that is safe here rather than lax: every value
 * comes from a select, a number field or a validated identifier, and the one
 * free-text field (the secret file path) is escaped below. A newline in a value
 * would silently split one property into two, so `sanitiseValue` removes the
 * possibility rather than trusting the form control.
 */
export function renderProperties(lines: Line[]): string {
  return lines
    .map((line) => {
      if ("blank" in line) return "";
      if ("comment" in line) return `# ${line.comment}`;
      return `${line.key}=${line.value}`;
    })
    .join("\n");
}

/**
 * Makes a form value safe to put on the right of an `=`.
 *
 * A newline is the dangerous one: Java's `Properties.load` would read the
 * remainder as a new key, so one field could inject a setting. A trailing
 * backslash is the other, because it makes the next line a continuation and
 * swallows it. Both are removed rather than escaped, since neither is meaningful
 * in any value these forms collect.
 */
export function sanitiseValue(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\\+$/, "")
    .trim();
}

/** Only the settings a generator was asked to pin, so the output is short enough
 *  to read. A config full of restated defaults hides the three lines that matter. */
function put(lines: Line[], key: string, value: string | number | boolean | undefined): void {
  if (value === undefined || value === "") return;
  lines.push({ key, value: sanitiseValue(String(value)) });
}

// --- the shared security block --------------------------------------------

export type SecurityMode = "none" | "sasl_ssl" | "sasl_plaintext" | "ssl";
export type SaslMechanism = "PLAIN" | "SCRAM-SHA-256" | "SCRAM-SHA-512" | "OAUTHBEARER" | "GSSAPI";

export interface SecuritySpec {
  mode: SecurityMode;
  mechanism: SaslMechanism;
  /** Path the FileConfigProvider reads the credential from. Never a value. */
  secretPath: string;
  /** Kerberos service name, GSSAPI only. */
  kerberosServiceName: string;
  /** Truststore path for TLS. A path, not a password. */
  truststorePath: string;
  /** mTLS: present a client certificate as well as verifying the server. */
  mutualTls: boolean;
  keystorePath: string;
}

const LOGIN_MODULE: Record<SaslMechanism, string> = {
  PLAIN: "org.apache.kafka.common.security.plain.PlainLoginModule",
  "SCRAM-SHA-256": "org.apache.kafka.common.security.scram.ScramLoginModule",
  "SCRAM-SHA-512": "org.apache.kafka.common.security.scram.ScramLoginModule",
  OAUTHBEARER: "org.apache.kafka.common.security.oauthbearer.OAuthBearerLoginModule",
  GSSAPI: "com.sun.security.auth.module.Krb5LoginModule",
};

export const SECURITY_SECTION: SpecSection = {
  legend: "Security",
  hint: "No password field, on purpose. The output references a mounted secret through Kafka's own FileConfigProvider and the commands to create it are in the notes.",
  fields: [
    {
      name: "securityMode",
      label: "Protocol",
      type: "select",
      value: "sasl_ssl",
      options: [
        { value: "sasl_ssl", label: "SASL_SSL, authenticated and encrypted" },
        { value: "ssl", label: "SSL, mutual TLS only" },
        { value: "sasl_plaintext", label: "SASL_PLAINTEXT, authenticated, not encrypted" },
        { value: "none", label: "PLAINTEXT, neither" },
      ],
      hint: "SASL_PLAINTEXT sends PLAIN credentials readable by anything on the path. Use it only on loopback.",
    },
    {
      name: "saslMechanism",
      label: "SASL mechanism",
      type: "select",
      value: "SCRAM-SHA-512",
      options: ["SCRAM-SHA-512", "SCRAM-SHA-256", "PLAIN", "OAUTHBEARER", "GSSAPI"],
      hint: "SCRAM exchanges a challenge and never sends the password. PLAIN sends it, which is why it needs TLS underneath.",
    },
    {
      name: "secretPath",
      label: "Mounted secret file the credential is read from",
      type: "text",
      value: "/mnt/secrets/kafka.properties",
      wide: true,
      hint: "A path this config points at, not a value. FileConfigProvider reads username and password keys out of it at startup.",
    },
    {
      name: "kerberosServiceName",
      label: "Kerberos service name",
      type: "text",
      value: "kafka",
      hint: "GSSAPI only. Must match the broker's own principal, and is conventionally kafka.",
    },
    {
      name: "truststorePath",
      label: "Truststore path",
      type: "text",
      value: "/mnt/certs/truststore.jks",
      wide: true,
      hint: "Leave empty to use the JVM default truststore, which is right when the broker certificate is signed by a public CA.",
    },
    { name: "mutualTls", label: "Present a client certificate as well (mTLS)", type: "checkbox", checked: false },
    {
      name: "keystorePath",
      label: "Keystore path",
      type: "text",
      value: "/mnt/certs/keystore.jks",
      wide: true,
      hint: "mTLS only. The broker authenticates the client from this certificate, so no SASL is needed with SSL alone.",
    },
  ],
};

export const readSecuritySpec = (data: FormData): SecuritySpec => ({
  mode: readText(data, "securityMode", "sasl_ssl") as SecurityMode,
  mechanism: readText(data, "saslMechanism", "SCRAM-SHA-512") as SaslMechanism,
  secretPath: readText(data, "secretPath", "/mnt/secrets/kafka.properties"),
  kerberosServiceName: readText(data, "kerberosServiceName", "kafka"),
  truststorePath: readText(data, "truststorePath", ""),
  mutualTls: readBool(data, "mutualTls"),
  keystorePath: readText(data, "keystorePath", ""),
});

const usesSasl = (spec: SecuritySpec) => spec.mode === "sasl_ssl" || spec.mode === "sasl_plaintext";
const usesTls = (spec: SecuritySpec) => spec.mode === "sasl_ssl" || spec.mode === "ssl";

const PROTOCOL_VALUE: Record<SecurityMode, string> = {
  none: "PLAINTEXT",
  ssl: "SSL",
  sasl_ssl: "SASL_SSL",
  sasl_plaintext: "SASL_PLAINTEXT",
};

/** The security lines, shared by every generator in this module. */
export function securityLines(spec: SecuritySpec): Line[] {
  const lines: Line[] = [];
  if (spec.mode === "none") {
    lines.push({ comment: "No authentication and no encryption. Fine for a local docker-compose, never for a network." });
    put(lines, "security.protocol", "PLAINTEXT");
    return lines;
  }

  lines.push({ comment: `Security: ${PROTOCOL_VALUE[spec.mode]}` });
  put(lines, "security.protocol", PROTOCOL_VALUE[spec.mode]);

  if (usesSasl(spec)) {
    put(lines, "sasl.mechanism", spec.mechanism);

    const module = LOGIN_MODULE[spec.mechanism];
    if (spec.mechanism === "GSSAPI") {
      put(lines, "sasl.kerberos.service.name", spec.kerberosServiceName);
      lines.push({ comment: "Kerberos reads a keytab, so there is no password to reference here." });
      lines.push({
        key: "sasl.jaas.config",
        value: `${module} required useKeyTab=true storeKey=true keyTab="${sanitiseValue(spec.secretPath)}" principal="\${file:${sanitiseValue(spec.secretPath)}.properties:principal}";`,
      });
    } else if (spec.mechanism === "OAUTHBEARER") {
      lines.push({ comment: "OAUTHBEARER needs a token endpoint and a client secret, both through the provider." });
      put(lines, "sasl.oauthbearer.token.endpoint.url", `\${file:${spec.secretPath}:tokenEndpoint}`);
      put(lines, "sasl.oauthbearer.client.credentials.client.id", `\${file:${spec.secretPath}:clientId}`);
      put(lines, "sasl.oauthbearer.client.credentials.client.secret", `\${file:${spec.secretPath}:clientSecret}`);
      lines.push({ key: "sasl.jaas.config", value: `${module} required;` });
      put(lines, "sasl.login.callback.handler.class", "org.apache.kafka.common.security.oauthbearer.OAuthBearerLoginCallbackHandler");
    } else {
      // The whole point of the module: a reference, never a value. The trailing
      // semicolon is mandatory and is the most common thing missing from a
      // hand-written JAAS line.
      lines.push({
        key: "sasl.jaas.config",
        value:
          `${module} required ` +
          `username="\${file:${sanitiseValue(spec.secretPath)}:username}" ` +
          `password="\${file:${sanitiseValue(spec.secretPath)}:password}";`,
      });
    }

    lines.push({ blank: true });
    lines.push({ comment: "Without these two the ${file:...} reference above is not resolved," });
    lines.push({ comment: "and it is not an error either: the literal string becomes the password." });
    put(lines, "config.providers", "file");
    put(lines, "config.providers.file.class", "org.apache.kafka.common.config.provider.FileConfigProvider");
  }

  if (usesTls(spec)) {
    lines.push({ blank: true });
    if (spec.truststorePath) {
      lines.push({ comment: "Truststore verifies the broker. Its password goes through the provider too." });
      put(lines, "ssl.truststore.location", spec.truststorePath);
      put(lines, "ssl.truststore.password", `\${file:${spec.secretPath}:truststorePassword}`);
    } else {
      lines.push({ comment: "No truststore set, so the JVM default is used. Right for a publicly signed broker certificate." });
    }
    if (spec.mode === "ssl" || spec.mutualTls) {
      lines.push({ comment: "Keystore presents the client certificate. With SSL alone this is the authentication." });
      put(lines, "ssl.keystore.location", spec.keystorePath);
      put(lines, "ssl.keystore.password", `\${file:${spec.secretPath}:keystorePassword}`);
      put(lines, "ssl.key.password", `\${file:${spec.secretPath}:keyPassword}`);
    }
    lines.push({ comment: "Verifies the broker hostname against its certificate. Empty disables it, which defeats TLS." });
    put(lines, "ssl.endpoint.identification.algorithm", "https");
  }

  return lines;
}

/** The commands that create the referenced secret, which is the half the config
 *  cannot contain. Returned as notes rather than emitted, because they are
 *  instructions and not configuration. */
export function securityNotes(spec: SecuritySpec): string[] {
  const notes: string[] = [];
  if (spec.mode === "none") {
    notes.push(
      "No authentication and no encryption. Anything that can reach the broker port can read and write every topic, and there is no record of who did.",
    );
    return notes;
  }

  if (spec.mode === "sasl_plaintext" && spec.mechanism === "PLAIN") {
    notes.push(
      "SASL_PLAINTEXT with the PLAIN mechanism sends the password itself over the connection, readable by anything on the path. SCRAM at least exchanges a challenge. Neither is a substitute for TLS.",
    );
  }

  if (usesSasl(spec) && spec.mechanism !== "GSSAPI") {
    notes.push(
      `No password appears in the output, and there is no field for one. The config references ${spec.secretPath} through Kafka's FileConfigProvider, so create that file where the client can read it and nowhere else:\n\n  printf 'username=app\\npassword=%s\\n' "$KAFKA_PASSWORD" > ${spec.secretPath}\n  chmod 0400 ${spec.secretPath}\n\nOn Kubernetes, mount a Secret at that path instead and never write the file at all.`,
    );
    notes.push(
      "config.providers and config.providers.file.class are both emitted and both required. Without them the reference is not resolved and no error is raised: the literal string ${file:...} is used as the password, authentication fails with bad credentials, and the config looks correct.",
    );
    notes.push(
      "Expect two lines like \"The configuration 'config.providers' was supplied but isn't a known config\" in the client log at startup, and ignore them. Config providers are resolved by AbstractConfig before ProducerConfig or ConsumerConfig sees the properties, so the settings work while not being in either ConfigDef. The warning is Kafka reporting its own layering, not a problem with this config.",
    );
  }

  if (spec.mechanism === "GSSAPI" && usesSasl(spec)) {
    notes.push(
      `Kerberos reads a keytab rather than a password, so ${spec.secretPath} is treated as the keytab path. The principal is still referenced through the provider so it is not pinned in the config. sasl.kerberos.service.name must match the broker's own principal.`,
    );
  }

  if (usesSasl(spec) && (spec.mechanism === "SCRAM-SHA-256" || spec.mechanism === "SCRAM-SHA-512")) {
    notes.push(
      `The SCRAM credential has to exist on the cluster before this works, and it is stored by the broker rather than being a Kafka user in any other sense:\n\n  kafka-configs.sh --bootstrap-server <broker> --alter \\\n    --add-config '${spec.mechanism}=[iterations=8192,password=<password>]' \\\n    --entity-type users --entity-name app`,
    );
  }

  if (usesTls(spec) && spec.truststorePath) {
    notes.push(
      `The truststore holds the CA that signed the broker certificate, not the broker certificate itself:\n\n  keytool -importcert -alias kafka-ca -file ca.crt \\\n    -keystore ${spec.truststorePath} -storetype PKCS12\n\nPKCS12 rather than JKS because JKS is a proprietary format Java has deprecated.`,
    );
  }

  if (usesTls(spec) && (spec.mode === "ssl" || spec.mutualTls)) {
    notes.push(
      "With mTLS the broker maps the client certificate's distinguished name to a principal, so the ACLs have to name that DN and not a username. ssl.principal.mapping.rules on the broker controls how it is shortened, and getting it wrong produces an authenticated client that is authorised for nothing.",
    );
  }

  if (usesTls(spec)) {
    notes.push(
      "ssl.endpoint.identification.algorithm=https is emitted because the empty string disables hostname verification, which makes the connection encrypted against an unverified peer. Turning it off to fix a certificate problem removes the property TLS is for.",
    );
  }

  return notes;
}

// --- producer -------------------------------------------------------------

/**
 * The serializer classes, by the short name the form offers.
 *
 * These are required settings with no default, so a generated config without
 * them does not start. That was caught by running the generator's own output
 * through `kafka-producer-lint.ts`, which reported two criticals on our
 * recommended output: exactly what "generators check themselves" is for.
 */
export const SERIALIZER_CLASS: Record<string, string> = {
  String: "org.apache.kafka.common.serialization.StringSerializer",
  ByteArray: "org.apache.kafka.common.serialization.ByteArraySerializer",
  Long: "org.apache.kafka.common.serialization.LongSerializer",
  Integer: "org.apache.kafka.common.serialization.IntegerSerializer",
  Avro: "io.confluent.kafka.serializers.KafkaAvroSerializer",
  JsonSchema: "io.confluent.kafka.serializers.json.KafkaJsonSchemaSerializer",
  Protobuf: "io.confluent.kafka.serializers.protobuf.KafkaProtobufSerializer",
};

export const DESERIALIZER_CLASS: Record<string, string> = {
  String: "org.apache.kafka.common.serialization.StringDeserializer",
  ByteArray: "org.apache.kafka.common.serialization.ByteArrayDeserializer",
  Long: "org.apache.kafka.common.serialization.LongDeserializer",
  Integer: "org.apache.kafka.common.serialization.IntegerDeserializer",
  Avro: "io.confluent.kafka.serializers.KafkaAvroDeserializer",
  JsonSchema: "io.confluent.kafka.serializers.json.KafkaJsonSchemaDeserializer",
  Protobuf: "io.confluent.kafka.serializers.protobuf.KafkaProtobufDeserializer",
};

/** The Confluent serializers are the only ones that read schema.registry.url. */
const NEEDS_REGISTRY = new Set(["Avro", "JsonSchema", "Protobuf"]);

export interface ProducerSpec {
  bootstrap: string;
  clientId: string;
  keySerializer: string;
  valueSerializer: string;
  schemaRegistryUrl: string;
  durability: "strongest" | "balanced" | "fastest";
  compression: string;
  batchSize: number;
  lingerMs: number;
  deliveryTimeoutMs: number;
  transactional: boolean;
  transactionalId: string;
  pinDefaults: boolean;
  security: SecuritySpec;
}

export const PRODUCER_SECTIONS: SpecSection[] = [
  {
    legend: "Connection",
    fields: [
      { name: "bootstrap", label: "bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true, hint: "Two or three brokers is enough. This is a discovery list, not the full cluster." },
      { name: "clientId", label: "client.id", type: "text", value: "orders-producer", hint: "Shows up in broker logs, metrics and quota assignment. An empty one makes every client anonymous in your own telemetry." },
      {
        name: "keySerializer",
        label: "key.serializer",
        type: "select",
        value: "String",
        options: ["String", "ByteArray", "Long", "Integer", "Avro", "JsonSchema", "Protobuf"],
        hint: "Required: it has no default and the producer will not start without it. The Avro and Schema Registry options need the Confluent serializer on the classpath.",
      },
      {
        name: "valueSerializer",
        label: "value.serializer",
        type: "select",
        value: "String",
        options: ["String", "ByteArray", "Long", "Integer", "Avro", "JsonSchema", "Protobuf"],
        hint: "Also required. Keys and values are serialized independently, so a String key with an Avro value is normal.",
      },
      {
        name: "schemaRegistryUrl",
        label: "schema.registry.url",
        type: "text",
        value: "http://schema-registry:8081",
        wide: true,
        hint: "Only used by the Avro, JsonSchema and Protobuf serializers. Ignored otherwise.",
      },
    ],
  },
  {
    legend: "Durability",
    hint: "This choice sets acks, enable.idempotence, retries and max.in.flight together, because they only mean anything read as a group.",
    fields: [
      {
        name: "durability",
        label: "What matters most",
        type: "select",
        value: "strongest",
        options: [
          { value: "strongest", label: "Do not lose or duplicate a record" },
          { value: "balanced", label: "Do not lose a record, allow duplicates" },
          { value: "fastest", label: "Throughput, accept loss" },
        ],
      },
      { name: "transactional", label: "Transactions, for exactly-once with a consumer", type: "checkbox", checked: false },
      { name: "transactionalId", label: "transactional.id", type: "text", value: "orders-tx-1", hint: "Must be stable across restarts of the same logical producer, and unique between instances. Reusing one fences the other instance." },
    ],
  },
  {
    legend: "Batching and timeouts",
    fields: [
      { name: "compression", label: "compression.type", type: "select", value: "zstd", options: ["zstd", "lz4", "snappy", "gzip", "none"], hint: "zstd and lz4 are the usual choices. Compression happens per batch, so it improves with batch size." },
      { name: "batchSize", label: "batch.size in bytes", type: "number", value: 65536, min: 0, step: 1024, hint: "Default is 16384. A batch is sent when it fills or when linger.ms elapses, whichever comes first." },
      { name: "lingerMs", label: "linger.ms", type: "number", value: 20, min: 0, step: 1, hint: "How long to wait for a batch to fill. Kafka 4.0 changed the default from 0 to 5. Zero sends immediately and compresses badly." },
      { name: "deliveryTimeoutMs", label: "delivery.timeout.ms", type: "number", value: 120000, min: 1000, step: 1000, hint: "The real bound on retries: it caps the total time from send() to success or failure, and retries stop when it expires regardless of the retry count." },
      { name: "pinDefaults", label: "Write out settings that equal the default, to pin them", type: "checkbox", checked: false, hint: "Off keeps the file short. On protects against a default changing under you, which 3.0 and 4.0 both did." },
    ],
  },
  SECURITY_SECTION,
];

export const readProducerSpec = (data: FormData): ProducerSpec => ({
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  clientId: readText(data, "clientId", "producer-1"),
  keySerializer: readText(data, "keySerializer", "String"),
  valueSerializer: readText(data, "valueSerializer", "String"),
  schemaRegistryUrl: readText(data, "schemaRegistryUrl", ""),
  durability: readText(data, "durability", "strongest") as ProducerSpec["durability"],
  compression: readText(data, "compression", "zstd"),
  batchSize: readNumber(data, "batchSize", 65536),
  lingerMs: readNumber(data, "lingerMs", 20),
  deliveryTimeoutMs: readNumber(data, "deliveryTimeoutMs", 120000),
  transactional: readBool(data, "transactional"),
  transactionalId: readText(data, "transactionalId", "tx-1"),
  pinDefaults: readBool(data, "pinDefaults"),
  security: readSecuritySpec(data),
});

export function generateProducerConfig(spec: ProducerSpec): string {
  const lines: Line[] = [];
  lines.push({ comment: "Kafka producer configuration" });
  lines.push({ comment: "Generated by plucat.com. No credential is present: see the notes." });
  lines.push({ blank: true });
  put(lines, "bootstrap.servers", spec.bootstrap);
  put(lines, "client.id", spec.clientId);
  lines.push({ blank: true });

  // Required, with no default. Omitting them was the bug our own producer linter
  // caught on this generator's first output: two criticals, and a config that
  // does not start.
  lines.push({ comment: "Required: neither has a default and the producer will not start without them." });
  put(lines, "key.serializer", SERIALIZER_CLASS[spec.keySerializer] ?? SERIALIZER_CLASS.String);
  put(lines, "value.serializer", SERIALIZER_CLASS[spec.valueSerializer] ?? SERIALIZER_CLASS.String);
  if (
    spec.schemaRegistryUrl &&
    (NEEDS_REGISTRY.has(spec.keySerializer) || NEEDS_REGISTRY.has(spec.valueSerializer))
  ) {
    put(lines, "schema.registry.url", spec.schemaRegistryUrl);
  }
  lines.push({ blank: true });

  // acks, idempotence, retries and in-flight are one decision, not four. A
  // generator that exposes them separately produces incoherent combinations,
  // and the linter this checks itself against would then report its own output.
  lines.push({ comment: "Durability. These four are one decision and are set together." });
  if (spec.durability === "fastest") {
    put(lines, "acks", "0");
    put(lines, "enable.idempotence", "false");
    lines.push({ comment: "acks=0 does not wait for any acknowledgement, so a failed write is invisible." });
  } else if (spec.durability === "balanced") {
    put(lines, "acks", "all");
    put(lines, "enable.idempotence", "false");
    lines.push({ comment: "Idempotence off, so a retry can duplicate a record. acks=all still prevents loss." });
  } else {
    put(lines, "acks", "all");
    put(lines, "enable.idempotence", "true");
    lines.push({ comment: "Idempotence needs acks=all, retries above zero and at most 5 in flight." });
    put(lines, "max.in.flight.requests.per.connection", "5");
    if (spec.pinDefaults) put(lines, "retries", "2147483647");
  }

  if (spec.transactional) {
    lines.push({ blank: true });
    lines.push({ comment: "Transactions require idempotence, which is implied and set above." });
    put(lines, "transactional.id", spec.transactionalId);
    lines.push({ comment: "Must be stable across restarts and unique per instance." });
  }

  lines.push({ blank: true });
  lines.push({ comment: "Batching. Compression is per batch, so these interact." });
  put(lines, "compression.type", spec.compression);
  put(lines, "batch.size", spec.batchSize);
  put(lines, "linger.ms", spec.lingerMs);
  put(lines, "delivery.timeout.ms", spec.deliveryTimeoutMs);

  lines.push({ blank: true });
  lines.push(...securityLines(spec.security));
  return renderProperties(lines);
}

export function producerNotes(spec: ProducerSpec): string[] {
  const notes: string[] = [];
  if (spec.durability === "strongest") {
    notes.push(
      "Idempotence is the default from Kafka 3.0 onward and is emitted explicitly here anyway, because the same file on a 2.x client behaves differently and nothing warns you. It prevents duplicates from retries within a producer session, not across a restart, which is what transactions are for.",
    );
  }
  if (spec.durability === "balanced") {
    notes.push(
      "With idempotence off, a retry after a timeout can write the record twice: the first attempt may have succeeded and the acknowledgement been lost. This is at-least-once and it is a reasonable choice when the consumer is idempotent anyway.",
    );
  }
  if (spec.durability === "fastest") {
    notes.push(
      "acks=0 means the producer does not wait for an acknowledgement, so a broker that rejects or drops the batch produces no error at all. Records are lost silently. This is only reasonable for data whose loss genuinely does not matter, and it is worth being sure before choosing it.",
    );
  }
  if (spec.transactional) {
    notes.push(
      "Transactions need the consumer side too: isolation.level=read_committed on anything that must not see aborted records, and the consumer's offsets committed through the producer's sendOffsetsToTransaction rather than by the consumer itself. Half a transaction configuration is worse than none, because it reads as exactly-once and is not.",
    );
    notes.push(
      "transactional.id must be stable across restarts and unique between concurrent instances. Two instances sharing one fences the older, which is the mechanism working correctly and looks like a crash loop.",
    );
  }
  notes.push(
    "delivery.timeout.ms is the real bound on retrying, not the retries count. retries defaults to Integer.MAX_VALUE, so a batch retries until this timeout expires and then fails. Raising retries without raising this changes nothing.",
  );
  if (spec.lingerMs === 0) {
    notes.push(
      "linger.ms=0 sends each batch as soon as a request can be made, which means small batches and poor compression. Kafka 4.0 changed the default from 0 to 5 for exactly this reason. Even 5 to 20 ms usually improves throughput without a latency cost anyone notices.",
    );
  }
  return [...notes, ...securityNotes(spec.security)];
}

// --- consumer -------------------------------------------------------------

export interface ConsumerSpec {
  bootstrap: string;
  groupId: string;
  clientId: string;
  keyDeserializer: string;
  valueDeserializer: string;
  schemaRegistryUrl: string;
  offsetReset: string;
  commitMode: "manual" | "auto";
  isolation: string;
  maxPollRecords: number;
  maxPollIntervalMs: number;
  sessionTimeoutMs: number;
  partitionAssignor: string;
  staticMembership: boolean;
  groupInstanceId: string;
  pinDefaults: boolean;
  security: SecuritySpec;
}

export const CONSUMER_SECTIONS: SpecSection[] = [
  {
    legend: "Connection and group",
    fields: [
      { name: "bootstrap", label: "bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true },
      { name: "groupId", label: "group.id", type: "text", value: "orders-processor", hint: "The unit of offset tracking. A typo creates a new group, which reads the whole retention window from the beginning." },
      { name: "clientId", label: "client.id", type: "text", value: "orders-processor-1" },
      {
        name: "keyDeserializer",
        label: "key.deserializer",
        type: "select",
        value: "String",
        options: ["String", "ByteArray", "Long", "Integer", "Avro", "JsonSchema", "Protobuf"],
        hint: "Required: it has no default and the consumer will not start without it. It has to match whatever the producer used.",
      },
      {
        name: "valueDeserializer",
        label: "value.deserializer",
        type: "select",
        value: "String",
        options: ["String", "ByteArray", "Long", "Integer", "Avro", "JsonSchema", "Protobuf"],
        hint: "Also required. A mismatch with the producer's serializer is a deserialization exception on the first record, which poisons the poll loop until the offset is skipped.",
      },
      {
        name: "schemaRegistryUrl",
        label: "schema.registry.url",
        type: "text",
        value: "http://schema-registry:8081",
        wide: true,
        hint: "Only used by the Avro, JsonSchema and Protobuf deserializers. Ignored otherwise.",
      },
    ],
  },
  {
    legend: "Delivery semantics",
    fields: [
      {
        name: "commitMode",
        label: "Offset commits",
        type: "select",
        value: "manual",
        options: [
          { value: "manual", label: "Manual, after processing (at-least-once)" },
          { value: "auto", label: "Automatic on a timer (at-most-once)" },
        ],
        hint: "Automatic commits happen on a timer whether or not processing finished, so a crash loses the records in flight.",
      },
      { name: "offsetReset", label: "auto.offset.reset", type: "select", value: "earliest", options: ["earliest", "latest", "none"], hint: "Only applies when there is no committed offset. earliest reads everything in retention on first start." },
      { name: "isolation", label: "isolation.level", type: "select", value: "read_committed", options: ["read_committed", "read_uncommitted"], hint: "Default is read_uncommitted, which means aborted transactional records are delivered. Set read_committed if any producer uses transactions." },
    ],
  },
  {
    legend: "Poll loop and rebalancing",
    fields: [
      { name: "maxPollRecords", label: "max.poll.records", type: "number", value: 500, min: 1, step: 1, hint: "Records per poll. This times your per-record processing time has to fit inside max.poll.interval.ms." },
      { name: "maxPollIntervalMs", label: "max.poll.interval.ms", type: "number", value: 300000, min: 1000, step: 1000, hint: "Exceed it and the broker assumes the consumer is dead and rebalances the group, which looks like a random restart." },
      { name: "sessionTimeoutMs", label: "session.timeout.ms", type: "number", value: 45000, min: 1000, step: 1000, hint: "Kafka 3.0 raised the default from 10000 to 45000. Heartbeats must be roughly a third of it." },
      { name: "partitionAssignor", label: "partition.assignment.strategy", type: "select", value: "cooperative", options: [{ value: "cooperative", label: "CooperativeStickyAssignor, incremental rebalance" }, { value: "range", label: "RangeAssignor, stop the world" }], hint: "Cooperative avoids every consumer pausing on every rebalance. Switching to it on a running group needs a two-step rollout." },
      { name: "staticMembership", label: "Static membership, to survive a restart without rebalancing", type: "checkbox", checked: false },
      { name: "groupInstanceId", label: "group.instance.id", type: "text", value: "orders-processor-1", hint: "Static membership only. Must be unique and stable per instance, which a StatefulSet ordinal gives you and a Deployment does not." },
      { name: "pinDefaults", label: "Write out settings that equal the default, to pin them", type: "checkbox", checked: false },
    ],
  },
  SECURITY_SECTION,
];

export const readConsumerSpec = (data: FormData): ConsumerSpec => ({
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  groupId: readText(data, "groupId", "consumer-group-1"),
  clientId: readText(data, "clientId", "consumer-1"),
  keyDeserializer: readText(data, "keyDeserializer", "String"),
  valueDeserializer: readText(data, "valueDeserializer", "String"),
  schemaRegistryUrl: readText(data, "schemaRegistryUrl", ""),
  offsetReset: readText(data, "offsetReset", "earliest"),
  commitMode: readText(data, "commitMode", "manual") as ConsumerSpec["commitMode"],
  isolation: readText(data, "isolation", "read_committed"),
  maxPollRecords: readNumber(data, "maxPollRecords", 500),
  maxPollIntervalMs: readNumber(data, "maxPollIntervalMs", 300000),
  sessionTimeoutMs: readNumber(data, "sessionTimeoutMs", 45000),
  partitionAssignor: readText(data, "partitionAssignor", "cooperative"),
  staticMembership: readBool(data, "staticMembership"),
  groupInstanceId: readText(data, "groupInstanceId", "consumer-1"),
  pinDefaults: readBool(data, "pinDefaults"),
  security: readSecuritySpec(data),
});

// CooperativeStickyAssignor is emitted **with RangeAssignor behind it**, and that
// is not hedging. Our own consumer linter reported the single-assignor form as a
// medium finding on this generator's output: a group already running RangeAssignor
// cannot move to cooperative in one rolling restart, because mid-restart the old
// and new members share no common protocol and the group does not form. The
// documented path is two deploys, and the first one lists both. Removing the
// fallback is the second deploy, which the notes say.
const ASSIGNOR_CLASS: Record<string, string> = {
  cooperative:
    "org.apache.kafka.clients.consumer.CooperativeStickyAssignor,org.apache.kafka.clients.consumer.RangeAssignor",
  range: "org.apache.kafka.clients.consumer.RangeAssignor",
};

export function generateConsumerConfig(spec: ConsumerSpec): string {
  const lines: Line[] = [];
  lines.push({ comment: "Kafka consumer configuration" });
  lines.push({ comment: "Generated by plucat.com. No credential is present: see the notes." });
  lines.push({ blank: true });
  put(lines, "bootstrap.servers", spec.bootstrap);
  put(lines, "group.id", spec.groupId);
  put(lines, "client.id", spec.clientId);

  lines.push({ blank: true });
  lines.push({ comment: "Required: neither has a default and the consumer will not start without them." });
  put(lines, "key.deserializer", DESERIALIZER_CLASS[spec.keyDeserializer] ?? DESERIALIZER_CLASS.String);
  put(lines, "value.deserializer", DESERIALIZER_CLASS[spec.valueDeserializer] ?? DESERIALIZER_CLASS.String);
  if (
    spec.schemaRegistryUrl &&
    (NEEDS_REGISTRY.has(spec.keyDeserializer) || NEEDS_REGISTRY.has(spec.valueDeserializer))
  ) {
    put(lines, "schema.registry.url", spec.schemaRegistryUrl);
  }

  lines.push({ blank: true });
  lines.push({ comment: "Delivery semantics" });
  put(lines, "enable.auto.commit", spec.commitMode === "auto" ? "true" : "false");
  if (spec.commitMode === "auto") {
    lines.push({ comment: "Commits on a timer regardless of processing, so a crash loses records in flight." });
  } else {
    lines.push({ comment: "Commit after processing, in your own code. This is what makes it at-least-once." });
  }
  put(lines, "auto.offset.reset", spec.offsetReset);
  put(lines, "isolation.level", spec.isolation);

  lines.push({ blank: true });
  lines.push({ comment: "Poll loop. max.poll.records x per-record time must fit in max.poll.interval.ms." });
  put(lines, "max.poll.records", spec.maxPollRecords);
  put(lines, "max.poll.interval.ms", spec.maxPollIntervalMs);
  put(lines, "session.timeout.ms", spec.sessionTimeoutMs);
  // A third of the session timeout, which is the documented relationship. Left
  // implicit and it drifts out of proportion whenever the timeout is changed.
  put(lines, "heartbeat.interval.ms", Math.max(1000, Math.floor(spec.sessionTimeoutMs / 3)));
  put(lines, "partition.assignment.strategy", ASSIGNOR_CLASS[spec.partitionAssignor] ?? ASSIGNOR_CLASS.cooperative);

  if (spec.staticMembership) {
    lines.push({ blank: true });
    lines.push({ comment: "Static membership: a restart within session.timeout.ms does not rebalance." });
    put(lines, "group.instance.id", spec.groupInstanceId);
  }

  lines.push({ blank: true });
  lines.push(...securityLines(spec.security));
  return renderProperties(lines);
}

export function consumerNotes(spec: ConsumerSpec): string[] {
  const notes: string[] = [];
  if (spec.commitMode === "auto") {
    notes.push(
      "Automatic commits give at-most-once, not at-least-once. The commit happens on a timer whether processing finished or not, so a crash between the commit and the end of processing loses those records permanently. It is the default and it is almost never what people mean.",
    );
  } else {
    notes.push(
      "Manual commits give at-least-once, which means a record can be processed twice after a crash. The processing has to be idempotent, or the duplicate has to be harmless. There is no configuration that makes this exactly-once on its own: that needs transactions on both sides.",
    );
  }
  notes.push(
    `heartbeat.interval.ms is emitted as ${Math.max(1000, Math.floor(spec.sessionTimeoutMs / 3))}, a third of session.timeout.ms, which is the documented relationship. Changing the session timeout without it leaves the two out of proportion, and a heartbeat interval too close to the timeout makes a single slow network round trip look like a dead consumer.`,
  );
  notes.push(
    "max.poll.records times your per-record processing time is the budget against max.poll.interval.ms. Exceeding it makes the broker treat the consumer as dead and rebalance, which presents as a consumer that restarts for no reason. Reducing max.poll.records is usually the fix rather than raising the interval.",
  );
  if (spec.partitionAssignor === "cooperative") {
    notes.push(
      "partition.assignment.strategy lists CooperativeStickyAssignor first and RangeAssignor behind it, which is deliberate and is step one of two. A group already running RangeAssignor cannot switch in a single rolling restart: mid-restart the old and new members share no common protocol and the group does not form. Deploy this as it stands, wait for every member to be running it, then deploy again with RangeAssignor removed. On a brand new group you can drop the fallback immediately.",
    );
  }
  if (spec.staticMembership) {
    notes.push(
      "group.instance.id must be unique and stable per instance. A StatefulSet ordinal gives that; a Deployment does not, and two pods sharing one is fenced rather than balanced. It also means a genuinely dead consumer is not detected until session.timeout.ms expires, so keep that timeout sane.",
    );
  }
  if (spec.offsetReset === "earliest") {
    notes.push(
      "auto.offset.reset=earliest only applies when there is no committed offset, which makes it the safe choice and also means the first start reads everything still inside retention. On a large topic that arrives as fast as the consumer can fetch, which looks like a flood rather than a first run.",
    );
  }
  if (spec.isolation === "read_uncommitted") {
    notes.push(
      "read_uncommitted delivers records from aborted transactions. If any producer on these topics uses transactions, this consumer sees writes that were rolled back, and there is nothing in the record to indicate it.",
    );
  }
  return [...notes, ...securityNotes(spec.security)];
}

// --- topic config ---------------------------------------------------------

export interface TopicSpec {
  name: string;
  partitions: number;
  replicationFactor: number;
  minInsyncReplicas: number;
  cleanupPolicy: "delete" | "compact" | "compact,delete";
  retentionValue: number;
  retentionUnit: "hours" | "days" | "weeks";
  retentionBytesPerPartition: number;
  segmentBytes: number;
  compression: string;
  maxMessageBytes: number;
  uncleanLeaderElection: boolean;
  emitAsCommand: boolean;
}

export const TOPIC_SECTIONS: SpecSection[] = [
  {
    legend: "Topic",
    fields: [
      { name: "name", label: "Topic name", type: "text", value: "orders", hint: "Up to 249 characters of a-z, A-Z, 0-9, dot, underscore and hyphen. A dot and an underscore collide in metric names, so do not use both." },
      { name: "partitions", label: "Partitions", type: "number", value: 12, min: 1, step: 1, hint: "Cannot be reduced later, and increasing it rehashes keys. The partition count calculator on this site sizes it." },
      { name: "replicationFactor", label: "replication.factor", type: "number", value: 3, min: 1, max: 10, step: 1 },
      {
        name: "minInsyncReplicas",
        label: "min.insync.replicas",
        type: "number",
        value: 2,
        min: 1,
        max: 10,
        step: 1,
        hint: "How many replicas must acknowledge an acks=all write. Set it below the replication factor or the topic stops accepting writes the moment one broker restarts.",
      },
    ],
  },
  {
    legend: "Retention",
    fields: [
      {
        name: "cleanupPolicy",
        label: "cleanup.policy",
        type: "select",
        value: "delete",
        options: [
          { value: "delete", label: "delete, drop old records" },
          { value: "compact", label: "compact, keep the latest per key" },
          { value: "compact,delete", label: "compact and delete, both" },
        ],
        hint: "Compaction keeps the newest record per key forever, so the size depends on the number of distinct keys rather than on time.",
      },
      { name: "retentionValue", label: "Retain for", type: "number", value: 7, min: 0, step: 1 },
      { name: "retentionUnit", label: "Unit", type: "select", value: "days", options: ["hours", "days", "weeks"] },
      {
        name: "retentionBytesPerPartition",
        label: "retention.bytes, per partition",
        type: "number",
        value: 0,
        min: 0,
        step: 1048576,
        hint: "PER PARTITION, not per topic. Zero leaves it unset, so only time governs retention. The disk and retention calculator on this site produces this number.",
      },
      { name: "segmentBytes", label: "segment.bytes", type: "number", value: 1073741824, min: 1048576, step: 1048576, hint: "Retention only deletes closed segments, so each partition holds up to this much more than its budget." },
    ],
  },
  {
    legend: "Records",
    fields: [
      { name: "compression", label: "compression.type", type: "select", value: "producer", options: ["producer", "zstd", "lz4", "snappy", "gzip", "uncompressed"], hint: "producer keeps whatever the producer sent, which avoids the broker decompressing and recompressing every batch." },
      {
        name: "maxMessageBytes",
        label: "max.message.bytes",
        type: "number",
        value: 1048588,
        min: 1024,
        step: 1024,
        hint: "Raising it here is not enough on its own: the producer's max.request.size and the consumer's max.partition.fetch.bytes both have to agree or the record is rejected at one end.",
      },
      { name: "uncleanLeaderElection", label: "Allow unclean leader election (loses data to stay available)", type: "checkbox", checked: false },
      { name: "emitAsCommand", label: "Emit as a kafka-topics.sh command instead of a properties file", type: "checkbox", checked: true },
    ],
  },
];

export const readTopicSpec = (data: FormData): TopicSpec => ({
  name: readText(data, "name", "my-topic"),
  partitions: readNumber(data, "partitions", 12),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  minInsyncReplicas: readNumber(data, "minInsyncReplicas", 2),
  cleanupPolicy: readText(data, "cleanupPolicy", "delete") as TopicSpec["cleanupPolicy"],
  retentionValue: readNumber(data, "retentionValue", 7),
  retentionUnit: readText(data, "retentionUnit", "days") as TopicSpec["retentionUnit"],
  retentionBytesPerPartition: readNumber(data, "retentionBytesPerPartition", 0),
  segmentBytes: readNumber(data, "segmentBytes", 1073741824),
  compression: readText(data, "compression", "producer"),
  maxMessageBytes: readNumber(data, "maxMessageBytes", 1048588),
  uncleanLeaderElection: readBool(data, "uncleanLeaderElection"),
  emitAsCommand: readBool(data, "emitAsCommand"),
});

const UNIT_MS: Record<string, number> = { hours: 3600000, days: 86400000, weeks: 604800000 };

/** The topic settings as key/value pairs, which both output shapes render. */
export function topicSettings(spec: TopicSpec): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  pairs.push(["cleanup.policy", spec.cleanupPolicy]);
  pairs.push(["min.insync.replicas", String(spec.minInsyncReplicas)]);
  // Compaction has no time bound, so retention.ms on a compact-only topic is
  // meaningless and emitting it implies otherwise.
  if (spec.cleanupPolicy !== "compact") {
    pairs.push(["retention.ms", String(spec.retentionValue * (UNIT_MS[spec.retentionUnit] ?? UNIT_MS.days))]);
    if (spec.retentionBytesPerPartition > 0) {
      pairs.push(["retention.bytes", String(spec.retentionBytesPerPartition)]);
    }
  }
  pairs.push(["segment.bytes", String(spec.segmentBytes)]);
  pairs.push(["compression.type", spec.compression]);
  pairs.push(["max.message.bytes", String(spec.maxMessageBytes)]);
  pairs.push(["unclean.leader.election.enable", spec.uncleanLeaderElection ? "true" : "false"]);
  return pairs;
}

export function generateTopicConfig(spec: TopicSpec): string {
  const settings = topicSettings(spec);
  const name = sanitiseValue(spec.name);

  if (spec.emitAsCommand) {
    const lines: string[] = [];
    lines.push("# Create the topic with its config in one command.");
    lines.push("# Every --config here is a topic-level override of a broker default.");
    lines.push("");
    lines.push("kafka-topics.sh --bootstrap-server <broker>:9092 \\");
    lines.push(`  --create --topic ${name} \\`);
    lines.push(`  --partitions ${spec.partitions} \\`);
    lines.push(`  --replication-factor ${spec.replicationFactor} \\`);
    settings.forEach(([k, v], i) => {
      const last = i === settings.length - 1;
      lines.push(`  --config ${k}=${v}${last ? "" : " \\"}`);
    });
    lines.push("");
    lines.push("# To change these on an existing topic, which cannot change the");
    lines.push("# partition count or the replication factor:");
    lines.push("");
    lines.push("kafka-configs.sh --bootstrap-server <broker>:9092 \\");
    lines.push(`  --entity-type topics --entity-name ${name} --alter \\`);
    lines.push(`  --add-config ${settings.map(([k, v]) => `${k}=${v}`).join(",")}`);
    return lines.join("\n");
  }

  const lines: Line[] = [];
  lines.push({ comment: `Topic config for ${name}` });
  lines.push({ comment: `${spec.partitions} partitions, replication.factor=${spec.replicationFactor}` });
  lines.push({ comment: "Partitions and replication factor are not topic configs: they are" });
  lines.push({ comment: "arguments to topic creation, so they are in the comment rather than below." });
  lines.push({ blank: true });
  for (const [k, v] of settings) put(lines, k, v);
  return renderProperties(lines);
}

export function topicNotes(spec: TopicSpec): string[] {
  const notes: string[] = [];

  // The availability trap, and the reason this generator exists.
  if (spec.minInsyncReplicas >= spec.replicationFactor) {
    notes.push(
      `min.insync.replicas=${spec.minInsyncReplicas} with replication.factor=${spec.replicationFactor} leaves no slack at all: every replica must be in sync for an acks=all write to succeed, so the topic stops accepting writes the moment one broker restarts, including for a routine rolling upgrade. Set min.insync.replicas below the replication factor. The usual pairing is 3 and 2.`,
    );
  } else {
    notes.push(
      `replication.factor=${spec.replicationFactor} with min.insync.replicas=${spec.minInsyncReplicas} tolerates ${spec.replicationFactor - spec.minInsyncReplicas} broker${spec.replicationFactor - spec.minInsyncReplicas === 1 ? "" : "s"} being unavailable while acks=all writes still succeed. That is the number that matters during a rolling restart.`,
    );
  }
  if (spec.replicationFactor > 1 && spec.minInsyncReplicas === 1) {
    notes.push(
      "min.insync.replicas=1 means acks=all waits for the leader only, so acks=all provides no more durability than acks=1 on this topic. The setting that makes acks=all meaningful is this one, and it is a topic config rather than a producer config.",
    );
  }
  if (spec.uncleanLeaderElection) {
    notes.push(
      "unclean.leader.election.enable=true lets a replica that is behind become leader when no in-sync replica is available. That keeps the partition writable and discards every record the new leader had not received. It is a deliberate choice of availability over correctness and it is off by default for that reason.",
    );
  }
  if (spec.cleanupPolicy.includes("compact")) {
    notes.push(
      "Compaction keeps the most recent record per key and needs a key on every record: a null key on a compacted topic is rejected. Its size depends on the number of distinct keys rather than on time, so the disk calculator's time-based figures do not apply. A delete is a tombstone, a record with a null value, and it survives for delete.retention.ms so consumers get a chance to see it.",
    );
  }
  if (spec.cleanupPolicy === "compact") {
    notes.push(
      "retention.ms is deliberately not emitted for a compact-only topic. Compaction has no time bound, so including it implies a limit that does not exist.",
    );
  }
  if (spec.maxMessageBytes > 1048588) {
    notes.push(
      `max.message.bytes=${spec.maxMessageBytes} is above the default, and raising it here is one of three changes. The producer's max.request.size must be at least as large or it rejects the record locally, and the consumer's max.partition.fetch.bytes must be too or it cannot fetch what was written. Changing one of the three produces a failure that points at the wrong component.`,
    );
  }
  if (spec.compression !== "producer") {
    notes.push(
      `compression.type=${spec.compression} makes the broker recompress every batch that arrives in a different codec, which costs CPU on the broker and loses the zero-copy path to consumers. compression.type=producer keeps whatever the producer sent and is why it is the default.`,
    );
  }
  notes.push(
    "retention.bytes is per partition. The topic holds it multiplied by the partition count, and the cluster holds that multiplied by the replication factor. Setting the topic-wide figure here is the most expensive misreading in Kafka configuration.",
  );
  return notes;
}

// --- client.properties, security only ------------------------------------

export interface ClientSpec {
  bootstrap: string;
  clientId: string;
  security: SecuritySpec;
}

export const CLIENT_SECTIONS: SpecSection[] = [
  {
    legend: "Connection",
    hint: "This file is the one every command line tool takes with --command-config or --consumer.config, and it holds connection and security only.",
    fields: [
      { name: "bootstrap", label: "bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true },
      { name: "clientId", label: "client.id", type: "text", value: "admin-cli", hint: "Optional here, and worth setting: it is what quota assignment and broker request logs key on." },
    ],
  },
  SECURITY_SECTION,
];

export const readClientSpec = (data: FormData): ClientSpec => ({
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  clientId: readText(data, "clientId", ""),
  security: readSecuritySpec(data),
});

export function generateClientConfig(spec: ClientSpec): string {
  const lines: Line[] = [];
  lines.push({ comment: "Kafka client.properties" });
  lines.push({ comment: "Pass with --command-config to kafka-topics.sh, kafka-acls.sh," });
  lines.push({ comment: "kafka-configs.sh and kafka-consumer-groups.sh." });
  lines.push({ blank: true });
  put(lines, "bootstrap.servers", spec.bootstrap);
  put(lines, "client.id", spec.clientId);
  lines.push({ blank: true });
  lines.push(...securityLines(spec.security));
  return renderProperties(lines);
}

export function clientNotes(spec: ClientSpec): string[] {
  return [
    "The flag differs by tool and it is not consistent. kafka-topics.sh, kafka-acls.sh and kafka-configs.sh take --command-config. kafka-console-consumer.sh takes --consumer.config and kafka-console-producer.sh takes --producer.config. Passing the wrong one is silently ignored by some versions, and the tool then tries to connect with no security at all.",
    "This file carries connection and security only. It has no serializers, no group.id and no durability settings, because a command line tool supplies its own. Adding them here is harmless and misleading.",
    ...securityNotes(spec.security),
  ];
}

// --- ACLs -----------------------------------------------------------------
//
// A different output shape: `kafka-acls.sh` invocations rather than a properties
// file. The value of the page is not the flag syntax, it is knowing which
// operations an activity actually needs, because the list is longer than people
// expect and the errors do not name the missing one.
//
//   - **A producer needs DESCRIBE as well as WRITE.** It fetches metadata before
//     it can send, and WRITE alone fails at metadata with an authorization error
//     that names the topic rather than the operation.
//   - **A consumer needs READ on the topic and READ on the group.** The group is
//     a separate resource type and missing it is the most common ACL mistake,
//     because the failure looks like a topic permission problem.
//   - **A transactional producer needs WRITE and DESCRIBE on TransactionalId**,
//     a third resource type that does not appear in any topic-shaped mental model.
//   - **Idempotence needs cluster IDEMPOTENT_WRITE before Kafka 3.0**, and from
//     3.0 the broker grants it implicitly to anyone with topic WRITE. Emitting it
//     unconditionally is wrong on new clusters and omitting it is wrong on old
//     ones, so this asks which.

export type AclActivity = "produce" | "consume" | "produce-transactional" | "streams" | "admin";

export interface AclSpec {
  activity: AclActivity;
  principal: string;
  topic: string;
  prefixed: boolean;
  groupId: string;
  transactionalId: string;
  applicationId: string;
  host: string;
  legacyIdempotent: boolean;
}

export const ACL_SECTIONS: SpecSection[] = [
  {
    legend: "What is it allowed to do",
    fields: [
      {
        name: "activity",
        label: "Activity",
        type: "select",
        value: "produce",
        options: [
          { value: "produce", label: "Produce to a topic" },
          { value: "consume", label: "Consume from a topic" },
          { value: "produce-transactional", label: "Produce transactionally" },
          { value: "streams", label: "Run a Kafka Streams application" },
          { value: "admin", label: "Administer topics" },
        ],
        hint: "Each of these needs more than the one operation it sounds like. The commands show which.",
      },
      {
        name: "principal",
        label: "Principal",
        type: "text",
        value: "User:orders-service",
        wide: true,
        hint: "User:name for SASL. With mTLS it is the certificate's full distinguished name, such as User:CN=orders,OU=apps,O=example, and ssl.principal.mapping.rules on the broker decides how it is shortened.",
      },
      {
        name: "host",
        label: "Host",
        type: "text",
        value: "*",
        hint: "Restricting by host looks like defence and rarely is: a request arriving over a load balancer or a VPC endpoint does not carry the address you expect.",
      },
    ],
  },
  {
    legend: "Resources",
    fields: [
      { name: "topic", label: "Topic", type: "text", value: "orders", wide: true },
      {
        name: "prefixed",
        label: "Match every topic with that prefix rather than the exact name",
        type: "checkbox",
        checked: false,
        hint: "A prefixed ACL covers topics that do not exist yet, which is convenient and is also how a service quietly gains access to a topic nobody meant to grant.",
      },
      { name: "groupId", label: "group.id", type: "text", value: "orders-processor", hint: "Consumers only. A separate resource type from the topic, and forgetting it is the most common ACL mistake." },
      { name: "transactionalId", label: "transactional.id", type: "text", value: "orders-tx", hint: "Transactional producers only. A third resource type." },
      { name: "applicationId", label: "application.id", type: "text", value: "orders-streams", hint: "Streams only. It is the group id and the prefix of every internal topic, so it needs both." },
      {
        name: "legacyIdempotent",
        label: "Cluster is older than Kafka 3.0, so idempotence needs an explicit cluster ACL",
        type: "checkbox",
        checked: false,
        hint: "From 3.0 the broker grants IDEMPOTENT_WRITE implicitly to anyone with topic WRITE, so emitting it is unnecessary noise on a current cluster.",
      },
    ],
  },
];

export const readAclSpec = (data: FormData): AclSpec => ({
  activity: readText(data, "activity", "produce") as AclActivity,
  principal: readText(data, "principal", "User:app"),
  topic: readText(data, "topic", "my-topic"),
  prefixed: readBool(data, "prefixed"),
  groupId: readText(data, "groupId", "my-group"),
  transactionalId: readText(data, "transactionalId", "my-tx"),
  applicationId: readText(data, "applicationId", "my-app"),
  host: readText(data, "host", "*"),
  legacyIdempotent: readBool(data, "legacyIdempotent"),
});

export interface AclGrant {
  resourceType: "topic" | "group" | "transactional-id" | "cluster";
  name: string;
  operations: string[];
  prefixed: boolean;
  /** Why this grant is needed, which is the part people cannot guess. */
  reason: string;
}

/** The grants an activity needs, which is the whole content of the tool. */
export function aclGrants(spec: AclSpec): AclGrant[] {
  const grants: AclGrant[] = [];
  const topic = sanitiseValue(spec.topic);

  if (spec.activity === "produce" || spec.activity === "produce-transactional") {
    grants.push({
      resourceType: "topic",
      name: topic,
      operations: ["WRITE", "DESCRIBE"],
      prefixed: spec.prefixed,
      reason:
        "DESCRIBE as well as WRITE, because the producer fetches metadata before it can send. With WRITE alone it fails at metadata and the error names the topic rather than the missing operation.",
    });
  }

  if (spec.activity === "consume") {
    grants.push({
      resourceType: "topic",
      name: topic,
      operations: ["READ", "DESCRIBE"],
      prefixed: spec.prefixed,
      reason: "READ to fetch records and DESCRIBE to read metadata and offsets.",
    });
    grants.push({
      resourceType: "group",
      name: sanitiseValue(spec.groupId),
      operations: ["READ"],
      prefixed: false,
      reason:
        "The consumer group is a separate resource type. Missing this is the most common ACL mistake, and the failure reads as a topic permission problem because that is what the message mentions.",
    });
  }

  if (spec.activity === "produce-transactional") {
    grants.push({
      resourceType: "transactional-id",
      name: sanitiseValue(spec.transactionalId),
      operations: ["WRITE", "DESCRIBE"],
      prefixed: false,
      reason:
        "A third resource type that no topic-shaped mental model includes. Without it initTransactions blocks and then fails.",
    });
  }

  if (spec.activity === "streams") {
    grants.push({
      resourceType: "topic",
      name: topic,
      operations: ["READ", "DESCRIBE"],
      prefixed: spec.prefixed,
      reason:
        "The input topics the topology reads. READ and DESCRIBE only: Streams does not write back to its inputs, so a WRITE grant here would be wider than the application needs.",
    });
    grants.push({
      resourceType: "topic",
      name: sanitiseValue(spec.applicationId),
      operations: ["ALL"],
      prefixed: true,
      reason:
        "Streams creates its own changelog and repartition topics named after application.id, so it needs CREATE, WRITE, READ and DELETE on that prefix. A prefixed ALL is the practical grant, and it is why an application.id should be specific rather than generic.",
    });
    grants.push({
      resourceType: "group",
      name: sanitiseValue(spec.applicationId),
      operations: ["READ"],
      prefixed: false,
      reason: "application.id is also the consumer group id.",
    });
    grants.push({
      resourceType: "cluster",
      name: "kafka-cluster",
      operations: ["DESCRIBE"],
      prefixed: false,
      reason: "Streams describes the cluster at startup to discover the topology's partitions.",
    });
  }

  if (spec.activity === "admin") {
    grants.push({
      resourceType: "topic",
      name: topic,
      operations: ["CREATE", "DELETE", "ALTER", "DESCRIBE", "DESCRIBE_CONFIGS", "ALTER_CONFIGS"],
      prefixed: spec.prefixed,
      reason:
        "DESCRIBE_CONFIGS and ALTER_CONFIGS are separate from DESCRIBE and ALTER. Reading a topic config and changing a topic are different operations, and kafka-configs.sh needs the CONFIGS pair specifically.",
    });
    grants.push({
      resourceType: "cluster",
      name: "kafka-cluster",
      operations: ["CREATE", "DESCRIBE"],
      prefixed: false,
      reason:
        "Cluster CREATE is what allows creating a topic that does not exist yet. Topic CREATE only covers a name that already matches an existing pattern.",
    });
  }

  if (spec.legacyIdempotent && (spec.activity === "produce" || spec.activity === "produce-transactional")) {
    grants.push({
      resourceType: "cluster",
      name: "kafka-cluster",
      operations: ["IDEMPOTENT_WRITE"],
      prefixed: false,
      reason:
        "Before Kafka 3.0 an idempotent producer needed this explicitly. From 3.0 the broker grants it implicitly to any principal with topic WRITE, so on a current cluster it is unnecessary.",
    });
  }

  return grants;
}

const PATTERN_FLAG = (prefixed: boolean) => (prefixed ? " --resource-pattern-type prefixed" : "");

export function generateAclCommands(spec: AclSpec): string {
  const grants = aclGrants(spec);
  const lines: string[] = [];
  const principal = sanitiseValue(spec.principal);
  const host = sanitiseValue(spec.host) || "*";

  lines.push(`# ACLs for ${principal}`);
  lines.push(`# Activity: ${spec.activity}`);
  lines.push("#");
  lines.push("# Needs a client.properties with admin credentials, which the");
  lines.push("# client.properties generator on this site produces.");
  lines.push("");

  for (const grant of grants) {
    for (const line of grant.reason.match(/.{1,72}(\s|$)/g) ?? []) {
      lines.push(`# ${line.trim()}`);
    }
    const target =
      grant.resourceType === "cluster"
        ? "--cluster"
        : `--${grant.resourceType} ${grant.name}${PATTERN_FLAG(grant.prefixed)}`;
    lines.push("kafka-acls.sh --bootstrap-server <broker>:9093 \\");
    lines.push("  --command-config client.properties \\");
    lines.push(`  --add --allow-principal ${principal} --allow-host ${host} \\`);
    lines.push(`  --operation ${grant.operations.join(" --operation ")} \\`);
    lines.push(`  ${target}`);
    lines.push("");
  }

  lines.push("# Verify what was actually granted, which is worth doing every time:");
  lines.push("kafka-acls.sh --bootstrap-server <broker>:9093 \\");
  lines.push("  --command-config client.properties \\");
  lines.push(`  --list --principal ${principal}`);

  return lines.join("\n");
}

export function aclNotes(spec: AclSpec): string[] {
  const notes: string[] = [];
  const grants = aclGrants(spec);
  const types = [...new Set(grants.map((g) => g.resourceType))];

  notes.push(
    `This activity needs ${grants.length} grant${grants.length === 1 ? "" : "s"} across ${types.length} resource type${types.length === 1 ? "" : "s"}: ${types.join(", ")}. The count is the point: almost every ACL problem is a missing grant on a resource type nobody thought of, because the authorization error names the resource it tried and not the one it lacked.`,
  );

  if (spec.activity === "consume") {
    notes.push(
      "The group grant is the one that gets forgotten. A consumer with topic READ and no group READ fails on joining the group, and the message mentions the group id in a way that reads like a configuration typo rather than a permission.",
    );
  }
  if (spec.activity === "produce" || spec.activity === "produce-transactional") {
    notes.push(
      "DESCRIBE on the topic is not optional for a producer. It fetches metadata before its first send, so WRITE alone produces an authorization failure at startup that names the topic and looks like the topic does not exist.",
    );
  }
  if (spec.activity === "streams") {
    notes.push(
      "A Streams application needs a prefixed grant on its own application.id, because it creates changelog and repartition topics named after it at runtime. That makes application.id a security boundary as well as an identity, so a generic one like `app` grants access to a prefix somebody else may already be using.",
    );
  }
  if (spec.prefixed) {
    notes.push(
      "A prefixed ACL covers topics that do not exist yet. That is the convenience and the risk: a service gains access to every future topic under the prefix, including ones created by a different team who had no reason to know the ACL existed.",
    );
  }
  if (spec.legacyIdempotent) {
    notes.push(
      "The cluster IDEMPOTENT_WRITE grant is only needed before Kafka 3.0. From 3.0 the broker grants it implicitly to any principal that has topic WRITE, so leaving it in place on a current cluster is a permission granted for no reason.",
    );
  }
  if (spec.host !== "*") {
    notes.push(
      `--allow-host ${spec.host} restricts by source address, which is weaker than it looks. A request arriving through a load balancer, a proxy or a VPC endpoint presents that hop's address, so this either blocks legitimate traffic or matches something you did not intend. Authentication is the boundary; the host is not.`,
    );
  }
  notes.push(
    "Nothing here uses --deny-principal. A deny wins over any allow, which makes it powerful and makes an accidental one very hard to diagnose: the principal has an allow ACL that visibly exists and does not work. Grant narrowly instead.",
  );
  notes.push(
    "These commands need admin credentials of their own, passed with --command-config. The client.properties generator on this site produces that file, and the same rule applies: no password in it, only a reference to a mounted secret.",
  );
  return notes;
}

// --- self-checking --------------------------------------------------------
//
// The generators run their own output through the linters already on this site.
// This is the repo's "generators check themselves" rule, and it does real work
// here: choose the fastest durability option and the producer linter reports the
// silent-loss finding on our own page.

export interface SelfCheck {
  ok: boolean;
  findings: number;
  /** Findings that actually matter, which is what the strip should react to. A
   *  raw count is a bad signal: the linters emit informational findings on a
   *  perfectly good config, so the total barely moves between a healthy choice
   *  and a harmful one. Counting only critical and high is what distinguishes
   *  them, and it is what an assertion about severity can be written against. */
  serious: number;
  worst: "critical" | "high" | "medium" | "low" | "info" | "none";
  ids: string[];
}

const ORDER = ["critical", "high", "medium", "low", "info"] as const;

function summarise(result: AnalysisResult): SelfCheck {
  const severities = result.findings.map((f) => f.severity);
  const worst = ORDER.find((s) => severities.includes(s)) ?? "none";
  return {
    ok: result.verdict.ok,
    findings: result.findings.length,
    serious: severities.filter((s) => s === "critical" || s === "high").length,
    worst,
    ids: result.findings.map((f) => f.id),
  };
}

export const checkProducerOutput = (output: string): SelfCheck =>
  summarise(analyzeKafkaProducerConfig(output));

export const checkConsumerOutput = (output: string): SelfCheck =>
  summarise(analyzeKafkaConsumerConfig(output));

/**
 * The topic generator checks itself through `kafka-replication.ts`, which is the
 * analyzer that reads replication.factor, min.insync.replicas and acks together.
 *
 * It needs a properties document rather than a shell command, so the settings are
 * rendered in that shape for the check regardless of which output the form is
 * showing. Checking the command form would mean the self check silently stopped
 * working the moment somebody ticked the box.
 */
export function checkTopicOutput(spec: TopicSpec): SelfCheck {
  const asProperties = [
    `replication.factor=${spec.replicationFactor}`,
    // `acks=all` is added deliberately, and it is not padding to silence a
    // finding. `min.insync.replicas` has no effect at all except on an acks=all
    // write, so the question the analyzer answers is "given a producer using
    // acks=all, is this replication factor and minimum ISR pairing sound". Without
    // it the analyzer correctly reports that acks is absent and cannot judge the
    // pairing, which is a true statement about a topic config and a useless one
    // for a self check.
    "acks=all",
    ...topicSettings(spec).map(([k, v]) => `${k}=${v}`),
  ].join("\n");
  return summarise(analyzeKafkaReplication(asProperties));
}
