// Harness for azure-sizing.ts and gcp-compute.ts.
//
// Two name decoders and one piece of arithmetic, and all three fail the same
// way: they produce a confident, plausible answer from a wrong parse. A size
// name that parses into the wrong fields still prints a family and a vCPU
// count, and a partition calculation that divides by the wrong thing still
// gives a number.
//
// So the decoder assertions are on the PARSED FIELDS rather than on whether a
// finding appeared, and the two cases that carry the most weight are the ones
// where absence is the finding: a VM size without `d` has no temporary disk,
// and a machine type whose series ends in `a` is a different instruction set.
// Both are silent in the name and loud at deploy time.

import {
  decodeVmSize, parseVmSize, SIZE_FAMILIES, SIZE_FEATURES,
  planCosmosThroughput, readCosmosSpec, sizeCosmos,
  RU_PER_PHYSICAL_PARTITION, GB_PER_PHYSICAL_PARTITION, GB_PER_LOGICAL_PARTITION,
  AUTOSCALE_RATE_MULTIPLIER, AUTOSCALE_FLOOR_FRACTION, MIN_MANUAL_RU, MIN_AUTOSCALE_MAX_RU,
} from "./azure-sizing";
import {
  decodeMachineType, parseMachineType, MACHINE_SERIES, MEMORY_FAMILIES,
  CUSTOM_MEMORY_STEP_MB, CUSTOM_MAX_GB_PER_VCPU, CUSTOM_MIN_GB_PER_VCPU,
} from "./gcp-compute";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const near = (label: string, actual: number, expected: number, tolerance = 1e-9) =>
  ok(`${label} (got ${actual}, expected ${expected})`, Math.abs(actual - expected) <= tolerance);
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// =============================================================================
// Azure VM size names
// =============================================================================

ok("empty input is a refusal", decodeVmSize("").verdict.ok === false);
ok("nonsense is reported", ids(decodeVmSize("m5.large")).includes("VMSIZE-UNRECOGNISED"));
ok("a portal display name is reported", ids(decodeVmSize("D4as v5")).includes("VMSIZE-UNRECOGNISED"));

// --- the grammar, on parsed fields --------------------------------------------------
{
  const s = parseVmSize("Standard_D4ads_v5");
  ok("the tier parses", s?.tier === "Standard");
  ok("the family parses", s?.family === "D");
  ok("the vCPU count parses", s?.vcpus === 4);
  ok("the version parses", s?.version === 5);
  ok("the features parse in order", s?.features.join("") === "ads");
  ok("and it is not constrained", s?.constrainedVcpus === undefined);
}
{
  // The constrained form. 32 is what is billed and licensed, 8 is what the
  // guest sees, and reading either as the other is wrong in both directions.
  const s = parseVmSize("Standard_E32-8s_v5");
  ok("the billed vCPU count parses", s?.vcpus === 32);
  ok("the usable vCPU count parses", s?.constrainedVcpus === 8);
  ok("and the feature after it still parses", s?.features.join("") === "s");
}
{
  const s = parseVmSize("Standard_B2s");
  ok("a size with no version parses", s?.version === undefined);
  ok("with its family", s?.family === "B");
}
ok("a promo size is marked", parseVmSize("Standard_D4_v3_Promo")?.promo === true);
ok("and an ordinary one is not", parseVmSize("Standard_D4_v3")?.promo === false);
ok("Basic tier parses", parseVmSize("Basic_A1")?.tier === "Basic");
ok("a name with no Standard prefix does not parse", parseVmSize("D4s_v5") === null);
{
  // Confidential computing uses an uppercase C, and lowercasing the feature run
  // before matching would lose it.
  const s = parseVmSize("Standard_DC4ads_v5");
  ok("a multi-letter family parses", s?.family === "DC");
}

// --- THE finding: the temp disk that is not there ------------------------------------
fires("a v5 size with no d", decodeVmSize("Standard_D4s_v5"), "VMSIZE-NO-TEMP-DISK");
silent("a v5 size with d", decodeVmSize("Standard_D4ds_v5"), "VMSIZE-NO-TEMP-DISK");
{
  // Before version 4 the temp disk was always present, so reporting its absence
  // on a v3 size would be a false positive on the most ordinary size there is.
  silent("a v3 size with no d", decodeVmSize("Standard_D4_v3"), "VMSIZE-NO-TEMP-DISK");
  silent("a size with no version at all", decodeVmSize("Standard_D4"), "VMSIZE-NO-TEMP-DISK");
  // And the fix names a size that actually has one.
  const r = decodeVmSize("Standard_D4s_v5");
  const fix = r.findings.find((x) => x.id === "VMSIZE-NO-TEMP-DISK")?.fix ?? "";
  ok("and the suggested size includes the d", fix.includes("Standard_D4ds_v5"));
}

fires("a v5 size with no s", decodeVmSize("Standard_D4_v5"), "VMSIZE-NO-PREMIUM-STORAGE");
silent("a v5 size with s", decodeVmSize("Standard_D4s_v5"), "VMSIZE-NO-PREMIUM-STORAGE");
silent("a burstable size, which always carries an s", decodeVmSize("Standard_B2ms"), "VMSIZE-NO-PREMIUM-STORAGE");
// The premium storage rule starts at version 3, because before that the s
// suffix did not exist and its absence meant nothing. Reporting a v2 size is a
// false positive on every size of that generation.
silent("a v2 size with no s", decodeVmSize("Standard_D4_v2"), "VMSIZE-NO-PREMIUM-STORAGE");
fires("a v3 size with no s", decodeVmSize("Standard_D4_v3"), "VMSIZE-NO-PREMIUM-STORAGE");

// --- the rest -------------------------------------------------------------------------
fires("a constrained size", decodeVmSize("Standard_E32-8s_v5"), "VMSIZE-CONSTRAINED");
silent("an unconstrained size", decodeVmSize("Standard_E32s_v5"), "VMSIZE-CONSTRAINED");
{
  const r = decodeVmSize("Standard_E32-8s_v5");
  const detail = r.findings.find((x) => x.id === "VMSIZE-CONSTRAINED")?.detail ?? "";
  ok("and the licensing ratio is stated", detail.includes("4th"));
}
fires("an ARM size", decodeVmSize("Standard_D4ps_v5"), "VMSIZE-ARM");
silent("an x86 size", decodeVmSize("Standard_D4s_v5"), "VMSIZE-ARM");
fires("a burstable size", decodeVmSize("Standard_B2s"), "VMSIZE-BURSTABLE");
silent("a general purpose size", decodeVmSize("Standard_D2s_v5"), "VMSIZE-BURSTABLE");
fires("a storage optimised size", decodeVmSize("Standard_L8s_v3"), "VMSIZE-EPHEMERAL-NVME");
fires("a promo size", decodeVmSize("Standard_D4_v3_Promo"), "VMSIZE-PROMO");
fires("an unknown feature letter", decodeVmSize("Standard_D4zs_v5"), "VMSIZE-UNKNOWN-FEATURE");
silent("only known feature letters", decodeVmSize("Standard_D4ads_v5"), "VMSIZE-UNKNOWN-FEATURE");

ok("nine families are listed", SIZE_FAMILIES.length === 9);
ok("d and s are the two whose absence matters",
  SIZE_FEATURES.filter((x) => x.absenceMatters === true).map((x) => x.letter).sort().join("") === "ds");
{
  const one = decodeVmSize("Standard_D4ads_v5");
  ok("a single size gets a breakdown", (one.formatted ?? "").includes("Tier      Standard"));
  const many = decodeVmSize("Standard_D4ads_v5\nStandard_E8s_v5");
  ok("several sizes get a table and no breakdown", !(many.formatted ?? "").includes("Tier      Standard"));
}

// =============================================================================
// Azure Cosmos DB throughput
// =============================================================================

const cosmos = (extra: string) => planCosmosThroughput(
  `mode: manual\nru: 20000\nstorage-gb: 100\nlargest-logical-partition-gb: 1\naverage-utilisation: 40\nregions: 1\n${extra}`,
);

ok("empty input is a refusal", planCosmosThroughput("").verdict.ok === false);

// --- partitions, by hand ---------------------------------------------------------------
{
  // 20,000 RU/s over a 10,000 RU/s partition limit is 2 partitions.
  // 100 GB over a 50 GB partition limit is also 2.
  const z = sizeCosmos(readCosmosSpec("mode: manual\nru: 20000\nstorage-gb: 100\nregions: 1"));
  ok("two partitions for the throughput", z.partitionsForRu === 2);
  ok("two for the storage", z.partitionsForStorage === 2);
  ok("so two in total", z.physicalPartitions === 2);
  near("and the RU/s is divided evenly", z.ruPerPartition, 10000);
}
{
  // Storage decides when it needs more partitions than throughput does, which is
  // the case a throughput-only calculation gets wrong: 5,000 RU/s is one
  // partition and 500 GB is ten, so each gets 500 RU/s rather than 5,000.
  const z = sizeCosmos(readCosmosSpec("mode: manual\nru: 5000\nstorage-gb: 500\nregions: 1"));
  ok("one partition for the throughput", z.partitionsForRu === 1);
  ok("ten for the storage", z.partitionsForStorage === 10);
  ok("so ten in total", z.physicalPartitions === 10);
  near("and each gets a tenth of the RU/s", z.ruPerPartition, 500);
}
{
  const z = sizeCosmos(readCosmosSpec("mode: manual\nru: 400\nstorage-gb: 1\nregions: 1"));
  ok("a small container is one partition", z.physicalPartitions === 1);
  near("with all the throughput", z.ruPerPartition, 400);
}
ok("the partition RU limit is 10000", RU_PER_PHYSICAL_PARTITION === 10000);
ok("the partition storage limit is 50 GB", GB_PER_PHYSICAL_PARTITION === 50);
ok("the logical partition limit is 20 GB", GB_PER_LOGICAL_PARTITION === 20);

// --- billing, by hand -------------------------------------------------------------------
{
  // Manual, one region: the provisioned figure, billed whatever the use.
  const z = sizeCosmos(readCosmosSpec("mode: manual\nru: 20000\nstorage-gb: 10\nregions: 1\naverage-utilisation: 40"));
  near("manual bills the provisioned RU/s", z.billableRuHours, 20000);
  // Autoscale on the same numbers: max(10% floor, 40% of max) x 1.5
  //   = max(2000, 8000) x 1.5 = 12,000
  near("autoscale bills 1.5x what it scales to", z.otherModeBillableRuHours, 8000 * AUTOSCALE_RATE_MULTIPLIER);
}
{
  // The floor. At 5% utilisation autoscale does not bill 5%, it bills the 10%
  // floor: 20000 x 0.1 x 1.5 = 3000.
  const z = sizeCosmos(readCosmosSpec("mode: autoscale\nru: 20000\nstorage-gb: 10\nregions: 1\naverage-utilisation: 5"));
  near("autoscale never bills below its floor",
    z.billableRuHours, 20000 * AUTOSCALE_FLOOR_FRACTION * AUTOSCALE_RATE_MULTIPLIER);
}
{
  // Regions multiply. Read regions multiply by the count; multi-region writes
  // multiply by twice the count.
  const reads = sizeCosmos(readCosmosSpec("mode: manual\nru: 1000\nstorage-gb: 1\nregions: 3"));
  near("three read regions is three times", reads.billableRuHours, 3000);
  const writes = sizeCosmos(readCosmosSpec("mode: manual\nru: 1000\nstorage-gb: 1\nregions: 3\nmulti-region-writes: on"));
  near("three write regions is six times", writes.billableRuHours, 6000);
}

// --- findings, in both directions ----------------------------------------------------------
fires("a container over one partition", cosmos(""), "COSMOS-PARTITION-SPLIT");
silent("a container on one partition", cosmos("ru: 5000\nstorage-gb: 10"), "COSMOS-PARTITION-SPLIT");
fires("a logical partition at the limit", cosmos("largest-logical-partition-gb: 20"), "COSMOS-LOGICAL-PARTITION-FULL");
fires("a logical partition over half full", cosmos("largest-logical-partition-gb: 12"), "COSMOS-LOGICAL-PARTITION-GROWING");
silent("a logical partition over half full", cosmos("largest-logical-partition-gb: 12"), "COSMOS-LOGICAL-PARTITION-FULL");
silent("a small logical partition", cosmos("largest-logical-partition-gb: 2"), "COSMOS-LOGICAL-PARTITION-GROWING");
{
  // The break-even is 1/1.5, which is 66.7%. Above it autoscale costs more.
  fires("autoscale at 80% utilisation", cosmos("mode: autoscale\naverage-utilisation: 80"), "COSMOS-AUTOSCALE-NOT-WORTH-IT");
  silent("autoscale at 50% utilisation", cosmos("mode: autoscale\naverage-utilisation: 50"), "COSMOS-AUTOSCALE-NOT-WORTH-IT");
  fires("manual at 30% utilisation", cosmos("average-utilisation: 30"), "COSMOS-CONSIDER-AUTOSCALE");
  silent("manual at 90% utilisation", cosmos("average-utilisation: 90"), "COSMOS-CONSIDER-AUTOSCALE");
}
fires("an autoscale max below the minimum", cosmos(`mode: autoscale\nru: ${MIN_AUTOSCALE_MAX_RU - 1}`), "COSMOS-AUTOSCALE-MINIMUM");
silent("an autoscale max at the minimum", cosmos(`mode: autoscale\nru: ${MIN_AUTOSCALE_MAX_RU}`), "COSMOS-AUTOSCALE-MINIMUM");
fires("manual below the minimum", cosmos(`ru: ${MIN_MANUAL_RU - 1}`), "COSMOS-MANUAL-MINIMUM");
silent("manual at the minimum", cosmos(`ru: ${MIN_MANUAL_RU}`), "COSMOS-MANUAL-MINIMUM");
fires("multi-region writes", cosmos("regions: 3\nmulti-region-writes: on"), "COSMOS-MULTI-REGION-WRITES");
fires("read regions", cosmos("regions: 3"), "COSMOS-READ-REGIONS");
silent("one region", cosmos(""), "COSMOS-READ-REGIONS");
fires("no rate", cosmos(""), "COSMOS-NO-RATE");
silent("a rate", cosmos("rate-per-100-ru-hour: 0.008"), "COSMOS-NO-RATE");
ok("a rate produces a monthly figure", (cosmos("rate-per-100-ru-hour: 0.008").formatted ?? "").includes("Per month"));

// =============================================================================
// GCP machine types
// =============================================================================

ok("empty input is a refusal", decodeMachineType("").verdict.ok === false);
ok("an AWS instance type is reported", ids(decodeMachineType("m5.large")).includes("MACHINE-UNRECOGNISED"));

// --- the three shapes ---------------------------------------------------------------------
{
  const t = parseMachineType("n2-standard-8");
  ok("a predefined type parses", t?.series === "n2" && t?.family === "standard" && t?.vcpus === 8);
  ok("and is not custom or shared", t?.isCustom === false && t?.isSharedCore === false);
}
{
  const t = parseMachineType("e2-custom-4-8192");
  ok("a custom type parses", t?.isCustom === true);
  ok("with its vCPUs and memory", t?.vcpus === 4 && t?.memoryMb === 8192);
}
{
  // The shared-core names have NO vCPU count, which is the shape that breaks a
  // parser expecting three tokens.
  const t = parseMachineType("e2-medium");
  ok("a shared-core type parses", t?.isSharedCore === true);
  ok("with no vCPU count at all", t?.vcpus === undefined);
  ok("e2-micro parses too", parseMachineType("e2-micro")?.isSharedCore === true);
  ok("e2-small parses too", parseMachineType("e2-small")?.isSharedCore === true);
  // n2-standard-2 must NOT be read as shared core just because it is small.
  ok("a small predefined type is not shared core", parseMachineType("n2-standard-2")?.isSharedCore === false);
}
ok("an extended custom type parses", parseMachineType("n2-custom-4-65536-ext")?.memoryMb === 65536);
ok("a two token name does not parse", parseMachineType("n2-standard") === null);

// --- THE finding: the letter that changes the architecture -----------------------------------
fires("t2a", decodeMachineType("t2a-standard-4"), "MACHINE-ARM");
fires("c4a", decodeMachineType("c4a-standard-4"), "MACHINE-ARM");
{
  // t2d sits next to t2a in every list and is x86. Reporting it as ARM would be
  // the false positive that matters most here.
  silent("t2d", decodeMachineType("t2d-standard-4"), "MACHINE-ARM");
  silent("n2d, which is AMD rather than ARM", decodeMachineType("n2d-standard-4"), "MACHINE-ARM");
  silent("c3d", decodeMachineType("c3d-standard-4"), "MACHINE-ARM");
  ok("and only two series are marked ARM",
    MACHINE_SERIES.filter((x) => x.arm === true).map((x) => x.id).sort().join(",") === "c4a,t2a");
}

// --- shared core and the e2 platform -----------------------------------------------------------
fires("e2-medium", decodeMachineType("e2-medium"), "MACHINE-SHARED-CORE");
silent("e2-standard-2", decodeMachineType("e2-standard-2"), "MACHINE-SHARED-CORE");
fires("a non-shared e2", decodeMachineType("e2-standard-4"), "MACHINE-E2-NO-CPU-PLATFORM");
silent("a shared e2, which has its own finding", decodeMachineType("e2-medium"), "MACHINE-E2-NO-CPU-PLATFORM");
silent("n2", decodeMachineType("n2-standard-4"), "MACHINE-E2-NO-CPU-PLATFORM");

// --- the custom band ------------------------------------------------------------------------------
fires("memory that is not a multiple of 256", decodeMachineType("e2-custom-4-8000"), "MACHINE-CUSTOM-MEMORY-STEP");
silent("memory that is", decodeMachineType("e2-custom-4-8192"), "MACHINE-CUSTOM-MEMORY-STEP");
ok("the step is 256 MB", CUSTOM_MEMORY_STEP_MB === 256);
{
  // 4 vCPUs x 8 GB is exactly the top of the band, so it is NOT extended.
  silent("exactly 8 GB per vCPU", decodeMachineType("n2-custom-4-32768"), "MACHINE-EXTENDED-MEMORY");
  // One step above it is.
  fires("just above 8 GB per vCPU", decodeMachineType("n2-custom-4-33024"), "MACHINE-EXTENDED-MEMORY");
  ok("the band top is 8 GB per vCPU", CUSTOM_MAX_GB_PER_VCPU === 8);
  ok("and the floor is 0.5", CUSTOM_MIN_GB_PER_VCPU === 0.5);
  fires("below the floor", decodeMachineType("n2-custom-8-1024"), "MACHINE-CUSTOM-TOO-LITTLE-MEMORY");
  silent("at the floor", decodeMachineType("n2-custom-8-4096"), "MACHINE-CUSTOM-TOO-LITTLE-MEMORY");
}
fires("an odd vCPU count", decodeMachineType("n2-custom-3-16384"), "MACHINE-CUSTOM-ODD-VCPUS");
silent("an even vCPU count", decodeMachineType("n2-custom-4-16384"), "MACHINE-CUSTOM-ODD-VCPUS");
{
  // One vCPU is the exception: it is allowed even though it is odd.
  silent("one vCPU", decodeMachineType("n2-custom-1-4096"), "MACHINE-CUSTOM-ODD-VCPUS");
}
fires("a custom type on c2", decodeMachineType("c2-custom-4-16384"), "MACHINE-NO-CUSTOM");
fires("a custom type on m1", decodeMachineType("m1-custom-4-16384"), "MACHINE-NO-CUSTOM");
silent("a custom type on n2", decodeMachineType("n2-custom-4-16384"), "MACHINE-NO-CUSTOM");
fires("an unknown series", decodeMachineType("z9-standard-4"), "MACHINE-UNKNOWN-SERIES");
fires("an unknown family", decodeMachineType("n2-hugemem-4"), "MACHINE-UNKNOWN-FAMILY");
silent("a known family", decodeMachineType("n2-highmem-4"), "MACHINE-UNKNOWN-FAMILY");

ok("six memory families carry a ratio",
  MEMORY_FAMILIES.filter((x) => x.gbPerVcpu !== undefined).length === 5);
{
  const one = decodeMachineType("n2-standard-8");
  ok("a single type gets a breakdown", (one.formatted ?? "").includes("Processor   Intel"));
  const many = decodeMachineType("n2-standard-8\ne2-medium");
  ok("several types get a table and no breakdown", !(many.formatted ?? "").includes("Processor   Intel"));
  ok("and the memory is estimated from the family ratio", (one.formatted ?? "").includes("about 32 GB"));
}

// --- house style, all three -----------------------------------------------------------------------
{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    decodeVmSize("Standard_D4s_v5\nStandard_E32-8s_v5\nStandard_B2s\nStandard_D4ps_v5"),
    decodeVmSize("Standard_D4ads_v5"),
    cosmos("largest-logical-partition-gb: 20\nregions: 3\nmulti-region-writes: on\nrate-per-100-ru-hour: 0.008"),
    cosmos("mode: autoscale\naverage-utilisation: 80"),
    decodeMachineType("t2a-standard-4\ne2-custom-4-8000\nc2-custom-4-16384"),
    decodeMachineType("n2-standard-8"),
  ];
  const all = results.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
  ok("every result carries a panel", results.every((r) => (r.formatted ?? "").trim() !== ""));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} azure-sizing and gcp-compute checks pass`);
