# Kubernetes RBAC Viewer

> Who can actually do what. See who can actually do what from Kubernetes Roles and bindings, with the routes to cluster-admin named: impersonate, escalate and bind.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-rbac-viewer/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### cluster-admin in all but name

Wildcards on groups, resources and verbs, which is every permission there is

```
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: admin
rules:
  - apiGroups: ["*"]
    resources: ["*"]
    verbs: ["*"]
```

Produces: `RBAC_UNBOUND_ROLE`

### A scoped Role

Read-only access to one resource, which is what most application accounts need

```
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: reader
  namespace: app
rules:
  - apiGroups: [""]
    resources: ["configmaps"]
    verbs: ["get", "list"]
```

Produces: `undefined`

## Common mistakes

### Granting a wildcard verb to save time

**Why it goes wrong.** verbs: ["*"] includes delete, deletecollection and impersonate. Impersonate in particular lets the holder act as any user, which is privilege escalation with extra steps.

**Instead.** List the verbs. get, list and watch cover most read use.

### Using a ClusterRoleBinding where a RoleBinding was meant

**Why it goes wrong.** A ClusterRoleBinding grants the role in EVERY namespace. The distinction is one word and the blast radius is the whole cluster.

**Instead.** RoleBinding for namespace scope, and check which one you wrote.

### Forgetting that secrets are readable by list

**Why it goes wrong.** get on a named Secret is narrow; list on Secrets returns every Secret's contents in the response. They are very different grants.

**Instead.** Avoid list on Secrets. Use get with resourceNames where possible.

## Others in Kubernetes

- [Kubernetes RBAC Generator](https://www.cloudopstoolkit.com/kubernetes-rbac-generator.md): Generate a Role or ClusterRole with its binding, checked by our own RBAC analyzer.
- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.
- [Kubernetes Kubeconfig Viewer](https://www.cloudopstoolkit.com/kubeconfig-viewer.md): See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
