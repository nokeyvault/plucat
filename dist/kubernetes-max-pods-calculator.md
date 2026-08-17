# Kubernetes Max Pods per Node Calculator

> The ENI limit, not the 110 default. Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-max-pods-calculator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using the 110 default as the real limit

**Why it goes wrong.** On EKS the ENI-based limit is usually far lower, and on other platforms the CNI decides. 110 is a kubelet default, not a capability.

**Instead.** Compute from the instance type and CNI, which is what this page does.

### Forgetting the daemonsets

**Why it goes wrong.** Every node runs the CNI, kube-proxy, logging and monitoring pods, and they come off the same budget.

**Instead.** Subtract them before dividing by pods per workload.

### Sizing subnets after choosing the node type

**Why it goes wrong.** On a CNI that gives every pod a VPC address, the subnet is the real ceiling and it cannot be resized.

**Instead.** Plan the subnet and the pod density together.

## Others in Kubernetes

- [Kubernetes Node Capacity Planner](https://www.cloudopstoolkit.com/kubernetes-node-capacity-calculator.md): Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.
- [Kubernetes Node Affinity Tester](https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester.md): Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.
- [Kubernetes Resource Calculator](https://www.cloudopstoolkit.com/kubernetes-resource-calculator.md): Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.
- [Kubernetes QoS Class Calculator](https://www.cloudopstoolkit.com/kubernetes-qos-class-calculator.md): Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it.
- [Kubernetes Pod and Service CIDR](https://www.cloudopstoolkit.com/kubernetes-pod-service-cidr-calculator.md): Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
