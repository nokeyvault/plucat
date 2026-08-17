# Docker CMD and ENTRYPOINT Tester

> Why docker stop takes ten seconds. See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.

- Canonical page: https://www.cloudopstoolkit.com/docker-cmd-entrypoint-tester/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Shell form

PID 1 is a shell, so docker stop waits the full grace period and then kills

```
CMD /app/server --port 8080
```

Produces: `DOCKER_SHELL_FORM_PID1`

### A shell ENTRYPOINT with a CMD

The CMD is thrown away entirely, and nothing says so

```
ENTRYPOINT /app/server
CMD ["--port", "8080"]
```

Produces: `DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD`

### Run arguments over a CMD

They replace the whole CMD rather than merging with it

```
ENTRYPOINT ["/app/server"]
CMD ["--port", "8080"]
docker run -d myimage --verbose
```

Produces: `DOCKER_RUN_ARGS_REPLACE_CMD`

## Common mistakes

### Using shell form for a long-running service

**Why it goes wrong.** PID 1 becomes /bin/sh, which does not forward SIGTERM. Every stop waits the full grace period and ends in SIGKILL, so no shutdown handler ever runs.

**Instead.** Use exec form: ENTRYPOINT ["/app/server"]. If a shell is genuinely needed, exec through it so your process replaces the shell.

### Pairing a shell-form ENTRYPOINT with a CMD

**Why it goes wrong.** CMD is only appended to an exec-form ENTRYPOINT. In shell form it is discarded, so the defaults you wrote are never used and nobody is told.

**Instead.** Put the ENTRYPOINT in exec form, then CMD becomes its default arguments as intended.

### Putting flags that must always apply in the CMD

**Why it goes wrong.** Any argument on docker run replaces the whole CMD, so all the defaults disappear at once.

**Instead.** Keep required flags in the ENTRYPOINT and use CMD only for things a caller should be able to change.

## Others in Docker

- [Docker .dockerignore Pattern Tester](https://www.cloudopstoolkit.com/dockerignore-pattern-tester.md): Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.
- [Docker Port Mapping Tester](https://www.cloudopstoolkit.com/docker-port-mapping-tester.md): Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.
- [Docker Compose Interpolation Tester](https://www.cloudopstoolkit.com/compose-variable-interpolation-tester.md): Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.
- [Docker Environment Variable Precedence Tester](https://www.cloudopstoolkit.com/docker-env-precedence-tester.md): Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
