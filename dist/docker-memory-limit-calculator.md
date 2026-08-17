# Docker Memory Limit Calculator

> -m 512m allows a gigabyte. Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.

- Canonical page: https://www.cloudopstoolkit.com/docker-memory-limit-calculator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A memory limit on its own

The swap total defaults to double, which is almost never intended

```
-m 512m
```

Produces: `DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE`

### Swap disabled

The right setting for a service: hitting the limit is loud rather than slow

```
-m 512m --memory-swap 512m
```

Produces: `DOCKER_MEM_SWAP_DISABLED`

### Unlimited swap

Never OOM killed, and degrades until the host runs out

```
-m 512m --memory-swap -1
```

Produces: `DOCKER_MEM_SWAP_UNLIMITED`

## Common mistakes

### Setting -m without --memory-swap

**Why it goes wrong.** The container gets twice the limit including swap, so it degrades into swap rather than failing. A slow service is much harder to diagnose than a crashed one.

**Instead.** Set --memory-swap equal to --memory. Hitting the limit then produces an immediate, obvious OOM kill.

### Not telling the runtime what the limit is

**Why it goes wrong.** A JVM or a Node process that sizes its heap from the host's memory will exceed a container limit and be killed, while its own numbers look reasonable.

**Instead.** Set -XX:MaxRAMPercentage or --max-old-space-size from the container limit, leaving headroom for everything outside the heap.

### Reading 512m as 512 megabytes

**Why it goes wrong.** Docker's suffixes are binary, so it is 536,870,912 bytes. Translating to a Kubernetes manifest as 512M silently shrinks it.

**Instead.** Use Mi and Gi in Kubernetes to mean the same thing.

## Others in Docker

- [Docker Hub Pull Rate Limit Calculator](https://www.cloudopstoolkit.com/docker-hub-rate-limit-calculator.md): Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.
- [Docker CPU Limit Converter](https://www.cloudopstoolkit.com/docker-cpu-limit-converter.md): Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.
- [Docker Registry Storage Calculator](https://www.cloudopstoolkit.com/docker-registry-storage-calculator.md): Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.
- [Docker Network Subnet Calculator](https://www.cloudopstoolkit.com/docker-network-subnet-calculator.md): Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
