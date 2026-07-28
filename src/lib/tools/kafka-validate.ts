// Two validators: a Kafka Connect connector config, and a consumer group id.
//
// The Connect one is rule based rather than ConfigDef based on purpose. Worker
// configs are in Kafka's ConfigDef and connector configs are not: a connector's
// own settings are declared by the plugin, so the only things that can be checked
// without the plugin installed are the framework keys, and those are exactly the
// ones that go wrong. Anything unrecognised is reported as unrecognised rather
// than as a mistake.
//
// The group id one exists for one computation nothing else here does: which
// partition of __consumer_offsets a group hashes to, and therefore which broker
// coordinates it. That uses Java's String.hashCode and Kafka's own Utils.abs, so it
// is reproducible rather than approximate.

import type { AnalysisResult, Finding } from "./findings";
import { parseProperties } from "./kafka-properties";

// ---------------------------------------------------------------------------
// 1. Connect connector config
// ---------------------------------------------------------------------------

export interface ConnectorConfig {
  /** Flat key to value, whichever shape the input arrived in. */
  entries: Map<string, string>;
  /** How the input was written, which the report states so a paste is checkable. */
  form: "rest-envelope" | "flat-json" | "properties";
  /** The name from the envelope, when the envelope carried one. */
  envelopeName: string | null;
}

/**
 * A connector config from any of the three shapes people have.
 *
 * The REST API takes `{"name": ..., "config": {...}}` for a PUT to
 * /connectors, and `{...}` alone for a PUT to /connectors/<name>/config. A
 * standalone worker takes a .properties file. All three are the same config and
 * all three get pasted into a tool like this one.
 */
export function parseConnectorConfig(src: string): ConnectorConfig | { error: string } {
  const trimmed = src.trim();
  if (trimmed === "") return { error: "empty" };

  // A paste starting with `[` is meant as JSON and is not an object, so it is
  // refused here rather than falling through to the properties parser. Without this
  // it is read as properties and `[1,2,3]` becomes a single setting whose name is
  // the whole line, which is a confusing answer to an obvious mistake.
  if (trimmed.startsWith("[")) {
    return { error: "the JSON is an array, and a connector config is an object" };
  }

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      return { error: `not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "the JSON is not an object" };
    }
    const record = parsed as Record<string, unknown>;
    const inner = record.config;
    if (inner !== undefined && inner !== null && typeof inner === "object" && !Array.isArray(inner)) {
      const entries = new Map<string, string>();
      for (const [key, value] of Object.entries(inner as Record<string, unknown>)) {
        entries.set(key, value === null ? "" : String(value));
      }
      return {
        entries,
        form: "rest-envelope",
        envelopeName: typeof record.name === "string" ? record.name : null,
      };
    }
    const entries = new Map<string, string>();
    for (const [key, value] of Object.entries(record)) {
      entries.set(key, value === null ? "" : String(value));
    }
    return { entries, form: "flat-json", envelopeName: null };
  }

  // Through the shared parser, so continuation lines, escapes, duplicate keys and
  // a BOM behave the same here as on every other properties tool on this site.
  const parsed = parseProperties(trimmed);
  const entries = new Map<string, string>();
  for (const [key, entry] of parsed.effective) entries.set(key, entry.value);
  if (entries.size === 0) return { error: "no key and value pairs were found" };
  return { entries, form: "properties", envelopeName: null };
}

/** Converters that need a schema registry url to work at all. */
const REGISTRY_CONVERTERS = /(?:Avro|Protobuf|JsonSchema)Converter$/;

/** Framework keys, so anything else can be reported as belonging to the plugin. */
const FRAMEWORK_KEYS = new Set([
  "name",
  "connector.class",
  "tasks.max",
  "topics",
  "topics.regex",
  "key.converter",
  "value.converter",
  "header.converter",
  "config.action.reload",
  "transforms",
  "predicates",
  "errors.retry.timeout",
  "errors.retry.delay.max.ms",
  "errors.tolerance",
  "errors.log.enable",
  "errors.log.include.messages",
  "errors.deadletterqueue.topic.name",
  "errors.deadletterqueue.topic.replication.factor",
  "errors.deadletterqueue.context.headers.enable",
  "exactly.once.support",
  "transaction.boundary",
  "transaction.boundary.interval.ms",
  "offsets.storage.topic",
  "topic.creation.groups",
]);

/** A value that looks like a literal secret rather than a provider reference. */
const SECRET_KEY = /(?:password|passwd|secret|token|credential|private[._-]?key|access[._-]?key)/i;
const PROVIDER_REFERENCE = /^\$\{[a-zA-Z0-9_.-]+:.*\}$/;

export interface ConnectValidateInput {
  src: string;
  /** Partitions on the topic, so a sink's tasks.max can be judged. Zero to skip. */
  partitions: number;
  /** Brokers in the cluster, for the dead letter queue replication factor. */
  brokers: number;
}

export function analyzeConnectorConfig(input: ConnectValidateInput): AnalysisResult {
  const parsed = parseConnectorConfig(input.src);

  if ("error" in parsed) {
    return {
      verdict: {
        ok: false,
        title: parsed.error === "empty" ? "Nothing to validate" : `Cannot read this config: ${parsed.error}`,
        detail:
          parsed.error === "empty"
            ? "Paste a connector config as the REST envelope with name and config, as a flat JSON object, or as a .properties file for a standalone worker. All three are accepted."
            : "The three accepted shapes are the REST envelope, a flat JSON object of settings, and a .properties file.",
      },
      findings: [],
    };
  }

  const { entries, form, envelopeName } = parsed;
  const get = (key: string): string | null => entries.get(key) ?? null;
  const findings: Finding[] = [];

  const connectorClass = get("connector.class");
  const name = get("name") ?? envelopeName;
  const topics = get("topics");
  const topicsRegex = get("topics.regex");
  const tasksMax = get("tasks.max");

  // A sink is identified by its class name, which is the only signal available
  // without the plugin. Reported as a guess rather than as a fact, because a
  // connector is free to name its class anything.
  const looksLikeSink = connectorClass !== null && /sink/i.test(connectorClass);
  const looksLikeSource = connectorClass !== null && /source/i.test(connectorClass);

  const lines: string[] = [];
  lines.push(`Connector config, read as ${form.replace("-", " ")}`);
  lines.push("=".repeat(48));
  lines.push("");
  lines.push(`  name              ${name ?? "(absent)"}`);
  lines.push(`  connector.class   ${connectorClass ?? "(absent)"}`);
  lines.push(`  tasks.max         ${tasksMax ?? "(absent, defaults to 1)"}`);
  lines.push(`  kind              ${looksLikeSink ? "sink, guessed from the class name" : looksLikeSource ? "source, guessed from the class name" : "unknown"}`);
  if (topics !== null) lines.push(`  topics            ${topics}`);
  if (topicsRegex !== null) lines.push(`  topics.regex      ${topicsRegex}`);
  lines.push(`  key.converter     ${get("key.converter") ?? "(absent, inherits the worker's)"}`);
  lines.push(`  value.converter   ${get("value.converter") ?? "(absent, inherits the worker's)"}`);

  // --- required keys ---

  if (connectorClass === null) {
    findings.push({
      id: "KCONN_NO_CLASS",
      severity: "critical",
      lens: "validity",
      title: "connector.class is missing",
      resource: "connector.class",
      detail:
        "Connect cannot instantiate anything without it, so the PUT is rejected outright. This is the one key that has no default and no inheritance from the worker.",
      fix: "Add the fully qualified class name, for example io.confluent.connect.jdbc.JdbcSinkConnector. A short alias works only if the plugin registers one.",
    });
  }

  if (name === null || name.trim() === "") {
    findings.push({
      id: "KCONN_NO_NAME",
      severity: "critical",
      lens: "validity",
      title: "The connector has no name",
      resource: "name",
      detail:
        "Connect uses the name as the connector's identity and as part of its REST path, and as the group id of the consumer group behind a sink. Without it the config cannot be created.",
      fix: "Add a name. Keep it to letters, digits, dots, dashes and underscores, because it goes into a URL.",
    });
  } else if (/[^A-Za-z0-9._-]/.test(name)) {
    findings.push({
      id: "KCONN_AWKWARD_NAME",
      severity: "medium",
      lens: "validity",
      title: `The connector name contains characters that have to be escaped in a URL: ${name}`,
      resource: "name",
      detail:
        "The name appears in REST paths such as /connectors/<name>/status, so a space, a slash or a plus sign means every tool and script that manages this connector has to encode it correctly, and some will not. Connect itself accepts the name.",
      fix: "Rename to letters, digits, dots, dashes and underscores. A connector cannot be renamed in place, so it is worth getting right at creation.",
    });
  }

  // --- topics, which are a sink concern only ---

  if (looksLikeSink) {
    if (topics === null && topicsRegex === null) {
      findings.push({
        id: "KCONN_SINK_NO_TOPICS",
        severity: "critical",
        lens: "validity",
        title: "A sink connector needs exactly one of topics or topics.regex",
        resource: "topics",
        detail:
          "Connect rejects a sink with neither, because there is nothing to subscribe to, and it rejects one with both, because they are mutually exclusive rather than combined.",
        fix: "Set topics as a comma separated list, or topics.regex for a pattern. Note that topics.regex uses Java's regex and matches the whole topic name.",
      });
    } else if (topics !== null && topicsRegex !== null) {
      findings.push({
        id: "KCONN_SINK_BOTH_TOPICS",
        severity: "critical",
        lens: "validity",
        title: "Both topics and topics.regex are set, and they are mutually exclusive",
        resource: "topics.regex",
        detail:
          "Connect rejects the config rather than combining them or preferring one. This usually happens when a config is edited from a list to a pattern and the old key is left behind.",
        fix: "Remove whichever one is not wanted.",
      });
    }
    if (topicsRegex !== null) {
      findings.push({
        id: "KCONN_SINK_REGEX",
        severity: "info",
        lens: "reliability",
        title: "topics.regex matches the whole topic name and picks up new topics on a metadata refresh",
        resource: "topics.regex",
        detail:
          "It is java.util.regex and it is a whole-name match, so a pattern of orders does not include orders-v2. New matching topics are added when metadata refreshes rather than immediately, and a pattern wide enough to catch an unrelated new topic will start consuming it without anyone deciding to.",
        fix: "The topic regex tester on this site evaluates the pattern with Kafka's whole-name semantics and reports where Java and JavaScript regex differ.",
      });
    }
  } else if (looksLikeSource && (topics !== null || topicsRegex !== null)) {
    findings.push({
      id: "KCONN_SOURCE_HAS_TOPICS",
      severity: "high",
      lens: "validity",
      title: "A source connector has topics set, which it does not use",
      resource: topics !== null ? "topics" : "topics.regex",
      detail:
        "topics and topics.regex tell a sink what to consume. A source decides its own target topics, usually through a plugin setting such as topic.prefix or a table mapping, so this key is silently ignored and whatever it was meant to configure is not configured.",
      fix: "Remove it and set the plugin's own topic setting instead. Check the connector's documentation for the name, since it differs per plugin.",
    });
  }

  // --- tasks.max ---

  const tasks = tasksMax === null ? 1 : Number(tasksMax);
  if (tasksMax !== null && (!Number.isFinite(tasks) || tasks < 1)) {
    findings.push({
      id: "KCONN_BAD_TASKS",
      severity: "critical",
      lens: "validity",
      title: `tasks.max is not a positive integer: ${tasksMax}`,
      resource: "tasks.max",
      detail: "Connect validates this and rejects the config.",
      fix: "Set tasks.max to 1 or more.",
    });
  } else if (looksLikeSink && input.partitions > 0 && tasks > input.partitions) {
    findings.push({
      id: "KCONN_TASKS_OVER_PARTITIONS",
      severity: "medium",
      lens: "cost",
      title: `tasks.max is ${tasks} against ${input.partitions} partition${input.partitions === 1 ? "" : "s"}`,
      resource: "tasks.max",
      detail:
        "A sink task is a consumer in a group, so the partition count is a hard ceiling on useful parallelism. The extra tasks are created, join the group, are assigned nothing and still take part in every rebalance.",
      fix: `Set tasks.max to ${input.partitions} or fewer, or add partitions if more throughput is actually needed.`,
    });
  }

  // --- converters ---

  for (const side of ["key", "value"] as const) {
    const converter = get(`${side}.converter`);
    if (converter === null) continue;
    if (REGISTRY_CONVERTERS.test(converter)) {
      const url = get(`${side}.converter.schema.registry.url`);
      if (url === null) {
        findings.push({
          id: "KCONN_NO_REGISTRY_URL",
          severity: "critical",
          lens: "validity",
          title: `${side}.converter is ${converter.split(".").pop()} with no ${side}.converter.schema.registry.url`,
          resource: `${side}.converter`,
          detail:
            "A schema registry converter cannot serialize or deserialize without the registry, and the url is not inherited from the worker's converter settings when the converter is overridden here. The task fails on its first record, not at config time.",
          fix: `Add ${side}.converter.schema.registry.url. Every converter-prefixed setting has to be repeated per side: setting it for value does nothing for key.`,
        });
      }
    }
    if (/JsonConverter$/.test(converter)) {
      const schemas = get(`${side}.converter.schemas.enable`);
      if (schemas === null || schemas === "true") {
        findings.push({
          id: "KCONN_JSON_SCHEMAS_ENABLED",
          severity: "medium",
          lens: "validity",
          title: `${side}.converter.schemas.enable defaults to true, which wraps every record in a schema envelope`,
          resource: `${side}.converter`,
          detail:
            "With it on, JsonConverter expects and produces {\"schema\": {...}, \"payload\": {...}} rather than plain JSON. A sink reading ordinary JSON from a topic fails to deserialize, and a source writes records that look wrong to every other consumer of that topic. It is the most common Connect JSON surprise and the default is the surprising direction.",
          fix: `Set ${side}.converter.schemas.enable=false for plain JSON. Leave it true only if the other side of the pipeline expects the envelope.`,
        });
      }
    }
  }

  // --- transforms and predicates ---

  const transformList = (get("transforms") ?? "")
    .split(",")
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "");
  for (const alias of transformList) {
    if (get(`transforms.${alias}.type`) === null) {
      findings.push({
        id: "KCONN_TRANSFORM_NO_TYPE",
        severity: "critical",
        lens: "validity",
        title: `transforms lists ${alias} with no transforms.${alias}.type`,
        resource: `transforms.${alias}`,
        detail:
          "Every alias in the transforms list needs a type naming its class. Connect rejects the config, and the message names the alias rather than the missing key, which sends people looking in the wrong place.",
        fix: `Add transforms.${alias}.type with the transformation's fully qualified class name.`,
      });
    }
  }
  // A configured alias that is not in the list is silently inert, which is the
  // opposite failure and much harder to see: everything validates and the
  // transformation never runs.
  const configuredAliases = new Set<string>();
  for (const key of entries.keys()) {
    const match = /^transforms\.([^.]+)\./.exec(key);
    if (match !== null) configuredAliases.add(match[1]);
  }
  const orphaned = [...configuredAliases].filter((alias) => !transformList.includes(alias));
  if (orphaned.length > 0) {
    findings.push({
      id: "KCONN_TRANSFORM_NOT_LISTED",
      severity: "high",
      lens: "reliability",
      title: `${orphaned.length} transformation${orphaned.length === 1 ? " is" : "s are"} configured but absent from the transforms list: ${orphaned.join(", ")}`,
      resource: "transforms",
      detail:
        "The transforms list is the chain and its order. An alias with settings but no place in that list is never applied, and nothing warns: the config is valid, the connector runs, and the transformation silently does nothing.",
      fix: `Add ${orphaned.join(", ")} to the transforms list in the position it should run, or delete the settings.`,
    });
  }

  const predicateList = (get("predicates") ?? "")
    .split(",")
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "");
  for (const alias of predicateList) {
    if (get(`predicates.${alias}.type`) === null) {
      findings.push({
        id: "KCONN_PREDICATE_NO_TYPE",
        severity: "critical",
        lens: "validity",
        title: `predicates lists ${alias} with no predicates.${alias}.type`,
        resource: `predicates.${alias}`,
        detail: "Same rule as transforms: every alias needs a type.",
        fix: `Add predicates.${alias}.type.`,
      });
    }
  }
  for (const alias of transformList) {
    const predicate = get(`transforms.${alias}.predicate`);
    if (predicate !== null && !predicateList.includes(predicate)) {
      findings.push({
        id: "KCONN_PREDICATE_NOT_LISTED",
        severity: "critical",
        lens: "validity",
        title: `transforms.${alias}.predicate names ${predicate}, which is not in the predicates list`,
        resource: `transforms.${alias}.predicate`,
        detail: "Connect resolves a predicate by looking it up in the predicates list, and rejects a reference to one that is not there.",
        fix: `Add ${predicate} to predicates and give it a type.`,
      });
    }
  }
  const filters = transformList.filter((alias) => /Filter$/.test(get(`transforms.${alias}.type`) ?? ""));
  for (const alias of filters) {
    if (get(`transforms.${alias}.predicate`) === null) {
      findings.push({
        id: "KCONN_FILTER_NO_PREDICATE",
        severity: "critical",
        lens: "reliability",
        title: `${alias} is a Filter with no predicate, which drops every record`,
        resource: `transforms.${alias}`,
        detail:
          "Filter removes the records its predicate matches, and with no predicate it matches everything. The connector runs, reports healthy, and the destination stays empty. This is the single most destructive Connect misconfiguration that does not raise an error.",
        fix: `Add transforms.${alias}.predicate naming a predicate, and set the predicate's negate if the intent is to keep matches rather than drop them.`,
      });
    }
  }

  // --- error handling ---

  const tolerance = get("errors.tolerance") ?? "none";
  const dlq = get("errors.deadletterqueue.topic.name");
  if (tolerance === "all" && (dlq === null || dlq.trim() === "")) {
    findings.push({
      id: "KCONN_TOLERANCE_NO_DLQ",
      severity: "critical",
      lens: "reliability",
      title: "errors.tolerance=all with no dead letter queue discards bad records silently",
      resource: "errors.tolerance",
      detail:
        "With tolerance all and no dead letter topic, a record that fails conversion or a transformation is dropped and the task keeps running. There is no error, the connector stays RUNNING, and the only trace is a log line if errors.log.enable happens to be on. This is data loss that looks like health.",
      fix: "Set errors.deadletterqueue.topic.name, and errors.deadletterqueue.context.headers.enable=true so a dead letter record carries the reason it failed. Sinks only: a source connector has no dead letter queue.",
    });
  }
  if (dlq !== null && looksLikeSource) {
    findings.push({
      id: "KCONN_SOURCE_DLQ",
      severity: "medium",
      lens: "validity",
      title: "A source connector has a dead letter queue configured, which it does not support",
      resource: "errors.deadletterqueue.topic.name",
      detail:
        "The dead letter queue is a sink-only feature. On a source these settings are accepted and ignored, so a failing source has nowhere to put a bad record and the task fails instead.",
      fix: "Remove it and handle source failures with errors.retry.timeout and monitoring on task state.",
    });
  }
  if (dlq !== null && tolerance !== "all") {
    findings.push({
      id: "KCONN_DLQ_WITHOUT_TOLERANCE",
      severity: "high",
      lens: "reliability",
      title: "A dead letter queue is configured while errors.tolerance is none, so it will never receive anything",
      resource: "errors.tolerance",
      detail:
        "With tolerance none the task fails on the first bad record rather than routing it. The dead letter topic is created and stays empty, which reads as no bad records rather than as a setting that is not in effect.",
      fix: "Set errors.tolerance=all if the intent is to route bad records and keep running. Leaving it none is a valid choice; having both is not.",
    });
  }
  const dlqRf = get("errors.deadletterqueue.topic.replication.factor");
  if (dlq !== null && dlqRf === null && input.brokers > 0 && input.brokers < 3) {
    findings.push({
      id: "KCONN_DLQ_RF",
      severity: "high",
      lens: "validity",
      title: `The dead letter topic will be created with replication factor 3 on a ${input.brokers}-broker cluster`,
      resource: "errors.deadletterqueue.topic.replication.factor",
      detail:
        "That setting defaults to 3, and creating a topic with a replication factor above the broker count fails. The connector then fails on its first bad record, which is the worst moment to discover it.",
      fix: `Set errors.deadletterqueue.topic.replication.factor=${input.brokers} for this cluster.`,
    });
  }
  if (dlq !== null && get("errors.deadletterqueue.context.headers.enable") !== "true") {
    findings.push({
      id: "KCONN_DLQ_NO_HEADERS",
      severity: "medium",
      lens: "reliability",
      title: "The dead letter queue has context headers off, so a dead record carries no reason",
      resource: "errors.deadletterqueue.context.headers.enable",
      detail:
        "It defaults to false. Without it, a dead letter record is the original bytes and nothing else: no original topic, partition or offset, no failing stage, no exception. Diagnosing one becomes guesswork.",
      fix: "Set errors.deadletterqueue.context.headers.enable=true. The record header viewer on this site decodes the headers it adds.",
    });
  }
  if (get("errors.log.include.messages") === "true") {
    findings.push({
      id: "KCONN_LOG_MESSAGES",
      severity: "medium",
      lens: "security",
      title: "errors.log.include.messages=true writes record contents into the worker log",
      resource: "errors.log.include.messages",
      detail:
        "The failing record's key and value go to the log, which is usually shipped somewhere central and retained far longer than the topic. For anything carrying personal or payment data that turns a conversion error into a data exposure.",
      fix: "Leave it false and use the dead letter queue, which keeps the record inside Kafka under the topic's own retention and access control.",
    });
  }

  // --- credentials ---

  const leaked: string[] = [];
  for (const [key, value] of entries) {
    if (!SECRET_KEY.test(key) || value.trim() === "") continue;
    if (PROVIDER_REFERENCE.test(value.trim())) continue;
    leaked.push(key);
  }
  if (leaked.length > 0) {
    findings.push({
      id: "KCONN_LITERAL_SECRET",
      severity: "critical",
      lens: "security",
      title: `${leaked.length} setting${leaked.length === 1 ? "" : "s"} appear${leaked.length === 1 ? "s" : ""} to hold a literal credential: ${leaked.join(", ")}`,
      resource: leaked[0],
      // The names are listed and no value ever is, even in evidence.
      detail:
        "A connector config is stored in the config topic in plain text and is readable through the REST API by anything that can reach the worker, so a literal password there is a password in a Kafka topic and in every backup of it. Connect supports config providers precisely so it does not have to be.",
      fix: "Replace the value with a provider reference such as ${file:/opt/secrets/connect.properties:db-password}, and set config.providers and config.providers.file.class on the worker. Rotate anything that has already been posted, because it is in the config topic's history whether or not the connector still exists.",
    });
  }

  // --- unrecognised keys, reported as unrecognised ---

  const unknown = [...entries.keys()].filter(
    (key) =>
      !FRAMEWORK_KEYS.has(key) &&
      !/^(?:transforms|predicates)\./.test(key) &&
      !/^(?:key|value|header)\.converter\./.test(key) &&
      !/^topic\.creation\./.test(key) &&
      !/^(?:producer|consumer|admin)\.override\./.test(key),
  );
  if (unknown.length > 0) {
    findings.push({
      id: "KCONN_PLUGIN_KEYS",
      severity: "info",
      lens: "validity",
      title: `${unknown.length} setting${unknown.length === 1 ? " belongs" : "s belong"} to the plugin rather than to Connect`,
      resource: "plugin",
      detail: `Not checked here, and not a problem: a connector declares its own settings, so validating them needs the plugin installed. Connect will validate them for you at PUT time and name the ones it does not recognise. ${unknown
        .slice(0, 8)
        .join(", ")}${unknown.length > 8 ? `, and ${unknown.length - 8} more` : ""}.`,
      fix: "Use the Connect REST API's own validate endpoint against the worker that has the plugin: PUT /connector-plugins/<class>/config/validate.",
    });
  }

  const serious = findings.filter((f) => f.severity !== "info");
  const blocking = findings.filter((f) => f.severity === "critical");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        blocking.length > 0
          ? `${blocking.length} problem${blocking.length === 1 ? "" : "s"} that will stop this connector`
          : serious.length === 0
            ? `${name ?? "This connector"} looks valid`
            : `${serious.length} problem${serious.length === 1 ? "" : "s"} worth fixing before deploying`,
      detail:
        blocking.length > 0
          ? "The critical findings below either fail at PUT time or make the connector run while doing nothing useful, which is worse. Everything else is advisory."
          : "Only the framework keys are checked here. Plugin settings need the plugin, and Connect's own validate endpoint is the right tool for those.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "What Connect will see",
    formattedNote:
      "Read from whichever of the three shapes you pasted: the REST envelope, a flat JSON object, or a .properties file. No credential value is ever shown, only the names of the settings that appear to hold one.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 2. Consumer group id
// ---------------------------------------------------------------------------

/**
 * Java's `String.hashCode`, with 32-bit overflow.
 *
 * Reimplemented rather than approximated because the whole point of the tool is
 * that the answer matches what the broker computes. `Math.imul` gives the correct
 * wrapping multiply; a plain `* 31` loses precision above 2^53 and would produce a
 * different partition for a long group id.
 */
export function javaHashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(i)) | 0;
  }
  return hash;
}

/**
 * The `__consumer_offsets` partition a group's state lives on.
 *
 * Kafka uses `Utils.abs(groupId.hashCode()) % groupMetadataTopicPartitionCount`,
 * and `Utils.abs` is `n & 0x7fffffff` rather than `Math.abs`. The difference is not
 * academic: `Math.abs(Integer.MIN_VALUE)` is still negative in Java, so a group id
 * hashing to exactly that value would produce a negative partition, and masking is
 * how Kafka avoids it.
 */
export function offsetsPartitionFor(groupId: string, partitionCount: number): number {
  const count = partitionCount > 0 ? Math.floor(partitionCount) : 50;
  return (javaHashCode(groupId) & 0x7fffffff) % count;
}

/** Characters that break a JMX ObjectName, which is where group ids surface. */
const JMX_UNSAFE = /[,=:"*?\n\r]/;

export interface GroupIdInput {
  ids: string[];
  /** `offsets.topic.num.partitions`, 50 by default and fixed at creation. */
  offsetsPartitions: number;
  /** Brokers, so the coordinator can be named rather than only the partition. */
  brokers: number;
}

export function analyzeGroupIds(input: GroupIdInput): AnalysisResult {
  // De-duplicated, because the same id twice is one group. Without this, a pasted
  // list with a repeat reports the group as sharing a coordinator with itself,
  // which is true and useless.
  const ids = [...new Set(input.ids.filter((id) => id !== ""))];

  if (ids.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No group ids given",
        detail:
          "Enter one group id per line. Kafka puts almost no restriction on the string itself, so the useful answers are which __consumer_offsets partition each one lands on, and whether it will survive contact with JMX.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const count = input.offsetsPartitions > 0 ? Math.floor(input.offsetsPartitions) : 50;
  const width = Math.max(8, ...ids.map((id) => id.length));

  const lines: string[] = [];
  lines.push(`Group coordinator placement, over ${count} __consumer_offsets partitions`);
  lines.push("=".repeat(64));
  lines.push("");
  lines.push(`${"Group id".padEnd(width)}  hashCode       partition`);
  lines.push(`${"-".repeat(width)}  ------------   ---------`);

  const byPartition = new Map<number, string[]>();
  for (const id of ids) {
    const hash = javaHashCode(id);
    const partition = offsetsPartitionFor(id, count);
    byPartition.set(partition, [...(byPartition.get(partition) ?? []), id]);
    lines.push(`${id.padEnd(width)}  ${String(hash).padEnd(12)}   ${partition}`);
  }

  lines.push("");
  lines.push("The leader of that partition is the group coordinator: every join, every");
  lines.push("heartbeat and every offset commit for the group goes to that one broker.");

  // --- findings ---

  const unsafe = ids.filter((id) => JMX_UNSAFE.test(id));
  if (unsafe.length > 0) {
    findings.push({
      id: "KGID_JMX_UNSAFE",
      severity: "high",
      lens: "reliability",
      title: `${unsafe.length} group id${unsafe.length === 1 ? "" : "s"} contain a character that breaks a JMX ObjectName: ${unsafe.join(", ")}`,
      resource: unsafe[0],
      detail:
        "Kafka accepts the group id and the broker works fine. The consumer's own client metrics are registered under an ObjectName containing the group id, and a comma, equals sign, colon, quote, asterisk or question mark is either a separator or a wildcard there. The result is metrics that fail to register or cannot be queried, so the group works and is invisible to monitoring.",
      fix: "Keep group ids to letters, digits, dots, dashes and underscores. A group cannot be renamed without losing its committed offsets, so this is worth getting right first.",
    });
  }

  const longIds = ids.filter((id) => id.length > 200);
  if (longIds.length > 0) {
    findings.push({
      id: "KGID_LONG",
      severity: "low",
      lens: "reliability",
      title: `${longIds.length} group id${longIds.length === 1 ? " is" : "s are"} over 200 characters`,
      resource: longIds[0].slice(0, 40),
      detail:
        "Kafka imposes no length limit on a group id, unlike a topic name's 249 characters. Very long ids are stored in every offset commit record and appear in metric names and log lines, so the cost is readability and a little storage rather than a failure.",
      fix: "Nothing has to change. Shorter ids are easier to work with.",
    });
  }

  const consoleIds = ids.filter((id) => /^console-consumer-/.test(id));
  if (consoleIds.length > 0) {
    findings.push({
      id: "KGID_CONSOLE",
      severity: "medium",
      lens: "cost",
      title: `${consoleIds.length} id${consoleIds.length === 1 ? " looks" : "s look"} like an ephemeral console consumer group`,
      resource: consoleIds[0],
      detail:
        "kafka-console-consumer generates a random group id per run unless one is given. Each of those becomes a real group with real state in __consumer_offsets, and they accumulate: a cluster people debug on can collect thousands, which slows group listing and coordinator loading after a restart.",
      fix: "Pass --group explicitly when using the console consumer, and delete the accumulated ones with kafka-consumer-groups --delete --group. They expire on their own after offsets.retention.minutes, which defaults to 7 days.",
    });
  }

  // Two group ids on the same partition share a coordinator broker. Worth naming
  // when it is not what someone expected, because the usual assumption is that
  // groups are spread evenly.
  const collisions = [...byPartition.entries()].filter(([, members]) => members.length > 1);
  if (collisions.length > 0 && ids.length > 1) {
    findings.push({
      id: "KGID_SHARED_COORDINATOR",
      severity: "info",
      lens: "reliability",
      title: `${collisions.length} __consumer_offsets partition${collisions.length === 1 ? "" : "s"} carry more than one of these groups`,
      resource: `partition ${collisions[0][0]}`,
      detail: `Groups are placed by hash, not spread deliberately, so sharing is normal and not a problem in itself. It matters for one thing: those groups share a coordinator, so they rebalance together when that broker restarts and recover together when it comes back. ${collisions
        .slice(0, 3)
        .map(([partition, members]) => `partition ${partition}: ${members.join(", ")}`)
        .join("; ")}.`,
      fix: "Nothing to change. Worth knowing when two unrelated services appear to fail at the same moment.",
    });
  }

  const empties = input.ids.filter((id) => id === "").length;
  if (empties > 0) {
    findings.push({
      id: "KGID_EMPTY",
      severity: "high",
      lens: "validity",
      title: `${empties} blank group id${empties === 1 ? "" : "s"} were skipped`,
      resource: "group.id",
      detail:
        "An empty group.id used to mean a consumer with no group, and was deprecated for exactly that ambiguity: it is indistinguishable from having forgotten to set one. Current clients reject it with InvalidGroupIdException when a group operation is attempted.",
      fix: "Set a real group id, or use assign() rather than subscribe() and track offsets yourself if no group is genuinely wanted.",
    });
  }

  findings.push({
    id: "KGID_NO_SERVER_RULES",
    severity: "info",
    lens: "validity",
    title: "Kafka does not restrict the characters in a group id",
    resource: "group.id",
    detail:
      "Unlike a topic name, which is limited to 249 characters from a fixed set, a group id is an arbitrary non-empty string as far as the broker is concerned. Everything flagged on this page is about what the id collides with elsewhere: JMX, log parsing and the tooling around it. Nothing here is the broker refusing.",
    fix: "Nothing to do. This is why a group id validator is a different tool from a topic name validator rather than a section of it.",
  });

  const serious = findings.filter((f) => f.severity !== "info" && f.severity !== "low");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        ids.length === 1
          ? `${ids[0]} hashes to __consumer_offsets partition ${offsetsPartitionFor(ids[0], count)}`
          : `${ids.length} group ids across ${byPartition.size} of ${count} partitions`,
      detail:
        serious.length === 0
          ? "The partition is where the group's committed offsets and membership live, and its leader is the coordinator. That placement is fixed by the hash, so it cannot be changed without changing the group id, which loses the committed offsets."
          : "The placement below is exact: it is Java's String.hashCode masked with 0x7fffffff, modulo the partition count, which is what the broker computes.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Coordinator placement",
    formattedNote:
      "offsets.topic.num.partitions is fixed when __consumer_offsets is created and cannot be changed afterwards, so if your cluster is not on the default 50 the number above must be set to match or every partition here is wrong.",
    formattedApply: false,
  };
}
