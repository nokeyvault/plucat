# Docker Port Mapping Tester

> -p reaches past your firewall. Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.

- Canonical page: https://www.cloudopstoolkit.com/docker-port-mapping-tester/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A mapping on every interface

Reachable from the network even with a default-deny host firewall

```
8080:80
```

Produces: `DOCKER_PORT_BYPASSES_FIREWALL`

### A single number

That is the container port, and the host side is chosen at random

```
80
```

Produces: `DOCKER_PORT_RANDOM_HOST`

### localhost by name

Resolved at container start, and on an IPv6-first host that means IPv6 only

```
localhost:8080:80
```

Produces: `DOCKER_PORT_LOCALHOST_LITERAL`

## Common mistakes

### Publishing a database with -p 5432:5432 on a public host

**Why it goes wrong.** It binds every interface and Docker's rules are consulted before the host firewall's, so the port is reachable from the internet even with a default-deny policy.

**Instead.** Bind it: -p 127.0.0.1:5432:5432. If it must be reachable, put the restriction in the DOCKER-USER chain.

### Writing -p 80 and expecting port 80 on the host

**Why it goes wrong.** A single number is the container port. Docker assigns a random host port, which changes on every run.

**Instead.** Write 80:80.

### Relying on EXPOSE to publish a port

**Why it goes wrong.** EXPOSE is documentation. It opens nothing, so the container is not reachable until something passes -p or -P.

**Instead.** Publish with -p, and keep EXPOSE for describing the image.

## Others in Docker

- [Docker .dockerignore Pattern Tester](https://www.cloudopstoolkit.com/dockerignore-pattern-tester.md): Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.
- [Docker CMD and ENTRYPOINT Tester](https://www.cloudopstoolkit.com/docker-cmd-entrypoint-tester.md): See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.
- [Docker Compose Interpolation Tester](https://www.cloudopstoolkit.com/compose-variable-interpolation-tester.md): Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.
- [Docker Environment Variable Precedence Tester](https://www.cloudopstoolkit.com/docker-env-precedence-tester.md): Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
