# Kubernetes PodDisruptionBudget Generator

> Can this budget ever be satisfied?. Generate a PodDisruptionBudget and find out how many pods it actually leaves evictable.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-pdb-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Setting minAvailable equal to the replica count

**Why it goes wrong.** No pod can ever be evicted, so a node drain hangs indefinitely and the cluster cannot be upgraded.

**Instead.** Leave at least one pod of headroom, or use maxUnavailable: 1.

### Creating a PDB for a single-replica deployment

**Why it goes wrong.** minAvailable: 1 on one replica blocks every voluntary eviction permanently.

**Instead.** Scale to two, or accept the disruption and skip the PDB.

### Expecting a PDB to prevent all disruption

**Why it goes wrong.** It only covers voluntary evictions. A node failure, an OOM kill or a delete ignores it entirely.

**Instead.** It is a drain guard, not an availability guarantee.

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
