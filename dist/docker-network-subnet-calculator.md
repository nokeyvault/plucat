# Docker Network Subnet Calculator

> 31 networks, then it stops. Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.

- Canonical page: https://www.cloudopstoolkit.com/docker-network-subnet-calculator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### More networks than the defaults allow

The error that follows reads like a bug rather than a capacity limit

```
40 networks
```

Produces: `DOCKER_NET_POOL_EXHAUSTED`

### A range the host also routes

One internal service becomes unreachable and nothing in the application changed

```
5 networks
172.17.0.0/16
```

Produces: `DOCKER_NET_OVERLAPS_ROUTED_RANGE`

## Common mistakes

### Assuming the address pool is effectively unlimited

**Why it goes wrong.** It is 31 networks, and compose projects consume them one each. The failure appears as an error that reads like a bug rather than a limit.

**Instead.** Set default-address-pools with a larger base and a smaller size before you need it.

### Editing default-address-pools and restarting, then finding nothing changed

**Why it goes wrong.** The setting applies to networks created afterwards. Existing networks keep their subnets.

**Instead.** Recreate the affected networks. For docker0 specifically, use bip instead.

### Stopping containers instead of bringing the project down

**Why it goes wrong.** The network stays allocated and keeps counting against the pool, invisibly.

**Instead.** Use docker compose down, and docker network prune periodically.

## Others in Docker

- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.
- [Docker Hub Pull Rate Limit Calculator](https://www.cloudopstoolkit.com/docker-hub-rate-limit-calculator.md): Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.
- [Docker Registry Storage Calculator](https://www.cloudopstoolkit.com/docker-registry-storage-calculator.md): Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.
- [Docker Memory Limit Calculator](https://www.cloudopstoolkit.com/docker-memory-limit-calculator.md): Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
