# Docker Build Context Analyzer

> All of it uploads before anything runs. Find what is making a Docker build context large. Everything in it is sent to the daemon before the first instruction, whether or not it is copied.

- Canonical page: https://www.cloudopstoolkit.com/docker-build-context-analyzer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A repository with history and dependencies

Both uploaded on every build, and neither is needed in the image

```
200M	./.git
50M	./node_modules
5M	./src
1M	./package.json
```

Produces: `DOCKER_CONTEXT_GIT_DIRECTORY`

### A clean context

Still uploaded in full before the first instruction runs

```
4M	./src/app.js
1M	./src/vendor.js
1M	./package.json
```

Produces: `DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS`

## Common mistakes

### Leaving .git out of .dockerignore

**Why it goes wrong.** The entire repository history is uploaded on every build and is never used. It is usually the largest thing in the context.

**Instead.** Add .git. It is the single highest-value line in that file.

### Blaming a slow build on the network or the registry

**Why it goes wrong.** The pause before the first instruction is the context upload, which happens locally and has nothing to do with either.

**Instead.** Read what the context actually contains before optimising anything else.

### Building from a subdirectory to shrink the context

**Why it goes wrong.** The context is the path you pass, not the Dockerfile's location, so this changes nothing.

**Instead.** Use .dockerignore, which is the only lever.

## Others in Docker

- [Docker History Analyzer](https://www.cloudopstoolkit.com/docker-history-analyzer.md): Read docker history output to find which layer added the size, and why deleting the files in a later layer made no difference.
- [Dockerfile Multi-Stage Build Analyzer](https://www.cloudopstoolkit.com/dockerfile-multi-stage-analyzer.md): Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
