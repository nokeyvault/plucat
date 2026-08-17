# Kubernetes PVC Generator

> Access modes your storage can actually do. Generate a PersistentVolumeClaim, with the access mode checked against what real storage backends support.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-pvc-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Requesting ReadWriteMany on block storage

**Why it goes wrong.** EBS, GCE PD and Azure Disk are ReadWriteOnce. The claim stays Pending with an event most people do not look at.

**Instead.** Check what the storage class supports. ReadWriteMany needs a file protocol such as EFS or NFS.

### Assuming a PVC can be shrunk

**Why it goes wrong.** Expansion is supported where the storage class allows it. Shrinking is not supported at all.

**Instead.** Size with room, or migrate to a new claim.

### Leaving the default reclaim policy on production data

**Why it goes wrong.** Many dynamic provisioners default to Delete, so removing the PVC destroys the volume and its data.

**Instead.** Set Retain for anything that matters.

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
