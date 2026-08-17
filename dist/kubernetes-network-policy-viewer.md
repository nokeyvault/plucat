# Kubernetes Network Policy Viewer

> What can reach what, and what just broke. Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A default deny

An empty podSelector with Ingress in policyTypes, which denies all inbound traffic

```
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny
spec:
  podSelector: {}
  policyTypes:
    - Ingress
```

Produces: `NETPOL_DENY_ALL`

### An allow rule

Traffic permitted from one set of pods, and why adding this cannot carve an exception out of a deny

```
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-api
spec:
  podSelector:
    matchLabels:
      app: db
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app: api
```

Produces: `undefined`

## Common mistakes

### Expecting a policy to work with no CNI support

**Why it goes wrong.** NetworkPolicy objects are accepted by the API server whether or not the CNI implements them. On a plugin without support they are stored and completely ignored.

**Instead.** Confirm the CNI enforces them. Calico, Cilium and Antrea do; some managed defaults do not.

### Reading an empty podSelector as selecting nothing

**Why it goes wrong.** podSelector: {} selects EVERY pod in the namespace. Combined with an empty ingress rule it is a namespace-wide default deny.

**Instead.** Read {} as all, and use it deliberately for default-deny policies.

### Adding an allow policy expecting it to override a deny

**Why it goes wrong.** Policies are additive and there is no deny rule and no precedence. Traffic is allowed if ANY policy allows it, so you cannot carve an exception out of a deny.

**Instead.** Narrow the deny instead, or select a different set of pods.

## Others in Kubernetes

- [Kubernetes NetworkPolicy Generator](https://www.cloudopstoolkit.com/kubernetes-network-policy-generator.md): Generate a Kubernetes NetworkPolicy that does not break DNS, with the cloud metadata endpoint excluded from broad CIDR rules.
- [Kubernetes Manifest Visualizer](https://www.cloudopstoolkit.com/kubernetes-manifest-visualizer.md): See the object graph in a bundle of Kubernetes manifests: what points at what, and every reference that points at nothing.
- [Kubernetes RBAC Viewer](https://www.cloudopstoolkit.com/kubernetes-rbac-viewer.md): See who can actually do what from Kubernetes Roles and bindings, with the routes to cluster-admin named: impersonate, escalate and bind.
- [Kubernetes Kubeconfig Viewer](https://www.cloudopstoolkit.com/kubeconfig-viewer.md): See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
