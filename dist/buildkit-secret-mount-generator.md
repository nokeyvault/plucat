# Docker BuildKit Secret Mount Generator

> ARG is in docker history forever. Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.

- Canonical page: https://www.cloudopstoolkit.com/buildkit-secret-mount-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A token as a build argument

Recorded in the image history, where anybody who can pull can read it

```
ARG NPM_TOKEN
RUN npm ci
```

Produces: `DOCKER_SECRET_ARG_IN_HISTORY`

### A key in an ENV

In the image config and in the environment of every container from it

```
ENV API_KEY=REPLACE_ME
RUN ./setup.sh
```

Produces: `DOCKER_SECRET_ENV_IN_IMAGE`

## Common mistakes

### Passing a token as a build ARG

**Why it goes wrong.** The value is recorded in the image metadata and docker history shows it to anybody who can pull the image. Removing the file it wrote changes nothing.

**Instead.** Use RUN --mount=type=secret and pass it with --secret at build time.

### Fixing the Dockerfile and not rotating the credential

**Why it goes wrong.** Images already pushed still carry the value in their history. The fix protects future builds only.

**Instead.** Rotate first, then rebuild. Treat anything already published as leaked.

### Writing the mounted secret to a file so a later step can use it

**Why it goes wrong.** That file is in the layer, which is exactly what the mount was avoiding.

**Instead.** Do the work that needs the credential inside the same RUN.

## Others in Docker

- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.
- [Docker -v to --mount Converter](https://www.cloudopstoolkit.com/docker-volume-mount-converter.md): Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.
- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.
- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
