# Kubernetes Argo CD Application Generator

> The defaults that are off, turned on. Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately.

- Canonical page: https://www.cloudopstoolkit.com/argocd-application-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Expecting sync to prune removed resources

**Why it goes wrong.** Prune is off by default, so a resource deleted from Git stays in the cluster indefinitely and drifts silently.

**Instead.** Set syncPolicy.automated.prune: true once you trust the repository.

### Leaving selfHeal off and wondering why drift persists

**Why it goes wrong.** Without it, a manual kubectl edit stays applied and Argo reports OutOfSync forever without correcting it.

**Instead.** Enable selfHeal, and accept that manual edits will be reverted.

### Pointing targetRevision at HEAD

**Why it goes wrong.** Every commit to the branch deploys immediately, including ones that were not meant for this environment.

**Instead.** Pin a tag or a specific revision for production.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes Ingress Generator](https://www.cloudopstoolkit.com/kubernetes-ingress-generator.md): Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.
- [Kubernetes CronJob Generator](https://www.cloudopstoolkit.com/kubernetes-cronjob-generator.md): Generate a CronJob with a timezone, a starting deadline and a hard timeout.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
