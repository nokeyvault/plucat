// Deployment and StatefulSet generators.
//
// One file because they share the pod template, which is most of the output.
// They are two pages because the differences are the whole reason to pick one
// over the other, and those differences do not fit as a dropdown on a shared
// form:
//
//  - A StatefulSet needs a headless Service that must already exist, named in
//    spec.serviceName. Nothing creates it for you and nothing validates the
//    reference, so a StatefulSet with a wrong or missing serviceName comes up
//    with pods whose DNS names never resolve.
//  - volumeClaimTemplates create one PVC per replica, and those PVCs are
//    never deleted by scaling down or by deleting the StatefulSet. That is
//    deliberate, it is the safe default, and it is a recurring surprise on
//    the cloud bill.
//  - spec.selector is immutable on both. Changing a label after the fact
//    means deleting and recreating the object, which for a StatefulSet means
//    taking the whole set down.

import type { Diagram } from "./diagram";
import {
  readBool,
  readNumber,
  readPairs,
  readText,
  yamlScalar,
  type SpecField,
  type SpecSection,
} from "./spec-form";

export interface WorkloadSpec {
  kind: string;
  name: string;
  namespace: string;
  image: string;
  replicas: number;
  containerPort: number;
  env: Array<[string, string]>;
  cpuRequest: string;
  memoryRequest: string;
  cpuLimit: string;
  memoryLimit: string;
  maxSurge: string;
  maxUnavailable: string;
  minReadySeconds: number;
  progressDeadlineSeconds: number;
  revisionHistoryLimit: number;
  terminationGracePeriodSeconds: number;
  spreadAcrossZones: boolean;
  harden: boolean;
  // StatefulSet only.
  serviceName: string;
  storageSize: string;
  storageClass: string;
  mountPath: string;
  podManagementPolicy: string;
  partition: number;
}

const commonFields = (): SpecField[] => [
  { name: "name", label: "Name", value: "api" },
  { name: "namespace", label: "Namespace", value: "default" },
  {
    name: "image",
    label: "Image",
    value: "nginx:1.25",
    wide: true,
    hint: "Pin a tag or a digest. With :latest the pull policy defaults to Always and two replicas can run different builds.",
  },
  { name: "replicas", label: "Replicas", type: "number", min: 1, value: 3 },
  { name: "containerPort", label: "Container port", type: "number", min: 1, max: 65535, value: 8080 },
  {
    name: "env",
    label: "Environment variables",
    type: "textarea",
    rows: 2,
    placeholder: "LOG_LEVEL=info",
    hint: "One key=value per line. Anything that looks like a credential belongs in a Secret, not here.",
  },
];

const resourceFields = (): SpecField[] => [
  { name: "cpuRequest", label: "CPU request", value: "100m" },
  { name: "memoryRequest", label: "Memory request", value: "128Mi" },
  { name: "cpuLimit", label: "CPU limit", value: "500m" },
  { name: "memoryLimit", label: "Memory limit", value: "512Mi" },
  {
    name: "terminationGracePeriodSeconds",
    label: "Termination grace period (seconds)",
    type: "number",
    min: 0,
    value: 30,
    hint: "How long the container has after SIGTERM before SIGKILL. Too short truncates in-flight requests.",
  },
  { name: "harden", label: "Hardened security context", type: "checkbox", checked: true },
];

export const DEPLOYMENT_SECTIONS: SpecSection[] = [
  { legend: "Workload", fields: commonFields() },
  {
    legend: "Rollout",
    hint: "How replacing pods behaves during a deploy. These are the fields that decide whether a deploy is invisible or an outage.",
    fields: [
      {
        name: "maxSurge",
        label: "Max surge",
        value: "25%",
        hint: "Extra pods allowed above the replica count while rolling.",
      },
      {
        name: "maxUnavailable",
        label: "Max unavailable",
        value: "0",
        hint: "Set to 0 with a surge above 0 for a deploy that never reduces capacity.",
      },
      {
        name: "minReadySeconds",
        label: "Min ready seconds",
        type: "number",
        min: 0,
        value: 10,
        hint: "How long a new pod must stay Ready before the rollout counts it. Catches a pod that passes its probe then crashes.",
      },
      {
        name: "progressDeadlineSeconds",
        label: "Progress deadline (seconds)",
        type: "number",
        min: 0,
        value: 600,
        hint: "After this with no progress the rollout is marked failed. It does not roll back on its own.",
      },
      { name: "revisionHistoryLimit", label: "Revision history", type: "number", min: 0, value: 5 },
      {
        name: "spreadAcrossZones",
        label: "Spread replicas across zones",
        type: "checkbox",
        checked: true,
        hint: "Adds a topologySpreadConstraint. Without one the scheduler may put every replica in one zone.",
      },
    ],
  },
  { legend: "Resources", fields: resourceFields() },
];

export const STATEFULSET_SECTIONS: SpecSection[] = [
  { legend: "Workload", fields: commonFields() },
  {
    legend: "Identity and storage",
    hint: "The parts that make a StatefulSet different from a Deployment.",
    fields: [
      {
        name: "serviceName",
        label: "Headless Service name",
        value: "api-headless",
        hint: "Must already exist with clusterIP: None. Nothing creates it and nothing validates the reference.",
      },
      { name: "storageSize", label: "Volume size per replica", value: "10Gi" },
      {
        name: "storageClass",
        label: "StorageClass",
        placeholder: "leave empty for the cluster default",
        hint: "A class with WaitForFirstConsumer binding avoids a volume being created in a zone the pod cannot reach.",
      },
      { name: "mountPath", label: "Mount path", value: "/data" },
      {
        name: "podManagementPolicy",
        label: "Pod management",
        type: "select",
        value: "OrderedReady",
        options: [
          { value: "OrderedReady", label: "OrderedReady: one at a time, in order" },
          { value: "Parallel", label: "Parallel: all at once" },
        ],
        hint: "OrderedReady means one stuck pod blocks every pod after it, forever.",
      },
      {
        name: "partition",
        label: "Update partition",
        type: "number",
        min: 0,
        value: 0,
        hint: "Only pods with an ordinal at or above this are updated. Used for canarying a stateful set.",
      },
    ],
  },
  { legend: "Resources", fields: resourceFields() },
];

export const readWorkloadSpec = (data: FormData, kind: string): WorkloadSpec => ({
  kind,
  name: readText(data, "name", "app"),
  namespace: readText(data, "namespace", "default"),
  image: readText(data, "image", "nginx:1.25"),
  replicas: readNumber(data, "replicas", 3),
  containerPort: readNumber(data, "containerPort", 8080),
  env: readPairs(data, "env"),
  cpuRequest: readText(data, "cpuRequest", "100m"),
  memoryRequest: readText(data, "memoryRequest", "128Mi"),
  cpuLimit: readText(data, "cpuLimit", "500m"),
  memoryLimit: readText(data, "memoryLimit", "512Mi"),
  maxSurge: readText(data, "maxSurge", "25%"),
  maxUnavailable: readText(data, "maxUnavailable", "0"),
  minReadySeconds: readNumber(data, "minReadySeconds", 0),
  progressDeadlineSeconds: readNumber(data, "progressDeadlineSeconds", 600),
  revisionHistoryLimit: readNumber(data, "revisionHistoryLimit", 5),
  terminationGracePeriodSeconds: readNumber(data, "terminationGracePeriodSeconds", 30),
  spreadAcrossZones: readBool(data, "spreadAcrossZones"),
  harden: readBool(data, "harden"),
  serviceName: readText(data, "serviceName", "app-headless"),
  storageSize: readText(data, "storageSize", "10Gi"),
  storageClass: readText(data, "storageClass"),
  mountPath: readText(data, "mountPath", "/data"),
  podManagementPolicy: readText(data, "podManagementPolicy", "OrderedReady"),
  partition: readNumber(data, "partition", 0),
});

/** Numbers stay bare, percentages get quoted so YAML keeps them strings. */
const surgeValue = (raw: string): string => {
  const text = raw.trim();
  // A plain integer is emitted bare so the field stays an int, which is what
  // the API server wants. Everything else, percentages included, goes through
  // yamlScalar: a percentage must stay a string, and anything unexpected must
  // not be able to break the document.
  return /^[0-9]+$/.test(text) ? text : yamlScalar(text);
};

export const generateWorkload = (spec: WorkloadSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);
  const stateful = spec.kind === "StatefulSet";

  p("apiVersion: apps/v1");
  p(`kind: ${yamlScalar(spec.kind)}`);
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("  labels:");
  p(`    app.kubernetes.io/name: ${yamlScalar(spec.name)}`);
  p("spec:");
  p(`  replicas: ${spec.replicas}`);
  if (stateful) {
    p(`  serviceName: ${yamlScalar(spec.serviceName)}`);
    p(`  podManagementPolicy: ${yamlScalar(spec.podManagementPolicy)}`);
  }
  p("  revisionHistoryLimit: " + spec.revisionHistoryLimit);
  if (spec.minReadySeconds > 0) p(`  minReadySeconds: ${spec.minReadySeconds}`);
  if (!stateful && spec.progressDeadlineSeconds > 0) {
    p(`  progressDeadlineSeconds: ${spec.progressDeadlineSeconds}`);
  }

  // selector is required and immutable on both kinds. Written out rather
  // than left to be defaulted, because it cannot be changed later.
  p("  selector:");
  p("    matchLabels:");
  p(`      app.kubernetes.io/name: ${yamlScalar(spec.name)}`);

  if (stateful) {
    p("  updateStrategy:");
    p("    type: RollingUpdate");
    p("    rollingUpdate:");
    p(`      partition: ${spec.partition}`);
  } else {
    p("  strategy:");
    p("    type: RollingUpdate");
    p("    rollingUpdate:");
    p(`      maxSurge: ${surgeValue(spec.maxSurge)}`);
    p(`      maxUnavailable: ${surgeValue(spec.maxUnavailable)}`);
  }

  p("  template:");
  p("    metadata:");
  p("      labels:");
  p(`        app.kubernetes.io/name: ${yamlScalar(spec.name)}`);
  p("    spec:");
  p(`      terminationGracePeriodSeconds: ${spec.terminationGracePeriodSeconds}`);

  if (spec.harden) {
    p("      securityContext:");
    p("        runAsNonRoot: true");
    p("        runAsUser: 1000");
    p("        fsGroup: 1000");
    p("        seccompProfile:");
    p("          type: RuntimeDefault");
  }

  if (spec.spreadAcrossZones && !stateful) {
    p("      topologySpreadConstraints:");
    p("        - maxSkew: 1");
    p("          topologyKey: topology.kubernetes.io/zone");
    // ScheduleAnyway rather than DoNotSchedule: the strict version leaves
    // pods Pending forever on a single-zone cluster, which is most test
    // clusters, and the failure gives no hint that the constraint caused it.
    p("          whenUnsatisfiable: ScheduleAnyway");
    p("          labelSelector:");
    p("            matchLabels:");
    p(`              app.kubernetes.io/name: ${yamlScalar(spec.name)}`);
  }

  p("      containers:");
  p(`        - name: ${yamlScalar(spec.name)}`);
  p(`          image: ${yamlScalar(spec.image)}`);
  p("          ports:");
  p(`            - containerPort: ${spec.containerPort}`);
  p("              name: http");

  if (spec.env.length > 0) {
    p("          env:");
    spec.env.forEach(([key, value]) => {
      p(`            - name: ${key}`);
      p(`              value: ${yamlScalar(value)}`);
    });
  }

  p("          resources:");
  p("            requests:");
  p(`              cpu: ${yamlScalar(spec.cpuRequest)}`);
  p(`              memory: ${yamlScalar(spec.memoryRequest)}`);
  p("            limits:");
  p(`              cpu: ${yamlScalar(spec.cpuLimit)}`);
  p(`              memory: ${yamlScalar(spec.memoryLimit)}`);

  if (spec.harden) {
    p("          securityContext:");
    p("            allowPrivilegeEscalation: false");
    p("            readOnlyRootFilesystem: true");
    p("            capabilities:");
    p('              drop: ["ALL"]');
  }

  const mounts: string[] = [];
  if (stateful) mounts.push(`            - name: data\n              mountPath: ${yamlScalar(spec.mountPath)}`);
  if (spec.harden) mounts.push("            - name: tmp\n              mountPath: /tmp");
  if (mounts.length > 0) {
    p("          volumeMounts:");
    mounts.forEach((m) => p(m));
  }

  if (spec.harden) {
    p("      volumes:");
    p("        - name: tmp");
    p("          emptyDir: {}");
  }

  if (stateful) {
    p("  volumeClaimTemplates:");
    p("    - metadata:");
    p("        name: data");
    p("      spec:");
    p('        accessModes: ["ReadWriteOnce"]');
    if (spec.storageClass !== "") {
      p(`        storageClassName: ${yamlScalar(spec.storageClass)}`);
    }
    p("        resources:");
    p("          requests:");
    p(`            storage: ${yamlScalar(spec.storageSize)}`);
  }

  return `${out.join("\n")}\n`;
};

/**
 * Resolve maxSurge / maxUnavailable to a pod count.
 *
 * The rounding is not symmetric and both directions protect availability:
 * maxSurge rounds **up** so there is always at least one spare slot, and
 * maxUnavailable rounds **down** so the dip is never larger than asked for.
 * Reading them as the same rule is how a 25% setting on 3 replicas surprises
 * people: it is 1 surge and 0 unavailable, not 1 and 1.
 */
export const resolveRolloutValue = (
  raw: string,
  replicas: number,
  roundUp: boolean,
): number => {
  const percent = /^([0-9]+)\s*%$/.exec(raw.trim());
  if (percent) {
    const value = (Number(percent[1]) / 100) * replicas;
    return roundUp ? Math.ceil(value) : Math.floor(value);
  }
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};

/**
 * The capacity envelope during a rollout, drawn to scale.
 *
 * The two rollout numbers are percentages of a number, of each other, and
 * rounded in opposite directions, which is exactly the arithmetic a picture
 * removes. What matters is the floor: how much capacity is guaranteed to be
 * serving at the worst moment of a deploy. A dip is a shape.
 */
export const deploymentDiagram = (spec: WorkloadSpec): Diagram | null => {
  if (spec.replicas < 1) return null;

  const surge = resolveRolloutValue(spec.maxSurge, spec.replicas, true);
  const unavailable = resolveRolloutValue(spec.maxUnavailable, spec.replicas, false);
  const floor = Math.max(0, spec.replicas - unavailable);

  const segments = [
    {
      label: `${floor} always serving`,
      size: floor,
      tone: "brand" as const,
      title: `Capacity never drops below ${floor} pod${floor === 1 ? "" : "s"} during a rollout`,
    },
    {
      label: `${unavailable} may drop`,
      size: unavailable,
      tone: "violet" as const,
      title: `maxUnavailable ${spec.maxUnavailable} resolves to ${unavailable} pod${unavailable === 1 ? "" : "s"}`,
    },
    {
      label: `${surge} surge`,
      size: surge,
      tone: "sky" as const,
      title: `maxSurge ${spec.maxSurge} resolves to ${surge} extra pod${surge === 1 ? "" : "s"}, which the cluster must have room for`,
    },
  ].filter((segment) => segment.size > 0);

  return {
    start: "0 pods",
    end: `${spec.replicas + surge} at peak`,
    segments,
    legend: [
      { label: "Guaranteed capacity", tone: "brand" },
      { label: "May go down", tone: "violet" },
      { label: "Surge headroom", tone: "sky" },
    ],
    caption:
      surge === 0 && unavailable === 0
        ? "Both values resolve to zero, so the rollout can never replace a pod. The API server rejects this."
        : `Desired is ${spec.replicas}. During a deploy capacity sits between ${floor} and ${spec.replicas + surge}, so the floor is ${Math.round((floor / spec.replicas) * 100)}% of normal.`,
  };
};

const sharedNotes = (spec: WorkloadSpec): string[] => {
  const notes: string[] = [];

  notes.push(
    "spec.selector is immutable on both Deployments and StatefulSets. Changing a label here after the object exists means deleting and recreating it, which for a StatefulSet takes the whole set down. It is written out explicitly rather than defaulted for that reason.",
  );

  if (/:latest$/.test(spec.image) || !spec.image.includes(":")) {
    notes.push(
      "The image is on :latest, so imagePullPolicy defaults to Always. Every restart can pull a different build, two replicas can end up running different code, and there is nothing to roll back to.",
    );
  }

  if (spec.terminationGracePeriodSeconds < 30) {
    notes.push(
      `A ${spec.terminationGracePeriodSeconds} second grace period is short. On SIGTERM the pod is also removed from Service endpoints, but that removal is asynchronous and propagates through kube-proxy on every node, which routinely takes a few seconds. Traffic keeps arriving during that window, so a short grace period truncates requests that were already in flight.`,
    );
  }

  return notes;
};

export const deploymentNotes = (spec: WorkloadSpec): string[] => {
  const notes = sharedNotes(spec);
  const surgeZero = spec.maxSurge.trim() === "0";
  const unavailZero = spec.maxUnavailable.trim() === "0";

  if (surgeZero && unavailZero) {
    notes.push(
      "maxSurge and maxUnavailable are both 0, which is rejected: the rollout could never replace a single pod. One of them has to be above zero.",
    );
  } else if (unavailZero) {
    notes.push(
      "maxUnavailable is 0, so capacity never drops below the replica count during a deploy. This needs room in the cluster for the surge pods, and it is the right setting for anything serving traffic.",
    );
  } else if (surgeZero) {
    notes.push(
      "maxSurge is 0, so the rollout takes pods down before bringing replacements up and capacity dips during every deploy. That is correct when a resource quota or a licence limit forbids extra pods, and a surprise otherwise.",
    );
  }

  if (spec.minReadySeconds === 0) {
    notes.push(
      "minReadySeconds is 0, so a pod counts as available the instant its readiness probe passes once. A container that passes its probe and then crashes still lets the rollout proceed to the next pod, and a bad deploy can roll all the way out.",
    );
  }

  notes.push(
    "progressDeadlineSeconds marks a stalled rollout as failed. It does not roll back: the Deployment sits in a Failed condition with the old and new ReplicaSets both present until someone runs kubectl rollout undo. Nothing is automatic here.",
  );

  if (spec.spreadAcrossZones) {
    notes.push(
      "The topology spread constraint uses whenUnsatisfiable: ScheduleAnyway. DoNotSchedule is stricter and leaves pods Pending forever on a single-zone cluster, which is most test clusters, with an event that does not obviously point at the constraint.",
    );
  } else if (spec.replicas > 1) {
    notes.push(
      `There is no spread constraint, so nothing stops the scheduler placing all ${spec.replicas} replicas on one node or in one zone. Replica count on its own is not availability.`,
    );
  }

  return notes;
};

export const statefulSetNotes = (spec: WorkloadSpec): string[] => {
  const notes = sharedNotes(spec);

  notes.push(
    `spec.serviceName points at ${spec.serviceName}, which must already exist as a Service with clusterIP: None. Nothing creates it, and nothing validates the reference. Without it the pods still start, and their per-pod DNS names such as ${spec.name}-0.${spec.serviceName}.${spec.namespace}.svc.cluster.local never resolve, which is the whole reason to use a StatefulSet.`,
  );

  notes.push(
    `volumeClaimTemplates creates one PVC per replica, named data-${spec.name}-0 and so on. Those PVCs are never deleted: not by scaling down, not by deleting the StatefulSet. That is the safe default and it is a recurring surprise on the bill. Scaling from 10 back to 3 leaves seven ${spec.storageSize} volumes behind, still charged for.`,
  );

  if (spec.podManagementPolicy === "OrderedReady") {
    notes.push(
      "With OrderedReady, pod N+1 is not created until pod N is Ready. One pod that cannot become Ready therefore blocks every pod after it indefinitely, and scaling up appears to do nothing. Parallel starts them all at once, which is right for anything that does not need ordered startup.",
    );
  }

  if (spec.partition > 0) {
    notes.push(
      `The update partition is ${spec.partition}, so only pods with ordinal ${spec.partition} and above are updated. Pods below it keep the old spec until the partition is lowered. This is the canary mechanism for a StatefulSet, and leaving a partition set by accident means a rollout that appears to have stopped halfway.`,
    );
  }

  if (spec.storageClass === "") {
    notes.push(
      "No storageClassName, so the cluster default is used. Check its volumeBindingMode: with Immediate, a volume can be provisioned in a zone the pod cannot be scheduled into, and the pod stays Pending forever. WaitForFirstConsumer creates the volume only once the pod is scheduled, which avoids that entirely.",
    );
  }

  notes.push(
    "A PVC from a volumeClaimTemplate can be expanded if the StorageClass allows it, and can never be shrunk. Changing the size in the template on an existing StatefulSet is also rejected: the field is immutable, so growing the volumes means editing each PVC directly.",
  );

  return notes;
};
