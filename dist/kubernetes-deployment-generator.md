# Kubernetes Deployment Generator

> See the capacity dip before you deploy. Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-deployment-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Leaving the default rolling update strategy on a small deployment

**Why it goes wrong.** 25% of 2 replicas rounds to 1, so half the capacity can be gone during a rollout.

**Instead.** Set maxUnavailable to 0 with maxSurge 1 where capacity matters.

### Omitting resource requests

**Why it goes wrong.** The pod becomes BestEffort, first to be evicted and last for CPU under contention.

**Instead.** Set requests at minimum. That alone moves it to Burstable.

### Setting replicas in the manifest while an HPA manages it

**Why it goes wrong.** They fight: the HPA scales up and the next apply scales back down.

**Instead.** Remove replicas from the manifest once an HPA owns it.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes Argo CD Application Generator](https://www.cloudopstoolkit.com/argocd-application-generator.md): Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately.
- [Kubernetes Ingress Generator](https://www.cloudopstoolkit.com/kubernetes-ingress-generator.md): Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.
- [Kubernetes CronJob Generator](https://www.cloudopstoolkit.com/kubernetes-cronjob-generator.md): Generate a CronJob with a timezone, a starting deadline and a hard timeout.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
