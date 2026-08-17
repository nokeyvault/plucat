# Docker Compose Interpolation Tester

> An unset variable is an empty string. Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.

- Canonical page: https://www.cloudopstoolkit.com/compose-variable-interpolation-tester/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An unset variable

Becomes an empty string, and the error you get is about the image name

```
---
image: myapp:${TAG}
```

Produces: `COMPOSE_INTERP_UNSET_IS_EMPTY`

### An empty value with the dash form

Set but empty counts as set, so the default is skipped

```
TAG=
---
image: myapp:${TAG-latest}
```

Produces: `COMPOSE_INTERP_DASH_VS_COLON_DASH`

### A required variable

Compose stops with your message rather than starting something wrong

```
---
image: myapp:${TAG:?TAG must be set}
```

Produces: `COMPOSE_INTERP_REQUIRED_MISSING`

## Common mistakes

### Relying on a variable being set without a default or a required marker

**Why it goes wrong.** Compose warns and substitutes an empty string, so the failure appears somewhere else and the warning is off-screen by then.

**Instead.** Use ${VAR:-default} where a default makes sense and ${VAR:?message} where it does not.

### Using ${VAR-default} and finding the default ignored

**Why it goes wrong.** Without the colon the default applies only when the variable is unset. An .env line reading VAR= sets it to empty, which counts as set.

**Instead.** Use ${VAR:-default}, which treats empty and unset the same.

### Expecting .env to populate the container's environment

**Why it goes wrong.** It fills in ${ } in the compose file. Nothing from it reaches the container on its own.

**Instead.** Add the variable under environment: or point env_file: at the file.

## Others in Docker

- [Docker .dockerignore Pattern Tester](https://www.cloudopstoolkit.com/dockerignore-pattern-tester.md): Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.
- [Docker CMD and ENTRYPOINT Tester](https://www.cloudopstoolkit.com/docker-cmd-entrypoint-tester.md): See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.
- [Docker Port Mapping Tester](https://www.cloudopstoolkit.com/docker-port-mapping-tester.md): Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.
- [Docker Environment Variable Precedence Tester](https://www.cloudopstoolkit.com/docker-env-precedence-tester.md): Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
