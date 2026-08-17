# Docker BuildKit Cache Mount Generator

> apt deletes the cache you just mounted. Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.

- Canonical page: https://www.cloudopstoolkit.com/buildkit-cache-mount-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An apt install

The mount needs two extra lines first, or it catches nothing

```
RUN apt-get update && apt-get install -y build-essential
```

Produces: `DOCKER_CACHE_APT_CLEAN`

### A pip install with --no-cache-dir

The flag and the mount are opposites, and the flag wins

```
RUN pip install --no-cache-dir -r requirements.txt
```

Produces: `DOCKER_CACHE_FLAG_CONFLICT`

### An npm install

Straightforward, and the cache still lives in the builder rather than the image

```
RUN npm ci
```

Produces: `DOCKER_CACHE_NOT_IN_IMAGE`

## Common mistakes

### Adding an apt cache mount without removing docker-clean

**Why it goes wrong.** The base image deletes the downloaded packages after every install, so the mount holds nothing and every build downloads the same .debs again. Nothing reports it.

**Instead.** Remove /etc/apt/apt.conf.d/docker-clean and set Keep-Downloaded-Packages first.

### Measuring the speed-up locally and expecting it in CI

**Why it goes wrong.** The cache lives in the builder. An ephemeral runner has no builder from last time, so it starts cold on every job.

**Instead.** Use a persistent builder, or export the cache with --cache-to and --cache-from.

### Leaving --no-cache-dir on the install command

**Why it goes wrong.** That flag exists to keep the cache out of the layer. With a mount it just prevents anything being cached at all.

**Instead.** Remove it when you add the mount. The two are solving the same problem in opposite ways.

## Others in Docker

- [Docker BuildKit Secret Mount Generator](https://www.cloudopstoolkit.com/buildkit-secret-mount-generator.md): Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.
- [Docker -v to --mount Converter](https://www.cloudopstoolkit.com/docker-volume-mount-converter.md): Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.
- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.
- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
