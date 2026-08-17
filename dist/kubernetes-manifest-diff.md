# Kubernetes Manifest Diff

> What actually changed. Compare two sets of Kubernetes manifests by meaning, not by text. Key order and fields the cluster wrote itself are ignored.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-manifest-diff/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Diffing files rather than applied state

**Why it goes wrong.** A file diff misses defaulted fields, mutating admission changes and anything a controller added. The cluster's copy differs from what you wrote.

**Instead.** kubectl diff compares against the live object, which is the comparison that matters.

### Treating a field the server added as a change

**Why it goes wrong.** creationTimestamp, resourceVersion and status appear on the live object and never in your file.

**Instead.** Ignore the server-managed fields, which is what this page does.

### Assuming an empty diff means no effect

**Why it goes wrong.** Applying can still trigger a rollout if a template annotation changed, and can fail on an immutable field even when the diff looks small.

**Instead.** Check what is immutable before applying.

## Others in Kubernetes

- [Kubernetes Manifest Visualizer](https://www.cloudopstoolkit.com/kubernetes-manifest-visualizer.md): See the object graph in a bundle of Kubernetes manifests: what points at what, and every reference that points at nothing.
- [Kubernetes Helm Values Diff](https://www.cloudopstoolkit.com/helm-values-diff.md): Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
