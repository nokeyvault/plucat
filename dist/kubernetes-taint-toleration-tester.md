# Kubernetes Taint & Toleration Tester

> Tolerations permit, they do not attract. Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A pod with no toleration

A tainted node and a pod that cannot land on it, which presents as Pending

```
apiVersion: v1
kind: Node
metadata:
  name: gpu-1
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoSchedule
---
apiVersion: v1
kind: Pod
metadata:
  name: app
spec:
  containers:
    - name: app
      image: app:1
```

Produces: `POD_UNSCHEDULABLE`

### A matching toleration

The same pair with a toleration that matches key, value and effect

```
apiVersion: v1
kind: Node
metadata:
  name: gpu-1
spec:
  taints:
    - key: dedicated
      value: gpu
      effect: NoSchedule
---
apiVersion: v1
kind: Pod
metadata:
  name: app
spec:
  tolerations:
    - key: dedicated
      operator: Equal
      value: gpu
      effect: NoSchedule
```

Produces: `undefined`

## Common mistakes

### Expecting a toleration to attract a pod

**Why it goes wrong.** A toleration only permits a pod on a tainted node. It does not prefer that node.

**Instead.** Pair it with nodeAffinity or a nodeSelector to actually place the pod.

### Mismatching the effect

**Why it goes wrong.** A toleration for NoSchedule does not cover NoExecute. An existing pod is evicted by the second.

**Instead.** Match the effect, or leave it empty to tolerate all.

### Using Exists with no key

**Why it goes wrong.** key empty with operator Exists tolerates EVERY taint, including the unreachable ones that exist to evict.

**Instead.** Name the key unless you truly mean all.

## Others in Kubernetes

- [Kubernetes Node Affinity Tester](https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester.md): Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.
- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes Patch Tester](https://www.cloudopstoolkit.com/kubernetes-patch-tester.md): Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.
- [Kubernetes kubectl JSONPath Tester](https://www.cloudopstoolkit.com/kubectl-jsonpath-tester.md): Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print.
- [Kubernetes Go Template Tester](https://www.cloudopstoolkit.com/kubernetes-go-template-tester.md): Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
