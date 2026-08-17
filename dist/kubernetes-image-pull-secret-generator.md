# Kubernetes imagePullSecret Generator

> The registry URL nobody gets right. Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Writing the Docker Hub registry URL by hand

**Why it goes wrong.** It must be https://index.docker.io/v1/ exactly. Anything else, including docker.io, produces a secret that authenticates nothing and the pull silently falls back to anonymous.

**Instead.** Use the exact URL. This is the single most common failure with pull secrets.

### Using an Opaque secret

**Why it goes wrong.** The type must be kubernetes.io/dockerconfigjson and the key must be .dockerconfigjson with the leading dot. An Opaque secret with the same content is ignored with no error.

**Instead.** Set both the type and the key exactly.

### Creating the secret in the wrong namespace

**Why it goes wrong.** Pull secrets are namespaced and not shared. A secret in default does nothing for a pod in production.

**Instead.** Create it in every namespace that pulls, or attach it to the service account.

## Others in Kubernetes

- [Kubernetes TLS Certificate Decoder](https://www.cloudopstoolkit.com/kubernetes-tls-certificate-decoder.md): Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.
- [Kubernetes Secret Decoder](https://www.cloudopstoolkit.com/kubernetes-secret-decoder.md): Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.
- [Kubernetes Secret Encoder](https://www.cloudopstoolkit.com/kubernetes-secret-encoder.md): base64-encode values into a Secret manifest, in your browser and nowhere else.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
