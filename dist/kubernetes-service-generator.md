# Kubernetes Service Generator

> port, targetPort, and which one you meant. Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-service-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Confusing port and targetPort

**Why it goes wrong.** port is what clients connect to on the Service, targetPort is the container's port. Swapping them gives a Service that accepts connections and forwards nowhere.

**Instead.** targetPort must match containerPort, or a named port.

### Using a hostPort or NodePort where a Service was enough

**Why it goes wrong.** hostPort binds the node's port and limits the pod to one replica per node. NodePort exposes it on every node.

**Instead.** ClusterIP for internal traffic, and an Ingress or LoadBalancer for external.

### Setting clusterIP: None without meaning to

**Why it goes wrong.** That makes it headless: DNS returns pod addresses and there is no load balancing or virtual IP.

**Instead.** Leave clusterIP unset unless you specifically want per-pod DNS.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Argo CD Application Generator](https://www.cloudopstoolkit.com/argocd-application-generator.md): Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately.
- [Kubernetes Ingress Generator](https://www.cloudopstoolkit.com/kubernetes-ingress-generator.md): Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.
- [Kubernetes CronJob Generator](https://www.cloudopstoolkit.com/kubernetes-cronjob-generator.md): Generate a CronJob with a timezone, a starting deadline and a hard timeout.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
