# Dockerfile Multi-Stage Build Analyzer

> Which stages reach the image. Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.

- Canonical page: https://www.cloudopstoolkit.com/dockerfile-multi-stage-analyzer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A misspelled stage name

Docker reads the target as an image and fails at the pull, so the error mentions the registry rather than the typo

```
FROM golang:1.22 AS builder
RUN go build -o /app .

FROM alpine
COPY --from=bulider /app /app
```

Produces: `DOCKER_COPY_FROM_UNKNOWN`

### A stage nothing uses

BuildKit skips it, so it is dead weight in the file rather than wasted build time

```
FROM alpine AS used
RUN touch /a

FROM alpine AS orphan
RUN touch /b

FROM alpine
COPY --from=used /a /a
```

Produces: `DOCKER_STAGE_UNREACHABLE`

### A build token in the builder stage

It is not in the final image and it is in the build cache, and --target on that stage hands it over

```
FROM alpine AS builder
ENV NPM_TOKEN=REPLACE_ME
RUN npm ci

FROM alpine
COPY --from=builder /app /app
```

Produces: `DOCKER_SECRET_IN_BUILDER`

## Common mistakes

### Debugging a misspelled stage name as a registry problem

**Why it goes wrong.** Docker reads an unrecognised --from target as an image reference, so the error is a failed pull. The credentials are fine and the stage name is wrong.

**Instead.** Check the --from target against the AS aliases in the file before touching anything to do with the registry.

### Assuming a discarded stage makes a build secret safe

**Why it goes wrong.** The value is genuinely absent from the final image and genuinely present in the build cache layer, and --target on that stage produces a runnable image containing it.

**Instead.** Use RUN --mount=type=secret. It keeps the value out of every layer rather than relying on the layer being thrown away.

### Deleting an unused stage without checking CI

**Why it goes wrong.** A stage nothing copies from may still be the --target of a test or lint job, which no part of the Dockerfile records.

**Instead.** Grep the pipeline for --target before deleting, and leave a comment on any stage that exists only for CI.

## Others in Docker

- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Docker Build Context Analyzer](https://www.cloudopstoolkit.com/docker-build-context-analyzer.md): Find what is making a Docker build context large. Everything in it is sent to the daemon before the first instruction, whether or not it is copied.
- [Docker History Analyzer](https://www.cloudopstoolkit.com/docker-history-analyzer.md): Read docker history output to find which layer added the size, and why deleting the files in a later layer made no difference.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
