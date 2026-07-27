// Which of these manifests stops working, and on which upgrade.
//
// The table is the product. Anyone can grep for `v1beta1`; what costs an
// afternoon is knowing that batch/v1beta1 CronJob went in 1.25 while
// policy/v1beta1 PodSecurityPolicy went in the same release with no
// replacement at all, and that migrating a PodDisruptionBudget from
// policy/v1beta1 to policy/v1 quietly inverts what an empty selector means.
//
// Scope, stated rather than implied: this reads apiVersion and kind pairs and
// a fixed list of fields and annotations. It is not schema validation, it does
// not know your cluster version, and it cannot see custom resources whose CRDs
// live elsewhere. `kubent` and `pluto` read a live cluster and a Helm release
// history, which is the other half of this job and worth running as well.
//
// The table covers removals through Kubernetes 1.32. Anything removed after
// that is not in here, and the output says so rather than implying a clean
// bill of health.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseYaml } from "./yaml-lint";

/** Newest release whose removals are recorded here. */
export const TABLE_COVERS_THROUGH = "1.32";

/** Versions where something was actually removed, newest last. */
export const REMOVAL_VERSIONS = ["1.16", "1.22", "1.25", "1.26", "1.27", "1.29", "1.32"];

interface RemovedApi {
  /** The apiVersion that stops being served. */
  apiVersion: string;
  kinds: string[];
  removedIn: string;
  deprecatedIn?: string;
  /** null when the object is gone entirely rather than moved. */
  replacement: string | null;
  /** What changes beyond the apiVersion line. */
  note?: string;
}

/**
 * From the upstream deprecated API migration guide. Ordered by removal
 * release so the newest problems read first when nothing is filtered.
 */
const REMOVED: RemovedApi[] = [
  // --- 1.16 --------------------------------------------------------------
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["Deployment", "DaemonSet", "ReplicaSet"],
    removedIn: "1.16",
    deprecatedIn: "1.9",
    replacement: "apps/v1",
    note: "apps/v1 made spec.selector required and immutable. A Deployment that relied on the selector being defaulted from the pod labels needs it written out, and an existing one cannot have it changed in place.",
  },
  {
    apiVersion: "apps/v1beta1",
    kinds: ["Deployment", "StatefulSet"],
    removedIn: "1.16",
    deprecatedIn: "1.9",
    replacement: "apps/v1",
    note: "spec.selector is required and immutable in apps/v1.",
  },
  {
    apiVersion: "apps/v1beta2",
    kinds: ["Deployment", "DaemonSet", "ReplicaSet", "StatefulSet"],
    removedIn: "1.16",
    deprecatedIn: "1.9",
    replacement: "apps/v1",
    note: "spec.selector is required and immutable in apps/v1.",
  },
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["NetworkPolicy"],
    removedIn: "1.16",
    deprecatedIn: "1.9",
    replacement: "networking.k8s.io/v1",
  },
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["PodSecurityPolicy"],
    removedIn: "1.16",
    replacement: "policy/v1beta1",
    note: "And policy/v1beta1 PodSecurityPolicy was itself removed in 1.25, so this is two migrations, the second of which has no destination.",
  },

  // --- 1.22 --------------------------------------------------------------
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["Ingress"],
    removedIn: "1.22",
    deprecatedIn: "1.14",
    replacement: "networking.k8s.io/v1",
    note: "The backend shape changed: serviceName and servicePort became service.name and service.port, spec.backend became spec.defaultBackend, and pathType became required on every path.",
  },
  {
    apiVersion: "networking.k8s.io/v1beta1",
    kinds: ["Ingress", "IngressClass"],
    removedIn: "1.22",
    deprecatedIn: "1.19",
    replacement: "networking.k8s.io/v1",
    note: "For Ingress, pathType is required in v1 and the backend fields moved under service.",
  },
  {
    apiVersion: "rbac.authorization.k8s.io/v1beta1",
    kinds: ["Role", "RoleBinding", "ClusterRole", "ClusterRoleBinding"],
    removedIn: "1.22",
    deprecatedIn: "1.17",
    replacement: "rbac.authorization.k8s.io/v1",
    note: "Field shapes are identical, so this is a one-line change.",
  },
  {
    apiVersion: "apiextensions.k8s.io/v1beta1",
    kinds: ["CustomResourceDefinition"],
    removedIn: "1.22",
    deprecatedIn: "1.16",
    replacement: "apiextensions.k8s.io/v1",
    note: "v1 requires a structural schema on every version, and spec.version was replaced by spec.versions. A CRD that shipped without validation will not convert without one being written.",
  },
  {
    apiVersion: "admissionregistration.k8s.io/v1beta1",
    kinds: ["MutatingWebhookConfiguration", "ValidatingWebhookConfiguration"],
    removedIn: "1.22",
    deprecatedIn: "1.16",
    replacement: "admissionregistration.k8s.io/v1",
    note: "v1 requires sideEffects and admissionReviewVersions on every webhook, and defaults failurePolicy to Fail rather than Ignore. That default flip can take a cluster down if the webhook backend is not ready.",
  },
  {
    apiVersion: "apiregistration.k8s.io/v1beta1",
    kinds: ["APIService"],
    removedIn: "1.22",
    deprecatedIn: "1.19",
    replacement: "apiregistration.k8s.io/v1",
  },
  {
    apiVersion: "certificates.k8s.io/v1beta1",
    kinds: ["CertificateSigningRequest"],
    removedIn: "1.22",
    deprecatedIn: "1.19",
    replacement: "certificates.k8s.io/v1",
    note: "v1 requires spec.signerName, and no longer allows the signer to be inferred.",
  },
  {
    apiVersion: "coordination.k8s.io/v1beta1",
    kinds: ["Lease"],
    removedIn: "1.22",
    deprecatedIn: "1.19",
    replacement: "coordination.k8s.io/v1",
  },
  {
    apiVersion: "scheduling.k8s.io/v1beta1",
    kinds: ["PriorityClass"],
    removedIn: "1.22",
    deprecatedIn: "1.14",
    replacement: "scheduling.k8s.io/v1",
  },
  {
    apiVersion: "storage.k8s.io/v1beta1",
    kinds: ["StorageClass", "CSIDriver", "CSINode", "VolumeAttachment"],
    removedIn: "1.22",
    deprecatedIn: "1.19",
    replacement: "storage.k8s.io/v1",
  },
  {
    apiVersion: "authentication.k8s.io/v1beta1",
    kinds: ["TokenReview"],
    removedIn: "1.22",
    replacement: "authentication.k8s.io/v1",
  },
  {
    apiVersion: "authorization.k8s.io/v1beta1",
    kinds: ["SubjectAccessReview", "LocalSubjectAccessReview", "SelfSubjectAccessReview"],
    removedIn: "1.22",
    replacement: "authorization.k8s.io/v1",
  },

  // --- 1.25 --------------------------------------------------------------
  {
    apiVersion: "batch/v1beta1",
    kinds: ["CronJob"],
    removedIn: "1.25",
    deprecatedIn: "1.21",
    replacement: "batch/v1",
    note: "Field shapes are identical, so this is a one-line change.",
  },
  {
    apiVersion: "policy/v1beta1",
    kinds: ["PodDisruptionBudget"],
    removedIn: "1.25",
    deprecatedIn: "1.21",
    replacement: "policy/v1",
    note: "An empty selector changed meaning. In policy/v1beta1 `selector: {}` matched no pods; in policy/v1 it matches every pod in the namespace. A PDB written to be inert becomes a cluster-wide one that blocks every drain.",
  },
  {
    apiVersion: "policy/v1beta1",
    kinds: ["PodSecurityPolicy"],
    removedIn: "1.25",
    deprecatedIn: "1.21",
    replacement: null,
    note: "There is no replacement object. Pod Security Admission is enforced by labels on the Namespace, and anything a PSP did beyond the three built-in profiles needs a policy engine such as Kyverno or Gatekeeper. The RBAC rules and bindings that granted `use` on podsecuritypolicies also stop meaning anything.",
  },
  {
    apiVersion: "autoscaling/v2beta1",
    kinds: ["HorizontalPodAutoscaler"],
    removedIn: "1.25",
    deprecatedIn: "1.22",
    replacement: "autoscaling/v2",
    note: "Metric targets were restructured: targetAverageUtilization became target.averageUtilization with an explicit target.type of Utilization.",
  },
  {
    apiVersion: "discovery.k8s.io/v1beta1",
    kinds: ["EndpointSlice"],
    removedIn: "1.25",
    deprecatedIn: "1.21",
    replacement: "discovery.k8s.io/v1",
    note: "topology was replaced by nodeName and the zone field.",
  },
  {
    apiVersion: "events.k8s.io/v1beta1",
    kinds: ["Event"],
    removedIn: "1.25",
    replacement: "events.k8s.io/v1",
  },
  {
    apiVersion: "node.k8s.io/v1beta1",
    kinds: ["RuntimeClass"],
    removedIn: "1.25",
    deprecatedIn: "1.22",
    replacement: "node.k8s.io/v1",
  },

  // --- 1.26 --------------------------------------------------------------
  {
    apiVersion: "autoscaling/v2beta2",
    kinds: ["HorizontalPodAutoscaler"],
    removedIn: "1.26",
    deprecatedIn: "1.23",
    replacement: "autoscaling/v2",
    note: "Field shapes are identical to autoscaling/v2, so this is a one-line change.",
  },
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta1",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.26",
    replacement: "flowcontrol.apiserver.k8s.io/v1",
  },

  // --- 1.27 --------------------------------------------------------------
  {
    apiVersion: "storage.k8s.io/v1beta1",
    kinds: ["CSIStorageCapacity"],
    removedIn: "1.27",
    replacement: "storage.k8s.io/v1",
  },

  // --- 1.29 --------------------------------------------------------------
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta2",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.29",
    replacement: "flowcontrol.apiserver.k8s.io/v1",
  },

  // --- 1.32 --------------------------------------------------------------
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta3",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.32",
    deprecatedIn: "1.29",
    replacement: "flowcontrol.apiserver.k8s.io/v1",
  },
];

// --- version comparison ----------------------------------------------------

const parseVersion = (raw: string): [number, number] => {
  const m = /^v?([0-9]+)\.([0-9]+)/.exec(raw.trim());
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
};

/** Negative when a is older than b. */
const compare = (a: string, b: string): number => {
  const [aMajor, aMinor] = parseVersion(a);
  const [bMajor, bMinor] = parseVersion(b);
  return aMajor !== bMajor ? aMajor - bMajor : aMinor - bMinor;
};

// --- annotations and fields ------------------------------------------------

interface AnnotationRule {
  key: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
}

const ANNOTATION_RULES: AnnotationRule[] = [
  {
    key: "kubernetes.io/ingress.class",
    severity: "medium",
    title: "The ingress.class annotation is deprecated",
    detail:
      "It was replaced by spec.ingressClassName in networking.k8s.io/v1. Most controllers still honour the annotation, but the two can disagree, and when they do the behaviour depends on which controller you run rather than on anything in the spec.",
    fix: "Set spec.ingressClassName and create a matching IngressClass object.",
  },
  {
    key: "seccomp.security.alpha.kubernetes.io/pod",
    severity: "high",
    title: "The alpha seccomp annotation stopped being honoured in 1.25",
    detail:
      "seccomp went GA as securityContext.seccompProfile in 1.19 and the annotation was dropped in 1.25. It is still accepted as an annotation, because any annotation is, so the manifest applies cleanly and the pod runs with no seccomp profile at all. Nothing reports the downgrade.",
    fix: "Set securityContext.seccompProfile.type: RuntimeDefault on the pod spec.",
  },
  {
    key: "scheduler.alpha.kubernetes.io/critical-pod",
    severity: "medium",
    title: "The critical-pod annotation was removed in 1.16",
    detail:
      "It is ignored, and like every removed annotation it is still stored without complaint. The pod has no priority and is evicted like anything else.",
    fix: "Set spec.priorityClassName to system-cluster-critical or system-node-critical.",
  },
  {
    key: "volume.beta.kubernetes.io/storage-class",
    severity: "medium",
    title: "The beta storage-class annotation is deprecated",
    detail:
      "spec.storageClassName has been the field since 1.6. Where both are set the annotation wins on some versions and the field on others.",
    fix: "Use spec.storageClassName and delete the annotation.",
  },
];

/** Node labels that were renamed. The beta forms stopped being applied. */
const RENAMED_LABELS: Record<string, string> = {
  "beta.kubernetes.io/os": "kubernetes.io/os",
  "beta.kubernetes.io/arch": "kubernetes.io/arch",
  "failure-domain.beta.kubernetes.io/zone": "topology.kubernetes.io/zone",
  "failure-domain.beta.kubernetes.io/region": "topology.kubernetes.io/region",
  "beta.kubernetes.io/instance-type": "node.kubernetes.io/instance-type",
};

// --- walking ---------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Collect every object, unwrapping a List the way kubectl emits one. */
const collect = (documents: unknown[]): Array<Record<string, any>> => {
  const out: Array<Record<string, any>> = [];
  for (const doc of documents) {
    if (!isRecord(doc)) continue;
    if (doc.kind === "List" && Array.isArray(doc.items)) {
      for (const item of doc.items) if (isRecord(item)) out.push(item);
      continue;
    }
    out.push(doc);
  }
  return out;
};

const podSpecOf = (doc: Record<string, any>): Record<string, any> | null => {
  switch (doc.kind) {
    case "Pod":
      return doc.spec ?? null;
    case "CronJob":
      return doc.spec?.jobTemplate?.spec?.template?.spec ?? null;
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
    case "ReplicaSet":
    case "Job":
      return doc.spec?.template?.spec ?? null;
    default:
      return null;
  }
};

// --- entry point -----------------------------------------------------------

export const checkDeprecations = (src: string, target = ""): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste your manifests, or a helm template render. Pick a target version to see only what breaks on the way there.",
      },
      findings: [],
    };
  }

  const { verdict, documents } = parseYaml(src);
  if (!verdict.ok) return { verdict, findings: [] };

  const objects = collect(documents);
  if (objects.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No Kubernetes objects found",
        detail: "The YAML parses but contains nothing with an apiVersion and a kind.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const targeted = target !== "" && target !== "any";
  let breaksOnTarget = 0;
  let breaksLater = 0;

  for (const doc of objects) {
    const apiVersion = typeof doc.apiVersion === "string" ? doc.apiVersion : "";
    const kind = typeof doc.kind === "string" ? doc.kind : "";
    if (apiVersion === "" || kind === "") continue;

    const name = doc.metadata?.name ?? "(unnamed)";
    const resource = `${kind}/${name}`;

    // --- the removed API table -------------------------------------------
    const entry = REMOVED.find(
      (row) => row.apiVersion === apiVersion && row.kinds.includes(kind),
    );

    if (entry) {
      // Already gone on the target, versus gone at some point in the future.
      // These are genuinely different problems and get different severities:
      // one is a broken apply today, the other is an upgrade you can plan.
      const alreadyGone = targeted && compare(target, entry.removedIn) >= 0;
      if (alreadyGone) breaksOnTarget += 1;
      else breaksLater += 1;

      findings.push({
        id: entry.replacement === null ? "K8S_API_REMOVED_NO_REPLACEMENT" : "K8S_API_REMOVED",
        severity: alreadyGone ? "critical" : "high",
        lens: "validity",
        // Both branches name the removal version. The critical one used to say
        // only "does not exist on <target>", which is the right verdict and
        // loses the one number that says how old the manifest is: removed in
        // 1.22 against a 1.33 cluster is eleven releases of drift, and removed
        // in 1.32 is one. The severity split below is untouched, since that is a
        // separate and deliberate call.
        title: alreadyGone
          ? `${apiVersion} ${kind} was removed in ${entry.removedIn} and does not exist on ${target}`
          : `${apiVersion} ${kind} was removed in ${entry.removedIn}`,
        resource,
        detail: [
          alreadyGone
            ? `The API server on ${target} does not serve ${apiVersion}: it was removed in ${entry.removedIn}, so this object cannot be created. kubectl reports it as "no matches for kind", which reads like a typo rather than a version problem.`
            : `It is served on ${target || "current versions"} and stops being served in ${entry.removedIn}. The upgrade is what breaks it, and by then the manifest is usually nobody's active work.`,
          entry.deprecatedIn ? `Deprecated since ${entry.deprecatedIn}.` : "",
          entry.note ?? "",
        ]
          .filter(Boolean)
          .join(" "),
        fix:
          entry.replacement === null
            ? "There is no replacement API. See the detail above for what takes its place."
            : `Change apiVersion to ${entry.replacement}.${entry.note ? " Read the note first: this is not always only the apiVersion line." : ""}`,
        evidence: `apiVersion: ${apiVersion}\nkind: ${kind}`,
      });
    }

    // --- field-level checks ----------------------------------------------

    // Ingress v1 requires pathType, and it is the single most common reason a
    // converted Ingress is rejected.
    if (kind === "Ingress") {
      const rules = Array.isArray(doc.spec?.rules) ? doc.spec.rules : [];
      const paths = rules.flatMap((rule: any) =>
        Array.isArray(rule?.http?.paths) ? rule.http.paths : [],
      );
      const missingType = paths.filter((p: any) => isRecord(p) && p.pathType === undefined);
      if (missingType.length > 0 && apiVersion === "networking.k8s.io/v1") {
        findings.push({
          id: "K8S_INGRESS_PATHTYPE_MISSING",
          severity: "critical",
          lens: "validity",
          title: `${missingType.length} path${missingType.length === 1 ? "" : "s"} with no pathType`,
          resource,
          detail:
            "pathType is required in networking.k8s.io/v1 and has no default. The object is rejected outright. In the older betas it was optional, so this is the field that catches everyone converting an Ingress.",
          fix: "Add pathType to every path. Prefix is what the old implicit behaviour was closest to; Exact matches the whole path; ImplementationSpecific defers to the controller, which is what an nginx regex path needs.",
        });
      }

      const legacyBackend = paths.filter(
        (p: any) => isRecord(p?.backend) && p.backend.serviceName !== undefined,
      );
      if (legacyBackend.length > 0) {
        findings.push({
          id: "K8S_INGRESS_LEGACY_BACKEND",
          severity: "critical",
          lens: "validity",
          title: "Backends still use serviceName and servicePort",
          resource,
          detail:
            "networking.k8s.io/v1 moved these under backend.service, with the port as an object rather than a scalar. Changing only the apiVersion line leaves the backend in the old shape and the object is rejected.",
          fix: "Rewrite as backend.service.name and backend.service.port.number (or port.name for a named port).",
          evidence:
            "backend:\n  service:\n    name: api\n    port:\n      number: 80",
        });
      }

      if (doc.spec?.backend !== undefined) {
        findings.push({
          id: "K8S_INGRESS_SPEC_BACKEND",
          severity: "high",
          lens: "validity",
          title: "spec.backend was renamed to spec.defaultBackend",
          resource,
          detail:
            "The catch-all backend moved and was renamed in networking.k8s.io/v1. Left as spec.backend it is an unknown field, which kubectl apply drops with a warning and server-side apply rejects.",
          fix: "Rename it to spec.defaultBackend.",
        });
      }
    }

    // The PDB selector inversion. This one changes behaviour without
    // changing a line, which is the worst kind of migration.
    if (kind === "PodDisruptionBudget") {
      const selector = doc.spec?.selector;
      const empty =
        isRecord(selector) &&
        Object.keys(selector).length === 0;
      if (empty) {
        findings.push({
          id: "K8S_PDB_EMPTY_SELECTOR",
          severity: "critical",
          lens: "reliability",
          title: "An empty PDB selector means the opposite in policy/v1",
          resource,
          detail:
            "In policy/v1beta1 `selector: {}` matched no pods. In policy/v1 it matches every pod in the namespace. The same three characters go from being inert to blocking the eviction of everything in the namespace, and the first symptom is a node drain that never finishes during an upgrade.",
          fix: "Write the selector you actually mean. If it was meant to select nothing, delete the PodDisruptionBudget.",
        });
      }
    }

    if (kind === "CertificateSigningRequest" && doc.spec?.signerName === undefined) {
      findings.push({
        id: "K8S_CSR_SIGNERNAME_MISSING",
        severity: "critical",
        lens: "validity",
        title: "spec.signerName is required in certificates.k8s.io/v1",
        resource,
        detail:
          "The beta API inferred a signer. v1 does not, and rejects a request without one.",
        fix: "Set spec.signerName, usually kubernetes.io/kube-apiserver-client or kubernetes.io/kubelet-serving.",
      });
    }

    if (kind === "HorizontalPodAutoscaler") {
      const metrics = Array.isArray(doc.spec?.metrics) ? doc.spec.metrics : [];
      const legacy = metrics.filter(
        (m: any) =>
          isRecord(m) &&
          Object.values(m).some(
            (v) => isRecord(v) && (v as any).targetAverageUtilization !== undefined,
          ),
      );
      if (legacy.length > 0) {
        findings.push({
          id: "K8S_HPA_LEGACY_TARGET",
          severity: "critical",
          lens: "validity",
          title: "Metric targets use the v2beta1 shape",
          resource,
          detail:
            "targetAverageUtilization and targetAverageValue were replaced by a target object carrying an explicit type. Changing the apiVersion alone leaves the metric unparseable.",
          fix: "Rewrite as target: { type: Utilization, averageUtilization: 80 }.",
        });
      }
    }

    // RBAC that grants something which no longer exists.
    if (kind === "Role" || kind === "ClusterRole") {
      const rules = Array.isArray(doc.rules) ? doc.rules : [];
      const psp = rules.some(
        (rule: any) =>
          Array.isArray(rule?.resources) &&
          rule.resources.some((r: string) => String(r).includes("podsecuritypolic")),
      );
      if (psp) {
        findings.push({
          id: "K8S_RBAC_PSP_RESOURCE",
          severity: "high",
          lens: "security",
          title: "This role grants access to podsecuritypolicies, which no longer exist",
          resource,
          detail:
            "PodSecurityPolicy was removed in 1.25. RBAC does not validate that a resource exists, so this rule applies cleanly and grants nothing. Anything that depended on a PSP being enforced is now unconstrained rather than failing loudly.",
          fix: "Delete the rule, and replace the enforcement with Pod Security Admission labels on the namespace or a policy engine.",
        });
      }
    }

    // --- annotations -------------------------------------------------------
    const annotationSources: Array<[Record<string, unknown> | undefined, string]> = [
      [doc.metadata?.annotations, "metadata.annotations"],
      [doc.spec?.template?.metadata?.annotations, "spec.template.metadata.annotations"],
    ];
    for (const [annotations, where] of annotationSources) {
      if (!isRecord(annotations)) continue;
      for (const rule of ANNOTATION_RULES) {
        if (rule.key in annotations) {
          findings.push({
            id: `K8S_ANNOTATION_${rule.key.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}`,
            severity: rule.severity,
            lens: "validity",
            title: rule.title,
            resource: `${resource} ${where}`,
            detail: rule.detail,
            fix: rule.fix,
            evidence: `${rule.key}: ${String(annotations[rule.key]).slice(0, 60)}`,
          });
        }
      }
    }

    // --- renamed node labels -----------------------------------------------
    const podSpec = podSpecOf(doc);
    const selectors: Array<Record<string, unknown> | undefined> = [
      podSpec?.nodeSelector,
      doc.metadata?.labels,
    ];
    for (const selector of selectors) {
      if (!isRecord(selector)) continue;
      for (const [oldLabel, newLabel] of Object.entries(RENAMED_LABELS)) {
        if (oldLabel in selector) {
          findings.push({
            id: "K8S_LABEL_RENAMED",
            severity: "high",
            lens: "reliability",
            title: `${oldLabel} was replaced by ${newLabel}`,
            resource,
            detail:
              "The kubelet stopped applying the beta labels, so a nodeSelector using one matches no node. The pod stays Pending with an unschedulable event that names the selector rather than the rename.",
            fix: `Use ${newLabel}. Both were set for several releases, which is why this only breaks on a cluster new enough to have stopped.`,
            evidence: `nodeSelector:\n  ${oldLabel}: ${String(selector[oldLabel])}`,
          });
        }
      }
    }

    // --- other field-level deprecations ------------------------------------
    if (podSpec && podSpec.serviceAccount !== undefined) {
      findings.push({
        id: "K8S_POD_SERVICEACCOUNT_FIELD",
        severity: "low",
        lens: "validity",
        title: "spec.serviceAccount is the deprecated spelling",
        resource,
        detail:
          "It has been an alias for serviceAccountName since 1.6 and is still honoured. It is kept working for compatibility rather than because it is supported, and setting both to different values is undefined.",
        fix: "Use spec.serviceAccountName.",
      });
    }
  }

  // Scope statement. A green result here is narrower than it looks and the
  // tool should be the one to say so.
  findings.push({
    id: "K8S_DEPRECATION_SCOPE",
    severity: "info",
    lens: "validity",
    title: `This checks the removal table through Kubernetes ${TABLE_COVERS_THROUGH}`,
    resource: "scope",
    detail:
      "It reads apiVersion and kind pairs plus a fixed list of fields, annotations and renamed labels. It is not schema validation, it does not know your cluster version, and it says nothing about custom resources whose CRDs are not in what you pasted. Anything removed after " +
      TABLE_COVERS_THROUGH +
      " is not in the table.",
    fix: "Run kubent or pluto as well. Both read a live cluster and Helm release history, which catches the objects that are running but not in your repository.",
  });

  const total = breaksOnTarget + breaksLater;

  return {
    verdict: {
      ok: breaksOnTarget === 0 && findings.every((f) => f.severity !== "critical"),
      title: targeted
        ? breaksOnTarget > 0
          ? `${breaksOnTarget} object${breaksOnTarget === 1 ? "" : "s"} will not apply on ${target}`
          : total > 0
            ? `Applies on ${target}, but ${breaksLater} object${breaksLater === 1 ? " breaks" : "s break"} later`
            : `Nothing in the table blocks ${target}`
        : total > 0
          ? `${total} object${total === 1 ? " uses" : "s use"} an API that has been removed`
          : `${objects.length} object${objects.length === 1 ? "" : "s"} checked, no removed APIs`,
      detail: targeted
        ? `Checked ${objects.length} object${objects.length === 1 ? "" : "s"} against Kubernetes ${target}. A removed API is not a warning at apply time: kubectl reports "no matches for kind", which reads like a typo.`
        : `Checked ${objects.length} object${objects.length === 1 ? "" : "s"} against every removal through ${TABLE_COVERS_THROUGH}. Pick a target version to separate what is already broken from what breaks on the next upgrade.`,
    },
    findings,
  };
};
