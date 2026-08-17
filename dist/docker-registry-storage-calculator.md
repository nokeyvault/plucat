# Docker Registry Storage Calculator

> Deleting a tag frees nothing. Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.

- Canonical page: https://www.cloudopstoolkit.com/docker-registry-storage-calculator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Fifty tags of one app

Far less than fifty images, because the base is stored once

```
base: 120MB
app: 15MB
tags: 50
```

Produces: `DOCKER_STORAGE_DELETE_DOES_NOT_FREE`

### A base that dwarfs the app layer

Storage and pull time are both dominated by something identical in every tag

```
base: 500MB
app: 5MB
tags: 10
```

Produces: `DOCKER_STORAGE_BASE_DOMINATES`

## Common mistakes

### Estimating registry storage as tags times image size

**Why it goes wrong.** Layers are shared by digest, so the shared base is stored once. The estimate can be an order of magnitude too high.

**Instead.** Count the base once and the changing layer per tag.

### Assuming deleted tags free space

**Why it goes wrong.** The blobs stay until garbage collection runs, which on the distribution registry needs a read-only maintenance window.

**Instead.** Schedule garbage collection, and check what a managed registry's lifecycle policy actually reclaims.

### Putting the source COPY above the dependency install

**Why it goes wrong.** Every source change invalidates the install layer, so every build stores a fresh copy of all the dependencies.

**Instead.** Copy the manifest files, install, then copy the source.

## Others in Docker

- [Docker Registry Token Decoder](https://www.cloudopstoolkit.com/docker-registry-token-decoder.md): Decode a Docker registry bearer token and see exactly which repositories and actions it grants, without sending it anywhere.
- [Docker Hub Pull Rate Limit Calculator](https://www.cloudopstoolkit.com/docker-hub-rate-limit-calculator.md): Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.
- [Docker Network Subnet Calculator](https://www.cloudopstoolkit.com/docker-network-subnet-calculator.md): Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.
- [Docker Memory Limit Calculator](https://www.cloudopstoolkit.com/docker-memory-limit-calculator.md): Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
