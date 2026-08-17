# Docker Exit Code Explainer

> 137 is two different problems. Look up a Docker container exit code. 137 is either the OOM killer or a stop timeout, and docker inspect is the only thing that tells them apart.

- Canonical page: https://www.cloudopstoolkit.com/docker-exit-code-reference/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The one everybody arrives with

SIGKILL, from either the OOM killer or a stop timeout, and they need different fixes

```
137
```

Produces: `DOCKER_EXIT_137`

### A clean stop

SIGTERM, handled properly. This is what a correct shutdown looks like

```
143
```

Produces: `DOCKER_EXIT_143`

### Found but not executable

Three likely causes, and none of them is a missing file

```
126
```

Produces: `DOCKER_EXIT_126`

## Common mistakes

### Treating every 137 as an out-of-memory problem

**Why it goes wrong.** It is SIGKILL, which is also what docker stop sends after the grace period. Raising the memory limit for a shutdown problem changes nothing.

**Instead.** Check docker inspect --format '{{.State.OOMKilled}}' first. False means the process is ignoring SIGTERM.

### Looking in the container logs after a 125

**Why it goes wrong.** No container was created, so there are no logs. The error is on the output of the run command itself.

**Instead.** Read the command's own output. It names the flag or the conflict.

### Reading 126 as a missing file

**Why it goes wrong.** The file was found. It could not be executed, which is usually a missing execute bit, Windows line endings, or a shebang naming an interpreter the image does not have.

**Instead.** chmod +x in the Dockerfile, check the line endings, and confirm the interpreter exists.

## Others in Docker

- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Logging Driver Generator](https://www.cloudopstoolkit.com/docker-logging-driver-generator.md): Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
