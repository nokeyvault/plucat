# Docker History Analyzer

> The rm did not save anything. Read docker history output to find which layer added the size, and why deleting the files in a later layer made no difference.

- Canonical page: https://www.cloudopstoolkit.com/docker-history-analyzer/
- Category: Docker
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An install followed by a cleanup

Two layers, both kept, and the second saved nothing at all

```
IMAGE      CREATED       CREATED BY                                    SIZE
abc123     2 days ago    /bin/sh -c apt-get install -y build-essential  280MB
<missing>  2 days ago    /bin/sh -c rm -rf /var/lib/apt/lists/*        0B
<missing>  2 days ago    /bin/sh -c #(nop) COPY dir:abc in /app        12MB
```

Produces: `DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK`

### A build argument in the history

Readable by anybody who can pull, and reported here by name only

```
<missing>  1 day ago   |1 NPM_TOKEN=REPLACE_ME /bin/sh -c npm ci   40MB
```

Produces: `DOCKER_HISTORY_SECRET`

## Common mistakes

### Adding a cleanup RUN to shrink an image

**Why it goes wrong.** The files are already in an earlier layer. The cleanup adds a layer recording deletions and changes the download size not at all.

**Instead.** Do the install and the cleanup in one RUN joined with &&, or use a multi-stage build.

### Reading <missing> as a problem

**Why it goes wrong.** It is what every pulled image looks like below the top layer, because parent ids are not transferred by a pull.

**Instead.** Ignore it. Build locally if you need the intermediate ids for something.

### Comparing history sizes to the registry's numbers

**Why it goes wrong.** History is extracted size and the registry reports compressed blobs. They measure different things.

**Instead.** Use history for disk and the manifest for pull time.

## Others in Docker

- [Docker Build Context Analyzer](https://www.cloudopstoolkit.com/docker-build-context-analyzer.md): Find what is making a Docker build context large. Everything in it is sent to the daemon before the first instruction, whether or not it is copied.
- [Dockerfile Multi-Stage Build Analyzer](https://www.cloudopstoolkit.com/dockerfile-multi-stage-analyzer.md): Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.
- [Docker Container Image Reference Parser](https://www.cloudopstoolkit.com/container-image-reference-parser.md): Break an image reference into registry, namespace, repository, tag and digest, fully qualified.
- [Dockerfile Linter](https://www.cloudopstoolkit.com/dockerfile-linter.md): Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.
- [docker run to Kubernetes YAML](https://www.cloudopstoolkit.com/docker-run-to-kubernetes.md): Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
