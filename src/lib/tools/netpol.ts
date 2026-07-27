// Kubernetes NetworkPolicy: what can actually reach what.
//
// NetworkPolicies are the hardest Kubernetes object to reason about from the
// YAML, for three reasons that compound. They are allow-only with no deny, so
// you reason about unions rather than rules in order. They are additive across
// every policy that selects a pod, so no single document tells you the answer.
// And the moment any policy selects a pod, that pod flips from allow-all to
// deny-all for that direction — which means adding a policy to permit one thing
// silently forbids everything else.
//
// That last property is why a NetworkPolicy so often takes down a service that
// nothing in the policy mentions.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";
import type { Diagram, DiagramTrack } from "./diagram";

interface Selector {
  matchLabels?: Record<string, string>;
  matchExpressions?: unknown[];
}

interface Peer {
  podSelector?: Selector;
  namespaceSelector?: Selector;
  ipBlock?: { cidr?: string; except?: string[] };
}

interface RuleSet {
  from?: Peer[];
  to?: Peer[];
  ports?: Array<{ port?: unknown; protocol?: string; endPort?: number }>;
}

interface Policy {
  name: string;
  namespace: string;
  selector: Selector;
  types: string[];
  ingress: RuleSet[];
  egress: RuleSet[];
}

const describeSelector = (selector: Selector | undefined): string => {
  if (selector === undefined) return "(absent)";
  const labels = selector.matchLabels ?? {};
  const keys = Object.keys(labels);
  const expressions = Array.isArray(selector.matchExpressions)
    ? selector.matchExpressions.length
    : 0;

  if (keys.length === 0 && expressions === 0) return "everything";
  const parts = keys.map((k) => `${k}=${labels[k]}`);
  if (expressions > 0) parts.push(`${expressions} expression${expressions === 1 ? "" : "s"}`);
  return parts.join(", ");
};

const describePeer = (peer: Peer): string => {
  if (peer.ipBlock?.cidr) {
    const except = peer.ipBlock.except?.length
      ? ` except ${peer.ipBlock.except.join(", ")}`
      : "";
    return `IPs ${peer.ipBlock.cidr}${except}`;
  }

  const pod = peer.podSelector ? describeSelector(peer.podSelector) : null;
  const ns = peer.namespaceSelector ? describeSelector(peer.namespaceSelector) : null;

  // An empty podSelector inside a peer means every pod in the matched
  // namespaces; an absent namespaceSelector means the policy's own namespace.
  if (pod && ns) return `pods [${pod}] in namespaces [${ns}]`;
  if (ns) return `any pod in namespaces [${ns}]`;
  if (pod) return `pods [${pod}] in the same namespace`;
  return "nothing (empty peer)";
};

const describePorts = (ports: RuleSet["ports"]): string => {
  if (!ports || ports.length === 0) return "all ports";
  return ports
    .map((p) => {
      const proto = (p.protocol ?? "TCP").toUpperCase();
      const port = p.port === undefined ? "any" : String(p.port);
      return p.endPort ? `${proto} ${port}-${p.endPort}` : `${proto} ${port}`;
    })
    .join(", ");
};

export const analyzeNetworkPolicies = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to resolve",
        detail:
          "Paste your NetworkPolicies. Because they are additive, paste every policy in the namespace rather than one — a single document cannot tell you what a pod can reach.",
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

  const policies: Policy[] = docs
    .filter((d) => String(d.kind ?? "") === "NetworkPolicy")
    .map((d) => {
      const spec = d.spec ?? {};
      const declared = Array.isArray(spec.policyTypes) ? spec.policyTypes.map(String) : [];
      // When policyTypes is omitted it is inferred: Ingress always, and Egress
      // only if egress rules are present. Getting this wrong is the single most
      // common NetworkPolicy misreading.
      const types =
        declared.length > 0
          ? declared
          : ["Ingress", ...(Array.isArray(spec.egress) && spec.egress.length > 0 ? ["Egress"] : [])];

      return {
        name: String(d.metadata?.name ?? "(unnamed)"),
        namespace: String(d.metadata?.namespace ?? "default"),
        selector: spec.podSelector ?? {},
        types,
        ingress: Array.isArray(spec.ingress) ? spec.ingress : [],
        egress: Array.isArray(spec.egress) ? spec.egress : [],
      };
    });

  if (policies.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No NetworkPolicies found",
        detail: "Nothing here has kind: NetworkPolicy. Paste them separated by --- if they are in one file.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];

  for (const policy of policies) {
    const target = describeSelector(policy.selector);
    const id = `${policy.namespace}/${policy.name}`;
    const selectsAll = target === "everything";

    lines.push(
      `${id}`,
      `  selects: ${selectsAll ? "EVERY pod in the namespace" : `pods with ${target}`}`,
      `  types:   ${policy.types.join(", ")}`,
      "",
    );

    for (const direction of ["Ingress", "Egress"] as const) {
      if (!policy.types.includes(direction)) continue;

      const rules = direction === "Ingress" ? policy.ingress : policy.egress;
      const key = direction === "Ingress" ? "from" : "to";

      if (rules.length === 0) {
        lines.push(`  ${direction.toLowerCase()}: DENY ALL (the type is set with no rules)`, "");
        findings.push({
          id: "NETPOL_DENY_ALL",
          severity: "info",
          lens: "security",
          title: `${id} denies all ${direction.toLowerCase()} for ${selectsAll ? "every pod in the namespace" : target}`,
          resource: id,
          detail:
            direction === "Ingress"
              ? "Declaring the type with no rules is the deliberate default-deny pattern, and it is the right baseline. Every pod it selects now accepts nothing unless another policy allows it."
              : "Default-deny egress. Note that this also blocks DNS, so unless another policy allows UDP 53 to kube-dns, every name lookup in these pods fails and the symptom looks like everything being broken rather than a network policy.",
          fix:
            direction === "Egress"
              ? "Pair it with a policy allowing UDP and TCP 53 to the kube-system DNS pods."
              : "Nothing to fix. Add narrow allow policies alongside it.",
        });
        continue;
      }

      for (const rule of rules) {
        const peers = (rule[key] ?? []) as Peer[];
        const ports = describePorts(rule.ports);

        if (peers.length === 0) {
          lines.push(`  ${direction.toLowerCase()}: from ANYWHERE on ${ports}`, "");
          findings.push({
            id: "NETPOL_ALLOW_ALL_PEERS",
            severity: "high",
            lens: "security",
            title: `${id} allows ${direction.toLowerCase()} from anywhere`,
            resource: id,
            detail: `A rule with no ${key} block matches every source, including outside the cluster. Combined with ${ports}, this policy is close to having no policy at all for the pods it selects.`,
            fix: `Add a ${key} block naming the pods or namespaces that genuinely need this.`,
          });
          continue;
        }

        for (const peer of peers) {
          lines.push(`  ${direction.toLowerCase()}: ${describePeer(peer)}  on ${ports}`);

          if (peer.ipBlock?.cidr === "0.0.0.0/0" && !peer.ipBlock.except?.length) {
            findings.push({
              id: "NETPOL_WORLD_CIDR",
              severity: "high",
              lens: "security",
              title: `${id} allows ${direction.toLowerCase()} to or from 0.0.0.0/0`,
              resource: id,
              detail:
                "That is the whole internet, and for egress it also covers the cluster's own pod and node networks and the cloud metadata endpoint at 169.254.169.254 — which is a credential source on every major provider.",
              fix: "Narrow the CIDR, and at minimum add 169.254.169.254/32 to the except list.",
            });
          }

          if (
            direction === "Egress" &&
            peer.ipBlock?.cidr &&
            /^0\.0\.0\.0\/0$/.test(peer.ipBlock.cidr) === false &&
            !peer.ipBlock.except?.some((e) => e.startsWith("169.254.169.254"))
          ) {
            // Only worth saying when the range actually contains it.
            if (/^169\.254\./.test(peer.ipBlock.cidr) || peer.ipBlock.cidr === "0.0.0.0/0") {
              findings.push({
                id: "NETPOL_METADATA",
                severity: "high",
                lens: "security",
                title: `${id} permits egress to the cloud metadata endpoint`,
                resource: id,
                detail:
                  "169.254.169.254 serves instance credentials on AWS, Azure and GCP. A pod that can reach it can often assume the node's role, which is usually far more privileged than the workload.",
                fix: "Exclude 169.254.169.254/32, and use IRSA, workload identity or pod identity instead of node credentials.",
              });
            }
          }

          if (peer.namespaceSelector && Object.keys(peer.namespaceSelector).length === 0) {
            findings.push({
              id: "NETPOL_ALL_NAMESPACES",
              severity: "medium",
              lens: "security",
              title: `${id} allows ${direction.toLowerCase()} from every namespace`,
              resource: id,
              detail:
                "An empty namespaceSelector matches all namespaces, which is easy to confuse with an absent one — and an absent namespaceSelector means only the policy's own namespace. The two look almost identical and mean opposite things.",
              fix: "Name the namespaces with matchLabels, using the kubernetes.io/metadata.name label that every namespace carries.",
            });
          }
        }
        lines.push("");
      }
    }
  }

  // --- cross-cutting checks -------------------------------------------------

  const namespaces = new Set(policies.map((p) => p.namespace));
  for (const namespace of namespaces) {
    const inNs = policies.filter((p) => p.namespace === namespace);

    const hasEgressPolicy = inNs.some((p) => p.types.includes("Egress"));
    const allowsDns = inNs.some(
      (p) =>
        p.types.includes("Egress") &&
        p.egress.some((rule) =>
          (rule.ports ?? []).some((port) => String(port.port) === "53" || port.port === 53),
        ),
    );

    if (hasEgressPolicy && !allowsDns) {
      findings.push({
        id: "NETPOL_NO_DNS",
        severity: "critical",
        lens: "reliability",
        title: `Namespace ${namespace} restricts egress but nothing allows DNS`,
        resource: namespace,
        detail:
          "Once any policy applies Egress to a pod, everything not explicitly allowed is dropped — including UDP 53 to kube-dns. Name resolution fails, so every outbound connection fails at lookup rather than at connect, and the errors point at the application rather than at the policy. This is the most common way a NetworkPolicy breaks a working service.",
        fix: "Add an egress rule allowing UDP and TCP port 53 to the kube-system namespace, or to pods labelled k8s-app=kube-dns.",
      });
    }

    const catchAll = inNs.filter((p) => describeSelector(p.selector) === "everything");
    if (catchAll.length === 0) {
      findings.push({
        id: "NETPOL_NO_DEFAULT_DENY",
        severity: "medium",
        lens: "security",
        title: `Namespace ${namespace} has no default-deny policy`,
        resource: namespace,
        detail:
          "Policies only affect pods they select. Any pod in this namespace that no policy selects still accepts traffic from everywhere, so the protection here is per-pod rather than namespace-wide, and a new deployment without the right labels is unprotected by default.",
        fix: "Add a policy with an empty podSelector and policyTypes: [Ingress, Egress] as the baseline, then allow what is needed on top.",
      });
    }
  }

  // --- the picture ----------------------------------------------------------
  // One lane per policy, marks for each direction it governs. This is a map of
  // which policies cover which directions, which is the thing you cannot hold
  // in your head once there are more than about four documents.

  const rows: DiagramTrack[] = policies.map((policy) => {
    const spans: DiagramTrack["spans"] = [];
    if (policy.types.includes("Ingress")) {
      spans.push({
        start: 0,
        size: 1,
        tone: policy.ingress.length === 0 ? "violet" : "sky",
        title:
          policy.ingress.length === 0
            ? "Ingress: default deny (type set, no rules)"
            : `Ingress: ${policy.ingress.length} rule${policy.ingress.length === 1 ? "" : "s"}`,
      });
    }
    if (policy.types.includes("Egress")) {
      spans.push({
        start: 1,
        size: 1,
        tone: policy.egress.length === 0 ? "violet" : "brand",
        title:
          policy.egress.length === 0
            ? "Egress: default deny (type set, no rules)"
            : `Egress: ${policy.egress.length} rule${policy.egress.length === 1 ? "" : "s"}`,
      });
    }
    return { label: `${policy.name}`, spans };
  });

  const diagram: Diagram = {
    start: "ingress",
    end: "egress",
    segments: [],
    tracks: { axisStart: 0, axisSize: 2, rows },
    legend: [
      { label: "Ingress rules", tone: "sky" },
      { label: "Egress rules", tone: "brand" },
      { label: "Default deny", tone: "violet" },
    ],
    caption:
      "One lane per policy, showing which directions it governs. A pod is denied in a direction as soon as any policy selecting it declares that type — so a gap here is not an absence of restriction, it is an absence of allowance.",
  };

  const critical = findings.filter((f) => f.severity === "critical").length;

  return {
    verdict: {
      ok: critical === 0,
      title: `${policies.length} polic${policies.length === 1 ? "y" : "ies"} across ${namespaces.size} namespace${namespaces.size === 1 ? "" : "s"}`,
      detail:
        critical > 0
          ? "At least one of these will break traffic that currently works. NetworkPolicies are additive and allow-only, so the effect of a set is the union of its allowances and nothing else."
          : "Resolved from what you pasted. Because policies are additive, a pod's real reachability is the union of every policy selecting it — including any not in this input.",
    },
    findings,
    diagram,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Policies, resolved",
    formattedNote:
      "An absent namespaceSelector means the policy's own namespace; an empty one means every namespace. An absent policyTypes is inferred as Ingress, plus Egress only when egress rules are present.",
    formattedApply: false,
  };
};
