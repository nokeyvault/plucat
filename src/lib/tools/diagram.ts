// Proportional bars, for the tools whose output is really a shape.
//
// A subnet plan printed as a table of ranges is correct and nearly unreadable:
// you cannot see that three tiers sit contiguously, or that 62% of the VPC is
// still free, without doing the arithmetic the tool just did for you. Drawn to
// scale, both are obvious at a glance.
//
// Deliberately not a charting library. These are flex boxes with percentage
// widths, which are responsive for free, weigh nothing, and keep the promise
// that these pages load instantly. If a diagram ever needs more than this, that
// is a reason to reconsider the diagram.
//
// Everything is built with createElement, same as the rest of the renderers.
//
// The one thing here that is not a bar is `Diagram.graph`, a layered node and
// edge picture. Its layout engine is a genuinely separate piece of work and
// lives in `diagram-graph.ts`.

import { renderGraph } from "./diagram-graph";

export type DiagramTone = "brand" | "sky" | "violet" | "emerald" | "free";

export interface DiagramSegment {
  label: string;
  /** Relative size. Blocks are drawn in proportion to the sum of all sizes. */
  size: number;
  tone: DiagramTone;
  /** Hairlines drawn inside the block, e.g. one per availability zone. */
  divisions?: number;
  /** Hover text, and what carries the detail when a block is too narrow. */
  title?: string;
}

/** One row of a shared-axis chart: a labelled lane with spans placed on it. */
export interface DiagramTrack {
  label: string;
  spans: Array<{
    /** Offset from the axis start, in the same units as the axis. */
    start: number;
    size: number;
    tone: DiagramTone;
    title?: string;
  }>;
}

/**
 * Rows sharing one axis, for showing *position* rather than proportion.
 * Two blocks that overlap line up vertically, which is the whole point: an
 * overlap is a spatial fact and reads as one instantly.
 */
export interface DiagramTracks {
  axisStart: number;
  axisSize: number;
  rows: DiagramTrack[];
}

export interface Diagram {
  /** Labels at the far left and right ends of the bar. */
  start: string;
  end: string;
  /** A single proportional bar. Omit when using tracks instead. */
  segments: DiagramSegment[];
  /**
   * A layered node-and-edge picture, drawn instead of the bar.
   *
   * Carried here rather than as a second hook on `AnalysisResult` so a page
   * still has exactly one place a picture can come from. The layout engine lives
   * in `diagram-graph.ts` and is imported lazily below, so a page drawing bars
   * does not ship it.
   */
  graph?: import("./diagram-graph").DiagramGraph;
  /** Rows on a shared axis. Drawn below the bar when both are present. */
  tracks?: DiagramTracks;
  /** Key for the colours. Defaults to the bar's own segments. */
  legend?: Array<{ label: string; tone: DiagramTone }>;
  caption: string;
  /**
   * A second bar showing just the used region. Only worth drawing when the
   * allocation is so small that the real bar is a sliver, which is itself the
   * most useful thing the picture can tell you.
   */
  zoom?: { label: string; segments: DiagramSegment[] };
}

// Literal class strings so Tailwind's content detection sees them. The engine
// README is explicit that adding a colour here means checking it lands in the
// built CSS rather than assuming.
const TONE_FILL: Record<DiagramTone, string> = {
  brand: "bg-brand-500",
  sky: "bg-sky-500",
  violet: "bg-violet-500",
  emerald: "bg-emerald-500",
  free: "bg-ink-200",
};

const TONE_DOT: Record<DiagramTone, string> = {
  brand: "bg-brand-500",
  sky: "bg-sky-500",
  violet: "bg-violet-500",
  emerald: "bg-emerald-500",
  free: "bg-ink-300",
};

/** Below this share of the bar there is no room to render a readable label. */
const LABEL_THRESHOLD = 9;

const buildBar = (segments: DiagramSegment[]): HTMLElement => {
  const total = segments.reduce((sum, s) => sum + s.size, 0) || 1;

  const bar = document.createElement("div");
  bar.className =
    "flex h-11 w-full overflow-hidden rounded-lg border border-ink-300 bg-white";

  for (const segment of segments) {
    const share = (segment.size / total) * 100;

    const block = document.createElement("div");
    block.className = `relative flex min-w-0 ${TONE_FILL[segment.tone]}`;
    block.style.width = `${share}%`;
    if (segment.title) block.title = segment.title;

    // Hairlines inside a tier mark the availability zone boundaries, so the
    // block reads as "three subnets" rather than one wide stripe.
    const divisions = Math.max(Math.floor(segment.divisions ?? 1), 1);
    for (let i = 0; i < divisions; i++) {
      const cell = document.createElement("div");
      cell.className =
        i === divisions - 1 ? "flex-1" : "flex-1 border-r border-onfill/50";
      block.append(cell);
    }

    if (share >= LABEL_THRESHOLD) {
      const label = document.createElement("span");
      label.className = `pointer-events-none absolute inset-0 flex items-center justify-center truncate px-1 text-[10px] font-bold ${
        segment.tone === "free" ? "text-ink-700" : "text-onfill"
      }`;
      label.textContent = segment.label;
      block.append(label);
    }

    bar.append(block);
  }

  return bar;
};

const buildEnds = (start: string, end: string): HTMLElement => {
  const row = document.createElement("div");
  row.className = "flex items-baseline justify-between font-mono text-[11px] text-ink-600";

  const left = document.createElement("span");
  left.textContent = start;
  const right = document.createElement("span");
  right.textContent = end;

  row.append(left, right);
  return row;
};

const buildLegend = (
  segments: Array<{ label: string; tone: DiagramTone }>,
): HTMLElement => {
  const legend = document.createElement("ul");
  legend.className = "flex flex-wrap gap-x-4 gap-y-1.5";

  for (const segment of segments) {
    const item = document.createElement("li");
    item.className = "flex items-center gap-1.5 text-[11px] text-ink-600";

    const dot = document.createElement("span");
    dot.className = `h-2.5 w-2.5 shrink-0 rounded-sm ${TONE_DOT[segment.tone]}`;
    dot.setAttribute("aria-hidden", "true");

    const text = document.createElement("span");
    text.textContent = segment.label;

    item.append(dot, text);
    legend.append(item);
  }

  return legend;
};

const buildTracks = (tracks: DiagramTracks): HTMLElement => {
  const axis = Math.max(tracks.axisSize, 1);

  const wrap = document.createElement("div");
  wrap.className = "flex flex-col gap-1.5";

  // The widest label decides the gutter, so every lane starts at the same x.
  const gutter = Math.min(
    Math.max(...tracks.rows.map((row) => row.label.length), 8),
    22,
  );

  for (const row of tracks.rows) {
    const line = document.createElement("div");
    line.className = "flex items-center gap-2";

    const label = document.createElement("span");
    label.className = "shrink-0 truncate text-right font-mono text-[11px] text-ink-600";
    label.style.width = `${gutter}ch`;
    label.textContent = row.label;
    label.title = row.label;

    const lane = document.createElement("div");
    lane.className = "relative h-5 flex-1 rounded border border-ink-200 bg-ink-50";

    for (const span of row.spans) {
      const mark = document.createElement("div");
      mark.className = `absolute inset-y-0 rounded-sm ${TONE_FILL[span.tone]}`;
      mark.style.left = `${(span.start / axis) * 100}%`;
      mark.style.width = `${(span.size / axis) * 100}%`;
      // Without a floor, a /28 next to a /8 renders at zero pixels and simply
      // disappears. Two pixels on a wide bar is a rounding error, and being
      // slightly off-scale beats being invisible.
      mark.style.minWidth = "2px";
      if (span.title) mark.title = span.title;
      lane.append(mark);
    }

    line.append(label, lane);
    wrap.append(line);
  }

  return wrap;
};

export const renderDiagram = (host: HTMLElement, diagram: Diagram | null): void => {
  host.replaceChildren();
  host.hidden = diagram === null;
  if (!diagram) return;

  const wrap = document.createElement("div");
  wrap.className = "flex flex-col gap-2.5";

  // A graph replaces the bar entirely: the two answer different questions and
  // stacking them would read as one picture in two halves.
  if (diagram.graph) {
    renderGraph(host, diagram.graph);
    return;
  }

  wrap.append(buildEnds(diagram.start, diagram.end));

  if (diagram.segments.length > 0) wrap.append(buildBar(diagram.segments));
  if (diagram.tracks) wrap.append(buildTracks(diagram.tracks));

  if (diagram.zoom) {
    const zoomLabel = document.createElement("p");
    zoomLabel.className = "mt-1 text-[11px] font-semibold text-ink-700";
    zoomLabel.textContent = diagram.zoom.label;

    wrap.append(zoomLabel, buildBar(diagram.zoom.segments));
  }

  const legend = diagram.legend ?? diagram.segments;
  if (legend.length > 0) wrap.append(buildLegend(legend));

  const caption = document.createElement("p");
  caption.className = "text-xs leading-relaxed text-ink-600";
  caption.textContent = diagram.caption;
  wrap.append(caption);

  host.append(wrap);
};
