# Kubernetes Probe Generator

> How long it gets to start before liveness kills it. Generate liveness, readiness and startup probes, with the startup budget worked out and drawn to scale.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-probe-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using a liveness probe with a short initial delay

**Why it goes wrong.** The container is killed before it finishes starting, which produces a restart loop that looks like a crash.

**Instead.** Use a startup probe for slow starters, and let liveness begin after it passes.

### Pointing liveness at a dependency

**Why it goes wrong.** A liveness probe that checks the database restarts the application when the database is slow, which adds load and helps nothing.

**Instead.** Liveness checks whether THIS process is wedged. Dependencies belong in readiness.

### Setting the same endpoint for readiness and liveness

**Why it goes wrong.** They answer different questions, and a shared endpoint means a temporary dependency failure kills the container instead of removing it from the load balancer.

**Instead.** Separate them.

## Others in Kubernetes

- [Kubernetes Rollout & Probe Timing](https://www.cloudopstoolkit.com/kubernetes-rollout-timing.md): Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
