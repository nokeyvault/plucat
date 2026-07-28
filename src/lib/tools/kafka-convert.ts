// Small exact Kafka conversions, and one prediction.
//
// Four tools, one module, because each is a few lines of arithmetic or string
// building and four thin modules would be four places to look:
//
//   - **Duration and size units.** Kafka expresses the same concept in three
//     different units depending on the setting, and mixing them up is the most
//     common Kafka configuration error that produces no error.
//   - **Record timestamps.** Milliseconds since the epoch, with two sentinels
//     and two completely different meanings depending on a topic setting.
//   - **`.properties` to YAML.** For a ConfigMap or a Strimzi resource, where the
//     dotted keys must stay flat strings rather than becoming nested maps.
//   - **Streams internal topic names.** Fully determined by `application.id`, so
//     they can be pre-created with ACLs instead of being created at runtime.

import type { AnalysisResult, Finding } from "./findings";
import { parseProperties, type PropertyEntry } from "./kafka-properties";

// --- 1. duration and size units -------------------------------------------

/**
 * The unit each Kafka duration setting actually takes.
 *
 * This is the table that makes the tool worth a page. Kafka has settings in
 * milliseconds, seconds, minutes and hours, the suffix does not always say
 * which, and `log.retention.hours` sitting next to `log.retention.ms` means a
 * value copied from one into the other is wrong by a factor of 3,600,000 while
 * remaining a perfectly valid number that the broker accepts.
 */
export const DURATION_SETTINGS: Record<string, { unit: "ms" | "s" | "minutes" | "hours"; note: string }> = {
  "retention.ms": { unit: "ms", note: "The topic setting. Overrides every log.retention.* broker default." },
  "log.retention.ms": { unit: "ms", note: "Broker default. Takes precedence over the minutes and hours forms if set." },
  "log.retention.minutes": { unit: "minutes", note: "Broker default. Used only if log.retention.ms is unset." },
  "log.retention.hours": { unit: "hours", note: "Broker default, and the one in most example configs. Used only if neither ms nor minutes is set." },
  "segment.ms": { unit: "ms", note: "How long before a segment is rolled even if it is not full." },
  "log.roll.hours": { unit: "hours", note: "The broker default equivalent of segment.ms, in hours." },
  "delete.retention.ms": { unit: "ms", note: "How long a compaction tombstone survives, so consumers can observe the delete." },
  "min.compaction.lag.ms": { unit: "ms", note: "How long a record is safe from compaction after being written." },
  "max.compaction.lag.ms": { unit: "ms", note: "How long before compaction must happen, whatever the dirty ratio." },
  "file.delete.delay.ms": { unit: "ms", note: "Delay between a segment being marked for deletion and the file being removed." },
  "session.timeout.ms": { unit: "ms", note: "Consumer liveness. Kafka 3.0 raised the default from 10000 to 45000." },
  "heartbeat.interval.ms": { unit: "ms", note: "Should be about a third of session.timeout.ms." },
  "max.poll.interval.ms": { unit: "ms", note: "Detects a stuck consumer rather than a dead one." },
  "linger.ms": { unit: "ms", note: "Kafka 4.0 changed the default from 0 to 5." },
  "delivery.timeout.ms": { unit: "ms", note: "The real bound on producer retrying." },
  "request.timeout.ms": { unit: "ms", note: "One request, not the whole send." },
  "transaction.timeout.ms": { unit: "ms", note: "Must not exceed the broker's transaction.max.timeout.ms." },
  "offsets.retention.minutes": { unit: "minutes", note: "How long a committed offset survives after the group stops. Was 1440 and is now 10080." },
  "log.cleaner.backoff.ms": { unit: "ms", note: "How long the cleaner sleeps when there is nothing to clean." },
  "connections.max.idle.ms": { unit: "ms", note: "Broker closes an idle connection after this." },
  "metadata.max.age.ms": { unit: "ms", note: "How stale client metadata is allowed to get." },
};

const DURATION_MS: Record<string, number> = { ms: 1, s: 1000, minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 };
const SIZE_BYTES: Record<string, number> = { B: 1, KiB: 1024, MiB: 1048576, GiB: 1073741824, TiB: 1099511627776 };

export interface DurationConversion {
  ms: number;
  seconds: number;
  minutes: number;
  hours: number;
  days: number;
  weeks: number;
  /** Kafka's own sentinel meanings, when the value is one. */
  sentinel?: string;
}

export function convertDuration(value: number, unit: string): DurationConversion {
  const ms = value * (DURATION_MS[unit] ?? 1);
  const out: DurationConversion = {
    ms,
    seconds: ms / 1000,
    minutes: ms / 60000,
    hours: ms / 3600000,
    days: ms / 86400000,
    weeks: ms / 604800000,
  };
  // Kafka's sentinels are not "very small" or "very large", they are separate
  // meanings, and treating them as durations is how a retention of -1 gets read
  // as an expired topic.
  if (value === -1) out.sentinel = "-1 means unlimited for a retention setting, and disabled for most timeouts. It is not a duration.";
  if (value === 0) out.sentinel = "0 is a real value and usually means immediately, not disabled. retention.ms=0 deletes everything as soon as a segment rolls.";
  if (value === -2) out.sentinel = "-2 means use the cluster or broker default, and appears on the local.retention.* tiered storage settings.";
  return out;
}

export interface SizeConversion {
  bytes: number;
  kib: number;
  mib: number;
  gib: number;
  tib: number;
}

export function convertSize(value: number, unit: string): SizeConversion {
  const bytes = value * (SIZE_BYTES[unit] ?? 1);
  return { bytes, kib: bytes / 1024, mib: bytes / 1048576, gib: bytes / 1073741824, tib: bytes / 1099511627776 };
}

// --- 2. record timestamps -------------------------------------------------

export interface TimestampReading {
  ms: number;
  iso: string;
  /** How the input was interpreted, since a bare number is ambiguous. */
  readAs: "milliseconds" | "seconds" | "microseconds" | "nanoseconds" | "iso";
  /** Kafka's sentinel, when the value is one. */
  sentinel?: string;
  /** True when the interpretation was inferred rather than stated. */
  detected: boolean;
}

/**
 * Reads a Kafka record timestamp.
 *
 * Kafka record timestamps are **milliseconds** since the epoch, always. The
 * ambiguity is on the way in: a bare number could be any of four units and the
 * magnitude is the only signal. A seconds value read as milliseconds lands in
 * 1970, and a milliseconds value read as seconds lands in the year 56,000, which
 * is at least obvious. The seconds case is the dangerous one because 1970 looks
 * like a plausible bug rather than an impossible date.
 */
export function readTimestamp(input: string, forced?: TimestampReading["readAs"]): TimestampReading | null {
  const text = input.trim();
  if (text === "") return null;

  if (forced === "iso" || (!forced && /[-T:]/.test(text) && !/^-?\d+$/.test(text))) {
    const parsed = Date.parse(text);
    if (Number.isNaN(parsed)) return null;
    return { ms: parsed, iso: new Date(parsed).toISOString(), readAs: "iso", detected: !forced };
  }

  if (!/^-?\d+$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return null;

  if (n === -1) {
    return {
      ms: -1,
      iso: "not a time",
      readAs: forced ?? "milliseconds",
      detected: !forced,
      sentinel:
        "-1 is Kafka's sentinel for no timestamp. On a v0 message there was no timestamp field at all, and offsetsForTimes returns -1 for a partition with no matching record.",
    };
  }

  // Digit count is the only available signal, and the boundaries are chosen so a
  // present-day value in each unit lands in the right bucket.
  const digits = text.replace("-", "").length;
  const readAs: TimestampReading["readAs"] =
    forced ?? (digits <= 10 ? "seconds" : digits <= 13 ? "milliseconds" : digits <= 16 ? "microseconds" : "nanoseconds");
  const divisor = { seconds: 1 / 1000, milliseconds: 1, microseconds: 1000, nanoseconds: 1000000 }[readAs];
  const ms = readAs === "seconds" ? n * 1000 : n / divisor;

  return {
    ms,
    iso: Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : "outside the representable range",
    readAs,
    detected: !forced,
  };
}

// --- 3. .properties to YAML ----------------------------------------------

export interface YamlOptions {
  /** `configmap` wraps it in a ConfigMap, `strimzi` in a Kafka resource's
   *  config block, `plain` emits the mapping alone. */
  shape: "plain" | "configmap" | "strimzi";
  name: string;
}

/**
 * Quotes a value for YAML.
 *
 * Everything is quoted, with no exceptions, and that is the same decision the
 * `.env` to ConfigMap converter made for the same reason: a ConfigMap and a
 * Strimzi config block are both string maps, so an unquoted `8080` or `true`
 * becomes an integer or a boolean and is rejected by the API server with a Go
 * unmarshalling error that never names the key. Deciding case by case which
 * values look like strings already is how that error ships.
 */
export function yamlValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function propertiesToYaml(src: string, opts: YamlOptions): { yaml: string; entries: PropertyEntry[] } {
  const parsed = parseProperties(src);
  const entries = [...parsed.effective.values()].sort((a, b) => a.key.localeCompare(b.key));
  const lines: string[] = [];

  const body = entries.map((e) => `${e.key}: ${yamlValue(e.value)}`);

  if (opts.shape === "configmap") {
    lines.push("apiVersion: v1");
    lines.push("kind: ConfigMap");
    lines.push("metadata:");
    lines.push(`  name: ${opts.name}`);
    lines.push("data:");
    // A ConfigMap value is one string, so the whole properties file goes in as a
    // block scalar rather than becoming one key per setting. Splitting it into
    // keys produces a ConfigMap the client cannot read as a properties file.
    lines.push("  # One key holding the whole file, because that is what a client mounts");
    lines.push("  # and reads. One key per setting would need the app to reassemble it.");
    lines.push("  kafka.properties: |");
    for (const e of entries) lines.push(`    ${e.key}=${e.value}`);
  } else if (opts.shape === "strimzi") {
    lines.push("apiVersion: kafka.strimzi.io/v1beta2");
    lines.push("kind: Kafka");
    lines.push("metadata:");
    lines.push(`  name: ${opts.name}`);
    lines.push("spec:");
    lines.push("  kafka:");
    lines.push("    config:");
    lines.push("      # Strimzi takes the dotted keys flat, not nested. It also");
    lines.push("      # forbids some of them: listeners, advertised.listeners,");
    lines.push("      # broker.id and the security settings are managed by the operator");
    lines.push("      # and rejected here.");
    for (const line of body) lines.push(`      ${line}`);
  } else {
    lines.push("# Dotted keys stay flat. Nesting them changes the key names entirely.");
    for (const line of body) lines.push(line);
  }

  return { yaml: lines.join("\n"), entries };
}

/** Settings Strimzi manages itself and rejects in `spec.kafka.config`. */
export const STRIMZI_FORBIDDEN = [
  "listeners",
  "advertised.listeners",
  "advertised.host.name",
  "advertised.port",
  "broker.id",
  "node.id",
  "process.roles",
  "controller.quorum.voters",
  "zookeeper.connect",
  "log.dirs",
  "authorizer.class.name",
  "super.users",
  "security.inter.broker.protocol",
  "inter.broker.listener.name",
];

// --- 4. Streams internal topic names -------------------------------------

export interface StreamsTopic {
  name: string;
  kind: "changelog" | "repartition";
  /** What creates it and why it exists. */
  reason: string;
  /** Compacted for a changelog, deleted for a repartition. */
  cleanupPolicy: string;
}

/**
 * Predicts the internal topics a Streams application creates.
 *
 * Fully deterministic, which is the point: `{application.id}-{store}-changelog`
 * and `{application.id}-{name}-repartition`. Knowing them in advance means they
 * can be created with the right replication factor and ACLs rather than being
 * auto-created at runtime with the broker defaults, which is how a Streams
 * application ends up with single-replica state.
 */
export function streamsInternalTopics(
  applicationId: string,
  stores: string[],
  repartitions: string[],
): StreamsTopic[] {
  const topics: StreamsTopic[] = [];
  for (const store of stores) {
    if (store.trim() === "") continue;
    topics.push({
      name: `${applicationId}-${store.trim()}-changelog`,
      kind: "changelog",
      reason:
        "Backs a state store. Every write to the store is written here first, and it is what a new instance replays to rebuild that store after a failover.",
      cleanupPolicy: "compact",
    });
  }
  for (const repartition of repartitions) {
    if (repartition.trim() === "") continue;
    topics.push({
      name: `${applicationId}-${repartition.trim()}-repartition`,
      kind: "repartition",
      reason:
        "Created by a key-changing operation followed by an aggregation or a join. Records are written back to Kafka so they land on the partition their new key belongs to.",
      cleanupPolicy: "delete",
    });
  }
  return topics;
}

/** The name length limit applies to the derived name, not to application.id. */
export const TOPIC_NAME_LIMIT = 249;

export function streamsTopicFindings(
  applicationId: string,
  topics: StreamsTopic[],
  replicationFactor: number,
): Finding[] {
  const findings: Finding[] = [];

  for (const topic of topics) {
    if (topic.name.length > TOPIC_NAME_LIMIT) {
      findings.push({
        id: "KSTREAMS_TOPIC_TOO_LONG",
        severity: "critical",
        lens: "validity",
        title: `${topic.name.length} characters is over the ${TOPIC_NAME_LIMIT} character topic name limit`,
        resource: topic.name,
        detail: `The limit applies to the derived name rather than to application.id, so an application.id well under the limit still produces a topic name over it. Streams fails when it tries to create this topic, at startup, after the application has already connected.`,
        fix: `Shorten application.id by at least ${topic.name.length - TOPIC_NAME_LIMIT} characters, or shorten the store name.`,
      });
    }
  }

  if (applicationId.includes(".") && applicationId.includes("_")) {
    findings.push({
      id: "KSTREAMS_TOPIC_COLLISION",
      severity: "medium",
      lens: "reliability",
      title: "application.id contains both a dot and an underscore",
      resource: applicationId,
      detail:
        "Kafka metric names replace a dot with an underscore, so two topics differing only in which they use collide into one metric. Every internal topic here inherits that.",
      fix: "Use one or the other in application.id, conventionally the hyphen or the dot but not both with underscores.",
    });
  }

  if (replicationFactor < 3) {
    findings.push({
      id: "KSTREAMS_TOPIC_RF",
      severity: replicationFactor === 1 ? "high" : "medium",
      lens: "reliability",
      title: `Internal topics at replication factor ${replicationFactor}`,
      resource: "replication.factor",
      detail:
        replicationFactor === 1
          ? "A changelog with one replica means the state store it backs has one copy. Losing that broker loses the state permanently, and no number of standby replicas helps because they all read from this topic."
          : "Two replicas tolerates one broker failure and leaves no margin during a rolling restart.",
      fix: "Set replication.factor=3 in the Streams config, or -1 to inherit a broker default that is already 3. Pre-creating these topics yourself is the reliable way to guarantee it.",
    });
  }

  const changelogs = topics.filter((t) => t.kind === "changelog");
  if (changelogs.length > 0) {
    findings.push({
      id: "KSTREAMS_TOPIC_COMPACT",
      severity: "info",
      lens: "validity",
      title: `${changelogs.length} changelog topic${changelogs.length === 1 ? "" : "s"} must be compacted, not time-retained`,
      resource: "cleanup.policy",
      detail:
        "A changelog is the durable copy of a state store, so it has to keep the latest value per key indefinitely. Creating it with cleanup.policy=delete means the state silently loses whatever aged out, and a rebuild after failover produces a store missing older keys.",
      fix: "Create each changelog with cleanup.policy=compact. Streams sets this itself when it auto-creates them, which is the one argument for letting it.",
    });
  }

  const repartitions = topics.filter((t) => t.kind === "repartition");
  if (repartitions.length > 0) {
    findings.push({
      id: "KSTREAMS_TOPIC_DELETE",
      severity: "info",
      lens: "validity",
      title: `${repartitions.length} repartition topic${repartitions.length === 1 ? "" : "s"} should be deleted, not compacted`,
      resource: "cleanup.policy",
      detail:
        "A repartition topic is a transient shuffle: records are read once and then have no value. Compacting one keeps every key forever for no reason, and Streams sets a very short retention on them precisely because they are disposable.",
      fix: "Create each repartition topic with cleanup.policy=delete and a short retention.ms.",
    });
  }

  return findings;
}

// --- 5. message payload decoder ------------------------------------------
//
// The question is "what is actually in this record", and the reason it needs a
// tool is that the answer is usually not what the bytes look like. A payload
// copied out of a console consumer or a log is base64 or hex, and the first five
// bytes are frequently a Confluent wire format header rather than data: a zero
// magic byte and a big-endian schema id. Reading it as JSON then fails on the
// leading nulls, and reading it as text shows mojibake at the front.

export type PayloadShape =
  | "confluent-avro"
  | "confluent-protobuf"
  | "json"
  | "text"
  | "binary"
  | "empty";

export interface PayloadReading {
  bytes: Uint8Array;
  shape: PayloadShape;
  /** Bytes consumed by a wire format header, if there is one. */
  headerLength: number;
  /** Confluent schema id, when a header was found. */
  schemaId?: number;
  /** The payload after any header, decoded as text where that makes sense. */
  text?: string;
  /** Pretty-printed, when the payload is JSON. */
  pretty?: string;
}

export function readPayload(bytes: Uint8Array): PayloadReading {
  if (bytes.length === 0) return { bytes, shape: "empty", headerLength: 0 };

  // A Confluent-framed payload starts with a zero magic byte and four bytes of
  // big-endian schema id. Requiring the id to be positive avoids claiming a
  // header on a payload that merely starts with five zero bytes.
  if (bytes.length >= 5 && bytes[0] === 0x00) {
    const schemaId = ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
    if (schemaId > 0 && schemaId < 0x40000000) {
      // Protobuf adds a message-index array after the id, starting with its
      // length as a zigzag varint. A single zero byte means the default index.
      const afterId = bytes.subarray(5);
      const looksProtobuf = afterId.length > 0 && afterId[0] === 0x00;
      return {
        bytes,
        shape: looksProtobuf ? "confluent-protobuf" : "confluent-avro",
        headerLength: looksProtobuf ? 6 : 5,
        schemaId,
      };
    }
  }

  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // A replacement character means the bytes are not valid UTF-8, so treating
  // them as text would be showing mojibake and calling it a payload.
  const printable = !decoded.includes("�");

  if (printable) {
    const trimmed = decoded.trim();
    if (/^[[{]/.test(trimmed)) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return { bytes, shape: "json", headerLength: 0, text: decoded, pretty: JSON.stringify(parsed, null, 2) };
      } catch {
        // Looks like JSON and is not, which is worth saying rather than calling
        // it text.
        return { bytes, shape: "text", headerLength: 0, text: decoded };
      }
    }
    return { bytes, shape: "text", headerLength: 0, text: decoded };
  }

  return { bytes, shape: "binary", headerLength: 0 };
}

const SHAPE_LABEL: Record<PayloadShape, string> = {
  "confluent-avro": "Confluent wire format, probably Avro",
  "confluent-protobuf": "Confluent wire format, probably protobuf",
  json: "JSON",
  text: "UTF-8 text",
  binary: "binary, not valid UTF-8",
  empty: "empty",
};

export function analyzeKafkaPayload(src: string, forced?: InputEncodingName): AnalysisResult {
  const decoded = decodePayloadInput(src, forced);
  if (decoded.error) {
    return { verdict: { ok: false, title: "Cannot read the input", detail: decoded.error }, findings: [] };
  }
  if (decoded.bytes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to decode",
        detail: "Paste a record payload as base64, hex or text. A payload out of kafka-console-consumer.sh is usually base64.",
      },
      findings: [],
    };
  }

  const reading = readPayload(decoded.bytes);
  const findings: Finding[] = [];

  findings.push({
    id: "KAFKA_PAYLOAD_SHAPE",
    severity: "info",
    lens: "validity",
    title: `${decoded.bytes.length} bytes, read as ${SHAPE_LABEL[reading.shape]}`,
    resource: `${decoded.encoding} input`,
    detail: `The input was read as ${decoded.encoding}${decoded.detected ? ", detected from its characters" : ", as selected"}, giving ${decoded.bytes.length} bytes.`,
    fix: "Use the selector if the encoding was guessed wrong: the bytes decide everything below.",
  });

  if (reading.shape === "confluent-avro" || reading.shape === "confluent-protobuf") {
    findings.push({
      id: "KAFKA_PAYLOAD_CONFLUENT_HEADER",
      severity: "high",
      lens: "validity",
      title: `The first ${reading.headerLength} bytes are a Confluent wire format header, schema id ${reading.schemaId}`,
      resource: "bytes 0 to " + (reading.headerLength - 1),
      detail: `A zero magic byte followed by a big-endian schema id. The actual payload starts at byte ${reading.headerLength}, so reading the whole buffer as JSON or text fails on the header and reading it as Avro fails unless the header is skipped first. ${
        reading.shape === "confluent-protobuf"
          ? "A message-index array follows the id, which moves the payload offset again."
          : ""
      }`,
      fix: `Fetch the schema with: curl http://schema-registry:8081/schemas/ids/${reading.schemaId} and decode the remaining ${decoded.bytes.length - reading.headerLength} bytes against it. The Confluent wire format decoder on this site reads the header in more detail.`,
    });
    findings.push({
      id: "KAFKA_PAYLOAD_NEEDS_SCHEMA",
      severity: "info",
      lens: "validity",
      title: "The payload cannot be decoded without the schema",
      resource: `schema id ${reading.schemaId}`,
      detail:
        "Avro and protobuf binary encodings carry no field names and no type information: the schema is what turns the bytes into fields. This page does not fetch schemas, so it stops at the header.",
      fix: "That is also why losing the registry's _schemas topic makes existing messages permanently undecodable: the id is all the record carries.",
    });
  }

  if (reading.shape === "json" && reading.pretty) {
    findings.push({
      id: "KAFKA_PAYLOAD_JSON",
      severity: "info",
      lens: "validity",
      title: "Valid JSON with no wire format header",
      resource: "payload",
      detail:
        "There is no magic byte, so this was written by a plain JSON serializer rather than through a schema registry. Nothing in the record identifies its schema, which is the trade JSON makes.",
      fix: "Nothing to do. The formatted panel holds the pretty-printed value.",
    });
  }

  if (reading.shape === "text" && reading.text && /^[[{]/.test(reading.text.trim())) {
    findings.push({
      id: "KAFKA_PAYLOAD_BROKEN_JSON",
      severity: "medium",
      lens: "validity",
      title: "Starts like JSON and does not parse",
      resource: "payload",
      detail:
        "The first character is a brace or a bracket and the whole value is not valid JSON. A truncated copy is the usual cause, and a payload cut at a fetch boundary is the usual reason for that.",
      fix: "Check the byte count against what you expected. The JSON validator on this site names the exact line and column.",
    });
  }

  if (reading.shape === "binary") {
    findings.push({
      id: "KAFKA_PAYLOAD_BINARY",
      severity: "info",
      lens: "validity",
      title: "Not valid UTF-8 and not a Confluent header",
      resource: "payload",
      detail:
        "This is a binary encoding with no framing this page recognises: bare Avro without a registry header, protobuf, MessagePack, or a compressed payload. Note that a record batch is decompressed by the consumer, so a payload seen at this level should not itself be compressed.",
      fix: "If you expected a schema registry header, the first byte is not zero, which means the producer did not use a Confluent serializer.",
    });
  }

  const first = Array.from(decoded.bytes.subarray(0, Math.min(16, decoded.bytes.length)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(" ");
  findings.push({
    id: "KAFKA_PAYLOAD_HEAD",
    severity: "info",
    lens: "validity",
    title: `First bytes: ${first}`,
    resource: "hex",
    detail: "The leading bytes are what identify the framing. A zero first byte is the Confluent magic byte; 0x7b is an opening brace, so JSON; 0x4f 0x62 0x6a is an Avro object container file, which is a file rather than a record payload.",
    fix: "Worth checking by eye before trusting any decoder, including this one.",
  });

  return {
    verdict: {
      ok: true,
      title: `${decoded.bytes.length} bytes: ${SHAPE_LABEL[reading.shape]}`,
      detail:
        reading.headerLength > 0
          ? `A Confluent header occupies the first ${reading.headerLength} bytes and the payload is the remaining ${decoded.bytes.length - reading.headerLength}. Decoding it needs schema id ${reading.schemaId}.`
          : "No wire format header, so the whole buffer is the payload.",
    },
    findings,
    formatted: reading.pretty ?? reading.text ?? first,
    formattedLabel: reading.pretty ? "Formatted JSON" : reading.text ? "Text" : "Leading bytes, hex",
    formattedApply: false,
  };
}

// --- input decoding, shared by the payload decoder ------------------------

export type InputEncodingName = "base64" | "hex" | "utf8";

interface DecodedPayloadInput {
  bytes: Uint8Array;
  encoding: InputEncodingName;
  detected: boolean;
  error?: string;
}

/**
 * Base64 is tried before hex here, which is the opposite of the CRC tool.
 *
 * Deliberately: a record payload almost always arrives from
 * `kafka-console-consumer.sh` or a log line, and both give base64. The CRC tool's
 * input is a byte dump, where hex is the norm. Same ambiguity, different default,
 * because the likely source differs.
 */
export function decodePayloadInput(src: string, forced?: InputEncodingName): DecodedPayloadInput {
  const trimmed = src.trim();
  if (trimmed === "") return { bytes: new Uint8Array(0), encoding: forced ?? "base64", detected: !forced };

  const asBase64 = (): DecodedPayloadInput | null => {
    const cleaned = trimmed.replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/=]+$/.test(cleaned) || cleaned.length % 4 !== 0) return null;
    try {
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return { bytes, encoding: "base64", detected: !forced };
    } catch {
      return null;
    }
  };

  const asHex = (): DecodedPayloadInput | null => {
    const cleaned = trimmed.replace(/0[xX]/g, "").replace(/[\s:,_-]/g, "");
    if (cleaned === "" || !/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0) return null;
    const bytes = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    return { bytes, encoding: "hex", detected: !forced };
  };

  const asUtf8 = (): DecodedPayloadInput => ({
    bytes: new TextEncoder().encode(src),
    encoding: "utf8",
    detected: !forced,
  });

  if (forced === "base64") return asBase64() ?? { bytes: new Uint8Array(0), encoding: "base64", detected: false, error: "This is not valid base64. Check for a truncated final group." };
  if (forced === "hex") return asHex() ?? { bytes: new Uint8Array(0), encoding: "hex", detected: false, error: "This is not valid hex, or it has an odd number of digits." };
  if (forced === "utf8") return asUtf8();

  return asBase64() ?? asHex() ?? asUtf8();
}

// --- analyzer wrappers ----------------------------------------------------

const num = (v: number, digits = 3) =>
  Number.isInteger(v) ? String(v) : v.toFixed(digits).replace(/\.?0+$/, "");

/**
 * Reads a line-per-setting list of `key=value` durations or sizes and converts
 * each, naming the unit the setting actually takes.
 *
 * Accepting a config rather than a single number is the point: the mistake is
 * never "what is 7 days in milliseconds", it is `log.retention.hours=604800000`,
 * where somebody put a milliseconds value into the hours setting and the broker
 * accepted it as 69,000 years.
 */
export function analyzeKafkaUnits(src: string): AnalysisResult {
  const parsed = parseProperties(src);
  const entries = [...parsed.effective.values()];
  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Paste one or more Kafka settings as key=value. Durations and sizes are recognised by name, so the report can say which unit each one takes.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  let recognised = 0;

  for (const e of entries) {
    const raw = e.value.trim();
    const value = Number(raw);
    const known = DURATION_SETTINGS[e.key];

    if (!Number.isFinite(value)) {
      findings.push({
        id: "KAFKA_UNIT_NOT_A_NUMBER",
        severity: "medium",
        lens: "validity",
        title: `${e.key} is not a number, so there is nothing to convert`,
        resource: e.key,
        line: e.line,
        detail: "Only numeric settings are converted. This one may be a class name, a list or an enum.",
        fix: "Nothing to do if that is intended.",
      });
      continue;
    }

    if (known) {
      recognised += 1;
      const c = convertDuration(value, known.unit);
      findings.push({
        id: "KAFKA_UNIT_DURATION",
        severity: c.sentinel ? "info" : "info",
        lens: "validity",
        title: `${e.key} is in ${known.unit}, so ${raw} is ${num(c.hours)} hours`,
        resource: e.key,
        line: e.line,
        detail: `${num(c.ms)} ms, ${num(c.seconds)} s, ${num(c.minutes)} min, ${num(c.hours)} h, ${num(c.days)} days, ${num(c.weeks)} weeks. ${known.note}${c.sentinel ? ` ${c.sentinel}` : ""}`,
        fix: `The unit is part of the setting name here, so a value copied from a setting in different units is wrong by a factor and still accepted.`,
      });

      // The actual trap: an implausible magnitude for the unit the name implies.
      if (known.unit === "hours" && value > 100000) {
        findings.push({
          id: "KAFKA_UNIT_LIKELY_MS_IN_HOURS",
          severity: "critical",
          lens: "validity",
          title: `${e.key}=${raw} is ${num(c.days / 365)} years, which is almost certainly a milliseconds value in an hours setting`,
          resource: e.key,
          line: e.line,
          detail: `${e.key} takes hours. ${raw} hours is ${num(c.days)} days. Read as milliseconds it would be ${num(value / 3600000)} hours, which is a plausible retention, and that is what was probably meant.`,
          fix: `Either use ${Math.round(value / 3600000)} here, or set log.retention.ms=${raw} instead, which takes milliseconds and takes precedence over the hours form.`,
        });
      }
      if (known.unit === "minutes" && value > 5256000) {
        findings.push({
          id: "KAFKA_UNIT_LIKELY_MS_IN_MINUTES",
          severity: "critical",
          lens: "validity",
          title: `${e.key}=${raw} is ${num(c.days / 365)} years, which is almost certainly a milliseconds value in a minutes setting`,
          resource: e.key,
          line: e.line,
          detail: `${e.key} takes minutes. Read as milliseconds it would be ${num(value / 60000)} minutes.`,
          fix: `Use ${Math.round(value / 60000)} here if milliseconds was meant.`,
        });
      }
      if (known.unit === "ms" && value > 0 && value < 100 && /retention/.test(e.key)) {
        findings.push({
          id: "KAFKA_UNIT_LIKELY_UNIT_IN_MS",
          severity: "high",
          lens: "validity",
          title: `${e.key}=${raw} is ${num(c.ms)} ms, which is under a tenth of a second`,
          resource: e.key,
          line: e.line,
          detail: `${e.key} takes milliseconds, so this is a retention of well under a second and records are deleted as soon as a segment rolls. A value this small is usually a number of hours or days entered into a milliseconds setting.`,
          // `value` rather than `raw`: raw is the string as written and
          // multiplying it is a type error rather than arithmetic.
          fix: `For ${raw} days use ${value * 86400000}. For ${raw} hours use ${value * 3600000}.`,
        });
      }
    } else if (/\.(ms|bytes|seconds|minutes|hours)$/.test(e.key) || /^(retention|segment)\./.test(e.key)) {
      recognised += 1;
      const isSize = e.key.endsWith(".bytes");
      if (isSize) {
        const s = convertSize(value, "B");
        findings.push({
          id: "KAFKA_UNIT_SIZE",
          severity: "info",
          lens: "validity",
          title: `${e.key} is in bytes, so ${raw} is ${num(s.gib)} GiB`,
          resource: e.key,
          line: e.line,
          detail: `${num(s.bytes)} B, ${num(s.kib)} KiB, ${num(s.mib)} MiB, ${num(s.gib)} GiB, ${num(s.tib)} TiB. Kafka size settings are always bytes with no suffix accepted.`,
          fix: /^retention\.bytes$/.test(e.key)
            ? "retention.bytes is per partition, so the topic holds this multiplied by the partition count and the cluster holds that multiplied by the replication factor."
            : "No suffix is accepted, so 1g or 1GB is a value the broker rejects.",
        });
      } else {
        const c = convertDuration(value, e.key.endsWith(".ms") ? "ms" : "s");
        findings.push({
          id: "KAFKA_UNIT_DURATION_BY_SUFFIX",
          severity: "info",
          lens: "validity",
          title: `${e.key} reads as ${e.key.endsWith(".ms") ? "milliseconds" : "seconds"} from its suffix, so ${raw} is ${num(c.hours)} hours`,
          resource: e.key,
          line: e.line,
          detail: `${num(c.ms)} ms, ${num(c.minutes)} min, ${num(c.hours)} h, ${num(c.days)} days. This setting is not in the table of known durations, so the unit was taken from the name.`,
          fix: "Check the unit against Kafka's documentation if the setting is unfamiliar: the suffix is a convention rather than a guarantee.",
        });
      }
    }
  }

  const critical = findings.filter((f) => f.severity === "critical").length;
  const serious = findings.filter((f) => f.severity === "high").length;

  return {
    verdict:
      critical > 0
        ? {
            ok: false,
            title: `${critical} value${critical === 1 ? " is" : "s are"} almost certainly in the wrong unit`,
            detail: "A value in the wrong unit is still a valid number, so the broker accepts it and nothing reports a problem until the retention behaviour is wrong by a factor of thousands.",
          }
        : serious > 0
          ? {
              ok: false,
              title: `${serious} value${serious === 1 ? "" : "s"} worth a second look`,
              detail: "Nothing here is rejected by a broker. The findings are magnitudes that are legal and are unlikely to be what was meant.",
            }
          : {
              ok: true,
              title: `${recognised} of ${entries.length} setting${entries.length === 1 ? "" : "s"} converted`,
              detail: recognised === 0
                ? "None of these are duration or size settings, so there was nothing to convert."
                : "Every recognised value is a plausible magnitude for the unit its setting takes.",
            },
    findings,
  };
}

/** Timestamp conversion as a workbench analyzer. */
export function analyzeKafkaTimestamp(src: string, forced?: TimestampReading["readAs"]): AnalysisResult {
  const lines = src.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Paste one timestamp per line, as a number or an ISO 8601 string. Kafka record timestamps are milliseconds since the epoch.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  let failed = 0;

  for (const [i, line] of lines.entries()) {
    const reading = readTimestamp(line, forced);
    if (!reading) {
      failed += 1;
      findings.push({
        id: "KAFKA_TS_UNREADABLE",
        severity: "medium",
        lens: "validity",
        title: `Cannot read "${line.slice(0, 40)}" as a timestamp`,
        resource: `line ${i + 1}`,
        line: i + 1,
        detail: "Expected an integer number of seconds, milliseconds, microseconds or nanoseconds, or an ISO 8601 date.",
        fix: "Use the selector to state the unit if the value is ambiguous.",
      });
      continue;
    }

    findings.push({
      id: reading.sentinel ? "KAFKA_TS_SENTINEL" : "KAFKA_TS_READING",
      severity: "info",
      lens: "validity",
      title: reading.sentinel
        ? `${line} is a sentinel, not a time`
        : `${line} read as ${reading.readAs} is ${reading.iso}`,
      resource: `line ${i + 1}`,
      line: i + 1,
      detail: reading.sentinel
        ? reading.sentinel
        : `${reading.ms} ms since the epoch, which is what Kafka stores in the record. ${
            reading.detected
              ? `The unit was inferred from the digit count. A seconds value read as milliseconds lands in 1970, which looks like a plausible bug rather than an impossible date, so it is the one worth checking.`
              : "The unit was stated rather than inferred."
          }`,
      fix: reading.sentinel
        ? "Nothing to convert."
        : "Kafka record timestamps are always milliseconds. Anything else is a conversion on the way in.",
    });
  }

  findings.push({
    id: "KAFKA_TS_TYPE",
    severity: "info",
    lens: "validity",
    title: "A record timestamp means one of two completely different things",
    resource: "log.message.timestamp.type",
    detail:
      "With CreateTime, which is the default, the timestamp is whatever the producer set, so it can be any value including one in the future and it is not monotonic across a partition. With LogAppendTime the broker overwrites it on append, which makes it monotonic and destroys the producer's own timing. A topic can be switched between them and existing records keep whichever they were written with, so one partition can hold both.",
    fix: "Check the topic's message.timestamp.type before treating a timestamp as either event time or ingestion time.",
  });

  return {
    verdict:
      failed > 0
        ? { ok: false, title: `${failed} of ${lines.length} could not be read`, detail: "The rest are converted below." }
        : {
            ok: true,
            title: `${lines.length} timestamp${lines.length === 1 ? "" : "s"} converted`,
            detail: "Kafka stores record timestamps as milliseconds since the epoch. The reading of each input is shown, because a bare number is ambiguous between four units.",
          },
    findings,
  };
}

/** `.properties` to YAML as a workbench analyzer. */
export function analyzeKafkaPropertiesToYaml(src: string, opts: YamlOptions): AnalysisResult {
  const { yaml, entries } = propertiesToYaml(src, opts);
  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Paste a Kafka .properties file. Every value is quoted in the output, because a ConfigMap and a Strimzi config block are both string maps.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const parsed = parseProperties(src);

  if (parsed.hadBom) {
    findings.push({
      id: "KAFKA_YAML_BOM",
      severity: "high",
      lens: "validity",
      title: "The input started with a byte order mark, which has been stripped",
      resource: "line 1",
      line: 1,
      detail: "Java reads a .properties file as ISO-8859-1, so the mark becomes three characters glued to the first key and that setting is silently not the one the client reads. The conversion below is of what you meant.",
      fix: "Save the source file as UTF-8 without a byte order mark.",
    });
  }

  if (parsed.duplicates.length > 0) {
    findings.push({
      id: "KAFKA_YAML_DUPLICATES",
      severity: "medium",
      lens: "validity",
      title: `${parsed.duplicates.length} key${parsed.duplicates.length === 1 ? " appears" : "s appear"} more than once`,
      resource: parsed.duplicates.join(", "),
      detail: "Last one wins in a properties file, and a YAML mapping cannot hold a duplicate key at all. The output keeps the effective value, which is the last.",
      fix: "Remove the earlier occurrences in the source so the intent is visible there too.",
    });
  }

  if (opts.shape === "strimzi") {
    const forbidden = entries.filter((e) => STRIMZI_FORBIDDEN.includes(e.key));
    if (forbidden.length > 0) {
      findings.push({
        id: "KAFKA_YAML_STRIMZI_FORBIDDEN",
        severity: "critical",
        lens: "validity",
        title: `${forbidden.length} setting${forbidden.length === 1 ? " is" : "s are"} managed by Strimzi and rejected in spec.kafka.config`,
        resource: forbidden.map((e) => e.key).join(", "),
        detail:
          "Strimzi owns the listeners, the node identity, the storage paths and the authorizer, because it generates them from the Kafka resource. Including them makes the operator reject the resource, and the message names the setting rather than explaining why.",
        fix: "Remove them from the config block and express the same intent through the Kafka resource's own fields: spec.kafka.listeners, spec.kafka.storage and spec.kafka.authorization.",
      });
    }
  }

  findings.push({
    id: "KAFKA_YAML_QUOTED",
    severity: "info",
    lens: "validity",
    title: "Every value is quoted, with no exceptions",
    resource: `${entries.length} settings`,
    detail:
      "A ConfigMap and a Strimzi config block are both string maps, so an unquoted 8080 becomes an integer and true becomes a boolean, and the API server rejects the resource with a Go unmarshalling error that never names the key. Deciding case by case which values look like strings already is how that error gets shipped.",
    fix: "Leave the quoting alone.",
  });

  if (opts.shape === "plain" || opts.shape === "strimzi") {
    findings.push({
      id: "KAFKA_YAML_FLAT_KEYS",
      severity: "info",
      lens: "validity",
      title: "Dotted keys stay flat rather than becoming nested maps",
      resource: "key shape",
      detail:
        "num.partitions is one key whose name contains dots, not a path into a num mapping. Nesting it produces a completely different configuration that Kafka and Strimzi both ignore, and it is the single most common mistake in converting a properties file to YAML by hand.",
      fix: "Keep the keys as written.",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${entries.length} setting${entries.length === 1 ? "" : "s"} converted`,
      detail: `Emitted as ${opts.shape === "configmap" ? "a ConfigMap holding the whole file in one key" : opts.shape === "strimzi" ? "a Strimzi Kafka resource config block" : "a flat YAML mapping"}.`,
    },
    findings,
    formatted: yaml,
    formattedLabel: opts.shape === "configmap" ? "ConfigMap" : opts.shape === "strimzi" ? "Strimzi Kafka resource" : "YAML",
    formattedApply: false,
  };
}

/** The analyzer shape, so the predictor can be a workbench tool. */
export function analyzeStreamsTopics(applicationId: string, storesAndRepartitions: string): AnalysisResult {
  const appId = applicationId.trim();
  if (appId === "") {
    return {
      verdict: { ok: false, title: "No application.id", detail: "Every internal topic name starts with it, so nothing can be predicted without it." },
      findings: [],
    };
  }

  // One name per line. A trailing `!` marks a repartition rather than a store,
  // because the two are named differently and the caller knows which is which.
  const names = storesAndRepartitions.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const stores = names.filter((n) => !n.endsWith("!")).map((n) => n.replace(/!$/, ""));
  const repartitions = names.filter((n) => n.endsWith("!")).map((n) => n.replace(/!$/, ""));

  const topics = streamsInternalTopics(appId, stores, repartitions);
  if (topics.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No stores or repartitions given",
        detail: "Add one state store or repartition name per line. A trailing exclamation mark marks a repartition topic rather than a state store.",
      },
      findings: [],
    };
  }

  return {
    verdict: {
      ok: true,
      title: `${topics.length} internal topic${topics.length === 1 ? "" : "s"} for ${appId}`,
      detail: "Every name is fully determined by application.id, so these can be created in advance with the right replication factor, cleanup policy and ACLs instead of being auto-created at runtime with the broker defaults.",
    },
    findings: streamsTopicFindings(appId, topics, 3),
    formatted: topics.map((t) => t.name).join("\n"),
    formattedLabel: "Internal topic names",
    formattedApply: false,
    formattedNote:
      "Create these with cleanup.policy=compact for a changelog and delete for a repartition, at replication factor 3. Grant the Streams principal a prefixed ACL on application.id rather than naming each one.",
  };
}
