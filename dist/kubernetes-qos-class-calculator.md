# Kubernetes QoS Class Calculator

> And where you sit in the eviction order. Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-qos-class-calculator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### BestEffort

No requests or limits anywhere, so this pod is evicted first under pressure

```
apiVersion: v1
kind: Pod
metadata:
  name: debug
spec:
  containers:
    - name: shell
      image: busybox:1.36
```

Produces: `QOS_BESTEFFORT`

### Burstable

A limit above the request, and what that means for eviction order

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      containers:
        - name: app
          image: api:1
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              memory: 256Mi
```

Produces: `QOS_MEM_HEADROOM`

## Common mistakes

### Leaving resources unset on a production pod

**Why it goes wrong.** That is BestEffort, which is the first thing evicted under node pressure and gets the lowest CPU share under contention.

**Instead.** Set requests at minimum. Requests alone give Burstable, which is a large improvement.

### Aiming for Guaranteed everywhere

**Why it goes wrong.** It requires limits equal to requests for every container including init containers, which wastes capacity for workloads that burst.

**Instead.** Reserve Guaranteed for latency-sensitive workloads. Burstable is correct for most things.

### Forgetting that QoS is computed, not declared

**Why it goes wrong.** There is no qosClass field to set. It is derived from every container's requests and limits, so one sidecar without them changes the whole pod's class.

**Instead.** Set resources on every container, sidecars included.

## Others in Kubernetes

- [Kubernetes Resource Calculator](https://www.cloudopstoolkit.com/kubernetes-resource-calculator.md): Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.
- [Kubernetes Node Capacity Planner](https://www.cloudopstoolkit.com/kubernetes-node-capacity-calculator.md): Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.
- [Kubernetes Max Pods per Node Calculator](https://www.cloudopstoolkit.com/kubernetes-max-pods-calculator.md): Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.
- [Kubernetes Pod and Service CIDR](https://www.cloudopstoolkit.com/kubernetes-pod-service-cidr-calculator.md): Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
