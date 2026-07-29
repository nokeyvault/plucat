// Which apiVersion a kind takes, and what was removed when.
//
// From the upstream deprecated API migration guide. This is deliberately a
// SMALL table rather than an OpenAPI dump: the roadmap declined a per-version
// schema validator because it means shipping megabytes of schema and being
// wrong about the visitor's cluster version, and that objection stands. What
// does not need megabytes is the apiVersion half, which is the part that
// actually breaks an apply between releases, and it fits in this file.
//
// The single most useful thing here: **`policy/v1beta1` PodSecurityPolicy was
// removed in 1.25 with no replacement at all.** Every other removal is a move
// to a new group or version; PSP was deleted, and the replacement is Pod
// Security Admission, which is a completely different mechanism configured on
// the namespace rather than as an object.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export interface RemovedApi {
  apiVersion: string;
  kinds: string[];
  removedIn: string;
  deprecatedIn?: string;
  replacement: string | null;
  note?: string;
}

export const REMOVED_BY_VERSION: RemovedApi[] = [
  // --- 1.16 ---------------------------------------------------------------
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["Deployment", "DaemonSet", "ReplicaSet", "NetworkPolicy", "PodSecurityPolicy"],
    removedIn: "1.16",
    deprecatedIn: "1.9",
    replacement: "apps/v1",
    note: "apps/v1 makes spec.selector required and immutable, so a Deployment that omitted it needs one adding before the move.",
  },
  {
    apiVersion: "apps/v1beta1",
    kinds: ["Deployment", "StatefulSet", "ReplicaSet"],
    removedIn: "1.16",
    replacement: "apps/v1",
  },
  {
    apiVersion: "apps/v1beta2",
    kinds: ["Deployment", "DaemonSet", "ReplicaSet", "StatefulSet"],
    removedIn: "1.16",
    replacement: "apps/v1",
  },
  // --- 1.22 ---------------------------------------------------------------
  {
    apiVersion: "extensions/v1beta1",
    kinds: ["Ingress"],
    removedIn: "1.22",
    deprecatedIn: "1.14",
    replacement: "networking.k8s.io/v1",
    note: "The v1 form renames backend.serviceName and servicePort into backend.service.name and .port, and makes pathType required.",
  },
  {
    apiVersion: "networking.k8s.io/v1beta1",
    kinds: ["Ingress", "IngressClass"],
    removedIn: "1.22",
    replacement: "networking.k8s.io/v1",
    note: "pathType is required in v1 and has no default, so an Ingress without one is rejected.",
  },
  {
    apiVersion: "apiextensions.k8s.io/v1beta1",
    kinds: ["CustomResourceDefinition"],
    removedIn: "1.22",
    replacement: "apiextensions.k8s.io/v1",
    note: "v1 requires a structural schema, so a CRD with no validation needs one adding.",
  },
  {
    apiVersion: "rbac.authorization.k8s.io/v1beta1",
    kinds: ["Role", "RoleBinding", "ClusterRole", "ClusterRoleBinding"],
    removedIn: "1.22",
    replacement: "rbac.authorization.k8s.io/v1",
  },
  {
    apiVersion: "admissionregistration.k8s.io/v1beta1",
    kinds: ["MutatingWebhookConfiguration", "ValidatingWebhookConfiguration"],
    removedIn: "1.22",
    replacement: "admissionregistration.k8s.io/v1",
    note: "v1 makes sideEffects and admissionReviewVersions required.",
  },
  {
    apiVersion: "certificates.k8s.io/v1beta1",
    kinds: ["CertificateSigningRequest"],
    removedIn: "1.22",
    replacement: "certificates.k8s.io/v1",
    note: "v1 makes spec.signerName required.",
  },
  // --- 1.25 ---------------------------------------------------------------
  {
    apiVersion: "policy/v1beta1",
    kinds: ["PodSecurityPolicy"],
    removedIn: "1.25",
    deprecatedIn: "1.21",
    replacement: null,
    note: "There is no replacement object. Pod Security Admission takes its place and is configured with labels on the Namespace, not as an object you apply.",
  },
  {
    apiVersion: "batch/v1beta1",
    kinds: ["CronJob"],
    removedIn: "1.25",
    replacement: "batch/v1",
  },
  {
    apiVersion: "discovery.k8s.io/v1beta1",
    kinds: ["EndpointSlice"],
    removedIn: "1.25",
    replacement: "discovery.k8s.io/v1",
    note: "topology becomes deprecatedTopology and the zone moves into its own field.",
  },
  {
    apiVersion: "autoscaling/v2beta1",
    kinds: ["HorizontalPodAutoscaler"],
    removedIn: "1.25",
    replacement: "autoscaling/v2",
  },
  {
    apiVersion: "policy/v1beta1",
    kinds: ["PodDisruptionBudget"],
    removedIn: "1.25",
    replacement: "policy/v1",
    note: "In policy/v1 an empty selector selects every pod in the namespace, where in v1beta1 it selected none. That inversion is silent and total.",
  },
  // --- 1.26 ---------------------------------------------------------------
  {
    apiVersion: "autoscaling/v2beta2",
    kinds: ["HorizontalPodAutoscaler"],
    removedIn: "1.26",
    replacement: "autoscaling/v2",
  },
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta1",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.26",
    replacement: "flowcontrol.apiserver.k8s.io/v1beta3",
  },
  // --- 1.27 ---------------------------------------------------------------
  {
    apiVersion: "storage.k8s.io/v1beta1",
    kinds: ["CSIStorageCapacity"],
    removedIn: "1.27",
    replacement: "storage.k8s.io/v1",
  },
  // --- 1.29 ---------------------------------------------------------------
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta2",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.29",
    replacement: "flowcontrol.apiserver.k8s.io/v1",
  },
  // --- 1.32 ---------------------------------------------------------------
  {
    apiVersion: "flowcontrol.apiserver.k8s.io/v1beta3",
    kinds: ["FlowSchema", "PriorityLevelConfiguration"],
    removedIn: "1.32",
    replacement: "flowcontrol.apiserver.k8s.io/v1",
  },
];

/** The current apiVersion for a kind, for a cluster at `version`. */
const CURRENT: Record<string, string> = {
  Pod: "v1", Service: "v1", ConfigMap: "v1", Secret: "v1", Namespace: "v1",
  PersistentVolume: "v1", PersistentVolumeClaim: "v1", ServiceAccount: "v1",
  Node: "v1", Endpoints: "v1", LimitRange: "v1", ResourceQuota: "v1", Event: "v1",
  ReplicationController: "v1",

  Deployment: "apps/v1", StatefulSet: "apps/v1", DaemonSet: "apps/v1",
  ReplicaSet: "apps/v1", ControllerRevision: "apps/v1",

  Job: "batch/v1", CronJob: "batch/v1",

  Ingress: "networking.k8s.io/v1", IngressClass: "networking.k8s.io/v1",
  NetworkPolicy: "networking.k8s.io/v1",

  Role: "rbac.authorization.k8s.io/v1", RoleBinding: "rbac.authorization.k8s.io/v1",
  ClusterRole: "rbac.authorization.k8s.io/v1", ClusterRoleBinding: "rbac.authorization.k8s.io/v1",

  HorizontalPodAutoscaler: "autoscaling/v2",
  PodDisruptionBudget: "policy/v1",

  StorageClass: "storage.k8s.io/v1", VolumeAttachment: "storage.k8s.io/v1",
  CSIDriver: "storage.k8s.io/v1", CSINode: "storage.k8s.io/v1",
  CSIStorageCapacity: "storage.k8s.io/v1",

  CustomResourceDefinition: "apiextensions.k8s.io/v1",
  MutatingWebhookConfiguration: "admissionregistration.k8s.io/v1",
  ValidatingWebhookConfiguration: "admissionregistration.k8s.io/v1",
  ValidatingAdmissionPolicy: "admissionregistration.k8s.io/v1",
  CertificateSigningRequest: "certificates.k8s.io/v1",
  EndpointSlice: "discovery.k8s.io/v1",
  PriorityClass: "scheduling.k8s.io/v1",
  RuntimeClass: "node.k8s.io/v1",
  APIService: "apiregistration.k8s.io/v1",
  Lease: "coordination.k8s.io/v1",
};

/**
 * What a fresh manifest would use on `version`.
 *
 * Returns undefined for a kind this table does not carry, which includes every
 * custom resource. Silence is the right answer there: guessing at a CRD's group
 * would be worse than saying nothing.
 */
export const apiVersionFor = (kind: string, version: string): string | undefined => {
  const current = CURRENT[kind];
  if (current === undefined) return undefined;

  // Two kinds moved recently enough that a supported older cluster still wants
  // the previous version, so the answer genuinely depends on the target.
  const parts = version.split(".").map((p) => Number(p) || 0);
  const minor = parts[1] ?? 0;

  if (kind === "HorizontalPodAutoscaler" && minor < 23) return "autoscaling/v2beta2";
  if (kind === "PodDisruptionBudget" && minor < 21) return "policy/v1beta1";
  if (kind === "CronJob" && minor < 21) return "batch/v1beta1";
  if (kind === "EndpointSlice" && minor < 21) return "discovery.k8s.io/v1beta1";

  return current;
};

/** The versions this table covers, newest first. */
export const KNOWN_VERSIONS = [
  "1.33", "1.32", "1.31", "1.30", "1.29", "1.28", "1.27", "1.26", "1.25",
  "1.24", "1.23", "1.22", "1.21", "1.20", "1.19", "1.18", "1.16",
];

export const TABLE_COVERS_THROUGH = "1.33";

// ---------------------------------------------------------------------------
// The reference page view
// ---------------------------------------------------------------------------

export const K8S_API_VERSION_GROUPS: ReferenceGroup[] = [
  {
    title: "Removed with no replacement",
    blurb:
      "One entry, and it is the one that catches people hardest, because every other removal on this page is a move and this is a deletion.",
    entries: [
      {
        code: "policy/v1beta1 PodSecurityPolicy",
        name: "removed in 1.25, deprecated in 1.21",
        meaning:
          "PodSecurityPolicy was deleted rather than moved. There is no v1 and no successor object. Clusters upgrading past 1.25 with PSPs in place lose the enforcement entirely, silently, because the objects simply stop being served and nothing takes over.",
        action:
          "Move to Pod Security Admission, which is built into the API server and is configured with labels on the Namespace rather than as an object you apply. It has three levels and two modes, so a namespace can warn before it enforces.",
        command: `kubectl label namespace prod \\
  pod-security.kubernetes.io/enforce=baseline \\
  pod-security.kubernetes.io/warn=restricted`,
      },
    ],
  },
  {
    title: "Removed in 1.25 and 1.26",
    blurb: "The batch of removals that the 1.24 to 1.26 upgrade path runs into.",
    entries: [
      {
        code: "batch/v1beta1 CronJob",
        name: "removed in 1.25",
        meaning: "Moved to batch/v1, which has been available since 1.21. The schema is compatible.",
        action: "Change the apiVersion to `batch/v1`. Nothing else in the object changes.",
      },
      {
        code: "policy/v1beta1 PodDisruptionBudget",
        name: "removed in 1.25",
        meaning:
          "Moved to policy/v1, and one behaviour inverted with it: an empty selector selected NO pods in v1beta1 and selects EVERY pod in the namespace in v1. A PDB with an empty selector therefore goes from protecting nothing to blocking every eviction in the namespace, which stops node drains cluster-wide.",
        action:
          "Change the apiVersion and check every PDB for an empty or absent `spec.selector` before upgrading. This one is silent and total.",
        command: `kubectl get pdb -A -o json \\
  | jq -r '.items[] | select(.spec.selector == null or (.spec.selector.matchLabels // {} | length) == 0)
      | "\\(.metadata.namespace)/\\(.metadata.name)"'`,
      },
      {
        code: "autoscaling/v2beta1 and v2beta2 HorizontalPodAutoscaler",
        name: "removed in 1.25 and 1.26",
        meaning: "Both moved to autoscaling/v2. The v2 schema is the v2beta2 schema.",
        action: "Change the apiVersion to `autoscaling/v2`. autoscaling/v1 still exists and only supports CPU.",
      },
      {
        code: "discovery.k8s.io/v1beta1 EndpointSlice",
        name: "removed in 1.25",
        meaning: "Moved to discovery.k8s.io/v1. The `topology` map became `deprecatedTopology` and the zone moved into its own field.",
        action: "Change the apiVersion, and read the zone from `zone` rather than from `topology`.",
      },
    ],
  },
  {
    title: "Removed in 1.22",
    blurb:
      "The largest single batch of removals Kubernetes has had, and the one most legacy manifests still trip on.",
    entries: [
      {
        code: "extensions/v1beta1 and networking.k8s.io/v1beta1 Ingress",
        name: "removed in 1.22",
        meaning:
          "Moved to networking.k8s.io/v1, and the schema changed with it: `backend.serviceName` and `backend.servicePort` became `backend.service.name` and `backend.service.port`, and `pathType` became required with no default.",
        action:
          "Change the apiVersion AND restructure the backend. The Ingress converter on this site does both, including the annotation changes each controller needs.",
      },
      {
        code: "apiextensions.k8s.io/v1beta1 CustomResourceDefinition",
        name: "removed in 1.22",
        meaning:
          "Moved to v1, which requires a structural schema. A CRD that had no validation section at all is rejected until one is added, so this is not a one-line change.",
        action: "Add a `schema.openAPIV3Schema` with `type: object` at minimum, and set one version as `storage: true`.",
      },
      {
        code: "admissionregistration.k8s.io/v1beta1 webhooks",
        name: "removed in 1.22",
        meaning:
          "Moved to v1, which makes `sideEffects` and `admissionReviewVersions` required. A webhook missing either is rejected.",
        action: "Add `sideEffects: None` and `admissionReviewVersions: [\"v1\"]`.",
      },
      {
        code: "rbac.authorization.k8s.io/v1beta1",
        name: "removed in 1.22",
        meaning: "Role, RoleBinding, ClusterRole and ClusterRoleBinding all moved to v1. The schema is identical.",
        action: "Change the apiVersion.",
      },
      {
        code: "certificates.k8s.io/v1beta1 CertificateSigningRequest",
        name: "removed in 1.22",
        meaning: "Moved to v1, which makes `spec.signerName` required.",
        action: "Add a `signerName`, usually `kubernetes.io/kube-apiserver-client`.",
      },
    ],
  },
  {
    title: "Removed in 1.16",
    blurb: "Old enough that anything still on these has not been upgraded in years, and new enough to still turn up in vendored charts.",
    entries: [
      {
        code: "extensions/v1beta1, apps/v1beta1, apps/v1beta2",
        name: "removed in 1.16",
        meaning:
          "Deployment, DaemonSet, ReplicaSet and StatefulSet all moved to apps/v1. apps/v1 makes `spec.selector` required AND immutable, which the beta versions did not: they defaulted it from the pod template labels.",
        action:
          "Add an explicit `spec.selector.matchLabels` matching the template labels. Because it is immutable, an existing Deployment whose selector would change has to be deleted and recreated rather than applied over.",
      },
    ],
  },
  {
    title: "What this table is not",
    blurb: "Stated plainly, because a reference that does not name its limits gets trusted past them.",
    entries: [
      {
        code: "Not a field-level schema",
        meaning:
          "This covers apiVersion and kind. It does not know whether the fields inside an object are valid for your cluster version, because that would mean shipping megabytes of OpenAPI and being wrong whenever your cluster differs from the copy bundled here.",
        action:
          "`kubectl apply --dry-run=server` asks your actual cluster, which is the only thing that can answer a field-level question correctly.",
        command: `kubectl apply --dry-run=server -f manifest.yaml`,
      },
      {
        code: "Not custom resources",
        meaning:
          "Every kind here is a built-in. A CRD's versions are decided by whoever wrote it, and guessing at one would be worse than saying nothing.",
        action: "`kubectl api-resources` and `kubectl explain <kind>` read the versions your cluster actually serves.",
        command: `kubectl api-resources --api-group=example.com
kubectl explain widgets --recursive`,
      },
    ],
  },
];
