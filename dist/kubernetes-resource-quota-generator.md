# Kubernetes ResourceQuota Generator

> And the LimitRange that stops it breaking deploys. Generate a ResourceQuota with the matching LimitRange, because the two are only safe together.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-resource-quota-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Adding a quota with no LimitRange

**Why it goes wrong.** Once a quota on requests or limits exists, every pod in the namespace MUST specify them. Existing deployments without them stop scheduling immediately.

**Instead.** Add a LimitRange with defaults at the same time. This is the change that breaks deploys.

### Setting a quota on pods without one on resources

**Why it goes wrong.** Pod count says nothing about consumption, so one namespace can still exhaust the cluster with a handful of huge pods.

**Instead.** Quota the resources, not the object count.

### Forgetting the quota counts terminating pods

**Why it goes wrong.** Pods still terminating hold their quota, so a rollout can fail on quota that appears to have room.

**Instead.** Leave headroom for the rollout's surge.

## Others in Kubernetes

- [Kubernetes Resource Calculator](https://www.cloudopstoolkit.com/kubernetes-resource-calculator.md): Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
