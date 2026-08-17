# Kubernetes Helm Chart Generator

> Chart.yaml, values, and working templates. Scaffold a Kubernetes Helm chart with templates that indent correctly, and the difference between version and appVersion explained.

- Canonical page: https://www.cloudopstoolkit.com/helm-chart-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Putting environment values in values.yaml

**Why it goes wrong.** That file is the chart's defaults and ships with it. Environment specifics belong in a separate file passed with -f.

**Instead.** Keep values.yaml generic and override per environment.

### Templating without quoting values

**Why it goes wrong.** A version like 1.10 renders as 1.1 and a string of digits becomes a number, which then fails validation in the manifest.

**Instead.** Use the quote function on anything that must stay a string.

### Forgetting the chart version is separate from appVersion

**Why it goes wrong.** Helm tracks changes by chart version. Bumping only appVersion means helm upgrade sees no change to the chart.

**Instead.** Bump version on every chart change.

## Others in Kubernetes

- [Kubernetes Helm Values Diff](https://www.cloudopstoolkit.com/helm-values-diff.md): Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.
- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.
- [Kubernetes Go Template Tester](https://www.cloudopstoolkit.com/kubernetes-go-template-tester.md): Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
