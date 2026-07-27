// Node capacity, and how many pods actually fit on a node.
//
// Two questions that are asked together and answered separately, so they get
// two pages off one library. Both are arithmetic, and both are arithmetic
// people get wrong in the same direction: they assume the number on the
// instance type page is the number the scheduler has.
//
//   1. **Capacity is not allocatable.** A node advertising 16Gi hands the
//      scheduler noticeably less, because the kubelet reserves memory for
//      itself and the OS and then holds back the eviction threshold on top.
//      There is no single percentage to quote, and this comment used to quote
//      one. On EKS the reservation is flat, 255MiB plus 11MiB per pod slot,
//      which is 1465Mi at the default 110 max-pods whatever the node size, so
//      as a share of the node it shrinks: about 36% of a 4Gi node, 18% of 8Gi
//      and 9% of 16Gi, all from the arithmetic below. GKE and AKS use a
//      regressive schedule instead and land near 25% at 4Gi and 16% at 16Gi.
//      Showing the working is the point of the page; the gap is invisible
//      until you compare the instance type against `kubectl describe node`.
//   2. **--max-pods is not the only pod ceiling.** On EKS with the VPC CNI
//      and on AKS with Azure CNI, every pod IP is a real address out of a real
//      subnet, and that limit is usually the lower one. Hitting it does not
//      look like a scheduling failure, which is what makes it expensive.
//
// Nothing here reads a cluster. Every number below comes out of the form, so
// the output is a worked calculation and is presented as one. The provider
// reservation formulas are published, they have changed more than once, and
// the authority on any specific node is that node.

import type { Diagram, DiagramSegment } from "./diagram";
import { parseQuantity } from "./k8s-quantity";
import { readBool, readNumber, readText, type SpecSection } from "./spec-form";

// --- quantities ------------------------------------------------------------

const MI = 1024 ** 2;
const GI = 1024 ** 3;

/**
 * A parsed quantity as a double.
 *
 * `k8s-quantity.ts` carries values as a sign, a bigint and a decimal scale
 * because `1Ei` is past the range a double holds integers in. Nothing on these
 * two pages needs that: a node is tens of gibibytes, which is five orders of
 * magnitude short of where a double stops being exact, and every result here
 * is a ratio that gets rounded for display anyway.
 *
 * What `parseQuantity` is used for is the half that is not arithmetic. It
 * decides whether `16GB` and `500m` are what the person meant, and it says so
 * in the same words the API server would, which is worth far more on a page
 * about memory than a hand-rolled regex would be.
 *
 * The parameter is structurally typed because the exact decimal type is
 * internal to that module and deliberately not exported.
 */
const quantityValue = (value: { neg: boolean; digits: bigint; scale: number }): number => {
  const digits = Number(value.digits);
  const scaled = value.scale === 0 ? digits : digits / 10 ** value.scale;
  return value.neg ? -scaled : scaled;
};

type Amount = { ok: true; value: number } | { ok: false; reason: string };

/** Empty means zero, for the fields where leaving it blank is the normal case. */
const readAmount = (raw: string, allowEmpty = false): Amount => {
  if (allowEmpty && raw.trim() === "") return { ok: true, value: 0 };
  const parsed = parseQuantity(raw);
  if (!parsed.ok) return { ok: false, reason: parsed.error.reason };
  return { ok: true, value: quantityValue(parsed.quantity.value) };
};

const BYTE_UNITS: Array<[string, number]> = [
  ["Gi", GI],
  ["Mi", MI],
  ["Ki", 1024],
  ["", 1],
];

/**
 * Bytes in the largest binary unit the value is a whole number of.
 *
 * Preferring an exact unit over the biggest one keeps the canonical figures
 * recognisable: an EKS reservation reads `1465Mi`, which is the number in the
 * bootstrap script, rather than `~1.43Gi`, which is the same quantity and
 * matches nothing anyone has seen. When no unit divides cleanly the value is
 * rounded and marked with a leading `~`, following the quantity converter: a
 * shortened number must never be mistaken for an exact one, and the whole
 * point of this page is the size of a gap.
 *
 * The last unit is bytes, which is what makes `memory: 500m` land as `0.5`
 * rather than as a tidy-looking zero.
 */
const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes === 0) return "0";

  for (const [unit, size] of BYTE_UNITS) {
    if (Number.isInteger(bytes / size)) return `${bytes / size}${unit}`;
  }

  const abs = Math.abs(bytes);
  const [unit, size] = BYTE_UNITS.find(([, s]) => abs >= s) ?? ["", 1];
  const scaled = bytes / size;
  const rounded = Math.round(scaled * 100) / 100;
  return `${rounded === scaled ? "" : "~"}${rounded}${unit}`;
};

/**
 * CPU in millicores, everywhere, because that is the unit the scheduler works
 * in and the unit that removes the "is 0.1 a tenth of a core" question.
 */
const formatCores = (cores: number): string => {
  const milli = cores * 1000;
  const rounded = Math.round(milli);
  return `${Math.abs(milli - rounded) < 1e-9 ? "" : "~"}${rounded}m`;
};

const percent = (part: number, whole: number): number =>
  whole <= 0 ? 0 : Math.round((part / whole) * 100);

/** A subtraction row. Zero is written as zero, not as minus zero. */
const minus = (value: number, format: (n: number) => string): string =>
  value === 0 ? format(0) : `-${format(value)}`;

// --- reservation formulas --------------------------------------------------

/**
 * CPU held back by the kubelet, on the regressive schedule the three managed
 * providers publish: 6% of the first core, 1% of the second, 0.5% of the third
 * and fourth, 0.25% of everything above four.
 *
 * On a 4 vCPU node that is 80m, which is the figure an EKS node reports. It is
 * small enough that CPU is almost never what the reservation costs you, and
 * that is itself worth showing rather than asserting.
 */
const reservedCpu = (cores: number): number => {
  const tiers: Array<[number, number]> = [
    [1, 0.06],
    [1, 0.01],
    [2, 0.005],
    [Number.POSITIVE_INFINITY, 0.0025],
  ];
  let left = Math.max(0, cores);
  let out = 0;
  for (const [width, rate] of tiers) {
    const take = Math.min(left, width);
    if (take <= 0) break;
    out += take * rate;
    left -= take;
  }
  return out;
};

/**
 * The regressive memory schedule GKE publishes, and the one AKS moved to:
 * 25% of the first 4Gi, 20% of the next 4Gi, 10% of the next 8Gi, 6% of the
 * next 112Gi, 2% of everything above 128Gi.
 *
 * The tiers are applied in binary units here. The published tables are written
 * in "GB" while a kubelet reports capacity in KiB, so a boundary value can
 * land a couple of percent either side of what this prints. That is a reason
 * to check a real node, and the notes say so rather than pretending otherwise.
 */
const MEMORY_TIERS: Array<[number, number]> = [
  [4 * GI, 0.25],
  [4 * GI, 0.2],
  [8 * GI, 0.1],
  [112 * GI, 0.06],
  [Number.POSITIVE_INFINITY, 0.02],
];

const reservedMemoryRegressive = (bytes: number): number => {
  let left = Math.max(0, bytes);
  let out = 0;
  for (const [width, rate] of MEMORY_TIERS) {
    const take = Math.min(left, width);
    if (take <= 0) break;
    out += take * rate;
    left -= take;
  }
  return out;
};

/**
 * EKS's `bootstrap.sh` reserves memory per pod slot, not per gibibyte:
 * 255MiB plus 11MiB for every pod the kubelet is allowed to run.
 *
 * This is the coupling nobody expects. Lowering `--max-pods` on an EKS node
 * gives memory back to the workload, and raising it with prefix delegation
 * takes memory away, so the two pages on this site are answering one question.
 */
const reservedMemoryEks = (maxPods: number): number =>
  255 * MI + 11 * MI * Math.max(0, maxPods);

// --- node capacity ---------------------------------------------------------

export interface CapacitySpec {
  nodeCpu: string;
  nodeMemory: string;
  maxPods: number;
  reservation: string;
  kubeReservedCpu: string;
  kubeReservedMemory: string;
  systemReservedCpu: string;
  systemReservedMemory: string;
  evictionMemory: string;
  daemonSetCpu: string;
  daemonSetMemory: string;
  daemonSetPods: number;
  podCpu: string;
  podMemory: string;
  podCount: number;
}

export const CAPACITY_SECTIONS: SpecSection[] = [
  {
    legend: "The node, as the cloud advertises it",
    hint: "Capacity. This is the number on the instance type page, and it is not the number the scheduler gets to use.",
    fields: [
      {
        name: "nodeCpu",
        label: "CPU",
        value: "4",
        hint: "Cores or millicores: 4, or 4000m.",
      },
      {
        name: "nodeMemory",
        label: "Memory",
        value: "16Gi",
        hint: "A Kubernetes quantity. 16GB is not one, and this field rejects it for the same reason the API server does.",
      },
      {
        name: "maxPods",
        label: "kubelet --max-pods",
        type: "number",
        min: 1,
        value: 110,
        hint: "110 is the kubelet default. On EKS this also moves the memory reservation, because the formula there is per pod slot.",
      },
    ],
  },
  {
    legend: "Held back before any pod is scheduled",
    hint: "Allocatable = capacity - kube-reserved - system-reserved - eviction threshold. The provider formulas below are published ones, they have changed with the node image more than once, and the authority for any given node is kubectl describe node.",
    fields: [
      {
        name: "reservation",
        label: "Reservation formula",
        type: "select",
        value: "eks",
        options: [
          { value: "eks", label: "EKS: 255MiB + 11MiB per pod slot" },
          { value: "gke", label: "GKE: 25/20/10/6/2% regressive tiers" },
          { value: "aks", label: "AKS: regressive tiers, verify against the node" },
          { value: "manual", label: "Enter the figures from kubectl describe node" },
          { value: "none", label: "None, show raw capacity" },
        ],
        hint: "Every provider computes this differently, and a self-managed kubelet reserves nothing at all unless you set the flags.",
      },
      {
        name: "kubeReservedCpu",
        label: "kube-reserved CPU",
        value: "80m",
        hint: "Used only with the manual option.",
      },
      { name: "kubeReservedMemory", label: "kube-reserved memory", value: "1Gi" },
      {
        name: "systemReservedCpu",
        label: "system-reserved CPU",
        value: "",
        hint: "Leave blank if the node does not set it. EKS does not by default.",
      },
      { name: "systemReservedMemory", label: "system-reserved memory", value: "" },
      {
        name: "evictionMemory",
        label: "Hard eviction threshold",
        value: "100Mi",
        wide: true,
        hint: "The default is memory.available<100Mi. It comes off allocatable, so it is capacity you are paying for that can never hold a pod.",
      },
    ],
  },
  {
    legend: "What is already on every node",
    hint: "DaemonSets land on every node before your workload gets any of it. They are the line people leave out when sizing, and on a small node they are a fifth of it.",
    fields: [
      {
        name: "daemonSetCpu",
        label: "DaemonSet CPU requests, total",
        value: "300m",
        hint: "CNI agent, kube-proxy, log shipper, node exporter, CSI node plugin. Sum their requests, not their usage.",
      },
      { name: "daemonSetMemory", label: "DaemonSet memory requests, total", value: "500Mi" },
      {
        name: "daemonSetPods",
        label: "DaemonSet pods per node",
        type: "number",
        min: 0,
        value: 6,
        hint: "They take pod slots out of --max-pods as well as CPU and memory.",
      },
    ],
  },
  {
    legend: "The pod you want to pack onto it",
    hint: "Requests, not usage. The scheduler places by request and never looks at what the container actually consumes.",
    fields: [
      { name: "podCpu", label: "CPU request per pod", value: "500m" },
      { name: "podMemory", label: "Memory request per pod", value: "1Gi" },
      {
        name: "podCount",
        label: "Pods to place",
        type: "number",
        min: 1,
        value: 20,
        hint: "Used to work out how many nodes this size you need, and how much of the last one is wasted.",
      },
    ],
  },
];

export const readCapacitySpec = (data: FormData): CapacitySpec => ({
  nodeCpu: readText(data, "nodeCpu", "4"),
  nodeMemory: readText(data, "nodeMemory", "16Gi"),
  maxPods: readNumber(data, "maxPods", 110),
  reservation: readText(data, "reservation", "eks"),
  kubeReservedCpu: readText(data, "kubeReservedCpu"),
  kubeReservedMemory: readText(data, "kubeReservedMemory"),
  systemReservedCpu: readText(data, "systemReservedCpu"),
  systemReservedMemory: readText(data, "systemReservedMemory"),
  evictionMemory: readText(data, "evictionMemory", "0"),
  daemonSetCpu: readText(data, "daemonSetCpu"),
  daemonSetMemory: readText(data, "daemonSetMemory"),
  daemonSetPods: readNumber(data, "daemonSetPods", 0),
  podCpu: readText(data, "podCpu", "0"),
  podMemory: readText(data, "podMemory", "0"),
  podCount: readNumber(data, "podCount", 1),
});

interface Capacity {
  /** One entry per field that could not be read. Everything else is skipped. */
  errors: string[];
  cpuCapacity: number;
  memCapacity: number;
  cpuReserved: number;
  memReserved: number;
  reservationLabel: string;
  evictionMemory: number;
  cpuAllocatable: number;
  memAllocatable: number;
  dsCpu: number;
  dsMem: number;
  dsPods: number;
  cpuFree: number;
  memFree: number;
  podCpu: number;
  podMem: number;
  byCpu: number;
  byMem: number;
  bySlots: number;
  podsPerNode: number;
  boundBy: string;
  strandedCpu: number;
  strandedMem: number;
  nodesNeeded: number | null;
  lastNodePods: number;
}

const RESERVATION_LABEL: Record<string, string> = {
  eks: "EKS: 255MiB + 11MiB per pod slot",
  gke: "GKE regressive tiers",
  aks: "AKS regressive tiers",
  manual: "as entered",
  none: "none",
};

const computeCapacity = (spec: CapacitySpec): Capacity => {
  const errors: string[] = [];

  const read = (label: string, raw: string, allowEmpty = false): number => {
    const amount = readAmount(raw, allowEmpty);
    if (!amount.ok) {
      errors.push(`${label}: ${amount.reason}`);
      return 0;
    }
    if (amount.value < 0) {
      errors.push(`${label}: a negative quantity is not a size.`);
      return 0;
    }
    return amount.value;
  };

  const cpuCapacity = read("CPU", spec.nodeCpu);
  const memCapacity = read("Memory", spec.nodeMemory);
  const maxPods = Math.max(0, Math.floor(spec.maxPods));

  let cpuReserved = 0;
  let memReserved = 0;

  if (spec.reservation === "eks") {
    cpuReserved = reservedCpu(cpuCapacity);
    memReserved = reservedMemoryEks(maxPods);
  } else if (spec.reservation === "gke" || spec.reservation === "aks") {
    cpuReserved = reservedCpu(cpuCapacity);
    memReserved = reservedMemoryRegressive(memCapacity);
  } else if (spec.reservation === "manual") {
    cpuReserved =
      read("kube-reserved CPU", spec.kubeReservedCpu, true) +
      read("system-reserved CPU", spec.systemReservedCpu, true);
    memReserved =
      read("kube-reserved memory", spec.kubeReservedMemory, true) +
      read("system-reserved memory", spec.systemReservedMemory, true);
  }

  const evictionMemory = read("Eviction threshold", spec.evictionMemory, true);

  // Clamped, because a reservation larger than the node is a typo rather than
  // a negative node. Allocatable is never below zero and neither is anything
  // downstream of it, including the diagram.
  const cpuAllocatable = Math.max(0, cpuCapacity - cpuReserved);
  const memAllocatable = Math.max(0, memCapacity - memReserved - evictionMemory);

  const dsCpu = read("DaemonSet CPU", spec.daemonSetCpu, true);
  const dsMem = read("DaemonSet memory", spec.daemonSetMemory, true);
  const dsPods = Math.max(0, Math.floor(spec.daemonSetPods));

  const cpuFree = Math.max(0, cpuAllocatable - dsCpu);
  const memFree = Math.max(0, memAllocatable - dsMem);

  const podCpu = read("Pod CPU request", spec.podCpu, true);
  const podMem = read("Pod memory request", spec.podMemory, true);

  // A request of zero does not constrain anything, so it is treated as no
  // limit rather than as a division by zero. A BestEffort pod really is
  // limited only by the pod slot count, which is the answer that falls out.
  const byCpu = podCpu > 0 ? Math.floor(cpuFree / podCpu) : Number.POSITIVE_INFINITY;
  const byMem = podMem > 0 ? Math.floor(memFree / podMem) : Number.POSITIVE_INFINITY;
  const bySlots = Math.max(0, maxPods - dsPods);

  const podsPerNode = Math.max(0, Math.min(byCpu, byMem, bySlots));
  const boundBy =
    podsPerNode === bySlots && bySlots <= byCpu && bySlots <= byMem
      ? "pod slots"
      : byCpu <= byMem
        ? "CPU"
        : "memory";

  const podCount = Math.max(0, Math.floor(spec.podCount));
  const nodesNeeded = podsPerNode > 0 ? Math.ceil(podCount / podsPerNode) : null;
  const lastNodePods =
    nodesNeeded === null || nodesNeeded === 0
      ? 0
      : podCount - (nodesNeeded - 1) * podsPerNode;

  return {
    errors,
    cpuCapacity,
    memCapacity,
    cpuReserved,
    memReserved,
    reservationLabel: RESERVATION_LABEL[spec.reservation] ?? "none",
    evictionMemory,
    cpuAllocatable,
    memAllocatable,
    dsCpu,
    dsMem,
    dsPods,
    cpuFree,
    memFree,
    podCpu,
    podMem,
    byCpu,
    byMem,
    bySlots,
    podsPerNode,
    boundBy,
    strandedCpu: Math.max(0, cpuFree - podsPerNode * podCpu),
    strandedMem: Math.max(0, memFree - podsPerNode * podMem),
    nodesNeeded,
    lastNodePods,
  };
};

const LABEL_WIDTH = 30;
const COLUMN_WIDTH = 14;

const row = (label: string, cpu: string, mem: string, note = ""): string =>
  `  ${label.padEnd(LABEL_WIDTH)}${cpu.padEnd(COLUMN_WIDTH)}${mem.padEnd(COLUMN_WIDTH)}${note}`.trimEnd();

const RULE = `  ${"-".repeat(LABEL_WIDTH + COLUMN_WIDTH * 2)}`;

const fits = (n: number): string =>
  n === Number.POSITIVE_INFINITY ? "no limit" : `${n} pods`;

export const generateCapacityReport = (spec: CapacitySpec): string => {
  const c = computeCapacity(spec);

  if (c.errors.length > 0) {
    return [
      "# Nothing was calculated, because a value could not be read.",
      "#",
      ...c.errors.map((error) => `# ${error}`),
      "",
      "# Kubernetes quantities only: 4, 500m, 16Gi, 1500Mi.",
      "# Ki, Mi, Gi and Ti are powers of two. k, M, G and T are powers of ten.",
      "# KB, MB and GB are not suffixes at all.",
      "",
    ].join("\n");
  }

  const lines: string[] = [
    "# Node capacity, worked from the numbers in the form.",
    "# This is arithmetic, not a measurement. No cluster was contacted.",
    "",
    row("", "CPU", "Memory"),
    row("capacity", formatCores(c.cpuCapacity), formatBytes(c.memCapacity)),
  ];

  if (spec.reservation !== "none") {
    lines.push(
      row(
        "kube + system reserved",
        minus(c.cpuReserved, formatCores),
        minus(c.memReserved, formatBytes),
        c.reservationLabel,
      ),
    );
  }

  if (c.evictionMemory > 0) {
    lines.push(
      row(
        "eviction threshold",
        "-",
        minus(c.evictionMemory, formatBytes),
        `memory.available<${formatBytes(c.evictionMemory)}`,
      ),
    );
  }

  lines.push(
    RULE,
    row(
      "allocatable",
      formatCores(c.cpuAllocatable),
      formatBytes(c.memAllocatable),
      "what the scheduler can place onto",
    ),
    row(
      `DaemonSets, ${c.dsPods} pod${c.dsPods === 1 ? "" : "s"}`,
      minus(c.dsCpu, formatCores),
      minus(c.dsMem, formatBytes),
      "on every node, before your workload",
    ),
    RULE,
    row("left for your workload", formatCores(c.cpuFree), formatBytes(c.memFree)),
    "",
  );

  const lostCpu = c.cpuCapacity - c.cpuFree;
  const lostMem = c.memCapacity - c.memFree;
  lines.push(
    row(
      "gone before you start",
      `${formatCores(lostCpu)} (${percent(lostCpu, c.cpuCapacity)}%)`,
      `${formatBytes(lostMem)} (${percent(lostMem, c.memCapacity)}%)`,
    ),
    "",
    "Bin packing",
    row("one pod requests", formatCores(c.podCpu), formatBytes(c.podMem)),
    row("fits by CPU", fits(c.byCpu), ""),
    row("fits by memory", fits(c.byMem), ""),
    row(
      "fits by pod slots",
      fits(c.bySlots),
      "",
      `${spec.maxPods} max-pods less ${c.dsPods} DaemonSet pod${c.dsPods === 1 ? "" : "s"}`,
    ),
    RULE,
    row("pods per node", `${c.podsPerNode} pods`, "", `bound by ${c.boundBy}`),
    row(
      "stranded",
      formatCores(c.strandedCpu),
      formatBytes(c.strandedMem),
      "paid for, and unschedulable",
    ),
    "",
  );

  if (c.podsPerNode === 0) {
    lines.push(
      "  Not one of these pods fits on this node. It will sit Pending with a",
      "  FailedScheduling event naming Insufficient cpu or Insufficient memory,",
      "  and no amount of waiting changes that.",
      "",
    );
  } else if (c.nodesNeeded !== null) {
    lines.push(
      `  ${spec.podCount} pods of this size need ${c.nodesNeeded} node${c.nodesNeeded === 1 ? "" : "s"}, and the last one carries ${c.lastNodePods}.`,
    );
    if (c.strandedMem > 0 || c.strandedCpu > 0) {
      lines.push(
        `  Across ${c.nodesNeeded} node${c.nodesNeeded === 1 ? "" : "s"} the stranded remainder is ${formatCores(c.strandedCpu * c.nodesNeeded)} of CPU and ${formatBytes(c.strandedMem * c.nodesNeeded)} of memory.`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
};

/**
 * The node drawn to scale.
 *
 * Allocatable versus reserved versus packed is a proportion, so it is exactly
 * the case the diagram rule was written for: the visitor would otherwise have
 * to do arithmetic to see that a fifth of the node went before any pod did,
 * and that another slice is stranded because the pod size does not divide the
 * remainder. Memory is the main bar because that is where the reservation
 * hurts; CPU is drawn underneath on the same scale.
 *
 * Every segment is taken from a running remainder, which is what guarantees no
 * segment is negative and the blocks never sum past the node.
 */
export const capacityDiagram = (spec: CapacitySpec): Diagram | null => {
  const c = computeCapacity(spec);
  if (c.errors.length > 0 || c.memCapacity <= 0 || c.cpuCapacity <= 0) return null;

  const build = (
    total: number,
    reserved: number,
    eviction: number,
    daemonSets: number,
    packed: number,
    fmt: (value: number) => string,
  ): DiagramSegment[] => {
    let left = total;
    const take = (want: number): number => {
      const got = Math.max(0, Math.min(want, left));
      left -= got;
      return got;
    };

    const reservedSize = take(reserved);
    const evictionSize = take(eviction);
    const daemonSize = take(daemonSets);
    const packedSize = take(packed);
    const strandedSize = Math.max(0, left);

    return [
      {
        label: `reserved ${fmt(reservedSize)}`,
        size: reservedSize,
        tone: "violet" as const,
        title: `${fmt(reservedSize)} held back by the kubelet for itself and the OS, before any pod is scheduled`,
      },
      {
        label: `eviction ${fmt(evictionSize)}`,
        size: evictionSize,
        tone: "sky" as const,
        title: `${fmt(evictionSize)} held back as the hard eviction threshold, and subtracted from allocatable`,
      },
      {
        label: `DaemonSets ${fmt(daemonSize)}`,
        size: daemonSize,
        tone: "emerald" as const,
        title: `${fmt(daemonSize)} requested by DaemonSets, on this node and on every other one`,
      },
      {
        label: `${c.podsPerNode} pods`,
        size: packedSize,
        tone: "brand" as const,
        title: `${c.podsPerNode} pod${c.podsPerNode === 1 ? "" : "s"} of ${fmt(packed / Math.max(1, c.podsPerNode))} each`,
      },
      {
        label: `stranded ${fmt(strandedSize)}`,
        size: strandedSize,
        tone: "free" as const,
        title: `${fmt(strandedSize)} left over: schedulable, and too small for another pod of this size`,
      },
    ].filter((segment) => segment.size > 0);
  };

  const memorySegments = build(
    c.memCapacity,
    c.memReserved,
    c.evictionMemory,
    c.dsMem,
    c.podsPerNode * c.podMem,
    formatBytes,
  );

  const cpuSegments = build(
    c.cpuCapacity,
    c.cpuReserved,
    0,
    c.dsCpu,
    c.podsPerNode * c.podCpu,
    formatCores,
  );

  const usableShare = percent(c.memFree, c.memCapacity);
  const strandedShare = percent(c.strandedMem, c.memCapacity);

  return {
    start: "0",
    end: `${formatBytes(c.memCapacity)} advertised`,
    segments: memorySegments,
    zoom: { label: "CPU on the same node, drawn to the same scale", segments: cpuSegments },
    legend: [
      { label: "kube-reserved and system-reserved", tone: "violet" },
      { label: "Eviction threshold", tone: "sky" },
      { label: "DaemonSets", tone: "emerald" },
      { label: "Your pods", tone: "brand" },
      { label: "Stranded", tone: "free" },
    ],
    caption:
      c.podsPerNode === 0
        ? `Of the ${formatBytes(c.memCapacity)} this node advertises, ${usableShare}% is left for workloads, and a pod of this size does not fit in it.`
        : `Of the ${formatBytes(c.memCapacity)} this node advertises, ${usableShare}% reaches your workload and ${strandedShare}% is stranded: schedulable, paid for, and too small for another pod of this size.`,
  };
};

export const capacityNotes = (spec: CapacitySpec): string[] => {
  const c = computeCapacity(spec);
  const notes: string[] = [];

  notes.push(
    "This is arithmetic on the numbers you typed. It is not a measurement of any cluster: nothing here contacted an API server, read a kubeconfig or looked at a node. Run kubectl describe node and compare the Capacity and Allocatable blocks against the top two lines above, because that node is the only authority on itself.",
  );

  if (c.errors.length > 0) {
    notes.push(...c.errors);
    return notes;
  }

  const lostMem = c.memCapacity - c.memAllocatable;
  notes.push(
    `Capacity and allocatable are different numbers. This node advertises ${formatBytes(c.memCapacity)} and offers the scheduler ${formatBytes(c.memAllocatable)}, so ${formatBytes(lostMem)} (${percent(lostMem, c.memCapacity)}%) is gone before a single pod is placed. Allocatable is capacity less kube-reserved, less system-reserved, less the hard eviction threshold.`,
  );

  if (spec.reservation === "eks") {
    notes.push(
      `EKS reserves memory per pod slot, not per gibibyte: the bootstrap script uses 255MiB plus 11MiB for every pod in --max-pods, which is ${formatBytes(c.memReserved)} at ${spec.maxPods} pods. That means lowering --max-pods gives memory back to your workload, and turning on prefix delegation to raise it takes memory away. The formula lives in the AMI's bootstrap.sh and Karpenter reimplements it, and both have changed: check the value on a running node rather than trusting this one.`,
    );
  } else if (spec.reservation === "gke" || spec.reservation === "aks") {
    notes.push(
      `${spec.reservation === "gke" ? "GKE" : "AKS"} reserves memory on a regressive schedule: 25% of the first 4Gi, 20% of the next 4Gi, 10% of the next 8Gi, 6% of the next 112Gi, and 2% of anything above 128Gi. Small nodes therefore lose a much larger share than big ones, which is the main argument against a fleet of tiny nodes. The tiers are published in decimal-looking units while the kubelet measures in binary, so treat the last percent or two as approximate and confirm with kubectl describe node.`,
    );
  } else if (spec.reservation === "none") {
    notes.push(
      "With no reservation, allocatable equals capacity. That is what a kubelet does when nobody sets --kube-reserved, --system-reserved or --eviction-hard, and it is why a self-managed node can be scheduled to the point where sshd and the kubelet itself are competing with pods for memory.",
    );
  }

  if (c.evictionMemory > 0) {
    notes.push(
      `The hard eviction threshold is subtracted from allocatable, so ${formatBytes(c.evictionMemory)} of this node can never hold a pod. The kubelet defaults are memory.available<100Mi and nodefs.available<10%: the second one is about disk, does not appear in the memory arithmetic at all, and is what evicts pods on a node whose image cache has filled up.`,
    );
  }

  notes.push(
    `DaemonSets are subtracted on every node, not once for the cluster. ${formatCores(c.dsCpu)} and ${formatBytes(c.dsMem)} here means ${formatCores(c.dsCpu * (c.nodesNeeded ?? 1))} and ${formatBytes(c.dsMem * (c.nodesNeeded ?? 1))} across ${c.nodesNeeded ?? 1} node${(c.nodesNeeded ?? 1) === 1 ? "" : "s"}. They are also scheduled before your workload and tolerate most taints, so the capacity is gone whether or not anything else lands there. Leaving them out is the single most common reason a sizing exercise comes out one node short.`,
  );

  if (c.podsPerNode === 0) {
    notes.push(
      "A pod of this size does not fit on this node at all. It stays Pending with a FailedScheduling event, and the event names the resource: Insufficient cpu or Insufficient memory. Nothing retries into existence, so the fix is a bigger node, a smaller request, or fewer DaemonSets.",
    );
  } else if (c.boundBy === "pod slots") {
    notes.push(
      `The pod slot limit binds first here: ${c.bySlots} slots against room for ${c.byCpu === Number.POSITIVE_INFINITY ? "any number" : c.byCpu} by CPU and ${c.byMem === Number.POSITIVE_INFINITY ? "any number" : c.byMem} by memory. That is the sign of a node too large for the pods on it, and on EKS or AKS the real ceiling may be lower still, because the CNI has its own limit that the scheduler cannot see.`,
    );
  } else {
    notes.push(
      `${c.podsPerNode} pods fit, bound by ${c.boundBy}. That leaves ${formatCores(c.strandedCpu)} of CPU and ${formatBytes(c.strandedMem)} of memory stranded: schedulable, billed, and too small to hold another pod of this shape. Stranded capacity is the real cost of a badly matched instance size, and it is the number that does not appear on any invoice line.`,
    );
  }

  notes.push(
    "The scheduler packs by requests and never looks at usage. A cluster can report every node as full while the metrics show 20% CPU, and both are true at once: the requests are the reservation and the reservation is what the scheduler subtracts. kubectl describe node prints the Allocated resources block for exactly this comparison.",
  );

  notes.push(
    "None of this accounts for topology. Pod anti-affinity, topology spread constraints, taints, node affinity and PVC zone binding all reduce the number of nodes a given pod may actually land on, so the packing above is an upper bound. A cluster that fits on paper and not in practice is usually a spread constraint, not a capacity problem.",
  );

  return notes;
};

// --- max pods per node -----------------------------------------------------

interface InstanceLimits {
  enis: number;
  ips: number;
}

/**
 * A deliberately small subset of AWS's ENI table.
 *
 * The full list is one row per instance type, it is generated from the EC2 API,
 * and it changes when instance families are added, so shipping a copy of it
 * would be shipping something that goes stale silently. These five are the
 * common ones; anything else goes in through the custom option, and the notes
 * point at the file AWS actually publishes.
 */
const EKS_INSTANCES: Record<string, InstanceLimits> = {
  "t3.medium": { enis: 3, ips: 6 },
  "m5.large": { enis: 3, ips: 10 },
  "m5.xlarge": { enis: 4, ips: 15 },
  "m5.2xlarge": { enis: 4, ips: 15 },
  "c5.large": { enis: 3, ips: 10 },
};

export interface MaxPodsSpec {
  platform: string;
  instanceType: string;
  enis: number;
  ipsPerEni: number;
  prefixDelegation: boolean;
  maxPodsFlag: number;
  nodeCidrPrefix: number;
  subnetPrefix: number;
  nodes: number;
}

const PLATFORM_LABEL: Record<string, string> = {
  eks: "EKS with the AWS VPC CNI",
  gke: "GKE with a per-node pod CIDR",
  "aks-azure-cni": "AKS with Azure CNI, node subnet mode",
  "aks-kubenet": "AKS with kubenet",
  other: "kubelet --max-pods only",
};

export const MAXPODS_SECTIONS: SpecSection[] = [
  {
    legend: "Platform",
    hint: "The plugins that give every pod a real subnet address have a second ceiling, and it is usually the lower one. Overlay and route-based modes hand out pod IPs from a separate range, so there the kubelet flag is the only limit.",
    fields: [
      {
        name: "platform",
        label: "Networking",
        type: "select",
        value: "eks",
        options: [
          { value: "eks", label: "EKS with the AWS VPC CNI" },
          { value: "gke", label: "GKE with a per-node pod CIDR" },
          { value: "aks-azure-cni", label: "AKS with Azure CNI, node subnet mode" },
          { value: "aks-kubenet", label: "AKS with kubenet" },
          { value: "other", label: "Something else: kubelet --max-pods only" },
        ],
      },
      {
        name: "maxPodsFlag",
        label: "kubelet --max-pods",
        type: "number",
        min: 1,
        value: 110,
        hint: "110 is the kubelet default. On AKS this is fixed when the node pool is created and cannot be changed afterwards without replacing the pool.",
      },
      {
        name: "nodes",
        label: "Nodes of this type",
        type: "number",
        min: 1,
        value: 20,
        hint: "Used to check whether the subnet holds the addresses these nodes will ask for.",
      },
    ],
  },
  {
    legend: "AWS VPC CNI",
    hint: "max pods = (ENIs x (IPv4 addresses per ENI - 1)) + 2. One address per ENI is the ENI's own primary and cannot go to a pod. The two added back are the host-network pods, aws-node and kube-proxy, which use the node's address rather than one of their own.",
    fields: [
      {
        name: "instanceType",
        label: "Instance type",
        type: "select",
        value: "m5.large",
        options: [
          { value: "t3.medium", label: "t3.medium: 3 ENIs, 6 IPv4 each" },
          { value: "m5.large", label: "m5.large: 3 ENIs, 10 IPv4 each" },
          { value: "m5.xlarge", label: "m5.xlarge: 4 ENIs, 15 IPv4 each" },
          { value: "m5.2xlarge", label: "m5.2xlarge: 4 ENIs, 15 IPv4 each" },
          { value: "c5.large", label: "c5.large: 3 ENIs, 10 IPv4 each" },
          { value: "custom", label: "Something else: enter the two numbers" },
        ],
        hint: "Five common types, not the full list. AWS publishes every instance type in the ENI limits file, and it changes as families are added.",
      },
      {
        name: "prefixDelegation",
        label: "Prefix delegation is on",
        type: "checkbox",
        hint: "ENABLE_PREFIX_DELEGATION=true. Each ENI slot becomes a /28 prefix of 16 addresses rather than one address, which changes the ceiling by more than an order of magnitude.",
      },
      { name: "enis", label: "ENIs per node", type: "number", min: 1, value: 3 },
      {
        name: "ipsPerEni",
        label: "IPv4 addresses per ENI",
        type: "number",
        min: 1,
        value: 10,
        hint: "Both fields are used when the instance type is set to custom.",
      },
    ],
  },
  {
    legend: "Addresses",
    fields: [
      {
        name: "nodeCidrPrefix",
        label: "Per-node pod CIDR",
        type: "number",
        min: 16,
        max: 30,
        value: 24,
        hint: "GKE gives each node a block of its own and allocates roughly twice as many addresses as the max pods, so the default /24 supports 110. A smaller block caps max pods regardless of the kubelet flag.",
      },
      {
        name: "subnetPrefix",
        label: "Pod subnet",
        type: "number",
        min: 8,
        max: 28,
        value: 24,
        hint: "The subnet pod addresses come out of. AWS and Azure both reserve 5 addresses in every subnet.",
      },
    ],
  },
];

export const readMaxPodsSpec = (data: FormData): MaxPodsSpec => ({
  platform: readText(data, "platform", "eks"),
  instanceType: readText(data, "instanceType", "m5.large"),
  enis: readNumber(data, "enis", 3),
  ipsPerEni: readNumber(data, "ipsPerEni", 10),
  prefixDelegation: readBool(data, "prefixDelegation"),
  maxPodsFlag: readNumber(data, "maxPodsFlag", 110),
  nodeCidrPrefix: readNumber(data, "nodeCidrPrefix", 24),
  subnetPrefix: readNumber(data, "subnetPrefix", 24),
  nodes: readNumber(data, "nodes", 1),
});

interface MaxPods {
  platformLabel: string;
  enis: number;
  ipsPerEni: number;
  /** null when the platform imposes no address-derived ceiling. */
  ipLimit: number | null;
  ipFormula: string;
  maxPodsFlag: number;
  effective: number;
  boundBy: string;
  /** Addresses this node takes out of the subnet in steady state. */
  perNode: number | null;
  /** Addresses it can take when every ENI or prefix is attached. */
  perNodeWorst: number | null;
  perNodeNote: string;
  demand: number | null;
  subnetUsable: number | null;
  nodes: number;
}

const clampInt = (value: number, min: number, max: number): number =>
  Math.min(Math.max(Math.floor(Number.isFinite(value) ? value : min), min), max);

const computeMaxPods = (spec: MaxPodsSpec): MaxPods => {
  const table = EKS_INSTANCES[spec.instanceType];
  const enis = clampInt(table ? table.enis : spec.enis, 1, 64);
  const ipsPerEni = clampInt(table ? table.ips : spec.ipsPerEni, 1, 256);
  const maxPodsFlag = clampInt(spec.maxPodsFlag, 1, 5000);
  const nodes = clampInt(spec.nodes, 1, 100000);
  const subnetPrefix = clampInt(spec.subnetPrefix, 8, 28);
  const nodeCidrPrefix = clampInt(spec.nodeCidrPrefix, 16, 30);

  let ipLimit: number | null = null;
  let ipFormula = "";
  let perNode: number | null = null;
  let perNodeWorst: number | null = null;
  let perNodeNote = "";

  if (spec.platform === "eks") {
    if (spec.prefixDelegation) {
      // Each usable slot on an ENI becomes a /28, so the slot count is
      // multiplied by 16. The two host-network pods are still added back.
      ipLimit = enis * ((ipsPerEni - 1) * 16) + 2;
      ipFormula = `(${enis} x ((${ipsPerEni} - 1) x 16)) + 2`;
      perNodeWorst = enis * (ipsPerEni - 1) * 16 + 1;
      perNodeNote = "every ENI carrying its full set of /28 prefixes";
    } else {
      ipLimit = enis * (ipsPerEni - 1) + 2;
      ipFormula = `(${enis} x (${ipsPerEni} - 1)) + 2`;
      perNodeWorst = enis * ipsPerEni;
      perNodeNote = `every ENI attached: ${enis} x ${ipsPerEni}`;
    }
  } else if (spec.platform === "gke") {
    // GKE allocates each node a CIDR of its own and sizes it at roughly twice
    // the max pods, so the addresses in the block are not all schedulable.
    const addresses = 2 ** (32 - nodeCidrPrefix);
    ipLimit = Math.floor(addresses / 2);
    ipFormula = `a /${nodeCidrPrefix} is ${addresses} addresses, and GKE sizes the block at about twice the max pods`;
    perNodeWorst = addresses;
    perNodeNote = `the whole /${nodeCidrPrefix}, reserved for the node whether or not pods use it`;
  } else if (spec.platform === "aks-azure-cni") {
    // Azure CNI in node subnet mode pre-assigns the addresses at node creation
    // rather than on demand, so the worst case is also the steady state.
    perNodeWorst = maxPodsFlag + 1;
    perNodeNote = "pre-assigned when the node joins, not allocated on demand";
  } else if (spec.platform === "aks-kubenet") {
    perNodeWorst = 1;
    perNodeNote = "pod addresses come from a separate pod CIDR, not this subnet";
  }

  const effective = ipLimit === null ? maxPodsFlag : Math.min(maxPodsFlag, ipLimit);
  const boundBy =
    ipLimit === null
      ? "the kubelet flag"
      : ipLimit < maxPodsFlag
        ? "the address ceiling"
        : ipLimit === maxPodsFlag
          ? "both, equally"
          : "the kubelet flag";

  if (spec.platform === "eks") {
    perNode = effective + 1;
  } else if (spec.platform === "aks-azure-cni") {
    perNode = maxPodsFlag + 1;
  } else if (spec.platform === "aks-kubenet") {
    perNode = 1;
  } else if (spec.platform === "gke") {
    perNode = 2 ** (32 - nodeCidrPrefix);
  }

  const subnetUsable =
    spec.platform === "other" ? null : 2 ** (32 - subnetPrefix) - 5;
  const demand = perNode === null ? null : perNode * nodes;

  return {
    platformLabel: PLATFORM_LABEL[spec.platform] ?? PLATFORM_LABEL.other,
    enis,
    ipsPerEni,
    ipLimit,
    ipFormula,
    maxPodsFlag,
    effective,
    boundBy,
    perNode,
    perNodeWorst,
    perNodeNote,
    demand,
    subnetUsable: spec.platform === "gke" ? null : subnetUsable,
    nodes,
  };
};

const count = (value: number): string => value.toLocaleString("en-US");

export const generateMaxPodsReport = (spec: MaxPodsSpec): string => {
  const m = computeMaxPods(spec);

  const lines: string[] = [
    "# Max pods per node, worked from the numbers in the form.",
    "# This is arithmetic, not a measurement. No cluster was contacted.",
    "",
    row("platform", m.platformLabel, ""),
  ];

  if (spec.platform === "eks") {
    lines.push(
      row(
        "instance",
        spec.instanceType === "custom" ? "custom" : spec.instanceType,
        "",
        `${m.enis} ENIs, ${m.ipsPerEni} IPv4 addresses each`,
      ),
      row("prefix delegation", spec.prefixDelegation ? "on" : "off", ""),
    );
  }

  lines.push("");

  if (m.ipLimit !== null) {
    lines.push(row("address ceiling", `${count(m.ipLimit)} pods`, "", m.ipFormula));
  } else {
    lines.push(row("address ceiling", "none", "", "pod addresses do not come from the node subnet"));
  }

  lines.push(
    row("kubelet --max-pods", `${count(m.maxPodsFlag)} pods`, ""),
    RULE,
    row("pods per node", `${count(m.effective)} pods`, "", `bound by ${m.boundBy}`),
    "",
    "  Every pod takes a slot in --max-pods as well as an address, so the",
    "  effective limit is the lower of the two, always.",
    "",
  );

  if (spec.platform === "eks" && spec.prefixDelegation && m.ipLimit !== null) {
    lines.push(
      `  Prefix delegation raises the ceiling to ${count(m.ipLimit)}, which is far past`,
      "  anything a kubelet is run at. AWS's guidance is to cap --max-pods at 110",
      "  for nodes with 30 or fewer vCPUs and 250 above that, so the flag is what",
      "  you set deliberately here rather than a number to leave at the default.",
      "",
    );
  }

  if (m.perNode !== null && m.demand !== null) {
    lines.push(
      "Addresses",
      row("per node", count(m.perNode), "", "pod addresses plus the node's own"),
    );
    if (m.perNodeWorst !== null && m.perNodeWorst !== m.perNode) {
      lines.push(row("per node, worst case", count(m.perNodeWorst), "", m.perNodeNote));
    }
    lines.push(row(`${count(m.nodes)} nodes need`, count(m.demand), ""));

    if (m.subnetUsable !== null) {
      lines.push(
        row(`a /${clampInt(spec.subnetPrefix, 8, 28)} holds`, count(m.subnetUsable), "", "5 reserved by the provider"),
        RULE,
        m.demand > m.subnetUsable
          ? row("short by", `${count(m.demand - m.subnetUsable)} addresses`, "")
          : row("headroom", `${count(m.subnetUsable - m.demand)} addresses`, ""),
        "",
      );

      if (m.demand > m.subnetUsable) {
        lines.push(
          "  Running out of addresses does not look like a capacity problem. The",
          "  scheduler knows nothing about IPs, so it places the pod happily and",
          "  the pod then sits in ContainerCreating with an event reading",
          '  "failed to assign an IP address to container". Nothing says subnet.',
          "",
        );
      }
    } else if (spec.platform === "gke") {
      // The per-node blocks come out of the cluster pod range, which is sized
      // once at cluster creation and cannot be widened afterwards, so the
      // useful answer is the prefix that holds them.
      const needed = 32 - Math.ceil(Math.log2(Math.max(m.demand, 1)));
      lines.push(
        RULE,
        `  These blocks come out of the cluster pod range, not the node subnet.`,
        `  ${count(m.nodes)} nodes at a /${clampInt(spec.nodeCidrPrefix, 16, 30)} each need a /${needed} or larger, and the pod`,
        `  range is fixed when the cluster is created.`,
        "",
      );
    } else {
      lines.push("");
    }
  }

  return `${lines.join("\n")}\n`;
};

export const maxPodsNotes = (spec: MaxPodsSpec): string[] => {
  const m = computeMaxPods(spec);
  const notes: string[] = [];

  notes.push(
    "This is arithmetic on the numbers you typed. It is not a measurement of any cluster: nothing here contacted an API server or read a node. Confirm with kubectl get node -o jsonpath to read status.allocatable.pods, which is the number that node is actually running with.",
  );

  notes.push(
    "The kubelet default is --max-pods=110, and it is a hard cap independent of how much CPU and memory the node has. A pod over that limit is not scheduled onto the node at all, whatever the resource picture looks like, so a very large node can be idle and full at the same time.",
  );

  if (spec.platform === "eks") {
    notes.push(
      `With the AWS VPC CNI, every pod gets a real address from the node's subnet, handed out through the node's elastic network interfaces. The ceiling is (ENIs x (addresses per ENI - 1)) + 2: one address on each ENI is that ENI's own primary and cannot go to a pod, and the two added back are aws-node and kube-proxy, which run on the host network. For ${spec.instanceType === "custom" ? "these numbers" : spec.instanceType} that is ${m.ipFormula} = ${m.ipLimit}.`,
    );
    notes.push(
      "The five instance types in the list are a subset, chosen because they are the ones people ask about. AWS publishes the ENI and address limits for every instance type, both in the EC2 documentation and in the eni-max-pods.txt file shipped with the EKS AMI, and it changes as instance families are added. Use the custom option with the two numbers from there rather than trusting a table on a tool page.",
    );

    if (spec.prefixDelegation) {
      notes.push(
        "Prefix delegation changes the arithmetic rather than tuning it. Each usable slot on an ENI holds a /28 prefix of 16 addresses instead of a single address, so the ceiling multiplies by roughly 16. The cost is that the subnet must have contiguous /28 blocks free: a subnet that has been in use for a year can have thousands of free addresses and no contiguous /28 among them, and the CNI then fails to allocate a prefix while the subnet looks half empty.",
      );
    } else {
      notes.push(
        "Without prefix delegation, the address ceiling is often lower than anything else on the node. A t3.medium tops out at 17 pods, which is a sixth of the kubelet default, and the two host-network pods are already counted in it. Prefix delegation is the setting that changes this, and it needs nitro instances and VPC CNI 1.9 or later.",
      );
    }
  }

  if (spec.platform === "gke") {
    notes.push(
      `GKE assigns each node a pod CIDR out of the cluster's pod range and sizes it at roughly twice the maximum pods per node, so the addresses in the block are not all schedulable. The default /${clampInt(spec.nodeCidrPrefix, 16, 30)} therefore supports the default 110 pods, and a smaller per-node block caps max pods below the kubelet flag no matter what the flag says. The per-node block is fixed for the life of the node pool.`,
    );
  }

  if (spec.platform === "aks-azure-cni") {
    notes.push(
      "Azure CNI in node subnet mode gives every pod an address from the same subnet as the node, and it reserves them when the node joins rather than when a pod starts. That means the subnet has to be sized for max pods on every node from day one: nodes x (max pods + 1). Azure CNI overlay behaves differently again, taking pod addresses from a separate CIDR, which is the reason to know which of the two a cluster uses before sizing anything.",
    );
    notes.push(
      "The max pods value on an AKS node pool is set at creation and cannot be changed afterwards. Getting it wrong means creating a new node pool and moving the workload, so it is worth deciding deliberately rather than accepting the default, which differs depending on whether the cluster was created from the portal, the CLI or a template.",
    );
  }

  if (spec.platform === "aks-kubenet") {
    notes.push(
      "kubenet takes pod addresses from a separate pod CIDR rather than from the node subnet, so the subnet only has to hold one address per node and the kubelet flag is the only pod ceiling. The limit that bites instead is the route table: kubenet programs one user-defined route per node, and an Azure route table holds 400, which caps the cluster at 400 nodes.",
    );
  }

  if (m.ipLimit !== null && m.ipLimit < m.maxPodsFlag) {
    notes.push(
      `The address ceiling of ${m.ipLimit} is below the --max-pods value of ${m.maxPodsFlag}, so the flag is doing nothing here. Raising it changes no behaviour at all, and lowering it below ${m.ipLimit} is the only direction that has an effect.`,
    );
  }

  notes.push(
    'Address exhaustion does not present as a scheduling failure. The scheduler has no idea how many addresses are left, so it places the pod, the kubelet accepts it, and the pod then sits in ContainerCreating with an event reading "failed to assign an IP address to container". Nobody looking at that message thinks about subnet sizing, which is why this failure costs an afternoon rather than a minute.',
  );

  if (m.demand !== null && m.subnetUsable !== null && m.demand > m.subnetUsable) {
    notes.push(
      `${count(m.nodes)} nodes at ${count(m.perNode ?? 0)} addresses each need ${count(m.demand)}, and this subnet holds ${count(m.subnetUsable)}. A subnet cannot be resized after creation on either AWS or Azure, so the fix is another subnet, and on EKS that means the CNI custom networking configuration rather than simply adding one.`,
    );
  }

  return notes;
};
