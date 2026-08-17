# Docker Container Image Reference Parser

> Is that a registry or a Docker Hub user?. Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

- Canonical page: https://www.cloudopstoolkit.com/container-image-reference-parser/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Registry or Docker Hub user

myregistry/app is a Hub namespace and myregistry.io/app is a registry, decided by the dot

```
myregistry/app:1.0
myregistry.io/app:1.0
nginx
```

Produces: `IMG_HUB_NAMESPACE_NOT_REGISTRY`

### An implicit :latest

A reference with no tag, which resolves to latest and is not reproducible

```
nginx
postgres
```

Produces: `IMG_IMPLICIT_LATEST`

## Common mistakes

### Assuming the first path component is a registry

**Why it goes wrong.** It is only a registry if it contains a dot or a colon, or is exactly localhost. So myregistry/app resolves to Docker Hub and myregistry.io/app does not.

**Instead.** Add a dot, or write the registry explicitly.

### Using a tag as if it were immutable

**Why it goes wrong.** A tag is a pointer and can be moved. Two pulls of the same tag on different days can give different images, which defeats a rollback.

**Instead.** Pin by digest for anything reproducible. The tag stays for humans.

### Using a capital letter in a repository path

**Why it goes wrong.** Path components must be lowercase. A capital is rejected by the registry with an error that does not mention case.

**Instead.** Lowercase the whole path. Only the tag allows mixed case.

## Others in Docker

- [Docker Exit Code Explainer](https://www.cloudopstoolkit.com/docker-exit-code-reference.md): Look up a Docker container exit code. 137 is either the OOM killer or a stop timeout, and docker inspect is the only thing that tells them apart.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.
- [Docker Image Config Viewer](https://www.cloudopstoolkit.com/docker-image-config-viewer.md): Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
