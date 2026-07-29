// Harness for the layered graph layout.
//
// A layout has no external oracle to check against: there is no "correct"
// picture the way there is a correct varint. What it does have is a set of
// **invariants that must hold for every input**, and those are what is asserted
// here rather than any particular set of coordinates:
//
//   1. **Every forward edge goes left to right.** `layer(to) > layer(from)` for
//      every edge that was not reversed. This is the whole point of layering and
//      it is the first thing a broken ranking breaks.
//   2. **Longest path, not shortest.** A node fed by a long chain and a short
//      one sits to the right of BOTH. Shortest-path layering puts it next to the
//      short one and draws the other edge backwards across the picture.
//   3. **Cycles terminate and are marked.** A graph with a cycle lays out, the
//      back edge is flagged, and the drawn direction is still the real one.
//   4. **Crossing reduction actually reduces crossings.** Asserted by counting
//      them against the declaration-order arrangement on a graph built to have
//      many. A heuristic that made things worse would otherwise pass silently.
//   5. **Determinism.** The same graph lays out identically every time, which is
//      what makes every assertion above meaningful.
//   6. **Nothing is lost.** Every declared node appears exactly once, and every
//      edge is either laid out, reported as dangling, or reported as a self
//      loop. An edge that simply vanished would be invisible in the picture.
//   7. **Hostile input.** Cycles, self loops, duplicates, disconnected pieces,
//      a 400-node chain, edges naming nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-diagram-graph.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/graph.mjs" \
//     && node "$TEMP/graph.mjs"

import {
  layoutGraph,
  MAX_GRAPH_NODES,
  type DiagramGraph,
  type DiagramGraphEdge,
  type GraphLayout,
} from "./diagram-graph";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

/** Build a graph from `"a>b c>d"` shorthand, nodes in first-seen order. */
const graphOf = (spec: string, extraNodes: string[] = []): DiagramGraph => {
  const edges: DiagramGraphEdge[] = [];
  const ids: string[] = [];
  const see = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const pair of spec.split(/\s+/).filter((p) => p !== "")) {
    const [from, to] = pair.split(">");
    see(from!);
    see(to!);
    edges.push({ from: from!, to: to! });
  }
  for (const id of extraNodes) see(id);
  return {
    nodes: ids.map((id) => ({ id, label: id, tone: "brand" as const })),
    edges,
    caption: "test",
  };
};

const layerOf = (layout: GraphLayout, id: string): number =>
  layout.nodes.find((n) => n.node.id === id)?.layer ?? -1;

// ---------------------------------------------------------------------------
// 1. Every forward edge goes left to right
// ---------------------------------------------------------------------------

const FORWARD_CASES = [
  "a>b",
  "a>b b>c c>d",
  "a>b a>c b>d c>d",
  "a>c b>c c>d c>e",
  "a>b a>c a>d b>e c>e d>e",
  "s>t s>u t>v u>v v>w",
  "a>b c>d e>f",
  "a>b b>c a>c",
  "a>e a>b b>c c>d d>e",
];

for (const spec of FORWARD_CASES) {
  const graph = graphOf(spec);
  const layout = layoutGraph(graph);
  const bad = layout.edges
    .filter((e) => !e.back)
    .filter((e) => layerOf(layout, e.edge.to) <= layerOf(layout, e.edge.from));
  check(
    `every forward edge advances a layer: ${spec}`,
    bad.length === 0,
    bad.map((e) => `${e.edge.from}->${e.edge.to}`).join(", "),
  );
}

// ---------------------------------------------------------------------------
// 2. Longest path, not shortest
// ---------------------------------------------------------------------------

{
  // `e` is reachable from `a` directly and through a four-hop chain. Longest
  // path puts it at layer 4; shortest path would put it at layer 1 and draw the
  // chain's last edge backwards.
  const layout = layoutGraph(graphOf("a>e a>b b>c c>d d>e"));
  same("a is the source", layerOf(layout, "a"), 0);
  same("the chain lays out in order", layerOf(layout, "d"), 3);
  same("and the shared sink sits past the LONGEST path", layerOf(layout, "e"), 4);
  check(
    "so the direct edge still runs forwards",
    layerOf(layout, "e") > layerOf(layout, "a"),
  );
}

{
  const layout = layoutGraph(graphOf("a>b a>c a>d b>e c>e d>e"));
  same("a diamond's sink is one past its widest layer", layerOf(layout, "e"), 2);
}

// ---------------------------------------------------------------------------
// 3. Cycles
// ---------------------------------------------------------------------------

{
  const layout = layoutGraph(graphOf("a>b b>c c>a"));
  same("a three-cycle still lays out every node", layout.nodes.length, 3);
  same("exactly one edge is marked as a back edge", layout.edges.filter((e) => e.back).length, 1);
  check("and every node got a distinct layer", new Set(layout.nodes.map((n) => n.layer)).size === 3);
}
{
  const layout = layoutGraph(graphOf("a>b b>a"));
  same("a two-cycle lays out", layout.nodes.length, 2);
  same("with one back edge", layout.edges.filter((e) => e.back).length, 1);
}
{
  // A Streams repartition loop: the cycle is real and the picture must still
  // show the true direction of the edge that closes it.
  const layout = layoutGraph(graphOf("src>proc proc>repart repart>proc proc>sink"));
  same("a repartition loop lays out", layout.nodes.length, 4);
  const back = layout.edges.find((e) => e.back);
  check("the back edge is identified", back !== undefined);
  check(
    "and it still names the real direction",
    back !== undefined && back.edge.from === "repart" && back.edge.to === "proc",
    back ? `${back.edge.from}->${back.edge.to}` : "",
  );
}
{
  // Two independent cycles must both be broken, not just the first one found.
  const layout = layoutGraph(graphOf("a>b b>a c>d d>c"));
  same("two separate cycles are both broken", layout.edges.filter((e) => e.back).length, 2);
  same("and all four nodes are placed", layout.nodes.length, 4);
}

// ---------------------------------------------------------------------------
// 4. Crossing reduction actually reduces crossings
// ---------------------------------------------------------------------------

/** Count crossings for a given per-layer ordering, independent of the engine. */
const crossingsFor = (layout: GraphLayout, graph: DiagramGraph): number => {
  const pos = new Map(layout.nodes.map((n) => [n.node.id, { layer: n.layer, order: n.order }]));
  let total = 0;
  const byLayerPair = new Map<number, Array<[number, number]>>();
  for (const edge of graph.edges) {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b || b.layer !== a.layer + 1) continue;
    if (!byLayerPair.has(a.layer)) byLayerPair.set(a.layer, []);
    byLayerPair.get(a.layer)!.push([a.order, b.order]);
  }
  for (const pairs of byLayerPair.values()) {
    for (let i = 0; i < pairs.length; i++) {
      for (let j = i + 1; j < pairs.length; j++) {
        const [a1, b1] = pairs[i]!;
        const [a2, b2] = pairs[j]!;
        if ((a1 - a2) * (b1 - b2) < 0) total += 1;
      }
    }
  }
  return total;
};

{
  // A deliberately tangled bipartite graph: declared so that the natural order
  // crosses a great deal.
  const graph: DiagramGraph = {
    nodes: [
      ...["a1", "a2", "a3", "a4", "a5"].map((id) => ({ id, label: id, tone: "brand" as const })),
      ...["b1", "b2", "b3", "b4", "b5"].map((id) => ({ id, label: id, tone: "sky" as const })),
    ],
    edges: [
      { from: "a1", to: "b5" }, { from: "a2", to: "b4" }, { from: "a3", to: "b3" },
      { from: "a4", to: "b2" }, { from: "a5", to: "b1" },
    ],
    caption: "t",
  };
  const layout = layoutGraph(graph);
  same("the reversed bipartite graph is untangled completely", layout.crossings, 0);
  same("and the independent count agrees", crossingsFor(layout, graph), 0);
}

{
  // A harder one where zero is not achievable, so the assertion is that the
  // result beats the declaration order rather than that it is perfect.
  const graph: DiagramGraph = {
    nodes: [
      ...["a1", "a2", "a3", "a4"].map((id) => ({ id, label: id, tone: "brand" as const })),
      ...["b1", "b2", "b3", "b4"].map((id) => ({ id, label: id, tone: "sky" as const })),
    ],
    edges: [
      { from: "a1", to: "b3" }, { from: "a1", to: "b4" },
      { from: "a2", to: "b1" }, { from: "a2", to: "b4" },
      { from: "a3", to: "b2" }, { from: "a3", to: "b3" },
      { from: "a4", to: "b1" }, { from: "a4", to: "b2" },
    ],
    caption: "t",
  };

  // Crossings if the nodes simply sat in declaration order.
  const naive = (() => {
    const order = new Map<string, number>();
    ["a1", "a2", "a3", "a4"].forEach((id, i) => order.set(id, i));
    ["b1", "b2", "b3", "b4"].forEach((id, i) => order.set(id, i));
    let total = 0;
    for (let i = 0; i < graph.edges.length; i++) {
      for (let j = i + 1; j < graph.edges.length; j++) {
        const e = graph.edges[i]!;
        const f = graph.edges[j]!;
        const d1 = order.get(e.from)! - order.get(f.from)!;
        const d2 = order.get(e.to)! - order.get(f.to)!;
        if (d1 * d2 < 0) total += 1;
      }
    }
    return total;
  })();

  const layout = layoutGraph(graph);
  check(
    "crossing reduction improves on declaration order",
    layout.crossings < naive,
    `heuristic ${layout.crossings}, declaration order ${naive}`,
  );
  check("and it never reports a negative count", layout.crossings >= 0);
}

// ---------------------------------------------------------------------------
// 5. Determinism
// ---------------------------------------------------------------------------

{
  const spec = "a>b a>c b>d c>d d>e a>e c>f f>e";
  const first = JSON.stringify(layoutGraph(graphOf(spec)));
  let identical = 0;
  for (let i = 0; i < 5; i++) {
    if (JSON.stringify(layoutGraph(graphOf(spec))) === first) identical += 1;
  }
  same("the same graph lays out identically every time", identical, 5);
}

// ---------------------------------------------------------------------------
// 6. Nothing is lost
// ---------------------------------------------------------------------------

const CONSERVATION = [
  "a>b b>c c>d",
  "a>b a>c a>d",
  "a>b c>d e>f",
  "a>b b>c c>a",
  "a>e a>b b>c c>d d>e",
];

for (const spec of CONSERVATION) {
  const graph = graphOf(spec);
  const layout = layoutGraph(graph);
  same(`every node appears once: ${spec}`, layout.nodes.length, graph.nodes.length);
  same(
    `no node appears twice: ${spec}`,
    new Set(layout.nodes.map((n) => n.node.id)).size,
    graph.nodes.length,
  );
  same(
    `every edge is accounted for: ${spec}`,
    layout.edges.length + layout.dangling.length + layout.selfLoops.length,
    graph.edges.length,
  );
}

{
  // Every laid-out edge must carry a polyline with at least its two endpoints,
  // or it is drawn as nothing at all.
  const layout = layoutGraph(graphOf("a>e a>b b>c c>d d>e"));
  const short = layout.edges.filter((e) => e.points.length < 2);
  same("every edge has a drawable path", short.length, 0);

  // The long edge spans four layers, so it must have picked up virtual points
  // rather than being drawn straight through the intervening nodes.
  const long = layout.edges.find((e) => e.edge.from === "a" && e.edge.to === "e")!;
  check(
    "an edge spanning four layers routes through virtual nodes",
    long.points.length > 2,
    `only ${long.points.length} points`,
  );
  same("and it has one point per layer it crosses", long.points.length, 5);
}

{
  const layout = layoutGraph(graphOf("a>b"));
  const shortEdge = layout.edges[0]!;
  const a = layout.nodes.find((n) => n.node.id === "a")!;
  const b = layout.nodes.find((n) => n.node.id === "b")!;
  same("an adjacent edge has exactly two points", shortEdge.points.length, 2);
  check("running left to right", shortEdge.points[0]!.x < shortEdge.points[1]!.x);

  // Anchored to the node borders, not to their origins. A mutation moving the
  // start to the source's left edge survived "runs left to right", because the
  // target is further right either way, and the drawn line would have started
  // inside the source box.
  same("the edge starts at the source's RIGHT border", shortEdge.points[0]!.x, a.x + a.width);
  same("and ends at the target's LEFT border", shortEdge.points[1]!.x, b.x);
  same("leaving from the source's vertical centre", shortEdge.points[0]!.y, a.y + a.height / 2);
}

{
  // A back edge is reversed for layering and must be flipped back for drawing,
  // or the arrowhead points the wrong way. A mutation dropping the flip survived
  // the cycle checks above, because those only looked at the origin edge.
  const layout = layoutGraph(graphOf("src>proc proc>repart repart>proc proc>sink"));
  const back = layout.edges.find((e) => e.back)!;
  const from = layout.nodes.find((n) => n.node.id === back.edge.from)!;
  const to = layout.nodes.find((n) => n.node.id === back.edge.to)!;

  check(
    "a back edge is drawn from its real source",
    Math.abs(back.points[0]!.x - (from.x + from.width)) < 0.001 || Math.abs(back.points[0]!.x - from.x) < 0.001,
    `starts at x=${back.points[0]!.x}, node spans ${from.x}..${from.x + from.width}`,
  );
  // The decisive part: `repart` sits to the RIGHT of `proc`, so the drawn line
  // must run right to left. Without the flip it would run left to right.
  check(
    "and it runs backwards across the picture, which is what makes it a back edge",
    back.points[0]!.x > back.points[back.points.length - 1]!.x,
    `from x=${back.points[0]!.x} to x=${back.points[back.points.length - 1]!.x}; layers ${from.layer} -> ${to.layer}`,
  );
}

{
  // The reported crossing count must describe the ordering actually returned.
  // A pass that kept one ordering and reported another's score would leave the
  // picture and the number disagreeing.
  for (const spec of ["a>c b>c c>d c>e", "a>b a>c b>d c>d", "a>x b>y c>z"]) {
    const graph = graphOf(spec);
    const layout = layoutGraph(graph);
    same(
      `the reported crossing count matches the returned ordering: ${spec}`,
      layout.crossings,
      crossingsFor(layout, graph),
    );
  }
}

// ---------------------------------------------------------------------------
// 7. Dangling edges, self loops and duplicates
// ---------------------------------------------------------------------------

{
  const graph: DiagramGraph = {
    nodes: [{ id: "a", label: "a", tone: "brand" }],
    edges: [{ from: "a", to: "ghost" }, { from: "ghost", to: "a" }],
    caption: "t",
  };
  const layout = layoutGraph(graph);
  same("edges naming an undeclared node are reported", layout.dangling.length, 2);
  same("and none of them is drawn", layout.edges.length, 0);
  same("while the real node is still placed", layout.nodes.length, 1);
}
{
  const graph: DiagramGraph = {
    nodes: [{ id: "a", label: "a", tone: "brand" }, { id: "b", label: "b", tone: "brand" }],
    edges: [{ from: "a", to: "a" }, { from: "a", to: "b" }],
    caption: "t",
  };
  const layout = layoutGraph(graph);
  same("a self loop is reported separately", layout.selfLoops.length, 1);
  same("and does not become a layer", layout.layerCount, 2);
  same("the ordinary edge is unaffected", layout.edges.length, 1);
}
{
  const graph: DiagramGraph = {
    nodes: [
      { id: "a", label: "first", tone: "brand" },
      { id: "a", label: "duplicate", tone: "sky" },
      { id: "b", label: "b", tone: "brand" },
    ],
    edges: [{ from: "a", to: "b" }],
    caption: "t",
  };
  const layout = layoutGraph(graph);
  same("a duplicate id is collapsed to one node", layout.nodes.length, 2);
  same("keeping the first declaration", layout.nodes.find((n) => n.node.id === "a")!.node.label, "first");
}

// ---------------------------------------------------------------------------
// 8. Geometry sanity
// ---------------------------------------------------------------------------

{
  const layout = layoutGraph(graphOf("a>b b>c"));
  const xs = layout.nodes.map((n) => n.x);
  check("layers are at increasing x", xs[0]! < xs[1]! && xs[1]! < xs[2]!, xs.join(", "));
  check("the canvas is wide enough for the last node", layout.width >= Math.max(...layout.nodes.map((n) => n.x + n.width)));
  check("and tall enough for the lowest", layout.height >= Math.max(...layout.nodes.map((n) => n.y + n.height)));
  check("every node has a positive size", layout.nodes.every((n) => n.width > 0 && n.height > 0));
}
{
  // Nodes in one layer must not overlap vertically, which is the one geometric
  // error that makes a picture actively misleading rather than merely ugly.
  const layout = layoutGraph(graphOf("a>b a>c a>d a>e a>f"));
  const layerOne = layout.nodes.filter((n) => n.layer === 1).sort((p, q) => p.y - q.y);
  let overlaps = 0;
  for (let i = 1; i < layerOne.length; i++) {
    if (layerOne[i]!.y < layerOne[i - 1]!.y + layerOne[i - 1]!.height) overlaps += 1;
  }
  same("no two nodes in a layer overlap", overlaps, 0);
  same("and all five siblings are in that layer", layerOne.length, 5);
}
{
  // Layers of different sizes are centred against each other rather than all
  // starting at the top.
  const layout = layoutGraph(graphOf("a>b a>c a>d b>z c>z d>z"));
  const a = layout.nodes.find((n) => n.node.id === "a")!;
  const middle = layout.nodes.filter((n) => n.layer === 1);
  const middleCentre = (Math.min(...middle.map((n) => n.y)) + Math.max(...middle.map((n) => n.y + n.height))) / 2;
  check(
    "a one-node layer is centred against a three-node one",
    Math.abs(a.y + a.height / 2 - middleCentre) < 1.5,
    `source centre ${a.y + a.height / 2}, layer centre ${middleCentre}`,
  );
}

// ---------------------------------------------------------------------------
// 9. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE: DiagramGraph[] = [
  { nodes: [], edges: [], caption: "" },
  { nodes: [], edges: [{ from: "a", to: "b" }], caption: "" },
  { nodes: [{ id: "a", label: "", tone: "brand" }], edges: [], caption: "" },
  { nodes: [{ id: "a", label: "a", tone: "brand" }], edges: [{ from: "a", to: "a" }], caption: "" },
  graphOf("a>b b>c c>a a>c c>b b>a"),
  {
    // A long chain, which is the shape that blows a recursive cycle-breaker.
    nodes: Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, tone: "brand" as const })),
    edges: Array.from({ length: 299 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })),
    caption: "",
  },
  {
    // Past the cap: must refuse to lay out rather than take quadratic time.
    nodes: Array.from({ length: MAX_GRAPH_NODES + 10 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, tone: "brand" as const })),
    edges: [],
    caption: "",
  },
  {
    // A complete graph on 12 nodes: every pair, both directions.
    nodes: Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, tone: "brand" as const })),
    edges: Array.from({ length: 12 }, (_, i) =>
      Array.from({ length: 12 }, (_, j) => ({ from: `n${i}`, to: `n${j}` })),
    ).flat(),
    caption: "",
  },
];

let survived = 0;
for (const graph of HOSTILE) {
  try {
    const layout = layoutGraph(graph);
    void layout.width;
    survived += 1;
  } catch (error) {
    failures.push(`hostile graph threw: ${graph.nodes.length} nodes\n       ${String(error)}`);
  }
}
same("every hostile graph lays out without throwing", survived, HOSTILE.length);

{
  const long = layoutGraph(HOSTILE[5]!);
  same("a 300-node chain places every node", long.nodes.length, 300);
  same("in 300 layers", long.layerCount, 300);
}
{
  const oversized = layoutGraph(HOSTILE[6]!);
  same("a graph past the cap lays out nothing", oversized.nodes.length, 0);
  check("and says so with a zero canvas", oversized.width === 0 && oversized.height === 0);
}
{
  const complete = layoutGraph(HOSTILE[7]!);
  same("a complete graph still places every node", complete.nodes.length, 12);
  check("with its self loops separated out", complete.selfLoops.length === 12);
}

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} diagram graph checks passed`
    : `${pass}/${pass + failures.length} diagram graph checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
