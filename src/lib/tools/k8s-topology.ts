// The object graph in a bundle of manifests, and above all what points at
// nothing.
//
// Kubernetes has no foreign keys. A Deployment names a ConfigMap with a string,
// an Ingress names a Service with a string, and nothing checks either one at
// apply time. The API server accepts every object, `kubectl get` lists them all
// as fine, and the failure surfaces somewhere else entirely: a pod stuck in
// ContainerCreating with the reason buried in `kubectl describe`, or a route
// returning 503 while every object involved reports healthy. A broken reference
// in Kubernetes is almost always silent, so the graph is the fastest way to see
// one.
//
// Everything here is scoped to the paste. An object this bundle does not
// contain may perfectly well exist in the cluster, so an unresolvable reference
// is reported as "not in this input" rather than as "does not exist", the same
// way rbac.ts words an unresolvable roleRef.
//
// Label matching is reimplemented here rather than imported because the helpers
// in k8s-service.ts are module-private. The rules are deliberately identical:
// a Service selector is equality only, it is a flat map with no matchLabels
// wrapper and no matchExpressions, and it matches pod template labels within
// the Service's own namespace. A PodDisruptionBudget and a NetworkPolicy use a
// full metav1.LabelSelector instead, which is a different type with different
// empty-value semantics, and conflating the two is how a selector that matches
// nothing gets reported as matching everything.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding, Lens, Severity } from "./findings";
import type { Diagram, DiagramTone, DiagramTrack } from "./diagram";

type Doc = Record<string, any>;

const isRecord = (value: unknown): value is Doc =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The entries of a list that are actually objects.
 *
 * A bare `- ` is legal YAML and parses to null, and it is exactly what a Helm
 * conditional renders when its branch is false, so it arrives here from real
 * charts. Guarding a list with Array.isArray and then reading fields off its
 * elements is the recurring way this class of parser throws. A null entry names
 * no object, so it can carry no reference, and dropping it changes no edge.
 */
const records = (value: unknown): Doc[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** Scalars only. A map value that is itself a map is not a label value. */
const str = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";

const strMap = (value: unknown): Record<string, string> => {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    }
  }
  return out;
};

const showLabels = (labels: Record<string, string>): string =>
  Object.entries(labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ") || "(none)";

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

/**
 * The column each kind occupies in the picture, ordered by what depends on
 * what: traffic enters at 0 and identity is the deepest thing a workload pulls
 * in. It is also the sort order of the text output, so a bundle reads top to
 * bottom in the direction a request travels.
 */
const LAYER: Record<string, number> = {
  Ingress: 0,
  Service: 1,
  HorizontalPodAutoscaler: 1,
  PodDisruptionBudget: 1,
  NetworkPolicy: 1,
  Deployment: 2,
  StatefulSet: 2,
  DaemonSet: 2,
  ReplicaSet: 2,
  Job: 2,
  CronJob: 2,
  Pod: 2,
  ConfigMap: 3,
  Secret: 3,
  PersistentVolumeClaim: 3,
  ServiceAccount: 4,
  Role: 5,
  ClusterRole: 5,
  RoleBinding: 5,
  ClusterRoleBinding: 5,
};

const LAYERS = 6;

const WORKLOAD_KINDS = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
  "Pod",
]);

const CLUSTER_SCOPED = new Set(["ClusterRole", "ClusterRoleBinding"]);

/** kubectl's own short names, so the lane labels read the way you type them. */
const SHORT_KIND: Record<string, string> = {
  Ingress: "ing",
  Service: "svc",
  HorizontalPodAutoscaler: "hpa",
  PodDisruptionBudget: "pdb",
  NetworkPolicy: "netpol",
  Deployment: "deploy",
  StatefulSet: "sts",
  DaemonSet: "ds",
  ReplicaSet: "rs",
  Job: "job",
  CronJob: "cj",
  Pod: "pod",
  ConfigMap: "cm",
  Secret: "secret",
  PersistentVolumeClaim: "pvc",
  ServiceAccount: "sa",
  Role: "role",
  ClusterRole: "clusterrole",
  RoleBinding: "rb",
  ClusterRoleBinding: "crb",
};

const nodeKey = (kind: string, namespace: string, name: string): string =>
  `${kind}|${CLUSTER_SCOPED.has(kind) ? "" : namespace}|${name}`;

const nodeId = (kind: string, namespace: string, name: string): string =>
  CLUSTER_SCOPED.has(kind) ? `${kind}/${name}` : `${kind}/${namespace}/${name}`;

// ---------------------------------------------------------------------------
// Graph model
// ---------------------------------------------------------------------------

interface Node {
  key: string;
  id: string;
  kind: string;
  name: string;
  namespace: string;
  layer: number;
  /** Suppresses the orphan finding when an absent edge is the normal case. */
  neverOrphan: boolean;
}

type Relation = "references" | "selects" | "generates";

interface Edge {
  from: string;
  toKey: string;
  toId: string;
  toLayer: number;
  /** How the reference is written, e.g. `volume "config"`. */
  via: string;
  relation: Relation;
  resolved: boolean;
}

/**
 * How a pod-spec reference fails when its target is absent. These are genuinely
 * different failures and are the reason this page reports them separately: a
 * volume hangs the pod at mount time with nothing in its status, an env
 * reference lets the pod schedule and pull and then refuses to start it, and a
 * missing imagePullSecret does not block anything at all.
 */
type RefMode = "volume" | "env" | "storage" | "pull" | "identity";

interface Ref {
  kind: string;
  name: string;
  via: string;
  mode: RefMode;
  /** `optional: true` makes an absent target legal, so it is not a failure. */
  optional: boolean;
}

const MODE_RANK: RefMode[] = ["volume", "env", "storage", "identity", "pull"];

const MISSING_REF: Record<
  RefMode,
  { id: string; severity: Severity; lens: Lens; detail: string; fix: string }
> = {
  volume: {
    id: "TOPO_VOLUME_SOURCE_MISSING",
    severity: "high",
    lens: "reliability",
    detail:
      "A volume backed by a ConfigMap or Secret that does not exist leaves the pod in ContainerCreating indefinitely. The kubelet retries the mount forever, the pod never reaches Running, and the reason appears only in the events at the bottom of kubectl describe pod. Nothing about the workload object itself looks wrong.",
    fix: "Apply the object into the same namespace, or set optional: true on the volume source if the pod is genuinely meant to start without it.",
  },
  env: {
    id: "TOPO_ENV_SOURCE_MISSING",
    severity: "high",
    lens: "reliability",
    detail:
      "An env var taken from a configMapKeyRef, secretKeyRef or envFrom fails the container at start with CreateContainerConfigError, which is a different failure from a missing volume. The pod is scheduled and the image is pulled first, so the workload looks like it is nearly up and then will not start, which reads as an application fault rather than a missing object.",
    fix: "Apply the object, or mark the reference optional: true, which leaves the variable unset instead of blocking the container.",
  },
  storage: {
    id: "TOPO_PVC_MISSING",
    severity: "high",
    lens: "reliability",
    detail:
      "A pod naming a PersistentVolumeClaim that does not exist stays Pending: the scheduler refuses to place it and the event reads persistentvolumeclaim not found. A claimName is never created for you, which is the difference between this and a StatefulSet volumeClaimTemplate.",
    fix: "Apply the PVC, or move the volume into a StatefulSet volumeClaimTemplate if what you want is one claim per replica.",
  },
  pull: {
    id: "TOPO_IMAGE_PULL_SECRET_MISSING",
    severity: "medium",
    lens: "reliability",
    detail:
      "A missing imagePullSecret does not block the pod the way a missing env Secret does. The kubelet records that it could not find the secret and falls back to an anonymous pull, so a public image still starts and a private one fails with an ImagePullBackOff naming the registry rather than the secret. That is why this one is usually diagnosed last.",
    fix: "Apply the Secret with type kubernetes.io/dockerconfigjson, or attach it to the ServiceAccount instead so every pod using that identity inherits it.",
  },
  identity: {
    id: "TOPO_SERVICEACCOUNT_MISSING",
    severity: "high",
    lens: "reliability",
    detail:
      "A pod naming a ServiceAccount that does not exist is accepted and never starts. The controller records error looking up service account and retries, so the workload sits at zero ready replicas with nothing wrong in the pod spec. Only the default ServiceAccount is created automatically in a namespace; a named one is not.",
    fix: "Apply the ServiceAccount into the same namespace, or drop serviceAccountName to fall back to default.",
  },
};

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

/** Equality-only, which is all a Service selector can be. */
const equalityMatches = (
  selector: Record<string, string>,
  labels: Record<string, string>,
): boolean => Object.entries(selector).every(([k, v]) => labels[k] === v);

interface Requirement {
  key: string;
  operator: "In" | "NotIn" | "Exists" | "DoesNotExist";
  values: string[];
}

interface ParsedSelector {
  /** The field was present in the manifest at all. */
  present: boolean;
  /** Present and `{}`, which selects every pod in the namespace. */
  empty: boolean;
  requirements: Requirement[];
  /** A requirement this tool could not read, so "matches nothing" is unsafe. */
  unreadable: boolean;
}

/**
 * A metav1.LabelSelector, as used by PodDisruptionBudget and NetworkPolicy.
 * Unreadable requirements are tracked rather than dropped: silently ignoring a
 * matchExpression would turn a narrow selector into a wide one and report a
 * match that will not happen, which is the false positive this page can least
 * afford.
 */
const parseLabelSelector = (value: unknown): ParsedSelector => {
  if (value === undefined || value === null) {
    return { present: false, empty: false, requirements: [], unreadable: false };
  }
  if (!isRecord(value)) {
    return { present: true, empty: false, requirements: [], unreadable: true };
  }

  const requirements: Requirement[] = [];
  let unreadable = false;

  for (const [k, v] of Object.entries(strMap(value.matchLabels))) {
    requirements.push({ key: k, operator: "In", values: [v] });
  }
  if (value.matchLabels !== undefined && !isRecord(value.matchLabels)) {
    if (value.matchLabels !== null) unreadable = true;
  }

  for (const expr of records(value.matchExpressions)) {
    const key = str(expr.key);
    const operator = str(expr.operator);
    if (
      key === "" ||
      (operator !== "In" &&
        operator !== "NotIn" &&
        operator !== "Exists" &&
        operator !== "DoesNotExist")
    ) {
      unreadable = true;
      continue;
    }
    const values = Array.isArray(expr.values)
      ? expr.values.map(str).filter((v) => v !== "")
      : [];
    requirements.push({ key, operator, values });
  }
  if (value.matchExpressions !== undefined && value.matchExpressions !== null) {
    if (!Array.isArray(value.matchExpressions)) unreadable = true;
  }

  return {
    present: true,
    empty: requirements.length === 0 && !unreadable,
    requirements,
    unreadable,
  };
};

const setMatches = (
  selector: ParsedSelector,
  labels: Record<string, string>,
): boolean =>
  selector.requirements.every((r) => {
    const has = Object.prototype.hasOwnProperty.call(labels, r.key);
    switch (r.operator) {
      case "In":
        return has && r.values.includes(labels[r.key]);
      case "NotIn":
        return !has || !r.values.includes(labels[r.key]);
      case "Exists":
        return has;
      case "DoesNotExist":
        return !has;
    }
  });

// ---------------------------------------------------------------------------
// Pod templates
// ---------------------------------------------------------------------------

const podSpecOf = (doc: Doc): Doc => {
  const kind = str(doc.kind);
  if (kind === "Pod") return isRecord(doc.spec) ? doc.spec : {};
  if (kind === "CronJob") {
    const spec = doc.spec?.jobTemplate?.spec?.template?.spec;
    return isRecord(spec) ? spec : {};
  }
  const spec = doc.spec?.template?.spec;
  return isRecord(spec) ? spec : {};
};

/** What a Service selector actually matches. Not the object's own labels. */
const podLabelsOf = (doc: Doc): Record<string, string> => {
  const kind = str(doc.kind);
  if (kind === "Pod") return strMap(doc.metadata?.labels);
  if (kind === "CronJob") {
    return strMap(doc.spec?.jobTemplate?.spec?.template?.metadata?.labels);
  }
  return strMap(doc.spec?.template?.metadata?.labels);
};

/** Every object a pod spec names, with the field that names it. */
const refsOfPodSpec = (spec: Doc): Ref[] => {
  const refs: Ref[] = [];

  const push = (
    kind: string,
    name: string,
    via: string,
    mode: RefMode,
    optional: unknown,
  ) => {
    if (name === "") return;
    refs.push({ kind, name, via, mode, optional: optional === true });
  };

  for (const volume of records(spec.volumes)) {
    const vname = str(volume.name) || "(unnamed)";

    if (isRecord(volume.configMap)) {
      push("ConfigMap", str(volume.configMap.name), `volume "${vname}"`, "volume", volume.configMap.optional);
    }
    // A secret volume names the object with secretName, not name. Getting that
    // one field wrong is a silent no-op in hand-written manifests too.
    if (isRecord(volume.secret)) {
      push("Secret", str(volume.secret.secretName), `volume "${vname}"`, "volume", volume.secret.optional);
    }
    if (isRecord(volume.persistentVolumeClaim)) {
      push(
        "PersistentVolumeClaim",
        str(volume.persistentVolumeClaim.claimName),
        `volume "${vname}"`,
        "storage",
        false,
      );
    }
    if (isRecord(volume.projected)) {
      for (const source of records(volume.projected.sources)) {
        if (isRecord(source.configMap)) {
          push("ConfigMap", str(source.configMap.name), `projected volume "${vname}"`, "volume", source.configMap.optional);
        }
        if (isRecord(source.secret)) {
          push("Secret", str(source.secret.name), `projected volume "${vname}"`, "volume", source.secret.optional);
        }
      }
    }
  }

  const containers = [
    ...records(spec.initContainers).map((c) => ({ c, label: "init container" })),
    ...records(spec.containers).map((c) => ({ c, label: "container" })),
    ...records(spec.ephemeralContainers).map((c) => ({ c, label: "ephemeral container" })),
  ];

  for (const { c, label } of containers) {
    const cname = str(c.name) || "(unnamed)";

    for (const source of records(c.envFrom)) {
      if (isRecord(source.configMapRef)) {
        push("ConfigMap", str(source.configMapRef.name), `envFrom in ${label} "${cname}"`, "env", source.configMapRef.optional);
      }
      if (isRecord(source.secretRef)) {
        push("Secret", str(source.secretRef.name), `envFrom in ${label} "${cname}"`, "env", source.secretRef.optional);
      }
    }

    for (const entry of records(c.env)) {
      const from = entry.valueFrom;
      if (!isRecord(from)) continue;
      const ename = str(entry.name) || "(unnamed)";
      if (isRecord(from.configMapKeyRef)) {
        push("ConfigMap", str(from.configMapKeyRef.name), `env ${ename} in ${label} "${cname}"`, "env", from.configMapKeyRef.optional);
      }
      if (isRecord(from.secretKeyRef)) {
        push("Secret", str(from.secretKeyRef.name), `env ${ename} in ${label} "${cname}"`, "env", from.secretKeyRef.optional);
      }
    }
  }

  for (const pull of records(spec.imagePullSecrets)) {
    push("Secret", str(pull.name), "imagePullSecrets", "pull", false);
  }

  // serviceAccount is the deprecated spelling and still works, so a manifest
  // using it has a real reference that must not be missed.
  const sa = str(spec.serviceAccountName) || str(spec.serviceAccount);
  if (sa !== "") {
    push("ServiceAccount", sa, "serviceAccountName", "identity", false);
  }

  return refs;
};

/** Key references, which fail differently from a missing object. */
interface KeyRef {
  kind: "ConfigMap" | "Secret";
  name: string;
  key: string;
  via: string;
  optional: boolean;
}

const keyRefsOfPodSpec = (spec: Doc): KeyRef[] => {
  const out: KeyRef[] = [];
  const containers = [
    ...records(spec.initContainers).map((c) => ({ c, label: "init container" })),
    ...records(spec.containers).map((c) => ({ c, label: "container" })),
  ];

  for (const { c, label } of containers) {
    const cname = str(c.name) || "(unnamed)";
    for (const entry of records(c.env)) {
      const from = entry.valueFrom;
      if (!isRecord(from)) continue;
      const ename = str(entry.name) || "(unnamed)";
      for (const [field, kind] of [
        ["configMapKeyRef", "ConfigMap"],
        ["secretKeyRef", "Secret"],
      ] as const) {
        const ref = from[field];
        if (!isRecord(ref)) continue;
        const name = str(ref.name);
        const key = str(ref.key);
        if (name === "" || key === "") continue;
        out.push({
          kind,
          name,
          key,
          via: `env ${ename} in ${label} "${cname}"`,
          optional: ref.optional === true,
        });
      }
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

const fail = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

/** Lane cap. Past this the picture stops being readable and the list takes over. */
const MAX_ROWS = 26;

export const analyzeTopology = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return fail(
      "Nothing to graph",
      "Paste a bundle of manifests separated by ---, or the output of kubectl get -o yaml, or a rendered Helm template. The more of the release you paste, the fewer references have to be reported as unresolvable.",
    );
  }

  const docs: Doc[] = [];
  try {
    loadAll(src, (doc) => {
      if (isRecord(doc)) docs.push(doc);
    });
  } catch (err) {
    return fail(
      "Could not parse the YAML",
      err instanceof Error ? err.message : String(err),
    );
  }

  // --- nodes ---------------------------------------------------------------

  const nodes = new Map<string, Node>();
  const byKind = new Map<string, Doc[]>();
  const untracked = new Map<string, number>();
  /**
   * Every object in the paste, tracked kinds and untracked alike. An HPA whose
   * scaleTargetRef names an Argo Rollout points at something that IS in the
   * input, and reporting it as absent because this tool does not follow that
   * kind would be a false positive on a perfectly working release.
   */
  const pasted = new Set<string>();

  for (const doc of docs) {
    const kind = str(doc.kind);
    const name = str(doc.metadata?.name);
    if (kind === "" || name === "") continue;

    pasted.add(nodeKey(kind, str(doc.metadata?.namespace) || "default", name));

    if (!(kind in LAYER)) {
      untracked.set(kind, (untracked.get(kind) ?? 0) + 1);
      continue;
    }

    const namespace = str(doc.metadata?.namespace) || "default";
    const key = nodeKey(kind, namespace, name);

    // The default ServiceAccount is used implicitly by every pod that names no
    // other one, so nothing referencing it here is not evidence of anything.
    const neverOrphan = kind === "ServiceAccount" && name === "default";

    if (!nodes.has(key)) {
      nodes.set(key, {
        key,
        id: nodeId(kind, namespace, name),
        kind,
        name,
        namespace,
        layer: LAYER[kind],
        neverOrphan,
      });
    }
    byKind.set(kind, [...(byKind.get(kind) ?? []), doc]);
  }

  if (nodes.size === 0) {
    return fail(
      "No objects this tool follows",
      untracked.size > 0
        ? `Found ${[...untracked.entries()].map(([k, n]) => `${n} ${k}`).join(", ")}, none of which carry references this tool resolves. Paste the workloads, Services, Ingresses, ConfigMaps and Secrets of a release together.`
        : "Nothing here has a kind and a metadata.name that this tool traces. Paste the workloads, Services, Ingresses, ConfigMaps and Secrets of a release together, separated by ---.",
    );
  }

  const findings: Finding[] = [];
  const edges: Edge[] = [];
  /** Objects that named something, whether or not it resolved. */
  const referencing = new Set<string>();
  /** Objects something named. */
  const referenced = new Set<string>();
  /** Selectors that matched nothing, counted for the picture and the verdict. */
  let emptySelectors = 0;
  /** Objects whose selector matched no pod template. Toned separately. */
  const matchesNothing = new Set<string>();

  const has = (kind: string, namespace: string, name: string): boolean =>
    pasted.has(nodeKey(kind, namespace, name));

  const link = (
    from: Node,
    kind: string,
    namespace: string,
    name: string,
    via: string,
    relation: Relation = "references",
  ): boolean => {
    const key = nodeKey(kind, namespace, name);
    const resolved = nodes.has(key) || pasted.has(key);
    referencing.add(from.key);
    if (resolved) referenced.add(key);
    edges.push({
      from: from.key,
      toKey: key,
      toId: nodeId(kind, namespace, name),
      toLayer: LAYER[kind] ?? LAYERS - 1,
      via,
      relation,
      resolved,
    });
    return resolved;
  };

  // --- workloads and their pod templates -----------------------------------

  interface WorkloadInfo {
    node: Node;
    podLabels: Record<string, string>;
    ownLabels: Record<string, string>;
  }

  const workloads: WorkloadInfo[] = [];

  for (const kind of WORKLOAD_KINDS) {
    for (const doc of byKind.get(kind) ?? []) {
      const namespace = str(doc.metadata?.namespace) || "default";
      const node = nodes.get(nodeKey(kind, namespace, str(doc.metadata?.name)));
      if (!node) continue;

      workloads.push({
        node,
        podLabels: podLabelsOf(doc),
        ownLabels: strMap(doc.metadata?.labels),
      });

      const spec = podSpecOf(doc);

      // Group by target so one absent ConfigMap mounted twice is one finding
      // with both fields listed, rather than two cards saying the same thing.
      // Every namespace gets a default ServiceAccount created for it, so its
      // absence from a paste means nothing. Drawing that edge as dangling would
      // put a finding on the most ordinary pod spec there is.
      const traceable = refsOfPodSpec(spec).filter(
        (r) =>
          !(
            r.kind === "ServiceAccount" &&
            r.name === "default" &&
            !has("ServiceAccount", namespace, "default")
          ),
      );

      const grouped = new Map<string, Ref[]>();
      for (const ref of traceable) {
        const gkey = `${ref.kind}|${ref.name}`;
        grouped.set(gkey, [...(grouped.get(gkey) ?? []), ref]);
        link(node, ref.kind, namespace, ref.name, ref.via);
      }

      for (const refs of grouped.values()) {
        const { kind: refKind, name: refName } = refs[0];
        if (has(refKind, namespace, refName)) continue;

        const target = nodeId(refKind, namespace, refName);
        const vias = refs.map((r) => r.via);
        const required = refs.filter((r) => !r.optional);

        if (required.length === 0) {
          findings.push({
            id: "TOPO_OPTIONAL_REF_MISSING",
            severity: "info",
            lens: "reliability",
            title: `${node.id} references ${target}, which is not in this input, and marks it optional`,
            resource: node.id,
            detail:
              "optional: true means the pod starts with the value simply absent, so this is not a failure. It is worth seeing anyway, because the usual symptom is an application reading an empty string and choosing a default nobody wrote down.",
            fix: "Confirm the container handles the value being unset, or apply the object if the default is not what you want in this environment.",
            evidence: vias.join("\n"),
          });
          continue;
        }

        // Rank by how the pod dies, and report the worst one, so a ConfigMap
        // mounted as a volume and read in env is described by the mount that
        // hangs it rather than by the env that would have failed later.
        const mode =
          MODE_RANK.find((m) => required.some((r) => r.mode === m)) ?? "env";
        const rule = MISSING_REF[mode];

        findings.push({
          id: rule.id,
          severity: rule.severity,
          lens: rule.lens,
          title: `${node.id} references ${target}, which is not in this input`,
          resource: node.id,
          detail: `${rule.detail} Referenced objects are always resolved in the workload's own namespace, ${namespace} here, and this tool can only see what you pasted.`,
          fix: rule.fix,
          evidence: required.map((r) => r.via).join("\n"),
        });
      }

      // A key that is absent from an object that IS here is a separate failure
      // from the object being absent, and it is the one that survives review:
      // the ConfigMap exists, the name is right, and the container still will
      // not start.
      for (const ref of keyRefsOfPodSpec(spec)) {
        const holder = (byKind.get(ref.kind) ?? []).find(
          (d) =>
            str(d.metadata?.name) === ref.name &&
            (str(d.metadata?.namespace) || "default") === namespace,
        );
        if (!holder) continue;

        const keys = new Set([
          ...Object.keys(isRecord(holder.data) ? holder.data : {}),
          ...Object.keys(isRecord(holder.binaryData) ? holder.binaryData : {}),
          ...Object.keys(isRecord(holder.stringData) ? holder.stringData : {}),
        ]);
        if (keys.has(ref.key)) continue;

        findings.push({
          id: ref.optional ? "TOPO_OPTIONAL_KEY_MISSING" : "TOPO_ENV_KEY_MISSING",
          severity: ref.optional ? "info" : "high",
          lens: "reliability",
          title: `${node.id} reads key "${ref.key}" from ${nodeId(ref.kind, namespace, ref.name)}, which does not define it`,
          resource: node.id,
          detail: ref.optional
            ? `The ${ref.kind} is here and the key is not, and the reference is optional, so the container starts with the variable unset. The keys it does define are listed below.`
            : `The ${ref.kind} exists and the name is right, so this passes every review, and the container still fails at start with CreateContainerConfigError. A key reference is resolved when the container is created, not when the pod is admitted, so nothing rejects the manifest.`,
          fix: `Add "${ref.key}" to the ${ref.kind}, or point the reference at one of the keys it has.`,
          evidence: `${ref.via}\nkeys present: ${[...keys].join(", ") || "(none)"}`,
        });
      }

      // volumeClaimTemplates generate PVCs, they do not reference them. Drawing
      // them as references would report every StatefulSet as broken.
      if (kind === "StatefulSet") {
        const replicas =
          typeof doc.spec?.replicas === "number" && doc.spec.replicas >= 0
            ? doc.spec.replicas
            : 1;
        for (const template of records(doc.spec?.volumeClaimTemplates)) {
          const tname = str(template.metadata?.name);
          if (tname === "") continue;
          const generated =
            replicas === 0
              ? `${tname}-${node.name}-* (replicas: 0, none yet)`
              : replicas === 1
                ? `${tname}-${node.name}-0`
                : `${tname}-${node.name}-0..${replicas - 1}`;
          edges.push({
            from: node.key,
            toKey: `generated|${node.key}|${tname}`,
            toId: `PersistentVolumeClaim/${namespace}/${generated}`,
            toLayer: LAYER.PersistentVolumeClaim,
            via: `volumeClaimTemplate "${tname}"`,
            relation: "generates",
            resolved: true,
          });
          referencing.add(node.key);
        }
      }
    }
  }

  const workloadsIn = (namespace: string) =>
    workloads.filter((w) => w.node.namespace === namespace);

  // --- Services ------------------------------------------------------------

  interface ServiceInfo {
    node: Node;
    type: string;
    selector: Record<string, string>;
    ports: Doc[];
    /** Workloads whose pod template this Service selects, in its namespace. */
    matches: WorkloadInfo[];
    /** Selector present and matching nothing here. Not the same as absent. */
    reachesNothing: boolean;
  }

  const services = new Map<string, ServiceInfo>();

  for (const doc of byKind.get("Service") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(nodeKey("Service", namespace, str(doc.metadata?.name)));
    if (!node) continue;

    const type = str(doc.spec?.type) || "ClusterIP";
    const selector = strMap(doc.spec?.selector);
    const info: ServiceInfo = {
      node,
      type,
      selector,
      ports: records(doc.spec?.ports),
      matches: [],
      reachesNothing: false,
    };
    services.set(node.key, info);

    // A Service selector is map[string]string, so a matchLabels wrapper makes
    // it unmarshal to nothing. strMap has already dropped the nested map, which
    // would leave an empty selector and read as the deliberate selectorless
    // case, so the shape is checked before that branch rather than after it.
    if (
      isRecord(doc.spec?.selector) &&
      ("matchLabels" in doc.spec.selector || "matchExpressions" in doc.spec.selector)
    ) {
      referencing.add(node.key);
      matchesNothing.add(node.key);
      emptySelectors += 1;
      info.reachesNothing = true;
      findings.push({
        id: "TOPO_SERVICE_SELECTOR_SHAPE",
        severity: "high",
        lens: "validity",
        title: `${node.id} has a matchLabels or matchExpressions wrapper inside spec.selector`,
        resource: node.id,
        detail:
          "A Service selector is not a LabelSelector. It is a flat map of label keys to values, equality only, with no matchLabels wrapper and no matchExpressions. The API server rejects the nested map while unmarshalling into map[string]string and the error names the Go type rather than the field, so it reads as a parse problem rather than as the wrong shape.",
        fix: "Delete the matchLabels line and dedent its contents one level. If you need set-based matching, a Service cannot do it: put the distinguishing label on the pod template instead.",
      });
      continue;
    }

    // An ExternalName Service is a CNAME and has no pods by design; a Service
    // with no selector gets its endpoints from an EndpointSlice this tool
    // cannot see. Neither is a broken reference, so neither is reported here.
    if (type === "ExternalName" || Object.keys(selector).length === 0) {
      node.neverOrphan = true;
      continue;
    }

    info.matches = workloadsIn(namespace).filter((w) =>
      equalityMatches(selector, w.podLabels),
    );

    for (const match of info.matches) {
      edges.push({
        from: node.key,
        toKey: match.node.key,
        toId: match.node.id,
        toLayer: match.node.layer,
        via: `selector ${showLabels(selector)}`,
        relation: "selects",
        resolved: true,
      });
      referencing.add(node.key);
      referenced.add(match.node.key);
    }

    if (info.matches.length > 0) continue;

    referencing.add(node.key);

    // With no pod template anywhere in the paste there is nothing to match
    // against, so "this Service has no endpoints" would be a claim about the
    // cluster rather than about the input. It stays an observation, and the
    // Ingress checks below stay quiet for the same reason.
    if (workloads.length === 0) {
      findings.push({
        id: "TOPO_SERVICE_NOTHING_TO_MATCH",
        severity: "info",
        lens: "reliability",
        title: `${node.id} has a selector and this input has no pod template to match it against`,
        resource: node.id,
        detail:
          "There is no Pod, Deployment, StatefulSet, DaemonSet, Job or CronJob in this bundle, so whether this Service has endpoints cannot be answered from it. A selector is only ever matched against pod labels, which come from spec.template.metadata.labels on a workload.",
        fix: "Paste the workload alongside the Service.",
        evidence: `selector: ${showLabels(selector)}`,
      });
      continue;
    }

    info.reachesNothing = true;
    matchesNothing.add(node.key);
    emptySelectors += 1;

    // The one diagnosis worth spelling out: the selector matches the workload's
    // own metadata.labels instead of its pod template labels. Those two blocks
    // are normally written to look identical, so the mistake survives review.
    const ownLabelMatch = workloadsIn(namespace).find((w) =>
      equalityMatches(selector, w.ownLabels),
    );
    const crossNamespace = workloads.find(
      (w) => w.node.namespace !== namespace && equalityMatches(selector, w.podLabels),
    );

    findings.push({
      id: "TOPO_SERVICE_NO_PODS",
      severity: "critical",
      lens: "reliability",
      title: `${node.id} selects no pod template in this input`,
      resource: node.id,
      detail: ownLabelMatch
        ? `The selector matches metadata.labels on ${ownLabelMatch.node.id}, but a Service selects pods, and pod labels come from spec.template.metadata.labels. The Service is created, gets a ClusterIP, resolves in DNS and has no endpoints, so every connection to it is refused with nothing logged anywhere.`
        : crossNamespace
          ? `${crossNamespace.node.id} matches, but it is in another namespace and a Service only ever selects pods in its own. The Service is created, resolves in DNS and has no endpoints.`
          : "A Service whose selector matches nothing is accepted by the API server, reports healthy in kubectl get svc, and refuses every connection. Nothing at apply time says a word, which is why this is the most common silent wiring failure in Kubernetes.",
      fix: ownLabelMatch
        ? `Copy the labels from spec.template.metadata.labels on ${ownLabelMatch.node.id}, or add the missing labels to the pod template.`
        : "Check the selector against spec.template.metadata.labels key by key. A Service selector is an exact AND over every key, so one wrong value is the same as no match at all.",
      evidence: `selector: ${showLabels(selector)}\n${
        workloadsIn(namespace)
          .map((w) => `${w.node.id} pod labels: ${showLabels(w.podLabels)}`)
          .join("\n") || `no workload in namespace ${namespace}`
      }`,
    });
  }

  // --- Ingresses -----------------------------------------------------------

  for (const doc of byKind.get("Ingress") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(nodeKey("Ingress", namespace, str(doc.metadata?.name)));
    if (!node) continue;

    const backends: Array<{ backend: Doc; where: string }> = [];
    if (isRecord(doc.spec?.defaultBackend)) {
      backends.push({ backend: doc.spec.defaultBackend, where: "defaultBackend" });
    }
    for (const rule of records(doc.spec?.rules)) {
      const host = str(rule.host) || "*";
      for (const path of records(rule.http?.paths)) {
        backends.push({
          backend: isRecord(path.backend) ? path.backend : {},
          where: `${host}${str(path.path) || "/"}`,
        });
      }
    }

    for (const { backend, where } of backends) {
      const service = backend.service;
      if (!isRecord(service)) continue;
      const svcName = str(service.name);
      if (svcName === "") continue;

      const portName = isRecord(service.port) ? str(service.port.name) : "";
      const portNumber = isRecord(service.port) ? service.port.number : undefined;
      const portLabel =
        portName !== ""
          ? `port name "${portName}"`
          : typeof portNumber === "number"
            ? `port ${portNumber}`
            : "no port";

      const resolved = link(
        node,
        "Service",
        namespace,
        svcName,
        `${where} -> ${portLabel}`,
      );

      const target = nodeId("Service", namespace, svcName);

      if (!resolved) {
        const elsewhere = [...services.values()].find(
          (s) => s.node.name === svcName && s.node.namespace !== namespace,
        );
        findings.push({
          id: "TOPO_INGRESS_SERVICE_MISSING",
          severity: "high",
          lens: "reliability",
          title: `${node.id} routes ${where} to ${target}, which is not in this input`,
          resource: node.id,
          detail: elsewhere
            ? `A Service called ${svcName} is here in namespace ${elsewhere.node.namespace}, and an Ingress can only name a Service in its own namespace. There is no cross-namespace backend in the Ingress API, which is one of the reasons Gateway API exists.`
            : "The controller creates no upstream for a backend it cannot find, so the path returns 503 from the ingress controller itself. The Ingress object is admitted either way, and kubectl describe ingress prints the backend name without saying it does not resolve.",
          fix: elsewhere
            ? `Move the Ingress into namespace ${elsewhere.node.namespace}, or put a Service of this name in ${namespace}.`
            : `Apply the Service into namespace ${namespace}, or correct the backend name.`,
        });
        continue;
      }

      const info = services.get(nodeKey("Service", namespace, svcName));
      if (!info) continue;

      // Worse than a missing Service, because every object involved reports
      // healthy and the only symptom is the 503.
      if (info.reachesNothing) {
        findings.push({
          id: "TOPO_INGRESS_SERVICE_NO_PODS",
          severity: "critical",
          lens: "reliability",
          title: `${node.id} routes ${where} to ${target}, which has no endpoints`,
          resource: node.id,
          detail:
            "The Service exists, so nothing about this pair looks wrong: the Ingress is admitted, the Service has a ClusterIP, and both appear in kubectl get. The selector matches no pod template in this input, so the endpoint list is empty and the controller answers 503 for this path while every object involved is reported as healthy.",
          fix: `Fix the selector on ${target} so it matches the pod template labels of the workload behind it.`,
        });
      }

      // The Ingress port refers to the SERVICE port, by its name or its number.
      // The name is not the containerPort name, which is the mix-up that
      // produces a 503 with a perfectly plausible-looking manifest.
      if (portName !== "") {
        const named = info.ports.find((p) => str(p.name) === portName);
        if (!named) {
          findings.push({
            id: "TOPO_INGRESS_PORT_MISSING",
            severity: "high",
            lens: "reliability",
            title: `${node.id} asks ${target} for a port named "${portName}", which the Service does not declare`,
            resource: node.id,
            detail:
              "backend.service.port.name is matched against the name of a port on the Service, not against the containerPort name on the pod. Those are frequently different, and an Ingress naming the container's port name resolves to nothing. The controller has no upstream and the path returns 503.",
            fix: `Use one of the Service's declared port names, or address the port by number instead.`,
            evidence: `Service ports: ${
              info.ports
                .map((p) => `${str(p.name) || "(unnamed)"} -> ${str(p.port) || "?"}`)
                .join(", ") || "(none)"
            }`,
          });
        }
      } else if (typeof portNumber === "number") {
        const numbered = info.ports.find((p) => p.port === portNumber);
        if (!numbered) {
          findings.push({
            id: "TOPO_INGRESS_PORT_MISSING",
            severity: "high",
            lens: "reliability",
            title: `${node.id} asks ${target} for port ${portNumber}, which the Service does not expose`,
            resource: node.id,
            detail:
              "backend.service.port.number is the Service's own port, the one clients connect to, not the targetPort and not the containerPort. Pointing an Ingress at the container's port when the Service publishes a different number is the same 503 as a missing backend.",
            fix: `Use one of the Service's declared ports, or add ${portNumber} to the Service.`,
            evidence: `Service ports: ${
              info.ports
                .map((p) => `${str(p.port) || "?"} -> ${str(p.targetPort) || str(p.port) || "?"}`)
                .join(", ") || "(none)"
            }`,
          });
        }
      }
    }

    for (const tls of records(doc.spec?.tls)) {
      const secretName = str(tls.secretName);
      if (secretName === "") continue;
      const resolved = link(node, "Secret", namespace, secretName, "tls.secretName");
      if (resolved) continue;
      findings.push({
        id: "TOPO_INGRESS_TLS_SECRET_MISSING",
        severity: "high",
        lens: "reliability",
        title: `${node.id} terminates TLS with ${nodeId("Secret", namespace, secretName)}, which is not in this input`,
        resource: node.id,
        detail:
          "The route keeps working, which is what makes this one expensive. ingress-nginx falls back to its built-in self-signed certificate, so the site answers over HTTPS and every browser and API client rejects the certificate instead. The Ingress reports no error and the only clue is the certificate subject saying Kubernetes Ingress Controller Fake Certificate.",
        fix: `Apply the kubernetes.io/tls Secret into namespace ${namespace}, or let cert-manager create it and check the Certificate is Ready before cutting over.`,
      });
    }
  }

  // --- HPA -----------------------------------------------------------------

  for (const doc of byKind.get("HorizontalPodAutoscaler") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(
      nodeKey("HorizontalPodAutoscaler", namespace, str(doc.metadata?.name)),
    );
    if (!node) continue;

    const ref = doc.spec?.scaleTargetRef;
    if (!isRecord(ref)) continue;
    const targetKind = str(ref.kind);
    const targetName = str(ref.name);
    if (targetKind === "" || targetName === "") continue;

    const resolved = link(node, targetKind, namespace, targetName, "scaleTargetRef");
    if (resolved) continue;

    findings.push({
      id: "TOPO_HPA_TARGET_MISSING",
      severity: "medium",
      lens: "reliability",
      title: `${node.id} scales ${nodeId(targetKind, namespace, targetName)}, which is not in this input`,
      resource: node.id,
      detail:
        "An HPA with an unresolvable scaleTargetRef does nothing at all. It stays in the cluster reporting FailedGetScale, the workload keeps whatever replica count it was given, and because the HPA exists everyone assumes scaling is handled.",
      fix: `Check the kind and name in scaleTargetRef against the workload. The reference is by name within namespace ${namespace}, with no label matching involved.`,
    });
  }

  // --- PodDisruptionBudget -------------------------------------------------

  for (const doc of byKind.get("PodDisruptionBudget") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(
      nodeKey("PodDisruptionBudget", namespace, str(doc.metadata?.name)),
    );
    if (!node) continue;

    const selector = parseLabelSelector(doc.spec?.selector);

    // policy/v1 inverted the v1beta1 semantics: a null selector now matches no
    // pods and an empty one matches every pod in the namespace. A budget
    // converted from the old API keeps its YAML and changes its meaning.
    if (!selector.present) {
      referencing.add(node.key);
      matchesNothing.add(node.key);
      emptySelectors += 1;
      findings.push({
        id: "TOPO_PDB_NO_SELECTOR",
        severity: "medium",
        lens: "reliability",
        title: `${node.id} has no selector, so it protects no pods`,
        resource: node.id,
        detail:
          "In policy/v1 a null selector matches no pods and an empty selector, {}, matches every pod in the namespace. That is the reverse of policy/v1beta1, so a budget carried over from the old API can silently stop protecting anything while looking unchanged.",
        fix: "Add a selector matching the pod template labels of the workload, or use {} deliberately if the budget is meant to cover the whole namespace.",
      });
      continue;
    }

    const matches = selector.empty
      ? workloadsIn(namespace)
      : workloadsIn(namespace).filter((w) => setMatches(selector, w.podLabels));

    for (const match of matches) {
      edges.push({
        from: node.key,
        toKey: match.node.key,
        toId: match.node.id,
        toLayer: match.node.layer,
        via: selector.empty ? "selector {} (whole namespace)" : "selector",
        relation: "selects",
        resolved: true,
      });
      referencing.add(node.key);
      referenced.add(match.node.key);
    }

    if (matches.length > 0 || selector.unreadable || workloads.length === 0) continue;

    referencing.add(node.key);
    matchesNothing.add(node.key);
    emptySelectors += 1;
    findings.push({
      id: "TOPO_PDB_NO_PODS",
      severity: "medium",
      lens: "reliability",
      title: `${node.id} selects no pod template in this input`,
      resource: node.id,
      detail:
        "A PodDisruptionBudget that matches nothing is valid, reports ALLOWED DISRUPTIONS 0 and protects nothing. Node drains proceed without restriction, so the first cluster upgrade takes the workload down while the budget sits there looking like the protection is in place.",
      fix: "Match the pod template labels, not the workload's own metadata.labels. Unlike a Service selector this one accepts matchExpressions, so it can be narrowed without adding labels.",
    });
  }

  // --- NetworkPolicy -------------------------------------------------------

  for (const doc of byKind.get("NetworkPolicy") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(nodeKey("NetworkPolicy", namespace, str(doc.metadata?.name)));
    if (!node) continue;

    const selector = parseLabelSelector(doc.spec?.podSelector);

    // An empty podSelector is the deliberate namespace-wide policy and is the
    // recommended default-deny shape, so it is never a finding.
    if (!selector.present || selector.empty) {
      node.neverOrphan = true;
      continue;
    }

    const matches = workloadsIn(namespace).filter((w) => setMatches(selector, w.podLabels));

    for (const match of matches) {
      edges.push({
        from: node.key,
        toKey: match.node.key,
        toId: match.node.id,
        toLayer: match.node.layer,
        via: "podSelector",
        relation: "selects",
        resolved: true,
      });
      referencing.add(node.key);
      referenced.add(match.node.key);
    }

    if (matches.length > 0 || selector.unreadable || workloads.length === 0) continue;

    referencing.add(node.key);
    matchesNothing.add(node.key);
    emptySelectors += 1;
    findings.push({
      id: "TOPO_NETPOL_NO_PODS",
      severity: "medium",
      lens: "security",
      title: `${node.id} selects no pod template in this input`,
      resource: node.id,
      detail:
        "A NetworkPolicy only affects the pods its podSelector matches. Matching none means the policy is inert: the traffic it was written to block is still allowed, and because policies are additive and allow-only there is no error and no dropped packet to notice.",
      fix: "Match the pod template labels of the workload you meant to isolate, or use an empty podSelector to cover the whole namespace.",
    });
  }

  // --- ServiceAccounts and bindings ----------------------------------------

  for (const doc of byKind.get("ServiceAccount") ?? []) {
    const namespace = str(doc.metadata?.namespace) || "default";
    const node = nodes.get(nodeKey("ServiceAccount", namespace, str(doc.metadata?.name)));
    if (!node) continue;

    for (const pull of records(doc.imagePullSecrets)) {
      const name = str(pull.name);
      if (name === "") continue;
      if (!link(node, "Secret", namespace, name, "imagePullSecrets")) {
        findings.push({
          id: "TOPO_IMAGE_PULL_SECRET_MISSING",
          severity: "medium",
          lens: "reliability",
          title: `${node.id} attaches ${nodeId("Secret", namespace, name)}, which is not in this input`,
          resource: node.id,
          detail:
            "An imagePullSecret on a ServiceAccount is inherited by every pod using that identity, which is why it is attached here rather than on each workload. A missing one is not fatal: the kubelet falls back to an anonymous pull, so public images keep working and private ones fail with ImagePullBackOff naming the registry rather than the secret.",
          fix: "Apply the dockerconfigjson Secret into the same namespace.",
        });
      }
    }
    for (const secret of records(doc.secrets)) {
      const name = str(secret.name);
      if (name !== "") link(node, "Secret", namespace, name, "secrets");
    }
  }

  for (const kind of ["RoleBinding", "ClusterRoleBinding"] as const) {
    for (const doc of byKind.get(kind) ?? []) {
      const namespace = str(doc.metadata?.namespace) || "default";
      const node = nodes.get(nodeKey(kind, namespace, str(doc.metadata?.name)));
      if (!node) continue;

      for (const subject of records(doc.subjects)) {
        if (str(subject.kind) !== "ServiceAccount") continue;
        const name = str(subject.name);
        if (name === "") continue;
        // A ClusterRoleBinding subject must carry its own namespace; there is
        // no binding namespace to fall back to.
        const subjectNs = str(subject.namespace) || (kind === "RoleBinding" ? namespace : "");
        if (subjectNs === "") continue;
        link(node, "ServiceAccount", subjectNs, name, "subject");
      }

      const ref = doc.roleRef;
      if (!isRecord(ref)) continue;
      const refKind = str(ref.kind);
      const refName = str(ref.name);
      if (refName === "" || (refKind !== "Role" && refKind !== "ClusterRole")) continue;

      // A RoleBinding may reference a ClusterRole, which scopes that
      // ClusterRole's rules to the binding's namespace.
      const refNs = refKind === "Role" ? namespace : "";
      if (!link(node, refKind, refNs, refName, "roleRef")) {
        findings.push({
          id: "TOPO_ROLEREF_MISSING",
          severity: "low",
          lens: "validity",
          title: `${node.id} references ${nodeId(refKind, refNs, refName)}, which is not in this input`,
          resource: node.id,
          detail:
            "The binding grants whatever that role contains, and it could not be resolved here. Either the role lives elsewhere, a built-in like cluster-admin, edit or view being the usual case, or the reference is broken and the binding grants nothing.",
          fix: "Paste the role alongside the binding, or use the RBAC viewer to resolve the effective permissions. Note that roleRef is immutable: a typo means deleting and recreating the binding.",
        });
      }
    }
  }

  // --- orphans -------------------------------------------------------------

  for (const node of nodes.values()) {
    if (node.neverOrphan) continue;
    if (referencing.has(node.key) || referenced.has(node.key)) continue;

    findings.push({
      id: "TOPO_ORPHAN",
      severity: "info",
      lens: "reliability",
      title: `${node.id} is connected to nothing else in this input`,
      resource: node.id,
      detail:
        "Nothing here names it and it names nothing. That is normal for an object whose partner lives in another file or another release, and it is also what a ConfigMap left behind by a rename looks like, or a Secret whose consumer was deleted. Kubernetes garbage collects only what has an ownerReference, so neither is ever cleaned up.",
      fix: "Paste the rest of the release to see whether it connects, then delete it if nothing does.",
    });
  }

  // --- the picture ---------------------------------------------------------
  //
  // A real node graph is not something diagram.ts can draw, and a fake one
  // would be worse than none. What it does draw honestly is lanes on a shared
  // axis, so each object gets a lane, its column is its kind's depth in the
  // dependency order, and a further mark appears in every column its own
  // references land in. A lane with a single mark points at nothing and nothing
  // points at it, which is the thing this page exists to show.

  const byFrom = new Map<string, Edge[]>();
  for (const edge of edges) {
    byFrom.set(edge.from, [...(byFrom.get(edge.from) ?? []), edge]);
  }

  const ordered = [...nodes.values()].sort(
    (a, b) => a.layer - b.layer || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );

  const rows: DiagramTrack[] = ordered.slice(0, MAX_ROWS).map((node) => {
    const out = byFrom.get(node.key) ?? [];
    const broken = out.some((e) => !e.resolved);
    const reachesNothing =
      matchesNothing.has(node.key) || out.some((e) => matchesNothing.has(e.toKey));
    // Kept identical to the orphan finding, so the picture and the list cannot
    // disagree about which objects are connected to nothing.
    const orphan =
      !node.neverOrphan && !referencing.has(node.key) && !referenced.has(node.key);

    const own: DiagramTone = broken
      ? "violet"
      : reachesNothing
        ? "sky"
        : orphan
          ? "free"
          : "emerald";

    const spans: DiagramTrack["spans"] = [
      {
        start: node.layer,
        size: 1,
        tone: own,
        title: `${node.id}${
          broken
            ? ": has a reference that is not in this input"
            : reachesNothing
              ? ": reaches no pods"
              : orphan
                ? ": nothing references it and it references nothing"
                : ""
        }`,
      },
    ];

    // One mark per target column, so an object's reach reads left to right.
    const columns = new Map<number, Edge[]>();
    for (const edge of out) {
      if (edge.toLayer === node.layer) continue;
      columns.set(edge.toLayer, [...(columns.get(edge.toLayer) ?? []), edge]);
    }
    for (const [column, group] of columns) {
      const bad = group.filter((e) => !e.resolved);
      const generated = group.every((e) => e.relation === "generates");
      spans.push({
        start: column,
        size: 1,
        tone: bad.length > 0 ? "violet" : generated ? "brand" : "emerald",
        title: group
          .map(
            (e) =>
              `${e.relation === "generates" ? "generates" : "->"} ${e.toId} [${e.via}]${
                e.resolved ? "" : " NOT IN THIS INPUT"
              }`,
          )
          .join("\n"),
      });
    }

    return { label: `${SHORT_KIND[node.kind] ?? node.kind}/${node.name}`, spans };
  });

  const resolvedEdges = edges.filter((e) => e.resolved && e.relation !== "generates").length;
  const brokenEdges = edges.filter((e) => !e.resolved).length;
  const generatedEdges = edges.filter((e) => e.relation === "generates").length;

  // A block narrower than about a tenth of the bar has no room for its label,
  // so each one carries a title as well. That is the case worth naming: one
  // dangling reference among forty is exactly the sliver you cannot read.
  const segments = [
    {
      label: `${resolvedEdges} resolved`,
      size: resolvedEdges,
      tone: "emerald" as DiagramTone,
      title: `${resolvedEdges} reference${resolvedEdges === 1 ? "" : "s"} resolved to an object in this input`,
    },
    {
      label: `${emptySelectors} match nothing`,
      size: emptySelectors,
      tone: "sky" as DiagramTone,
      title: `${emptySelectors} selector${emptySelectors === 1 ? "" : "s"} matched no pod template here`,
    },
    {
      label: `${brokenEdges} dangling`,
      size: brokenEdges,
      tone: "violet" as DiagramTone,
      title: `${brokenEdges} reference${brokenEdges === 1 ? "" : "s"} named an object that is not in this input`,
    },
    {
      label: `${generatedEdges} generated`,
      size: generatedEdges,
      tone: "brand" as DiagramTone,
      title: `${generatedEdges} volumeClaimTemplate${generatedEdges === 1 ? "" : "s"}, which create their claims rather than referencing them`,
    },
    // Zero-size segments render as empty labelled blocks, so they are dropped.
  ].filter((s) => s.size > 0);

  const diagram: Diagram = {
    start: "ingress",
    end: "identity",
    segments,
    tracks: { axisStart: 0, axisSize: LAYERS, rows },
    legend: [
      { label: "Resolved in this input", tone: "emerald" },
      { label: "Selector matches nothing", tone: "sky" },
      { label: "Not in this input", tone: "violet" },
      { label: "Generated by the object", tone: "brand" },
      { label: "Connected to nothing", tone: "free" },
    ],
    caption: `The bar counts every pointer in the bundle. Below it, one lane per object, with the columns running left to right in dependency order: Ingress, then Service and the controllers that select pods, then workloads, then the ConfigMaps, Secrets and PVCs they mount, then ServiceAccounts, then roles and bindings. A second mark on a lane is a column that object's references land in, so a lane with one lonely mark is connected to nothing.${
      ordered.length > MAX_ROWS
        ? ` Showing ${MAX_ROWS} of ${ordered.length} objects; the findings below cover all of them.`
        : ""
    }`,
  };

  // --- the text graph ------------------------------------------------------

  const lines: string[] = [];
  const emitted = new Set<string>();
  const path = new Set<string>();
  const ARROW_WIDTH = 46;

  const walk = (key: string, indent: string) => {
    for (const edge of byFrom.get(key) ?? []) {
      const head = `${indent}${edge.relation === "generates" ? "generates" : "->"} ${edge.toId}`;
      lines.push(
        `${head.padEnd(ARROW_WIDTH)}  [${edge.via}]${edge.resolved ? "" : "   NOT IN THIS INPUT"}`,
      );

      if (!edge.resolved || edge.relation === "generates") continue;
      if (path.has(edge.toKey)) {
        lines.push(`${indent}   (already on this path)`);
        continue;
      }
      if (emitted.has(edge.toKey)) {
        if ((byFrom.get(edge.toKey) ?? []).length > 0) {
          lines.push(`${indent}   (expanded above)`);
        }
        continue;
      }
      emitted.add(edge.toKey);
      path.add(edge.toKey);
      walk(edge.toKey, `${indent}   `);
      path.delete(edge.toKey);
    }
  };

  const roots = ordered.filter((n) => !referenced.has(n.key));
  for (const root of roots) {
    if (emitted.has(root.key)) continue;
    emitted.add(root.key);
    path.add(root.key);
    lines.push(root.id);
    walk(root.key, "   ");
    path.delete(root.key);
    lines.push("");
  }
  // Anything left is inside a reference cycle, so it has no root to hang from.
  for (const node of ordered) {
    if (emitted.has(node.key)) continue;
    emitted.add(node.key);
    path.add(node.key);
    lines.push(`${node.id}   (reached only through a cycle)`);
    walk(node.key, "   ");
    path.delete(node.key);
    lines.push("");
  }

  if (untracked.size > 0) {
    lines.push(
      "Kinds not followed: " +
        [...untracked.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([kind, n]) => `${kind} x${n}`)
          .join(", "),
      "",
    );
  }

  // --- verdict -------------------------------------------------------------

  const objectWord = `${nodes.size} object${nodes.size === 1 ? "" : "s"}`;
  const pointers = resolvedEdges + brokenEdges + emptySelectors;
  const clean = brokenEdges === 0 && emptySelectors === 0;

  return {
    verdict: {
      ok: clean,
      title: clean
        ? `${objectWord}, ${pointers} reference${pointers === 1 ? "" : "s"}, all resolved`
        : `${brokenEdges + emptySelectors} of ${pointers} reference${pointers === 1 ? "" : "s"} lead nowhere`,
      detail: clean
        ? "Every name in this bundle resolves to an object in it, and every selector matches at least one pod template. Objects you did not paste may still exist in the cluster, so this is a statement about the input rather than about the cluster."
        : "A broken reference is silent: the API server accepts the object, kubectl get shows it as fine, and the failure appears somewhere else as a pod that will not start or a route that answers 503. Severity here ranks by how long it takes to find out, not by how broken it is, so the cases that look healthy rank above the ones that fail loudly.",
    },
    findings,
    diagram,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Object graph",
    formattedNote:
      "Resolved from this input only, and every reference is resolved inside its own namespace. An object marked NOT IN THIS INPUT may exist in the cluster. Not followed: ownerReferences, IngressClass, StorageClass, PersistentVolume binding, CSI and ephemeral volumes, webhook and CRD references, and anything a controller creates at runtime.",
    formattedApply: false,
  };
};
