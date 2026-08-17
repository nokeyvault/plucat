# Docker -v to --mount Converter

> -v invents missing directories. Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.

- Canonical page: https://www.cloudopstoolkit.com/docker-volume-mount-converter/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A bind mount

The one difference between the syntaxes, and the reason to prefer --mount

```
/srv/data:/var/lib/data
```

Produces: `DOCKER_MOUNT_BIND_CREATES_PATH`

### A path with no source

An anonymous volume with a random name that nothing will ever refer to

```
/var/lib/data
```

Produces: `DOCKER_MOUNT_ANONYMOUS`

### A relative path

Means three different things across run, --mount and Compose

```
./data:/var/lib/data
```

Produces: `DOCKER_MOUNT_RELATIVE_PATH`

## Common mistakes

### Using -v for a bind mount in a script

**Why it goes wrong.** A typo in the host path creates an empty root-owned directory rather than failing, so the container starts against no data and looks healthy.

**Instead.** Use --mount type=bind. It errors on a missing source, which is what you want from automation.

### Writing -v /var/lib/data with no source

**Why it goes wrong.** That is an anonymous volume with a random name. It survives the container, nothing references it, and it is invisible until docker system df shows the size.

**Instead.** Name it: -v myapp-data:/var/lib/data.

### Assuming a relative path means the same thing everywhere

**Why it goes wrong.** docker run resolves it against your shell's directory, --mount rejects it, and Compose resolves it against the compose file's directory.

**Instead.** Use absolute paths in anything scripted.

## Others in Docker

- [Docker BuildKit Cache Mount Generator](https://www.cloudopstoolkit.com/buildkit-cache-mount-generator.md): Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.
- [Docker BuildKit Secret Mount Generator](https://www.cloudopstoolkit.com/buildkit-secret-mount-generator.md): Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker CPU Limit Converter](https://www.cloudopstoolkit.com/docker-cpu-limit-converter.md): Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
