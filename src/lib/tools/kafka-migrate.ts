// Three tools that take an existing Kafka setup and express it somewhere else:
// ZooKeeper to KRaft, a server.properties to a Strimzi Kafka resource, and a KRaft
// Docker Compose file from scratch.
//
// The first two share a shape that is the whole point of both: a setting either
// carries across unchanged, has to be expressed differently, or has no equivalent
// at all. A converter that silently drops the third category is worse than useless,
// so every one is named.

import type { AnalysisResult, Finding } from "./findings";
import { parseProperties } from "./kafka-properties";
import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText, yamlScalar } from "./spec-form";

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Read a .properties into a flat map through the shared parser. */
const readEntries = (src: string): Map<string, string> => {
  const parsed = parseProperties(src);
  const entries = new Map<string, string>();
  for (const [key, entry] of parsed.effective) entries.set(key, entry.value);
  return entries;
};

// ---------------------------------------------------------------------------
// 1. ZooKeeper to KRaft
// ---------------------------------------------------------------------------

/** Settings renamed by KRaft, old name to new name. */
const KRAFT_RENAMES: Array<[string, string, string]> = [
  [
    "broker.id",
    "node.id",
    "KRaft gives every process one id whether it is a broker, a controller or both, so the broker-specific name is gone. The value can stay the same.",
  ],
  [
    "broker.id.generation.enable",
    "",
    "KRaft has no id generation: a node id is required and must be set explicitly, which is deliberate because an auto-generated controller id would not be stable across restarts.",
  ],
  [
    "log.dir",
    "log.dirs",
    "Still supported, but log.dirs is the one KRaft documentation uses, and the directories must be formatted with kafka-storage before first start.",
  ],
];

/**
 * Settings that stop existing in KRaft, with what replaces them.
 *
 * An empty replacement means there is genuinely nothing: the concept is gone rather
 * than moved. Those are the ones worth reading carefully, because a migration plan
 * built from a rename table alone misses them.
 */
const KRAFT_GONE: Array<[RegExp, string, string]> = [
  [
    /^zookeeper\.connect$/,
    "controller.quorum.voters",
    "The controller quorum replaces ZooKeeper. Format it as id@host:port entries, one per controller, and every node in the cluster must list the same set.",
  ],
  [
    /^zookeeper\.(connection|session)\.timeout\.ms$/,
    "",
    "No equivalent. The controller quorum has its own timeouts under controller. and raft. prefixes, and they are not a rename of these.",
  ],
  [
    /^zookeeper\.set\.acl$/,
    "",
    "ZooKeeper ACLs protected the metadata in ZooKeeper. KRaft metadata lives in a Kafka topic protected by the cluster's own authorizer, so this has no counterpart.",
  ],
  [
    /^zookeeper\.ssl\./,
    "",
    "TLS to ZooKeeper. There is no ZooKeeper to secure; the controller listener is secured like any other Kafka listener instead.",
  ],
  [
    /^zookeeper\.clientCnxnSocket$/,
    "",
    "ZooKeeper client transport. Gone with ZooKeeper.",
  ],
  [
    /^zookeeper\.max\.in\.flight\.requests$/,
    "",
    "Gone with ZooKeeper.",
  ],
  [
    /^inter\.broker\.protocol\.version$/,
    "metadata.version",
    "In KRaft the cluster-wide protocol level is a feature flag rather than a config, raised with kafka-features rather than by editing every broker. Left in a KRaft server.properties it is ignored, so a config that relies on it being pinned is not pinned.",
  ],
  [
    /^log\.message\.format\.version$/,
    "",
    "Message format v2 is the only format from 4.0, so there is nothing to select. Down-conversion for old consumers is gone with it.",
  ],
  [
    /^control\.plane\.listener\.name$/,
    "controller.listener.names",
    "The control plane listener carried controller traffic in ZooKeeper mode. KRaft's controller listener is a different mechanism with a different setting, and it is required rather than optional.",
  ],
];

/** The authorizer class differs, and this is the one people miss. */
const ZK_AUTHORIZERS = /^kafka\.security\.authorizer\.AclAuthorizer$|^kafka\.security\.auth\.SimpleAclAuthorizer$/;
const KRAFT_AUTHORIZER = "org.apache.kafka.metadata.authorizer.StandardAuthorizer";

export interface ZkToKraftInput {
  src: string;
  /** Controllers to write into the quorum. Three is the usual minimum. */
  controllers: number;
  /** Whether brokers also act as controllers, which is only for small clusters. */
  combined: boolean;
}

export function analyzeZkToKraft(input: ZkToKraftInput): AnalysisResult {
  const entries = readEntries(input.src);

  if (entries.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a ZooKeeper-mode server.properties. Every setting is sorted into three groups: carries across unchanged, has to be written differently, or has no KRaft equivalent at all.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const carried: Array<[string, string]> = [];
  const renamed: Array<[string, string, string]> = [];
  const removed: Array<[string, string, string]> = [];

  for (const [key, value] of entries) {
    const rename = KRAFT_RENAMES.find(([from]) => from === key);
    if (rename !== undefined) {
      renamed.push([key, rename[1], rename[2]]);
      continue;
    }
    const gone = KRAFT_GONE.find(([pattern]) => pattern.test(key));
    if (gone !== undefined) {
      removed.push([key, gone[1], gone[2]]);
      continue;
    }
    carried.push([key, value]);
  }

  const nodeId = entries.get("node.id") ?? entries.get("broker.id") ?? "1";
  const controllers = Math.max(1, Math.floor(input.controllers));
  const roles = input.combined ? "broker,controller" : "broker";

  // The emitted config, which is the product rather than the analysis.
  const out: string[] = [];
  out.push("# KRaft server.properties, converted from a ZooKeeper config.");
  out.push("#");
  out.push("# Every log directory must be formatted before first start, once per node,");
  out.push("# with the SAME cluster id across the whole cluster:");
  out.push("#");
  out.push("#   KAFKA_CLUSTER_ID=$(bin/kafka-storage.sh random-uuid)");
  out.push("#   bin/kafka-storage.sh format --standalone \\");
  out.push("#     --cluster-id $KAFKA_CLUSTER_ID --config config/server.properties");
  out.push("#");
  out.push("# Drop --standalone for a real multi-controller cluster.");
  out.push("");
  out.push("# --- KRaft identity and roles ---");
  out.push(`node.id=${nodeId}`);
  out.push(`process.roles=${roles}`);
  out.push("");
  out.push("# Every node lists the same voters. Format is id@host:port.");
  const voters = Array.from({ length: controllers }, (_, i) => `${i + 1}@controller-${i + 1}:9093`).join(",");
  out.push(`controller.quorum.voters=${voters}`);
  out.push("controller.listener.names=CONTROLLER");
  out.push("");
  out.push("# --- listeners ---");
  out.push("# The controller listener is required and must not be in");
  out.push("# advertised.listeners: controllers are reached through the quorum, not");
  out.push("# through client metadata.");
  if (entries.has("listeners")) {
    out.push(`# your existing value: ${entries.get("listeners")}`);
  }
  out.push(
    input.combined
      ? "listeners=PLAINTEXT://:9092,CONTROLLER://:9093"
      : "listeners=PLAINTEXT://:9092",
  );
  out.push("advertised.listeners=PLAINTEXT://broker-1:9092");
  out.push("listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT");
  out.push("inter.broker.listener.name=PLAINTEXT");
  out.push("");

  const authorizer = entries.get("authorizer.class.name");
  if (authorizer !== undefined && ZK_AUTHORIZERS.test(authorizer)) {
    out.push("# --- authorizer, which is a different class in KRaft ---");
    out.push(`authorizer.class.name=${KRAFT_AUTHORIZER}`);
    out.push("");
  }

  out.push("# --- carried across unchanged ---");
  for (const [key, value] of carried.filter(([key]) => key !== "authorizer.class.name")) {
    out.push(`${key}=${value}`);
  }
  if (authorizer !== undefined && !ZK_AUTHORIZERS.test(authorizer)) {
    out.push(`authorizer.class.name=${authorizer}`);
  }

  if (removed.length > 0) {
    out.push("");
    out.push("# --- dropped, because KRaft has no equivalent ---");
    for (const [key, replacement, why] of removed) {
      out.push(`# ${key}`);
      out.push(`#   ${why}`);
      if (replacement !== "") out.push(`#   replaced by: ${replacement}`);
    }
  }

  // --- findings ---

  if (!entries.has("zookeeper.connect")) {
    findings.push({
      id: "KMIG_NOT_ZK",
      severity: "medium",
      lens: "validity",
      title: "This config has no zookeeper.connect, so it may already be KRaft",
      resource: "zookeeper.connect",
      detail:
        "Every ZooKeeper-mode broker requires it. Without it, either this is already a KRaft config or it is a partial file, and the conversion below is filling in defaults rather than translating anything.",
      fix: "Check that this is the whole server.properties from a ZooKeeper broker.",
    });
  }

  if (authorizer !== undefined && ZK_AUTHORIZERS.test(authorizer)) {
    findings.push({
      id: "KMIG_AUTHORIZER",
      severity: "critical",
      lens: "security",
      title: `authorizer.class.name must change from ${authorizer.split(".").pop()} to StandardAuthorizer`,
      resource: "authorizer.class.name",
      detail:
        "AclAuthorizer stores and reads ACLs in ZooKeeper, so it cannot work in KRaft. StandardAuthorizer keeps them in the metadata log instead. A KRaft broker configured with the ZooKeeper authorizer fails to start, and this is the single most commonly missed step in a migration because nothing about the name suggests it is ZooKeeper specific.",
      fix: `Set authorizer.class.name=${KRAFT_AUTHORIZER}. The existing ACLs are in ZooKeeper and are migrated by the KRaft migration process itself, not by this change: converting the config without running the migration leaves you with an authorizing cluster and no ACLs, which denies everything.`,
    });
  }

  if (entries.has("inter.broker.protocol.version")) {
    findings.push({
      id: "KMIG_IBP",
      severity: "high",
      lens: "reliability",
      title: "inter.broker.protocol.version does nothing in KRaft",
      resource: "inter.broker.protocol.version",
      detail:
        "KRaft manages the cluster-wide protocol level as a feature called metadata.version, raised with kafka-features rather than by editing configs. Left in the file it is ignored, so a rolling upgrade that relied on pinning it is not pinned and the rollback window it was providing does not exist.",
      fix: "Remove it and use kafka-features to describe and upgrade metadata.version deliberately.",
    });
  }

  if (input.combined) {
    findings.push({
      id: "KMIG_COMBINED",
      severity: "medium",
      lens: "reliability",
      title: "Combined broker and controller mode is for development, not production",
      resource: "process.roles",
      detail:
        "process.roles=broker,controller puts the controller quorum on the same JVMs that serve client traffic, so a broker under load is also a controller under load, and losing one node loses both roles at once. Kafka's own documentation recommends separate controllers for production.",
      fix: "Run three dedicated controllers with process.roles=controller and brokers with process.roles=broker. Combined mode is fine for a laptop or a test cluster.",
    });
  }

  if (controllers < 3) {
    findings.push({
      id: "KMIG_QUORUM_SIZE",
      severity: controllers === 1 ? "high" : "medium",
      lens: "reliability",
      title: `A ${controllers}-controller quorum tolerates ${Math.floor((controllers - 1) / 2)} failures`,
      resource: "controller.quorum.voters",
      detail:
        "A Raft quorum needs a majority, so an odd number is what buys anything: 1 tolerates none, 3 tolerates one, 5 tolerates two. Two controllers tolerate no failures and are strictly worse than one, because either failure loses the majority.",
      fix: "Use 3 controllers, or 5 for a large cluster. Even numbers add cost without adding tolerance.",
    });
  } else if (controllers % 2 === 0) {
    findings.push({
      id: "KMIG_QUORUM_EVEN",
      severity: "medium",
      lens: "reliability",
      title: `${controllers} controllers tolerate the same ${Math.floor((controllers - 1) / 2)} failures as ${controllers - 1} would`,
      resource: "controller.quorum.voters",
      detail: "A majority of an even number is more than half, so the extra voter adds cost and no tolerance.",
      fix: `Use ${controllers - 1} or ${controllers + 1}.`,
    });
  }

  if (removed.length > 0) {
    findings.push({
      id: "KMIG_NO_EQUIVALENT",
      severity: "high",
      lens: "validity",
      title: `${plural(removed.length, "setting")} have no KRaft equivalent and are commented out rather than dropped`,
      resource: removed[0][0],
      detail: `Each one is listed in the output with the reason. They are the part of a migration a rename table misses: ${removed
        .slice(0, 6)
        .map(([key]) => key)
        .join(", ")}${removed.length > 6 ? `, and ${removed.length - 6} more` : ""}.`,
      fix: "Read each comment. Some are genuinely gone, and some name a replacement that works differently rather than the same thing under a new key.",
    });
  }

  findings.push({
    id: "KMIG_FORMAT_REQUIRED",
    severity: "info",
    lens: "validity",
    title: "Every log directory has to be formatted before first start",
    resource: "log.dirs",
    detail:
      "KRaft stores cluster metadata in the log directory, so kafka-storage format must run once per node with the same cluster id across the cluster. A node started against an unformatted directory refuses to start, and one formatted with a different cluster id refuses to join.",
    fix: "Generate one cluster id with kafka-storage random-uuid and use that same value for every node.",
  });

  findings.push({
    id: "KMIG_MIGRATION_NOT_CONVERSION",
    severity: "info",
    lens: "reliability",
    title: "Converting the config is not the same as migrating the cluster",
    resource: "process.roles",
    detail:
      "This produces the config a KRaft node needs. Moving an existing cluster's topics, ACLs and consumer offsets out of ZooKeeper is a separate operation that runs on a 3.x release with zookeeper.metadata.migration.enable, and it has to complete before the 4.0 upgrade because 4.0 has no ZooKeeper support to migrate from.",
    fix: "Use this output for a new cluster, or as the target state for a real migration. The version compatibility reference on this site has the ordering.",
  });

  const serious = findings.filter((f) => f.severity !== "info");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${plural(carried.length, "setting")} carry across, ${renamed.length} renamed, ${removed.length} with no equivalent`,
      detail:
        serious.length === 0
          ? "Nothing in this config conflicts with KRaft beyond the settings that are simply gone, and those are commented in the output with the reason."
          : "The output is a KRaft config. Read the findings first: at least one of them changes what the cluster does rather than only how it is written.",
    },
    findings,
    formatted: out.join("\n"),
    formattedLabel: "KRaft server.properties",
    formattedNote:
      "Listener values are a working default rather than a translation of yours, because a KRaft controller listener has no ZooKeeper counterpart to derive from. Anything with no equivalent is commented rather than dropped, so nothing disappears silently.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 2. server.properties to a Strimzi Kafka resource
// ---------------------------------------------------------------------------

/**
 * Prefixes Strimzi refuses inside `spec.kafka.config`.
 *
 * The operator owns these because it generates them from the resource: listeners
 * come from `spec.kafka.listeners`, storage from `spec.kafka.storage`, authorization
 * from `spec.kafka.authorization`. Putting one in `config` is rejected by the
 * operator's validation, which is why sorting them out is the useful half of this
 * conversion rather than emitting one big config block.
 */
const STRIMZI_FORBIDDEN: Array<[RegExp, string]> = [
  [/^listeners$/, "spec.kafka.listeners"],
  [/^advertised\./, "spec.kafka.listeners, through the configuration and advertisedHost fields"],
  [/^listener\./, "spec.kafka.listeners"],
  [/^inter\.broker\.listener\.name$/, "spec.kafka.listeners, by naming a listener as the internal one"],
  [/^broker\.id$/, "generated per pod by the operator"],
  [/^node\.id$/, "generated per pod by the operator"],
  [/^process\.roles$/, "spec.kafka.roles on a KafkaNodePool"],
  [/^controller\./, "the controller KafkaNodePool"],
  [/^host\.name$/, "spec.kafka.listeners"],
  [/^port$/, "spec.kafka.listeners"],
  [/^log\.dirs?$/, "spec.kafka.storage"],
  [/^metadata\.log\.dir$/, "spec.kafka.storage"],
  [/^zookeeper\./, "nothing: Strimzi manages ZooKeeper itself, and recent versions are KRaft only"],
  [/^authorizer\./, "spec.kafka.authorization"],
  [/^super\.users?$/, "spec.kafka.authorization.superUsers"],
  [/^security\./, "spec.kafka.listeners and spec.kafka.authentication"],
  [/^ssl\./, "spec.kafka.listeners, with certificates managed by the operator"],
  [/^sasl\./, "spec.kafka.listeners.authentication"],
  [/^password\./, "a Secret referenced from the resource"],
  [/^principal\.builder\.class$/, "spec.kafka.authorization"],
  [/^client\.quota\.callback\.static/, "spec.kafka.quotas"],
  [/^cruise\.control\.metrics\.(topic|reporter)/, "spec.cruiseControl"],
];

export interface ToStrimziInput {
  src: string;
  clusterName: string;
  replicas: number;
  storageGiB: number;
  namespace: string;
}

export function analyzeConfigToStrimzi(input: ToStrimziInput): AnalysisResult {
  const entries = readEntries(input.src);

  if (entries.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a server.properties. Settings the Strimzi operator owns are separated from the ones that belong in spec.kafka.config, because putting an operator-owned key in config is rejected rather than merged.",
      },
      findings: [],
    };
  }

  const allowed: Array<[string, string]> = [];
  const forbidden: Array<[string, string, string]> = [];

  for (const [key, value] of entries) {
    const match = STRIMZI_FORBIDDEN.find(([pattern]) => pattern.test(key));
    if (match === undefined) {
      allowed.push([key, value]);
    } else {
      forbidden.push([key, value, match[1]]);
    }
  }

  const name = input.clusterName.trim() === "" ? "my-cluster" : input.clusterName.trim();
  const namespace = input.namespace.trim() === "" ? "kafka" : input.namespace.trim();
  const replicas = Math.max(1, Math.floor(input.replicas));
  const storage = Math.max(1, Math.floor(input.storageGiB));

  const out: string[] = [];
  out.push("# Strimzi Kafka resource, from a server.properties.");
  out.push("#");
  out.push("# Only the settings the operator does not own itself are in");
  out.push("# spec.kafka.config. The rest are listed at the bottom with the field");
  out.push("# that replaces them, because the operator rejects them here.");
  out.push("---");
  out.push("apiVersion: kafka.strimzi.io/v1beta2");
  out.push("kind: KafkaNodePool");
  out.push("metadata:");
  out.push(`  name: ${yamlScalar("kafka")}`);
  out.push(`  namespace: ${yamlScalar(namespace)}`);
  out.push("  labels:");
  out.push(`    strimzi.io/cluster: ${yamlScalar(name)}`);
  out.push("spec:");
  out.push(`  replicas: ${replicas}`);
  out.push("  roles:");
  out.push("    - broker");
  out.push("  storage:");
  out.push("    type: jbod");
  out.push("    volumes:");
  out.push("      - id: 0");
  out.push("        type: persistent-claim");
  out.push(`        size: ${storage}Gi`);
  out.push("        deleteClaim: false");
  out.push("---");
  out.push("apiVersion: kafka.strimzi.io/v1beta2");
  out.push("kind: KafkaNodePool");
  out.push("metadata:");
  out.push(`  name: ${yamlScalar("controller")}`);
  out.push(`  namespace: ${yamlScalar(namespace)}`);
  out.push("  labels:");
  out.push(`    strimzi.io/cluster: ${yamlScalar(name)}`);
  out.push("spec:");
  out.push(`  replicas: 3`);
  out.push("  roles:");
  out.push("    - controller");
  out.push("  storage:");
  out.push("    type: jbod");
  out.push("    volumes:");
  out.push("      - id: 0");
  out.push("        type: persistent-claim");
  out.push("        size: 20Gi");
  out.push("        deleteClaim: false");
  out.push("---");
  out.push("apiVersion: kafka.strimzi.io/v1beta2");
  out.push("kind: Kafka");
  out.push("metadata:");
  out.push(`  name: ${yamlScalar(name)}`);
  out.push(`  namespace: ${yamlScalar(namespace)}`);
  out.push("  annotations:");
  out.push("    strimzi.io/node-pools: enabled");
  out.push("    strimzi.io/kraft: enabled");
  out.push("spec:");
  out.push("  kafka:");
  out.push("    listeners:");
  out.push("      - name: plain");
  out.push("        port: 9092");
  out.push("        type: internal");
  out.push("        tls: false");
  out.push("      - name: tls");
  out.push("        port: 9093");
  out.push("        type: internal");
  out.push("        tls: true");
  out.push("    config:");
  if (allowed.length === 0) {
    out.push("      # nothing from the pasted file belongs here");
  }
  for (const [key, value] of allowed.sort(([a], [b]) => a.localeCompare(b))) {
    out.push(`      ${key}: ${yamlScalar(value)}`);
  }
  out.push("  entityOperator:");
  out.push("    topicOperator: {}");
  out.push("    userOperator: {}");

  if (forbidden.length > 0) {
    out.push("");
    out.push("# --- not allowed in spec.kafka.config ---");
    out.push("# The operator generates these from the resource. Setting them here is");
    out.push("# rejected, so each one is listed with where it belongs instead.");
    for (const [key, , where] of forbidden.sort(([a], [b]) => a.localeCompare(b))) {
      out.push(`#   ${key}`);
      out.push(`#     -> ${where}`);
    }
  }

  const findings: Finding[] = [];

  if (forbidden.length > 0) {
    findings.push({
      id: "KSTRIMZI_FORBIDDEN",
      severity: "high",
      lens: "validity",
      title: `${plural(forbidden.length, "setting")} cannot go in spec.kafka.config`,
      resource: forbidden[0][0],
      detail: `The operator owns them because it generates them from the resource, and it rejects the Kafka resource rather than merging them. Each is listed in the output with the field that replaces it: ${forbidden
        .slice(0, 6)
        .map(([key]) => key)
        .join(", ")}${forbidden.length > 6 ? `, and ${forbidden.length - 6} more` : ""}.`,
      fix: "Express each one through its resource field. Listeners and storage are the two that carry the most settings, and both are structured rather than a config passthrough.",
    });
  }

  const zkKeys = forbidden.filter(([key]) => key.startsWith("zookeeper."));
  if (zkKeys.length > 0) {
    findings.push({
      id: "KSTRIMZI_ZOOKEEPER",
      severity: "high",
      lens: "reliability",
      title: `${plural(zkKeys.length, "ZooKeeper setting")} have nowhere to go`,
      resource: zkKeys[0][0],
      detail:
        "Current Strimzi manages KRaft clusters through KafkaNodePool resources and does not take ZooKeeper configuration from you at all. The output above is a KRaft cluster with a dedicated controller pool, which is what a new Strimzi cluster should be.",
      fix: "Drop them. If you are migrating an existing ZooKeeper cluster into Strimzi rather than creating a new one, that is a data migration and not a config conversion.",
    });
  }

  if (replicas < 3) {
    findings.push({
      id: "KSTRIMZI_REPLICAS",
      severity: "medium",
      lens: "reliability",
      title: `${plural(replicas, "broker")} cannot hold the default replication factor of 3`,
      resource: "spec.replicas",
      detail:
        "Strimzi creates the internal topics using the offsets.topic.replication.factor and transaction.state.log.replication.factor in spec.kafka.config, and topic creation fails if those exceed the broker count. The cluster comes up and the first consumer group fails.",
      fix: `Set offsets.topic.replication.factor and transaction.state.log.replication.factor to ${replicas} in the config block, or run 3 brokers.`,
    });
  }

  const offsetsRf = entries.get("offsets.topic.replication.factor");
  if (offsetsRf !== undefined && Number(offsetsRf) > replicas) {
    findings.push({
      id: "KSTRIMZI_OFFSETS_RF",
      severity: "critical",
      lens: "validity",
      title: `offsets.topic.replication.factor is ${offsetsRf} with ${plural(replicas, "broker")}`,
      resource: "offsets.topic.replication.factor",
      detail:
        "__consumer_offsets cannot be created, so no consumer group can commit. The cluster starts and looks healthy until the first group tries to join, and the replication factor of an existing internal topic cannot be raised afterwards without a reassignment.",
      fix: `Either raise spec.replicas to ${offsetsRf} or lower this to ${replicas}. Getting it right before first start is much easier than fixing it after.`,
    });
  }

  findings.push({
    id: "KSTRIMZI_CERTS",
    severity: "info",
    lens: "security",
    title: "The operator issues and rotates the certificates",
    resource: "spec.kafka.listeners",
    detail:
      "Strimzi runs its own CA and gives every broker and every KafkaUser a certificate, renewing them on a schedule. That is why no ssl. setting belongs in the config block: supplying your own keystore path would be overwritten, and the mTLS setup this replaces is generated for you.",
    fix: "Nothing to do. To bring your own CA, replace the operator's CA Secrets rather than configuring paths.",
  });

  const serious = findings.filter((f) => f.severity !== "info");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${plural(allowed.length, "setting")} belong in spec.kafka.config, ${forbidden.length} do not`,
      detail:
        serious.length === 0
          ? "Nothing in this file collides with what the operator owns, so the config block below is the whole translation."
          : "The split is the point: an operator-owned key inside spec.kafka.config is rejected, so knowing which ones those are is most of the work.",
    },
    findings,
    formatted: out.join("\n"),
    formattedLabel: "Strimzi resources",
    formattedNote:
      "Two KafkaNodePool resources and one Kafka resource, which is the shape current Strimzi wants: brokers and controllers as separate pools with the node-pools and kraft annotations enabled. Listener and storage values are defaults rather than translations, because those are structured fields with no properties equivalent.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 3. KRaft Docker Compose
// ---------------------------------------------------------------------------

export interface ComposeSpec {
  brokers: number;
  combined: boolean;
  image: string;
  /** First host port. Broker n gets basePort + n - 1. */
  basePort: number;
  clusterId: string;
  autoCreate: boolean;
  includeUi: boolean;
  dataVolumes: boolean;
}

export const COMPOSE_SECTIONS: SpecSection[] = [
  {
    legend: "Cluster",
    hint: "A KRaft cluster with no ZooKeeper. Three brokers is the smallest that lets you set a replication factor of 3.",
    fields: [
      { name: "brokers", label: "Brokers", type: "number", value: 3, min: 1, max: 9, step: 1 },
      {
        name: "combined",
        label: "Combined broker and controller nodes",
        type: "checkbox",
        checked: true,
        hint: "Fine for a laptop. For anything real, controllers belong on their own nodes.",
      },
      {
        name: "image",
        label: "Image",
        type: "text",
        value: "apache/kafka:3.9.0",
        hint: "apache/kafka is the official image and needs no ZooKeeper. Confluent's cp-kafka uses different environment variable names.",
      },
      {
        name: "clusterId",
        label: "Cluster id",
        type: "text",
        value: "5L6g3nShT-eMCtK--X86sw",
        hint: "A base64 UUID, the same for every node. Generate one with kafka-storage.sh random-uuid rather than reusing this.",
      },
    ],
  },
  {
    legend: "Ports and storage",
    fields: [
      {
        name: "basePort",
        label: "First host port",
        type: "number",
        value: 9092,
        min: 1024,
        max: 65000,
        step: 1,
        hint: "Broker 1 gets this, broker 2 the next, and so on. These are the ports a client on your machine connects to.",
      },
      {
        name: "dataVolumes",
        label: "Named volumes for the log directories",
        type: "checkbox",
        checked: true,
        hint: "Without these the cluster loses everything on docker compose down, including the formatted metadata.",
      },
    ],
  },
  {
    legend: "Convenience",
    fields: [
      {
        name: "autoCreate",
        label: "Allow topic auto-creation",
        type: "checkbox",
        checked: false,
        hint: "Off is the production-shaped choice: an auto-created topic gets default partitions and replication factor with nobody deciding.",
      },
      {
        name: "includeUi",
        label: "Include a web UI service",
        type: "checkbox",
        checked: false,
        hint: "Adds kafka-ui on port 8080, reachable at localhost:8080 and talking to the brokers over the internal listener.",
      },
    ],
  },
];

export const readComposeSpec = (data: FormData): ComposeSpec => ({
  brokers: readNumber(data, "brokers", 3),
  combined: readBool(data, "combined"),
  image: readText(data, "image", "apache/kafka:3.9.0"),
  basePort: readNumber(data, "basePort", 9092),
  clusterId: readText(data, "clusterId", "5L6g3nShT-eMCtK--X86sw"),
  autoCreate: readBool(data, "autoCreate"),
  includeUi: readBool(data, "includeUi"),
  dataVolumes: readBool(data, "dataVolumes"),
});

export function generateCompose(spec: ComposeSpec): string {
  const brokers = Math.max(1, Math.min(9, Math.floor(spec.brokers)));
  const rf = Math.min(3, brokers);
  const lines: string[] = [];

  const voters = spec.combined
    ? Array.from({ length: brokers }, (_, i) => `${i + 1}@kafka-${i + 1}:9093`).join(",")
    : Array.from({ length: Math.min(3, brokers) }, (_, i) => `${100 + i + 1}@controller-${i + 1}:9093`).join(",");

  lines.push("# KRaft Kafka in Docker Compose. No ZooKeeper.");
  lines.push("#");
  lines.push("# The one thing that goes wrong here: a client on your machine and a");
  lines.push("# container on the compose network need DIFFERENT addresses for the same");
  lines.push("# broker. That is what the two listeners below are for. A single-listener");
  lines.push("# compose file works from exactly one of the two places and the failure");
  lines.push("# looks like a broker problem rather than an addressing one.");
  lines.push("#");
  lines.push("#   from your machine:      localhost:" + spec.basePort);
  lines.push("#   from another container: kafka-1:9092");
  lines.push("");
  lines.push("services:");

  if (!spec.combined) {
    for (let i = 1; i <= Math.min(3, brokers); i += 1) {
      const id = 100 + i;
      lines.push(`  controller-${i}:`);
      lines.push(`    image: ${spec.image}`);
      lines.push(`    container_name: controller-${i}`);
      lines.push("    environment:");
      lines.push(`      KAFKA_NODE_ID: ${id}`);
      lines.push("      KAFKA_PROCESS_ROLES: controller");
      lines.push("      KAFKA_LISTENERS: CONTROLLER://:9093");
      lines.push("      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER");
      lines.push("      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT");
      lines.push(`      KAFKA_CONTROLLER_QUORUM_VOTERS: ${voters}`);
      lines.push(`      CLUSTER_ID: ${spec.clusterId}`);
      lines.push("      KAFKA_LOG_DIRS: /var/lib/kafka/data");
      if (spec.dataVolumes) {
        lines.push("    volumes:");
        lines.push(`      - controller-${i}-data:/var/lib/kafka/data`);
      }
      lines.push("");
    }
  }

  // The HOST listener binds its own container port. Two listeners cannot share a
  // port: a broker told to bind 9092 twice refuses to start, so the container port
  // is fixed at 19092 and only the published host port varies per broker. Container
  // ports do not collide across services because each has its own namespace; host
  // ports do, which is why those are the ones that increment.
  const HOST_CONTAINER_PORT = 19092;

  for (let i = 1; i <= brokers; i += 1) {
    const hostPort = spec.basePort + i - 1;
    lines.push(`  kafka-${i}:`);
    lines.push(`    image: ${spec.image}`);
    lines.push(`    container_name: kafka-${i}`);
    lines.push("    ports:");
    lines.push(`      - "${hostPort}:${HOST_CONTAINER_PORT}"`);
    lines.push("    environment:");
    lines.push(`      KAFKA_NODE_ID: ${i}`);
    lines.push(`      KAFKA_PROCESS_ROLES: ${spec.combined ? "broker,controller" : "broker"}`);
    // Two listeners, and the host one advertises a different address on purpose.
    lines.push(
      `      KAFKA_LISTENERS: INTERNAL://:9092,HOST://:${HOST_CONTAINER_PORT}${spec.combined ? ",CONTROLLER://:9093" : ""}`,
    );
    lines.push(
      `      KAFKA_ADVERTISED_LISTENERS: INTERNAL://kafka-${i}:9092,HOST://localhost:${hostPort}`,
    );
    lines.push(
      `      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: INTERNAL:PLAINTEXT,HOST:PLAINTEXT${spec.combined ? ",CONTROLLER:PLAINTEXT" : ""}`,
    );
    lines.push("      KAFKA_INTER_BROKER_LISTENER_NAME: INTERNAL");
    lines.push("      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER");
    lines.push(`      KAFKA_CONTROLLER_QUORUM_VOTERS: ${voters}`);
    lines.push(`      CLUSTER_ID: ${spec.clusterId}`);
    lines.push("      KAFKA_LOG_DIRS: /var/lib/kafka/data");
    lines.push(`      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: ${rf}`);
    lines.push(`      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: ${rf}`);
    lines.push(`      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: ${Math.min(2, rf)}`);
    lines.push(`      KAFKA_DEFAULT_REPLICATION_FACTOR: ${rf}`);
    lines.push(`      KAFKA_MIN_INSYNC_REPLICAS: ${Math.min(2, rf)}`);
    lines.push(`      KAFKA_AUTO_CREATE_TOPICS_ENABLE: "${spec.autoCreate ? "true" : "false"}"`);
    lines.push("      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0");
    if (!spec.combined) {
      lines.push("    depends_on:");
      for (let c = 1; c <= Math.min(3, brokers); c += 1) lines.push(`      - controller-${c}`);
    }
    if (spec.dataVolumes) {
      lines.push("    volumes:");
      lines.push(`      - kafka-${i}-data:/var/lib/kafka/data`);
    }
    lines.push("");
  }

  if (spec.includeUi) {
    lines.push("  kafka-ui:");
    lines.push("    image: provectuslabs/kafka-ui:latest");
    lines.push("    container_name: kafka-ui");
    lines.push("    ports:");
    lines.push('      - "8080:8080"');
    lines.push("    environment:");
    lines.push("      KAFKA_CLUSTERS_0_NAME: local");
    lines.push(
      `      KAFKA_CLUSTERS_0_BOOTSTRAPSERVERS: ${Array.from({ length: brokers }, (_, i) => `kafka-${i + 1}:9092`).join(",")}`,
    );
    lines.push("    depends_on:");
    for (let i = 1; i <= brokers; i += 1) lines.push(`      - kafka-${i}`);
    lines.push("");
  }

  if (spec.dataVolumes) {
    lines.push("volumes:");
    for (let i = 1; i <= brokers; i += 1) lines.push(`  kafka-${i}-data: {}`);
    if (!spec.combined) {
      for (let i = 1; i <= Math.min(3, brokers); i += 1) lines.push(`  controller-${i}-data: {}`);
    }
  }

  const warnings: string[] = [];
  if (brokers < 3) {
    warnings.push(
      `# !! ${plural(brokers, "broker")} caps every replication factor at ${rf}. Internal topic replication is set to ${rf} above so the cluster starts, which means a config that works here will not transfer to a three-broker cluster unchanged.`,
    );
  }
  if (spec.combined && brokers > 3) {
    warnings.push(
      `# !! ${brokers} combined nodes means a ${brokers}-voter controller quorum, which is more voters than any cluster needs and makes every metadata write wait for a majority of ${brokers}. Use dedicated controllers past three nodes.`,
    );
  }
  if (spec.autoCreate) {
    warnings.push(
      "# !! Topic auto-creation is on, so a typo in a topic name silently creates a topic with the default partition count and replication factor instead of failing.",
    );
  }
  if (!spec.dataVolumes) {
    warnings.push(
      "# !! No volumes, so docker compose down loses the formatted metadata as well as the data. The cluster has to be recreated rather than restarted.",
    );
  }
  if (spec.clusterId === "5L6g3nShT-eMCtK--X86sw") {
    warnings.push(
      "# !! The cluster id is the example one. Generate your own with kafka-storage.sh random-uuid: two clusters sharing an id will refuse each other's nodes in confusing ways if they ever meet.",
    );
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("# --- worth knowing ---");
    lines.push(...warnings);
  }

  return lines.join("\n");
}

export function composeNotes(spec: ComposeSpec): string[] {
  const brokers = Math.max(1, Math.min(9, Math.floor(spec.brokers)));
  return [
    `Two listeners, not one. A client in another container reaches kafka-1:9092 and a client on your machine reaches localhost:${spec.basePort}, and a broker can only advertise one address per listener. This is the single most common reason a Docker Compose Kafka works from inside and not from outside, or the reverse.`,
    "The official apache/kafka image formats its log directory on first start when CLUSTER_ID is set, so there is no separate kafka-storage step here. Confluent's cp-kafka uses different variable names and needs its own setup.",
    `Internal topic replication is set to ${Math.min(3, brokers)} to match the broker count. Leaving the defaults on a small cluster is how a compose file comes up healthy and then fails the moment a consumer group tries to commit.`,
    "group.initial.rebalance.delay.ms is set to 0, which is wrong for production and right here: the default of 3 seconds exists so a starting fleet rebalances once rather than per arrival, and on a laptop it just makes every test wait.",
  ];
}
