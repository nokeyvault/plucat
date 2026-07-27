// Kubernetes manifest validation: YAML correctness first, then the pod
// security and cost problems that a manifest can be checked for statically.
//
// Two things this deliberately does not do. It does not validate against the
// full OpenAPI schema of a specific cluster version, because that would mean
// shipping megabytes of schema and being wrong about which version you run.
// And it does not warn about anything it cannot see in the file: a missing
// NetworkPolicy might live in another manifest, so flagging it here would be
// noise rather than a finding.

import type { AnalysisResult, Finding, Lens, Severity } from "./findings";
import { formatYaml, lintYamlLines, parseYaml } from "./yaml-lint";

interface Doc {
  value: unknown;
  /** 1-based line where this document starts in the pasted source. */
  startLine: number;
  lines: string[];
}

type Add = (f: {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
  lens?: Lens;
  line?: number;
  evidence?: string;
  resource?: string;
}) => void;

// --- object helpers --------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const get = (root: unknown, path: string): unknown => {
  let current = root;
  for (const key of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
};

const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

// --- knowledge -------------------------------------------------------------

/** apiVersions removed or deprecated, mapped to their replacement. */
const DEPRECATED_APIS: Record<string, { replacement: string; removedIn: string }> = {
  "extensions/v1beta1": { replacement: "apps/v1 or networking.k8s.io/v1", removedIn: "1.16" },
  "apps/v1beta1": { replacement: "apps/v1", removedIn: "1.16" },
  "apps/v1beta2": { replacement: "apps/v1", removedIn: "1.16" },
  "networking.k8s.io/v1beta1": { replacement: "networking.k8s.io/v1", removedIn: "1.22" },
  "rbac.authorization.k8s.io/v1beta1": { replacement: "rbac.authorization.k8s.io/v1", removedIn: "1.22" },
  "policy/v1beta1": { replacement: "policy/v1", removedIn: "1.25" },
  "batch/v1beta1": { replacement: "batch/v1", removedIn: "1.25" },
  "autoscaling/v2beta1": { replacement: "autoscaling/v2", removedIn: "1.25" },
  "autoscaling/v2beta2": { replacement: "autoscaling/v2", removedIn: "1.26" },
  "storage.k8s.io/v1beta1": { replacement: "storage.k8s.io/v1", removedIn: "1.27" },
  "flowcontrol.apiserver.k8s.io/v1beta2": { replacement: "flowcontrol.apiserver.k8s.io/v1", removedIn: "1.29" },
};

/** Capabilities that undo the container boundary. */
const DANGEROUS_CAPS: Record<string, string> = {
  ALL: "every capability, which is indistinguishable from running privileged",
  SYS_ADMIN: "mount filesystems and manipulate namespaces, a direct container escape",
  SYS_PTRACE: "attach a debugger to processes outside the container",
  SYS_MODULE: "load kernel modules on the node",
  NET_ADMIN: "reconfigure the node's networking, including intercepting other pods' traffic",
  NET_RAW: "craft raw packets, enabling ARP spoofing against other pods",
  DAC_READ_SEARCH: "bypass file read permission checks on the host",
  SYS_BOOT: "reboot the node",
  SYS_CHROOT: "escape a chroot",
  SETUID: "change user id, undoing runAsNonRoot in practice",
};

/** hostPath mounts whose exposure is a straight path to node compromise. */
const CRITICAL_HOST_PATHS: Array<[RegExp, string]> = [
  [/^\/var\/run\/docker\.sock$/, "the Docker socket, which is root on the node"],
  [/^\/run\/containerd\/containerd\.sock$/, "the containerd socket, which is root on the node"],
  [/^\/var\/run\/crio\/crio\.sock$/, "the CRI-O socket, which is root on the node"],
  [/^\/$/, "the entire node filesystem"],
  [/^\/etc/, "the node's /etc, including kubelet credentials"],
  [/^\/root/, "the node's root home directory"],
  [/^\/var\/lib\/kubelet/, "kubelet state, including every pod's service account token"],
  [/^\/proc/, "the node's /proc"],
];

const WORKLOAD_KINDS = new Set([
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
  "ReplicationController",
]);

const SECRET_ENV = /(password|passwd|secret|token|api_?key|access_?key|private_?key|credential)/i;

// --- source splitting ------------------------------------------------------
// js-yaml gives us values but not positions, so documents are split the same
// way it splits them and keys are located by scanning the document's own
// lines. Approximate, but a line number that is a few lines off still puts
// the reader in the right block, and a wrong one is better than none.

const splitDocuments = (src: string): Array<{ startLine: number; lines: string[] }> => {
  const lines = src.split("\n");
  const docs: Array<{ startLine: number; lines: string[] }> = [];
  let current: string[] = [];
  let start = 1;

  lines.forEach((line, index) => {
    if (/^---\s*(#.*)?$/.test(line)) {
      if (current.some((l) => l.trim() !== "" && !l.trim().startsWith("#"))) {
        docs.push({ startLine: start, lines: current });
      }
      current = [];
      start = index + 2;
      return;
    }
    current.push(line);
  });

  if (current.some((l) => l.trim() !== "" && !l.trim().startsWith("#"))) {
    docs.push({ startLine: start, lines: current });
  }

  return docs;
};

/** Line of `key:` within a document, optionally requiring a value substring. */
const keyLine = (
  doc: Doc,
  key: string,
  value?: string,
): number | undefined => {
  const pattern = new RegExp(`(^|\\s|-\\s)${key}\\s*:`);
  for (let i = 0; i < doc.lines.length; i++) {
    const line = doc.lines[i] ?? "";
    if (!pattern.test(line)) continue;
    if (value !== undefined && !line.includes(value)) continue;
    return doc.startLine + i;
  }
  return undefined;
};

// --- pod spec extraction ---------------------------------------------------

const podSpecOf = (doc: unknown): unknown => {
  const kind = get(doc, "kind");
  if (kind === "Pod") return get(doc, "spec");
  if (kind === "CronJob") return get(doc, "spec.jobTemplate.spec.template.spec");
  return get(doc, "spec.template.spec");
};

interface ContainerRef {
  container: Record<string, unknown>;
  kind: "containers" | "initContainers" | "ephemeralContainers";
  name: string;
}

const containersOf = (podSpec: unknown): ContainerRef[] => {
  const out: ContainerRef[] = [];
  for (const kind of ["containers", "initContainers", "ephemeralContainers"] as const) {
    arr(get(podSpec, kind)).forEach((entry, index) => {
      if (!isRecord(entry)) return;
      out.push({
        container: entry,
        kind,
        name: typeof entry.name === "string" ? entry.name : `${kind}[${index}]`,
      });
    });
  }
  return out;
};

// --- rules -----------------------------------------------------------------

const scanContainer = (
  ref: ContainerRef,
  podSpec: Record<string, unknown>,
  doc: Doc,
  kind: string,
  add: Add,
): void => {
  const { container, name } = ref;
  const security = isRecord(container.securityContext) ? container.securityContext : {};
  const podSecurity = isRecord(podSpec.securityContext) ? podSpec.securityContext : {};

  const at = (key: string, value?: string) => keyLine(doc, key, value);

  // Privilege.
  if (security.privileged === true) {
    add({
      id: "K8S_PRIVILEGED",
      severity: "critical",
      title: `Container "${name}" runs privileged`,
      detail:
        "A privileged container has all capabilities and access to the node's devices. It is equivalent to root on the node, and the pod boundary provides no isolation at all.",
      fix: "Remove privileged: true. If the workload genuinely needs a kernel feature, grant the single capability it needs instead.",
      line: at("privileged"),
    });
  }

  if (security.allowPrivilegeEscalation !== false) {
    add({
      id: "K8S_ALLOW_PRIV_ESC",
      severity: "high",
      title: `Container "${name}" allows privilege escalation`,
      detail:
        "Without allowPrivilegeEscalation: false, a setuid binary inside the image can gain more privileges than the process started with, which defeats running as a non-root user.",
      fix: "Set securityContext.allowPrivilegeEscalation: false on the container.",
      line: at("securityContext") ?? at("image"),
    });
  }

  const runAsNonRoot =
    security.runAsNonRoot ?? podSecurity.runAsNonRoot;
  const runAsUser = security.runAsUser ?? podSecurity.runAsUser;

  if (runAsUser === 0) {
    add({
      id: "K8S_RUN_AS_ROOT",
      severity: "critical",
      title: `Container "${name}" explicitly runs as root`,
      detail:
        "runAsUser: 0 means uid 0 inside the container, which maps to root on the node for anything shared with it: hostPath mounts, host namespaces, and any kernel bug.",
      fix: "Set runAsUser to a non-zero uid and make the image's files readable by it.",
      line: at("runAsUser"),
    });
  } else if (runAsNonRoot !== true) {
    add({
      id: "K8S_NO_RUN_AS_NON_ROOT",
      severity: "high",
      title: `Container "${name}" may run as root`,
      detail:
        "Nothing here stops the container running as uid 0. Most images still default to root, so the absence of this setting usually means it does.",
      fix: "Set securityContext.runAsNonRoot: true and runAsUser to a specific uid.",
      line: at("securityContext") ?? at("image"),
    });
  }

  if (security.readOnlyRootFilesystem !== true) {
    add({
      id: "K8S_WRITABLE_ROOT_FS",
      severity: "medium",
      title: `Container "${name}" has a writable root filesystem`,
      detail:
        "A writable filesystem lets an attacker who achieves code execution persist tools and modify binaries. Most applications only need to write to /tmp and their data volumes.",
      fix: "Set readOnlyRootFilesystem: true and mount an emptyDir at any path the process writes to.",
      line: at("securityContext") ?? at("image"),
    });
  }

  // Capabilities.
  const caps = isRecord(security.capabilities) ? security.capabilities : undefined;
  const added = arr(caps?.add).filter((c): c is string => typeof c === "string");
  for (const cap of added) {
    const normalized = cap.toUpperCase().replace(/^CAP_/, "");
    const why = DANGEROUS_CAPS[normalized];
    if (why) {
      add({
        id: "K8S_DANGEROUS_CAPABILITY",
        severity: normalized === "ALL" || normalized === "SYS_ADMIN" ? "critical" : "high",
        title: `Container "${name}" adds the ${normalized} capability`,
        detail: `This lets the container ${why}.`,
        fix: `Drop it. If the workload needs one narrow kernel feature, grant only that capability and document why.`,
        line: at("add") ?? at("capabilities"),
      });
    }
  }

  const dropped = arr(caps?.drop).map((c) =>
    typeof c === "string" ? c.toUpperCase() : "",
  );
  if (!dropped.includes("ALL")) {
    add({
      id: "K8S_NO_DROP_ALL",
      severity: "low",
      title: `Container "${name}" keeps the default capability set`,
      detail:
        "Containers start with capabilities like CHOWN, SETUID and NET_RAW that almost no application uses, and NET_RAW alone permits ARP spoofing inside the cluster network.",
      fix: "Add capabilities: { drop: [ALL] } and add back only what the process needs.",
      line: at("securityContext") ?? at("image"),
    });
  }

  // Images.
  const image = typeof container.image === "string" ? container.image : "";
  if (image) {
    const withoutRegistry = image.split("/").pop() ?? image;
    const hasDigest = image.includes("@sha256:");
    const tag = withoutRegistry.includes(":")
      ? withoutRegistry.split(":").pop()
      : undefined;

    if (!hasDigest && (tag === undefined || tag === "latest")) {
      add({
        id: "K8S_MUTABLE_IMAGE_TAG",
        severity: "medium",
        lens: "reliability",
        title: `Container "${name}" uses ${tag === "latest" ? "the :latest tag" : "an untagged image"}`,
        detail:
          "Which build actually runs depends on when each node last pulled. Two replicas of the same Deployment can be running different code, and a rollback has nothing to roll back to.",
        fix: `Pin an immutable tag or a digest, e.g. ${image.split(":")[0]}@sha256:<digest>.`,
        line: at("image", image),
      });
    }
  }

  // Resources: the cost lens.
  const resources = isRecord(container.resources) ? container.resources : {};
  const limits = isRecord(resources.limits) ? resources.limits : {};
  const requests = isRecord(resources.requests) ? resources.requests : {};

  if (limits.memory === undefined) {
    add({
      id: "K8S_NO_MEMORY_LIMIT",
      severity: "high",
      lens: "reliability",
      title: `Container "${name}" has no memory limit`,
      detail:
        "A leak in this container can consume the node's memory and get unrelated pods evicted. Without a limit the pod is also BestEffort, so it is the first thing the kubelet kills, and it can be scheduled anywhere.",
      fix: "Set resources.limits.memory, and set requests.memory to the same value for a Guaranteed QoS class.",
      line: at("resources") ?? at("image", image),
    });
  }

  if (requests.cpu === undefined || requests.memory === undefined) {
    add({
      id: "K8S_NO_RESOURCE_REQUESTS",
      severity: "medium",
      lens: "cost",
      title: `Container "${name}" has no CPU or memory requests`,
      detail:
        "The scheduler uses requests to decide what fits on a node. With none, it treats this pod as free, packs nodes past their real capacity, and your autoscaler buys nodes based on numbers that do not reflect what is running.",
      fix: "Set resources.requests.cpu and resources.requests.memory from observed usage (the p95 over a week is a reasonable starting point).",
      line: at("resources") ?? at("image", image),
    });
  }

  if (limits.cpu !== undefined && requests.cpu === undefined) {
    add({
      id: "K8S_CPU_LIMIT_NO_REQUEST",
      severity: "low",
      lens: "cost",
      title: `Container "${name}" sets a CPU limit but no request`,
      detail:
        "Kubernetes copies the limit into the request, so you are reserving the ceiling on every node. That is usually several times what the workload actually uses, and you pay for the difference.",
      fix: "Set requests.cpu explicitly from observed usage, and consider dropping the CPU limit entirely to avoid throttling.",
      line: at("resources"),
    });
  }

  // Probes.
  if (container.readinessProbe === undefined && ref.kind === "containers") {
    add({
      id: "K8S_NO_READINESS_PROBE",
      severity: "medium",
      lens: "reliability",
      title: `Container "${name}" has no readiness probe`,
      detail:
        "Kubernetes sends traffic as soon as the process starts. During a rolling update that means requests hitting a pod that is still warming up, which shows as a burst of errors on every deploy.",
      fix: "Add a readinessProbe that checks whatever the application needs before it can serve, such as a database connection.",
      line: at("image", image),
    });
  }

  if (container.livenessProbe === undefined && ref.kind === "containers") {
    add({
      id: "K8S_NO_LIVENESS_PROBE",
      severity: "low",
      lens: "reliability",
      title: `Container "${name}" has no liveness probe`,
      detail:
        "A process that is running but wedged stays in the rotation forever. Nothing will restart it.",
      fix: "Add a livenessProbe, with a generous initialDelaySeconds so slow starts are not mistaken for hangs.",
      line: at("image", image),
    });
  }

  // Secrets in plain env vars.
  for (const entry of arr(container.env)) {
    if (!isRecord(entry)) continue;
    const envName = typeof entry.name === "string" ? entry.name : "";
    const value = entry.value;
    if (
      typeof value === "string" &&
      value.trim() !== "" &&
      SECRET_ENV.test(envName)
    ) {
      add({
        id: "K8S_SECRET_IN_ENV",
        severity: "critical",
        title: `${envName} is set to a literal value in container "${name}"`,
        detail:
          "The value is stored in the manifest, so it is in git, in the API server's etcd in the clear unless encryption at rest is on, and visible to anyone who can run kubectl describe on the pod.",
        fix: "Move it into a Secret and reference it with valueFrom.secretKeyRef, or use an external secrets operator.",
        line: at("name", envName),
        evidence: `- name: ${envName}\n  value: "${String(value).slice(0, 3)}${"*".repeat(8)}"`,
      });
    }
  }
};

const scanPodSpec = (
  podSpec: Record<string, unknown>,
  doc: Doc,
  kind: string,
  add: Add,
): void => {
  // Host namespaces.
  const namespaces: Array<[string, Severity, string]> = [
    [
      "hostNetwork",
      "high",
      "The pod shares the node's network stack, so it can bind privileged ports, reach anything the node can reach including the cloud metadata endpoint, and sniff other pods' traffic.",
    ],
    [
      "hostPID",
      "high",
      "The pod sees and can signal every process on the node, including other containers' processes and the kubelet.",
    ],
    [
      "hostIPC",
      "medium",
      "The pod shares the node's IPC namespace, so it can read shared memory belonging to other workloads.",
    ],
  ];

  for (const [key, severity, detail] of namespaces) {
    if (podSpec[key] === true) {
      add({
        id: `K8S_${key.toUpperCase()}`,
        severity,
        title: `Pod uses ${key}`,
        detail,
        fix: `Remove ${key}: true. If the workload is a node agent that genuinely needs it, run it from a dedicated, tightly-reviewed DaemonSet.`,
        line: keyLine(doc, key),
      });
    }
  }

  // hostPath volumes.
  for (const volume of arr(podSpec.volumes)) {
    if (!isRecord(volume)) continue;
    const hostPath = isRecord(volume.hostPath) ? volume.hostPath : undefined;
    if (!hostPath) continue;
    const path = typeof hostPath.path === "string" ? hostPath.path : "";
    const critical = CRITICAL_HOST_PATHS.find(([pattern]) => pattern.test(path));

    add({
      id: critical ? "K8S_CRITICAL_HOSTPATH" : "K8S_HOSTPATH",
      severity: critical ? "critical" : "high",
      title: critical
        ? `Pod mounts ${path} from the node`
        : `Pod mounts the host path ${path}`,
      detail: critical
        ? `This exposes ${critical[1]}. Anything that can write here can take over the node and, from there, the cluster.`
        : "A hostPath mount ties the pod to a specific node's filesystem and lets it read or modify data outside its own boundary. It also breaks rescheduling.",
      fix: critical
        ? "Remove the mount. If this is a monitoring or logging agent, use the read-only API or a purpose-built collector instead."
        : "Use a PersistentVolumeClaim, a ConfigMap, or an emptyDir depending on what the path is for.",
      line: keyLine(doc, "path", path) ?? keyLine(doc, "hostPath"),
    });
  }

  // Service account token.
  if (podSpec.automountServiceAccountToken !== false) {
    add({
      id: "K8S_AUTOMOUNT_SA_TOKEN",
      severity: "medium",
      title: "Pod mounts a service account token it may not need",
      detail:
        "A token is mounted into every container at a well-known path. If the application does not call the Kubernetes API, this is a credential handed to any code execution bug for free.",
      fix: "Set automountServiceAccountToken: false, or bind a dedicated ServiceAccount with no permissions.",
      line: keyLine(doc, "serviceAccountName") ?? keyLine(doc, "spec"),
    });
  }

  const serviceAccount =
    podSpec.serviceAccountName ?? podSpec.serviceAccount;
  if (serviceAccount === "default") {
    add({
      id: "K8S_DEFAULT_SERVICE_ACCOUNT",
      severity: "low",
      title: "Pod uses the default service account",
      detail:
        "The default account is shared by everything in the namespace that does not specify one, so any RoleBinding made for one workload silently applies to all of them.",
      fix: "Create a dedicated ServiceAccount for this workload and set serviceAccountName.",
      line: keyLine(doc, "serviceAccountName"),
    });
  }

  // Seccomp.
  const podSecurity = isRecord(podSpec.securityContext) ? podSpec.securityContext : {};
  if (!isRecord(podSecurity.seccompProfile)) {
    add({
      id: "K8S_NO_SECCOMP",
      severity: "low",
      title: "No seccomp profile is set",
      detail:
        "Without a profile the container can make every syscall the kernel offers, including the obscure ones that container escapes are usually built on.",
      fix: "Set securityContext.seccompProfile.type: RuntimeDefault on the pod.",
      line: keyLine(doc, "spec"),
    });
  }
};

const scanDocument = (doc: Doc, add: Add): void => {
  const value = doc.value;

  if (value === null || value === undefined) return;

  if (!isRecord(value)) {
    add({
      id: "K8S_NOT_AN_OBJECT",
      severity: "high",
      lens: "validity",
      title: "Document is not a Kubernetes object",
      detail:
        "Each YAML document in a manifest must be a mapping with apiVersion, kind and metadata. This one is a scalar or a list.",
      fix: "Check the document separators (---) and the indentation.",
      resource: `document at line ${doc.startLine}`,
      line: doc.startLine,
    });
    return;
  }

  const kind = typeof value.kind === "string" ? value.kind : undefined;
  const apiVersion =
    typeof value.apiVersion === "string" ? value.apiVersion : undefined;
  const name = get(value, "metadata.name");
  const namespace = get(value, "metadata.namespace");
  const resource = `${kind ?? "?"}/${typeof name === "string" ? name : "?"}`;

  const withResource: Add = (f) => add({ ...f, resource: f.resource ?? resource });

  // --- structural validity ------------------------------------------------

  if (!kind || !apiVersion) {
    withResource({
      id: "K8S_MISSING_TYPE_META",
      severity: "critical",
      lens: "validity",
      title: `Document is missing ${!kind && !apiVersion ? "apiVersion and kind" : !kind ? "kind" : "apiVersion"}`,
      detail:
        "kubectl cannot apply an object without both fields; it will fail with \"no kind registered\" or reject the request outright.",
      fix: "Add the apiVersion and kind for this resource, e.g. apiVersion: apps/v1 and kind: Deployment.",
      resource: `document at line ${doc.startLine}`,
      line: doc.startLine,
    });
    return;
  }

  if (typeof name !== "string" || name === "") {
    withResource({
      id: "K8S_NO_NAME",
      severity: "critical",
      lens: "validity",
      title: `${kind} has no metadata.name`,
      detail:
        "Every object needs a name (or generateName). The API server will reject this manifest.",
      fix: "Add metadata.name.",
      line: keyLine(doc, "metadata") ?? doc.startLine,
    });
  } else if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(name) || name.length > 253) {
    withResource({
      id: "K8S_INVALID_NAME",
      severity: "high",
      lens: "validity",
      title: `"${name}" is not a valid object name`,
      detail:
        "Names must be lowercase alphanumeric, dots and dashes, start and end alphanumeric, and be at most 253 characters. Uppercase and underscores are the usual culprits.",
      fix: "Rename it to a valid DNS subdomain, e.g. by lowercasing and replacing underscores with dashes.",
      line: keyLine(doc, "name", name),
    });
  }

  const deprecated = DEPRECATED_APIS[apiVersion];
  if (deprecated) {
    withResource({
      id: "K8S_DEPRECATED_API",
      severity: "high",
      lens: "validity",
      title: `apiVersion ${apiVersion} was removed in Kubernetes ${deprecated.removedIn}`,
      detail:
        "This manifest will be rejected outright by any cluster at or beyond that version, so the failure arrives at the worst moment: during an upgrade.",
      fix: `Change apiVersion to ${deprecated.replacement} and check the field renames that came with it.`,
      line: keyLine(doc, "apiVersion", apiVersion),
    });
  }

  if (namespace === undefined && kind !== "Namespace" && !kind.startsWith("Cluster")) {
    withResource({
      id: "K8S_NO_NAMESPACE",
      severity: "low",
      lens: "validity",
      title: `${kind} does not declare a namespace`,
      detail:
        "It will be created in whatever namespace the current kubectl context points at, which is how production manifests end up applied to the wrong cluster.",
      fix: "Set metadata.namespace explicitly, or apply it through a kustomization that sets one.",
      line: keyLine(doc, "metadata"),
    });
  }

  // --- workloads ----------------------------------------------------------

  if (WORKLOAD_KINDS.has(kind)) {
    const podSpec = podSpecOf(value);
    if (isRecord(podSpec)) {
      scanPodSpec(podSpec, doc, kind, withResource);

      const containers = containersOf(podSpec);
      if (containers.length === 0) {
        withResource({
          id: "K8S_NO_CONTAINERS",
          severity: "critical",
          lens: "validity",
          title: `${kind} defines no containers`,
          detail:
            "The pod template has an empty or missing containers list, which the API server rejects.",
          fix: "Add at least one container with a name and an image.",
          line: keyLine(doc, "containers") ?? doc.startLine,
        });
      }

      for (const ref of containers) {
        if (typeof ref.container.image !== "string" || ref.container.image === "") {
          withResource({
            id: "K8S_NO_IMAGE",
            severity: "critical",
            lens: "validity",
            title: `Container "${ref.name}" has no image`,
            detail: "A container without an image cannot be scheduled.",
            fix: "Set the image field.",
            line: keyLine(doc, "name", ref.name),
          });
          continue;
        }
        scanContainer(ref, podSpec, doc, kind, withResource);
      }
    } else {
      withResource({
        id: "K8S_NO_POD_SPEC",
        severity: "high",
        lens: "validity",
        title: `${kind} has no pod template`,
        detail:
          "The spec.template.spec path is missing, so there is nothing for the controller to create.",
        fix: "Add a spec.template.spec with a containers list.",
        line: keyLine(doc, "spec") ?? doc.startLine,
      });
    }

    const replicas = get(value, "spec.replicas");
    if (
      (kind === "Deployment" || kind === "StatefulSet") &&
      typeof replicas === "number" &&
      replicas < 2
    ) {
      withResource({
        id: "K8S_SINGLE_REPLICA",
        severity: "low",
        lens: "reliability",
        title: `${kind} runs a single replica`,
        detail:
          "Every node drain, upgrade and eviction is a full outage for this workload, and there is nothing to roll a bad deploy back onto.",
        fix: "Run at least two replicas with a PodDisruptionBudget, and add topology spread constraints so they land on different nodes.",
        line: keyLine(doc, "replicas"),
      });
    }
  }

  // --- RBAC ---------------------------------------------------------------

  if (kind === "Role" || kind === "ClusterRole") {
    for (const rule of arr(value.rules)) {
      if (!isRecord(rule)) continue;
      const verbs = arr(rule.verbs).map(String);
      const resources = arr(rule.resources).map(String);
      const groups = arr(rule.apiGroups).map(String);

      if (verbs.includes("*") && resources.includes("*")) {
        withResource({
          id: "K8S_RBAC_WILDCARD",
          severity: kind === "ClusterRole" ? "critical" : "high",
          title:
            kind === "ClusterRole"
              ? "ClusterRole grants every verb on every resource"
              : "Role grants every verb on every resource in the namespace",
          detail:
            kind === "ClusterRole"
              ? "This is cluster-admin. Anything bound to it can read every secret in every namespace, and create workloads on any node."
              : "Everything in the namespace is readable and writable, including its Secrets and its ServiceAccounts.",
          fix: "List the specific apiGroups, resources and verbs the workload calls. `kubectl auth can-i --list` against the current binding shows what is actually in use.",
          line: keyLine(doc, "verbs"),
          evidence: `apiGroups: ${JSON.stringify(groups)}\nresources: ${JSON.stringify(resources)}\nverbs: ${JSON.stringify(verbs)}`,
        });
        continue;
      }

      if (resources.includes("secrets") && verbs.some((v) => ["*", "get", "list", "watch"].includes(v))) {
        withResource({
          id: "K8S_RBAC_SECRETS_READ",
          severity: "high",
          title: `${kind} can read Secrets`,
          detail:
            "Anything that can list Secrets in a namespace holds every credential used by every workload there, including the ones for external systems.",
          fix: "Scope the rule with resourceNames to the specific secrets this workload needs, and drop list and watch.",
          line: keyLine(doc, "secrets"),
        });
      }

      if (verbs.includes("*") || verbs.includes("escalate") || verbs.includes("bind")) {
        if (verbs.includes("escalate") || verbs.includes("bind")) {
          withResource({
            id: "K8S_RBAC_ESCALATE",
            severity: "critical",
            title: `${kind} grants the escalate or bind verb`,
            detail:
              "These verbs exist specifically to bypass the rule that you cannot grant permissions you do not hold. Anything with them can promote itself to cluster-admin.",
            fix: "Remove escalate and bind. If a controller genuinely needs them, restrict them with resourceNames.",
            line: keyLine(doc, "verbs"),
          });
        }
      }
    }
  }

  if (kind === "ClusterRoleBinding" || kind === "RoleBinding") {
    const roleName = get(value, "roleRef.name");
    if (roleName === "cluster-admin") {
      withResource({
        id: "K8S_CLUSTER_ADMIN_BINDING",
        severity: "critical",
        title: "Binding grants cluster-admin",
        detail:
          "The subjects of this binding have unrestricted control of the cluster and everything running on it.",
        fix: "Bind a purpose-built ClusterRole listing only the permissions the subject needs.",
        line: keyLine(doc, "name", "cluster-admin"),
        evidence: `subjects: ${JSON.stringify(value.subjects)}`,
      });
    }

    for (const subject of arr(value.subjects)) {
      if (!isRecord(subject)) continue;
      if (
        subject.name === "system:anonymous" ||
        subject.name === "system:unauthenticated" ||
        subject.name === "system:authenticated"
      ) {
        withResource({
          id: "K8S_BINDING_TO_EVERYONE",
          severity: "critical",
          title: `Binding includes the ${String(subject.name)} group`,
          detail:
            "This grants the role to every caller that reaches the API server, authenticated or not depending on the group.",
          fix: "Bind to a specific ServiceAccount, user or group instead.",
          line: keyLine(doc, "name", String(subject.name)),
        });
      }
    }
  }

  // --- other kinds ---------------------------------------------------------

  if (kind === "Secret") {
    const data = isRecord(value.data) ? value.data : undefined;
    const stringData = isRecord(value.stringData) ? value.stringData : undefined;
    if (data || stringData) {
      withResource({
        id: "K8S_SECRET_IN_MANIFEST",
        severity: "high",
        title: "Secret values are checked into the manifest",
        detail:
          stringData
            ? "stringData holds the value in plaintext. base64 in the data field is not encryption either: it is an encoding, and reversing it takes one command."
            : "base64 is an encoding, not encryption. Anyone with the manifest has the secret.",
        fix: "Use Sealed Secrets, External Secrets Operator, or your cloud's secret store with a CSI driver, so the value never enters the repository.",
        line: keyLine(doc, stringData ? "stringData" : "data"),
      });
    }
  }

  if (kind === "Service") {
    const serviceType = get(value, "spec.type");
    if (serviceType === "NodePort") {
      withResource({
        id: "K8S_SERVICE_NODEPORT",
        severity: "medium",
        title: "Service is exposed as NodePort",
        detail:
          "A NodePort opens the port on every node in the cluster. Whether that is reachable from the internet depends entirely on the node security groups, which are usually managed by someone else.",
        fix: "Use ClusterIP behind an Ingress, or a LoadBalancer service if it genuinely needs external exposure.",
        line: keyLine(doc, "type", "NodePort"),
      });
    }
    if (serviceType === "LoadBalancer") {
      withResource({
        id: "K8S_SERVICE_LOADBALANCER",
        severity: "low",
        lens: "cost",
        title: "Service provisions its own cloud load balancer",
        detail:
          "Each LoadBalancer service creates a separate cloud load balancer with its own hourly charge. A handful of these costs more than the nodes they front.",
        fix: "Route through a shared Ingress controller so one load balancer serves many services.",
        line: keyLine(doc, "type", "LoadBalancer"),
      });
    }
  }

  if (kind === "Ingress") {
    const tls = get(value, "spec.tls");
    if (!Array.isArray(tls) || tls.length === 0) {
      withResource({
        id: "K8S_INGRESS_NO_TLS",
        severity: "medium",
        title: "Ingress has no TLS configuration",
        detail:
          "Traffic between clients and the ingress controller is served over plain HTTP, including session cookies and anything in a request body.",
        fix: "Add a spec.tls section with a certificate secret, and let cert-manager issue it.",
        line: keyLine(doc, "spec"),
      });
    }
  }

  if (kind === "PersistentVolumeClaim") {
    if (get(value, "spec.storageClassName") === undefined) {
      withResource({
        id: "K8S_PVC_NO_STORAGE_CLASS",
        severity: "low",
        lens: "cost",
        title: "PVC does not name a storage class",
        detail:
          "It gets the cluster default, which on most managed clusters is the general-purpose SSD class. For bulk or archival data that is several times the price of the alternative.",
        fix: "Set spec.storageClassName explicitly to the class this data actually needs.",
        line: keyLine(doc, "resources") ?? keyLine(doc, "spec"),
      });
    }
  }

  if (kind === "CronJob") {
    if (get(value, "spec.concurrencyPolicy") === undefined) {
      withResource({
        id: "K8S_CRONJOB_NO_CONCURRENCY_POLICY",
        severity: "low",
        lens: "reliability",
        title: "CronJob has no concurrencyPolicy",
        detail:
          "The default is Allow, so a run that takes longer than the schedule interval overlaps with the next one. For anything that writes, that is a race condition on a timer.",
        fix: "Set concurrencyPolicy: Forbid (or Replace) and a sensible startingDeadlineSeconds.",
        line: keyLine(doc, "schedule"),
      });
    }
  }
};

// --- entry point -----------------------------------------------------------

export const analyzeKubernetes = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste a YAML manifest to validate it.",
      },
      findings: [],
    };
  }

  // The line-based rules never parse anything, so they run first and their
  // results survive a file that does not parse. That is the case where "there
  // is a tab on line 12" is the single most useful thing we can say.
  const styleFindings = lintYamlLines(src);
  const cleaned = formatYaml(src);
  const formatted = cleaned !== src.replace(/\r\n/g, "\n") ? cleaned : undefined;
  const formattedLabel = "Cleaned up (whitespace only)";
  const formattedNote =
    "Tabs converted to spaces, trailing whitespace stripped, line endings normalised, final newline added. Comments, key order and quoting are left exactly as you wrote them.";

  const { verdict, documents: values } = parseYaml(src);

  if (!verdict.ok) {
    return {
      verdict,
      findings: styleFindings,
      formatted,
      formattedLabel,
      formattedNote,
    };
  }

  const positions = splitDocuments(src);
  const findings: Finding[] = [...styleFindings];

  const add: Add = (f) => {
    findings.push({
      id: f.id,
      severity: f.severity,
      lens: f.lens ?? "security",
      title: f.title,
      resource: f.resource ?? "manifest",
      line: f.line,
      detail: f.detail,
      fix: f.fix,
      evidence: f.evidence,
    });
  };

  values.forEach((value, index) => {
    // Only trust the position data when the split agreed with js-yaml.
    const position =
      positions.length === values.length
        ? positions[index]!
        : { startLine: 1, lines: src.split("\n") };
    scanDocument({ value, ...position }, add);
  });

  // Name the objects in the verdict. "Valid YAML" is the answer people came
  // for; "and it is two objects, a Deployment and a Service" is the
  // confirmation that it is the file they meant to paste.
  const objects = values
    .filter(isRecord)
    .map((v) => {
      const kind = typeof v.kind === "string" ? v.kind : "?";
      const name = get(v, "metadata.name");
      return typeof name === "string" ? `${kind}/${name}` : kind;
    });

  const detail =
    objects.length === 0
      ? "The file parses, but there are no Kubernetes objects in it."
      : `${verdict.detail} Found ${objects.length} object${objects.length === 1 ? "" : "s"}: ${objects.slice(0, 6).join(", ")}${objects.length > 6 ? `, and ${objects.length - 6} more` : ""}.`;

  return {
    verdict: { ...verdict, detail },
    findings,
    formatted,
    formattedLabel,
    formattedNote,
  };
};
