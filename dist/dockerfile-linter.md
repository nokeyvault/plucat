# Dockerfile Linter

> What this image will do to you later. Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.

- Canonical page: https://www.cloudopstoolkit.com/dockerfile-linter/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A secret baked into the image

ENV values are in the image layers forever, readable by anyone who can pull it

```
FROM alpine:3.19
ENV AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI
CMD ["/bin/sh"]
```

Produces: `DOCKER_SECRET_IN_IMAGE`

### :latest and root

An unpinned base and no USER, which is the default state of most first-draft Dockerfiles

```
FROM node:latest
RUN npm install
CMD npm start
```

Produces: `DOCKER_UNPINNED_BASE`

## Common mistakes

### Putting a credential in ENV or ARG

**Why it goes wrong.** Both end up in the image layers and in `docker history`. Deleting the file in a later layer does not remove it, because layers are additive.

**Instead.** Use BuildKit secret mounts for build time, and inject runtime values from the orchestrator.

### Using :latest as a base

**Why it goes wrong.** The build is not reproducible, and a rebuild months later can pull a different major version. It also defeats any image scanning that pins to a digest.

**Instead.** Pin to a specific tag, and to a digest where the registry supports it.

### Leaving the container running as root

**Why it goes wrong.** Without a USER directive the process is root inside the container, which matters the moment a volume is mounted or a kernel escape exists.

**Instead.** Create a user and switch to it before CMD.

## Others in Docker

- [Dockerfile Non-Root USER Generator](https://www.cloudopstoolkit.com/dockerfile-nonroot-user-generator.md): Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.
- [Dockerfile Multi-Stage Build Analyzer](https://www.cloudopstoolkit.com/dockerfile-multi-stage-analyzer.md): Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
