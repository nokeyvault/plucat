import { testLabelSelector, testTaintTolerations } from "./k8s-scheduling";

let failures = 0;
const check = (name: string, ok: boolean, extra?: string) => {
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${extra ? `\n      ${extra}` : ""}`);
  } else {
    console.log(`ok    ${name}`);
  }
};

// --- label selector ---------------------------------------------------------

const clean = testLabelSelector(`
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: prod
spec:
  selector:
    matchLabels:
      app: api
    matchExpressions:
      - key: tier
        operator: In
        values: [web]
  template:
    metadata:
      labels:
        app: api
        tier: web
`);
check("clean deployment: verdict ok", clean.verdict.ok, JSON.stringify(clean.verdict));
check(
  "clean deployment: no findings above info",
  clean.findings.every((f) => f.severity === "info"),
  clean.findings.map((f) => `${f.severity} ${f.id}`).join(", "),
);

const existsWithValues = testLabelSelector(`
kind: PodDisruptionBudget
apiVersion: policy/v1
metadata: { name: pdb, namespace: prod }
spec:
  selector:
    matchExpressions:
      - key: tier
        operator: Exists
        values: [web]
`);
check(
  "Exists with values is rejected",
  existsWithValues.findings.some((f) => f.id === "SEL_INVALID"),
  existsWithValues.findings.map((f) => f.id).join(", "),
);

const inEmpty = testLabelSelector(`
kind: PodDisruptionBudget
apiVersion: policy/v1
metadata: { name: pdb, namespace: prod }
spec:
  selector:
    matchExpressions:
      - key: tier
        operator: In
        values: []
`);
check(
  "In with empty values is rejected",
  inEmpty.findings.some((f) => f.id === "SEL_INVALID"),
  inEmpty.findings.map((f) => f.id).join(", "),
);

const emptyVsNull = testLabelSelector(`
kind: PodDisruptionBudget
apiVersion: policy/v1
metadata: { name: all, namespace: prod }
spec:
  selector: {}
---
kind: PodDisruptionBudget
apiVersion: policy/v1
metadata: { name: none, namespace: prod }
spec:
  selector:
---
apiVersion: v1
kind: Pod
metadata: { name: p1, namespace: prod, labels: { app: api } }
`);
check(
  "empty selector matches everything",
  emptyVsNull.findings.some((f) => f.id === "SEL_EMPTY_MATCHES_ALL"),
  emptyVsNull.findings.map((f) => f.id).join(", "),
);
check(
  "null selector matches nothing",
  emptyVsNull.findings.some((f) => f.id === "SEL_NULL_MATCHES_NOTHING"),
  emptyVsNull.findings.map((f) => f.id).join(", "),
);

const emptyWorkload = testLabelSelector(`
apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  selector: {}
  template:
    metadata:
      labels: { app: api }
`);
check(
  "empty selector on a Deployment is rejected outright",
  emptyWorkload.findings.some((f) => f.id === "SEL_EMPTY_REJECTED"),
  emptyWorkload.findings.map((f) => f.id).join(", "),
);

const serviceShape = testLabelSelector(`
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector:
    matchLabels:
      app: api
`);
check(
  "matchLabels inside a Service selector is named",
  serviceShape.findings.some((f) => f.id === "SEL_WRONG_SELECTOR_SHAPE"),
  serviceShape.findings.map((f) => f.id).join(", "),
);

const nearMiss = testLabelSelector(`
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector:
    app: api
    tier: web
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod, labels: { app: api, tier: backend } }
`);
check(
  "near miss names the failing key",
  nearMiss.findings.some(
    (f) => f.id === "SEL_NEAR_MISS" && f.title.includes("tier") && f.title.includes("backend"),
  ),
  nearMiss.findings.map((f) => f.title).join(" | "),
);

const templateMismatch = testLabelSelector(`
apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  selector:
    matchLabels: { app: api }
  template:
    metadata:
      labels: { app: web }
`);
check(
  "selector that does not match its own template",
  templateMismatch.findings.some((f) => f.id === "SEL_TEMPLATE_MISMATCH"),
  templateMismatch.findings.map((f) => f.id).join(", "),
);

const notInAbsent = testLabelSelector(`
matchExpressions:
  - key: tier
    operator: NotIn
    values: [web]
---
labels:
  app: api
`);
check(
  "NotIn matches an object with no such key",
  notInAbsent.findings.some((f) => f.id === "SEL_MATCHED_BY_ABSENT_KEY"),
  notInAbsent.findings.map((f) => f.id).join(", "),
);

const crossNs = testLabelSelector(`
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: staging, labels: { app: api } }
`);
check(
  "cross namespace only",
  crossNs.findings.some((f) => f.id === "SEL_CROSS_NAMESPACE_ONLY"),
  crossNs.findings.map((f) => f.id).join(", "),
);

const badYaml = testLabelSelector("kind: Service\n  bad: [1,\n");
check("bad yaml reports a line", badYaml.verdict.line !== undefined, JSON.stringify(badYaml.verdict));

// --- taints and tolerations -------------------------------------------------

const gpu = `
apiVersion: v1
kind: Node
metadata:
  name: gpu-1
  labels:
    accelerator: nvidia
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoSchedule
---
apiVersion: v1
kind: Node
metadata:
  name: worker-1
  labels:
    accelerator: none
`;

const noToleration = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: trainer, namespace: prod }
spec:
  nodeSelector:
    accelerator: nvidia
  containers: []
`);
check(
  "pod pinned to a tainted node with no toleration is unschedulable",
  noToleration.findings.some((f) => f.id === "POD_UNSCHEDULABLE"),
  noToleration.findings.map((f) => f.id).join(", "),
);
check(
  "the fix carries exact toleration YAML",
  noToleration.findings.some(
    (f) => f.id === "POD_UNSCHEDULABLE" && f.fix.includes(`key: "dedicated"`) && f.fix.includes(`value: "gpu"`),
  ),
  noToleration.findings.find((f) => f.id === "POD_UNSCHEDULABLE")?.fix,
);

const attraction = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: trainer, namespace: prod }
spec:
  tolerations:
    - key: dedicated
      operator: Equal
      value: gpu
      effect: NoSchedule
  containers: []
`);
check(
  "toleration without placement is reported",
  attraction.findings.some((f) => f.id === "TOLERATION_IS_NOT_ATTRACTION"),
  attraction.findings.map((f) => f.id).join(", "),
);

const existsWithValue = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - key: dedicated
      operator: Exists
      value: gpu
      effect: NoSchedule
  containers: []
`);
check(
  "Exists with a value is rejected",
  existsWithValue.findings.some((f) => f.id === "TOLERATION_INVALID" && f.detail.includes("must be empty")),
  existsWithValue.findings.map((f) => f.id).join(", "),
);

const secondsWrongEffect = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - key: dedicated
      operator: Exists
      effect: NoSchedule
      tolerationSeconds: 30
  containers: []
`);
check(
  "tolerationSeconds outside NoExecute is rejected",
  secondsWrongEffect.findings.some((f) => f.id === "TOLERATION_INVALID" && f.detail.includes("tolerationSeconds")),
  secondsWrongEffect.findings.map((f) => f.detail).join(" | "),
);

const emptyKeyEqual = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - value: gpu
      effect: NoSchedule
  containers: []
`);
check(
  "empty key with the default Equal operator is rejected",
  emptyKeyEqual.findings.some((f) => f.id === "TOLERATION_INVALID" && f.detail.includes("empty key")),
  emptyKeyEqual.findings.map((f) => f.detail).join(" | "),
);

const blanket = testTaintTolerations(`${gpu}
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - operator: Exists
  containers: []
`);
check(
  "blanket toleration is flagged",
  blanket.findings.some((f) => f.id === "TOLERATION_BLANKET"),
  blanket.findings.map((f) => f.id).join(", "),
);
check(
  "blanket toleration schedules everywhere",
  !blanket.findings.some((f) => f.id === "POD_UNSCHEDULABLE"),
  blanket.findings.map((f) => f.id).join(", "),
);

const emptyEffect = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoExecute
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - key: dedicated
      operator: Equal
      value: gpu
  containers: []
`);
check(
  "an empty effect tolerates every effect for the key",
  !emptyEffect.findings.some((f) => f.id === "POD_UNSCHEDULABLE"),
  emptyEffect.findings.map((f) => f.id).join(", "),
);

const daemon = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
spec:
  taints:
    - key: node.kubernetes.io/disk-pressure
      effect: NoSchedule
---
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: agent, namespace: kube-system }
spec:
  selector:
    matchLabels: { app: agent }
  template:
    metadata:
      labels: { app: agent }
    spec:
      containers: []
`);
check(
  "DaemonSet pods are not falsely reported as blocked by disk-pressure",
  !daemon.findings.some((f) => f.id === "POD_UNSCHEDULABLE"),
  daemon.findings.map((f) => f.id).join(", "),
);

const noExecuteEvicts = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
spec:
  taints:
    - key: maintenance
      value: "true"
      effect: NoExecute
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  nodeName: n1
  containers: []
`);
check(
  "NoExecute evicts a pod already on the node",
  noExecuteEvicts.findings.some((f) => f.id === "POD_EVICTED_NOW"),
  noExecuteEvicts.findings.map((f) => f.id).join(", "),
);

const noScheduleStays = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
spec:
  taints:
    - key: maintenance
      value: "true"
      effect: NoSchedule
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  nodeName: n1
  containers: []
`);
check(
  "NoSchedule leaves a running pod alone",
  noScheduleStays.findings.some((f) => f.id === "POD_STAYS_DESPITE_TAINT"),
  noScheduleStays.findings.map((f) => f.id).join(", "),
);

const cordon = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
spec:
  unschedulable: true
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  containers: []
`);
check(
  "a cordoned node is treated as tainted",
  cordon.findings.some((f) => f.id === "NODE_CORDONED") &&
    cordon.findings.some((f) => f.id === "POD_UNSCHEDULABLE"),
  cordon.findings.map((f) => f.id).join(", "),
);

const affinityGate = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata:
  name: n1
  labels: { zone: a }
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoSchedule
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - key: dedicated
      operator: Exists
      effect: NoSchedule
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [b]
  containers: []
`);
check(
  "tolerating the taint does not get past nodeAffinity",
  affinityGate.findings.some(
    (f) => f.id === "POD_UNSCHEDULABLE" && f.detail.includes("two separate gates"),
  ),
  affinityGate.findings.find((f) => f.id === "POD_UNSCHEDULABLE")?.detail,
);

const controlPlane = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: cp1 }
spec:
  taints:
    - key: node-role.kubernetes.io/control-plane
      effect: NoSchedule
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  tolerations:
    - key: node-role.kubernetes.io/control-plane
      operator: Exists
      effect: NoSchedule
  containers: []
`);
check(
  "control plane toleration is called out, both spellings",
  controlPlane.findings.some((f) => f.id === "TOLERATION_CONTROL_PLANE") &&
    controlPlane.findings.some((f) => f.id === "TOLERATION_CONTROL_PLANE_ONE_SPELLING"),
  controlPlane.findings.map((f) => f.id).join(", "),
);

const defaults = testTaintTolerations(`
apiVersion: v1
kind: Node
metadata: { name: n1 }
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod }
spec:
  containers: []
`);
check(
  "the 300 second default is explained",
  defaults.findings.some((f) => f.id === "TOLERATION_DEFAULT_NOT_READY"),
  defaults.findings.map((f) => f.id).join(", "),
);
check("a plain pod on a plain node is ok", defaults.verdict.ok, JSON.stringify(defaults.verdict));

// --- empty and garbage inputs ----------------------------------------------

check("empty selector input fails cleanly", testLabelSelector("").verdict.ok === false);
check("empty taint input fails cleanly", testTaintTolerations("").verdict.ok === false);
check("comment only", testTaintTolerations("# nothing here\n").verdict.ok === false);

// No em dashes or en dashes anywhere in the produced strings.
const allText = [
  clean, existsWithValues, inEmpty, emptyVsNull, emptyWorkload, serviceShape, nearMiss,
  templateMismatch, notInAbsent, crossNs, noToleration, attraction, existsWithValue,
  secondsWrongEffect, emptyKeyEqual, blanket, emptyEffect, daemon, noExecuteEvicts,
  noScheduleStays, cordon, affinityGate, controlPlane, defaults,
]
  .map((r) => JSON.stringify(r))
  .join(" ");
check("no em or en dashes in any output", !/[–—]/.test(allText));

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} failing`}`);

console.log("\n--- sample placement report ---\n" + (attraction.formatted ?? ""));
console.log("\n--- sample match report ---\n" + (nearMiss.formatted ?? ""));
