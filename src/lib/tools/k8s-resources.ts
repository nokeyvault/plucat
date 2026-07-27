// Kubernetes resource requests, limits, and what they cost.
//
// Requests are what you pay for and limits are what you are throttled or killed
// at, and conflating the two is the most expensive misunderstanding in a
// Kubernetes bill. A cluster is sized by the sum of requests, so a workload
// requesting 2 CPU and using 0.2 has reserved, and is charged for, ten times
// what it needs, on every replica, permanently. Nothing in kubectl shows that
// gap; it only shows up as nodes that are "full" at 15% utilisation.
//
// The QoS classification here is Kubernetes' own and is worth understanding:
// it decides which pods are killed first when a node runs out of memory.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";
import type { Diagram } from "./diagram";

/** CPU in millicores. "100m" -> 100, "2" -> 2000. */
const parseCpu = (value: unknown): number | null => {
  if (typeof value === "number") return Math.round(value * 1000);
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (text.endsWith("m")) {
    const n = Number(text.slice(0, -1));
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n * 1000) : null;
};

/** Memory in bytes. Handles both the binary and decimal suffixes. */
const MEMORY_UNITS: Record<string, number> = {
  Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4,
  K: 1000, M: 1000 ** 2, G: 1000 ** 3, T: 1000 ** 4,
  k: 1000,
};

const parseMemory = (value: unknown): number | null => {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || value.trim() === "") return null;
  const match = /^(\d+(?:\.\d+)?)\s*([A-Za-z]*)$/.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]);
  const unit = match[2] ?? "";
  if (!Number.isFinite(n)) return null;
  if (unit === "") return n;
  const factor = MEMORY_UNITS[unit];
  return factor ? n * factor : null;
};

const formatCpu = (milli: number): string =>
  milli >= 1000 ? `${(milli / 1000).toFixed(milli % 1000 === 0 ? 0 : 2)} CPU` : `${milli}m`;

const formatMemory = (bytes: number): string => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
};

type Qos = "Guaranteed" | "Burstable" | "BestEffort";

interface ContainerTotals {
  workload: string;
  container: string;
  init: boolean;
  cpuRequest: number | null;
  cpuLimit: number | null;
  memRequest: number | null;
  memLimit: number | null;
}

interface Workload {
  name: string;
  kind: string;
  replicas: number;
  containers: ContainerTotals[];
  qos: Qos;
}

const WORKLOAD_KINDS = new Set([
  "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob", "Pod",
]);

const podSpecOf = (doc: Record<string, any>): Record<string, any> | null => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return doc.spec ?? null;
  if (kind === "CronJob") return doc.spec?.jobTemplate?.spec?.template?.spec ?? null;
  return doc.spec?.template?.spec ?? null;
};

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The entries of a container list that are actually objects.
 *
 * A bare `- ` under `containers:` parses to null, and a Helm conditional whose
 * branch is false renders exactly that, so it turns up in files people paste.
 * Guarding the list with Array.isArray and then reading `.resources` off the
 * elements is what threw here.
 *
 * The null is dropped rather than turned into an unnamed container. Coercing it
 * to `{}` instead would put a container with no requests and no limits into the
 * pod, which demotes a Guaranteed pod to Burstable in classify() below: a wrong
 * answer to the headline question, produced from a line that declares nothing.
 * Dropping it leaves the totals unchanged, because a null entry asks for no CPU
 * and no memory. It is not reported, because a `- ` that a template produced is
 * not a cost or reliability problem, which is what this page is about.
 */
const containerRecords = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/**
 * Kubernetes' own QoS rules. Guaranteed needs every container to set both
 * requests and limits for both resources, with request equal to limit.
 */
const classify = (containers: ContainerTotals[]): Qos => {
  if (containers.length === 0) return "BestEffort";

  const nothingSet = containers.every(
    (c) =>
      c.cpuRequest === null && c.cpuLimit === null &&
      c.memRequest === null && c.memLimit === null,
  );
  if (nothingSet) return "BestEffort";

  const guaranteed = containers.every(
    (c) =>
      c.cpuRequest !== null && c.cpuLimit !== null &&
      c.memRequest !== null && c.memLimit !== null &&
      c.cpuRequest === c.cpuLimit && c.memRequest === c.memLimit,
  );
  return guaranteed ? "Guaranteed" : "Burstable";
};

export const analyzeK8sResources = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to add up",
        detail:
          "Paste one or more workload manifests. Requests and limits are summed across every container and multiplied by the replica count.",
      },
      findings: [],
    };
  }

  const docs: Record<string, any>[] = [];
  try {
    loadAll(src, (doc) => {
      if (doc && typeof doc === "object") docs.push(doc as Record<string, any>);
    });
  } catch (err) {
    return {
      verdict: {
        ok: false,
        title: "Could not parse the YAML",
        detail: err instanceof Error ? err.message : String(err),
      },
      findings: [],
    };
  }

  const workloads: Workload[] = [];

  for (const doc of docs) {
    const kind = String(doc.kind ?? "");
    if (!WORKLOAD_KINDS.has(kind)) continue;

    const spec = podSpecOf(doc);
    if (!spec) continue;

    const name = String(doc.metadata?.name ?? "(unnamed)");
    const replicas =
      kind === "Deployment" || kind === "StatefulSet" || kind === "ReplicaSet"
        ? Number(doc.spec?.replicas ?? 1) || 1
        : 1;

    const collect = (list: unknown, init: boolean): ContainerTotals[] =>
      containerRecords(list).map((c) => {
        const res = isRecord(c.resources) ? c.resources : {};
        return {
          workload: `${kind}/${name}`,
          container: String(c.name ?? "(unnamed)"),
          init,
          cpuRequest: parseCpu(res.requests?.cpu),
          cpuLimit: parseCpu(res.limits?.cpu),
          memRequest: parseMemory(res.requests?.memory),
          memLimit: parseMemory(res.limits?.memory),
        };
      });

    const containers = [
      ...collect(spec.containers, false),
      ...collect(spec.initContainers, true),
    ];
    if (containers.length === 0) continue;

    workloads.push({
      name,
      kind,
      replicas,
      containers,
      qos: classify(containers.filter((c) => !c.init)),
    });
  }

  if (workloads.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No workloads found",
        detail:
          "Nothing here is a Deployment, StatefulSet, DaemonSet, Job, CronJob or Pod with containers in it.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // Init containers do not add to the running total: they run to completion
  // before the app starts, so the pod reserves the larger of the two, not
  // the sum. Getting this wrong overstates a cluster's needs.
  let cpuRequested = 0;
  let cpuLimited = 0;
  let memRequested = 0;
  let memLimited = 0;
  let anyLimitMissing = false;

  for (const workload of workloads) {
    const running = workload.containers.filter((c) => !c.init);

    const cpuReq = running.reduce((s, c) => s + (c.cpuRequest ?? 0), 0);
    const memReq = running.reduce((s, c) => s + (c.memRequest ?? 0), 0);
    const cpuLim = running.reduce((s, c) => s + (c.cpuLimit ?? 0), 0);
    const memLim = running.reduce((s, c) => s + (c.memLimit ?? 0), 0);

    cpuRequested += cpuReq * workload.replicas;
    memRequested += memReq * workload.replicas;
    cpuLimited += cpuLim * workload.replicas;
    memLimited += memLim * workload.replicas;

    for (const container of running) {
      const where = `${workload.kind}/${workload.name}:${container.container}`;

      if (container.cpuRequest === null || container.memRequest === null) {
        findings.push({
          id: "K8S_RES_NO_REQUESTS",
          severity: "high",
          lens: "reliability",
          title: `${where} has no ${container.cpuRequest === null ? "CPU" : "memory"} request`,
          resource: where,
          detail:
            "The scheduler places pods by their requests, so a container without one is assumed to need nothing and can be packed onto a node that is already full. It is also the first thing evicted when that node runs short.",
          fix: "Set a request from observed usage: roughly the p90 of what it actually uses, rather than a guess.",
        });
      }

      if (container.memLimit === null) {
        anyLimitMissing = true;
        findings.push({
          id: "K8S_RES_NO_MEM_LIMIT",
          severity: "medium",
          lens: "reliability",
          title: `${where} has no memory limit`,
          resource: where,
          detail:
            "A container with no memory limit can consume everything on the node. When the node runs out, the kernel OOM killer picks a victim, and it may well be a different pod than the one that caused it.",
          fix: "Set a memory limit equal to the request. Memory is not compressible: unlike CPU there is no throttling, only killing.",
        });
      }

      if (
        container.memRequest !== null &&
        container.memLimit !== null &&
        container.memLimit > container.memRequest
      ) {
        findings.push({
          id: "K8S_RES_MEM_BURSTABLE",
          severity: "low",
          lens: "reliability",
          title: `${where} can use more memory than it reserved`,
          resource: where,
          detail: `It requests ${formatMemory(container.memRequest)} and may grow to ${formatMemory(container.memLimit)}. The extra is not reserved, so it depends on the node having spare memory at that moment, and if it does not, this pod is a candidate for eviction before pods that stayed inside their request.`,
          fix: "For anything you care about, set the memory limit equal to the request. That is what makes the pod Guaranteed.",
        });
      }

      if (
        container.cpuRequest !== null &&
        container.cpuLimit !== null &&
        container.cpuLimit >= container.cpuRequest * 4
      ) {
        findings.push({
          id: "K8S_RES_CPU_RATIO",
          severity: "low",
          lens: "cost",
          title: `${where} has a CPU limit ${Math.round(container.cpuLimit / container.cpuRequest)}× its request`,
          resource: where,
          detail:
            "A wide gap means the container is throttled hard the moment it uses what it was told it could. CPU throttling is applied per 100ms period, so a burst that would finish in 50ms of full CPU is stretched across several periods and shows up as latency nobody can explain from the dashboards.",
          fix: "Narrow the gap, or drop the CPU limit entirely and let the request do the scheduling. Many teams run without CPU limits deliberately for exactly this reason.",
        });
      }
    }

    if (workload.qos === "BestEffort") {
      findings.push({
        id: "K8S_RES_BESTEFFORT",
        severity: "high",
        lens: "reliability",
        title: `${workload.kind}/${workload.name} is BestEffort`,
        resource: `${workload.kind}/${workload.name}`,
        detail:
          "No requests and no limits at all. BestEffort pods are the first thing killed when a node comes under memory pressure, ahead of every other pod on it, and the scheduler treats them as free so they land anywhere.",
        fix: "Set requests. Even approximate ones are far better than none.",
      });
    }
  }

  // --- the number people came for -------------------------------------------

  const cpuWaste = cpuLimited - cpuRequested;
  const memWaste = memLimited - memRequested;

  const lines: string[] = [
    `${workloads.length} workload${workloads.length === 1 ? "" : "s"}, ${workloads.reduce((s, w) => s + w.replicas, 0)} pod${workloads.reduce((s, w) => s + w.replicas, 0) === 1 ? "" : "s"}`,
    "",
    "  RESERVED (what the cluster must have, and what you pay for)",
    `    cpu     ${formatCpu(cpuRequested)}`,
    `    memory  ${formatMemory(memRequested)}`,
    "",
    "  CEILING (what they may burst to, not reserved)",
    `    cpu     ${cpuLimited > 0 ? formatCpu(cpuLimited) : "unbounded: at least one container has no CPU limit"}`,
    `    memory  ${memLimited > 0 ? formatMemory(memLimited) : "unbounded"}`,
    "",
    "  per workload",
  ];

  const width = Math.max(...workloads.map((w) => `${w.kind}/${w.name}`.length), 10);

  for (const workload of workloads) {
    const running = workload.containers.filter((c) => !c.init);
    const cpu = running.reduce((s, c) => s + (c.cpuRequest ?? 0), 0) * workload.replicas;
    const mem = running.reduce((s, c) => s + (c.memRequest ?? 0), 0) * workload.replicas;
    lines.push(
      `    ${`${workload.kind}/${workload.name}`.padEnd(width)}  ×${String(workload.replicas).padEnd(3)}  ${formatCpu(cpu).padEnd(10)} ${formatMemory(mem).padEnd(10)} ${workload.qos}`,
    );
  }

  // Node fit, on the two sizes most clusters actually use.
  lines.push("", "  fits on");
  for (const [label, cpuCap, memCap] of [
    ["4 vCPU / 16 GiB", 4000, 16 * 1024 ** 3],
    ["8 vCPU / 32 GiB", 8000, 32 * 1024 ** 3],
  ] as const) {
    // A node is not fully available to pods: the kubelet, the OS and system
    // daemons are reserved first. 10% is a reasonable working figure.
    const usableCpu = cpuCap * 0.9;
    const usableMem = memCap * 0.9;
    const byCpu = cpuRequested > 0 ? Math.ceil(cpuRequested / usableCpu) : 0;
    const byMem = memRequested > 0 ? Math.ceil(memRequested / usableMem) : 0;
    const nodes = Math.max(byCpu, byMem, 1);
    lines.push(
      `    ${label.padEnd(18)} ${nodes} node${nodes === 1 ? "" : "s"}  (bound by ${byMem >= byCpu ? "memory" : "CPU"})`,
    );
  }

  if (cpuWaste > 0 || memWaste > 0) {
    findings.push({
      id: "K8S_RES_HEADROOM",
      severity: "info",
      lens: "cost",
      title: `Limits exceed requests by ${formatCpu(cpuWaste)} and ${formatMemory(memWaste)}`,
      resource: "all workloads",
      detail:
        "That gap is burstable capacity, not reserved capacity. It is free until every pod tries to use it at once, at which point the node cannot deliver and something is throttled or evicted. Worth knowing as the size of the promise you have made.",
      fix: "Nothing to fix by itself. It matters when the gap is large across many pods on the same node.",
    });
  }

  const diagram: Diagram | undefined =
    cpuRequested > 0 && cpuLimited > 0
      ? {
          start: "0",
          end: formatCpu(Math.max(cpuLimited, cpuRequested)),
          segments: [
            {
              label: `reserved ${formatCpu(cpuRequested)}`,
              size: cpuRequested,
              tone: "sky",
              title: "Requests: what the scheduler sets aside and what the cluster is sized for",
            },
            ...(cpuWaste > 0
              ? [
                  {
                    label: `burstable ${formatCpu(cpuWaste)}`,
                    size: cpuWaste,
                    tone: "free" as const,
                    title: "The gap between limits and requests: available only if the node happens to have it",
                  },
                ]
              : []),
          ],
          caption: `Total CPU across every pod, drawn to scale. The blue part is reserved and paid for; the grey part is what these pods may burst to if the node has room${anyLimitMissing ? ", and at least one container has no CPU limit at all, so the real ceiling is the node" : ""}.`,
        }
      : undefined;

  const guaranteed = workloads.filter((w) => w.qos === "Guaranteed").length;

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high").length === 0,
      title: `${formatCpu(cpuRequested)} and ${formatMemory(memRequested)} reserved`,
      detail: `Across ${workloads.length} workload${workloads.length === 1 ? "" : "s"} and ${workloads.reduce((s, w) => s + w.replicas, 0)} pods. ${guaranteed} of ${workloads.length} are Guaranteed QoS. This is what the cluster must provide before a single request is served, and what the bill is based on.`,
    },
    findings,
    diagram,
    formatted: lines.join("\n"),
    formattedLabel: "Totals",
    formattedNote:
      "Init containers are excluded from the running totals: they finish before the app starts, so a pod reserves the larger of the two rather than the sum. Node fit assumes 10% of each node is reserved for the kubelet and the OS.",
    formattedApply: false,
  };
};
