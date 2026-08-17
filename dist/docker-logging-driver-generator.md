# Docker Logging Driver Generator

> json-file never rotates. Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.

- Canonical page: https://www.cloudopstoolkit.com/docker-logging-driver-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The default with nothing set

No rotation at all, and the disk it fills is the one the daemon needs

```
json-file
```

Produces: `DOCKER_LOG_NO_ROTATION`

### A collector-shipping driver

Blocks the application when the collector is unreachable, unless async is on

```
fluentd
```

Produces: `DOCKER_LOG_DRIVER_FLUENTD`

### Rotation configured

Capped, and the cap is per container rather than per host

```
json-file
max-size: 50m
max-file: 5
```

Produces: `DOCKER_LOG_CAP_IS_PER_CONTAINER`

## Common mistakes

### Leaving json-file at its defaults

**Why it goes wrong.** There is no rotation. The logs grow until the Docker partition is full, at which point the daemon itself stops working rather than just that container.

**Instead.** Set max-size and max-file in /etc/docker/daemon.json so it applies to everything, then recreate the containers.

### Emptying a log file to reclaim disk

**Why it goes wrong.** The container holds the file open, so the space is not released until the process closes it or the container is removed.

**Instead.** Recreate the container, or restart the daemon after fixing the rotation settings.

### Setting the driver in daemon.json and expecting running containers to change

**Why it goes wrong.** The configuration is fixed when a container is created. Restarting changes nothing.

**Instead.** docker compose up -d --force-recreate, and verify with docker inspect.

## Others in Docker

- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.
- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.
- [Docker BuildKit Secret Mount Generator](https://www.cloudopstoolkit.com/buildkit-secret-mount-generator.md): Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.
- [Docker HEALTHCHECK Generator](https://www.cloudopstoolkit.com/docker-healthcheck-generator.md): Generate a Docker HEALTHCHECK with the time-to-unhealthy worked out, and see why plain Docker never restarts an unhealthy container.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
