# Kubernetes CrashLoopBackOff Guide

> The status is a timer, not a cause. Where to actually look when a pod is in CrashLoopBackOff, in the order that finds it fastest.

- Canonical page: https://www.cloudopstoolkit.com/crashloopbackoff-guide/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Treating CrashLoopBackOff as a cause

**Why it goes wrong.** It is a back-off timer stating that the container keeps exiting. It says nothing about why, and the exit code and previous logs do.

**Instead.** kubectl logs --previous, then the exit code. The status itself carries no diagnostic information.

### Reading only the current logs

**Why it goes wrong.** The current container has just started and has not failed yet. The useful output is from the instance that died.

**Instead.** Always use --previous for a crash looping pod.

### Increasing the restart budget to make it stop

**Why it goes wrong.** There is no such setting for a Deployment, and the back-off exists to stop a broken pod consuming the node. Making restarts faster makes the node worse.

**Instead.** Fix the exit. The back-off is a symptom of that, not a policy problem.

## Others in Kubernetes

- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Rollout & Probe Timing](https://www.cloudopstoolkit.com/kubernetes-rollout-timing.md): Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.
- [Kubernetes Network Policy Viewer](https://www.cloudopstoolkit.com/kubernetes-network-policy-viewer.md): Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
