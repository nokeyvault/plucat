// Kafka Connect connector configs, SMT chains, and MirrorMaker 2.
//
// A worker config is a properties file and a *connector* config is JSON posted to
// the REST API, which is why these are separate from `kafka-config-generate.ts`
// rather than another section of it. The traps are different too:
//
//   - **`tasks.max` is a ceiling, not a count.** A JDBC source with one table
//     gets one task however high it is set, and a sink gets at most the partition
//     count. Setting it to 10 and seeing one task running is the expected
//     behaviour, not a failure.
//   - **A source connector has no dead letter queue.** `errors.tolerance` and the
//     DLQ settings only apply to a sink, because a source failure happens before
//     Kafka is involved and there is nowhere to put the record.
//   - **Transforms are an ordered chain and the order is the `transforms` list**,
//     not the order the blocks appear. Two transforms in the wrong order silently
//     produce a different record.
//   - **MirrorMaker 2 renames topics by default.** `DefaultReplicationPolicy`
//     prefixes every topic with the source cluster alias, so `orders` becomes
//     `us-east.orders`, and consumers pointed at `orders` on the target find
//     nothing at all.

import type { AnalysisResult, Finding } from "./findings";
import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText, readMultiline } from "./spec-form";

// --- shared JSON emission -------------------------------------------------

/**
 * Emits a connector config as the JSON the REST API takes.
 *
 * Values are all strings, and that is not laziness: the Connect REST API declares
 * `config` as a `Map<String, String>`, so a JSON number or boolean is rejected by
 * some versions and coerced by others. Quoting everything removes the class, the
 * same decision the ConfigMap converter makes for the same reason.
 */
export function connectorJson(name: string, config: Array<[string, string]>): string {
  const lines: string[] = [];
  lines.push("{");
  lines.push(`  "name": ${JSON.stringify(name)},`);
  lines.push('  "config": {');
  const body = config.filter(([, v]) => v !== "" && v !== undefined);
  body.forEach(([k, v], i) => {
    lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(String(v))}${i === body.length - 1 ? "" : ","}`);
  });
  lines.push("  }");
  lines.push("}");
  return lines.join("\n");
}

const restCommands = (name: string) =>
  [
    "",
    "# Create or update it. PUT is idempotent, POST fails if it already exists.",
    `curl -sS -X PUT http://connect:8083/connectors/${name}/config \\`,
    '  -H "Content-Type: application/json" \\',
    `  --data @${name}.json`,
    "",
    "# Status, which is the only place a task failure appears. A connector can be",
    "# RUNNING while every one of its tasks has FAILED.",
    `curl -sS http://connect:8083/connectors/${name}/status | jq`,
  ].join("\n");

// --- 1. Connect source connector -----------------------------------------

export interface SourceSpec {
  name: string;
  connectorClass: string;
  topicPrefix: string;
  tasksMax: number;
  tableCount: number;
  mode: "incrementing" | "timestamp" | "timestamp+incrementing" | "bulk";
  incrementingColumn: string;
  timestampColumn: string;
  pollIntervalMs: number;
  secretPath: string;
  transforms: boolean;
}

export const SOURCE_SECTIONS: SpecSection[] = [
  {
    legend: "Connector",
    fields: [
      { name: "name", label: "Connector name", type: "text", value: "orders-source", hint: "Also the name in the REST path, and it cannot be changed without deleting and recreating the connector." },
      {
        name: "connectorClass",
        label: "connector.class",
        type: "select",
        value: "io.confluent.connect.jdbc.JdbcSourceConnector",
        options: [
          { value: "io.confluent.connect.jdbc.JdbcSourceConnector", label: "JDBC source" },
          { value: "io.debezium.connector.postgresql.PostgresConnector", label: "Debezium Postgres (CDC)" },
          { value: "org.apache.kafka.connect.file.FileStreamSourceConnector", label: "File source (demo only)" },
        ],
      },
      { name: "topicPrefix", label: "topic.prefix", type: "text", value: "db-", hint: "The topic is the prefix plus the table name, so a prefix without a separator produces dborders rather than db-orders." },
      {
        name: "tasksMax",
        label: "tasks.max",
        type: "number",
        value: 4,
        min: 1,
        step: 1,
        hint: "A ceiling, not a count. A JDBC source creates one task per table, so this above the table count changes nothing.",
      },
      { name: "tableCount", label: "Tables this connector reads", type: "number", value: 4, min: 1, step: 1, hint: "Used only to tell you how many tasks you will actually get." },
    ],
  },
  {
    legend: "How it detects new rows",
    hint: "A JDBC source polls. It cannot see a delete or an update that does not move the column it watches, which is the reason change data capture exists.",
    fields: [
      {
        name: "mode",
        label: "mode",
        type: "select",
        value: "timestamp+incrementing",
        options: [
          { value: "incrementing", label: "incrementing, an ever-increasing id" },
          { value: "timestamp", label: "timestamp, a modified-at column" },
          { value: "timestamp+incrementing", label: "both, which is the only safe pair" },
          { value: "bulk", label: "bulk, re-read everything every poll" },
        ],
      },
      { name: "incrementingColumn", label: "incrementing.column.name", type: "text", value: "id" },
      { name: "timestampColumn", label: "timestamp.column.name", type: "text", value: "updated_at" },
      { name: "pollIntervalMs", label: "poll.interval.ms", type: "number", value: 5000, min: 100, step: 100 },
      { name: "secretPath", label: "Mounted secret holding the database password", type: "text", value: "/mnt/secrets/db.properties", wide: true, hint: "A path, not a value. Resolved by the worker's FileConfigProvider." },
      { name: "transforms", label: "Add a single message transform chain", type: "checkbox", checked: false },
    ],
  },
];

export const readSourceSpec = (data: FormData): SourceSpec => ({
  name: readText(data, "name", "source-1"),
  connectorClass: readText(data, "connectorClass", "io.confluent.connect.jdbc.JdbcSourceConnector"),
  topicPrefix: readText(data, "topicPrefix", "db-"),
  tasksMax: readNumber(data, "tasksMax", 4),
  tableCount: readNumber(data, "tableCount", 4),
  mode: readText(data, "mode", "timestamp+incrementing") as SourceSpec["mode"],
  incrementingColumn: readText(data, "incrementingColumn", "id"),
  timestampColumn: readText(data, "timestampColumn", "updated_at"),
  pollIntervalMs: readNumber(data, "pollIntervalMs", 5000),
  secretPath: readText(data, "secretPath", "/mnt/secrets/db.properties"),
  transforms: readBool(data, "transforms"),
});

/** Tasks you will actually get, which is rarely tasks.max. */
export const effectiveSourceTasks = (spec: SourceSpec) =>
  spec.connectorClass.includes("Jdbc")
    ? Math.min(spec.tasksMax, Math.max(1, spec.tableCount))
    : spec.connectorClass.includes("debezium")
      ? 1
      : spec.tasksMax;

export function generateSourceConnector(spec: SourceSpec): string {
  const config: Array<[string, string]> = [
    ["connector.class", spec.connectorClass],
    ["tasks.max", String(spec.tasksMax)],
  ];

  if (spec.connectorClass.includes("Jdbc")) {
    config.push(["connection.url", "jdbc:postgresql://db:5432/app"]);
    config.push(["connection.user", `\${file:${spec.secretPath}:username}`]);
    config.push(["connection.password", `\${file:${spec.secretPath}:password}`]);
    config.push(["topic.prefix", spec.topicPrefix]);
    config.push(["mode", spec.mode]);
    if (spec.mode.includes("incrementing")) config.push(["incrementing.column.name", spec.incrementingColumn]);
    if (spec.mode.includes("timestamp")) config.push(["timestamp.column.name", spec.timestampColumn]);
    config.push(["poll.interval.ms", String(spec.pollIntervalMs)]);
  } else if (spec.connectorClass.includes("debezium")) {
    config.push(["database.hostname", "db"]);
    config.push(["database.port", "5432"]);
    config.push(["database.user", `\${file:${spec.secretPath}:username}`]);
    config.push(["database.password", `\${file:${spec.secretPath}:password}`]);
    config.push(["database.dbname", "app"]);
    config.push(["topic.prefix", spec.topicPrefix.replace(/-$/, "")]);
    config.push(["plugin.name", "pgoutput"]);
    config.push(["slot.name", `${spec.name.replace(/-/g, "_")}_slot`]);
    config.push(["publication.autocreate.mode", "filtered"]);
  } else {
    config.push(["file", "/tmp/input.txt"]);
    config.push(["topic", `${spec.topicPrefix}lines`]);
  }

  if (spec.transforms) {
    config.push(["transforms", "addTs"]);
    config.push(["transforms.addTs.type", "org.apache.kafka.connect.transforms.InsertField$Value"]);
    config.push(["transforms.addTs.timestamp.field", "ingested_at"]);
  }

  return `${connectorJson(spec.name, config)}\n${restCommands(spec.name)}`;
}

export function sourceNotes(spec: SourceSpec): string[] {
  const notes: string[] = [];
  const tasks = effectiveSourceTasks(spec);

  notes.push(
    `tasks.max=${spec.tasksMax} is a ceiling. You will get ${tasks} task${tasks === 1 ? "" : "s"}: ${
      spec.connectorClass.includes("Jdbc")
        ? `a JDBC source creates one task per table, and you named ${spec.tableCount}`
        : spec.connectorClass.includes("debezium")
          ? "Debezium reads one replication stream and is always single-task, whatever tasks.max says"
          : "a file source is single-task"
    }. Seeing fewer tasks than tasks.max is the expected behaviour rather than a failure, and it is the most common thing people report as one.`,
  );

  if (spec.connectorClass.includes("Jdbc")) {
    if (spec.mode === "incrementing") {
      notes.push(
        "mode=incrementing only sees rows with a higher id than the last one read. An update to an existing row is invisible, and so is a delete. If the table is ever updated in place, this mode silently misses every change after the first.",
      );
    }
    if (spec.mode === "timestamp") {
      notes.push(
        "mode=timestamp misses rows that share a timestamp with the last one read, because the query has to use a strict comparison to avoid re-reading. Two rows written in the same millisecond can lose one of them. Pairing it with an incrementing column is what fixes that, which is why timestamp+incrementing exists.",
      );
    }
    if (spec.mode === "timestamp+incrementing") {
      notes.push(
        "timestamp+incrementing is the only pair that is safe against both problems: the timestamp catches updates and the id breaks ties within a timestamp. It still cannot see a delete, because a deleted row is not returned by any query.",
      );
    }
    if (spec.mode === "bulk") {
      notes.push(
        "mode=bulk re-reads the entire table on every poll and writes every row to Kafka again. On a table of any size this is a load generator rather than a connector. It exists for small reference tables that are replaced wholesale.",
      );
    }
    notes.push(
      "No JDBC polling mode can see a delete. If deletes matter, this is the wrong tool and change data capture is the right one: Debezium reads the database's own replication stream and sees every insert, update and delete including the values before the change.",
    );
  }

  if (spec.connectorClass.includes("debezium")) {
    notes.push(
      "A Postgres replication slot holds write-ahead log until the connector consumes it. A connector that is paused, failed or deleted while its slot remains causes the database's disk to fill, and that is a database outage caused by a stopped Kafka connector. Drop the slot when you remove the connector.",
    );
  }

  notes.push(
    "A source connector has no dead letter queue. errors.tolerance and the errors.deadletterqueue settings apply only to sinks, because a source failure happens before the record exists in Kafka and there is nowhere to route it. A poison row stops the task.",
  );
  notes.push(
    "The connector name is part of the REST path and cannot be changed. Renaming means deleting and recreating, which for a source connector also resets its stored offsets unless the new name reuses them, so it re-reads from the beginning.",
  );
  notes.push(
    `No password is in this JSON. The values are \${file:...} references resolved by the worker's FileConfigProvider, which has to be configured on the worker: config.providers=file and config.providers.file.class. Without it the literal string becomes the password, with no error.`,
  );
  notes.push(
    "A connector can report RUNNING while every one of its tasks has FAILED. The connector status endpoint in the output is the only place that shows task state, and it is worth checking after every create rather than trusting the 200 from the PUT.",
  );
  return notes;
}

// --- 2. Connect sink connector -------------------------------------------

export interface SinkSpec {
  name: string;
  connectorClass: string;
  topics: string;
  tasksMax: number;
  partitionCount: number;
  errorTolerance: "none" | "all";
  dlqTopic: string;
  dlqReplication: number;
  batchSize: number;
  secretPath: string;
}

export const SINK_SECTIONS: SpecSection[] = [
  {
    legend: "Connector",
    fields: [
      { name: "name", label: "Connector name", type: "text", value: "orders-sink" },
      {
        name: "connectorClass",
        label: "connector.class",
        type: "select",
        value: "io.confluent.connect.jdbc.JdbcSinkConnector",
        options: [
          { value: "io.confluent.connect.jdbc.JdbcSinkConnector", label: "JDBC sink" },
          { value: "io.confluent.connect.s3.S3SinkConnector", label: "S3 sink" },
          { value: "io.confluent.connect.elasticsearch.ElasticsearchSinkConnector", label: "Elasticsearch sink" },
        ],
      },
      { name: "topics", label: "topics", type: "text", value: "db-orders,db-customers", wide: true, hint: "Comma separated. Use topics.regex instead for a pattern, and never both: setting both is rejected." },
      {
        name: "tasksMax",
        label: "tasks.max",
        type: "number",
        value: 6,
        min: 1,
        step: 1,
        hint: "Capped by the total partition count of the topics, because a sink task is a consumer in a group.",
      },
      { name: "partitionCount", label: "Total partitions across those topics", type: "number", value: 24, min: 1, step: 1 },
    ],
  },
  {
    legend: "Errors",
    hint: "A sink is the only place a dead letter queue exists, because the record is already in Kafka and can be copied somewhere else.",
    fields: [
      {
        name: "errorTolerance",
        label: "errors.tolerance",
        type: "select",
        value: "all",
        options: [
          { value: "none", label: "none, stop the task on any error" },
          { value: "all", label: "all, route failures to a dead letter queue" },
        ],
        hint: "errors.tolerance=all without a dead letter queue configured discards the record silently. That combination is the worst of the three.",
      },
      { name: "dlqTopic", label: "errors.deadletterqueue.topic.name", type: "text", value: "orders-sink-dlq", wide: true },
      { name: "dlqReplication", label: "Dead letter queue replication factor", type: "number", value: 3, min: 1, step: 1, hint: "Defaults to 3 and fails on a smaller cluster, which stops the connector rather than the DLQ." },
      { name: "batchSize", label: "batch.size", type: "number", value: 500, min: 1, step: 1 },
      { name: "secretPath", label: "Mounted secret for the target system", type: "text", value: "/mnt/secrets/sink.properties", wide: true },
    ],
  },
];

export const readSinkSpec = (data: FormData): SinkSpec => ({
  name: readText(data, "name", "sink-1"),
  connectorClass: readText(data, "connectorClass", "io.confluent.connect.jdbc.JdbcSinkConnector"),
  topics: readText(data, "topics", "my-topic"),
  tasksMax: readNumber(data, "tasksMax", 6),
  partitionCount: readNumber(data, "partitionCount", 24),
  errorTolerance: readText(data, "errorTolerance", "all") as SinkSpec["errorTolerance"],
  dlqTopic: readText(data, "dlqTopic", "sink-dlq"),
  dlqReplication: readNumber(data, "dlqReplication", 3),
  batchSize: readNumber(data, "batchSize", 500),
  secretPath: readText(data, "secretPath", "/mnt/secrets/sink.properties"),
});

export const effectiveSinkTasks = (spec: SinkSpec) => Math.min(spec.tasksMax, Math.max(1, spec.partitionCount));

export function generateSinkConnector(spec: SinkSpec): string {
  const config: Array<[string, string]> = [
    ["connector.class", spec.connectorClass],
    ["tasks.max", String(spec.tasksMax)],
    ["topics", spec.topics],
  ];

  if (spec.connectorClass.includes("Jdbc")) {
    config.push(["connection.url", "jdbc:postgresql://warehouse:5432/analytics"]);
    config.push(["connection.user", `\${file:${spec.secretPath}:username}`]);
    config.push(["connection.password", `\${file:${spec.secretPath}:password}`]);
    config.push(["insert.mode", "upsert"]);
    config.push(["pk.mode", "record_key"]);
    config.push(["auto.create", "false"]);
    config.push(["auto.evolve", "false"]);
    config.push(["batch.size", String(spec.batchSize)]);
  } else if (spec.connectorClass.includes("s3")) {
    config.push(["s3.bucket.name", "my-bucket"]);
    config.push(["s3.region", "eu-west-1"]);
    config.push(["storage.class", "io.confluent.connect.s3.storage.S3Storage"]);
    config.push(["format.class", "io.confluent.connect.s3.format.parquet.ParquetFormat"]);
    config.push(["flush.size", String(spec.batchSize)]);
    config.push(["partitioner.class", "io.confluent.connect.storage.partitioner.TimeBasedPartitioner"]);
    config.push(["path.format", "'year'=YYYY/'month'=MM/'day'=dd"]);
    config.push(["partition.duration.ms", "3600000"]);
    config.push(["locale", "en"]);
    config.push(["timezone", "UTC"]);
  } else {
    config.push(["connection.url", "http://elasticsearch:9200"]);
    config.push(["connection.username", `\${file:${spec.secretPath}:username}`]);
    config.push(["connection.password", `\${file:${spec.secretPath}:password}`]);
    config.push(["key.ignore", "false"]);
    config.push(["batch.size", String(spec.batchSize)]);
  }

  config.push(["errors.tolerance", spec.errorTolerance]);
  if (spec.errorTolerance === "all") {
    config.push(["errors.deadletterqueue.topic.name", spec.dlqTopic]);
    config.push(["errors.deadletterqueue.topic.replication.factor", String(spec.dlqReplication)]);
    // Without this the DLQ record has no indication of why it failed, which makes
    // the queue a pile of records with no diagnosis.
    config.push(["errors.deadletterqueue.context.headers.enable", "true"]);
    config.push(["errors.log.enable", "true"]);
    config.push(["errors.log.include.messages", "false"]);
  }

  return `${connectorJson(spec.name, config)}\n${restCommands(spec.name)}`;
}

export function sinkNotes(spec: SinkSpec): string[] {
  const notes: string[] = [];
  const tasks = effectiveSinkTasks(spec);

  notes.push(
    `tasks.max=${spec.tasksMax} against ${spec.partitionCount} partitions gives ${tasks} task${tasks === 1 ? "" : "s"}. A sink task is a consumer in a group, so it cannot be more parallel than the partition count, and tasks beyond it sit idle exactly as extra consumers do.`,
  );

  if (spec.errorTolerance === "all") {
    notes.push(
      "errors.deadletterqueue.context.headers.enable=true is emitted deliberately. Without it a dead letter record carries the original payload and no indication of why it failed, which turns the queue into a pile of records nobody can diagnose. With it, the headers name the connector, the task, the original topic, partition and offset, and the exception.",
    );
    notes.push(
      "errors.log.include.messages is false, because the failed record's contents would otherwise go into the worker log. If the records contain anything sensitive, the log is a copy of it in a place with different access controls from the topic.",
    );
    if (spec.dlqReplication > 1) {
      notes.push(
        `The dead letter queue topic is created by the connector at replication factor ${spec.dlqReplication}. On a cluster with fewer brokers than that, creation fails and the connector fails with it, so a DLQ intended to make the connector resilient stops it instead.`,
      );
    }
  } else {
    notes.push(
      "errors.tolerance=none stops the task on the first record it cannot handle, and the task stays FAILED until somebody restarts it. That is the right choice when every record matters and it means one bad record halts the pipeline.",
    );
  }

  notes.push(
    "The combination to avoid is errors.tolerance=all with no dead letter queue configured. Failures are then discarded silently: no task failure, no record, nothing in the log unless errors.log.enable is also on. It reads as a healthy connector that is quietly losing data.",
  );

  if (spec.connectorClass.includes("Jdbc")) {
    notes.push(
      "auto.create and auto.evolve are both false. With them on, the connector creates and alters tables in the target database from the schema of the records, which means a producer can change a production schema. The failure with them off is explicit and fixable; with them on it is a silent DDL change.",
    );
    notes.push(
      "pk.mode=record_key with insert.mode=upsert needs a key on every record. A null key produces a failure per record, which with a dead letter queue means the whole topic ends up in the DLQ rather than in the database.",
    );
  }
  if (spec.connectorClass.includes("s3")) {
    notes.push(
      "flush.size is the number of records per object, so it decides the file count and the file size together. A small value on a busy topic produces millions of tiny objects, which costs more in requests than in storage and is slow to query. The time-based partitioner also uses the record timestamp, so a record with a CreateTime far in the past lands in an old partition path.",
    );
  }
  notes.push(
    "A sink connector's consumer group is named connect-<connector name>, so the connector name determines where its offsets live. Deleting and recreating with the same name resumes; a different name starts from auto.offset.reset.",
  );
  return notes;
}

// --- 3. SMT chain ---------------------------------------------------------

export type SmtKind =
  | "InsertField"
  | "ReplaceField"
  | "MaskField"
  | "ExtractField"
  | "Cast"
  | "TimestampConverter"
  | "RegexRouter"
  | "Filter";

export interface SmtStep {
  kind: SmtKind;
  alias: string;
  config: Array<[string, string]>;
  note: string;
}

export interface SmtSpec {
  chain: string;
  applyTo: "value" | "key";
  routeTo: string;
  maskFields: string;
  castSpec: string;
  timestampField: string;
}

export const SMT_SECTIONS: SpecSection[] = [
  {
    legend: "The chain",
    hint: "Transforms run in the order of the transforms list, not the order the blocks appear in the file. Two in the wrong order silently produce a different record.",
    fields: [
      {
        name: "chain",
        label: "Transforms, one per line, in order",
        type: "textarea",
        rows: 6,
        value: "MaskField\nCast\nInsertField\nRegexRouter",
        wide: true,
        hint: "Available: InsertField, ReplaceField, MaskField, ExtractField, Cast, TimestampConverter, RegexRouter, Filter.",
      },
      {
        name: "applyTo",
        label: "Apply to",
        type: "select",
        value: "value",
        options: [
          { value: "value", label: "The record value" },
          { value: "key", label: "The record key" },
        ],
        hint: "Every transform has a $Key and a $Value form and they are different classes. Using the wrong one is a no-op rather than an error.",
      },
    ],
  },
  {
    legend: "Per transform",
    fields: [
      { name: "maskFields", label: "MaskField: fields to blank", type: "text", value: "ssn,card_number", wide: true },
      { name: "castSpec", label: "Cast: field:type pairs", type: "text", value: "amount:float64,quantity:int32", wide: true },
      { name: "timestampField", label: "InsertField: timestamp field name", type: "text", value: "ingested_at" },
      { name: "routeTo", label: "RegexRouter: target topic pattern", type: "text", value: "warehouse-$1", wide: true, hint: "Renames the topic a record is written to, which for a sink changes nothing and for a source changes everything." },
    ],
  },
];

export const readSmtSpec = (data: FormData): SmtSpec => ({
  chain: readMultiline(data, "chain", "MaskField"),
  applyTo: readText(data, "applyTo", "value") as SmtSpec["applyTo"],
  routeTo: readText(data, "routeTo", "routed-$1"),
  maskFields: readText(data, "maskFields", "ssn"),
  castSpec: readText(data, "castSpec", "amount:float64"),
  timestampField: readText(data, "timestampField", "ingested_at"),
});

const SMT_NOTE: Record<SmtKind, string> = {
  InsertField: "Adds a field. Only works on a record with a schema or a Map value: a plain string value has nowhere to insert into and the transform fails.",
  ReplaceField: "Renames, includes or excludes fields. The include list is allow-only, so a field not named is dropped, which is a very effective way to lose data quietly.",
  MaskField: "Replaces a field's value with an empty value for its type, so a masked string becomes empty rather than redacted text. It does not delete the field and it is not reversible.",
  ExtractField: "Replaces the whole record with one field of it. Usually used on a key to turn a struct into a scalar, and it discards everything else.",
  Cast: "Changes a field's type. A narrowing cast such as int64 to int32 silently overflows rather than failing, which is the one to be careful with.",
  TimestampConverter: "Converts between string, unix and Timestamp types. It needs the target type and the format, and a mismatch fails per record.",
  RegexRouter: "Rewrites the topic name. For a sink this only changes which target table or index is used; for a source it changes which topic is written to.",
  Filter: "Drops records, and it needs a predicate to be useful at all. Without one it drops everything, which is a working configuration that deletes your whole stream.",
};

export function buildSmtChain(spec: SmtSpec): SmtStep[] {
  const suffix = spec.applyTo === "key" ? "$Key" : "$Value";
  const steps: SmtStep[] = [];
  const kinds = spec.chain
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean) as SmtKind[];

  for (const [i, kind] of kinds.entries()) {
    const alias = `${kind.charAt(0).toLowerCase()}${kind.slice(1)}${i}`;
    const config: Array<[string, string]> = [];
    // RegexRouter and Filter act on the record rather than on a key or a value,
    // so they have no $Key or $Value form. Emitting one is a class that does not
    // exist and the connector fails to start.
    const needsSuffix = kind !== "RegexRouter" && kind !== "Filter";
    config.push([`transforms.${alias}.type`, `org.apache.kafka.connect.transforms.${kind}${needsSuffix ? suffix : ""}`]);

    if (kind === "MaskField") config.push([`transforms.${alias}.fields`, spec.maskFields]);
    if (kind === "Cast") config.push([`transforms.${alias}.spec`, spec.castSpec]);
    if (kind === "InsertField") config.push([`transforms.${alias}.timestamp.field`, spec.timestampField]);
    if (kind === "RegexRouter") {
      config.push([`transforms.${alias}.regex`, "(.*)"]);
      config.push([`transforms.${alias}.replacement`, spec.routeTo]);
    }
    if (kind === "ExtractField") config.push([`transforms.${alias}.field`, "id"]);
    if (kind === "TimestampConverter") {
      config.push([`transforms.${alias}.field`, spec.timestampField]);
      config.push([`transforms.${alias}.target.type`, "Timestamp"]);
    }
    if (kind === "Filter") {
      config.push([`transforms.${alias}.predicate`, "isTombstone"]);
      config.push([`transforms.${alias}.negate`, "true"]);
    }

    steps.push({ kind, alias, config, note: SMT_NOTE[kind] ?? "Unknown transform." });
  }
  return steps;
}

export function generateSmtConfig(spec: SmtSpec): string {
  const steps = buildSmtChain(spec);
  if (steps.length === 0) {
    return "# No transforms listed. Add one per line.";
  }

  const lines: string[] = [];
  lines.push("# Single message transforms, as connector config properties.");
  lines.push("# The ORDER IS THE transforms LIST, not the order of the blocks below.");
  lines.push("");
  lines.push(`transforms=${steps.map((s) => s.alias).join(",")}`);
  lines.push("");
  for (const step of steps) {
    for (const line of step.note.match(/.{1,72}(\s|$)/g) ?? []) lines.push(`# ${line.trim()}`);
    for (const [k, v] of step.config) lines.push(`${k}=${v}`);
    lines.push("");
  }
  if (steps.some((s) => s.kind === "Filter")) {
    lines.push("# Filter needs a predicate. Without one it drops every record, which is a");
    lines.push("# valid configuration that deletes your entire stream.");
    lines.push("predicates=isTombstone");
    lines.push("predicates.isTombstone.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone");
  }
  return lines.join("\n");
}

export function smtNotes(spec: SmtSpec): string[] {
  const steps = buildSmtChain(spec);
  const notes: string[] = [];

  notes.push(
    `The chain runs in the order of the transforms list: ${steps.map((s) => s.kind).join(" then ") || "nothing"}. The order of the blocks in the file is irrelevant, and reordering the list changes the result without changing any other line. That is the single most common SMT mistake and it produces a wrong record rather than an error.`,
  );

  const masked = steps.findIndex((s) => s.kind === "MaskField");
  const routed = steps.findIndex((s) => s.kind === "RegexRouter");
  const cast = steps.findIndex((s) => s.kind === "Cast");
  const inserted = steps.findIndex((s) => s.kind === "InsertField");

  if (masked >= 0 && cast >= 0 && cast < masked) {
    notes.push(
      "Cast runs before MaskField here, so a field is converted and then blanked. That works and it is almost certainly the wrong order: masking first means the cast operates on an empty value, and casting first means the sensitive value is processed before being masked. Mask first if the point is that the value never gets handled.",
    );
  }
  if (inserted >= 0 && routed >= 0 && routed < inserted) {
    notes.push(
      "RegexRouter runs before InsertField, which is fine, and worth knowing: the router changes the topic name and any later transform that depends on the topic name sees the new one.",
    );
  }
  if (steps.some((s) => s.kind === "MaskField")) {
    notes.push(
      "MaskField replaces the value with the empty value for its type, so a masked string becomes an empty string rather than a redaction marker. It does not remove the field, and it is not reversible. If the field must not exist at all, ReplaceField with an exclude list is the transform.",
    );
  }
  if (steps.some((s) => s.kind === "Cast")) {
    notes.push(
      "A narrowing Cast overflows silently. int64 to int32 on a value above two billion produces a wrong number rather than an error, and nothing downstream can tell. Widening casts are safe.",
    );
  }
  if (steps.some((s) => s.kind === "Filter")) {
    notes.push(
      "Filter without a predicate drops every record. It is a valid configuration and the connector reports healthy, so the symptom is a sink that consumes the whole topic and writes nothing. The predicate block is emitted above for that reason.",
    );
  }
  if (steps.some((s) => s.kind === "InsertField" || s.kind === "ReplaceField")) {
    notes.push(
      "InsertField and ReplaceField need a record with a schema or a Map value. A plain string or byte array value has no fields to operate on, and the transform fails per record. With a schemaless JSON converter the value is a Map and it works; with the String converter it does not.",
    );
  }
  notes.push(
    `Every transform except RegexRouter and Filter has a separate $Key and $Value class, and this chain uses the ${spec.applyTo === "key" ? "$Key" : "$Value"} form. Choosing the wrong one is not an error: the transform runs against the half of the record you did not mean and usually does nothing at all.`,
  );
  notes.push(
    "Transforms run per record on the worker, in the task thread. A chain of six on a high volume topic is six function calls per record on the critical path, and heavy ones such as a regex over a large value show up as connector throughput rather than as anything labelled a transform.",
  );
  return notes;
}

// --- 4. MirrorMaker 2 ----------------------------------------------------

export interface Mm2Spec {
  sourceAlias: string;
  targetAlias: string;
  sourceBootstrap: string;
  targetBootstrap: string;
  topicsPattern: string;
  replicationPolicy: "default" | "identity";
  bidirectional: boolean;
  syncGroupOffsets: boolean;
  replicationFactor: number;
  tasksMax: number;
  emitCheckpoints: boolean;
}

export const MM2_SECTIONS: SpecSection[] = [
  {
    legend: "Clusters",
    fields: [
      { name: "sourceAlias", label: "Source alias", type: "text", value: "us-east", hint: "This becomes the topic prefix on the target under the default replication policy, so choose it as carefully as a topic name." },
      { name: "targetAlias", label: "Target alias", type: "text", value: "eu-west" },
      { name: "sourceBootstrap", label: "Source bootstrap.servers", type: "text", value: "us-east-broker:9093", wide: true },
      { name: "targetBootstrap", label: "Target bootstrap.servers", type: "text", value: "eu-west-broker:9093", wide: true },
    ],
  },
  {
    legend: "What to replicate",
    fields: [
      { name: "topicsPattern", label: "topics", type: "text", value: "orders.*,customers.*", wide: true, hint: "A regex, not a glob. `orders.*` matches orders and ordersomething, and `.` matches any character." },
      {
        name: "replicationPolicy",
        label: "replication.policy.class",
        type: "select",
        value: "default",
        options: [
          { value: "default", label: "DefaultReplicationPolicy, prefixes topics with the source alias" },
          { value: "identity", label: "IdentityReplicationPolicy, keeps the same topic name" },
        ],
        hint: "The default renames every topic. A consumer pointed at the original name on the target finds nothing.",
      },
      { name: "bidirectional", label: "Replicate in both directions", type: "checkbox", checked: false },
      { name: "syncGroupOffsets", label: "Translate consumer group offsets to the target", type: "checkbox", checked: true },
      { name: "emitCheckpoints", label: "Emit checkpoints, which offset translation needs", type: "checkbox", checked: true },
      { name: "replicationFactor", label: "Replication factor for created topics", type: "number", value: 3, min: 1, step: 1 },
      { name: "tasksMax", label: "tasks.max", type: "number", value: 4, min: 1, step: 1 },
    ],
  },
];

export const readMm2Spec = (data: FormData): Mm2Spec => ({
  sourceAlias: readText(data, "sourceAlias", "source"),
  targetAlias: readText(data, "targetAlias", "target"),
  sourceBootstrap: readText(data, "sourceBootstrap", "source-broker:9092"),
  targetBootstrap: readText(data, "targetBootstrap", "target-broker:9092"),
  topicsPattern: readText(data, "topicsPattern", ".*"),
  replicationPolicy: readText(data, "replicationPolicy", "default") as Mm2Spec["replicationPolicy"],
  bidirectional: readBool(data, "bidirectional"),
  syncGroupOffsets: readBool(data, "syncGroupOffsets"),
  emitCheckpoints: readBool(data, "emitCheckpoints"),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  tasksMax: readNumber(data, "tasksMax", 4),
});

/** What a topic is called on the target, which is the thing people get wrong. */
export const mirroredTopicName = (spec: Mm2Spec, topic: string) =>
  spec.replicationPolicy === "identity" ? topic : `${spec.sourceAlias}.${topic}`;

export function generateMm2Config(spec: Mm2Spec): string {
  const lines: string[] = [];
  const a = spec.sourceAlias;
  const b = spec.targetAlias;
  const flows = spec.bidirectional ? [`${a}->${b}`, `${b}->${a}`] : [`${a}->${b}`];

  lines.push("# MirrorMaker 2, as a connect-mirror-maker.sh properties file.");
  lines.push("# Run with: connect-mirror-maker.sh mm2.properties");
  lines.push("");
  lines.push(`clusters=${a},${b}`);
  lines.push(`${a}.bootstrap.servers=${spec.sourceBootstrap}`);
  lines.push(`${b}.bootstrap.servers=${spec.targetBootstrap}`);
  lines.push("");
  lines.push("# Which direction, or both.");
  for (const flow of flows) lines.push(`${flow}.enabled=true`);
  lines.push("");
  lines.push("# A REGEX, not a glob. A dot matches any character.");
  for (const flow of flows) lines.push(`${flow}.topics=${spec.topicsPattern}`);
  lines.push("");
  if (spec.replicationPolicy === "identity") {
    lines.push("# Keeps the topic name identical on the target. Required for an");
    lines.push("# active-passive failover where consumers must not be reconfigured,");
    lines.push("# and it makes bidirectional replication loop unless topics are");
    lines.push("# partitioned between the clusters by convention.");
    lines.push("replication.policy.class=org.apache.kafka.connect.mirror.IdentityReplicationPolicy");
  } else {
    lines.push(`# Topics arrive on ${b} prefixed: orders becomes ${a}.orders.`);
    lines.push("# This is what stops bidirectional replication looping forever.");
  }
  lines.push("");
  lines.push(`replication.factor=${spec.replicationFactor}`);
  lines.push(`checkpoints.topic.replication.factor=${spec.replicationFactor}`);
  lines.push(`heartbeats.topic.replication.factor=${spec.replicationFactor}`);
  lines.push(`offset-syncs.topic.replication.factor=${spec.replicationFactor}`);
  lines.push(`tasks.max=${spec.tasksMax}`);
  lines.push("");
  lines.push("# Keeps target topic configs and partition counts in step with the source.");
  lines.push("sync.topic.configs.enabled=true");
  lines.push("refresh.topics.enabled=true");
  lines.push("refresh.topics.interval.seconds=60");
  lines.push("");
  if (spec.emitCheckpoints) {
    lines.push("# Checkpoints record the source-to-target offset mapping. Offset");
    lines.push("# translation cannot work without them.");
    lines.push("emit.checkpoints.enabled=true");
    lines.push("emit.checkpoints.interval.seconds=60");
  } else {
    lines.push("# Checkpoints off, so there is no offset mapping and a failover starts");
    lines.push("# consumers from auto.offset.reset rather than where they were.");
    lines.push("emit.checkpoints.enabled=false");
  }
  if (spec.syncGroupOffsets) {
    lines.push("");
    lines.push("# Writes translated offsets into the target's __consumer_offsets, so a");
    lines.push("# consumer moved across resumes rather than replaying.");
    lines.push("sync.group.offsets.enabled=true");
    lines.push("sync.group.offsets.interval.seconds=60");
  }
  lines.push("");
  lines.push("# Groups to exclude. MirrorMaker's own consumers must not be mirrored.");
  lines.push("groups.exclude=console-consumer-.*,connect-.*,__.*");
  return lines.join("\n");
}

export function mm2Notes(spec: Mm2Spec): string[] {
  const notes: string[] = [];
  const example = mirroredTopicName(spec, "orders");

  if (spec.replicationPolicy === "default") {
    notes.push(
      `DefaultReplicationPolicy renames every topic on the target: orders arrives as ${example}. A consumer pointed at "orders" on the target finds an empty or non-existent topic, and this is the single most common MirrorMaker 2 surprise. The prefix is what makes bidirectional replication safe, because a mirrored topic is never re-mirrored back under its new name.`,
    );
  } else {
    notes.push(
      "IdentityReplicationPolicy keeps the topic name the same, which is what an active-passive failover needs: consumers move across without being reconfigured. It also removes the loop protection, so bidirectional replication with identity naming mirrors a topic back and forth forever unless you partition topic ownership between the clusters by convention and enforce it with the topics pattern.",
    );
  }

  if (spec.bidirectional && spec.replicationPolicy === "identity") {
    notes.push(
      "Bidirectional replication with IdentityReplicationPolicy is the combination that loops. A record written to a topic on either cluster is copied to the other, which copies it back, and there is nothing in the record to stop it. Either use the default policy or make each topic owned by exactly one cluster and exclude it from the other direction.",
    );
  }

  if (spec.syncGroupOffsets && !spec.emitCheckpoints) {
    notes.push(
      "sync.group.offsets.enabled is on and emit.checkpoints.enabled is off, which cannot work: the offset sync reads the mapping that checkpoints produce. Turn checkpoints on or the translation silently does nothing.",
    );
  }
  if (spec.emitCheckpoints) {
    notes.push(
      "Offset translation is approximate rather than exact. Checkpoints map source offsets to target offsets at intervals, so a consumer moved across resumes near where it was and may replay a small amount. That is at-least-once across a failover, which is the best MirrorMaker 2 offers.",
    );
  }

  notes.push(
    "The topics setting is a Java regex, not a glob. `orders.*` matches orders, orders-eu and ordersomething, because a dot matches any character. To match a literal dot, escape it. And `orders*` is not a prefix match at all: in a regex it means the letters `order` followed by any number of `s`, so it matches `order` and `orderssss` and not `orders-eu`. Use `orders-.*` for a prefix.",
  );
  notes.push(
    "groups.exclude keeps MirrorMaker's own consumers and the internal topics out of replication. Without it the tool mirrors its own bookkeeping, which grows and serves no purpose. The default excludes are usually right and the line is emitted so it is visible rather than assumed.",
  );
  notes.push(
    "MirrorMaker 2 is a Connect cluster, so everything true of Connect is true here: it needs credentials for both clusters, its internal topics matter, and a connector can report RUNNING while its tasks have failed. It also replicates data and not ACLs by default, so a target cluster with the topics and none of the permissions is a normal outcome.",
  );
  if (spec.replicationFactor < 3) {
    notes.push(
      `replication.factor=${spec.replicationFactor} applies to the topics MirrorMaker creates on the target and to its own internal topics. The checkpoint and offset-sync topics are how a failover works, so making them less durable than the data undermines the reason for replicating at all.`,
    );
  }
  return notes;
}

// --- self-checks ---------------------------------------------------------

/** Structural check for a connector JSON: it has to parse, and every value has to
 *  be a string, because the REST API declares config as a string map. */
export function checkConnectorJson(output: string): { ok: boolean; findings: number } {
  const jsonPart = output.slice(0, output.indexOf("\n#") === -1 ? undefined : output.indexOf("\n#"));
  try {
    const parsed = JSON.parse(jsonPart.trim()) as { name?: string; config?: Record<string, unknown> };
    if (!parsed.name || !parsed.config) return { ok: false, findings: 1 };
    const nonString = Object.values(parsed.config).filter((v) => typeof v !== "string").length;
    const literalSecret = Object.entries(parsed.config).filter(
      ([k, v]) => /password|secret/i.test(k) && typeof v === "string" && !v.startsWith("${"),
    ).length;
    return { ok: nonString === 0 && literalSecret === 0, findings: nonString + literalSecret };
  } catch {
    return { ok: false, findings: 1 };
  }
}

/** The analyzer shape for the SMT builder, which has no JSON to check. */
export function analyzeSmtChain(spec: SmtSpec): AnalysisResult {
  const steps = buildSmtChain(spec);
  const findings: Finding[] = [];

  if (steps.length === 0) {
    return {
      verdict: { ok: false, title: "No transforms", detail: "Add one transform name per line." },
      findings: [],
    };
  }

  const unknown = steps.filter((s) => s.note === "Unknown transform.");
  for (const step of unknown) {
    findings.push({
      id: "KCONNECT_SMT_UNKNOWN",
      severity: "high",
      lens: "validity",
      title: `${step.kind} is not one of Kafka's built-in transforms`,
      resource: step.alias,
      detail:
        "The built-in set is InsertField, ReplaceField, MaskField, ExtractField, Cast, TimestampConverter, RegexRouter and Filter, plus HoistField, Flatten and a few others. A vendor transform is valid and this tool cannot check its options.",
      fix: "Check the class name against the plugin that provides it, and confirm it is on the worker's plugin.path.",
    });
  }

  if (steps.some((s) => s.kind === "Filter")) {
    findings.push({
      id: "KCONNECT_SMT_FILTER_PREDICATE",
      severity: "critical",
      lens: "validity",
      title: "Filter drops every record unless it has a predicate",
      resource: "Filter",
      detail:
        "Filter with no predicate is a valid configuration that discards the entire stream, and the connector reports healthy while doing it. The symptom is a sink that consumes everything and writes nothing.",
      fix: "The output includes a predicates block. Keep it, and set the predicate to the condition you actually want.",
    });
  }

  const cast = steps.findIndex((s) => s.kind === "Cast");
  const mask = steps.findIndex((s) => s.kind === "MaskField");
  if (cast >= 0 && mask >= 0 && cast < mask) {
    findings.push({
      id: "KCONNECT_SMT_ORDER",
      severity: "medium",
      lens: "security",
      title: "Cast runs before MaskField, so the sensitive value is processed before it is masked",
      resource: "transforms order",
      detail:
        "The chain order is the transforms list. Casting first means the value passes through a conversion while still populated; masking first means the cast sees an empty value. Neither errors, and which you want depends on whether the point of masking is that the value is never handled.",
      fix: "Put MaskField first if masking is a security control rather than a formatting step.",
    });
  }

  if (steps.some((s) => s.kind === "Cast")) {
    findings.push({
      id: "KCONNECT_SMT_NARROWING_CAST",
      severity: "medium",
      lens: "validity",
      title: "A narrowing Cast overflows silently rather than failing",
      resource: "Cast",
      detail:
        "int64 to int32 on a value above two billion produces a wrong number, with no error and nothing downstream able to detect it. Widening casts are safe.",
      fix: "Check the range of every field being narrowed, or cast to a wider type.",
    });
  }

  if (steps.some((s) => s.kind === "ReplaceField")) {
    findings.push({
      id: "KCONNECT_SMT_REPLACE_ALLOWLIST",
      severity: "medium",
      lens: "validity",
      title: "ReplaceField's include list is allow-only, so an unnamed field is dropped",
      resource: "ReplaceField",
      detail:
        "A field added to the source schema later is silently not forwarded, because it is not in the include list. That is a data loss that appears when somebody else changes an upstream schema.",
      fix: "Prefer the exclude list when the intent is to remove specific fields, so new fields pass through by default.",
    });
  }

  findings.push({
    id: "KCONNECT_SMT_ORDER_INFO",
    severity: "info",
    lens: "validity",
    title: `The chain runs ${steps.map((s) => s.kind).join(" then ")}`,
    resource: "transforms",
    detail:
      "The order is the transforms list and nothing else. Moving a block in the file changes nothing; reordering the list changes the record. This is the most common SMT mistake and it produces a wrong result rather than an error.",
    fix: "Read the list rather than the blocks when reviewing somebody else's connector.",
  });

  const blocking = findings.filter((f) => f.severity === "critical").length;
  return {
    verdict: blocking > 0
      ? { ok: false, title: `${blocking} transform will discard data as configured`, detail: "The findings name which and why." }
      : { ok: true, title: `${steps.length} transform${steps.length === 1 ? "" : "s"} in order`, detail: "Nothing here silently drops records. The notes cover what each one does to a record that does not match its expectations." },
    findings,
  };
}
