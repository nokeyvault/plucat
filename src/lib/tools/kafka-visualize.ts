// The workbench half of the two graph tools.
//
// Split from `kafka-streams-topology.ts` and `kafka-connect-pipeline.ts` the way
// `avro-analyze.ts` is split from `avro-schema.ts`: the parsers and the graph
// builders know nothing about a page, and everything that turns one into a
// verdict lives here.

import type { AnalysisResult, Finding } from "./findings";
import { buildExcerpt } from "./findings";
import {
  analyseTopology,
  parseTopology,
  topologyGraph,
  type Topology,
} from "./kafka-streams-topology";
import {
  analysePipeline,
  parseConnectorConfig,
  pipelineGraph,
  readPipeline,
} from "./kafka-connect-pipeline";
import { layoutGraph, MAX_GRAPH_NODES } from "./diagram-graph";

// ---------------------------------------------------------------------------
// Streams topology
// ---------------------------------------------------------------------------

/** A compact text rendering, so the answer is copyable as well as drawable. */
const topologySummary = (topology: Topology): string => {
  const lines: string[] = [];
  for (const sub of topology.subTopologies) {
    lines.push(`Sub-topology ${sub}`);
    for (const node of topology.nodes.filter((n) => n.subTopology === sub)) {
      const detail =
        node.kind === "source"
          ? `reads ${node.topics.join(", ") || "(nothing)"}`
          : node.kind === "sink"
            ? `writes ${node.sinkTopic ?? "(nothing)"}`
            : node.stores.length > 0
              ? `stores ${node.stores.join(", ")}`
              : "";
      lines.push(`  ${node.kind.padEnd(9)} ${node.name}${detail ? `  ${detail}` : ""}`);
      if (node.successors.length > 0) lines.push(`            --> ${node.successors.join(", ")}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
};

export const analyzeStreamsTopology = (source: string): AnalysisResult => {
  const parsed = parseTopology(source);

  if (!parsed.ok) {
    return {
      verdict: {
        ok: false,
        title: "That is not a topology description",
        detail: parsed.error.message,
        line: parsed.error.line,
        excerpt: buildExcerpt(source, parsed.error.line),
      },
      findings: [],
    };
  }

  const topology = parsed.topology;
  const findings = analyseTopology(topology);
  const graph = topologyGraph(topology);
  const layout = layoutGraph(graph);

  const subCount = topology.subTopologies.length;
  const stores = new Set(topology.nodes.flatMap((n) => n.stores));

  if (topology.nodes.length > MAX_GRAPH_NODES) {
    findings.push({
      id: "KST010",
      severity: "info",
      lens: "reliability",
      title: `${topology.nodes.length} nodes is past what a picture can show`,
      resource: "(topology)",
      detail: `The layout is capped at ${MAX_GRAPH_NODES} nodes, because a drawing of more than that is unreadable however it is arranged and the layout passes are quadratic. The findings and the summary below still cover the whole topology.`,
      fix: "Read the summary rather than the picture, or describe one sub-topology at a time.",
    });
  }

  return {
    verdict: {
      ok: true,
      title:
        subCount === 1
          ? `One sub-topology, ${topology.nodes.length} nodes`
          : `${subCount} sub-topologies, so the data crosses the broker ${subCount - 1} extra time${subCount === 2 ? "" : "s"}`,
      detail:
        subCount === 1
          ? `Nothing here is written back to Kafka in the middle of the pipeline, which is the cheapest shape a Streams application can have.${stores.size > 0 ? ` ${stores.size} state store${stores.size === 1 ? "" : "s"} means ${stores.size === 1 ? "a changelog topic" : "changelog topics"} and restore time on rebalance.` : ""}`
          : `Each boundary is a repartition: serialise, write to Kafka, read back. That is the largest single cost in most Streams applications, and it happens because a key changed. ${layout.crossings === 0 ? "The picture below has no crossing edges, so it is the shape of the real dataflow." : ""}`,
    },
    findings,
    diagram: { start: "", end: "", segments: [], caption: graph.caption, graph },
    formatted: topologySummary(topology),
    formattedLabel: "Topology, as a list",
    formattedNote:
      "The same thing the picture shows, for pasting into a ticket. Node names are Streams' own generated ones.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// Connect pipeline
// ---------------------------------------------------------------------------

export const analyzeConnectPipeline = (source: string): AnalysisResult => {
  const parsed = parseConnectorConfig(source);

  if (!parsed.ok) {
    return {
      verdict: { ok: false, title: "Could not read that configuration", detail: parsed.error },
      findings: [],
    };
  }

  const pipeline = readPipeline(parsed.values, parsed.name);
  const findings: Finding[] = analysePipeline(pipeline);
  const graph = pipelineGraph(pipeline);

  const blocking = findings.filter((f) => f.severity === "critical").length;
  const order = pipeline.transforms.map((t) => t.alias);

  return {
    verdict: {
      ok: blocking === 0,
      title:
        blocking > 0
          ? `${blocking} thing${blocking === 1 ? "" : "s"} Connect will reject at startup`
          : pipeline.transforms.length === 0
            ? `${pipeline.kind === "unknown" ? "Connector" : pipeline.kind[0]!.toUpperCase() + pipeline.kind.slice(1)} with no transforms`
            : `${pipeline.transforms.length} transform${pipeline.transforms.length === 1 ? "" : "s"}, running ${order.join(" then ")}`,
      detail:
        blocking > 0
          ? "The picture below still shows the pipeline as configured, so the shape is visible alongside what is wrong with it."
          : pipeline.kind === "sink"
            ? "A sink runs the converter first and the transforms after it, so every transform sees a deserialised record. The order of the chain is the order of the `transforms` list, not the order the blocks appear in the file."
            : pipeline.kind === "source"
              ? "A source runs its transforms first and the converter last, so every transform sees the connector's own record before serialisation. That is the mirror of a sink, which is why an SMT chain does not transplant between the two unchanged."
              : "The direction could not be read from the class name, so the order drawn below is a guess.",
    },
    findings,
    diagram: { start: "", end: "", segments: [], caption: graph.caption, graph },
    formatted: pipelineText(pipeline),
    formattedLabel: "Pipeline, in execution order",
    formattedApply: false,
  };
};

const pipelineText = (pipeline: ReturnType<typeof readPipeline>): string => {
  const lines: string[] = [];
  lines.push(`${pipeline.name}  (${pipeline.kind})`);
  lines.push(`  class      ${pipeline.connectorClass || "(not set)"}`);
  lines.push(
    `  topics     ${pipeline.topicsRegex ? `regex ${pipeline.topicsRegex}` : pipeline.topics.join(", ") || "(not set)"}`,
  );
  if (pipeline.tasksMax !== undefined) lines.push(`  tasks.max  ${pipeline.tasksMax}`);
  lines.push("");
  lines.push("Execution order:");

  const steps = pipeline.kind === "sink"
    ? ["topic", "value.converter", ...pipeline.transforms.map((t) => `transform ${t.alias}`), "connector"]
    : ["connector", ...pipeline.transforms.map((t) => `transform ${t.alias}`), "value.converter", "topic"];

  steps.forEach((step, i) => {
    const transform = pipeline.transforms.find((t) => `transform ${t.alias}` === step);
    const gate = transform?.predicate
      ? `  [${transform.negate ? "unless" : "when"} ${transform.predicate}]`
      : "";
    lines.push(`  ${i + 1}. ${step}${transform ? `  ${transform.type}` : ""}${gate}`);
  });

  if (pipeline.dlqTopic) {
    lines.push("");
    lines.push(
      `Dead letter queue: ${pipeline.dlqTopic}  (errors.tolerance=${pipeline.errorsTolerance ?? "none"})`,
    );
  }

  return lines.join("\n");
};
