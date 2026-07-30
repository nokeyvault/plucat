# Docker tools

The Docker candidate list with measured status. The most fully client-side
set so far: almost nothing here needs a network call, and the few rows that
would have are paste-driven instead.

**Registry APIs are not reachable from a browser.** Docker Hub's token and
manifest endpoints send no permissive CORS headers, so any tool that wanted
to fetch a manifest or real layer sizes would work for some registries and
mysteriously fail on Hub. Every such row takes pasted CLI output instead,
which keeps the zero-network-calls promise intact and is the more honest
design regardless.

**Dockerfile parsing wants `dockerfile-ast`** (rcjsuen), the parser behind
the Docker language server. It gives instruction ranges, flags and heredocs,
and handles line continuations and `# syntax=` directives. Hand-rolling this
goes wrong quickly.

**Three rows already exist**, two of which the brief did not flag. See the
notes on those rows before building anything near them.

**/docker-run-to-kubernetes/ is live and is not a row here.** It belongs to
the Kubernetes set by output format, so the count above excludes it.

**35 done, 50 ready to build, 1 blocked on a decision, 0 declined, 86 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

### Converters (1 of 12 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | docker run to Docker Compose | `/docker-run-to-compose/` | Built 2026-07-30 on the EXISTING docker-run.ts parser |
| done | Docker Compose to docker run | `/compose-to-docker-run/` | Built 2026-07-30. Emits the network Compose would have created |
| **done** | Docker Compose to Kubernetes | `/docker-compose-to-kubernetes/` | already built. The brief listed this as planned; it shipped earlier and is live |
| pending | Dockerfile to Docker Compose scaffold | `/dockerfile-to-compose/` |  |
| pending | Compose to Buildx bake file | `/compose-to-buildx-bake/` | **Waiting on** the hcl2json WASM wrapper, which Terraform needs too. Build it once, in whichever set is built first, and reuse |
| pending | Shell form to exec form (CMD/ENTRYPOINT) | `/dockerfile-shell-exec-form-converter/` | pairs with the CMD/ENTRYPOINT tester and the PID 1 page. Shell form means PID 1 is /bin/sh -c, which is the root of most "my container ignores SIGTERM" reports |
| done | -v to --mount syntax converter | `/docker-volume-mount-converter/` | Built 2026-07-30 |
| pending | .env to Compose environment: | `/env-to-compose-environment/` |  |
| done | CPU limit converter (--cpus to quota/period/shares) | `/docker-cpu-limit-converter/` | Built 2026-07-30. --cpus=1.5 is sugar for --cpu-quota=150000 --cpu-period=100000. --cpu-shares is a relative weight, default 1024, meaningful only under contention. Say so on the page: a lot of people read it as a limit |
| pending | Memory unit converter (b/k/m/g) | `/docker-memory-unit-converter/` |  |
| done | Compose version migrator (v2/v3 to compose-spec) | `/compose-version-migrator/` | Built 2026-07-30 |
| done | Multi-stage build analyzer | `/dockerfile-multi-stage-analyzer/` | Built 2026-07-30 on the EXISTING `dockerfile.ts` parser. Stage graph, reachability, `--from` resolution |
| done | .dockerignore validator | `/dockerignore-validator/` | Built 2026-07-30. Negation ordering, the no-op leading slash, context-size entries |
| pending | Multi-stage build refactorer | `/dockerfile-multistage-converter/` |  |

### Encoders / Decoders (1 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Container image reference parser | `/container-image-reference-parser/` | ALREADY BUILT under this slug, not the proposed docker-image-reference-parser. The brief called this the sleeper hit of the set and did not know it existed. Do not build a second page: audit the existing one for the two rules that matter (first component is a registry host only if it contains . or : or is exactly localhost, and repo path components are lowercase only) and extend it if either is missing |
| pending | .dockerconfigjson encoder / decoder | `/dockerconfigjson-decoder/` | **Decision needed.** overlaps /kubernetes-image-pull-secret-generator/, which already generates this and explains the index.docker.io/v1/ and leading-dot traps. The brief's own guidance is one canonical page with cross-links rather than two thin duplicates. Recommend extending that page to decode as well as generate and linking it from the Docker hub, which makes this row a change to an existing tool rather than a new slug |
| done | Image manifest viewer (paste JSON) | `/docker-manifest-viewer/` | Built 2026-07-30. Leads with the unknown/unknown attestation entries. paste-only by necessity. Docker Hub's manifest and token endpoints send no permissive CORS headers, so a browser cannot fetch them. Ask for docker manifest inspect output |
| done | Image config / history decoder | `/docker-image-config-viewer/` | Built 2026-07-30. Env reported by NAME only |
| pending | Digest verifier (sha256 of pasted content) | `/docker-digest-verifier/` | crypto.subtle.digest, no dependency. Needs a secure context, which HTTPS already provides |
| done | Registry bearer token decoder (scope claims) | `/docker-registry-token-decoder/` | Built 2026-07-30 |
| done | Compose interpolation tester (${VAR:-default}) | `/compose-variable-interpolation-tester/` | Built 2026-07-30 |

### Generators (0 of 16 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Dockerfile generator (by language/runtime) | `/dockerfile-generator/` |  |
| pending | Docker Compose generator | `/docker-compose-generator/` | cross-link with /kafka-docker-compose-generator/, which is the Kafka-specific KRaft one. Different enough to keep separate, close enough that neither should pretend the other does not exist |
| pending | Multi-stage Dockerfile generator | `/multistage-dockerfile-generator/` |  |
| pending | .dockerignore generator | `/dockerignore-generator/` |  |
| done | HEALTHCHECK generator | `/docker-healthcheck-generator/` | Built 2026-07-30. Leads with Docker taking no action on unhealthy |
| done | Non-root user directive generator | `/dockerfile-nonroot-user-generator/` | Built 2026-07-30. Numeric USER, per base family |
| done | BuildKit cache mount generator | `/buildkit-cache-mount-generator/` | Built 2026-07-30. Emits the docker-clean prelude, without which an apt cache mount does nothing |
| done | Build secret mount generator | `/buildkit-secret-mount-generator/` | Built 2026-07-30 |
| done | OCI label generator (org.opencontainers.image.*) | `/oci-image-labels-generator/` | Built 2026-07-30 |
| pending | daemon.json generator | `/docker-daemon-json-generator/` |  |
| done | Logging driver config generator | `/docker-logging-driver-generator/` | Built 2026-07-30. Leads with json-file not rotating |
| pending | Registry mirror / proxy config generator | `/docker-registry-mirror-generator/` |  |
| pending | Compose healthcheck + depends_on generator | `/compose-depends-on-generator/` |  |
| pending | Compose profiles generator | `/compose-profiles-generator/` |  |
| pending | Buildx bake file generator | `/buildx-bake-generator/` | **Waiting on** the hcl2json WASM wrapper |
| pending | Docker network config generator | `/docker-network-generator/` |  |

### Validators / Linters (1 of 8 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Dockerfile linter (hadolint-style rules) | `/dockerfile-linter/` | ALREADY BUILT and live. Not flagged in the brief. Check its rule coverage against hadolint before treating this row as finished |
| pending | Dockerfile security linter | `/dockerfile-security-linter/` | distinct from the linter above: root user, :latest, secrets in ENV. Keep the rule sets separate so neither page buries the other's findings |
| pending | Compose file validator (schema) | `/docker-compose-validator/` | Needs `ajv`, **approved 2026-07-27**. Run npm i first |
| pending | Image tag / repository name validator | `/docker-image-name-validator/` | tags are [\w][\w.-]{0,127}; repo path components are lowercase only. A capital letter is the classic error |
| pending | Container name validator | `/docker-container-name-validator/` |  |
| pending | Deprecated instruction checker (MAINTAINER, ADD vs COPY) | `/dockerfile-deprecation-checker/` |  |
| pending | Layer cache efficiency analyzer | `/dockerfile-cache-analyzer/` |  |
| pending | .dockerignore coverage checker | `/dockerignore-coverage-checker/` |  |

### Calculators / Planners (0 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Image size estimator (base + layers) | `/docker-image-size-calculator/` |  |
| pending | Base image size comparator (alpine/slim/distroless) | `/docker-base-image-comparison/` | curated dated dataset, refreshed periodically, never a live lookup. Label it with the capture date on the page |
| pending | Layer count and squash impact calculator | `/docker-layer-calculator/` |  |
| pending | Build time / cache hit estimator | `/docker-build-time-calculator/` |  |
| done | Container memory limit planner | `/docker-memory-limit-calculator/` | Built 2026-07-30. Leads with --memory-swap defaulting to double |
| pending | CPU shares to effective CPU calculator | `/docker-cpu-shares-calculator/` |  |
| done | Docker network subnet calculator | `/docker-network-subnet-calculator/` | Built 2026-07-30. 31 networks by default, and the 172.17/16 collision |
| done | Registry storage cost estimator | `/docker-registry-storage-calculator/` | Built 2026-07-30. Counts shared layers once |
| done | Pull rate limit planner (Hub anonymous vs authenticated) | `/docker-hub-rate-limit-calculator/` | Built 2026-07-30 with a DATED figures table |

### Viewers / Analyzers (0 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Dockerfile layer visualizer | `/dockerfile-layer-visualizer/` |  |
| pending | Compose service dependency graph | `/compose-dependency-graph/` | uses the in-house DiagramGraph primitive built for Kafka |
| done | Compose network / port map viewer | `/compose-network-viewer/` | Built 2026-07-30 |
| pending | Dockerfile diff | `/dockerfile-diff/` | the ManifestDiff component again |
| pending | Compose file diff | `/docker-compose-diff/` | the ManifestDiff component again |
| done | Compose override merge previewer (-f a -f b) | `/compose-override-merge-previewer/` | Built 2026-07-30. the strongest row in the set. Merge semantics are per-key: scalars replace, mappings merge, sequences differ by field. Transcribe the spec's merge section into a table and drive the previewer off it rather than inferring. Real daily pain point with no good browser tool |
| done | Image history analyzer (paste docker history) | `/docker-history-analyzer/` | Built 2026-07-30 |
| done | Build context size analyzer (paste file list) | `/docker-build-context-analyzer/` | Built 2026-07-30 |
| pending | Volume and bind mount map viewer | `/docker-volume-map-viewer/` |  |

### Testers / Builders (0 of 10 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | .dockerignore pattern tester | `/dockerignore-pattern-tester/` | Built 2026-07-30. Own implementation of Go filepath.Match plus ** and !, with the divergences stated. minimatch diverges on leading /, ** depth and exception ordering. Port the ~200 lines or state the divergences, same honesty caveat as the JSONPath and Java-regex testers |
| done | CMD / ENTRYPOINT interaction tester | `/docker-cmd-entrypoint-tester/` | Built 2026-07-30. Leads with PID 1 and SIGTERM. the whole value is the 2x2 of shell vs exec form crossed with the override rules: run args replace CMD but append to ENTRYPOINT, and shell-form ENTRYPOINT swallows CMD entirely. Render the final argv and say whether PID 1 will be /bin/sh -c |
| done | Port publishing syntax tester (-p forms) | `/docker-port-mapping-tester/` | Built 2026-07-30. Leads with the DOCKER iptables chain |
| done | Restart policy simulator (backoff timing) | `/docker-restart-policy-simulator/` | Built 2026-07-30, with the ten second counter reset |
| done | Env var precedence tester (ENV vs -e vs env_file) | `/docker-env-precedence-tester/` | Built 2026-07-30. Leads with the shell not reaching the container |
| pending | docker run command builder | `/docker-run-command-builder/` | the CLI-builder template again |
| pending | docker build / buildx command builder | `/docker-build-command-builder/` | the CLI-builder template again |
| pending | docker compose command builder | `/docker-compose-command-builder/` | the CLI-builder template again |
| done | Docker CLI flag explainer (paste a command) | `/docker-command-explainer/` | Built 2026-07-30 on the EXISTING docker-run.ts parser |
| pending | Registry path builder (ECR/GCR/GHCR/ACR) | `/container-registry-path-builder/` |  |

### Reference pages (0 of 13 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| done | Container exit code reference | `/docker-exit-code-reference/` | Built 2026-07-30 as a LOOKUP tool rather than a reference page. 125 daemon/CLI failure, 126 found but not executable, 127 not found, 128+n signal. 137 SIGKILL usually OOM, 139 SIGSEGV, 143 SIGTERM. Link 137 to the OOMKilled guide |
| pending | Dockerfile instruction reference | `/dockerfile-instruction-reference/` |  |
| pending | Compose file reference (compose-spec keys) | `/docker-compose-file-reference/` |  |
| pending | Docker CLI cheat sheet | `/docker-cli-cheat-sheet/` |  |
| pending | Compose CLI cheat sheet | `/docker-compose-cheat-sheet/` |  |
| pending | ADD vs COPY explained | `/dockerfile-add-vs-copy/` |  |
| pending | CMD vs ENTRYPOINT explained | `/docker-cmd-vs-entrypoint/` |  |
| pending | Bind mount vs volume vs tmpfs | `/docker-volumes-vs-bind-mounts/` |  |
| pending | Docker network driver reference | `/docker-network-drivers/` |  |
| pending | PID 1 and signal handling guide | `/docker-pid-1-signal-handling/` |  |
| pending | OOMKilled troubleshooting guide | `/docker-oomkilled-guide/` |  |
| pending | Build cache invalidation guide | `/docker-build-cache-guide/` |  |
| pending | Base image selection guide | `/docker-base-image-guide/` |  |
