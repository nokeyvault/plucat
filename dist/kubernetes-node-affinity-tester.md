# Kubernetes Node Affinity Tester

> Required excludes, preferred only scores. Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A pod that cannot schedule

Required affinity naming a zone no node has, which is Pending with no obvious cause

```
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions:
            - key: zone
              operator: In
              values: [eu-west-1c]
```

Produces: `NA001`

### Preferred affinity

A preference that does not block scheduling, only influences it

```
affinity:
  nodeAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        preference:
          matchExpressions:
            - key: type
              operator: In
              values: [on-demand]
```

Produces: `undefined`

## Common mistakes

### Using required affinity for a preference

**Why it goes wrong.** requiredDuringScheduling means the pod stays Pending forever if nothing matches. There is no fallback.

**Instead.** Use preferred unless the pod genuinely cannot run elsewhere.

### Expecting affinity to re-evaluate

**Why it goes wrong.** IgnoredDuringExecution means a running pod stays put even when the node stops matching.

**Instead.** Nothing re-evaluates. Evict deliberately if placement must change.

### Confusing nodeSelector with nodeAffinity

**Why it goes wrong.** nodeSelector is exact-match only and cannot express In, NotIn or Exists.

**Instead.** Use nodeAffinity for anything beyond equality.

## Others in Kubernetes

- [Kubernetes Taint & Toleration Tester](https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester.md): Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.
- [Kubernetes Node Capacity Planner](https://www.cloudopstoolkit.com/kubernetes-node-capacity-calculator.md): Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.
- [Kubernetes Max Pods per Node Calculator](https://www.cloudopstoolkit.com/kubernetes-max-pods-calculator.md): Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.
- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes Patch Tester](https://www.cloudopstoolkit.com/kubernetes-patch-tester.md): Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
