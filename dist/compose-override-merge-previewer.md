# Docker Compose Override Merge Previewer

> An override can add a port, never remove one. See what docker compose -f a.yml -f b.yml produces. Some lists are appended and some are replaced, in the same merge.

- Canonical page: https://www.cloudopstoolkit.com/compose-override-merge-previewer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two port lists

Appended, so the override adds a port and cannot take the first one away

```
services:
  web:
    image: myapp
    ports:
      - "8080:80"
---
services:
  web:
    ports:
      - "9090:80"
```

Produces: `COMPOSE_MERGE_LISTS_ARE_APPENDED`

### Two commands

Replaced wholesale, which is the opposite of how ports behaves

```
services:
  web:
    image: myapp
    command: ["serve", "--port", "80"]
---
services:
  web:
    command: ["debug"]
```

Produces: `COMPOSE_MERGE_COMMAND_IS_REPLACED`

### The same host port twice

What appending produces, and the error looks like something else holding the port

```
services:
  web:
    ports:
      - "8080:80"
---
services:
  web:
    ports:
      - "8080:3000"
```

Produces: `COMPOSE_MERGE_DUPLICATE_PORT`

## Common mistakes

### Writing an override to stop publishing a port

**Why it goes wrong.** ports is appended, so the result publishes both. There is no syntax for removing an entry.

**Instead.** Take the port out of the base file and add it in the overrides that want it.

### Expecting command to append like ports does

**Why it goes wrong.** command, entrypoint and healthcheck are replaced entirely, even though they are written as lists.

**Instead.** Write the whole command in the override. Nothing from the base carries over.

### Keeping override files in a subdirectory

**Why it goes wrong.** Relative paths resolve against the first file's directory, so a build context written relative to the override points somewhere that does not exist.

**Instead.** Keep them beside the base file, use absolute paths, or pass --project-directory.

## Others in Docker

- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.
- [Docker Compose Version Migrator](https://www.cloudopstoolkit.com/compose-version-migrator.md): Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.
- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.
- [Docker Run to Compose Converter](https://www.cloudopstoolkit.com/docker-run-to-compose.md): Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
