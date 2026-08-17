# Kubernetes TLS Certificate Decoder

> When it expires, and what it covers. Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Checking the expiry and not the chain

**Why it goes wrong.** A certificate valid on its own still fails if an intermediate is missing from the bundle, and browsers differ on whether they fetch it.

**Instead.** Serve the full chain, leaf first, without the root.

### Reading the Common Name for the hostname

**Why it goes wrong.** CN has been ignored by browsers for years. The Subject Alternative Name is what is matched.

**Instead.** Check the SAN list. A certificate with only a CN fails everywhere modern.

### Assuming the whole chain expires together

**Why it goes wrong.** The leaf, the intermediates and the root have separate dates, and an intermediate expiring breaks everything under it.

**Instead.** Track all of them, not just the leaf.

## Others in Kubernetes

- [Kubernetes Secret Decoder](https://www.cloudopstoolkit.com/kubernetes-secret-decoder.md): Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.
- [Kubernetes cert-manager Certificates](https://www.cloudopstoolkit.com/cert-manager-certificate-generator.md): Generate a Kubernetes cert-manager Certificate and Issuer. issuerRef never crosses namespaces, and the Let's Encrypt rate limit costs a week.
- [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md): Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.
- [Kubernetes Kubeconfig Viewer](https://www.cloudopstoolkit.com/kubeconfig-viewer.md): See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
