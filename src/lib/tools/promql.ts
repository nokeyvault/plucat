// PromQL, parsed and then linted.
//
// **A parser, not regexes.** Point 4 of the tool bar says never invent a
// finding, and a regex-based PromQL checker invents them constantly: it sees
// `rate(` inside a string literal, it cannot tell `sum(rate(x[5m]))` from
// `rate(sum(x)[5m:])`, and it has no idea whether a range selector belongs to
// the function it appears near. Every rule below runs against a syntax tree, so
// a finding names a node that genuinely exists.
//
// The rules worth having, in the order they cost people time:
//
//   1. **Label matcher regexes are ANCHORED**, exactly as in relabel_config.
//      `{job=~"api"}` does not match `api-server`. Same rule, same surprise,
//      different file.
//   2. **rate() before aggregation, never after.** Counter resets are per
//      series, so summing first destroys the information rate() needs. The
//      query still returns numbers.
//   3. **histogram_quantile needs a rate() over the buckets.** Passing raw
//      `_bucket` counters gives a quantile over all time since process start,
//      which is a number that never moves and looks plausible.
//   4. **A range shorter than a few scrape intervals** gives rate() one or two
//      samples, which is empty or extremely noisy depending on alignment.
//   5. **An instant selector looks back five minutes.** A series scraped less
//      often than that is stale and simply absent from the result.
//
// What this cannot do is stated on the page and in a finding: it has no
// metrics, so it cannot know whether a name is a counter or a gauge. Naming
// convention is a hint and is reported as one.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// --- tokens ------------------------------------------------------------------

type TokKind = "ident" | "number" | "string" | "duration" | "op" | "punct";
interface Tok { kind: TokKind; value: string; pos: number }

const DURATION = /^(\d+(?:\.\d+)?(?:ms|[smhdwy]))+/;
const OPERATORS = [
  "==", "!=", ">=", "<=", "=~", "!~", "^", "*", "/", "%", "+", "-", ">", "<", "=",
];

export class ParseError extends Error {
  constructor(message: string, readonly pos: number) { super(message); }
}

export const tokenize = (input: string): Tok[] => {
  const toks: Tok[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "#") { while (i < input.length && input[i] !== "\n") i += 1; continue; }

    // Strings first: everything inside one is opaque, which is the whole reason
    // a regex-based checker misfires on queries containing the word "rate".
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let value = "";
      while (j < input.length && input[j] !== quote) {
        if (input[j] === "\\") { value += input[j + 1] ?? ""; j += 2; continue; }
        value += input[j];
        j += 1;
      }
      if (j >= input.length) throw new ParseError("Unterminated string", i);
      toks.push({ kind: "string", value, pos: i });
      i = j + 1;
      continue;
    }

    // A duration must be tried before a number, or `5m` lexes as 5 then m.
    const rest = input.slice(i);
    const dur = DURATION.exec(rest);
    if (dur !== null && /\d/.test(ch)) {
      toks.push({ kind: "duration", value: dur[0], pos: i });
      i += dur[0].length;
      continue;
    }
    if (/[\d.]/.test(ch)) {
      const num = /^\d*\.?\d+(?:[eE][-+]?\d+)?/.exec(rest);
      if (num === null) throw new ParseError(`Unexpected character ${ch}`, i);
      toks.push({ kind: "number", value: num[0], pos: i });
      i += num[0].length;
      continue;
    }
    // An identifier may CONTAIN a colon, because recording rules are named
    // like `job:http_requests:rate5m`, but it may not START with one. Allowing
    // a leading colon made `[1h:5m]` lex the `:5m` as a single identifier and
    // every subquery failed to parse. Prometheus does technically permit a
    // leading colon in a metric name; nothing writes one, and parsing
    // subqueries is worth more than accepting a name nobody uses.
    if (/[a-zA-Z_]/.test(ch)) {
      const id = /^[a-zA-Z_][a-zA-Z0-9_:]*/.exec(rest)![0];
      toks.push({ kind: "ident", value: id, pos: i });
      i += id.length;
      continue;
    }
    const op = OPERATORS.find((o) => rest.startsWith(o));
    if (op !== undefined) {
      toks.push({ kind: "op", value: op, pos: i });
      i += op.length;
      continue;
    }
    if ("(){}[],:@".includes(ch)) {
      toks.push({ kind: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }
    throw new ParseError(`Unexpected character ${ch}`, i);
  }
  return toks;
};

// --- AST ---------------------------------------------------------------------

export interface Matcher { name: string; op: "=" | "!=" | "=~" | "!~"; value: string; pos: number }

export type Node =
  | { type: "number"; value: number; pos: number }
  | { type: "string"; value: string; pos: number }
  | { type: "selector"; metric: string; matchers: Matcher[]; range?: string; step?: string; offset?: string; at?: string; pos: number }
  | { type: "call"; name: string; args: Node[]; pos: number }
  | { type: "aggregation"; op: string; grouping?: { kind: "by" | "without"; labels: string[] }; args: Node[]; pos: number }
  | { type: "binary"; op: string; bool: boolean; left: Node; right: Node; pos: number }
  | { type: "unary"; op: string; operand: Node; pos: number }
  | { type: "paren"; inner: Node; pos: number }
  // A subquery wraps an EXPRESSION, not a selector: `rate(x[5m])[30m:1m]` and
  // `sum(x)[5m:]` are both legal and neither is a selector with a range. The
  // first version of this parser only allowed a range on a selector, so every
  // expression subquery failed to parse, which is also the shape of the
  // rate-after-aggregation mistake this tool exists to catch.
  | { type: "subquery"; inner: Node; range: string; step: string; offset?: string; at?: string; pos: number };

export const AGGREGATIONS = new Set([
  "sum", "min", "max", "avg", "group", "stddev", "stdvar", "count", "count_values",
  "bottomk", "topk", "quantile",
]);

/** Functions that take a range vector. Used to check the argument shape. */
export const RANGE_FUNCTIONS = new Set([
  "rate", "irate", "increase", "delta", "idelta", "deriv", "predict_linear",
  "holt_winters", "double_exponential_smoothing", "resets", "changes",
  "avg_over_time", "min_over_time", "max_over_time", "sum_over_time",
  "count_over_time", "quantile_over_time", "stddev_over_time", "stdvar_over_time",
  "last_over_time", "present_over_time", "absent_over_time", "mad_over_time",
]);

/** Functions that only make sense on a counter. */
export const COUNTER_FUNCTIONS = new Set(["rate", "irate", "increase", "resets"]);

const PRECEDENCE: Record<string, number> = {
  or: 1, and: 2, unless: 2,
  "==": 3, "!=": 3, ">": 3, "<": 3, ">=": 3, "<=": 3,
  "+": 4, "-": 4,
  "*": 5, "/": 5, "%": 5,
  "^": 6,
};

class Parser {
  private i = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok | undefined { return this.toks[this.i]; }
  private next(): Tok {
    const t = this.toks[this.i];
    if (t === undefined) throw new ParseError("Unexpected end of expression", this.toks[this.i - 1]?.pos ?? 0);
    this.i += 1;
    return t;
  }
  private isPunct(v: string): boolean {
    const t = this.peek();
    return t !== undefined && t.kind === "punct" && t.value === v;
  }
  private isIdent(v: string): boolean {
    const t = this.peek();
    return t !== undefined && t.kind === "ident" && t.value === v;
  }
  private expect(v: string): Tok {
    const t = this.next();
    if (t.value !== v) throw new ParseError(`Expected ${v} but found ${t.value}`, t.pos);
    return t;
  }

  parse(): Node {
    const node = this.parseBinary(0);
    if (this.i < this.toks.length) {
      const t = this.toks[this.i];
      throw new ParseError(`Unexpected ${t.value}`, t.pos);
    }
    return node;
  }

  private parseBinary(min: number): Node {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (t === undefined) break;
      const op = t.kind === "op" || t.kind === "ident" ? t.value : "";
      const prec = PRECEDENCE[op];
      if (prec === undefined || prec < min) break;
      this.next();

      let bool = false;
      if (this.isIdent("bool")) { this.next(); bool = true; }
      // Vector matching modifiers are consumed but not modelled: no rule below
      // depends on them, and pretending to understand them would be worse.
      for (const kw of ["on", "ignoring", "group_left", "group_right"]) {
        if (this.isIdent(kw)) {
          this.next();
          if (this.isPunct("(")) this.skipParens();
        }
      }
      // ^ is right-associative, everything else is left.
      const right = this.parseBinary(op === "^" ? prec : prec + 1);
      left = { type: "binary", op, bool, left, right, pos: t.pos };
    }
    return left;
  }

  private skipParens(): void {
    this.expect("(");
    let depth = 1;
    while (depth > 0) {
      const t = this.next();
      if (t.value === "(") depth += 1;
      if (t.value === ")") depth -= 1;
    }
  }

  private parseUnary(): Node {
    const t = this.peek();
    if (t !== undefined && t.kind === "op" && (t.value === "-" || t.value === "+")) {
      this.next();
      return { type: "unary", op: t.value, operand: this.parseUnary(), pos: t.pos };
    }
    return this.parsePrimary();
  }

  private parseGrouping(): { kind: "by" | "without"; labels: string[] } | undefined {
    if (!this.isIdent("by") && !this.isIdent("without")) return undefined;
    const kind = this.next().value as "by" | "without";
    this.expect("(");
    const labels: string[] = [];
    while (!this.isPunct(")")) {
      const l = this.next();
      if (l.kind === "ident") labels.push(l.value);
      if (this.isPunct(",")) this.next();
    }
    this.expect(")");
    return { kind, labels };
  }

  private parseArgs(): Node[] {
    this.expect("(");
    const args: Node[] = [];
    if (this.isPunct(")")) { this.next(); return args; }
    for (;;) {
      args.push(this.parseBinary(0));
      if (this.isPunct(",")) { this.next(); continue; }
      break;
    }
    this.expect(")");
    return args;
  }

  private parsePrimary(): Node {
    return this.parsePostfix(this.parseAtom());
  }

  /**
   * A `[range:step]` after any non-selector expression is a subquery, and it may
   * carry its own offset and @ modifier. A selector parses its own range, so it
   * is left alone here.
   */
  private parsePostfix(node: Node): Node {
    if (node.type === "selector" || !this.isPunct("[")) return node;
    const pos = this.peek()!.pos;
    this.next();
    const d = this.next();
    if (d.kind !== "duration") throw new ParseError("A subquery needs a duration such as 30m", d.pos);
    if (!this.isPunct(":")) throw new ParseError("A range on an expression must be a subquery, so it needs a colon", d.pos);
    this.next();
    const step = this.peek()?.kind === "duration" ? this.next().value : "";
    this.expect("]");

    let offset: string | undefined;
    let at: string | undefined;
    for (;;) {
      if (this.isIdent("offset")) {
        this.next();
        const sign = this.peek()?.value === "-" ? this.next().value : "";
        offset = sign + this.next().value;
        continue;
      }
      if (this.isPunct("@")) {
        this.next();
        at = this.next().value;
        if (this.isPunct("(")) { this.next(); this.expect(")"); at += "()"; }
        continue;
      }
      break;
    }
    return { type: "subquery", inner: node, range: d.value, step, offset, at, pos };
  }

  private parseAtom(): Node {
    const t = this.next();

    if (t.kind === "number") return { type: "number", value: Number(t.value), pos: t.pos };
    if (t.kind === "string") return { type: "string", value: t.value, pos: t.pos };

    if (t.kind === "punct" && t.value === "(") {
      const inner = this.parseBinary(0);
      this.expect(")");
      return { type: "paren", inner, pos: t.pos };
    }

    if (t.kind === "ident") {
      // Aggregation: the grouping clause may come before or after the args.
      if (AGGREGATIONS.has(t.value) && (this.isPunct("(") || this.isIdent("by") || this.isIdent("without"))) {
        const before = this.parseGrouping();
        const args = this.parseArgs();
        const after = before === undefined ? this.parseGrouping() : undefined;
        return { type: "aggregation", op: t.value, grouping: before ?? after, args, pos: t.pos };
      }
      if (this.isPunct("(")) {
        return { type: "call", name: t.value, args: this.parseArgs(), pos: t.pos };
      }
      // Otherwise a selector, with the metric name given.
      return this.parseSelector(t.value, t.pos);
    }

    if (t.kind === "punct" && t.value === "{") {
      this.i -= 1;
      return this.parseSelector("", t.pos);
    }

    throw new ParseError(`Unexpected ${t.value}`, t.pos);
  }

  private parseSelector(metric: string, pos: number): Node {
    const matchers: Matcher[] = [];
    if (this.isPunct("{")) {
      this.next();
      while (!this.isPunct("}")) {
        const name = this.next();
        const op = this.next();
        const value = this.next();
        if (value.kind !== "string") throw new ParseError("A label matcher value must be a string", value.pos);
        if (!["=", "!=", "=~", "!~"].includes(op.value)) {
          throw new ParseError(`${op.value} is not a label matcher operator`, op.pos);
        }
        matchers.push({ name: name.value, op: op.value as Matcher["op"], value: value.value, pos: value.pos });
        if (this.isPunct(",")) this.next();
      }
      this.expect("}");
    }

    let range: string | undefined;
    let step: string | undefined;
    if (this.isPunct("[")) {
      this.next();
      const d = this.next();
      if (d.kind !== "duration") throw new ParseError("A range needs a duration such as 5m", d.pos);
      range = d.value;
      if (this.isPunct(":")) {
        this.next();
        // A subquery may leave the resolution empty, meaning the global
        // evaluation interval.
        if (this.peek()?.kind === "duration") step = this.next().value;
        else step = "";
      }
      this.expect("]");
    }

    let offset: string | undefined;
    let at: string | undefined;
    for (;;) {
      if (this.isIdent("offset")) {
        this.next();
        const sign = this.peek()?.value === "-" ? this.next().value : "";
        offset = sign + this.next().value;
        continue;
      }
      if (this.isPunct("@")) {
        this.next();
        const t2 = this.next();
        at = t2.value;
        if (this.isPunct("(")) { this.next(); this.expect(")"); at += "()"; }
        continue;
      }
      break;
    }

    return { type: "selector", metric, matchers, range, step, offset, at, pos };
  }
}

export const parsePromQL = (input: string): Node => new Parser(tokenize(input)).parse();

/** Depth-first walk, parents first. */
export const walk = (node: Node, visit: (n: Node, parents: Node[]) => void, parents: Node[] = []): void => {
  visit(node, parents);
  const next = [...parents, node];
  switch (node.type) {
    case "call": case "aggregation": node.args.forEach((a) => walk(a, visit, next)); break;
    case "binary": walk(node.left, visit, next); walk(node.right, visit, next); break;
    case "unary": walk(node.operand, visit, next); break;
    case "paren": case "subquery": walk(node.inner, visit, next); break;
    default: break;
  }
};

/** Seconds for a PromQL duration such as `1h30m`. */
export const durationSeconds = (value: string): number => {
  const UNITS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 };
  let total = 0;
  for (const m of value.matchAll(/(\d+(?:\.\d+)?)(ms|[smhdwy])/g)) {
    total += Number(m[1]) * UNITS[m[2]];
  }
  return total;
};

/**
 * Does the metric NAME suggest a counter?
 *
 * A hint and nothing more. This page has no metrics and no metadata, so the
 * type is genuinely unknowable here and every finding built on this says so.
 */
const looksLikeCounter = (name: string): boolean =>
  /(_total|_count|_sum|_bucket|_seconds_total)$/.test(name) || name === "";

const firstSelector = (node: Node): Extract<Node, { type: "selector" }> | undefined => {
  let found: Extract<Node, { type: "selector" }> | undefined;
  walk(node, (n) => { if (found === undefined && n.type === "selector") found = n; });
  return found;
};

export function lintPromQL(input: string, scrapeIntervalSeconds = 15): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to check", detail: "Paste a PromQL expression." }, findings: [] };
  }

  let ast: Node;
  try {
    ast = parsePromQL(input);
  } catch (error) {
    const pos = error instanceof ParseError ? error.pos : 0;
    return {
      verdict: {
        ok: false,
        title: "The expression does not parse",
        detail: `${error instanceof Error ? error.message : "Parse error"} at character ${pos + 1}.`,
        excerpt: `${input.slice(Math.max(0, pos - 30), pos)}>>>${input.slice(pos, pos + 30)}`,
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const push = (x: Finding) => { if (!findings.some((y) => y.id === x.id && y.resource === x.resource)) findings.push(x); };

  walk(ast, (node, parents) => {
    // 1. Anchored regex matchers. Same rule as relabel_config.
    if (node.type === "selector") {
      for (const m of node.matchers) {
        if (m.op !== "=~" && m.op !== "!~") continue;
        let loose: RegExp;
        try { loose = new RegExp(m.value); } catch {
          push(f("PROMQL-REGEX-INVALID", "critical", "validity",
            `The regex in ${m.name}${m.op}"${m.value}" does not compile`, m.name,
            "Prometheus rejects the query outright rather than returning nothing.",
            "Correct the pattern."));
          continue;
        }
        // The rule is one condition: the pattern contains no regex
        // metacharacters at all, so it is a plain literal and was almost
        // certainly meant as a substring search.
        //
        // Two further guards used to sit in front of this, testing for existing
        // anchors and for an alternation. A mutation survived that removed one
        // of them, which is how they were found to be UNREACHABLE: a value made
        // only of [a-zA-Z0-9_-] cannot contain ^, $, ., * or |, so neither guard
        // could ever change the outcome. They read as caution and were dead
        // code, and dead code in a lint rule is worse than none because it
        // suggests the rule is more careful than it is.
        if (/^[a-zA-Z0-9_-]+$/.test(m.value)) {
          push(f("PROMQL-REGEX-ANCHORED", "high", "validity",
            `${m.name}${m.op}"${m.value}" is anchored, so it matches that value exactly and nothing else`, m.name,
            "Prometheus anchors every label matcher regex as ^(?:...)$, exactly as it does in relabel_config. A pattern written as a substring search matches only the whole value, so the query silently returns no series.",
            `Write ${m.name}${m.op}".*${m.value}.*" for a substring match, or use ${m.name}${m.op === "=~" ? "=" : "!="}"${m.value}" if an exact match was intended, which is faster.`,
            `${m.name}${m.op}"${m.value}"`));
        }
        if (m.value === "") {
          push(f("PROMQL-REGEX-EMPTY", "medium", "validity",
            `${m.name}${m.op}"" also matches series that do not have the label at all`, m.name,
            "An empty regex matches the empty string, and a missing label is the empty string in Prometheus. This is the documented way to select series lacking a label, and it surprises people who meant to match an empty value.",
            "If you meant series that have the label with any value, use " + m.name + '=~".+" instead.'));
        }
      }

      // 5. An instant selector at the top level looks back five minutes.
      if (node.range === undefined && node.metric !== "" && parents.every((p) => p.type !== "call" || !RANGE_FUNCTIONS.has(p.name))) {
        // Reported once, as context rather than as a problem.
        push(f("PROMQL-LOOKBACK", "info", "reliability",
          "An instant selector uses the 5 minute lookback window", node.metric,
          "A selector with no range returns the most recent sample within the last five minutes. A series scraped less often than that, or one that has just gone stale, is simply absent from the result rather than zero.",
          "Nothing to change for a normally scraped metric. For a slow or intermittent series, absent() or last_over_time() states the intent explicitly."));
      }
    }

    // Range functions.
    if (node.type === "call" && RANGE_FUNCTIONS.has(node.name)) {
      const arg = node.args[0];
      const sel = arg === undefined ? undefined : firstSelector(arg);

      // The argument must be a range vector.
      if (arg !== undefined && sel !== undefined && sel.range === undefined && arg.type !== "paren") {
        push(f("PROMQL-NEEDS-RANGE", "critical", "validity",
          `${node.name}() takes a range vector, and was given an instant vector`, node.name,
          "Prometheus rejects this at parse time rather than returning anything, so the query fails outright.",
          `Add a range: ${node.name}(${sel.metric}[5m]).`));
      }

      // 4. A range too short for the scrape interval.
      if (sel?.range !== undefined) {
        const seconds = durationSeconds(sel.range);
        const samples = seconds / scrapeIntervalSeconds;
        if (samples < 2) {
          push(f("PROMQL-RANGE-TOO-SHORT", "critical", "reliability",
            `[${sel.range}] holds at most ${Math.floor(samples)} sample at a ${scrapeIntervalSeconds}s scrape interval`, node.name,
            "A rate needs at least two samples in the window to compute anything. With fewer it returns no data at all, and the graph is empty rather than wrong, which sends people looking at the exporter.",
            `Use at least [${scrapeIntervalSeconds * 4}s], and four times the scrape interval is the usual guidance so that a single missed scrape does not empty the window.`,
            `${sel.range} / ${scrapeIntervalSeconds}s = ${samples.toFixed(1)} samples`));
        } else if (samples < 4) {
          push(f("PROMQL-RANGE-TIGHT", "high", "reliability",
            `[${sel.range}] holds about ${samples.toFixed(0)} samples, so one missed scrape empties it`, node.name,
            "Two or three samples is enough to compute a rate and not enough to survive a single failed scrape. The result flickers between a value and nothing, which reads as an intermittent exporter.",
            `Four times the scrape interval, so [${scrapeIntervalSeconds * 4}s] here, is the usual floor.`));
        }
      }

      // 2. rate() over an aggregation. The nesting is the error.
      if (arg !== undefined) {
        let aggregated = false;
        walk(arg, (n) => { if (n.type === "aggregation") aggregated = true; });
        if (aggregated && COUNTER_FUNCTIONS.has(node.name)) {
          push(f("PROMQL-RATE-AFTER-AGGREGATION", "critical", "validity",
            `${node.name}() is applied after an aggregation`, node.name,
            "Counter resets are per series. Summing several counters first produces a line that drops whenever any one of them restarts, and the reset correction can no longer tell a restart from a genuine decrease. The query returns plausible numbers that are wrong at exactly the moments that matter.",
            `Aggregate the rates instead: sum(${node.name}(metric[5m])) rather than ${node.name}(sum(metric)[5m:]).`));
        }
      }

      // The counter-name hint.
      if (COUNTER_FUNCTIONS.has(node.name) && sel !== undefined && !looksLikeCounter(sel.metric)) {
        push(f("PROMQL-RATE-ON-GAUGE-MAYBE", "medium", "validity",
          `${node.name}() on "${sel.metric}", whose name does not look like a counter`, sel.metric,
          `${node.name}() only means anything on a counter. On a gauge the reset correction treats every decrease as a counter restart and adds it back, so the result is not merely wrong, it is systematically too high.`,
          "Check the metric type. Counters conventionally end in _total. If this is a gauge and you want a change over time, deriv() or delta() is the function you want.",
          "This page has no metrics and cannot see the type, so this is a naming hint rather than a verdict."));
      }

      if (node.name === "irate") {
        push(f("PROMQL-IRATE-FOR-GRAPHS", "info", "reliability",
          "irate() uses only the last two samples in the range", "irate",
          "That makes it responsive and makes it lie on a graph: at any resolution wider than the scrape interval most samples are never looked at, so spikes appear and disappear depending on where the evaluation lands.",
          "Use rate() for graphs and alerts. irate() is for zooming into a short window during an investigation."));
      }
    }

    // 3. histogram_quantile without a rate over the buckets.
    if (node.type === "call" && node.name === "histogram_quantile") {
      const vector = node.args[1];
      if (vector !== undefined) {
        let hasRate = false;
        walk(vector, (n) => { if (n.type === "call" && COUNTER_FUNCTIONS.has(n.name)) hasRate = true; });
        const sel = firstSelector(vector);
        if (!hasRate && sel !== undefined && sel.metric.endsWith("_bucket")) {
          push(f("PROMQL-HISTOGRAM-NO-RATE", "critical", "validity",
            "histogram_quantile() is reading raw bucket counters rather than their rate", "histogram_quantile",
            "Bucket series are cumulative counters that only ever increase since process start. Without a rate, the quantile describes every request the process has ever served, so it barely moves and looks stable during an incident.",
            `Wrap the buckets: histogram_quantile(0.99, sum by (le) (rate(${sel.metric}[5m]))).`));
        }
        let hasLe = false;
        walk(vector, (n) => {
          if (n.type === "aggregation" && n.grouping?.kind === "by" && n.grouping.labels.includes("le")) hasLe = true;
          if (n.type === "aggregation" && n.grouping?.kind === "without" && !n.grouping.labels.includes("le")) hasLe = true;
        });
        let aggregated = false;
        walk(vector, (n) => { if (n.type === "aggregation") aggregated = true; });
        if (aggregated && !hasLe) {
          push(f("PROMQL-HISTOGRAM-NO-LE", "critical", "validity",
            "The aggregation inside histogram_quantile() drops the le label", "histogram_quantile",
            "le is the bucket boundary and the function cannot work without it. Aggregating without it leaves one bucket, and the result is either an error or a meaningless number.",
            "Keep it explicitly: sum by (le) (...), and add any other labels you want alongside le rather than instead of it."));
        }
      }
    }

    // A subquery, which is expensive and usually avoidable. Both spellings:
    // an expression subquery node, and a selector that carried its own step.
    if (node.type === "subquery" || (node.type === "selector" && node.step !== undefined)) {
      // "cost" rather than an efficiency lens, which does not exist: the four
      // are security, cost, reliability and validity.
      push(f("PROMQL-SUBQUERY", "medium", "cost",
        `A subquery [${node.range}:${node.step}] evaluates the inner expression repeatedly`,
        node.type === "selector" ? node.metric || "subquery" : "subquery",
        "The inner query runs once per step across the whole range, so a [1d:1m] subquery is 1440 evaluations for a single point. On a dashboard that refreshes, this is the usual cause of a Prometheus that is suddenly slow.",
        "A recording rule computes the inner expression once at ingestion and turns the subquery into an ordinary selector."));
    }
  });

  // Comparison without bool inside an aggregation argument.
  walk(ast, (node) => {
    if (node.type !== "binary" || node.bool) return;
    if (!["==", "!=", ">", "<", ">=", "<="].includes(node.op)) return;
    if (node.right.type !== "number") return;
    push(f("PROMQL-COMPARISON-FILTERS", "info", "validity",
      `${node.op} without bool FILTERS the series rather than returning true or false`, node.op,
      "A comparison between a vector and a number drops every series that does not satisfy it. That is usually what an alert wants and rarely what a graph wants, because a series that stops matching vanishes instead of going to zero.",
      "Add the bool modifier to get 1 and 0 instead: expr > bool 5."));
  });

  const describe = (n: Node): string => {
    switch (n.type) {
      case "selector": return `select ${n.metric || "series"}${n.matchers.length > 0 ? ` matching ${n.matchers.length} label condition${n.matchers.length === 1 ? "" : "s"}` : ""}${n.range ? ` over ${n.range}` : ""}`;
      case "call": return `${n.name}() over ${n.args.map(describe).join(", ")}`;
      case "aggregation": return `${n.op}${n.grouping ? ` ${n.grouping.kind} (${n.grouping.labels.join(", ")})` : ""} of ${n.args.map(describe).join(", ")}`;
      case "binary": return `${describe(n.left)} ${n.op} ${describe(n.right)}`;
      case "unary": return `${n.op}${describe(n.operand)}`;
      case "paren": return describe(n.inner);
      case "subquery": return `${describe(n.inner)} sampled every ${n.step || "evaluation interval"} over ${n.range}`;
      case "number": return String(n.value);
      case "string": return `"${n.value}"`;
    }
  };

  const render = (n: Node, depth = 0): string[] => {
    const pad = "  ".repeat(depth);
    switch (n.type) {
      case "selector": {
        const bits = [`${pad}selector  ${n.metric || "{...}"}`];
        for (const m of n.matchers) bits.push(`${pad}  matcher ${m.name}${m.op}"${m.value}"`);
        if (n.range !== undefined) bits.push(`${pad}  range   [${n.range}${n.step !== undefined ? `:${n.step}` : ""}]`);
        if (n.offset !== undefined) bits.push(`${pad}  offset  ${n.offset}`);
        if (n.at !== undefined) bits.push(`${pad}  at      ${n.at}`);
        return bits;
      }
      case "call": return [`${pad}call      ${n.name}()`, ...n.args.flatMap((a) => render(a, depth + 1))];
      case "aggregation": return [
        `${pad}aggregate ${n.op}${n.grouping ? ` ${n.grouping.kind} (${n.grouping.labels.join(", ")})` : ""}`,
        ...n.args.flatMap((a) => render(a, depth + 1)),
      ];
      case "binary": return [`${pad}binary    ${n.op}${n.bool ? " bool" : ""}`, ...render(n.left, depth + 1), ...render(n.right, depth + 1)];
      case "unary": return [`${pad}unary     ${n.op}`, ...render(n.operand, depth + 1)];
      case "paren": return render(n.inner, depth);
      case "subquery": return [`${pad}subquery  [${n.range}:${n.step}]`, ...render(n.inner, depth + 1)];
      case "number": return [`${pad}number    ${n.value}`];
      case "string": return [`${pad}string    "${n.value}"`];
    }
  };

  const worst = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: worst > 0
        ? `Parses, with ${worst} problem${worst === 1 ? "" : "s"} that will change the result`
        : findings.some((x) => x.severity === "high")
          ? "Parses, with something worth checking"
          : "Parses, and nothing looks wrong",
      detail: describe(ast),
    },
    findings,
    formatted: render(ast).join("\n"),
    formattedLabel: "Parsed structure",
  };
}
