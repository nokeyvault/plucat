// Kubernetes RBAC: who can actually do what.
//
// The validator next door checks one Role at a time. That is not the question
// anyone has. RBAC is only comprehensible once bindings are resolved: a
// ClusterRole is inert until something binds it, a RoleBinding can reference a
// ClusterRole and scope it to one namespace, and the dangerous permissions are
// almost never the ones that look dangerous.
//
// The escalation rules are the point of this file. Nobody writes
// `verbs: ["*"]` on purpose. They write `create` on pods, which lets the holder
// mount any Secret in the namespace, or `impersonate` on groups, which lets
// them become system:masters. Those paths are invisible in a review and are
// exactly what an attacker enumerates first.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding, Severity } from "./findings";

interface Rule {
  apiGroups?: string[];
  resources?: string[];
  verbs?: string[];
  resourceNames?: string[];
  nonResourceURLs?: string[];
}

interface RoleDef {
  kind: "Role" | "ClusterRole";
  name: string;
  namespace?: string;
  rules: Rule[];
}

interface SubjectRef {
  kind: string;
  name: string;
  namespace?: string;
}

interface Grant {
  subject: SubjectRef;
  roleKey: string;
  roleKind: string;
  bindingKind: string;
  bindingName: string;
  /** "cluster-wide" or a namespace name. */
  scope: string;
  rules: Rule[];
}

const asList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * A rule matches when the verb and the resource are both covered.
 *
 * `values` is unknown rather than `string[]` because this reads a parsed
 * manifest, not a validated one. `verbs: get` is a scalar, a bare `- ` under
 * verbs is a null entry, and a Helm conditional whose branch is false renders
 * exactly that, so both arrive here from charts people paste. asList keeps only
 * the strings, so an entry that names no verb matches nothing rather than
 * throwing on toLowerCase.
 */
const covers = (values: unknown, wanted: string): boolean =>
  asList(values).some((v) => v === "*" || v.toLowerCase() === wanted.toLowerCase());

const subjectKey = (s: SubjectRef): string =>
  s.kind === "ServiceAccount"
    ? `ServiceAccount ${s.namespace ?? "default"}/${s.name}`
    : `${s.kind} ${s.name}`;

const roleKey = (kind: string, name: string, namespace?: string): string =>
  kind === "Role" ? `Role ${namespace ?? "default"}/${name}` : `ClusterRole ${name}`;

// --- escalation paths -------------------------------------------------------

interface Path {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
  /** Does this grant contain the path? */
  test: (rules: Rule[]) => boolean;
}

const any = (rules: Rule[], resource: string, ...verbs: string[]): boolean =>
  rules.some(
    (r) =>
      covers(r.resources, resource) &&
      verbs.some((v) => covers(r.verbs, v)) &&
      // A rule narrowed to named objects is a different, much smaller grant.
      asList(r.resourceNames).length === 0,
  );

const ESCALATION_PATHS: Path[] = [
  {
    id: "RBAC_CLUSTER_ADMIN",
    severity: "critical",
    title: "every verb on every resource",
    detail:
      "This is cluster-admin by another name. The holder can read every Secret, run anything on any node, and grant the same to anyone else, so no other restriction anywhere in the cluster applies to them.",
    fix: "Bind a purpose-built role listing the verbs and resources actually needed. If this is a controller, its own documentation almost always publishes a minimal role.",
    test: (rules) =>
      rules.some(
        (r) =>
          covers(r.verbs, "*") && covers(r.resources, "*") && covers(r.apiGroups, "*"),
      ),
  },
  {
    id: "RBAC_SECRETS_READ",
    severity: "critical",
    title: "read every Secret in scope",
    detail:
      "Secrets hold database passwords, cloud credentials and service account tokens. Reading them is usually equivalent to holding whatever they protect, including tokens belonging to more privileged service accounts.",
    fix: "Scope to named secrets with resourceNames, or drop the permission and mount the secret into the workload instead.",
    test: (rules) => any(rules, "secrets", "get", "list", "watch"),
  },
  {
    id: "RBAC_POD_EXEC",
    severity: "critical",
    title: "exec into running pods",
    detail:
      "pods/exec and pods/attach give a shell in any pod in scope. That means every environment variable, every mounted Secret and every service account token in those pods, plus the ability to act as that workload on the network.",
    fix: "Remove it, or scope it with resourceNames to the specific pods a debugging workflow needs.",
    test: (rules) =>
      any(rules, "pods/exec", "create", "get") || any(rules, "pods/attach", "create", "get"),
  },
  {
    id: "RBAC_POD_CREATE",
    severity: "high",
    title: "create pods",
    detail:
      "Creating a pod means choosing its service account, its volumes and its security context. The holder can mount any Secret in the namespace, run as a more privileged service account, or schedule a privileged container with the host filesystem attached. This is the most under-rated permission in Kubernetes.",
    fix: "If a human needs it, give it in a sandbox namespace only. Admission control (Pod Security Standards, Kyverno, Gatekeeper) is what limits what those pods may be.",
    test: (rules) => any(rules, "pods", "create"),
  },
  {
    id: "RBAC_IMPERSONATE",
    severity: "critical",
    title: "impersonate other identities",
    detail:
      "The impersonate verb lets the holder send requests as any user, group or service account. Impersonating the group system:masters is a direct route to cluster-admin, and the audit log records the impersonated identity rather than theirs.",
    fix: "Remove it. It exists for a small number of gateway components and almost nothing else needs it.",
    test: (rules) =>
      ["users", "groups", "serviceaccounts", "*"].some((res) => any(rules, res, "impersonate")),
  },
  {
    id: "RBAC_ESCALATE_BIND",
    severity: "critical",
    title: "the escalate or bind verb on roles",
    detail:
      "Kubernetes normally stops you granting permissions you do not hold yourself. escalate removes that check, and bind lets the holder attach an existing role, cluster-admin included, to anyone. Either one turns a limited account into an unlimited one in a single API call.",
    fix: "Remove both. They exist so controllers can manage RBAC and are almost never right for a human or an application.",
    test: (rules) =>
      rules.some(
        (r) =>
          (covers(r.resources, "roles") ||
            covers(r.resources, "clusterroles") ||
            covers(r.resources, "*")) &&
          (covers(r.verbs, "escalate") || covers(r.verbs, "bind")),
      ),
  },
  {
    id: "RBAC_WRITE_RBAC",
    severity: "critical",
    title: "create or modify roles and bindings",
    detail:
      "Write access to RBAC objects is write access to the permission system itself. Even without the escalate verb, the holder can create a binding for any role they already hold, and combined with almost any other permission it becomes a route to more.",
    fix: "Restrict RBAC writes to your GitOps controller and remove them from everything else.",
    test: (rules) =>
      ["roles", "clusterroles", "rolebindings", "clusterrolebindings"].some((res) =>
        any(rules, res, "create", "update", "patch", "*"),
      ),
  },
  {
    id: "RBAC_TOKEN_CREATE",
    severity: "critical",
    title: "mint service account tokens",
    detail:
      "create on serviceaccounts/token issues a working token for any service account in scope, including far more privileged ones. It is the modern replacement for reading a token Secret and is easy to miss because the resource name looks harmless.",
    fix: "Remove it unless this is a component that provisions identities, and scope it with resourceNames if it is.",
    test: (rules) => any(rules, "serviceaccounts/token", "create"),
  },
  {
    id: "RBAC_NODE_PROXY",
    severity: "high",
    title: "reach the kubelet through nodes/proxy",
    detail:
      "nodes/proxy forwards requests straight to the kubelet API, which can list and exec into every pod on that node regardless of namespace. It bypasses the API server's own authorisation for those actions and it is not recorded in the API audit log the way a normal exec is.",
    fix: "Remove it. Metrics and logging components have dedicated, narrower permissions.",
    test: (rules) => any(rules, "nodes/proxy", "get", "create", "*"),
  },
  {
    id: "RBAC_WORKLOAD_CREATE",
    severity: "high",
    title: "create workloads that create pods",
    detail:
      "Deployments, StatefulSets, DaemonSets, Jobs and CronJobs all create pods, so anything that can create one inherits everything that creating a pod allows, including choosing the service account and mounting Secrets. Denying pod creation while allowing Deployments achieves nothing.",
    fix: "Treat workload creation as equivalent to pod creation when reasoning about blast radius, and use admission control to constrain what those pods may be.",
    test: (rules) =>
      ["deployments", "statefulsets", "daemonsets", "jobs", "cronjobs", "replicasets"].some(
        (res) => any(rules, res, "create"),
      ),
  },
  {
    id: "RBAC_PV_CREATE",
    severity: "high",
    title: "create PersistentVolumes",
    detail:
      "A PersistentVolume may be a hostPath, which mounts a directory from the node's own filesystem. Creating one and claiming it from a pod is a documented route to reading the kubelet's credentials and, from there, to the cluster.",
    fix: "Remove it. Dynamic provisioning through a StorageClass covers the legitimate cases without granting this.",
    test: (rules) => any(rules, "persistentvolumes", "create", "*"),
  },
  {
    id: "RBAC_WEBHOOK_WRITE",
    severity: "high",
    title: "modify admission webhooks",
    detail:
      "Mutating and validating webhook configurations decide what the API server accepts and how it rewrites objects. Writing one lets the holder intercept every create in the cluster, inject a container into other people's pods, or disable the admission control that constrains them.",
    fix: "Restrict to the component that manages your admission stack.",
    test: (rules) =>
      ["mutatingwebhookconfigurations", "validatingwebhookconfigurations"].some((res) =>
        any(rules, res, "create", "update", "patch", "*"),
      ),
  },
];

// --- parsing ----------------------------------------------------------------

interface Parsed {
  roles: Map<string, RoleDef>;
  grants: Grant[];
  /** Bindings whose roleRef points at nothing in the pasted input. */
  dangling: Array<{ binding: string; role: string }>;
  counts: { roles: number; bindings: number };
}

const parseRbac = (src: string): { parsed: Parsed; error?: string } => {
  const docs: unknown[] = [];
  try {
    loadAll(src, (doc) => {
      if (doc && typeof doc === "object") docs.push(doc);
    });
  } catch (err) {
    return {
      parsed: {
        roles: new Map(),
        grants: [],
        dangling: [],
        counts: { roles: 0, bindings: 0 },
      },
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const roles = new Map<string, RoleDef>();
  const bindings: Array<Record<string, any>> = [];

  for (const raw of docs) {
    const doc = raw as Record<string, any>;
    const kind = String(doc.kind ?? "");
    const name = String(doc.metadata?.name ?? "");
    const namespace = doc.metadata?.namespace
      ? String(doc.metadata.namespace)
      : undefined;

    if (kind === "Role" || kind === "ClusterRole") {
      roles.set(roleKey(kind, name, namespace), {
        kind,
        name,
        namespace,
        // Only the entries that are objects. A bare `- ` under rules parses to
        // null and reaches every escalation test below, which read verbs and
        // resources off it. Dropping it does not change what the role grants,
        // because a rule that names no verb and no resource grants nothing, so
        // the permission set is identical and the rule count stays honest.
        rules: Array.isArray(doc.rules) ? (doc.rules.filter(isRecord) as Rule[]) : [],
      });
    } else if (kind === "RoleBinding" || kind === "ClusterRoleBinding") {
      bindings.push(doc);
    }
  }

  const grants: Grant[] = [];
  const dangling: Array<{ binding: string; role: string }> = [];

  for (const binding of bindings) {
    const bindingKind = String(binding.kind);
    const bindingName = String(binding.metadata?.name ?? "");
    const bindingNs = binding.metadata?.namespace
      ? String(binding.metadata.namespace)
      : undefined;

    const ref = binding.roleRef ?? {};
    const refKind = String(ref.kind ?? "");
    const refName = String(ref.name ?? "");

    // A RoleBinding may reference a ClusterRole, which scopes that ClusterRole's
    // rules to the binding's namespace. This is the part people misread.
    const key =
      refKind === "Role"
        ? roleKey("Role", refName, bindingNs)
        : roleKey("ClusterRole", refName);

    const role = roles.get(key);
    const scope =
      bindingKind === "ClusterRoleBinding" ? "cluster-wide" : `namespace ${bindingNs ?? "default"}`;

    if (!role) {
      dangling.push({ binding: `${bindingKind}/${bindingName}`, role: `${refKind}/${refName}` });
      continue;
    }

    // A null entry in subjects names nobody, so it produces no grant. It is
    // dropped rather than recorded as an Unknown subject, because an escalation
    // finding attributed to a subject the manifest never named is worse than a
    // finding that is absent: it sends somebody looking for an identity that
    // does not exist.
    for (const subject of (Array.isArray(binding.subjects) ? binding.subjects : []).filter(
      isRecord,
    )) {
      grants.push({
        subject: {
          kind: String(subject.kind ?? "Unknown"),
          name: String(subject.name ?? ""),
          namespace: subject.namespace ? String(subject.namespace) : bindingNs,
        },
        roleKey: key,
        roleKind: refKind,
        bindingKind,
        bindingName,
        scope,
        rules: role.rules,
      });
    }
  }

  return {
    parsed: {
      roles,
      grants,
      dangling,
      counts: { roles: roles.size, bindings: bindings.length },
    },
  };
};

// --- analysis ---------------------------------------------------------------

export const analyzeRbac = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to resolve",
        detail:
          "Paste your Roles, ClusterRoles and their bindings together. Bindings are what make a role mean anything, so a role on its own cannot be resolved to a subject.",
      },
      findings: [],
    };
  }

  const { parsed, error } = parseRbac(src);

  if (error) {
    return {
      verdict: {
        ok: false,
        title: "Could not parse the YAML",
        detail: error,
      },
      findings: [],
    };
  }

  if (parsed.counts.roles === 0 && parsed.counts.bindings === 0) {
    return {
      verdict: {
        ok: false,
        title: "No RBAC objects found",
        detail:
          "Nothing here is a Role, ClusterRole, RoleBinding or ClusterRoleBinding. Paste those, separated by --- if they are in one file.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // Group grants by subject so the report is per identity, which is how the
  // question is asked: what can this service account do?
  const bySubject = new Map<string, Grant[]>();
  for (const grant of parsed.grants) {
    const key = subjectKey(grant.subject);
    bySubject.set(key, [...(bySubject.get(key) ?? []), grant]);
  }

  for (const [subject, grants] of bySubject) {
    for (const path of ESCALATION_PATHS) {
      const hit = grants.find((g) => path.test(g.rules));
      if (!hit) continue;

      const clusterWide = grants.some(
        (g) => g.scope === "cluster-wide" && path.test(g.rules),
      );

      findings.push({
        id: path.id,
        // Cluster-wide is strictly worse than the same grant in one namespace.
        severity:
          clusterWide || path.severity === "critical" ? path.severity : "medium",
        lens: "security",
        title: `${subject} can ${path.title}`,
        resource: subject,
        detail: `${path.detail} Granted by ${hit.bindingKind}/${hit.bindingName} through ${hit.roleKey}, ${clusterWide ? "cluster-wide" : hit.scope}.`,
        fix: path.fix,
      });
    }
  }

  for (const { binding, role } of parsed.dangling) {
    findings.push({
      id: "RBAC_DANGLING_REF",
      severity: "low",
      lens: "validity",
      title: `${binding} references ${role}, which is not in this input`,
      resource: binding,
      detail:
        "The binding grants whatever that role contains, and it could not be resolved here. Either the role lives elsewhere, a built-in like cluster-admin or edit being the usual case, or the reference is broken and the binding grants nothing.",
      fix: "Paste the role alongside the binding to see the effective permissions. Note that roleRef is immutable: a typo means deleting and recreating the binding.",
    });
  }

  // Roles that nothing binds are inert, and worth surfacing because they are
  // usually either dead config or a binding someone forgot to apply.
  const bound = new Set(parsed.grants.map((g) => g.roleKey));
  for (const [key, role] of parsed.roles) {
    if (bound.has(key)) continue;
    findings.push({
      id: "RBAC_UNBOUND_ROLE",
      severity: "info",
      lens: "reliability",
      title: `${key} is not bound to anything here`,
      resource: key,
      detail: `It defines ${role.rules.length} rule${role.rules.length === 1 ? "" : "s"} and grants nobody anything until a binding references it. Either the binding is missing from this input, or the role is dead configuration.`,
      fix: "Paste the binding too, or delete the role if nothing uses it.",
    });
  }

  // --- the effective permission table ---------------------------------------

  const lines: string[] = [];

  if (bySubject.size === 0) {
    lines.push("No subject is bound to any role in this input.");
  }

  for (const [subject, grants] of [...bySubject].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(subject, "-".repeat(subject.length), "");

    for (const grant of grants) {
      lines.push(`  via ${grant.bindingKind}/${grant.bindingName} -> ${grant.roleKey}  (${grant.scope})`);

      for (const rule of grant.rules) {
        const groups = asList(rule.apiGroups).map((g) => (g === "" ? "core" : g));
        const resources = asList(rule.resources);
        const verbs = asList(rule.verbs);
        const named = asList(rule.resourceNames);
        const urls = asList(rule.nonResourceURLs);

        const target = urls.length > 0 ? urls.join(", ") : resources.join(", ") || "-";
        lines.push(
          `      ${verbs.join(", ") || "-"}  on  ${target}` +
            (groups.length > 0 ? `  [${groups.join(", ")}]` : "") +
            (named.length > 0 ? `  limited to ${named.join(", ")}` : ""),
        );
      }
      lines.push("");
    }
  }

  const escalating = new Set(findings.filter((f) => f.lens === "security").map((f) => f.resource));
  const critical = findings.filter((f) => f.severity === "critical").length;

  const verdict = {
    ok: critical === 0,
    title:
      bySubject.size === 0
        ? "No subject is bound to anything"
        : `${bySubject.size} subject${bySubject.size === 1 ? "" : "s"}, ${escalating.size} with a path to more privilege`,
    detail:
      bySubject.size === 0
        ? `Found ${parsed.counts.roles} role${parsed.counts.roles === 1 ? "" : "s"} and ${parsed.counts.bindings} binding${parsed.counts.bindings === 1 ? "" : "s"}, but nothing resolved to a subject. A role grants nothing until a binding references it.`
        : `Resolved ${parsed.counts.bindings} binding${parsed.counts.bindings === 1 ? "" : "s"} against ${parsed.counts.roles} role${parsed.counts.roles === 1 ? "" : "s"}. ${
            critical > 0
              ? `${critical} of the findings are paths to cluster-admin or to credentials, not merely broad permissions.`
              : "No path to cluster-admin or to reading credentials was found in what you pasted."
          }`,
  };

  return {
    verdict,
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Effective permissions by subject",
    formattedNote:
      "Resolved from the bindings you pasted only. A subject may hold more through bindings elsewhere in the cluster, and built-in roles like cluster-admin or edit are not included unless you paste them.",
    formattedApply: false,
  };
};
