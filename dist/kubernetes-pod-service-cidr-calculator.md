# Kubernetes Pod and Service CIDR

> Fixed at cluster creation. Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-pod-service-cidr-calculator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Sizing the pod CIDR for today's node count

**Why it goes wrong.** Both CIDRs are fixed at cluster creation on most platforms and cannot be changed without rebuilding. A pod CIDR sized for fifty nodes stops the fifty-first joining.

**Instead.** Size generously. Private address space costs nothing and the limit is permanent.

### Overlapping the pod or service CIDR with the VPC

**Why it goes wrong.** Routing becomes ambiguous, and peering or a VPN to anything using the same range fails in ways that are hard to diagnose from inside the cluster.

**Instead.** Keep both ranges outside every network the cluster will ever reach.

### Forgetting the node CIDR mask sets pods per node

**Why it goes wrong.** A /24 per node gives 254 pods, and a /26 gives 62. That mask, not the kubelet's maxPods, is often the real ceiling.

**Instead.** Compute nodes times pods-per-node against the pod CIDR before choosing the mask.

## Others in Kubernetes

- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes Cluster Cost Estimator](https://www.cloudopstoolkit.com/kubernetes-cluster-cost-estimator.md): What a Kubernetes cluster costs a month at rates you supply. No bundled price table, because any price list in a tool is stale.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md): Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
