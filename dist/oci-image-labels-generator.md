# Docker OCI Image Labels Generator

> One of them actually does something. Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.

- Canonical page: https://www.cloudopstoolkit.com/oci-image-labels-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### No source given

The one label that changes behaviour, and it is missing

```
title: myapp
description: An app
source: 
```

Produces: `DOCKER_OCI_NO_SOURCE`

### A free-text licence

Silently ignored by every tool that reads the label

```
licenses: Apache 2.0 with exceptions
source: https://github.com/acme/widget
```

Produces: `DOCKER_OCI_LICENSE_NOT_SPDX`

## Common mistakes

### Omitting org.opencontainers.image.source when publishing to GHCR

**Why it goes wrong.** The package is not linked to the repository, so it has no README, no source link, and does not follow the repository's visibility settings.

**Instead.** Set it to the repository URL exactly.

### Hard-coding the revision or the build date

**Why it goes wrong.** They are wrong from the second build on, and a wrong revision sends whoever is debugging to the wrong commit.

**Instead.** Pass them as build args and set the labels from those.

### Putting the build-arg labels near the top of the Dockerfile

**Why it goes wrong.** They change on every build, so every layer below them is rebuilt every time.

**Instead.** Put them last, after everything that should stay cached.

## Others in Docker

- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Docker Image Config Viewer](https://www.cloudopstoolkit.com/docker-image-config-viewer.md): Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.
- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.
- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
