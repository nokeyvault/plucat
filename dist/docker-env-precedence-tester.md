# Docker Environment Variable Precedence Tester

> Your shell does not reach the container. Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.

- Canonical page: https://www.cloudopstoolkit.com/docker-env-precedence-tester/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Three layered sources

environment: wins, and the Dockerfile value is only the floor

```
dockerfile: ENV PORT=8080
env_file: PORT=9090
environment: PORT=3000
```

Produces: `COMPOSE_ENV_FILE_LOSES_TO_ENVIRONMENT`

### A variable set in your shell

Reaches nothing, and the Dockerfile default is what the container gets

```
shell: API_KEY=fromshell
dockerfile: ENV API_KEY=default
```

Produces: `COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH`

## Common mistakes

### Exporting a variable in your shell and expecting the container to see it

**Why it goes wrong.** Containers do not inherit the shell's environment. Compose reads it only for interpolating the compose file.

**Instead.** Pass it explicitly with a bare key: environment: [API_KEY].

### Putting a value in a shared env_file to override a service's environment:

**Why it goes wrong.** environment: is more specific, so it always wins. The env_file value is simply ignored.

**Instead.** Remove it from whichever place should not own it, so there is one source to check.

### Putting a credential in a Dockerfile ENV

**Why it goes wrong.** It is baked into the image metadata and readable with docker history by anybody who can pull the image.

**Instead.** Pass it at run time, and use a build secret mount if it is needed during the build.

## Others in Docker

- [Docker .dockerignore Pattern Tester](https://www.cloudopstoolkit.com/dockerignore-pattern-tester.md): Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.
- [Docker CMD and ENTRYPOINT Tester](https://www.cloudopstoolkit.com/docker-cmd-entrypoint-tester.md): See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.
- [Docker Port Mapping Tester](https://www.cloudopstoolkit.com/docker-port-mapping-tester.md): Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.
- [Docker Compose Interpolation Tester](https://www.cloudopstoolkit.com/compose-variable-interpolation-tester.md): Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
