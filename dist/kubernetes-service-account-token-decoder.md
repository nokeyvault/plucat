# Kubernetes ServiceAccount Token Decoder

> Bound or legacy, and when it dies. Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A legacy token

A token with no expiry, which is a permanent credential in a Secret

```
eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJpc3MiOiJrdWJlcm5ldGVzL3NlcnZpY2VhY2NvdW50Iiwia3ViZXJuZXRlcy5pby9zZXJ2aWNlYWNjb3VudC9uYW1lc3BhY2UiOiJkZWZhdWx0Iiwic3ViIjoic3lzdGVtOnNlcnZpY2VhY2NvdW50OmRlZmF1bHQ6ZGVmYXVsdCJ9.sig
```

Produces: `SA_LEGACY_TOKEN_NEVER_EXPIRES`

### A bound token

A projected token with an audience and an expiry, which is the modern default

```
eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJhdWQiOlsiaHR0cHM6Ly9rdWJlcm5ldGVzLmRlZmF1bHQuc3ZjIl0sImV4cCI6MTc5OTk5OTk5OSwiaXNzIjoiaHR0cHM6Ly9rdWJlcm5ldGVzLmRlZmF1bHQuc3ZjIiwic3ViIjoic3lzdGVtOnNlcnZpY2VhY2NvdW50OmRlZmF1bHQ6YXBpIn0.sig
```

Produces: `undefined`

## Common mistakes

### Using a legacy Secret-based token

**Why it goes wrong.** It never expires. Anyone who obtains it holds that service account's permissions until the Secret is deleted, and nothing rotates it.

**Instead.** Use projected bound tokens, the default since 1.24, which are short-lived and audience-bound.

### Reading permissions out of the token

**Why it goes wrong.** The token identifies the service account and carries no permissions. What it can do is decided by RoleBindings evaluated at request time.

**Instead.** Use kubectl auth can-i --as=system:serviceaccount:ns:name to see the real answer.

### Mounting the default service account token everywhere

**Why it goes wrong.** Every pod gets it unless told otherwise, so a compromised container can talk to the API server as that account.

**Instead.** Set automountServiceAccountToken: false unless the pod actually calls the API.

## Related, and why

| Tool | Why |
|---|---|
| [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md) | if the token did not come from a cluster, because that reads any JWT without expecting the Kubernetes claims |

## Others in Kubernetes

- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes Kubeconfig Viewer](https://www.cloudopstoolkit.com/kubeconfig-viewer.md): See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.
- [Kubernetes Secret Decoder](https://www.cloudopstoolkit.com/kubernetes-secret-decoder.md): Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
