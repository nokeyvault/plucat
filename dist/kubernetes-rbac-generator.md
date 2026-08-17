# Kubernetes RBAC Generator

> And what it actually grants. Generate a Role or ClusterRole with its binding, checked by our own RBAC analyzer.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-rbac-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using a ClusterRoleBinding where a RoleBinding was meant

**Why it goes wrong.** A ClusterRoleBinding grants the role in every namespace. The difference is one word and the blast radius is the whole cluster.

**Instead.** RoleBinding for namespace scope.

### Granting list on secrets

**Why it goes wrong.** get on a named secret is narrow. list returns the contents of every secret in the response, which is a very different grant.

**Instead.** Avoid list on secrets. Use get with resourceNames.

### Including a wildcard verb

**Why it goes wrong.** It covers delete, deletecollection, escalate, bind and impersonate. Impersonate in particular is privilege escalation.

**Instead.** List the verbs you need.

## Others in Kubernetes

- [Kubernetes RBAC Viewer](https://www.cloudopstoolkit.com/kubernetes-rbac-viewer.md): See who can actually do what from Kubernetes Roles and bindings, with the routes to cluster-admin named: impersonate, escalate and bind.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
