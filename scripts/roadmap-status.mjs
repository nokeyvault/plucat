// Regenerates KAFKA.md and KUBERNETES.md from the actual state of the tree.
//
//   node scripts/roadmap-status.mjs
//
// Why this is a script and not two hand-written files: every hand-kept status
// list in this repo has been wrong. TOOLS-ROADMAP.md said "Built (50)" while 67
// existed, its Tier A table said "Six shipped" while twelve were built, and the
// engine README documented an x509 harness that had been deleted. A strikethrough
// has to be added by hand and nothing complains when it is not.
//
// So the ONLY status signal here is measured: does `src/pages/<slug>.astro`
// exist, and does the registry carry the slug. The planned lists below are the
// only hand-maintained part, because a tool nobody has thought of yet cannot be
// derived from anything.
//
// Run it after adding or removing a tool. It is not part of the build.

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const pagesDir = join(root, "src", "pages");
const registrySrc = readFileSync(join(root, "src", "data", "tools.ts"), "utf8");

const pageExists = (slug) => existsSync(join(pagesDir, `${slug}.astro`));

// Registry slugs with their status, read textually so this script needs no
// TypeScript toolchain and cannot break the build.
const registry = new Map();
for (const m of registrySrc.matchAll(
  /slug:\s*"([a-z0-9-]+)"[\s\S]*?status:\s*"(live|soon)"[\s\S]*?category:\s*"([a-z]+)"/g,
)) {
  registry.set(m[1], { status: m[2], category: m[3] });
}

// A tool is DONE when it has a page and a live registry entry. Those two drifting
// apart is a real failure this repo has already had: six registry entries were
// marked live with no page file, so the hub and sitemap linked to nothing.
const statusOf = (slug) => {
  const page = pageExists(slug);
  const entry = registry.get(slug);
  if (page && entry?.status === "live") return "done";
  if (page && !entry) return "page-no-entry";
  if (!page && entry?.status === "live") return "entry-no-page";
  if (entry?.status === "soon") return "soon";
  return "pending";
};

const MARK = {
  done: "done",
  pending: "pending",
  soon: "in progress on site",
  "page-no-entry": "BROKEN: page exists, no registry entry",
  "entry-no-page": "BROKEN: registry says live, no page (404)",
};

// --- the planned lists, the only hand-maintained data here -------------------

// Field meanings are documented above `tally`. In short: `dep` is a dependency
// already approved, `decided` and `declined` record the calls taken on
// 2026-07-27, `blockedOn` waits on other work in this repo, and `conflict` is the
// only one that still needs an owner decision.
const KAFKA = [
  ["Converters", [
    ["Avro to JSON converter", "avro-to-json-converter", {
      note: "shipped 2026-07-29 as the Avro JSON converter, both directions. The Avro JSON encoding differs from plain JSON in exactly one thing, union wrapping, and that is what the console producer rejects a hand-written line for. Binary decoding is the separate row below",
    }],
    ["Avro schema to sample JSON data", "avro-schema-to-sample-data", {
      note: "built 2026-07-29 without avsc. The schema model, the binary codec and Confluent's resolution rules are hand-written in `avro-schema.ts`, `avro-binary.ts` and `avro-compat.ts`, because the compatibility checker needed them written by hand whatever else was imported. See the Avro entry under the judgement calls in the engine README",
    }],
    ["JSON to Avro schema inferrer", "json-to-avro-schema", {}],
    ["JSON Schema to Avro converter", "json-schema-to-avro", {}],
    ["Protobuf to JSON converter", "protobuf-to-json-converter", { dep: "protobufjs" }],
    ["Protobuf to Avro schema", "protobuf-to-avro-schema", { dep: "protobufjs" }],
    [".properties to YAML converter", "kafka-properties-to-yaml", {}],
    ["Kafka config to Strimzi CRD", "kafka-config-to-strimzi", {}],
    ["Kafka config to Docker Compose (KRaft)", "kafka-docker-compose-generator", {}],
    ["ZooKeeper to KRaft config migrator", "zookeeper-to-kraft-converter", {}],
    ["Kafka timestamp converter", "kafka-timestamp-converter", {}],
    ["Retention unit converter", "kafka-unit-converter", {
      note: "shipped 2026-07-28 as the unit converter, covering durations and sizes together. Kafka expresses one concept in ms, minutes and hours depending on the setting, and the wrong-unit cases are flagged rather than only converted",
    }],
  ]],
  ["Encoders and decoders", [
    ["Message payload decoder (base64/hex)", "kafka-message-decoder", {}],
    ["Confluent wire format decoder", "confluent-wire-format-decoder", {}],
    ["Avro binary decoder", "avro-binary-decoder", {
      note: "hand-written codec. Avro binary carries no type information, so the wrong schema decodes rather than failing: the leftover byte count is the verdict",
    }],
    ["Protobuf binary decoder", "protobuf-binary-decoder", { dep: "protobufjs" }],
    ["Record header viewer", "kafka-record-header-viewer", {}],
    ["JAAS config decoder and formatter", "kafka-jaas-config-decoder", {}],
    ["OAuth bearer token decoder", "kafka-oauth-token-decoder", {}],
    ["CRC32C checksum calculator", "kafka-crc32c-calculator", {}],
  ]],
  ["Generators", [
    ["Producer config generator", "kafka-producer-config-generator", {}],
    ["Consumer config generator", "kafka-consumer-config-generator", {}],
    ["Topic config generator", "kafka-topic-config-generator", {}],
    ["Broker and KRaft config generator", "kafka-broker-config-generator", {}],
    ["client.properties generator (SASL/SSL)", "kafka-client-properties-generator", {}],
    ["SASL/SCRAM JAAS generator", "kafka-sasl-jaas-generator", {
      decided: "BUILD credential-free: emit a `${file:...}` FileConfigProvider reference plus the keytool and openssl commands, never a password",
    }],
    ["mTLS keystore/truststore config generator", "kafka-mtls-config-generator", {
      decided: "BUILD credential-free, same approach as the JAAS generator",
    }],
    ["ACL generator (kafka-acls.sh)", "kafka-acl-generator", {}],
    ["Quota config generator", "kafka-quota-generator", {}],
    ["Partition reassignment JSON generator", "kafka-reassignment-json-generator", {}],
    ["Connect worker config generator", "kafka-connect-worker-generator", {
      note: "not on the original list and added because the worker config is where Connect security actually goes wrong: it needs the same block unprefixed, with a producer prefix and with a consumer prefix, and setting only the first gives a worker that starts and fails every task",
    }],
    ["Connect source config generator", "kafka-connect-source-generator", {}],
    ["Connect sink config generator", "kafka-connect-sink-generator", {}],
    ["Connect SMT builder", "kafka-connect-smt-builder", {}],
    ["MirrorMaker 2 config generator", "mirrormaker2-config-generator", {}],
    ["Schema Registry config generator", "schema-registry-config-generator", {}],
    ["Kafka Streams config generator", "kafka-streams-config-generator", {}],
    ["Strimzi KafkaTopic and KafkaUser generator", "strimzi-resource-generator", {}],
    ["Exactly-once config generator", "kafka-exactly-once-config-generator", {}],
  ]],
  ["Validators and linters", [
    ["Topic name validator", "kafka-topic-name-validator", {}],
    ["Consumer group id validator", "kafka-group-id-validator", {
      note: "may fold into the topic name validator rather than being a thin second page",
    }],
    ["Avro schema validator", "avro-schema-validator", {
      note: "built 2026-07-29 without avsc. The schema model, the binary codec and Confluent's resolution rules are hand-written in `avro-schema.ts`, `avro-binary.ts` and `avro-compat.ts`, because the compatibility checker needed them written by hand whatever else was imported. See the Avro entry under the judgement calls in the engine README",
    }],
    ["Schema compatibility checker", "schema-compatibility-checker", {
      note: "shipped 2026-07-29, and it was the reason the whole Avro group is hand-written: avsc does not implement Confluent's resolution rules at all, so they were written from the specification. All seven levels including the transitive ones, with the path into the schema the registry leaves out",
    }],
    ["Producer config linter", "kafka-producer-config-linter", {}],
    ["Consumer config linter", "kafka-consumer-config-linter", {}],
    ["Replication safety checker", "kafka-replication-safety-checker", {}],
    ["Deprecated config checker by version", "kafka-config-upgrade-checker", {
      note: "shipped 2026-07-28 as the config upgrade checker, which is the same job stated as a question people ask: what breaks when I upgrade. Reads the versioned ConfigDef dataset, and separates the removals that are silently ignored from the ones that stop a broker booting",
    }],
    ["Connect config validator", "kafka-connect-config-validator", {}],
  ]],
  ["Calculators and planners", [
    ["Partition count calculator", "kafka-partition-calculator", {}],
    ["Disk and retention sizing calculator", "kafka-storage-calculator", {}],
    ["Cluster sizing calculator", "kafka-cluster-sizing-calculator", {}],
    ["Consumer lag to time-to-catch-up", "kafka-consumer-lag-calculator", {}],
    ["Throughput and bandwidth calculator", "kafka-throughput-calculator", {
      declined: "folded into the cluster sizing calculator on 2026-07-28, which already computes ingress, replication at RF-1, consumer egress, per-broker in and out, the NIC budget and which of network, disk or the replication floor binds. A second page over the same arithmetic is exactly the fragmentation this row's own earlier note warned about. Reopen if a genuinely distinct question turns up",
    }],
    ["Replication traffic calculator", "kafka-replication-traffic-calculator", {
      declined: "folded into the cluster sizing calculator on 2026-07-28, which returns replicationBytesPerSec and flags the cross-zone share. The money half is now the cost estimator, which prices that traffic at the visitor's own rates",
    }],
    ["Batch size and linger.ms tuning simulator", "kafka-batching-calculator", {}],
    ["Compression ratio comparator", "kafka-compression-comparison", {
      dep: "snappyjs, lz4js, fzstd. fflate dropped: native CompressionStream covers gzip",
    }],
    ["Segment and index sizing calculator", "kafka-segment-size-calculator", {}],
    ["Rebalance duration estimator", "kafka-rebalance-time-calculator", {}],
    ["Managed Kafka cost estimator", "kafka-cost-estimator", {
      decided: "BUILD bring-your-own-rates: no bundled price table, so nothing rots. The visitor enters their rates and the page shows what dominates",
    }],
  ]],
  ["Viewers and analyzers", [
    ["Partition assignment visualizer", "kafka-partition-assignment-visualizer", {}],
    ["Consumer group assignment visualizer", "kafka-consumer-assignment-visualizer", {}],
    ["Streams topology viewer", "kafka-streams-topology-viewer", {
      blockedOn: "the in-house DiagramGraph primitive, decided instead of elkjs. Serves this plus the Kubernetes topology visualizer",
    }],
    ["Connect pipeline visualizer", "kafka-connect-pipeline-visualizer", {
      blockedOn: "the in-house DiagramGraph primitive, decided instead of elkjs. Serves this plus the Kubernetes topology visualizer",
    }],
    ["Avro schema diff", "avro-schema-diff", {
      note: "shipped 2026-07-29. Pairs fields by name and states the direction each change breaks, which is a different traversal from the compatibility check and a different question",
    }],
    ["Kafka config diff", "kafka-config-diff", {}],
    ["Broker config explorer by version", "kafka-config-explorer", {
      note: "wants the versioned ConfigDef dataset",
    }],
    ["ACL permission matrix viewer", "kafka-acl-viewer", {}],
  ]],
  ["Testers and builders", [
    ["Partitioner calculator (murmur2)", "kafka-key-partition-mapper", {}],
    ["Topic regex subscription tester", "kafka-topic-regex-tester", {
      note: "Kafka uses Java regex and JS RegExp differs. Flag the mismatches rather than silently diverging, as the JSONPath tester does",
    }],
    ["Streams internal topic name predictor", "kafka-streams-topic-predictor", {}],
    ["kcat command builder", "kcat-command-builder", {
      decided: "BUILD as ONE page with a tool selector, covering all four commands. This row is that page",
    }],
    ["kafka-topics.sh command builder", "kafka-topics-command-builder", {
      declined: "folded into the single kcat command builder page, per the one-builder decision",
    }],
    ["kafka-consumer-groups.sh command builder", "kafka-consumer-groups-command-builder", {
      declined: "folded into the single kcat command builder page, per the one-builder decision",
    }],
    ["kafka-configs.sh command builder", "kafka-configs-command-builder", {
      declined: "folded into the single kcat command builder page, per the one-builder decision",
    }],
    ["ksqlDB query builder", "ksqldb-query-builder", {}],
    ["Connect SMT predicate tester", "kafka-smt-predicate-tester", {}],
  ]],
  ["Reference pages", [
    ["Protocol error code reference", "kafka-error-code-reference", {}],
    ["Common exception reference", "kafka-exception-reference", {}],
    ["Consumer rebalance troubleshooting guide", "kafka-rebalance-troubleshooting", {}],
    ["Consumer lag troubleshooting guide", "kafka-consumer-lag-troubleshooting", {}],
    ["JMX metrics reference", "kafka-jmx-metrics-reference", {}],
    ["Default config reference by version", "kafka-default-config-reference", {
      note: "wants the versioned ConfigDef dataset",
    }],
    ["Client and broker compatibility matrix", "kafka-version-compatibility-matrix", {}],
    ["CLI cheat sheet", "kafka-cli-cheat-sheet", {
      declined: "superseded by the single CLI command builder, which produces the exact command rather than a list to adapt",
    }],
    ["Delivery semantics explained", "kafka-delivery-semantics", {}],
  ]],
];

// Kubernetes: everything live is derived from the registry, so only the
// not-yet-built items need listing by hand.
const K8S_PENDING = [
  ["Tier B, agreed and unbuilt", [
    ["Node affinity tester", "kubernetes-node-affinity-tester", {}],
    ["Helm values.yaml diff", "helm-values-diff", {}],
    ["Well-known labels reference", "kubernetes-well-known-labels", {}],
    ["API version reference", "kubernetes-api-version-reference", {}],
    ["Pod and service CIDR calculator", "kubernetes-pod-service-cidr-calculator", {}],
  ]],
  ["Tier C, blocked on a recorded decision", [
    ["Secret encoder", "kubernetes-secret-encoder", {
      conflict: "DECIDED AGAINST. The Secret decoder deliberately does not encode",
    }],
    ["API version checker per target cluster", "kubernetes-api-version-checker", {
      conflict: "the FIELD-level half stays absent: megabytes of OpenAPI schema, and wrong about the visitor's cluster version. What shipped is the apiVersion and kind half, which is the part that breaks applies between releases. The slug said schema-validator until 2026-08-01 and now matches",
    }],
    ["Go template tester", "kubernetes-go-template-tester", {
      conflict: "needs Go templates plus Sprig, the same infeasibility that rules out Helm template rendering",
    }],
    ["Cluster cost estimator", "kubernetes-cluster-cost-estimator", {
      conflict: "requires a bundled price table, a documented trap in this project",
    }],
    ["kubectl cheat sheet", "kubectl-cheat-sheet", {
      conflict: "the official one dominates the query. Commodity",
    }],
    ["Kustomize build", "kustomize-build", {
      conflict: "only simple overlays are feasible, so it does not answer the question people have. No decision taken",
    }],
    ["Helm chart validator", "helm-chart-validator", {
      conflict: "linting cannot render templates, and the objection was about rendering. The Helm Chart Scaffold generator shipping does not resolve this",
    }],
  ]],
];

// --- rendering ---------------------------------------------------------------

// Field meanings, after the decisions of 2026-07-27:
//
//   dep        an APPROVED runtime dependency. Ready to build; install it first.
//   decided    was blocked on a decision, now resolved, with the resolution.
//   declined   will not be built, with the reason. Not pending work.
//   blockedOn  waiting on another piece of work in this repo, not on a decision.
//   conflict   still contradicts a recorded decision. Needs an owner call.
//   note       ordinary guidance, no blocker.
//
// Only `conflict` counts as blocked now. `declined` is counted separately so the
// pending number means what it says: work that is ready to start.
const tally = (groups) => {
  const counts = { done: 0, pending: 0, blocked: 0, declined: 0, broken: 0, total: 0 };
  for (const [, items] of groups) {
    for (const [, slug, meta] of items) {
      const s = statusOf(slug);
      counts.total += 1;
      if (s === "done") counts.done += 1;
      else if (s === "page-no-entry" || s === "entry-no-page") counts.broken += 1;
      else if (meta.declined) counts.declined += 1;
      else if (meta.conflict) counts.blocked += 1;
      else counts.pending += 1;
    }
  }
  return counts;
};

const renderGroups = (groups) => {
  const out = [];
  for (const [heading, items] of groups) {
    const done = items.filter(([, s]) => statusOf(s) === "done").length;
    out.push(`### ${heading} (${done} of ${items.length} done)`, "");
    out.push("| Status | Tool | Slug | Notes |", "|---|---|---|---|");
    for (const [name, slug, meta] of items) {
      const s = statusOf(slug);
      let note = "";
      if (meta.conflict) note = `**Decision needed.** ${meta.conflict}`;
      else if (meta.declined) note = `**Declined.** ${meta.declined}`;
      else if (meta.decided) note = `**Decided.** ${meta.decided}`;
      else if (meta.dep) note = `Needs \`${meta.dep}\`, **approved 2026-07-27**. Run npm i first`;
      else if (meta.blockedOn) note = `**Waiting on** ${meta.blockedOn}`;
      else if (meta.note) note = meta.note;
      const label =
        s === "done" ? "**done**" : meta.declined ? "declined" : MARK[s] ?? s;
      out.push(`| ${label} | ${name} | \`/${slug}/\` | ${note} |`);
    }
    out.push("");
  }
  return out;
};

const header = (title, intro, counts) => [
  `# ${title}`,
  "",
  ...intro,
  "",
  `**${counts.done} done, ${counts.pending} ready to build, ${counts.blocked} blocked on a decision, ${counts.declined} declined, ${counts.total} total.**` +
    (counts.broken ? ` **${counts.broken} BROKEN, see the table.**` : ""),
  "",
  "Status is measured, not typed: a tool counts as done only when",
  "`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.",
  "Anything where those two disagree is flagged BROKEN, because that combination",
  "has already shipped here once as six registry entries pointing at no page, so",
  "the hub and the sitemap linked to nothing.",
  "",
  "Regenerate rather than editing a row by hand:",
  "",
  "```bash",
  "node scripts/roadmap-status.mjs",
  "```",
  "",
];


// --- Docker ------------------------------------------------------------------
//
// Collisions found by cross-checking all 240 proposed slugs against the registry
// and the pages directory BEFORE any of this was written down. Four rows here
// already exist in some form, and two of them were not flagged in the brief.
const DOCKER = [
  ["Converters", [
    ["docker run to Docker Compose", "docker-run-to-compose", {}],
    ["Docker Compose to docker run", "compose-to-docker-run", {}],
    ["Docker Compose to Kubernetes", "docker-compose-to-kubernetes", {
      note: "already built. The brief listed this as planned; it shipped earlier and is live",
    }],
    ["Dockerfile to Docker Compose scaffold", "dockerfile-to-compose", {}],
    ["Compose to Buildx bake file", "compose-to-buildx-bake", {
      blockedOn: "the hcl2json WASM wrapper, which Terraform needs too. Build it once, in whichever set is built first, and reuse",
    }],
    ["Shell form to exec form (CMD/ENTRYPOINT)", "dockerfile-shell-exec-form-converter", {
      note: "pairs with the CMD/ENTRYPOINT tester and the PID 1 page. Shell form means PID 1 is /bin/sh -c, which is the root of most \"my container ignores SIGTERM\" reports",
    }],
    ["-v to --mount syntax converter", "docker-volume-mount-converter", {}],
    [".env to Compose environment:", "env-to-compose-environment", {}],
    ["CPU limit converter (--cpus to quota/period/shares)", "docker-cpu-limit-converter", {
      note: "--cpus=1.5 is sugar for --cpu-quota=150000 --cpu-period=100000. --cpu-shares is a relative weight, default 1024, meaningful only under contention. Say so on the page: a lot of people read it as a limit",
    }],
    ["Memory unit converter (b/k/m/g)", "docker-memory-unit-converter", {}],
    ["Compose version migrator (v2/v3 to compose-spec)", "compose-version-migrator", {}],
    ["Multi-stage build refactorer", "dockerfile-multistage-converter", {}],
  ]],
  ["Encoders / Decoders", [
    ["Container image reference parser", "container-image-reference-parser", {
      note: "ALREADY BUILT under this slug, not the proposed docker-image-reference-parser. The brief called this the sleeper hit of the set and did not know it existed. Do not build a second page: audit the existing one for the two rules that matter (first component is a registry host only if it contains . or : or is exactly localhost, and repo path components are lowercase only) and extend it if either is missing",
    }],
    [".dockerconfigjson encoder / decoder", "dockerconfigjson-decoder", {
      conflict: "overlaps /kubernetes-image-pull-secret-generator/, which already generates this and explains the index.docker.io/v1/ and leading-dot traps. The brief's own guidance is one canonical page with cross-links rather than two thin duplicates. Recommend extending that page to decode as well as generate and linking it from the Docker hub, which makes this row a change to an existing tool rather than a new slug",
    }],
    ["Image manifest viewer (paste JSON)", "docker-manifest-viewer", {
      note: "paste-only by necessity. Docker Hub's manifest and token endpoints send no permissive CORS headers, so a browser cannot fetch them. Ask for docker manifest inspect output",
    }],
    ["Image config / history decoder", "docker-image-config-viewer", {}],
    ["Digest verifier (sha256 of pasted content)", "docker-digest-verifier", {
      note: "crypto.subtle.digest, no dependency. Needs a secure context, which HTTPS already provides",
    }],
    ["Registry bearer token decoder (scope claims)", "docker-registry-token-decoder", {}],
    ["Compose interpolation tester (${VAR:-default})", "compose-variable-interpolation-tester", {}],
  ]],
  ["Generators", [
    ["Dockerfile generator (by language/runtime)", "dockerfile-generator", {}],
    ["Docker Compose generator", "docker-compose-generator", {
      note: "cross-link with /kafka-docker-compose-generator/, which is the Kafka-specific KRaft one. Different enough to keep separate, close enough that neither should pretend the other does not exist",
    }],
    ["Multi-stage Dockerfile generator", "multistage-dockerfile-generator", {}],
    [".dockerignore generator", "dockerignore-generator", {}],
    ["HEALTHCHECK generator", "docker-healthcheck-generator", {}],
    ["Non-root user directive generator", "dockerfile-nonroot-user-generator", {}],
    ["BuildKit cache mount generator", "buildkit-cache-mount-generator", {}],
    ["Build secret mount generator", "buildkit-secret-mount-generator", {}],
    ["OCI label generator (org.opencontainers.image.*)", "oci-image-labels-generator", {}],
    ["daemon.json generator", "docker-daemon-json-generator", {}],
    ["Logging driver config generator", "docker-logging-driver-generator", {}],
    ["Registry mirror / proxy config generator", "docker-registry-mirror-generator", {}],
    ["Compose healthcheck + depends_on generator", "compose-depends-on-generator", {}],
    ["Compose profiles generator", "compose-profiles-generator", {}],
    ["Buildx bake file generator", "buildx-bake-generator", { blockedOn: "the hcl2json WASM wrapper" }],
    ["Docker network config generator", "docker-network-generator", {}],
  ]],
  ["Validators / Linters", [
    ["Dockerfile linter (hadolint-style rules)", "dockerfile-linter", {
      note: "ALREADY BUILT and live. Not flagged in the brief. Check its rule coverage against hadolint before treating this row as finished",
    }],
    ["Dockerfile security linter", "dockerfile-security-linter", {
      note: "distinct from the linter above: root user, :latest, secrets in ENV. Keep the rule sets separate so neither page buries the other's findings",
    }],
    ["Compose file validator (schema)", "docker-compose-validator", {
      dep: "ajv",
      note: "compose-spec ships a JSON schema. Drive it with ajv, same pattern as the Kubernetes schema validator. Schema alone misses the errors people actually hit, so hand-code the semantic ones: dependency cycles, port collisions, and depends_on service_healthy pointing at a service with no healthcheck",
    }],
    ["Image tag / repository name validator", "docker-image-name-validator", {
      note: "tags are [\\w][\\w.-]{0,127}; repo path components are lowercase only. A capital letter is the classic error",
    }],
    ["Container name validator", "docker-container-name-validator", {}],
    ["Deprecated instruction checker (MAINTAINER, ADD vs COPY)", "dockerfile-deprecation-checker", {}],
    ["Layer cache efficiency analyzer", "dockerfile-cache-analyzer", {}],
    [".dockerignore coverage checker", "dockerignore-coverage-checker", {}],
  ]],
  ["Calculators / Planners", [
    ["Image size estimator (base + layers)", "docker-image-size-calculator", {}],
    ["Base image size comparator (alpine/slim/distroless)", "docker-base-image-comparison", {
      note: "curated dated dataset, refreshed periodically, never a live lookup. Label it with the capture date on the page",
    }],
    ["Layer count and squash impact calculator", "docker-layer-calculator", {}],
    ["Build time / cache hit estimator", "docker-build-time-calculator", {}],
    ["Container memory limit planner", "docker-memory-limit-calculator", {}],
    ["CPU shares to effective CPU calculator", "docker-cpu-shares-calculator", {}],
    ["Docker network subnet calculator", "docker-network-subnet-calculator", {}],
    ["Registry storage cost estimator", "docker-registry-storage-calculator", {}],
    ["Pull rate limit planner (Hub anonymous vs authenticated)", "docker-hub-rate-limit-calculator", {}],
  ]],
  ["Viewers / Analyzers", [
    ["Dockerfile layer visualizer", "dockerfile-layer-visualizer", {}],
    ["Compose service dependency graph", "compose-dependency-graph", { note: "uses the in-house DiagramGraph primitive built for Kafka" }],
    ["Compose network / port map viewer", "compose-network-viewer", {}],
    ["Dockerfile diff", "dockerfile-diff", { note: "the ManifestDiff component again" }],
    ["Compose file diff", "docker-compose-diff", { note: "the ManifestDiff component again" }],
    ["Compose override merge previewer (-f a -f b)", "compose-override-merge-previewer", {
      note: "the strongest row in the set. Merge semantics are per-key: scalars replace, mappings merge, sequences differ by field. Transcribe the spec's merge section into a table and drive the previewer off it rather than inferring. Real daily pain point with no good browser tool",
    }],
    ["Image history analyzer (paste docker history)", "docker-history-analyzer", {}],
    ["Build context size analyzer (paste file list)", "docker-build-context-analyzer", {}],
    ["Volume and bind mount map viewer", "docker-volume-map-viewer", {}],
  ]],
  ["Testers / Builders", [
    [".dockerignore pattern tester", "dockerignore-pattern-tester", {
      note: "Go filepath.Match plus ** and ! exceptions, via moby/patternmatcher. minimatch diverges on leading /, ** depth and exception ordering. Port the ~200 lines or state the divergences, same honesty caveat as the JSONPath and Java-regex testers",
    }],
    ["CMD / ENTRYPOINT interaction tester", "docker-cmd-entrypoint-tester", {
      note: "the whole value is the 2x2 of shell vs exec form crossed with the override rules: run args replace CMD but append to ENTRYPOINT, and shell-form ENTRYPOINT swallows CMD entirely. Render the final argv and say whether PID 1 will be /bin/sh -c",
    }],
    ["Port publishing syntax tester (-p forms)", "docker-port-mapping-tester", {}],
    ["Restart policy simulator (backoff timing)", "docker-restart-policy-simulator", {}],
    ["Env var precedence tester (ENV vs -e vs env_file)", "docker-env-precedence-tester", {}],
    ["docker run command builder", "docker-run-command-builder", { note: "the CLI-builder template again" }],
    ["docker build / buildx command builder", "docker-build-command-builder", { note: "the CLI-builder template again" }],
    ["docker compose command builder", "docker-compose-command-builder", { note: "the CLI-builder template again" }],
    ["Docker CLI flag explainer (paste a command)", "docker-command-explainer", {}],
    ["Registry path builder (ECR/GCR/GHCR/ACR)", "container-registry-path-builder", {}],
  ]],
  ["Reference pages", [
    ["Container exit code reference", "docker-exit-code-reference", {
      note: "125 daemon/CLI failure, 126 found but not executable, 127 not found, 128+n signal. 137 SIGKILL usually OOM, 139 SIGSEGV, 143 SIGTERM. Link 137 to the OOMKilled guide",
    }],
    ["Dockerfile instruction reference", "dockerfile-instruction-reference", {}],
    ["Compose file reference (compose-spec keys)", "docker-compose-file-reference", {}],
    ["Docker CLI cheat sheet", "docker-cli-cheat-sheet", {}],
    ["Compose CLI cheat sheet", "docker-compose-cheat-sheet", {}],
    ["ADD vs COPY explained", "dockerfile-add-vs-copy", {}],
    ["CMD vs ENTRYPOINT explained", "docker-cmd-vs-entrypoint", {}],
    ["Bind mount vs volume vs tmpfs", "docker-volumes-vs-bind-mounts", {}],
    ["Docker network driver reference", "docker-network-drivers", {}],
    ["PID 1 and signal handling guide", "docker-pid-1-signal-handling", {}],
    ["OOMKilled troubleshooting guide", "docker-oomkilled-guide", {}],
    ["Build cache invalidation guide", "docker-build-cache-guide", {}],
    ["Base image selection guide", "docker-base-image-guide", {}],
  ]],
];

// --- Terraform ---------------------------------------------------------------
const TERRAFORM = [
  ["Converters", [
    ["HCL to JSON converter (.tf to .tf.json)", "hcl-to-json-converter", { dep: "@cdktf/hcl2json" }],
    [".tfvars to JSON / YAML converter", "tfvars-to-json-converter", { dep: "@cdktf/hcl2json" }],
    [".tfvars to TF_VAR_ env vars", "tfvars-to-env-vars", {}],
    ["CloudFormation to Terraform", "cloudformation-to-terraform", {}],
    ["ARM template to Terraform", "arm-template-to-terraform", {}],
    ["Kubernetes YAML to Terraform", "kubernetes-yaml-to-terraform", {}],
    ["Docker Compose to Terraform", "docker-compose-to-terraform", {}],
    ["count to for_each refactorer", "terraform-count-to-foreach", {}],
    ["Resource blocks to import blocks", "terraform-import-block-generator", {}],
    ["Terraform to OpenTofu migration checker", "terraform-to-opentofu-migration", {}],
    ["State version upgrade inspector", "terraform-state-version-converter", {}],
  ]],
  ["Encoders / Decoders", [
    ["State file viewer (terraform.tfstate)", "terraform-state-viewer", {
      note: "state routinely contains unencrypted secrets. This is the strongest zero-network-calls argument on the whole site: put the never-leaves-your-browser line above the fold, not in the footer",
    }],
    ["Plan JSON viewer (terraform show -json)", "terraform-plan-json-viewer", {
      note: "build ONE plan-JSON parser and ship six pages off it: this, the diff viewer, the drift analyzer, the change summary, the cost estimator and the state explorer. resource_changes[].change.actions gives create/update/delete/replace directly",
    }],
    ["Lock file viewer (.terraform.lock.hcl)", "terraform-lock-file-viewer", {}],
    ["Resource address parser / builder", "terraform-resource-address-parser", {}],
    ["Version constraint parser (~>, >=, !=)", "terraform-version-constraint-parser", {}],
    ["Module source string parser", "terraform-module-source-parser", {}],
    ["base64gzip encoder / decoder", "terraform-base64gzip-decoder", { note: "native CompressionStream, no dependency" }],
    ["Backend config decoder", "terraform-backend-config-decoder", {}],
  ]],
  ["Generators", [
    ["Provider block generator", "terraform-provider-block-generator", {}],
    ["Backend config generator (S3/GCS/azurerm/HTTP)", "terraform-backend-generator", {}],
    ["Module scaffold generator", "terraform-module-generator", {}],
    ["variables.tf generator", "terraform-variables-generator", {}],
    ["outputs.tf generator", "terraform-outputs-generator", {}],
    ["dynamic block generator", "terraform-dynamic-block-generator", {}],
    ["lifecycle block builder", "terraform-lifecycle-block-generator", {}],
    ["moved block generator", "terraform-moved-block-generator", {}],
    ["Precondition / postcondition generator", "terraform-check-block-generator", {}],
    [".gitignore for Terraform", "terraform-gitignore-generator", {}],
    ["CI workflow generator (Actions / GitLab)", "terraform-ci-workflow-generator", {}],
    ["Atlantis config generator", "atlantis-yaml-generator", {}],
    ["terraform-docs config generator", "terraform-docs-config-generator", {}],
    ["Remote state data source generator", "terraform-remote-state-generator", {}],
  ]],
  ["Validators / Linters", [
    ["HCL syntax validator", "hcl-validator", {
      conflict: "/terraform-scanner/ already ships as the Terraform Validator and Formatter. Decide whether this is a separate syntax-only page or a rename and extension of that one, before building a second page competing for the same query",
    }],
    ["Terraform linter (tflint-style rules)", "terraform-linter", {}],
    ["Security linter (open SGs, public buckets, plaintext secrets)", "terraform-security-linter", {}],
    ["Naming convention validator", "terraform-naming-convention-validator", {}],
    ["Variables to tfvars completeness checker", "terraform-variables-checker", {}],
    ["Version constraint tester", "terraform-version-constraint-tester", {}],
    ["Deprecated syntax checker (by version)", "terraform-deprecation-checker", {}],
    ["Module source validator", "terraform-module-source-validator", {}],
    ["State file integrity checker", "terraform-state-validator", {}],
  ]],
  ["Calculators / Planners", [
    ["cidrsubnet / cidrhost calculator", "terraform-cidrsubnet-calculator", {
      note: "exact math, worth its own page separate from the function playground. cidrsubnet(prefix, newbits, netnum) extends the prefix and sets the new bits to netnum. IPv6 needs BigInt",
    }],
    ["VPC subnet plan generator", "terraform-vpc-subnet-planner", {
      conflict: "/vpc-subnet-planner/ already exists in the general category. Either this one earns its slug by emitting HCL and cidrsubnet calls rather than a plain table, or it is a tab on the existing page. Two near-identical planners competing for the same query is the failure mode to avoid",
    }],
    ["Plan change summary", "terraform-plan-summary", {}],
    ["count / for_each expansion calculator", "terraform-resource-count-calculator", {}],
    ["Cost estimator (from plan JSON)", "terraform-cost-estimator", {
      note: "no pricing API from a browser, no CORS. Curated dated dataset for the top ~50 resource types, labelled an estimate",
    }],
    ["Apply duration and parallelism estimator", "terraform-parallelism-calculator", {}],
    ["State file size analyzer", "terraform-state-size-analyzer", {}],
  ]],
  ["Viewers / Analyzers", [
    ["Plan diff viewer", "terraform-plan-diff-viewer", {}],
    ["Dependency graph viewer (from terraform graph DOT)", "terraform-graph-viewer", {
      note: "real graphs are enormous. Default to collapsing modules and let people expand. DiagramGraph may not scale here; measure before reaching for a WASM Graphviz",
    }],
    ["Module dependency visualizer", "terraform-module-graph-viewer", {}],
    ["State resource explorer", "terraform-state-explorer", {}],
    ["State diff (two state files)", "terraform-state-diff", {}],
    ["Drift analyzer (plan JSON to drift-only view)", "terraform-drift-analyzer", {}],
    ["Provider version matrix viewer", "terraform-provider-version-viewer", {}],
  ]],
  ["Testers / Builders", [
    ["HCL function playground", "terraform-function-tester", {
      note: "the flagship page of the set. No browser terraform console exists and people want one constantly. Implement the ~40 that matter by hand and state plainly which are unsupported: a tool that silently gets timeadd wrong is worse than one that says not implemented",
    }],
    ["templatefile / template tester", "terraform-templatefile-tester", {}],
    ["for expression tester", "terraform-for-expression-tester", {}],
    ["regex / regexall tester (Go RE2)", "terraform-regex-tester", {
      note: "third RE2-vs-JS page after the Java-regex and JSONPath testers. Time to write one shared regex-dialect-differences explainer all three link to",
    }],
    ["Interpolation and type conversion tester", "terraform-interpolation-tester", {}],
    ["CLI command builder", "terraform-command-builder", {}],
    ["terraform import command builder", "terraform-import-command-builder", {}],
    ["terraform state mv command builder", "terraform-state-mv-builder", {}],
    ["Workspace / target flag builder", "terraform-target-flag-builder", {}],
  ]],
  ["Reference pages", [
    ["Built-in function reference", "terraform-function-reference", {}],
    ["Meta-argument reference", "terraform-meta-arguments-reference", {}],
    ["Error message reference", "terraform-error-reference", {}],
    ["CLI cheat sheet", "terraform-cli-cheat-sheet", {}],
    ["State command reference", "terraform-state-command-reference", {}],
    ["count vs for_each guide", "terraform-count-vs-foreach", {}],
    ["Moving and renaming resources guide", "terraform-moved-block-guide", {}],
    ["Version constraint syntax guide", "terraform-version-constraints", {}],
    ["Terraform vs OpenTofu comparison", "terraform-vs-opentofu", {}],
  ]],
];

// --- Redis -------------------------------------------------------------------
const REDIS = [
  ["Converters", [
    ["RESP protocol encoder / decoder", "resp-protocol-decoder", {
      note: "hand-written, no dependency. + simple string, - error, : integer, $ bulk, * array, plus RESP3's % map, ~ set, , double, _ null. An hour of work and there is no good browser tool",
    }],
    ["Redis command to RESP bytes", "redis-command-to-resp", {}],
    ["Redis connection URL parser", "redis-url-parser", {}],
    ["redis.conf to CONFIG SET commands", "redis-conf-to-config-set", {}],
    ["Memory unit converter (b/kb/mb/gb vs KiB/MiB)", "redis-memory-unit-converter", {}],
    ["TTL converter (s / ms / human-readable)", "redis-ttl-converter", {}],
    ["Keyspace notification flag builder / decoder", "redis-keyspace-notification-flags", {}],
    ["Redis config to Helm values / K8s manifest", "redis-config-to-kubernetes", {}],
    ["Sentinel to Cluster migration planner", "redis-sentinel-to-cluster", {}],
  ]],
  ["Encoders / Decoders", [
    ["RESP2 to RESP3 reply decoder", "resp3-decoder", {}],
    ["CRC16 hash slot calculator", "redis-hash-slot-calculator", {
      note: "HASH_SLOT = CRC16(key) mod 16384, XMODEM variant, poly 0x1021, init 0x0000. If the key contains {...} with non-empty content only that substring is hashed, and that rule is what people come looking for. Show the raw slot and the hash-tagged slot side by side. ~40 lines, exactly correct",
    }],
    ["Lua script SHA1 calculator (for EVALSHA)", "redis-script-sha1-calculator", { note: "crypto.subtle, no library" }],
    ["ACL rule decoder / explainer", "redis-acl-decoder", {}],
    ["Bitmap / bitfield viewer", "redis-bitmap-viewer", {}],
    ["Stream ID parser (ms-seq)", "redis-stream-id-parser", {}],
    ["CLUSTER NODES output parser", "redis-cluster-nodes-parser", {}],
  ]],
  ["Generators", [
    ["redis.conf generator", "redis-conf-generator", {}],
    ["ACL rule generator (ACL SETUSER)", "redis-acl-generator", {}],
    ["Sentinel config generator", "redis-sentinel-config-generator", {}],
    ["Cluster config generator", "redis-cluster-config-generator", {}],
    ["Docker Compose generator (standalone / cluster / sentinel)", "redis-docker-compose-generator", {}],
    ["TLS config generator", "redis-tls-config-generator", {}],
    ["Persistence config generator (RDB + AOF)", "redis-persistence-config-generator", {}],
    ["Eviction / maxmemory config generator", "redis-maxmemory-config-generator", {}],
    ["Client config generator (redis-py / ioredis / Lettuce / go-redis)", "redis-client-config-generator", {}],
    ["Lua script scaffold generator", "redis-lua-script-generator", {}],
    ["Rate limiter script generator", "redis-rate-limiter-generator", {}],
    ["Distributed lock snippet generator", "redis-distributed-lock-generator", {
      note: "ship the Redlock caveats on the page, not as a footnote. A lock generator that does not mention the contested safety argument is the kind of tool that causes an outage",
    }],
  ]],
  ["Validators / Linters", [
    ["redis.conf validator", "redis-conf-validator", {}],
    ["Production config linter", "redis-config-linter", {}],
    ["Key naming convention validator", "redis-key-name-validator", {}],
    ["ACL rule validator", "redis-acl-validator", {}],
    ["Cluster-unsafe command checker", "redis-cluster-compatibility-checker", {}],
    ["Lua script linter", "redis-lua-script-linter", {}],
    ["Command availability checker (by version)", "redis-command-version-checker", {}],
    ["Deprecated command / config checker", "redis-deprecation-checker", {}],
  ]],
  ["Calculators / Planners", [
    ["Memory usage estimator (per data type and encoding)", "redis-memory-calculator", {
      note: "must be version-aware and honest. Overhead depends on encoding, which flips on hash-max-listpack-entries and friends, and 7.0 replaced ziplist with listpack. Version selector, show which encoding the inputs land in, and label the output a range not a figure",
    }],
    ["Key count to memory calculator", "redis-key-memory-calculator", {}],
    ["Hash / Set / ZSet encoding threshold calculator", "redis-encoding-threshold-calculator", {
      note: "the page that explains why a million small hashes suddenly ate 8 GB",
    }],
    ["Bitmap memory calculator", "redis-bitmap-memory-calculator", {}],
    ["HyperLogLog size and error calculator", "redis-hyperloglog-calculator", {}],
    ["Cluster sizing calculator", "redis-cluster-sizing-calculator", {}],
    ["RDB / AOF disk sizing calculator", "redis-persistence-size-calculator", {}],
    ["Replication bandwidth calculator", "redis-replication-bandwidth-calculator", {}],
    ["Connection pool sizing calculator", "redis-connection-pool-calculator", {}],
    ["Pipeline vs round-trip latency calculator", "redis-pipeline-calculator", {}],
    ["Eviction impact simulator", "redis-eviction-simulator", {}],
    ["Cache hit rate to backend load calculator", "redis-cache-hit-rate-calculator", {}],
    ["Managed Redis cost estimator", "redis-cost-estimator", { note: "bring-your-own-rates, same shape as the Kafka cost tool" }],
  ]],
  ["Viewers / Analyzers", [
    ["INFO output analyzer", "redis-info-analyzer", {
      note: "the highest-traffic page in the set. Compute the derived numbers nobody remembers: hit ratio from keyspace_hits/misses, fragmentation from mem_fragmentation_ratio and flag that under 1 means swapping, evicted_keys, rdb_last_bgsave_status, connected_clients vs maxclients, replication lag. Ship with a canned sample so the page is never an empty box",
    }],
    ["SLOWLOG analyzer", "redis-slowlog-analyzer", {}],
    ["MEMORY STATS / MEMORY DOCTOR analyzer", "redis-memory-stats-analyzer", {}],
    ["--bigkeys / --memkeys analyzer", "redis-bigkeys-analyzer", {}],
    ["CLIENT LIST analyzer", "redis-client-list-analyzer", {}],
    ["LATENCY report analyzer", "redis-latency-analyzer", {}],
    ["Cluster slot distribution visualizer", "redis-cluster-slot-visualizer", {}],
    ["Keyspace analyzer (prefix breakdown)", "redis-keyspace-analyzer", {}],
    ["redis.conf diff", "redis-config-diff", { note: "the ManifestDiff component again" }],
  ]],
  ["Testers / Builders", [
    ["Glob pattern tester (KEYS / SCAN MATCH)", "redis-glob-pattern-tester", {
      note: "NOT POSIX glob. Redis implements its own stringmatchlen: *, ?, [...], [^...], ranges and backslash escapes, but no ** and no brace expansion. Port the function, do not reach for minimatch",
    }],
    ["Lua script tester (in-browser Lua VM)", "redis-lua-script-tester", {
      dep: "fengari",
      note: "stub redis.call and redis.pcall against an in-memory fake keyspace. One of very few genuinely differentiated tools on this list",
    }],
    ["Hash tag tester ({user1}:profile co-location)", "redis-hash-tag-tester", {}],
    ["SET options builder (EX/PX/NX/XX/KEEPTTL/GET)", "redis-set-command-builder", {}],
    ["Sorted set range query builder", "redis-zrange-builder", {}],
    ["Stream command builder (XADD / XREADGROUP / XAUTOCLAIM)", "redis-stream-command-builder", {}],
    ["redis-cli command builder", "redis-cli-command-builder", {}],
    ["redis-benchmark command builder", "redis-benchmark-command-builder", {}],
    ["SCAN iteration planner", "redis-scan-planner", {}],
    ["Expiry and active expiration simulator", "redis-expiry-simulator", {}],
    ["Consumer group / pending entries simulator", "redis-consumer-group-simulator", {}],
  ]],
  ["Reference pages", [
    ["Error reply reference", "redis-error-reference", {}],
    ["Command reference by version", "redis-command-reference", {}],
    ["Time complexity (Big-O) table", "redis-command-complexity-reference", {}],
    ["Eviction policy reference", "redis-eviction-policies", {}],
    ["INFO field reference", "redis-info-field-reference", {}],
    ["Data type selection guide", "redis-data-type-guide", {}],
    ["Memory optimization guide", "redis-memory-optimization", {}],
    ["Persistence guide (RDB vs AOF vs both)", "redis-persistence-guide", {}],
    ["Cluster vs Sentinel vs standalone", "redis-cluster-vs-sentinel", {}],
    ["Keyspace notification reference", "redis-keyspace-notifications", {}],
    ["redis.conf directive reference", "redis-conf-reference", {}],
    ["CLI cheat sheet", "redis-cli-cheat-sheet", {}],
    ["Redis vs Valkey comparison", "redis-vs-valkey", {}],
  ]],
];

// KAFKA.md
const kafkaCounts = tally(KAFKA);
writeFileSync(
  join(root, "KAFKA.md"),
  [
    ...header("Kafka tools", [
      "The full Kafka candidate list with measured status, so a session that dies",
      "mid-build can be picked up without guessing what landed.",
      "",
      "**Nothing on this list is blocked on a decision any more.** The nineteen",
      "items that were have all been resolved, on 2026-07-27, and the reasoning is",
      "in the Kafka decisions section of TOOLS-ROADMAP.md. In summary:",
      "",
      "- **`avsc`, `protobufjs`, `snappyjs`, `lz4js` and `fzstd` are approved.**",
      "  Install before building the rows that name them. `fflate` was dropped:",
      "  browsers have native `CompressionStream` for gzip and deflate. `elkjs` was",
      "  declined in favour of an in-house `DiagramGraph` primitive.",
      "- **Hosting does not constrain any of this.** The target is Hostinger shared",
      "  hosting, which only serves files. A dependency becomes a static chunk at",
      "  build time and Astro splits per page, so it ships only where imported.",
      "- **The credential and pricing items are built in a different shape**, not",
      "  declined: config-provider references instead of inline passwords, and",
      "  bring-your-own-rates instead of a bundled price table.",
      "- **Four rows are declined**: three of the four `*.sh` command builders fold",
      "  into one page with a tool selector, and the CLI cheat sheet is superseded",
      "  by that page.",
      "",
      "The shared `.properties` parser (`src/lib/tools/kafka-properties.ts`, 61",
      "assertions) is built and is what every config tool here reads through.",
      "",
      "**The versioned ConfigDef dataset is built**, on 2026-07-28, which is what",
      "the rows marked \"wants the versioned ConfigDef dataset\" were waiting for.",
      "930 settings across seven kinds and sixteen versions, 2.5 to 4.1, scraped",
      "from Kafka's own generated documentation by",
      "`scripts/scrape-kafka-configdef.mjs` into `src/data/kafka-configdef/`, read",
      "through `src/lib/tools/kafka-configdef.ts`, with 246 assertions in",
      "`__check-kafka-configdef.ts`. Facts and descriptions are separate files per",
      "kind, so a linter imports 17 kB rather than 500 kB.",
      "",
      "It answers what a setting's type, default, valid values and importance are",
      "**in a given version**, when any of those changed, and when the setting",
      "arrived or stopped existing. That last part is the deprecated-config",
      "checker: 4.0 is KRaft only, so the ZooKeeper settings do not exist there",
      "rather than merely being discouraged.",
    ], kafkaCounts),
    ...renderGroups(KAFKA),
  ].join("\n"),
);

// KUBERNETES.md
const live = [...registry.entries()]
  .filter(([, v]) => v.category === "kubernetes" && v.status === "live")
  .map(([slug]) => slug)
  .sort();
// The pending list tallies on its own, but the header has to speak for the whole
// category or it reads "0 done" above a table of forty-eight built tools, which
// is precisely the kind of number that gets quoted back and believed.
const k8sPendingCounts = tally(K8S_PENDING);
const k8sCounts = {
  ...k8sPendingCounts,
  done: live.length,
  total: live.length + k8sPendingCounts.total,
};
const k8sBuilt = live.map((slug) => {
  const name = (registrySrc.match(
    new RegExp(`slug:\\s*"${slug}"[\\s\\S]*?name:\\s*"([^"]+)"`),
  ) ?? [])[1] ?? slug;
  return `| **done** | ${name} | \`/${slug}/\` |`;
});
writeFileSync(
  join(root, "KUBERNETES.md"),
  [
    ...header("Kubernetes tools", [
      "Measured status for the Kubernetes set. **Tier A of the roadmap is",
      "complete**: all seventeen shipped.",
      "",
      "The built list below is generated from the registry, so it cannot drift.",
      "The pending list is hand-maintained, because a tool nobody has proposed",
      "cannot be derived from anything.",
    ], k8sCounts),
    `## Built (${live.length}, generated from the registry)`,
    "",
    "| Status | Tool | Slug |",
    "|---|---|---|",
    ...k8sBuilt,
    "",
    "## Not built",
    "",
    ...renderGroups(K8S_PENDING),
    "## Also open, not a tool",
    "",
    "- **Sub-category pages** (`/kubernetes/calculators/`). The roadmap deferred",
    "  this while Kubernetes had nine tools; it now has forty-eight, so the stated",
    "  timing objection has expired. A decision about whether, not when.",
    "- **`tool-search.ts`** is 168 finished lines that nothing calls. Wire it up or",
    "  delete it.",
    "- **`diagram.ts` has no graph primitive.** The topology visualizer wanted a",
    "  layered `DiagramGraph { nodes, edges }` and drew lanes on a depth axis",
    "  instead. Two Kafka visualizers want the same thing.",
    "",
  ].join("\n"),
);

console.log(
  `KAFKA.md      ${kafkaCounts.done} done, ${kafkaCounts.pending} ready to build, ${kafkaCounts.blocked} blocked, ${kafkaCounts.declined} declined, ${kafkaCounts.total} total` +
    (kafkaCounts.broken ? `, ${kafkaCounts.broken} BROKEN` : ""),
);
console.log(
  `KUBERNETES.md ${live.length} built, ${k8sCounts.pending} pending, ${k8sCounts.blocked} blocked` +
    (k8sCounts.broken ? `, ${k8sCounts.broken} BROKEN` : ""),
);

// DOCKER.md, TERRAFORM.md, REDIS.md
const EXTRA = [
  ["DOCKER.md", "Docker tools", DOCKER, [
    "The Docker candidate list with measured status. The most fully client-side",
    "set so far: almost nothing here needs a network call, and the few rows that",
    "would have are paste-driven instead.",
    "",
    "**Registry APIs are not reachable from a browser.** Docker Hub's token and",
    "manifest endpoints send no permissive CORS headers, so any tool that wanted",
    "to fetch a manifest or real layer sizes would work for some registries and",
    "mysteriously fail on Hub. Every such row takes pasted CLI output instead,",
    "which keeps the zero-network-calls promise intact and is the more honest",
    "design regardless.",
    "",
    "**Dockerfile parsing wants `dockerfile-ast`** (rcjsuen), the parser behind",
    "the Docker language server. It gives instruction ranges, flags and heredocs,",
    "and handles line continuations and `# syntax=` directives. Hand-rolling this",
    "goes wrong quickly.",
    "",
    "**Three rows already exist**, two of which the brief did not flag. See the",
    "notes on those rows before building anything near them.",
    "",
    "**/docker-run-to-kubernetes/ is live and is not a row here.** It belongs to",
    "the Kubernetes set by output format, so the count above excludes it.",

  ]],
  ["TERRAFORM.md", "Terraform tools", TERRAFORM, [
    "The Terraform candidate list with measured status.",
    "",
    "**`@cdktf/hcl2json` is the load-bearing dependency**, a WASM build of the Go",
    "HCL parser, and it saves hand-writing an HCL2 parser. It is the same WASM the",
    "Docker set needs for Buildx bake files, so whichever set is built first should",
    "build the wrapper and the other should reuse it. A few hundred KB, so",
    "lazy-load it per page.",
    "",
    "**Plan JSON is the highest-leverage input.** The schema is versioned and",
    "documented, and one parser feeds six pages: plan viewer, plan diff, drift",
    "analyzer, change summary, cost estimator and state explorer.",
    "",
    "**State and plan files routinely contain unencrypted secrets.** This is the",
    "strongest argument for the whole site's zero-network-calls design, and on",
    "these pages it belongs above the fold rather than in a footnote.",
    "",
    "**OpenTofu is worth covering rather than ignoring.** The fork means Terraform",
    "queries increasingly have two answers.",
    "",
    "**The count above says 0 done, and that is literally true for this list, but",
    "/terraform-scanner/ is already live** as the Terraform Validator and",
    "Formatter. It is not a row here because the HCL syntax validator row is a",
    "decision about whether to extend it or build alongside it.",

  ]],
  ["REDIS.md", "Redis tools", REDIS, [
    "The Redis candidate list with measured status. Nothing in this set has been",
    "started, and `redis` is not yet a category in the registry.",
    "",
    "**`commands.json` is the single dataset.** Redis ships full machine-readable",
    "command metadata: arity, key specs, ACL categories, since-version and",
    "complexity strings. Scrape it once into a versioned JSON file and it drives",
    "the command reference, the Big-O table, every command builder, the version",
    "checker and the cluster-safety checker. Same play as Kafka's ConfigDef: one",
    "dataset, ten pages.",
    "",
    "**Memory estimation must be version-aware and labelled a range.** Encoding",
    "thresholds and jemalloc size-class rounding decide the real number, and 7.0",
    "replaced ziplist with listpack, so the figures differ by version.",
    "",
    "**Valkey is the same situation as OpenTofu**: the fork split the search",
    "intent, and a comparison page plus a compatibility note costs almost nothing.",
  ]],
];

for (const [file, title, list, intro] of EXTRA) {
  const counts = tally(list);
  writeFileSync(
    join(root, file),
    [...header(title, intro, counts), ...renderGroups(list)].join("\n"),
  );
  console.log(
    `${file.padEnd(13)} ${counts.done} done, ${counts.pending} ready to build, ${counts.blocked} blocked, ${counts.declined} declined, ${counts.total} total` +
      (counts.broken ? `, ${counts.broken} BROKEN` : ""),
  );
}
