# Kubernetes Helm Chart Validator

> version is SemVer, appVersion is not. Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.

- Canonical page: https://www.cloudopstoolkit.com/helm-chart-validator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A minimal Chart.yaml

The fields Helm requires, and the ones it silently accepts as missing

```
apiVersion: v1
name: web
version: 1.0.0
```

Produces: `HC030`

### An apiVersion v2 chart

Dependencies moved into Chart.yaml in v2, which changes what requirements.yaml means

```
apiVersion: v2
name: web
version: 1.0.0
type: application
dependencies:
  - name: redis
    version: 17.x.x
    repository: https://charts.bitnami.com/bitnami
```

Produces: `undefined`

## Common mistakes

### Mixing apiVersion v1 and v2 conventions

**Why it goes wrong.** Dependencies live in requirements.yaml for v1 and in Chart.yaml for v2. A v2 chart with requirements.yaml silently ignores it.

**Instead.** Set apiVersion: v2 and put dependencies in Chart.yaml.

### Using a version that is not semver

**Why it goes wrong.** Helm requires semver for version. A value like 1.0 is rejected on package.

**Instead.** Use three components.

### Confusing version and appVersion

**Why it goes wrong.** version is the chart's, appVersion is the application's. Bumping only appVersion means the chart never changes for Helm.

**Instead.** Bump version on every chart change.

## Others in Kubernetes

- [Kubernetes Helm Values Diff](https://www.cloudopstoolkit.com/helm-values-diff.md): Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.
- [Kubernetes Helm Chart Generator](https://www.cloudopstoolkit.com/helm-chart-generator.md): Scaffold a Kubernetes Helm chart with templates that indent correctly, and the difference between version and appVersion explained.
- [Kubernetes Go Template Tester](https://www.cloudopstoolkit.com/kubernetes-go-template-tester.md): Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Resource Name Validator](https://www.cloudopstoolkit.com/kubernetes-name-validator.md): Check Kubernetes object names against the rule that actually applies to them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
