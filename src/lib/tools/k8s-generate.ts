// Kubernetes manifest generation.
//
// The opinion this encodes: the defaults should be the ones you would have to
// add later anyway. Resource requests and limits, a readiness probe, a
// non-root security context with capabilities dropped, a dedicated
// ServiceAccount that does not mount a token. A generator that emits the
// minimum viable Deployment is just a snippet nobody learns anything from,
// and every one of those omissions is a finding in our own validator.
//
// Two details worth knowing:
//   * When the root filesystem is read-only, an emptyDir is mounted at /tmp
//     automatically, because otherwise the manifest is correct and the
//     container still crashes the first time something writes a temp file.
//   * Secret-backed environment variables emit a secretKeyRef and nothing
//     else. The Secret is deliberately not generated: writing values into a
//     manifest is the thing we tell people off for.

import { dump } from "js-yaml";

export interface EnvVar {
  name: string;
  value: string;
  /** Read from a Secret instead of being written inline. */
  fromSecret: boolean;
}

export interface GeneratorSpec {
  kind: "Deployment" | "StatefulSet" | "DaemonSet" | "CronJob" | "Job";
  name: string;
  namespace: string;
  replicas: number;
  /** CronJob only. */
  schedule: string;

  image: string;
  port: number | null;
  env: EnvVar[];

  cpuRequest: string;
  cpuLimit: string;
  memRequest: string;
  memLimit: string;

  probes: boolean;
  probePath: string;

  harden: boolean;
  runAsUser: number;
  serviceAccount: boolean;

  service: "none" | "ClusterIP" | "NodePort" | "LoadBalancer";
  servicePort: number;

  ingressHost: string;
  ingressPath: string;
  ingressClass: string;
  ingressTls: boolean;

  storage: boolean;
  storageSize: string;
  storageClass: string;
  storageMount: string;

  hpa: boolean;
  hpaMin: number;
  hpaMax: number;
  hpaCpu: number;

  pdb: boolean;
}

export const DEFAULT_SPEC: GeneratorSpec = {
  kind: "Deployment",
  name: "my-app",
  namespace: "default",
  replicas: 2,
  schedule: "0 3 * * *",

  image: "nginx:1.27.3",
  port: 8080,
  env: [],

  cpuRequest: "100m",
  cpuLimit: "",
  memRequest: "128Mi",
  memLimit: "256Mi",

  probes: true,
  probePath: "/healthz",

  harden: true,
  runAsUser: 10001,
  serviceAccount: true,

  service: "ClusterIP",
  servicePort: 80,

  ingressHost: "",
  ingressPath: "/",
  ingressClass: "nginx",
  ingressTls: true,

  storage: false,
  storageSize: "10Gi",
  storageClass: "",
  storageMount: "/data",

  hpa: false,
  hpaMin: 2,
  hpaMax: 10,
  hpaCpu: 70,

  pdb: false,
};

type Doc = Record<string, unknown>;

/** Drop empty strings, empty objects and empty arrays so the output stays tidy. */
const prune = <T>(value: T): T => {
  if (Array.isArray(value)) {
    const items = value.map(prune).filter((v) => v !== undefined);
    return (items.length ? items : undefined) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = prune(entry);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return (Object.keys(out).length ? out : undefined) as T;
  }
  if (value === "" || value === null || value === undefined) {
    return undefined as T;
  }
  return value;
};

const slug = (value: string, fallback: string): string => {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned === "" ? fallback : cleaned.slice(0, 253);
};

const labels = (name: string) => ({
  "app.kubernetes.io/name": name,
  "app.kubernetes.io/managed-by": "kubectl",
});

const isWorkloadWithReplicas = (kind: GeneratorSpec["kind"]) =>
  kind === "Deployment" || kind === "StatefulSet";

/** The container spec, shared by every workload kind. */
const container = (spec: GeneratorSpec, name: string): Doc => {
  const env = spec.env
    .filter((e) => e.name.trim() !== "")
    .map((e) =>
      e.fromSecret
        ? {
            name: e.name.trim(),
            valueFrom: {
              secretKeyRef: { name: `${name}-secrets`, key: e.name.trim() },
            },
          }
        : { name: e.name.trim(), value: e.value },
    );

  const mounts: Doc[] = [];
  // Read-only root filesystems need somewhere to write, or the container dies
  // the first time anything touches a temp file.
  if (spec.harden) mounts.push({ name: "tmp", mountPath: "/tmp" });
  if (spec.storage) {
    mounts.push({ name: "data", mountPath: spec.storageMount || "/data" });
  }

  const probe =
    spec.probes && spec.port
      ? { httpGet: { path: spec.probePath || "/healthz", port: spec.port } }
      : undefined;

  return {
    name,
    image: spec.image.trim(),
    imagePullPolicy: "IfNotPresent",
    ports: spec.port ? [{ name: "http", containerPort: spec.port }] : undefined,
    env: env.length ? env : undefined,
    resources: {
      requests: { cpu: spec.cpuRequest, memory: spec.memRequest },
      limits: { cpu: spec.cpuLimit, memory: spec.memLimit },
    },
    readinessProbe: probe
      ? { ...probe, initialDelaySeconds: 5, periodSeconds: 10 }
      : undefined,
    livenessProbe: probe
      ? { ...probe, initialDelaySeconds: 15, periodSeconds: 20, failureThreshold: 3 }
      : undefined,
    securityContext: spec.harden
      ? {
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: true,
          capabilities: { drop: ["ALL"] },
        }
      : undefined,
    volumeMounts: mounts.length ? mounts : undefined,
  };
};

const podSpec = (spec: GeneratorSpec, name: string): Doc => {
  const volumes: Doc[] = [];
  if (spec.harden) volumes.push({ name: "tmp", emptyDir: {} });
  // A StatefulSet gets a volumeClaimTemplate instead of a plain volume.
  if (spec.storage && spec.kind !== "StatefulSet") {
    volumes.push({
      name: "data",
      persistentVolumeClaim: { claimName: `${name}-data` },
    });
  }

  return {
    serviceAccountName: spec.serviceAccount ? name : undefined,
    automountServiceAccountToken: spec.harden ? false : undefined,
    securityContext: spec.harden
      ? {
          runAsNonRoot: true,
          runAsUser: spec.runAsUser,
          fsGroup: spec.runAsUser,
          seccompProfile: { type: "RuntimeDefault" },
        }
      : undefined,
    containers: [container(spec, name)],
    volumes: volumes.length ? volumes : undefined,
    restartPolicy:
      spec.kind === "CronJob" || spec.kind === "Job" ? "OnFailure" : undefined,
  };
};

const workload = (spec: GeneratorSpec, name: string): Doc => {
  const meta = {
    name,
    namespace: spec.namespace,
    labels: labels(name),
  };
  const template = {
    metadata: { labels: labels(name) },
    spec: podSpec(spec, name),
  };
  const selector = { matchLabels: { "app.kubernetes.io/name": name } };

  if (spec.kind === "CronJob") {
    return {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: meta,
      spec: {
        schedule: spec.schedule || "0 3 * * *",
        concurrencyPolicy: "Forbid",
        startingDeadlineSeconds: 300,
        successfulJobsHistoryLimit: 3,
        failedJobsHistoryLimit: 1,
        jobTemplate: { spec: { backoffLimit: 3, template } },
      },
    };
  }

  if (spec.kind === "Job") {
    return {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: meta,
      spec: { backoffLimit: 3, template },
    };
  }

  const base: Doc = {
    apiVersion: "apps/v1",
    kind: spec.kind,
    metadata: meta,
    spec: {
      // An HPA owns the replica count, so emitting one here guarantees a
      // fight between the two on every apply.
      replicas:
        isWorkloadWithReplicas(spec.kind) && !spec.hpa ? spec.replicas : undefined,
      serviceName: spec.kind === "StatefulSet" ? name : undefined,
      selector,
      template,
      volumeClaimTemplates:
        spec.kind === "StatefulSet" && spec.storage
          ? [
              {
                metadata: { name: "data" },
                spec: {
                  accessModes: ["ReadWriteOnce"],
                  storageClassName: spec.storageClass || undefined,
                  resources: { requests: { storage: spec.storageSize } },
                },
              },
            ]
          : undefined,
    },
  };

  return base;
};

/** Header comment above each document, so the output reads as a file. */
const HEADINGS: Record<string, string> = {
  ServiceAccount: "Dedicated identity, so RBAC granted here applies to nothing else",
  Service: "Stable address for the pods",
  Ingress: "External entry point",
  PersistentVolumeClaim: "Storage that survives a restart",
  HorizontalPodAutoscaler: "Scales on CPU. It owns spec.replicas from here on",
  PodDisruptionBudget: "Keeps a minimum available during node drains and upgrades",
};

export const generateManifests = (input: GeneratorSpec): string => {
  const spec = { ...input };
  const name = slug(spec.name, "my-app");
  spec.namespace = slug(spec.namespace, "default");

  const docs: Doc[] = [];

  if (spec.serviceAccount) {
    docs.push({
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name, namespace: spec.namespace, labels: labels(name) },
      automountServiceAccountToken: false,
    });
  }

  docs.push(workload(spec, name));

  if (spec.storage && spec.kind !== "StatefulSet") {
    docs.push({
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: `${name}-data`, namespace: spec.namespace, labels: labels(name) },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: spec.storageClass || undefined,
        resources: { requests: { storage: spec.storageSize } },
      },
    });
  }

  const wantsService =
    spec.service !== "none" && spec.port !== null && spec.kind !== "CronJob" && spec.kind !== "Job";

  if (wantsService) {
    docs.push({
      apiVersion: "v1",
      kind: "Service",
      metadata: { name, namespace: spec.namespace, labels: labels(name) },
      spec: {
        type: spec.service === "ClusterIP" ? undefined : spec.service,
        selector: { "app.kubernetes.io/name": name },
        ports: [
          {
            name: "http",
            port: spec.servicePort,
            targetPort: "http",
            protocol: "TCP",
          },
        ],
      },
    });
  }

  if (wantsService && spec.ingressHost.trim() !== "") {
    const host = spec.ingressHost.trim();
    docs.push({
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: { name, namespace: spec.namespace, labels: labels(name) },
      spec: {
        ingressClassName: spec.ingressClass || undefined,
        tls: spec.ingressTls
          ? [{ hosts: [host], secretName: `${name}-tls` }]
          : undefined,
        rules: [
          {
            host,
            http: {
              paths: [
                {
                  path: spec.ingressPath || "/",
                  pathType: "Prefix",
                  backend: {
                    service: { name, port: { number: spec.servicePort } },
                  },
                },
              ],
            },
          },
        ],
      },
    });
  }

  if (spec.hpa && isWorkloadWithReplicas(spec.kind)) {
    docs.push({
      apiVersion: "autoscaling/v2",
      kind: "HorizontalPodAutoscaler",
      metadata: { name, namespace: spec.namespace, labels: labels(name) },
      spec: {
        scaleTargetRef: { apiVersion: "apps/v1", kind: spec.kind, name },
        minReplicas: spec.hpaMin,
        maxReplicas: spec.hpaMax,
        metrics: [
          {
            type: "Resource",
            resource: {
              name: "cpu",
              target: { type: "Utilization", averageUtilization: spec.hpaCpu },
            },
          },
        ],
      },
    });
  }

  if (spec.pdb && isWorkloadWithReplicas(spec.kind)) {
    docs.push({
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: { name, namespace: spec.namespace, labels: labels(name) },
      spec: {
        minAvailable: 1,
        selector: { matchLabels: { "app.kubernetes.io/name": name } },
      },
    });
  }

  return docs
    .map((doc) => {
      const cleaned = prune(doc) as Doc;
      const heading = HEADINGS[String(cleaned.kind)];
      const body = dump(cleaned, {
        indent: 2,
        lineWidth: -1,
        noRefs: true,
        quotingType: '"',
        sortKeys: false,
      });
      return heading ? `# ${heading}\n${body}` : body;
    })
    .join("---\n");
};

/** Notes shown beside the output: things the manifest deliberately leaves out. */
export const generatorNotes = (spec: GeneratorSpec): string[] => {
  const notes: string[] = [];
  const name = slug(spec.name, "my-app");

  if (spec.env.some((e) => e.fromSecret && e.name.trim() !== "")) {
    notes.push(
      `The Secret "${name}-secrets" is referenced but not generated, on purpose: a Secret written into a manifest is a secret committed to git. Create it with kubectl create secret generic, or through your secret manager.`,
    );
  }
  if (spec.harden) {
    notes.push(
      "The root filesystem is read-only, so an emptyDir is mounted at /tmp. If your process writes anywhere else, add a mount for that path too.",
    );
  }
  if (spec.hpa) {
    notes.push(
      "spec.replicas is omitted from the workload because the HorizontalPodAutoscaler owns it. Setting both makes them fight on every apply.",
    );
  }
  if (spec.cpuLimit.trim() !== "") {
    notes.push(
      "A CPU limit throttles the container even when the node is idle. Many teams set requests only and leave CPU unlimited; memory limits are the ones that matter.",
    );
  }
  if (spec.ingressTls && spec.ingressHost.trim() !== "") {
    notes.push(
      `The TLS secret "${name}-tls" needs to exist. cert-manager will create it for you if you add its issuer annotation.`,
    );
  }

  // These three are the cases where our own validator flags the output. Each
  // is a consequence of an option that was chosen, so the note explains the
  // finding rather than the generator quietly working around it.
  if (spec.storage && spec.storageClass.trim() === "") {
    notes.push(
      "No storage class is set, so the volume gets the cluster default. On most managed clusters that is premium SSD, which is several times the price of what bulk data needs. The validator flags this below.",
    );
  }
  if (spec.service === "LoadBalancer") {
    notes.push(
      "A LoadBalancer service provisions its own cloud load balancer, with its own hourly charge. A shared Ingress controller in front of a ClusterIP service is usually cheaper once you have more than one of these.",
    );
  }
  if (!spec.harden) {
    notes.push(
      "With the hardened security context off, the container can run as root with a writable filesystem and the full default capability set. Our validator reports each of those below, which is the honest result rather than a generator hiding its own output from itself.",
    );
  }

  return notes;
};
