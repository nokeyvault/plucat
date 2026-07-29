// Five smaller Kubernetes tools that share no logic and do share this file, the
// way `kafka-convert.ts` holds five small exact tools.
//
//   testNodeAffinity      which nodes a pod can land on, and why the rest cannot
//   planClusterCidrs      pod and service CIDR sizing, and the per-node ceiling
//   estimateClusterCost   at the visitor's own rates, never a bundled price table
//   encodeK8sSecret       the counterpart to the decoder, with the warning
//   checkApiVersions      a manifest against a target cluster version

import type { AnalysisResult, Finding } from "./findings";
import { parseYaml } from "./yaml-lint";
import { parseCidr, toIp } from "./cidr";
import { REMOVED_BY_VERSION, apiVersionFor } from "../../data/k8s-api-versions";

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// ---------------------------------------------------------------------------
// 1. Node affinity tester
// ---------------------------------------------------------------------------

export interface NodeSpec {
  name: string;
  labels: Record<string, string>;
}

/**
 * Parse `node-1: kubernetes.io/os=linux,topology.kubernetes.io/zone=a` per line.
 *
 * A line format rather than YAML because the input is a list of nodes with
 * labels, and expressing that as YAML costs four lines per node for no gain.
 */
export const parseNodes = (source: string): NodeSpec[] => {
  const nodes: NodeSpec[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim();
    const labels: Record<string, string> = {};
    for (const pair of line.slice(colon + 1).split(",")) {
      const eq = pair.indexOf("=");
      if (eq === -1) {
        const key = pair.trim();
        if (key !== "") labels[key] = "";
        continue;
      }
      labels[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
    nodes.push({ name, labels });
  }
  return nodes;
};

interface Requirement {
  key: string;
  operator: string;
  values: string[];
}

const matchRequirement = (node: NodeSpec, requirement: Requirement): { ok: boolean; why: string } => {
  const present = requirement.key in node.labels;
  const actual = node.labels[requirement.key];

  switch (requirement.operator) {
    case "In":
      return present && requirement.values.includes(actual!)
        ? { ok: true, why: `${requirement.key}=${actual} is in the list` }
        : { ok: false, why: present ? `${requirement.key}=${actual} is not in [${requirement.values.join(", ")}]` : `has no ${requirement.key} label` };
    case "NotIn":
      return !present || !requirement.values.includes(actual!)
        ? { ok: true, why: present ? `${requirement.key}=${actual} is not in the excluded list` : `has no ${requirement.key} label, which NotIn treats as a match` }
        : { ok: false, why: `${requirement.key}=${actual} is excluded` };
    case "Exists":
      return present
        ? { ok: true, why: `has ${requirement.key}` }
        : { ok: false, why: `has no ${requirement.key} label` };
    case "DoesNotExist":
      return !present
        ? { ok: true, why: `has no ${requirement.key}, as required` }
        : { ok: false, why: `has ${requirement.key}=${actual}` };
    case "Gt":
    case "Lt": {
      if (!present) return { ok: false, why: `has no ${requirement.key} label` };
      const left = Number(actual);
      const right = Number(requirement.values[0]);
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        return { ok: false, why: `${requirement.key}=${actual} is not an integer, and ${requirement.operator} compares integers only` };
      }
      const holds = requirement.operator === "Gt" ? left > right : left < right;
      return holds
        ? { ok: true, why: `${actual} ${requirement.operator === "Gt" ? ">" : "<"} ${right}` }
        : { ok: false, why: `${actual} is not ${requirement.operator === "Gt" ? ">" : "<"} ${right}` };
    }
    default:
      return { ok: false, why: `\`${requirement.operator}\` is not an operator node affinity accepts` };
  }
};

const readRequirements = (raw: unknown): Requirement[] => {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const item = asRecord(entry);
    return {
      key: String(item.key ?? ""),
      operator: String(item.operator ?? "In"),
      values: Array.isArray(item.values) ? item.values.map((v) => String(v)) : [],
    };
  });
};

export interface AffinityInput {
  nodes: string;
  pod: string;
}

export const testNodeAffinity = (input: AffinityInput): AnalysisResult => {
  const nodes = parseNodes(input.nodes);
  if (nodes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No nodes described",
        detail: "One node per line: `node-1: kubernetes.io/os=linux,topology.kubernetes.io/zone=eu-west-1a`.",
      },
      findings: [],
    };
  }

  const parsed = parseYaml(input.pod);
  if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

  const doc = asRecord(parsed.documents[0]);
  // Accept a bare pod spec, a Pod, or a workload with a template.
  const spec =
    asRecord(asRecord(asRecord(doc.spec).template).spec).affinity !== undefined ||
    asRecord(asRecord(asRecord(doc.spec).template).spec).nodeSelector !== undefined
      ? asRecord(asRecord(doc.spec).template).spec
      : doc.spec !== undefined
        ? doc.spec
        : doc;

  const podSpec = asRecord(spec);
  const nodeSelector = asRecord(podSpec.nodeSelector);
  const nodeAffinity = asRecord(asRecord(podSpec.affinity).nodeAffinity);

  const required = asRecord(nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution);
  const preferred = Array.isArray(nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution)
    ? nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution
    : [];

  const terms = Array.isArray(required.nodeSelectorTerms) ? required.nodeSelectorTerms : [];
  const findings: Finding[] = [];
  const lines: string[] = [];
  const eligible: string[] = [];

  for (const node of nodes) {
    const reasons: string[] = [];
    let ok = true;

    // nodeSelector is equality only, and it is ANDed with node affinity.
    for (const [key, value] of Object.entries(nodeSelector)) {
      const actual = node.labels[key];
      if (actual !== String(value)) {
        ok = false;
        reasons.push(`nodeSelector ${key}=${value} but node ${actual === undefined ? "has no such label" : `has ${key}=${actual}`}`);
      }
    }

    // nodeSelectorTerms are ORed; matchExpressions inside one are ANDed.
    if (terms.length > 0) {
      const termResults = terms.map((rawTerm) => {
        const term = asRecord(rawTerm);
        const expressions = readRequirements(term.matchExpressions);
        const fields = readRequirements(term.matchFields);
        const all = [...expressions, ...fields];
        const failures = all
          .map((requirement) => ({ requirement, result: matchRequirement(node, requirement) }))
          .filter((r) => !r.result.ok);
        return { ok: failures.length === 0, failures };
      });

      if (!termResults.some((t) => t.ok)) {
        ok = false;
        const first = termResults[0]!;
        for (const failure of first.failures) {
          reasons.push(`affinity: ${failure.result.why}`);
        }
      }
    }

    // Preferred rules never exclude. Score them so the ordering is visible.
    let score = 0;
    const preferredHits: string[] = [];
    for (const rawEntry of preferred) {
      const entry = asRecord(rawEntry);
      const weight = Number(entry.weight) || 0;
      const term = asRecord(entry.preference);
      const requirements = [...readRequirements(term.matchExpressions), ...readRequirements(term.matchFields)];
      const matches = requirements.every((r) => matchRequirement(node, r).ok);
      if (matches && requirements.length > 0) {
        score += weight;
        preferredHits.push(`+${weight}`);
      }
    }

    if (ok) eligible.push(node.name);
    lines.push(
      `${ok ? "ELIGIBLE" : "excluded"}  ${node.name.padEnd(20)} ${ok && preferred.length > 0 ? `score ${score} ${preferredHits.join(" ")}` : reasons[0] ?? ""}`,
    );
    for (const reason of reasons.slice(1)) lines.push(`${" ".repeat(30)}${reason}`);
  }

  if (eligible.length === 0) {
    findings.push(finding(
      "NA001", "critical", "reliability",
      "No node satisfies the required rules, so this pod stays Pending",
      "(scheduling)",
      "A required rule that matches nothing is not an error at apply time: the pod is accepted and never scheduled, and the only symptom is Pending with a FailedScheduling event.",
      "Relax a required rule, or label a node to match. `kubectl get nodes --show-labels` shows what is actually there.",
    ));
  }

  // The preferred trap, which is the whole reason this page is worth having.
  if (preferred.length > 0) {
    const anyPreferredMatches = nodes.some((node) =>
      preferred.some((rawEntry) => {
        const term = asRecord(asRecord(rawEntry).preference);
        const requirements = [...readRequirements(term.matchExpressions), ...readRequirements(term.matchFields)];
        return requirements.length > 0 && requirements.every((r) => matchRequirement(node, r).ok);
      }),
    );
    if (!anyPreferredMatches) {
      findings.push(finding(
        "NA002", "high", "reliability",
        "No node matches any preferred rule, and the pod schedules anyway",
        "preferredDuringScheduling",
        "A preferred rule is a scoring hint, not a constraint. When nothing matches it, every node scores the same from it and the pod lands wherever the rest of the scheduler decides. That is the intended behaviour and it is why a preferred rule cannot be relied on for placement.",
        "If the placement actually matters, make it a required rule. If it is genuinely a preference, nothing is wrong here.",
      ));
    }
  }

  if (terms.length === 0 && Object.keys(nodeSelector).length === 0 && preferred.length === 0) {
    findings.push(finding(
      "NA003", "info", "reliability",
      "This pod has no node constraints at all",
      "(scheduling)",
      "Every node that is schedulable and has room is eligible. Taints still apply and are a separate mechanism: the taint and toleration tester on this site covers those.",
      "Nothing to fix if that is intended.",
    ));
  }

  return {
    verdict: {
      ok: eligible.length > 0,
      title:
        eligible.length === 0
          ? `No eligible node out of ${nodes.length}`
          : `${eligible.length} of ${nodes.length} node${nodes.length === 1 ? "" : "s"} eligible`,
      detail:
        "Required rules exclude; preferred rules only score. Terms are ORed and the expressions inside one term are ANDed, which is the part that reads backwards from most selector syntax. Taints are a separate mechanism and are not considered here.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Node by node",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Pod and service CIDR calculator
// ---------------------------------------------------------------------------

export interface CidrPlanInput {
  podCidr: string;
  serviceCidr: string;
  nodeCidrMaskSize: number;
  nodes: number;
}

export const planClusterCidrs = (input: CidrPlanInput): AnalysisResult => {
  const pod = parseCidr(input.podCidr.trim(), 1);
  const service = parseCidr(input.serviceCidr.trim(), 1);
  const findings: Finding[] = [];

  if (typeof pod === "string") {
    return { verdict: { ok: false, title: "The pod CIDR is not valid", detail: pod }, findings: [] };
  }
  if (typeof service === "string") {
    return { verdict: { ok: false, title: "The service CIDR is not valid", detail: service }, findings: [] };
  }

  const mask = Math.round(input.nodeCidrMaskSize);
  const nodes = Math.max(1, Math.round(input.nodes));

  if (mask <= pod.prefix) {
    findings.push(finding(
      "CP001", "critical", "validity",
      `A /${mask} per node does not fit inside a /${pod.prefix} pod CIDR`,
      "nodeCidrMaskSize",
      "Each node is carved a slice of the pod CIDR, so the per-node mask has to be longer than the cluster's. kube-controller-manager refuses to start otherwise.",
      `Use a per-node mask longer than /${pod.prefix}, or widen the pod CIDR.`,
    ));
    return {
      verdict: { ok: false, title: "The per-node mask does not fit the pod CIDR", detail: findings[0]!.detail },
      findings,
    };
  }

  const maxNodes = 2 ** (mask - pod.prefix);
  // The usable count per node: a /24 gives 256 addresses, and the network and
  // broadcast addresses are not reserved for pod IPs the way they are on a
  // subnet, but kubelet's maxPods is the real cap in practice.
  const addressesPerNode = 2 ** (32 - mask);
  const podsPerNode = addressesPerNode - 2;
  const serviceCount = 2 ** (32 - service.prefix) - 2;

  if (nodes > maxNodes) {
    findings.push(finding(
      "CP002", "critical", "cost",
      `A /${pod.prefix} pod CIDR with a /${mask} per node caps the cluster at ${maxNodes.toLocaleString()} nodes`,
      "podCIDR",
      `You asked for ${nodes.toLocaleString()}. The pod CIDR is fixed at cluster creation on every managed distribution and most self-managed ones, so this is a wall rather than a setting: passing it means building a new cluster.`,
      `Either widen the pod CIDR, or lengthen the per-node mask. A /${mask + 1} per node doubles the node ceiling to ${(maxNodes * 2).toLocaleString()} and halves the pods per node to ${(2 ** (32 - mask - 1) - 2).toLocaleString()}.`,
    ));
  }

  if (podsPerNode < 110) {
    findings.push(finding(
      "CP003", "high", "reliability",
      `A /${mask} per node gives ${podsPerNode} pod addresses, below kubelet's default maxPods of 110`,
      "nodeCidrMaskSize",
      "kubelet defaults to 110 pods per node. When the per-node CIDR holds fewer addresses than that, the node runs out of pod IPs before it runs out of its pod limit, and new pods fail with a CNI address allocation error rather than with anything that names the CIDR.",
      `Use a /${32 - Math.ceil(Math.log2(112))} or shorter per node, or lower kubelet's maxPods to ${podsPerNode} so the two agree.`,
    ));
  }

  // The overlap check, which is the failure that produces the strangest symptoms.
  // `network` is already the masked integer on this model, so there is nothing
  // to convert: `toInt` parses dotted quad and would be handed a number.
  const podStart = pod.network;
  const serviceStart = service.network;
  {
    const podEnd = podStart + 2 ** (32 - pod.prefix) - 1;
    const serviceEnd = serviceStart + 2 ** (32 - service.prefix) - 1;
    if (podStart <= serviceEnd && serviceStart <= podEnd) {
      findings.push(finding(
        "CP004", "critical", "reliability",
        "The pod and service CIDRs overlap",
        "(cidrs)",
        "An address can be a pod IP and a service ClusterIP at once, and which one wins depends on the order rules were programmed into the dataplane. The symptom is intermittent connection failures to one service, which is close to undiagnosable from inside the cluster.",
        "Give them disjoint ranges. They are conventionally far apart: 10.244.0.0/16 for pods and 10.96.0.0/12 for services is the kubeadm default pairing.",
      ));
    }
  }

  if (service.prefix > 24) {
    findings.push(finding(
      "CP005", "medium", "cost",
      `A /${service.prefix} service CIDR allows about ${serviceCount.toLocaleString()} services`,
      "serviceCIDR",
      "Every Service with a ClusterIP takes one address, headless Services take none, and the range cannot be changed after cluster creation on most distributions.",
      "A /16 gives roughly 65,000 and costs nothing, since these addresses are never routed outside the cluster.",
    ));
  }

  findings.push(finding(
    "CP006", "info", "reliability",
    "Both ranges are fixed at cluster creation",
    "(cidrs)",
    "Neither the pod CIDR nor the service CIDR can be changed on a running cluster on any managed distribution, and changing them on a self-managed one means recreating the control plane. This is the one sizing decision that cannot be revisited.",
    "Size for the cluster you expect in three years, not the one you are building. The addresses cost nothing.",
  ));

  const lines = [
    `pod CIDR          ${toIp(pod.network)}/${pod.prefix}`,
    `  per node        /${mask}  ->  ${addressesPerNode.toLocaleString()} addresses, ${podsPerNode.toLocaleString()} usable`,
    `  node ceiling    ${maxNodes.toLocaleString()}`,
    `  pod ceiling     ${(maxNodes * Math.min(podsPerNode, 110)).toLocaleString()}  (at kubelet's default maxPods of 110)`,
    "",
    `service CIDR      ${toIp(service.network)}/${service.prefix}`,
    `  services        ${serviceCount.toLocaleString()}`,
    "",
    `requested nodes   ${nodes.toLocaleString()}  ${nodes > maxNodes ? "OVER the ceiling" : `(${(maxNodes - nodes).toLocaleString()} spare)`}`,
  ];

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "critical").length === 0,
      title:
        nodes > maxNodes
          ? `This plan caps at ${maxNodes.toLocaleString()} nodes and you asked for ${nodes.toLocaleString()}`
          : `Room for ${maxNodes.toLocaleString()} nodes at ${Math.min(podsPerNode, 110)} pods each`,
      detail: `A /${mask} per node out of a /${pod.prefix} pod CIDR. Both ranges are fixed at cluster creation, so this is the one sizing decision that cannot be revisited later.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "The plan",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Cluster cost estimator, at the visitor's own rates
// ---------------------------------------------------------------------------

export interface CostInput {
  /** Node groups, one per line: `name, count, vcpu, gib, hourlyRate`. */
  nodes: string;
  controlPlaneHourly: number;
  requestedCpu: number;
  requestedMemoryGib: number;
  storageGib: number;
  storageMonthlyPerGib: number;
  egressGibPerMonth: number;
  egressPerGib: number;
}

const HOURS_PER_MONTH = 730;

export const estimateClusterCost = (input: CostInput): AnalysisResult => {
  interface Group { name: string; count: number; vcpu: number; gib: number; hourly: number }
  const groups: Group[] = [];

  for (const raw of input.nodes.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 5) continue;
    const group: Group = {
      name: parts[0]!,
      count: Number(parts[1]) || 0,
      vcpu: Number(parts[2]) || 0,
      gib: Number(parts[3]) || 0,
      hourly: Number(parts[4]) || 0,
    };
    if (group.count > 0) groups.push(group);
  }

  if (groups.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Describe at least one node group",
        detail:
          "One per line: `name, count, vCPU, memory GiB, hourly rate`. **There is no bundled price table here on purpose**: a price list in a static site is stale the week it ships, and a wrong number that looks authoritative is worse than no number. Take the rates from your own bill.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const nodeMonthly = groups.reduce((sum, g) => sum + g.count * g.hourly * HOURS_PER_MONTH, 0);
  const controlPlaneMonthly = input.controlPlaneHourly * HOURS_PER_MONTH;
  const storageMonthly = input.storageGib * input.storageMonthlyPerGib;
  const egressMonthly = input.egressGibPerMonth * input.egressPerGib;
  const total = nodeMonthly + controlPlaneMonthly + storageMonthly + egressMonthly;

  const totalCpu = groups.reduce((sum, g) => sum + g.count * g.vcpu, 0);
  const totalGib = groups.reduce((sum, g) => sum + g.count * g.gib, 0);

  const cpuUse = totalCpu === 0 ? 0 : input.requestedCpu / totalCpu;
  const memUse = totalGib === 0 ? 0 : input.requestedMemoryGib / totalGib;
  const binding = cpuUse >= memUse ? "CPU" : "memory";
  const utilisation = Math.max(cpuUse, memUse);

  const money = (value: number) =>
    Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "n/a";

  if (utilisation > 0 && utilisation < 0.5) {
    findings.push(finding(
      "CC001", "high", "cost",
      `Requests use ${(utilisation * 100).toFixed(0)}% of what you are paying for, and ${binding} binds first`,
      "(utilisation)",
      `${money(nodeMonthly * (1 - utilisation))} a month of node cost is carrying no requested workload. Kubernetes schedules on REQUESTS rather than on usage, so the unrequested half is unschedulable capacity rather than headroom: nothing can be placed on it.`,
      `Right-size the requests before shrinking the cluster. Under-requesting is the other failure and is worse, so measure actual usage first: the resource calculator on this site works from real numbers.`,
    ));
  }

  if (utilisation > 0.85) {
    findings.push(finding(
      "CC002", "high", "reliability",
      `Requests are at ${(utilisation * 100).toFixed(0)}% of capacity, so there is no room to lose a node`,
      "(utilisation)",
      `Losing one node means its pods have nowhere to go. With ${groups.reduce((s, g) => s + g.count, 0)} nodes, the cluster needs enough spare to absorb at least one failure and, during a rolling upgrade, one more.`,
      "Keep enough spare capacity for N+1 at minimum, and N+2 while a node pool is being rolled.",
    ));
  }

  const shares: Array<[string, number]> = [
    ["nodes", nodeMonthly],
    ["control plane", controlPlaneMonthly],
    ["storage", storageMonthly],
    ["egress", egressMonthly],
  ];
  const dominant = [...shares].sort((a, b) => b[1] - a[1])[0]!;
  if (total > 0 && dominant[1] / total > 0.6) {
    findings.push(finding(
      "CC003", "info", "cost",
      `${dominant[0]} is ${((dominant[1] / total) * 100).toFixed(0)}% of the bill`,
      dominant[0],
      "Worth knowing before optimising anything else: effort spent on the other categories is bounded by what they cost in total.",
      dominant[0] === "egress"
        ? "Cross-zone traffic is the usual hidden cause. Topology-aware routing keeps traffic in-zone and is a one-annotation change."
        : "Nothing to fix. This is where the money is.",
    ));
  }

  findings.push(finding(
    "CC004", "info", "cost",
    "No price table is bundled, and that is deliberate",
    "(rates)",
    "Every number above came from the rates you entered. A bundled price list in a static site is stale the week it ships and wrong for your commitments, your region and your discounts, and a wrong number that looks authoritative is worse than no number at all.",
    "Take the rates from your own bill rather than from a list price, which is what a reserved or committed-use discount makes meaningless.",
  ));

  const lines = [
    "monthly, at your rates",
    "",
    ...groups.map((g) =>
      `  ${g.name.padEnd(18)} ${String(g.count).padStart(4)} x ${money(g.hourly)}/h  = ${money(g.count * g.hourly * HOURS_PER_MONTH).padStart(12)}`,
    ),
    `  ${"control plane".padEnd(18)} ${" ".repeat(4)}   ${money(input.controlPlaneHourly)}/h  = ${money(controlPlaneMonthly).padStart(12)}`,
    `  ${"storage".padEnd(18)} ${String(input.storageGib).padStart(4)} GiB${" ".repeat(9)}= ${money(storageMonthly).padStart(12)}`,
    `  ${"egress".padEnd(18)} ${String(input.egressGibPerMonth).padStart(4)} GiB${" ".repeat(9)}= ${money(egressMonthly).padStart(12)}`,
    "",
    `  ${"TOTAL".padEnd(18)} ${" ".repeat(20)}= ${money(total).padStart(12)}`,
    "",
    `capacity      ${totalCpu} vCPU, ${totalGib} GiB`,
    `requested     ${input.requestedCpu} vCPU, ${input.requestedMemoryGib} GiB`,
    `utilisation   ${(utilisation * 100).toFixed(0)}%  (${binding} binds first)`,
  ];

  return {
    verdict: {
      ok: true,
      title: `About ${money(total)} a month at the rates you gave`,
      detail: `${money(nodeMonthly)} of that is nodes. Utilisation against requests is ${(utilisation * 100).toFixed(0)}%, and ${binding} is what binds, so that is the dimension to size against.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "The breakdown",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Secret encoder
// ---------------------------------------------------------------------------

export interface SecretInput {
  name: string;
  namespace: string;
  type: string;
  /** `key: value` per line. */
  data: string;
  stringData: boolean;
}

export const encodeK8sSecret = (input: SecretInput): AnalysisResult => {
  const entries: Array<[string, string]> = [];
  for (const raw of input.data.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    entries.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }

  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No key and value pairs",
        detail: "One `key: value` per line. Nothing you type here leaves your browser.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const badKeys = entries.filter(([key]) => !/^[-._a-zA-Z0-9]+$/.test(key));
  for (const [key] of badKeys) {
    findings.push(finding(
      "SE001", "critical", "validity",
      `\`${key}\` is not a valid Secret key`,
      key,
      "A Secret key may contain only alphanumerics, `-`, `_` and `.`. The API server rejects anything else.",
      "Rename the key.",
    ));
  }

  // The warning that has to lead, and the reason this tool was argued against.
  findings.push(finding(
    "SE900", "critical", "security",
    "base64 is encoding, not encryption",
    "(secret)",
    "Anyone who can read this manifest can read the value: `base64 -d` is the whole attack. A Secret committed to git is a credential published to everyone with repository access and to every copy of that repository, forever, including after it is deleted from the branch.",
    "Do not commit this. Use Sealed Secrets, External Secrets or your platform's own secret store, all of which put an encrypted or referenced value in git and the real one only in the cluster.",
  ));

  findings.push(finding(
    "SE901", "high", "security",
    "A Secret is not encrypted at rest by default either",
    "(cluster)",
    "Without an EncryptionConfiguration on the API server, Secrets are stored in etcd base64-encoded and nothing more. Anyone with etcd access, or an etcd backup, has every Secret in the cluster.",
    "Enable encryption at rest with a KMS provider, and check that RBAC does not grant `get secrets` more widely than intended: a ServiceAccount that can read Secrets in a namespace can read all of them.",
  ));

  if (input.stringData) {
    findings.push(finding(
      "SE002", "info", "validity",
      "`stringData` is written, so the values stay readable",
      "stringData",
      "The API server base64-encodes `stringData` on write and the stored object has `data` only. It is easier to read and review, and it is exactly as unencrypted.",
      "Nothing to fix. Use `stringData` when a human has to review the manifest.",
    ));
  }

  const encode = (value: string) => btoa(unescape(encodeURIComponent(value)));

  const lines = [
    "apiVersion: v1",
    "kind: Secret",
    "metadata:",
    `  name: ${input.name || "my-secret"}`,
    ...(input.namespace.trim() === "" ? [] : [`  namespace: ${input.namespace.trim()}`]),
    `type: ${input.type || "Opaque"}`,
    input.stringData ? "stringData:" : "data:",
    ...entries.map(([key, value]) =>
      input.stringData ? `  ${key}: ${JSON.stringify(value)}` : `  ${key}: ${encode(value)}`,
    ),
  ];

  return {
    verdict: {
      ok: badKeys.length === 0,
      title: `A Secret with ${entries.length} key${entries.length === 1 ? "" : "s"}, base64 encoded`,
      detail:
        "Encoded in your browser and nowhere else. base64 is not encryption: read the critical finding below before this goes anywhere near a repository.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Secret manifest",
    formattedNote: "Do not commit this to git. The findings below say what to do instead.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 5. API version checker
// ---------------------------------------------------------------------------

export interface ApiCheckInput {
  manifest: string;
  targetVersion: string;
}

export const checkApiVersions = (input: ApiCheckInput): AnalysisResult => {
  const parsed = parseYaml(input.manifest);
  if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

  const target = input.targetVersion.trim().replace(/^v/, "");
  const findings: Finding[] = [];
  const lines: string[] = [];
  let problems = 0;

  for (const raw of parsed.documents) {
    const doc = asRecord(raw);
    const apiVersion = String(doc.apiVersion ?? "");
    const kind = String(doc.kind ?? "");
    const name = String(asRecord(doc.metadata).name ?? "(unnamed)");
    if (apiVersion === "" || kind === "") continue;

    const correct = apiVersionFor(kind, target);
    const removal = REMOVED_BY_VERSION.find(
      (entry) => entry.apiVersion === apiVersion && entry.kinds.includes(kind),
    );

    if (removal) {
      problems += 1;
      const gone = compareVersions(target, removal.removedIn) >= 0;
      findings.push(finding(
        gone ? "AV001" : "AV002",
        gone ? "critical" : "high",
        "validity",
        gone
          ? `\`${apiVersion}\` ${kind} was removed in ${removal.removedIn}`
          : `\`${apiVersion}\` ${kind} is deprecated and goes away in ${removal.removedIn}`,
        `${kind}/${name}`,
        gone
          ? `The API server you are targeting, ${target}, does not serve this. The apply fails outright rather than warning.`
          : `It still works on ${target} and stops working on ${removal.removedIn}. ${removal.note ?? ""}`,
        removal.replacement
          ? `Change \`apiVersion\` to \`${removal.replacement}\`.${removal.note ? ` ${removal.note}` : ""}`
          : "There is no direct replacement: the object was removed rather than moved.",
      ));
      lines.push(`${gone ? "REMOVED " : "deprecated"} ${kind}/${name}  ${apiVersion} -> ${removal.replacement ?? "(none)"}`);
      continue;
    }

    if (correct && correct !== apiVersion) {
      findings.push(finding(
        "AV003", "medium", "validity",
        `\`${kind}\` is conventionally \`${correct}\` on ${target}`,
        `${kind}/${name}`,
        `\`${apiVersion}\` is not the version this table records for ${kind} on ${target}. It may still be served, since an older stable version usually is, but it is not the one a fresh manifest would use.`,
        `Use \`apiVersion: ${correct}\`.`,
      ));
      lines.push(`check      ${kind}/${name}  ${apiVersion}  (expected ${correct})`);
      continue;
    }

    lines.push(`ok         ${kind}/${name}  ${apiVersion}`);
  }

  if (lines.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No Kubernetes objects found",
        detail: "Every document needs an `apiVersion` and a `kind`.",
      },
      findings: [],
    };
  }

  findings.push(finding(
    "AV900", "info", "validity",
    "This checks apiVersion and kind, not the fields inside",
    "(manifest)",
    "A per-version field-level schema check would mean shipping megabytes of OpenAPI and being wrong whenever your cluster differs from the copy bundled here. The apiVersion half is the part that changes between releases and breaks applies, and it is checkable from a small table.",
    "For field-level validation, `kubectl apply --dry-run=server` asks your actual cluster, which is the only thing that can answer it correctly.",
  ));

  return {
    verdict: {
      ok: problems === 0,
      title:
        problems === 0
          ? `All ${lines.length} object${lines.length === 1 ? "" : "s"} use an apiVersion ${target} serves`
          : `${problems} object${problems === 1 ? "" : "s"} use an apiVersion that is deprecated or gone on ${target}`,
      detail: `Checked against Kubernetes ${target}. The table behind this comes from the upstream deprecated API migration guide.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: `Against Kubernetes ${target}`,
    formattedApply: false,
  };
};

/** Compare `1.29` style versions. Negative when `a` is older. */
export const compareVersions = (a: string, b: string): number => {
  const left = a.split(".").map((p) => Number(p) || 0);
  const right = b.split(".").map((p) => Number(p) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};
