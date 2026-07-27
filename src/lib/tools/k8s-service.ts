// Does this Service actually reach any pods?
//
// A Service whose selector matches nothing is accepted by the API server, shows
// up healthy in `kubectl get svc`, and has no endpoints. Every request to it is
// refused, and nothing in `kubectl apply` said a word. It is the most common
// wiring failure in Kubernetes and it is completely determinable from two
// manifests, which is exactly the kind of question this site should answer.
//
// The specific confusion worth encoding: a Service selector matches POD labels,
// which live at spec.template.metadata.labels. It does not match the
// Deployment's own metadata.labels, and those two are usually written to look
// identical, so copying the wrong one produces a Service that silently selects
// nothing.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";

interface ServiceDef {
  name: string;
  namespace: string;
  type: string;
  selector: Record<string, string>;
  ports: Array<{
    name?: string;
    port?: number;
    targetPort?: string | number;
    protocol?: string;
    nodePort?: number;
  }>;
}

interface WorkloadDef {
  kind: string;
  name: string;
  namespace: string;
  /** Labels on the pod template. These are what a Service selector matches. */
  podLabels: Record<string, string>;
  /** Labels on the workload object itself. A common wrong thing to copy. */
  ownLabels: Record<string, string>;
  ports: Array<{ name?: string; containerPort?: number; protocol?: string; container: string }>;
}

const WORKLOAD_KINDS = new Set([
  "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob", "Pod",
]);

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The entries of a manifest list that are actually objects.
 *
 * A bare `- ` under `containers:` or `ports:` parses to null, which is what a
 * Helm conditional renders when its branch is false. Guarding the list with
 * Array.isArray and then reading fields off the elements is what threw here.
 * The null is dropped rather than reported: a port entry that names no port
 * cannot be matched against a targetPort either way, so there is nothing to say
 * about it that answers the question this page asks.
 */
const records = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const strMap = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    }
  }
  return out;
};

const podSpecOf = (doc: Record<string, any>): Record<string, any> | null => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return doc.spec ?? null;
  if (kind === "CronJob") return doc.spec?.jobTemplate?.spec?.template?.spec ?? null;
  return doc.spec?.template?.spec ?? null;
};

const podLabelsOf = (doc: Record<string, any>): Record<string, string> => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return strMap(doc.metadata?.labels);
  if (kind === "CronJob") {
    return strMap(doc.spec?.jobTemplate?.spec?.template?.metadata?.labels);
  }
  return strMap(doc.spec?.template?.metadata?.labels);
};

/** Which selector keys this workload satisfies, and which it does not. */
const matchDetail = (
  selector: Record<string, string>,
  labels: Record<string, string>,
): { matched: string[]; missing: string[]; wrongValue: string[] } => {
  const matched: string[] = [];
  const missing: string[] = [];
  const wrongValue: string[] = [];

  for (const [key, want] of Object.entries(selector)) {
    if (!(key in labels)) missing.push(key);
    else if (labels[key] !== want) wrongValue.push(key);
    else matched.push(key);
  }
  return { matched, missing, wrongValue };
};

export const analyzeServiceWiring = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to wire up",
        detail:
          "Paste a Service and the workload it is meant to reach, separated by ---. Both are needed: a selector on its own cannot be checked against anything.",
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

  const services: ServiceDef[] = docs
    .filter((d) => String(d.kind ?? "") === "Service")
    .map((d) => ({
      name: String(d.metadata?.name ?? "(unnamed)"),
      namespace: String(d.metadata?.namespace ?? "default"),
      type: String(d.spec?.type ?? "ClusterIP"),
      selector: strMap(d.spec?.selector),
      ports: records(d.spec?.ports),
    }));

  const workloads: WorkloadDef[] = docs
    .filter((d) => WORKLOAD_KINDS.has(String(d.kind ?? "")))
    .map((d) => {
      const spec = podSpecOf(d) ?? {};
      const containers = records(spec.containers);
      return {
        kind: String(d.kind),
        name: String(d.metadata?.name ?? "(unnamed)"),
        namespace: String(d.metadata?.namespace ?? "default"),
        podLabels: podLabelsOf(d),
        ownLabels: strMap(d.metadata?.labels),
        ports: containers.flatMap((c) =>
          records(c.ports).map((p) => ({
            name: p.name ? String(p.name) : undefined,
            containerPort: typeof p.containerPort === "number" ? p.containerPort : undefined,
            protocol: p.protocol ? String(p.protocol) : "TCP",
            container: String(c.name ?? "(unnamed)"),
          })),
        ),
      };
    });

  if (services.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No Service found",
        detail:
          "Nothing here has kind: Service. Paste the Service together with the Deployment, StatefulSet or Pod it is supposed to reach.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];
  let connected = 0;

  for (const service of services) {
    const id = `Service/${service.namespace}/${service.name}`;
    lines.push(id, "-".repeat(id.length));

    if (service.type === "ExternalName") {
      lines.push("  type ExternalName: a DNS alias, no selector and no endpoints.", "");
      if (Object.keys(service.selector).length > 0) {
        findings.push({
          id: "SVC_EXTERNALNAME_SELECTOR",
          severity: "medium",
          lens: "validity",
          title: `${id} is ExternalName but has a selector`,
          resource: id,
          detail:
            "An ExternalName Service is a CNAME to an external host. The selector is ignored entirely, so its presence means somebody expected pod routing that will never happen.",
          fix: "Remove the selector, or change the type if you meant to route to pods.",
        });
      }
      continue;
    }

    if (Object.keys(service.selector).length === 0) {
      lines.push(
        "  no selector: endpoints must be managed by hand, or this is headless.",
        "",
      );
      findings.push({
        id: "SVC_NO_SELECTOR",
        severity: "info",
        lens: "validity",
        title: `${id} has no selector`,
        resource: id,
        detail:
          "A Service without a selector never gets endpoints automatically. That is deliberate when you are pointing at an external address with a hand-written EndpointSlice, and a mistake otherwise.",
        fix: "Add a selector, or confirm an EndpointSlice exists for this Service name.",
      });
      continue;
    }

    // Only workloads in the same namespace can ever be selected. A Service
    // does not reach across namespaces, which is its own common surprise.
    const sameNs = workloads.filter((w) => w.namespace === service.namespace);
    const otherNs = workloads.filter((w) => w.namespace !== service.namespace);

    const matches = sameNs.filter(
      (w) => matchDetail(service.selector, w.podLabels).missing.length === 0 &&
             matchDetail(service.selector, w.podLabels).wrongValue.length === 0,
    );

    lines.push(`  selector: ${Object.entries(service.selector).map(([k, v]) => `${k}=${v}`).join(", ")}`);

    if (matches.length === 0) {
      // The diagnosis is the product here. Find the closest workload and say
      // exactly which key is wrong rather than reporting "no match".
      const ranked = sameNs
        .map((w) => ({ w, d: matchDetail(service.selector, w.podLabels) }))
        .sort((a, b) => b.d.matched.length - a.d.matched.length);
      const best = ranked[0];

      lines.push("  MATCHES NOTHING: this Service has no endpoints.", "");

      // The killer case: the selector matches the workload's own labels but not
      // its pod template labels.
      const ownLabelMatch = sameNs.find(
        (w) =>
          matchDetail(service.selector, w.ownLabels).missing.length === 0 &&
          matchDetail(service.selector, w.ownLabels).wrongValue.length === 0,
      );

      if (ownLabelMatch) {
        findings.push({
          id: "SVC_MATCHES_WORKLOAD_NOT_POD",
          severity: "critical",
          lens: "reliability",
          title: `${id} selects the ${ownLabelMatch.kind}'s own labels, not its pods`,
          resource: id,
          detail: `The selector matches metadata.labels on ${ownLabelMatch.kind}/${ownLabelMatch.name}, but a Service selects pods, and pod labels come from spec.template.metadata.labels. Those two blocks are usually written to look the same, so copying the wrong one gives a Service with no endpoints and no error anywhere.`,
          fix: `Copy the labels from spec.template.metadata.labels on ${ownLabelMatch.kind}/${ownLabelMatch.name}, or add the missing labels to the pod template.`,
          evidence: `pod template labels: ${Object.entries(ownLabelMatch.podLabels).map(([k, v]) => `${k}=${v}`).join(", ") || "(none)"}`,
        });
      } else if (best && best.d.matched.length > 0) {
        const problems = [
          ...best.d.missing.map((k) => `${k} is absent from the pod labels`),
          ...best.d.wrongValue.map(
            (k) => `${k} is "${best.w.podLabels[k]}" on the pod but the selector wants "${service.selector[k]}"`,
          ),
        ];
        findings.push({
          id: "SVC_NEAR_MISS",
          severity: "critical",
          lens: "reliability",
          title: `${id} matches nothing: ${problems[0]}`,
          resource: id,
          detail: `${best.w.kind}/${best.w.name} satisfies ${best.d.matched.length} of ${Object.keys(service.selector).length} selector labels. A Service selector is an exact AND across every key, so one wrong value is the same as no match at all, and the result is a Service with no endpoints that returns connection refused.`,
          fix: problems.join(". ") + ".",
          evidence: `pod labels: ${Object.entries(best.w.podLabels).map(([k, v]) => `${k}=${v}`).join(", ") || "(none)"}`,
        });
      } else {
        const crossNs = otherNs.find(
          (w) => matchDetail(service.selector, w.podLabels).missing.length === 0,
        );
        findings.push({
          id: "SVC_NO_ENDPOINTS",
          severity: "critical",
          lens: "reliability",
          title: `${id} selects no pods at all`,
          resource: id,
          detail: crossNs
            ? `Nothing in namespace ${service.namespace} matches, though ${crossNs.kind}/${crossNs.name} in namespace ${crossNs.namespace} does. A Service only ever selects pods in its own namespace, so this will never connect.`
            : "No workload in this input has pod labels matching every key in the selector. The Service will exist, report healthy, and refuse every connection.",
          fix: crossNs
            ? `Move the Service into namespace ${crossNs.namespace}, or use an ExternalName Service pointing at the other namespace's DNS name.`
            : "Check the pod template labels against the selector, key by key.",
        });
      }
      continue;
    }

    connected++;

    if (matches.length > 1) {
      findings.push({
        id: "SVC_SELECTS_MULTIPLE",
        severity: "medium",
        lens: "reliability",
        title: `${id} selects ${matches.length} workloads`,
        resource: id,
        detail: `It matches ${matches.map((w) => `${w.kind}/${w.name}`).join(", ")}. Traffic is load balanced across all of their pods together, which is intentional for a blue/green cutover and a surprise otherwise, because half the responses come from something you were not expecting.`,
        fix: "Add a label that distinguishes them, such as app.kubernetes.io/instance, if this was not deliberate.",
      });
    }

    for (const workload of matches) {
      lines.push(`  matches ${workload.kind}/${workload.name}`);

      for (const port of service.ports) {
        const target = port.targetPort ?? port.port;
        const label = `port ${port.port ?? "?"} -> ${target ?? "?"}`;

        if (typeof target === "string") {
          // A named targetPort must exist on a container. Unlike a numeric one
          // this is resolved by the kubelet and fails hard when it is absent.
          const named = workload.ports.find((p) => p.name === target);
          if (!named) {
            lines.push(`    ${label}: NAMED PORT NOT FOUND`);
            findings.push({
              id: "SVC_NAMED_PORT_MISSING",
              severity: "high",
              lens: "reliability",
              title: `${id} targets a port named "${target}" that no container declares`,
              resource: id,
              detail: `A named targetPort is resolved against the containers' declared port names. ${workload.kind}/${workload.name} declares ${workload.ports.filter((p) => p.name).map((p) => `"${p.name}"`).join(", ") || "no named ports"}, so this cannot resolve and the endpoint is never created.`,
              fix: `Add "name: ${target}" to the containerPort you meant, or use the port number directly.`,
            });
          } else {
            lines.push(`    ${label}: resolves to containerPort ${named.containerPort} on ${named.container}`);
          }
          continue;
        }

        const declared = workload.ports.find((p) => p.containerPort === target);
        if (!declared) {
          lines.push(`    ${label}: no container declares ${target}`);
          findings.push({
            id: "SVC_TARGETPORT_UNDECLARED",
            severity: "low",
            lens: "reliability",
            title: `${id} targets port ${target}, which no container declares`,
            resource: id,
            detail:
              "containerPort is informational, so a container can listen on a port it never declared and this will still work. It is worth checking anyway: when the app really is on a different port, the symptom is a connection refused that looks identical to a selector problem.",
            fix: `Confirm the process listens on ${target}, and declare it as a containerPort so the manifest documents itself.`,
          });
        } else {
          lines.push(`    ${label}: containerPort ${target} on ${declared.container}`);
        }
      }
    }

    if (service.type === "NodePort" || service.type === "LoadBalancer") {
      for (const port of service.ports) {
        if (port.nodePort !== undefined && (port.nodePort < 30000 || port.nodePort > 32767)) {
          findings.push({
            id: "SVC_NODEPORT_RANGE",
            severity: "high",
            lens: "validity",
            title: `${id} requests nodePort ${port.nodePort}, outside the default range`,
            resource: id,
            detail:
              "The default allocation range is 30000 to 32767. A value outside it is rejected unless the API server was started with a widened --service-node-port-range.",
            fix: "Choose a port inside the range, or leave nodePort out and let Kubernetes allocate one.",
          });
        }
      }
    }

    lines.push("");
  }

  const broken = services.length - connected;

  return {
    verdict: {
      ok: broken === 0 && findings.every((f) => f.severity !== "critical"),
      title:
        broken === 0
          ? `${connected} of ${services.length} service${services.length === 1 ? "" : "s"} reach pods`
          : `${broken} service${broken === 1 ? "" : "s"} will have no endpoints`,
      detail:
        broken === 0
          ? "Every selector matches at least one workload in this input, and the ports resolve. A Service that matches pods is the wiring done; whether the process is listening is a separate question."
          : "A Service with no endpoints is accepted by the API server, reports healthy, and refuses every connection. Nothing in kubectl apply warns about it, which is why it is worth checking before it ships.",
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Wiring",
    formattedNote:
      "Selectors are matched against pod template labels, which is what a Service actually selects, and only within the same namespace. A Service selector is equality-only: it has no matchExpressions, unlike a Deployment's own selector.",
    formattedApply: false,
  };
};
