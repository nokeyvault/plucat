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
    ["Partitioner calculator (murmur2)", "kafka-partitioner-calculator", {}],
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
    ["Schema validator per API version", "kubernetes-schema-validator", {
      conflict: "listed under Deliberately absent: megabytes of OpenAPI schema, and wrong about the visitor's cluster version",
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
