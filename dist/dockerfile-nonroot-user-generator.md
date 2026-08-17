# Dockerfile Non-Root USER Generator

> Numeric, or Kubernetes rejects it. Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.

- Canonical page: https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An Alpine base

adduser rather than useradd, and the USER line is numeric

```
FROM node:20-alpine
WORKDIR /app
```

Produces: `DOCKER_USER_NUMERIC_UID`

### A distroless base

Already has a nonroot user, and there is no shell to create one with

```
FROM gcr.io/distroless/static
```

Produces: `DOCKER_USER_DISTROLESS_NONROOT`

### A USER already present

Worth checking it is the last one, and after everything that writes to system paths

```
FROM debian:12
USER app
RUN apt-get install -y curl
```

Produces: `DOCKER_USER_ALREADY_PRESENT`

## Common mistakes

### Writing USER appuser rather than USER 10001

**Why it goes wrong.** Kubernetes needs a number to enforce runAsNonRoot and rejects the pod when it sees a name. The name also fails on a base with no /etc/passwd.

**Instead.** Use the numeric form. Create the named user as well if it helps readability.

### Copying files before switching user

**Why it goes wrong.** They are owned by root, so the application cannot write where it needs to and fails at run time in a container that built cleanly.

**Instead.** Use COPY --chown=UID:GID rather than a RUN chown, which duplicates every file into a new layer.

### Putting the USER line near the top

**Why it goes wrong.** Everything below it runs as that user, so the package installs fail on permissions.

**Instead.** Put it after the installs and the copies, near the end.

## Others in Docker

- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [Dockerfile Multi-Stage Build Analyzer](https://www.cloudopstoolkit.com/dockerfile-multi-stage-analyzer.md): Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.
- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.
- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
