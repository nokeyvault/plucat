# Docker Compose to docker run Converter

> Names stop resolving. Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.

- Canonical page: https://www.cloudopstoolkit.com/compose-to-docker-run/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two services with a dependency

The network is not automatic, and depends_on has no flag

```
services:
  web:
    image: nginx:alpine
    ports:
      - "8080:80"
    depends_on:
      db:
        condition: service_healthy
  db:
    image: postgres:16
```

Produces: `COMPOSE2RUN_NO_DEPENDS_ON`

### A relative bind mount

Means a different directory once it is on a command line

```
services:
  app:
    image: myapp
    volumes:
      - "./data:/data"
```

Produces: `COMPOSE2RUN_RELATIVE_PATHS_MOVE`

## Common mistakes

### Running the containers without creating a network

**Why it goes wrong.** The default bridge provides no DNS, so a service referring to another by name gets a resolution failure that looks like the other container is down.

**Instead.** docker network create, then --network on every container.

### Expecting depends_on ordering to carry across

**Why it goes wrong.** There is no flag for it. Running the commands in order reproduces the short form, and nothing reproduces a health condition.

**Instead.** Run them in order, and make the application retry its connections.

### Copying relative volume paths straight across

**Why it goes wrong.** Compose resolves them against the compose file; docker run resolves them against your shell's directory, and -v creates the missing path rather than failing.

**Instead.** Make them absolute before running the commands.

## Others in Docker

- [Docker Run to Compose Converter](https://www.cloudopstoolkit.com/docker-run-to-compose.md): Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Compose Version Migrator](https://www.cloudopstoolkit.com/compose-version-migrator.md): Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.
- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
