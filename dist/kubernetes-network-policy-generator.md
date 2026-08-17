# Kubernetes NetworkPolicy Generator

> With the DNS rule already in it. Generate a Kubernetes NetworkPolicy that does not break DNS, with the cloud metadata endpoint excluded from broad CIDR rules.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-network-policy-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Applying a default deny with no DNS rule

**Why it goes wrong.** Egress to kube-dns is blocked, so every name resolution fails and the symptom looks like a network fault rather than a policy.

**Instead.** Always include the DNS egress rule. This generator puts it in for that reason.

### Expecting the policy to work on any CNI

**Why it goes wrong.** The API server accepts NetworkPolicy objects whether or not the CNI implements them. On one that does not, they are stored and ignored.

**Instead.** Confirm the CNI enforces them before relying on any of it.

### Adding an allow policy to carve an exception out of a deny

**Why it goes wrong.** Policies are additive with no precedence and no deny rule. Traffic is allowed if any policy allows it.

**Instead.** Narrow the deny instead, or select a different set of pods.

## Others in Kubernetes

- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
