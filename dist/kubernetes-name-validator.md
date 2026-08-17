# Kubernetes Resource Name Validator

> RFC 1123 subdomain, label, or 1035. Check Kubernetes object names against the rule that actually applies to them.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-name-validator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A capital letter

Resource names are DNS labels, so My-Service is rejected at apply time

```
My-Service
```

Produces: `K8S_NAME_UPPERCASE`

### Over 63 characters

The segment limit, which bites when a generated name adds a suffix

```
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

Produces: `K8S_NAME_SEGMENT_OVER_63`

## Common mistakes

### Using a capital letter or an underscore

**Why it goes wrong.** Most resource names are DNS labels: lowercase alphanumerics and hyphens only. An underscore is the most common rejection.

**Instead.** Lowercase with hyphens. Convert underscores when translating from Docker Compose service names.

### Assuming one rule covers every kind

**Why it goes wrong.** Some kinds use a DNS subdomain, which allows dots, and some use a DNS label, which does not. A name valid for one is rejected for another.

**Instead.** Check against the kind you are actually creating.

### Naming close to the 63 character limit

**Why it goes wrong.** Controllers append suffixes. A Deployment name becomes a ReplicaSet name plus a hash, which becomes a Pod name plus another, and the limit applies at each step.

**Instead.** Leave roughly 15 characters of headroom.

## Others in Kubernetes

- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Label & Annotation Validator](https://www.cloudopstoolkit.com/kubernetes-label-validator.md): Validate label keys, label values and annotations against their real limits.
- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
