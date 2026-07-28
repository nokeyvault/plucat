// Four Kafka calculators that the disk, partition, cluster and lag calculators in
// `kafka-sizing.ts` do not answer.
//
// The roadmap listed six. Two of them, the throughput/bandwidth calculator and the
// replication traffic calculator, are not here on purpose: `computeCluster` in
// `kafka-sizing.ts` already computes ingress, replication at RF-1, consumer egress,
// per-broker in and out, the NIC budget and which constraint binds. A second page
// over the same arithmetic is the fragmentation the roadmap rejects in the text of
// those very rows, so they are recorded as folded in KAFKA.md rather than built.
//
// What is here is what that module does not compute:
//
//   1. batching      per-partition batch fill against linger, and the buffer
//                    exhaustion that partition count causes
//   2. segments      when a segment actually rolls, and why retention.ms can be
//                    ignored for far longer than it says
//   3. rebalance     how long a group is stopped, and what static membership
//                    removes
//   4. cost          the visitor's own rates, because a bundled price table rots
//
// Every figure is arithmetic on what the visitor typed. Nothing here contacts a
// broker or a pricing API, and there is no bundled rate table anywhere in it.

import type { Diagram, DiagramSegment } from "./diagram";
import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText } from "./spec-form";
import { formatBytes, formatDuration, formatRate, RETENTION_UNITS, WARN } from "./kafka-sizing";

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

/** Seconds in a 30 day month, which is what every cloud bill prorates against. */
const MONTH_SECONDS = 30 * 24 * 3600;
const MONTH_HOURS = 30 * 24;

const positive = (segments: DiagramSegment[]): DiagramSegment[] =>
  segments.filter((segment) => Number.isFinite(segment.size) && segment.size > 0);

/**
 * A usable number, or the fallback.
 *
 * `readNumber` already refuses NaN when a form is the source, so nothing from the
 * UI arrives non-finite. This exists because the compute functions are exported
 * and a report is worse than useless when it renders "NaN records/s": every figure
 * on the page becomes suspect, including the ones that are right. Sanitising at the
 * boundary rather than at each `toFixed` means one guard instead of thirty, and it
 * cannot be forgotten when a line is added.
 *
 * Infinity is left to the formatters, which say "unbounded" and "never" for it.
 * Those are real answers: a segment at a zero write rate genuinely never fills.
 */
const finite = (value: number, fallback = 0): number =>
  Number.isFinite(value) ? value : fallback;

/** A count with its noun pluralised, because "1 partitions" reads as a bug. */
const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Milliseconds as something readable, keeping sub-second precision. */
const formatMs = (ms: number): string => {
  if (!Number.isFinite(ms)) return "never";
  if (ms < 1) return `${(ms * 1000).toFixed(0)} us`;
  if (ms < 1000) return `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  return formatDuration(ms / 1000);
};

/**
 * A fraction as a percentage.
 *
 * Non-finite gets a word rather than "Infinity%": a ratio against a zero
 * denominator is a real state here, since buffer.memory can legitimately be typed
 * as 0, and "Infinity% committed" reads as a broken page rather than as an answer.
 */
const percent = (fraction: number): string =>
  Number.isFinite(fraction) ? `${(fraction * 100).toFixed(0)}%` : "unbounded";

/** A money figure. No currency symbol: the visitor's rates set the currency. */
const money = (amount: number): string => {
  if (!Number.isFinite(amount)) return "unbounded";
  if (amount >= 1000) return amount.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (amount >= 1) return amount.toFixed(2);
  return amount.toFixed(4);
};

// --- 1. batch.size and linger.ms ------------------------------------------

export interface BatchSpec {
  messagesPerSec: number;
  avgMessageBytes: number;
  partitions: number;
  /** `batch.size`, per partition, in bytes. */
  batchSizeBytes: number;
  lingerMs: number;
  /** `buffer.memory`, shared across every partition the producer writes to. */
  bufferMemoryBytes: number;
  /** `max.request.size`, which caps one request rather than one batch. */
  maxRequestSizeBytes: number;
  maxInFlight: number;
  /** Round trip to the leader and back, including the acks wait. */
  rttMs: number;
  brokers: number;
  compressionRatio: number;
}

export interface BatchResult {
  recordsPerSecPerPartition: number;
  bytesPerSecPerPartition: number;
  /** How long `batch.size` takes to fill at this rate, ignoring linger. */
  fillMs: number;
  /**
   * The window a batch actually accumulates over.
   *
   * With `linger.ms` set it is the earlier of linger and a full batch. With
   * linger at 0 it is **not** zero: the sender cannot start another request until
   * an in-flight slot frees, so records accumulate for that long anyway.
   */
  windowMs: number;
  /** Which of the three ends the batch. */
  boundBy: "batch.size" | "linger.ms" | "in-flight";
  recordsPerBatch: number;
  /** Batch bytes before compression. */
  batchBytes: number;
  compressedBatchBytes: number;
  batchFillFraction: number;
  /** Requests per second across the cluster. A request carries many partitions. */
  requestsPerSec: number;
  partitionsPerRequest: number;
  requestBytes: number;
  /** Latency the producer adds on top of the round trip. */
  addedLatencyMs: number;
  totalLatencyMs: number;
  /** What `batch.size` times partitions reserves against `buffer.memory`. */
  bufferReservedBytes: number;
  bufferFraction: number;
}

/** Every numeric field made finite, so no downstream arithmetic can produce NaN. */
const sanitiseBatch = (spec: BatchSpec): BatchSpec => ({
  ...spec,
  messagesPerSec: finite(spec.messagesPerSec),
  avgMessageBytes: finite(spec.avgMessageBytes),
  partitions: finite(spec.partitions, 1),
  batchSizeBytes: finite(spec.batchSizeBytes),
  lingerMs: finite(spec.lingerMs),
  bufferMemoryBytes: finite(spec.bufferMemoryBytes),
  maxRequestSizeBytes: finite(spec.maxRequestSizeBytes),
  maxInFlight: finite(spec.maxInFlight, 1),
  rttMs: finite(spec.rttMs),
  brokers: finite(spec.brokers, 1),
  compressionRatio: finite(spec.compressionRatio, 1),
});

export function computeBatching(raw: BatchSpec): BatchResult {
  const spec = sanitiseBatch(raw);
  const partitions = Math.max(1, spec.partitions);
  const brokers = Math.max(1, spec.brokers);
  const recordsPerSecPerPartition = spec.messagesPerSec / partitions;
  const bytesPerSecPerPartition = recordsPerSecPerPartition * spec.avgMessageBytes;

  // Time for one partition's accumulator to reach batch.size at this rate.
  const fillMs =
    bytesPerSecPerPartition > 0 ? (spec.batchSizeBytes / bytesPerSecPerPartition) * 1000 : Infinity;

  // linger.ms=0 does not mean unbatched, which is the single most common
  // misreading of this setting. The sender thread sends a batch as soon as one is
  // ready, but it can only have max.in.flight.requests.per.connection requests
  // outstanding, so once it is saturated the next batch accumulates for as long as
  // it takes a slot to free: a round trip divided by the in-flight limit. At a
  // high enough rate that window is what decides batch size, not the config.
  const inFlightMs = spec.rttMs / Math.max(1, spec.maxInFlight);
  const lingerWindow = spec.lingerMs > 0 ? spec.lingerMs : inFlightMs;
  const windowMs = Math.min(fillMs, lingerWindow);

  const boundBy: BatchResult["boundBy"] =
    fillMs <= lingerWindow ? "batch.size" : spec.lingerMs > 0 ? "linger.ms" : "in-flight";

  // A batch holds whatever arrived in the window, and never more than batch.size.
  // The floor of one record matters: a record larger than batch.size still gets
  // sent, in a batch of its own, which is how batch.size stops being a batch size.
  const byWindow = (windowMs / 1000) * recordsPerSecPerPartition;
  const byCapacity = spec.avgMessageBytes > 0 ? spec.batchSizeBytes / spec.avgMessageBytes : Infinity;
  const recordsPerBatch = Math.max(1, Math.min(byWindow, byCapacity));

  const batchBytes = recordsPerBatch * spec.avgMessageBytes;
  const compressedBatchBytes = batchBytes * spec.compressionRatio;
  const batchFillFraction = spec.batchSizeBytes > 0 ? batchBytes / spec.batchSizeBytes : 0;

  // Requests are per broker, not per partition: one ProduceRequest carries a batch
  // for every partition on that broker that has data ready. Counting a request per
  // partition overstates request rate by the partitions-per-broker factor, which is
  // the arithmetic error that makes people think they need more brokers.
  const partitionsPerRequest = Math.max(1, partitions / brokers);
  const requestsPerSec = windowMs > 0 && Number.isFinite(windowMs) ? (1000 / windowMs) * brokers : 0;
  const requestBytes = compressedBatchBytes * partitionsPerRequest;

  // The wait is latency the producer chose to add. It buys throughput and costs
  // exactly this much, per record, on top of the round trip.
  const addedLatencyMs = Number.isFinite(windowMs) ? windowMs : 0;
  const totalLatencyMs = addedLatencyMs + spec.rttMs;

  // buffer.memory is shared, and the accumulator reserves batch.size per partition
  // it is writing to. Partitions times batch.size exceeding buffer.memory is a
  // producer that blocks in send() for up to max.block.ms and then throws, and it
  // is reached by raising batch.size on a topic with many partitions.
  const bufferReservedBytes = spec.batchSizeBytes * partitions;
  const bufferFraction =
    spec.bufferMemoryBytes > 0 ? bufferReservedBytes / spec.bufferMemoryBytes : Infinity;

  return {
    recordsPerSecPerPartition,
    bytesPerSecPerPartition,
    fillMs,
    windowMs,
    boundBy,
    recordsPerBatch,
    batchBytes,
    compressedBatchBytes,
    batchFillFraction,
    requestsPerSec,
    partitionsPerRequest,
    requestBytes,
    addedLatencyMs,
    totalLatencyMs,
    bufferReservedBytes,
    bufferFraction,
  };
}

export const BATCH_SECTIONS: SpecSection[] = [
  {
    legend: "Traffic",
    hint: "One producer writing one topic. Batching happens per partition, so the partition count matters as much as the rate.",
    fields: [
      { name: "messagesPerSec", label: "Messages per second", type: "number", value: 20000, min: 0, step: 100 },
      {
        name: "avgMessageBytes",
        label: "Average record size in bytes",
        type: "number",
        value: 512,
        min: 1,
        step: 1,
        hint: "Key, value and headers. A record larger than batch.size is still sent, alone, which makes batch.size stop meaning anything.",
      },
      { name: "partitions", label: "Partitions", type: "number", value: 12, min: 1, step: 1 },
      { name: "brokers", label: "Brokers holding those partitions", type: "number", value: 3, min: 1, step: 1, hint: "One request carries every ready partition on one broker, so this divides the request rate." },
      {
        name: "compressionRatio",
        label: "Compression ratio",
        type: "number",
        value: 0.35,
        min: 0.01,
        max: 1,
        step: 0.05,
        hint: "Stored divided by raw. Compression is applied per batch, so a bigger batch compresses better than this single figure can express.",
      },
    ],
  },
  {
    legend: "Producer settings",
    fields: [
      {
        name: "batchSizeBytes",
        label: "batch.size",
        type: "number",
        value: 16384,
        min: 0,
        step: 1024,
        hint: "Default 16384, per partition. This is a byte cap on one batch, not a target.",
      },
      {
        name: "lingerMs",
        label: "linger.ms",
        type: "number",
        value: 0,
        min: 0,
        step: 1,
        hint: "Default 0. Zero does not mean unbatched: batches still form while a request is in flight.",
      },
      {
        name: "bufferMemoryBytes",
        label: "buffer.memory",
        type: "number",
        value: 33554432,
        min: 0,
        step: 1048576,
        hint: "Default 33554432, 32 MiB, shared across all partitions. batch.size times partitions is what gets reserved against it.",
      },
      {
        name: "maxRequestSizeBytes",
        label: "max.request.size",
        type: "number",
        value: 1048576,
        min: 0,
        step: 1024,
        hint: "Default 1048576. Caps one request, and the broker's message.max.bytes caps what it will accept.",
      },
      {
        name: "maxInFlight",
        label: "max.in.flight.requests.per.connection",
        type: "number",
        value: 5,
        min: 1,
        max: 100,
        step: 1,
        hint: "Default 5. With idempotence off, anything above 1 can reorder on retry.",
      },
    ],
  },
  {
    legend: "Round trip",
    fields: [
      {
        name: "rttMs",
        label: "Round trip to the leader in milliseconds",
        type: "number",
        value: 5,
        min: 0.1,
        step: 0.5,
        hint: "Send to acknowledgement, including the acks=all wait for followers. Same-zone is often under a millisecond; cross-region is tens.",
      },
    ],
  },
];

export const readBatchSpec = (data: FormData): BatchSpec => ({
  messagesPerSec: readNumber(data, "messagesPerSec", 20000),
  avgMessageBytes: readNumber(data, "avgMessageBytes", 512),
  partitions: readNumber(data, "partitions", 12),
  batchSizeBytes: readNumber(data, "batchSizeBytes", 16384),
  lingerMs: readNumber(data, "lingerMs", 0),
  bufferMemoryBytes: readNumber(data, "bufferMemoryBytes", 33554432),
  maxRequestSizeBytes: readNumber(data, "maxRequestSizeBytes", 1048576),
  maxInFlight: readNumber(data, "maxInFlight", 5),
  rttMs: readNumber(data, "rttMs", 5),
  brokers: readNumber(data, "brokers", 3),
  compressionRatio: readNumber(data, "compressionRatio", 0.35),
});

export function generateBatchReport(raw: BatchSpec): string {
  const spec = sanitiseBatch(raw);
  const r = computeBatching(spec);
  const lines: string[] = [];

  lines.push("Kafka producer batching");
  lines.push("=======================");
  lines.push("");
  lines.push(`Rate                    ${spec.messagesPerSec.toLocaleString("en-US")} records/s over ${plural(Math.max(1, spec.partitions), "partition")}`);
  lines.push(`Per partition           ${r.recordsPerSecPerPartition.toFixed(1)} records/s, ${formatRate(r.bytesPerSecPerPartition)}`);
  lines.push("");
  lines.push("Batch");
  lines.push("-----");
  lines.push(`batch.size fills in     ${formatMs(r.fillMs)}`);
  lines.push(`Accumulation window     ${formatMs(r.windowMs)}, bound by ${r.boundBy}`);
  lines.push(`Records per batch       ${r.recordsPerBatch.toFixed(1)}`);
  lines.push(`Batch bytes             ${formatBytes(r.batchBytes)} raw, ${formatBytes(r.compressedBatchBytes)} compressed`);
  lines.push(`batch.size used         ${percent(r.batchFillFraction)} of ${formatBytes(spec.batchSizeBytes)}`);
  lines.push("");
  lines.push("Requests");
  lines.push("--------");
  lines.push(`Requests per second     ${r.requestsPerSec.toFixed(1)} across ${plural(Math.max(1, spec.brokers), "broker")}`);
  lines.push(`Partitions per request  ${r.partitionsPerRequest.toFixed(1)}`);
  lines.push(`Request bytes           ${formatBytes(r.requestBytes)} against max.request.size ${formatBytes(spec.maxRequestSizeBytes)}`);
  lines.push("");
  lines.push("Latency");
  lines.push("-------");
  lines.push(`Added by batching       ${formatMs(r.addedLatencyMs)}`);
  lines.push(`Round trip              ${formatMs(spec.rttMs)}`);
  lines.push(`Producer-side total     ${formatMs(r.totalLatencyMs)}`);
  lines.push("");
  lines.push("Memory");
  lines.push("------");
  lines.push(`Reserved                ${formatBytes(r.bufferReservedBytes)} = batch.size x ${plural(Math.max(1, spec.partitions), "partition")}`);
  lines.push(`buffer.memory           ${formatBytes(spec.bufferMemoryBytes)}, ${percent(r.bufferFraction)} committed`);

  const warnings: string[] = [];

  if (spec.avgMessageBytes > spec.batchSizeBytes && spec.batchSizeBytes > 0) {
    warnings.push(
      `${WARN} a ${formatBytes(spec.avgMessageBytes)} record does not fit in batch.size ${formatBytes(spec.batchSizeBytes)}, so every batch holds exactly one record. Batching is off, linger.ms cannot help, and compression has a single record to work with. Raise batch.size above the record size before tuning anything else.`,
    );
  }
  if (r.bufferFraction > 1) {
    warnings.push(
      `${WARN} batch.size x partitions is ${formatBytes(r.bufferReservedBytes)} against buffer.memory ${formatBytes(spec.bufferMemoryBytes)}. The accumulator cannot hold a full batch for every partition at once, so send() blocks for up to max.block.ms and then throws TimeoutException under load. This is the failure that raising batch.size on a many-partition topic causes, and it looks like a broker problem from the application side.`,
    );
  } else if (r.bufferFraction > 0.8) {
    warnings.push(
      `${WARN} batch.size x partitions is ${percent(r.bufferFraction)} of buffer.memory. There is no headroom for a slow broker: when one leader stops acknowledging, its batches stay resident and the remaining partitions share what is left.`,
    );
  }
  if (r.requestBytes > spec.maxRequestSizeBytes && spec.maxRequestSizeBytes > 0) {
    warnings.push(
      `${WARN} a request carrying ${r.partitionsPerRequest.toFixed(1)} partitions is ${formatBytes(r.requestBytes)}, over max.request.size ${formatBytes(spec.maxRequestSizeBytes)}. The producer splits it, which is fine, but the broker's message.max.bytes and the topic's max.message.bytes must also be above your largest single batch or the send is rejected outright with RecordTooLargeException.`,
    );
  }
  if (spec.lingerMs === 0 && r.boundBy === "in-flight") {
    warnings.push(
      `${WARN} linger.ms is 0 and batches are ending because the in-flight limit is reached, not because they are full: ${formatMs(r.windowMs)} is the round trip divided by ${spec.maxInFlight}. Batch size is being decided by network latency rather than by configuration, so the same code batches differently in a different network. Setting linger.ms to something explicit makes it predictable.`,
    );
  }
  if (r.batchFillFraction < 0.25 && spec.batchSizeBytes > 0 && spec.avgMessageBytes <= spec.batchSizeBytes) {
    warnings.push(
      `${WARN} batches are leaving ${percent(r.batchFillFraction)} full. Raising batch.size will not help, because the batch is not size bound: it is going out after ${formatMs(r.windowMs)}. Raise linger.ms if the added latency is affordable, or accept the request rate.`,
    );
  }
  if (spec.lingerMs > 0 && r.boundBy === "batch.size") {
    warnings.push(
      `${WARN} linger.ms=${spec.lingerMs} has no effect at this rate: batch.size fills in ${formatMs(r.fillMs)}, well before the linger expires. Batches are already going out full, so the only way to make them bigger is a larger batch.size.`,
    );
  }
  if (spec.maxInFlight > 1) {
    warnings.push(
      `${WARN} max.in.flight.requests.per.connection=${spec.maxInFlight} reorders records on retry unless enable.idempotence=true. With idempotence on, up to 5 is safe and ordering is preserved; without it, one retried batch arrives after the batch behind it.`,
    );
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function batchNotes(raw: BatchSpec): string[] {
  const spec = sanitiseBatch(raw);
  const r = computeBatching(spec);
  return [
    `linger.ms=0 is not "no batching". A batch is sent when the sender thread is free, and it is only free when an in-flight slot opens, so records accumulate for about ${formatMs(r.windowMs)} regardless. That is why raising throughput on a busy producer often improves batching without any config change.`,
    "batch.size is per partition and buffer.memory is shared. Multiplying batch.size by the partition count gives what the accumulator wants to reserve, and exceeding buffer.memory blocks send() rather than degrading gracefully.",
    "A request is per broker, not per partition. One ProduceRequest carries a batch for every partition on that broker with data ready, which is why request rate falls when partitions are concentrated and rises when they are spread.",
    "Compression runs on the batch, not the record. A half-empty batch compresses worse than a full one, so the ratio you measure in production depends on the batching you achieve, not only on the data.",
  ];
}

export function batchDiagram(raw: BatchSpec): Diagram | null {
  const spec = sanitiseBatch(raw);
  const r = computeBatching(spec);
  if (spec.batchSizeBytes <= 0) return null;
  const used = Math.min(r.batchBytes, spec.batchSizeBytes);
  const unused = Math.max(0, spec.batchSizeBytes - used);

  const segments = positive([
    {
      label: `used ${formatBytes(used)}`,
      size: used,
      tone: "brand",
      divisions: r.recordsPerBatch <= 40 ? Math.round(r.recordsPerBatch) : 0,
      title: `${r.recordsPerBatch.toFixed(1)} records, ended by ${r.boundBy}`,
    },
    {
      label: unused > 0 ? `unused ${formatBytes(unused)}` : "",
      size: unused,
      tone: "free",
      title: `${formatBytes(unused)} of batch.size never filled, because the batch left after ${formatMs(r.windowMs)}`,
    },
  ]);

  // The tracks answer the question the bar cannot: of the three things that can
  // end a batch, which one happens first. The shortest row is the answer.
  const axis = Math.max(
    Number.isFinite(r.fillMs) ? r.fillMs : 0,
    spec.lingerMs,
    r.windowMs,
    spec.rttMs / Math.max(1, spec.maxInFlight),
  );

  return {
    start: "0",
    end: formatBytes(spec.batchSizeBytes),
    segments,
    tracks:
      axis > 0
        ? {
            axisStart: 0,
            axisSize: axis,
            rows: [
              {
                label: "batch.size full",
                spans: [
                  {
                    start: 0,
                    size: Number.isFinite(r.fillMs) ? Math.min(r.fillMs, axis) : axis,
                    tone: "sky",
                    title: Number.isFinite(r.fillMs) ? `full after ${formatMs(r.fillMs)}` : "never fills at this rate",
                  },
                ],
              },
              {
                label: "linger.ms",
                spans: [
                  {
                    start: 0,
                    size: spec.lingerMs > 0 ? Math.min(spec.lingerMs, axis) : 0,
                    tone: "violet",
                    title: spec.lingerMs > 0 ? `linger expires after ${formatMs(spec.lingerMs)}` : "linger.ms is 0",
                  },
                ],
              },
              {
                label: "in-flight slot",
                spans: [
                  {
                    start: 0,
                    size: Math.min(spec.rttMs / Math.max(1, spec.maxInFlight), axis),
                    tone: "emerald",
                    title: `a slot frees after ${formatMs(spec.rttMs / Math.max(1, spec.maxInFlight))}, which batches at linger.ms=0`,
                  },
                ],
              },
            ],
          }
        : undefined,
    caption: `Batches leave after ${formatMs(r.windowMs)}, ${percent(r.batchFillFraction)} full, bound by ${r.boundBy}. The shortest track is what ends the batch.`,
  };
}

// --- 2. segment and index sizing ------------------------------------------

export interface SegmentSpec {
  bytesPerSecPerPartition: number;
  segmentBytes: number;
  /** `segment.ms`, as a value and unit pair. */
  segmentValue: number;
  segmentUnit: string;
  retentionValue: number;
  retentionUnit: string;
  /** `index.interval.bytes`, how often an offset index entry is written. */
  indexIntervalBytes: number;
  /** `segment.index.bytes`, the preallocated size of each index file. */
  segmentIndexBytes: number;
  partitions: number;
  replicationFactor: number;
  brokers: number;
}

export interface SegmentResult {
  /** Time for the active segment to reach segment.bytes. */
  fillSeconds: number;
  segmentMs: number;
  retentionSeconds: number;
  /**
   * The size the index cap allows a segment to reach.
   *
   * A segment also rolls when its offset index is full, which makes
   * index.interval.bytes an indirect cap on segment size. With the defaults it is
   * terabytes and never binds; with a small index.interval.bytes it binds first.
   */
  indexBoundBytes: number;
  /** What actually ends the segment. */
  rollBy: "segment.bytes" | "segment.ms" | "index full";
  /** How long one segment covers, once all three limits are considered. */
  segmentSpanSeconds: number;
  effectiveSegmentBytes: number;
  segmentsPerPartition: number;
  /** Index entries written per segment, and the bytes they occupy. */
  offsetIndexEntries: number;
  offsetIndexBytes: number;
  timeIndexBytes: number;
  /** Index files are preallocated at full size while the segment is active. */
  activePreallocatedBytes: number;
  openFilesPerBroker: number;
  /** Data held past retention because the active segment cannot be deleted. */
  overshootSeconds: number;
}

const sanitiseSegment = (spec: SegmentSpec): SegmentSpec => ({
  ...spec,
  bytesPerSecPerPartition: finite(spec.bytesPerSecPerPartition),
  segmentBytes: finite(spec.segmentBytes),
  segmentValue: finite(spec.segmentValue),
  retentionValue: finite(spec.retentionValue),
  indexIntervalBytes: finite(spec.indexIntervalBytes),
  segmentIndexBytes: finite(spec.segmentIndexBytes),
  partitions: finite(spec.partitions, 1),
  replicationFactor: finite(spec.replicationFactor, 1),
  brokers: finite(spec.brokers, 1),
});

export function computeSegments(raw: SegmentSpec): SegmentResult {
  const spec = sanitiseSegment(raw);
  const partitions = Math.max(1, spec.partitions);
  const brokers = Math.max(1, spec.brokers);
  const rf = Math.max(1, spec.replicationFactor);

  const fillSeconds =
    spec.bytesPerSecPerPartition > 0 ? spec.segmentBytes / spec.bytesPerSecPerPartition : Infinity;
  const segmentMs = spec.segmentValue * (RETENTION_UNITS[spec.segmentUnit] ?? 86400) * 1000;
  const retentionSeconds = spec.retentionValue * (RETENTION_UNITS[spec.retentionUnit] ?? 86400);

  // An offset index entry is 8 bytes: a 4 byte relative offset and a 4 byte
  // physical position. One is written every index.interval.bytes of log, so the
  // index fills after (segment.index.bytes / 8) intervals, and the segment rolls
  // when the index is full. That makes a small index.interval.bytes an accidental
  // cap on segment size.
  const maxEntries = spec.indexIntervalBytes > 0 ? Math.floor(spec.segmentIndexBytes / 8) : Infinity;
  const indexBoundBytes = maxEntries * spec.indexIntervalBytes;

  const byBytes = Math.min(spec.segmentBytes, indexBoundBytes);
  const timeToByteLimit =
    spec.bytesPerSecPerPartition > 0 ? byBytes / spec.bytesPerSecPerPartition : Infinity;
  const segmentSpanSeconds = Math.min(timeToByteLimit, segmentMs / 1000);

  const rollBy: SegmentResult["rollBy"] =
    segmentMs / 1000 < timeToByteLimit
      ? "segment.ms"
      : indexBoundBytes < spec.segmentBytes
        ? "index full"
        : "segment.bytes";

  const effectiveSegmentBytes = Math.min(
    byBytes,
    spec.bytesPerSecPerPartition * segmentSpanSeconds,
  );

  const segmentsPerPartition =
    segmentSpanSeconds > 0 && Number.isFinite(segmentSpanSeconds)
      ? Math.max(1, Math.ceil(retentionSeconds / segmentSpanSeconds))
      : 1;

  const offsetIndexEntries =
    spec.indexIntervalBytes > 0 ? Math.ceil(effectiveSegmentBytes / spec.indexIntervalBytes) : 0;
  const offsetIndexBytes = offsetIndexEntries * 8;
  // A time index entry is 12 bytes: an 8 byte timestamp and a 4 byte relative
  // offset. It is written on the same interval as the offset index.
  const timeIndexBytes = offsetIndexEntries * 12;

  // Both index files are preallocated to segment.index.bytes and only truncated
  // when the segment rolls, so an almost-empty active segment still shows the full
  // size on disk. At the 10 MiB default that is 20 MiB per active partition.
  const activePreallocatedBytes = spec.segmentIndexBytes * 2 * partitions * rf;

  // Log, offset index and time index per segment, and a replica is a full copy.
  const openFilesPerBroker = Math.ceil((segmentsPerPartition * partitions * rf * 3) / brokers);

  // Retention cannot delete the active segment, so the oldest record survives for
  // its retention plus however long the segment it lives in stays open.
  const overshootSeconds = Number.isFinite(segmentSpanSeconds) ? segmentSpanSeconds : Infinity;

  return {
    fillSeconds,
    segmentMs,
    retentionSeconds,
    indexBoundBytes,
    rollBy,
    segmentSpanSeconds,
    effectiveSegmentBytes,
    segmentsPerPartition,
    offsetIndexEntries,
    offsetIndexBytes,
    timeIndexBytes,
    activePreallocatedBytes,
    openFilesPerBroker,
    overshootSeconds,
  };
}

export const SEGMENT_SECTIONS: SpecSection[] = [
  {
    legend: "Write rate",
    hint: "Per partition, because segments roll per partition. Divide a topic's total rate by its partition count.",
    fields: [
      {
        name: "bytesPerSecPerPartition",
        label: "Bytes per second, per partition",
        type: "number",
        value: 262144,
        min: 0,
        step: 1024,
        hint: "After compression, since that is what reaches the log. 262144 is 256 KiB/s.",
      },
      { name: "partitions", label: "Partitions", type: "number", value: 12, min: 1, step: 1 },
      { name: "replicationFactor", label: "Replication factor", type: "number", value: 3, min: 1, max: 10, step: 1 },
      { name: "brokers", label: "Brokers", type: "number", value: 3, min: 1, step: 1 },
    ],
  },
  {
    legend: "Segment settings",
    fields: [
      {
        name: "segmentBytes",
        label: "segment.bytes",
        type: "number",
        value: 1073741824,
        min: 1048576,
        step: 1048576,
        hint: "Default 1073741824, one GiB. The broker default is log.segment.bytes.",
      },
      { name: "segmentValue", label: "segment.ms", type: "number", value: 7, min: 0, step: 1 },
      {
        name: "segmentUnit",
        label: "Unit",
        type: "select",
        value: "days",
        options: ["minutes", "hours", "days", "weeks"],
        hint: "Default is 7 days. Whichever of segment.bytes and segment.ms arrives first rolls the segment.",
      },
      {
        name: "indexIntervalBytes",
        label: "index.interval.bytes",
        type: "number",
        value: 4096,
        min: 1,
        step: 1024,
        hint: "Default 4096. One offset index entry per this much log, and the index filling up also rolls the segment.",
      },
      {
        name: "segmentIndexBytes",
        label: "segment.index.bytes",
        type: "number",
        value: 10485760,
        min: 1024,
        step: 1048576,
        hint: "Default 10485760, 10 MiB. Preallocated in full for the active segment, and for the time index as well.",
      },
    ],
  },
  {
    legend: "Retention",
    fields: [
      { name: "retentionValue", label: "retention.ms", type: "number", value: 7, min: 0, step: 1 },
      { name: "retentionUnit", label: "Unit", type: "select", value: "days", options: ["minutes", "hours", "days", "weeks"] },
    ],
  },
];

export const readSegmentSpec = (data: FormData): SegmentSpec => ({
  bytesPerSecPerPartition: readNumber(data, "bytesPerSecPerPartition", 262144),
  segmentBytes: readNumber(data, "segmentBytes", 1073741824),
  segmentValue: readNumber(data, "segmentValue", 7),
  segmentUnit: readText(data, "segmentUnit", "days"),
  retentionValue: readNumber(data, "retentionValue", 7),
  retentionUnit: readText(data, "retentionUnit", "days"),
  indexIntervalBytes: readNumber(data, "indexIntervalBytes", 4096),
  segmentIndexBytes: readNumber(data, "segmentIndexBytes", 10485760),
  partitions: readNumber(data, "partitions", 12),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  brokers: readNumber(data, "brokers", 3),
});

export function generateSegmentReport(raw: SegmentSpec): string {
  const spec = sanitiseSegment(raw);
  const r = computeSegments(spec);
  const lines: string[] = [];

  lines.push("Kafka segment and index sizing");
  lines.push("==============================");
  lines.push("");
  lines.push(`Write rate              ${formatRate(spec.bytesPerSecPerPartition)} per partition`);
  lines.push(`Retention               ${formatDuration(r.retentionSeconds)}`);
  lines.push("");
  lines.push("Rolling");
  lines.push("-------");
  lines.push(`segment.bytes reached   ${formatDuration(r.fillSeconds)}`);
  lines.push(`segment.ms reached      ${formatDuration(r.segmentMs / 1000)}`);
  lines.push(`Index cap allows        ${formatBytes(r.indexBoundBytes)} per segment`);
  lines.push(`Rolls by                ${r.rollBy} after ${formatDuration(r.segmentSpanSeconds)}`);
  lines.push(`Actual segment size     ${formatBytes(r.effectiveSegmentBytes)}`);
  lines.push("");
  lines.push("Files");
  lines.push("-----");
  lines.push(`Segments per partition  ${r.segmentsPerPartition}`);
  lines.push(`Offset index entries    ${r.offsetIndexEntries.toLocaleString("en-US")} per segment, ${formatBytes(r.offsetIndexBytes)}`);
  lines.push(`Time index              ${formatBytes(r.timeIndexBytes)} per segment`);
  lines.push(`Preallocated, active    ${formatBytes(r.activePreallocatedBytes)} across the cluster`);
  lines.push(`Open files per broker   ${r.openFilesPerBroker.toLocaleString("en-US")}`);
  lines.push("");
  lines.push("Retention accuracy");
  lines.push("------------------");
  lines.push(`Overshoot               up to ${formatDuration(r.overshootSeconds)} past retention.ms`);

  const warnings: string[] = [];

  if (r.segmentMs / 1000 > r.retentionSeconds && r.retentionSeconds > 0) {
    warnings.push(
      `${WARN} segment.ms is ${formatDuration(r.segmentMs / 1000)} against retention.ms of ${formatDuration(r.retentionSeconds)}. Retention deletes whole closed segments and never touches the active one, so if the segment does not fill first, data stays for up to ${formatDuration(r.segmentSpanSeconds)} regardless of retention.ms. This is the usual reason a topic with a short retention still holds old records, and it is a compliance problem rather than a disk one when the retention was set to satisfy a deletion promise.`,
    );
  }
  if (r.indexBoundBytes < spec.segmentBytes) {
    warnings.push(
      `${WARN} index.interval.bytes=${spec.indexIntervalBytes} with segment.index.bytes=${formatBytes(spec.segmentIndexBytes)} caps a segment at ${formatBytes(r.indexBoundBytes)}, below segment.bytes ${formatBytes(spec.segmentBytes)}. Segments will roll on a full index instead, so segment.bytes is not the setting in control and raising it changes nothing.`,
    );
  }
  if (r.openFilesPerBroker > 100000) {
    warnings.push(
      `${WARN} ${r.openFilesPerBroker.toLocaleString("en-US")} open log files per broker. Kafka holds every segment open, so this needs a matching nofile limit; the JVM default of 1024 is exceeded by a small cluster and the failure is "Too many open files" during recovery, not during steady state.`,
    );
  }
  if (r.segmentsPerPartition > 1000) {
    warnings.push(
      `${WARN} ${r.segmentsPerPartition.toLocaleString("en-US")} segments per partition. Startup scans every segment to build the index state, so broker restart time grows with this number, and it is the reason a broker that restarted in a minute last year now takes twenty.`,
    );
  }
  if (r.segmentsPerPartition <= 2 && r.retentionSeconds > 0) {
    warnings.push(
      `${WARN} only ${plural(r.segmentsPerPartition, "segment")} per partition over the retention window. Deletion granularity is one segment, so retention is coarse: the topic will swing between holding roughly the retention window and roughly twice it. A smaller segment.bytes or segment.ms makes retention track the setting more closely, at the cost of more files.`,
    );
  }
  if (spec.segmentIndexBytes >= 10 * MiB && spec.partitions * spec.replicationFactor > 500) {
    warnings.push(
      `${WARN} ${formatBytes(r.activePreallocatedBytes)} is preallocated for the active segments' indexes alone, because both index files are created at segment.index.bytes and only truncated on roll. On a cluster with many partitions this is real disk that df reports and no Kafka metric explains.`,
    );
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function segmentNotes(raw: SegmentSpec): string[] {
  const spec = sanitiseSegment(raw);
  const r = computeSegments(spec);
  return [
    `Retention deletes closed segments, never the active one. The oldest record here can survive its retention by up to ${formatDuration(r.overshootSeconds)}, which is the segment span, and no amount of lowering retention.ms changes that.`,
    "A segment rolls on whichever of three limits arrives first: segment.bytes, segment.ms, or a full offset index. The third surprises people, because index.interval.bytes looks like a read-path tuning knob rather than a cap on segment size.",
    "Both index files are preallocated to segment.index.bytes for the active segment and truncated on roll, so a new partition costs 20 MiB of disk at the defaults before it holds any data.",
    "Every segment is an open file handle times three. This is a broker restart time and an ulimit question long before it is a disk space question.",
  ];
}

export function segmentDiagram(raw: SegmentSpec): Diagram | null {
  const spec = sanitiseSegment(raw);
  const r = computeSegments(spec);
  if (r.retentionSeconds <= 0 || !Number.isFinite(r.segmentSpanSeconds)) return null;

  const closed = Math.max(0, r.retentionSeconds);
  const active = r.overshootSeconds;

  const segments = positive([
    {
      label: `retention ${formatDuration(closed)}`,
      size: closed,
      tone: "brand",
      divisions: r.segmentsPerPartition <= 40 ? r.segmentsPerPartition : 0,
      title: `${plural(r.segmentsPerPartition, "segment")} of ${formatBytes(r.effectiveSegmentBytes)}, deleted whole`,
    },
    {
      label: `overshoot ${formatDuration(active)}`,
      size: active,
      tone: "free",
      title: `the active segment cannot be deleted, so data lives up to ${formatDuration(active)} past retention.ms`,
    },
  ]);

  const axis = Math.max(
    Number.isFinite(r.fillSeconds) ? r.fillSeconds : 0,
    r.segmentMs / 1000,
    r.segmentSpanSeconds,
  );

  return {
    start: "newest",
    end: `${formatDuration(closed + active)} old`,
    segments,
    tracks:
      axis > 0
        ? {
            axisStart: 0,
            axisSize: axis,
            rows: [
              {
                label: "segment.bytes",
                spans: [
                  {
                    start: 0,
                    size: Number.isFinite(r.fillSeconds) ? Math.min(r.fillSeconds, axis) : axis,
                    tone: "sky",
                    title: Number.isFinite(r.fillSeconds) ? `full after ${formatDuration(r.fillSeconds)}` : "never fills at this rate",
                  },
                ],
              },
              {
                label: "segment.ms",
                spans: [
                  { start: 0, size: Math.min(r.segmentMs / 1000, axis), tone: "violet", title: `expires after ${formatDuration(r.segmentMs / 1000)}` },
                ],
              },
              {
                label: "index full",
                spans: [
                  {
                    start: 0,
                    size:
                      spec.bytesPerSecPerPartition > 0
                        ? Math.min(r.indexBoundBytes / spec.bytesPerSecPerPartition, axis)
                        : axis,
                    tone: "emerald",
                    title: `the offset index caps a segment at ${formatBytes(r.indexBoundBytes)}`,
                  },
                ],
              },
            ],
          }
        : undefined,
    caption: `Rolls by ${r.rollBy}. The shortest track wins, and the pale block is data kept past retention because the active segment is never deleted.`,
  };
}

// --- 3. rebalance duration -------------------------------------------------

export interface RebalanceSpec {
  consumers: number;
  partitions: number;
  sessionTimeoutMs: number;
  heartbeatIntervalMs: number;
  maxPollIntervalMs: number;
  /** `group.initial.rebalance.delay.ms`, which only applies to an empty group. */
  initialRebalanceDelayMs: number;
  /** How long the slowest member takes to finish its current poll and rejoin. */
  pollProcessingMs: number;
  protocol: "eager" | "cooperative";
  staticMembership: boolean;
  /** A graceful close sends LeaveGroup; a kill does not. */
  gracefulShutdown: boolean;
  /** Consumers replaced one at a time, as in a deployment. */
  rollingRestartCount: number;
}

export interface RebalanceResult {
  /** How long before the coordinator knows a member is gone. */
  detectionMs: number;
  /** The JoinGroup barrier: every member must rejoin before assignment happens. */
  joinBarrierMs: number;
  syncMs: number;
  /** One rebalance, end to end. */
  singleRebalanceMs: number;
  /** How long partitions are unassigned, which is not the same as the rebalance. */
  unavailableMs: number;
  partitionsMoved: number;
  partitionsPerConsumer: number;
  /** Rebalances a rolling restart causes. */
  rebalanceCount: number;
  totalMs: number;
  /** The window a member may take before it is evicted mid-rebalance. */
  evictionRiskMs: number;
}

const sanitiseRebalance = (spec: RebalanceSpec): RebalanceSpec => ({
  ...spec,
  consumers: finite(spec.consumers, 1),
  partitions: finite(spec.partitions),
  sessionTimeoutMs: finite(spec.sessionTimeoutMs),
  heartbeatIntervalMs: finite(spec.heartbeatIntervalMs),
  maxPollIntervalMs: finite(spec.maxPollIntervalMs),
  initialRebalanceDelayMs: finite(spec.initialRebalanceDelayMs),
  pollProcessingMs: finite(spec.pollProcessingMs),
  rollingRestartCount: finite(spec.rollingRestartCount),
});

export function computeRebalance(raw: RebalanceSpec): RebalanceResult {
  const spec = sanitiseRebalance(raw);
  const consumers = Math.max(1, spec.consumers);
  const partitions = Math.max(0, spec.partitions);

  // A member that closes cleanly sends LeaveGroup and the coordinator reacts at
  // once. A killed member is only noticed when its session expires, which is why
  // kill -9 costs session.timeout.ms and a clean shutdown costs nothing.
  //
  // Static membership changes this again: a member with group.instance.id that
  // returns within session.timeout.ms resumes its own assignment and no rebalance
  // happens at all. That is the entire point of the feature.
  const detectionMs = spec.gracefulShutdown ? 0 : spec.sessionTimeoutMs;

  // Every member must send JoinGroup before the coordinator can assign, and a
  // member only notices the rebalance on its next poll. So the barrier is set by
  // the slowest member's remaining processing, bounded by max.poll.interval.ms:
  // past that the coordinator gives up on it and evicts it instead.
  const joinBarrierMs = Math.min(spec.pollProcessingMs, spec.maxPollIntervalMs);
  // SyncGroup is one round trip per member once the leader has computed the
  // assignment. It is small, and it is the part people assume dominates.
  const syncMs = 50 + consumers * 5;

  const partitionsPerConsumer = consumers > 0 ? partitions / consumers : partitions;

  // Eager revokes everything from everyone, so a rebalance stops the whole group.
  // Cooperative revokes only what moves, and costs a second rebalance to hand the
  // revoked partitions over.
  const rounds = spec.protocol === "cooperative" ? 2 : 1;
  const singleRebalanceMs = detectionMs + (joinBarrierMs + syncMs) * rounds;

  // What the application notices. Eager: every partition stops. Cooperative: only
  // the ones that move, and the rest keep being consumed throughout.
  const partitionsMoved =
    spec.protocol === "cooperative" ? Math.ceil(partitionsPerConsumer) : partitions;
  const unavailableMs =
    spec.protocol === "cooperative" ? joinBarrierMs + syncMs : singleRebalanceMs;

  // Static membership plus a restart inside the session timeout means no rebalance.
  // Without it, a rolling restart of N consumers is N rebalances, sequentially.
  const restarts = Math.max(0, spec.rollingRestartCount);
  const rebalanceCount = spec.staticMembership ? 0 : restarts * rounds;
  const totalMs = spec.staticMembership ? 0 : restarts * singleRebalanceMs;

  // If a member's processing outlasts max.poll.interval.ms it is evicted, which
  // starts another rebalance: the loop that shows up as a group rebalancing
  // forever without ever making progress.
  const evictionRiskMs = spec.maxPollIntervalMs - spec.pollProcessingMs;

  return {
    detectionMs,
    joinBarrierMs,
    syncMs,
    singleRebalanceMs,
    unavailableMs,
    partitionsMoved,
    partitionsPerConsumer,
    rebalanceCount,
    totalMs,
    evictionRiskMs,
  };
}

export const REBALANCE_SECTIONS: SpecSection[] = [
  {
    legend: "Group",
    fields: [
      { name: "consumers", label: "Consumers in the group", type: "number", value: 6, min: 1, step: 1 },
      { name: "partitions", label: "Partitions subscribed", type: "number", value: 24, min: 0, step: 1 },
      {
        name: "protocol",
        label: "Rebalance protocol",
        type: "select",
        value: "eager",
        options: [
          { value: "eager", label: "eager (RangeAssignor, RoundRobinAssignor)" },
          { value: "cooperative", label: "cooperative (CooperativeStickyAssignor)" },
        ],
        hint: "Eager revokes every partition from every member. Cooperative revokes only what moves, in two rounds.",
      },
      {
        name: "staticMembership",
        label: "Static membership (group.instance.id set)",
        type: "checkbox",
        checked: false,
        hint: "A member that returns inside session.timeout.ms keeps its own partitions and no rebalance happens at all.",
      },
    ],
  },
  {
    legend: "Timeouts",
    fields: [
      {
        name: "sessionTimeoutMs",
        label: "session.timeout.ms",
        type: "number",
        value: 45000,
        min: 1,
        step: 1000,
        hint: "Default 45000 since 3.0, and 10000 before it. This is what a killed consumer costs before anyone notices.",
      },
      {
        name: "heartbeatIntervalMs",
        label: "heartbeat.interval.ms",
        type: "number",
        value: 3000,
        min: 1,
        step: 500,
        hint: "Default 3000. Should stay at or below a third of session.timeout.ms so one lost heartbeat is not fatal.",
      },
      {
        name: "maxPollIntervalMs",
        label: "max.poll.interval.ms",
        type: "number",
        value: 300000,
        min: 1,
        step: 1000,
        hint: "Default 300000. Processing longer than this evicts the consumer, which starts another rebalance.",
      },
      {
        name: "initialRebalanceDelayMs",
        label: "group.initial.rebalance.delay.ms",
        type: "number",
        value: 3000,
        min: 0,
        step: 1000,
        hint: "Broker side, default 3000. Applies only to the first rebalance of an empty group, so a fleet starting together waits once rather than rebalancing per arrival.",
      },
    ],
  },
  {
    legend: "What is happening",
    fields: [
      {
        name: "pollProcessingMs",
        label: "Time the slowest member needs to finish its current batch",
        type: "number",
        value: 500,
        min: 0,
        step: 100,
        hint: "A member only joins the rebalance on its next poll, so this is what the whole group waits for.",
      },
      {
        name: "gracefulShutdown",
        label: "Consumers close cleanly (LeaveGroup sent)",
        type: "checkbox",
        checked: true,
        hint: "A clean close is noticed at once. SIGKILL, an OOM kill or a lost node costs the full session timeout.",
      },
      {
        name: "rollingRestartCount",
        label: "Consumers replaced in a rolling restart",
        type: "number",
        value: 6,
        min: 0,
        step: 1,
        hint: "One at a time. Without static membership this is one full rebalance each.",
      },
    ],
  },
];

export const readRebalanceSpec = (data: FormData): RebalanceSpec => ({
  consumers: readNumber(data, "consumers", 6),
  partitions: readNumber(data, "partitions", 24),
  sessionTimeoutMs: readNumber(data, "sessionTimeoutMs", 45000),
  heartbeatIntervalMs: readNumber(data, "heartbeatIntervalMs", 3000),
  maxPollIntervalMs: readNumber(data, "maxPollIntervalMs", 300000),
  initialRebalanceDelayMs: readNumber(data, "initialRebalanceDelayMs", 3000),
  pollProcessingMs: readNumber(data, "pollProcessingMs", 500),
  protocol: readText(data, "protocol", "eager") === "cooperative" ? "cooperative" : "eager",
  staticMembership: readBool(data, "staticMembership"),
  gracefulShutdown: readBool(data, "gracefulShutdown"),
  rollingRestartCount: readNumber(data, "rollingRestartCount", 6),
});

export function generateRebalanceReport(raw: RebalanceSpec): string {
  const spec = sanitiseRebalance(raw);
  const r = computeRebalance(spec);
  const lines: string[] = [];

  lines.push("Kafka consumer group rebalance timing");
  lines.push("=====================================");
  lines.push("");
  lines.push(`Group                   ${plural(Math.max(1, spec.consumers), "consumer")}, ${plural(Math.max(0, spec.partitions), "partition")}, ${r.partitionsPerConsumer.toFixed(1)} each`);
  lines.push(`Protocol                ${spec.protocol}${spec.staticMembership ? ", static membership" : ""}`);
  lines.push("");
  lines.push("One member leaves");
  lines.push("-----------------");
  lines.push(`Detection               ${formatMs(r.detectionMs)}${spec.gracefulShutdown ? " (LeaveGroup, immediate)" : " (session timeout)"}`);
  lines.push(`Join barrier            ${formatMs(r.joinBarrierMs)}, waiting for the slowest member to poll`);
  lines.push(`SyncGroup               ${formatMs(r.syncMs)}`);
  lines.push(`Rebalance total         ${formatMs(r.singleRebalanceMs)}`);
  lines.push("");
  lines.push("What stops consuming");
  lines.push("--------------------");
  lines.push(`Partitions moved        ${r.partitionsMoved} of ${Math.max(0, spec.partitions)}`);
  lines.push(`Unavailable for         ${formatMs(r.unavailableMs)}`);
  lines.push("");
  lines.push("Rolling restart");
  lines.push("---------------");
  lines.push(`Consumers replaced      ${Math.max(0, spec.rollingRestartCount)}`);
  lines.push(`Rebalances              ${r.rebalanceCount}`);
  lines.push(`Total time rebalancing  ${formatMs(r.totalMs)}`);

  const warnings: string[] = [];

  if (spec.staticMembership) {
    warnings.push(
      `${WARN} static membership is on, so a member that comes back within session.timeout.ms of ${formatMs(spec.sessionTimeoutMs)} resumes its own partitions and triggers no rebalance. The whole rolling restart above costs zero rebalances, provided each consumer restarts inside that window. If a restart takes longer, it costs a full rebalance, so the deploy has to be faster than the session timeout for this to hold.`,
    );
  } else if (spec.rollingRestartCount > 1) {
    warnings.push(
      `${WARN} ${plural(spec.rollingRestartCount, "consumer")} restarted one at a time is ${r.rebalanceCount} rebalance${r.rebalanceCount === 1 ? "" : "s"} and ${formatMs(r.totalMs)} of rebalancing for a single deploy. Static membership with group.instance.id removes this entirely, and it is the single largest available win on consumer availability.`,
    );
  }
  if (!spec.gracefulShutdown) {
    warnings.push(
      `${WARN} consumers are not closing cleanly, so every departure costs the full session.timeout.ms of ${formatMs(spec.sessionTimeoutMs)} before the coordinator reacts. Calling close() on shutdown sends LeaveGroup and takes that to zero. A container SIGKILL after too short a termination grace period is the usual cause, and it looks like a Kafka problem rather than a deployment one.`,
    );
  }
  if (spec.heartbeatIntervalMs * 3 > spec.sessionTimeoutMs) {
    warnings.push(
      `${WARN} heartbeat.interval.ms=${spec.heartbeatIntervalMs} against session.timeout.ms=${spec.sessionTimeoutMs} leaves room for fewer than three heartbeats. One lost packet then evicts a healthy consumer and rebalances the group. Keep the heartbeat at or below a third of the session timeout.`,
    );
  }
  if (r.evictionRiskMs <= 0) {
    warnings.push(
      `${WARN} the slowest member needs ${formatMs(spec.pollProcessingMs)} between polls against max.poll.interval.ms of ${formatMs(spec.maxPollIntervalMs)}. It will be evicted mid-batch, which starts a rebalance, after which it processes the same records again and is evicted again. That is the group that rebalances forever and never commits, and the fix is a smaller max.poll.records rather than a larger timeout.`,
    );
  } else if (r.evictionRiskMs < spec.maxPollIntervalMs * 0.2) {
    warnings.push(
      `${WARN} only ${formatMs(r.evictionRiskMs)} of margin between the slowest batch and max.poll.interval.ms. A slow downstream call, a GC pause or one larger batch crosses it, and crossing it is an eviction rather than a warning.`,
    );
  }
  if (spec.protocol === "eager" && Math.max(0, spec.partitions) > 0) {
    warnings.push(
      `${WARN} the eager protocol revokes all ${Math.max(0, spec.partitions)} partitions from every member for ${formatMs(r.unavailableMs)}, including the partitions that end up assigned back to the same consumer. CooperativeStickyAssignor revokes only the ${r.partitionsMoved} that move. Switching needs a rolling restart with both assignors configured before the old one is removed, which the consumer config generator on this site emits.`,
    );
  }
  if (spec.consumers > Math.max(0, spec.partitions) && spec.partitions > 0) {
    warnings.push(
      `${WARN} ${plural(spec.consumers, "consumer")} for ${plural(spec.partitions, "partition")} leaves ${spec.consumers - spec.partitions} idle permanently. They still join every rebalance and still count toward the join barrier, so they add rebalance time and consume nothing.`,
    );
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function rebalanceNotes(raw: RebalanceSpec): string[] {
  const spec = sanitiseRebalance(raw);
  const r = computeRebalance(spec);
  return [
    `A clean close costs nothing to detect and a kill costs the full session.timeout.ms, here ${formatMs(spec.sessionTimeoutMs)}. Most "slow rebalance" reports are really "we SIGKILL our consumers".`,
    "Static membership is the setting that removes rebalances from deploys rather than shortening them. A member with group.instance.id that returns inside the session timeout takes its own partitions back and the group never rebalances.",
    `The join barrier is the slowest member, not the average: a rebalance cannot assign until every member has rejoined, and a member only rejoins on its next poll. Here that is ${formatMs(r.joinBarrierMs)}.`,
    "Cooperative rebalancing costs two rounds and stops far less. Eager stops every partition in the group, including the ones that were never going to move.",
  ];
}

export function rebalanceDiagram(raw: RebalanceSpec): Diagram | null {
  const spec = sanitiseRebalance(raw);
  const r = computeRebalance(spec);
  if (r.singleRebalanceMs <= 0) return null;
  const rounds = spec.protocol === "cooperative" ? 2 : 1;

  const segments = positive([
    {
      label: r.detectionMs > 0 ? `detect ${formatMs(r.detectionMs)}` : "",
      size: r.detectionMs,
      tone: "brand",
      title: `${formatMs(r.detectionMs)} before the coordinator knows, because the member did not send LeaveGroup`,
    },
    {
      label: `join ${formatMs(r.joinBarrierMs * rounds)}`,
      size: r.joinBarrierMs * rounds,
      tone: "violet",
      divisions: rounds,
      title: `every member must rejoin, bounded by the slowest poll${rounds === 2 ? ", twice for the cooperative handover" : ""}`,
    },
    {
      label: `sync ${formatMs(r.syncMs * rounds)}`,
      size: r.syncMs * rounds,
      tone: "sky",
      title: `${formatMs(r.syncMs * rounds)} to distribute the assignment`,
    },
  ]);

  return {
    start: "member leaves",
    end: formatMs(r.singleRebalanceMs),
    segments,
    tracks: {
      axisStart: 0,
      axisSize: Math.max(spec.maxPollIntervalMs, spec.sessionTimeoutMs, r.singleRebalanceMs),
      rows: [
        {
          label: "this rebalance",
          spans: [{ start: 0, size: r.singleRebalanceMs, tone: "brand", title: `${formatMs(r.singleRebalanceMs)} end to end` }],
        },
        {
          label: "session.timeout.ms",
          spans: [{ start: 0, size: spec.sessionTimeoutMs, tone: "violet", title: `${formatMs(spec.sessionTimeoutMs)}, what a killed member costs` }],
        },
        {
          label: "slowest batch",
          spans: [{ start: 0, size: spec.pollProcessingMs, tone: "sky", title: `${formatMs(spec.pollProcessingMs)} of processing between polls` }],
        },
        {
          label: "max.poll.interval.ms",
          spans: [
            {
              start: 0,
              size: spec.maxPollIntervalMs,
              tone: r.evictionRiskMs > 0 ? "free" : "brand",
              title: r.evictionRiskMs > 0 ? `${formatMs(r.evictionRiskMs)} of margin` : "the slowest batch exceeds this, so the member is evicted",
            },
          ],
        },
      ],
    },
    caption: `${formatMs(r.unavailableMs)} with partitions unassigned, ${r.partitionsMoved} of ${Math.max(0, spec.partitions)} moved. The rolling restart above is ${r.rebalanceCount} of these.`,
  };
}

// --- 4. cost, at the visitor's own rates -----------------------------------

export interface CostSpec {
  ingressBytesPerSec: number;
  replicationFactor: number;
  consumerGroups: number;
  retentionValue: number;
  retentionUnit: string;
  compressionRatio: number;
  brokers: number;
  /** Fraction of replication traffic that crosses a zone boundary, as a percent. */
  crossAzPercent: number;
  /** Fraction of consumer traffic leaving the provider entirely, as a percent. */
  internetEgressPercent: number;
  headroomPercent: number;
  // Rates, all supplied by the visitor. There is no bundled price table.
  storageRatePerGiBMonth: number;
  crossAzRatePerGiB: number;
  internetRatePerGiB: number;
  brokerRatePerHour: number;
}

export interface CostResult {
  storedBytesPerSec: number;
  retentionSeconds: number;
  /** Disk that must exist, replicated and with headroom left free. */
  provisionedBytes: number;
  replicationBytesPerSec: number;
  crossAzBytesPerMonth: number;
  consumerEgressBytesPerSec: number;
  internetBytesPerMonth: number;
  storageCost: number;
  crossAzCost: number;
  internetCost: number;
  brokerCost: number;
  totalCost: number;
  /** The largest line, which is the answer the page exists to give. */
  dominant: "storage" | "cross-zone replication" | "internet egress" | "brokers";
  dominantShare: number;
  costPerGiBIngested: number;
}

const sanitiseCost = (spec: CostSpec): CostSpec => ({
  ...spec,
  ingressBytesPerSec: finite(spec.ingressBytesPerSec),
  replicationFactor: finite(spec.replicationFactor, 1),
  consumerGroups: finite(spec.consumerGroups),
  retentionValue: finite(spec.retentionValue),
  compressionRatio: finite(spec.compressionRatio, 1),
  brokers: finite(spec.brokers),
  crossAzPercent: finite(spec.crossAzPercent),
  internetEgressPercent: finite(spec.internetEgressPercent),
  headroomPercent: finite(spec.headroomPercent),
  storageRatePerGiBMonth: finite(spec.storageRatePerGiBMonth),
  crossAzRatePerGiB: finite(spec.crossAzRatePerGiB),
  internetRatePerGiB: finite(spec.internetRatePerGiB),
  brokerRatePerHour: finite(spec.brokerRatePerHour),
});

export function computeCost(raw: CostSpec): CostResult {
  const spec = sanitiseCost(raw);
  const retentionSeconds = spec.retentionValue * (RETENTION_UNITS[spec.retentionUnit] ?? 86400);
  const storedBytesPerSec = spec.ingressBytesPerSec * spec.compressionRatio;

  const usableFraction = Math.max(0.01, 1 - spec.headroomPercent / 100);
  const provisionedBytes =
    (storedBytesPerSec * retentionSeconds * Math.max(1, spec.replicationFactor)) / usableFraction;

  const replicationBytesPerSec = storedBytesPerSec * Math.max(0, spec.replicationFactor - 1);
  const consumerEgressBytesPerSec = storedBytesPerSec * Math.max(0, spec.consumerGroups);

  // Cross-zone is charged on the bytes that actually cross, which is a fraction of
  // replication traffic set by how replicas are spread. Rack awareness across three
  // zones puts most of it across a boundary.
  const crossAzBytesPerMonth =
    replicationBytesPerSec * MONTH_SECONDS * Math.max(0, spec.crossAzPercent / 100);
  const internetBytesPerMonth =
    consumerEgressBytesPerSec * MONTH_SECONDS * Math.max(0, spec.internetEgressPercent / 100);

  const storageCost = (provisionedBytes / GiB) * spec.storageRatePerGiBMonth;
  const crossAzCost = (crossAzBytesPerMonth / GiB) * spec.crossAzRatePerGiB;
  const internetCost = (internetBytesPerMonth / GiB) * spec.internetRatePerGiB;
  const brokerCost = Math.max(0, spec.brokers) * MONTH_HOURS * spec.brokerRatePerHour;

  const totalCost = storageCost + crossAzCost + internetCost + brokerCost;

  const lines: Array<[CostResult["dominant"], number]> = [
    ["storage", storageCost],
    ["cross-zone replication", crossAzCost],
    ["internet egress", internetCost],
    ["brokers", brokerCost],
  ];
  // Sorted rather than reduced, so ties resolve in a fixed order rather than by
  // whichever comparison ran first.
  lines.sort((a, b) => b[1] - a[1]);
  const dominant = lines[0][0];
  const dominantShare = totalCost > 0 ? lines[0][1] / totalCost : 0;

  const ingestedGiBPerMonth = (spec.ingressBytesPerSec * MONTH_SECONDS) / GiB;
  const costPerGiBIngested = ingestedGiBPerMonth > 0 ? totalCost / ingestedGiBPerMonth : 0;

  return {
    storedBytesPerSec,
    retentionSeconds,
    provisionedBytes,
    replicationBytesPerSec,
    crossAzBytesPerMonth,
    consumerEgressBytesPerSec,
    internetBytesPerMonth,
    storageCost,
    crossAzCost,
    internetCost,
    brokerCost,
    totalCost,
    dominant,
    dominantShare,
    costPerGiBIngested,
  };
}

export const COST_SECTIONS: SpecSection[] = [
  {
    legend: "Your rates",
    hint: "Nothing is bundled, because a price table in a static page is wrong within a quarter. Take these from your own bill or your provider's calculator, in whatever currency it uses.",
    fields: [
      {
        name: "storageRatePerGiBMonth",
        label: "Block storage, per GiB per month",
        type: "number",
        value: 0.08,
        min: 0,
        step: 0.01,
        hint: "The provisioned rate, not the used rate. Kafka disks are provisioned and charged whether or not they are full.",
      },
      {
        name: "crossAzRatePerGiB",
        label: "Cross-zone transfer, per GiB",
        type: "number",
        value: 0.01,
        min: 0,
        step: 0.005,
        hint: "Often charged on both sides of the boundary. If yours is, double the figure you enter here.",
      },
      {
        name: "internetRatePerGiB",
        label: "Egress to the internet, per GiB",
        type: "number",
        value: 0.09,
        min: 0,
        step: 0.01,
      },
      {
        name: "brokerRatePerHour",
        label: "One broker instance, per hour",
        type: "number",
        value: 0.4,
        min: 0,
        step: 0.05,
        hint: "Compute only. The disk is the storage line above.",
      },
    ],
  },
  {
    legend: "Workload",
    fields: [
      {
        name: "ingressBytesPerSec",
        label: "Produce rate in bytes per second",
        type: "number",
        value: 10485760,
        min: 0,
        step: 1048576,
        hint: "Before compression. 10485760 is 10 MiB/s, which is about 864 GiB a day.",
      },
      {
        name: "compressionRatio",
        label: "Compression ratio",
        type: "number",
        value: 0.35,
        min: 0.01,
        max: 1,
        step: 0.05,
        hint: "Stored divided by raw. This scales storage, replication and egress together, so it is the highest-leverage number on the page.",
      },
      { name: "retentionValue", label: "Retention", type: "number", value: 7, min: 0, step: 1 },
      { name: "retentionUnit", label: "Unit", type: "select", value: "days", options: ["minutes", "hours", "days", "weeks"] },
      { name: "replicationFactor", label: "Replication factor", type: "number", value: 3, min: 1, max: 10, step: 1 },
      { name: "consumerGroups", label: "Consumer groups reading everything", type: "number", value: 3, min: 0, step: 1 },
      { name: "brokers", label: "Brokers", type: "number", value: 3, min: 0, step: 1 },
      {
        name: "headroomPercent",
        label: "Disk headroom left free, percent",
        type: "number",
        value: 30,
        min: 0,
        max: 90,
        step: 5,
      },
    ],
  },
  {
    legend: "Where the bytes go",
    fields: [
      {
        name: "crossAzPercent",
        label: "Replication traffic crossing a zone, percent",
        type: "number",
        value: 67,
        min: 0,
        max: 100,
        step: 1,
        hint: "With rack awareness across three zones and RF 3, roughly two thirds of replica traffic crosses a boundary. Zero if the cluster is in one zone, which trades this bill for the durability it buys.",
      },
      {
        name: "internetEgressPercent",
        label: "Consumer traffic leaving the provider, percent",
        type: "number",
        value: 0,
        min: 0,
        max: 100,
        step: 1,
        hint: "Consumers in the same region usually cost nothing or cross-zone rates. This line is for anything reading from outside.",
      },
    ],
  },
];

export const readCostSpec = (data: FormData): CostSpec => ({
  ingressBytesPerSec: readNumber(data, "ingressBytesPerSec", 10485760),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  consumerGroups: readNumber(data, "consumerGroups", 3),
  retentionValue: readNumber(data, "retentionValue", 7),
  retentionUnit: readText(data, "retentionUnit", "days"),
  compressionRatio: readNumber(data, "compressionRatio", 0.35),
  brokers: readNumber(data, "brokers", 3),
  crossAzPercent: readNumber(data, "crossAzPercent", 67),
  internetEgressPercent: readNumber(data, "internetEgressPercent", 0),
  headroomPercent: readNumber(data, "headroomPercent", 30),
  storageRatePerGiBMonth: readNumber(data, "storageRatePerGiBMonth", 0.08),
  crossAzRatePerGiB: readNumber(data, "crossAzRatePerGiB", 0.01),
  internetRatePerGiB: readNumber(data, "internetRatePerGiB", 0.09),
  brokerRatePerHour: readNumber(data, "brokerRatePerHour", 0.4),
});

export function generateCostReport(raw: CostSpec): string {
  const spec = sanitiseCost(raw);
  const r = computeCost(spec);
  const lines: string[] = [];

  lines.push("Kafka running cost, at the rates you entered");
  lines.push("============================================");
  lines.push("");
  lines.push("Per month, over a 30 day month. Currency is whatever your rates were in.");
  lines.push("");
  lines.push("Line                    Amount        Basis");
  lines.push("----                    ------        -----");
  lines.push(`Storage                 ${money(r.storageCost).padEnd(13)} ${formatBytes(r.provisionedBytes)} provisioned`);
  lines.push(`Cross-zone replication  ${money(r.crossAzCost).padEnd(13)} ${formatBytes(r.crossAzBytesPerMonth)} across zones`);
  lines.push(`Internet egress         ${money(r.internetCost).padEnd(13)} ${formatBytes(r.internetBytesPerMonth)} out`);
  lines.push(`Brokers                 ${money(r.brokerCost).padEnd(13)} ${plural(Math.max(0, spec.brokers), "broker")} x ${MONTH_HOURS} hours`);
  lines.push(`${"".padEnd(24)}${"".padEnd(13)}`);
  lines.push(`Total                   ${money(r.totalCost)}`);
  lines.push("");
  lines.push("Shape");
  lines.push("-----");
  lines.push(`Largest line            ${r.dominant}, ${percent(r.dominantShare)} of the total`);
  lines.push(`Per GiB ingested        ${money(r.costPerGiBIngested)}`);
  lines.push(`Stored rate             ${formatRate(r.storedBytesPerSec)} after compression`);
  lines.push(`Replication traffic     ${formatRate(r.replicationBytesPerSec)}, invisible to every client metric`);

  const warnings: string[] = [];

  if (r.crossAzCost > r.storageCost && r.crossAzCost > 0) {
    warnings.push(
      `${WARN} cross-zone replication costs more than storage. Replication traffic is the produce rate times the replication factor minus one, it crosses a zone boundary on nearly every write when racks are spread for durability, and no producer or consumer metric shows it. It is the line that surprises people on a Kafka bill, and it scales with throughput rather than with retention.`,
    );
  }
  if (spec.crossAzPercent === 0 && spec.replicationFactor > 1) {
    warnings.push(
      `${WARN} no replication traffic is marked as crossing a zone, which means every replica is in one zone. That removes this bill line and also removes the durability replication was for: one zone failure takes every copy. If that is deliberate, it is a real trade; if it is an oversight, broker.rack is what fixes it.`,
    );
  }
  if (spec.consumerGroups === 0) {
    warnings.push(
      `${WARN} no consumer groups counted, so egress is zero and the total is a floor rather than an estimate. Each group reading the whole stream adds another full copy of the traffic.`,
    );
  }
  if (spec.compressionRatio >= 1) {
    warnings.push(
      `${WARN} compression is set to 1, meaning none. It scales storage, cross-zone replication and egress at once, so it is the only input here that reduces three lines together. Most JSON and text payloads reach 0.2 to 0.4 with zstd or lz4.`,
    );
  }
  if (r.storageCost > 0 && spec.headroomPercent >= 50) {
    warnings.push(
      `${WARN} ${spec.headroomPercent}% headroom means over half the provisioned disk is deliberately empty, and provisioned disk is what gets billed. Headroom is not waste, since a full Kafka disk stops the broker rather than slowing it, but 30 to 40% is the usual band.`,
    );
  }
  if (spec.brokers === 0) {
    warnings.push(`${WARN} broker count is zero, so no compute is in the total.`);
  }
  if (r.totalCost === 0) {
    warnings.push(
      `${WARN} every rate is zero, so the total is zero. Fill in your own rates from your provider's bill: this page deliberately ships no price table, because a bundled one is wrong within a quarter and wrong quietly.`,
    );
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("Worth knowing");
    lines.push("-------------");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function costNotes(raw: CostSpec): string[] {
  const spec = sanitiseCost(raw);
  const r = computeCost(spec);
  return [
    `The largest line here is ${r.dominant} at ${percent(r.dominantShare)} of the total. That is the number worth acting on, and it is usually not the one people optimise first.`,
    "Cross-zone replication scales with throughput and storage scales with retention. Which dominates tells you whether to spend effort on compression and rack layout or on retention and tiered storage.",
    "There is no price table in this page. Rates come from you, so nothing here goes stale and nothing pretends to know your discounts, your committed use or your region.",
    "Compression is the only input that reduces storage, replication and egress at the same time. A ratio change from 0.5 to 0.3 takes 40% off three lines at once.",
  ];
}

export function costDiagram(raw: CostSpec): Diagram | null {
  const spec = sanitiseCost(raw);
  const r = computeCost(spec);
  if (r.totalCost <= 0) return null;

  const segments = positive([
    { label: `storage ${money(r.storageCost)}`, size: r.storageCost, tone: "brand", title: `${formatBytes(r.provisionedBytes)} provisioned` },
    { label: `cross-zone ${money(r.crossAzCost)}`, size: r.crossAzCost, tone: "violet", title: `${formatBytes(r.crossAzBytesPerMonth)} of replica traffic across zones` },
    { label: `egress ${money(r.internetCost)}`, size: r.internetCost, tone: "sky", title: `${formatBytes(r.internetBytesPerMonth)} leaving the provider` },
    { label: `brokers ${money(r.brokerCost)}`, size: r.brokerCost, tone: "emerald", title: `${plural(Math.max(0, spec.brokers), "broker")} for ${MONTH_HOURS} hours` },
  ]);

  return {
    start: "0",
    end: money(r.totalCost),
    segments,
    caption: `${r.dominant} is ${percent(r.dominantShare)} of the bill, ${money(r.costPerGiBIngested)} per GiB ingested. Rates are yours; nothing is bundled.`,
  };
}
