// Harness for the Connect connector generators, the SMT builder and MirrorMaker 2.
//
// The assertions worth having are the ones about behaviour a config file does not
// show: that `tasks.max` is a ceiling rather than a count, that a source has no
// dead letter queue, that the SMT chain order is the transforms list, and that
// MirrorMaker renames every topic by default. Each of those is a thing people are
// surprised by in production.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-connect-generate.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kconn.mjs" && node "$TEMP/kconn.mjs"

import {
  connectorJson,
  generateSourceConnector,
  generateSinkConnector,
  generateSmtConfig,
  generateMm2Config,
  sourceNotes,
  sinkNotes,
  smtNotes,
  mm2Notes,
  readSourceSpec,
  readSinkSpec,
  readSmtSpec,
  readMm2Spec,
  effectiveSourceTasks,
  effectiveSinkTasks,
  buildSmtChain,
  mirroredTopicName,
  checkConnectorJson,
  analyzeSmtChain,
  SOURCE_SECTIONS,
  SINK_SECTIONS,
  SMT_SECTIONS,
  MM2_SECTIONS,
  type SourceSpec,
  type SinkSpec,
  type SmtSpec,
  type Mm2Spec,
} from "./kafka-connect-generate";
import { parseProperties, valueOf } from "./kafka-properties";
import type { SpecSection } from "./spec-form";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};
const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

const ids = (r: { findings: Array<{ id: string }> }) => r.findings.map((f) => f.id);
const has = (r: { findings: Array<{ id: string }> }, id: string) => r.findings.some((f) => f.id === id);
const sev = (r: { findings: Array<{ id: string; severity: string }> }, id: string) =>
  r.findings.find((f) => f.id === id)?.severity;

/** The JSON half of the output, before the shell comments. */
const jsonOf = (output: string) => {
  const at = output.indexOf("\n#");
  return JSON.parse((at === -1 ? output : output.slice(0, at)).trim()) as {
    name: string;
    config: Record<string, string>;
  };
};

const specFromSchema = (sections: SpecSection[]): FormData => {
  const data = new FormData();
  for (const section of sections) {
    for (const f of section.fields) {
      if (f.type === "checkbox") {
        if (f.checked) data.set(f.name, "on");
      } else if (f.value !== undefined) {
        data.set(f.name, String(f.value));
      }
    }
  }
  return data;
};

// --- the JSON shape the REST API takes -----------------------------------

const simple = connectorJson("x", [["a", "1"], ["b", "2"]]);
const parsedSimple = JSON.parse(simple) as { name: string; config: Record<string, unknown> };
eq("the name is at the top level", parsedSimple.name, "x");
// Every value is a string, because the REST API declares config as a string map
// and a JSON number is rejected by some versions and coerced by others.
check("every config value is a string", Object.values(parsedSimple.config).every((v) => typeof v === "string"), parsedSimple.config);
const withEmpty = JSON.parse(connectorJson("x", [["a", "1"], ["c", ""]])) as {
  config: Record<string, unknown>;
};
check("an empty value is omitted rather than emitted as empty", !("c" in withEmpty.config), withEmpty.config);
// A number reaching the emitter must become a string, because the REST API
// declares config as a string map. Every current call site passes strings, so
// this is the only way to exercise the coercion.
const coerced = JSON.parse(connectorJson("x", [["tasks.max", 3 as unknown as string]])) as {
  config: Record<string, unknown>;
};
eq("a number is coerced to a string", coerced.config["tasks.max"], "3");

// --- source: tasks.max is a ceiling --------------------------------------

const baseSource: SourceSpec = {
  name: "orders-source",
  connectorClass: "io.confluent.connect.jdbc.JdbcSourceConnector",
  topicPrefix: "db-",
  tasksMax: 8,
  tableCount: 3,
  mode: "timestamp+incrementing",
  incrementingColumn: "id",
  timestampColumn: "updated_at",
  pollIntervalMs: 5000,
  secretPath: "/mnt/secrets/db.properties",
  transforms: false,
};

// A JDBC source creates one task per table, so tasks.max above the table count
// changes nothing. This is the single most reported non-bug in Connect.
eq("a JDBC source gets one task per table", effectiveSourceTasks(baseSource), 3);
eq("and tasks.max below the table count caps it", effectiveSourceTasks({ ...baseSource, tasksMax: 2 }), 2);
eq("Debezium is always single-task whatever tasks.max says", effectiveSourceTasks({ ...baseSource, connectorClass: "io.debezium.connector.postgresql.PostgresConnector", tasksMax: 10 }), 1);
check("the note explains the ceiling", sourceNotes(baseSource).some((n) => n.includes("is a ceiling")));
check("and names the actual task count", sourceNotes(baseSource).some((n) => n.includes("3 task")));

const sourceJson = jsonOf(generateSourceConnector(baseSource));
eq("the connector class is emitted", sourceJson.config["connector.class"], baseSource.connectorClass);
eq("tasks.max is emitted as a string", sourceJson.config["tasks.max"], "8");
eq("the mode is emitted", sourceJson.config.mode, "timestamp+incrementing");
check("both columns are emitted for the combined mode", "incrementing.column.name" in sourceJson.config && "timestamp.column.name" in sourceJson.config);
check("only the incrementing column for incrementing mode", !("timestamp.column.name" in jsonOf(generateSourceConnector({ ...baseSource, mode: "incrementing" })).config));
check("only the timestamp column for timestamp mode", !("incrementing.column.name" in jsonOf(generateSourceConnector({ ...baseSource, mode: "timestamp" })).config));

// No literal credential, ever.
check("the password is a provider reference", (sourceJson.config["connection.password"] ?? "").startsWith("${file:"));
check("and so is the username", (sourceJson.config["connection.user"] ?? "").startsWith("${file:"));
const sourceCheck = checkConnectorJson(generateSourceConnector(baseSource));
check("the structural self check passes", sourceCheck.ok, sourceCheck);
eq("with no findings", sourceCheck.findings, 0);

// Every polling mode's blind spot is named, because that is why CDC exists.
check("incrementing mode is told it misses updates and deletes", sourceNotes({ ...baseSource, mode: "incrementing" }).some((n) => n.includes("invisible")));
check("timestamp mode is told it can miss a tied timestamp", sourceNotes({ ...baseSource, mode: "timestamp" }).some((n) => n.includes("same millisecond")));
check("bulk mode is called a load generator", sourceNotes({ ...baseSource, mode: "bulk" }).some((n) => n.includes("load generator")));
check("and every JDBC mode is told it cannot see a delete", sourceNotes(baseSource).some((n) => n.includes("cannot see a delete")));
check("Debezium gets the replication slot warning", sourceNotes({ ...baseSource, connectorClass: "io.debezium.connector.postgresql.PostgresConnector" }).some((n) => n.includes("disk to fill")));
check("and a JDBC source does not", !sourceNotes(baseSource).some((n) => n.includes("disk to fill")));

// A source has no dead letter queue, which is the asymmetry with a sink.
check("a source is told it has no dead letter queue", sourceNotes(baseSource).some((n) => n.includes("no dead letter queue")));
check("and no DLQ settings are emitted", !Object.keys(sourceJson.config).some((k) => k.includes("deadletterqueue")));

// A transform chain is only added when asked for.
check("no transforms by default", !("transforms" in sourceJson.config));
check("and one when asked for", "transforms" in jsonOf(generateSourceConnector({ ...baseSource, transforms: true })).config);

// --- sink: parallelism is capped by partitions ---------------------------

const baseSink: SinkSpec = {
  name: "orders-sink",
  connectorClass: "io.confluent.connect.jdbc.JdbcSinkConnector",
  topics: "db-orders,db-customers",
  tasksMax: 12,
  partitionCount: 6,
  errorTolerance: "all",
  dlqTopic: "orders-sink-dlq",
  dlqReplication: 3,
  batchSize: 500,
  secretPath: "/mnt/secrets/sink.properties",
};

eq("a sink task count is capped by the partition count", effectiveSinkTasks(baseSink), 6);
eq("and by tasks.max when that is lower", effectiveSinkTasks({ ...baseSink, tasksMax: 2 }), 2);
check("the note explains a sink task is a consumer", sinkNotes(baseSink).some((n) => n.includes("consumer in a group")));

const sinkJson = jsonOf(generateSinkConnector(baseSink));
eq("the topics list is emitted", sinkJson.config.topics, baseSink.topics);
eq("errors.tolerance is emitted", sinkJson.config["errors.tolerance"], "all");
eq("and the DLQ topic", sinkJson.config["errors.deadletterqueue.topic.name"], "orders-sink-dlq");
// A DLQ record with no context headers is a record with no diagnosis, which makes
// the queue useless. This is emitted for that reason.
eq("context headers are enabled, or the DLQ has no diagnosis", sinkJson.config["errors.deadletterqueue.context.headers.enable"], "true");
check("and the note explains why", sinkNotes(baseSink).some((n) => n.includes("no indication of why it failed")));
// The failed record's contents must not go into the worker log by default.
eq("errors.log.include.messages is off", sinkJson.config["errors.log.include.messages"], "false");
check("and the note says why", sinkNotes(baseSink).some((n) => n.includes("different access controls")));

const noneJson = jsonOf(generateSinkConnector({ ...baseSink, errorTolerance: "none" }));
eq("tolerance none is emitted", noneJson.config["errors.tolerance"], "none");
check("and no DLQ settings come with it", !Object.keys(noneJson.config).some((k) => k.includes("deadletterqueue")));
// The dangerous combination has to be named whichever tolerance is chosen.
check("the silent-discard combination is always warned about", sinkNotes(baseSink).some((n) => n.includes("discarded silently")));
check("and also with tolerance none", sinkNotes({ ...baseSink, errorTolerance: "none" }).some((n) => n.includes("discarded silently")));

// auto.create and auto.evolve let a producer change a production schema.
eq("auto.create is off", sinkJson.config["auto.create"], "false");
eq("auto.evolve is off", sinkJson.config["auto.evolve"], "false");
check("and the note explains the DDL risk", sinkNotes(baseSink).some((n) => n.includes("silent DDL change")));

check("the sink self check passes", checkConnectorJson(generateSinkConnector(baseSink)).ok);
check("a literal password would fail the self check", !checkConnectorJson('{"name":"x","config":{"connection.password":"hunter2"}}').ok);
check("and a non-string value too", !checkConnectorJson('{"name":"x","config":{"tasks.max":3}}').ok);
check("unparseable output fails it", !checkConnectorJson("not json").ok);

// --- SMT: the order is the transforms list ------------------------------

const baseSmt: SmtSpec = {
  chain: "MaskField\nCast\nInsertField\nRegexRouter",
  applyTo: "value",
  routeTo: "warehouse-$1",
  maskFields: "ssn,card_number",
  castSpec: "amount:float64",
  timestampField: "ingested_at",
};

const chain = buildSmtChain(baseSmt);
eq("four transforms are built", chain.length, 4);
eq("in the order given", chain.map((s) => s.kind), ["MaskField", "Cast", "InsertField", "RegexRouter"]);
check("each alias is unique", new Set(chain.map((s) => s.alias)).size === chain.length, chain.map((s) => s.alias));
// RegexRouter and Filter act on the record, so they have no $Key or $Value form.
// Emitting one names a class that does not exist and the connector fails to start.
const router = chain.find((s) => s.kind === "RegexRouter");
check("RegexRouter has no $Value suffix", !(router?.config[0][1] ?? "").includes("$Value"), router?.config[0][1]);
const masker = chain.find((s) => s.kind === "MaskField");
check("MaskField does have one", (masker?.config[0][1] ?? "").endsWith("$Value"), masker?.config[0][1]);
check("and $Key when asked for", (buildSmtChain({ ...baseSmt, applyTo: "key" }).find((s) => s.kind === "MaskField")?.config[0][1] ?? "").endsWith("$Key"));
check("Filter has no suffix either", !(buildSmtChain({ ...baseSmt, chain: "Filter" })[0].config[0][1]).includes("$Value"));

const smtOut = generateSmtConfig(baseSmt);
const smtProps = parseProperties(smtOut);
check("the transforms list is emitted", valueOf(smtProps, "transforms") !== undefined);
eq(
  "and it holds every alias in order",
  valueOf(smtProps, "transforms"),
  chain.map((s) => s.alias).join(","),
);
check("the output states that the list is the order", smtOut.includes("ORDER IS THE transforms LIST"));
check("every transform's type is emitted", chain.every((s) => valueOf(smtProps, `transforms.${s.alias}.type`) !== undefined));
check("MaskField gets its fields", valueOf(smtProps, `transforms.${masker?.alias}.fields`) === "ssn,card_number");
// Filter without a predicate drops everything, so the predicate block must come
// with it.
const filterOut = generateSmtConfig({ ...baseSmt, chain: "Filter" });
check("a Filter chain emits a predicates block", filterOut.includes("predicates="), filterOut);
check("and names RecordIsTombstone", filterOut.includes("RecordIsTombstone"));
check("a chain without Filter does not", !smtOut.includes("predicates="));
eq("an empty chain says so", generateSmtConfig({ ...baseSmt, chain: "" }), "# No transforms listed. Add one per line.");

const smtResult = analyzeSmtChain(baseSmt);
check("the order is always reported", has(smtResult, "KCONNECT_SMT_ORDER_INFO"), ids(smtResult));
check("Cast before MaskField is flagged as a security ordering issue", has(analyzeSmtChain({ ...baseSmt, chain: "Cast\nMaskField" }), "KCONNECT_SMT_ORDER"));
check("and MaskField first is not", !has(analyzeSmtChain({ ...baseSmt, chain: "MaskField\nCast" }), "KCONNECT_SMT_ORDER"));
check("a narrowing cast warning comes with any Cast", has(smtResult, "KCONNECT_SMT_NARROWING_CAST"));
check("Filter with no predicate is critical", sev(analyzeSmtChain({ ...baseSmt, chain: "Filter" }), "KCONNECT_SMT_FILTER_PREDICATE") === "critical");
check("and the verdict is not ok", !analyzeSmtChain({ ...baseSmt, chain: "Filter" }).verdict.ok);
check("ReplaceField's allow-only include list is warned about", has(analyzeSmtChain({ ...baseSmt, chain: "ReplaceField" }), "KCONNECT_SMT_REPLACE_ALLOWLIST"));
check("an unknown transform is reported, not guessed at", has(analyzeSmtChain({ ...baseSmt, chain: "NotATransform" }), "KCONNECT_SMT_UNKNOWN"));
eq("an empty chain has its own verdict", analyzeSmtChain({ ...baseSmt, chain: "" }).verdict.title, "No transforms");
check("the notes name the chain order", smtNotes(baseSmt).some((n) => n.includes("order of the transforms list")));
check("and which of $Key or $Value is in use", smtNotes(baseSmt).some((n) => n.includes("$Value")));

// --- MirrorMaker 2: the default renames every topic ---------------------

const baseMm2: Mm2Spec = {
  sourceAlias: "us-east",
  targetAlias: "eu-west",
  sourceBootstrap: "us-east-broker:9093",
  targetBootstrap: "eu-west-broker:9093",
  topicsPattern: "orders.*",
  replicationPolicy: "default",
  bidirectional: false,
  syncGroupOffsets: true,
  emitCheckpoints: true,
  replicationFactor: 3,
  tasksMax: 4,
};

// The single most common MirrorMaker surprise.
eq("the default policy prefixes the topic with the source alias", mirroredTopicName(baseMm2, "orders"), "us-east.orders");
eq("and identity keeps the name", mirroredTopicName({ ...baseMm2, replicationPolicy: "identity" }, "orders"), "orders");
check("the note names the renamed topic explicitly", mm2Notes(baseMm2).some((n) => n.includes("us-east.orders")));

const mm2 = parseProperties(generateMm2Config(baseMm2));
eq("both clusters are declared", valueOf(mm2, "clusters"), "us-east,eu-west");
eq("the source bootstrap is aliased", valueOf(mm2, "us-east.bootstrap.servers"), "us-east-broker:9093");
eq("one direction is enabled", valueOf(mm2, "us-east->eu-west.enabled"), "true");
check("and the reverse is not", valueOf(mm2, "eu-west->us-east.enabled") === undefined);
eq("both directions when asked for", valueOf(parseProperties(generateMm2Config({ ...baseMm2, bidirectional: true })), "eu-west->us-east.enabled"), "true");
eq("the topics pattern is per flow", valueOf(mm2, "us-east->eu-west.topics"), "orders.*");
check("identity policy emits the class", (valueOf(parseProperties(generateMm2Config({ ...baseMm2, replicationPolicy: "identity" })), "replication.policy.class") ?? "").includes("IdentityReplicationPolicy"));
check("and the default policy emits no class, since it is the default", valueOf(mm2, "replication.policy.class") === undefined);

// The internal topics are how a failover works.
eq("checkpoints topic replication is set", valueOf(mm2, "checkpoints.topic.replication.factor"), "3");
eq("offset syncs too", valueOf(mm2, "offset-syncs.topic.replication.factor"), "3");
eq("checkpoints are emitted", valueOf(mm2, "emit.checkpoints.enabled"), "true");
eq("and group offset sync", valueOf(mm2, "sync.group.offsets.enabled"), "true");
check("MirrorMaker's own groups are excluded", (valueOf(mm2, "groups.exclude") ?? "").includes("connect-"));

// The contradictory combination: offset sync on, checkpoints off.
check(
  "offset sync without checkpoints is called out as unable to work",
  mm2Notes({ ...baseMm2, syncGroupOffsets: true, emitCheckpoints: false }).some((n) => n.includes("cannot work")),
);
// Bidirectional with identity naming loops forever.
check(
  "bidirectional identity replication is named as a loop",
  mm2Notes({ ...baseMm2, bidirectional: true, replicationPolicy: "identity" }).some((n) => n.includes("loops")),
);
check("and the default policy bidirectional is not", !mm2Notes({ ...baseMm2, bidirectional: true }).some((n) => n.includes("that loops")));
check("the regex versus glob trap is explained", mm2Notes(baseMm2).some((n) => n.includes("regex, not a glob")));
check("offset translation is called approximate", mm2Notes(baseMm2).some((n) => n.includes("approximate")));
check("a thin replication factor is called out", mm2Notes({ ...baseMm2, replicationFactor: 1 }).some((n) => n.includes("less durable")));

// --- schemas drive the readers -----------------------------------------

for (const [label, sections, read, generate] of [
  ["source", SOURCE_SECTIONS, readSourceSpec, (s: unknown) => generateSourceConnector(s as SourceSpec)],
  ["sink", SINK_SECTIONS, readSinkSpec, (s: unknown) => generateSinkConnector(s as SinkSpec)],
  ["smt", SMT_SECTIONS, readSmtSpec, (s: unknown) => generateSmtConfig(s as SmtSpec)],
  ["mm2", MM2_SECTIONS, readMm2Spec, (s: unknown) => generateMm2Config(s as Mm2Spec)],
] as Array<[string, SpecSection[], (d: FormData) => unknown, (s: unknown) => string]>) {
  const fields = sections.flatMap((s) => s.fields);
  check(`${label}: no duplicate field names`, new Set(fields.map((f) => f.name)).size === fields.length, fields.map((f) => f.name));
  check(`${label}: every field has a label`, fields.every((f) => f.label.trim() !== ""));
  check(`${label}: no em dash in a hint or legend`, fields.every((f) => !/[–—]/.test(f.hint ?? "")) && sections.every((s) => !/[–—]/.test(`${s.legend}${s.hint ?? ""}`)));

  const out = generate(read(specFromSchema(sections)));
  check(`${label}: schema defaults produce output`, out.trim() !== "");
  check(`${label}: with no NaN or undefined`, !/NaN|undefined/.test(out), out.split("\n").find((l) => /NaN|undefined/.test(l)));
  const emptyOut = generate(read(new FormData()));
  check(`${label}: an empty form still produces output`, emptyOut.trim() !== "");
  check(`${label}: with no NaN`, !/NaN/.test(emptyOut));

  // Every select option must produce clean output, which catches a value the
  // generator does not handle and emits verbatim.
  for (const field of fields) {
    for (const option of field.options ?? []) {
      const value = typeof option === "string" ? option : option.value;
      const data = specFromSchema(sections);
      data.set(field.name, value);
      const o = generate(read(data));
      check(`${label} ${field.name}=${value}: clean`, o.trim() !== "" && !/NaN|undefined/.test(o), o.split("\n").find((l) => /NaN|undefined/.test(l)));
    }
  }
}

// --- notes are complete ------------------------------------------------

const ALL_NOTES: Array<[string, string[]]> = [
  ["source", sourceNotes(baseSource)],
  ["source incrementing", sourceNotes({ ...baseSource, mode: "incrementing" })],
  ["source debezium", sourceNotes({ ...baseSource, connectorClass: "io.debezium.connector.postgresql.PostgresConnector" })],
  ["sink", sinkNotes(baseSink)],
  ["sink none", sinkNotes({ ...baseSink, errorTolerance: "none" })],
  ["sink s3", sinkNotes({ ...baseSink, connectorClass: "io.confluent.connect.s3.S3SinkConnector" })],
  ["smt", smtNotes(baseSmt)],
  ["smt filter", smtNotes({ ...baseSmt, chain: "Filter" })],
  ["mm2", mm2Notes(baseMm2)],
  ["mm2 identity", mm2Notes({ ...baseMm2, replicationPolicy: "identity", bidirectional: true })],
];
for (const [label, notes] of ALL_NOTES) {
  check(`${label}: has notes`, notes.length > 0);
  check(`${label}: none is trivially short`, notes.every((n) => n.trim().length > 40), notes.filter((n) => n.trim().length <= 40));
  check(`${label}: no NaN or undefined`, notes.every((n) => !/NaN|undefined/.test(n)));
  check(`${label}: no em dash`, notes.every((n) => !/[–—]/.test(n)));
}

// --- hostile input ------------------------------------------------------

const HOSTILE = ["", " ", "a b", "x\ny", '"quoted"', "$(id)", "'", "\\", "x".repeat(3000), "0"];
for (const value of HOSTILE) {
  for (const field of ["name", "topicPrefix", "secretPath"] as const) {
    const data = specFromSchema(SOURCE_SECTIONS);
    data.set(field, value);
    try {
      const out = generateSourceConnector(readSourceSpec(data));
      // The JSON half must still parse, which is what a raw quote would break.
      jsonOf(out);
      check(`hostile source ${field}=${JSON.stringify(value).slice(0, 12)}: JSON still parses`, true);
    } catch (err) {
      check(`hostile source ${field}=${JSON.stringify(value).slice(0, 12)}: JSON still parses`, false, err instanceof Error ? err.message : String(err));
    }
  }
  try {
    const smt = generateSmtConfig({ ...baseSmt, chain: value, maskFields: value, castSpec: value });
    check(`hostile smt ${JSON.stringify(value).slice(0, 12)}: produces something`, typeof smt === "string");
    analyzeSmtChain({ ...baseSmt, chain: value });
  } catch (err) {
    check(`hostile smt ${JSON.stringify(value).slice(0, 12)}: does not throw`, false, err instanceof Error ? err.message : String(err));
  }
  try {
    generateMm2Config({ ...baseMm2, sourceAlias: value, topicsPattern: value });
    check(`hostile mm2 ${JSON.stringify(value).slice(0, 12)}: does not throw`, true);
  } catch (err) {
    check(`hostile mm2 ${JSON.stringify(value).slice(0, 12)}: does not throw`, false, err instanceof Error ? err.message : String(err));
  }
}

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka connect generate checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
