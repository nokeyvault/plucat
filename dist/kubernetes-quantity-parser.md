# Kubernetes Quantity Parser

> What 512Mi, 100m and 1e3 actually mean. Convert and validate Kubernetes resource quantities: millicores to cores, Mi to MB, and every suffix the API server accepts.

- Canonical page: https://www.cloudopstoolkit.com/kubernetes-quantity-parser/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The m suffix on memory

memory: 100m is 0.1 BYTES, not 100 megabytes, and Kubernetes accepts it

```
memory: 100m
```

Produces: `K8S_QTY_MEMORY_MILLI`

### M against Mi

512M is 512,000,000 bytes and 512Mi is 536,870,912

```
512M
512Mi
```

Produces: `K8S_QTY_DECIMAL_SUFFIX`

## Common mistakes

### Writing memory: 100m

**Why it goes wrong.** The m suffix means milli, so this requests one tenth of a BYTE. Kubernetes accepts it, the pod schedules anywhere, and it is then OOM killed immediately.

**Instead.** Use Mi or Gi for memory. The m suffix is only meaningful for CPU.

### Using M where Mi was meant

**Why it goes wrong.** M is 1,000,000 and Mi is 1,048,576. Across a large deployment the difference is real capacity.

**Instead.** Use the binary suffixes for memory, matching how every monitoring tool reports it.

### Setting a CPU limit expecting a guarantee

**Why it goes wrong.** A CPU limit is a throttle, not a reservation. The request is what the scheduler guarantees; the limit only caps the ceiling and causes throttling under load.

**Instead.** Set requests to what the workload needs. Be cautious with CPU limits, which cause throttling even when the node is idle.

## Others in Kubernetes

- [Kubernetes Ingress to Gateway API](https://www.cloudopstoolkit.com/ingress-to-gateway-api.md): Convert a Kubernetes Ingress to Gateway API, with every controller annotation classified: direct equivalent, filter, or no equivalent at all.
- [Kubernetes YAML Generator](https://www.cloudopstoolkit.com/kubernetes-yaml-generator.md): Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.
- [Kubernetes YAML Validator](https://www.cloudopstoolkit.com/kubernetes-yaml-validator.md): Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.
- [Kubernetes Rollout & Probe Timing](https://www.cloudopstoolkit.com/kubernetes-rollout-timing.md): Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.
- [Kubernetes Service Checker](https://www.cloudopstoolkit.com/kubernetes-service-checker.md): Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
