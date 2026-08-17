# Docker HEALTHCHECK Generator

> Docker does nothing when it fails. Generate a Docker HEALTHCHECK with the time-to-unhealthy worked out, and see why plain Docker never restarts an unhealthy container.

- Canonical page: https://www.cloudopstoolkit.com/docker-healthcheck-generator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A thirty second interval with three retries

Ninety seconds before anything notices, and Docker does nothing when it does

```
port: 8080
path: /healthz
interval: 30s
retries: 3
```

Produces: `DOCKER_HC_DOES_NOT_RESTART`

### A distroless base

No shell and no curl, so a conventional check is permanently failing

```
FROM gcr.io/distroless/static:nonroot
EXPOSE 8080
```

Produces: `DOCKER_HC_NO_CURL_IN_IMAGE`

### No start period

Boot failures count against the retries, so a slow starter never becomes healthy

```
port: 3000
interval: 10s
retries: 3
```

Produces: `DOCKER_HC_NO_START_PERIOD`

## Common mistakes

### Expecting an unhealthy container to be restarted

**Why it goes wrong.** Plain Docker records the state and does nothing. A restart policy only reacts to the process exiting, and an unhealthy container has not exited.

**Instead.** Use the state for visibility and for Compose's depends_on. Anything that acts on it has to be Swarm, an orchestrator or a watcher you run.

### Leaving the start period at zero

**Why it goes wrong.** Failures while the application is still booting count against the retries, so a slow starter is marked unhealthy before it has ever been ready.

**Instead.** Set --start-period comfortably longer than the slowest cold start.

### Using curl in a check on a distroless or Alpine base

**Why it goes wrong.** The binary is not there. The check exits 127, which counts as a failure, so the container is permanently unhealthy.

**Instead.** Use the language runtime already in the image, or copy in a small static health binary.

## Others in Docker

- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.
- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker OCI Image Labels Generator](https://www.cloudopstoolkit.com/oci-image-labels-generator.md): Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.
- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.
- [Docker BuildKit Secret Mount Generator](https://www.cloudopstoolkit.com/buildkit-secret-mount-generator.md): Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
