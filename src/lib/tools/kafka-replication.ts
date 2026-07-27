// How many brokers can you lose before Kafka stops accepting writes, and how
// many before it loses one it already accepted.
//
// The reason this page exists is that the answer is not in any one file. Three
// settings decide it and they are owned by different people:
//
//   replication.factor      cluster or topic, set by whoever runs Kafka
//   min.insync.replicas     cluster or topic, set by whoever runs Kafka
//   acks                    producer, set in application code
//
// Neither party sees the other's value. The platform team sets
// min.insync.replicas=2 and considers durability handled; the application ships
// acks=1 and considers durability handled; the combination replicates nothing
// it can promise, and every config file involved looks correct on its own. That
// is also why the failure is invisible in review: there is no single document to
// review.
//
// The arithmetic, which is small and exact:
//
//   acks=all, replication.factor r, min.insync.replicas m
//     a write is acknowledged only while at least m replicas are in sync, so
//     writes survive r - m broker failures and are refused at r - m + 1 with
//     NotEnoughReplicasException. An acknowledged write is on at least m
//     replicas, so it survives the permanent loss of m - 1 of them.
//
//   acks=1
//     the leader alone acknowledges. min.insync.replicas is not consulted at
//     all: it is only enforced for acks=all and acks=-1. So writes survive
//     r - 1 failures and an acknowledged write survives 0 permanent losses,
//     whatever m says. This is the most common real data-loss configuration,
//     precisely because m is set and everyone assumes it is doing something.
//
//   acks=0
//     the producer does not wait for anything. There is no acknowledgement to
//     lose, so messages go missing with no broker failure at all.
//
// Two traps come straight out of that first line and are worth naming, because
// both are reached by trying to be safe:
//
//   m = r   tolerates zero failures. RF=3 with min.insync.replicas=3 means a
//           single broker restart, including a routine rolling upgrade, refuses
//           every write to that topic. RF=3 with m=2 is the standard answer.
//   m > r   no write can ever be accepted. The topic is write-dead from the
//           moment it is created.
//
// What the numbers here deliberately do NOT model:
//
//   - The ISR is assumed full at r. A follower that falls behind
//     replica.lag.time.max.ms leaves the ISR with no broker failing at all,
//     which moves every row of the table up by one. Said in the output rather
//     than silently assumed away.
//   - Replica placement. `brokers` is a count, not a topology, so a rack or AZ
//     loss is only reported when the visitor supplies a rack count.
//   - Disk state. "Survives a failure" here means the data is still on a broker
//     that will come back. A lost disk is a permanent loss and is counted as
//     one.
//
// `brokers` and `racks` are inputs to this page, not Kafka settings. They are
// read from the same paste because a properties file is what people have to
// hand, and the output labels them as ours rather than Kafka's.

import type { AnalysisResult, Finding } from "./findings";
import type { Diagram } from "./diagram";
import {
  parseProperties,
  valueOf,
  numberOf,
  booleanOf,
  type PropertiesParseResult,
} from "./kafka-properties";

/** What the producer waits for. `acks=-1` is a synonym for `all`. */
export type AcksMode = "all" | "leader" | "none";

export interface Tolerance {
  /** Broker failures survived with writes still being accepted. */
  writeFailures: number;
  /** Permanent broker losses survived with every acknowledged write intact. */
  dataFailures: number;
  /** Replicas an acknowledged write is guaranteed to be on. */
  committedCopies: number;
  /** False when no write can ever be accepted, which happens when m > r. */
  everWritable: boolean;
}

/**
 * Kafka's replication factor is stored in a short, so 32767 is the ceiling and
 * anything above it is rejected by the broker rather than being merely absurd.
 */
export const MAX_REPLICATION_FACTOR = 32767;

/**
 * The whole answer, in nine lines.
 *
 * Exported separately from the analyzer so the numbers can be asserted directly
 * rather than through a findings list. Every case in the header comment is a
 * test against this function.
 */
export const computeTolerance = (
  replicationFactor: number,
  minInsync: number,
  acks: AcksMode,
): Tolerance => {
  const rf = Number.isFinite(replicationFactor) ? Math.floor(replicationFactor) : 0;
  // Kafka's own floor for min.insync.replicas is 1, and an absent value is 1,
  // so a caller passing 0 or a negative is normalised rather than believed.
  const min = Number.isFinite(minInsync) ? Math.max(Math.floor(minInsync), 1) : 1;

  if (acks !== "all") {
    // min.insync.replicas is only enforced for acks=all and acks=-1. Reading it
    // here would be the same mistake the page exists to catch.
    return {
      writeFailures: Math.max(rf - 1, 0),
      dataFailures: 0,
      committedCopies: acks === "leader" ? 1 : 0,
      everWritable: rf >= 1,
    };
  }

  const everWritable = rf >= 1 && min <= rf;
  return {
    writeFailures: everWritable ? rf - min : 0,
    dataFailures: everWritable ? min - 1 : 0,
    committedCopies: everWritable ? min : 0,
    everWritable,
  };
};

/** Whether a write is accepted after `down` brokers holding a replica fail. */
export const writesAcceptedAfter = (
  down: number,
  replicationFactor: number,
  minInsync: number,
  acks: AcksMode,
): boolean => {
  if (down >= replicationFactor) return false;
  if (acks !== "all") return true;
  return replicationFactor - down >= Math.max(minInsync, 1);
};

// --- reading the config ------------------------------------------------------

const RF_KEYS = ["replication.factor", "default.replication.factor"] as const;

/**
 * Keys that only ever appear in a *producer* config. Their presence is how the
 * tool tells "acks is missing from the producer config you pasted" apart from
 * "you pasted a broker config, so the producer half is somewhere else". Those
 * are different findings with different fixes, and `bootstrap.servers` cannot
 * separate them because every client has it.
 */
const PRODUCER_KEYS = [
  "acks",
  "enable.idempotence",
  "linger.ms",
  "batch.size",
  "buffer.memory",
  "compression.type",
  "delivery.timeout.ms",
  "key.serializer",
  "value.serializer",
  "max.in.flight.requests.per.connection",
  "retries",
  "transactional.id",
];

/** Every key this tool reads, so "nothing relevant here" can be said honestly. */
const READ_KEYS = [
  ...RF_KEYS,
  "min.insync.replicas",
  "acks",
  "enable.idempotence",
  "unclean.leader.election.enable",
  "retries",
  "offsets.topic.replication.factor",
  "transaction.state.log.replication.factor",
  "transaction.state.log.min.isr",
  "brokers",
  "broker.count",
  "racks",
];

/**
 * The words this file pluralises that do not take a bare "s". Without these the
 * output said "0 permanent losss" and "2 copys", which is exactly the kind of
 * detail that makes a reader stop trusting the numbers next to it.
 */
const IRREGULAR_PLURALS: Record<string, string> = {
  copy: "copies",
  property: "properties",
  "permanent loss": "permanent losses",
};

const plural = (n: number, word: string): string =>
  `${n} ${n === 1 ? word : (IRREGULAR_PLURALS[word] ?? `${word}s`)}`;

const lineOf = (parsed: PropertiesParseResult, key: string): number | undefined =>
  parsed.effective.get(key)?.line;

/**
 * A count, validated the way Kafka's own ConfigDef would validate it.
 *
 * Strict on purpose: `min.insync.replicas=two` is not 2 and is not absent, it is
 * a broker that will not start. Reading it as a number would hide the actual
 * fault, and treating it as absent would apply the default and print a
 * confident tolerance for a cluster that is down.
 */
const readCount = (
  parsed: PropertiesParseResult,
  key: string,
  max: number,
  findings: Finding[],
): number | undefined => {
  const entry = parsed.effective.get(key);
  if (!entry) return undefined;

  // numberOf accepts a decimal, because plenty of Kafka settings are one. These
  // are not: Kafka parses them with Integer.parseInt, which refuses "3.0" as
  // firmly as it refuses "three". Checking the written form rather than the
  // parsed value is what catches that, since Number("3.0") is an integer.
  const written = (valueOf(parsed, key) ?? "").trim();
  const n = numberOf(parsed, key);
  if (!/^[+-]?\d+$/.test(written) || n === undefined || !Number.isInteger(n) || n < 1 || n > max) {
    findings.push({
      id: "KAFKA_REPL_INVALID_NUMBER",
      severity: "critical",
      lens: "validity",
      title: `${key} is not a whole number between 1 and ${max}`,
      resource: key,
      line: entry.line,
      detail: `Kafka validates this value before anything uses it, so the effect is not a bad guarantee, it is a refusal: the broker fails to start, or topic creation is rejected with a ConfigException naming this key. The value read was "${entry.value}".`,
      fix: `Set ${key} to a whole number between 1 and ${max}. ${max === MAX_REPLICATION_FACTOR ? "The ceiling is 32767 because the replication factor is a short." : ""}`.trim(),
      evidence: entry.raw.trim(),
    });
    return undefined;
  }
  return n;
};

/** A boolean, with Kafka's behaviour rather than Java's `Boolean.parseBoolean`. */
const readBoolean = (
  parsed: PropertiesParseResult,
  key: string,
  findings: Finding[],
): boolean | undefined => {
  const entry = parsed.effective.get(key);
  if (!entry) return undefined;

  const value = booleanOf(parsed, key);
  if (value === undefined) {
    // Kafka's ConfigDef does not fall back to false for an unrecognised
    // boolean the way `Boolean.parseBoolean` does. It throws
    // "Expected value to be either true or false", so the broker does not
    // start and the config is never in effect at all.
    findings.push({
      id: "KAFKA_REPL_INVALID_BOOLEAN",
      severity: "critical",
      lens: "validity",
      title: `${key} is neither true nor false`,
      resource: key,
      line: entry.line,
      detail: `Kafka rejects anything but true or false for a boolean setting, so this is a startup failure rather than a value read as false. The value read was "${entry.value}".`,
      fix: `Use ${key}=true or ${key}=false.`,
      evidence: entry.raw.trim(),
    });
  }
  return value;
};

interface AcksRead {
  mode?: AcksMode;
  /** How the mode was arrived at, which is what makes an absent acks honest. */
  source: "explicit" | "idempotence-on" | "idempotence-off" | "unknown";
  /** The literal value, for the inputs table. */
  raw?: string;
}

/**
 * Resolve acks, including the case where it is absent.
 *
 * Kafka 3.0 changed the producer defaults: `enable.idempotence` became true by
 * default, and idempotence forces acks=all. So an absent acks means acks=all on
 * a 3.0 or newer client and acks=1 on an older one. There is no way to tell
 * which from a properties file, so this reports "unknown" and the caller shows
 * both answers rather than picking one and being wrong half the time.
 *
 * An explicit `enable.idempotence` settles it in either direction, because that
 * setting has forced acks=all since it was introduced in 0.11.
 */
const readAcks = (
  parsed: PropertiesParseResult,
  idempotence: boolean | undefined,
  findings: Finding[],
): AcksRead => {
  const entry = parsed.effective.get("acks");
  const raw = valueOf(parsed, "acks");

  if (entry && raw !== undefined && raw.trim() !== "") {
    const text = raw.trim();
    const lower = text.toLowerCase();
    const mode: AcksMode | undefined =
      lower === "all" || text === "-1"
        ? "all"
        : text === "1"
          ? "leader"
          : text === "0"
            ? "none"
            : undefined;

    if (mode === undefined) {
      findings.push({
        id: "KAFKA_REPL_INVALID_ACKS",
        severity: "critical",
        lens: "validity",
        title: `acks="${text}" is not a value the producer accepts`,
        resource: "acks",
        line: entry.line,
        detail:
          "The only accepted values are all, -1, 0 and 1. Anything else fails validation when the producer is constructed, so the application does not start rather than producing with a weaker guarantee.",
        fix: "Use acks=all for durability. acks=-1 is the same thing spelled numerically.",
        evidence: entry.raw.trim(),
      });
      return { source: "explicit", raw: text };
    }

    // Kafka validates acks against the exact strings all, -1, 0 and 1, so the
    // casing matters even though the intent is obvious. Reported as a medium
    // rather than a refusal because the arithmetic below is unaffected and the
    // exact validator behaviour has moved between client versions.
    if (lower === "all" && text !== "all") {
      findings.push({
        id: "KAFKA_REPL_ACKS_CASE",
        severity: "medium",
        lens: "validity",
        title: `acks is spelled "${text}", not "all"`,
        resource: "acks",
        line: entry.line,
        detail:
          "The producer validates acks against a fixed list of exact strings: all, -1, 0 and 1. A different casing is not normalised first, so this is read as an invalid value rather than as all.",
        fix: "Write acks=all in lower case.",
        evidence: entry.raw.trim(),
      });
    }

    return { source: "explicit", mode, raw: text };
  }

  if (idempotence === true) return { source: "idempotence-on", mode: "all" };
  if (idempotence === false) return { source: "idempotence-off", mode: "leader" };
  return { source: "unknown" };
};

// --- the table ---------------------------------------------------------------

/** Rows past this point say nothing new and push the summary off the screen. */
const MAX_TABLE_ROWS = 8;

const toleranceTable = (
  rf: number,
  min: number,
  acks: AcksMode,
  indent = "  ",
): string[] => {
  const t = computeTolerance(rf, min, acks);
  const rows: string[] = [
    `${indent}${"down".padEnd(7)}${"writes".padEnd(38)}acknowledged writes`,
  ];

  const last = Math.min(rf, MAX_TABLE_ROWS);
  for (let down = 0; down <= last; down += 1) {
    const writes = !writesAcceptedAfter(down, rf, min, acks)
      ? down >= rf
        ? "refused: no replica left"
        : "refused: NotEnoughReplicasException"
      : acks === "none"
        ? "sent, never confirmed"
        : "accepted";

    const data =
      acks === "none"
        ? "never guaranteed"
        : !t.everWritable
          ? // No write is ever accepted, so there is nothing acknowledged to be
            // at risk. Saying "at risk" here would imply data exists.
            "none acknowledged"
          : down < t.committedCopies
            ? "safe"
            : "at risk";

    rows.push(`${indent}${String(down).padEnd(7)}${writes.padEnd(38)}${data}`);
  }

  if (rf > last) {
    rows.push(`${indent}...    (${rf - last} further rows say the same thing)`);
  }

  return rows;
};

const summaryLines = (
  rf: number,
  min: number,
  acks: AcksMode,
  indent = "  ",
): string[] => {
  const t = computeTolerance(rf, min, acks);
  if (!t.everWritable) {
    return [
      `${indent}no write is ever accepted: min.insync.replicas=${min} cannot be met by ${plural(rf, "replica")}`,
    ];
  }
  return [
    `${indent}writes stop at ${plural(t.writeFailures + 1, "simultaneous failure")}`,
    acks === "none"
      ? `${indent}nothing is acknowledged, so nothing is guaranteed: messages are lost with no failure at all`
      : `${indent}an acknowledged write is on ${plural(t.committedCopies, "replica")}, so it survives ${plural(t.dataFailures, "permanent loss")}`,
  ];
};

// --- the analyzer ------------------------------------------------------------

export const analyzeKafkaReplication = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste the lines that decide this: replication.factor and min.insync.replicas from the broker or topic config, and acks from the producer config. They usually live in different files owned by different people, which is the reason this page exists. Add brokers=N to have the broker count checked too.",
      },
      findings: [],
    };
  }

  const parsed = parseProperties(src);
  const findings: Finding[] = [];

  if (!READ_KEYS.some((key) => parsed.effective.has(key))) {
    return {
      verdict: {
        ok: false,
        title: "No replication settings found",
        detail: `Read ${plural(parsed.entries.length, "property")} and none of them was replication.factor, min.insync.replicas, acks or unclean.leader.election.enable. Paste from both sides: the broker or topic config for the first two, and the producer config for acks.`,
      },
      findings: [],
    };
  }

  // A duplicate key is last-wins in Java and silent, so two acks lines in one
  // file is a real and invisible way to ship the wrong guarantee.
  for (const key of parsed.duplicates) {
    if (!READ_KEYS.includes(key)) continue;
    findings.push({
      id: "KAFKA_REPL_DUPLICATE_KEY",
      severity: "medium",
      lens: "validity",
      title: `${key} is set more than once`,
      resource: key,
      line: lineOf(parsed, key),
      detail: `Java's Properties.load takes the last value silently, so the earlier line is dead and nothing warns about it. The value in effect is "${valueOf(parsed, key)}".`,
      fix: `Delete every ${key} line but the one you meant.`,
    });
  }

  // --- the three settings ---------------------------------------------------

  const rfKey = RF_KEYS.find((key) => parsed.effective.has(key));
  const rf = rfKey ? readCount(parsed, rfKey, MAX_REPLICATION_FACTOR, findings) : undefined;
  const minRaw = readCount(parsed, "min.insync.replicas", MAX_REPLICATION_FACTOR, findings);
  const minSet = parsed.effective.has("min.insync.replicas");
  const min = minRaw ?? 1;
  // Present but unusable is not the same as absent. Applying the default of 1 to
  // a value Kafka would reject would print a confident tolerance for a broker
  // that does not start, so no table is drawn in that case.
  const minInvalid = minSet && minRaw === undefined;

  const idempotence = readBoolean(parsed, "enable.idempotence", findings);
  const acks = readAcks(parsed, idempotence, findings);
  const unclean = readBoolean(parsed, "unclean.leader.election.enable", findings);

  const brokerKey = parsed.effective.has("brokers")
    ? "brokers"
    : parsed.effective.has("broker.count")
      ? "broker.count"
      : undefined;
  const brokers = brokerKey ? readCount(parsed, brokerKey, 1_000_000, findings) : undefined;
  const racks = parsed.effective.has("racks")
    ? readCount(parsed, "racks", 1_000_000, findings)
    : undefined;

  const hasProducerConfig = PRODUCER_KEYS.some((key) => parsed.effective.has(key));

  // --- acks findings --------------------------------------------------------

  if (acks.source === "unknown") {
    findings.push(
      hasProducerConfig
        ? {
            id: "KAFKA_REPL_ACKS_ABSENT",
            severity: "high",
            lens: "reliability",
            title: "acks is not set, so what it means depends on the client version",
            resource: "acks",
            detail:
              "Kafka 3.0 turned enable.idempotence on by default, and idempotence forces acks=all. An absent acks is therefore acks=all on a 3.0 or newer Java client and acks=1 on anything older, including most librdkafka-based clients pinned to an older default. Those two are a different durability guarantee, and nothing in this file says which one you have.",
            fix: "Set acks=all explicitly. A guarantee that changes when somebody bumps a client library is not a guarantee.",
          }
        : {
            id: "KAFKA_REPL_NO_PRODUCER_CONFIG",
            severity: "medium",
            lens: "reliability",
            title: "No producer config here, so half the answer is missing",
            resource: "acks",
            detail:
              "replication.factor and min.insync.replicas are only two thirds of the guarantee. The third is acks, which lives in application code and is owned by whoever writes the producer, so a broker or topic config on its own cannot tell you whether writes are durable. With acks=1 the min.insync.replicas set here is not consulted at all.",
            fix: "Paste the producer's acks line alongside this config, or ask the team that owns the producer what it is set to.",
          },
    );
  }

  if (acks.mode === "leader") {
    findings.push({
      id: "KAFKA_REPL_ACKS_LEADER_ONLY",
      // Critical when a durability guarantee has actually been claimed
      // elsewhere in the config, because then the setup reads as safe to
      // everyone who looks at either half of it.
      severity: minSet && min >= 2 ? "critical" : "high",
      lens: "reliability",
      title:
        minSet && min >= 2
          ? `acks=1 means min.insync.replicas=${min} is never consulted`
          : "acks=1 means the leader alone acknowledges the write",
      resource: "acks",
      line: lineOf(parsed, "acks"),
      detail:
        "min.insync.replicas is only enforced for acks=all and acks=-1. With acks=1 the leader answers as soon as the message is in its own log, before any follower has it, so a leader that fails in that window takes the message with it and the producer has already been told it succeeded. This is the most common real data-loss configuration in Kafka, because min.insync.replicas is usually set and everyone assumes it is doing something.",
      fix: "Set acks=all in the producer. That is the change that makes min.insync.replicas mean anything, and it costs one round trip to the nearest follower.",
    });
  }

  if (acks.mode === "none") {
    findings.push({
      id: "KAFKA_REPL_ACKS_NONE",
      severity: "critical",
      lens: "reliability",
      title: "acks=0 is fire and forget",
      resource: "acks",
      line: lineOf(parsed, "acks"),
      detail:
        "The producer does not wait for any response, so it cannot retry and cannot report a failure. Messages are lost when a broker is restarting, when a leader moves, or when a connection drops, with no broker failure at all, and replication.factor and min.insync.replicas have no bearing on it.",
      fix: "Set acks=all unless you are shipping metrics you are content to lose. There is no middle setting that keeps the throughput and adds a guarantee.",
    });
  }

  if (idempotence === true && acks.mode !== undefined && acks.mode !== "all") {
    findings.push({
      id: "KAFKA_REPL_IDEMPOTENCE_CONFLICT",
      severity: "critical",
      lens: "validity",
      title: `enable.idempotence=true cannot be combined with acks=${acks.raw}`,
      resource: "enable.idempotence",
      line: lineOf(parsed, "enable.idempotence"),
      detail:
        "The idempotent producer requires acks=all, because it deduplicates by sequence number against the replicas. Asking for both throws a ConfigException when the producer is constructed, so the application fails to start rather than running with either setting.",
      fix: "Set acks=all, or set enable.idempotence=false and accept duplicates on retry.",
    });
  }

  if (idempotence === false && acks.mode === "all") {
    const retries = numberOf(parsed, "retries");
    findings.push({
      id: "KAFKA_REPL_IDEMPOTENCE_OFF",
      severity: "low",
      lens: "reliability",
      title: "enable.idempotence=false, so a retry can duplicate or reorder",
      resource: "enable.idempotence",
      line: lineOf(parsed, "enable.idempotence"),
      detail: `acks=all protects against losing a write, not against writing it twice: a produce that succeeds on the broker and times out on the client is retried and appended again.${retries !== undefined && retries > 0 ? ` retries=${retries} makes that path live.` : ""} With more than one request in flight, a retry can also land after a later batch, so the partition order changes.`,
      fix: "Leave enable.idempotence at its default of true. It costs nothing and is what makes a retry safe.",
    });
  }

  if (acks.mode === "all" && numberOf(parsed, "retries") === 0) {
    findings.push({
      id: "KAFKA_REPL_NO_RETRIES",
      severity: "medium",
      lens: "reliability",
      title: "retries=0 ends the guarantee at the client",
      resource: "retries",
      line: lineOf(parsed, "retries"),
      detail:
        "NotEnoughReplicasException and a leader election are both transient and both are retried away by default. With retries=0 the send fails once and the message is only kept if the application code catches that and does something with it, which is usually a log line.",
      fix: "Leave retries at its default and bound the attempt with delivery.timeout.ms instead. That is the setting that decides how long the producer keeps trying.",
    });
  }

  // --- replication factor and min.insync.replicas ---------------------------

  if (rf !== undefined && minRaw !== undefined && minRaw > rf) {
    findings.push({
      id: "KAFKA_REPL_MIN_ISR_ABOVE_RF",
      severity: "critical",
      lens: "reliability",
      title: `min.insync.replicas=${minRaw} is higher than replication.factor=${rf}`,
      resource: "min.insync.replicas",
      line: lineOf(parsed, "min.insync.replicas"),
      detail:
        "There are not enough replicas in existence to satisfy this, so no acks=all write is ever accepted, even with every broker healthy. The topic is created without complaint and the first produce fails with NotEnoughReplicasException. Nothing degrades: it never worked.",
      fix: `Set min.insync.replicas to ${Math.max(rf - 1, 1)} or lower, or raise replication.factor to at least ${minRaw}. For replication.factor=3 the standard answer is 2.`,
    });
  }

  if (
    rf !== undefined &&
    rf >= 2 &&
    minRaw !== undefined &&
    minRaw === rf &&
    acks.mode !== "leader" &&
    acks.mode !== "none"
  ) {
    findings.push({
      id: "KAFKA_REPL_MIN_ISR_EQUALS_RF",
      severity: "high",
      lens: "reliability",
      title: `min.insync.replicas=${minRaw} equals replication.factor, so zero failures are tolerated`,
      resource: "min.insync.replicas",
      line: lineOf(parsed, "min.insync.replicas"),
      detail: `Every replica must be in sync for a write to be accepted, so one broker restarting refuses every acks=all write to this topic with NotEnoughReplicasException. That includes a routine rolling upgrade, and it includes a follower simply falling behind, which drops it out of the ISR with no broker failing at all. This setting is usually reached for as extra safety and it converts a survivable event into an outage.`,
      fix: `Set min.insync.replicas=${rf - 1}. With replication.factor=${rf} that keeps ${plural(rf - 1, "copy")} of every acknowledged write and still tolerates one broker being down.`,
    });
  }

  if (
    rf !== undefined &&
    rf >= 2 &&
    min === 1 &&
    !minInvalid &&
    acks.mode !== "leader" &&
    acks.mode !== "none"
  ) {
    findings.push({
      id: "KAFKA_REPL_MIN_ISR_ONE",
      severity: "high",
      lens: "reliability",
      title: minSet
        ? "min.insync.replicas=1 lets acks=all commit on the leader alone"
        : "min.insync.replicas is not set, so it defaults to 1",
      resource: "min.insync.replicas",
      line: lineOf(parsed, "min.insync.replicas"),
      detail: `acks=all waits for every replica that is currently in sync, not for replication.factor of them. While the cluster is healthy that is all ${rf}, which is why this looks fine in testing. The moment a follower falls behind, the ISR shrinks to one and the same producer keeps getting successful acknowledgements for writes that exist on a single broker: the guarantee weakens exactly when it is needed.`,
      fix: `Set min.insync.replicas=${Math.max(rf - 1, 1)} at the topic or the broker. It is the floor that stops the ISR shrinking silently under you.`,
    });
  }

  if (rf === 1) {
    findings.push({
      id: "KAFKA_REPL_RF_ONE",
      // A single-broker cluster has no other legal value, so calling it
      // critical there would be a false positive on a config that could not be
      // written any other way.
      severity: brokers === 1 ? "high" : "critical",
      lens: "reliability",
      title: "replication.factor=1 means one copy of the data",
      resource: rfKey ?? "replication.factor",
      line: rfKey ? lineOf(parsed, rfKey) : undefined,
      detail:
        "There is no follower, so no acks setting can help: the partition is unavailable for reads and writes while its broker is down, including during a routine rolling restart, and it is gone permanently if that broker loses its disk. Consumers see the partition disappear rather than an error they can retry.",
      fix:
        brokers === 1
          ? "Nothing to change on a single broker, which is the point: this config cannot be copied to a real cluster as it stands. Set replication.factor=3 there."
          : "Set replication.factor=3 and min.insync.replicas=2. Existing topics need a partition reassignment, which kafka-reassign-partitions does online.",
    });
  }

  if (rf !== undefined && brokers !== undefined && rf > brokers) {
    findings.push({
      id: "KAFKA_REPL_RF_ABOVE_BROKERS",
      severity: "critical",
      lens: "validity",
      title: `replication.factor=${rf} with only ${plural(brokers, "broker")}`,
      resource: rfKey ?? "replication.factor",
      line: rfKey ? lineOf(parsed, rfKey) : undefined,
      detail:
        "Two replicas of the same partition are never placed on one broker, so this cannot be satisfied. Topic creation fails outright with InvalidReplicationFactorException, and if it is default.replication.factor then every auto-created topic fails the same way.",
      fix: `Set replication.factor to ${brokers} or lower, or add brokers. Three replicas across three or more brokers is the usual target.`,
    });
  }

  if (unclean === true) {
    findings.push({
      id: "KAFKA_REPL_UNCLEAN_ELECTION",
      severity: "critical",
      lens: "reliability",
      title: "unclean.leader.election.enable=true discards committed messages",
      resource: "unclean.leader.election.enable",
      line: lineOf(parsed, "unclean.leader.election.enable"),
      detail:
        "When no in-sync replica is available, Kafka is allowed to elect a replica that is behind. Everything the old leader had and the new one does not is dropped, and the log is truncated to match: acknowledged writes vanish with no error anywhere, and consumers that had read past that offset see it rewind. This overrides every other durability setting in this file, so acks=all and min.insync.replicas stop being guarantees and become preferences.",
      fix: "Set unclean.leader.election.enable=false, at the broker and on any topic that overrides it. The cost is that a partition with no in-sync replica stays offline until one returns, which is the correct trade for anything you cannot lose.",
    });
  }

  // --- internal topics ------------------------------------------------------
  //
  // The quickstart server.properties ships these at 1 so a single broker can
  // start, and that file is the ancestor of a great many production configs.
  // __consumer_offsets on one broker means every consumer group in the cluster
  // loses its position when that broker dies, which is a cluster-wide event
  // from a line nobody reads.
  for (const [key, topic, holds] of [
    [
      "offsets.topic.replication.factor",
      "__consumer_offsets",
      "every consumer group's committed position",
    ],
    [
      "transaction.state.log.replication.factor",
      "__transaction_state",
      "every open transaction",
    ],
  ] as const) {
    const value = numberOf(parsed, key);
    if (value !== 1) continue;
    findings.push({
      id: "KAFKA_REPL_INTERNAL_TOPIC_RF",
      severity: brokers === 1 ? "medium" : "high",
      lens: "reliability",
      title: `${key}=1 puts ${topic} on one broker`,
      resource: key,
      line: lineOf(parsed, key),
      detail: `${topic} holds ${holds}. At a replication factor of 1 it survives no broker failure, so losing one broker blocks or resets every consumer group in the cluster regardless of how well the data topics are replicated. It is the value in the single-broker quickstart config, which is how it reaches production.`,
      fix:
        brokers === 1
          ? `Fine on one broker, and the line to change first when this config moves to a real cluster: ${key}=3.`
          : `Set ${key}=3. It only takes effect when the topic is first created, so an existing cluster needs a reassignment.`,
    });
  }

  const txnRf = numberOf(parsed, "transaction.state.log.replication.factor");
  const txnMinIsr = numberOf(parsed, "transaction.state.log.min.isr");
  if (txnRf !== undefined && txnMinIsr !== undefined && txnMinIsr > txnRf) {
    findings.push({
      id: "KAFKA_REPL_TXN_MIN_ISR_ABOVE_RF",
      severity: "critical",
      lens: "reliability",
      title: `transaction.state.log.min.isr=${txnMinIsr} is higher than its replication factor of ${txnRf}`,
      resource: "transaction.state.log.min.isr",
      line: lineOf(parsed, "transaction.state.log.min.isr"),
      detail:
        "The transaction log is written with acks=all, so this is the same trap as a data topic with min.insync.replicas above its replication factor: no transaction can ever be committed. Every transactional producer fails on initTransactions.",
      fix: `Set transaction.state.log.min.isr to ${Math.max(txnRf - 1, 1)} or lower, or raise transaction.state.log.replication.factor to at least ${txnMinIsr}. The usual pair is 3 and 2.`,
    });
  }

  // --- racks ----------------------------------------------------------------

  if (rf !== undefined && rf >= 2 && !minInvalid) {
    if (racks !== undefined) {
      // Replicas are spread as evenly as the rack count allows, so the largest
      // rack holds ceil(r / racks) of them. That many failing at once is a rack
      // loss, and it is a single event rather than several.
      const worstRack = Math.ceil(rf / racks);
      const survivors = rf - worstRack;
      const t = computeTolerance(rf, min, acks.mode ?? "all");
      const writesSurvive = writesAcceptedAfter(worstRack, rf, min, acks.mode ?? "all");
      const dataSurvives = worstRack <= t.dataFailures;
      // With acks=1 or acks=0 a single failure already risks the data, so a rack
      // finding would be a second card about the same fault. The exception is
      // every replica sitting in one rack, which stops writes whatever acks says.
      const placementDecides = (acks.mode ?? "all") === "all" || survivors === 0;

      if (placementDecides && (!writesSurvive || !dataSurvives)) {
        findings.push({
          id: "KAFKA_REPL_RACK_LOSS",
          severity: "high",
          lens: "reliability",
          title: `${plural(rf, "replica")} across ${plural(racks, "rack")} does not survive losing a rack`,
          resource: "racks",
          line: lineOf(parsed, "racks"),
          detail: `Spread as evenly as ${racks} racks allow, one rack holds ${plural(worstRack, "replica")} of this partition and ${plural(survivors, "replica")} survive its loss. ${writesSurvive ? "" : "That is below min.insync.replicas, so writes are refused. "}${dataSurvives ? "" : `An acknowledged write is only guaranteed on ${plural(t.committedCopies, "replica")}, so all of its copies can be inside the rack that went. `}replication.factor counts copies, it does not describe the failure domain they sit in.`,
          fix: `Use at least ${rf} racks or availability zones, and set broker.rack on every broker so the assignment spreads replicas across them. Three replicas across three zones is the arrangement that survives one zone.`,
        });
      }
    } else {
      findings.push({
        id: "KAFKA_REPL_RACK_UNKNOWN",
        severity: "info",
        lens: "reliability",
        title: "Replica placement is not visible in a config file",
        resource: "broker.rack",
        detail: `Every number here counts replicas, not failure domains. Spread ${plural(rf, "replica")} over two racks and one rack holds ${Math.ceil(rf / 2)} of them, so losing that rack is ${Math.ceil(rf / 2)} failures at once rather than one, and the tolerance above does not describe it. Kafka only spreads replicas across racks when broker.rack is set on the brokers.`,
        fix: "Set broker.rack on every broker and keep at least as many racks or availability zones as your replication factor. Add racks=N to what you pasted here to have that arithmetic done.",
      });
    }
  }

  // --- what this cannot see -------------------------------------------------

  findings.push({
    id: "KAFKA_REPL_SCOPE",
    severity: "info",
    lens: "validity",
    title: "What this reads, and what it cannot",
    resource: "the pasted config",
    detail:
      "The table assumes the ISR is full at replication.factor. A follower that exceeds replica.lag.time.max.ms leaves the ISR with no broker failing, which moves every row up by one. A topic-level min.insync.replicas or unclean.leader.election.enable also overrides the broker default, and neither the override nor the current ISR is in a config file.",
    fix: "Check the live values with kafka-topics --describe and kafka-configs --describe --entity-type topics. --describe --under-min-isr-partitions names the partitions that are already refusing writes.",
  });

  // --- the worked answer ----------------------------------------------------

  const owner = {
    cluster: "cluster or topic, set by whoever runs Kafka",
    producer: "producer, set in application code",
    ours: "told to this page, not a Kafka setting",
  };

  const inputRows: Array<[string, string, string]> = [
    [
      rfKey ?? "replication.factor",
      rf !== undefined ? String(rf) : parsed.effective.has(rfKey ?? "") ? "invalid" : "not set",
      owner.cluster,
    ],
    [
      "min.insync.replicas",
      minRaw !== undefined
        ? String(minRaw)
        : minSet
          ? "invalid"
          : "not set, defaults to 1",
      owner.cluster,
    ],
    [
      "acks",
      acks.source === "explicit"
        ? (acks.raw ?? "invalid")
        : acks.source === "idempotence-on"
          ? "all, forced by enable.idempotence=true"
          : acks.source === "idempotence-off"
            ? "1, the default with idempotence off"
            : "not set, version dependent",
      owner.producer,
    ],
    [
      "unclean.leader.election.enable",
      unclean === undefined
        ? parsed.effective.has("unclean.leader.election.enable")
          ? "invalid"
          : "not set, defaults to false"
        : String(unclean),
      owner.cluster,
    ],
  ];
  if (brokers !== undefined) inputRows.push([brokerKey ?? "brokers", String(brokers), owner.ours]);
  if (racks !== undefined) inputRows.push(["racks", String(racks), owner.ours]);

  const keyWidth = Math.max(...inputRows.map(([key]) => key.length)) + 2;
  const valueWidth = Math.max(...inputRows.map(([, value]) => value.length)) + 2;

  const lines: string[] = ["WHAT WAS READ, AND WHO OWNS IT", ""];
  for (const [key, value, who] of inputRows) {
    lines.push(`  ${key.padEnd(keyWidth)}${value.padEnd(valueWidth)}${who}`);
  }

  lines.push("", "BROKER FAILURES TOLERATED", "");

  // An explicit acks that Kafka would reject is not an unknown acks: the
  // producer does not start at all, so there is no guarantee to work out and
  // drawing one of the two version-dependent tables would be an invention.
  const acksInvalid = acks.source === "explicit" && acks.mode === undefined;
  const computable = rf !== undefined && !minInvalid && !acksInvalid;

  // Which acks values the table is drawn for. An absent acks means two
  // different guarantees on two different client versions, so both are drawn
  // rather than one being chosen and presented as the answer.
  const scenarios: Array<{ heading?: string; acks: AcksMode }> =
    acks.mode === undefined
      ? [
          { heading: "if the client is Kafka 3.0 or newer and enable.idempotence is left alone, acks is all", acks: "all" },
          { heading: "if the client is older than 3.0, or enable.idempotence=false, acks is 1", acks: "leader" },
        ]
      : [{ acks: acks.mode }];

  if (!computable) {
    if (acksInvalid) {
      lines.push(
        `  Cannot be worked out: acks="${acks.raw}" is not a value the producer accepts,`,
        "  so it fails validation and no message is produced at all.",
        "",
        "  The accepted values are all, -1, 0 and 1.",
      );
    } else if (minInvalid) {
      lines.push(
        `  Cannot be worked out: min.insync.replicas="${valueOf(parsed, "min.insync.replicas")}" is not a`,
        "  whole number, so the broker or the topic config is rejected outright.",
        "",
        "  It is not read as the default of 1: nothing starts.",
      );
    } else {
      lines.push(
        `  Cannot be worked out: ${rfKey ? `${rfKey} is not a usable number` : "replication.factor is not in what you pasted"}.`,
        "",
        "  It is set per topic at creation time, and default.replication.factor covers",
        "  auto-created topics. Add replication.factor=3 to the paste, or read it with",
        "  kafka-topics --describe --topic your-topic.",
      );
    }
  } else if (rf !== undefined) {
    lines.push("  counted in brokers holding a replica of this partition", "");
    for (const scenario of scenarios) {
      if (scenario.heading) lines.push(`  ${scenario.heading}`, "");
      const indent = scenario.heading ? "    " : "  ";
      lines.push(...toleranceTable(rf, min, scenario.acks, indent));
      lines.push("", ...summaryLines(rf, min, scenario.acks, indent), "");
    }

    if (racks !== undefined) {
      const worstRack = Math.ceil(rf / racks);
      lines.push(
        "RACK OR ZONE LOSS",
        "",
        `  ${plural(rf, "replica")} across ${plural(racks, "rack")}: the largest rack holds ${plural(worstRack, "replica")},`,
        `  so losing it is ${plural(worstRack, "simultaneous failure")}, not one.`,
        "",
      );
    }
  }

  // --- verdict --------------------------------------------------------------

  const criticals = findings.filter((f) => f.severity === "critical").length;
  // A high finding fails the verdict as well as a critical one. Every high here
  // is either a durability guarantee that is not being kept or a cluster-wide
  // single point of failure, and a green banner over "__consumer_offsets is on
  // one broker" would be the tool contradicting itself.
  const highs = findings.filter((f) => f.severity === "high").length;
  // The pessimistic reading when acks is absent. A headline that assumes the
  // newer default would tell a team running an older client that they are safe.
  const worstAcks: AcksMode = acks.mode ?? "leader";
  const t = computable && rf !== undefined ? computeTolerance(rf, min, worstAcks) : undefined;

  const diagram: Diagram | undefined =
    rf !== undefined && t !== undefined && t.everWritable && worstAcks === "all"
      ? {
          start: "1 replica",
          end: plural(rf, "replica"),
          segments: [
            {
              label: `${t.committedCopies} must be in sync`,
              size: t.committedCopies,
              tone: "brand",
              title:
                "min.insync.replicas: a write is only acknowledged while at least this many replicas are in sync, and an acknowledged write is on this many",
            },
            ...(rf - t.committedCopies > 0
              ? [
                  {
                    label: `${rf - t.committedCopies} can fail`,
                    size: rf - t.committedCopies,
                    tone: "free" as const,
                    title: "Replicas that can be missing with writes still accepted",
                  },
                ]
              : []),
          ],
          caption: `replication.factor=${rf} drawn against min.insync.replicas=${min}. The grey part is the whole of your fault tolerance for writes: ${plural(t.writeFailures, "broker")} down and writes continue, one more and they stop.`,
        }
      : undefined;

  let title: string;
  let detail: string;

  if (acksInvalid) {
    title = `acks="${acks.raw}" is not a value the producer accepts`;
    detail = `The accepted values are all, -1, 0 and 1, so this producer fails validation when it is constructed rather than producing with a weaker guarantee. Nothing about replication.factor or min.insync.replicas applies until it is fixed.`;
  } else if (minInvalid) {
    title = `min.insync.replicas="${valueOf(parsed, "min.insync.replicas")}" is not a whole number`;
    detail =
      "Kafka rejects the value rather than falling back to the default of 1, so the broker fails to start or the topic config is refused. There is no tolerance to work out until it is a number.";
  } else if (t === undefined || rf === undefined) {
    title = "Not enough config to work out the tolerance";
    detail = `${rfKey ? `${rfKey} is not a usable number.` : "replication.factor is not in what you pasted, and it is the setting the whole calculation starts from."} Everything else that was visible has still been checked, and ${plural(findings.length, "finding")} follow.`;
  } else if (!t.everWritable) {
    title = "No write can ever be accepted";
    detail = `min.insync.replicas=${min} with replication.factor=${rf} cannot be satisfied by any healthy cluster, so every acks=all produce fails with NotEnoughReplicasException from the first message onwards.`;
  } else if (acks.mode === undefined) {
    const optimistic = computeTolerance(rf, min, "all");
    title = `Tolerates ${optimistic.writeFailures} or ${plural(t.writeFailures, "broker failure")}, depending on the client`;
    detail = `acks is not set, so it is all on a Kafka 3.0 or newer client and 1 on an older one. Read as acks=all: writes survive ${plural(optimistic.writeFailures, "failure")} and an acknowledged write is on ${plural(optimistic.committedCopies, "replica")}. Read as acks=1: writes survive ${plural(t.writeFailures, "failure")} and an acknowledged write can be lost by a single one.`;
  } else {
    title = `Tolerates ${plural(t.writeFailures, "broker failure")} before writes stop, ${t.dataFailures} before data can be lost`;
    detail = `replication.factor=${rf}, min.insync.replicas=${min}, acks=${acks.raw ?? (acks.mode === "all" ? "all" : acks.mode === "leader" ? "1" : "0")}. Writes are refused at ${plural(t.writeFailures + 1, "simultaneous failure")}${acks.mode === "all" ? " with NotEnoughReplicasException" : ""}, and an acknowledged write is guaranteed on ${plural(t.committedCopies, "replica")}.${unclean === true ? " unclean.leader.election.enable=true overrides all of it: committed messages can be discarded by a leader election." : ""}`;
  }

  const ok =
    t !== undefined &&
    t.everWritable &&
    t.writeFailures >= 1 &&
    t.dataFailures >= 1 &&
    unclean !== true &&
    acks.mode !== undefined &&
    criticals === 0 &&
    highs === 0;

  return {
    verdict: { ok, title, detail },
    findings,
    diagram,
    formatted: lines.join("\n"),
    formattedLabel: "The arithmetic",
    formattedNote:
      "Failures are counted in brokers holding a replica of this partition, and the table assumes the ISR is full at replication.factor: a follower falling behind leaves the ISR without any broker failing, which moves every row up by one. brokers and racks are inputs to this page rather than Kafka settings.",
    formattedApply: false,
  };
};
