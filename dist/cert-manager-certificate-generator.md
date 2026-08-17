# Kubernetes cert-manager Certificates

> Issuer scope, and the rate limit that costs a week. Generate a Kubernetes cert-manager Certificate and Issuer. issuerRef never crosses namespaces, and the Let's Encrypt rate limit costs a week.

- Canonical page: https://www.cloudopstoolkit.com/cert-manager-certificate-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using an Issuer where a ClusterIssuer was meant

**Why it goes wrong.** An Issuer is namespaced and only serves Certificates in its own namespace. A Certificate referencing one from another namespace stays pending with no obvious error.

**Instead.** ClusterIssuer for anything shared, and check the kind in issuerRef.

### Testing against the Let's Encrypt production endpoint

**Why it goes wrong.** The rate limit is fifty certificates per registered domain per week, and hitting it locks you out for a week with no appeal.

**Instead.** Use the staging endpoint until the flow works end to end.

### Forgetting the secret is created, not read

**Why it goes wrong.** spec.secretName names a secret cert-manager will CREATE. Pointing it at an existing secret gets it overwritten.

**Instead.** Use a fresh name, and let cert-manager own it.

## Others in Kubernetes

- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
