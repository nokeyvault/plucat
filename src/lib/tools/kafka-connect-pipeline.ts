// A Kafka Connect connector config, drawn as the pipeline it actually is.
//
// ## Why a picture rather than a linter
//
// `kafka-connect-generate.ts` already validates a connector config on this site.
// What it does not do is show the **order things happen in**, and that order is
// where Connect surprises people:
//
//   - **A source connector's transforms run before the converter**, so an SMT
//     sees the connector's internal `SchemaAndValue`, not the bytes on the wire.
//     A sink connector's converter runs first and its transforms see the
//     deserialised record. The chain is therefore mirrored between the two, and
//     an SMT chain copied from a source connector to a sink one runs in the
//     opposite position relative to serialisation.
//   - **`transforms` is an ordered list and the order is the list order**, not
//     the order the blocks appear in the file. A config with the aliases listed
//     `b,a` runs b then a however they were written below.
//   - **A predicate does not filter records, it gates a transform.** With
//     `negate` it gates the opposite way, and a predicate attached to nothing
//     does nothing at all silently.
//   - **The dead letter queue only catches converter and transform failures**,
//     and only for sink connectors, and only when `errors.tolerance` is `all`.
//     Setting the topic without the tolerance is the commonest way to have a DLQ
//     that never receives anything.

import type { Finding } from "./findings";
import type { DiagramGraph, DiagramGraphEdge, DiagramGraphNode } from "./diagram-graph";
import { parseProperties } from "./kafka-properties";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type ConnectorKind = "source" | "sink" | "unknown";

export interface SmtStep {
  alias: string;
  type: string;
  /** Predicate alias gating this transform, when one is set. */
  predicate?: string;
  negate: boolean;
  /** Every `transforms.<alias>.*` key, for the detail panel. */
  settings: Array<[string, string]>;
}

export interface PredicateDef {
  alias: string;
  type: string;
  settings: Array<[string, string]>;
}

export interface ConnectPipeline {
  name: string;
  connectorClass: string;
  kind: ConnectorKind;
  topics: string[];
  /** Sink connectors may select by regex instead of by list. */
  topicsRegex?: string;
  transforms: SmtStep[];
  predicates: PredicateDef[];
  keyConverter?: string;
  valueConverter?: string;
  tasksMax?: number;
  errorsTolerance?: string;
  dlqTopic?: string;
  /** Aliases listed in `transforms` with no `transforms.<alias>.type`. */
  undefinedTransforms: string[];
  /** Predicates defined and never used. */
  unusedPredicates: string[];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Accept both shapes people actually have: a `.properties` file, and the JSON
 * body of a `POST /connectors` request with its `config` object.
 */
export const parseConnectorConfig = (
  source: string,
): { ok: true; values: Map<string, string>; name?: string } | { ok: false; error: string; line?: number } => {
  const trimmed = source.trim();
  if (trimmed === "") return { ok: false, error: "Paste a connector configuration." };

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      return { ok: false, error: `That is not valid JSON: ${String(error)}` };
    }
    if (parsed === null || typeof parsed !== "object") {
      return { ok: false, error: "The JSON body should be an object." };
    }

    const root = parsed as Record<string, unknown>;
    // The REST API takes `{name, config: {...}}`; the file form is often just
    // the config object itself.
    const configHolder =
      root.config && typeof root.config === "object" ? (root.config as Record<string, unknown>) : root;

    const values = new Map<string, string>();
    for (const [key, value] of Object.entries(configHolder)) {
      if (value === null || typeof value === "object") continue;
      values.set(key, String(value));
    }
    return { ok: true, values, name: typeof root.name === "string" ? root.name : undefined };
  }

  // `effective` rather than `entries`: last value wins, which is what
  // `Properties.load` does and therefore what the worker would actually see.
  const doc = parseProperties(source);
  const values = new Map<string, string>();
  for (const [key, entry] of doc.effective) values.set(key, entry.value);
  return { ok: true, values };
};

const splitList = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "");

export const readPipeline = (values: Map<string, string>, fallbackName?: string): ConnectPipeline => {
  const connectorClass = values.get("connector.class") ?? "";
  const name = values.get("name") ?? fallbackName ?? "(unnamed)";

  // The class name is the only thing that says which direction this runs, and
  // the convention is universal enough to rely on while still being a guess.
  const lower = connectorClass.toLowerCase();
  const kind: ConnectorKind = lower.endsWith("sinkconnector")
    ? "sink"
    : lower.endsWith("sourceconnector")
      ? "source"
      : lower.includes("sink")
        ? "sink"
        : lower.includes("source")
          ? "source"
          : "unknown";

  const aliases = splitList(values.get("transforms"));
  const undefinedTransforms: string[] = [];
  const transforms: SmtStep[] = [];

  for (const alias of aliases) {
    const type = values.get(`transforms.${alias}.type`);
    if (type === undefined) undefinedTransforms.push(alias);

    const settings: Array<[string, string]> = [];
    const prefix = `transforms.${alias}.`;
    for (const [key, value] of values) {
      if (!key.startsWith(prefix)) continue;
      if (key === `${prefix}type` || key === `${prefix}predicate` || key === `${prefix}negate`) continue;
      settings.push([key.slice(prefix.length), value]);
    }

    transforms.push({
      alias,
      type: type ?? "",
      predicate: values.get(`${prefix}predicate`) || undefined,
      negate: (values.get(`${prefix}negate`) ?? "false").toLowerCase() === "true",
      settings,
    });
  }

  const predicateAliases = splitList(values.get("predicates"));
  const predicates: PredicateDef[] = predicateAliases.map((alias) => {
    const prefix = `predicates.${alias}.`;
    const settings: Array<[string, string]> = [];
    for (const [key, value] of values) {
      if (!key.startsWith(prefix) || key === `${prefix}type`) continue;
      settings.push([key.slice(prefix.length), value]);
    }
    return { alias, type: values.get(`${prefix}type`) ?? "", settings };
  });

  const used = new Set(transforms.map((t) => t.predicate).filter((p): p is string => p !== undefined));
  const unusedPredicates = predicateAliases.filter((alias) => !used.has(alias));

  const tasksRaw = values.get("tasks.max");
  const tasksMax = tasksRaw === undefined ? undefined : Number(tasksRaw);

  return {
    name,
    connectorClass,
    kind,
    topics: splitList(values.get("topics")),
    topicsRegex: values.get("topics.regex") || undefined,
    transforms,
    predicates,
    keyConverter: values.get("key.converter"),
    valueConverter: values.get("value.converter"),
    tasksMax: Number.isFinite(tasksMax) ? tasksMax : undefined,
    errorsTolerance: values.get("errors.tolerance"),
    dlqTopic: values.get("errors.deadletterqueue.topic.name"),
    undefinedTransforms,
    unusedPredicates,
  };
};

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export const analysePipeline = (pipeline: ConnectPipeline): Finding[] => {
  const findings: Finding[] = [];

  if (pipeline.connectorClass === "") {
    findings.push(finding(
      "KCP001", "critical", "validity",
      "No `connector.class`",
      pipeline.name,
      "Connect cannot start a connector without one, and nothing else in the config implies it.",
      "Add `connector.class` with the fully qualified class name.",
    ));
  } else if (pipeline.kind === "unknown") {
    findings.push(finding(
      "KCP002", "medium", "validity",
      "Cannot tell whether this is a source or a sink from the class name",
      pipeline.connectorClass,
      "The direction decides whether transforms run before or after the converter, so the picture below shows the chain in one order and it may be the other one.",
      "Nothing to fix if the class is correct. The convention is a name ending in `SourceConnector` or `SinkConnector`.",
    ));
  }

  for (const alias of pipeline.undefinedTransforms) {
    findings.push(finding(
      "KCP003", "critical", "validity",
      `Transform \`${alias}\` is listed but has no \`type\``,
      `transforms.${alias}`,
      "Connect fails the connector at startup with a configuration error. Every alias in `transforms` needs a matching `transforms.<alias>.type`.",
      `Add \`transforms.${alias}.type\` with the transformation class, or remove \`${alias}\` from the \`transforms\` list.`,
    ));
  }

  for (const alias of pipeline.unusedPredicates) {
    findings.push(finding(
      "KCP004", "medium", "reliability",
      `Predicate \`${alias}\` is defined and never used`,
      `predicates.${alias}`,
      "A predicate does nothing on its own: it gates a transform through `transforms.<alias>.predicate`. One attached to nothing is silently inert, so a chain that looks conditional runs unconditionally.",
      `Attach it with \`transforms.<some-alias>.predicate=${alias}\`, or delete it.`,
    ));
  }

  for (const step of pipeline.transforms) {
    if (step.predicate === undefined) continue;
    const known = pipeline.predicates.some((p) => p.alias === step.predicate);
    if (!known) {
      findings.push(finding(
        "KCP005", "critical", "validity",
        `Transform \`${step.alias}\` names predicate \`${step.predicate}\`, which is not defined`,
        `transforms.${step.alias}.predicate`,
        "Connect fails the connector at startup. Every predicate referenced has to appear in the `predicates` list with a `type`.",
        `Add \`${step.predicate}\` to \`predicates\` and give it a \`predicates.${step.predicate}.type\`.`,
      ));
    }
  }

  // The dead letter queue, and the three things that have to line up.
  if (pipeline.dlqTopic) {
    if (pipeline.kind === "source") {
      findings.push(finding(
        "KCP006", "high", "reliability",
        "A dead letter queue is configured on a source connector, where it does nothing",
        "errors.deadletterqueue.topic.name",
        "The dead letter queue only exists for sink connectors. A source connector has nowhere to put a record it could not convert, because the failure happens before the record reaches Kafka.",
        "Remove the DLQ settings, and handle source-side failures with `errors.tolerance` and `errors.log.enable` instead.",
      ));
    } else if ((pipeline.errorsTolerance ?? "none").toLowerCase() !== "all") {
      findings.push(finding(
        "KCP007", "high", "reliability",
        `A dead letter queue is set but \`errors.tolerance\` is \`${pipeline.errorsTolerance ?? "none"}\``,
        "errors.tolerance",
        "With the default `none`, the connector fails the task on the first bad record rather than routing it, so the DLQ topic is created and never receives anything. This is the commonest way to end up with an empty DLQ and a stopped connector.",
        "Set `errors.tolerance=all` alongside the DLQ topic, and set `errors.deadletterqueue.context.headers.enable=true` so the reason travels with the record.",
      ));
    }
  } else if (pipeline.kind === "sink" && (pipeline.errorsTolerance ?? "").toLowerCase() === "all") {
    findings.push(finding(
      "KCP008", "high", "reliability",
      "`errors.tolerance=all` with no dead letter queue, so bad records are dropped silently",
      "errors.tolerance",
      "Tolerating every error without routing the failures anywhere means a record that fails conversion or a transform is discarded and only counted in a metric.",
      "Add `errors.deadletterqueue.topic.name`, and `errors.deadletterqueue.context.headers.enable=true` so the failure reason is on the record.",
    ));
  }

  if (pipeline.kind === "sink" && pipeline.topics.length === 0 && !pipeline.topicsRegex) {
    findings.push(finding(
      "KCP009", "critical", "validity",
      "A sink connector with neither `topics` nor `topics.regex`",
      pipeline.name,
      "A sink connector has to be told what to read. Connect rejects the config at startup.",
      "Set `topics` to a comma-separated list, or `topics.regex` to a pattern.",
    ));
  }
  if (pipeline.topics.length > 0 && pipeline.topicsRegex) {
    findings.push(finding(
      "KCP010", "critical", "validity",
      "Both `topics` and `topics.regex` are set",
      pipeline.name,
      "They are mutually exclusive and Connect refuses a config carrying both.",
      "Keep whichever one you meant and delete the other.",
    ));
  }

  if (pipeline.tasksMax !== undefined && pipeline.tasksMax > 1 && pipeline.kind === "sink") {
    const partitionNote = pipeline.topics.length > 0 ? ` across ${pipeline.topics.join(", ")}` : "";
    findings.push(finding(
      "KCP011", "info", "cost",
      `\`tasks.max\` is ${pipeline.tasksMax}, which is a ceiling rather than a promise`,
      "tasks.max",
      `A sink connector gets at most one task per partition${partitionNote}. Asking for more tasks than there are partitions leaves the extra ones idle, holding no assignment at all.`,
      "Set `tasks.max` to the partition count or below.",
    ));
  }

  // The ordering fact the picture exists to show.
  if (pipeline.transforms.length > 1) {
    findings.push(finding(
      "KCP012", "info", "reliability",
      `The transform chain runs in the order of the \`transforms\` list: ${pipeline.transforms.map((t) => t.alias).join(" then ")}`,
      "transforms",
      "The order is the order of that comma-separated list, not the order the `transforms.<alias>.*` blocks appear in the file. A chain that reads correctly top to bottom can still run in a different order.",
      "Nothing to fix if that is the order you wanted. The picture below draws the real one.",
      pipeline.transforms.map((t, i) => `${i + 1}. ${t.alias}  ${t.type}`).join("\n"),
    ));
  }

  return findings;
};

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

/** `org.apache.kafka.connect.transforms.InsertField$Value` -> `InsertField$Value`. */
const shortClass = (name: string): string => {
  const cut = name.lastIndexOf(".");
  return cut === -1 ? name : name.slice(cut + 1);
};

/**
 * The pipeline, left to right, in the order things actually happen.
 *
 * A source runs `connector -> transforms -> converter -> topic`, and a sink runs
 * `topic -> converter -> transforms -> connector`. Drawing both the same way
 * round would hide the single most useful thing here.
 */
export const pipelineGraph = (pipeline: ConnectPipeline): DiagramGraph => {
  const nodes: DiagramGraphNode[] = [];
  const edges: DiagramGraphEdge[] = [];

  const topicLabel =
    pipeline.topicsRegex !== undefined
      ? pipeline.topicsRegex
      : pipeline.topics.length > 0
        ? pipeline.topics.join(", ")
        : "(no topic set)";

  const topic: DiagramGraphNode = {
    id: "topic",
    label: topicLabel,
    sublabel: pipeline.topicsRegex ? "topics.regex" : "topic",
    tone: "emerald",
    shape: "round",
    title: pipeline.topicsRegex ? `Selected by regex: ${pipeline.topicsRegex}` : topicLabel,
  };

  const connector: DiagramGraphNode = {
    id: "connector",
    label: shortClass(pipeline.connectorClass) || "(no connector.class)",
    sublabel: pipeline.kind === "unknown" ? "connector" : `${pipeline.kind} connector`,
    tone: "brand",
    shape: "round",
    title: pipeline.connectorClass,
  };

  const converter: DiagramGraphNode = {
    id: "converter",
    label: shortClass(pipeline.valueConverter ?? "") || "worker default",
    sublabel: "value.converter",
    tone: "sky",
    title: pipeline.valueConverter ?? "Inherited from the worker configuration.",
  };

  const smtNodes = pipeline.transforms.map((step, i): DiagramGraphNode => ({
    id: `smt:${step.alias}`,
    label: `${i + 1}. ${step.alias}`,
    sublabel: shortClass(step.type) || "(no type)",
    tone: "free",
    title: [
      step.type || "no type set",
      step.predicate ? `gated by ${step.predicate}${step.negate ? " (negated)" : ""}` : undefined,
      ...step.settings.map(([k, v]) => `${k} = ${v}`),
    ].filter(Boolean).join("\n"),
  }));

  // The chain, in execution order for this direction.
  const chain: DiagramGraphNode[] =
    pipeline.kind === "sink"
      ? [topic, converter, ...smtNodes, connector]
      : [connector, ...smtNodes, converter, topic];

  nodes.push(...chain);
  for (let i = 0; i < chain.length - 1; i++) {
    edges.push({ from: chain[i]!.id, to: chain[i + 1]!.id });
  }

  // Predicates hang off the transform they gate, so the gating reads as a
  // condition on a step rather than as another step in the chain.
  for (const step of pipeline.transforms) {
    if (!step.predicate) continue;
    const def = pipeline.predicates.find((p) => p.alias === step.predicate);
    const id = `pred:${step.predicate}`;
    if (!nodes.some((n) => n.id === id)) {
      nodes.push({
        id,
        label: step.predicate,
        sublabel: def ? shortClass(def.type) : "not defined",
        tone: "violet",
        shape: "store",
        title: def
          ? [def.type, ...def.settings.map(([k, v]) => `${k} = ${v}`)].join("\n")
          : `${step.predicate} is referenced and never defined.`,
      });
    }
    edges.push({
      from: id,
      to: `smt:${step.alias}`,
      label: step.negate ? "unless" : "when",
      dashed: true,
      title: `${step.alias} runs ${step.negate ? "only when this does NOT match" : "only when this matches"}`,
    });
  }

  if (pipeline.dlqTopic && pipeline.kind !== "source") {
    nodes.push({
      id: "dlq",
      label: pipeline.dlqTopic,
      sublabel: "dead letter queue",
      tone: "violet",
      shape: "round",
      title: `Failed records land here when errors.tolerance=all. Currently: ${pipeline.errorsTolerance ?? "none"}`,
    });
    // From the converter, because that and the transforms are the only stages
    // the DLQ catches. A connector-side failure never reaches it.
    edges.push({
      from: "converter",
      to: "dlq",
      label: (pipeline.errorsTolerance ?? "none").toLowerCase() === "all" ? "on failure" : "never, tolerance is not all",
      dashed: true,
    });
  }

  const order = pipeline.kind === "sink"
    ? "A sink runs the converter first, so every transform sees a deserialised record."
    : pipeline.kind === "source"
      ? "A source runs its transforms first, so every transform sees the connector's own record, before serialisation."
      : "The direction could not be read from the class name, so this order is a guess.";

  return {
    nodes,
    edges,
    caption: `${pipeline.transforms.length} transform${pipeline.transforms.length === 1 ? "" : "s"} between the connector and the topic. ${order}`,
    legend: [
      { label: "Connector", tone: "brand" },
      { label: "Converter", tone: "sky" },
      { label: "Transform", tone: "free" },
      { label: "Topic", tone: "emerald" },
      { label: "Predicate or DLQ", tone: "violet" },
    ],
  };
};
