// Kafka sizing arithmetic: disk, partitions, network and consumer catch-up.
//
// ## Why this is one module and four pages, not eight
//
// The roadmap carried eight separate calculators: partition count, disk and
// retention sizing, cluster sizing, consumer lag, throughput and bandwidth,
// replication traffic, batching, and segment sizing. Most of them are the same
// three multiplications asked from different directions, and it says so on the
// throughput row: "heavy overlap with partition count, cluster sizing and
// replication traffic. Four pages of the same arithmetic is the fragmentation the
// roadmap rejects."
//
// So the arithmetic lives here once and four pages ask it four questions:
//
//   how much disk        -> retention, replication and the per-partition trap
//   how many partitions  -> parallelism, and what you can never undo
//   how many brokers     -> which of disk, network or partitions binds first
//   when will lag clear  -> and whether it ever will
//
// Throughput and bandwidth folds into the cluster page, replication traffic folds
// into it too, and segment sizing folds into the disk page. Batching is genuinely
// a different question about latency rather than capacity and stays on the list.
//
// ## The traps, which are the reason these are worth pages
//
//   - **`retention.bytes` is per partition.** Not per topic and not per broker.
//     A 100 GB budget set as `retention.bytes=100000000000` on a 50 partition
//     topic is a 5 TB topic, before replication. This is the most expensive
//     misreading in Kafka configuration and it is one word in the documentation.
//   - **Replication multiplies disk and network.** `replication.factor=3` is
//     three copies of everything, and the two extra copies cross the network on
//     every write.
//   - **A segment is only deleted after it is closed.** Retention applies to
//     closed segments, so a partition holds up to `segment.bytes` more than
//     `retention.bytes` allows, times every partition.
//   - **Partitions cannot be reduced.** And increasing them changes the
//     key-to-partition mapping, so per-key ordering breaks across the change for
//     every existing key.
//   - **A consumer group cannot be more parallel than the partition count.**
//     Consumers beyond it get no assignment and sit idle.
//   - **Lag only clears from surplus capacity.** If consumers keep up exactly,
//     the lag never clears, and the catch-up time is not a large number, it is
//     infinite.

import type { Diagram, DiagramSegment } from "./diagram";
import type { SpecSection } from "./spec-form";
import { readNumber, readText, readBool } from "./spec-form";

// --- units ----------------------------------------------------------------

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const TiB = 1024 * GiB;

/**
 * Binary units, and labelled as binary.
 *
 * Kafka's own settings are byte counts and every broker metric is binary, so
 * mixing in decimal GB would make a 10% error invisible. The suffixes say `GiB`
 * rather than `GB` for exactly that reason: a disk sold as 1 TB holds 0.909 TiB
 * and that gap is bigger than most headroom margins.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "unbounded";
  const abs = Math.abs(bytes);
  if (abs >= TiB) return `${(bytes / TiB).toFixed(2)} TiB`;
  if (abs >= GiB) return `${(bytes / GiB).toFixed(2)} GiB`;
  if (abs >= MiB) return `${(bytes / MiB).toFixed(2)} MiB`;
  if (abs >= KiB) return `${(bytes / KiB).toFixed(2)} KiB`;
  return `${Math.round(bytes)} B`;
}

/** Bytes per second as a rate, in the units people quote throughput in. */
export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

/** Seconds as something readable, keeping the exact number alongside. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "never";
  if (seconds < 1) return `${(seconds * 1000).toFixed(0)} ms`;
  if (seconds < 90) return `${seconds.toFixed(1)} seconds`;
  const minutes = seconds / 60;
  if (minutes < 90) return `${minutes.toFixed(1)} minutes`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours.toFixed(1)} hours`;
  const days = hours / 24;
  return `${days.toFixed(1)} days`;
}

export const RETENTION_UNITS: Record<string, number> = {
  minutes: 60,
  hours: 3600,
  days: 86400,
  weeks: 604800,
};

const positive = (segments: DiagramSegment[]): DiagramSegment[] =>
  segments.filter((segment) => segment.size > 0);

/** A marker the pages count to decide whether the validation strip shows a
 *  problem. Kept as a prefix rather than a severity object because these reports
 *  are plain text, which is what makes them copyable into a ticket. */
export const WARN = "  !!";

// --- 1. disk and retention -------------------------------------------------

export interface StorageSpec {
  messagesPerSec: number;
  avgMessageBytes: number;
  /** Ratio of stored to raw, so 0.3 means compression to 30% of the original. */
  compressionRatio: number;
  retentionValue: number;
  retentionUnit: string;
  replicationFactor: number;
  partitions: number;
  brokers: number;
  segmentBytes: number;
  /** Fraction of the disk to leave free, as a percentage. */
  headroomPercent: number;
}

export interface StorageResult {
  rawBytesPerSec: number;
  storedBytesPerSec: number;
  retentionSeconds: number;
  /** One copy of the data, all partitions, over the retention window. */
  logicalBytes: number;
  /** With replication, which is what actually occupies disk. */
  replicatedBytes: number;
  /** Extra held because a segment is only deleted once closed. */
  segmentOverheadBytes: number;
  totalBytes: number;
  perBrokerBytes: number;
  /** Disk to buy per broker, once headroom is left free. */
  perBrokerProvisionBytes: number;
  /** `retention.bytes` to set, which is per partition. */
  retentionBytesPerPartition: number;
  segmentsPerPartition: number;
  /** Open file handles for log segments across the cluster, roughly. */
  openSegmentFiles: number;
}

export function computeStorage(spec: StorageSpec): StorageResult {
  const rawBytesPerSec = spec.messagesPerSec * spec.avgMessageBytes;
  const storedBytesPerSec = rawBytesPerSec * spec.compressionRatio;
  const retentionSeconds = spec.retentionValue * (RETENTION_UNITS[spec.retentionUnit] ?? 86400);

  const logicalBytes = storedBytesPerSec * retentionSeconds;
  const replicatedBytes = logicalBytes * spec.replicationFactor;

  // A closed segment is what retention deletes, so every partition can hold up
  // to one extra segment beyond its budget, on every replica. At a large
  // partition count and a large segment size this is not a rounding error: 1 GiB
  // segments over 200 partitions at RF 3 is 600 GiB of slack.
  const segmentOverheadBytes = spec.segmentBytes * spec.partitions * spec.replicationFactor;

  const totalBytes = replicatedBytes + segmentOverheadBytes;
  const perBrokerBytes = spec.brokers > 0 ? totalBytes / spec.brokers : totalBytes;

  // Headroom is expressed as the fraction to leave free, so provisioned disk is
  // the requirement divided by what remains usable. Adding a percentage instead
  // is the common mistake and under-provisions: 30% headroom on 700 GiB of data
  // is 1000 GiB, not 910.
  const usableFraction = Math.max(0.01, 1 - spec.headroomPercent / 100);
  const perBrokerProvisionBytes = perBrokerBytes / usableFraction;

  const retentionBytesPerPartition = spec.partitions > 0 ? logicalBytes / spec.partitions : logicalBytes;
  const segmentsPerPartition =
    spec.segmentBytes > 0 ? Math.max(1, Math.ceil(retentionBytesPerPartition / spec.segmentBytes)) : 1;
  // Each segment is a log file plus an offset index and a time index.
  const openSegmentFiles = segmentsPerPartition * spec.partitions * spec.replicationFactor * 3;

  return {
    rawBytesPerSec,
    storedBytesPerSec,
    retentionSeconds,
    logicalBytes,
    replicatedBytes,
    segmentOverheadBytes,
    totalBytes,
    perBrokerBytes,
    perBrokerProvisionBytes,
    retentionBytesPerPartition,
    segmentsPerPartition,
    openSegmentFiles,
  };
}

export const STORAGE_SECTIONS: SpecSection[] = [
  {
    legend: "Traffic",
    hint: "One topic. For a whole cluster, add the topics up, or run this once per topic and sum the results.",
    fields: [
      { name: "messagesPerSec", label: "Messages per second", type: "number", value: 1000, min: 0, step: 1 },
      {
        name: "avgMessageBytes",
        label: "Average message size in bytes",
        type: "number",
        value: 1024,
        min: 0,
        step: 1,
        hint: "Key, value and headers together, before compression. Headers are easy to forget and are often larger than the value.",
      },
      {
        name: "compressionRatio",
        label: "Compression ratio",
        type: "number",
        value: 0.3,
        min: 0.01,
        max: 1,
        step: 0.05,
        hint: "Stored divided by raw, so 0.3 is compression to 30%. Use 1 for none. This depends entirely on your data: JSON compresses far better than an already-compressed payload.",
      },
    ],
  },
  {
    legend: "Retention",
    fields: [
      { name: "retentionValue", label: "Retain for", type: "number", value: 7, min: 0, step: 1 },
      { name: "retentionUnit", label: "Unit", type: "select", value: "days", options: ["minutes", "hours", "days", "weeks"] },
    ],
  },
  {
    legend: "Topic and cluster shape",
    fields: [
      { name: "partitions", label: "Partitions", type: "number", value: 12, min: 1, step: 1 },
      {
        name: "replicationFactor",
        label: "Replication factor",
        type: "number",
        value: 3,
        min: 1,
        max: 10,
        step: 1,
        hint: "Every copy is a full copy. This multiplies the disk figure directly.",
      },
      { name: "brokers", label: "Brokers", type: "number", value: 3, min: 1, step: 1 },
      {
        name: "segmentBytes",
        label: "segment.bytes",
        type: "number",
        value: 1073741824,
        min: 1048576,
        step: 1048576,
        hint: "Default is 1073741824, one GiB. A segment is only deleted once closed, so this is also the slack held per partition per replica.",
      },
      {
        name: "headroomPercent",
        label: "Disk headroom to leave free, percent",
        type: "number",
        value: 30,
        min: 0,
        max: 90,
        step: 5,
        hint: "A full disk takes a broker offline and it cannot recover without manual intervention. 30% is a common target and it also covers a rebalance copying partitions in.",
      },
    ],
  },
];

export const readStorageSpec = (data: FormData): StorageSpec => ({
  messagesPerSec: readNumber(data, "messagesPerSec", 1000),
  avgMessageBytes: readNumber(data, "avgMessageBytes", 1024),
  compressionRatio: readNumber(data, "compressionRatio", 0.3),
  retentionValue: readNumber(data, "retentionValue", 7),
  retentionUnit: readText(data, "retentionUnit", "days"),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  partitions: readNumber(data, "partitions", 12),
  brokers: readNumber(data, "brokers", 3),
  segmentBytes: readNumber(data, "segmentBytes", GiB),
  headroomPercent: readNumber(data, "headroomPercent", 30),
});

export function generateStorageReport(spec: StorageSpec): string {
  const r = computeStorage(spec);
  const lines: string[] = [];

  lines.push("Kafka disk and retention sizing");
  lines.push("===============================");
  lines.push("");
  lines.push(`Ingress                    ${formatRate(r.rawBytesPerSec)} raw`);
  lines.push(`  after compression        ${formatRate(r.storedBytesPerSec)} at ratio ${spec.compressionRatio}`);
  lines.push(`Retention window           ${formatDuration(r.retentionSeconds)} (${r.retentionSeconds} s)`);
  lines.push("");
  lines.push("Disk");
  lines.push("----");
  lines.push(`One copy of the data       ${formatBytes(r.logicalBytes)}`);
  lines.push(`x replication factor ${spec.replicationFactor}     ${formatBytes(r.replicatedBytes)}`);
  lines.push(`+ unclosed segment slack   ${formatBytes(r.segmentOverheadBytes)}`);
  lines.push(`= cluster total            ${formatBytes(r.totalBytes)}`);
  lines.push("");
  lines.push(`Per broker, ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"}        ${formatBytes(r.perBrokerBytes)} of data`);
  lines.push(`Provision per broker       ${formatBytes(r.perBrokerProvisionBytes)} to leave ${spec.headroomPercent}% free`);
  lines.push("");
  lines.push("Topic settings that follow");
  lines.push("--------------------------");
  lines.push(`retention.ms               ${r.retentionSeconds * 1000}`);
  lines.push(`retention.bytes            ${Math.floor(r.retentionBytesPerPartition)}   <- PER PARTITION`);
  lines.push(`  across ${spec.partitions} partitions      ${formatBytes(r.logicalBytes)} for the topic, one copy`);
  lines.push(`segment.bytes              ${spec.segmentBytes}`);
  lines.push(`  segments per partition   ${r.segmentsPerPartition}`);
  lines.push(`  log files cluster-wide   ~${r.openSegmentFiles} (log, offset index, time index per segment)`);

  // The warnings. Prefixed with WARN so the page can count them.
  const warnings: string[] = [];
  if (spec.replicationFactor < 2) {
    warnings.push(`${WARN} replication.factor=${spec.replicationFactor} means one copy. A single disk failure loses the data permanently.`);
  }
  if (spec.replicationFactor > spec.brokers) {
    warnings.push(`${WARN} replication.factor=${spec.replicationFactor} cannot be satisfied by ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"}: a partition cannot hold two replicas on one broker, so topic creation fails.`);
  }
  if (r.segmentOverheadBytes > r.replicatedBytes * 0.2 && r.replicatedBytes > 0) {
    warnings.push(`${WARN} unclosed segments account for ${((r.segmentOverheadBytes / r.totalBytes) * 100).toFixed(0)}% of the total. segment.bytes is large relative to the data each partition holds, so lower it or accept the slack.`);
  }
  if (r.retentionBytesPerPartition < spec.segmentBytes) {
    warnings.push(`${WARN} retention.bytes per partition (${formatBytes(r.retentionBytesPerPartition)}) is below segment.bytes (${formatBytes(spec.segmentBytes)}), so a partition holds roughly two segments and deletes half its data at a time. Lower segment.bytes for a smoother curve.`);
  }
  if (spec.headroomPercent < 20) {
    warnings.push(`${WARN} ${spec.headroomPercent}% headroom is thin. A partition reassignment copies data in before deleting it elsewhere, and a broker with a full disk stops and needs manual recovery.`);
  }
  if (spec.compressionRatio >= 1) {
    warnings.push(`${WARN} no compression assumed. compression.type=zstd or lz4 on the producer typically cuts JSON and text payloads by 60% to 80%, which comes straight off every figure above.`);
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function storageNotes(spec: StorageSpec): string[] {
  const r = computeStorage(spec);
  return [
    `retention.bytes is per partition, not per topic. The ${formatBytes(r.retentionBytesPerPartition)} above is what one partition holds; the topic holds ${formatBytes(r.logicalBytes)} of it in one copy and ${formatBytes(r.replicatedBytes)} across ${spec.replicationFactor} replicas. Setting the topic-wide figure as retention.bytes is a ${spec.partitions}x overshoot.`,
    "Retention is a floor on what is kept, not a ceiling. Both retention.ms and retention.bytes are checked against closed segments only, so data older or larger than the limit survives until its segment rolls.",
    "This is the steady state, not the peak. Size for the peak hour rather than the average, because retention holds the peak for the whole window.",
    "Tiered storage changes the answer completely: local.retention.ms and local.retention.bytes then govern broker disk and the rest lives in object storage. The figures above are for local storage only.",
  ];
}

/**
 * Disk is a shape: the question "will it fit" is spatial, and the interesting
 * part is how much of the bar is replication rather than data. A table states
 * that RF 3 triples the disk; a bar shows that two thirds of the purchase is
 * copies.
 */
export function storageDiagram(spec: StorageSpec): Diagram | null {
  const r = computeStorage(spec);
  if (r.totalBytes <= 0) return null;
  const provisioned = r.perBrokerProvisionBytes * spec.brokers;
  const copies = Math.max(0, r.replicatedBytes - r.logicalBytes);
  const free = Math.max(0, provisioned - r.totalBytes);

  const segments = positive([
    {
      label: `data ${formatBytes(r.logicalBytes)}`,
      size: r.logicalBytes,
      tone: "brand",
      title: `${formatBytes(r.logicalBytes)} of actual data, one copy, over a ${formatDuration(r.retentionSeconds)} retention window`,
    },
    {
      label: `replicas ${formatBytes(copies)}`,
      size: copies,
      tone: "violet",
      divisions: Math.max(0, spec.replicationFactor - 1),
      title: `${formatBytes(copies)} in ${spec.replicationFactor - 1} extra ${spec.replicationFactor - 1 === 1 ? "copy" : "copies"}, from replication.factor=${spec.replicationFactor}`,
    },
    {
      label: `segment slack ${formatBytes(r.segmentOverheadBytes)}`,
      size: r.segmentOverheadBytes,
      tone: "sky",
      title: `${formatBytes(r.segmentOverheadBytes)} held because a segment is only deleted once closed: segment.bytes times ${spec.partitions} partitions times ${spec.replicationFactor} replicas`,
    },
    {
      label: `free ${formatBytes(free)}`,
      size: free,
      tone: "free",
      title: `${formatBytes(free)} left free by the ${spec.headroomPercent}% headroom target`,
    },
  ]);

  return {
    start: "0",
    end: formatBytes(provisioned),
    segments,
    caption: `Provisioned disk across ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"}, ${formatBytes(r.perBrokerProvisionBytes)} each. Replication is ${((copies / r.totalBytes) * 100).toFixed(0)}% of what is stored.`,
  };
}

// --- 2. partitions --------------------------------------------------------

export interface PartitionSpec {
  targetBytesPerSec: number;
  perPartitionProduceBytesPerSec: number;
  perPartitionConsumeBytesPerSec: number;
  consumerCount: number;
  growthFactor: number;
  keyed: boolean;
  brokers: number;
  replicationFactor: number;
}

export interface PartitionResult {
  byProduce: number;
  byConsume: number;
  byConsumerCount: number;
  /** The binding constraint before growth is applied. */
  minimum: number;
  recommended: number;
  bindingConstraint: "produce" | "consume" | "consumers";
  partitionsPerBroker: number;
  replicasPerBroker: number;
  /** Throughput each partition would actually carry at the recommendation. */
  perPartitionLoad: number;
}

export function computePartitions(spec: PartitionSpec): PartitionResult {
  const byProduce =
    spec.perPartitionProduceBytesPerSec > 0
      ? Math.ceil(spec.targetBytesPerSec / spec.perPartitionProduceBytesPerSec)
      : 1;
  const byConsume =
    spec.perPartitionConsumeBytesPerSec > 0
      ? Math.ceil(spec.targetBytesPerSec / spec.perPartitionConsumeBytesPerSec)
      : 1;
  // A consumer group cannot be more parallel than the partition count, so the
  // consumer count is a floor rather than an input to a division.
  const byConsumerCount = Math.max(1, spec.consumerCount);

  const minimum = Math.max(1, byProduce, byConsume, byConsumerCount);
  const bindingConstraint =
    minimum === byConsume && byConsume >= byProduce && byConsume >= byConsumerCount
      ? "consume"
      : minimum === byProduce && byProduce >= byConsumerCount
        ? "produce"
        : "consumers";

  const recommended = Math.max(minimum, Math.ceil(minimum * Math.max(1, spec.growthFactor)));
  const partitionsPerBroker = spec.brokers > 0 ? recommended / spec.brokers : recommended;
  const replicasPerBroker = partitionsPerBroker * spec.replicationFactor;
  const perPartitionLoad = recommended > 0 ? spec.targetBytesPerSec / recommended : 0;

  return {
    byProduce,
    byConsume,
    byConsumerCount,
    minimum,
    recommended,
    bindingConstraint,
    partitionsPerBroker,
    replicasPerBroker,
    perPartitionLoad,
  };
}

export const PARTITION_SECTIONS: SpecSection[] = [
  {
    legend: "Target throughput",
    fields: [
      {
        name: "targetMibPerSec",
        label: "Topic throughput in MiB/s",
        type: "number",
        value: 50,
        min: 0,
        step: 1,
        hint: "Peak, not average. Partitions cannot be reduced later, so sizing for the average and hoping is the expensive direction.",
      },
    ],
  },
  {
    legend: "What one partition can carry",
    hint: "Measure these rather than guessing. A partition is a single ordered log with one leader, so these are the real ceilings.",
    fields: [
      {
        name: "perPartitionProduceMibPerSec",
        label: "Producer throughput per partition, MiB/s",
        type: "number",
        value: 10,
        min: 0.1,
        step: 0.5,
        hint: "Depends on batch.size, linger.ms, compression and acks. 10 MiB/s is a common starting figure and is not a law.",
      },
      {
        name: "perPartitionConsumeMibPerSec",
        label: "Consumer throughput per partition, MiB/s",
        type: "number",
        value: 20,
        min: 0.1,
        step: 0.5,
        hint: "Usually higher than the producer figure unless processing per message is heavy, in which case it is much lower and it binds.",
      },
    ],
  },
  {
    legend: "Consumers and growth",
    fields: [
      {
        name: "consumerCount",
        label: "Consumers in the largest group",
        type: "number",
        value: 6,
        min: 1,
        step: 1,
        hint: "A floor on the partition count. A consumer beyond the partition count gets no assignment and does nothing.",
      },
      {
        name: "growthFactor",
        label: "Headroom multiplier for growth",
        type: "number",
        value: 2,
        min: 1,
        max: 10,
        step: 0.5,
        hint: "Partitions can be added but never removed, and adding them breaks per-key ordering. Overshooting is cheap and undoing is not.",
      },
      { name: "keyed", label: "Messages have keys and per-key order matters", type: "checkbox", checked: true },
    ],
  },
  {
    legend: "Cluster shape",
    fields: [
      { name: "brokers", label: "Brokers", type: "number", value: 3, min: 1, step: 1 },
      { name: "replicationFactor", label: "Replication factor", type: "number", value: 3, min: 1, max: 10, step: 1 },
    ],
  },
];

export const readPartitionSpec = (data: FormData): PartitionSpec => ({
  targetBytesPerSec: readNumber(data, "targetMibPerSec", 50) * MiB,
  perPartitionProduceBytesPerSec: readNumber(data, "perPartitionProduceMibPerSec", 10) * MiB,
  perPartitionConsumeBytesPerSec: readNumber(data, "perPartitionConsumeMibPerSec", 20) * MiB,
  consumerCount: readNumber(data, "consumerCount", 6),
  growthFactor: readNumber(data, "growthFactor", 2),
  keyed: readBool(data, "keyed"),
  brokers: readNumber(data, "brokers", 3),
  replicationFactor: readNumber(data, "replicationFactor", 3),
});

const CONSTRAINT_LABEL: Record<PartitionResult["bindingConstraint"], string> = {
  produce: "producer throughput",
  consume: "consumer throughput",
  consumers: "the number of consumers in the group",
};

export function generatePartitionReport(spec: PartitionSpec): string {
  const r = computePartitions(spec);
  const lines: string[] = [];

  lines.push("Kafka partition count");
  lines.push("=====================");
  lines.push("");
  lines.push(`Target throughput          ${formatRate(spec.targetBytesPerSec)}`);
  lines.push("");
  lines.push("Each constraint on its own");
  lines.push("--------------------------");
  lines.push(`Producer throughput        ${r.byProduce} partitions`);
  lines.push(`Consumer throughput        ${r.byConsume} partitions`);
  lines.push(`Consumer group size        ${r.byConsumerCount} partitions (a floor, not a division)`);
  lines.push("");
  lines.push(`Minimum                    ${r.minimum} partitions, bound by ${CONSTRAINT_LABEL[r.bindingConstraint]}`);
  lines.push(`Recommended                ${r.recommended} partitions, at ${spec.growthFactor}x for growth`);
  lines.push("");
  lines.push("At the recommendation");
  lines.push("---------------------");
  lines.push(`Load per partition         ${formatRate(r.perPartitionLoad)}`);
  lines.push(`Partitions per broker      ${r.partitionsPerBroker.toFixed(1)}`);
  lines.push(`Replicas per broker        ${r.replicasPerBroker.toFixed(1)} at replication factor ${spec.replicationFactor}`);

  const warnings: string[] = [];
  if (spec.keyed) {
    warnings.push(`${WARN} keys are in use, so the partition count is close to permanent. The default partitioner is murmur2 of the key modulo the partition count, so adding a partition sends existing keys to different partitions and per-key ordering breaks across the change. Choose the number you can live with for the life of the topic.`);
  }
  if (spec.consumerCount > r.recommended) {
    warnings.push(`${WARN} ${spec.consumerCount} consumers against ${r.recommended} partitions leaves ${spec.consumerCount - r.recommended} of them idle. A consumer group cannot be more parallel than the partition count.`);
  }
  if (r.replicasPerBroker > 4000) {
    warnings.push(`${WARN} ${r.replicasPerBroker.toFixed(0)} replicas per broker is past the usual guidance of a few thousand. Leader election and controller failover time scale with the replica count, so recovery gets slower even though throughput is fine.`);
  }
  if (r.partitionsPerBroker < 1 && spec.brokers > r.recommended) {
    warnings.push(`${WARN} ${r.recommended} partitions across ${spec.brokers} brokers leaves ${spec.brokers - r.recommended} broker${spec.brokers - r.recommended === 1 ? "" : "s"} holding no leader for this topic, so they contribute nothing to it.`);
  }
  if (spec.growthFactor <= 1) {
    warnings.push(`${WARN} no growth headroom. Adding partitions later is possible and is not free: it rehashes keys and it does not move existing data, so the old partitions stay large while the new ones start empty.`);
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function partitionNotes(spec: PartitionSpec): string[] {
  const r = computePartitions(spec);
  return [
    `The binding constraint here is ${CONSTRAINT_LABEL[r.bindingConstraint]}. Changing anything else moves no number until that one moves.`,
    "Partitions can be added and never removed. `kafka-topics.sh --alter --partitions` only increases, and the only way down is a new topic and a migration.",
    "More partitions is not free. Each replica is an open log file set on its broker, each leader is a fetch target, and controller failover time scales with the total replica count. Throughput improves; recovery time does not.",
    "Per-partition throughput is a measurement, not a constant. It depends on batch.size, linger.ms, the compression codec, acks and how much work the consumer does per message. Measure it on your own hardware with your own payload before trusting a partition count derived from it.",
  ];
}

/**
 * The shape here is which constraint binds, which is not obvious from three
 * numbers in a table. The bar is the recommendation and the blocks are what each
 * constraint alone would demand, so the widest one is the reason for the number.
 */
export function partitionDiagram(spec: PartitionSpec): Diagram | null {
  const r = computePartitions(spec);
  if (r.recommended <= 0) return null;
  const growth = r.recommended - r.minimum;

  const segments = positive([
    {
      label: `required ${r.minimum}`,
      size: r.minimum,
      tone: "brand",
      title: `${r.minimum} partitions needed now, bound by ${CONSTRAINT_LABEL[r.bindingConstraint]}`,
    },
    {
      label: `growth ${growth}`,
      size: growth,
      tone: "free",
      title: `${growth} extra at ${spec.growthFactor}x, because partitions can be added but never removed`,
    },
  ]);

  return {
    start: "0",
    end: `${r.recommended} partitions`,
    segments,
    // Rows on a shared axis, because the useful fact is *which* constraint
    // reaches furthest, and that is a position rather than a proportion.
    tracks: {
      axisStart: 0,
      axisSize: r.recommended,
      rows: [
        {
          label: "producer throughput",
          spans: [{ start: 0, size: r.byProduce, tone: "sky", title: `${r.byProduce} partitions to carry the write rate` }],
        },
        {
          label: "consumer throughput",
          spans: [{ start: 0, size: r.byConsume, tone: "violet", title: `${r.byConsume} partitions to carry the read rate` }],
        },
        {
          label: "consumers in group",
          spans: [{ start: 0, size: r.byConsumerCount, tone: "emerald", title: `${r.byConsumerCount} partitions so no consumer sits idle` }],
        },
      ],
    },
    caption: `${r.partitionsPerBroker.toFixed(1)} partitions and ${r.replicasPerBroker.toFixed(1)} replicas per broker. The widest track is the reason for the number.`,
  };
}

// --- 3. cluster: brokers, network and replication traffic -----------------

export interface ClusterSpec {
  ingressBytesPerSec: number;
  replicationFactor: number;
  consumerGroups: number;
  brokers: number;
  nicGbitsPerSec: number;
  /** Fraction of the NIC to plan against, as a percentage. */
  nicUtilisationPercent: number;
  crossAz: boolean;
  perBrokerDiskGiB: number;
  requiredDiskGiB: number;
  partitions: number;
}

export interface ClusterResult {
  /** Traffic between brokers to maintain replicas. */
  replicationBytesPerSec: number;
  /** Traffic out to consumers, across all groups. */
  consumerEgressBytesPerSec: number;
  /** What one broker receives: its share of produce, plus replica fetches it serves. */
  perBrokerInBytesPerSec: number;
  perBrokerOutBytesPerSec: number;
  perBrokerTotalBytesPerSec: number;
  nicBudgetBytesPerSec: number;
  nicUtilisation: number;
  brokersByNetwork: number;
  brokersByDisk: number;
  brokersByReplication: number;
  brokersNeeded: number;
  bindingConstraint: "network" | "disk" | "replication";
}

export function computeCluster(spec: ClusterSpec): ClusterResult {
  const ingress = spec.ingressBytesPerSec;

  // Each write is copied to RF-1 followers, so cluster-wide replication traffic
  // is ingress times RF-1. It is the traffic people forget: at RF 3 it is twice
  // the produce traffic, and it is entirely internal so no client metric shows it.
  const replicationBytesPerSec = ingress * Math.max(0, spec.replicationFactor - 1);
  const consumerEgressBytesPerSec = ingress * Math.max(0, spec.consumerGroups);

  const brokers = Math.max(1, spec.brokers);
  // In: this broker's share of produce, plus the replica traffic it fetches as a
  // follower. Out: the copies it sends as a leader, plus its share of consumers.
  const perBrokerInBytesPerSec = (ingress + replicationBytesPerSec) / brokers;
  const perBrokerOutBytesPerSec = (replicationBytesPerSec + consumerEgressBytesPerSec) / brokers;
  const perBrokerTotalBytesPerSec = perBrokerInBytesPerSec + perBrokerOutBytesPerSec;

  // A NIC is quoted in gigabits and is full duplex, but planning against the
  // duplex figure is how clusters get sized wrong: the switch, the driver and the
  // TLS layer all take a cut, so the usable figure is the utilisation target
  // applied to one direction.
  const nicBytesPerSec = (spec.nicGbitsPerSec * 1_000_000_000) / 8;
  const nicBudgetBytesPerSec = nicBytesPerSec * Math.max(0.01, spec.nicUtilisationPercent / 100);
  const nicUtilisation = nicBudgetBytesPerSec > 0 ? perBrokerTotalBytesPerSec / nicBudgetBytesPerSec : Infinity;

  const totalNetwork = ingress + replicationBytesPerSec + replicationBytesPerSec + consumerEgressBytesPerSec;
  const brokersByNetwork = nicBudgetBytesPerSec > 0 ? Math.ceil(totalNetwork / nicBudgetBytesPerSec) : 1;
  const brokersByDisk =
    spec.perBrokerDiskGiB > 0 ? Math.ceil(spec.requiredDiskGiB / spec.perBrokerDiskGiB) : 1;
  // A partition cannot put two replicas on one broker, so RF is a hard floor.
  const brokersByReplication = Math.max(1, spec.replicationFactor);

  const brokersNeeded = Math.max(1, brokersByNetwork, brokersByDisk, brokersByReplication);
  const bindingConstraint =
    brokersNeeded === brokersByNetwork && brokersByNetwork >= brokersByDisk && brokersByNetwork >= brokersByReplication
      ? "network"
      : brokersNeeded === brokersByDisk && brokersByDisk >= brokersByReplication
        ? "disk"
        : "replication";

  return {
    replicationBytesPerSec,
    consumerEgressBytesPerSec,
    perBrokerInBytesPerSec,
    perBrokerOutBytesPerSec,
    perBrokerTotalBytesPerSec,
    nicBudgetBytesPerSec,
    nicUtilisation,
    brokersByNetwork,
    brokersByDisk,
    brokersByReplication,
    brokersNeeded,
    bindingConstraint,
  };
}

export const CLUSTER_SECTIONS: SpecSection[] = [
  {
    legend: "Traffic into the cluster",
    fields: [
      {
        name: "ingressMibPerSec",
        label: "Produce throughput, MiB/s",
        type: "number",
        value: 100,
        min: 0,
        step: 1,
        hint: "All topics together, after compression, at peak. This is what the brokers write.",
      },
      {
        name: "consumerGroups",
        label: "Consumer groups reading everything",
        type: "number",
        value: 2,
        min: 0,
        step: 1,
        hint: "Each group that reads the whole stream multiplies egress by one. A group reading half counts as a half.",
      },
      { name: "replicationFactor", label: "Replication factor", type: "number", value: 3, min: 1, max: 10, step: 1 },
    ],
  },
  {
    legend: "Broker hardware",
    fields: [
      { name: "brokers", label: "Brokers you plan to run", type: "number", value: 3, min: 1, step: 1 },
      {
        name: "nicGbitsPerSec",
        label: "Network interface, Gbit/s",
        type: "number",
        value: 10,
        min: 0.1,
        step: 1,
        hint: "The quoted line rate. Kafka is usually network bound before it is disk bound, which surprises people.",
      },
      {
        name: "nicUtilisationPercent",
        label: "Plan against this percent of the NIC",
        type: "number",
        value: 60,
        min: 5,
        max: 100,
        step: 5,
        hint: "Leaves room for a replica catching up after a restart, which is the burst that saturates a link sized for steady state.",
      },
      { name: "perBrokerDiskGiB", label: "Usable disk per broker, GiB", type: "number", value: 2048, min: 1, step: 1 },
      { name: "requiredDiskGiB", label: "Total disk the data needs, GiB", type: "number", value: 3000, min: 0, step: 1, hint: "Including replication. The disk and retention calculator on this site produces this figure." },
      { name: "partitions", label: "Total partitions across the cluster", type: "number", value: 500, min: 1, step: 1 },
      { name: "crossAz", label: "Replicas spread across availability zones", type: "checkbox", checked: true },
    ],
  },
];

export const readClusterSpec = (data: FormData): ClusterSpec => ({
  ingressBytesPerSec: readNumber(data, "ingressMibPerSec", 100) * MiB,
  replicationFactor: readNumber(data, "replicationFactor", 3),
  consumerGroups: readNumber(data, "consumerGroups", 2),
  brokers: readNumber(data, "brokers", 3),
  nicGbitsPerSec: readNumber(data, "nicGbitsPerSec", 10),
  nicUtilisationPercent: readNumber(data, "nicUtilisationPercent", 60),
  crossAz: readBool(data, "crossAz"),
  perBrokerDiskGiB: readNumber(data, "perBrokerDiskGiB", 2048),
  requiredDiskGiB: readNumber(data, "requiredDiskGiB", 3000),
  partitions: readNumber(data, "partitions", 500),
});

export function generateClusterReport(spec: ClusterSpec): string {
  const r = computeCluster(spec);
  const lines: string[] = [];

  lines.push("Kafka cluster sizing and replication traffic");
  lines.push("============================================");
  lines.push("");
  lines.push("Where the traffic goes");
  lines.push("----------------------");
  lines.push(`Produce into the cluster   ${formatRate(spec.ingressBytesPerSec)}`);
  lines.push(`Replication between brokers ${formatRate(r.replicationBytesPerSec)}   (ingress x ${spec.replicationFactor - 1})`);
  lines.push(`Out to ${spec.consumerGroups} consumer group${spec.consumerGroups === 1 ? "" : "s"}     ${formatRate(r.consumerEgressBytesPerSec)}`);
  lines.push("");
  lines.push(`Per broker, ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"}`);
  lines.push(`  in                       ${formatRate(r.perBrokerInBytesPerSec)}`);
  lines.push(`  out                      ${formatRate(r.perBrokerOutBytesPerSec)}`);
  lines.push(`  total                    ${formatRate(r.perBrokerTotalBytesPerSec)}`);
  lines.push(`  NIC budget               ${formatRate(r.nicBudgetBytesPerSec)} (${spec.nicUtilisationPercent}% of ${spec.nicGbitsPerSec} Gbit/s)`);
  // The utilisation is a deliberate Infinity when the NIC budget is zero, which
  // is honest in the result and unreadable in a report. `Infinity%` in a plain
  // text report somebody pastes into a ticket reads as a bug in this page.
  lines.push(
    `  utilisation              ${
      Number.isFinite(r.nicUtilisation) ? `${(r.nicUtilisation * 100).toFixed(0)}%` : "no network budget given"
    }`,
  );
  lines.push("");
  lines.push("How many brokers");
  lines.push("----------------");
  lines.push(`By network                 ${r.brokersByNetwork}`);
  lines.push(`By disk                    ${r.brokersByDisk}   (${spec.requiredDiskGiB} GiB needed, ${spec.perBrokerDiskGiB} GiB each)`);
  lines.push(`By replication factor      ${r.brokersByReplication}   (a hard floor)`);
  lines.push(`Needed                     ${r.brokersNeeded}, bound by ${r.bindingConstraint}`);
  lines.push(`Planned                    ${spec.brokers}`);

  const warnings: string[] = [];
  if (spec.brokers < r.brokersNeeded) {
    warnings.push(`${WARN} ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"} is short of the ${r.brokersNeeded} this workload needs, bound by ${r.bindingConstraint}.`);
  }
  if (Number.isFinite(r.nicUtilisation) && r.nicUtilisation > 1) {
    warnings.push(`${WARN} each broker needs ${formatRate(r.perBrokerTotalBytesPerSec)} against a ${formatRate(r.nicBudgetBytesPerSec)} budget, which is ${(r.nicUtilisation * 100).toFixed(0)}% of plan. Kafka is network bound long before it is disk bound in most clusters.`);
  } else if (!Number.isFinite(r.nicUtilisation)) {
    warnings.push(`${WARN} no network budget was given, so the network constraint could not be evaluated and the broker count below is bound by disk or replication only.`);
  }
  if (spec.replicationFactor > spec.brokers) {
    warnings.push(`${WARN} replication.factor=${spec.replicationFactor} with ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"} cannot be satisfied: two replicas of one partition cannot share a broker, so topic creation fails outright.`);
  }
  if (spec.crossAz && r.replicationBytesPerSec > 0) {
    warnings.push(`${WARN} replicas are spread across zones, so ${formatRate(r.replicationBytesPerSec)} of replication traffic crosses zone boundaries. On a cloud provider that is billed, continuously, and it is usually the largest single line on a Kafka bill. Rack awareness is still the right choice for durability; the cost is just worth knowing in advance.`);
  }
  if (spec.consumerGroups === 0) {
    warnings.push(`${WARN} no consumer groups counted, so egress is zero. If anything reads this data, add it: fanout multiplies egress directly and it is the easiest figure to leave out.`);
  }
  if (spec.partitions / Math.max(1, spec.brokers) * spec.replicationFactor > 4000) {
    warnings.push(`${WARN} ${((spec.partitions / Math.max(1, spec.brokers)) * spec.replicationFactor).toFixed(0)} replicas per broker is past the usual few-thousand guidance. Throughput is unaffected; controller failover and leader election time are not.`);
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function clusterNotes(spec: ClusterSpec): string[] {
  const r = computeCluster(spec);
  return [
    `Replication is ${formatRate(r.replicationBytesPerSec)}, which is ${spec.replicationFactor - 1}x the produce traffic and entirely internal. No client metric shows it, which is why network sizing based on producer and consumer figures alone comes out low.`,
    "The NIC budget is deliberately one direction rather than the duplex figure. A follower catching up after a restart reads at whatever the leader will serve, and that burst is what saturates a link sized for steady state.",
    "Disk and network bind at different scales. High volume with short retention is network bound; low volume with long retention is disk bound. Both are computed above so the binding one is visible rather than assumed.",
    "Replication factor is a hard floor on broker count because two replicas of one partition cannot live on the same broker. Three brokers is the practical minimum for RF 3, and min.insync.replicas=2 then means one broker can be down and no more.",
  ];
}

export function clusterDiagram(spec: ClusterSpec): Diagram | null {
  const r = computeCluster(spec);
  const total = spec.ingressBytesPerSec + r.replicationBytesPerSec + r.consumerEgressBytesPerSec;
  if (total <= 0) return null;
  // Replication being the largest block is the point: no client metric shows it,
  // so a network budget built from producer and consumer figures alone comes out
  // low by exactly that width.
  const segments = positive([
    {
      label: `produce ${formatRate(spec.ingressBytesPerSec)}`,
      size: spec.ingressBytesPerSec,
      tone: "brand",
      title: `${formatRate(spec.ingressBytesPerSec)} written by producers, the only one of the three a producer metric shows`,
    },
    {
      label: `replication ${formatRate(r.replicationBytesPerSec)}`,
      size: r.replicationBytesPerSec,
      tone: "violet",
      divisions: Math.max(0, spec.replicationFactor - 1),
      title: `${formatRate(r.replicationBytesPerSec)} between brokers, ${spec.replicationFactor - 1}x the produce traffic, invisible to every client metric`,
    },
    {
      label: `consumers ${formatRate(r.consumerEgressBytesPerSec)}`,
      size: r.consumerEgressBytesPerSec,
      tone: "sky",
      divisions: spec.consumerGroups > 1 ? spec.consumerGroups : 0,
      title: `${formatRate(r.consumerEgressBytesPerSec)} out to ${spec.consumerGroups} consumer group${spec.consumerGroups === 1 ? "" : "s"}`,
    },
  ]);

  const axis = Math.max(r.brokersNeeded, spec.brokers, 1);
  return {
    start: "0",
    end: formatRate(total),
    segments,
    // The tracks answer a different question from the bar: not where the traffic
    // goes, but which of the three constraints reaches furthest and therefore
    // sets the broker count.
    tracks: {
      axisStart: 0,
      axisSize: axis,
      rows: [
        { label: "brokers by network", spans: [{ start: 0, size: r.brokersByNetwork, tone: "sky", title: `${r.brokersByNetwork} brokers to carry the traffic` }] },
        { label: "brokers by disk", spans: [{ start: 0, size: r.brokersByDisk, tone: "violet", title: `${r.brokersByDisk} brokers to hold the data` }] },
        { label: "replication floor", spans: [{ start: 0, size: r.brokersByReplication, tone: "emerald", title: `${r.brokersByReplication} minimum, since two replicas of one partition cannot share a broker` }] },
        { label: "planned", spans: [{ start: 0, size: spec.brokers, tone: spec.brokers >= r.brokersNeeded ? "free" : "brand", title: `${spec.brokers} planned against ${r.brokersNeeded} needed` }] },
      ],
    },
    caption: `Replication is ${((r.replicationBytesPerSec / total) * 100).toFixed(0)}% of all traffic. ${r.brokersNeeded} brokers needed, bound by ${r.bindingConstraint}.`,
  };
}

// --- 4. consumer lag ------------------------------------------------------

export interface LagSpec {
  lagMessages: number;
  produceRatePerSec: number;
  consumeRatePerSec: number;
  avgMessageBytes: number;
  partitions: number;
  consumers: number;
}

export interface LagResult {
  /** Net rate at which the backlog shrinks. Zero or negative means never. */
  drainRatePerSec: number;
  secondsToClear: number;
  lagBytes: number;
  /** How far behind in time the consumer is right now. */
  currentDelaySeconds: number;
  perConsumerRate: number;
  /** Consumers that will get no partition assigned. */
  idleConsumers: number;
  clears: boolean;
}

export function computeLag(spec: LagSpec): LagResult {
  const drainRatePerSec = spec.consumeRatePerSec - spec.produceRatePerSec;
  const clears = drainRatePerSec > 0 && spec.lagMessages > 0;
  const secondsToClear = clears ? spec.lagMessages / drainRatePerSec : spec.lagMessages === 0 ? 0 : Infinity;
  const lagBytes = spec.lagMessages * spec.avgMessageBytes;
  // How stale the data a consumer is reading right now is: the backlog divided
  // by the rate it arrived at, not the rate it is being drained at.
  const currentDelaySeconds = spec.produceRatePerSec > 0 ? spec.lagMessages / spec.produceRatePerSec : 0;
  const effectiveConsumers = Math.max(1, Math.min(spec.consumers, spec.partitions));
  const perConsumerRate = spec.consumeRatePerSec / effectiveConsumers;
  const idleConsumers = Math.max(0, spec.consumers - spec.partitions);

  return {
    drainRatePerSec,
    secondsToClear,
    lagBytes,
    currentDelaySeconds,
    perConsumerRate,
    idleConsumers,
    clears,
  };
}

export const LAG_SECTIONS: SpecSection[] = [
  {
    legend: "The backlog",
    fields: [
      {
        name: "lagMessages",
        label: "Current lag in messages",
        type: "number",
        value: 5_000_000,
        min: 0,
        step: 1000,
        hint: "The sum across partitions, as kafka-consumer-groups.sh --describe reports in the LAG column.",
      },
      { name: "avgMessageBytes", label: "Average message size in bytes", type: "number", value: 1024, min: 0, step: 1 },
    ],
  },
  {
    legend: "Rates",
    hint: "Both in messages per second. The backlog only shrinks by the difference, which is the whole point.",
    fields: [
      { name: "produceRatePerSec", label: "Messages produced per second", type: "number", value: 10000, min: 0, step: 100 },
      {
        name: "consumeRatePerSec",
        label: "Messages consumed per second",
        type: "number",
        value: 15000,
        min: 0,
        step: 100,
        hint: "What the group actually achieves now, not its theoretical ceiling. If this is at or below the produce rate the lag never clears.",
      },
    ],
  },
  {
    legend: "Group shape",
    fields: [
      { name: "partitions", label: "Partitions on the topic", type: "number", value: 12, min: 1, step: 1 },
      { name: "consumers", label: "Consumers in the group", type: "number", value: 6, min: 1, step: 1 },
    ],
  },
];

export const readLagSpec = (data: FormData): LagSpec => ({
  lagMessages: readNumber(data, "lagMessages", 5_000_000),
  produceRatePerSec: readNumber(data, "produceRatePerSec", 10000),
  consumeRatePerSec: readNumber(data, "consumeRatePerSec", 15000),
  avgMessageBytes: readNumber(data, "avgMessageBytes", 1024),
  partitions: readNumber(data, "partitions", 12),
  consumers: readNumber(data, "consumers", 6),
});

export function generateLagReport(spec: LagSpec): string {
  const r = computeLag(spec);
  const lines: string[] = [];

  lines.push("Kafka consumer lag: time to catch up");
  lines.push("====================================");
  lines.push("");
  lines.push(`Lag                        ${spec.lagMessages} messages, ${formatBytes(r.lagBytes)}`);
  lines.push(`Produced                   ${spec.produceRatePerSec}/s`);
  lines.push(`Consumed                   ${spec.consumeRatePerSec}/s`);
  lines.push(`Backlog drains at          ${r.drainRatePerSec}/s   (consumed minus produced)`);
  lines.push("");
  if (r.clears) {
    lines.push(`Time to clear              ${formatDuration(r.secondsToClear)}`);
  } else if (spec.lagMessages === 0) {
    lines.push("Time to clear              already clear");
  } else {
    lines.push("Time to clear              NEVER");
  }
  lines.push(`Currently behind by        ${formatDuration(r.currentDelaySeconds)} of data`);
  lines.push("");
  lines.push("Group");
  lines.push("-----");
  lines.push(`Partitions                 ${spec.partitions}`);
  lines.push(`Consumers                  ${spec.consumers}`);
  lines.push(`Rate per active consumer   ${r.perConsumerRate.toFixed(0)}/s`);
  lines.push(`Maximum useful consumers   ${spec.partitions}`);

  const warnings: string[] = [];
  if (!r.clears && spec.lagMessages > 0) {
    warnings.push(`${WARN} the consume rate (${spec.consumeRatePerSec}/s) is not above the produce rate (${spec.produceRatePerSec}/s), so the backlog does not shrink. The catch-up time is not a large number, it is infinite: this needs more consumer capacity, not patience.`);
  }
  if (r.idleConsumers > 0) {
    warnings.push(`${WARN} ${r.idleConsumers} of ${spec.consumers} consumers get no partition and sit idle, because a group cannot be more parallel than the partition count. Adding consumers past ${spec.partitions} changes nothing.`);
  }
  if (r.clears && spec.consumers >= spec.partitions) {
    warnings.push(`${WARN} the group is already at maximum parallelism for ${spec.partitions} partitions, so it cannot be scaled out further without adding partitions. The remaining levers are faster processing per message, and max.poll.records with fetch sizing.`);
  }
  if (r.clears && r.drainRatePerSec / Math.max(1, spec.produceRatePerSec) < 0.1) {
    warnings.push(`${WARN} the surplus is under 10% of the produce rate, so the estimate is fragile: a small traffic increase during catch-up turns ${formatDuration(r.secondsToClear)} into never.`);
  }
  if (r.currentDelaySeconds > 0 && spec.produceRatePerSec > 0) {
    warnings.push(`${WARN} the data being processed right now is ${formatDuration(r.currentDelaySeconds)} old. If retention is shorter than that, the oldest unread records are being deleted before they are read, and the lag drops on its own without anything having been processed.`);
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function lagNotes(spec: LagSpec): string[] {
  const r = computeLag(spec);
  return [
    r.clears
      ? `The backlog clears from the surplus only, which is ${r.drainRatePerSec}/s, not from the ${spec.consumeRatePerSec}/s the consumers achieve. Dividing lag by the consume rate is the common mistake and it gives ${formatDuration(spec.lagMessages / Math.max(1, spec.consumeRatePerSec))} instead of ${formatDuration(r.secondsToClear)}.`
      : "With no surplus there is no catch-up. Dividing the lag by the consume rate produces a comforting number that describes nothing, because new records arrive at least as fast as old ones are read.",
    "Lag is reported in messages and retention is enforced in bytes and time. A consumer far enough behind can have its unread records deleted by retention, and the lag then falls with nothing having been processed. That is data loss with a healthy-looking graph.",
    "Adding consumers helps only up to the partition count. Past that the levers are the work done per message, max.poll.records, and the fetch sizing that decides how much arrives per round trip.",
    "This assumes rates hold steady. Real catch-up happens during the quiet hours, so if the produce rate has a daily trough the real answer is better than this and the shape matters more than the total.",
  ];
}

export function lagDiagram(spec: LagSpec): Diagram | null {
  const r = computeLag(spec);
  if (spec.consumeRatePerSec <= 0 && spec.produceRatePerSec <= 0) return null;
  const total = Math.max(spec.produceRatePerSec, spec.consumeRatePerSec);
  if (total <= 0) return null;
  // The whole answer is a proportion: how much of the consume rate is spent
  // keeping up with new records, and how little is left to drain the backlog.
  // A surplus that is a sliver is the most useful thing this picture can say,
  // because it is the case where the estimate is fragile.
  const segments: DiagramSegment[] = r.clears
    ? [
        {
          label: `keeping up ${spec.produceRatePerSec}/s`,
          size: spec.produceRatePerSec,
          tone: "brand",
          title: `${spec.produceRatePerSec}/s of the consume rate is spent on newly arriving records and drains no backlog at all`,
        },
        {
          label: `surplus ${r.drainRatePerSec}/s`,
          size: r.drainRatePerSec,
          tone: "emerald",
          title: `${r.drainRatePerSec}/s is what actually shrinks the backlog, and the only rate the catch-up time depends on`,
        },
      ]
    : [
        {
          label: `consumed ${spec.consumeRatePerSec}/s`,
          size: spec.consumeRatePerSec,
          tone: "brand",
          title: `${spec.consumeRatePerSec}/s read, which is not enough to keep up with ${spec.produceRatePerSec}/s arriving`,
        },
        {
          label: `shortfall ${-r.drainRatePerSec}/s`,
          size: Math.max(0, -r.drainRatePerSec),
          tone: "violet",
          title: `the backlog grows by ${-r.drainRatePerSec}/s, so it never clears`,
        },
      ];

  return {
    start: "0",
    end: `${total}/s`,
    segments: positive(segments),
    caption: r.clears
      ? `Clears in ${formatDuration(r.secondsToClear)}. Only the surplus drains the backlog, and there is ${formatBytes(r.lagBytes)} of it to read.`
      : `The backlog does not shrink. Consumers have to exceed ${spec.produceRatePerSec}/s before any catch-up begins at all.`,
  };
}
