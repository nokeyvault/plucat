# Docker Compose Version Migrator

> version: is obsolete now. Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.

- Canonical page: https://www.cloudopstoolkit.com/compose-version-migrator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A 3.8 file with the usual legacy

The version key, a fixed container name, and a depends_on that does not wait for readiness

```
version: "3.8"
services:
  web:
    image: nginx
    container_name: my-web
    depends_on:
      - db
  db:
    image: postgres:16
```

Produces: `COMPOSE_VERSION_KEY_OBSOLETE`

### Swarm keys outside Swarm

replicas is silently ignored, and deploy.resources is not

```
services:
  web:
    image: nginx
    deploy:
      replicas: 3
```

Produces: `COMPOSE_DEPLOY_IS_MOSTLY_SWARM`

## Common mistakes

### Keeping the version key to be safe

**Why it goes wrong.** It selects nothing and produces a warning on every command, which is how teams learn to ignore Compose's warnings.

**Instead.** Delete it. Nothing else changes.

### Using the short depends_on and expecting readiness

**Why it goes wrong.** It waits for the container to start, not for the service to accept connections, so the dependent starts too early and exits.

**Instead.** Use the long form with condition: service_healthy, and give the dependency a healthcheck.

### Setting replicas under deploy without Swarm

**Why it goes wrong.** docker compose up ignores it silently, so the file says three and one runs.

**Instead.** Use --scale on the command line, or accept one. deploy.resources is the only subkey Compose honours.

## Others in Docker

- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.
- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.
- [Docker Run to Compose Converter](https://www.cloudopstoolkit.com/docker-run-to-compose.md): Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.
- [Docker Compose Interpolation Tester](https://www.cloudopstoolkit.com/compose-variable-interpolation-tester.md): Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
