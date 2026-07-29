// Harness for the Streams topology parser and the Connect pipeline reader.
//
// The Streams half has a real external reference: `Topology#describe()` prints
// a fixed format, and the fixtures below are that format exactly, including the
// indentation and the `-->` / `<--` pairs Java emits. They were written from the
// format rather than from this parser.
//
// What is pinned, and why each is here rather than obvious:
//
//   1. the described format               sources, processors, sinks, stores,
//                                          sub-topologies, both arrow directions
//   2. sub-topology counting              the number of repartitions is the
//                                          headline fact and is one less than
//                                          the sub-topology count
//   3. arrow agreement                    Streams always prints both directions
//                                          and they always match, so a mismatch
//                                          means hand-edited text
//   4. SMT ORDER                          the order of the `transforms` list,
//                                          not the order of the blocks in the
//                                          file. This is the whole point of the
//                                          Connect page
//   5. source and sink are mirrored       transforms run before the converter on
//                                          a source and after it on a sink
//   6. the three DLQ conditions           sink only, tolerance=all, topic set
//   7. hostile input                      nothing throws, everything gets a
//                                          verdict
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-visualize.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kviz.mjs" \
//     && node "$TEMP/kviz.mjs"

import {
  analyseTopology,
  isInternalTopic,
  parseTopology,
  topologyGraph,
} from "./kafka-streams-topology";
import {
  analysePipeline,
  parseConnectorConfig,
  pipelineGraph,
  readPipeline,
} from "./kafka-connect-pipeline";
import { analyzeConnectPipeline, analyzeStreamsTopology } from "./kafka-visualize";
import { layoutGraph } from "./diagram-graph";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

// ---------------------------------------------------------------------------
// Fixtures, in the exact shape Topology#describe() prints
// ---------------------------------------------------------------------------

const SIMPLE = `Topologies:
   Sub-topology: 0
    Source: KSTREAM-SOURCE-0000000000 (topics: [orders])
      --> KSTREAM-FILTER-0000000001
    Processor: KSTREAM-FILTER-0000000001 (stores: [])
      --> KSTREAM-SINK-0000000002
      <-- KSTREAM-SOURCE-0000000000
    Sink: KSTREAM-SINK-0000000002 (topic: shipped)
      <-- KSTREAM-FILTER-0000000001
`;

/** Two sub-topologies, which is one repartition round trip through the broker. */
const REPARTITIONED = `Topologies:
   Sub-topology: 0
    Source: KSTREAM-SOURCE-0000000000 (topics: [orders])
      --> KSTREAM-KEY-SELECT-0000000001
    Processor: KSTREAM-KEY-SELECT-0000000001 (stores: [])
      --> counts-repartition-filter
      <-- KSTREAM-SOURCE-0000000000
    Processor: counts-repartition-filter (stores: [])
      --> counts-repartition-sink
      <-- KSTREAM-KEY-SELECT-0000000001
    Sink: counts-repartition-sink (topic: counts-repartition)
      <-- counts-repartition-filter

  Sub-topology: 1
    Source: counts-repartition-source (topics: [counts-repartition])
      --> KSTREAM-AGGREGATE-0000000005
    Processor: KSTREAM-AGGREGATE-0000000005 (stores: [counts-store])
      --> KTABLE-TOSTREAM-0000000006
      <-- counts-repartition-source
    Processor: KTABLE-TOSTREAM-0000000006 (stores: [])
      --> KSTREAM-SINK-0000000007
      <-- KSTREAM-AGGREGATE-0000000005
    Sink: KSTREAM-SINK-0000000007 (topic: order-counts)
      <-- KTABLE-TOSTREAM-0000000006
`;

// ---------------------------------------------------------------------------
// 1. The described format parses
// ---------------------------------------------------------------------------

{
  const parsed = parseTopology(SIMPLE);
  check("a simple topology parses", parsed.ok, parsed.ok ? "" : parsed.error.message);
  if (parsed.ok) {
    const t = parsed.topology;
    same("three nodes", t.nodes.length, 3);
    same("one sub-topology", t.subTopologies.length, 1);
    same("the source reads its topic", t.nodes[0]!.topics.join(","), "orders");
    same("the source is a source", t.nodes[0]!.kind, "source");
    same("the sink writes its topic", t.nodes[2]!.sinkTopic, "shipped");
    same("the sink is a sink", t.nodes[2]!.kind, "sink");
    same("an empty store list is empty", t.nodes[1]!.stores.length, 0);
    same("successors are captured", t.nodes[0]!.successors.join(","), "KSTREAM-FILTER-0000000001");
    same("predecessors are captured", t.nodes[1]!.predecessors.join(","), "KSTREAM-SOURCE-0000000000");
  }
}

{
  const parsed = parseTopology(REPARTITIONED);
  check("a repartitioned topology parses", parsed.ok, parsed.ok ? "" : parsed.error.message);
  if (parsed.ok) {
    const t = parsed.topology;
    same("two sub-topologies", t.subTopologies.length, 2);
    same("eight nodes", t.nodes.length, 8);
    same("the second sub-topology is numbered 1", t.subTopologies[1], 1);
    same(
      "nodes carry their sub-topology",
      t.nodes.find((n) => n.name === "KSTREAM-AGGREGATE-0000000005")!.subTopology,
      1,
    );
    same(
      "a state store is attached to its processor",
      t.nodes.find((n) => n.name === "KSTREAM-AGGREGATE-0000000005")!.stores.join(","),
      "counts-store",
    );
  }
}

{
  // Multiple topics in one source, which is the `[a, b]` list form.
  const parsed = parseTopology(`Topologies:
   Sub-topology: 0
    Source: S (topics: [a, b, c])
      --> P
    Processor: P (stores: [one, two])
      --> none
      <-- S
`);
  check("a multi-topic source parses", parsed.ok);
  if (parsed.ok) {
    same("all three topics are read", parsed.topology.nodes[0]!.topics.join(","), "a,b,c");
    same("both stores are read", parsed.topology.nodes[1]!.stores.join(","), "one,two");
    same("`none` is not treated as a successor", parsed.topology.nodes[1]!.successors.length, 0);
  }
}

// ---------------------------------------------------------------------------
// 2. Sub-topology counting is the headline
// ---------------------------------------------------------------------------

{
  const t = parseTopology(REPARTITIONED);
  if (t.ok) {
    const findings = analyseTopology(t.topology);
    const repartition = findings.find((f) => f.id === "KST001");
    check("two sub-topologies raises the repartition finding", repartition !== undefined);
    check(
      "and it says one extra broker round trip, not two",
      repartition !== undefined && repartition.title.includes("1 extra time"),
      repartition?.title,
    );
    check(
      "and it names the repartition topic",
      repartition?.evidence?.includes("counts-repartition") === true,
      repartition?.evidence,
    );
  }
}
{
  const t = parseTopology(SIMPLE);
  if (t.ok) {
    const ids = analyseTopology(t.topology).map((f) => f.id);
    check("one sub-topology raises no repartition finding", !ids.includes("KST001"), ids.join(","));
    check("but the parallelism ceiling is always stated", ids.includes("KST002"));
  }
}
{
  const t = parseTopology(REPARTITIONED);
  if (t.ok) {
    const stores = analyseTopology(t.topology).find((f) => f.id === "KST003");
    check("a state store raises the changelog finding", stores !== undefined);
    check("naming the store", stores?.evidence?.includes("counts-store") === true, stores?.evidence);
  }
}

same("a repartition topic is recognised", isInternalTopic("counts-repartition"), true);
same("a changelog topic is recognised", isInternalTopic("app-counts-store-changelog"), true);
same("an ordinary topic is not", isInternalTopic("orders"), false);
same("and neither is one merely containing the word", isInternalTopic("repartition-orders"), false);

// ---------------------------------------------------------------------------
// 3. Arrow agreement, which is how hand-edited text gives itself away
// ---------------------------------------------------------------------------

{
  // `S` claims `P` follows it; `P` does not list `S`. Streams never prints this.
  const parsed = parseTopology(`Topologies:
   Sub-topology: 0
    Source: S (topics: [a])
      --> P
    Processor: P (stores: [])
      --> none
`);
  check("a one-sided arrow still parses", parsed.ok);
  if (parsed.ok) {
    const ids = analyseTopology(parsed.topology).map((f) => f.id);
    check("and the disagreement is reported", ids.includes("KST005"), ids.join(","));
  }
}
{
  // A line the parser does not understand must FAIL the parse rather than be
  // skipped. A skipped line is a silently missing processor, and the picture
  // would look complete while being wrong. A mutation turning the rejection into
  // a `continue` survived until this was added: the hostile corpus below only
  // asserted that nothing threw.
  const UNREADABLE = [
    ["a stray word", "Topologies:\n   Sub-topology: 0\n    nonsense here\n"],
    ["a mistyped keyword", "Topologies:\n   Sub-topology: 0\n    Sourc: S (topics: [a])\n"],
    ["prose pasted in", "Topologies:\n   Sub-topology: 0\n    this is my topology\n"],
  ] as const;

  for (const [label, src] of UNREADABLE) {
    const result = parseTopology(src);
    check(`${label} fails the parse rather than being skipped`, !result.ok, "it parsed");
    if (!result.ok) {
      same(`${label} is reported on line 3`, result.error.line, 3);
    }
  }

  // And a line it DOES understand must not be rejected, or the rule is useless.
  check("a well-formed description still parses", parseTopology(SIMPLE).ok);
}

{
  const parsed = parseTopology(`Topologies:
   Sub-topology: 0
    Source: S (topics: [a])
      --> GHOST
`);
  if (parsed.ok) {
    const ids = analyseTopology(parsed.topology).map((f) => f.id);
    check("an arrow to an undeclared node is reported", ids.includes("KST004"), ids.join(","));
  }
}
{
  const t = parseTopology(SIMPLE);
  if (t.ok) {
    const ids = analyseTopology(t.topology).map((f) => f.id);
    check("a well-formed topology reports no arrow problems", !ids.includes("KST004") && !ids.includes("KST005"), ids.join(","));
  }
}

// ---------------------------------------------------------------------------
// 4. The graph, and that it lays out cleanly
// ---------------------------------------------------------------------------

{
  const t = parseTopology(REPARTITIONED);
  if (t.ok) {
    const graph = topologyGraph(t.topology);
    const layout = layoutGraph(graph);
    same("every graph node is placed", layout.nodes.length, graph.nodes.length);
    same("no edge dangles", layout.dangling.length, 0);
    check("topics are drawn as nodes", graph.nodes.some((n) => n.id === "topic:orders"));
    check("the repartition topic is drawn as internal", graph.nodes.some((n) => n.id === "topic:counts-repartition" && n.tone === "violet"));
    check("the state store is drawn", graph.nodes.some((n) => n.id === "store:counts-store"));
    check("the source topic sits left of the source node",
      layout.nodes.find((n) => n.node.id === "topic:orders")!.layer <
      layout.nodes.find((n) => n.node.id === "KSTREAM-SOURCE-0000000000")!.layer);
  }
}

// ---------------------------------------------------------------------------
// 5. Connect: SMT ORDER is the list order, not the file order
// ---------------------------------------------------------------------------

{
  // The blocks are written b-first, the list says a,b. The list wins.
  const config = `name=x
connector.class=io.confluent.connect.s3.S3SinkConnector
topics=orders
transforms=a,b
transforms.b.type=org.apache.kafka.connect.transforms.MaskField$Value
transforms.a.type=org.apache.kafka.connect.transforms.InsertField$Value
`;
  const parsed = parseConnectorConfig(config);
  check("a properties config parses", parsed.ok);
  if (parsed.ok) {
    const pipeline = readPipeline(parsed.values);
    same(
      "the chain runs in the order of the transforms LIST, not the file",
      pipeline.transforms.map((t) => t.alias).join(","),
      "a,b",
    );
    same("and the types follow the aliases", pipeline.transforms[0]!.type.endsWith("InsertField$Value"), true);
    same("this is read as a sink", pipeline.kind, "sink");
  }
}

{
  const json = `{"name":"n","config":{"connector.class":"io.debezium.connector.mysql.MySqlSourceConnector","topics":"t","transforms":"one","transforms.one.type":"org.apache.kafka.connect.transforms.ExtractField$Key"}}`;
  const parsed = parseConnectorConfig(json);
  check("the REST JSON body parses", parsed.ok);
  if (parsed.ok) {
    const pipeline = readPipeline(parsed.values, parsed.name);
    same("the name comes from the envelope", pipeline.name, "n");
    same("and it is read as a source", pipeline.kind, "source");
    same("with its transform", pipeline.transforms.length, 1);
  }
}

// ---------------------------------------------------------------------------
// 6. Source and sink are mirrored, which is the fact the picture exists for
// ---------------------------------------------------------------------------

const orderOf = (config: string): string[] => {
  const parsed = parseConnectorConfig(config);
  if (!parsed.ok) return [];
  const pipeline = readPipeline(parsed.values);
  const graph = pipelineGraph(pipeline);
  const layout = layoutGraph(graph);
  return layout.nodes
    .filter((n) => ["topic", "converter", "connector"].includes(n.node.id) || n.node.id.startsWith("smt:"))
    .sort((a, b) => a.layer - b.layer)
    .map((n) => n.node.id);
};

{
  const sink = orderOf(`connector.class=com.acme.AcmeSinkConnector
topics=orders
value.converter=io.confluent.connect.avro.AvroConverter
transforms=t1
transforms.t1.type=org.apache.kafka.connect.transforms.MaskField$Value
`);
  same(
    "a sink runs topic, converter, transform, connector",
    sink.join(" -> "),
    "topic -> converter -> smt:t1 -> connector",
  );
}
{
  const source = orderOf(`connector.class=com.acme.AcmeSourceConnector
topics=orders
value.converter=io.confluent.connect.avro.AvroConverter
transforms=t1
transforms.t1.type=org.apache.kafka.connect.transforms.MaskField$Value
`);
  same(
    "a source runs connector, transform, converter, topic, the mirror image",
    source.join(" -> "),
    "connector -> smt:t1 -> converter -> topic",
  );
}

// ---------------------------------------------------------------------------
// 7. The three dead-letter-queue conditions
// ---------------------------------------------------------------------------

const idsFor = (config: string): string[] => {
  const parsed = parseConnectorConfig(config);
  if (!parsed.ok) return [];
  return analysePipeline(readPipeline(parsed.values)).map((f) => f.id);
};

{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
errors.deadletterqueue.topic.name=dlq
`);
  check("a DLQ without errors.tolerance=all is reported", ids.includes("KCP007"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
errors.tolerance=all
errors.deadletterqueue.topic.name=dlq
`);
  check("a correctly configured DLQ is not reported", !ids.includes("KCP007") && !ids.includes("KCP008"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
errors.tolerance=all
`);
  check("tolerance=all with no DLQ is reported as silent dropping", ids.includes("KCP008"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSourceConnector
errors.tolerance=all
errors.deadletterqueue.topic.name=dlq
`);
  check("a DLQ on a SOURCE is reported as doing nothing", ids.includes("KCP006"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 8. Predicates
// ---------------------------------------------------------------------------

{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
transforms=a
transforms.a.type=org.apache.kafka.connect.transforms.MaskField$Value
predicates=p1
predicates.p1.type=org.apache.kafka.connect.transforms.predicates.HasHeaderKey
`);
  check("a predicate defined and never used is reported", ids.includes("KCP004"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
transforms=a
transforms.a.type=org.apache.kafka.connect.transforms.MaskField$Value
transforms.a.predicate=ghost
`);
  check("a transform naming an undefined predicate is reported", ids.includes("KCP005"), ids.join(","));
}
{
  const config = `connector.class=com.acme.AcmeSinkConnector
topics=t
transforms=a
transforms.a.type=org.apache.kafka.connect.transforms.MaskField$Value
transforms.a.predicate=p1
transforms.a.negate=true
predicates=p1
predicates.p1.type=org.apache.kafka.connect.transforms.predicates.HasHeaderKey
`;
  const ids = idsFor(config);
  check("a correctly wired predicate is not reported", !ids.includes("KCP004") && !ids.includes("KCP005"), ids.join(","));

  const parsed = parseConnectorConfig(config);
  if (parsed.ok) {
    const pipeline = readPipeline(parsed.values);
    same("negate is read", pipeline.transforms[0]!.negate, true);
    const graph = pipelineGraph(pipeline);
    const gate = graph.edges.find((e) => e.from === "pred:p1");
    same("and the gate is drawn as `unless`", gate?.label, "unless");
  }
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
transforms=a,b
transforms.a.type=org.apache.kafka.connect.transforms.MaskField$Value
`);
  check("a transform listed with no type is reported", ids.includes("KCP003"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
topics=t
topics.regex=orders-.*
`);
  check("topics and topics.regex together are reported", ids.includes("KCP010"), ids.join(","));
}
{
  const ids = idsFor(`connector.class=com.acme.AcmeSinkConnector
`);
  check("a sink with no topic selection is reported", ids.includes("KCP009"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 9. Analyzer contract and hostile input
// ---------------------------------------------------------------------------

const HOSTILE_TOPOLOGY = [
  "", "   ", "Topologies:", "nonsense",
  "Topologies:\n   Sub-topology: 0",
  "   --> orphan",
  "Sub-topology: notanumber",
  "    Source: S (topics: [)",
  "    Processor: P (stores: [a, b, c)",
  "    Sink: X (topic: )",
  SIMPLE + SIMPLE,
  "    Source: S (topics: [a])\n".repeat(500),
];

let survivedTopology = 0;
for (const src of HOSTILE_TOPOLOGY) {
  try {
    const result = analyzeStreamsTopology(src);
    if (typeof result.verdict.ok === "boolean") survivedTopology += 1;
  } catch (error) {
    failures.push(`hostile topology threw: ${JSON.stringify(src.slice(0, 40))}\n       ${String(error)}`);
  }
}
same("every hostile topology returns a verdict", survivedTopology, HOSTILE_TOPOLOGY.length);

const HOSTILE_CONFIG = [
  "", "   ", "{", "{}", "[]", "null", "not=a=config",
  "connector.class=",
  "transforms=a,b,c",
  "predicates=p",
  `{"config":null}`,
  `{"config":{"transforms":"a","transforms.a.type":null}}`,
  "connector.class=X\ntopics=" + "t,".repeat(2000),
  "transforms=" + Array.from({ length: 500 }, (_, i) => `t${i}`).join(","),
];

let survivedConfig = 0;
for (const src of HOSTILE_CONFIG) {
  try {
    const result = analyzeConnectPipeline(src);
    if (typeof result.verdict.ok === "boolean") survivedConfig += 1;
  } catch (error) {
    failures.push(`hostile config threw: ${JSON.stringify(src.slice(0, 40))}\n       ${String(error)}`);
  }
}
same("every hostile config returns a verdict", survivedConfig, HOSTILE_CONFIG.length);

{
  const result = analyzeStreamsTopology(SIMPLE);
  check("a good topology gets a passing verdict", result.verdict.ok);
  check("with a graph attached", result.diagram?.graph !== undefined);
  check("and a copyable summary", (result.formatted ?? "").includes("Sub-topology 0"));
}
{
  const result = analyzeConnectPipeline(`connector.class=com.acme.AcmeSinkConnector
topics=orders
transforms=a
transforms.a.type=org.apache.kafka.connect.transforms.MaskField$Value
`);
  check("a good connector gets a passing verdict", result.verdict.ok, result.verdict.title);
  check("with a graph attached", result.diagram?.graph !== undefined);
  check("and the execution order spelled out", (result.formatted ?? "").includes("Execution order:"));
}

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} kafka visualize checks passed`
    : `${pass}/${pass + failures.length} kafka visualize checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
