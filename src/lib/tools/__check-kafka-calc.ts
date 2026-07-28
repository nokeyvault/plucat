// Harness for the four calculators in kafka-calc.ts.
//
// Every expected number below was worked out by hand from the Kafka semantics
// before the module was read back, and the inputs are chosen so that rounding
// boundaries are distinguishable: a case where the division comes out even cannot
// tell floor from ceil from round, and three of the four calculators round.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. batching: linger.ms=0 still batches      the in-flight window is the whole
//                                               point of the tool, and a naive
//                                               model returns one record per batch
//   2. batching: a record over batch.size        the floor of one record per batch,
//                                               which is batch.size ceasing to
//                                               mean anything
//   3. batching: buffer.memory exhaustion        batch.size x partitions, the
//                                               failure that raising batch.size
//                                               on a wide topic causes
//   4. segments: all three roll triggers         segment.bytes, segment.ms and a
//                                               full offset index, each binding in
//                                               its own case
//   5. segments: retention overshoot             the active segment is never
//                                               deleted, so retention.ms is a
//                                               lower bound and not a promise
//   6. rebalance: kill versus clean close        session.timeout.ms against zero
//   7. rebalance: static membership              zero rebalances, not fewer
//   8. cost: the dominant line                   the answer the page exists for,
//                                               and ties resolve in a fixed order
//   9. every schema field is read                driven from the field list, so a
//                                               renamed field cannot silently fall
//                                               back to its default
//  10. hostile input returns a report            mountFormGenerator blames the site
//                                               on a throw
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-calc.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/calc.mjs" \
//     && node "$TEMP/calc.mjs"

import {
  BATCH_SECTIONS,
  COST_SECTIONS,
  REBALANCE_SECTIONS,
  SEGMENT_SECTIONS,
  batchDiagram,
  batchNotes,
  computeBatching,
  computeCost,
  computeRebalance,
  computeSegments,
  costDiagram,
  costNotes,
  generateBatchReport,
  generateCostReport,
  generateRebalanceReport,
  generateSegmentReport,
  readBatchSpec,
  readCostSpec,
  readRebalanceSpec,
  readSegmentSpec,
  rebalanceDiagram,
  rebalanceNotes,
  segmentDiagram,
  segmentNotes,
} from "./kafka-calc";
import { WARN } from "./kafka-sizing";
import type { SpecSection } from "./spec-form";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

/** Exact for integers, and within a hair for anything that divided. */
const near = (actual: number, expected: number, tolerance = 1e-6): boolean =>
  Number.isFinite(expected) ? Math.abs(actual - expected) <= tolerance : actual === expected;

const eq = (label: string, actual: number, expected: number, tolerance?: number) =>
  check(label, near(actual, expected, tolerance), `got ${actual}, expected ${expected}`);

const GiB = 1024 * 1024 * 1024;

// ---------------------------------------------------------------------------
// 1. Batching
// ---------------------------------------------------------------------------

// 1000 records/s of 100 bytes on one partition is 100,000 B/s. batch.size 16384
// therefore fills in 163.84 ms, which is far longer than the 2 ms an in-flight
// slot takes to free at a 10 ms round trip over 5 slots. So the batch is ended by
// the in-flight limit after 2 ms holding 2 records, and linger.ms=0 has produced
// batching anyway. A model that treated linger.ms=0 as "send immediately" would
// say one record.
const inFlightBound = computeBatching({
  messagesPerSec: 1000,
  avgMessageBytes: 100,
  partitions: 1,
  batchSizeBytes: 16384,
  lingerMs: 0,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 10,
  brokers: 1,
  compressionRatio: 1,
});
eq("batching: 100 KB/s fills batch.size in 163.84 ms", inFlightBound.fillMs, 163.84);
eq("batching: an in-flight slot frees after 2 ms", inFlightBound.windowMs, 2);
check("batching: and that is what ends the batch", inFlightBound.boundBy === "in-flight", inFlightBound.boundBy);
eq("batching: so the batch holds 2 records, not 1", inFlightBound.recordsPerBatch, 2);
eq("batching: 200 bytes of a 16384 byte batch", inFlightBound.batchBytes, 200);
eq("batching: 500 requests a second", inFlightBound.requestsPerSec, 500);
eq("batching: 12 ms of producer-side latency", inFlightBound.totalLatencyMs, 12);

// 100,000 records/s of 1000 bytes is 100 MB/s on one partition, so batch.size
// fills in 0.16384 ms, well inside a 100 ms linger. The batch goes out exactly
// full: 16384 / 1000 = 16.384 records.
const sizeBound = computeBatching({
  messagesPerSec: 100000,
  avgMessageBytes: 1000,
  partitions: 1,
  batchSizeBytes: 16384,
  lingerMs: 100,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 10,
  brokers: 1,
  compressionRatio: 1,
});
check("batching: a fast partition is batch.size bound", sizeBound.boundBy === "batch.size", sizeBound.boundBy);
eq("batching: 16.384 records fill 16384 bytes at 1000 each", sizeBound.recordsPerBatch, 16.384);
eq("batching: the batch is exactly full", sizeBound.batchFillFraction, 1);


// 10 records/s of 32768 bytes against batch.size 16384. The record does not fit,
// so the batch holds exactly one and is twice batch.size. The floor is the point:
// without it the model reports half a record.
const oversized = computeBatching({
  messagesPerSec: 10,
  avgMessageBytes: 32768,
  partitions: 1,
  batchSizeBytes: 16384,
  lingerMs: 0,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 10,
  brokers: 1,
  compressionRatio: 1,
});
eq("batching: a record larger than batch.size still forms a batch of one", oversized.recordsPerBatch, 1);
eq("batching: and that batch is 32768 bytes", oversized.batchBytes, 32768);
check(
  "batching: which is reported as a warning",
  generateBatchReport({
    messagesPerSec: 10,
    avgMessageBytes: 32768,
    partitions: 1,
    batchSizeBytes: 16384,
    lingerMs: 0,
    bufferMemoryBytes: 33554432,
    maxRequestSizeBytes: 1048576,
    maxInFlight: 5,
    rttMs: 10,
    brokers: 1,
    compressionRatio: 1,
  }).includes("does not fit in batch.size"),
);

// linger.ms set well below the fill time makes linger the binding limit.
const lingerBound = computeBatching({
  messagesPerSec: 1000,
  avgMessageBytes: 100,
  partitions: 1,
  batchSizeBytes: 16384,
  lingerMs: 20,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 10,
  brokers: 1,
  compressionRatio: 1,
});
check("batching: an explicit linger binds when it is shorter than the fill", lingerBound.boundBy === "linger.ms", lingerBound.boundBy);
eq("batching: 20 ms at 1000 records/s is 20 records", lingerBound.recordsPerBatch, 20);

// An equivalent mutant, recorded so the surviving count is not read as a gap.
// Removing the batch.size capacity term from recordsPerBatch changes nothing, and
// provably so rather than by luck: windowMs is min(fillMs, lingerWindow), so the
// records arriving in windowMs can never exceed the records that fit in the bytes
// filled over fillMs. The min therefore never binds. The term stays because it
// stops being redundant the moment windowMs gains a source not bounded by fillMs,
// and a provable no-op is cheaper to keep than to re-derive later.
//
// Asserted as the identity itself rather than by example: records per batch is
// always the window figure, floored at one.
for (const [label, spec] of [
  ["in-flight bound", { messagesPerSec: 1000, avgMessageBytes: 100, partitions: 1, batchSizeBytes: 16384, lingerMs: 0, bufferMemoryBytes: 33554432, maxRequestSizeBytes: 1048576, maxInFlight: 5, rttMs: 10, brokers: 1, compressionRatio: 1 }],
  ["size bound", { messagesPerSec: 100000, avgMessageBytes: 1000, partitions: 1, batchSizeBytes: 16384, lingerMs: 100, bufferMemoryBytes: 33554432, maxRequestSizeBytes: 1048576, maxInFlight: 5, rttMs: 10, brokers: 1, compressionRatio: 1 }],
  ["linger bound", { messagesPerSec: 1000, avgMessageBytes: 100, partitions: 1, batchSizeBytes: 16384, lingerMs: 20, bufferMemoryBytes: 33554432, maxRequestSizeBytes: 1048576, maxInFlight: 5, rttMs: 10, brokers: 1, compressionRatio: 1 }],
  ["oversized record", { messagesPerSec: 10, avgMessageBytes: 32768, partitions: 1, batchSizeBytes: 16384, lingerMs: 0, bufferMemoryBytes: 33554432, maxRequestSizeBytes: 1048576, maxInFlight: 5, rttMs: 10, brokers: 1, compressionRatio: 1 }],
] as Array<[string, Parameters<typeof computeBatching>[0]]>) {
  const r = computeBatching(spec);
  const byWindow = (r.windowMs / 1000) * r.recordsPerSecPerPartition;
  eq(`batching: ${label} takes the window figure, so the capacity cap never binds`, r.recordsPerBatch, Math.max(1, byWindow));
}

// 1000 partitions at batch.size 1 MiB wants 1000 MiB against a 32 MiB
// buffer.memory. This is the failure that raising batch.size on a wide topic
// causes, and it presents as a producer timeout rather than a memory error.
const STARVED_SPEC = {
  messagesPerSec: 100000,
  avgMessageBytes: 512,
  partitions: 1000,
  batchSizeBytes: 1048576,
  lingerMs: 5,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 5,
  brokers: 6,
  compressionRatio: 1,
};
const starved = computeBatching(STARVED_SPEC);
eq("batching: 1000 partitions x 1 MiB reserves 1000 MiB", starved.bufferReservedBytes, 1048576000);
eq("batching: which is 31.25x buffer.memory", starved.bufferFraction, 1048576000 / 33554432);
check(
  "batching: and is reported",
  generateBatchReport(STARVED_SPEC).includes("send() blocks"),
  generateBatchReport(STARVED_SPEC),
);

// A request is per broker, not per partition. 1000 partitions over 6 brokers is
// 166.67 partitions per request, and counting one request per partition would
// overstate the request rate by that factor.
eq("batching: partitions per request divides by brokers", starved.partitionsPerRequest, 1000 / 6);

// And the request *rate* has to be per broker too. Every earlier case here has
// partitions equal to brokers, which makes the two indistinguishable: mutation
// testing swapped brokers for partitions in the rate and nothing failed. This case
// has 12 partitions on 3 brokers, so the two differ by 4x.
const SPREAD_SPEC = {
  messagesPerSec: 1200,
  avgMessageBytes: 100,
  partitions: 12,
  batchSizeBytes: 16384,
  lingerMs: 10,
  bufferMemoryBytes: 33554432,
  maxRequestSizeBytes: 1048576,
  maxInFlight: 5,
  rttMs: 10,
  brokers: 3,
  compressionRatio: 1,
};
const spread = computeBatching(SPREAD_SPEC);
// 1200/12 = 100 records/s per partition at 100 bytes is 10,000 B/s, so batch.size
// takes 1638.4 ms to fill and the 10 ms linger wins. One request per broker per
// linger window: (1000/10) * 3 = 300, not (1000/10) * 12 = 1200.
eq("batching: the linger binds at this rate", spread.windowMs, 10);
eq("batching: 300 requests a second, one per broker per window", spread.requestsPerSec, 300);
eq("batching: and 4 partitions ride in each", spread.partitionsPerRequest, 4);

// ---------------------------------------------------------------------------
// 2. Segments
// ---------------------------------------------------------------------------

// 1 MiB/s into 1 GiB segments rolls every 1024 seconds. Over 7 days of retention
// that is 604800 / 1024 = 590.625 segments, which must round *up* to 591: a
// partial segment is still a segment. An input that divided evenly could not tell
// ceil from floor here.
const byBytes = computeSegments({
  bytesPerSecPerPartition: 1048576,
  segmentBytes: 1073741824,
  segmentValue: 7,
  segmentUnit: "days",
  retentionValue: 7,
  retentionUnit: "days",
  indexIntervalBytes: 4096,
  segmentIndexBytes: 10485760,
  partitions: 1,
  replicationFactor: 1,
  brokers: 1,
});
eq("segments: 1 GiB at 1 MiB/s fills in 1024 s", byBytes.fillSeconds, 1024);
check("segments: and segment.bytes is what rolls it", byBytes.rollBy === "segment.bytes", byBytes.rollBy);
eq("segments: 590.625 rounds up to 591 segments", byBytes.segmentsPerPartition, 591);
eq("segments: 262144 offset index entries per segment", byBytes.offsetIndexEntries, 262144);
eq("segments: an offset index entry is 8 bytes", byBytes.offsetIndexBytes, 262144 * 8);
eq("segments: a time index entry is 12 bytes", byBytes.timeIndexBytes, 262144 * 12);
eq("segments: both index files are preallocated at 10 MiB", byBytes.activePreallocatedBytes, 10485760 * 2);
eq("segments: log, offset index and time index per segment", byBytes.openFilesPerBroker, 591 * 3);

// The same 1 GiB segment with a trickle: 1024 B/s takes 12 days to fill, so a
// 1 hour segment.ms rolls it first and the segment is only 3.6 MB.
const byTime = computeSegments({
  bytesPerSecPerPartition: 1024,
  segmentBytes: 1073741824,
  segmentValue: 1,
  segmentUnit: "hours",
  retentionValue: 7,
  retentionUnit: "days",
  indexIntervalBytes: 4096,
  segmentIndexBytes: 10485760,
  partitions: 1,
  replicationFactor: 1,
  brokers: 1,
});
check("segments: segment.ms binds on a trickle", byTime.rollBy === "segment.ms", byTime.rollBy);
eq("segments: the span is one hour", byTime.segmentSpanSeconds, 3600);
eq("segments: so the segment holds 3,686,400 bytes", byTime.effectiveSegmentBytes, 1024 * 3600);
eq("segments: 604800 / 3600 is 168 segments exactly", byTime.segmentsPerPartition, 168);

// index.interval.bytes=8 with a 10 MiB index caps a segment at 10 MiB, which is
// far below segment.bytes. The segment then rolls on a full index and raising
// segment.bytes changes nothing, which is the trap.
const BY_INDEX_SPEC = {
  bytesPerSecPerPartition: 1048576,
  segmentBytes: 1073741824,
  segmentValue: 7,
  segmentUnit: "days",
  retentionValue: 7,
  retentionUnit: "days",
  indexIntervalBytes: 8,
  segmentIndexBytes: 10485760,
  partitions: 1,
  replicationFactor: 1,
  brokers: 1,
};
const byIndex = computeSegments(BY_INDEX_SPEC);
eq("segments: 1310720 entries x 8 bytes caps a segment at 10 MiB", byIndex.indexBoundBytes, 10485760);
check("segments: a full index is what rolls it", byIndex.rollBy === "index full", byIndex.rollBy);
eq("segments: so the segment lasts 10 seconds", byIndex.segmentSpanSeconds, 10);
check(
  "segments: and that is reported",
  generateSegmentReport(BY_INDEX_SPEC).includes("caps a segment at"),
  generateSegmentReport(BY_INDEX_SPEC),
);

// The headline finding: segment.ms longer than retention.ms means retention.ms is
// not what decides deletion, because the active segment is never deleted.
//
// The rate has to be low enough that segment.bytes genuinely never binds first,
// and 1 GiB / 30 days is 414 B/s, so 100 B/s makes the point and 1024 B/s does not.
// The first draft of this test used 1024 and asserted a 30 day span, which the
// module correctly reported as 12.14 days: at that rate the segment fills before
// segment.ms expires. The expectation was wrong, not the code.
const OVERSHOOT_SPEC = {
  bytesPerSecPerPartition: 100,
  segmentBytes: 1073741824,
  segmentValue: 30,
  segmentUnit: "days",
  retentionValue: 1,
  retentionUnit: "days",
  indexIntervalBytes: 4096,
  segmentIndexBytes: 10485760,
  partitions: 1,
  replicationFactor: 1,
  brokers: 1,
};
const overshooting = computeSegments(OVERSHOOT_SPEC);
eq("segments: retention is 1 day", overshooting.retentionSeconds, 86400);
eq("segments: 1 GiB at 100 B/s takes longer than segment.ms", overshooting.fillSeconds, 1073741824 / 100);
eq("segments: so the segment spans the full 30 days", overshooting.segmentSpanSeconds, 30 * 86400);
eq("segments: and data overshoots a 1 day retention by 30 days", overshooting.overshootSeconds, 30 * 86400);
check(
  "segments: and the report calls it a compliance problem rather than a disk one",
  generateSegmentReport(OVERSHOOT_SPEC).includes("compliance problem"),
);

// A replica is a full copy of every file, and the count divides across brokers.
const replicated = computeSegments({
  bytesPerSecPerPartition: 1048576,
  segmentBytes: 1073741824,
  segmentValue: 7,
  segmentUnit: "days",
  retentionValue: 7,
  retentionUnit: "days",
  indexIntervalBytes: 4096,
  segmentIndexBytes: 10485760,
  partitions: 12,
  replicationFactor: 3,
  brokers: 3,
});
eq("segments: 591 x 12 partitions x RF 3 x 3 files over 3 brokers", replicated.openFilesPerBroker, Math.ceil((591 * 12 * 3 * 3) / 3));
eq("segments: preallocation counts every replica", replicated.activePreallocatedBytes, 10485760 * 2 * 12 * 3);

// ---------------------------------------------------------------------------
// 3. Rebalance
// ---------------------------------------------------------------------------

const CLEAN = {
  consumers: 6,
  partitions: 24,
  sessionTimeoutMs: 45000,
  heartbeatIntervalMs: 3000,
  maxPollIntervalMs: 300000,
  initialRebalanceDelayMs: 3000,
  pollProcessingMs: 500,
  protocol: "eager" as const,
  staticMembership: false,
  gracefulShutdown: true,
  rollingRestartCount: 6,
};

const clean = computeRebalance(CLEAN);
eq("rebalance: a clean close is detected at once", clean.detectionMs, 0);
eq("rebalance: the barrier is the slowest member's remaining batch", clean.joinBarrierMs, 500);
eq("rebalance: SyncGroup is 50 + 5 per member", clean.syncMs, 80);
eq("rebalance: 580 ms end to end", clean.singleRebalanceMs, 580);
eq("rebalance: eager revokes all 24 partitions", clean.partitionsMoved, 24);
eq("rebalance: 6 restarts is 6 rebalances", clean.rebalanceCount, 6);
eq("rebalance: 3480 ms of rebalancing for one deploy", clean.totalMs, 3480);

// A kill costs the full session timeout before anyone notices, which is 78x the
// rebalance itself here.
const killed = computeRebalance({ ...CLEAN, gracefulShutdown: false });
eq("rebalance: a kill costs session.timeout.ms to detect", killed.detectionMs, 45000);
eq("rebalance: so one rebalance is 45580 ms", killed.singleRebalanceMs, 45580);
eq("rebalance: and the rolling restart is 273480 ms", killed.totalMs, 6 * 45580);
// Eager unavailability includes the detection time, because partitions are revoked
// and nothing reassigns them until the rebalance completes. With a clean close the
// detection is zero and this is indistinguishable from the cooperative figure,
// which is how a mutation making eager behave like cooperative survived.
eq("rebalance: eager leaves partitions unassigned for the whole rebalance", killed.unavailableMs, 45580);
const killedCooperative = computeRebalance({ ...CLEAN, gracefulShutdown: false, protocol: "cooperative" });
eq("rebalance: cooperative does not pay the detection twice", killedCooperative.unavailableMs, 580);
check(
  "rebalance: so eager is worse than cooperative on a kill, by the detection time",
  killed.unavailableMs - killedCooperative.unavailableMs === 45000,
  `${killed.unavailableMs} vs ${killedCooperative.unavailableMs}`,
);
check("rebalance: closing cleanly is recommended", generateRebalanceReport({ ...CLEAN, gracefulShutdown: false }).includes("LeaveGroup"));

// Cooperative costs two rounds and stops only what moves.
const cooperative = computeRebalance({ ...CLEAN, protocol: "cooperative" });
eq("rebalance: cooperative runs two rounds", cooperative.singleRebalanceMs, 1160);
eq("rebalance: and moves only one member's share", cooperative.partitionsMoved, 4);
eq("rebalance: so partitions stop for one round, not two", cooperative.unavailableMs, 580);
check(
  "rebalance: eager is flagged as revoking partitions it gives straight back",
  generateRebalanceReport(CLEAN).includes("assigned back to the same consumer"),
);

// Static membership removes rebalances rather than shortening them. Zero, not
// fewer, is the claim worth pinning.
const staticGroup = computeRebalance({ ...CLEAN, staticMembership: true });
eq("rebalance: static membership means no rebalance on restart", staticGroup.rebalanceCount, 0);
eq("rebalance: and no time spent rebalancing", staticGroup.totalMs, 0);
check("rebalance: with the session timeout caveat stated", generateRebalanceReport({ ...CLEAN, staticMembership: true }).includes("within session.timeout.ms"));

// Processing that reaches max.poll.interval.ms is an eviction, which starts
// another rebalance, which is the group that never makes progress.
const EVICTED_SPEC = { ...CLEAN, pollProcessingMs: 300000 };
const evicted = computeRebalance(EVICTED_SPEC);
eq("rebalance: no margin left before eviction", evicted.evictionRiskMs, 0);
// The join barrier is capped at max.poll.interval.ms, because past that the
// coordinator stops waiting and evicts the member instead. Every case above has
// processing at or under the interval, so the cap was never exercised: mutation
// testing removed it and nothing failed. Here processing is twice the interval.
const OVERRUN_SPEC = { ...CLEAN, pollProcessingMs: 600000, maxPollIntervalMs: 300000 };
const overrun = computeRebalance(OVERRUN_SPEC);
eq("rebalance: the join barrier cannot exceed max.poll.interval.ms", overrun.joinBarrierMs, 300000);
check(
  "rebalance: so the rebalance is bounded by the interval, not by the batch",
  overrun.singleRebalanceMs < 600000,
  String(overrun.singleRebalanceMs),
);
check("rebalance: and the eviction margin is negative", overrun.evictionRiskMs === -300000, String(overrun.evictionRiskMs));
check("rebalance: which is still reported as the eviction loop", generateRebalanceReport(OVERRUN_SPEC).includes("rebalances forever"));
check("rebalance: the eviction loop is named", generateRebalanceReport(EVICTED_SPEC).includes("rebalances forever"));
check(
  "rebalance: and the fix given is max.poll.records rather than a bigger timeout",
  generateRebalanceReport(EVICTED_SPEC).includes("smaller max.poll.records"),
);

// The heartbeat ratio: three heartbeats must fit inside the session timeout.
check(
  "rebalance: a heartbeat above a third of the session timeout is flagged",
  generateRebalanceReport({ ...CLEAN, heartbeatIntervalMs: 20000 }).includes("fewer than three heartbeats"),
);
check(
  "rebalance: and the default 3000 against 45000 is not",
  !generateRebalanceReport(CLEAN).includes("fewer than three heartbeats"),
);

// More consumers than partitions leaves some permanently idle, and they still
// slow every rebalance down.
check(
  "rebalance: idle consumers are reported",
  generateRebalanceReport({ ...CLEAN, consumers: 30, partitions: 24 }).includes("idle permanently"),
);

// ---------------------------------------------------------------------------
// 4. Cost
// ---------------------------------------------------------------------------

// Every rate is 1 so the arithmetic is visible: 1 MiB/s, one day of retention,
// RF 3, no headroom, all replication crossing a zone.
//
//   provisioned = 1048576 x 86400 x 3            = 253.125 GiB
//   cross-zone  = 1048576 x 2 x 2592000          = 5062.5 GiB
//   brokers     = 3 x 720                        = 2160
//   total                                        = 7475.625
const unitRates = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 1,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 3,
  crossAzPercent: 100,
  internetEgressPercent: 0,
  headroomPercent: 0,
  storageRatePerGiBMonth: 1,
  crossAzRatePerGiB: 1,
  internetRatePerGiB: 1,
  brokerRatePerHour: 1,
});
eq("cost: 253.125 GiB provisioned", unitRates.provisionedBytes / GiB, 253.125, 1e-9);
eq("cost: storage line", unitRates.storageCost, 253.125, 1e-9);
eq("cost: 5062.5 GiB across zones in a month", unitRates.crossAzBytesPerMonth / GiB, 5062.5, 1e-9);
eq("cost: cross-zone line", unitRates.crossAzCost, 5062.5, 1e-9);
eq("cost: broker line is 3 x 720 hours", unitRates.brokerCost, 2160);
eq("cost: total", unitRates.totalCost, 7475.625, 1e-9);
check("cost: cross-zone replication dominates", unitRates.dominant === "cross-zone replication", unitRates.dominant);
eq("cost: at 67.7% of the bill", unitRates.dominantShare, 5062.5 / 7475.625, 1e-9);
eq("cost: 2531.25 GiB ingested a month", (1048576 * 30 * 24 * 3600) / GiB, 2531.25, 1e-9);
eq("cost: cost per GiB ingested", unitRates.costPerGiBIngested, 7475.625 / 2531.25, 1e-9);
check(
  "cost: and the report says cross-zone beats storage",
  generateCostReport({
    ingressBytesPerSec: 1048576,
    replicationFactor: 3,
    consumerGroups: 1,
    retentionValue: 1,
    retentionUnit: "days",
    compressionRatio: 1,
    brokers: 3,
    crossAzPercent: 100,
    internetEgressPercent: 0,
    headroomPercent: 0,
    storageRatePerGiBMonth: 1,
    crossAzRatePerGiB: 1,
    internetRatePerGiB: 1,
    brokerRatePerHour: 1,
  }).includes("costs more than storage"),
);

// The cross-zone share has to scale the traffic. Every case above uses 100% or 0%,
// where multiplying by the fraction is invisible or the line is zero anyway, which
// is how a mutation dropping the multiplier survived. 25% of 5062.5 is 1265.625.
const partialZone = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 0,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 0,
  crossAzPercent: 25,
  internetEgressPercent: 0,
  headroomPercent: 0,
  storageRatePerGiBMonth: 0,
  crossAzRatePerGiB: 1,
  internetRatePerGiB: 0,
  brokerRatePerHour: 0,
});
eq("cost: a 25% cross-zone share is a quarter of the traffic", partialZone.crossAzCost, 5062.5 / 4, 1e-9);
check(
  "cost: which is not the whole of it",
  Math.abs(partialZone.crossAzCost - 5062.5) > 1,
  String(partialZone.crossAzCost),
);
// And the internet egress share works the same way, from the other input.
const partialEgress = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 1,
  consumerGroups: 4,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 0,
  crossAzPercent: 0,
  internetEgressPercent: 50,
  headroomPercent: 0,
  storageRatePerGiBMonth: 0,
  crossAzRatePerGiB: 0,
  internetRatePerGiB: 1,
  brokerRatePerHour: 0,
});
// 4 groups x 1 MiB/s x 2592000 s = 10125 GiB, half of which leaves the provider.
eq("cost: a 50% egress share is half the consumer traffic", partialEgress.internetCost, 10125 / 2, 1e-9);

// Headroom divides rather than adding. 30% headroom on 253.125 GiB is 361.607,
// not 329.06, and getting this wrong under-provisions by the difference.
const withHeadroom = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 0,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 0,
  crossAzPercent: 0,
  internetEgressPercent: 0,
  headroomPercent: 30,
  storageRatePerGiBMonth: 1,
  crossAzRatePerGiB: 0,
  internetRatePerGiB: 0,
  brokerRatePerHour: 0,
});
eq("cost: 30% headroom divides by 0.7", withHeadroom.provisionedBytes / GiB, 253.125 / 0.7, 1e-9);
check(
  "cost: which is not the same as adding 30%",
  Math.abs(withHeadroom.provisionedBytes / GiB - 253.125 * 1.3) > 1,
);

// Compression scales three lines at once, which is the claim the notes make.
const compressed = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 2,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 0.5,
  brokers: 0,
  crossAzPercent: 100,
  internetEgressPercent: 100,
  headroomPercent: 0,
  storageRatePerGiBMonth: 1,
  crossAzRatePerGiB: 1,
  internetRatePerGiB: 1,
  brokerRatePerHour: 0,
});
eq("cost: compression halves storage", compressed.storageCost, 253.125 / 2, 1e-9);
eq("cost: and cross-zone", compressed.crossAzCost, 5062.5 / 2, 1e-9);
eq("cost: and egress", compressed.internetCost, 5062.5 / 2, 1e-9);

// A single-zone cluster removes the bill line and the durability together, and
// the report has to say both.
const singleZone = generateCostReport({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 1,
  retentionValue: 1,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 3,
  crossAzPercent: 0,
  internetEgressPercent: 0,
  headroomPercent: 30,
  storageRatePerGiBMonth: 0.08,
  crossAzRatePerGiB: 0.01,
  internetRatePerGiB: 0.09,
  brokerRatePerHour: 0.4,
});
check("cost: one zone is called out as a durability trade", singleZone.includes("one zone failure takes every copy"), singleZone);
check("cost: and broker.rack is named as the fix", singleZone.includes("broker.rack"));

// No bundled price table. Zero rates give zero and say why.
const zeroRates = computeCost({
  ingressBytesPerSec: 1048576,
  replicationFactor: 3,
  consumerGroups: 1,
  retentionValue: 7,
  retentionUnit: "days",
  compressionRatio: 0.35,
  brokers: 3,
  crossAzPercent: 67,
  internetEgressPercent: 0,
  headroomPercent: 30,
  storageRatePerGiBMonth: 0,
  crossAzRatePerGiB: 0,
  internetRatePerGiB: 0,
  brokerRatePerHour: 0,
});
eq("cost: no rates means no total", zeroRates.totalCost, 0);
eq("cost: and no divide by zero in the per-GiB figure", zeroRates.costPerGiBIngested, 0);

// Ties resolve in a fixed order rather than by comparison order.
const tied = computeCost({
  ingressBytesPerSec: 0,
  replicationFactor: 1,
  consumerGroups: 0,
  retentionValue: 0,
  retentionUnit: "days",
  compressionRatio: 1,
  brokers: 0,
  crossAzPercent: 0,
  internetEgressPercent: 0,
  headroomPercent: 0,
  storageRatePerGiBMonth: 0,
  crossAzRatePerGiB: 0,
  internetRatePerGiB: 0,
  brokerRatePerHour: 0,
});
check("cost: an all-zero bill still names a dominant line", tied.dominant === "storage", tied.dominant);

// ---------------------------------------------------------------------------
// 5. Every schema field is read by its reader
// ---------------------------------------------------------------------------
//
// Driven from the field list rather than a hand-written list of names, so a
// renamed field cannot silently fall back to its default. Each field is set to a
// value distinct from its own default and the spec is checked for that value.

// Each reader returns its own spec shape, and this section only ever compares
// values, so the readers are widened through `unknown` rather than each section
// being written out four times.
type AnySpec = Record<string, unknown>;
type AnyReader = (data: FormData) => AnySpec;
const widen = (read: (data: FormData) => object): AnyReader => read as unknown as AnyReader;

const formDataFor = (sections: SpecSection[], override?: { name: string; value: string }): FormData => {
  const data = new FormData();
  for (const section of sections) {
    for (const field of section.fields) {
      if (override && field.name === override.name) {
        if (override.value !== "") data.set(field.name, override.value);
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

const fieldsAreRead = (
  label: string,
  sections: SpecSection[],
  read: (data: FormData) => AnySpec,
) => {
  for (const section of sections) {
    for (const field of section.fields) {
      // A value the default is not, so a reader falling back is visible.
      const probe =
        field.type === "checkbox"
          ? field.checked === true
            ? ""
            : "on"
          : field.type === "select"
            ? String(
                (field.options ?? [])
                  .map((o) => (typeof o === "string" ? o : o.value))
                  .find((v) => v !== String(field.value)) ?? "",
              )
            : String(Number(field.value ?? 0) + 7);
      if (probe === "" && field.type === "select") continue;

      const base = read(formDataFor(sections));
      const probed = read(formDataFor(sections, { name: field.name, value: probe }));
      const changed = Object.keys(probed).some((key) => probed[key] !== base[key]);
      check(`${label}: ${field.name} reaches the spec`, changed, `setting it to ${JSON.stringify(probe)} changed nothing`);
    }
  }
};

fieldsAreRead("batch schema", BATCH_SECTIONS, widen(readBatchSpec));
fieldsAreRead("segment schema", SEGMENT_SECTIONS, widen(readSegmentSpec));
fieldsAreRead("rebalance schema", REBALANCE_SECTIONS, widen(readRebalanceSpec));
fieldsAreRead("cost schema", COST_SECTIONS, widen(readCostSpec));

// The defaults in each schema must survive a round trip, or the form shows one
// thing and the report computes another.
const defaultsRoundTrip = (label: string, sections: SpecSection[], read: (d: FormData) => AnySpec) => {
  const spec = read(formDataFor(sections));
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.type === "checkbox" || field.type === "select") continue;
      const expected = Number(field.value);
      if (!Number.isFinite(expected)) continue;
      const actual = spec[field.name];
      check(
        `${label}: the form default for ${field.name} is what the spec gets`,
        actual === expected,
        `form says ${expected}, spec has ${String(actual)}`,
      );
    }
  }
};

defaultsRoundTrip("batch schema", BATCH_SECTIONS, widen(readBatchSpec));
defaultsRoundTrip("segment schema", SEGMENT_SECTIONS, widen(readSegmentSpec));
defaultsRoundTrip("rebalance schema", REBALANCE_SECTIONS, widen(readRebalanceSpec));
defaultsRoundTrip("cost schema", COST_SECTIONS, widen(readCostSpec));

// ---------------------------------------------------------------------------
// 6. Hostile input returns a report rather than throwing
// ---------------------------------------------------------------------------

const HOSTILE_NUMBERS = [0, -1, 1e18, 0.0000001, NaN, Infinity, -Infinity];

for (const n of HOSTILE_NUMBERS) {
  const label = String(n);

  const batch = () =>
    generateBatchReport({
      messagesPerSec: n,
      avgMessageBytes: n,
      partitions: n,
      batchSizeBytes: n,
      lingerMs: n,
      bufferMemoryBytes: n,
      maxRequestSizeBytes: n,
      maxInFlight: n,
      rttMs: n,
      brokers: n,
      compressionRatio: n,
    });
  const segment = () =>
    generateSegmentReport({
      bytesPerSecPerPartition: n,
      segmentBytes: n,
      segmentValue: n,
      segmentUnit: "days",
      retentionValue: n,
      retentionUnit: "days",
      indexIntervalBytes: n,
      segmentIndexBytes: n,
      partitions: n,
      replicationFactor: n,
      brokers: n,
    });
  const rebalance = () =>
    generateRebalanceReport({
      consumers: n,
      partitions: n,
      sessionTimeoutMs: n,
      heartbeatIntervalMs: n,
      maxPollIntervalMs: n,
      initialRebalanceDelayMs: n,
      pollProcessingMs: n,
      protocol: "eager",
      staticMembership: false,
      gracefulShutdown: true,
      rollingRestartCount: n,
    });
  const cost = () =>
    generateCostReport({
      ingressBytesPerSec: n,
      replicationFactor: n,
      consumerGroups: n,
      retentionValue: n,
      retentionUnit: "days",
      compressionRatio: n,
      brokers: n,
      crossAzPercent: n,
      internetEgressPercent: n,
      headroomPercent: n,
      storageRatePerGiBMonth: n,
      crossAzRatePerGiB: n,
      internetRatePerGiB: n,
      brokerRatePerHour: n,
    });

  for (const [name, run] of [
    ["batch", batch],
    ["segment", segment],
    ["rebalance", rebalance],
    ["cost", cost],
  ] as Array<[string, () => string]>) {
    let text = "";
    let threw = "";
    try {
      text = run();
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    check(`${name} report survives every input at ${label}`, threw === "" && text.trim() !== "", threw || "empty output");
    check(`${name} report has no NaN at ${label}`, !text.includes("NaN"), text.slice(0, 200));
    check(`${name} report has no undefined at ${label}`, !text.includes("undefined"), text.slice(0, 200));
    // "Infinity" is on the same list as NaN in __check-capacity.ts, and for the
    // same reason: the formatters say "unbounded" and "never", so a raw Infinity
    // means a number reached a toFixed without going through one of them.
    check(
      `${name} report has no raw Infinity at ${label}`,
      !text.includes("Infinity"),
      (text.match(/.{0,60}Infinity.{0,20}/) ?? []).join(""),
    );
  }
}

// A diagram may be null, but it must never throw and never carry a NaN size.
for (const n of HOSTILE_NUMBERS) {
  const diagrams = [
    batchDiagram({
      messagesPerSec: n, avgMessageBytes: n, partitions: n, batchSizeBytes: n, lingerMs: n,
      bufferMemoryBytes: n, maxRequestSizeBytes: n, maxInFlight: n, rttMs: n, brokers: n, compressionRatio: n,
    }),
    segmentDiagram({
      bytesPerSecPerPartition: n, segmentBytes: n, segmentValue: n, segmentUnit: "days",
      retentionValue: n, retentionUnit: "days", indexIntervalBytes: n, segmentIndexBytes: n,
      partitions: n, replicationFactor: n, brokers: n,
    }),
    rebalanceDiagram({
      consumers: n, partitions: n, sessionTimeoutMs: n, heartbeatIntervalMs: n, maxPollIntervalMs: n,
      initialRebalanceDelayMs: n, pollProcessingMs: n, protocol: "eager", staticMembership: false,
      gracefulShutdown: true, rollingRestartCount: n,
    }),
    costDiagram({
      ingressBytesPerSec: n, replicationFactor: n, consumerGroups: n, retentionValue: n,
      retentionUnit: "days", compressionRatio: n, brokers: n, crossAzPercent: n,
      internetEgressPercent: n, headroomPercent: n, storageRatePerGiBMonth: n,
      crossAzRatePerGiB: n, internetRatePerGiB: n, brokerRatePerHour: n,
    }),
  ];
  for (const [i, diagram] of diagrams.entries()) {
    if (diagram === null) continue;
    const sizes = diagram.segments.map((s) => s.size).concat(
      (diagram.tracks?.rows ?? []).flatMap((row) => row.spans.map((s) => s.size)),
    );
    check(
      `diagram ${i} at ${String(n)} has only finite sizes`,
      sizes.every((s) => Number.isFinite(s)),
      JSON.stringify(sizes),
    );
    check(`diagram ${i} at ${String(n)} has a caption`, diagram.caption.trim() !== "");
  }
}

// ---------------------------------------------------------------------------
// 7. House rules on the prose
// ---------------------------------------------------------------------------

const DEFAULT_SPECS = {
  batch: readBatchSpec(formDataFor(BATCH_SECTIONS)),
  segment: readSegmentSpec(formDataFor(SEGMENT_SECTIONS)),
  rebalance: readRebalanceSpec(formDataFor(REBALANCE_SECTIONS)),
  cost: readCostSpec(formDataFor(COST_SECTIONS)),
};

const allProse = [
  generateBatchReport(DEFAULT_SPECS.batch),
  generateSegmentReport(DEFAULT_SPECS.segment),
  generateRebalanceReport(DEFAULT_SPECS.rebalance),
  generateCostReport(DEFAULT_SPECS.cost),
  ...batchNotes(DEFAULT_SPECS.batch),
  ...segmentNotes(DEFAULT_SPECS.segment),
  ...rebalanceNotes(DEFAULT_SPECS.rebalance),
  ...costNotes(DEFAULT_SPECS.cost),
  batchDiagram(DEFAULT_SPECS.batch)?.caption ?? "",
  segmentDiagram(DEFAULT_SPECS.segment)?.caption ?? "",
  rebalanceDiagram(DEFAULT_SPECS.rebalance)?.caption ?? "",
  costDiagram(DEFAULT_SPECS.cost)?.caption ?? "",
  ...[BATCH_SECTIONS, SEGMENT_SECTIONS, REBALANCE_SECTIONS, COST_SECTIONS].flatMap((sections) =>
    sections.flatMap((s) => [s.legend, s.hint ?? "", ...s.fields.flatMap((f) => [f.label, f.hint ?? ""])]),
  ),
].join("\n");

check("no em or en dashes anywhere", !/[–—]/.test(allProse), JSON.stringify(allProse.match(/[–—]/g)));
check("no dash entities either", !/&[mn]dash;/.test(allProse));
check("no space before a comma", !/ ,/.test(allProse), (allProse.match(/.{20} ,/g) ?? []).join(" | "));
check("no NaN in any default output", !allProse.includes("NaN"));

// Each calculator must produce at least one note, or the page has an empty panel.
check("batching has notes", batchNotes(DEFAULT_SPECS.batch).length >= 3);
check("segments has notes", segmentNotes(DEFAULT_SPECS.segment).length >= 3);
check("rebalance has notes", rebalanceNotes(DEFAULT_SPECS.rebalance).length >= 3);
check("cost has notes", costNotes(DEFAULT_SPECS.cost).length >= 3);

// The WARN marker is what the pages count to show the validation strip, so a
// warning that does not carry it is invisible in the UI.
const warned = generateBatchReport({ ...DEFAULT_SPECS.batch, avgMessageBytes: 999999 });
check("a warning carries the WARN marker", warned.includes(WARN), warned.slice(-300));

// And a report with nothing wrong must not carry it, or the strip cries wolf on
// every load. maxInFlight 1 avoids the reordering note, which is advisory.
const quiet = generateSegmentReport({
  bytesPerSecPerPartition: 1048576,
  segmentBytes: 1073741824,
  segmentValue: 1,
  segmentUnit: "hours",
  retentionValue: 7,
  retentionUnit: "days",
  indexIntervalBytes: 4096,
  segmentIndexBytes: 10485760,
  partitions: 12,
  replicationFactor: 3,
  brokers: 3,
});
check("a healthy segment config raises nothing", !quiet.includes(WARN), quiet.slice(-400));

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-calc checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
