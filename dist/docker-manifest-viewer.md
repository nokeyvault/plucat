# Docker Image Manifest Viewer

> unknown/unknown is not broken. Read a Docker or OCI image manifest: which platforms it covers, and why the unknown/unknown entries are attestations rather than faults.

- Canonical page: https://www.cloudopstoolkit.com/docker-manifest-viewer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An index with attestations

Four entries, two platforms, and the other two are supposed to be there

```
{
  "mediaType": "application/vnd.oci.image.index.v1+json",
  "manifests": [
    { "digest": "sha256:aaa", "platform": { "os": "linux", "architecture": "amd64" } },
    { "digest": "sha256:bbb", "platform": { "os": "linux", "architecture": "arm64" } },
    { "digest": "sha256:ccc", "platform": { "os": "unknown", "architecture": "unknown" } },
    { "digest": "sha256:ddd", "platform": { "os": "unknown", "architecture": "unknown" } }
  ]
}
```

Produces: `DOCKER_MANIFEST_ATTESTATIONS`

### An amd64-only image

Emulated or refused on an arm64 machine, and the failure looks like the application

```
{
  "manifests": [
    { "digest": "sha256:a", "platform": { "os": "linux", "architecture": "amd64" } }
  ]
}
```

Produces: `DOCKER_MANIFEST_NO_ARM64`

## Common mistakes

### Treating unknown/unknown entries as corruption

**Why it goes wrong.** They are BuildKit attestations. Time goes into investigating a registry problem that does not exist.

**Instead.** Filter on the platform. Use --provenance=false if a downstream tool cannot skip them.

### Pinning a deployment to a per-platform digest

**Why it goes wrong.** It locks the deployment to one architecture, so the same manifest fails on a differently shaped node.

**Instead.** Pin the index digest, which keeps the platform selection.

### Comparing the manifest size to docker images

**Why it goes wrong.** One is compressed and transferred, the other extracted and on disk. They are measuring different things.

**Instead.** Use the manifest total for pull time and cost, and the extracted size for disk planning.

## Others in Docker

- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.
- [Docker Image Config Viewer](https://www.cloudopstoolkit.com/docker-image-config-viewer.md): Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
