# Kubernetes Helm Values Diff

> A missing key is a third value. Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.

- Canonical page: https://www.cloudopstoolkit.com/helm-values-diff/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### What an upgrade changes

The values that differ between two files, including ones removed entirely

```
replicas: 3
image:
  tag: "2.0"
```

Produces: `HVD001`

### A nested override

A deep key changed, shown by path rather than as a line diff

```
replicas: 1
image:
  tag: "1.0"
resources:
  limits:
    memory: 512Mi
```

Produces: `undefined`

## Common mistakes

### Reading a values diff as a manifest diff

**Why it goes wrong.** Values feed templates. A changed value may produce no manifest change, or change ten resources.

**Instead.** Diff the rendered output when it matters.

### Assuming an absent key means default

**Why it goes wrong.** A key removed from values falls back to the chart default, which may differ from the previous explicit value.

**Instead.** Compare against the chart's values.yaml, not only against the previous file.

### Editing values without checking types

**Why it goes wrong.** A tag written as 1.0 unquoted becomes a number and renders as 1.

**Instead.** Quote version-like values.

## Others in Kubernetes

- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.
- [Kubernetes Helm Chart Generator](https://www.cloudopstoolkit.com/helm-chart-generator.md): Scaffold a Kubernetes Helm chart with templates that indent correctly, and the difference between version and appVersion explained.
- [Kubernetes Go Template Tester](https://www.cloudopstoolkit.com/kubernetes-go-template-tester.md): Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.
- [Kubernetes Manifest Diff](https://www.cloudopstoolkit.com/kubernetes-manifest-diff.md): Compare two sets of Kubernetes manifests by meaning, not by text. Key order and fields the cluster wrote itself are ignored.
- [Kubernetes Patch Tester](https://www.cloudopstoolkit.com/kubernetes-patch-tester.md): Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
