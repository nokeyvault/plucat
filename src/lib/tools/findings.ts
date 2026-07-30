// Shared finding model and renderer for the free tools.
//
// Every tool produces the same shape, so the summary tiles, the severity
// filter, the markdown export and the empty state are written once here.
//
// All rendering goes through textContent / createElement. The input is
// attacker-controlled by definition (a stranger pastes a Terraform file that
// could contain a resource named `<img onerror=...>`), so nothing user-derived
// is ever assigned to innerHTML.

import { SITE_NAME, SITE_URL } from "../../consts";
import type { Diagram } from "./diagram";

export type Severity = "critical" | "high" | "medium" | "low" | "info";

/** What kind of problem this is. Drives the little coloured chip. */
export type Lens = "security" | "cost" | "reliability" | "validity";

export interface Finding {
  /** Stable rule id, shown to the user so they can suppress or search it. */
  id: string;
  severity: Severity;
  lens: Lens;
  /** One line: what is wrong. */
  title: string;
  /** What it was found on, e.g. `aws_s3_bucket.logs` or `Deployment/api`. */
  resource: string;
  /** 1-based line in the pasted input, when we can attribute one. */
  line?: number;
  /** Why it matters. Two sentences at most. */
  detail: string;
  /** What to change. Concrete, copy-pasteable where possible. */
  fix: string;
  /** Optional supporting evidence pulled from the input. */
  evidence?: string;
}

/**
 * The headline answer: is this file valid? Every tool leads with one of these,
 * because "does it parse" is the question people actually arrive with, and a
 * list of style findings buries it.
 */
export interface Verdict {
  ok: boolean;
  /** "Valid YAML", "Invalid Terraform", and so on. */
  title: string;
  /** One or two sentences. For a failure, the parser's reason in plain words. */
  detail: string;
  /** 1-based position of the error, when the parser gives us one. */
  line?: number;
  /** 1-based column. */
  column?: number;
  /** Source excerpt around the error, with a caret under the column. */
  excerpt?: string;
}

export interface AnalysisResult {
  verdict: Verdict;
  findings: Finding[];
  /**
   * An optional to-scale picture of the result, drawn above the findings.
   * Carried on the result rather than supplied as a separate hook because the
   * analyzer has already done every calculation the picture needs.
   */
  diagram?: Diagram;
  /** A cleaned-up version of the input, when the tool can produce one. */
  formatted?: string;
  /** What the formatted panel is called, e.g. "Formatted (terraform fmt style)". */
  formattedLabel?: string;
  /** Caveat shown under the formatted panel. */
  formattedNote?: string;
  /**
   * Whether the formatted panel offers "Use this", which replaces the input.
   * False when the panel is a *rendering* of the input rather than a corrected
   * version of it (the ARN decoder's breakdown, say), where feeding it back
   * into the editor would be nonsense. Defaults to true.
   */
  formattedApply?: boolean;
}

/**
 * A source excerpt with line numbers and a caret under the offending column,
 * the way a compiler prints one. Built as text so the renderer can drop it
 * into a <pre> without any markup of its own.
 */
export const buildExcerpt = (
  src: string,
  line: number,
  column?: number,
  context = 2,
): string => {
  const lines = src.split("\n");
  const first = Math.max(1, line - context);
  const last = Math.min(lines.length, line + context);
  const gutter = String(last).length;
  const out: string[] = [];

  for (let n = first; n <= last; n++) {
    const text = (lines[n - 1] ?? "").replace(/\t/g, "    ");
    out.push(`${String(n).padStart(gutter)} | ${text}`);
    if (n === line && column !== undefined && column > 0) {
      // Tabs were widened above, so widen the caret offset to match.
      const before = (lines[n - 1] ?? "").slice(0, column - 1);
      const width = before.replace(/\t/g, "    ").length;
      out.push(`${" ".repeat(gutter)} | ${" ".repeat(width)}^`);
    }
  }

  return out.join("\n");
};

export const SEVERITY_ORDER: Severity[] = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

// Tailwind class sets, kept as literals so the JIT compiler sees them. These
// strings are also referenced from the .astro markup for the summary tiles.
const SEVERITY_CHIP: Record<Severity, string> = {
  critical: "bg-red-500/15 text-red-900 ring-red-500/30",
  high: "bg-orange-500/15 text-orange-900 ring-orange-500/30",
  medium: "bg-amber-500/15 text-amber-900 ring-amber-500/30",
  low: "bg-sky-500/15 text-sky-900 ring-sky-500/30",
  info: "bg-ink-50 text-ink-700 ring-ink-500/20",
};

const SEVERITY_BAR: Record<Severity, string> = {
  critical: "bg-red-500",
  high: "bg-orange-500",
  medium: "bg-amber-500",
  low: "bg-sky-500",
  info: "bg-ink-400",
};

const LENS_LABEL: Record<Lens, string> = {
  security: "Security",
  cost: "Cost",
  reliability: "Reliability",
  validity: "Validity",
};

const LENS_CHIP: Record<Lens, string> = {
  security: "bg-brand-500/15 text-brand-600",
  cost: "bg-emerald-500/15 text-emerald-800",
  reliability: "bg-violet-50 text-violet-800",
  validity: "bg-ink-50 text-ink-700",
};

export const sortFindings = (findings: Finding[]): Finding[] =>
  [...findings].sort((a, b) => {
    const bySeverity =
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);
    if (bySeverity !== 0) return bySeverity;
    const byLine = (a.line ?? Infinity) - (b.line ?? Infinity);
    if (byLine !== 0) return byLine;
    return a.resource.localeCompare(b.resource);
  });

export const countBySeverity = (
  findings: Finding[],
): Record<Severity, number> => {
  const counts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  } as Record<Severity, number>;
  for (const f of findings) counts[f.severity]++;
  return counts;
};

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const chip = (className: string, text: string) =>
  el(
    "span",
    `inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${className}`,
    text,
  );

/** One finding, as a card. */
const renderCard = (f: Finding): HTMLElement => {
  const card = el(
    "li",
    "relative overflow-hidden rounded-2xl border border-ink-200 bg-white p-5 shadow-sm",
  );
  card.dataset.severity = f.severity;
  card.dataset.lens = f.lens;
  card.dataset.haystack =
    `${f.id} ${f.title} ${f.resource} ${f.detail} ${f.evidence ?? ""}`.toLowerCase();

  card.append(
    el("span", `absolute inset-y-0 left-0 w-1 ${SEVERITY_BAR[f.severity]}`),
  );

  const head = el("div", "flex flex-wrap items-center gap-2");
  head.append(
    chip(`ring-1 ring-inset ${SEVERITY_CHIP[f.severity]}`, SEVERITY_LABEL[f.severity]),
    chip(LENS_CHIP[f.lens], LENS_LABEL[f.lens]),
  );
  if (f.line !== undefined) {
    head.append(
      el(
        "span",
        "font-mono text-xs text-ink-600",
        `line ${f.line}`,
      ),
    );
  }
  head.append(
    el("span", "ml-auto font-mono text-[11px] text-ink-600", f.id),
  );
  card.append(head);

  card.append(el("h3", "mt-3 text-base font-semibold text-ink-900", f.title));
  card.append(
    el(
      "p",
      "mt-1 break-all font-mono text-xs text-brand-600",
      f.resource,
    ),
  );
  card.append(
    el("p", "mt-3 text-sm leading-relaxed text-ink-600", f.detail),
  );

  if (f.evidence) {
    const pre = el(
      "pre",
      "mt-3 overflow-x-auto rounded-lg bg-ink-50 p-3 font-mono text-xs leading-relaxed text-ink-900",
    );
    pre.append(el("code", undefined, f.evidence));
    card.append(pre);
  }

  const fix = el(
    "div",
    "mt-3 rounded-lg border border-emerald-200 bg-emerald-50/700/10 p-3",
  );
  fix.append(
    el(
      "p",
      "text-xs font-semibold uppercase tracking-wide text-emerald-800",
      "Fix",
    ),
  );
  fix.append(
    el("p", "mt-1 text-sm leading-relaxed text-emerald-900", f.fix),
  );
  card.append(fix);

  return card;
};

/**
 * Replace `list`'s children with cards for `findings`. Returns the sorted
 * findings so the caller can reuse the same ordering for the export.
 */
export const renderFindings = (
  list: HTMLElement,
  findings: Finding[],
): Finding[] => {
  const sorted = sortFindings(findings);
  list.replaceChildren(...sorted.map(renderCard));
  return sorted;
};

/**
 * The verdict banner: pass or fail, the reason, and a compiler-style excerpt
 * pointing at the exact line and column when the parser gave us one.
 */
export const renderVerdict = (host: HTMLElement, verdict: Verdict): void => {
  const box = el(
    "div",
    `rounded-lg border p-6 ${
      verdict.ok
        ? "border-emerald-200 bg-emerald-50"
        : "border-red-200 bg-red-50"
    }`,
  );

  const head = el("div", "flex items-start gap-3");

  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2.2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute(
    "class",
    `mt-0.5 h-6 w-6 shrink-0 ${verdict.ok ? "text-emerald-600" : "text-red-600"}`,
  );
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    verdict.ok ? "M20 6 9 17l-5-5" : "M12 8v5M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  );
  icon.append(path);
  head.append(icon);

  const text = el("div", "min-w-0");
  text.append(
    el(
      "p",
      `text-lg font-bold ${verdict.ok ? "text-emerald-900" : "text-red-900"}`,
      verdict.line === undefined
        ? verdict.title
        : `${verdict.title} · line ${verdict.line}${verdict.column === undefined ? "" : `, column ${verdict.column}`}`,
    ),
  );
  text.append(
    el(
      "p",
      `mt-1 text-sm leading-relaxed ${verdict.ok ? "text-emerald-800" : "text-red-800"}`,
      verdict.detail,
    ),
  );
  head.append(text);
  box.append(head);

  if (verdict.excerpt) {
    const pre = el(
      "pre",
      "mt-4 overflow-x-auto rounded-xl bg-ink-50 p-4 font-mono text-xs leading-relaxed text-ink-900",
    );
    pre.append(el("code", undefined, verdict.excerpt));
    box.append(pre);
  }

  host.replaceChildren(box);
};

/** A plain-text report, for the "Copy report" button. */
export const toMarkdown = (
  toolName: string,
  findings: Finding[],
  verdict?: Verdict,
): string => {
  const sorted = sortFindings(findings);
  const counts = countBySeverity(sorted);
  const summary = SEVERITY_ORDER.filter((s) => counts[s] > 0)
    .map((s) => `${counts[s]} ${SEVERITY_LABEL[s].toLowerCase()}`)
    .join(", ");

  const lines: string[] = [`# ${toolName} results`, ""];

  if (verdict) {
    lines.push(
      `**${verdict.ok ? "PASS" : "FAIL"}: ${verdict.title}**${
        verdict.line === undefined
          ? ""
          : ` (line ${verdict.line}${verdict.column === undefined ? "" : `, column ${verdict.column}`})`
      }`,
      "",
      verdict.detail,
      "",
    );
    if (verdict.excerpt) lines.push("```", verdict.excerpt, "```", "");
  }

  lines.push(
    sorted.length === 0
      ? "No issues found."
      : `${sorted.length} finding${sorted.length === 1 ? "" : "s"}: ${summary}.`,
    "",
  );

  for (const f of sorted) {
    lines.push(
      `## [${SEVERITY_LABEL[f.severity]}] ${f.title}`,
      "",
      `- Resource: \`${f.resource}\`${f.line !== undefined ? ` (line ${f.line})` : ""}`,
      `- Rule: ${f.id} (${LENS_LABEL[f.lens].toLowerCase()})`,
      `- Why: ${f.detail}`,
      `- Fix: ${f.fix}`,
    );
    if (f.evidence) lines.push("", "```", f.evidence, "```");
    lines.push("");
  }

  lines.push(
    "---",
    "",
    `Generated in-browser by the free ${SITE_NAME} tools. Nothing you pasted was uploaded.`,
    `${SITE_URL}/`,
    "",
  );

  return lines.join("\n");
};
