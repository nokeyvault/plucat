# Docker Image Config Viewer

> Anyone who can pull can read your Env. Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.

- Canonical page: https://www.cloudopstoolkit.com/docker-image-config-viewer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A token in the environment

Reported by name only, and readable by anybody who can pull the image

```
{
  "config": {
    "User": "app",
    "Env": ["PATH=/usr/bin", "NPM_TOKEN=REPLACE_ME"]
  },
  "rootfs": { "diff_ids": ["sha256:aaa"] }
}
```

Produces: `DOCKER_CONFIG_SECRET_IN_ENV`

### An empty User

Which means root, not a default user

```
{
  "config": { "User": "", "Env": [] },
  "rootfs": { "diff_ids": ["sha256:aaa"] }
}
```

Produces: `DOCKER_CONFIG_RUNS_AS_ROOT`

## Common mistakes

### Putting a credential in an ENV because the image is private

**Why it goes wrong.** Private means fewer people can pull it, not none. Everybody who can pull can read the config, and the value is also in every container's environment.

**Instead.** Pass it at run time, or use a build secret mount if it is only needed during the build.

### Comparing diff_ids to the manifest's layer digests

**Why it goes wrong.** One is uncompressed and the other compressed, so they never match. It looks exactly like a tampered image.

**Instead.** Compare diff_ids with diff_ids and manifest digests with manifest digests.

### Leaving User unset because the app does not need root

**Why it goes wrong.** An unset User is root. The container runs as root whether or not the application wants to.

**Instead.** Add a USER instruction after the steps that need write access to system paths.

## Others in Docker

- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.
- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.
- [Docker Image Manifest Viewer](https://www.cloudopstoolkit.com/docker-manifest-viewer.md): Read a Docker or OCI image manifest: which platforms it covers, and why the unknown/unknown entries are attestations rather than faults.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
