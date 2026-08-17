# Kubernetes Secret Encoder

> base64 is not encryption. base64-encode values into a Secret manifest, in your browser and nowhere else.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-secret-encoder/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Encoding a credential

The manifest, plus the reminder that base64 protects nothing

```
password: hunter2
api-key: abc123
```

Produces: `SE900`

### A TLS pair

The two keys a kubernetes.io/tls Secret must carry

```
tls.crt: PEM CONTENT HERE
tls.key: PEM CONTENT HERE
```

Produces: `undefined`

## Common mistakes

### Believing the output is protected

**Why it goes wrong.** base64 is encoding. Anyone reading the manifest reads the value.

**Instead.** Encrypt before committing, with Sealed Secrets or SOPS.

### Committing the generated manifest

**Why it goes wrong.** The whole point of the encoding is transport, not secrecy. A repository scanner recovers it instantly.

**Instead.** Generate at deploy time, or commit only encrypted output.

### Adding a trailing newline to the value

**Why it goes wrong.** Encoding a value with a newline gives a credential with a newline, and the failure is an authentication error with no clue.

**Instead.** Trim before encoding. echo -n rather than echo.

## Others in Kubernetes

- [Kubernetes Secret Decoder](https://www.cloudopstoolkit.com/kubernetes-secret-decoder.md): Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.
- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
