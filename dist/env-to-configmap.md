# Kubernetes .env to ConfigMap & Secret

> Split the credentials out on the way. Turn a .env file into a Kubernetes ConfigMap and Secret, with credentials split out automatically and the keys envFrom silently drops named.

- Canonical page: https://www.cloudopstoolkit.com/env-to-configmap/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A credential in .env

A value that must become a Secret rather than a ConfigMap, detected by name

```
DB_PASSWORD=hunter2
DEBUG=true
API_URL=https://api.example.com
```

Produces: `ENV_CREDENTIAL_DETECTED`

### Values needing care

Quotes, spaces and a dollar sign, none of which Kubernetes interpolates

```
GREETING="hello world"
PATH_PREFIX=/api/v1
COST=$100
EMPTY=
```

Produces: `undefined`

## Common mistakes

### Putting a credential in a ConfigMap

**Why it goes wrong.** ConfigMaps are not access-controlled the way Secrets are, are readable by anyone with get in the namespace, and appear in kubectl describe output in full.

**Instead.** Split the file: non-secret values to a ConfigMap, credentials to a Secret.

### Expecting .env quoting rules to carry over

**Why it goes wrong.** Docker Compose, dotenv libraries and shells all differ on quotes, escapes and interpolation. Kubernetes does none of it: the value is literal.

**Instead.** Check any value containing quotes, spaces or a dollar sign after conversion.

### Assuming a ConfigMap change reaches the pod

**Why it goes wrong.** Values injected with envFrom are read at container start. Editing the ConfigMap does nothing until the pod restarts, unlike a mounted volume which updates eventually.

**Instead.** Restart the workload, or mount as a volume if live updates matter.

## Others in Kubernetes

- [Kubernetes Manifest Visualizer](https://www.cloudopstoolkit.com/kubernetes-manifest-visualizer.md): See the object graph in a bundle of Kubernetes manifests: what points at what, and every reference that points at nothing.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Rollout & Probe Timing](https://www.cloudopstoolkit.com/kubernetes-rollout-timing.md): Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
