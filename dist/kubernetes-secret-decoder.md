# Kubernetes Secret Decoder

> See what is actually in there. Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-secret-decoder/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An Opaque Secret

base64 is encoding, not encryption, and anyone with get on the namespace can read it

```
apiVersion: v1
kind: Secret
metadata:
  name: db
type: Opaque
data:
  password: aHVudGVyMg==
```

Produces: `SECRET_BASE64_IS_NOT_ENCRYPTION`

### A TLS Secret

The two keys a kubernetes.io/tls Secret must have, and what happens if either is missing

```
apiVersion: v1
kind: Secret
metadata:
  name: web-tls
type: kubernetes.io/tls
data:
  tls.crt: LS0tLS1CRUdJTg==
  tls.key: LS0tLS1CRUdJTg==
```

Produces: `undefined`

## Common mistakes

### Treating a Secret as encrypted

**Why it goes wrong.** It is base64, which is encoding. Anyone with get on Secrets in the namespace reads the value, and by default it is stored unencrypted in etcd.

**Instead.** Enable encryption at rest, restrict RBAC on Secrets specifically, and use an external secret store for anything high value.

### Committing a Secret manifest to Git

**Why it goes wrong.** base64 is not obfuscation. A repository scanner and a casual reader both recover the value.

**Instead.** Use Sealed Secrets, SOPS or an external operator so what is committed is genuinely encrypted.

### Using stringData and data interchangeably

**Why it goes wrong.** stringData takes plain text and is write-only; data takes base64. Putting base64 in stringData double-encodes it, and the application receives the base64 string.

**Instead.** Pick one. stringData is easier to get right by hand.

## Others in Kubernetes

- [Kubernetes Secret Encoder](https://www.cloudopstoolkit.com/kubernetes-secret-encoder.md): base64-encode values into a Secret manifest, in your browser and nowhere else.
- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md): Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.
- [Kubernetes Kubeconfig Viewer](https://www.cloudopstoolkit.com/kubeconfig-viewer.md): See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
