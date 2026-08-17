# Kubernetes HPA Generator

> Why it says unknown and never scales. Generate a Kubernetes HPA on autoscaling/v2. CPU targets are a percentage of the request, so a pod without one reports unknown and never scales.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-hpa-generator/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Not setting resource requests

**Why it goes wrong.** The HPA computes utilisation as a percentage of the request. With no request there is no denominator, so it reports unknown and never scales.

**Instead.** Set CPU and memory requests on every container the HPA targets.

### Expecting the HPA to scale on memory usefully

**Why it goes wrong.** Most applications do not release memory back, so memory utilisation ratchets up and never comes down, which scales up and never down.

**Instead.** Scale on CPU or a custom metric. Memory is rarely a good signal.

### Leaving the default stabilisation window

**Why it goes wrong.** Scale-down waits five minutes by default, which reads as the HPA being broken when traffic drops.

**Instead.** Tune behavior.scaleDown if faster is genuinely wanted, knowing it risks flapping.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes Deployment Generator](https://www.cloudopstoolkit.com/kubernetes-deployment-generator.md): Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.
- [Kubernetes Service Generator](https://www.cloudopstoolkit.com/kubernetes-service-generator.md): Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.
- [Kubernetes StatefulSet Generator](https://www.cloudopstoolkit.com/kubernetes-statefulset-generator.md): Generate a StatefulSet with its volume claim template and the headless Service it requires.
- [Kubernetes imagePullSecret Generator](https://www.cloudopstoolkit.com/kubernetes-image-pull-secret-generator.md): Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
