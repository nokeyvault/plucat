// Harness for promql.ts.
//
// A linter built on a parser has two things to prove and they are separate:
// that the parser accepts real PromQL and rejects nonsense, and that each rule
// fires on the case it describes and stays quiet on the case it does not.
//
// The second half is where a linter earns trust. Point 4 of the tool bar is
// "never invent a finding", so every rule below has a NEGATIVE assertion beside
// its positive one, and several have a near-miss designed to trip a regex-based
// implementation: a query with the word "rate" inside a string literal, and a
// correctly written sum(rate(...)) that a naive nesting check would flag.

import {
  lintPromQL, parsePromQL, tokenize, durationSeconds, walk, ParseError,
  AGGREGATIONS, RANGE_FUNCTIONS, COUNTER_FUNCTIONS,
} from "./promql";
import type { Node } from "./promql";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (q: string, id: string) => ok(`${q} fires ${id}`, ids(lintPromQL(q)).includes(id));
const silent = (q: string, id: string) => ok(`${q} does NOT fire ${id}`, !ids(lintPromQL(q)).includes(id));
const parses = (q: string) => {
  checks += 1;
  try { parsePromQL(q); } catch (e) { failures.push(`${q} should parse: ${(e as Error).message}`); }
};
const rejects = (q: string) => {
  checks += 1;
  try { parsePromQL(q); failures.push(`${q} should NOT parse`); } catch { /* expected */ }
};

// --- the tokenizer -----------------------------------------------------------

ok("a duration lexes as one token", tokenize("5m")[0].kind === "duration");
ok("a compound duration lexes as one token", tokenize("1h30m")[0].value === "1h30m");
ok("a bare number is a number", tokenize("5")[0].kind === "number");
ok("a string is opaque", tokenize('"rate(x[5m])"')[0].kind === "string");
ok("and keeps its contents", tokenize('"rate(x[5m])"')[0].value === "rate(x[5m])");
ok("a comment is skipped", tokenize("up # rate(x)").length === 1);
ok("an unterminated string throws", (() => { try { tokenize('"abc'); return false; } catch { return true; } })());

// --- durations ---------------------------------------------------------------

ok("5m is 300 seconds", durationSeconds("5m") === 300);
ok("1h30m is 5400 seconds", durationSeconds("1h30m") === 5400);
ok("500ms is half a second", durationSeconds("500ms") === 0.5);
ok("1d is 86400 seconds", durationSeconds("1d") === 86400);

// --- the parser accepts real PromQL ------------------------------------------

parses("up");
parses("up{job=\"api\"}");
parses("{__name__=\"up\"}");
parses("rate(http_requests_total[5m])");
parses("sum(rate(http_requests_total[5m]))");
parses("sum by (job) (rate(http_requests_total[5m]))");
parses("sum(rate(http_requests_total[5m])) by (job)");
parses("sum without (instance) (up)");
parses("histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))");
parses("topk(5, up)");
parses("up offset 5m");
parses("up @ 1609746000");
parses("up @ start()");
parses("max_over_time(up[1h:5m])");
parses("rate(x[5m]) / rate(y[5m])");
parses("a + b * c");
parses("2 ^ 3 ^ 2");
parses("-up");
parses("up > bool 5");
parses("up and on (job) other");
parses("up unless ignoring (instance) other");
parses("(a + b) * c");
parses("count_values(\"version\", build_info)");
parses("label_replace(up, \"new\", \"$1\", \"job\", \"(.*)\")");
parses("avg_over_time(rate(x[5m])[30m:1m])");

// --- and rejects nonsense ----------------------------------------------------

rejects("rate(");
rejects("up{job=}");
rejects("up{job==\"a\"}");
rejects("up[]");
rejects("up[5]");
rejects("sum by job (up)");
rejects("up{job=\"a\"");
rejects("* up");
rejects("up @@ 5");

// --- the parse tree is the right SHAPE, not merely non-throwing --------------
{
  const n = parsePromQL("sum by (job) (rate(http_requests_total{code=~\"5..\"}[5m]))") as Extract<Node, { type: "aggregation" }>;
  ok("the root is an aggregation", n.type === "aggregation");
  ok("with the op", n.op === "sum");
  ok("and the grouping kind", n.grouping?.kind === "by");
  ok("and the grouping labels", JSON.stringify(n.grouping?.labels) === '["job"]');
  const call = n.args[0] as Extract<Node, { type: "call" }>;
  ok("wrapping a call", call.type === "call" && call.name === "rate");
  const sel = call.args[0] as Extract<Node, { type: "selector" }>;
  ok("over a selector", sel.type === "selector" && sel.metric === "http_requests_total");
  ok("with the range attached to the selector", sel.range === "5m");
  ok("and the matcher parsed", sel.matchers[0].name === "code" && sel.matchers[0].op === "=~" && sel.matchers[0].value === "5..");
}
{
  // Trailing grouping must produce the same tree as leading grouping.
  const a = parsePromQL("sum by (job) (up)") as Extract<Node, { type: "aggregation" }>;
  const b = parsePromQL("sum(up) by (job)") as Extract<Node, { type: "aggregation" }>;
  ok("leading and trailing grouping agree", JSON.stringify(a.grouping) === JSON.stringify(b.grouping));
}
{
  // Precedence: a + b * c must nest the multiply deeper.
  const n = parsePromQL("a + b * c") as Extract<Node, { type: "binary" }>;
  ok("multiplication binds tighter than addition", n.op === "+" && n.right.type === "binary" && n.right.op === "*");
  // ^ is right-associative.
  const p = parsePromQL("2 ^ 3 ^ 2") as Extract<Node, { type: "binary" }>;
  ok("exponentiation is right-associative", p.right.type === "binary" && p.right.op === "^");
}
{
  const n = parsePromQL("up[1h:5m]") as Extract<Node, { type: "selector" }>;
  ok("a subquery records its range", n.range === "1h");
  ok("and its step", n.step === "5m");
  const d = parsePromQL("up[1h:]") as Extract<Node, { type: "selector" }>;
  ok("a subquery with a default step records an empty step", d.step === "");
  const r = parsePromQL("up[1h]") as Extract<Node, { type: "selector" }>;
  ok("a plain range has no step", r.step === undefined);
}
{
  let count = 0;
  walk(parsePromQL("sum(rate(a[5m])) + sum(rate(b[5m]))"), (n) => { if (n.type === "selector") count += 1; });
  ok("walk reaches both selectors", count === 2);
}

// --- rule: anchored regex ----------------------------------------------------

fires('up{job=~"api"}', "PROMQL-REGEX-ANCHORED");
// Already a substring pattern: must stay quiet.
silent('up{job=~".*api.*"}', "PROMQL-REGEX-ANCHORED");
silent('up{job=~"^api$"}', "PROMQL-REGEX-ANCHORED");
silent('up{job=~"api.*"}', "PROMQL-REGEX-ANCHORED");
// An alternation is a deliberate exact set, not a substring attempt.
silent('up{job=~"api|db"}', "PROMQL-REGEX-ANCHORED");
// An exact matcher is not a regex at all.
silent('up{job="api"}', "PROMQL-REGEX-ANCHORED");
// A pattern with real regex syntax is not a naive substring attempt.
silent('up{code=~"5.."}', "PROMQL-REGEX-ANCHORED");

fires('up{job=~""}', "PROMQL-REGEX-EMPTY");
silent('up{job=~".+"}', "PROMQL-REGEX-EMPTY");

// --- rule: range too short ---------------------------------------------------

fires("rate(http_requests_total[15s])", "PROMQL-RANGE-TOO-SHORT");
fires("rate(http_requests_total[30s])", "PROMQL-RANGE-TIGHT");
silent("rate(http_requests_total[5m])", "PROMQL-RANGE-TOO-SHORT");
silent("rate(http_requests_total[5m])", "PROMQL-RANGE-TIGHT");
ok("the too-short finding names the sample count",
  (lintPromQL("rate(http_requests_total[15s])").findings.find((x) => x.id === "PROMQL-RANGE-TOO-SHORT")?.evidence ?? "").includes("samples"));
// The scrape interval is a parameter, so the same range can be fine or not.
ok("a 1m range is fine at a 15s interval",
  !ids(lintPromQL("rate(x_total[1m])", 15)).includes("PROMQL-RANGE-TOO-SHORT"));
ok("and too short at a 60s interval",
  ids(lintPromQL("rate(x_total[1m])", 60)).includes("PROMQL-RANGE-TOO-SHORT"));

// --- rule: rate after aggregation --------------------------------------------

fires("rate(sum(http_requests_total)[5m:])", "PROMQL-RATE-AFTER-AGGREGATION");
// The CORRECT form must not fire. A naive nesting check flags this.
silent("sum(rate(http_requests_total[5m]))", "PROMQL-RATE-AFTER-AGGREGATION");
silent("sum by (job) (rate(http_requests_total[5m]))", "PROMQL-RATE-AFTER-AGGREGATION");
// avg_over_time is a range function but not a counter function, so aggregating
// under it is legitimate and must not be flagged.
silent("avg_over_time(sum(up)[30m:1m])", "PROMQL-RATE-AFTER-AGGREGATION");

// --- rule: the counter-name hint ---------------------------------------------

fires("rate(node_memory_bytes[5m])", "PROMQL-RATE-ON-GAUGE-MAYBE");
silent("rate(http_requests_total[5m])", "PROMQL-RATE-ON-GAUGE-MAYBE");
silent("rate(http_request_duration_seconds_count[5m])", "PROMQL-RATE-ON-GAUGE-MAYBE");
ok("the hint says it cannot see the metric type",
  (lintPromQL("rate(node_memory_bytes[5m])").findings.find((x) => x.id === "PROMQL-RATE-ON-GAUGE-MAYBE")?.evidence ?? "").includes("cannot see the type"));

// --- rule: histogram_quantile ------------------------------------------------

fires("histogram_quantile(0.99, http_request_duration_seconds_bucket)", "PROMQL-HISTOGRAM-NO-RATE");
silent("histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))", "PROMQL-HISTOGRAM-NO-RATE");
fires("histogram_quantile(0.99, sum by (job) (rate(http_request_duration_seconds_bucket[5m])))", "PROMQL-HISTOGRAM-NO-LE");
silent("histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))", "PROMQL-HISTOGRAM-NO-LE");
silent("histogram_quantile(0.99, sum without (instance) (rate(http_request_duration_seconds_bucket[5m])))", "PROMQL-HISTOGRAM-NO-LE");

// --- rule: subquery, irate, comparison ---------------------------------------

fires("max_over_time(up[1d:1m])", "PROMQL-SUBQUERY");
silent("max_over_time(up[1d])", "PROMQL-SUBQUERY");
fires("irate(http_requests_total[5m])", "PROMQL-IRATE-FOR-GRAPHS");
silent("rate(http_requests_total[5m])", "PROMQL-IRATE-FOR-GRAPHS");
fires("up > 5", "PROMQL-COMPARISON-FILTERS");
silent("up > bool 5", "PROMQL-COMPARISON-FILTERS");

// --- the near-miss a regex implementation gets wrong -------------------------
{
  // "rate(" appears inside a STRING. Nothing about it is a call.
  const r = lintPromQL('label_replace(up, "note", "rate(x[1s])", "job", "(.*)")');
  ok("a function name inside a string is not treated as a call",
    !ids(r).includes("PROMQL-RANGE-TOO-SHORT") && !ids(r).includes("PROMQL-NEEDS-RANGE"));
}

// --- parse errors are reported, not thrown -----------------------------------
{
  const r = lintPromQL("rate(");
  ok("a parse error returns a failing verdict", !r.verdict.ok);
  ok("and names the position", r.verdict.detail.includes("character"));
  ok("and carries an excerpt", (r.verdict.excerpt ?? "").includes(">>>"));
  ok("and produces no findings", r.findings.length === 0);
  ok("a ParseError carries a position", (() => {
    try { parsePromQL("up{job=}"); return false; }
    catch (e) { return e instanceof ParseError && typeof e.pos === "number"; }
  })());
}

ok("empty input is not an error", lintPromQL("").findings.length === 0);
ok("empty input says what to do", lintPromQL("").verdict.title === "Nothing to check");

// --- the rendered tree -------------------------------------------------------
{
  const r = lintPromQL("sum by (job) (rate(http_requests_total{code=~\"5..\"}[5m]))");
  const panel = r.formatted ?? "";
  ok("the tree shows the aggregation", panel.includes("aggregate sum by (job)"));
  ok("the tree shows the call", panel.includes("call      rate()"));
  ok("the tree shows the selector", panel.includes("selector  http_requests_total"));
  ok("the tree shows the matcher", panel.includes('matcher code=~"5.."'));
  ok("the tree shows the range", panel.includes("range   [5m]"));
  ok("the verdict describes the query in words", r.verdict.detail.includes("sum by (job)"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  ok("no em or en dashes anywhere in the output", !dashes.test(
    [panel, r.verdict.title, r.verdict.detail, ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""])].join("\n"),
  ));
}

// --- the tables are self-consistent ------------------------------------------
ok("every counter function is a range function",
  [...COUNTER_FUNCTIONS].every((n) => RANGE_FUNCTIONS.has(n)));
ok("aggregations and range functions do not overlap",
  [...AGGREGATIONS].every((n) => !RANGE_FUNCTIONS.has(n)));

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} promql checks pass`);
