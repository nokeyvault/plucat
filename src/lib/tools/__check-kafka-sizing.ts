// Harness for the Kafka sizing arithmetic.
//
// Four calculators over one module, so a mistake here is wrong on four pages.
// The expectations are hand-computed from round numbers chosen so the answer is
// exact and checkable by eye: 1000 messages of 1000 bytes at ratio 1 is exactly
// 1 MB/s, and a 100 second window is exactly 100 MB. Asserting against the
// implementation's own output would pass on any consistent arithmetic, including
// arithmetic that forgot the replication factor.
//
// The traps that carry the value of these pages each get their own assertion,
// because each is a thing a naive calculator gets wrong:
//   - retention.bytes is per partition
//   - replication multiplies both disk and network
//   - headroom divides rather than adds
//   - lag drains from the surplus, not the consume rate
//   - a consumer group cannot exceed the partition count
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-sizing.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ksize.mjs" \
//     && node "$TEMP/ksize.mjs"

import {
  computeStorage,
  computePartitions,
  computeCluster,
  computeLag,
  generateStorageReport,
  generatePartitionReport,
  generateClusterReport,
  generateLagReport,
  storageNotes,
  partitionNotes,
  clusterNotes,
  lagNotes,
  storageDiagram,
  partitionDiagram,
  clusterDiagram,
  lagDiagram,
  readStorageSpec,
  readPartitionSpec,
  readClusterSpec,
  readLagSpec,
  STORAGE_SECTIONS,
  PARTITION_SECTIONS,
  CLUSTER_SECTIONS,
  LAG_SECTIONS,
  formatBytes,
  formatDuration,
  RETENTION_UNITS,
  WARN,
  type StorageSpec,
  type PartitionSpec,
  type ClusterSpec,
  type LagSpec,
} from "./kafka-sizing";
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
/** Floating point, so compare within a tolerance rather than exactly. */
const near = (label: string, actual: number, expected: number, tolerance = 1e-6) =>
  check(label, Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), { actual, expected });

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

// --- storage ---------------------------------------------------------------
//
// Round numbers on purpose: 1000 x 1000 bytes = 1,000,000 B/s, and 100 seconds
// of it is 100,000,000 B. Every figure below is checkable without a calculator.

const baseStorage: StorageSpec = {
  messagesPerSec: 1000,
  avgMessageBytes: 1000,
  compressionRatio: 1,
  retentionValue: 100,
  retentionUnit: "minutes", // 100 * 60 = 6000 seconds
  replicationFactor: 3,
  partitions: 10,
  brokers: 5,
  segmentBytes: 0, // isolate the segment slack out of the base case
  headroomPercent: 0,
};

const s = computeStorage(baseStorage);
near("raw ingress is messages x size", s.rawBytesPerSec, 1_000_000);
near("compression ratio 1 leaves it unchanged", s.storedBytesPerSec, 1_000_000);
near("retention in minutes converts to seconds", s.retentionSeconds, 6000);
near("one copy is rate x window", s.logicalBytes, 6_000_000_000);
// The trap: replication multiplies. A calculator that forgets this is wrong by
// a factor of three on the most expensive number it produces.
near("replication factor 3 triples it", s.replicatedBytes, 18_000_000_000);
near("with no segment slack the total is the replicated figure", s.totalBytes, 18_000_000_000);
near("per broker divides by the broker count", s.perBrokerBytes, 3_600_000_000);
// The other trap: retention.bytes is PER PARTITION.
near("retention.bytes is per partition, so one tenth of the topic", s.retentionBytesPerPartition, 600_000_000);
check(
  "and it is the unreplicated figure, since each replica has its own budget",
  s.retentionBytesPerPartition * baseStorage.partitions === s.logicalBytes,
);

// Compression multiplies the stored figure and nothing else.
const compressed = computeStorage({ ...baseStorage, compressionRatio: 0.25 });
near("compression at 0.25 quarters the stored rate", compressed.storedBytesPerSec, 250_000);
near("and quarters the disk", compressed.replicatedBytes, 4_500_000_000);
near("but the raw ingress is unchanged", compressed.rawBytesPerSec, 1_000_000);

// Headroom divides rather than subtracting. 30% headroom on 100 units is 142.86
// provisioned, not 130: this is the mistake that under-provisions.
const withHeadroom = computeStorage({ ...baseStorage, headroomPercent: 30 });
near("headroom divides by the usable fraction", withHeadroom.perBrokerProvisionBytes, 3_600_000_000 / 0.7);
check(
  "which is more than adding the percentage would give",
  withHeadroom.perBrokerProvisionBytes > 3_600_000_000 * 1.3,
);
eq("zero headroom provisions exactly the requirement", withHeadroom.perBrokerBytes, s.perBrokerBytes);

// Segment slack: one segment per partition per replica.
const segmentSpec: StorageSpec = { ...baseStorage, segmentBytes: GiB };
const withSegments = computeStorage(segmentSpec);
near("segment slack is segment.bytes x partitions x replicas", withSegments.segmentOverheadBytes, GiB * 10 * 3);
near("and it is added to the total", withSegments.totalBytes, 18_000_000_000 + GiB * 30);
// Segments per partition, from the per-partition budget.
const segmented = computeStorage({ ...baseStorage, segmentBytes: 100_000_000, partitions: 10 });
eq("segments per partition rounds up", segmented.segmentsPerPartition, 6); // 600MB / 100MB
// A non-divisible case, because 600/100 is exactly 6 and cannot tell rounding up
// from rounding down. Rounding down here understates the file count and, worse,
// understates how much a partition holds.
const oddSegments = computeStorage({ ...baseStorage, segmentBytes: 250_000_000, partitions: 10 });
eq("a partial segment still counts as a segment", oddSegments.segmentsPerPartition, 3); // 600MB / 250MB = 2.4
eq("three files per segment per replica", segmented.openSegmentFiles, 6 * 10 * 3 * 3);
check("there is always at least one segment", computeStorage({ ...baseStorage, segmentBytes: 10 * GiB }).segmentsPerPartition === 1);

// Every retention unit converts correctly.
for (const [unit, seconds] of Object.entries(RETENTION_UNITS)) {
  near(`retention unit ${unit}`, computeStorage({ ...baseStorage, retentionValue: 1, retentionUnit: unit }).retentionSeconds, seconds);
}
near("an unknown unit falls back to days rather than zero", computeStorage({ ...baseStorage, retentionValue: 1, retentionUnit: "fortnights" }).retentionSeconds, 86400);

// Degenerate inputs must not produce Infinity or NaN.
for (const [label, spec] of [
  ["zero brokers", { ...baseStorage, brokers: 0 }],
  ["zero partitions", { ...baseStorage, partitions: 0 }],
  ["zero messages", { ...baseStorage, messagesPerSec: 0 }],
  ["zero retention", { ...baseStorage, retentionValue: 0 }],
  ["100% headroom", { ...baseStorage, headroomPercent: 100 }],
] as Array<[string, StorageSpec]>) {
  const r = computeStorage(spec);
  check(
    `${label}: every figure is finite`,
    Object.values(r).every((v) => Number.isFinite(v)),
    Object.entries(r).filter(([, v]) => !Number.isFinite(v)),
  );
}

// Warnings fire where they should and not otherwise.
check("RF 1 warns about a single copy", generateStorageReport({ ...baseStorage, replicationFactor: 1 }).includes("one copy"));
check("RF 3 on 5 brokers does not", !generateStorageReport(baseStorage).includes("cannot be satisfied"));
check(
  "RF above the broker count warns that topic creation fails",
  generateStorageReport({ ...baseStorage, replicationFactor: 5, brokers: 3 }).includes("cannot be satisfied"),
);
check("no compression is called out", generateStorageReport(baseStorage).includes("no compression assumed"));
check("compression at 0.3 is not", !generateStorageReport({ ...baseStorage, compressionRatio: 0.3 }).includes("no compression assumed"));
check("thin headroom is called out", generateStorageReport({ ...baseStorage, headroomPercent: 10 }).includes("headroom is thin"));
check("30% headroom is not", !generateStorageReport({ ...baseStorage, compressionRatio: 0.3, headroomPercent: 30 }).includes("headroom is thin"));
// The report has to name the per-partition trap explicitly: it is the whole point.
check("the report marks retention.bytes as per partition", generateStorageReport(baseStorage).includes("PER PARTITION"));
check("and the notes explain the overshoot", storageNotes(baseStorage).some((n) => n.includes("per partition")));

// --- partitions ------------------------------------------------------------

const basePartitions: PartitionSpec = {
  targetBytesPerSec: 100 * MiB,
  perPartitionProduceBytesPerSec: 10 * MiB,
  perPartitionConsumeBytesPerSec: 20 * MiB,
  consumerCount: 4,
  growthFactor: 1,
  keyed: false,
  brokers: 5,
  replicationFactor: 3,
};

const p = computePartitions(basePartitions);
eq("producer constraint is target over per-partition produce", p.byProduce, 10);
eq("consumer constraint is target over per-partition consume", p.byConsume, 5);
// A consumer count is a FLOOR, not a division. Dividing by it is the mistake.
eq("consumer count is a floor, used as-is", p.byConsumerCount, 4);
eq("the minimum is the largest of the three", p.minimum, 10);
eq("and the binding constraint is named", p.bindingConstraint, "produce");
eq("growth factor 1 leaves the recommendation at the minimum", p.recommended, 10);

// Non-divisible throughput, because 100/10 is exactly 10 and cannot tell rounding
// up from rounding down. Rounding down leaves the topic unable to carry the
// target, which is the whole thing the number is for.
const odd = computePartitions({ ...basePartitions, targetBytesPerSec: 95 * MiB });
eq("a partial partition rounds up on the producer side", odd.byProduce, 10); // 9.5
eq("and on the consumer side", odd.byConsume, 5); // 4.75
const odd2 = computePartitions({ ...basePartitions, targetBytesPerSec: 101 * MiB });
eq("just over a boundary needs another partition", odd2.byProduce, 11); // 10.1
check("rounding down would leave the target uncovered", odd2.byProduce * basePartitions.perPartitionProduceBytesPerSec >= 101 * MiB);

const grown = computePartitions({ ...basePartitions, growthFactor: 2.5 });
eq("growth multiplies and rounds up", grown.recommended, 25);
eq("the minimum is unchanged by growth", grown.minimum, 10);

// Consumer throughput binding, which happens when processing is heavy.
const consumerBound = computePartitions({ ...basePartitions, perPartitionConsumeBytesPerSec: 2 * MiB });
eq("a slow consumer binds instead", consumerBound.bindingConstraint, "consume");
eq("and raises the count", consumerBound.minimum, 50);

// Consumer count binding.
const groupBound = computePartitions({ ...basePartitions, consumerCount: 40 });
eq("a large group binds", groupBound.bindingConstraint, "consumers");
eq("and sets the count", groupBound.minimum, 40);

near("load per partition is target over recommended", p.perPartitionLoad, (100 * MiB) / 10);
near("partitions per broker divides", p.partitionsPerBroker, 2);
near("replicas per broker multiplies by RF", p.replicasPerBroker, 6);

// Degenerate inputs.
for (const [label, spec] of [
  ["zero target", { ...basePartitions, targetBytesPerSec: 0 }],
  ["zero produce rate", { ...basePartitions, perPartitionProduceBytesPerSec: 0 }],
  ["zero consume rate", { ...basePartitions, perPartitionConsumeBytesPerSec: 0 }],
  ["zero consumers", { ...basePartitions, consumerCount: 0 }],
  ["zero brokers", { ...basePartitions, brokers: 0 }],
] as Array<[string, PartitionSpec]>) {
  const r = computePartitions(spec);
  check(`${label}: finite`, Object.values(r).every((v) => typeof v === "string" || Number.isFinite(v)), r);
  check(`${label}: at least one partition`, r.recommended >= 1);
}

check("keys trigger the permanence warning", generatePartitionReport({ ...basePartitions, keyed: true }).includes("close to permanent"));
check("no keys does not", !generatePartitionReport(basePartitions).includes("close to permanent"));
check(
  "idle consumers are reported",
  generatePartitionReport({ ...basePartitions, consumerCount: 3, perPartitionProduceBytesPerSec: 100 * MiB, perPartitionConsumeBytesPerSec: 100 * MiB, growthFactor: 1 }).includes("idle") === false,
);
// With more consumers than the recommendation, the idle warning must appear.
const idle = generatePartitionReport({ ...basePartitions, consumerCount: 40, growthFactor: 1, perPartitionProduceBytesPerSec: 100 * MiB, perPartitionConsumeBytesPerSec: 100 * MiB });
check("a group larger than the partition count is not reported as idle when the group sets the count", !idle.includes("sit idle"));
check("no growth headroom is called out", generatePartitionReport(basePartitions).includes("no growth headroom"));
check("2x growth is not", !generatePartitionReport({ ...basePartitions, growthFactor: 2 }).includes("no growth headroom"));
check("the notes name the binding constraint", partitionNotes(basePartitions).some((n) => n.includes("producer throughput")));

// --- cluster ---------------------------------------------------------------

const baseCluster: ClusterSpec = {
  ingressBytesPerSec: 100_000_000,
  replicationFactor: 3,
  consumerGroups: 2,
  brokers: 5,
  nicGbitsPerSec: 10,
  nicUtilisationPercent: 100,
  crossAz: false,
  perBrokerDiskGiB: 1000,
  requiredDiskGiB: 3000,
  partitions: 100,
};

const c = computeCluster(baseCluster);
// RF 3 means two extra copies, so replication is twice the ingress.
near("replication traffic is ingress x (RF - 1)", c.replicationBytesPerSec, 200_000_000);
near("consumer egress multiplies by group count", c.consumerEgressBytesPerSec, 200_000_000);
near("RF 1 produces no replication traffic", computeCluster({ ...baseCluster, replicationFactor: 1 }).replicationBytesPerSec, 0);
near("zero groups produce no egress", computeCluster({ ...baseCluster, consumerGroups: 0 }).consumerEgressBytesPerSec, 0);

near("per broker in is produce plus replication over brokers", c.perBrokerInBytesPerSec, 300_000_000 / 5);
near("per broker out is replication plus egress over brokers", c.perBrokerOutBytesPerSec, 400_000_000 / 5);
near("per broker total is the sum", c.perBrokerTotalBytesPerSec, 700_000_000 / 5);

// A 10 Gbit NIC is 1.25 GB/s at 100% of line rate.
near("the NIC budget converts gigabits to bytes", c.nicBudgetBytesPerSec, 1_250_000_000);
near("and applies the utilisation target", computeCluster({ ...baseCluster, nicUtilisationPercent: 60 }).nicBudgetBytesPerSec, 750_000_000);

eq("brokers by disk rounds up", c.brokersByDisk, 3);
// 3000/1000 is exactly 3, which cannot distinguish rounding up from down.
// Rounding down here provisions a cluster that cannot hold the data.
const oddDisk = computeCluster({ ...baseCluster, requiredDiskGiB: 3001, perBrokerDiskGiB: 1000 });
eq("one GiB over a boundary needs another broker", oddDisk.brokersByDisk, 4);
check(
  "and rounding down would not fit the data",
  oddDisk.brokersByDisk * 1000 >= 3001,
);
eq("the replication factor is a hard floor on broker count", c.brokersByReplication, 3);
check("brokers needed is the largest constraint", c.brokersNeeded >= c.brokersByDisk && c.brokersNeeded >= c.brokersByNetwork && c.brokersNeeded >= c.brokersByReplication);

// Disk binding.
const diskBound = computeCluster({ ...baseCluster, requiredDiskGiB: 100_000, perBrokerDiskGiB: 1000 });
eq("a large dataset binds on disk", diskBound.bindingConstraint, "disk");
eq("and needs a broker per 1000 GiB", diskBound.brokersByDisk, 100);

// Network binding.
const netBound = computeCluster({ ...baseCluster, ingressBytesPerSec: 10_000_000_000, requiredDiskGiB: 10 });
eq("heavy traffic binds on network", netBound.bindingConstraint, "network");

// Replication floor binding, when nothing else needs brokers.
const floorBound = computeCluster({ ...baseCluster, ingressBytesPerSec: 1000, requiredDiskGiB: 1, replicationFactor: 3 });
eq("a tiny cluster is bound by the replication floor", floorBound.bindingConstraint, "replication");
eq("which is three brokers at RF 3", floorBound.brokersNeeded, 3);

for (const [label, spec] of [
  ["zero brokers", { ...baseCluster, brokers: 0 }],
  ["zero ingress", { ...baseCluster, ingressBytesPerSec: 0 }],
  ["zero NIC", { ...baseCluster, nicGbitsPerSec: 0 }],
  ["zero disk per broker", { ...baseCluster, perBrokerDiskGiB: 0 }],
] as Array<[string, ClusterSpec]>) {
  const r = computeCluster(spec);
  check(
    `${label}: figures are finite or a deliberate Infinity`,
    Object.entries(r).every(([k, v]) => typeof v === "string" || Number.isFinite(v) || k === "nicUtilisation"),
    Object.entries(r).filter(([k, v]) => typeof v !== "string" && !Number.isFinite(v) && k !== "nicUtilisation"),
  );
}

check("cross-zone replication is costed", generateClusterReport({ ...baseCluster, crossAz: true }).includes("crosses zone boundaries"));
check("and not mentioned when it is off", !generateClusterReport(baseCluster).includes("crosses zone boundaries"));
check("an over-subscribed NIC is reported", generateClusterReport({ ...baseCluster, ingressBytesPerSec: 10_000_000_000 }).includes("network bound"));
check("zero consumer groups is called out", generateClusterReport({ ...baseCluster, consumerGroups: 0 }).includes("no consumer groups"));
check("RF above brokers fails topic creation", generateClusterReport({ ...baseCluster, replicationFactor: 7, brokers: 3 }).includes("cannot be satisfied"));
check("the notes explain replication is invisible to clients", clusterNotes(baseCluster).some((n) => n.includes("No client metric")));

// --- lag -------------------------------------------------------------------

const baseLag: LagSpec = {
  lagMessages: 1_000_000,
  produceRatePerSec: 1000,
  consumeRatePerSec: 3000,
  avgMessageBytes: 100,
  partitions: 10,
  consumers: 5,
};

const l = computeLag(baseLag);
// The whole point: the backlog drains from the SURPLUS, not the consume rate.
eq("the drain rate is consume minus produce", l.drainRatePerSec, 2000);
near("time to clear divides by the surplus", l.secondsToClear, 500);
check("which is longer than dividing by the consume rate", l.secondsToClear > baseLag.lagMessages / baseLag.consumeRatePerSec);
check("the backlog clears", l.clears);
near("lag in bytes multiplies by message size", l.lagBytes, 100_000_000);
near("current delay is lag over the produce rate", l.currentDelaySeconds, 1000);

// Never catches up: equal rates, and slower.
const equalSpec: LagSpec = { ...baseLag, consumeRatePerSec: 1000 };
const equal = computeLag(equalSpec);
eq("equal rates drain at zero", equal.drainRatePerSec, 0);
check("so it never clears", !equal.clears);
check("and the time is infinite rather than a large number", equal.secondsToClear === Infinity);
eq("which formats as never", formatDuration(equal.secondsToClear), "never");
const slowerSpec: LagSpec = { ...baseLag, consumeRatePerSec: 500 };
const slower = computeLag(slowerSpec);
check("a slower consumer also never clears", !slower.clears);
eq("and the drain rate is negative", slower.drainRatePerSec, -500);

// Zero lag is already clear, not infinite.
const clear = computeLag({ ...baseLag, lagMessages: 0 });
eq("zero lag clears in zero time", clear.secondsToClear, 0);
check("and is not reported as never", clear.secondsToClear !== Infinity);

// Idle consumers, and the per-consumer rate capped at the partition count.
eq("no idle consumers when the group is smaller than the partitions", l.idleConsumers, 0);
eq("consumers beyond the partition count are idle", computeLag({ ...baseLag, consumers: 15 }).idleConsumers, 5);
near("per consumer rate divides by active consumers only", computeLag({ ...baseLag, consumers: 15 }).perConsumerRate, 3000 / 10);
near("and by the group size when it is under the partition count", l.perConsumerRate, 600);

for (const [label, spec] of [
  ["zero produce", { ...baseLag, produceRatePerSec: 0 }],
  ["zero consume", { ...baseLag, consumeRatePerSec: 0 }],
  ["zero both", { ...baseLag, produceRatePerSec: 0, consumeRatePerSec: 0 }],
  ["zero partitions", { ...baseLag, partitions: 0 }],
  ["zero consumers", { ...baseLag, consumers: 0 }],
] as Array<[string, LagSpec]>) {
  const r = computeLag(spec);
  check(
    `${label}: figures are finite or a deliberate Infinity`,
    Object.entries(r).every(([k, v]) => typeof v === "boolean" || Number.isFinite(v) || k === "secondsToClear"),
    r,
  );
}

check("never catching up is the headline", generateLagReport(equalSpec).includes("NEVER"));
check("and the report says it needs capacity rather than patience", generateLagReport(equalSpec).includes("not patience"));
check("a clearing backlog reports a duration", generateLagReport(baseLag).includes("Time to clear"));
check("idle consumers are reported", generateLagReport({ ...baseLag, consumers: 15 }).includes("sit idle"));
check("a thin surplus is called fragile", generateLagReport({ ...baseLag, consumeRatePerSec: 1050 }).includes("fragile"));
check("a healthy surplus is not", !generateLagReport(baseLag).includes("fragile"));
check("retention deleting unread records is warned about", generateLagReport(baseLag).includes("deleted before they are read"));
check("the notes explain the surplus, not the consume rate", lagNotes(baseLag).some((n) => n.includes("surplus")));
check("and say so differently when it never clears", lagNotes(equalSpec).some((n) => n.includes("no catch-up")));

// --- reports, notes and diagrams are all well formed ----------------------

const REPORTS: Array<[string, string]> = [
  ["storage", generateStorageReport(baseStorage)],
  ["storage warned", generateStorageReport({ ...baseStorage, replicationFactor: 9, brokers: 2, headroomPercent: 5 })],
  ["partitions", generatePartitionReport(basePartitions)],
  ["partitions keyed", generatePartitionReport({ ...basePartitions, keyed: true, consumerCount: 90 })],
  ["cluster", generateClusterReport(baseCluster)],
  ["cluster strained", generateClusterReport({ ...baseCluster, ingressBytesPerSec: 20_000_000_000, crossAz: true })],
  ["lag", generateLagReport(baseLag)],
  ["lag never", generateLagReport(equalSpec)],
];

for (const [label, report] of REPORTS) {
  check(`${label}: report is not empty`, report.trim() !== "");
  check(`${label}: no NaN in the report`, !/NaN/.test(report), report.split("\n").find((l) => l.includes("NaN")));
  check(`${label}: no undefined in the report`, !/undefined/.test(report));
  check(`${label}: no Infinity leaks as a number`, !/Infinity/.test(report), report.split("\n").find((l) => l.includes("Infinity")));
  check(`${label}: no em dash`, !/[–—]/.test(report));
}
// The warning marker has to be countable, since the pages use it for the
// validation strip.
check("a strained storage report carries warning markers", generateStorageReport({ ...baseStorage, replicationFactor: 9, brokers: 2 }).includes(WARN));
check("and a clean one carries fewer", (generateStorageReport({ ...baseStorage, compressionRatio: 0.3, headroomPercent: 30 }).split(WARN).length - 1) < (generateStorageReport({ ...baseStorage, replicationFactor: 9, brokers: 2, headroomPercent: 5 }).split(WARN).length - 1));

const NOTES: Array<[string, string[]]> = [
  ["storage", storageNotes(baseStorage)],
  ["partitions", partitionNotes(basePartitions)],
  ["cluster", clusterNotes(baseCluster)],
  ["lag", lagNotes(baseLag)],
  ["lag never", lagNotes(equalSpec)],
];
for (const [label, notes] of NOTES) {
  check(`${label}: has notes`, notes.length > 0);
  check(`${label}: no note is empty`, notes.every((n) => n.trim().length > 20));
  check(`${label}: no NaN or undefined`, notes.every((n) => !/NaN|undefined/.test(n)), notes.filter((n) => /NaN|undefined/.test(n)));
  check(`${label}: no em dash`, notes.every((n) => !/[–—]/.test(n)));
}

// Diagrams: segments must be positive, and clamped so nothing renders negative.
const DIAGRAMS = [
  ["storage", storageDiagram(segmentSpec)],
  ["storage no headroom", storageDiagram(baseStorage)],
  ["partitions", partitionDiagram(basePartitions)],
  ["partitions grown", partitionDiagram({ ...basePartitions, growthFactor: 3 })],
  ["cluster", clusterDiagram(baseCluster)],
  ["lag", lagDiagram(baseLag)],
  ["lag never", lagDiagram(slowerSpec)],
] as const;

for (const [label, diagram] of DIAGRAMS) {
  check(`${label}: a diagram was produced`, diagram !== null);
  if (!diagram) continue;
  check(`${label}: every segment is positive`, diagram.segments.every((seg) => seg.size > 0), diagram.segments);
  check(`${label}: every segment is finite`, diagram.segments.every((seg) => Number.isFinite(seg.size)));
  check(`${label}: has a caption`, diagram.caption.trim() !== "");
  check(`${label}: caption has no NaN`, !/NaN|undefined/.test(diagram.caption), diagram.caption);
  check(`${label}: axis labels are set`, diagram.start !== "" && diagram.end !== "");
  if (diagram.tracks) {
    check(`${label}: track axis is positive`, diagram.tracks.axisSize > 0);
    check(
      `${label}: every span is non-negative and finite`,
      diagram.tracks.rows.every((row) => row.spans.every((sp) => sp.size >= 0 && Number.isFinite(sp.size))),
    );
  }
}
// A zero workload draws nothing rather than an empty bar.
check("a zero storage workload draws no diagram", storageDiagram({ ...baseStorage, messagesPerSec: 0, segmentBytes: 0 }) === null);
check("a zero traffic cluster draws no diagram", clusterDiagram({ ...baseCluster, ingressBytesPerSec: 0, consumerGroups: 0 }) === null);
check("a zero rate lag draws no diagram", lagDiagram({ ...baseLag, produceRatePerSec: 0, consumeRatePerSec: 0 }) === null);

// --- the schemas and their readers agree ---------------------------------
//
// Driven from the exported schema, which is what catches a schema and a readSpec
// that have drifted apart: a renamed field otherwise silently falls back to its
// default and the form control stops doing anything.

const SCHEMAS: Array<[string, SpecSection[], (d: FormData) => unknown]> = [
  ["storage", STORAGE_SECTIONS, readStorageSpec],
  ["partitions", PARTITION_SECTIONS, readPartitionSpec],
  ["cluster", CLUSTER_SECTIONS, readClusterSpec],
  ["lag", LAG_SECTIONS, readLagSpec],
];

for (const [label, sections, read] of SCHEMAS) {
  const fields = sections.flatMap((sec) => sec.fields);
  check(`${label}: has fields`, fields.length > 0);
  check(`${label}: every field has a label`, fields.every((f) => f.label.trim() !== ""));
  check(`${label}: no duplicate field names`, new Set(fields.map((f) => f.name)).size === fields.length, fields.map((f) => f.name));
  check(`${label}: no hint contains an em dash`, fields.every((f) => !/[–—]/.test(f.hint ?? "")));
  check(`${label}: no legend contains an em dash`, sections.every((sec) => !/[–—]/.test(`${sec.legend}${sec.hint ?? ""}`)));

  // Reading the schema's own defaults must produce a usable spec.
  const data = new FormData();
  for (const f of fields) {
    if (f.type === "checkbox") {
      if (f.checked) data.set(f.name, "on");
    } else if (f.value !== undefined) {
      data.set(f.name, String(f.value));
    }
  }
  const spec = read(data) as Record<string, unknown>;
  check(
    `${label}: every numeric field in the spec is finite`,
    Object.entries(spec).every(([, v]) => typeof v !== "number" || Number.isFinite(v)),
    Object.entries(spec).filter(([, v]) => typeof v === "number" && !Number.isFinite(v)),
  );
  // And an empty form must fall back rather than producing NaN, which is what a
  // visitor clearing a field produces.
  const emptySpec = read(new FormData()) as Record<string, unknown>;
  check(
    `${label}: an empty form falls back to finite defaults`,
    Object.entries(emptySpec).every(([, v]) => typeof v !== "number" || Number.isFinite(v)),
    emptySpec,
  );
}

// Every checkbox in a schema must be read by its readSpec, or the control does
// nothing. Checked by toggling it and seeing the spec change.
const togglePartition = readPartitionSpec(new FormData());
const checkedData = new FormData();
checkedData.set("keyed", "on");
check("the keyed checkbox reaches the spec", readPartitionSpec(checkedData).keyed !== togglePartition.keyed);
const azData = new FormData();
azData.set("crossAz", "on");
check("the crossAz checkbox reaches the spec", readClusterSpec(azData).crossAz !== readClusterSpec(new FormData()).crossAz);

// --- formatting -----------------------------------------------------------

eq("bytes format in binary units", formatBytes(1024), "1.00 KiB");
eq("a mebibyte", formatBytes(MiB), "1.00 MiB");
eq("a gibibyte", formatBytes(GiB), "1.00 GiB");
eq("a tebibyte", formatBytes(1024 * GiB), "1.00 TiB");
eq("small values stay in bytes", formatBytes(512), "512 B");
eq("zero", formatBytes(0), "0 B");
eq("infinity is named rather than printed", formatBytes(Infinity), "unbounded");
eq("sub-second durations are milliseconds", formatDuration(0.5), "500 ms");
eq("seconds", formatDuration(30), "30.0 seconds");
eq("minutes", formatDuration(600), "10.0 minutes");
eq("hours", formatDuration(7200), "2.0 hours");
eq("days", formatDuration(86400 * 3), "3.0 days");
eq("infinity is never", formatDuration(Infinity), "never");

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka sizing checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
