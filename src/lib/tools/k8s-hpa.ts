// HorizontalPodAutoscaler generator.
//
// An HPA is a dozen lines and almost every one of them is a percentage of
// something the object does not name. The failure mode is not a crash, it is
// an autoscaler that sits there doing nothing while `kubectl get hpa` prints
// `<unknown>/70%`, which reads as "still starting up" and is in fact permanent.
//
// The five things this form is shaped around:
//
//  - **Utilization is a percentage of the container's CPU request.** Not of
//    the limit, not of the node. A pod with no `resources.requests.cpu` gives
//    the controller nothing to divide by, so the metric is `<unknown>` forever
//    and the HPA never scales in either direction. This is the single most
//    common reason an HPA does nothing, so the form asks for the request and
//    the output carries a comment when there is not one.
//  - **metrics-server is not part of Kubernetes.** No metrics-server, no
//    resource metrics, same `<unknown>`.
//  - **spec.replicas on the workload fights the HPA** on every apply, which is
//    why `k8s-generate.ts` already omits it whenever it emits an HPA. Same
//    reasoning, stated again here because this page is where someone arrives
//    holding an existing Deployment.
//  - **The two stabilization windows are asymmetric by default**: scale up at
//    0 seconds, scale down at 300. Deliberate, and worth showing rather than
//    leaving implicit, so the block is always emitted.
//  - **A sidecar dilutes a pod-wide Resource metric**, because the percentage
//    is computed over the sum of every container's request in the pod. Hence
//    the optional container scope, which switches to ContainerResource.

import { readNumber, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface HpaSpec {
  name: string;
  namespace: string;
  targetKind: string;
  targetName: string;
  minReplicas: number;
  maxReplicas: number;
  cpuTarget: number;
  memoryTarget: string;
  containerName: string;
  scaleUpWindow: number;
  scaleDownWindow: number;
  /** Not emitted. Used to say whether the CPU metric can be computed at all. */
  cpuRequest: string;
}

export const HPA_SECTIONS: SpecSection[] = [
  {
    legend: "Autoscaler",
    fields: [
      { name: "name", label: "Name", value: "api-hpa" },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "targetKind",
        label: "Scales this kind",
        type: "select",
        value: "Deployment",
        options: ["Deployment", "StatefulSet"],
        hint: "The HPA writes to the workload's scale subresource, so the target must have one. A DaemonSet does not.",
      },
      {
        name: "targetName",
        label: "Named",
        value: "api",
        hint: "Must be in the same namespace as the HPA. A name that matches nothing is accepted and reports FailedGetScale.",
      },
    ],
  },
  {
    legend: "Replica range",
    fields: [
      {
        name: "minReplicas",
        label: "minReplicas",
        type: "number",
        min: 0,
        value: 2,
        hint: "0 needs the HPAScaleToZero feature gate and an object or external metric. Otherwise the floor is 1.",
      },
      {
        name: "maxReplicas",
        label: "maxReplicas",
        type: "number",
        min: 1,
        value: 10,
        hint: "Required, and it is the blast radius. It is the only thing bounding a feedback loop where a slow dependency raises CPU on every pod at once.",
      },
    ],
  },
  {
    legend: "Metrics",
    hint: "Every target here is an average across the ready pods, not a per-pod ceiling.",
    fields: [
      {
        name: "cpuTarget",
        label: "CPU target (%)",
        type: "number",
        min: 1,
        max: 500,
        value: 70,
        hint: "A percentage of resources.requests.cpu. 70 on a container requesting 200m means the HPA acts on 140m per pod.",
      },
      {
        name: "memoryTarget",
        label: "Memory target (optional)",
        value: "",
        placeholder: "80 or 1Gi",
        hint: "A bare number is a percentage of the memory request; anything with a unit becomes an absolute AverageValue. Leave empty to scale on CPU alone.",
      },
      {
        name: "containerName",
        label: "Scope the metric to one container (optional)",
        value: "",
        placeholder: "api",
        wide: true,
        hint: "Empty means the percentage is taken over the sum of every container's request in the pod, sidecars included. Naming one container emits ContainerResource, which needs Kubernetes 1.27 or later.",
      },
    ],
  },
  {
    legend: "Scaling behaviour",
    hint: "Written out explicitly because these are the two numbers people assume are symmetric and are not.",
    fields: [
      {
        name: "scaleUpWindow",
        label: "scaleUp stabilization window (s)",
        type: "number",
        min: 0,
        value: 0,
        hint: "Kubernetes defaults to 0: scale up happens on the first reading that asks for it.",
      },
      {
        name: "scaleDownWindow",
        label: "scaleDown stabilization window (s)",
        type: "number",
        min: 0,
        value: 300,
        hint: "Kubernetes defaults to 300. The controller takes the highest recommendation from this window, so a dip has to last the whole of it.",
      },
    ],
  },
  {
    legend: "Check it against your workload",
    hint: "Not part of the output. Used to tell you whether the CPU metric can be computed at all.",
    fields: [
      {
        name: "cpuRequest",
        label: "CPU request on the target container",
        value: "200m",
        placeholder: "200m",
        wide: true,
        hint: "resources.requests.cpu from the pod template. Leave it empty if there is not one, and read the first note.",
      },
    ],
  },
];

export const readHpaSpec = (data: FormData): HpaSpec => ({
  name: readText(data, "name", "api-hpa"),
  namespace: readText(data, "namespace", "default"),
  targetKind: readText(data, "targetKind", "Deployment"),
  targetName: readText(data, "targetName", "api"),
  minReplicas: readNumber(data, "minReplicas", 2),
  maxReplicas: readNumber(data, "maxReplicas", 10),
  cpuTarget: readNumber(data, "cpuTarget", 70),
  memoryTarget: readText(data, "memoryTarget"),
  containerName: readText(data, "containerName"),
  scaleUpWindow: readNumber(data, "scaleUpWindow", 0),
  scaleDownWindow: readNumber(data, "scaleDownWindow", 300),
  cpuRequest: readText(data, "cpuRequest"),
});

/**
 * Replica counts, percentages and seconds are all int32 in the API, so a typed
 * `2.5` has to be floored here. Emitting it would produce valid YAML that the
 * API server rejects with a decoding error naming a field the visitor never
 * typed, which is a worse outcome than silently rounding.
 */
const whole = (value: number, floor: number): number =>
  Math.max(floor, Math.floor(Number.isFinite(value) ? value : floor));

interface MetricTarget {
  /** Utilization or AverageValue. */
  type: string;
  /** averageUtilization or averageValue. */
  field: string;
  /** Already YAML-safe. */
  value: string;
}

/**
 * A bare number is read as a percentage of the memory request, anything else
 * as a quantity.
 *
 * Utilization and AverageValue are genuinely different questions for memory:
 * a percentage tracks the request, an absolute value does not, and the second
 * is what most people actually want because a memory request is usually sized
 * for the floor rather than the ceiling. Guessing from the shape of the input
 * avoids a second dropdown that would only ever be set once.
 */
const memoryTargetOf = (raw: string): MetricTarget | null => {
  const text = raw.trim();
  if (text === "") return null;

  const percent = /^([0-9]+)\s*%?$/.exec(text);
  if (percent) {
    return { type: "Utilization", field: "averageUtilization", value: percent[1] };
  }
  // Quantities are strings in the API, so quoting is both correct and what
  // stops `1e3` being read back as a float by a YAML parser.
  return { type: "AverageValue", field: "averageValue", value: yamlScalar(text) };
};

/** One entry in `spec.metrics`, pod-wide or scoped to a single container. */
const metricLines = (
  resource: "cpu" | "memory",
  target: MetricTarget,
  container: string,
): string[] => {
  const scoped = container !== "";
  const lines = [
    `    - type: ${scoped ? "ContainerResource" : "Resource"}`,
    `      ${scoped ? "containerResource" : "resource"}:`,
    `        name: ${resource}`,
  ];
  if (scoped) lines.push(`        container: ${yamlScalar(container)}`);
  lines.push("        target:", `          type: ${target.type}`);
  lines.push(`          ${target.field}: ${target.value}`);
  return lines;
};

/** CPU requests in cores, or null when the value is not something we can read. */
const requestMillicores = (raw: string): number | null => {
  const match = /^([0-9]*\.?[0-9]+)(m?)$/.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return match[2] === "m" ? value : value * 1000;
};

export const generateHpa = (spec: HpaSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const min = whole(spec.minReplicas, 0);
  const max = whole(spec.maxReplicas, 1);
  const cpu = whole(spec.cpuTarget, 1);
  const memory = memoryTargetOf(spec.memoryTarget);

  p("apiVersion: autoscaling/v2");
  p("kind: HorizontalPodAutoscaler");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");
  p("  scaleTargetRef:");
  // Both kinds the form offers live in apps/v1. This is the API group of the
  // target, not of the HPA, and getting it wrong reports FailedGetScale rather
  // than failing validation.
  p("    apiVersion: apps/v1");
  // yamlScalar rather than raw: generate() takes a string, so it must not
  // be able to emit YAML that fails to parse, whatever reaches the spec.
  p(`    kind: ${yamlScalar(spec.targetKind)}`);
  p(`    name: ${yamlScalar(spec.targetName)}`);
  p(`  minReplicas: ${min}`);
  p(`  maxReplicas: ${max}`);
  p("  metrics:");

  if (requestMillicores(spec.cpuRequest) === null) {
    // The trap branch gets a comment in the output, the same way the PDB
    // generator comments an empty selector: this is the case where the object
    // is completely valid and completely inert.
    p("    # Utilization is a percentage of resources.requests.cpu on the target");
    p("    # pods. Without a CPU request there is nothing to divide by, so this");
    p("    # metric reads <unknown> and the HPA never scales.");
  }
  metricLines("cpu", { type: "Utilization", field: "averageUtilization", value: String(cpu) }, spec.containerName).forEach(p);

  if (memory) {
    metricLines("memory", memory, spec.containerName).forEach(p);
  }

  // Always written out. Both windows exist whether or not they are in the
  // file, and the pair being asymmetric (0 up, 300 down) is the thing worth
  // making visible, so omitting the block to keep the output short would hide
  // exactly what the page is for.
  p("  behavior:");
  p("    scaleUp:");
  p(`      stabilizationWindowSeconds: ${whole(spec.scaleUpWindow, 0)}`);
  p("    scaleDown:");
  p(`      stabilizationWindowSeconds: ${whole(spec.scaleDownWindow, 0)}`);

  return `${out.join("\n")}\n`;
};

export const hpaNotes = (spec: HpaSpec): string[] => {
  const notes: string[] = [];

  const min = whole(spec.minReplicas, 0);
  const max = whole(spec.maxReplicas, 1);
  const cpu = whole(spec.cpuTarget, 1);
  const millicores = requestMillicores(spec.cpuRequest);
  const memory = memoryTargetOf(spec.memoryTarget);

  // The <unknown> metric first, always, because it is the failure that makes
  // every other note irrelevant.
  if (millicores === null) {
    notes.push(
      `CPU utilization is a percentage of the container's CPU request, not of its limit and not of the node. There is no readable CPU request here, and a pod without one gives the controller nothing to divide by: kubectl get hpa prints <unknown>/${cpu}% and the HPA never scales, in either direction. Add resources.requests.cpu to the pod template before anything else on this page matters.`,
    );
  } else {
    const atTarget = Math.round((millicores * cpu) / 100);
    notes.push(
      `CPU utilization is a percentage of the container's CPU request, not of its limit and not of the node. With a request of ${spec.cpuRequest.trim()} and a target of ${cpu}%, the HPA is holding the average at about ${atTarget}m per pod, and a pod is at 100% when it uses ${Math.round(millicores)}m. Raising the request lowers the utilization for the same real load, so the two numbers have to be tuned together.`,
    );
  }

  notes.push(
    "Resource metrics come from metrics-server, which is not part of a stock Kubernetes install. Without it every metric reads <unknown> and kubectl top pods fails the same way, which is the quickest way to tell the two causes apart. GKE and AKS ship it, kubeadm and EKS clusters do not.",
  );

  notes.push(
    `Delete spec.replicas from the ${spec.targetKind}. With both present, kubectl apply writes the manifest's count back and the HPA moves it again within about 15 seconds, so the workload sawtooths between the two numbers, continuously if a GitOps controller is reconciling. Our Kubernetes YAML generator omits spec.replicas whenever it emits an HPA for this reason.`,
  );

  const current = Math.round(cpu * 1.5);
  const desired = Math.ceil((4 * current) / cpu);
  notes.push(
    `The arithmetic is desiredReplicas = ceil(currentReplicas * (currentMetric / targetMetric)). With 4 replicas averaging ${current}% against the ${cpu}% target, that is ceil(4 * ${(current / cpu).toFixed(2)}) = ${desired}. The current metric is the average over ready pods only: a pod that is not ready is left out, and a pod with no metric yet is counted as using 0% when scaling up and 100% when scaling down, so the controller errs towards not moving.`,
  );

  const low = Math.round(cpu * 0.9);
  const high = Math.round(cpu * 1.1);
  notes.push(
    `Nothing happens while the ratio is within 10% of 1.0, so at a ${cpu}% target the HPA sits still for any average between ${low}% and ${high}%. Small overshoots are not a bug and not something to tune the target for. The tolerance is a kube-controller-manager flag, cluster-wide, and not a field on this object, although recent releases have a per-HPA tolerance behind an alpha gate.`,
  );

  notes.push(
    spec.scaleDownWindow >= 300
      ? `scaleDown.stabilizationWindowSeconds is ${whole(spec.scaleDownWindow, 0)} and scaleUp is ${whole(spec.scaleUpWindow, 0)}. That asymmetry is the default and it is deliberate: scale up is immediate because being under-provisioned costs requests, and scale down takes the highest recommendation from the whole window, so a dip in load has to last all ${whole(spec.scaleDownWindow, 0)} seconds before a single pod goes.`
      : `scaleDown.stabilizationWindowSeconds is ${whole(spec.scaleDownWindow, 0)}, below the default of 300. The window exists to stop flapping: the controller takes the highest recommendation within it, so shortening it makes the autoscaler follow every dip in traffic and removes pods that are wanted again a minute later. Each cycle costs a pod start, and for a JVM it costs a cold JIT as well.`,
  );

  if (spec.scaleUpWindow > 0) {
    notes.push(
      `scaleUp.stabilizationWindowSeconds is ${whole(spec.scaleUpWindow, 0)} rather than the default 0, so the autoscaler will wait that long with load above the target before adding a pod, and then the pod still has to pull and start. Set it only when you know the traffic is spiky enough that reacting to a spike is worse than riding it out.`,
    );
  }

  if (memory) {
    notes.push(
      "With two metrics the HPA computes a desired replica count from each and takes the highest, so memory here can only raise the count relative to CPU alone, never lower it.",
    );
    notes.push(
      "Memory is usually the wrong signal for a JVM or Go service. Neither returns freed heap to the operating system by default, so the working set climbs to the high-water mark and stays there: the HPA scales up and then never scales back down, because the memory reading does not fall when the load does. Queue depth or requests per second through an external metric describes the load; memory describes the allocator.",
    );
  }

  if (min === 0) {
    notes.push(
      "minReplicas: 0 needs the HPAScaleToZero feature gate, which is alpha and not enabled on managed clusters, plus at least one Object or External metric. It cannot work on CPU alone: at zero replicas there is nothing to average, and ceil(0 * anything) is 0, so the HPA has no way back up. Without the gate the API server rejects any value below 1.",
    );
  }

  if (min > max) {
    notes.push(
      `minReplicas (${min}) is greater than maxReplicas (${max}). The API server rejects this object outright, so this is a manifest that will not apply.`,
    );
  } else if (min === max) {
    notes.push(
      `minReplicas and maxReplicas are both ${min}, so the replica count is pinned and the autoscaler cannot do anything. That is a valid object and a silent one: it applies cleanly and reports the target as met forever.`,
    );
  }

  notes.push(
    spec.containerName === ""
      ? "A Resource metric is averaged over the sum of every container request in the pod. Add a sidecar, a mesh proxy or a log shipper, and its request joins the denominator while its CPU use stays flat, so the reported percentage falls and the HPA scales later than the application needs. Naming one container switches this to ContainerResource and removes the dilution."
      : `The metrics are scoped to the ${spec.containerName} container with ContainerResource, so a sidecar's request no longer dilutes the average. That metric type arrived in 1.27 and is stable from 1.30; on an older cluster the field is dropped and the HPA silently reports no metrics at all.`,
  );

  notes.push(
    "An HPA is not a scheduler. It writes a number to the workload's scale subresource and stops there, so if the nodes are full the extra pods sit Pending and the HPA still reports the scale as achieved. A cluster autoscaler or Karpenter has to be the thing that finds capacity, and kubectl describe hpa plus kubectl get pods is how you tell an autoscaler that did nothing from one that did its part.",
  );

  return notes;
};
