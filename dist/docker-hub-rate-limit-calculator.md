# Docker Hub Pull Rate Limit Calculator

> Counted per IP, not per person. Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.

- Canonical page: https://www.cloudopstoolkit.com/docker-hub-rate-limit-calculator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Anonymous pulls from a runner pool

The budget is shared across everything behind the gateway

```
pulls: 400
tier: anonymous
runners: 20
```

Produces: `DOCKER_HUB_ANONYMOUS_IS_PER_IP`

### Within the free tier

Fits, and a cached image still costs a pull

```
pulls: 150
tier: free
```

Produces: `DOCKER_HUB_MANIFEST_REQUESTS_COUNT`

## Common mistakes

### Pulling anonymously from CI

**Why it goes wrong.** The limit is per source address, so a runner pool behind one NAT gateway shares it and one busy pipeline exhausts it for everybody.

**Instead.** Authenticate, even for public images. The limit then belongs to the account and roughly doubles.

### Counting only the images you actually download

**Why it goes wrong.** The limit counts manifest requests, so an image already on the node still costs a pull every time something checks it.

**Instead.** Pin by digest where you can, and use imagePullPolicy: IfNotPresent rather than Always.

### Treating 429s as flaky CI

**Why it goes wrong.** They clear after the window and come back under load, which looks exactly like flakiness and is a quota.

**Instead.** Check the rate limit headers on a pull before assuming the network is at fault.

## Others in Docker

- [Docker Memory Limit Calculator](https://www.cloudopstoolkit.com/docker-memory-limit-calculator.md): Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.
- [Docker CPU Limit Converter](https://www.cloudopstoolkit.com/docker-cpu-limit-converter.md): Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.
- [Docker Registry Storage Calculator](https://www.cloudopstoolkit.com/docker-registry-storage-calculator.md): Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.
- [Docker Network Subnet Calculator](https://www.cloudopstoolkit.com/docker-network-subnet-calculator.md): Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
