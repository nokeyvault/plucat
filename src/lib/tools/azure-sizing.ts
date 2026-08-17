// Azure VM size names, and Cosmos DB throughput.
//
// Two tools about numbers that are not what they look like.
//
// **A VM size name is a sentence, and the letters carry more than the family
// does.** `Standard_D4ads_v5` is a D family, 4 vCPUs, AMD, a local temp disk, a
// premium storage capable size, version 5. The `d` is the one that bites:
// without it the size has NO temporary disk at all, so moving from Dv3 to Dv4
// removes `/dev/sdb` on Linux and the `D:` drive on Windows, and anything
// pointing at either stops. Nothing in the name says "this removes a disk".
//
// **A constrained vCPU size is billed and licensed for the vCPUs you do not
// get.** `Standard_E32-8s_v5` gives 8 usable vCPUs on a 32 vCPU machine, and it
// exists so a per-core database licence can be cut by four while keeping the
// memory and the disk throughput of the larger size.
//
// **Cosmos throughput is provisioned per container and divided evenly across
// physical partitions.** A container over 10,000 RU/s or over 50 GB is split,
// and each partition gets an equal share regardless of where the traffic goes,
// so a hot partition key returns 429s at a fraction of the RU/s on the invoice.
// That is the single most common Cosmos surprise and no metric on the account
// blade shows it directly.
//
// Nothing here calls Azure. Sizes are architecture and the RU arithmetic is
// arithmetic; what a RU costs is on your invoice and is an input.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// =============================================================================
// 1. VM size names
// =============================================================================

export interface SizeFamily {
  letter: string;
  label: string;
  note: string;
}

/** The first letter, which is the workload class. */
export const SIZE_FAMILIES: SizeFamily[] = [
  { letter: "A", label: "entry level", note: "Basic tier, no performance guarantee. Fine for development and not for anything measured." },
  { letter: "B", label: "burstable", note: "Runs on CPU credits. Sustained load exhausts them and the machine is throttled to its baseline, which can be a tenth of what the vCPU count suggests." },
  { letter: "D", label: "general purpose", note: "The default choice. Roughly 4 GiB of memory per vCPU." },
  { letter: "E", label: "memory optimised", note: "Roughly 8 GiB per vCPU. The family constrained-vCPU sizes are usually cut from." },
  { letter: "F", label: "compute optimised", note: "Roughly 2 GiB per vCPU, higher clock." },
  { letter: "L", label: "storage optimised", note: "Large local NVMe. The local disk is EPHEMERAL: it does not survive a deallocate." },
  { letter: "M", label: "memory optimised, very large", note: "Up to several terabytes. Priced accordingly." },
  { letter: "N", label: "GPU", note: "NC is compute, ND is deep learning, NV is visualisation. The GPU generation is in the version suffix rather than the letter." },
  { letter: "H", label: "high performance computing", note: "InfiniBand between nodes, which needs the RDMA capable sizes and a placement group." },
];

export interface SizeFeature {
  letter: string;
  label: string;
  note: string;
  /** True when its ABSENCE is the thing worth reporting. */
  absenceMatters?: boolean;
}

/**
 * The additive feature letters, which appear between the vCPU count and the
 * version in a fixed order.
 *
 * `d` and `s` are the two that change what the machine HAS rather than how fast
 * it is, and both are reported on absence as well as presence, because that is
 * where the surprise lives.
 */
export const SIZE_FEATURES: SizeFeature[] = [
  { letter: "a", label: "AMD processor", note: "AMD EPYC rather than Intel. Same instruction set, different performance profile and usually a lower price." },
  { letter: "b", label: "block storage performance", note: "Higher remote disk IOPS and throughput than the base size, without more vCPUs." },
  { letter: "d", label: "local temporary disk", note: "A temp disk exists, mounted as /dev/sdb on Linux or D: on Windows. Its contents do not survive a deallocate or a host move.", absenceMatters: true },
  { letter: "i", label: "isolated", note: "The VM is alone on its host. Used for compliance isolation, and it is the whole host's price." },
  { letter: "l", label: "low memory", note: "A lower memory to vCPU ratio than the family's base." },
  { letter: "m", label: "memory intensive", note: "A higher memory to vCPU ratio than the family's base." },
  { letter: "p", label: "ARM processor", note: "Ampere Altra. x86 binaries do not run, and every container image needs an arm64 build.", },
  { letter: "s", label: "premium storage capable", note: "Premium SSD and Ultra Disk can be attached. Without it, only Standard HDD and Standard SSD.", absenceMatters: true },
  { letter: "t", label: "tiny memory", note: "The smallest memory ratio in the family." },
  { letter: "r", label: "RDMA capable", note: "InfiniBand for node to node traffic in an HPC cluster." },
  { letter: "C", label: "confidential computing", note: "Memory encrypted from the host. Requires a supported guest image." },
];

export interface ParsedVmSize {
  raw: string;
  tier: string;
  family: string;
  vcpus: number;
  /** Present on a constrained vCPU size: the usable count, below vcpus. */
  constrainedVcpus?: number;
  features: string[];
  version?: number;
  promo: boolean;
}

/**
 * `Standard_E32-8ads_v5` into its parts.
 *
 * The grammar is tier, family letter, vCPU count, an optional `-N` constrained
 * count, a run of feature letters, and an optional version. The feature letters
 * are case sensitive in one place only, `C` for confidential, which is why they
 * are matched as a set rather than lowercased first.
 */
export const parseVmSize = (raw: string): ParsedVmSize | null => {
  const value = raw.trim();
  const m = /^(Standard|Basic)_([A-Z]+)(\d+)(?:-(\d+))?([a-zA-Z]*?)(?:_v(\d+))?(_Promo)?$/.exec(value);
  if (m === null) return null;
  const [, tier, family, vcpus, constrained, features, version, promo] = m;
  return {
    raw: value,
    tier,
    family,
    vcpus: Number(vcpus),
    constrainedVcpus: constrained === undefined ? undefined : Number(constrained),
    features: features === "" ? [] : features.split(""),
    version: version === undefined ? undefined : Number(version),
    promo: promo !== undefined,
  };
};

export function decodeVmSize(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to decode", detail: "Paste one or more Azure VM size names, such as Standard_D4ads_v5. One per line." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let decoded = 0;
  let single: ParsedVmSize | undefined;

  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;

    const size = parseVmSize(line);
    if (size === null) {
      findings.push(f(
        "VMSIZE-UNRECOGNISED", "high", "validity",
        `"${line}" is not a size name this recognises`,
        line,
        "The shape is Standard_ then a family letter, a vCPU count, optional feature letters, and an optional _vN. A name from the portal's size picker is the display name rather than the API name, and the two differ: \"D4as v5\" is displayed and Standard_D4as_v5 is what a template needs.",
        "Use the API name. az vm list-sizes prints them, and the portal shows it under the size's details.",
        `line ${index + 1}`,
      ));
      continue;
    }

    decoded += 1;
    single = size;
    const family = SIZE_FAMILIES.find((x) => size.family.startsWith(x.letter));

    // --- THE finding: no local temp disk -----------------------------------------
    if (!size.features.includes("d") && (size.version ?? 0) >= 4) {
      findings.push(f(
        "VMSIZE-NO-TEMP-DISK", "high", "reliability",
        `${size.raw} has no local temporary disk`,
        size.raw,
        "From version 4 onwards the temp disk is opt-in through the d feature letter, and a size without it has none at all. Moving from Dv3 to Dv4 therefore removes /dev/sdb on Linux and the D: drive on Windows. Anything pointing at either, a page file, a SQL Server tempdb, a scratch directory, a Docker data root, stops working, and the failure is at boot or at first write rather than at resize time.",
        `Use ${size.tier}_${size.family}${size.vcpus}${["d", ...size.features].join("")}${size.version === undefined ? "" : `_v${size.version}`} if the workload needs one, or move the scratch path to a data disk, which survives a deallocate as well.`,
        `no d in "${size.features.join("")}"`,
      ));
    }

    // No family exclusion here. A `family !== "B"` guard was written first and a
    // surviving mutation proved it unreachable: every burstable SKU that ships
    // carries an s, whether as B2s, B1ls or B4ms, so the guard could never fire.
    // Dead code in a rule table reads as a considered exception, which is worse
    // than no code at all.
    if (!size.features.includes("s") && (size.version ?? 0) >= 3) {
      findings.push(f(
        "VMSIZE-NO-PREMIUM-STORAGE", "medium", "reliability",
        `${size.raw} cannot attach premium storage`,
        size.raw,
        "The s letter is what makes a size premium storage capable. Without it, only Standard HDD and Standard SSD can be attached, so a template that asks for a Premium SSD fails to deploy with an error about the disk rather than about the VM size.",
        `Use ${size.tier}_${size.family}${size.vcpus}${[...size.features, "s"].join("")}${size.version === undefined ? "" : `_v${size.version}`}.`,
      ));
    }

    if (size.constrainedVcpus !== undefined) {
      findings.push(f(
        "VMSIZE-CONSTRAINED", "info", "cost",
        `${size.raw} gives ${size.constrainedVcpus} usable vCPUs on a ${size.vcpus} vCPU machine`,
        size.raw,
        `This is a constrained vCPU size and it is deliberate. You keep the memory, the disk throughput and the network of the ${size.vcpus} vCPU size, and only ${size.constrainedVcpus} vCPUs are available to the guest, so a database licensed per core costs a ${(size.vcpus / size.constrainedVcpus).toFixed(0)}th of what it otherwise would. The Azure compute charge is the full ${size.vcpus} vCPU price.`,
        "Nothing to fix if that was the intent. If it was not, the plain size without the -N is cheaper for the same guest capacity.",
      ));
    }

    if (size.features.includes("p")) {
      findings.push(f(
        "VMSIZE-ARM", "high", "validity",
        `${size.raw} is ARM, not x86`,
        size.raw,
        "The p letter means an Ampere Altra processor. x86 binaries do not run, every container image needs an arm64 build, and any agent, driver or package installed from a vendor's x86 repository will not install. It is usually cheaper per vCPU, and that is why it gets chosen without the architecture being noticed.",
        "Check every image and every installed package has an arm64 build before moving. A multi-arch container image makes this invisible until something in the base layer is not.",
      ));
    }

    if (size.family === "B") {
      findings.push(f(
        "VMSIZE-BURSTABLE", "medium", "reliability",
        `${size.raw} is burstable and runs on CPU credits`,
        size.raw,
        "A B series machine accrues credits while idle and spends them above its baseline, which is a fraction of the vCPU count. Under sustained load the credits run out and the machine is throttled to that baseline, which for a B2s is 40% of two vCPUs. The symptom is a workload that is fine for an hour and then slow forever, with no change to anything.",
        "Watch the CPU Credits Remaining metric. For anything with a steady load, a D series of the same size costs more and does not fall over.",
      ));
    }

    if (size.family.startsWith("L")) {
      findings.push(f(
        "VMSIZE-EPHEMERAL-NVME", "medium", "reliability",
        `${size.raw} has large local NVMe, and it is ephemeral`,
        size.raw,
        "The L series is built around local NVMe, which is fast and is not durable: it does not survive a deallocate, a host maintenance event or a resize, and there is no snapshot of it. That is the trade, and it is the right one for a cache or a replicated datastore and the wrong one for a primary copy.",
        "Keep the authoritative copy on managed disks or in a replicated system, and treat the local NVMe as a cache that can be rebuilt.",
      ));
    }

    if (size.promo) {
      findings.push(f(
        "VMSIZE-PROMO", "medium", "cost",
        `${size.raw} is a promotional size`,
        size.raw,
        "Promo sizes are discounted older generations offered for a limited period, and they are withdrawn. When that happens the size stops being available for new deployments and the discount ends for existing ones, so a fleet standardised on a Promo size has a migration nobody scheduled.",
        "Use the non-promo equivalent for anything long lived, and treat the discount as temporary rather than as a rate.",
      ));
    }

    const featureLabels = size.features
      .map((letter) => SIZE_FEATURES.find((x) => x.letter === letter)?.label ?? `unknown feature "${letter}"`)
      .join(", ");
    rows.push(`  ${size.raw.padEnd(24)} ${family?.label ?? "unknown family"}, ${size.constrainedVcpus ?? size.vcpus} vCPU${(size.constrainedVcpus ?? size.vcpus) === 1 ? "" : "s"}${featureLabels === "" ? "" : `, ${featureLabels}`}`);

    for (const letter of size.features) {
      if (SIZE_FEATURES.some((x) => x.letter === letter)) continue;
      findings.push(f(
        "VMSIZE-UNKNOWN-FEATURE", "low", "validity",
        `"${letter}" is not a feature letter this recognises`,
        size.raw,
        "Azure adds letters as it adds capabilities, so a newer size can carry one this page has not seen. It is also how a typo looks.",
        "Check the size against az vm list-skus, which prints the real capabilities rather than the name's.",
      ));
    }
  }

  if (decoded === 0) {
    return {
      verdict: { ok: false, title: "Nothing recognised", detail: "Expected size names such as Standard_D4ads_v5 or Standard_E32-8s_v5, one per line." },
      findings,
    };
  }

  const detail = decoded === 1 && single !== undefined
    ? [
      "",
      `  Tier      ${single.tier}`,
      `  Family    ${single.family}  ${SIZE_FAMILIES.find((x) => single!.family.startsWith(x.letter))?.note ?? ""}`,
      `  vCPUs     ${single.constrainedVcpus ?? single.vcpus}${single.constrainedVcpus !== undefined ? ` usable of ${single.vcpus} billed` : ""}`,
      ...single.features.map((letter) => {
        const feature = SIZE_FEATURES.find((x) => x.letter === letter);
        return `  ${letter}         ${feature === undefined ? "unrecognised" : `${feature.label}. ${feature.note}`}`;
      }),
      `  Version   ${single.version ?? "(none, which is the first generation)"}`,
    ]
    : [];

  const criticals = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} thing${criticals === 1 ? "" : "s"} about ${decoded === 1 ? "this size" : "these sizes"} worth knowing before deploying`
        : `${decoded} size${decoded === 1 ? "" : "s"} decoded`,
      detail: "The name is read, not the SKU. Whether a size is available in your region, in your subscription's quota, or with the accelerator you expect, are questions for az vm list-skus.",
    },
    findings,
    formatted: [...rows, ...detail].join("\n"),
    formattedLabel: "Sizes",
  };
}

// =============================================================================
// 2. Cosmos DB throughput
// =============================================================================

/** RU/s a single physical partition can serve, and the storage it holds. */
export const RU_PER_PHYSICAL_PARTITION = 10_000;
export const GB_PER_PHYSICAL_PARTITION = 50;
/** Hard ceiling on one logical partition key's data. Exceeding it fails writes. */
export const GB_PER_LOGICAL_PARTITION = 20;
/** Autoscale bills the same ceiling at this multiple of the manual rate. */
export const AUTOSCALE_RATE_MULTIPLIER = 1.5;
/** Autoscale never drops below this fraction of its maximum. */
export const AUTOSCALE_FLOOR_FRACTION = 0.1;
export const MIN_MANUAL_RU = 400;
export const MIN_AUTOSCALE_MAX_RU = 1000;

export interface CosmosSpec {
  mode: string;
  ru: number;
  storageGb: number;
  largestLogicalPartitionGb: number;
  averageUtilisation: number;
  regions: number;
  multiRegionWrites: boolean;
  ratePer100RuHour?: number;
}

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = p.get(key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw.replace(/[_,\s]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};

const optional = (p: Map<string, string>, key: string): number | undefined => {
  const raw = p.get(key);
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw.replace(/[_,\s$]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

export const readCosmosSpec = (input: string): CosmosSpec => {
  const p = parseParams(input);
  const mode = (p.get("mode") ?? "manual").trim();
  return {
    mode: mode === "autoscale" ? "autoscale" : "manual",
    ru: Math.max(1, num(p, "ru", 400)),
    storageGb: Math.max(0, num(p, "storage-gb", 100)),
    largestLogicalPartitionGb: Math.max(0, num(p, "largest-logical-partition-gb", 1)),
    averageUtilisation: Math.min(100, Math.max(0, num(p, "average-utilisation", 40))),
    regions: Math.max(1, Math.round(num(p, "regions", 1))),
    multiRegionWrites: /^(yes|true|1|on)$/i.test((p.get("multi-region-writes") ?? "").trim()),
    ratePer100RuHour: optional(p, "rate-per-100-ru-hour"),
  };
};

export interface CosmosSizing {
  /** Partitions the service creates, whichever of RU/s and storage needs more. */
  physicalPartitions: number;
  partitionsForRu: number;
  partitionsForStorage: number;
  /** RU/s one partition gets, which is the total divided evenly. */
  ruPerPartition: number;
  /** Billable RU/s per hour, after the autoscale floor and multiplier. */
  billableRuHours: number;
  /** The same workload on the other mode, for comparison. */
  otherModeBillableRuHours: number;
}

export const sizeCosmos = (s: CosmosSpec): CosmosSizing => {
  const partitionsForRu = Math.ceil(s.ru / RU_PER_PHYSICAL_PARTITION);
  const partitionsForStorage = Math.ceil(s.storageGb / GB_PER_PHYSICAL_PARTITION);
  const physicalPartitions = Math.max(1, partitionsForRu, partitionsForStorage);

  // Write regions multiply the provisioned throughput. A read region costs the
  // same RU/s again; a write region costs it again on top, which is why
  // multi-region writes is the setting that doubles a bill quietly.
  const regionMultiplier = s.multiRegionWrites ? s.regions * 2 : s.regions;

  const manualHours = s.ru * regionMultiplier;
  // Autoscale scales between 10% and 100% of the maximum with usage, and is
  // billed at 1.5x the manual rate for whatever it lands on.
  const autoscaleFloor = s.ru * AUTOSCALE_FLOOR_FRACTION;
  const autoscaleUsed = Math.max(autoscaleFloor, s.ru * (s.averageUtilisation / 100));
  const autoscaleHours = autoscaleUsed * AUTOSCALE_RATE_MULTIPLIER * regionMultiplier;

  return {
    physicalPartitions,
    partitionsForRu,
    partitionsForStorage,
    ruPerPartition: s.ru / physicalPartitions,
    billableRuHours: s.mode === "autoscale" ? autoscaleHours : manualHours,
    otherModeBillableRuHours: s.mode === "autoscale" ? manualHours : autoscaleHours,
  };
};

const usd = (n: number): string =>
  n === 0 ? "$0.00"
    : n < 1 ? `$${n.toFixed(4)}`
      : n < 1000 ? `$${n.toFixed(2)}`
        : `$${Math.round(n).toLocaleString("en-US")}`;

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

export function planCosmosThroughput(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to plan", detail: "Give the provisioned RU/s, the storage, and how large the biggest logical partition is." },
      findings: [],
    };
  }

  const s = readCosmosSpec(input);
  const z = sizeCosmos(s);
  const findings: Finding[] = [];

  // --- THE finding: throughput is divided evenly -----------------------------------
  if (z.physicalPartitions > 1) {
    findings.push(f(
      "COSMOS-PARTITION-SPLIT", "high", "reliability",
      `${int(s.ru)} RU/s across ${z.physicalPartitions} physical partitions is ${int(z.ruPerPartition)} RU/s each`,
      "throughput",
      `The service splits a container above ${int(RU_PER_PHYSICAL_PARTITION)} RU/s or ${GB_PER_PHYSICAL_PARTITION} GB, and divides the provisioned throughput EVENLY across the partitions regardless of where the traffic goes. Here that is ${z.partitionsForRu} partitions for the throughput and ${z.partitionsForStorage} for the storage, so the larger of the two decides. A partition key that carries more than its share then returns 429s at ${int(z.ruPerPartition)} RU/s while the account shows ${int(s.ru)} provisioned and mostly idle.`,
      "Check the Normalized RU Consumption metric split by PartitionKeyRangeId rather than the account total, which averages the hot partition away. If one range is at 100% while the others are not, the partition key is the problem and more RU/s will not fix it.",
      `${z.partitionsForRu} for RU/s, ${z.partitionsForStorage} for storage`,
    ));
  }

  if (s.largestLogicalPartitionGb >= GB_PER_LOGICAL_PARTITION) {
    findings.push(f(
      "COSMOS-LOGICAL-PARTITION-FULL", "critical", "reliability",
      `The largest logical partition is ${s.largestLogicalPartitionGb} GB and the hard limit is ${GB_PER_LOGICAL_PARTITION}`,
      "partition key",
      "This is a hard ceiling on one partition key's data and there is no way to raise it. Writes to that key fail permanently once it is reached, and the only fix is a new partition key, which means a new container and a migration. There is no repartitioning in place.",
      "Choose a key with enough cardinality that no single value can approach 20 GB. Adding a synthetic suffix to the key, a date or a bucket number, is the usual way out and it has to happen before the limit rather than after.",
    ));
  } else if (s.largestLogicalPartitionGb > GB_PER_LOGICAL_PARTITION * 0.5) {
    findings.push(f(
      "COSMOS-LOGICAL-PARTITION-GROWING", "high", "reliability",
      `The largest logical partition is ${s.largestLogicalPartitionGb} GB, ${((s.largestLogicalPartitionGb / GB_PER_LOGICAL_PARTITION) * 100).toFixed(0)}% of the ${GB_PER_LOGICAL_PARTITION} GB limit`,
      "partition key",
      "Nothing fails yet, and the limit is hard when it arrives: writes to that key stop, and the fix is a new container with a different key. A partition that is over half full is on a schedule.",
      "Work out the growth rate and the date. Changing the partition key is a migration, so it needs planning while there is still room.",
    ));
  }

  // --- the mode ---------------------------------------------------------------------
  const breakEven = (AUTOSCALE_RATE_MULTIPLIER - 1) / AUTOSCALE_RATE_MULTIPLIER;
  if (s.mode === "autoscale" && s.averageUtilisation / 100 > 1 / AUTOSCALE_RATE_MULTIPLIER) {
    findings.push(f(
      "COSMOS-AUTOSCALE-NOT-WORTH-IT", "high", "cost",
      `At ${s.averageUtilisation}% average utilisation, autoscale costs more than provisioning ${int(s.ru)} RU/s manually`,
      "mode",
      `Autoscale bills at ${AUTOSCALE_RATE_MULTIPLIER} times the manual rate for whatever it scales to, so it only saves money below about ${(100 / AUTOSCALE_RATE_MULTIPLIER).toFixed(0)}% average utilisation. Above that you are paying a premium for headroom you are already using.`,
      `Provision ${int(s.ru)} RU/s manually and alert on throttling, or lower the autoscale maximum so the utilisation against it is higher.`,
      `${usd(z.billableRuHours)} against ${usd(z.otherModeBillableRuHours)} in RU hours`,
    ));
  } else if (s.mode === "manual" && s.averageUtilisation / 100 < 1 / AUTOSCALE_RATE_MULTIPLIER) {
    findings.push(f(
      "COSMOS-CONSIDER-AUTOSCALE", "info", "cost",
      `At ${s.averageUtilisation}% average utilisation, autoscale would bill less than a fixed ${int(s.ru)} RU/s`,
      "mode",
      `Manual throughput is billed at the full provisioned figure every hour whether or not it is used. Autoscale follows the load between ${(AUTOSCALE_FLOOR_FRACTION * 100).toFixed(0)}% and 100% of its maximum at ${AUTOSCALE_RATE_MULTIPLIER} times the rate, which is cheaper below roughly ${(100 / AUTOSCALE_RATE_MULTIPLIER).toFixed(0)}% average use.`,
      "Consider autoscale, and remember the floor: it never bills below a tenth of the maximum, so an idle container still costs something.",
      `${usd(z.otherModeBillableRuHours)} against ${usd(z.billableRuHours)} in RU hours`,
    ));
  }

  if (s.mode === "autoscale" && s.ru < MIN_AUTOSCALE_MAX_RU) {
    findings.push(f(
      "COSMOS-AUTOSCALE-MINIMUM", "critical", "validity",
      `An autoscale maximum of ${int(s.ru)} RU/s is below the ${int(MIN_AUTOSCALE_MAX_RU)} minimum`,
      "mode",
      "The lowest autoscale maximum is 1000 RU/s, which floors at 100. Anything smaller is rejected.",
      `Use ${int(MIN_AUTOSCALE_MAX_RU)} RU/s, or manual throughput, whose minimum is ${MIN_MANUAL_RU}.`,
    ));
  }
  if (s.mode === "manual" && s.ru < MIN_MANUAL_RU) {
    findings.push(f(
      "COSMOS-MANUAL-MINIMUM", "critical", "validity",
      `${int(s.ru)} RU/s is below the ${MIN_MANUAL_RU} minimum for a container`,
      "throughput",
      "400 RU/s is the floor per container with dedicated throughput. Shared database throughput has its own floor and divides between the containers under it.",
      `Use ${MIN_MANUAL_RU} RU/s, or move the container to shared database throughput if it is one of several small ones.`,
    ));
  }

  // --- regions ------------------------------------------------------------------------
  if (s.multiRegionWrites) {
    findings.push(f(
      "COSMOS-MULTI-REGION-WRITES", "high", "cost",
      `Multi-region writes across ${s.regions} regions multiplies the provisioned throughput by ${s.regions * 2}`,
      "regions",
      "A read region costs the provisioned RU/s again. Enabling writes in every region costs it again on top of that, so the same container at the same RU/s costs several times more. It also changes the consistency model: conflict resolution becomes something the application has to handle rather than something the database prevents.",
      "Use a single write region with read replicas unless the workload genuinely needs local writes. That is most of the availability benefit at a fraction of the cost, and no conflicts.",
    ));
  } else if (s.regions > 1) {
    findings.push(f(
      "COSMOS-READ-REGIONS", "info", "cost",
      `${s.regions} regions multiplies the provisioned throughput by ${s.regions}`,
      "regions",
      "Each additional region is charged the full provisioned RU/s, because the throughput is provisioned in each of them. Storage is charged per region too.",
      "Nothing to fix if the regions are needed. It is worth being explicit that the RU/s figure on the container is per region rather than in total.",
    ));
  }

  const rows: Array<[string, string]> = [
    ["Mode", s.mode === "autoscale" ? `autoscale, maximum ${int(s.ru)} RU/s` : `manual, ${int(s.ru)} RU/s`],
    ["Storage", `${int(s.storageGb)} GB`],
    ["Physical partitions", `${z.physicalPartitions}  (${z.partitionsForRu} for RU/s, ${z.partitionsForStorage} for storage)`],
    ["RU/s per partition", int(z.ruPerPartition)],
    ["Largest logical partition", `${s.largestLogicalPartitionGb} GB of ${GB_PER_LOGICAL_PARTITION} allowed`],
    ["Regions", `${s.regions}${s.multiRegionWrites ? ", multi-region writes" : ""}`],
    ["Billable RU hours", int(z.billableRuHours)],
    [s.mode === "autoscale" ? "The same on manual" : "The same on autoscale", int(z.otherModeBillableRuHours)],
  ];

  if (s.ratePer100RuHour !== undefined && s.ratePer100RuHour > 0) {
    const monthly = (z.billableRuHours / 100) * s.ratePer100RuHour * 730;
    const other = (z.otherModeBillableRuHours / 100) * s.ratePer100RuHour * 730;
    rows.push(
      ["Per month", usd(monthly)],
      [s.mode === "autoscale" ? "Per month on manual" : "Per month on autoscale", usd(other)],
    );
  } else {
    findings.push(f(
      "COSMOS-NO-RATE", "info", "cost",
      "No RU rate given, so the output is RU hours rather than money",
      "rate",
      "No price list is bundled here. Cosmos rates differ by region, by API and by whether reserved capacity applies, and a wrong figure would be a wrong recommendation rather than a wrong total.",
      "Enter rate-per-100-ru-hour from your own invoice to get a monthly figure.",
    ));
  }

  const width = Math.max(...rows.map(([label]) => label.length));
  const panel = rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`);

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} thing${criticals === 1 ? "" : "s"} that will stop this working`
        : z.physicalPartitions > 1
          ? `${int(z.ruPerPartition)} RU/s per partition, not ${int(s.ru)}`
          : `${int(s.ru)} RU/s on one partition`,
      detail: "Provisioned throughput is divided evenly across physical partitions, so the number a single hot partition key can use is the one that matters. This models the arithmetic; the Normalized RU Consumption metric split by partition key range is what proves it.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Throughput",
  };
}

export const COSMOS_SECTIONS: SpecSection[] = [
  {
    legend: "Throughput",
    fields: [
      {
        name: "mode", label: "Mode", type: "select", value: "manual",
        options: [
          { value: "manual", label: "Manual, a fixed RU/s" },
          { value: "autoscale", label: "Autoscale, a maximum RU/s" },
        ],
      },
      {
        name: "ru", label: "RU/s, provisioned or maximum", type: "number", min: 1, value: 20000,
        hint: "Divided evenly across physical partitions, so this is not what one partition key can use once the container has split.",
      },
      {
        name: "average-utilisation", label: "Average utilisation, percent", type: "number", min: 0, value: 40,
        hint: `Autoscale bills at ${AUTOSCALE_RATE_MULTIPLIER}x the manual rate, so it saves money below roughly ${(100 / AUTOSCALE_RATE_MULTIPLIER).toFixed(0)}% average use and costs more above it.`,
      },
    ],
  },
  {
    legend: "Data",
    fields: [
      {
        name: "storage-gb", label: "Storage, GB", type: "number", min: 0, value: 100,
        hint: `A container splits every ${GB_PER_PHYSICAL_PARTITION} GB as well as every ${RU_PER_PHYSICAL_PARTITION} RU/s, and the larger of the two decides the partition count.`,
      },
      {
        name: "largest-logical-partition-gb", label: "Largest logical partition, GB", type: "number", min: 0, step: 0.1, value: 1,
        hint: `${GB_PER_LOGICAL_PARTITION} GB is a hard ceiling per partition key value. Writes to that key fail permanently once it is reached, and the fix is a new container.`,
      },
    ],
  },
  {
    legend: "Regions and rate",
    fields: [
      { name: "regions", label: "Regions", type: "number", min: 1, value: 1 },
      {
        name: "multi-region-writes", label: "Multi-region writes", type: "checkbox", checked: false,
        hint: "Doubles the per-region charge on top of the per-region multiplication, and moves conflict resolution into the application.",
      },
      {
        name: "rate-per-100-ru-hour", label: "Rate per 100 RU/s per hour", type: "number", min: 0, step: 0.001, placeholder: "from your invoice",
        hint: "No price list is bundled. Cosmos rates differ by region, by API and by whether reserved capacity applies.",
      },
    ],
  },
];
