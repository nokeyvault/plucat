# Kubernetes Manifest Visualizer

> What points at what, and what points at nothing. See the object graph in a bundle of Kubernetes manifests: what points at what, and every reference that points at nothing.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-manifest-visualizer/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A Service selecting nothing

A selector that matches no pod labels, which is a working Service with no endpoints

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    metadata:
      labels:
        app: api
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: nope
```

Produces: `TOPO_SERVICE_NO_PODS`

### A matching pair

The same two objects wired correctly, for comparison

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    metadata:
      labels:
        app: api
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
```

Produces: `undefined`

## Common mistakes

### Assuming a Service and a Deployment named the same are connected

**Why it goes wrong.** They are joined by labels, not by name. A Service selecting app: api matches nothing if the pod template says app: web, and both objects are valid.

**Instead.** Compare the Service selector against the POD TEMPLATE labels, not the Deployment's own labels.

### Reading targetPort as the Service port

**Why it goes wrong.** port is what clients connect to and targetPort is the container port. Swapping them gives a Service that accepts connections and forwards them nowhere.

**Instead.** targetPort must match containerPort, or a named port on the container.

## Others in Kubernetes

- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.
- [Kubernetes Manifest Diff](https://www.cloudopstoolkit.com/kubernetes-manifest-diff.md): Compare two sets of Kubernetes manifests by meaning, not by text. Key order and fields the cluster wrote itself are ignored.
- [Kubernetes .env to ConfigMap & Secret](https://www.cloudopstoolkit.com/env-to-configmap.md): Turn a .env file into a Kubernetes ConfigMap and Secret, with credentials split out automatically and the keys envFrom silently drops named.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
