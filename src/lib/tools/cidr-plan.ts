// Turning a VPC CIDR into a subnet plan.
//
// The calculator answers "what is in this block". This answers the question
// that comes immediately after it and is far more annoying to do by hand:
// given a /16 and three availability zones, which exact ranges do the public,
// private and database subnets get, and does the arithmetic leave room to grow.
//
// The allocation is sequential and deterministic, tier by tier then AZ by AZ,
// because a plan you can predict is one you can extend next year without
// reshuffling what already exists.

import { maskOf, toInt, toIp } from "./cidr";
import type { Diagram, DiagramSegment, DiagramTone } from "./diagram";

export type SubnetSizing = "auto" | "fixed";

export interface SubnetPlanSpec {
  vpc: string;
  azs: number;
  publicTier: boolean;
  privateTier: boolean;
  databaseTier: boolean;
  sizing: SubnetSizing;
  /** Prefix length for every subnet when sizing is "fixed". */
  prefix: number;
  /** Region, used only to name the AZ suffixes in the output. */
  region: string;
  /** Emit a Terraform locals block alongside the table. */
  terraform: boolean;
}

export const DEFAULT_PLAN_SPEC: SubnetPlanSpec = {
  vpc: "10.42.0.0/16",
  azs: 3,
  publicTier: true,
  privateTier: true,
  databaseTier: true,
  sizing: "auto",
  prefix: 24,
  region: "eu-west-1",
  terraform: false,
};

interface Subnet {
  name: string;
  tier: string;
  az: string;
  cidr: string;
  network: number;
  prefix: number;
}

export interface SubnetPlan {
  /** Empty when the plan could not be built; `error` says why. */
  subnets: Subnet[];
  error?: string;
  vpcNetwork: number;
  vpcPrefix: number;
  subnetPrefix: number;
  /** Addresses in the VPC not allocated to any subnet. */
  freeAddresses: number;
  /** First unallocated address, so growth has somewhere obvious to go. */
  nextFree: number;
}

const AZ_LETTERS = "abcdef";

export const buildSubnetPlan = (input: SubnetPlanSpec): SubnetPlan => {
  const empty: SubnetPlan = {
    subnets: [],
    vpcNetwork: 0,
    vpcPrefix: 0,
    subnetPrefix: 0,
    freeAddresses: 0,
    nextFree: 0,
  };

  const [ip = "", prefixText = ""] = input.vpc.trim().split("/");
  const address = toInt(ip);
  if (address === null || !/^\d{1,2}$/.test(prefixText)) {
    return { ...empty, error: "The VPC CIDR is not a valid IPv4 block, for example 10.42.0.0/16." };
  }

  const vpcPrefix = Number(prefixText);
  if (vpcPrefix < 8 || vpcPrefix > 28) {
    return { ...empty, error: "A VPC prefix has to be between /16 and /28 on every major cloud." };
  }

  const vpcNetwork = (address & maskOf(vpcPrefix)) >>> 0;

  const tiers = [
    input.publicTier && "public",
    input.privateTier && "private",
    input.databaseTier && "database",
  ].filter((t): t is string => typeof t === "string");

  if (tiers.length === 0) {
    return { ...empty, error: "Pick at least one subnet tier." };
  }

  const azs = Math.min(Math.max(Math.floor(input.azs) || 2, 1), 6);
  const total = tiers.length * azs;

  // Auto sizing splits the VPC into the next power of two at or above the
  // subnet count, which is what leaves the allocation aligned and extendable.
  const bitsNeeded = Math.ceil(Math.log2(total));
  const subnetPrefix =
    input.sizing === "auto"
      ? vpcPrefix + bitsNeeded
      : Math.min(Math.max(Math.floor(input.prefix) || 24, 16), 28);

  if (subnetPrefix > 28) {
    return {
      ...empty,
      error: `${total} subnets in a /${vpcPrefix} would need /${subnetPrefix} each, and AWS does not allow a subnet smaller than /28. Use a larger VPC or fewer subnets.`,
    };
  }
  if (subnetPrefix <= vpcPrefix) {
    return {
      ...empty,
      error: `A /${subnetPrefix} subnet is the same size as or larger than the /${vpcPrefix} VPC it sits in.`,
    };
  }

  const size = 2 ** (32 - subnetPrefix);
  const capacity = 2 ** (32 - vpcPrefix) / size;

  if (total > capacity) {
    return {
      ...empty,
      error: `A /${vpcPrefix} holds ${capacity} subnets of /${subnetPrefix}, and this plan needs ${total}. Use a larger VPC, a smaller subnet size, or fewer availability zones.`,
    };
  }

  const region = input.region.trim() || "eu-west-1";
  const subnets: Subnet[] = [];
  let cursor = vpcNetwork;

  // Tier-major order: all the public subnets, then all the private ones. This
  // keeps each tier in one contiguous run, so a tier can be widened later
  // without stepping on another.
  for (const tier of tiers) {
    for (let az = 0; az < azs; az++) {
      const zone = `${region}${AZ_LETTERS[az] ?? String(az + 1)}`;
      subnets.push({
        name: `${tier}-${zone}`,
        tier,
        az: zone,
        cidr: `${toIp(cursor)}/${subnetPrefix}`,
        network: cursor,
        prefix: subnetPrefix,
      });
      cursor += size;
    }
  }

  const vpcSize = 2 ** (32 - vpcPrefix);
  return {
    subnets,
    vpcNetwork,
    vpcPrefix,
    subnetPrefix,
    freeAddresses: vpcSize - total * size,
    nextFree: cursor,
  };
};

// --- rendering -------------------------------------------------------------

const terraformBlock = (plan: SubnetPlan, spec: SubnetPlanSpec): string => {
  const byTier = new Map<string, Subnet[]>();
  for (const subnet of plan.subnets) {
    byTier.set(subnet.tier, [...(byTier.get(subnet.tier) ?? []), subnet]);
  }

  const lines: string[] = [
    "",
    "# Terraform, in the shape terraform-aws-modules/vpc expects",
    "locals {",
    `  vpc_cidr = "${toIp(plan.vpcNetwork)}/${plan.vpcPrefix}"`,
    `  azs      = [${plan.subnets
      .map((s) => s.az)
      .filter((az, i, all) => all.indexOf(az) === i)
      .map((az) => `"${az}"`)
      .join(", ")}]`,
  ];

  for (const [tier, subnets] of byTier) {
    lines.push(
      `  ${tier}_subnets = [${subnets.map((s) => `"${s.cidr}"`).join(", ")}]`,
    );
  }

  lines.push("}");
  return lines.join("\n");
};

export const generateSubnetPlan = (spec: SubnetPlanSpec): string => {
  const plan = buildSubnetPlan(spec);

  if (plan.error) return `# ${plan.error}\n`;

  const usable = 2 ** (32 - plan.subnetPrefix) - 5;
  const width = Math.max(...plan.subnets.map((s) => s.name.length), 4);

  const lines: string[] = [
    `# VPC ${toIp(plan.vpcNetwork)}/${plan.vpcPrefix}`,
    `# ${plan.subnets.length} subnets of /${plan.subnetPrefix}, ${usable.toLocaleString("en-US")} usable addresses each in AWS`,
    "",
  ];

  let lastTier = "";
  for (const subnet of plan.subnets) {
    if (subnet.tier !== lastTier) {
      if (lastTier !== "") lines.push("");
      lastTier = subnet.tier;
    }
    lines.push(`${subnet.name.padEnd(width)}  ${subnet.cidr}`);
  }

  if (plan.freeAddresses > 0) {
    lines.push(
      "",
      `# ${plan.freeAddresses.toLocaleString("en-US")} addresses unallocated, starting at ${toIp(plan.nextFree)}`,
      "# Room to add a tier or another availability zone without renumbering.",
    );
  }

  if (spec.terraform) lines.push(terraformBlock(plan, spec));

  return `${lines.join("\n")}\n`;
};

const TIER_TONE: Record<string, DiagramTone> = {
  public: "brand",
  private: "sky",
  database: "violet",
};

/**
 * The plan drawn to scale across the VPC's address space.
 *
 * This is the thing the table cannot show: that each tier is one contiguous
 * run, that the availability zones divide it evenly, and how much of the block
 * is still free. Sizes are real address counts, so nothing here is stylised.
 */
export const subnetPlanDiagram = (spec: SubnetPlanSpec): Diagram | null => {
  const plan = buildSubnetPlan(spec);
  if (plan.error || plan.subnets.length === 0) return null;

  const vpcSize = 2 ** (32 - plan.vpcPrefix);
  const subnetSize = 2 ** (32 - plan.subnetPrefix);

  // One block per tier rather than per subnet: the AZ split is drawn inside it
  // as hairlines, which keeps the labels readable at nine subnets.
  const runs: Array<{ tier: string; count: number }> = [];
  for (const subnet of plan.subnets) {
    const last = runs[runs.length - 1];
    if (last && last.tier === subnet.tier) last.count++;
    else runs.push({ tier: subnet.tier, count: 1 });
  }

  const segments: DiagramSegment[] = runs.map((run) => ({
    label: `${run.tier} ×${run.count}`,
    size: run.count * subnetSize,
    tone: TIER_TONE[run.tier] ?? "emerald",
    divisions: run.count,
    title: `${run.count} × /${plan.subnetPrefix} for the ${run.tier} tier`,
  }));

  const usedShare = ((vpcSize - plan.freeAddresses) / vpcSize) * 100;

  if (plan.freeAddresses > 0) {
    segments.push({
      label: `${Math.round(100 - usedShare)}% free`,
      size: plan.freeAddresses,
      tone: "free",
      title: `${plan.freeAddresses.toLocaleString("en-US")} addresses unallocated, starting at ${toIp(plan.nextFree)}`,
    });
  }

  const caption =
    plan.freeAddresses === 0
      ? `${plan.subnets.length} subnets of /${plan.subnetPrefix}, drawn to scale. The whole VPC is allocated, so a fourth zone or another tier would mean renumbering.`
      : `${plan.subnets.length} subnets of /${plan.subnetPrefix}, drawn to scale across the /${plan.vpcPrefix}. Hairlines are availability zone boundaries; the grey tail is where growth goes.`;

  const diagram: Diagram = {
    start: toIp(plan.vpcNetwork),
    end: toIp(plan.vpcNetwork + vpcSize - 1),
    segments,
    caption,
  };

  // When the subnets are tiny relative to the VPC the real bar is a sliver.
  // That is worth seeing rather than hiding, so the honest bar stays and a
  // magnified one is added underneath it.
  if (usedShare < 25) {
    diagram.zoom = {
      label: `Allocated region magnified — ${toIp(plan.vpcNetwork)} to ${toIp(plan.nextFree - 1)}, which is ${usedShare < 1 ? "under 1" : Math.round(usedShare)}% of the VPC above`,
      segments: segments.filter((segment) => segment.tone !== "free"),
    };
  }

  return diagram;
};

/** Just the CIDRs, one per line, for feeding to the analyzer. */
export const planCidrList = (spec: SubnetPlanSpec): string => {
  const plan = buildSubnetPlan(spec);
  if (plan.error) return "";
  return [
    `${toIp(plan.vpcNetwork)}/${plan.vpcPrefix}`,
    ...plan.subnets.map((s) => s.cidr),
  ].join("\n");
};

export const subnetPlanNotes = (spec: SubnetPlanSpec): string[] => {
  const plan = buildSubnetPlan(spec);
  const notes: string[] = [];

  if (plan.error) {
    notes.push(plan.error);
    return notes;
  }

  const usable = 2 ** (32 - plan.subnetPrefix) - 5;
  notes.push(
    `Each /${plan.subnetPrefix} gives ${usable.toLocaleString("en-US")} usable addresses in AWS, not ${(2 ** (32 - plan.subnetPrefix) - 2).toLocaleString("en-US")}: AWS reserves the first four and the last in every subnet.`,
  );

  if (plan.freeAddresses === 0) {
    notes.push(
      "This plan uses the entire VPC with nothing left over. Adding a fourth availability zone or another tier later would mean renumbering, which on a running VPC means rebuilding it. Consider a smaller subnet size so there is room.",
    );
  } else {
    const share = Math.round((plan.freeAddresses / 2 ** (32 - plan.vpcPrefix)) * 100);
    notes.push(
      `${share}% of the VPC is left unallocated, starting at ${toIp(plan.nextFree)}. That is deliberate headroom: it is where a fourth AZ or a new tier goes without touching anything that exists.`,
    );
  }

  if (spec.publicTier && spec.privateTier) {
    notes.push(
      "Public subnets need a route to an internet gateway and are where load balancers and NAT gateways live, not workloads. Private subnets route outbound through the NAT gateway. One NAT gateway per AZ is the resilient choice and also the expensive one, at roughly the cost of a small instance each plus per-GB processing.",
    );
  }

  if (spec.databaseTier) {
    notes.push(
      "The database tier gets no route to the internet at all, and an aws_db_subnet_group needs at least two of these in different availability zones before RDS will accept it.",
    );
  }

  if (plan.subnets.length > 0 && plan.subnetPrefix >= 27) {
    notes.push(
      `A /${plan.subnetPrefix} is small. EKS in particular assigns pod IPs from the subnet, so a node with a handful of pods can exhaust one on its own.`,
    );
  }

  return notes;
};
