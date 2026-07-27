// Which QoS class the kubelet will give a pod, and what that class decides.
//
// QoS is not a field anybody writes. It is derived from the requests and limits
// on every container in the pod, computed by the kubelet, written to
// status.qosClass, and fixed for the life of that pod. It decides two things
// and nothing else: the order pods are evicted in when the node runs short of
// memory, and the oom_score_adj the container's processes get so the kernel
// knows who to kill first. It has no effect on scheduling at all.
//
// The failure worth a page: one container missing one limit demotes the whole
// pod. Somebody sets requests and limits carefully on the app container, a
// service mesh or logging sidecar arrives with no resources of its own, and the
// pod that was meant to be Guaranteed is Burstable. Nothing reports it. The
// class is not in `kubectl get pod`, the manifest reads as if it were right,
// and the difference only shows up as the wrong pod dying under memory
// pressure.
//
// Two implementation details are followed here rather than the simplified rule,
// because they change the answer on real manifests:
//
//   1. The API server copies limits into requests when a request is absent
//      (SetDefaults_Pod, per resource key). So a container with limits and no
//      requests is Guaranteed, not Burstable.
//   2. Only cpu and memory count, and only values greater than zero. A
//      container whose only resource entry is `nvidia.com/gpu` or
//      `ephemeral-storage`, or a literal `cpu: 0`, is BestEffort.
//
// Quantities are compared exactly, through parseQuantity in k8s-quantity.ts,
// because the comparison the kubelet does is numeric and not textual: `cpu: 1`
// and `cpu: 1000m` are equal, so that pod is Guaranteed, while `1Gi` and `1G`
// differ by 7.4%, so that one is Burstable. A string compare is wrong on both.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";
import type { Diagram, DiagramSegment, DiagramTone } from "./diagram";
import { parseQuantity, type ParsedQuantity } from "./k8s-quantity";

// --- exact comparison ------------------------------------------------------
//
// parseQuantity hands back a sign, a bigint of digits and a decimal scale. Two
// of those are comparable exactly by lining up the scales, which is the whole
// reason this tool does not reimplement quantity parsing: `memory: 1Gi` against
// `memory: 1024Mi` has to come out equal, and `1G` against `1Gi` has to not.

/** The exact decimal a parsed quantity carries. Compared, never floated. */
type Exact = ParsedQuantity["value"];

const ZERO: Exact = { neg: false, digits: 0n, scale: 0 };

const signed = (d: Exact, shift: number): bigint =>
  (d.neg ? -1n : 1n) * d.digits * 10n ** BigInt(shift);

const cmp = (a: Exact, b: Exact): number => {
  const scale = Math.max(a.scale, b.scale);
  const av = signed(a, scale - a.scale);
  const bv = signed(b, scale - b.scale);
  return av < bv ? -1 : av > bv ? 1 : 0;
};

const add = (a: Exact, b: Exact): Exact => {
  const scale = Math.max(a.scale, b.scale);
  const total = signed(a, scale - a.scale) + signed(b, scale - b.scale);
  return { neg: total < 0n, digits: total < 0n ? -total : total, scale };
};

const sub = (a: Exact, b: Exact): Exact =>
  add(a, { ...b, neg: !b.neg });

const isPositive = (d: Exact): boolean => d.digits !== 0n && !d.neg;
const isNegative = (d: Exact): boolean => d.digits !== 0n && d.neg;

/**
 * For labels and for the example oom_score_adj only. Every decision above is
 * made on the exact value; this is where the number stops being load-bearing
 * and starts being something a person reads.
 */
const toNumber = (d: Exact): number =>
  ((d.neg ? -1 : 1) * Number(d.digits)) / 10 ** d.scale;

const formatMemory = (d: Exact): string => {
  const bytes = toNumber(d);
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)}Gi`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)}Mi`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}Ki`;
  return `${bytes} bytes`;
};

const formatCpu = (d: Exact): string => {
  const cores = toNumber(d);
  return cores >= 1 && Number.isInteger(cores)
    ? `${cores} CPU`
    : `${Math.round(cores * 1000)}m`;
};

// --- reading the manifest --------------------------------------------------

type Qos = "Guaranteed" | "Burstable" | "BestEffort";

/** Regular container, plain init container, or a native sidecar. */
type Role = "container" | "init" | "sidecar";

interface Slot {
  /** After the API server's defaulting, and with non-positive values dropped. */
  request: Exact | null;
  limit: Exact | null;
  /** As written, for the report. */
  requestText: string | null;
  limitText: string | null;
  /** The request was absent and the API server will copy the limit into it. */
  defaulted: boolean;
  /** Written, but not greater than zero, so the QoS computation ignores it. */
  zeroed: boolean;
}

interface ContainerQos {
  name: string;
  role: Role;
  cpu: Slot;
  memory: Slot;
  /** Resource keys that are neither cpu nor memory. QoS ignores all of them. */
  otherKeys: string[];
  invalid: Array<{ key: string; raw: string; reason: string }>;
  /** A limit below its own request, which the API server rejects outright. */
  inverted: string[];
}

interface PodQos {
  kind: string;
  name: string;
  namespace: string;
  /** Pods this object creates, as far as the manifest says. */
  replicas: number;
  containers: ContainerQos[];
  qos: Qos;
  /** One line: why this class and not another. */
  reason: string;
  /** Containers that cost the pod its Guaranteed class. */
  demoted: Array<{ container: ContainerQos; gaps: string[] }>;
  /** Containers that are Guaranteed-shaped on their own. */
  complete: ContainerQos[];
  memRequest: Exact;
  /** null when a running container has no memory limit, so the ceiling is the node. */
  memLimit: Exact | null;
  /** How far past its request the pod may grow. null when unbounded. */
  headroom: Exact | null;
  tier: 1 | 2 | 3 | 4;
  priorityClassName: string | null;
  /** The kubelet refuses to evict these under node pressure. */
  evictionExempt: boolean;
  /** Guaranteed and every CPU value a whole number of cores. */
  integerCpu: boolean;
  podLevelResources: boolean;
}

const WORKLOAD_KINDS = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
  "Pod",
]);

const podSpecOf = (doc: Record<string, any>): Record<string, any> | null => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return doc.spec ?? null;
  if (kind === "CronJob") return doc.spec?.jobTemplate?.spec?.template?.spec ?? null;
  return doc.spec?.template?.spec ?? null;
};

const replicasOf = (doc: Record<string, any>): number => {
  const kind = String(doc.kind ?? "");
  const read = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : null;

  if (kind === "Deployment" || kind === "StatefulSet" || kind === "ReplicaSet") {
    return read(doc.spec?.replicas) ?? 1;
  }
  if (kind === "Job") return read(doc.spec?.parallelism) ?? 1;
  if (kind === "CronJob") return read(doc.spec?.jobTemplate?.spec?.parallelism) ?? 1;
  // A DaemonSet is one pod per eligible node, which the manifest does not say.
  return 1;
};

interface Written {
  text: string;
  /** A map or a list here is not a quantity, and the API server refuses it. */
  scalar: boolean;
}

const written = (map: unknown, key: string): Written | null => {
  if (!map || typeof map !== "object") return null;
  const value = (map as Record<string, unknown>)[key];
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return { text: value, scalar: true };
  if (typeof value === "number" || typeof value === "boolean") {
    return { text: String(value), scalar: true };
  }
  return { text: "a nested block", scalar: false };
};

const EMPTY_SLOT: Slot = {
  request: null,
  limit: null,
  requestText: null,
  limitText: null,
  defaulted: false,
  zeroed: false,
};

const readSlot = (
  resources: Record<string, any>,
  key: "cpu" | "memory",
  container: ContainerQos,
): Slot => {
  const rawRequest = written(resources.requests, key);
  const rawLimit = written(resources.limits, key);

  const read = (raw: Written | null, which: string): Exact | null => {
    if (!raw) return null;
    if (!raw.scalar) {
      container.invalid.push({
        key: `${which}.${key}`,
        raw: raw.text,
        reason: "A quantity has to be a string or a number.",
      });
      return null;
    }
    const parsed = parseQuantity(raw.text);
    if (!parsed.ok) {
      container.invalid.push({
        key: `${which}.${key}`,
        raw: raw.text,
        reason: parsed.error.reason,
      });
      return null;
    }
    return parsed.quantity.value;
  };

  let request = read(rawRequest, "requests");
  const limit = read(rawLimit, "limits");

  // The API server copies each limit into the matching request when that
  // request key is absent. An explicitly written request, even a zero one,
  // blocks the copy, which is why this tests the written value and not the
  // parsed one.
  const defaulted = rawRequest === null && limit !== null;
  if (defaulted) request = limit;

  if (request !== null && limit !== null && cmp(limit, request) < 0) {
    container.inverted.push(key);
  }

  // Only values greater than zero take part in the QoS computation. `cpu: 0`
  // parses, applies, and counts for nothing.
  const zeroed =
    (request !== null && !isPositive(request)) ||
    (limit !== null && !isPositive(limit));

  return {
    request: request !== null && isPositive(request) ? request : null,
    limit: limit !== null && isPositive(limit) ? limit : null,
    requestText: rawRequest?.text ?? null,
    limitText: rawLimit?.text ?? null,
    defaulted,
    zeroed,
  };
};

const readContainer = (raw: unknown, role: Role): ContainerQos => {
  const c = (raw ?? {}) as Record<string, any>;
  const resources = (c.resources ?? {}) as Record<string, any>;

  const container: ContainerQos = {
    name: String(c.name ?? "(unnamed)"),
    role,
    cpu: EMPTY_SLOT,
    memory: EMPTY_SLOT,
    otherKeys: [],
    invalid: [],
    inverted: [],
  };

  container.cpu = readSlot(resources, "cpu", container);
  container.memory = readSlot(resources, "memory", container);

  const keys = new Set<string>();
  for (const block of [resources.requests, resources.limits]) {
    if (block && typeof block === "object") {
      for (const key of Object.keys(block as Record<string, unknown>)) {
        if (key !== "cpu" && key !== "memory") keys.add(key);
      }
    }
  }
  container.otherKeys = [...keys];

  return container;
};

// --- classification --------------------------------------------------------

/** What this container is missing before it would be Guaranteed on its own. */
const gapsOf = (c: ContainerQos): string[] => {
  const gaps: string[] = [];

  // Both missing is the common case and reads as one fact, not two.
  if (c.cpu.limit === null && c.memory.limit === null) {
    gaps.push("no CPU or memory limit");
  } else if (c.cpu.limit === null) {
    gaps.push("no CPU limit");
  } else if (c.memory.limit === null) {
    gaps.push("no memory limit");
  }

  // Worded to read after "container X has", which is where these end up.
  if (c.cpu.request !== null && c.cpu.limit !== null && cmp(c.cpu.request, c.cpu.limit) !== 0) {
    const side = cmp(c.cpu.request, c.cpu.limit) < 0 ? "below" : "above";
    gaps.push(
      `a CPU request of ${formatCpu(c.cpu.request)} ${side} its ${formatCpu(c.cpu.limit)} limit`,
    );
  }
  if (
    c.memory.request !== null &&
    c.memory.limit !== null &&
    cmp(c.memory.request, c.memory.limit) !== 0
  ) {
    const side = cmp(c.memory.request, c.memory.limit) < 0 ? "below" : "above";
    gaps.push(
      `a memory request of ${formatMemory(c.memory.request)} ${side} its ${formatMemory(c.memory.limit)} limit`,
    );
  }

  return gaps;
};

const hasAnything = (c: ContainerQos): boolean =>
  c.cpu.request !== null ||
  c.cpu.limit !== null ||
  c.memory.request !== null ||
  c.memory.limit !== null;

/**
 * Kubernetes' own computation, followed step for step.
 *
 * The two parts people merge into one rule are separate in the source and
 * behave differently: every container has to carry both a cpu and a memory
 * limit, and then the pod's *totals* per resource have to match. Summing before
 * comparing is what the kubelet does, so two containers whose requests and
 * limits are individually unequal but add up the same are still Guaranteed.
 * That is reported rather than relied on.
 */
const classify = (
  containers: ContainerQos[],
): { qos: Qos; totals: Record<"cpuReq" | "cpuLim" | "memReq" | "memLim", Exact>; complete: boolean } => {
  let cpuReq = ZERO;
  let cpuLim = ZERO;
  let memReq = ZERO;
  let memLim = ZERO;
  let anyRequest = false;
  let anyLimit = false;
  let everyContainerLimited = true;

  for (const c of containers) {
    if (c.cpu.request) {
      cpuReq = add(cpuReq, c.cpu.request);
      anyRequest = true;
    }
    if (c.memory.request) {
      memReq = add(memReq, c.memory.request);
      anyRequest = true;
    }
    if (c.cpu.limit) {
      cpuLim = add(cpuLim, c.cpu.limit);
      anyLimit = true;
    }
    if (c.memory.limit) {
      memLim = add(memLim, c.memory.limit);
      anyLimit = true;
    }
    if (c.cpu.limit === null || c.memory.limit === null) everyContainerLimited = false;
  }

  const totals = { cpuReq, cpuLim, memReq, memLim };

  if (!anyRequest && !anyLimit) {
    return { qos: "BestEffort", totals, complete: everyContainerLimited };
  }

  const guaranteed =
    everyContainerLimited &&
    isPositive(cpuReq) &&
    isPositive(memReq) &&
    cmp(cpuReq, cpuLim) === 0 &&
    cmp(memReq, memLim) === 0;

  return { qos: guaranteed ? "Guaranteed" : "Burstable", totals, complete: everyContainerLimited };
};

const CRITICAL_PRIORITY = new Set(["system-node-critical", "system-cluster-critical"]);

const TIER_LABEL: Record<1 | 2 | 3 | 4, string> = {
  1: "no memory request, so it is over it as soon as it allocates",
  2: "may grow past its memory request",
  3: "capped at its memory request",
  4: "Guaranteed",
};

const TIER_TONE: Record<1 | 2 | 3 | 4, DiagramTone> = {
  1: "brand",
  2: "violet",
  3: "sky",
  4: "emerald",
};

const buildPod = (doc: Record<string, any>): PodQos | null => {
  const spec = podSpecOf(doc);
  if (!spec) return null;

  const kind = String(doc.kind ?? "");
  const list = (value: unknown): Record<string, any>[] =>
    Array.isArray(value) ? (value as Record<string, any>[]) : [];

  const regular = list(spec.containers).map((c) => readContainer(c, "container"));
  // A native sidecar is an init container with restartPolicy: Always (1.29+).
  // It runs for the whole life of the pod, so it is a running container for
  // every purpose here, and it counts towards QoS either way.
  const init = list(spec.initContainers).map((c) =>
    readContainer(c, String(c?.restartPolicy ?? "") === "Always" ? "sidecar" : "init"),
  );

  const containers = [...regular, ...init];
  if (containers.length === 0) return null;

  const running = containers.filter((c) => c.role !== "init");
  const plainInit = containers.filter((c) => c.role === "init");

  const { qos } = classify(containers);

  // The pod's memory request is the scheduler's formula: the sum over running
  // containers, floored by the largest single init container, because init
  // containers run one at a time and finish before the app starts. The eviction
  // manager compares pod memory usage against this same number.
  let memRequest = running.reduce(
    (sum, c) => (c.memory.request ? add(sum, c.memory.request) : sum),
    ZERO,
  );
  for (const c of plainInit) {
    if (c.memory.request && cmp(c.memory.request, memRequest) > 0) {
      memRequest = c.memory.request;
    }
  }

  // A running container with no memory limit makes the pod's ceiling the node
  // itself, which is a different thing from a large limit and is kept distinct.
  const unlimited = running.some((c) => c.memory.limit === null);
  const memLimit = unlimited
    ? null
    : running.reduce((sum, c) => (c.memory.limit ? add(sum, c.memory.limit) : sum), ZERO);

  // memRequest can be the init floor while memLimit is only the running sum, so
  // the difference can come out below zero. Clamped, never rendered negative.
  const rawHeadroom = memLimit === null ? null : sub(memLimit, memRequest);
  const headroom =
    rawHeadroom === null ? null : isNegative(rawHeadroom) ? ZERO : rawHeadroom;

  const tier: 1 | 2 | 3 | 4 =
    qos === "Guaranteed"
      ? 4
      : !isPositive(memRequest)
        ? 1
        : headroom === null || isPositive(headroom)
          ? 2
          : 3;

  const withGaps = containers
    .map((c) => ({ container: c, gaps: gapsOf(c) }))
    .filter((entry) => entry.gaps.length > 0);
  const complete = containers.filter((c) => gapsOf(c).length === 0 && hasAnything(c));

  const priorityClassName =
    typeof spec.priorityClassName === "string" ? spec.priorityClassName : null;

  const cpuValues = containers
    .map((c) => c.cpu.limit)
    .filter((v): v is Exact => v !== null);
  const integerCpu =
    qos === "Guaranteed" &&
    cpuValues.length > 0 &&
    cpuValues.every((v) => {
      const cores = toNumber(v);
      return Number.isInteger(cores) && cores >= 1;
    });

  const reason =
    qos === "Guaranteed"
      ? "every container sets a CPU and a memory limit, and the totals for both match the requests"
      : qos === "BestEffort"
        ? "no container sets any CPU or memory request or limit above zero"
        : withGaps.length > 0
          ? `${withGaps[0].container.name} has ${withGaps[0].gaps[0]}`
          : "the pod totals for requests and limits do not match";

  return {
    kind,
    name: String(doc.metadata?.name ?? "(unnamed)"),
    namespace: String(doc.metadata?.namespace ?? "default"),
    replicas: replicasOf(doc),
    containers,
    qos,
    reason,
    demoted: qos === "Guaranteed" ? [] : withGaps,
    complete,
    memRequest,
    memLimit,
    headroom,
    tier,
    priorityClassName,
    evictionExempt: priorityClassName !== null && CRITICAL_PRIORITY.has(priorityClassName),
    integerCpu,
    podLevelResources: Boolean(spec.resources && typeof spec.resources === "object"),
  };
};

// --- oom_score_adj ---------------------------------------------------------

/** A node size to put a number on the Burstable formula. Labelled as such. */
const EXAMPLE_NODE_BYTES = 16 * 1024 ** 3;

/**
 * The kubelet's own policy. Guaranteed and node-critical containers are pinned
 * to -997, BestEffort to 1000, and Burstable is a straight line between them
 * driven by *that container's* memory request as a fraction of the node's
 * capacity, then clamped so it can never reach either end.
 */
const oomScore = (pod: PodQos, container: ContainerQos): string => {
  if (pod.priorityClassName === "system-node-critical") {
    return "-997 (node-critical, pinned to the Guaranteed score)";
  }
  if (pod.qos === "Guaranteed") return "-997";
  if (pod.qos === "BestEffort") return "1000";

  const request = container.memory.request;
  if (!request) {
    // 1000 - 0 lands exactly on the BestEffort score, and the kubelet subtracts
    // one so a Burstable container always outranks a BestEffort one.
    return "999 (no memory request of its own)";
  }

  const raw = 1000 - Math.floor((1000 * toNumber(request)) / EXAMPLE_NODE_BYTES);
  const clamped = Math.max(3, Math.min(999, raw));
  return `${clamped} on a 16 GiB node, from 1000 - 1000*${formatMemory(request)}/capacity`;
};

// --- the report ------------------------------------------------------------

const podLabel = (pod: PodQos): string => `${pod.kind}/${pod.name}`;

const tierSort = (a: PodQos, b: PodQos): number => {
  if (a.evictionExempt !== b.evictionExempt) return a.evictionExempt ? 1 : -1;
  if (a.tier !== b.tier) return a.tier - b.tier;
  // Within a tier the kubelet sorts by pod priority and then by how far over
  // its request the pod actually is. Neither is in a manifest, so the only
  // honest ordering left is by how far it *could* go over.
  const ah = a.headroom === null ? Infinity : toNumber(a.headroom);
  const bh = b.headroom === null ? Infinity : toNumber(b.headroom);
  if (ah !== bh) return bh - ah;
  return podLabel(a).localeCompare(podLabel(b));
};

export const analyzeQosClass = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to classify",
        detail:
          "Paste one or more workload manifests. The QoS class comes from the requests and limits on every container in the pod, including init containers and sidecars.",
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

  const pods: PodQos[] = [];
  for (const doc of docs) {
    if (!WORKLOAD_KINDS.has(String(doc.kind ?? ""))) continue;
    const pod = buildPod(doc);
    if (pod) pods.push(pod);
  }

  if (pods.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No workloads found",
        detail:
          "Nothing here is a Deployment, StatefulSet, DaemonSet, Job, CronJob or Pod with containers in it. QoS is a property of a pod, so there has to be a pod template to read.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  for (const pod of pods) {
    const where = podLabel(pod);

    for (const container of pod.containers) {
      const at = `${where}:${container.name}`;

      for (const bad of container.invalid) {
        findings.push({
          id: "QOS_INVALID_QUANTITY",
          severity: "critical",
          lens: "validity",
          title: `${container.name} has an unreadable ${bad.key}`,
          resource: at,
          detail: `${bad.reason} The API server rejects the whole manifest, so there is no pod and no QoS class. The classification below treats this value as absent.`,
          fix: "Correct the quantity, then classify again.",
          evidence: `${bad.key}: ${bad.raw}`,
        });
      }

      for (const key of container.inverted) {
        findings.push({
          id: "QOS_LIMIT_BELOW_REQUEST",
          severity: "critical",
          lens: "validity",
          title: `${container.name} has a ${key} limit below its ${key} request`,
          resource: at,
          detail:
            "The API server refuses this outright: a limit must be greater than or equal to the request for the same resource. The pod is never created, so it never gets a class.",
          fix: `Raise the ${key} limit to at least the request, or lower the request.`,
        });
      }

      if (container.cpu.zeroed || container.memory.zeroed) {
        const which = [
          container.cpu.zeroed ? "cpu" : null,
          container.memory.zeroed ? "memory" : null,
        ].filter((v): v is string => v !== null);
        findings.push({
          id: "QOS_ZERO_QUANTITY",
          severity: "medium",
          lens: "reliability",
          title: `${container.name} sets ${which.join(" and ")} to zero, which counts as unset`,
          resource: at,
          detail:
            "The QoS computation only counts values greater than zero, so a zero is the same as writing nothing. The manifest looks like it has resources on it and the pod is classified as though it does not.",
          fix: "Set a real value, or remove the key so the manifest says what it means.",
        });
      }

      if (container.cpu.defaulted || container.memory.defaulted) {
        const which = [
          container.cpu.defaulted ? `cpu ${container.cpu.limitText}` : null,
          container.memory.defaulted ? `memory ${container.memory.limitText}` : null,
        ].filter((v): v is string => v !== null);
        findings.push({
          id: "QOS_REQUEST_DEFAULTED",
          severity: "info",
          lens: "reliability",
          title: `${container.name} gets its request copied from its limit`,
          resource: at,
          detail:
            "When a request key is absent and the matching limit is set, the API server fills the request in from the limit. So a container with limits and no requests reserves the whole limit on the node, and it is the reason a limits-only manifest can be Guaranteed rather than Burstable.",
          fix: "Nothing is broken. Write the request out if you want the reservation to be visible in review rather than inferred.",
          evidence: which.join(", "),
        });
      }

      if (container.otherKeys.length > 0 && !hasAnything(container)) {
        findings.push({
          id: "QOS_NON_QOS_RESOURCE",
          severity: "medium",
          lens: "reliability",
          title: `${container.name} sets only ${container.otherKeys.join(", ")}, which QoS ignores`,
          resource: at,
          detail:
            "Only cpu and memory take part in the QoS computation. Extended resources and ephemeral-storage are scheduled and enforced, but they do not move a pod out of BestEffort, so a GPU pod with no cpu or memory values is first in the eviction queue.",
          fix: "Set cpu and memory requests as well. A GPU workload is normally the last thing on the node you want evicted.",
        });
      }
    }

    if (pod.podLevelResources) {
      findings.push({
        id: "QOS_POD_LEVEL_RESOURCES",
        severity: "info",
        lens: "validity",
        title: `${where} sets pod-level resources, which are not read here`,
        resource: where,
        detail:
          "spec.resources on the pod is a newer field behind a feature gate. Where it is enabled the class is computed from it instead of from the containers, so the answer below may not be the one the cluster reaches.",
        fix: "Check status.qosClass on a running pod when the pod-level resources feature is enabled on that cluster.",
      });
    }

    if (pod.qos === "BestEffort") {
      findings.push({
        id: "QOS_BESTEFFORT",
        severity: "high",
        lens: "reliability",
        title: `${where} is BestEffort`,
        resource: where,
        detail:
          "No container sets a cpu or memory request or limit above zero. The scheduler treats these pods as costing nothing and packs them anywhere, they have no memory request to stay under so they are always in the first group the kubelet evicts, and every process in them runs at oom_score_adj 1000, the most killable value on the node.",
        fix: "Set a memory request on every container, even an approximate one. That alone moves the pod out of the first eviction group.",
      });
    }

    // The headline case: the pod would have been Guaranteed if one container
    // had been finished. Reported separately for init containers because
    // "init containers count" is the part people do not expect.
    if (pod.qos === "Burstable" && pod.complete.length > 0 && pod.demoted.length > 0) {
      for (const entry of pod.demoted) {
        const initLike = entry.container.role !== "container";
        findings.push({
          id: initLike ? "QOS_INIT_DEMOTES" : "QOS_DEMOTED_BY_CONTAINER",
          severity: "high",
          lens: "reliability",
          title: `${entry.container.name} makes the whole of ${where} Burstable`,
          resource: `${where}:${entry.container.name}`,
          detail: initLike
            ? `${pod.complete.map((c) => c.name).join(", ")} would be Guaranteed. Init containers and native sidecars are counted in the pod's QoS class exactly like regular containers, so this one drags the pod down with it. A sidecar injected by a mesh or a logging agent is the usual culprit, and it is invisible in the manifest you wrote.`
            : `${pod.complete.map((c) => c.name).join(", ")} would be Guaranteed. QoS is a property of the pod and not of a container, so one container short of a limit is enough to demote all of them. There is no partial credit.`,
          fix: `Give ${entry.container.name} a CPU and a memory limit equal to its request. If it is injected rather than written, set the resources on the injecting webhook or the mesh's config.`,
          evidence: `${entry.container.name} (${entry.container.role}): ${entry.gaps.join("; ")}`,
        });
      }
    }

    if (pod.qos === "Burstable" && pod.tier === 1) {
      findings.push({
        id: "QOS_NO_MEM_REQUEST",
        severity: "high",
        lens: "reliability",
        title: `${where} is Burstable with no memory request`,
        resource: where,
        detail:
          "The kubelet's first sort key under memory pressure is whether the pod is using more memory than it requested. A pod with no memory request is over it the moment it allocates anything, so it sits in the same group as every BestEffort pod on the node. Being Burstable on CPU alone buys nothing here.",
        fix: "Set a memory request on at least one container. The number matters less than having one, because the comparison is against the request and not against the limit.",
      });
    }

    if (pod.qos === "Burstable" && pod.tier === 2 && pod.memLimit === null) {
      findings.push({
        id: "QOS_MEM_UNBOUNDED",
        severity: "medium",
        lens: "reliability",
        title: `${where} can grow past its ${formatMemory(pod.memRequest)} request without any ceiling`,
        resource: where,
        detail:
          "At least one running container has no memory limit, so the only thing that stops it is the node. The further past its request it goes, the earlier the kubelet picks it, and if the node runs out before the kubelet reacts the kernel OOM killer chooses instead, which may take a different pod entirely.",
        fix: "Set a memory limit on every container. Equal to the request is what makes the pod safe from eviction for exceeding it.",
      });
    }

    if (pod.qos === "Burstable" && pod.tier === 2 && pod.headroom && isPositive(pod.headroom)) {
      findings.push({
        id: "QOS_MEM_HEADROOM",
        severity: "low",
        lens: "reliability",
        title: `${where} may exceed its memory request by up to ${formatMemory(pod.headroom)}`,
        resource: where,
        detail: `It requests ${formatMemory(pod.memRequest)} and is allowed ${formatMemory(pod.memLimit ?? ZERO)}. Everything in that gap is unreserved, and using any of it puts the pod in the first group the kubelet evicts, ranked by how far over it is. A Burstable pod sitting under its request is not in that group at all.`,
        fix: "Either size the request for what it actually uses, so the headroom is genuine burst, or close the gap and take the request as the real number.",
      });
    }

    if (pod.qos === "Guaranteed" && !pod.integerCpu) {
      findings.push({
        id: "QOS_GUARANTEED_FRACTIONAL_CPU",
        severity: "info",
        lens: "reliability",
        title: `${where} is Guaranteed but will not get exclusive CPUs`,
        resource: where,
        detail:
          "Exclusive CPU assignment under the static CPU manager policy needs a Guaranteed pod whose CPU limits are whole numbers of cores. A fractional limit anywhere in the pod means every container stays in the shared pool, so the latency benefit people set Guaranteed for is not there.",
        fix: "Round the CPU request and limit to whole cores on every container if exclusive CPUs are the goal. If they are not, this costs nothing.",
      });
    }

    if (pod.qos === "Guaranteed" && pod.integerCpu) {
      findings.push({
        id: "QOS_GUARANTEED_EXCLUSIVE_CPU",
        severity: "info",
        lens: "reliability",
        title: `${where} is eligible for exclusive CPUs`,
        resource: where,
        detail:
          "Guaranteed, with whole-core CPU limits. On a node started with --cpu-manager-policy=static these containers are pinned to dedicated cores and nothing else is scheduled onto them. That is the one performance reason to want Guaranteed rather than a well-sized Burstable pod; every other effect of the class is about who dies first.",
        fix: "Nothing to change. It only takes effect on nodes running the static policy, which is not the default.",
      });
    }

    if (pod.evictionExempt) {
      findings.push({
        id: "QOS_CRITICAL_PRIORITY",
        severity: "info",
        lens: "reliability",
        title: `${where} is ${pod.priorityClassName} and the kubelet will not evict it`,
        resource: where,
        detail:
          "Node-pressure eviction skips critical pods entirely, whatever their QoS class. The kernel does not: if the node runs out of memory before the kubelet has reclaimed any, the OOM killer still chooses by oom_score_adj, and a critical BestEffort pod scores 1000 like any other.",
        fix: "Set requests and limits anyway. The priority class protects it from the kubelet, not from the kernel.",
      });
    }

    // Faithful to the kubelet, which sums per resource before comparing. Worth
    // saying out loud, because the pod is Guaranteed for a reason no reviewer
    // reading one container at a time would arrive at.
    if (pod.qos === "Guaranteed" && pod.demoted.length === 0) {
      const mismatched = pod.containers.filter((c) => gapsOf(c).length > 0);
      if (mismatched.length > 0) {
        findings.push({
          id: "QOS_AGGREGATE_MATCH",
          severity: "low",
          lens: "reliability",
          title: `${where} is Guaranteed on the totals, not container by container`,
          resource: where,
          detail:
            "The kubelet adds up requests and limits per resource across the whole pod and compares the totals, so containers whose own requests and limits differ can still come out Guaranteed when the sums agree. It is a real result and a fragile one: editing either container by itself changes the class.",
          fix: "Make each container's request equal its own limit, so the class does not depend on two errors cancelling.",
          evidence: mismatched.map((c) => `${c.name}: ${gapsOf(c).join("; ")}`).join("\n"),
        });
      }
    }
  }

  findings.push({
    id: "QOS_IMMUTABLE",
    severity: "info",
    lens: "reliability",
    title: "A pod's QoS class is fixed once it is admitted",
    resource: "every pod here",
    detail:
      "The kubelet computes the class at admission and writes it to status.qosClass. There is no field to patch and no annotation to set, and in-place resource resize refuses any change that would move the pod between classes. Changing the class means replacing the pod.",
    fix: "Edit the pod template and roll the workload. kubectl get pod -o jsonpath='{.status.qosClass}' reads back what the cluster decided.",
  });

  // --- the panel -----------------------------------------------------------

  const ordered = [...pods].sort(tierSort);
  const counts = {
    Guaranteed: pods.filter((p) => p.qos === "Guaranteed").length,
    Burstable: pods.filter((p) => p.qos === "Burstable").length,
    BestEffort: pods.filter((p) => p.qos === "BestEffort").length,
  };

  const lines: string[] = [
    `${pods.length} workload${pods.length === 1 ? "" : "s"}: ${counts.Guaranteed} Guaranteed, ${counts.Burstable} Burstable, ${counts.BestEffort} BestEffort`,
    "",
    "  EVICTION ORDER under node memory pressure, first to last",
    "",
  ];

  ordered.forEach((pod, index) => {
    lines.push(
      `  ${index + 1}. ${podLabel(pod)}  x${pod.replicas} pod${pod.replicas === 1 ? "" : "s"}${pod.evictionExempt ? "  [exempt: the kubelet will not evict it]" : ""}`,
    );
    lines.push(`       class     ${pod.qos}`);
    lines.push(`       because   ${pod.reason}`);
    lines.push(`       eviction  tier ${pod.tier} of 4: ${TIER_LABEL[pod.tier]}`);
    lines.push(
      `       memory    request ${isPositive(pod.memRequest) ? formatMemory(pod.memRequest) : "none"}, limit ${
        pod.memLimit === null ? "none (the ceiling is the node)" : formatMemory(pod.memLimit)
      }`,
    );

    for (const container of pod.containers) {
      const role =
        container.role === "sidecar"
          ? "sidecar"
          : container.role === "init"
            ? "init"
            : "container";
      lines.push(
        `       ${container.name} (${role})  cpu ${container.cpu.requestText ?? "-"}/${container.cpu.limitText ?? "-"}  mem ${container.memory.requestText ?? "-"}/${container.memory.limitText ?? "-"}  oom_score_adj ${oomScore(pod, container)}`,
      );
    }
    lines.push("");
  });

  // --- the picture ---------------------------------------------------------
  //
  // A ranking is a shape: which of these dies first, and how much of the fleet
  // is standing in the dangerous end of the queue. Segments are sized by pod
  // count, so a scaled-to-zero Deployment contributes nothing and is filtered
  // out rather than drawn as an empty labelled block.

  const segments: DiagramSegment[] = ordered
    .filter((pod) => pod.replicas > 0)
    .map((pod) => ({
      label: `${pod.name} x${pod.replicas}`,
      size: Math.max(0, pod.replicas),
      tone: pod.evictionExempt ? ("free" as DiagramTone) : TIER_TONE[pod.tier],
      title: `${podLabel(pod)}: ${pod.qos}, tier ${pod.tier} of 4, ${TIER_LABEL[pod.tier]}${
        pod.evictionExempt ? ", exempt from kubelet eviction" : ""
      }`,
    }))
    .filter((segment) => segment.size > 0);

  const tiersPresent = [...new Set(ordered.map((pod) => pod.tier))].sort();
  const legend = [
    ...tiersPresent.map((tier) => ({
      label: `${tier}. ${TIER_LABEL[tier]}`,
      tone: TIER_TONE[tier],
    })),
    ...(ordered.some((pod) => pod.evictionExempt)
      ? [{ label: "exempt from kubelet eviction", tone: "free" as DiagramTone }]
      : []),
  ];

  const totalPods = ordered.reduce((sum, pod) => sum + pod.replicas, 0);

  const diagram: Diagram | undefined =
    segments.length >= 2
      ? {
          start: "evicted first",
          end: "evicted last",
          segments,
          legend,
          caption:
            "Each block is one workload, as wide as the number of pods it runs. The kubelet's first question is whether a pod is using more memory than it requested, so everything without a memory request is at the left-hand end and Guaranteed is at the right. Within a group it sorts by pod priority and then by how far over the request the pod actually is, and neither of those is in a manifest, so the order inside a group here is by how far each pod is allowed to go over.",
        }
      : undefined;

  // The headline pod is the first one the kubelet would actually pick, so an
  // exempt pod at the front of the queue is not it.
  const worst = ordered.find((pod) => !pod.evictionExempt);
  const highs = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;

  return {
    verdict: {
      ok: highs === 0,
      title:
        pods.length === 1
          ? `${podLabel(pods[0])} is ${pods[0].qos}`
          : `${counts.Guaranteed} Guaranteed, ${counts.Burstable} Burstable, ${counts.BestEffort} BestEffort`,
      detail:
        pods.length === 1
          ? `Because ${pods[0].reason}. ${
              pods[0].evictionExempt
                ? "Its priority class exempts it from kubelet eviction, though not from the kernel OOM killer."
                : `Under node memory pressure it is in tier ${pods[0].tier} of 4: ${TIER_LABEL[pods[0].tier]}.`
            }`
          : `Across ${totalPods} pod${totalPods === 1 ? "" : "s"}. ${
              worst ? `${podLabel(worst)} is first in line when a node runs short of memory: ${TIER_LABEL[worst.tier]}.` : ""
            } The class is computed by the kubelet from every container in the pod and cannot be set or patched.`,
    },
    findings,
    diagram,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Class, cause and eviction order",
    formattedApply: false,
    formattedNote:
      "Requests and limits are compared numerically, so 1 and 1000m are equal and 1Gi and 1G are not. Init containers and native sidecars count towards the class; for the pod's memory request the running containers are summed and the largest single init container is the floor. oom_score_adj for a Burstable container is worked out per container from its own memory request against the node's capacity, which is not in a manifest, so a 16 GiB node is used to put a number on it. Static pods cannot be recognised from a manifest, and they are exempt from kubelet eviction in the same way a critical priority class is.",
  };
};
