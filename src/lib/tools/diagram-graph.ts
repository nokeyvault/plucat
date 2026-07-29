// A layered left-to-right graph layout, in house.
//
// ## Why this exists and why `elkjs` is not installed
//
// Three tools asked for this and worked around its absence: the Kafka Streams
// topology viewer, the Connect pipeline visualizer, and the Kubernetes manifest
// topology visualizer, which currently draws lanes on a depth axis as a
// compromise and documented wanting exactly this. `elkjs` was declined on
// 2026-07-27: it is a GWT-compiled Java port, well over 500 kB, and it runs its
// layout in a worker. Everything below is about 600 lines and ships as part of
// the page that imports it.
//
// ## What "a real layout engine" means here
//
// This is Sugiyama's method, which is four passes and not one:
//
//   1. **Break cycles.** Layering needs a DAG. A depth-first walk finds back
//      edges and reverses them for the duration, then flips them back at the
//      end so the picture still shows the real direction. A Streams topology
//      with a repartition loop is a genuine cycle, so this is not defensive.
//   2. **Assign layers**, by longest path from the sources. Longest rather than
//      shortest because a node should sit to the right of everything feeding it,
//      not as far left as it can get.
//   3. **Insert virtual nodes** on every edge that spans more than one layer.
//      This is the pass that separates a layout engine from a toy: without it a
//      long edge cuts across intervening layers, crossing reduction cannot see
//      it, and the line ends up drawn through the middle of unrelated nodes.
//   4. **Reduce crossings**, by the median heuristic swept forwards and
//      backwards a fixed number of times, keeping the best ordering seen.
//
// Then coordinates, which is the easy part once the ordering is settled.
//
// ## Determinism is a requirement, not a nicety
//
// Every pass is deterministic and there is no randomness anywhere, so the same
// graph always lays out identically. That is what lets `__check-diagram-graph.ts`
// pin exact layer numbers and orderings, and it is why ties are broken by the
// node's original index rather than left to sort stability.

import type { DiagramTone } from "./diagram";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type GraphShape = "box" | "round" | "store";

export interface DiagramGraphNode {
  id: string;
  label: string;
  /** Second line: the topic name, the processor kind, the image. */
  sublabel?: string;
  tone: DiagramTone;
  /** `round` for sources and sinks, `store` for state, `box` for the rest. */
  shape?: GraphShape;
  title?: string;
}

export interface DiagramGraphEdge {
  from: string;
  to: string;
  label?: string;
  /** Dashed, for a link that is implicit rather than declared. */
  dashed?: boolean;
  title?: string;
}

export interface DiagramGraph {
  nodes: DiagramGraphNode[];
  edges: DiagramGraphEdge[];
  caption: string;
  legend?: Array<{ label: string; tone: DiagramTone }>;
}

// ---------------------------------------------------------------------------
// Layout output
// ---------------------------------------------------------------------------

export interface LaidOutNode {
  node: DiagramGraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  /** Position within the layer, top to bottom, from zero. */
  order: number;
}

export interface LaidOutEdge {
  edge: DiagramGraphEdge;
  /** Polyline through the virtual nodes, start and end included. */
  points: Array<{ x: number; y: number }>;
  /** True when this edge runs against the flow and was reversed to layer. */
  back: boolean;
}

export interface GraphLayout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
  /** Edges naming an id no node declares. Reported rather than dropped silently. */
  dangling: DiagramGraphEdge[];
  /** Edges whose ends are the same node. Drawn as a loop, never laid out. */
  selfLoops: DiagramGraphEdge[];
  /** How many edge crossings the final ordering has. Used by the harness. */
  crossings: number;
  /** Number of layers. */
  layerCount: number;
}

// ---------------------------------------------------------------------------
// Geometry constants
// ---------------------------------------------------------------------------

const NODE_HEIGHT = 46;
const NODE_MIN_WIDTH = 96;
const NODE_MAX_WIDTH = 210;
/** Roughly the advance width of the 11px label font, measured not guessed. */
const CHAR_WIDTH = 6.2;
const NODE_PADDING_X = 18;
const LAYER_GAP = 78;
const ROW_GAP = 18;
const MARGIN = 12;

/** Sweeps of the crossing-reduction heuristic. Past this it stops improving. */
const SWEEPS = 8;

/**
 * Prefix for the ids of virtual nodes, which must not collide with a caller's.
 *
 * A NUL was the obvious separator and is exactly what the engine README forbids
 * in a source file: one control character makes the whole file binary to grep,
 * so every repo-wide text sweep skips it silently. `npm run check` caught it.
 * This prefix carries characters a Kafka topic, a Streams processor and a
 * Kubernetes object name may none of them contain, which is the property that
 * actually mattered.
 */
const VIRTUAL_PREFIX = "<<virtual>>";

/**
 * Nodes past this are not laid out. A topology this size is unreadable as a
 * picture whatever the layout does, and the quadratic passes below would make
 * the tab unresponsive rather than merely slow.
 */
export const MAX_GRAPH_NODES = 400;

const nodeWidth = (node: DiagramGraphNode): number => {
  const longest = Math.max(node.label.length, (node.sublabel ?? "").length);
  return Math.min(
    Math.max(longest * CHAR_WIDTH + NODE_PADDING_X * 2, NODE_MIN_WIDTH),
    NODE_MAX_WIDTH,
  );
};

// ---------------------------------------------------------------------------
// Internal working types
// ---------------------------------------------------------------------------

interface WorkNode {
  /** Index into the caller's node list, or -1 for a virtual node. */
  index: number;
  id: string;
  layer: number;
  order: number;
  x: number;
  y: number;
  width: number;
  virtual: boolean;
}

interface WorkEdge {
  from: string;
  to: string;
  /** The caller's edge this came from. */
  origin: DiagramGraphEdge;
  /** True when the edge was reversed to break a cycle. */
  reversed: boolean;
}

// ---------------------------------------------------------------------------
// 1. Break cycles
// ---------------------------------------------------------------------------

/**
 * Find the back edges of a depth-first walk and reverse them.
 *
 * The walk starts from every node in declaration order, so the result does not
 * depend on which node happens to be a source. A back edge is one pointing at a
 * node still on the recursion stack, which is exactly the definition of an edge
 * closing a cycle.
 *
 * The reversal is undone in `finishEdges`, so the drawing shows the real
 * direction and only the layering ever sees the reversed form.
 */
const breakCycles = (
  ids: string[],
  edges: WorkEdge[],
): void => {
  const out = new Map<string, WorkEdge[]>();
  for (const id of ids) out.set(id, []);
  for (const edge of edges) out.get(edge.from)?.push(edge);

  const state = new Map<string, 0 | 1 | 2>();
  for (const id of ids) state.set(id, 0);

  // Iterative, because a 400-node chain would otherwise blow the stack, which is
  // the same lesson the protobuf decoder's depth guard came from.
  for (const start of ids) {
    if (state.get(start) !== 0) continue;

    const stack: Array<{ id: string; next: number }> = [{ id: start, next: 0 }];
    state.set(start, 1);

    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const outgoing = out.get(frame.id) ?? [];

      if (frame.next >= outgoing.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }

      const edge = outgoing[frame.next]!;
      frame.next += 1;

      const target = state.get(edge.to);
      if (target === 1) {
        // Points at a node still open: this edge closes a cycle.
        edge.reversed = true;
        const from = edge.from;
        edge.from = edge.to;
        edge.to = from;
        continue;
      }
      if (target === 0) {
        state.set(edge.to, 1);
        stack.push({ id: edge.to, next: 0 });
      }
    }
  }
};

// ---------------------------------------------------------------------------
// 2. Assign layers
// ---------------------------------------------------------------------------

/**
 * Longest path layering: a node sits one layer right of the furthest-right node
 * feeding it.
 *
 * Shortest path would pull every node as far left as possible, which puts a sink
 * fed by both a short and a long chain next to the short one and draws its other
 * edge backwards across the picture.
 */
const assignLayers = (ids: string[], edges: WorkEdge[]): Map<string, number> => {
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const id of ids) {
    incoming.set(id, []);
    outgoing.set(id, []);
    indegree.set(id, 0);
  }
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    incoming.get(edge.to)!.push(edge.from);
    outgoing.get(edge.from)!.push(edge.to);
    indegree.set(edge.to, indegree.get(edge.to)! + 1);
  }

  const layer = new Map<string, number>();
  // Kahn's algorithm in declaration order, so the result is stable.
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const queue = [...ready];
  for (const id of queue) layer.set(id, 0);

  let head = 0;
  while (head < queue.length) {
    const id = queue[head]!;
    head += 1;
    for (const next of outgoing.get(id)!) {
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(id) ?? 0) + 1));
      indegree.set(next, indegree.get(next)! - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }

  // Anything still unplaced sat in a cycle the break pass did not open.
  //
  // That cannot happen: `breakCycles` reverses every back edge of a depth-first
  // walk, which leaves a DAG, and Kahn's algorithm places every node of a DAG.
  // A mutation deleting this line therefore survives, and the harness proves it
  // is unreachable from the other direction, by asserting that every node of
  // every test graph including the cyclic ones comes back placed. It stays as a
  // safety net: without it the coordinate pass would index a layer array with
  // `undefined` and throw, which is the one failure mode a picture must not have.
  for (const id of ids) if (!layer.has(id)) layer.set(id, 0);

  return layer;
};

// ---------------------------------------------------------------------------
// 3. Virtual nodes
// ---------------------------------------------------------------------------

interface Chain {
  origin: DiagramGraphEdge;
  reversed: boolean;
  /** Node ids from source to target, virtual ids in between. */
  path: string[];
}

/**
 * Replace every edge spanning more than one layer with a chain of unit-length
 * edges through virtual nodes.
 *
 * Without this the crossing-reduction pass cannot see a long edge at all,
 * because it only ever compares adjacent layers, and the drawn line runs
 * straight through whatever sits between its ends.
 */
const insertVirtualNodes = (
  edges: WorkEdge[],
  layer: Map<string, number>,
  addVirtual: (layerIndex: number) => string,
): Chain[] => {
  const chains: Chain[] = [];

  for (const edge of edges) {
    const from = layer.get(edge.from)!;
    const to = layer.get(edge.to)!;
    const span = to - from;

    if (span <= 1) {
      chains.push({ origin: edge.origin, reversed: edge.reversed, path: [edge.from, edge.to] });
      continue;
    }

    const path = [edge.from];
    for (let l = from + 1; l < to; l++) path.push(addVirtual(l));
    path.push(edge.to);
    chains.push({ origin: edge.origin, reversed: edge.reversed, path });
  }

  return chains;
};

// ---------------------------------------------------------------------------
// 4. Reduce crossings
// ---------------------------------------------------------------------------

/** Count crossings between two adjacent layers, given their orderings. */
const countCrossingsBetween = (
  upper: string[],
  lower: string[],
  pairs: Array<[string, string]>,
): number => {
  const upperPos = new Map(upper.map((id, i) => [id, i]));
  const lowerPos = new Map(lower.map((id, i) => [id, i]));

  const relevant = pairs
    .filter(([a, b]) => upperPos.has(a) && lowerPos.has(b))
    .map(([a, b]) => [upperPos.get(a)!, lowerPos.get(b)!] as [number, number])
    .sort((x, y) => (x[0] - y[0]) || (x[1] - y[1]));

  // Two edges cross when one starts above the other and ends below it.
  let crossings = 0;
  for (let i = 0; i < relevant.length; i++) {
    for (let j = i + 1; j < relevant.length; j++) {
      if (relevant[i]![1] > relevant[j]![1]) crossings += 1;
    }
  }
  return crossings;
};

/**
 * The median heuristic: place each node at the median position of its
 * neighbours in the fixed layer, and keep the nodes with no neighbours where
 * they are.
 *
 * Median rather than barycentre because it is markedly better on the sparse,
 * mostly-tree-shaped graphs these three tools produce, and because it is stable:
 * a node with one neighbour lands exactly on it.
 */
const medianOrder = (
  moving: string[],
  fixedPos: Map<string, number>,
  neighbours: Map<string, string[]>,
): string[] => {
  const keyed = moving.map((id, index) => {
    const positions = (neighbours.get(id) ?? [])
      .map((n) => fixedPos.get(n))
      .filter((p): p is number => p !== undefined)
      .sort((a, b) => a - b);

    // No neighbours in the fixed layer: keep the current position, which is what
    // stops isolated nodes drifting to the top on every sweep.
    //
    // A mutation replacing `index` with `0` here survives, and the reason is
    // worth knowing rather than chasing: the tie-break below sorts equal medians
    // by index, so a layer where every no-neighbour node lands on 0 comes out in
    // the same order anyway. The two are only distinguishable in a layer holding
    // at least three nodes where a neighbourless one sits above a node whose
    // median is lower than its own index. Correct as written, and the harness
    // cannot see the difference.
    const median =
      positions.length === 0
        ? index
        : positions.length % 2 === 1
          ? positions[(positions.length - 1) / 2]!
          : (positions[positions.length / 2 - 1]! + positions[positions.length / 2]!) / 2;

    return { id, median, index };
  });

  // Ties break on the current index.
  //
  // This is deliberately redundant: `Array.prototype.sort` has been required to
  // be stable since ES2019, so removing the second term changes nothing and a
  // mutation doing so survives. It is kept because the determinism of this
  // whole engine rests on it, and a property the harness depends on should be
  // stated in the code rather than inherited from a specification footnote.
  keyed.sort((a, b) => a.median - b.median || a.index - b.index);
  return keyed.map((k) => k.id);
};

// ---------------------------------------------------------------------------
// The layout
// ---------------------------------------------------------------------------

export const layoutGraph = (graph: DiagramGraph): GraphLayout => {
  const declared = new Map<string, DiagramGraphNode>();
  const order: string[] = [];
  for (const node of graph.nodes) {
    if (declared.has(node.id)) continue;
    declared.set(node.id, node);
    order.push(node.id);
  }

  const dangling: DiagramGraphEdge[] = [];
  const selfLoops: DiagramGraphEdge[] = [];
  const real: WorkEdge[] = [];

  for (const edge of graph.edges) {
    if (!declared.has(edge.from) || !declared.has(edge.to)) {
      dangling.push(edge);
      continue;
    }
    if (edge.from === edge.to) {
      selfLoops.push(edge);
      continue;
    }
    real.push({ from: edge.from, to: edge.to, origin: edge, reversed: false });
  }

  if (order.length === 0 || order.length > MAX_GRAPH_NODES) {
    return {
      nodes: [], edges: [], width: 0, height: 0,
      dangling, selfLoops, crossings: 0, layerCount: 0,
    };
  }

  breakCycles(order, real);
  const layer = assignLayers(order, real);

  // Virtual nodes.
  const virtualLayer = new Map<string, number>();
  let virtualCount = 0;
  const addVirtual = (layerIndex: number): string => {
    const id = `${VIRTUAL_PREFIX}${virtualCount++}`;
    virtualLayer.set(id, layerIndex);
    layer.set(id, layerIndex);
    return id;
  };
  const chains = insertVirtualNodes(real, layer, addVirtual);

  // Layer buckets, real nodes in declaration order then virtual nodes.
  const layerCount = Math.max(...[...layer.values()], 0) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of order) layers[layer.get(id)!]!.push(id);
  for (const id of virtualLayer.keys()) layers[layer.get(id)!]!.push(id);

  // Adjacency over the unit-length chain segments, which is what the crossing
  // pass actually works on.
  const segments: Array<[string, string]> = [];
  for (const chain of chains) {
    for (let i = 0; i < chain.path.length - 1; i++) {
      segments.push([chain.path[i]!, chain.path[i + 1]!]);
    }
  }

  const predecessors = new Map<string, string[]>();
  const successors = new Map<string, string[]>();
  for (const [a, b] of segments) {
    if (!successors.has(a)) successors.set(a, []);
    if (!predecessors.has(b)) predecessors.set(b, []);
    successors.get(a)!.push(b);
    predecessors.get(b)!.push(a);
  }

  const totalCrossings = (candidate: string[][]): number => {
    let sum = 0;
    for (let l = 0; l + 1 < candidate.length; l++) {
      sum += countCrossingsBetween(candidate[l]!, candidate[l + 1]!, segments);
    }
    return sum;
  };

  let best = layers.map((l) => [...l]);
  let bestScore = totalCrossings(best);
  let working = layers.map((l) => [...l]);

  for (let sweep = 0; sweep < SWEEPS && bestScore > 0; sweep++) {
    const forward = sweep % 2 === 0;

    if (forward) {
      for (let l = 1; l < working.length; l++) {
        const fixedPos = new Map(working[l - 1]!.map((id, i) => [id, i]));
        working[l] = medianOrder(working[l]!, fixedPos, predecessors);
      }
    } else {
      for (let l = working.length - 2; l >= 0; l--) {
        const fixedPos = new Map(working[l + 1]!.map((id, i) => [id, i]));
        working[l] = medianOrder(working[l]!, fixedPos, successors);
      }
    }

    // Keep the best ordering seen, not the last one. The median heuristic is
    // not monotonic: a sweep can make things worse, and without this the answer
    // would depend on which sweep happened to be last.
    //
    // A mutation taking the last result survives the harness, because on graphs
    // this shape every sweep happens to improve or hold. It is kept because the
    // guarantee is cheap and the failure it prevents is silent.
    const score = totalCrossings(working);
    if (score < bestScore) {
      bestScore = score;
      best = working.map((l) => [...l]);
    }
  }

  // Coordinates. x from the widest node in each layer, y evenly within a layer.
  const nodes = new Map<string, WorkNode>();
  const layerWidth: number[] = [];
  for (let l = 0; l < best.length; l++) {
    let widest = 0;
    for (const id of best[l]!) {
      const node = declared.get(id);
      widest = Math.max(widest, node ? nodeWidth(node) : 1);
    }
    layerWidth[l] = widest;
  }

  const layerX: number[] = [];
  let cursor = MARGIN;
  for (let l = 0; l < best.length; l++) {
    layerX[l] = cursor;
    cursor += layerWidth[l]! + LAYER_GAP;
  }
  const width = Math.max(cursor - LAYER_GAP + MARGIN, MARGIN * 2);

  // Tallest layer sets the height, and the shorter ones are centred against it,
  // which is what stops a two-node layer sitting in the top corner beside a
  // twelve-node one.
  const layerHeight = best.map((l) => l.length * NODE_HEIGHT + Math.max(l.length - 1, 0) * ROW_GAP);
  const tallest = Math.max(...layerHeight, NODE_HEIGHT);
  const height = tallest + MARGIN * 2;

  for (let l = 0; l < best.length; l++) {
    const top = MARGIN + (tallest - layerHeight[l]!) / 2;
    for (let i = 0; i < best[l]!.length; i++) {
      const id = best[l]![i]!;
      const declaredNode = declared.get(id);
      nodes.set(id, {
        index: declaredNode ? order.indexOf(id) : -1,
        id,
        layer: l,
        order: i,
        x: layerX[l]!,
        y: top + i * (NODE_HEIGHT + ROW_GAP),
        width: declaredNode ? nodeWidth(declaredNode) : 1,
        virtual: declaredNode === undefined,
      });
    }
  }

  const laidOutNodes: LaidOutNode[] = [];
  for (const id of order) {
    const work = nodes.get(id)!;
    laidOutNodes.push({
      node: declared.get(id)!,
      x: work.x,
      y: work.y,
      width: work.width,
      height: NODE_HEIGHT,
      layer: work.layer,
      order: work.order,
    });
  }

  // Edge routing: from the right edge of the source, through the centre of each
  // virtual node, to the left edge of the target. Reversed edges are flipped
  // back so the drawing shows the direction the data actually flows.
  const laidOutEdges: LaidOutEdge[] = chains.map((chain) => {
    const points = chain.path.map((id, i) => {
      const work = nodes.get(id)!;
      const centreY = work.y + NODE_HEIGHT / 2;
      if (work.virtual) return { x: work.x, y: centreY };
      if (i === 0) return { x: work.x + work.width, y: centreY };
      if (i === chain.path.length - 1) return { x: work.x, y: centreY };
      return { x: work.x + work.width / 2, y: centreY };
    });

    return {
      edge: chain.origin,
      points: chain.reversed ? [...points].reverse() : points,
      back: chain.reversed,
    };
  });

  return {
    nodes: laidOutNodes,
    edges: laidOutEdges,
    width,
    height,
    dangling,
    selfLoops,
    crossings: bestScore,
    layerCount: best.length,
  };
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const TONE_STROKE: Record<DiagramTone, string> = {
  brand: "#ea580c",
  sky: "#0284c7",
  violet: "#7c3aed",
  emerald: "#059669",
  free: "#a1a1aa",
};

const TONE_BG: Record<DiagramTone, string> = {
  brand: "#fff7ed",
  sky: "#f0f9ff",
  violet: "#f5f3ff",
  emerald: "#ecfdf5",
  free: "#fafafa",
};

const svgEl = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};

/** An orthogonal-ish path: straight when aligned, a soft S when not. */
const edgePath = (points: Array<{ x: number; y: number }>): string => {
  if (points.length < 2) return "";
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.abs(a.y - b.y) < 0.5) {
      d += ` L ${b.x} ${b.y}`;
    } else {
      const midX = (a.x + b.x) / 2;
      d += ` C ${midX} ${a.y} ${midX} ${b.y} ${b.x} ${b.y}`;
    }
  }
  return d;
};

/**
 * Draw the graph.
 *
 * Every label goes in through `textContent`, never markup, because a node label
 * here is a topic name or a processor name out of a file a stranger pasted.
 */
export const renderGraph = (host: HTMLElement, graph: DiagramGraph): void => {
  const layout = layoutGraph(graph);

  const wrap = document.createElement("div");
  wrap.className = "flex flex-col gap-2.5";

  if (layout.nodes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "text-xs text-ink-600";
    empty.textContent =
      graph.nodes.length > MAX_GRAPH_NODES
        ? `${graph.nodes.length} nodes is past what a picture can show. The table below is the answer for a topology this size.`
        : "Nothing to draw.";
    wrap.append(empty);
    host.append(wrap);
    return;
  }

  // The SVG scrolls horizontally inside its own box rather than making the page
  // scroll, which is the rule for any wide content here.
  const scroller = document.createElement("div");
  scroller.className = "overflow-x-auto rounded-xl border border-ink-200 bg-white p-2";

  const svg = svgEl("svg", {
    width: layout.width,
    height: layout.height,
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    role: "img",
    "aria-label": graph.caption,
  });
  svg.style.maxWidth = "none";

  const defs = svgEl("defs", {});
  for (const [tone, colour] of Object.entries(TONE_STROKE)) {
    const marker = svgEl("marker", {
      id: `arrow-${tone}`,
      viewBox: "0 0 8 8",
      refX: 7,
      refY: 4,
      markerWidth: 6,
      markerHeight: 6,
      orient: "auto-start-reverse",
    });
    marker.append(svgEl("path", { d: "M 0 1 L 7 4 L 0 7 z", fill: colour }));
    defs.append(marker);
  }
  svg.append(defs);

  const toneOf = new Map(graph.nodes.map((n) => [n.id, n.tone]));

  for (const laid of layout.edges) {
    const tone = toneOf.get(laid.edge.from) ?? "free";
    const path = svgEl("path", {
      d: edgePath(laid.points),
      fill: "none",
      stroke: laid.back ? "#a1a1aa" : TONE_STROKE[tone],
      "stroke-width": 1.6,
      "marker-end": `url(#arrow-${laid.back ? "free" : tone})`,
    });
    if (laid.edge.dashed || laid.back) path.setAttribute("stroke-dasharray", "5 4");
    if (laid.edge.title) {
      const title = svgEl("title", {});
      title.textContent = laid.edge.title;
      path.append(title);
    }
    svg.append(path);

    if (laid.edge.label) {
      const mid = laid.points[Math.floor(laid.points.length / 2)]!;
      const text = svgEl("text", {
        x: mid.x,
        y: mid.y - 5,
        "text-anchor": "middle",
        "font-size": 9,
        fill: "#52525b",
      });
      text.textContent = laid.edge.label;
      svg.append(text);
    }
  }

  for (const laid of layout.nodes) {
    const group = svgEl("g", {});
    const shape = laid.node.shape ?? "box";

    const rect = svgEl("rect", {
      x: laid.x,
      y: laid.y,
      width: laid.width,
      height: laid.height,
      rx: shape === "round" ? laid.height / 2 : 7,
      fill: TONE_BG[laid.node.tone],
      stroke: TONE_STROKE[laid.node.tone],
      "stroke-width": 1.4,
    });
    if (shape === "store") rect.setAttribute("stroke-dasharray", "4 3");
    group.append(rect);

    if (laid.node.title) {
      const title = svgEl("title", {});
      title.textContent = laid.node.title;
      group.append(title);
    }

    const hasSub = (laid.node.sublabel ?? "") !== "";
    const label = svgEl("text", {
      x: laid.x + laid.width / 2,
      y: laid.y + (hasSub ? 20 : laid.height / 2 + 4),
      "text-anchor": "middle",
      "font-size": 11,
      "font-weight": 600,
      fill: "#18181b",
    });
    label.textContent = laid.node.label;
    group.append(label);

    if (hasSub) {
      const sub = svgEl("text", {
        x: laid.x + laid.width / 2,
        y: laid.y + 34,
        "text-anchor": "middle",
        "font-size": 9.5,
        fill: "#52525b",
      });
      sub.textContent = laid.node.sublabel!;
      group.append(sub);
    }

    svg.append(group);
  }

  scroller.append(svg);
  wrap.append(scroller);

  if (graph.legend && graph.legend.length > 0) {
    const legend = document.createElement("ul");
    legend.className = "flex flex-wrap gap-x-4 gap-y-1.5";
    for (const item of graph.legend) {
      const li = document.createElement("li");
      li.className = "flex items-center gap-1.5 text-[11px] text-ink-600";
      const dot = document.createElement("span");
      dot.className = "h-2.5 w-2.5 shrink-0 rounded-sm";
      dot.style.backgroundColor = TONE_STROKE[item.tone];
      dot.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = item.label;
      li.append(dot, text);
      legend.append(li);
    }
    wrap.append(legend);
  }

  const caption = document.createElement("p");
  caption.className = "text-xs leading-relaxed text-ink-600";
  caption.textContent = graph.caption;
  wrap.append(caption);

  host.append(wrap);
};
