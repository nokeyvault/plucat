# Kubernetes API Version Checker

> Will this apply on that cluster. Check every apiVersion in a manifest against a target cluster version.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-api-version-checker/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A removed API

PodSecurityPolicy, gone in 1.25, checked against the target version

```
apiVersion: policy/v1beta1
kind: PodSecurityPolicy
metadata:
  name: restricted
```

Produces: `AV001`

### A current manifest

A manifest already on a supported version for the chosen target

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
```

Produces: `undefined`

## Common mistakes

### Validating against the running version instead of the target

**Why it goes wrong.** The point is to catch what breaks on upgrade. Checking against today's version finds nothing.

**Instead.** Set the target to the version you are moving to.

### Assuming a deprecated API still works

**Why it goes wrong.** Deprecated and removed are different. A removed API is a hard error at apply time.

**Instead.** Check the removal version, not the deprecation notice.

### Only checking your own manifests

**Why it goes wrong.** Charts, operators and vendored YAML carry old apiVersions too.

**Instead.** Render everything that gets applied, then check the output.

## Others in Kubernetes

- [Kubernetes API Deprecation Checker](https://www.cloudopstoolkit.com/kubernetes-api-deprecation-checker.md): Paste your manifests, pick a target version, and see which objects stop applying and which break later.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Ingress to Gateway API](https://www.cloudopstoolkit.com/ingress-to-gateway-api.md): Convert a Kubernetes Ingress to Gateway API, with every controller annotation classified: direct equivalent, filter, or no equivalent at all.
- [Kubernetes Pod and Service CIDR](https://www.cloudopstoolkit.com/kubernetes-pod-service-cidr-calculator.md): Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.
- [Kubernetes Cluster Cost Estimator](https://www.cloudopstoolkit.com/kubernetes-cluster-cost-estimator.md): What a Kubernetes cluster costs a month at rates you supply. No bundled price table, because any price list in a tool is stale.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
