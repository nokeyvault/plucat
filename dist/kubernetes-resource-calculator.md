# Kubernetes Resource Calculator

> What these manifests actually reserve. Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-resource-calculator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Requests but no memory limit

A container that can grow until the node evicts something, including itself

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
```

Produces: `K8S_RES_NO_MEM_LIMIT`

### Total across replicas

What the scheduler must find, which is requests times replicas

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 10
  template:
    spec:
      containers:
        - name: app
          resources:
            requests:
              cpu: 500m
              memory: 1Gi
            limits:
              cpu: 500m
              memory: 1Gi
```

Produces: `undefined`

## Common mistakes

### Omitting a memory limit

**Why it goes wrong.** Memory is incompressible. Without a limit a container grows until the kernel OOM kills something on the node, not necessarily itself.

**Instead.** Always set a memory limit. Equal to the request gives Guaranteed.

### Setting a CPU limit to guarantee CPU

**Why it goes wrong.** The request is the guarantee; the limit is a throttle that applies even when the node is idle.

**Instead.** Set requests carefully and be cautious with CPU limits.

### Sizing from one replica

**Why it goes wrong.** The scheduler must find requests times replicas, and a request that fits once may not fit ten times.

**Instead.** Size against the total and the largest node.

## Others in Kubernetes

- [Kubernetes ResourceQuota Generator](https://www.cloudopstoolkit.com/kubernetes-resource-quota-generator.md): Generate a ResourceQuota with the matching LimitRange, because the two are only safe together.
- [Kubernetes Cluster Cost Estimator](https://www.cloudopstoolkit.com/kubernetes-cluster-cost-estimator.md): What a Kubernetes cluster costs a month at rates you supply. No bundled price table, because any price list in a tool is stale.
- [Kubernetes QoS Class Calculator](https://www.cloudopstoolkit.com/kubernetes-qos-class-calculator.md): Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it.
- [Kubernetes Node Capacity Planner](https://www.cloudopstoolkit.com/kubernetes-node-capacity-calculator.md): Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.
- [Kubernetes Max Pods per Node Calculator](https://www.cloudopstoolkit.com/kubernetes-max-pods-calculator.md): Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
