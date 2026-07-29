// Kafka operational artefacts: partition reassignment JSON, Strimzi custom
// resources, mTLS setup, Schema Registry config, and an exactly-once config set.
//
// These are the pieces that are neither a client `.properties` nor a connector
// JSON, and each has a shape of its own.

import type { AnalysisResult, Finding } from "./findings";
import type { Diagram, DiagramSegment } from "./diagram";
import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText, readList } from "./spec-form";

// --- 1. partition reassignment JSON --------------------------------------
//
// The format is one array of objects and the field names are exact. The
// interesting part is not the JSON, it is that a reassignment moves every byte of
// every partition it touches, over the network, while the cluster serves traffic,
// and it cannot be cancelled cleanly on older versions. The throttle is not
// optional in practice.

export interface ReassignSpec {
  topic: string;
  partitionCount: number;
  brokers: string;
  replicationFactor: number;
  throttleMibPerSec: number;
  avgPartitionGiB: number;
  rackAware: boolean;
  racks: string;
}

export const REASSIGN_SECTIONS: SpecSection[] = [
  {
    legend: "What to move",
    fields: [
      { name: "topic", label: "Topic", type: "text", value: "orders", wide: true },
      { name: "partitionCount", label: "Partitions", type: "number", value: 12, min: 1, step: 1 },
      { name: "replicationFactor", label: "Target replication factor", type: "number", value: 3, min: 1, step: 1, hint: "A reassignment is also how you change the replication factor of an existing topic: there is no --alter for it." },
      { name: "avgPartitionGiB", label: "Average partition size, GiB", type: "number", value: 20, min: 0, step: 1, hint: "Used to estimate how long the move takes at the throttle you choose. This is the number people do not calculate before starting." },
    ],
  },
  {
    legend: "Where to move it",
    fields: [
      { name: "brokers", label: "Target broker ids", type: "text", value: "1,2,3,4,5,6", wide: true, hint: "Comma separated. Replicas are assigned round robin across these, offset per partition so leaders spread evenly." },
      { name: "rackAware", label: "Spread replicas across racks or zones", type: "checkbox", checked: true },
      { name: "racks", label: "Rack per broker, in the same order", type: "text", value: "a,b,c,a,b,c", wide: true, hint: "One entry per broker id above. A partition's replicas are placed in different racks where possible." },
      {
        name: "throttleMibPerSec",
        label: "Throttle, MiB/s per broker",
        type: "number",
        value: 50,
        min: 0,
        step: 10,
        hint: "Zero means unthrottled, which lets the move saturate the network and starve ordinary replication. This is the setting whose absence causes the outage.",
      },
    ],
  },
];

export const readReassignSpec = (data: FormData): ReassignSpec => ({
  topic: readText(data, "topic", "my-topic"),
  partitionCount: readNumber(data, "partitionCount", 12),
  brokers: readText(data, "brokers", "1,2,3"),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  throttleMibPerSec: readNumber(data, "throttleMibPerSec", 50),
  avgPartitionGiB: readNumber(data, "avgPartitionGiB", 20),
  rackAware: readBool(data, "rackAware"),
  racks: readText(data, "racks", ""),
});

export interface Assignment {
  partition: number;
  replicas: number[];
}

/**
 * Round robin with a per-partition offset, which is what Kafka's own assigner
 * does and why it matters: without the offset every partition would put its
 * leader on the same broker, so one broker takes every write.
 *
 * Rack awareness places each partition's replicas in different racks where the
 * rack count allows, which is what makes a zone failure survivable rather than
 * merely making the replica count look right.
 */
export function buildAssignments(spec: ReassignSpec): Assignment[] {
  const brokers = spec.brokers
    .split(",")
    .map((b) => parseInt(b.trim(), 10))
    .filter((b) => Number.isFinite(b));
  if (brokers.length === 0) return [];

  // Capped at the broker count, because a partition cannot hold two replicas on
  // one broker and Kafka rejects an assignment that tries.
  const rf = Math.max(1, Math.min(spec.replicationFactor, brokers.length));
  const rackOf = new Map<number, string>();
  if (spec.rackAware) {
    const racks = spec.racks.split(",").map((r) => r.trim());
    brokers.forEach((b, i) => rackOf.set(b, racks[i] ?? String(i)));
  }

  const assignments: Assignment[] = [];
  for (let p = 0; p < spec.partitionCount; p += 1) {
    const replicas: number[] = [];
    const usedRacks = new Set<string>();
    // Start each partition at a different broker so leadership spreads.
    let i = p % brokers.length;
    let attempts = 0;
    while (replicas.length < rf && attempts < brokers.length * 2) {
      const broker = brokers[i % brokers.length];
      const rack = rackOf.get(broker);
      const rackFree = !spec.rackAware || rack === undefined || !usedRacks.has(rack);
      if (!replicas.includes(broker) && rackFree) {
        replicas.push(broker);
        if (rack !== undefined) usedRacks.add(rack);
      }
      i += 1;
      attempts += 1;
    }
    // If rack constraints could not be satisfied, fill the rest ignoring them
    // rather than emitting a partition with too few replicas.
    //
    // Bounded by the broker count rather than by `replicas.length < rf` alone.
    // Mutation testing found that an uncapped `rf` makes the unbounded form loop
    // forever: once every broker is already a replica, nothing is ever pushed and
    // the condition never becomes false. The cap above makes that unreachable
    // today, and a loop that terminates only because of a guard somewhere else is
    // the kind of thing that breaks the next time the guard moves.
    let j = p % brokers.length;
    for (let step = 0; step < brokers.length && replicas.length < rf; step += 1) {
      const broker = brokers[(j + step) % brokers.length];
      if (!replicas.includes(broker)) replicas.push(broker);
    }
    assignments.push({ partition: p, replicas });
  }
  return assignments;
}

export function generateReassignJson(spec: ReassignSpec): string {
  const assignments = buildAssignments(spec);
  const topic = spec.topic.trim() || "my-topic";
  const lines: string[] = [];

  lines.push("{");
  lines.push('  "version": 1,');
  lines.push('  "partitions": [');
  assignments.forEach((a, i) => {
    lines.push(
      `    { "topic": ${JSON.stringify(topic)}, "partition": ${a.partition}, "replicas": [${a.replicas.join(", ")}] }${
        i === assignments.length - 1 ? "" : ","
      }`,
    );
  });
  lines.push("  ]");
  lines.push("}");

  const throttleBytes = Math.round(spec.throttleMibPerSec * 1024 * 1024);
  const commands = [
    "",
    "# Save the JSON above as reassignment.json, then:",
    "",
    "# 1. Verify it parses and see the current assignment first.",
    "kafka-reassign-partitions.sh --bootstrap-server <broker>:9093 \\",
    "  --command-config client.properties \\",
    `  --topics-to-move-json-file topics.json --broker-list ${spec.brokers} --generate`,
    "",
    "# 2. Execute WITH a throttle. Without one the move saturates the network and",
    "#    starves ordinary replication, which is how a reassignment becomes an outage.",
    "kafka-reassign-partitions.sh --bootstrap-server <broker>:9093 \\",
    "  --command-config client.properties \\",
    "  --reassignment-json-file reassignment.json \\",
    spec.throttleMibPerSec > 0 ? `  --throttle ${throttleBytes} \\` : "  # NO THROTTLE SET, see the notes \\",
    "  --execute",
    "",
    "# 3. Poll until complete. This also REMOVES the throttle, which is the step",
    "#    people skip: a throttle left in place limits normal replication forever.",
    "kafka-reassign-partitions.sh --bootstrap-server <broker>:9093 \\",
    "  --command-config client.properties \\",
    "  --reassignment-json-file reassignment.json --verify",
  ].join("\n");

  return `${lines.join("\n")}\n${commands}`;
}

export function reassignNotes(spec: ReassignSpec): string[] {
  const notes: string[] = [];
  const assignments = buildAssignments(spec);
  const totalGiB = spec.partitionCount * spec.avgPartitionGiB * Math.max(1, spec.replicationFactor);
  const hours = spec.throttleMibPerSec > 0 ? (totalGiB * 1024) / spec.throttleMibPerSec / 3600 : 0;

  if (spec.throttleMibPerSec > 0 && spec.avgPartitionGiB > 0) {
    notes.push(
      `Moving ${spec.partitionCount} partitions of about ${spec.avgPartitionGiB} GiB at replication factor ${spec.replicationFactor} is roughly ${Math.round(totalGiB)} GiB of data. At ${spec.throttleMibPerSec} MiB/s per broker that is on the order of ${hours < 1 ? `${Math.round(hours * 60)} minutes` : `${hours.toFixed(1)} hours`}, and it runs while the cluster serves traffic. Knowing this before starting is the difference between a planned migration and a surprise.`,
    );
  }

  if (spec.throttleMibPerSec === 0) {
    notes.push(
      "No throttle. A reassignment without one moves data as fast as the network allows, which starves ordinary replica fetching, pushes partitions out of sync, and can take a cluster below min.insync.replicas so acks=all writes start failing. This is the single most common way a routine rebalance becomes an incident. Set a throttle.",
    );
  }

  notes.push(
    "Remember the third command. --verify is not only a progress check: it removes the throttle. A throttle left behind after a completed reassignment limits normal replication indefinitely, and the symptom is replicas that fall behind for no visible reason weeks later.",
  );

  notes.push(
    "This is also the only way to change the replication factor of an existing topic. There is no --alter for it: you write a reassignment with the replica list you want and execute it, which is why the JSON has an explicit replicas array rather than a count.",
  );

  if (spec.rackAware) {
    const racks = spec.racks.split(",").map((r) => r.trim()).filter(Boolean);
    const distinct = new Set(racks).size;
    if (distinct < spec.replicationFactor) {
      notes.push(
        `There are ${distinct} distinct rack${distinct === 1 ? "" : "s"} and a replication factor of ${spec.replicationFactor}, so at least two replicas of some partition share a rack. A zone failure then takes more than one replica of that partition, which is exactly what rack awareness is meant to prevent. Either add racks or lower the replication factor.`,
      );
    } else {
      notes.push(
        `Every partition's replicas are placed in ${spec.replicationFactor} different racks, so losing one rack loses at most one replica per partition. That is what makes min.insync.replicas meaningful during a zone failure rather than only during a single broker restart.`,
      );
    }
  } else {
    notes.push(
      "Rack awareness is off, so replicas are assigned by broker id only. If your brokers span availability zones, some partition will have two or three replicas in one zone, and a zone failure takes that partition below its minimum in-sync replicas however high the replication factor is.",
    );
  }

  const leaders = new Map<number, number>();
  for (const a of assignments) leaders.set(a.replicas[0], (leaders.get(a.replicas[0]) ?? 0) + 1);
  const spread = [...leaders.values()];
  const maxLead = Math.max(...spread, 0);
  const minLead = Math.min(...spread, 0);
  notes.push(
    `Leadership is the first replica in each list. This assignment gives between ${minLead} and ${maxLead} leader partitions per broker, because each partition starts its round robin at a different broker. Assigning every partition the same replica order is the mistake that puts every write on one broker while the replica counts look perfectly balanced.`,
  );

  notes.push(
    "A reassignment in progress cannot be cleanly cancelled before Kafka 2.6, and even after it the cancellation itself moves data back. Treat starting one as a commitment, and start with a small subset of partitions rather than a whole topic if the cluster is under load.",
  );
  return notes;
}

export function reassignDiagram(spec: ReassignSpec): Diagram | null {
  const assignments = buildAssignments(spec);
  if (assignments.length === 0) return null;
  const brokers = [...new Set(assignments.flatMap((a) => a.replicas))].sort((a, b) => a - b);
  const leaderCount = new Map<number, number>();
  const replicaCount = new Map<number, number>();
  for (const a of assignments) {
    leaderCount.set(a.replicas[0], (leaderCount.get(a.replicas[0]) ?? 0) + 1);
    for (const r of a.replicas) replicaCount.set(r, (replicaCount.get(r) ?? 0) + 1);
  }

  const TONES = ["brand", "sky", "violet", "emerald"] as const;
  const segments: DiagramSegment[] = brokers.map((b, i) => ({
    label: `broker ${b}: ${leaderCount.get(b) ?? 0}`,
    size: leaderCount.get(b) ?? 0,
    tone: TONES[i % TONES.length],
    title: `Broker ${b} leads ${leaderCount.get(b) ?? 0} partitions and holds ${replicaCount.get(b) ?? 0} replicas`,
  })).filter((s) => s.size > 0);

  if (segments.length === 0) return null;

  return {
    start: "0",
    end: `${spec.partitionCount} leader partitions`,
    segments,
    tracks: {
      axisStart: 0,
      axisSize: Math.max(...replicaCount.values(), 1),
      rows: brokers.map((b, i) => ({
        label: `broker ${b} replicas`,
        spans: [{ start: 0, size: replicaCount.get(b) ?? 0, tone: TONES[i % TONES.length], title: `${replicaCount.get(b) ?? 0} replicas` }],
      })),
    },
    caption:
      "Leadership is the first replica in each list, so an even replica count with uneven leadership still puts the write load on one broker. Both are shown for that reason.",
  };
}

// --- 2. Strimzi KafkaTopic and KafkaUser ---------------------------------

export interface StrimziSpec {
  clusterName: string;
  namespace: string;
  topicName: string;
  partitions: number;
  replicas: number;
  minInsyncReplicas: number;
  retentionDays: number;
  userName: string;
  authentication: "scram-sha-512" | "tls";
  access: "produce" | "consume" | "both";
  consumerGroup: string;
  quotaMibPerSec: number;
}

export const STRIMZI_SECTIONS: SpecSection[] = [
  {
    legend: "Cluster",
    hint: "The operator finds these resources by a label naming the cluster. Without it they are ignored silently, which is the most common Strimzi surprise.",
    fields: [
      { name: "clusterName", label: "Kafka cluster name", type: "text", value: "my-cluster", hint: "Becomes the strimzi.io/cluster label. A typo means the resource is created and never acted on." },
      { name: "namespace", label: "Namespace", type: "text", value: "kafka" },
    ],
  },
  {
    legend: "KafkaTopic",
    fields: [
      { name: "topicName", label: "Topic name", type: "text", value: "orders", wide: true, hint: "spec.topicName can differ from metadata.name, which is how you create a topic whose name is not a valid Kubernetes object name." },
      { name: "partitions", label: "Partitions", type: "number", value: 12, min: 1, step: 1 },
      { name: "replicas", label: "Replicas", type: "number", value: 3, min: 1, step: 1 },
      { name: "minInsyncReplicas", label: "min.insync.replicas", type: "number", value: 2, min: 1, step: 1 },
      { name: "retentionDays", label: "Retention, days", type: "number", value: 7, min: 0, step: 1 },
    ],
  },
  {
    legend: "KafkaUser",
    fields: [
      { name: "userName", label: "User name", type: "text", value: "orders-service", hint: "Becomes the principal. With TLS authentication the principal is CN=<name>, which is what the ACLs must match." },
      {
        name: "authentication",
        label: "Authentication",
        type: "select",
        value: "scram-sha-512",
        options: [
          { value: "scram-sha-512", label: "SCRAM-SHA-512, operator creates a password Secret" },
          { value: "tls", label: "TLS, operator issues a client certificate" },
        ],
      },
      {
        name: "access",
        label: "Access",
        type: "select",
        value: "produce",
        options: [
          { value: "produce", label: "Produce" },
          { value: "consume", label: "Consume" },
          { value: "both", label: "Both" },
        ],
      },
      { name: "consumerGroup", label: "Consumer group", type: "text", value: "orders-processor", hint: "Needed for consume. A group is a separate resource in Kafka ACLs and the operator writes it as one." },
      { name: "quotaMibPerSec", label: "Quota, MiB/s per broker", type: "number", value: 0, min: 0, step: 1, hint: "Zero omits the quota block. Remember it is per broker." },
    ],
  },
];

export const readStrimziSpec = (data: FormData): StrimziSpec => ({
  clusterName: readText(data, "clusterName", "my-cluster"),
  namespace: readText(data, "namespace", "kafka"),
  topicName: readText(data, "topicName", "my-topic"),
  partitions: readNumber(data, "partitions", 12),
  replicas: readNumber(data, "replicas", 3),
  minInsyncReplicas: readNumber(data, "minInsyncReplicas", 2),
  retentionDays: readNumber(data, "retentionDays", 7),
  userName: readText(data, "userName", "my-user"),
  authentication: readText(data, "authentication", "scram-sha-512") as StrimziSpec["authentication"],
  access: readText(data, "access", "produce") as StrimziSpec["access"],
  consumerGroup: readText(data, "consumerGroup", "my-group"),
  quotaMibPerSec: readNumber(data, "quotaMibPerSec", 0),
});

/** A Kubernetes object name is a DNS label: lowercase, and no dots or underscores.
 *  A Kafka topic name allows both, which is why the two names can differ. */
export const toObjectName = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 63) || "unnamed";

export function generateStrimziResources(spec: StrimziSpec): string {
  const topicObject = toObjectName(spec.topicName);
  const userObject = toObjectName(spec.userName);
  const lines: string[] = [];

  lines.push("apiVersion: kafka.strimzi.io/v1beta2");
  lines.push("kind: KafkaTopic");
  lines.push("metadata:");
  lines.push(`  name: ${topicObject}`);
  lines.push(`  namespace: ${spec.namespace}`);
  lines.push("  labels:");
  lines.push("    # Without this label the operator ignores the resource entirely.");
  lines.push(`    strimzi.io/cluster: ${spec.clusterName}`);
  lines.push("spec:");
  if (topicObject !== spec.topicName) {
    lines.push("  # The Kafka topic name differs from the object name, because a");
    lines.push("  # Kubernetes name cannot contain a dot or an underscore.");
    lines.push(`  topicName: ${spec.topicName}`);
  }
  lines.push(`  partitions: ${spec.partitions}`);
  lines.push(`  replicas: ${spec.replicas}`);
  lines.push("  config:");
  lines.push(`    min.insync.replicas: ${spec.minInsyncReplicas}`);
  if (spec.retentionDays > 0) lines.push(`    retention.ms: ${spec.retentionDays * 86400000}`);
  lines.push("---");
  lines.push("apiVersion: kafka.strimzi.io/v1beta2");
  lines.push("kind: KafkaUser");
  lines.push("metadata:");
  lines.push(`  name: ${userObject}`);
  lines.push(`  namespace: ${spec.namespace}`);
  lines.push("  labels:");
  lines.push(`    strimzi.io/cluster: ${spec.clusterName}`);
  lines.push("spec:");
  lines.push("  authentication:");
  lines.push(`    type: ${spec.authentication}`);
  lines.push("  authorization:");
  lines.push("    type: simple");
  lines.push("    acls:");

  const wants = (kind: "produce" | "consume") => spec.access === kind || spec.access === "both";
  if (wants("produce")) {
    lines.push("      # Write needs Describe as well: a producer fetches metadata first.");
    lines.push("      - resource:");
    lines.push("          type: topic");
    lines.push(`          name: ${spec.topicName}`);
    lines.push("        operations: [Write, Describe]");
  }
  if (wants("consume")) {
    lines.push("      - resource:");
    lines.push("          type: topic");
    lines.push(`          name: ${spec.topicName}`);
    lines.push("        operations: [Read, Describe]");
    lines.push("      # The group is a separate resource type. Forgetting it is the");
    lines.push("      # most common Kafka ACL mistake.");
    lines.push("      - resource:");
    lines.push("          type: group");
    lines.push(`          name: ${spec.consumerGroup}`);
    lines.push("        operations: [Read]");
  }

  if (spec.quotaMibPerSec > 0) {
    const bytes = Math.round(spec.quotaMibPerSec * 1024 * 1024);
    lines.push("  quotas:");
    lines.push("    # Per broker, not per cluster.");
    if (wants("produce")) lines.push(`    producerByteRate: ${bytes}`);
    if (wants("consume")) lines.push(`    consumerByteRate: ${bytes}`);
    lines.push("    requestPercentage: 200");
  }

  lines.push("");
  lines.push("# The operator creates a Secret named after the KafkaUser holding the");
  if (spec.authentication === "scram-sha-512") {
    lines.push(`# generated password. Read it with:`);
    lines.push(`#   kubectl -n ${spec.namespace} get secret ${userObject} -o jsonpath='{.data.password}' | base64 -d`);
    lines.push("# Mount that Secret rather than copying the value anywhere.");
  } else {
    lines.push(`# client certificate and key. Read it with:`);
    lines.push(`#   kubectl -n ${spec.namespace} get secret ${userObject} -o jsonpath='{.data.user\\.p12}' | base64 -d > user.p12`);
    lines.push(`# The principal is CN=${spec.userName}, which is what the ACLs match on.`);
  }
  return lines.join("\n");
}

export function strimziNotes(spec: StrimziSpec): string[] {
  const notes: string[] = [];
  const topicObject = toObjectName(spec.topicName);
  const userObject = toObjectName(spec.userName);

  notes.push(
    `The strimzi.io/cluster label is what connects these resources to a Kafka cluster. Without it, or with a typo in "${spec.clusterName}", both resources are created successfully by Kubernetes and ignored entirely by the operator. There is no error: kubectl reports the object exists and nothing happens in Kafka.`,
  );

  if (topicObject !== spec.topicName) {
    notes.push(
      `"${spec.topicName}" is not a valid Kubernetes object name, so the object is named ${topicObject} and spec.topicName carries the real name. That mapping is why the two fields exist, and it means kubectl get kafkatopic shows a name that is not the topic name.`,
    );
  }
  if (userObject !== spec.userName) {
    notes.push(
      `The KafkaUser object is named ${userObject} rather than "${spec.userName}", because of the same Kubernetes naming rules. The principal is still derived from the object name, so check it matches what your ACLs and your client expect.`,
    );
  }

  if (spec.authentication === "tls") {
    notes.push(
      `With TLS authentication the principal is CN=${userObject}, not the plain name. Every ACL has to match that distinguished name, and ssl.principal.mapping.rules on the broker decides whether it is shortened. An mTLS client that authenticates successfully and is authorised for nothing is almost always this.`,
    );
  } else {
    notes.push(
      "The operator generates a SCRAM password and puts it in a Secret named after the KafkaUser. Mount that Secret rather than reading the value and pasting it into a config: the operator can rotate it, and a copied value silently stops working when it does.",
    );
  }

  if (spec.minInsyncReplicas >= spec.replicas) {
    notes.push(
      `min.insync.replicas=${spec.minInsyncReplicas} with replicas=${spec.replicas} leaves no slack, so acks=all writes stop the moment one broker restarts, including during an operator-driven rolling update. Strimzi performs those routinely, so this configuration turns a normal upgrade into an outage.`,
    );
  }

  if (spec.access === "produce" || spec.access === "both") {
    notes.push(
      "The write ACL includes Describe. A producer fetches metadata before its first send, so Write alone fails at startup with an error naming the topic, which reads as though the topic does not exist.",
    );
  }
  if (spec.access === "consume" || spec.access === "both") {
    notes.push(
      "The group ACL is separate from the topic ACL. A consumer with topic Read and no group Read fails on joining the group, and the message mentions the group id in a way that looks like a configuration typo.",
    );
  }
  if (spec.quotaMibPerSec > 0) {
    notes.push(
      `The quota is per broker. ${spec.quotaMibPerSec} MiB/s against a six broker cluster is up to ${spec.quotaMibPerSec * 6} MiB/s from this user in total, which is the figure to compare against capacity.`,
    );
  }
  notes.push(
    "Strimzi's topic operator reconciles in both directions depending on its mode, so a change made directly with kafka-configs.sh can be reverted, or can cause the resource and the topic to disagree. Pick one place to make changes and treat the other as read-only.",
  );
  return notes;
}

// --- 3. mTLS setup -------------------------------------------------------

export interface MtlsSpec {
  commonName: string;
  organisation: string;
  validityDays: number;
  keyAlgorithm: "RSA" | "EC";
  storeType: "PKCS12" | "JKS";
  secretPath: string;
  mappingRule: boolean;
}

export const MTLS_SECTIONS: SpecSection[] = [
  {
    legend: "Client identity",
    hint: "With mTLS the certificate IS the identity, so the distinguished name here is what every ACL has to match.",
    fields: [
      { name: "commonName", label: "Common name (CN)", type: "text", value: "orders-service", wide: true, hint: "The principal becomes CN=orders-service,O=... unless a mapping rule shortens it." },
      { name: "organisation", label: "Organisation (O)", type: "text", value: "example", wide: true },
      { name: "validityDays", label: "Validity, days", type: "number", value: 365, min: 1, step: 1, hint: "A client certificate that expires takes the client down with no warning. Shorter is safer only if rotation is automated." },
      {
        name: "keyAlgorithm",
        label: "Key algorithm",
        type: "select",
        value: "RSA",
        options: [
          { value: "RSA", label: "RSA 4096, universally supported" },
          { value: "EC", label: "EC P-256, smaller and faster" },
        ],
      },
      {
        name: "storeType",
        label: "Store type",
        type: "select",
        value: "PKCS12",
        options: [
          { value: "PKCS12", label: "PKCS12, the standard format" },
          { value: "JKS", label: "JKS, proprietary and deprecated by Java" },
        ],
      },
      { name: "secretPath", label: "Mounted secret for the store passwords", type: "text", value: "/mnt/secrets/kafka.properties", wide: true },
      { name: "mappingRule", label: "Shorten the principal to just the CN on the broker", type: "checkbox", checked: true },
    ],
  },
];

export const readMtlsSpec = (data: FormData): MtlsSpec => ({
  commonName: readText(data, "commonName", "client"),
  organisation: readText(data, "organisation", "example"),
  validityDays: readNumber(data, "validityDays", 365),
  keyAlgorithm: readText(data, "keyAlgorithm", "RSA") as MtlsSpec["keyAlgorithm"],
  storeType: readText(data, "storeType", "PKCS12") as MtlsSpec["storeType"],
  secretPath: readText(data, "secretPath", "/mnt/secrets/kafka.properties"),
  mappingRule: readBool(data, "mappingRule"),
});

export function generateMtlsSetup(spec: MtlsSpec): string {
  const cn = spec.commonName.trim() || "client";
  const o = spec.organisation.trim() || "example";
  const dn = `CN=${cn},O=${o}`;
  const ext = spec.storeType === "PKCS12" ? "p12" : "jks";
  const keyOpts =
    spec.keyAlgorithm === "EC" ? "-keyalg EC -groupname secp256r1" : "-keyalg RSA -keysize 4096";

  const lines: string[] = [];
  lines.push("# Kafka mTLS client setup. No password appears in the config that follows:");
  lines.push("# the store passwords are referenced from a mounted secret.");
  lines.push("#");
  lines.push("# Set these in your shell, from your secret manager, not from a file in git.");
  lines.push("export STORE_PASS=\"$(openssl rand -base64 32)\"");
  lines.push("");
  lines.push("# 1. A key pair and a certificate signing request for this client.");
  lines.push(`keytool -genkeypair -alias ${cn} ${keyOpts} \\`);
  lines.push(`  -dname "${dn}" -validity ${spec.validityDays} \\`);
  lines.push(`  -keystore ${cn}.keystore.${ext} -storetype ${spec.storeType} \\`);
  lines.push('  -storepass "$STORE_PASS" -keypass "$STORE_PASS"');
  lines.push("");
  lines.push(`keytool -certreq -alias ${cn} -file ${cn}.csr \\`);
  lines.push(`  -keystore ${cn}.keystore.${ext} -storetype ${spec.storeType} \\`);
  lines.push('  -storepass "$STORE_PASS"');
  lines.push("");
  lines.push("# 2. Sign it with YOUR CA, the same one the brokers trust. A self-signed");
  lines.push("#    client certificate is not authentication: the broker has to be able");
  lines.push("#    to build a path to a CA in its truststore.");
  lines.push(`openssl x509 -req -in ${cn}.csr -CA ca.crt -CAkey ca.key -CAcreateserial \\`);
  lines.push(`  -out ${cn}.crt -days ${spec.validityDays} -sha256`);
  lines.push("");
  lines.push("# 3. Import the CA first, then the signed certificate. In that order:");
  lines.push("#    importing the client certificate before its issuer fails, because");
  lines.push("#    keytool cannot build the chain.");
  lines.push(`keytool -importcert -alias ca -file ca.crt -noprompt \\`);
  lines.push(`  -keystore ${cn}.keystore.${ext} -storetype ${spec.storeType} -storepass "$STORE_PASS"`);
  lines.push(`keytool -importcert -alias ${cn} -file ${cn}.crt \\`);
  lines.push(`  -keystore ${cn}.keystore.${ext} -storetype ${spec.storeType} -storepass "$STORE_PASS"`);
  lines.push("");
  lines.push("# 4. A truststore holding the CA, so this client can verify the broker.");
  lines.push("#    The CA, not the broker certificate: pinning the leaf breaks on renewal.");
  lines.push(`keytool -importcert -alias ca -file ca.crt -noprompt \\`);
  lines.push(`  -keystore truststore.${ext} -storetype ${spec.storeType} -storepass "$STORE_PASS"`);
  lines.push("");
  lines.push("# 5. Put the passwords where the config below reads them from.");
  lines.push(`cat > ${spec.secretPath} <<EOF`);
  lines.push("keystorePassword=$STORE_PASS");
  lines.push("truststorePassword=$STORE_PASS");
  lines.push("keyPassword=$STORE_PASS");
  lines.push("EOF");
  lines.push(`chmod 0400 ${spec.secretPath}`);
  lines.push("");
  lines.push("# --- client.properties ---");
  lines.push("");
  lines.push("security.protocol=SSL");
  lines.push(`ssl.keystore.location=/mnt/certs/${cn}.keystore.${ext}`);
  lines.push(`ssl.keystore.type=${spec.storeType}`);
  lines.push(`ssl.keystore.password=\${file:${spec.secretPath}:keystorePassword}`);
  lines.push(`ssl.key.password=\${file:${spec.secretPath}:keyPassword}`);
  lines.push(`ssl.truststore.location=/mnt/certs/truststore.${ext}`);
  lines.push(`ssl.truststore.type=${spec.storeType}`);
  lines.push(`ssl.truststore.password=\${file:${spec.secretPath}:truststorePassword}`);
  lines.push("# The empty string here disables hostname verification, which makes the");
  lines.push("# connection encrypted against an unverified peer. Leave it set.");
  lines.push("ssl.endpoint.identification.algorithm=https");
  lines.push("config.providers=file");
  lines.push("config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider");
  lines.push("");
  lines.push("# --- on the broker ---");
  lines.push("");
  lines.push("# Require a client certificate rather than merely accepting one.");
  lines.push("ssl.client.auth=required");
  if (spec.mappingRule) {
    lines.push("# Maps the full DN down to just the CN, so ACLs name User:" + cn);
    lines.push("# instead of the whole distinguished name.");
    lines.push("ssl.principal.mapping.rules=RULE:^CN=([^,]*).*$/$1/,DEFAULT");
    lines.push("");
    lines.push(`# Then the ACL principal is: User:${cn}`);
  } else {
    lines.push("# No mapping rule, so the principal is the full distinguished name and");
    lines.push("# every ACL has to spell it out exactly, including field order.");
    lines.push("");
    lines.push(`# The ACL principal is: User:${dn}`);
  }
  return lines.join("\n");
}

export function mtlsNotes(spec: MtlsSpec): string[] {
  const cn = spec.commonName.trim() || "client";
  const dn = `CN=${cn},O=${spec.organisation.trim() || "example"}`;
  const notes: string[] = [];

  notes.push(
    spec.mappingRule
      ? `With the mapping rule, the ACL principal is User:${cn}. Without it, it is User:${dn} including the field order exactly as the certificate has it. This is where mTLS authorization goes wrong: the client authenticates successfully, the broker derives a principal nobody wrote an ACL for, and every request is denied while the TLS handshake looks perfect.`
      : `The ACL principal is the full distinguished name, User:${dn}, and every ACL must match it exactly including field order. A certificate reissued with the fields in a different order produces a different principal and silently loses all its permissions. The mapping rule exists to avoid that.`,
  );

  notes.push(
    "Import the CA before the signed certificate. keytool cannot build a chain to an issuer it does not already hold, so importing them the other way round fails with a message about a reply not being trusted, which reads as though the certificate is bad.",
  );
  notes.push(
    "The truststore holds the CA, not the broker's own certificate. Pinning the broker leaf works until the broker certificate is renewed and then every client fails at once. The CA is the thing with the long life.",
  );
  if (spec.storeType === "JKS") {
    notes.push(
      "JKS is a proprietary format Java has deprecated in favour of PKCS12, and newer JDKs warn on every use. PKCS12 is the portable choice and works with openssl directly, which matters when something other than a JVM needs the same certificate.",
    );
  }
  notes.push(
    `ssl.client.auth=required is on the broker, and it is the setting that makes this authentication rather than encryption. With "requested" the broker accepts a connection with no client certificate, and that connection is then anonymous: any ACL granting ANONYMOUS applies to it, and if allow.everyone.if.no.acl.found is set it has full access.`,
  );
  notes.push(
    `Certificate expiry is a scheduled outage. ${spec.validityDays} days from issue, every client using this certificate stops connecting, and the error is a handshake failure that names neither the certificate nor the expiry. Short validity is only safer than long if rotation is automated: otherwise it just makes the outage sooner.`,
  );
  notes.push(
    "No password appears in the generated config: the store passwords are referenced from a mounted secret through FileConfigProvider. config.providers is emitted with it, because without that the reference resolves to the literal string and the store fails to open with a message about an incorrect password.",
  );
  notes.push(
    "The TLS decoder and the kubeconfig viewer on this site read certificates without sending them anywhere, which is the safe way to check what a keystore actually contains and when it expires.",
  );
  return notes;
}

// --- 4. Schema Registry --------------------------------------------------

export interface RegistrySpec {
  compatibility: "BACKWARD" | "BACKWARD_TRANSITIVE" | "FORWARD" | "FORWARD_TRANSITIVE" | "FULL" | "FULL_TRANSITIVE" | "NONE";
  mode: "READWRITE" | "READONLY" | "IMPORT";
  bootstrap: string;
  topicName: string;
  replicationFactor: number;
  authEnabled: boolean;
  secretPath: string;
  subjectStrategy: "TopicNameStrategy" | "RecordNameStrategy" | "TopicRecordNameStrategy";
}

export const REGISTRY_SECTIONS: SpecSection[] = [
  {
    legend: "Compatibility",
    hint: "This is the whole point of a registry, and the direction is about which side you can deploy first.",
    fields: [
      {
        name: "compatibility",
        label: "Compatibility level",
        type: "select",
        value: "BACKWARD",
        options: [
          { value: "BACKWARD", label: "BACKWARD, new schema reads old data (default)" },
          { value: "BACKWARD_TRANSITIVE", label: "BACKWARD_TRANSITIVE, against every past version" },
          { value: "FORWARD", label: "FORWARD, old schema reads new data" },
          { value: "FORWARD_TRANSITIVE", label: "FORWARD_TRANSITIVE" },
          { value: "FULL", label: "FULL, both directions" },
          { value: "FULL_TRANSITIVE", label: "FULL_TRANSITIVE" },
          { value: "NONE", label: "NONE, no checking at all" },
        ],
      },
      {
        name: "subjectStrategy",
        label: "Subject name strategy",
        type: "select",
        value: "TopicNameStrategy",
        options: [
          { value: "TopicNameStrategy", label: "TopicNameStrategy, one schema per topic (default)" },
          { value: "RecordNameStrategy", label: "RecordNameStrategy, one schema per record type" },
          { value: "TopicRecordNameStrategy", label: "TopicRecordNameStrategy, both" },
        ],
        hint: "TopicNameStrategy means a topic holds one type. Several event types on one topic needs one of the others, and changing it later orphans the existing subjects.",
      },
      {
        name: "mode",
        label: "mode",
        type: "select",
        value: "READWRITE",
        options: [
          { value: "READWRITE", label: "READWRITE, normal" },
          { value: "READONLY", label: "READONLY, no new schemas" },
          { value: "IMPORT", label: "IMPORT, for migrating with ids preserved" },
        ],
      },
    ],
  },
  {
    legend: "Storage and access",
    fields: [
      { name: "bootstrap", label: "kafkastore.bootstrap.servers", type: "text", value: "broker-1:9093,broker-2:9093", wide: true },
      { name: "topicName", label: "kafkastore.topic", type: "text", value: "_schemas", hint: "The registry stores every schema in this compacted Kafka topic. It IS the database." },
      { name: "replicationFactor", label: "Schemas topic replication factor", type: "number", value: 3, min: 1, step: 1 },
      { name: "authEnabled", label: "Require authentication to the registry itself", type: "checkbox", checked: true },
      { name: "secretPath", label: "Mounted secret for credentials", type: "text", value: "/mnt/secrets/registry.properties", wide: true },
    ],
  },
];

export const readRegistrySpec = (data: FormData): RegistrySpec => ({
  compatibility: readText(data, "compatibility", "BACKWARD") as RegistrySpec["compatibility"],
  mode: readText(data, "mode", "READWRITE") as RegistrySpec["mode"],
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  topicName: readText(data, "topicName", "_schemas"),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  authEnabled: readBool(data, "authEnabled"),
  secretPath: readText(data, "secretPath", "/mnt/secrets/registry.properties"),
  subjectStrategy: readText(data, "subjectStrategy", "TopicNameStrategy") as RegistrySpec["subjectStrategy"],
});

export function generateRegistryConfig(spec: RegistrySpec): string {
  const lines: string[] = [];
  lines.push("# Confluent Schema Registry");
  lines.push("# Generated by cloudopstoolkit.com. No credential is present.");
  lines.push("");
  lines.push("listeners=http://0.0.0.0:8081");
  lines.push("host.name=schema-registry");
  lines.push("");
  lines.push("# The registry's database is a compacted Kafka topic. Losing it loses");
  lines.push("# every schema, and every message written with a schema id becomes");
  lines.push("# undecodable, because the id is all the record carries.");
  lines.push(`kafkastore.bootstrap.servers=${spec.bootstrap}`);
  lines.push(`kafkastore.topic=${spec.topicName}`);
  lines.push(`kafkastore.topic.replication.factor=${spec.replicationFactor}`);
  lines.push("");
  lines.push(`schema.compatibility.level=${spec.compatibility}`);
  lines.push(`mode.mutability=true`);
  if (spec.mode !== "READWRITE") {
    lines.push(`# Set via the API rather than the file on most versions:`);
    lines.push(`#   curl -X PUT -d '{"mode":"${spec.mode}"}' .../mode`);
  }
  lines.push("");
  if (spec.authEnabled) {
    lines.push("# Registry access. Without this anyone who can reach port 8081 can");
    lines.push("# register a schema, and a bad schema registration breaks producers.");
    lines.push("authentication.method=BASIC");
    lines.push("authentication.realm=SchemaRegistry");
    lines.push("authentication.roles=admin,developer,user");
    lines.push("");
  }
  lines.push("# Credentials to Kafka itself, referenced rather than written.");
  lines.push("kafkastore.security.protocol=SASL_SSL");
  lines.push("kafkastore.sasl.mechanism=SCRAM-SHA-512");
  lines.push(
    `kafkastore.sasl.jaas.config=org.apache.kafka.common.security.scram.ScramLoginModule required username="\${file:${spec.secretPath}:username}" password="\${file:${spec.secretPath}:password}";`,
  );
  lines.push("config.providers=file");
  lines.push("config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider");
  lines.push("");
  lines.push("# --- on the client ---");
  lines.push("");
  lines.push("schema.registry.url=http://schema-registry:8081");
  lines.push(`value.subject.name.strategy=io.confluent.kafka.serializers.subject.${spec.subjectStrategy}`);
  lines.push("# The producer registers a schema on first use, which means a producer");
  lines.push("# with write access to the registry can change the contract for every");
  lines.push("# consumer. auto.register.schemas=false in production, and register");
  lines.push("# schemas as a deliberate step in your pipeline.");
  lines.push("auto.register.schemas=false");
  lines.push("use.latest.version=true");
  return lines.join("\n");
}

export function registryNotes(spec: RegistrySpec): string[] {
  const notes: string[] = [];

  const direction: Record<string, string> = {
    BACKWARD: "BACKWARD means a new schema can read data written with the previous one, so you deploy consumers first and producers second. It permits deleting a field and adding an optional one, and forbids adding a required field. It is the default and the right choice most of the time.",
    BACKWARD_TRANSITIVE: "BACKWARD_TRANSITIVE checks the new schema against every previous version rather than only the last, which matters when a consumer may be reading a long backlog written across several schema generations.",
    FORWARD: "FORWARD means the previous schema can read data written with the new one, so you deploy producers first and consumers second. It permits adding a required field and forbids deleting one, which is the mirror image of BACKWARD.",
    FORWARD_TRANSITIVE: "FORWARD_TRANSITIVE checks against every previous version, so old consumers that have not been updated for several generations can still read current data.",
    FULL: "FULL requires both directions against the previous version, which permits only adding and removing optional fields. It is the safest and the most restrictive, and it means deployment order does not matter.",
    FULL_TRANSITIVE: "FULL_TRANSITIVE is FULL against every version. It is the strongest guarantee available and it makes most schema evolution impossible beyond optional fields, which is sometimes exactly right.",
    NONE: "NONE disables checking entirely. Any schema can replace any other, which makes the registry a schema store rather than a compatibility guarantee, and a breaking change reaches consumers with no warning at all.",
  };
  notes.push(direction[spec.compatibility]);

  notes.push(
    "The compatibility direction determines your deployment order, and that is the practical consequence people miss. BACKWARD means consumers first; FORWARD means producers first. Getting it the wrong way round produces a deserialization failure in production during a deploy that passed every test.",
  );

  notes.push(
    `The registry's entire database is the ${spec.topicName} topic, compacted. Losing it loses every schema, and a message written with the Confluent wire format carries only a four byte schema id, so those messages become permanently undecodable. Back it up and give it the replication factor you would give your most important topic.`,
  );
  if (spec.replicationFactor < 3) {
    notes.push(
      `kafkastore.topic.replication.factor=${spec.replicationFactor} on the topic that holds every schema is thin. This is not application data, it is the key to reading application data.`,
    );
  }

  notes.push(
    "auto.register.schemas=false is emitted on the client deliberately. With it on, which is the default, any producer registers a new schema on first use, so a single misconfigured producer can change the contract for every consumer of that topic. Registering schemas as an explicit step in a pipeline is the difference between a governed contract and a shared mutable variable.",
  );

  if (spec.subjectStrategy === "TopicNameStrategy") {
    notes.push(
      "TopicNameStrategy names the subject after the topic, which means one topic holds one record type. If you need several event types on one topic, this strategy makes each registration fight the previous one, and the compatibility check fails for reasons that look like a bug in the check.",
    );
  } else {
    notes.push(
      `${spec.subjectStrategy} lets one topic carry several record types, at the cost that the subject no longer tells you which topic a schema belongs to. Changing the strategy later does not migrate existing subjects: the old ones are orphaned and the new ones start empty, so the compatibility history is lost.`,
    );
  }

  if (spec.mode === "IMPORT") {
    notes.push(
      "IMPORT mode exists to migrate a registry while preserving schema ids, which is necessary because the ids are embedded in every message already written. It relaxes the normal rules while set, so it is not a mode to leave on.",
    );
  }
  if (!spec.authEnabled) {
    notes.push(
      "With no authentication, anything that can reach port 8081 can register a schema, change a compatibility level or delete a subject. A deleted subject does not delete the messages that reference its ids, so it is a way to make existing data undecodable from outside the data path entirely.",
    );
  }
  return notes;
}

// --- 5. exactly-once config set -----------------------------------------
//
// The only tool here that emits three files, because exactly-once is not a
// producer setting: it is a property of a producer, a consumer and the topics
// together, and half of it is worse than none because it reads as a guarantee.

export interface EosSpec {
  shape: "streams" | "consume-transform-produce";
  applicationId: string;
  inputTopic: string;
  outputTopic: string;
  groupId: string;
  transactionalId: string;
  brokers: number;
  transactionTimeoutMs: number;
}

export const EOS_SECTIONS: SpecSection[] = [
  {
    legend: "Which shape",
    hint: "Exactly-once means different things in the two cases, and only one of them is a configuration you can write down.",
    fields: [
      {
        name: "shape",
        label: "Application shape",
        type: "select",
        value: "streams",
        options: [
          { value: "streams", label: "Kafka Streams, which handles the transaction for you" },
          { value: "consume-transform-produce", label: "Plain consumer and producer, transaction managed by your code" },
        ],
      },
      { name: "applicationId", label: "application.id", type: "text", value: "orders-eos", hint: "Streams only. It is also the transactional id prefix." },
      { name: "inputTopic", label: "Input topic", type: "text", value: "orders", wide: true },
      { name: "outputTopic", label: "Output topic", type: "text", value: "orders-enriched", wide: true },
      { name: "groupId", label: "group.id", type: "text", value: "orders-eos", hint: "Plain consumer only." },
      { name: "transactionalId", label: "transactional.id", type: "text", value: "orders-eos-1", hint: "Plain producer only. Must be stable per instance and unique between instances." },
      { name: "brokers", label: "Brokers in the cluster", type: "number", value: 3, min: 1, step: 1, hint: "The transaction state topic needs replication factor 3 and min ISR 2 for the guarantee to survive a broker failure." },
      { name: "transactionTimeoutMs", label: "transaction.timeout.ms", type: "number", value: 60000, min: 1000, step: 1000, hint: "Must not exceed the broker's transaction.max.timeout.ms, which defaults to 900000." },
    ],
  },
];

export const readEosSpec = (data: FormData): EosSpec => ({
  shape: readText(data, "shape", "streams") as EosSpec["shape"],
  applicationId: readText(data, "applicationId", "eos-app"),
  inputTopic: readText(data, "inputTopic", "input"),
  outputTopic: readText(data, "outputTopic", "output"),
  groupId: readText(data, "groupId", "eos-group"),
  transactionalId: readText(data, "transactionalId", "eos-tx-1"),
  brokers: readNumber(data, "brokers", 3),
  transactionTimeoutMs: readNumber(data, "transactionTimeoutMs", 60000),
});

export function generateEosConfig(spec: EosSpec): string {
  const rf = Math.max(1, Math.min(3, spec.brokers));
  const minIsr = Math.max(1, Math.min(2, rf));
  const lines: string[] = [];

  lines.push("# Exactly-once. This is THREE configurations plus two broker settings,");
  lines.push("# and any one of them missing turns the guarantee into at-least-once");
  lines.push("# while everything still appears to work.");
  lines.push("");
  lines.push("# ===== broker, cluster wide =====");
  lines.push("");
  lines.push("# The transaction state topic is what makes a transaction survive a");
  lines.push("# broker failure. At replication factor 1 the guarantee does not hold.");
  lines.push(`transaction.state.log.replication.factor=${rf}`);
  lines.push(`transaction.state.log.min.isr=${minIsr}`);
  lines.push("# The ceiling on any client's transaction.timeout.ms.");
  lines.push("transaction.max.timeout.ms=900000");
  lines.push("");

  if (spec.shape === "streams") {
    lines.push("# ===== streams.properties =====");
    lines.push("");
    lines.push(`application.id=${spec.applicationId}`);
    lines.push("processing.guarantee=exactly_once_v2");
    lines.push("# exactly_once and exactly_once_beta were REMOVED in Kafka 4.0.");
    lines.push("");
    lines.push("# Streams sets acks=all, idempotence and read_committed on its embedded");
    lines.push("# clients for you. These are emitted so the file states the intent");
    lines.push("# rather than relying on a default that has changed before.");
    lines.push("producer.acks=all");
    lines.push("producer.enable.idempotence=true");
    lines.push("consumer.isolation.level=read_committed");
    lines.push(`producer.transaction.timeout.ms=${spec.transactionTimeoutMs}`);
    lines.push("");
    lines.push("# Under exactly-once the commit interval defaults to 100 ms rather than");
    lines.push("# 30 s, which is a large increase in transaction volume and the real");
    lines.push("# cost of the guarantee. It also bounds end-to-end latency.");
    lines.push("commit.interval.ms=100");
    lines.push("");
    lines.push(`replication.factor=${rf}`);
    lines.push("num.standby.replicas=1");
  } else {
    lines.push("# ===== producer.properties =====");
    lines.push("");
    lines.push(`transactional.id=${spec.transactionalId}`);
    lines.push("# Implied by transactional.id and emitted so it is visible.");
    lines.push("enable.idempotence=true");
    lines.push("acks=all");
    lines.push("max.in.flight.requests.per.connection=5");
    lines.push(`transaction.timeout.ms=${spec.transactionTimeoutMs}`);
    lines.push("");
    lines.push("# ===== consumer.properties =====");
    lines.push("");
    lines.push(`group.id=${spec.groupId}`);
    lines.push("# Without this the consumer reads aborted records, which is the single");
    lines.push("# most common way a transactional pipeline is not exactly-once.");
    lines.push("isolation.level=read_committed");
    lines.push("# The consumer must NOT commit its own offsets. They are committed");
    lines.push("# inside the producer's transaction with sendOffsetsToTransaction,");
    lines.push("# which is what makes the read and the write atomic.");
    lines.push("enable.auto.commit=false");
    lines.push("");
    lines.push("# ===== your code =====");
    lines.push("#");
    lines.push("#   producer.initTransactions();          // once, at startup");
    lines.push("#   while (true) {");
    lines.push("#     records = consumer.poll(...);");
    lines.push("#     producer.beginTransaction();");
    lines.push("#     for (r : records) producer.send(transform(r));");
    lines.push("#     producer.sendOffsetsToTransaction(offsets, consumer.groupMetadata());");
    lines.push("#     producer.commitTransaction();       // commits records AND offsets");
    lines.push("#   }");
    lines.push("#");
    lines.push("# Committing offsets through the consumer instead breaks the guarantee");
    lines.push("# while leaving every setting above correct.");
  }

  return lines.join("\n");
}

export function eosNotes(spec: EosSpec): string[] {
  const notes: string[] = [];
  const rf = Math.max(1, Math.min(3, spec.brokers));

  notes.push(
    "Exactly-once is a property of the whole pipeline rather than a setting. It needs the producer transactional, the consumer reading only committed records, the offsets committed inside the transaction, and the broker's transaction state topic durable. Any one of those missing gives at-least-once, and nothing reports the difference: the pipeline works and duplicates appear under failure.",
  );

  if (spec.brokers < 3) {
    notes.push(
      `With ${spec.brokers} broker${spec.brokers === 1 ? "" : "s"} the transaction state topic can only reach replication factor ${rf}, and the guarantee does not survive the loss of a broker that holds it. Exactly-once on a cluster smaller than three brokers is a development configuration, not a production one.`,
    );
  }

  if (spec.shape === "streams") {
    notes.push(
      "Streams manages the transaction, so the guarantee is genuinely a one-line setting for it. The catch is the commit interval: 100 ms under exactly-once against 30 s otherwise, which is a three hundredfold increase in transaction volume on the brokers and the real cost. Raising it trades latency for load, and the topology's end-to-end latency is bounded by it.",
    );
    notes.push(
      "Streams exactly-once requires the input topics, the output topics and the state changelogs all on one cluster, because a Kafka transaction cannot span clusters. A topology that reads from one cluster and writes to another cannot be exactly-once at all, whatever the setting says.",
    );
  } else {
    notes.push(
      "sendOffsetsToTransaction is the part that cannot be configured. If the consumer commits its own offsets, with auto-commit or with commitSync, the read and the write are two separate operations and a crash between them duplicates or loses work. Every setting in the files above can be correct while the code makes the guarantee impossible.",
    );
    notes.push(
      `transactional.id must be stable across restarts of the same logical instance and unique between concurrent instances. Two instances sharing one fences the older, which is the mechanism working and presents as a crash loop. Deriving it from a StatefulSet ordinal is the usual answer; deriving it from a random value means a restart never resumes its previous transaction and the old one has to time out.`,
    );
  }

  notes.push(
    `transaction.timeout.ms=${spec.transactionTimeoutMs} must not exceed the broker's transaction.max.timeout.ms, which defaults to 900000. A client asking for more is rejected at initTransactions, and the error names the timeout rather than saying the broker's limit is lower.`,
  );
  notes.push(
    "read_committed does not slow a consumer down in normal operation, and it does add latency when a transaction is open: a consumer cannot read past the last stable offset, so an open transaction holds the whole partition back until it commits or times out. A hung transactional producer therefore stalls its consumers, and the transaction timeout is the bound on how long.",
  );
  notes.push(
    "Exactly-once is exactly-once within Kafka. A transform that calls an external service still calls it twice on a retry, because that call is not in the transaction. The guarantee covers reading from Kafka and writing to Kafka atomically, and nothing else.",
  );
  return notes;
}
