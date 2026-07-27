// PodDisruptionBudget generator.
//
// A PDB is four lines and three of them can wedge a cluster upgrade. It only
// governs *voluntary* disruption, which means node drains: a node failure
// ignores it entirely. So the failure mode is never "my app went down", it is
// "kubectl drain has been running for forty minutes and will not finish", and
// the person running the drain is usually not the person who wrote the PDB.
//
// The four things this form is shaped around:
//
//  - **minAvailable equal to the replica count is a deadlock.** Nothing can
//    ever be evicted, so no node carrying one of these pods can be drained.
//    The same is true of maxUnavailable: 0.
//  - **A single replica with minAvailable: 1** is the same deadlock, and it
//    is the most common way to write one by accident.
//  - **An empty selector inverted meaning** between policy/v1beta1 and
//    policy/v1. It used to match no pods; it now matches every pod in the
//    namespace.
//  - **Percentages round up** for minAvailable, so 50% of 3 replicas is 2,
//    not 1, which leaves less headroom than the number suggests.

import type { Diagram } from "./diagram";
import { readNumber, readPairs, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface PdbSpec {
  name: string;
  namespace: string;
  selectorLabels: Array<[string, string]>;
  budgetType: string;
  budgetValue: string;
  replicas: number;
  unhealthyPolicy: string;
}

export const PDB_SECTIONS: SpecSection[] = [
  {
    legend: "Budget",
    fields: [
      { name: "name", label: "Name", value: "api-pdb" },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "selectorLabels",
        label: "Applies to pods with these labels",
        type: "textarea",
        rows: 2,
        value: "app=api",
        hint: "One key=value per line. These must match the pod template labels, not the Deployment's own labels.",
      },
      {
        name: "budgetType",
        label: "Express the budget as",
        type: "select",
        value: "minAvailable",
        options: [
          { value: "minAvailable", label: "minAvailable: how many must stay up" },
          { value: "maxUnavailable", label: "maxUnavailable: how many may go down" },
        ],
        hint: "Only one may be set. maxUnavailable scales with the replica count, minAvailable does not.",
      },
      {
        name: "budgetValue",
        label: "Value",
        value: "1",
        hint: "A whole number, or a percentage such as 50%.",
      },
    ],
  },
  {
    legend: "Check it against your workload",
    hint: "Not part of the output. Used to tell you whether this budget can ever be satisfied.",
    fields: [
      {
        name: "replicas",
        label: "Replica count of the workload",
        type: "number",
        min: 1,
        value: 3,
      },
      {
        name: "unhealthyPolicy",
        label: "Unhealthy pod eviction policy",
        type: "select",
        value: "AlwaysAllow",
        options: [
          { value: "", label: "Omit (IfHealthyBudget, the default)" },
          { value: "AlwaysAllow", label: "AlwaysAllow: let broken pods be evicted" },
          { value: "IfHealthyBudget", label: "IfHealthyBudget: explicit default" },
        ],
        hint: "Kubernetes 1.27 and later. AlwaysAllow is what stops a crash-looping pod blocking its own replacement.",
      },
    ],
  },
];

export const readPdbSpec = (data: FormData): PdbSpec => ({
  name: readText(data, "name", "pdb"),
  namespace: readText(data, "namespace", "default"),
  selectorLabels: readPairs(data, "selectorLabels"),
  budgetType: readText(data, "budgetType", "minAvailable"),
  budgetValue: readText(data, "budgetValue", "1"),
  replicas: readNumber(data, "replicas", 3),
  unhealthyPolicy: readText(data, "unhealthyPolicy"),
});

/**
 * How many pods the budget requires to stay up, given a replica count.
 * minAvailable percentages round up; maxUnavailable percentages round down.
 * Both round in the direction that protects availability, which is why the
 * effective number is often stricter than the percentage suggests.
 */
export const requiredAvailable = (spec: PdbSpec): number | null => {
  const percent = /^([0-9]+)\s*%$/.exec(spec.budgetValue.trim());

  if (spec.budgetType === "minAvailable") {
    if (percent) return Math.ceil((Number(percent[1]) / 100) * spec.replicas);
    const n = Number(spec.budgetValue);
    return Number.isFinite(n) ? n : null;
  }

  if (percent) {
    const allowedDown = Math.floor((Number(percent[1]) / 100) * spec.replicas);
    return spec.replicas - allowedDown;
  }
  const n = Number(spec.budgetValue);
  return Number.isFinite(n) ? spec.replicas - n : null;
};

/**
 * The budget drawn to scale: how much of the workload is pinned versus how
 * much can actually move.
 *
 * This is a diagram rather than a number because a deadlock is a *shape*: the
 * bar is entirely one colour with no evictable slice at all, and that reads
 * instantly in a way that "allowed disruptions: 0" does not. It is the same
 * argument as the subnet planner, where seeing three tiers sit contiguously
 * beats reading their ranges.
 */
export const pdbDiagram = (spec: PdbSpec): Diagram | null => {
  const required = requiredAvailable(spec);
  if (required === null || spec.replicas < 1) return null;

  const pinned = Math.max(0, Math.min(required, spec.replicas));
  const evictable = spec.replicas - pinned;

  const segments = [
    {
      label: `${pinned} pinned`,
      size: pinned,
      tone: "brand" as const,
      title: `${pinned} pod${pinned === 1 ? "" : "s"} must stay up, so they cannot be evicted`,
    },
    {
      label: `${evictable} evictable`,
      size: evictable,
      tone: "free" as const,
      title: `${evictable} pod${evictable === 1 ? "" : "s"} may be evicted at once during a drain`,
    },
  ].filter((segment) => segment.size > 0);

  return {
    start: "0 pods",
    end: `${spec.replicas} replica${spec.replicas === 1 ? "" : "s"}`,
    segments,
    legend: [
      { label: "Protected by the budget", tone: "brand" },
      { label: "Evictable", tone: "free" },
    ],
    caption:
      evictable <= 0
        ? `Nothing is evictable. kubectl drain on a node running one of these pods retries forever, and so does a cluster upgrade or a scale-down.`
        : `${evictable} of ${spec.replicas} may be down at once, so a drain moves ${evictable} pod${evictable === 1 ? "" : "s"} at a time and ${pinned} keep${pinned === 1 ? "s" : ""} serving.`,
  };
};

export const generatePdb = (spec: PdbSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("apiVersion: policy/v1");
  p("kind: PodDisruptionBudget");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");
  // The budget type is a KEY, so it is quoted too. A quoted key is valid
  // YAML, and an unquoted one containing a colon or a leading dash is not.
  p(`  ${yamlScalar(spec.budgetType)}: ${yamlScalar(spec.budgetValue.trim())}`);
  if (spec.unhealthyPolicy !== "") {
    p(`  unhealthyPodEvictionPolicy: ${yamlScalar(spec.unhealthyPolicy)}`);
  }
  p("  selector:");
  if (spec.selectorLabels.length === 0) {
    p("    # An empty selector matches EVERY pod in the namespace under");
    p("    # policy/v1. Under the old policy/v1beta1 it matched none.");
    p("    matchLabels: {}");
  } else {
    p("    matchLabels:");
    spec.selectorLabels.forEach(([k, v]) => p(`      ${k}: ${yamlScalar(v)}`));
  }

  return `${out.join("\n")}\n`;
};

export const pdbNotes = (spec: PdbSpec): string[] => {
  const notes: string[] = [];
  const required = requiredAvailable(spec);

  notes.push(
    "A PodDisruptionBudget only constrains voluntary disruption: evictions, which is what kubectl drain and the cluster autoscaler use. A node crashing, a kubelet dying or an OOMKill ignores it completely. It is an upgrade-safety object, not an availability guarantee.",
  );

  if (spec.selectorLabels.length === 0) {
    notes.push(
      "The selector is empty. Under policy/v1 that matches every pod in the namespace, so this budget applies to all of them at once. Under the old policy/v1beta1 the same three characters matched nothing, which is why a PDB migrated from the beta API can start blocking every drain in the namespace without anyone changing a line.",
    );
  }

  if (required !== null) {
    const allowedDown = spec.replicas - required;

    if (allowedDown <= 0) {
      notes.push(
        `With ${spec.replicas} replica${spec.replicas === 1 ? "" : "s"}, this budget requires ${required} to stay up, so ${allowedDown === 0 ? "no pod" : "fewer than zero pods"} may ever be evicted. kubectl drain on a node running one of these pods will retry forever and never complete, and neither will a cluster upgrade or a node scale-down. This is the most common way a PDB is written wrong.`,
      );
    } else if (spec.replicas === 1) {
      notes.push(
        "A single replica cannot be both available and evictable. Any budget on a one-replica workload either blocks drains entirely or does nothing. If the workload genuinely cannot take downtime, it needs a second replica before it needs a PDB.",
      );
    } else {
      notes.push(
        `With ${spec.replicas} replicas this allows ${allowedDown} to be down at once, leaving ${required} serving. Drains proceed one node at a time within that budget.`,
      );
    }

    if (/%$/.test(spec.budgetValue.trim())) {
      notes.push(
        spec.budgetType === "minAvailable"
          ? `minAvailable percentages round up, so ${spec.budgetValue.trim()} of ${spec.replicas} replicas is ${required}, not ${((Number(spec.budgetValue.replace("%", "")) / 100) * spec.replicas).toFixed(2)}. The budget is stricter than the number reads.`
          : `maxUnavailable percentages round down, so this permits ${allowedDown} pod${allowedDown === 1 ? "" : "s"} down out of ${spec.replicas}. Rounding always favours availability.`,
      );
    }
  }

  if (spec.budgetType === "minAvailable" && !/%$/.test(spec.budgetValue)) {
    notes.push(
      "A fixed minAvailable does not scale. If the Deployment is later scaled down to at or below this number, the budget silently becomes a drain block. maxUnavailable, or a percentage, tracks the replica count instead.",
    );
  }

  if (spec.unhealthyPolicy === "" || spec.unhealthyPolicy === "IfHealthyBudget") {
    notes.push(
      "Without unhealthyPodEvictionPolicy: AlwaysAllow, a pod that is running but not Ready cannot be evicted while the budget is not met. A workload stuck in CrashLoopBackOff therefore blocks the drain of the node it is on, which is precisely when you most want to move it. The field needs Kubernetes 1.27 or later.",
    );
  }

  notes.push(
    "The selector must match the pod labels, at spec.template.metadata.labels on the Deployment, not the Deployment's own metadata.labels. A PDB whose selector matches nothing is created without complaint and protects nothing, and kubectl get pdb shows ALLOWED DISRUPTIONS rather than an error.",
  );

  return notes;
};
