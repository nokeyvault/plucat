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
import { analyzeKafkaJaas } from "./kafka-jaas";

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
  lines.push({ comment: "Generated by cloudopstoolkit.com. No credential is present: see the notes." });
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
  lines.push({ comment: "Generated by cloudopstoolkit.com. No credential is present: see the notes." });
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

// --- broker and KRaft -----------------------------------------------------
//
// 4.0 is KRaft only, so this generates a KRaft `server.properties` and nothing
// else. The traps are almost all in the listener wiring, plus one that breaks
// every single-broker cluster ever started:
//
//   - **`offsets.topic.replication.factor` defaults to 3.** On a one-broker
//     cluster the internal offsets topic cannot be created, so the first consumer
//     to connect fails, and the error is about the internal topic rather than
//     about the broker count. Same for the two transaction state settings.
//   - **`controller.quorum.voters` is `id@host:port`**, not `host:port`. Getting
//     the node id wrong or omitting it produces a quorum that never forms and a
//     broker that logs about the controller endlessly without saying why.
//   - **`inter.broker.listener.name` must not name a controller listener.** The
//     controller listener carries the Raft protocol, not client or replica
//     traffic, and pointing broker traffic at it fails validation on startup.
//   - **`advertised.listeners` is what clients are told to connect to**, so
//     binding on 0.0.0.0 and advertising it means every client tries to connect
//     to 0.0.0.0. It has to be an address the client can reach.

export interface BrokerSpec {
  role: "combined" | "broker" | "controller";
  nodeId: number;
  clusterSize: number;
  controllerQuorum: string;
  advertisedHost: string;
  logDirs: string;
  numPartitions: number;
  defaultReplicationFactor: number;
  minInsyncReplicas: number;
  autoCreateTopics: boolean;
  security: SecuritySpec;
}

export const BROKER_SECTIONS: SpecSection[] = [
  {
    legend: "Node identity and role",
    hint: "Kafka 4.0 removed ZooKeeper, so this generates a KRaft configuration. 3.9 is the last release that can run either mode.",
    fields: [
      {
        name: "role",
        label: "process.roles",
        type: "select",
        value: "combined",
        options: [
          { value: "combined", label: "broker,controller (combined, for small clusters and development)" },
          { value: "broker", label: "broker only" },
          { value: "controller", label: "controller only" },
        ],
        hint: "Combined mode is simpler and couples controller availability to broker load. Separate roles are the production shape above a handful of brokers.",
      },
      { name: "nodeId", label: "node.id", type: "number", value: 1, min: 0, step: 1, hint: "Unique across the whole cluster, controllers included. It is also the id half of every controller.quorum.voters entry." },
      {
        name: "clusterSize",
        label: "Brokers in the cluster",
        type: "number",
        value: 3,
        min: 1,
        step: 1,
        hint: "Used to size the internal topics. A one-broker cluster cannot create them at the default replication factor of 3, which is why the first consumer fails.",
      },
      {
        name: "controllerQuorum",
        label: "controller.quorum.voters",
        type: "text",
        value: "1@controller-1:9093,2@controller-2:9093,3@controller-3:9093",
        wide: true,
        hint: "id@host:port, comma separated. The id is not optional and a plain host:port list produces a quorum that never forms.",
      },
      { name: "advertisedHost", label: "Hostname clients should connect to", type: "text", value: "broker-1.kafka.svc", wide: true, hint: "This becomes advertised.listeners. It has to be an address the client can resolve and reach, which 0.0.0.0 is not." },
      { name: "logDirs", label: "log.dirs", type: "text", value: "/var/lib/kafka/data", wide: true, hint: "One or more comma-separated directories. Losing one takes its partitions offline rather than the broker." },
    ],
  },
  {
    legend: "Topic defaults",
    fields: [
      { name: "numPartitions", label: "num.partitions", type: "number", value: 3, min: 1, step: 1, hint: "Only used for a topic created without an explicit count, which auto-creation is the main source of." },
      { name: "defaultReplicationFactor", label: "default.replication.factor", type: "number", value: 3, min: 1, step: 1 },
      { name: "minInsyncReplicas", label: "min.insync.replicas", type: "number", value: 2, min: 1, step: 1, hint: "The cluster-wide default. Set it below the replication factor or a single broker restart stops acks=all writes." },
      {
        name: "autoCreateTopics",
        label: "auto.create.topics.enable",
        type: "checkbox",
        checked: false,
        hint: "On by default in Kafka and off here. Auto-creation makes a typo in a topic name create a topic instead of failing, with the broker defaults rather than the ones you wanted.",
      },
    ],
  },
  SECURITY_SECTION,
];

export const readBrokerSpec = (data: FormData): BrokerSpec => ({
  role: readText(data, "role", "combined") as BrokerSpec["role"],
  nodeId: readNumber(data, "nodeId", 1),
  clusterSize: readNumber(data, "clusterSize", 3),
  controllerQuorum: readText(data, "controllerQuorum", "1@controller-1:9093"),
  advertisedHost: readText(data, "advertisedHost", "localhost"),
  logDirs: readText(data, "logDirs", "/var/lib/kafka/data"),
  numPartitions: readNumber(data, "numPartitions", 3),
  defaultReplicationFactor: readNumber(data, "defaultReplicationFactor", 3),
  minInsyncReplicas: readNumber(data, "minInsyncReplicas", 2),
  autoCreateTopics: readBool(data, "autoCreateTopics"),
  security: readSecuritySpec(data),
});

/** Internal topic replication, capped at the broker count. Not doing this is why
 *  a single-broker cluster fails on its first consumer. */
const internalRf = (spec: BrokerSpec) => Math.max(1, Math.min(3, spec.clusterSize));

export function generateBrokerConfig(spec: BrokerSpec): string {
  const lines: Line[] = [];
  const isBroker = spec.role === "broker" || spec.role === "combined";
  const isController = spec.role === "controller" || spec.role === "combined";
  const protocol = PROTOCOL_VALUE[spec.security.mode];
  const rf = internalRf(spec);

  lines.push({ comment: "Kafka KRaft server.properties" });
  lines.push({ comment: "Generated by cloudopstoolkit.com. No credential is present: see the notes." });
  lines.push({ blank: true });
  lines.push({ comment: "Format the storage directory before the first start:" });
  lines.push({ comment: "  KAFKA_CLUSTER_ID=$(kafka-storage.sh random-uuid)" });
  lines.push({ comment: `  kafka-storage.sh format -t $KAFKA_CLUSTER_ID -c server.properties` });
  lines.push({ blank: true });

  put(lines, "process.roles", spec.role === "combined" ? "broker,controller" : spec.role);
  put(lines, "node.id", spec.nodeId);
  lines.push({ comment: "id@host:port for every controller. The id is not optional." });
  put(lines, "controller.quorum.voters", spec.controllerQuorum);
  put(lines, "controller.listener.names", "CONTROLLER");
  lines.push({ blank: true });

  // The listener wiring, which is where a KRaft config usually goes wrong.
  lines.push({ comment: "Listeners. CONTROLLER carries the Raft protocol and nothing else." });
  const listeners: string[] = [];
  if (isBroker) listeners.push(`BROKER://:9092`);
  if (isController) listeners.push(`CONTROLLER://:9093`);
  put(lines, "listeners", listeners.join(","));
  put(
    lines,
    "listener.security.protocol.map",
    [isBroker ? `BROKER:${protocol}` : "", isController ? `CONTROLLER:${protocol}` : ""].filter(Boolean).join(","),
  );
  if (isBroker) {
    lines.push({ comment: "What clients are told to connect to, so it must be reachable from them." });
    put(lines, "advertised.listeners", `BROKER://${spec.advertisedHost}:9092`);
    lines.push({ comment: "Replica traffic. Must not be a controller listener." });
    put(lines, "inter.broker.listener.name", "BROKER");
  } else {
    lines.push({ comment: "A controller-only node advertises nothing: no client connects to it." });
  }
  lines.push({ blank: true });

  put(lines, "log.dirs", spec.logDirs);

  if (isBroker) {
    lines.push({ blank: true });
    lines.push({ comment: "Topic defaults" });
    put(lines, "num.partitions", spec.numPartitions);
    put(lines, "default.replication.factor", Math.min(spec.defaultReplicationFactor, spec.clusterSize));
    put(lines, "min.insync.replicas", spec.minInsyncReplicas);
    put(lines, "auto.create.topics.enable", spec.autoCreateTopics ? "true" : "false");

    lines.push({ blank: true });
    lines.push({ comment: `Internal topics, capped at the ${spec.clusterSize} broker${spec.clusterSize === 1 ? "" : "s"} available.` });
    lines.push({ comment: "The default is 3, which a smaller cluster cannot satisfy: the offsets" });
    lines.push({ comment: "topic then cannot be created and the first consumer to connect fails." });
    put(lines, "offsets.topic.replication.factor", rf);
    put(lines, "transaction.state.log.replication.factor", rf);
    put(lines, "transaction.state.log.min.isr", Math.max(1, Math.min(2, rf)));
  }

  lines.push({ blank: true });
  // A broker's security block is per listener, so the shared block's plain keys
  // are emitted under the listener prefix instead where SASL is in use.
  const security = securityLines(spec.security);
  for (const line of security) {
    if ("key" in line && line.key.startsWith("sasl.jaas.config")) {
      lines.push({ comment: "Broker-side JAAS is per listener and per mechanism." });
      lines.push({
        key: `listener.name.broker.${spec.security.mechanism.toLowerCase()}.sasl.jaas.config`,
        value: line.value,
      });
    } else if ("key" in line && line.key === "sasl.mechanism") {
      put(lines, "sasl.enabled.mechanisms", line.value);
      put(lines, "sasl.mechanism.inter.broker.protocol", line.value);
      put(lines, "sasl.mechanism.controller.protocol", line.value);
    } else if ("key" in line && line.key === "security.protocol") {
      // Already expressed through listener.security.protocol.map above.
      continue;
    } else {
      lines.push(line);
    }
  }

  return renderProperties(lines);
}

export function brokerNotes(spec: BrokerSpec): string[] {
  const notes: string[] = [];
  const rf = internalRf(spec);

  notes.push(
    "Format the storage directory before the first start, with kafka-storage.sh format and a cluster id from kafka-storage.sh random-uuid. Every node in one cluster must be formatted with the same id, and a node formatted with a different one is rejected by the quorum in a way that reads as a network problem.",
  );

  if (spec.clusterSize < 3) {
    notes.push(
      `The internal topics are set to replication factor ${rf} rather than the default of 3, because ${spec.clusterSize} broker${spec.clusterSize === 1 ? "" : "s"} cannot satisfy 3. Leaving the default in place is the most common reason a fresh single-broker cluster works until the first consumer connects and then fails with an error about __consumer_offsets rather than about the broker count.`,
    );
  }
  if (spec.clusterSize === 1) {
    notes.push(
      "A one-broker cluster has no redundancy at all: replication factor 1 everywhere, and any restart is an outage. That is fine for development and it is worth being explicit that nothing here makes it durable.",
    );
  }
  if (spec.minInsyncReplicas >= Math.min(spec.defaultReplicationFactor, spec.clusterSize)) {
    notes.push(
      `min.insync.replicas=${spec.minInsyncReplicas} is not below the effective replication factor, so acks=all writes stop the moment one broker is unavailable, including during a rolling restart. Set it lower, or raise the replication factor.`,
    );
  }
  if (spec.role === "combined") {
    notes.push(
      "Combined mode runs the controller inside the broker process, which couples controller availability to broker load: a broker under GC pressure is a controller under GC pressure. It is the right choice for development and small clusters, and separating the roles is the right one once the cluster matters.",
    );
  }
  if (spec.role === "controller") {
    notes.push(
      "A controller-only node has no advertised.listeners and no inter.broker.listener.name, because no client and no replica connects to it. It also holds no partition data, so log.dirs is metadata only and can be much smaller.",
    );
  }
  notes.push(
    "controller.quorum.voters is id@host:port. The id must match each controller's own node.id, and a plain host:port list produces a quorum that never forms while the log fills with controller messages that do not say why. The voter set is also fixed at format time unless you use the dynamic quorum support in 3.9 and later.",
  );
  notes.push(
    "advertised.listeners is what the broker tells clients to connect to, and it is separate from listeners, which is what it binds. Binding 0.0.0.0 is correct and advertising it is not: every client would then try to connect to 0.0.0.0. Inside Kubernetes this needs to be the pod's own resolvable address, which is why a StatefulSet is the usual shape.",
  );
  notes.push(
    "The CONTROLLER listener carries the Raft protocol only. inter.broker.listener.name must name a different listener, and pointing it at the controller listener fails validation at startup.",
  );
  if (spec.autoCreateTopics) {
    notes.push(
      "auto.create.topics.enable=true means a typo in a topic name creates a topic rather than failing, with num.partitions and default.replication.factor rather than the values that topic should have. It also makes it impossible to tell which topics were intended. Off is the safer default and it is why this generator defaults to off even though Kafka does not.",
    );
  }
  return [...notes, ...securityNotes(spec.security)];
}

// --- quotas ---------------------------------------------------------------

export interface QuotaSpec {
  target: "user" | "client-id" | "user-and-client" | "default-user";
  user: string;
  clientId: string;
  producerMibPerSec: number;
  consumerMibPerSec: number;
  requestPercentage: number;
  brokers: number;
  ioThreads: number;
  networkThreads: number;
}

export const QUOTA_SECTIONS: SpecSection[] = [
  {
    legend: "Who the quota applies to",
    hint: "Quotas resolve by a specific precedence, and a more specific match wins outright rather than combining with a broader one.",
    fields: [
      {
        name: "target",
        label: "Applies to",
        type: "select",
        value: "user",
        options: [
          { value: "user", label: "A user, whatever client-id it uses" },
          { value: "client-id", label: "A client-id, whatever user it authenticates as" },
          { value: "user-and-client", label: "One user with one specific client-id" },
          { value: "default-user", label: "Every user with no quota of their own" },
        ],
      },
      { name: "user", label: "User principal", type: "text", value: "orders-service", hint: "The name only, without the User: prefix that ACLs use." },
      { name: "clientId", label: "client.id", type: "text", value: "orders-producer", hint: "Whatever the client sets as client.id. An empty client.id makes every client share one quota bucket." },
    ],
  },
  {
    legend: "The limits",
    hint: "Byte rates are PER BROKER, not cluster-wide. This is the single most misread thing about Kafka quotas.",
    fields: [
      { name: "producerMibPerSec", label: "Produce limit, MiB/s per broker", type: "number", value: 10, min: 0, step: 1, hint: "Zero leaves it unset. A client talking to 6 brokers can produce six times this in total." },
      { name: "consumerMibPerSec", label: "Consume limit, MiB/s per broker", type: "number", value: 20, min: 0, step: 1 },
      {
        name: "requestPercentage",
        label: "request_percentage",
        type: "number",
        value: 200,
        min: 0,
        max: 10000,
        step: 25,
        hint: "Percent of one broker's total request handler capacity, which is (io.threads + network.threads) x 100. So 200 is two threads' worth, and the ceiling is far above 100.",
      },
      { name: "brokers", label: "Brokers in the cluster", type: "number", value: 6, min: 1, step: 1, hint: "Used only to show the cluster-wide total the per-broker limit adds up to." },
      { name: "ioThreads", label: "num.io.threads on a broker", type: "number", value: 8, min: 1, step: 1 },
      { name: "networkThreads", label: "num.network.threads on a broker", type: "number", value: 3, min: 1, step: 1 },
    ],
  },
];

export const readQuotaSpec = (data: FormData): QuotaSpec => ({
  target: readText(data, "target", "user") as QuotaSpec["target"],
  user: readText(data, "user", "app"),
  clientId: readText(data, "clientId", "app-client"),
  producerMibPerSec: readNumber(data, "producerMibPerSec", 10),
  consumerMibPerSec: readNumber(data, "consumerMibPerSec", 20),
  requestPercentage: readNumber(data, "requestPercentage", 200),
  brokers: readNumber(data, "brokers", 6),
  ioThreads: readNumber(data, "ioThreads", 8),
  networkThreads: readNumber(data, "networkThreads", 3),
});

const MIB = 1024 * 1024;

export function generateQuotaCommands(spec: QuotaSpec): string {
  const lines: string[] = [];
  const user = sanitiseValue(spec.user);
  const clientId = sanitiseValue(spec.clientId);

  const entity =
    spec.target === "user"
      ? `--entity-type users --entity-name ${user}`
      : spec.target === "client-id"
        ? `--entity-type clients --entity-name ${clientId}`
        : spec.target === "user-and-client"
          ? `--entity-type users --entity-name ${user} --entity-type clients --entity-name ${clientId}`
          : `--entity-type users --entity-default`;

  const configs: string[] = [];
  if (spec.producerMibPerSec > 0) configs.push(`producer_byte_rate=${Math.round(spec.producerMibPerSec * MIB)}`);
  if (spec.consumerMibPerSec > 0) configs.push(`consumer_byte_rate=${Math.round(spec.consumerMibPerSec * MIB)}`);
  if (spec.requestPercentage > 0) configs.push(`request_percentage=${spec.requestPercentage}`);

  lines.push("# Kafka quotas");
  lines.push("#");
  lines.push("# Byte rates are PER BROKER. A client talking to every broker in a");
  lines.push(`# ${spec.brokers} broker cluster can move ${spec.brokers} times these numbers in total.`);
  lines.push("#");
  lines.push("# Throttling is applied by delaying the response, not by returning an");
  lines.push("# error, so a throttled client looks slow rather than rejected.");
  lines.push("");

  if (configs.length === 0) {
    lines.push("# Every limit is zero, so there is no quota to set.");
    lines.push("# Zero here means unset rather than a limit of zero.");
    return lines.join("\n");
  }

  lines.push("kafka-configs.sh --bootstrap-server <broker>:9093 \\");
  lines.push("  --command-config client.properties \\");
  lines.push("  --alter \\");
  lines.push(`  --add-config '${configs.join(",")}' \\`);
  lines.push(`  ${entity}`);
  lines.push("");
  lines.push("# Read back what is actually in force, including anything inherited:");
  lines.push("kafka-configs.sh --bootstrap-server <broker>:9093 \\");
  lines.push("  --command-config client.properties \\");
  lines.push(`  --describe ${entity}`);
  lines.push("");
  lines.push("# Remove it again:");
  lines.push("kafka-configs.sh --bootstrap-server <broker>:9093 \\");
  lines.push("  --command-config client.properties \\");
  lines.push("  --alter \\");
  lines.push(`  --delete-config '${configs.map((c) => c.split("=")[0]).join(",")}' \\`);
  lines.push(`  ${entity}`);

  return lines.join("\n");
}

export function quotaNotes(spec: QuotaSpec): string[] {
  const notes: string[] = [];
  const totalProduce = spec.producerMibPerSec * spec.brokers;
  const capacity = (spec.ioThreads + spec.networkThreads) * 100;

  notes.push(
    `Byte rate quotas are per broker. ${spec.producerMibPerSec} MiB/s against ${spec.brokers} brokers is up to ${totalProduce} MiB/s cluster-wide from one client, and that is the number to compare against your capacity planning. This is the most misread thing about Kafka quotas, and the direction of the error is always the same: the limit is looser than intended.`,
  );
  notes.push(
    "Throttling delays the response rather than rejecting the request. A throttled producer sees higher latency and eventually a timeout, and a throttled consumer sees lower throughput, but neither gets an error saying it was throttled. The signal is the broker's throttle-time metrics, which is where to look when a client is mysteriously slow.",
  );
  notes.push(
    `request_percentage is a percentage of one broker's total request handler capacity, which is (num.io.threads + num.network.threads) x 100, so ${capacity} on this configuration. A value of ${spec.requestPercentage} is ${(spec.requestPercentage / 100).toFixed(1)} threads' worth. Treating 100 as the ceiling is the usual mistake and it throttles a client to a single thread.`,
  );

  if (spec.target === "user-and-client") {
    notes.push(
      "A user plus client-id quota is the most specific match and wins outright. Precedence runs from the exact pair, through user alone, through client-id alone, to the defaults, and a more specific match replaces a broader one rather than combining with it. So adding this does not tighten an existing user quota, it replaces it for that client-id.",
    );
  }
  if (spec.target === "default-user") {
    notes.push(
      "A default user quota applies to every principal without one of its own, which makes it the safest thing to set first: a new or unknown client is bounded before anyone notices it exists. Setting per-user quotas without a default leaves the unlisted majority unlimited.",
    );
  }
  if (spec.target === "client-id") {
    notes.push(
      "A client-id quota is set by whoever writes the client, since client.id is a client setting. That makes it useful for shaping a known application and useless as a boundary: a client that wants more capacity can change its own client.id. Quota by user for anything that matters.",
    );
  }
  if (spec.producerMibPerSec === 0 && spec.consumerMibPerSec === 0 && spec.requestPercentage === 0) {
    notes.push(
      "Every limit is zero, which means unset rather than blocked. There is no way to express a quota of zero bytes, and blocking a client is an ACL question rather than a quota one.",
    );
  }
  notes.push(
    "Quotas are stored in the cluster metadata rather than in server.properties, so these commands take effect immediately across every broker and survive restarts. There is nothing to deploy and nothing to restart, which also means there is no file in your repository recording what is in force: the --describe command is the only record.",
  );
  return notes;
}

// --- Kafka Streams --------------------------------------------------------
//
// `application.id` is four things at once, which is the whole difficulty:
// the consumer group id, the prefix of every internal topic, the state directory
// name, and the transactional id prefix under exactly-once. Changing it is a new
// application with no state and no committed offsets.

export interface StreamsSpec {
  applicationId: string;
  bootstrap: string;
  guarantee: "at_least_once" | "exactly_once_v2";
  numStreamThreads: number;
  stateDir: string;
  replicationFactor: number;
  numStandbyReplicas: number;
  deserializationHandler: "fail" | "log" | "logAndContinue";
  security: SecuritySpec;
}

export const STREAMS_SECTIONS: SpecSection[] = [
  {
    legend: "Identity",
    hint: "application.id is the consumer group, the internal topic prefix, the state directory name and the transactional id prefix. Changing it starts a new application with no state.",
    fields: [
      { name: "applicationId", label: "application.id", type: "text", value: "orders-enrichment", wide: true, hint: "Specific rather than generic: it is also a security boundary, because ACLs are granted on its topic prefix." },
      { name: "bootstrap", label: "bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true },
    ],
  },
  {
    legend: "Processing",
    fields: [
      {
        name: "guarantee",
        label: "processing.guarantee",
        type: "select",
        value: "at_least_once",
        options: [
          { value: "at_least_once", label: "at_least_once, the default" },
          { value: "exactly_once_v2", label: "exactly_once_v2" },
        ],
        hint: "exactly_once and exactly_once_beta were removed in 4.0. v2 is the only exactly-once value that still exists.",
      },
      { name: "numStreamThreads", label: "num.stream.threads", type: "number", value: 4, min: 1, step: 1, hint: "Tasks are assigned to threads across all instances, so total parallelism is capped by the partition count of the widest topic, not by this." },
      { name: "numStandbyReplicas", label: "num.standby.replicas", type: "number", value: 1, min: 0, step: 1, hint: "Zero means a failover rebuilds state from the changelog, which on a large store is minutes of unavailability rather than seconds." },
      { name: "stateDir", label: "state.dir", type: "text", value: "/var/lib/kafka-streams", wide: true, hint: "Must survive a restart or every restart rebuilds every store from its changelog. An emptyDir volume defeats the entire point." },
      { name: "replicationFactor", label: "replication.factor for internal topics", type: "number", value: 3, min: -1, step: 1, hint: "-1 uses the broker default, which is the modern behaviour. Older Streams defaulted to 1, which meant a durable application with non-durable state." },
      {
        name: "deserializationHandler",
        label: "On a record that cannot be deserialized",
        type: "select",
        value: "fail",
        options: [
          { value: "fail", label: "Fail the application (default)" },
          { value: "logAndContinue", label: "Log and skip the record" },
        ],
        hint: "Skipping is how a poison record stops blocking the topology, and it is also how records get silently dropped. Neither is safe by default.",
      },
    ],
  },
  SECURITY_SECTION,
];

export const readStreamsSpec = (data: FormData): StreamsSpec => ({
  applicationId: readText(data, "applicationId", "my-streams-app"),
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  guarantee: readText(data, "guarantee", "at_least_once") as StreamsSpec["guarantee"],
  numStreamThreads: readNumber(data, "numStreamThreads", 4),
  stateDir: readText(data, "stateDir", "/var/lib/kafka-streams"),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  numStandbyReplicas: readNumber(data, "numStandbyReplicas", 1),
  deserializationHandler: readText(data, "deserializationHandler", "fail") as StreamsSpec["deserializationHandler"],
  security: readSecuritySpec(data),
});

export function generateStreamsConfig(spec: StreamsSpec): string {
  const lines: Line[] = [];
  lines.push({ comment: "Kafka Streams configuration" });
  lines.push({ comment: "Generated by cloudopstoolkit.com. No credential is present: see the notes." });
  lines.push({ blank: true });
  lines.push({ comment: "application.id is the group id, the internal topic prefix," });
  lines.push({ comment: "the state directory name and the transactional id prefix." });
  put(lines, "application.id", spec.applicationId);
  put(lines, "bootstrap.servers", spec.bootstrap);
  lines.push({ blank: true });
  put(lines, "processing.guarantee", spec.guarantee);
  put(lines, "num.stream.threads", spec.numStreamThreads);
  put(lines, "num.standby.replicas", spec.numStandbyReplicas);
  put(lines, "state.dir", spec.stateDir);
  put(lines, "replication.factor", spec.replicationFactor);
  if (spec.deserializationHandler !== "fail") {
    lines.push({ comment: "Skips a record that cannot be deserialized, rather than failing." });
    put(
      lines,
      "default.deserialization.exception.handler",
      "org.apache.kafka.streams.errors.LogAndContinueExceptionHandler",
    );
  }
  if (spec.guarantee === "exactly_once_v2") {
    lines.push({ blank: true });
    lines.push({ comment: "Under exactly_once_v2 the commit interval defaults to 100 ms rather" });
    lines.push({ comment: "than 30 s, which is a large increase in transaction volume." });
    put(lines, "commit.interval.ms", 100);
    lines.push({ comment: "Streams sets the embedded consumer to read_committed for you." });
  }
  lines.push({ blank: true });
  lines.push(...securityLines(spec.security));
  return renderProperties(lines);
}

export function streamsNotes(spec: StreamsSpec): string[] {
  const notes: string[] = [];
  notes.push(
    `application.id is four things at once: the consumer group id, the prefix of every internal changelog and repartition topic, the state directory name under state.dir, and the transactional id prefix under exactly-once. Changing "${spec.applicationId}" is not a rename, it is a new application with no committed offsets and no state, which reprocesses from auto.offset.reset.`,
  );
  notes.push(
    "Total parallelism is capped by the partition count of the widest topic in the topology, not by num.stream.threads. Threads beyond the task count sit idle exactly as extra consumers in a group do, and the fix is more partitions rather than more threads.",
  );
  if (spec.numStandbyReplicas === 0) {
    notes.push(
      "num.standby.replicas=0 means a failover rebuilds every state store on the new instance by replaying its changelog from the beginning. On a large store that is minutes of the partition being unprocessed, during a failure, which is when it matters most. One standby is the usual minimum.",
    );
  }
  notes.push(
    `state.dir must survive a restart. An emptyDir volume or a container filesystem means every restart replays every changelog, which turns a rolling deploy into a full state rebuild and looks like the application hanging. It has to be a PersistentVolume, and that is why a Streams application is a StatefulSet rather than a Deployment.`,
  );
  if (spec.replicationFactor === 1) {
    notes.push(
      "replication.factor=1 for internal topics means the changelog that backs your state has one copy. Losing that broker loses the state permanently, which makes the whole standby and rebuild mechanism pointless. Use -1 to inherit the broker default, or 3.",
    );
  }
  if (spec.guarantee === "exactly_once_v2") {
    notes.push(
      "exactly_once_v2 needs the input topics, the output topics and the state changelogs all on the same cluster, because a transaction cannot span clusters. It also requires replication.factor of at least 3 and min.insync.replicas of at least 2 on the transaction state topic for the guarantee to actually hold under a broker failure.",
    );
    notes.push(
      "commit.interval.ms defaults to 100 ms under exactly-once rather than 30 s, which is a three hundredfold increase in transaction volume and the main cost of the guarantee. Raising it trades latency for broker load, and the end-to-end latency of the topology is bounded by it.",
    );
    notes.push(
      "exactly_once and exactly_once_beta were both removed in Kafka 4.0. If a config still names either, it will not start on 4.0, and exactly_once_v2 is the value to move to.",
    );
  } else {
    notes.push(
      "at_least_once means a record can be processed more than once after a failure, and any aggregation counts it twice. That is fine when the operation is idempotent and it is not fine for a running total, which is the case exactly_once_v2 exists for.",
    );
  }
  if (spec.deserializationHandler !== "fail") {
    notes.push(
      "LogAndContinueExceptionHandler skips a record it cannot deserialize. That stops one poison record blocking the partition, and it also means records are dropped with only a log line to show it. If the data matters, route failures to a dead letter topic with a custom handler rather than discarding them.",
    );
  }
  notes.push(
    "Streams needs broad ACLs on its own application.id topic prefix, because it creates changelog and repartition topics at runtime. The ACL generator on this site emits the full set.",
  );
  return [...notes, ...securityNotes(spec.security)];
}

// --- Connect worker -------------------------------------------------------

export interface ConnectSpec {
  groupId: string;
  bootstrap: string;
  converter: "json-schemaless" | "json-schema" | "avro" | "string";
  schemaRegistryUrl: string;
  replicationFactor: number;
  pluginPath: string;
  restPort: number;
  security: SecuritySpec;
}

export const CONNECT_SECTIONS: SpecSection[] = [
  {
    legend: "Worker cluster",
    hint: "Distributed mode. Standalone mode has no internal topics and no rebalancing, and is only for a single-process experiment.",
    fields: [
      { name: "groupId", label: "group.id", type: "text", value: "connect-cluster", hint: "Workers with the same group.id form one Connect cluster. It must NOT collide with any consumer group id." },
      { name: "bootstrap", label: "bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true },
      { name: "pluginPath", label: "plugin.path", type: "text", value: "/opt/connectors", wide: true, hint: "Connectors are loaded from here in isolated classloaders. Putting them on the main classpath instead is the usual cause of dependency conflicts between connectors." },
      { name: "restPort", label: "REST port", type: "number", value: 8083, min: 1, step: 1 },
    ],
  },
  {
    legend: "Converters",
    fields: [
      {
        name: "converter",
        label: "Value converter",
        type: "select",
        value: "json-schemaless",
        options: [
          { value: "json-schemaless", label: "JSON without schemas" },
          { value: "json-schema", label: "JSON with embedded schemas" },
          { value: "avro", label: "Avro with Schema Registry" },
          { value: "string", label: "String" },
        ],
        hint: "The converter is per worker and can be overridden per connector. A mismatch between the producing and consuming side is the most common Connect data problem.",
      },
      { name: "schemaRegistryUrl", label: "schema.registry.url", type: "text", value: "http://schema-registry:8081", wide: true, hint: "Avro only." },
      { name: "replicationFactor", label: "Internal topic replication factor", type: "number", value: 3, min: 1, step: 1, hint: "Connect stores its configs, offsets and status in Kafka topics. Losing them loses every connector definition." },
    ],
  },
  SECURITY_SECTION,
];

export const readConnectSpec = (data: FormData): ConnectSpec => ({
  groupId: readText(data, "groupId", "connect-cluster"),
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  converter: readText(data, "converter", "json-schemaless") as ConnectSpec["converter"],
  schemaRegistryUrl: readText(data, "schemaRegistryUrl", ""),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  pluginPath: readText(data, "pluginPath", "/opt/connectors"),
  restPort: readNumber(data, "restPort", 8083),
  security: readSecuritySpec(data),
});

const CONVERTER_CLASS: Record<string, string> = {
  "json-schemaless": "org.apache.kafka.connect.json.JsonConverter",
  "json-schema": "org.apache.kafka.connect.json.JsonConverter",
  avro: "io.confluent.connect.avro.AvroConverter",
  string: "org.apache.kafka.connect.storage.StringConverter",
};

export function generateConnectConfig(spec: ConnectSpec): string {
  const lines: Line[] = [];
  const converter = CONVERTER_CLASS[spec.converter] ?? CONVERTER_CLASS["json-schemaless"];
  const rf = spec.replicationFactor;

  lines.push({ comment: "Kafka Connect distributed worker" });
  lines.push({ comment: "Generated by cloudopstoolkit.com. No credential is present: see the notes." });
  lines.push({ blank: true });
  lines.push({ comment: "Workers sharing this group.id form one Connect cluster." });
  put(lines, "group.id", spec.groupId);
  put(lines, "bootstrap.servers", spec.bootstrap);
  put(lines, "rest.port", spec.restPort);
  put(lines, "plugin.path", spec.pluginPath);
  lines.push({ blank: true });

  lines.push({ comment: "Converters. Overridable per connector, and a mismatch between" });
  lines.push({ comment: "the writing and reading side is the usual Connect data problem." });
  put(lines, "key.converter", CONVERTER_CLASS.string);
  put(lines, "value.converter", converter);
  if (spec.converter === "json-schemaless") {
    lines.push({ comment: "Schemas off, so the payload is plain JSON with no envelope." });
    put(lines, "value.converter.schemas.enable", "false");
  } else if (spec.converter === "json-schema") {
    lines.push({ comment: "Schemas on, so every record carries a schema and payload envelope." });
    put(lines, "value.converter.schemas.enable", "true");
  } else if (spec.converter === "avro" && spec.schemaRegistryUrl) {
    put(lines, "value.converter.schema.registry.url", spec.schemaRegistryUrl);
  }

  lines.push({ blank: true });
  lines.push({ comment: "Connect keeps its own state in Kafka. Losing these three topics" });
  lines.push({ comment: "loses every connector definition and every source offset." });
  put(lines, "config.storage.topic", `${spec.groupId}-configs`);
  put(lines, "config.storage.replication.factor", rf);
  put(lines, "offset.storage.topic", `${spec.groupId}-offsets`);
  put(lines, "offset.storage.replication.factor", rf);
  put(lines, "offset.storage.partitions", 25);
  put(lines, "status.storage.topic", `${spec.groupId}-status`);
  put(lines, "status.storage.replication.factor", rf);
  put(lines, "status.storage.partitions", 5);

  lines.push({ blank: true });
  lines.push({ comment: "Connect needs the same security on three connection paths:" });
  lines.push({ comment: "its own, the producers it runs, and the consumers it runs." });
  const security = securityLines(spec.security);
  lines.push(...security);
  for (const prefix of ["producer.", "consumer."]) {
    lines.push({ blank: true });
    for (const line of security) {
      if ("key" in line) lines.push({ key: `${prefix}${line.key}`, value: line.value });
    }
  }
  return renderProperties(lines);
}

export function connectNotes(spec: ConnectSpec): string[] {
  const notes: string[] = [];
  notes.push(
    "Connect needs its security configuration three times: once unprefixed for the worker's own connections, once with a producer. prefix for the producers it runs on behalf of sink and source connectors, and once with a consumer. prefix for the consumers. Setting only the unprefixed block gives a worker that starts, joins the group, and then fails on every connector task with an authentication error.",
  );
  notes.push(
    `The three internal topics hold every connector definition, every source connector's position and every task's status. They are named after group.id, so ${spec.groupId}-configs, ${spec.groupId}-offsets and ${spec.groupId}-status. Losing them loses the cluster's entire configuration, and they are compacted rather than time-retained for that reason.`,
  );
  if (spec.replicationFactor < 3) {
    notes.push(
      `Internal topic replication factor ${spec.replicationFactor} means the connector definitions have ${spec.replicationFactor === 1 ? "one copy" : `${spec.replicationFactor} copies`}. This is the configuration of the whole Connect cluster, so it deserves at least the durability of your ordinary data.`,
    );
  }
  notes.push(
    "group.id must not collide with any consumer group id used by anything else. Connect uses the group protocol for worker membership, and a consumer group with the same name interferes with worker rebalancing in ways that present as connectors restarting for no reason.",
  );
  if (spec.converter === "json-schemaless") {
    notes.push(
      "value.converter.schemas.enable=false emits the payload as plain JSON. With it true, every record is wrapped in a schema and payload envelope, which is a completely different message shape. Changing this on a running connector changes the data format without any warning, and consumers break on the next record.",
    );
  }
  if (spec.converter === "json-schema") {
    notes.push(
      "Schemas enabled means every record carries its own schema inline, which is verbose: the schema is usually larger than the payload. It is self-describing and it costs bandwidth and storage on every record. Avro with a registry sends a four byte schema id instead.",
    );
  }
  if (spec.converter === "avro") {
    notes.push(
      "The Avro converter is a Confluent component rather than part of Apache Kafka, so it has to be on the plugin path. It writes the Confluent wire format, five bytes of magic byte and schema id in front of the payload, which the wire format decoder on this site reads.",
    );
  }
  notes.push(
    "plugin.path keeps each connector in its own classloader. Putting connector jars on the main classpath instead is the usual cause of two connectors that each work alone and conflict together, because they need different versions of the same library.",
  );
  notes.push(
    "The REST port has no authentication by default. Anyone who can reach it can create a connector, and a connector can read any topic the worker's credentials allow and write to any external system it is configured for. It belongs behind network policy at minimum.",
  );
  return [...notes, ...securityNotes(spec.security)];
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

// --- SASL/SCRAM JAAS ---------------------------------------------------------
//
// The tenth generator, and the only one that is about the JAAS line itself.
//
// The client.properties generator above emits a whole file with a JAAS line
// inside it. This one exists because the same login module has to be written in
// **four different syntaxes** depending on where it goes, and three of them are
// not a Kafka property at all:
//
//   1. `sasl.jaas.config=...;` in a client properties file. One line, semicolon
//      mandatory, values double-quoted.
//   2. A JAAS file passed as `-Djava.security.auth.login.config=`, which uses a
//      named stanza with braces. This is the pre-0.10.2 form and it is still the
//      only way to configure a broker's own login contexts.
//   3. `KafkaServer { ... };` inside that file for a broker, plus `Client { }`
//      for its ZooKeeper connection on anything before 4.0.
//   4. A Kubernetes secret holding the value a config provider reads, which is
//      where most of these end up.
//
// Getting the syntax right is most of the job, and the failure is always the
// same: the client starts, authentication fails, and the message names the
// credential rather than the file that could not be parsed.
//
// No password field here either, for the reason at the top of this module.

export type JaasTarget = "client-properties" | "jaas-file" | "broker-jaas" | "kubernetes";

export interface JaasSpec {
  mechanism: SaslMechanism;
  target: JaasTarget;
  /** A username is not a credential, so it is printed. The password never is. */
  username: string;
  secretPath: string;
  /** Kerberos only. */
  principal: string;
  keytabPath: string;
  serviceName: string;
  /** SCRAM iteration count, for the creation command. */
  iterations: number;
  /** Emit the commands that create the credential on the cluster. */
  includeCommands: boolean;
}

export const JAAS_SECTIONS: SpecSection[] = [
  {
    legend: "Login module",
    hint: "There is no password field. The output references a mounted secret through Kafka's FileConfigProvider, and the commands that create the credential are in the notes.",
    fields: [
      {
        name: "jaasMechanism",
        label: "SASL mechanism",
        type: "select",
        value: "SCRAM-SHA-512",
        options: ["SCRAM-SHA-512", "SCRAM-SHA-256", "PLAIN", "OAUTHBEARER", "GSSAPI"],
        hint: "SCRAM stores a salted verifier on the broker and never sends the password. PLAIN sends it on every connection, which is why it is only safe under TLS.",
      },
      {
        name: "jaasTarget",
        label: "Where this is going",
        type: "select",
        value: "client-properties",
        options: [
          { value: "client-properties", label: "A client properties file (sasl.jaas.config)" },
          { value: "jaas-file", label: "A JAAS file (-Djava.security.auth.login.config)" },
          { value: "broker-jaas", label: "A broker JAAS file (KafkaServer stanza)" },
          { value: "kubernetes", label: "A Kubernetes secret and mount" },
        ],
        hint: "The same login module, four syntaxes. Only the first is a Kafka property; the rest are JVM configuration, parsed by something else with different rules.",
      },
      {
        name: "jaasUsername",
        label: "Username",
        type: "text",
        value: "orders-app",
        hint: "Printed, because a username is not a credential. It is also the principal ACLs are written against, as User:orders-app.",
      },
      {
        name: "jaasSecretPath",
        label: "Mounted secret the password is read from",
        type: "text",
        value: "/mnt/secrets/kafka.properties",
        wide: true,
        hint: "A path, never a value. FileConfigProvider reads the key out of this file when the client starts.",
      },
      {
        name: "jaasIterations",
        label: "SCRAM iterations",
        type: "number",
        value: 8192,
        min: 4096,
        step: 1024,
        hint: "The broker's minimum is 4096. Iterations cost the broker time on every authentication, not the client.",
      },
      { name: "jaasCommands", label: "Include the commands that create the credential", type: "checkbox", checked: true },
    ],
  },
  {
    legend: "Kerberos",
    hint: "GSSAPI only. Kerberos authenticates from a keytab rather than a password, so there is no secret reference at all.",
    fields: [
      { name: "jaasPrincipal", label: "Principal", type: "text", value: "orders-app@EXAMPLE.COM", wide: true },
      { name: "jaasKeytab", label: "Keytab path", type: "text", value: "/etc/security/keytabs/app.keytab", wide: true },
      {
        name: "jaasServiceName",
        label: "Broker service name",
        type: "text",
        value: "kafka",
        hint: "Must match the primary of the broker's own principal, and is conventionally kafka.",
      },
    ],
  },
];

export const readJaasSpec = (data: FormData): JaasSpec => ({
  mechanism: readText(data, "jaasMechanism", "SCRAM-SHA-512") as SaslMechanism,
  target: readText(data, "jaasTarget", "client-properties") as JaasTarget,
  username: readText(data, "jaasUsername", "orders-app"),
  secretPath: readText(data, "jaasSecretPath", "/mnt/secrets/kafka.properties"),
  principal: readText(data, "jaasPrincipal", "orders-app@EXAMPLE.COM"),
  keytabPath: readText(data, "jaasKeytab", "/etc/security/keytabs/app.keytab"),
  serviceName: readText(data, "jaasServiceName", "kafka"),
  iterations: readNumber(data, "jaasIterations", 8192),
  includeCommands: readBool(data, "jaasCommands"),
});

/**
 * The options for one login module, as name and value pairs.
 *
 * Kept as a list rather than a formatted string because the same options are
 * emitted three different ways below, and formatting them once per target is
 * exactly how four syntaxes drift apart.
 */
export function jaasOptions(spec: JaasSpec): Array<[string, string]> {
  if (spec.mechanism === "GSSAPI") {
    return [
      ["useKeyTab", "true"],
      ["storeKey", "true"],
      ["keyTab", sanitiseValue(spec.keytabPath)],
      ["principal", sanitiseValue(spec.principal)],
    ];
  }
  if (spec.mechanism === "OAUTHBEARER") return [];
  return [
    ["username", sanitiseValue(spec.username)],
    ["password", "${file:" + sanitiseValue(spec.secretPath) + ":password}"],
  ];
}

/** The one-line form, which is what `sasl.jaas.config` takes. */
export function jaasInline(spec: JaasSpec): string {
  const options = jaasOptions(spec)
    .map(([key, value]) => `${key}="${value}"`)
    .join(" ");
  // The trailing semicolon is mandatory and is the single most common thing
  // missing from a hand-written line. Without it the JAAS parser reports a
  // syntax error about the file and the client does not start.
  return `${LOGIN_MODULE[spec.mechanism]} required${options === "" ? "" : ` ${options}`};`;
}

const SCRAM_MECHANISMS = new Set(["SCRAM-SHA-256", "SCRAM-SHA-512"]);

export function generateJaasConfig(spec: JaasSpec): string {
  const options = jaasOptions(spec);
  const module = LOGIN_MODULE[spec.mechanism];
  const iterations = Math.max(4096, Math.floor(spec.iterations) || 8192);
  const secretFile = spec.secretPath.split("/").pop() || "kafka.properties";
  const secretDir = spec.secretPath.split("/").slice(0, -1).join("/") || "/mnt/secrets";
  const out: string[] = [];

  if (spec.target === "client-properties") {
    const lines: Line[] = [];
    lines.push({ comment: "Client properties. Pass with --command-config, --consumer.config" });
    lines.push({ comment: "or --producer.config, depending on which tool reads it." });
    lines.push({ blank: true });
    put(lines, "security.protocol", "SASL_SSL");
    put(lines, "sasl.mechanism", spec.mechanism);
    if (spec.mechanism === "GSSAPI") put(lines, "sasl.kerberos.service.name", spec.serviceName);
    lines.push({ key: "sasl.jaas.config", value: jaasInline(spec) });
    if (spec.mechanism === "OAUTHBEARER") {
      lines.push({ blank: true });
      put(lines, "sasl.oauthbearer.token.endpoint.url", "${file:" + spec.secretPath + ":tokenEndpoint}");
      put(
        lines,
        "sasl.login.callback.handler.class",
        "org.apache.kafka.common.security.oauthbearer.OAuthBearerLoginCallbackHandler",
      );
    }
    if (spec.mechanism !== "GSSAPI") {
      lines.push({ blank: true });
      lines.push({ comment: "Without these two the ${file:...} reference is not resolved, and" });
      lines.push({ comment: "no error is raised: the literal string becomes the password." });
      put(lines, "config.providers", "file");
      put(lines, "config.providers.file.class", "org.apache.kafka.common.config.provider.FileConfigProvider");
    }
    out.push(renderProperties(lines));
  } else if (spec.target === "jaas-file") {
    out.push("# kafka_client_jaas.conf");
    out.push("# Passed to the JVM rather than to Kafka:");
    out.push("#   -Djava.security.auth.login.config=/etc/kafka/kafka_client_jaas.conf");
    out.push("#");
    out.push("# A JAAS file is read by the JVM, so config providers do not apply and the");
    out.push("# password is a literal here. The properties form is the better answer");
    out.push("# wherever the client supports it, which is everything since 0.10.2.");
    out.push("");
    out.push("KafkaClient {");
    out.push(`  ${module} required`);
    for (const [key, value] of options) {
      out.push(`    ${key}="${key === "password" ? "REPLACE_AT_DEPLOY" : value}"`);
    }
    // The semicolon closes the module entry and the brace closes the stanza.
    // Both are mandatory, and losing either gives the same unhelpful error.
    out.push("  ;");
    out.push("};");
  } else if (spec.target === "broker-jaas") {
    out.push("# kafka_server_jaas.conf, on every broker");
    out.push("#   -Djava.security.auth.login.config=/etc/kafka/kafka_server_jaas.conf");
    out.push("");
    out.push("KafkaServer {");
    out.push(`  ${module} required`);
    if (spec.mechanism === "GSSAPI") {
      out.push('    useKeyTab="true"');
      out.push('    storeKey="true"');
      out.push(`    keyTab="${sanitiseValue(spec.keytabPath)}"`);
      out.push('    principal="kafka/broker-1.example.com@EXAMPLE.COM"');
    } else {
      out.push('    username="admin"');
      out.push('    password="REPLACE_AT_DEPLOY"');
      if (spec.mechanism === "PLAIN") {
        out.push("");
        out.push("    # PLAIN keeps the whole user list inline on the broker, which is the");
        out.push("    # reason SCRAM exists: none of these can change without a restart.");
        out.push('    user_admin="REPLACE_AT_DEPLOY"');
        out.push(`    user_${sanitiseValue(spec.username)}="REPLACE_AT_DEPLOY"`);
      }
    }
    out.push("  ;");
    out.push("};");
    out.push("");
    out.push("# 3.9 and earlier only. ZooKeeper is gone in 4.0 and so is this stanza.");
    out.push("Client {");
    out.push("  org.apache.zookeeper.server.auth.DigestLoginModule required");
    out.push('    username="kafka"');
    out.push('    password="REPLACE_AT_DEPLOY"');
    out.push("  ;");
    out.push("};");
  } else {
    out.push("# The secret a config provider reads. The key name has to match the one");
    out.push("# in the ${file:...} reference exactly, or the reference resolves to");
    out.push("# nothing and the literal string is used as the password.");
    out.push("apiVersion: v1");
    out.push("kind: Secret");
    out.push("metadata:");
    out.push("  name: kafka-credentials");
    out.push("type: Opaque");
    out.push("stringData:");
    out.push(`  ${secretFile}: |`);
    out.push(`    username=${sanitiseValue(spec.username)}`);
    out.push("    password=REPLACE_AT_DEPLOY");
    out.push("---");
    out.push("apiVersion: v1");
    out.push("kind: Pod");
    out.push("metadata:");
    out.push("  name: orders-app");
    out.push("spec:");
    out.push("  containers:");
    out.push("    - name: app");
    out.push("      image: your-app:1.0.0");
    out.push("      volumeMounts:");
    out.push("        - name: kafka-credentials");
    out.push(`          mountPath: ${secretDir}`);
    out.push("          readOnly: true");
    out.push("  volumes:");
    out.push("    - name: kafka-credentials");
    out.push("      secret:");
    out.push("        secretName: kafka-credentials");
    out.push("        defaultMode: 256");
  }

  if (spec.includeCommands && spec.target !== "kubernetes") {
    out.push("");
    out.push(`# ${"-".repeat(66)}`);
    if (SCRAM_MECHANISMS.has(spec.mechanism)) {
      out.push("# The credential has to exist on the cluster first. A SCRAM credential is");
      out.push("# stored by the broker and is not a user in any other sense.");
      out.push("#");
      out.push("#   kafka-configs.sh --bootstrap-server broker-1:9093 --alter \\");
      out.push(`#     --add-config '${spec.mechanism}=[iterations=${iterations},password=<password>]' \\`);
      out.push(`#     --entity-type users --entity-name ${sanitiseValue(spec.username)}`);
      out.push("#");
      out.push("# Read it back. The password is not returned, only that it exists:");
      out.push("#   kafka-configs.sh --bootstrap-server broker-1:9093 --describe \\");
      out.push(`#     --entity-type users --entity-name ${sanitiseValue(spec.username)}`);
    } else if (spec.mechanism === "GSSAPI") {
      out.push("# Kerberos authenticates from a keytab, so there is nothing to create on");
      out.push("# the cluster. The keytab comes from the KDC:");
      out.push("#");
      out.push(`#   ktutil addent -password -p ${sanitiseValue(spec.principal)} -k 1 -e aes256-cts`);
      out.push(`#   ktutil wkt ${sanitiseValue(spec.keytabPath)}`);
      out.push(`#   chmod 0400 ${sanitiseValue(spec.keytabPath)}`);
    } else if (spec.mechanism === "PLAIN") {
      out.push("# PLAIN has no cluster-side credential store: the broker reads its user");
      out.push("# list out of its own JAAS file, so adding a user needs a rolling restart.");
      out.push("# That is the reason to prefer SCRAM for anything long lived.");
    } else {
      out.push("# OAUTHBEARER has no Kafka-side credential. The token comes from your");
      out.push("# identity provider, and the broker validates it with a JWKS endpoint.");
    }
    if (spec.mechanism !== "GSSAPI") {
      out.push("#");
      out.push("# The secret this config reads from:");
      out.push(
        `#   printf 'username=%s\\npassword=%s\\n' '${sanitiseValue(spec.username)}' "$KAFKA_PASSWORD" > ${sanitiseValue(spec.secretPath)}`,
      );
      out.push(`#   chmod 0400 ${sanitiseValue(spec.secretPath)}`);
    }
  }

  return out.join("\n");
}

export function jaasNotes(spec: JaasSpec): string[] {
  const notes: string[] = [];

  notes.push(
    "The semicolon that closes the login module entry is mandatory, and leaving it out is the most common mistake in a hand-written JAAS line. The error is a JAAS parser complaint about the file rather than anything naming Kafka or the credential, which sends people to look at the password first.",
  );

  if (spec.target === "client-properties") {
    notes.push(
      "sasl.jaas.config is one line and one line only. A newline inside it splits the property, so the rest of the module is read as a key of its own and silently ignored, leaving a login module with no options at all.",
    );
    notes.push(
      "config.providers and config.providers.file.class are both emitted and both required. Without them the ${file:...} reference is not resolved and no error is raised: the literal string becomes the password, so authentication fails with bad credentials against a config that reads correctly.",
    );
  }

  if (spec.target === "jaas-file" || spec.target === "broker-jaas") {
    notes.push(
      "A JAAS file is read by the JVM, not by Kafka, so config providers do not apply and the password is a literal in the file. Prefer sasl.jaas.config with a provider reference wherever the client supports it. The file form is still the only way to configure a broker's own login contexts.",
    );
    notes.push(
      "The context name is not free text. A client reads KafkaClient, a broker reads KafkaServer, and a broker's ZooKeeper connection reads Client. A stanza under the wrong name parses successfully and is never used, which looks exactly like a credential that does not work.",
    );
  }

  if (spec.target === "broker-jaas") {
    notes.push(
      "The Client stanza applies to 3.9 and earlier only. ZooKeeper is removed in 4.0, so a 4.0 broker has no ZooKeeper connection to authenticate and the stanza is dead weight.",
    );
  }

  if (spec.target === "kubernetes") {
    notes.push(
      "defaultMode is 256, which is 0400 in octal. Kubernetes takes it as a decimal number in YAML, so writing 0400 gives mode 620 and a secret readable by the group. It is the one field in this manifest that fails quietly in the permissive direction.",
    );
  }

  if (spec.mechanism === "PLAIN") {
    notes.push(
      "PLAIN sends the password itself on every connection, so it only means anything under TLS: security.protocol has to be SASL_SSL rather than SASL_PLAINTEXT. On the broker side PLAIN also carries its whole user list inline in the JAAS file, so adding or rotating a user needs a rolling restart. SCRAM stores credentials in the cluster and takes effect immediately.",
    );
  }

  if (SCRAM_MECHANISMS.has(spec.mechanism)) {
    notes.push(
      `The SCRAM credential is created with kafka-configs.sh and lives in the cluster rather than in a file. Iterations are a cost the broker pays on every authentication, not the client, and the broker's minimum is 4096. This config asks for ${Math.max(4096, Math.floor(spec.iterations) || 8192)}.`,
    );
    notes.push(
      "A SCRAM credential created while the mechanism is absent from the broker's sasl.enabled.mechanisms is stored and unusable. When authentication fails and the credential clearly exists, check the broker config before the credential.",
    );
  }

  if (spec.mechanism === "GSSAPI") {
    notes.push(
      "sasl.kerberos.service.name has to match the primary of the broker's own principal, so a broker running as kafka/host@REALM needs kafka here. A mismatch fails at the ticket request, with an error naming the service principal rather than this setting.",
    );
  }

  if (spec.mechanism === "OAUTHBEARER") {
    notes.push(
      "OAUTHBEARER takes no options on the login module itself: the token endpoint, client id and client secret are separate Kafka properties. The callback handler class has to be set, or the client uses the unsecured token implementation, which is for testing and is accepted without complaint.",
    );
  }

  notes.push(
    `ACLs are written against the authenticated principal, which for SASL is User:${sanitiseValue(spec.username) || "the username"} and for mTLS is the certificate's whole distinguished name. Changing mechanism later does not change the principal, and changing from SASL to mTLS does, so the ACLs have to change with it.`,
  );

  return notes;
}

/**
 * The JAAS generator checks itself through `kafka-jaas.ts`, the decoder already
 * on this site.
 *
 * The properties rendering is what gets checked, whichever target the form is
 * showing, because it is the one target that produces a document the analyzer
 * reads and because the login module and its options are identical across all
 * four. Checking whatever the form happens to be showing would mean the self
 * check quietly stopped running the moment somebody picked the Kubernetes
 * target, which is precisely when it is worth having.
 *
 * **It has to be the whole document, not a three-line reconstruction of it.**
 * The first version assembled `security.protocol`, `sasl.mechanism` and the
 * JAAS line by hand and left out `config.providers`, so the analyzer correctly
 * reported a critical: a `${file:...}` reference with no provider configured
 * resolves to the literal string. The generated output has always emitted those
 * two lines. The self check was testing a document this generator never
 * produces, and it took the generator's own validation strip going red to
 * notice.
 */
export function checkJaasOutput(spec: JaasSpec): SelfCheck {
  const asProperties = generateJaasConfig({
    ...spec,
    target: "client-properties",
    includeCommands: false,
  });
  return summarise(analyzeKafkaJaas(asProperties));
}
