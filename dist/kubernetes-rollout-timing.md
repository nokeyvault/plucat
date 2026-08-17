# Kubernetes Rollout & Probe Timing

> Restart loops, capacity dips and stuck drains. Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-rollout-timing/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A slow rollout

maxUnavailable zero with a long readiness delay, which makes twenty replicas take a while

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 20
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  template:
    spec:
      containers:
        - name: app
          readinessProbe:
            initialDelaySeconds: 30
            periodSeconds: 10
```

Produces: `K8STIME_NO_PRESTOP`

### A faster strategy

The same rollout with surge raised, and what it costs in peak capacity

```
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 20
  strategy:
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 25%
  template:
    spec:
      containers:
        - name: app
```

Produces: `undefined`

## Common mistakes

### Setting maxUnavailable to zero without surge

**Why it goes wrong.** With both at zero nothing can move and the rollout stalls. With surge one it proceeds one pod at a time.

**Instead.** Allow either surge or unavailability, and expect the rollout to take replicas times readiness time.

### Forgetting the preStop hook

**Why it goes wrong.** Without one, a pod stops accepting traffic and is killed before endpoints propagate, dropping in-flight requests.

**Instead.** Add a preStop sleep of a few seconds.

### Ignoring initialDelaySeconds in the estimate

**Why it goes wrong.** Every replica waits it out. Thirty seconds times twenty replicas at maxSurge one is ten minutes.

**Instead.** Lower the delay and use a startup probe for slow-starting apps.

## Others in Kubernetes

- [Kubernetes Probe Generator](https://www.cloudopstoolkit.com/kubernetes-probe-generator.md): Generate liveness, readiness and startup probes, with the startup budget worked out and drawn to scale.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
