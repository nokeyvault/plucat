# Kubernetes Kubeconfig Viewer

> Read it without handing it to anyone. See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.

- Canonical page: https://www.cloudopstoolkit.com/kubeconfig-viewer/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### TLS verification disabled

insecure-skip-tls-verify, plus the reminder that a kubeconfig is a live credential

```
apiVersion: v1
kind: Config
clusters:
  - name: prod
    cluster:
      server: https://1.2.3.4
      insecure-skip-tls-verify: true
contexts:
  - name: prod
    context:
      cluster: prod
      user: admin
current-context: prod
users:
  - name: admin
    user:
      token: abc
```

Produces: `KUBECONFIG_INSECURE_TLS`

### A CA-verified cluster

The same file with certificate-authority-data set, which is the fix for a TLS error

```
apiVersion: v1
kind: Config
clusters:
  - name: prod
    cluster:
      server: https://api.example.com
      certificate-authority-data: LS0tLS1CRUdJTg==
contexts:
  - name: prod
    context:
      cluster: prod
      user: dev
      namespace: app
current-context: prod
```

Produces: `undefined`

## Common mistakes

### Sharing a kubeconfig to help someone debug

**Why it goes wrong.** It is a live credential. Anything the file can do, whoever holds it can do, and there is usually no expiry and no audit trail tying it back to a person.

**Instead.** Give them their own credential. Never paste a kubeconfig into a chat or a ticket.

### Setting insecure-skip-tls-verify to get past a certificate error

**Why it goes wrong.** It disables verification entirely, so any machine-in-the-middle can impersonate the API server and collect the token in the same file.

**Instead.** Add the cluster CA with certificate-authority-data. The error is usually a missing CA, not a broken one.

### Leaving current-context pointing at production

**Why it goes wrong.** Every kubectl command with no explicit context goes there. This is how a delete lands in the wrong cluster.

**Instead.** Use a prompt that shows the context, and set the namespace per context so a bare command is scoped.

## Others in Kubernetes

- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.
- [Kubernetes RBAC Viewer](https://www.cloudopstoolkit.com/kubernetes-rbac-viewer.md): See who can actually do what from Kubernetes Roles and bindings, with the routes to cluster-admin named: impersonate, escalate and bind.
- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md): Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.
- [Kubernetes Secret Decoder](https://www.cloudopstoolkit.com/kubernetes-secret-decoder.md): Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
