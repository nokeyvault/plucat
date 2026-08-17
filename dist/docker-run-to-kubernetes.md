# docker run to Kubernetes YAML

> And the flags that have no equivalent. Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.

- Canonical page: https://www.cloudopstoolkit.com/docker-run-to-kubernetes/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### --privileged with a host mount

The flags that translate into a pod nobody should apply

```
docker run -d --privileged -p 8080:80 -v /:/host nginx:latest
```

Produces: `DOCKER_PRIVILEGED`

### A secret in -e

An environment value that belongs in a Secret, and the restart policy that has no direct equivalent

```
docker run -e DB_PASSWORD=hunter2 --restart always myapp:1.2
```

Produces: `DOCKER_ENV_SECRET`

## Common mistakes

### Translating -v / to a hostPath volume

**Why it goes wrong.** It works and it gives the pod the node's filesystem. Anything that escapes the container owns the node.

**Instead.** Use a PersistentVolumeClaim, or a ConfigMap for configuration. A hostPath is a last resort with a written reason.

### Expecting --restart always to map to something

**Why it goes wrong.** Kubernetes restartPolicy has no direct equivalent, because restarting is what a Deployment does by default. The flag has no meaning in a manifest.

**Instead.** Drop it. A Deployment restarts failed containers already.

### Keeping -p host:container as a hostPort

**Why it goes wrong.** hostPort binds the node's port and limits the pod to one replica per node, which is almost never what was meant.

**Instead.** Use a Service. NodePort or LoadBalancer depending on how it should be reached.

## Others in Docker

- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.
- [Docker Run to Compose Converter](https://www.cloudopstoolkit.com/docker-run-to-compose.md): Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker -v to --mount Converter](https://www.cloudopstoolkit.com/docker-volume-mount-converter.md): Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.
- [Docker CPU Limit Converter](https://www.cloudopstoolkit.com/docker-cpu-limit-converter.md): Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
