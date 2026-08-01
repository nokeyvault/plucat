// One command builder for the four command line tools people actually use:
// kcat, kafka-topics.sh, kafka-consumer-groups.sh and kafka-configs.sh.
//
// ## Why one page and not four
//
// The roadmap carried four separate builders and they were folded into this one
// on 2026-07-27. The flags differ and the questions do not: which broker, which
// topic, how do I authenticate, and what does this actually do. Four pages would
// have been four copies of the security half, which is the half that goes wrong.
//
// ## The thing this page exists to say
//
// **kcat is not a Kafka tool, it is a librdkafka tool, and the property names
// are different.** This is the single most useful fact here and it is not
// written down anywhere obvious:
//
//   - There is no `sasl.jaas.config` in librdkafka. It is `-X sasl.username`
//     and `-X sasl.password`, as two separate properties.
//   - There is no truststore. It is `-X ssl.ca.location` pointing at a PEM
//     file, because librdkafka uses OpenSSL and not the JVM.
//   - `security.protocol` and `sasl.mechanism` happen to have the same names,
//     which is what makes the rest so confusing: half the config transfers and
//     half of it silently does not.
//
// Copying a working `client.properties` into `kcat -F` gives a client that
// ignores every JAAS line in it and then fails to authenticate.
//
// ## The second thing, which costs people an afternoon
//
// **The config flag is different on every Java tool.** `kafka-topics.sh`,
// `kafka-configs.sh`, `kafka-acls.sh` and `kafka-consumer-groups.sh` take
// `--command-config`. `kafka-console-consumer.sh` takes `--consumer.config` and
// `kafka-console-producer.sh` takes `--producer.config`. Passing the wrong one
// is accepted by some versions and ignored, and the tool then connects with no
// security at all and times out against a listener that will not talk to it.

import type { SpecSection } from "./spec-form";
import { readBool, readNumber, readText } from "./spec-form";
import { checkKafkaTopicName } from "./kafka-topic-name";

export type CliTool = "kcat" | "kafka-topics" | "kafka-consumer-groups" | "kafka-configs";

export type SecurityChoice = "none" | "sasl_ssl" | "ssl" | "sasl_plaintext";

export interface CliSpec {
  tool: CliTool;
  bootstrap: string;
  security: SecurityChoice;
  mechanism: string;
  username: string;
  configFile: string;
  caPath: string;

  /** kcat */
  kcatMode: "consume" | "produce" | "list" | "query";
  topic: string;
  partition: number;
  offset: string;
  count: number;
  kcatFormat: boolean;
  kcatJson: boolean;
  kcatExit: boolean;

  /** kafka-topics.sh */
  topicsAction: "create" | "describe" | "list" | "alter" | "delete";
  partitions: number;
  replicationFactor: number;
  topicConfigs: string;

  /** kafka-consumer-groups.sh */
  groupsAction: "describe" | "list" | "reset-offsets" | "delete";
  group: string;
  resetTo: "earliest" | "latest" | "shift-by" | "to-datetime";
  resetValue: string;
  execute: boolean;

  /** kafka-configs.sh */
  configsAction: "describe" | "add" | "delete";
  entityType: "topics" | "brokers" | "users" | "clients";
  entityName: string;
  entityConfigs: string;
}

// ---------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------

export const CLI_SECTIONS: SpecSection[] = [
  {
    legend: "Tool",
    hint: "One page for four tools, because the flags differ and the questions do not.",
    fields: [
      {
        name: "tool",
        label: "Which tool",
        type: "select",
        value: "kcat",
        options: [
          { value: "kcat", label: "kcat (formerly kafkacat)" },
          { value: "kafka-topics", label: "kafka-topics.sh" },
          { value: "kafka-consumer-groups", label: "kafka-consumer-groups.sh" },
          { value: "kafka-configs", label: "kafka-configs.sh" },
        ],
        wide: true,
      },
      {
        name: "bootstrap",
        label: "Brokers",
        type: "text",
        value: "broker-1:9093,broker-2:9093",
        wide: true,
        hint: "kcat takes -b and every Java tool takes --bootstrap-server. The old --zookeeper flag is gone from 3.0 and the tools do not accept it at all.",
      },
    ],
  },
  {
    legend: "kcat",
    hint: "kcat is a librdkafka client, so its property names are not Kafka's. That difference is most of what goes wrong with it.",
    fields: [
      {
        name: "kcatMode",
        label: "Mode",
        type: "select",
        value: "consume",
        options: [
          { value: "consume", label: "-C  consume" },
          { value: "produce", label: "-P  produce" },
          { value: "list", label: "-L  list metadata" },
          { value: "query", label: "-Q  query offset by timestamp" },
        ],
      },
      { name: "partition", label: "Partition, -1 for all", type: "number", value: -1, step: 1 },
      {
        name: "offset",
        label: "Start at",
        type: "select",
        value: "beginning",
        options: [
          { value: "beginning", label: "beginning" },
          { value: "end", label: "end" },
          { value: "stored", label: "stored (the committed offset)" },
          { value: "-100", label: "the last 100 messages" },
        ],
        hint: "kcat -o takes an absolute offset, a negative count back from the end, or beginning, end and stored.",
      },
      { name: "count", label: "Stop after this many messages, 0 for no limit", type: "number", value: 5, min: 0, step: 1 },
      { name: "kcatFormat", label: "Show key, partition, offset and timestamp", type: "checkbox", checked: true, hint: "Adds a -f format string. Without one kcat prints the value and nothing else, which is rarely what you want when debugging." },
      { name: "kcatJson", label: "Output JSON (-J)", type: "checkbox", checked: false },
      { name: "kcatExit", label: "Exit at the end of the partition (-e)", type: "checkbox", checked: true, hint: "Without it kcat waits for more messages forever, which in a script is a hang rather than an empty result." },
    ],
  },
  {
    legend: "kafka-topics.sh",
    fields: [
      {
        name: "topicsAction",
        label: "Action",
        type: "select",
        value: "create",
        options: ["create", "describe", "list", "alter", "delete"],
      },
      { name: "partitions", label: "Partitions", type: "number", value: 6, min: 1, step: 1 },
      { name: "replicationFactor", label: "Replication factor", type: "number", value: 3, min: 1, step: 1 },
      {
        name: "topicConfigs",
        label: "Topic configs, one key=value per line",
        type: "textarea",
        rows: 3,
        value: "min.insync.replicas=2\nretention.ms=604800000",
        placeholder: "cleanup.policy=compact",
      },
    ],
  },
  {
    legend: "kafka-consumer-groups.sh",
    fields: [
      {
        name: "groupsAction",
        label: "Action",
        type: "select",
        value: "describe",
        options: ["describe", "list", "reset-offsets", "delete"],
      },
      { name: "group", label: "Group id", type: "text", value: "orders-consumer" },
      {
        name: "resetTo",
        label: "Reset to",
        type: "select",
        value: "earliest",
        options: ["earliest", "latest", "shift-by", "to-datetime"],
      },
      {
        name: "resetValue",
        label: "Shift amount or timestamp",
        type: "text",
        value: "-1000",
        hint: "A signed number for shift-by, or an ISO-8601 timestamp such as 2026-07-29T00:00:00.000 for to-datetime. The timestamp takes no Z and no offset: it is read in the JVM's local time zone.",
      },
      { name: "execute", label: "Actually do it (--execute)", type: "checkbox", checked: false, hint: "Off means --dry-run. A reset with neither flag prints what it would do and changes nothing, which is a good default and does surprise people." },
    ],
  },
  {
    legend: "kafka-configs.sh",
    fields: [
      {
        name: "configsAction",
        label: "Action",
        type: "select",
        value: "describe",
        options: [
          { value: "describe", label: "describe" },
          { value: "add", label: "alter, adding config" },
          { value: "delete", label: "alter, deleting config" },
        ],
      },
      {
        name: "entityType",
        label: "Entity type",
        type: "select",
        value: "topics",
        options: ["topics", "brokers", "users", "clients"],
      },
      { name: "entityName", label: "Entity name", type: "text", value: "orders" },
      {
        name: "entityConfigs",
        label: "Configs, one key=value per line. Names only, when deleting",
        type: "textarea",
        rows: 3,
        value: "retention.ms=86400000",
      },
    ],
  },
  {
    legend: "Topic",
    fields: [
      { name: "topic", label: "Topic", type: "text", value: "orders", wide: true, hint: "Checked against Kafka's own naming rules, which are stricter than they look: 249 characters, and a dot collides with an underscore in metric names." },
    ],
  },
  {
    legend: "Security",
    hint: "No password field. The Java tools read a properties file, and kcat takes its credential from an environment variable rather than the command line, so it does not end up in your shell history.",
    fields: [
      {
        name: "security",
        label: "Protocol",
        type: "select",
        value: "sasl_ssl",
        options: [
          { value: "sasl_ssl", label: "SASL_SSL" },
          { value: "ssl", label: "SSL, mutual TLS" },
          { value: "sasl_plaintext", label: "SASL_PLAINTEXT" },
          { value: "none", label: "PLAINTEXT" },
        ],
      },
      {
        name: "mechanism",
        label: "SASL mechanism",
        type: "select",
        value: "SCRAM-SHA-512",
        options: ["SCRAM-SHA-512", "SCRAM-SHA-256", "PLAIN", "OAUTHBEARER", "GSSAPI"],
      },
      { name: "username", label: "Username", type: "text", value: "orders-app" },
      {
        name: "configFile",
        label: "Properties file for the Java tools",
        type: "text",
        value: "client.properties",
        wide: true,
        hint: "The flag is not the same on every tool. These four take --command-config; the console consumer and producer take --consumer.config and --producer.config.",
      },
      { name: "caPath", label: "CA certificate for kcat", type: "text", value: "/etc/ssl/certs/kafka-ca.pem", wide: true, hint: "librdkafka uses OpenSSL, so this is a PEM file and not a Java truststore. A .jks here fails with an error about the file format." },
    ],
  },
];

export const readCliSpec = (data: FormData): CliSpec => ({
  tool: readText(data, "tool", "kcat") as CliTool,
  bootstrap: readText(data, "bootstrap", "broker-1:9093"),
  security: readText(data, "security", "sasl_ssl") as SecurityChoice,
  mechanism: readText(data, "mechanism", "SCRAM-SHA-512"),
  username: readText(data, "username", "orders-app"),
  configFile: readText(data, "configFile", "client.properties"),
  caPath: readText(data, "caPath", ""),

  kcatMode: readText(data, "kcatMode", "consume") as CliSpec["kcatMode"],
  topic: readText(data, "topic", "orders"),
  partition: readNumber(data, "partition", -1),
  offset: readText(data, "offset", "beginning"),
  count: readNumber(data, "count", 5),
  kcatFormat: readBool(data, "kcatFormat"),
  kcatJson: readBool(data, "kcatJson"),
  kcatExit: readBool(data, "kcatExit"),

  topicsAction: readText(data, "topicsAction", "create") as CliSpec["topicsAction"],
  partitions: readNumber(data, "partitions", 6),
  replicationFactor: readNumber(data, "replicationFactor", 3),
  topicConfigs: readText(data, "topicConfigs", ""),

  groupsAction: readText(data, "groupsAction", "describe") as CliSpec["groupsAction"],
  group: readText(data, "group", "orders-consumer"),
  resetTo: readText(data, "resetTo", "earliest") as CliSpec["resetTo"],
  resetValue: readText(data, "resetValue", "-1000"),
  execute: readBool(data, "execute"),

  configsAction: readText(data, "configsAction", "describe") as CliSpec["configsAction"],
  entityType: readText(data, "entityType", "topics") as CliSpec["entityType"],
  entityName: readText(data, "entityName", "orders"),
  entityConfigs: readText(data, "entityConfigs", ""),
});

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

/**
 * Quote a value for a POSIX shell.
 *
 * Single quotes, with the standard `'\''` dance for an embedded one, and left
 * bare only for a value made entirely of characters no shell reads. This is not
 * defensive tidying: a topic name is free text on this form, and a command that
 * is copied and pasted has to be the command that was meant. A bare `;` or `$(`
 * in an emitted line is somebody else's shell running something they did not
 * intend.
 */
export const shQuote = (value: string): string => {
  // A command is one line, so a line break inside a value is collapsed before
  // anything else. Quoting alone makes it safe, since a newline inside single
  // quotes is literal, and it does not make it right: the result is a command
  // that wraps in the middle of an argument and an argument holding a newline
  // that no Kafka name may contain. The form's own fields cannot produce one,
  // and `generateCliCommand` is an exported pure function whose fields are
  // typed `string`, which is exactly the gap a generator fuzz found on this
  // site before.
  const flat = value.replace(/[\r\n]+/g, " ");
  if (flat === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,.\/-]+$/.test(flat)) return flat;
  return `'${flat.replace(/'/g, "'\\''")}'`;
};

/** `key=value` lines into pairs, dropping the malformed ones. */
const readPairLines = (src: string): Array<[string, string]> =>
  src
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const eq = line.indexOf("=");
      if (eq === -1) return null;
      const key = line.slice(0, eq).trim();
      return key === "" ? null : ([key, line.slice(eq + 1).trim()] as [string, string]);
    })
    .filter((pair): pair is [string, string] => pair !== null);

const usesSasl = (spec: CliSpec): boolean => spec.security === "sasl_ssl" || spec.security === "sasl_plaintext";
const usesTls = (spec: CliSpec): boolean => spec.security === "sasl_ssl" || spec.security === "ssl";

const PROTOCOL: Record<SecurityChoice, string> = {
  none: "PLAINTEXT",
  ssl: "SSL",
  sasl_ssl: "SASL_SSL",
  sasl_plaintext: "SASL_PLAINTEXT",
};

/**
 * The `-X` properties kcat needs, which are librdkafka's names and not Kafka's.
 *
 * Exported because it is the fact the page exists for, and because a harness
 * asserting "no sasl.jaas.config ever appears in a kcat command" is worth more
 * than one asserting the flags are spelled right.
 */
export const kcatProperties = (spec: CliSpec): Array<[string, string]> => {
  const out: Array<[string, string]> = [];
  if (spec.security === "none") return out;

  out.push(["security.protocol", PROTOCOL[spec.security]]);

  if (usesSasl(spec)) {
    out.push(["sasl.mechanism", spec.mechanism]);
    if (spec.mechanism === "GSSAPI") {
      out.push(["sasl.kerberos.service.name", "kafka"]);
      out.push(["sasl.kerberos.keytab", "/etc/security/keytabs/app.keytab"]);
      out.push(["sasl.kerberos.principal", spec.username]);
    } else if (spec.mechanism === "OAUTHBEARER") {
      out.push(["sasl.oauthbearer.method", "oidc"]);
      out.push(["sasl.oauthbearer.client.id", spec.username]);
      out.push(["sasl.oauthbearer.client.secret", "$KAFKA_CLIENT_SECRET"]);
      out.push(["sasl.oauthbearer.token.endpoint.url", "$KAFKA_TOKEN_ENDPOINT"]);
    } else {
      // Two separate properties. There is no JAAS anything in librdkafka, and
      // this is the line people spend an afternoon on.
      out.push(["sasl.username", spec.username]);
      out.push(["sasl.password", "$KAFKA_PASSWORD"]);
    }
  }

  if (usesTls(spec) && spec.caPath.trim() !== "") {
    out.push(["ssl.ca.location", spec.caPath.trim()]);
  }

  return out;
};

const kcatCommand = (spec: CliSpec): string[] => {
  const args: string[] = ["kcat"];
  const mode = { consume: "-C", produce: "-P", list: "-L", query: "-Q" }[spec.kcatMode];
  args.push(mode);
  args.push("-b", shQuote(spec.bootstrap));

  if (spec.kcatMode !== "list") args.push("-t", shQuote(spec.topic));
  if (spec.partition >= 0) args.push("-p", String(Math.floor(spec.partition)));

  if (spec.kcatMode === "consume") {
    args.push("-o", shQuote(spec.offset));
    if (spec.count > 0) args.push("-c", String(Math.floor(spec.count)));
    if (spec.kcatExit) args.push("-e");
    if (spec.kcatJson) {
      args.push("-J");
    } else if (spec.kcatFormat) {
      // %s is the value, and the rest is everything you need to find the
      // message again. Single-quoted because it contains % and a newline escape.
      args.push("-f", "'%t [%p] @%o %T key=%k: %s\\n'");
    }
  }

  for (const [key, value] of kcatProperties(spec)) {
    args.push("-X", `${key}=${value.startsWith("$") ? `"${value}"` : shQuote(value)}`);
  }

  return args;
};

const javaCommand = (spec: CliSpec): string[] => {
  const args: string[] = [];

  if (spec.tool === "kafka-topics") {
    args.push("kafka-topics.sh", "--bootstrap-server", shQuote(spec.bootstrap));
    switch (spec.topicsAction) {
      case "create":
        args.push("--create", "--topic", shQuote(spec.topic));
        args.push("--partitions", String(Math.max(1, Math.floor(spec.partitions))));
        args.push("--replication-factor", String(Math.max(1, Math.floor(spec.replicationFactor))));
        for (const [key, value] of readPairLines(spec.topicConfigs)) {
          args.push("--config", shQuote(`${key}=${value}`));
        }
        break;
      case "describe":
        args.push("--describe", "--topic", shQuote(spec.topic));
        break;
      case "list":
        args.push("--list");
        break;
      case "alter":
        args.push("--alter", "--topic", shQuote(spec.topic));
        args.push("--partitions", String(Math.max(1, Math.floor(spec.partitions))));
        break;
      case "delete":
        args.push("--delete", "--topic", shQuote(spec.topic));
        break;
    }
  } else if (spec.tool === "kafka-consumer-groups") {
    args.push("kafka-consumer-groups.sh", "--bootstrap-server", shQuote(spec.bootstrap));
    switch (spec.groupsAction) {
      case "describe":
        args.push("--describe", "--group", shQuote(spec.group));
        break;
      case "list":
        args.push("--list");
        break;
      case "reset-offsets":
        args.push("--reset-offsets", "--group", shQuote(spec.group), "--topic", shQuote(spec.topic));
        if (spec.resetTo === "shift-by") args.push("--shift-by", shQuote(spec.resetValue));
        else if (spec.resetTo === "to-datetime") args.push("--to-datetime", shQuote(spec.resetValue));
        else args.push(`--to-${spec.resetTo}`);
        // One of these is required. Without either, the tool prints usage and
        // does nothing, which reads as a broken command rather than a safeguard.
        args.push(spec.execute ? "--execute" : "--dry-run");
        break;
      case "delete":
        args.push("--delete", "--group", shQuote(spec.group));
        break;
    }
  } else {
    args.push("kafka-configs.sh", "--bootstrap-server", shQuote(spec.bootstrap));
    args.push("--entity-type", spec.entityType);
    if (spec.entityName.trim() !== "") args.push("--entity-name", shQuote(spec.entityName));
    if (spec.configsAction === "describe") {
      args.push("--describe");
    } else if (spec.configsAction === "add") {
      args.push("--alter");
      const pairs = readPairLines(spec.entityConfigs);
      if (pairs.length > 0) {
        args.push("--add-config", shQuote(pairs.map(([key, value]) => `${key}=${value}`).join(",")));
      }
    } else {
      args.push("--alter");
      const names = spec.entityConfigs
        .split(/[\n,]/)
        .map((line) => line.split("=")[0].trim())
        .filter((name) => name !== "");
      if (names.length > 0) args.push("--delete-config", shQuote(names.join(",")));
    }
  }

  if (spec.security !== "none") {
    args.push("--command-config", shQuote(spec.configFile));
  }

  return args;
};

/** Wrap a long command onto continuation lines the way a person would. */
const wrap = (args: string[]): string => {
  const lines: string[] = [];
  let current = args[0] ?? "";
  for (let i = 1; i < args.length; i++) {
    const piece = args[i].startsWith("-") ? args[i] : `${args[i]}`;
    const joined = `${current} ${piece}`;
    if (joined.length > 78 && args[i].startsWith("-")) {
      lines.push(`${current} \\`);
      current = `  ${piece}`;
    } else {
      current = joined;
    }
  }
  lines.push(current);
  return lines.join("\n");
};

export function generateCliCommand(spec: CliSpec): string {
  const out: string[] = [];

  if (spec.tool === "kcat") {
    if (usesSasl(spec) && spec.mechanism !== "GSSAPI" && spec.mechanism !== "OAUTHBEARER") {
      out.push("# The password comes from the environment, not the command line, so it");
      out.push("# does not end up in your shell history or in ps output.");
      out.push("read -rs KAFKA_PASSWORD && export KAFKA_PASSWORD");
      out.push("");
    }
    out.push(wrap(kcatCommand(spec)));
    if (spec.kcatMode === "produce") {
      out.push("");
      out.push("# kcat -P reads from standard input, one message per line.");
      out.push("# Add -K: to split each line into a key and a value on the first colon.");
    }
  } else {
    out.push(wrap(javaCommand(spec)));
    if (spec.security !== "none") {
      out.push("");
      out.push(`# ${spec.configFile} holds connection and security only:`);
      out.push("#");
      out.push(`#   bootstrap.servers=${spec.bootstrap}`);
      out.push(`#   security.protocol=${PROTOCOL[spec.security]}`);
      if (usesSasl(spec)) {
        out.push(`#   sasl.mechanism=${spec.mechanism}`);
        out.push("#   sasl.jaas.config=<login module>;");
      }
      out.push("#");
      out.push("# The client.properties generator on this site emits it without a password.");
    }
  }

  return out.join("\n");
}

export function cliNotes(spec: CliSpec): string[] {
  const notes: string[] = [];

  if (spec.tool === "kcat") {
    notes.push(
      "kcat is a librdkafka client, so its property names are librdkafka's and not Kafka's. There is no sasl.jaas.config: the credential is sasl.username and sasl.password as two separate -X properties. There is no truststore either, because librdkafka uses OpenSSL, so ssl.ca.location takes a PEM file and a .jks fails with a file format error. security.protocol and sasl.mechanism do have the same names, which is exactly why this is confusing: half a working client.properties transfers and half of it is silently ignored.",
    );
    if (spec.kcatMode === "consume" && !spec.kcatExit) {
      notes.push(
        "Without -e, kcat waits for more messages after it reaches the end of the partition. In a terminal that is what you want and in a script it is a hang, so anything non-interactive should have it.",
      );
    }
    if (spec.kcatMode === "consume" && spec.offset === "stored") {
      notes.push(
        "-o stored needs a group id to have something stored, so add -G <group> <topic> instead of -t <topic>. In -G mode kcat joins the group properly and commits offsets, which also means it takes part in rebalances and can take partitions away from a running consumer.",
      );
    }
    if (spec.kcatMode === "consume" && spec.count === 0) {
      notes.push(
        "With no -c limit this consumes the whole topic from the chosen offset. On a topic with real retention that is a large amount of output and a large amount of broker egress, which counts against a quota if one is set.",
      );
    }
    notes.push(
      "kcat's default partitioner is not the Java client's. librdkafka uses consistent-random CRC32 by default and Java uses murmur2, so the same key lands on a different partition depending on which produced it. Set -X partitioner=murmur2_random to match Java. The key to partition mapper on this site shows what each one gives for a key.",
    );
  }

  if (spec.tool === "kafka-topics") {
    if (spec.topicsAction === "alter") {
      notes.push(
        "--alter --partitions can only increase the count, and increasing it changes which partition a key hashes to. Every key produced after the change lands somewhere new, so ordering per key is broken across the boundary and a compacted topic ends up with two live versions of the same key on different partitions. There is no way to reduce the count, and no way to undo this.",
      );
    }
    if (spec.topicsAction === "create") {
      notes.push(
        "--config values here are topic configs and are checked by the broker, which rejects a key it does not know rather than ignoring it. That is the opposite of a client config, where an unknown key is a warning, and it is why a typo in a topic config fails loudly and a typo in a producer config does not.",
      );
      notes.push(
        "Add --if-not-exists to make this safe to run twice. Without it a second run fails with TopicExistsException, which in a provisioning script is a failure rather than a no-op.",
      );
    }
    if (spec.topicsAction === "delete") {
      notes.push(
        "Deletion needs delete.topic.enable on the broker, which has defaulted to true since 1.0. It is also asynchronous: the command returns immediately and the topic is marked for deletion, so it can still appear in --list for a while. Recreating it before the deletion completes gives a topic in a state nothing handles well.",
      );
    }
  }

  if (spec.tool === "kafka-consumer-groups") {
    if (spec.groupsAction === "reset-offsets") {
      notes.push(
        "A reset only works when the group has no active members. With a consumer still running the command fails, and the message is about the group being active rather than about anything you typed. Scale the consumers to zero first, and remember that the reset takes effect when they come back.",
      );
      notes.push(
        `Either --dry-run or --execute is required, and this command uses ${spec.execute ? "--execute, so it changes the committed offsets" : "--dry-run, so it prints what it would do and changes nothing"}. With neither, the tool prints its usage and exits, which reads as a broken command rather than as a safeguard.`,
      );
      if (spec.resetTo === "to-datetime") {
        notes.push(
          "--to-datetime takes an ISO-8601 string with no zone: 2026-07-29T00:00:00.000, and it is read in the JVM's local time zone rather than UTC. Passing a Z is rejected. This is the single most common way a reset lands somewhere unintended, and it is silent because a plausible offset is found either way.",
        );
      }
    }
    if (spec.groupsAction === "describe") {
      notes.push(
        "LAG is the difference between the log end offset and the committed offset, so a group that is not running still shows lag and it grows on its own. A dash under CONSUMER-ID means the partition has no member assigned, which is what an idle group looks like and also what an unbalanced one looks like.",
      );
    }
    if (spec.groupsAction === "delete") {
      notes.push(
        "Deleting a group deletes its committed offsets. A consumer that starts afterwards falls back to auto.offset.reset, which defaults to latest, so it silently skips everything produced in the meantime. That is usually not what was wanted when the group was deleted to clean something up.",
      );
    }
  }

  if (spec.tool === "kafka-configs") {
    if (spec.configsAction === "add") {
      notes.push(
        "--add-config replaces the whole value of any list-valued setting rather than appending to it, so adding one entry to something like leader.replication.throttled.replicas drops whatever was there. Describe it first and pass the full list.",
      );
    }
    if (spec.entityType === "brokers") {
      notes.push(
        "A broker config set this way is a dynamic config stored in the cluster, and it overrides server.properties on that broker until it is deleted. Nothing in the file says so, which means the file and the running config can disagree indefinitely. Use --entity-default instead of --entity-name to set it for every broker.",
      );
    }
    if (spec.entityType === "users") {
      notes.push(
        "The users entity type carries both SCRAM credentials and quotas, which is unexpected the first time. A --describe here prints quota settings and the fact that a SCRAM credential exists, never the credential itself.",
      );
    }
    notes.push(
      "kafka-configs.sh --describe on a topic prints only the configs that have been set explicitly, not the effective values. A setting that is absent is the broker default, which is a different number on a different release. The default config reference and the config explorer on this site give the value for a chosen version.",
    );
  }

  if (spec.security !== "none") {
    notes.push(
      "The config flag differs per tool and it is not consistent. kafka-topics.sh, kafka-configs.sh, kafka-acls.sh and kafka-consumer-groups.sh take --command-config. kafka-console-consumer.sh takes --consumer.config and kafka-console-producer.sh takes --producer.config. Passing the wrong one is silently ignored by some versions, and the tool then connects with no security at all and times out.",
    );
  } else {
    notes.push(
      "PLAINTEXT means anything that can reach the broker port can read and write every topic, and no principal is recorded. Fine against a local container, never against anything shared.",
    );
  }

  return notes;
}

// ---------------------------------------------------------------------------
// The self check
// ---------------------------------------------------------------------------

export interface CliCheck {
  ok: boolean;
  findings: number;
  problems: string[];
}

/**
 * The command is checked for the ways it can be silently useless.
 *
 * The topic name goes through `kafka-topic-name.ts`, which is the validator
 * already on this site, so a name the broker will refuse is reported on this
 * page rather than by the broker. The rest are structural: a command missing an
 * argument it needs, or one that cannot do anything.
 */
export function checkCliCommand(spec: CliSpec, output: string): CliCheck {
  const problems: string[] = [];

  if (spec.bootstrap.trim() === "") problems.push("No brokers given, so this command has nothing to connect to.");

  const needsTopic =
    (spec.tool === "kcat" && spec.kcatMode !== "list") ||
    (spec.tool === "kafka-topics" && spec.topicsAction !== "list") ||
    (spec.tool === "kafka-consumer-groups" && spec.groupsAction === "reset-offsets");

  if (needsTopic) {
    if (spec.topic.trim() === "") {
      problems.push("This action needs a topic and none was given.");
    } else {
      // `checkKafkaTopicName` returns violations rather than a boolean, so an
      // empty list is the pass. Reading a `valid` field that does not exist
      // would be `undefined`, which is falsy, and every name would report as
      // broken: the kind of thing only the consumer's own shape tells you.
      const name = checkKafkaTopicName(spec.topic.trim());
      if (name.violations.length > 0) {
        problems.push(`The broker will refuse this topic name: ${name.violations[0].message}`);
      }
    }
  }

  if (spec.tool === "kafka-consumer-groups" && spec.groupsAction !== "list" && spec.group.trim() === "") {
    problems.push("This action needs a group id and none was given.");
  }

  if (spec.tool === "kafka-configs" && spec.configsAction !== "describe" && spec.entityConfigs.trim() === "") {
    problems.push("An alter with no configs changes nothing and the tool exits with an error.");
  }

  if (spec.tool === "kafka-topics" && spec.topicsAction === "create" && spec.replicationFactor < 1) {
    problems.push("A replication factor below 1 is rejected at creation.");
  }

  // The invariant that matters most on this page: a kcat command must never
  // carry a Java property name, because librdkafka ignores it and the failure
  // looks like a credential problem.
  if (spec.tool === "kcat" && /sasl\.jaas\.config|ssl\.truststore|ssl\.keystore/.test(output)) {
    problems.push("A Java property name reached a kcat command. librdkafka ignores it, and the failure looks like a bad credential.");
  }

  // And no command may ever carry a literal password.
  if (/password=(?!\$)[^\s'"]+/.test(output.replace(/password=<password>/g, ""))) {
    problems.push("A literal password reached the command line, where it lands in shell history and in ps output.");
  }

  return { ok: problems.length === 0, findings: problems.length, problems };
}
