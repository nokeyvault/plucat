# Docker Command Explainer

> Which flags hand over the host. Paste a docker run command and get every flag explained, with the ones that give a container control of the host called out.

- Canonical page: https://www.cloudopstoolkit.com/docker-command-explainer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A monitoring agent

The socket mount and --privileged together are root on the host with extra steps

```
docker run -d --name agent -v /var/run/docker.sock:/var/run/docker.sock --privileged myagent:1
```

Produces: `DOCKER_EXPLAIN_SOCKET_MOUNT`

### Host networking

-p stops doing anything, and loopback-only services become reachable

```
docker run -d --network host --name proxy nginx
```

Produces: `DOCKER_EXPLAIN_NETWORK_HOST`

### An ordinary command

Every flag explained, and nothing that hands over the host

```
docker run -d --name web -p 8080:80 -v /srv:/data nginx:alpine
```

Produces: `undefined`

## Common mistakes

### Mounting the Docker socket read-only and calling it safe

**Why it goes wrong.** It is a socket, not a file. Read-only does not stop a write, and a write is an API call that can start a privileged container.

**Instead.** Use a socket proxy that allows only the specific API calls needed.

### Using --privileged to fix a permissions error

**Why it goes wrong.** It grants every capability and disables the security profiles, when the problem is usually one capability or one device.

**Instead.** Find the specific need with --cap-add or --device, and start from --cap-drop=ALL.

### Putting a docker flag after the image name

**Why it goes wrong.** Everything after the image is passed to the container's process, so the flag never reaches Docker and appears to be ignored.

**Instead.** Put every docker flag before the image name.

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
