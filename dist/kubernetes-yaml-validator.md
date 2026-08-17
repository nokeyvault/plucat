# Kubernetes YAML Validator

> Is this YAML valid, and where is it wrong?. Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-yaml-validator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A default-secure audit

A working Deployment and everything a hardened cluster will reject about it

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      containers:
        - name: app
          image: api:latest
```

Produces: `K8S_ALLOW_PRIV_ESC`

### No namespace

A manifest that applies to whichever namespace happens to be current

```
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - port: 80
```

Produces: `K8S_NO_NAMESPACE`

## Common mistakes

### Omitting the namespace

**Why it goes wrong.** The manifest applies to whichever namespace kubectl currently points at, which is how something lands in the wrong one.

**Instead.** Set metadata.namespace, or apply with -n explicitly.

### Leaving allowPrivilegeEscalation unset

**Why it goes wrong.** It defaults to true, so a process can gain privileges through setuid binaries. Restricted Pod Security admission rejects it.

**Instead.** Set securityContext.allowPrivilegeEscalation: false.

### Using :latest in a Deployment

**Why it goes wrong.** The image is not pinned, so a rollout can pull something different and a rollback cannot reproduce the old one.

**Instead.** Pin a tag, and a digest where you can.

## Others in Kubernetes

- [Kubernetes Helm Chart Validator](https://www.cloudopstoolkit.com/helm-chart-validator.md): Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.
- [Kubernetes Resource Name Validator](https://www.cloudopstoolkit.com/kubernetes-name-validator.md): Check Kubernetes object names against the rule that actually applies to them.
- [Kubernetes Label & Annotation Validator](https://www.cloudopstoolkit.com/kubernetes-label-validator.md): Validate label keys, label values and annotations against their real limits.
- [Kubernetes API Version Checker](https://www.cloudopstoolkit.com/kubernetes-api-version-checker.md): Check every apiVersion in a manifest against a target cluster version.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
