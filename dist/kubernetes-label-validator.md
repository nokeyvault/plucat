# Kubernetes Label & Annotation Validator

> Why your image tag is not a legal label. Validate label keys, label values and annotations against their real limits.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-label-validator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Value over 63 characters

The limit that rejects an apply with an error naming the label, not the length

```
app.kubernetes.io/name: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

Produces: `K8S_LABEL_VALUE_TOO_LONG`

### An invalid key prefix

The prefix before the slash must be a DNS subdomain, so capitals are rejected

```
My-App/tier: frontend
```

Produces: `K8S_LABEL_KEY_PREFIX_INVALID`

## Common mistakes

### Using a label value longer than 63 characters

**Why it goes wrong.** The limit applies to the value, and a common source is a Git branch name or a full image reference pasted into a label.

**Instead.** Truncate deliberately, or move the long value to an annotation, which allows far more.

### Putting a URL or an image reference in a label

**Why it goes wrong.** Label values cannot contain slashes or colons. Annotations can, and are the intended home for anything not used as a selector.

**Instead.** Labels are for selecting. Annotations are for everything else.

### Changing a label that a Deployment selects on

**Why it goes wrong.** spec.selector on a Deployment is immutable after creation. Changing it requires deleting and recreating the Deployment.

**Instead.** Choose selector labels once, and keep changeable metadata in non-selector labels.

## Others in Kubernetes

- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Resource Name Validator](https://www.cloudopstoolkit.com/kubernetes-name-validator.md): Check Kubernetes object names against the rule that actually applies to them.
- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
