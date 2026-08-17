# Kubernetes Node Capacity Planner

> Allocatable is not capacity. Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-node-capacity-calculator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Planning against capacity rather than allocatable

**Why it goes wrong.** The kubelet reserves memory and CPU for the system and for itself, plus an eviction threshold. Allocatable is meaningfully smaller and is what the scheduler uses.

**Instead.** Plan against allocatable.

### Forgetting the eviction threshold

**Why it goes wrong.** The node begins evicting before memory is exhausted, so usable memory is lower again than allocatable suggests.

**Instead.** Leave headroom above the threshold.

### Assuming reservations scale with instance size

**Why it goes wrong.** They are configured, not derived, and a large node with default reservations wastes proportionally less but still wastes.

**Instead.** Check the actual kube-reserved and system-reserved values on your nodes.

## Others in Kubernetes

- [Kubernetes Max Pods per Node Calculator](https://www.cloudopstoolkit.com/kubernetes-max-pods-calculator.md): Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.
- [Kubernetes Node Affinity Tester](https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester.md): Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.
- [Kubernetes Resource Calculator](https://www.cloudopstoolkit.com/kubernetes-resource-calculator.md): Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.
- [Kubernetes QoS Class Calculator](https://www.cloudopstoolkit.com/kubernetes-qos-class-calculator.md): Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it.
- [Kubernetes Pod and Service CIDR](https://www.cloudopstoolkit.com/kubernetes-pod-service-cidr-calculator.md): Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
