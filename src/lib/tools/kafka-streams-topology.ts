// Kafka Streams topology descriptions, parsed and drawn.
//
// ## The input is a real format, not a guess
//
// `Topology#describe().toString()` produces exactly this, and it is what every
// Streams application logs at startup and what `kafka-streams-application-reset`
// output refers to:
//
//   Topologies:
//      Sub-topology: 0
//       Source: KSTREAM-SOURCE-0000000000 (topics: [orders])
//         --> KSTREAM-FILTER-0000000001
//       Processor: KSTREAM-FILTER-0000000001 (stores: [])
//         --> KSTREAM-SINK-0000000002
//         <-- KSTREAM-SOURCE-0000000000
//       Sink: KSTREAM-SINK-0000000002 (topic: shipped)
//         <-- KSTREAM-FILTER-0000000001
//
// Everybody has this text and almost nobody can read it, because the thing that
// matters is the shape and the text is a list. That is the whole case for the
// page.
//
// ## The four things worth knowing that the text does not say out loud
//
//   1. **A sub-topology boundary is a repartition, and repartitions cost a
//      round trip through the broker.** Two sub-topologies means the data is
//      written back to Kafka and read again. That is the single largest
//      performance fact in any Streams application and the description states it
//      only as a heading number.
//   2. **The number of sub-topologies times the partition count is the task
//      count**, which is the ceiling on useful parallelism. More instances than
//      tasks means idle instances.
//   3. **A state store attached to a processor means a changelog topic**, which
//      means disk on the broker and restore time on rebalance, unless the store
//      was explicitly built with logging disabled.
//   4. **`<--` and `-->` are redundant with each other**, so a description where
//      they disagree has been edited by hand and is not what the application is
//      running.

import type { Finding } from "./findings";
import type { DiagramGraph, DiagramGraphEdge, DiagramGraphNode } from "./diagram-graph";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type NodeKind = "source" | "processor" | "sink";

export interface TopologyNode {
  name: string;
  kind: NodeKind;
  subTopology: number;
  /** Source nodes: the topics or the pattern they read. */
  topics: string[];
  /** Sink nodes: the single topic written, or a topic extractor. */
  sinkTopic?: string;
  /** Processor nodes: the state stores attached. */
  stores: string[];
  /** Names listed after `-->`. */
  successors: string[];
  /** Names listed after `<--`. */
  predecessors: string[];
  line: number;
}

export interface Topology {
  nodes: TopologyNode[];
  subTopologies: number[];
}

export interface TopologyParseError {
  message: string;
  line: number;
}

export type TopologyParseResult =
  | { ok: true; topology: Topology }
  | { ok: false; error: TopologyParseError };

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const SUB_TOPOLOGY = /^\s*Sub-topology:\s*(\d+)/;
const NODE_LINE = /^\s*(Source|Processor|Sink):\s*(\S+)\s*(?:\((.*)\))?\s*$/;
const ARROW = /^\s*(-->|<--)\s*(.*)$/;

/**
 * `(topics: [a, b])`, `(topic: out)`, `(stores: [count-store])`,
 * `(topics: [a])` and the pattern form `(topics: [pattern])`.
 *
 * Returned as raw text per key rather than parsed further, because the value
 * shape differs per key and a wrong split here would silently lose a topic.
 */
const parseAttributes = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  if (text === "") return out;

  // Split on commas that are not inside brackets: `topics: [a, b], stores: [c]`.
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "[") depth += 1;
    if (ch === "]") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() !== "") parts.push(current);

  for (const part of parts) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    out.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
  }
  return out;
};

/** `[a, b]` or `a` into a list. An empty bracket pair is an empty list. */
const parseList = (value: string): string[] => {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "[]") return [];
  const inner = trimmed.startsWith("[") && trimmed.endsWith("]")
    ? trimmed.slice(1, -1)
    : trimmed;
  return inner
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "");
};

export const parseTopology = (source: string): TopologyParseResult => {
  const lines = source.split(/\r?\n/);
  const nodes: TopologyNode[] = [];
  const subTopologies: number[] = [];

  let currentSub = 0;
  let sawSubTopology = false;
  let current: TopologyNode | undefined;
  let sawAnything = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed === "Topologies:") continue;

    const sub = SUB_TOPOLOGY.exec(line);
    if (sub) {
      currentSub = Number(sub[1]);
      sawSubTopology = true;
      if (!subTopologies.includes(currentSub)) subTopologies.push(currentSub);
      current = undefined;
      sawAnything = true;
      continue;
    }

    const arrow = ARROW.exec(line);
    if (arrow) {
      if (!current) {
        return {
          ok: false,
          error: {
            message: `\`${arrow[1]}\` on this line has no node above it to attach to. Every arrow line belongs to the Source, Processor or Sink declared before it.`,
            line: i + 1,
          },
        };
      }
      // `none` is what a node with no successors prints.
      const names = arrow[2]!
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n !== "" && n !== "none");
      if (arrow[1] === "-->") current.successors.push(...names);
      else current.predecessors.push(...names);
      continue;
    }

    const node = NODE_LINE.exec(line);
    if (node) {
      sawAnything = true;
      const kind = node[1]!.toLowerCase() as NodeKind;
      const attrs = parseAttributes(node[3] ?? "");

      current = {
        name: node[2]!,
        kind,
        subTopology: currentSub,
        topics: parseList(attrs.get("topics") ?? ""),
        sinkTopic: attrs.get("topic"),
        stores: parseList(attrs.get("stores") ?? ""),
        successors: [],
        predecessors: [],
        line: i + 1,
      };
      if (!sawSubTopology && !subTopologies.includes(currentSub)) subTopologies.push(currentSub);
      nodes.push(current);
      continue;
    }

    // Anything else is a line this parser does not understand. Reporting it is
    // better than skipping it: a silently ignored line is a silently missing
    // processor, and the picture would look complete.
    return {
      ok: false,
      error: {
        message: `Could not read this line. Expected \`Sub-topology: N\`, \`Source:\`, \`Processor:\`, \`Sink:\`, \`-->\` or \`<--\`. This page takes the output of Topology#describe() exactly as Java prints it.`,
        line: i + 1,
      },
    };
  }

  if (!sawAnything || nodes.length === 0) {
    return {
      ok: false,
      error: {
        message:
          "No topology found. Paste the output of `topology.describe()`, which your application logs at startup and which begins with `Topologies:`.",
        line: 1,
      },
    };
  }

  return { ok: true, topology: { nodes, subTopologies } };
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
  line?: number,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line, evidence });

/**
 * A repartition topic is one Streams created itself, and its name always
 * carries the application id plus a `-repartition` suffix. Same for changelogs.
 */
export const isInternalTopic = (topic: string): boolean =>
  /-repartition$|-changelog$/.test(topic);

export const analyseTopology = (topology: Topology): Finding[] => {
  const findings: Finding[] = [];
  const byName = new Map(topology.nodes.map((n) => [n.name, n]));

  // The single most consequential fact: sub-topology count.
  const subCount = topology.subTopologies.length;
  if (subCount > 1) {
    const repartitionTopics = new Set<string>();
    for (const node of topology.nodes) {
      if (node.kind === "sink" && node.sinkTopic && isInternalTopic(node.sinkTopic)) {
        repartitionTopics.add(node.sinkTopic);
      }
      for (const topic of node.topics) if (isInternalTopic(topic)) repartitionTopics.add(topic);
    }

    findings.push(finding(
      "KST001", "high", "cost",
      `${subCount} sub-topologies, so the data crosses the broker ${subCount - 1} extra time${subCount === 2 ? "" : "s"}`,
      "(topology)",
      `Each boundary between sub-topologies is a repartition: the record is serialised, written back to Kafka, and read again by the next sub-topology. That is a full network round trip and a full disk write per record per boundary, and it is the largest single cost in most Streams applications. It happens because a key changed, which is what \`selectKey\`, \`map\`, \`groupBy\` and a join on a different key all do.`,
      "If a boundary is not needed, use `mapValues` or `flatMapValues` instead of `map`, which tell Streams the key is unchanged and avoid the repartition entirely.",
      undefined,
      repartitionTopics.size > 0 ? [...repartitionTopics].join("\n") : undefined,
    ));
  }

  // Task count, which is the parallelism ceiling.
  const sourceTopics = new Set<string>();
  for (const node of topology.nodes) {
    if (node.kind === "source") for (const t of node.topics) sourceTopics.add(t);
  }
  findings.push(finding(
    "KST002", "info", "reliability",
    `Parallelism is capped at ${subCount} sub-topolog${subCount === 1 ? "y" : "ies"} times the partition count`,
    "(topology)",
    `Streams creates one task per sub-topology per partition, and a task is the unit of assignment, so the total task count is the hard ceiling on how many threads can do useful work. Instances beyond that number sit idle holding no tasks at all.`,
    `Count the partitions on ${[...sourceTopics].slice(0, 3).map((t) => `\`${t}\``).join(", ")}${sourceTopics.size > 3 ? " and the rest" : ""} and multiply by ${subCount}. Size the instance count and \`num.stream.threads\` against that, not above it.`,
  ));

  // State stores, which mean changelog topics.
  const stores = new Map<string, string[]>();
  for (const node of topology.nodes) {
    for (const store of node.stores) {
      if (!stores.has(store)) stores.set(store, []);
      stores.get(store)!.push(node.name);
    }
  }
  if (stores.size > 0) {
    findings.push(finding(
      "KST003", "medium", "reliability",
      `${stores.size} state store${stores.size === 1 ? "" : "s"}, so ${stores.size === 1 ? "a changelog topic exists" : "changelog topics exist"} unless logging was disabled`,
      "(topology)",
      "Every state store is backed by a compacted changelog topic by default. That is broker disk proportional to the state, and it is what has to be replayed to rebuild the store when a task moves, which is where long rebalance stalls come from.",
      "Set a bounded retention on windowed stores, and consider `Materialized.withLoggingDisabled()` only where the state can genuinely be rebuilt from the source topic. Standby replicas (`num.standby.replicas`) cut the restore time rather than the disk.",
      undefined,
      [...stores.entries()].map(([store, owners]) => `${store}  used by ${owners.join(", ")}`).join("\n"),
    ));
  }

  // Consistency of the two arrow directions, which is how a hand-edited
  // description gives itself away.
  for (const node of topology.nodes) {
    for (const successor of node.successors) {
      const target = byName.get(successor);
      if (!target) {
        findings.push(finding(
          "KST004", "high", "validity",
          `\`${node.name}\` points at \`${successor}\`, which is not in this description`,
          node.name,
          "Every name after `-->` must be a node declared somewhere in the topology. A missing one means the description was truncated or edited.",
          "Paste the whole output of `topology.describe()`, including every sub-topology.",
          node.line,
        ));
        continue;
      }
      if (!target.predecessors.includes(node.name)) {
        findings.push(finding(
          "KST005", "medium", "validity",
          `\`${node.name}\` lists \`${successor}\` as a successor, but \`${successor}\` does not list it back`,
          node.name,
          "Streams prints both directions and they always agree, so a disagreement means this text was edited by hand and is not what the application is running.",
          "Re-copy the description from the application's own log rather than from a document.",
          node.line,
        ));
      }
    }
  }

  // A processor with no successors and no sink downstream drops records.
  for (const node of topology.nodes) {
    if (node.kind !== "processor") continue;
    if (node.successors.length === 0) {
      findings.push(finding(
        "KST006", "medium", "reliability",
        `\`${node.name}\` has no successors, so records reaching it go nowhere`,
        node.name,
        "A processor with no downstream node is a terminal operation. That is correct for a `foreach` or a `peek` at the end of a branch, and it is a dropped branch if it was not meant to be.",
        "Check that this branch was meant to terminate. If it feeds an external system through a custom processor, that is invisible here and is fine.",
        node.line,
      ));
    }
  }

  // Sources reading an internal topic are the second half of a repartition.
  for (const node of topology.nodes) {
    if (node.kind !== "source") continue;
    for (const topic of node.topics) {
      if (!isInternalTopic(topic)) continue;
      findings.push(finding(
        "KST007", "info", "cost",
        `\`${node.name}\` reads \`${topic}\`, which Streams created`,
        node.name,
        "This is the read side of a repartition or a changelog restore. It is not a topic anybody declared, and its partition count is fixed to match the input at creation time.",
        "Nothing to fix. Deleting this topic by hand while the application is stopped is what `kafka-streams-application-reset` does, and doing it any other way loses data.",
        node.line,
      ));
    }
  }

  return findings;
};

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

/**
 * A topology as a graph.
 *
 * Topics are drawn as nodes rather than as edge labels. That is deliberate: a
 * repartition topic sitting between two sub-topologies is the most important
 * thing in the picture, and an edge label makes it look like an annotation
 * rather than a round trip through the broker.
 */
export const topologyGraph = (topology: Topology): DiagramGraph => {
  const nodes: DiagramGraphNode[] = [];
  const edges: DiagramGraphEdge[] = [];
  const seenTopics = new Set<string>();

  const topicNode = (topic: string): string => {
    const id = `topic:${topic}`;
    if (!seenTopics.has(topic)) {
      seenTopics.add(topic);
      nodes.push({
        id,
        label: topic,
        sublabel: isInternalTopic(topic) ? "internal" : "topic",
        tone: isInternalTopic(topic) ? "violet" : "emerald",
        shape: "round",
        title: isInternalTopic(topic)
          ? `${topic}\nCreated by Streams. A repartition or changelog topic.`
          : `${topic}\nA topic your application declared.`,
      });
    }
    return id;
  };

  for (const node of topology.nodes) {
    const storeNote = node.stores.length > 0 ? `stores: ${node.stores.join(", ")}` : undefined;
    nodes.push({
      id: node.name,
      label: shortName(node.name),
      sublabel: node.kind === "processor" ? storeNote : node.kind,
      tone: node.kind === "source" ? "sky" : node.kind === "sink" ? "brand" : "free",
      shape: node.kind === "processor" ? "box" : "round",
      title: `${node.name}\nsub-topology ${node.subTopology}${storeNote ? `\n${storeNote}` : ""}`,
    });

    for (const store of node.stores) {
      const id = `store:${store}`;
      if (!seenTopics.has(id)) {
        seenTopics.add(id);
        nodes.push({
          id,
          label: store,
          sublabel: "state store",
          tone: "violet",
          shape: "store",
          title: `${store}\nBacked by a changelog topic unless logging was disabled.`,
        });
      }
      edges.push({ from: node.name, to: id, dashed: true, title: `${node.name} reads and writes ${store}` });
    }
  }

  for (const node of topology.nodes) {
    if (node.kind === "source") {
      for (const topic of node.topics) {
        edges.push({ from: topicNode(topic), to: node.name });
      }
    }
    if (node.kind === "sink" && node.sinkTopic) {
      edges.push({ from: node.name, to: topicNode(node.sinkTopic) });
    }
    for (const successor of node.successors) {
      edges.push({ from: node.name, to: successor });
    }
  }

  const subCount = topology.subTopologies.length;

  return {
    nodes,
    edges,
    caption:
      subCount > 1
        ? `${topology.nodes.length} nodes across ${subCount} sub-topologies. Every violet topic between two sub-topologies is a full round trip through the broker.`
        : `${topology.nodes.length} nodes in one sub-topology, so no record is written back to Kafka in the middle of this pipeline.`,
    legend: [
      { label: "Source", tone: "sky" },
      { label: "Processor", tone: "free" },
      { label: "Sink", tone: "brand" },
      { label: "Your topic", tone: "emerald" },
      { label: "Internal topic or store", tone: "violet" },
    ],
  };
};

/** `KSTREAM-FILTER-0000000001` is unreadable at node width. Trim the counter. */
const shortName = (name: string): string => {
  const trimmed = name.replace(/-0*\d+$/, "");
  return trimmed === "" ? name : trimmed;
};
