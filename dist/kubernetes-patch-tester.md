# Kubernetes Patch Tester

> Which --type, and what it deletes. Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-patch-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using a strategic merge patch on a custom resource

**Why it goes wrong.** Strategic merge relies on Go struct tags that only exist for built-in types. On a CRD it silently falls back to a JSON merge patch, which replaces lists instead of merging them.

**Instead.** Use a JSON patch on custom resources, where the semantics are explicit.

### Expecting a merge patch to add to a list

**Why it goes wrong.** A JSON merge patch REPLACES an array wholesale. Patching one container in a list of three deletes the other two.

**Instead.** Use a strategic merge patch with the right merge key, or a JSON patch with an index.

### Setting a field to null to leave it alone

**Why it goes wrong.** In a merge patch, null means delete the key.

**Instead.** Omit the field to leave it unchanged.

## Others in Kubernetes

- [Kubernetes kubectl JSONPath Tester](https://www.cloudopstoolkit.com/kubectl-jsonpath-tester.md): Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print.
- [Kubernetes Helm Values Diff](https://www.cloudopstoolkit.com/helm-values-diff.md): Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.
- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes Taint & Toleration Tester](https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester.md): Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.
- [Kubernetes Node Affinity Tester](https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester.md): Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
