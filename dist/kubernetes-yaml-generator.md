# Kubernetes YAML Generator

> Answer a few questions, get a manifest. Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-yaml-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Generating a manifest and applying it unchanged

**Why it goes wrong.** A generator produces a starting point. Resource requests, probes and security context all depend on the workload and no generator can know them.

**Instead.** Treat the output as a draft, and fill in the parts specific to your application.

### Omitting the namespace

**Why it goes wrong.** The manifest applies to whichever namespace is current, which is how something lands in the wrong one.

**Instead.** Set metadata.namespace, or always apply with -n.

### Keeping the generated latest tag

**Why it goes wrong.** The image is not pinned, so a rollout can pull something different and a rollback cannot reproduce the old one.

**Instead.** Pin a tag, and a digest where the registry allows it.

## Others in Kubernetes

- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes Argo CD Application Generator](https://www.cloudopstoolkit.com/argocd-application-generator.md): Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately.
- [Kubernetes Ingress Generator](https://www.cloudopstoolkit.com/kubernetes-ingress-generator.md): Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.
- [Kubernetes CronJob Generator](https://www.cloudopstoolkit.com/kubernetes-cronjob-generator.md): Generate a CronJob with a timezone, a starting deadline and a hard timeout.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
