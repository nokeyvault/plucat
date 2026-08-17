# Kubernetes SecurityContext Generator

> Pod level, container level, and which wins. Generate a hardened Kubernetes securityContext, with which fields exist at pod level, which at container level, and which one wins.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-security-context-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Setting runAsNonRoot at the pod level and a root user at the container level

**Why it goes wrong.** The container-level securityContext wins for fields both define, so the container setting silently overrides the pod's intent.

**Instead.** Know which fields exist at each level and that the container level takes precedence.

### Setting runAsNonRoot without runAsUser

**Why it goes wrong.** The kubelet then refuses to start any image whose USER is numeric-unknown, because it cannot verify the id is non-zero.

**Instead.** Set runAsUser explicitly alongside it.

### Dropping all capabilities on a container that binds a low port

**Why it goes wrong.** Binding below 1024 needs NET_BIND_SERVICE, and dropping ALL removes it.

**Instead.** Drop ALL then add back only what is needed, or bind a high port and map it in the Service.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
