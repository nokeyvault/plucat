# Kubernetes API Deprecation Checker

> What breaks on the next upgrade. Paste your manifests, pick a target version, and see which objects stop applying and which break later.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-api-deprecation-checker/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### extensions/v1beta1 Ingress

An API version removed in 1.22, and what it became

```
apiVersion: extensions/v1beta1
kind: Ingress
metadata:
  name: web
```

Produces: `K8S_API_REMOVED`

### A current manifest

What a manifest already on supported API versions looks like

```
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
```

Produces: `undefined`

## Common mistakes

### Waiting for the deprecation warning to become an error

**Why it goes wrong.** A removed API returns a hard error at apply time, and the removal lands in a minor upgrade. A cluster upgrade then fails a deploy that worked the day before.

**Instead.** Check manifests against the target version BEFORE upgrading, which is what this page is for.

### Assuming Helm charts are already updated

**Why it goes wrong.** A chart pinned to an old version can carry a removed apiVersion, and helm template shows it only when rendered.

**Instead.** Render the chart and check the output, not the values file.

### Trusting kubectl convert

**Why it goes wrong.** It was removed as a built-in in 1.20 and the plugin does not cover every conversion, particularly where fields have no equivalent.

**Instead.** Read the migration notes for the specific resource. Some conversions genuinely change behaviour.

## Others in Kubernetes

- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Ingress to Gateway API](https://www.cloudopstoolkit.com/ingress-to-gateway-api.md): Convert a Kubernetes Ingress to Gateway API, with every controller annotation classified: direct equivalent, filter, or no equivalent at all.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
