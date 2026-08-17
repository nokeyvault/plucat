# Docker CPU Limit Converter

> --cpu-shares limits nothing. Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.

- Canonical page: https://www.cloudopstoolkit.com/docker-cpu-limit-converter/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A fractional CPU limit

Exactly a quota and a period, and the window is what causes throttling

```
--cpus=1.5
```

Produces: `DOCKER_CPU_QUOTA_IS_A_WINDOW`

### Shares on their own

A weight rather than a limit, so nothing caps this container at all

```
--cpu-shares=512
```

Produces: `DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION`

### A pinned cpuset

Caps usage only as a side effect, and fails to start on a smaller host

```
--cpuset-cpus=0-3
```

Produces: `DOCKER_CPU_CPUSET_IS_PINNING`

## Common mistakes

### Using --cpu-shares as a limit

**Why it goes wrong.** It is a relative weight that only applies under contention. On an idle host the container uses everything, so the limit you thought you set does not exist.

**Instead.** Use --cpus for a ceiling. Keep shares for expressing priority between containers that genuinely compete.

### Raising the CPU limit to fix latency spikes

**Why it goes wrong.** If the cause is quota throttling on a bursty workload, more quota helps only until the burst grows. The stall is caused by the window, not by the total.

**Instead.** Check nr_throttled in cpu.stat first. A shorter --cpu-period reduces the size of each stall.

### Leaving thread pools at their defaults in a limited container

**Why it goes wrong.** Most runtimes read the host's core count, so a one-CPU container starts as many workers as the host has cores and they all contend for one core's quota.

**Instead.** Set GOMAXPROCS, UV_THREADPOOL_SIZE and equivalent limits explicitly from the container's CPU limit.

## Others in Docker

- [Docker Hub Pull Rate Limit Calculator](https://www.cloudopstoolkit.com/docker-hub-rate-limit-calculator.md): Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.
- [Docker Memory Limit Calculator](https://www.cloudopstoolkit.com/docker-memory-limit-calculator.md): Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker -v to --mount Converter](https://www.cloudopstoolkit.com/docker-volume-mount-converter.md): Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
