# Dockerignore Validator

> It is not .gitignore. Check a .dockerignore file: negation ordering, the leading slash that does nothing, and the entries that keep your build context small.

- Canonical page: https://www.cloudopstoolkit.com/dockerignore-validator/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A negation above its exclusion

Order decides the result, so this line does nothing where it is

```
.git
node_modules
!secrets/public.pem
secrets/
```

Produces: `DOCKERIGNORE_NEGATION_NO_MATCH`

### A leading slash copied from .gitignore

It is stripped before matching, so it is not the anchor it looks like

```
.git
node_modules
/dist
```

Produces: `DOCKERIGNORE_LEADING_SLASH`

### A catch-all with re-includes

Valid and deliberate, and it excludes the Dockerfile too, which BuildKit honours

```
.git
*
!src
!package.json
!package-lock.json
```

Produces: `DOCKERIGNORE_EXCLUDES_DOCKERFILE`

## Common mistakes

### Carrying a .gitignore across unchanged

**Why it goes wrong.** The leading-slash anchor stops meaning anything, and negations start working where git ignored them, so the file quietly sends or withholds different things than it reads like.

**Instead.** Write .dockerignore for the build context. Keep it short, since a build needs far less than a checkout.

### Putting a negation above the exclusion it undoes

**Why it goes wrong.** Last match wins, so a negation only does work when an exclusion above it matched the same path. Above it, the line does nothing at all.

**Instead.** Order it exclusion first, negation second, and read the file top to bottom as a sequence rather than a set.

### Leaving .git out of the file

**Why it goes wrong.** The whole history uploads to the daemon on every build, before the first instruction runs, which reads as a slow build rather than a large context.

**Instead.** Add .git as the first line.

## Others in Docker

- [Docker .dockerignore Pattern Tester](https://www.cloudopstoolkit.com/dockerignore-pattern-tester.md): Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
