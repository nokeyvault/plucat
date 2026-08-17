# Docker Compose to Kubernetes

> And why depends_on has no equivalent. Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.

- Canonical page: https://www.cloudopstoolkit.com/docker-compose-to-kubernetes/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### privileged: true

A container with full host access, which has no safe Kubernetes equivalent

```
services:
  web:
    image: nginx:latest
    privileged: true
    ports:
      - "80:80"
```

Produces: `COMPOSE_PRIVILEGED`

### A password in environment

A value that must become a Secret rather than being copied into the manifest

```
services:
  db:
    image: postgres
    environment:
      POSTGRES_PASSWORD: hunter2
```

Produces: `COMPOSE_ENV_SECRET`

## Common mistakes

### Expecting privileged: true to translate

**Why it goes wrong.** There is no safe equivalent. The nearest Kubernetes setting is securityContext.privileged, which grants the same full host access and most clusters block it by policy.

**Instead.** Work out which capability was actually needed and grant only that.

### Copying environment values straight into a manifest

**Why it goes wrong.** A password in Compose becomes a password in a Deployment, in version control, visible to anyone with get on the namespace.

**Instead.** Move it to a Secret and reference it with secretKeyRef.

### Assuming depends_on becomes ordering

**Why it goes wrong.** Kubernetes has no equivalent. Pods start in parallel and a dependency that is not ready produces crash loops until it is.

**Instead.** Use readiness probes and let the application retry, or an init container that waits.

## Others in Docker

- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker -v to --mount Converter](https://www.cloudopstoolkit.com/docker-volume-mount-converter.md): Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.
- [Docker CPU Limit Converter](https://www.cloudopstoolkit.com/docker-cpu-limit-converter.md): Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.
- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.
- [Docker Compose Version Migrator](https://www.cloudopstoolkit.com/compose-version-migrator.md): Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
