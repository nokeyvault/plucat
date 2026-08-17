# Kubernetes Go Template Tester

> Go truthiness is not JavaScript's. Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-go-template-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Assuming Helm template functions are Go template built-ins

**Why it goes wrong.** Helm adds roughly sixty Sprig functions plus its own. A template using them works in Helm and fails in kubectl -o go-template, which has only the built-ins.

**Instead.** Know which engine will run it. This page covers the Sprig subset Helm ships.

### Using a dot inside a range without rebinding

**Why it goes wrong.** Inside range, the dot is the current element, so .Values is no longer reachable.

**Instead.** Capture it first with $ or assign a variable before the range.

### Forgetting whitespace control

**Why it goes wrong.** A template that renders correct values can still produce invalid YAML through stray blank lines and indentation.

**Instead.** Use the dash forms, {{- and -}}, and check the rendered output rather than the template.

## Others in Kubernetes

- [Kubernetes Helm Values Diff](https://www.cloudopstoolkit.com/helm-values-diff.md): Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.
- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.
- [Kubernetes Helm Chart Generator](https://www.cloudopstoolkit.com/helm-chart-generator.md): Scaffold a Kubernetes Helm chart with templates that indent correctly, and the difference between version and appVersion explained.
- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes Taint & Toleration Tester](https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester.md): Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
