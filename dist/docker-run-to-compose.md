# Docker Run to Compose Converter

> Some flags have no equivalent. Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.

- Canonical page: https://www.cloudopstoolkit.com/docker-run-to-compose/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A typical detached run

The -d does not carry across, and a restart policy is added

```
docker run -d --name web -p 8080:80 -e NODE_ENV=production -v /srv/data:/data nginx:alpine
```

Produces: `DOCKER_RUN2COMPOSE_INVOCATION_FLAGS`

### A credential on the command line

Transient in shell history, permanent in a committed file

```
docker run -d --name api -e API_KEY=REPLACE_ME myapp:1
```

Produces: `DOCKER_RUN2COMPOSE_SECRET_IN_FILE`

### A privileged container

Carries across, and converting is a good moment to find out what it actually needed

```
docker run --privileged --name agent myagent:1
```

Produces: `DOCKER_RUN2COMPOSE_PRIVILEGED`

## Common mistakes

### Carrying -it and --rm into the compose file

**Why it goes wrong.** They describe the invocation. --rm has no equivalent, and stdin_open with tty on an ordinary service is noise that occasionally changes behaviour.

**Instead.** Drop them. Use docker compose up -d to detach.

### Leaving the service with no restart policy

**Why it goes wrong.** docker run defaults to no restart, so a compose service converted verbatim stays down after any exit or reboot.

**Instead.** Add restart: unless-stopped unless it really is a one-off.

### Pasting -e values straight into the file

**Why it goes wrong.** A value that lived in shell history is now committed and shared with everyone who has the repository.

**Instead.** Use environment: ['API_KEY=${API_KEY}'] with a gitignored .env, or env_file.

## Others in Docker

- [Docker Compose to docker run Converter](https://www.cloudopstoolkit.com/compose-to-docker-run.md): Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.
- [Docker Compose Version Migrator](https://www.cloudopstoolkit.com/compose-version-migrator.md): Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.
- [Docker Compose Network and Port Viewer](https://www.cloudopstoolkit.com/compose-network-viewer.md): See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
