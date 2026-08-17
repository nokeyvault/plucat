# Docker Registry Token Decoder

> Check the scope before the credentials. Decode a Docker registry bearer token and see exactly which repositories and actions it grants, without sending it anywhere.

- Canonical page: https://www.cloudopstoolkit.com/docker-registry-token-decoder/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A push token

Push means it can replace a tag, which is enough to change what gets deployed

```
{"token":"eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJjaS1ib3QiLCJhY2Nlc3MiOlt7InR5cGUiOiJyZXBvc2l0b3J5IiwibmFtZSI6ImFjbWUvYXBwIiwiYWN0aW9ucyI6WyJwdWxsIiwicHVzaCJdfV19.sig"}
```

Produces: `DOCKER_TOKEN_ALLOWS_PUSH`

### An anonymous token

Rate limited per source IP, which a shared CI pool exhausts collectively

```
eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIiLCJhY2Nlc3MiOlt7InR5cGUiOiJyZXBvc2l0b3J5IiwibmFtZSI6ImxpYnJhcnkvYWxwaW5lIiwiYWN0aW9ucyI6WyJwdWxsIl19XX0.sig
```

Produces: `DOCKER_TOKEN_ANONYMOUS`

## Common mistakes

### Re-checking credentials after a failed pull

**Why it goes wrong.** A 401 is authentication and a 403 is scope. If a token was issued at all, the credentials worked and the problem is what it grants.

**Instead.** Decode it and compare the access claims against the repository you are pulling.

### Pulling public images anonymously in CI

**Why it goes wrong.** The anonymous rate limit is counted per source IP, so a shared runner pool exhausts it collectively and pulls start failing for everybody.

**Instead.** Authenticate even for public images. The limit is then per account and much higher.

### Pasting a token into an issue to ask for help

**Why it goes wrong.** It is a working credential until it expires, and issue trackers keep history and send email.

**Instead.** Paste the decoded claims instead. Nothing in them is secret.

## Related, and why

| Tool | Why |
|---|---|
| [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md) | if the token is not a registry one, because that reads any JWT and does not try to interpret scopes |

## Others in Docker

- [Docker Registry Storage Calculator](https://www.cloudopstoolkit.com/docker-registry-storage-calculator.md): Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.
- [Docker Compose to Kubernetes](https://www.cloudopstoolkit.com/docker-compose-to-kubernetes.md): Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
