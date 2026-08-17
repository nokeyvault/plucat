# Docker .dockerignore Pattern Tester

> *.log does not match logs/app.log. Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.

- Canonical page: https://www.cloudopstoolkit.com/dockerignore-pattern-tester/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A star with no slash

Matches at the top level only, which is the opposite of .gitignore

```
node_modules
*.log
---
app.log
logs/app.log
```

Produces: `DOCKERIGNORE_STAR_DOES_NOT_RECURSE`

### Brace expansion

Matched literally, so the pattern excludes nothing at all

```
*.{log,tmp}
---
app.log
app.tmp
```

Produces: `DOCKERIGNORE_NO_BRACE_EXPANSION`

### A re-inclusion under an excluded directory

Works here, unlike in .gitignore, because the last match wins

```
secrets/
!secrets/public.pem
---
secrets/private.key
secrets/public.pem
```

Produces: `DOCKERIGNORE_LAST_MATCH_WINS`

## Common mistakes

### Copying a .gitignore across unchanged

**Why it goes wrong.** A single star does not cross a slash in .dockerignore, so patterns that matched at any depth in git now match only at the top level, and files you expected to be excluded are uploaded.

**Instead.** Prefix them with **/ where you meant any depth.

### Using brace expansion

**Why it goes wrong.** Docker matches the braces literally. The pattern excludes nothing and looks correct in every other context.

**Instead.** Write one line per alternative.

### Putting a negation above the exclusion it undoes

**Why it goes wrong.** The last matching pattern wins, so a negation only does work when an exclusion above it matched the same path.

**Instead.** Order it exclusion first, negation second.

## Others in Docker

- [Dockerignore Validator](https://www.cloudopstoolkit.com/dockerignore-validator.md): Check a .dockerignore file: negation ordering, the leading slash that does nothing, and the entries that keep your build context small.
- [Docker CMD and ENTRYPOINT Tester](https://www.cloudopstoolkit.com/docker-cmd-entrypoint-tester.md): See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.
- [Docker Port Mapping Tester](https://www.cloudopstoolkit.com/docker-port-mapping-tester.md): Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.
- [Docker Compose Interpolation Tester](https://www.cloudopstoolkit.com/compose-variable-interpolation-tester.md): Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.
- [Docker Environment Variable Precedence Tester](https://www.cloudopstoolkit.com/docker-env-precedence-tester.md): Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
