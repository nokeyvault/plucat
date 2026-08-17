# Kubernetes Label Selector Tester

> Which key failed, not just that one did. Test a label selector against a set of objects and see exactly which key failed and why.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-label-selector-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Selector against template labels

A selector that matches nothing, which is a Deployment that creates pods it does not own

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: web
```

Produces: `SEL_TEMPLATE_MISMATCH`

### matchExpressions

In, NotIn and Exists evaluated against real labels

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  selector:
    matchLabels:
      app: api
    matchExpressions:
      - key: tier
        operator: In
        values: [backend]
  template:
    metadata:
      labels:
        app: api
        tier: backend
```

Produces: `undefined`

## Common mistakes

### Changing a Deployment's selector

**Why it goes wrong.** spec.selector is immutable. Changing it requires deleting and recreating the Deployment, which is downtime.

**Instead.** Choose it once. Put changeable metadata in non-selector labels.

### Letting selector and template labels drift

**Why it goes wrong.** A selector matching nothing creates pods the Deployment does not own, so it creates more forever.

**Instead.** They must agree. The selector must be a subset of the template labels.

### Assuming a Service selector works like a Deployment's

**Why it goes wrong.** A Service selector is equality-only and has no matchExpressions.

**Instead.** Keep Service selectors simple.

## Others in Kubernetes

- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Label & Annotation Validator](https://www.cloudopstoolkit.com/kubernetes-label-validator.md): Validate label keys, label values and annotations against their real limits.
- [Kubernetes Taint & Toleration Tester](https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester.md): Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.
- [Kubernetes Patch Tester](https://www.cloudopstoolkit.com/kubernetes-patch-tester.md): Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.
- [Kubernetes kubectl JSONPath Tester](https://www.cloudopstoolkit.com/kubectl-jsonpath-tester.md): Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
