// ResourceQuota generator, which is really a ResourceQuota and LimitRange
// generator, because shipping one without the other is the failure this page
// exists to prevent.
//
// The headline trap: the moment a quota names requests.cpu, requests.memory,
// limits.cpu or limits.memory, every pod created in that namespace must
// declare the matching field. Pods already running are untouched, so nothing
// appears to happen. The next deploy of anything without a resources block is
// rejected at admission with "must specify limits.memory", which reads like
// the deploy broke rather than like the quota did it, and the person debugging
// it is usually not the person who applied the quota. A LimitRange carrying
// default and defaultRequest is what fills those blanks in, so the two objects
// are emitted together in one document stream.
//
// The other things this form is shaped around:
//
//  - **default is the limit, defaultRequest is the request.** Setting default
//    alone makes the request equal the limit, which silently reserves far more
//    on the node than intended and eats the requests quota at the limit value.
//  - **min and max reject, default and defaultRequest fill in.** Two unrelated
//    mechanisms living in the same LimitRange item.
//  - **The four named scopes restrict which resources a quota may track.**
//    BestEffort accepts only pods. Anything else in `hard` and the API server
//    rejects the whole object, so those keys are filtered out here instead.
//  - **A quota is per namespace and not hierarchical.** There is no cluster
//    total and no parent quota.

import { readBool, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface QuotaSpec {
  namespace: string;
  quotaName: string;

  requestsCpu: string;
  requestsMemory: string;
  limitsCpu: string;
  limitsMemory: string;

  pods: string;
  services: string;
  loadBalancers: string;
  nodePorts: string;
  deployments: string;
  pvcs: string;

  requestsStorage: string;
  storageClass: string;
  storageClassRequests: string;

  scope: string;
  priorityClass: string;

  limitRange: boolean;
  limitRangeName: string;
  defaultCpuLimit: string;
  defaultCpuRequest: string;
  defaultMemLimit: string;
  defaultMemRequest: string;
  maxCpu: string;
  maxMemory: string;
  minCpu: string;
  minMemory: string;
  pvcMinStorage: string;
  pvcMaxStorage: string;
}

export const QUOTA_SECTIONS: SpecSection[] = [
  {
    legend: "Namespace",
    fields: [
      { name: "namespace", label: "Namespace", value: "team-a" },
      { name: "quotaName", label: "ResourceQuota name", value: "compute-quota" },
    ],
  },
  {
    legend: "Compute",
    hint: "Totals for every pod in the namespace at once. Setting any of these makes the matching field mandatory on every container created from now on, which is what the LimitRange below is for.",
    fields: [
      {
        name: "requestsCpu",
        label: "requests.cpu",
        value: "4",
        placeholder: "4",
        hint: "Cores. 4 means four cores, not four millicores. Use 500m for half a core.",
      },
      {
        name: "requestsMemory",
        label: "requests.memory",
        value: "8Gi",
        placeholder: "8Gi",
        hint: "Gi is 1024-based, G is 1000-based. 8G is 7.45Gi, and the difference only shows up as an OOMKill.",
      },
      { name: "limitsCpu", label: "limits.cpu", value: "8", placeholder: "8" },
      {
        name: "limitsMemory",
        label: "limits.memory",
        value: "16Gi",
        placeholder: "16Gi",
        hint: "Limits are usually set above requests, because requests are what the scheduler reserves and limits are the ceiling.",
      },
    ],
  },
  {
    legend: "Object counts",
    hint: "Leave a field empty to leave that object type uncapped.",
    fields: [
      { name: "pods", label: "pods", type: "number", min: 0, value: 50 },
      { name: "pvcs", label: "persistentvolumeclaims", type: "number", min: 0, value: 20 },
      { name: "services", label: "services", type: "number", min: 0, value: 20 },
      {
        name: "loadBalancers",
        label: "services.loadbalancers",
        type: "number",
        min: 0,
        value: 2,
        hint: "Each one is a billed cloud load balancer. This is the count worth capping first.",
      },
      {
        name: "nodePorts",
        label: "services.nodeports",
        type: "number",
        min: 0,
        value: 0,
        hint: "The node port range holds 2,768 ports for the whole cluster, 30000 to 32767 by default.",
      },
      {
        name: "deployments",
        label: "count/deployments.apps",
        type: "number",
        min: 0,
        placeholder: "30",
        hint: "Anything outside the core API group uses the count/<resource>.<group> form. count/deployments without .apps matches nothing.",
      },
    ],
  },
  {
    legend: "Storage",
    fields: [
      {
        name: "requestsStorage",
        label: "requests.storage",
        value: "500Gi",
        placeholder: "500Gi",
        hint: "The sum of every PVC's requested size in the namespace.",
      },
      {
        name: "storageClass",
        label: "Cap one storage class as well",
        placeholder: "gp3",
        hint: "Emits <class>.storageclass.storage.k8s.io/requests.storage, which is how you allow plenty of the cheap class and little of the expensive one.",
      },
      {
        name: "storageClassRequests",
        label: "That class's storage limit",
        placeholder: "100Gi",
        hint: "Both this and the class name are needed, or the key is left out.",
      },
    ],
  },
  {
    legend: "Scope",
    hint: "Optional. A scope narrows which pods the quota counts, and the four named scopes also narrow which resources it may track at all.",
    fields: [
      {
        name: "scope",
        label: "Only count pods matching",
        type: "select",
        value: "",
        options: [
          { value: "", label: "Every pod in the namespace" },
          { value: "NotTerminating", label: "NotTerminating: pods with no activeDeadlineSeconds" },
          { value: "Terminating", label: "Terminating: pods with activeDeadlineSeconds set" },
          { value: "BestEffort", label: "BestEffort: pods with no requests or limits" },
          { value: "NotBestEffort", label: "NotBestEffort: pods with requests or limits" },
        ],
        hint: "These four allow only cpu, memory, requests.*, limits.* and pods in the quota. BestEffort allows pods alone. Other keys are dropped from the output, because the API server rejects the whole object over them.",
      },
      {
        name: "priorityClass",
        label: "Only count pods with this priorityClassName",
        placeholder: "high",
        hint: "Emitted as a scopeSelector. Unlike the four scopes above, this one leaves every resource type available.",
      },
    ],
  },
  {
    legend: "LimitRange",
    hint: "This is what stops the quota rejecting pods that do not set resources. default supplies the limit, defaultRequest supplies the request.",
    fields: [
      {
        name: "limitRange",
        label: "Emit a matching LimitRange",
        type: "checkbox",
        checked: true,
        hint: "Turning this off is the combination that produces rejected deploys, unless every workload in the namespace already sets resources on every container.",
      },
      { name: "limitRangeName", label: "LimitRange name", value: "default-limits" },
      {
        name: "defaultCpuRequest",
        label: "defaultRequest cpu",
        value: "100m",
        hint: "The request written into a container that sets none. This is what the scheduler reserves.",
      },
      {
        name: "defaultCpuLimit",
        label: "default cpu",
        value: "500m",
        hint: "The limit written into a container that sets none.",
      },
      {
        name: "defaultMemRequest",
        label: "defaultRequest memory",
        value: "128Mi",
        hint: "Leave this empty and the request is set equal to the limit, which reserves the whole limit on the node.",
      },
      { name: "defaultMemLimit", label: "default memory", value: "512Mi" },
      {
        name: "minCpu",
        label: "min cpu",
        placeholder: "10m",
        hint: "min and max reject a pod outright. They are not defaults, and a min with no defaultRequest becomes the defaultRequest.",
      },
      { name: "maxCpu", label: "max cpu", value: "2" },
      { name: "minMemory", label: "min memory", placeholder: "32Mi" },
      {
        name: "maxMemory",
        label: "max memory",
        value: "2Gi",
        hint: "A max with no matching default becomes the default limit, which is rarely what anyone wants.",
      },
      {
        name: "pvcMinStorage",
        label: "min PVC size",
        placeholder: "1Gi",
        hint: "Optional, emitted as a second LimitRange item of type PersistentVolumeClaim.",
      },
      { name: "pvcMaxStorage", label: "max PVC size", placeholder: "100Gi" },
    ],
  },
];

export const readQuotaSpec = (data: FormData): QuotaSpec => ({
  namespace: readText(data, "namespace", "default"),
  quotaName: readText(data, "quotaName", "compute-quota"),

  requestsCpu: readText(data, "requestsCpu"),
  requestsMemory: readText(data, "requestsMemory"),
  limitsCpu: readText(data, "limitsCpu"),
  limitsMemory: readText(data, "limitsMemory"),

  pods: readText(data, "pods"),
  services: readText(data, "services"),
  loadBalancers: readText(data, "loadBalancers"),
  nodePorts: readText(data, "nodePorts"),
  deployments: readText(data, "deployments"),
  pvcs: readText(data, "pvcs"),

  requestsStorage: readText(data, "requestsStorage"),
  storageClass: readText(data, "storageClass"),
  storageClassRequests: readText(data, "storageClassRequests"),

  scope: readText(data, "scope"),
  priorityClass: readText(data, "priorityClass"),

  limitRange: readBool(data, "limitRange"),
  limitRangeName: readText(data, "limitRangeName", "default-limits"),
  defaultCpuLimit: readText(data, "defaultCpuLimit"),
  defaultCpuRequest: readText(data, "defaultCpuRequest"),
  defaultMemLimit: readText(data, "defaultMemLimit"),
  defaultMemRequest: readText(data, "defaultMemRequest"),
  maxCpu: readText(data, "maxCpu"),
  maxMemory: readText(data, "maxMemory"),
  minCpu: readText(data, "minCpu"),
  minMemory: readText(data, "minMemory"),
  pvcMinStorage: readText(data, "pvcMinStorage"),
  pvcMaxStorage: readText(data, "pvcMaxStorage"),
});

// --- what the quota may contain -------------------------------------------

/** The compute keys whose presence makes the matching pod field mandatory. */
const COMPUTE_KEYS = new Set([
  "requests.cpu",
  "requests.memory",
  "limits.cpu",
  "limits.memory",
]);

/**
 * Whether a scope permits a given quota key.
 *
 * This is validation, not a preference. A quota carrying `scopes: [Terminating]`
 * and a `services` key is rejected outright by the API server, and the message
 * names the scope rather than the key, so it reads as though the scope itself
 * is unsupported. BestEffort is the strict one: a BestEffort pod has no
 * requests or limits by definition, so there is nothing to add up and `pods`
 * is the only resource it accepts.
 *
 * The PriorityClass scopeSelector is deliberately not part of this. It carries
 * no such restriction, which is why it is the only way to scope a quota that
 * also counts objects or storage.
 */
const scopeAllows = (scope: string, key: string): boolean => {
  if (scope === "") return true;
  if (scope === "BestEffort") return key === "pods";
  return COMPUTE_KEYS.has(key) || key === "pods";
};

/** Every key the form asked for, before the scope filter. */
const requestedHard = (spec: QuotaSpec): Array<[string, string]> => {
  const entries: Array<[string, string]> = [];
  const add = (key: string, value: string) => {
    if (value !== "") entries.push([key, value]);
  };

  add("requests.cpu", spec.requestsCpu);
  add("requests.memory", spec.requestsMemory);
  add("limits.cpu", spec.limitsCpu);
  add("limits.memory", spec.limitsMemory);

  // pods, services and persistentvolumeclaims have canonical quota names.
  // Deployments do not, because they are not in the core API group, so they
  // take the generic count/<resource>.<group> form.
  add("pods", spec.pods);
  add("services", spec.services);
  add("services.loadbalancers", spec.loadBalancers);
  add("services.nodeports", spec.nodePorts);
  add("count/deployments.apps", spec.deployments);
  add("persistentvolumeclaims", spec.pvcs);

  add("requests.storage", spec.requestsStorage);
  if (spec.storageClass !== "" && spec.storageClassRequests !== "") {
    add(
      `${spec.storageClass}.storageclass.storage.k8s.io/requests.storage`,
      spec.storageClassRequests,
    );
  }

  return entries;
};

/** The keys that survive the scope restriction, in emission order. */
export const quotaHard = (spec: QuotaSpec): Array<[string, string]> =>
  requestedHard(spec).filter(([key]) => scopeAllows(spec.scope, key));

/** The keys the scope forced us to drop, so the notes can name them. */
const droppedByScope = (spec: QuotaSpec): string[] =>
  requestedHard(spec)
    .filter(([key]) => !scopeAllows(spec.scope, key))
    .map(([key]) => key);

// --- generation ------------------------------------------------------------

export const generateQuota = (spec: QuotaSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const hard = quotaHard(spec);
  const compute = hard.filter(([key]) => COMPUTE_KEYS.has(key));

  p(`# ResourceQuota and LimitRange for namespace ${spec.namespace}.`);
  if (compute.length > 0) {
    // The comment is in the output rather than only on the page, because the
    // YAML gets pasted into a repository and reviewed there, where the page
    // copy is not.
    p("#");
    p(`# Capped here: ${compute.map(([key]) => key).join(", ")}.`);
    p("# A quota on any of those makes the matching field mandatory on every pod");
    p("# created in this namespace from now on. Pods already running are");
    p("# unaffected, so it surfaces at the next deploy, as a rejected pod rather");
    p("# than as anything that mentions the quota.");
    p(
      spec.limitRange
        ? "# Apply both documents: the LimitRange below is what fills those fields in."
        : "# Nothing below fills those fields in, so every container must set them.",
    );
  }

  p("apiVersion: v1");
  p("kind: ResourceQuota");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.quotaName)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");

  if (hard.length === 0) {
    // An absent `hard` is not the same as an empty one to a reader, and a bare
    // `hard:` parses as null. The empty map is explicit and still valid.
    p("  # Nothing is capped, so this quota constrains nothing.");
    p("  hard: {}");
  } else {
    p("  hard:");
    hard.forEach(([key, value]) => p(`    ${key}: ${yamlScalar(value)}`));
  }

  if (spec.priorityClass !== "") {
    // Both a `scopes` list and a `scopeSelector` on one object invites the
    // question of how they combine, so everything goes through the selector
    // when a priority class is involved. `Exists` is how a named scope is
    // written there, and it takes no values.
    p("  scopeSelector:");
    p("    matchExpressions:");
    p("      - scopeName: PriorityClass");
    p("        operator: In");
    p("        values:");
    p(`          - ${yamlScalar(spec.priorityClass)}`);
    if (spec.scope !== "") {
      p(`      - scopeName: ${yamlScalar(spec.scope)}`);
      p("        operator: Exists");
    }
  } else if (spec.scope !== "") {
    p("  scopes:");
    p(`    - ${yamlScalar(spec.scope)}`);
  }

  if (spec.limitRange) {
    p("---");
    p("# default supplies the LIMIT for a container that sets none.");
    p("# defaultRequest supplies the REQUEST. They are different fields, and a");
    p("# default with no defaultRequest sets the request equal to the limit.");
    p("# min and max are unrelated: they reject a pod, they do not fill blanks.");
    p("apiVersion: v1");
    p("kind: LimitRange");
    p("metadata:");
    p(`  name: ${yamlScalar(spec.limitRangeName)}`);
    p(`  namespace: ${yamlScalar(spec.namespace)}`);
    p("spec:");
    p("  limits:");
    p("    - type: Container");

    const block = (label: string, cpu: string, memory: string) => {
      const pairs: Array<[string, string]> = [];
      if (cpu !== "") pairs.push(["cpu", cpu]);
      if (memory !== "") pairs.push(["memory", memory]);
      if (pairs.length === 0) return;
      p(`      ${label}:`);
      pairs.forEach(([key, value]) => p(`        ${key}: ${yamlScalar(value)}`));
    };

    block("default", spec.defaultCpuLimit, spec.defaultMemLimit);
    block("defaultRequest", spec.defaultCpuRequest, spec.defaultMemRequest);
    block("max", spec.maxCpu, spec.maxMemory);
    block("min", spec.minCpu, spec.minMemory);

    if (spec.pvcMinStorage !== "" || spec.pvcMaxStorage !== "") {
      p("    - type: PersistentVolumeClaim");
      if (spec.pvcMaxStorage !== "") {
        p("      max:");
        p(`        storage: ${yamlScalar(spec.pvcMaxStorage)}`);
      }
      if (spec.pvcMinStorage !== "") {
        p("      min:");
        p(`        storage: ${yamlScalar(spec.pvcMinStorage)}`);
      }
    }
  }

  return `${out.join("\n")}\n`;
};

// --- notes -----------------------------------------------------------------

/** A CPU value written as a plain integer that is almost certainly meant to be milli. */
const looksLikeMilliMistake = (value: string): boolean =>
  /^[0-9]+$/.test(value) && Number(value) >= 32;

/** Memory written in decimal SI (M, G, T) rather than binary (Mi, Gi, Ti). */
const decimalMemory = (value: string): boolean => /^[0-9.]+[MGT]$/.test(value);

export const quotaNotes = (spec: QuotaSpec): string[] => {
  const notes: string[] = [];
  const hard = quotaHard(spec);
  const keys = new Set(hard.map(([key]) => key));
  const compute = hard.filter(([key]) => COMPUTE_KEYS.has(key)).map(([key]) => key);

  if (hard.length === 0) {
    notes.push(
      `The quota has no entries, so it applies cleanly and caps nothing. An empty hard map is a valid ResourceQuota and kubectl describe quota ${spec.quotaName} shows an object with no rows, which is easy to mistake for a working quota with no usage yet.`,
    );
  }

  // 1. The headline. Everything else on this page is downstream of it.
  if (compute.length > 0) {
    notes.push(
      `This quota sets ${compute.join(", ")}, so every pod created in ${spec.namespace} from now on must declare the matching request or limit on every container. The rejection reads: pods "api-7d9f" is forbidden: failed quota: ${spec.quotaName}: must specify ${compute[compute.length - 1]}. Pods already running keep running and are never evicted for this, which is why the quota is applied on a Tuesday and the first failure arrives on a Thursday, in somebody else's pipeline.`,
    );
  }

  if (compute.length > 0 && !spec.limitRange) {
    notes.push(
      "The LimitRange is switched off, which leaves nothing to fill in the missing values. That includes init containers and any sidecar injected by a service mesh or a logging agent, each of which is a container the author of the Deployment never wrote and probably did not give resources to. One of those is enough to have the whole pod rejected.",
    );
  }

  if (spec.limitRange) {
    const constrains = [
      spec.defaultCpuLimit,
      spec.defaultCpuRequest,
      spec.defaultMemLimit,
      spec.defaultMemRequest,
      spec.maxCpu,
      spec.maxMemory,
      spec.minCpu,
      spec.minMemory,
      spec.pvcMinStorage,
      spec.pvcMaxStorage,
    ].some((value) => value !== "");

    if (!constrains) {
      notes.push(
        "The LimitRange item carries a type and nothing else. That is a valid object the API server accepts without comment, and it defaults nothing and rejects nothing, so it will not stop the quota rejecting pods that set no resources. It needs at least a default and a defaultRequest to be worth applying.",
      );
    }

    const missingRequest: string[] = [];
    if (spec.defaultMemLimit !== "" && spec.defaultMemRequest === "") missingRequest.push("memory");
    if (spec.defaultCpuLimit !== "" && spec.defaultCpuRequest === "") missingRequest.push("cpu");

    if (missingRequest.length > 0) {
      notes.push(
        `${missingRequest.join(" and ")} ${missingRequest.length === 1 ? "has" : "have"} a default but no defaultRequest. When only a limit is supplied, the request is set equal to it, so every container silently reserves the full limit on its node and counts the full limit against requests.${missingRequest[0]}. The namespace fills up at the limit value rather than at the value anyone sized it for, and the containers land in Guaranteed QoS as a side effect.`,
      );
    }

    if (spec.maxCpu !== "" && spec.defaultCpuLimit === "") {
      notes.push(
        "max cpu is set with no default cpu. A max with no matching default becomes the default limit, so every container that sets nothing is given the maximum the namespace allows, which is the opposite of the intent. The same applies to min, which becomes the defaultRequest.",
      );
    }
    if (spec.maxMemory !== "" && spec.defaultMemLimit === "") {
      notes.push(
        "max memory is set with no default memory. The max is then used as the default limit, so a container that declares nothing is handed the largest allocation the namespace permits.",
      );
    }

    if (
      spec.minCpu !== "" ||
      spec.maxCpu !== "" ||
      spec.minMemory !== "" ||
      spec.maxMemory !== ""
    ) {
      notes.push(
        'min and max reject, default and defaultRequest fill in blanks. They sit in the same LimitRange item and behave nothing alike: a container asking for more than max is refused with "maximum cpu usage per Container is 2", while a container asking for nothing is quietly amended. Neither min nor max touches a pod that is already running, and neither is retroactive when the LimitRange changes.',
      );
    }

    notes.push(
      "A LimitRange is applied at pod creation, by an admission plugin, and it writes into the pod object. Editing it later changes nothing about the pods already scheduled, so the values in a running pod are whatever the LimitRange said on the day it was created. kubectl get pod -o yaml is the only honest record of what a pod actually asked for.",
    );
  }

  // Unit mistakes that are accepted everywhere and only surface under load.
  for (const [key, value] of hard) {
    if ((key === "requests.cpu" || key === "limits.cpu") && looksLikeMilliMistake(value)) {
      notes.push(
        `${key} is ${value}, which is ${value} whole cores. CPU has no implied milli: 500 means five hundred cores and 500m means half of one. A quota that is a thousand times too large is accepted without comment and simply never binds.`,
      );
    }
    if (
      (key === "requests.memory" || key === "limits.memory" || key === "requests.storage") &&
      decimalMemory(value)
    ) {
      notes.push(
        `${key} is ${value}, using the decimal suffix. M is 1000^2 and Mi is 1024^2, G is 1000^3 and Gi is 1024^3, so this is about 7 percent smaller than the Gi value it resembles. Both are valid, which is why the mistake survives review.`,
      );
    }
  }

  if (spec.scope !== "") {
    const dropped = droppedByScope(spec);
    notes.push(
      spec.scope === "BestEffort"
        ? `The BestEffort scope accepts one resource, pods, because a BestEffort pod is by definition one with no requests and no limits, so there is nothing else to add up.${dropped.length > 0 ? ` ${dropped.join(", ")} ${dropped.length === 1 ? "was" : "were"} left out of the output for that reason: including ${dropped.length === 1 ? "it" : "them"} makes the API server reject the whole object.` : ""}`
        : `The ${spec.scope} scope restricts the quota to cpu, memory, requests.cpu, requests.memory, limits.cpu, limits.memory and pods.${dropped.length > 0 ? ` ${dropped.join(", ")} ${dropped.length === 1 ? "is" : "are"} outside that set and ${dropped.length === 1 ? "was" : "were"} left out, because one unsupported key fails validation for the entire ResourceQuota rather than for that line.` : ""} Object counts and storage need either a separate unscoped quota or a PriorityClass scopeSelector, which carries no such restriction.`,
    );
  }

  if (spec.priorityClass !== "") {
    notes.push(
      `The scopeSelector counts only pods whose priorityClassName is ${spec.priorityClass}. Every other pod in ${spec.namespace} is invisible to this quota, so it caps one class of workload rather than the namespace. Two quotas with different PriorityClass selectors is the usual way to keep a batch workload from consuming the budget a latency-sensitive one depends on.`,
    );
  }

  if (keys.has("services.loadbalancers") || keys.has("services.nodeports")) {
    notes.push(
      "services.loadbalancers and services.nodeports are separate keys from services because each one spends something outside the cluster. A LoadBalancer Service creates a billed cloud load balancer, and a NodePort takes one of the 2,768 ports between 30000 and 32767 that the whole cluster shares. A cap on services alone stops neither.",
    );
  }

  if (keys.has("count/deployments.apps")) {
    notes.push(
      "pods, services, persistentvolumeclaims, secrets and configmaps have canonical quota names. Everything else uses count/<resource>.<group>, which is why deployments are written count/deployments.apps. Written as count/deployments it resolves to the core group, where no such resource exists, so it counts nothing and reports nothing.",
    );
  }

  if (keys.has("requests.storage") || keys.has("persistentvolumeclaims")) {
    notes.push(
      "requests.storage caps the total size claimed and persistentvolumeclaims caps how many claims exist. Both are worth setting: one 500Gi claim and five hundred 1Gi claims consume the same storage quota and are very different problems. Per class keys of the form gp3.storageclass.storage.k8s.io/requests.storage are how a namespace gets plenty of the cheap class and little of the fast one.",
    );
  }

  if (
    keys.has("limits.cpu") &&
    !keys.has("requests.cpu") &&
    !keys.has("requests.memory") &&
    !keys.has("limits.memory")
  ) {
    notes.push(
      "Only limits are capped here. The scheduler places pods on requests and never on limits, so a limits-only quota does not control how full the nodes get. It also does not save anything, because the request will have been defaulted to the limit unless a defaultRequest says otherwise.",
    );
  }

  notes.push(
    `A ResourceQuota governs ${spec.namespace} and nothing else. There is no cluster-wide quota, no parent quota, and no way to say that a team's five namespaces share 40 cores between them: five namespaces with 40 cores each is 200 cores. Sharing across namespaces belongs in whatever creates the namespaces, or in Hierarchical Namespace Controller, which has a HierarchicalResourceQuota for exactly this.`,
  );

  notes.push(
    "Quota is enforced at admission and the check is not a transaction. Two creates arriving at the same moment can both see room and both be admitted, so used can end up above hard. The quota controller recalculates from the objects that exist and the next create is refused, so a brief overshoot is normal rather than a sign the quota is broken.",
  );

  notes.push(
    `kubectl describe quota ${spec.quotaName} -n ${spec.namespace} prints a row per resource with used against hard, which is the only view that answers "which one ran out". kubectl get quota packs everything that is not a limits.* key into one REQUEST column as a single long string, so it tells you the quota exists rather than what it is doing.`,
  );

  notes.push(
    `Applying this to a namespace already over the limit deletes nothing. Existing objects stay, used simply reads higher than hard, and every create is refused until something is removed or the limit is raised. Check with kubectl describe quota before applying, not after.`,
  );

  return notes;
};
