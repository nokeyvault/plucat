# Docker Restart Policy Simulator

> The backoff resets after ten seconds. See when Docker will restart a container, how the backoff grows, and why a container that survives ten seconds never backs off at all.

- Canonical page: https://www.cloudopstoolkit.com/docker-restart-policy-simulator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A container that survives twelve seconds

The backoff resets, so the crash loop never slows down

```
always
12s
```

Produces: `DOCKER_RESTART_COUNTER_RESET`

### The always policy

Comes back after a reboot even if you stopped it deliberately

```
always
```

Produces: `DOCKER_RESTART_ALWAYS_IGNORES_STOP`

### on-failure with no number

Retries forever, which is always with an exception for a clean exit

```
on-failure
```

Produces: `DOCKER_RESTART_ON_FAILURE_UNBOUNDED`

## Common mistakes

### Using always when you mean unless-stopped

**Why it goes wrong.** always brings the container back after a reboot even if you stopped it deliberately, which is the opposite of what stopping it meant.

**Instead.** Use unless-stopped for anything you might want to stop by hand.

### Assuming the backoff will slow down a crash loop

**Why it goes wrong.** The counter resets after ten seconds of uptime, so a container that runs for twelve seconds and dies restarts every twelve seconds at full speed forever.

**Instead.** Fix the crash. If it must be bounded, use on-failure:N, which counts regardless of uptime.

### Expecting a restart policy to handle a hung process

**Why it goes wrong.** It only reacts to the process exiting. A deadlocked container never exits, so it is never restarted.

**Instead.** Add a HEALTHCHECK for visibility, and something that acts on it if a restart is what you need.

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
