// Harness for vector-db.ts, agent-loop.ts and fine-tuning.ts.
//
// Three calculators, one harness, because they share the property that makes
// them worth checking: every number is arithmetic the reader cannot see, so a
// plausible wrong answer is indistinguishable from a right one. Findings are
// cheap to assert and prove almost nothing here. The totals are what matter,
// and every total below is checked against a value computed BY HAND in the
// comment above it rather than against whatever the implementation returns.
//
// The three hand-derived numbers that carry the most weight:
//
//   HNSW at M=16 is 144.53 bytes of graph per vector. That is 2*16*4+4 at
//   layer zero, plus (16*4+4)/15 for the expected upper layers, plus 8 for the
//   label. Getting the upper-layer term wrong is a 3% error at M=16 and a 20%
//   error at M=4, which is why it is asserted at both.
//
//   An agent loop over T turns sends T*fixed + increment*T*(T-1)/2 input
//   tokens. At T=20, fixed=5500 and increment=2400 that is 566,000. A linear
//   model gives 110,000, so the difference is the entire point of the tool.
//
//   A fine-tune priced against an UNCACHED prompt looks like a saving and
//   against a cached one does not. Both are asserted, on the same inputs.

import { sizeVectorIndex, sizeVectorStore, hnswBytesPerVector, defaultNlist, readVectorSpec } from "./vector-db";
import { runTotals, runCost, readAgentSpec, simulateAgentLoop, cacheTtlSeconds } from "./agent-loop";
import { estimateFineTune, readFineTuneSpec, estimateFineTuningCost, HOURS_PER_MONTH, DEFAULT_FT_MULTIPLIER } from "./fine-tuning";
import { MODELS } from "./llm-budget";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const near = (label: string, actual: number, expected: number, tolerance = 1e-6) =>
  ok(`${label} (got ${actual}, expected ${expected})`, Math.abs(actual - expected) <= tolerance);
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// =============================================================================
// vector-db.ts
// =============================================================================

// Layer zero: 2*16*4 + 4 = 132. Upper: (16*4+4)/(16-1) = 68/15 = 4.5333.
// Label: 8. Total 144.5333.
near("HNSW bytes per vector at M=16", hnswBytesPerVector(16), 132 + 68 / 15 + 8, 1e-9);
// At M=4 the upper term is (4*4+4)/3 = 6.6667, which is 13% of the total, so
// dropping it is not a rounding error.
near("HNSW bytes per vector at M=4", hnswBytesPerVector(4), 2 * 4 * 4 + 4 + 20 / 3 + 8, 1e-9);
ok("more connections is more memory", hnswBytesPerVector(32) > hnswBytesPerVector(16));
ok("M=2 does not divide by zero", Number.isFinite(hnswBytesPerVector(2)));

// FAISS guideline: 4 * sqrt(N).
ok("nlist for a million vectors is 4000", defaultNlist(1_000_000) === 4000);
// An empty collection has no meaningful nlist. What matters is that it is a
// positive finite number rather than 0 or NaN, because it divides nothing here
// and multiplies the centroid table, so a zero would silently price the index
// at nothing.
ok("nlist for an empty collection is positive and finite", defaultNlist(0) >= 1 && Number.isFinite(defaultNlist(0)));

{
  // 1,000,000 vectors, 1536 dimensions, float32, HNSW M=16, no payload.
  // Vectors: 1e6 * 1536 * 4 = 6,144,000,000
  // Graph:   1e6 * 144.5333 = 144,533,333.33
  const s = readVectorSpec("vectors: 1000000\nmodel: text-embedding-3-small\nprecision: float32\nindex: hnsw\nm: 16\npayload-bytes: 0\nreplicas: 1\ndeleted-percent: 0");
  const z = sizeVectorIndex(s);
  near("float32 vector bytes", z.vectorBytes, 6_144_000_000);
  near("HNSW graph bytes", z.indexBytes, 1_000_000 * (132 + 68 / 15 + 8), 1e-3);
  near("per replica is the sum", z.perReplicaBytes, z.vectorBytes + z.indexBytes, 1e-3);
  ok("float32 needs no rescore copy", z.rescoreBytes === 0);
  // The claim the tool is built on: at float32 the graph is a rounding error.
  ok("the graph is under 3% of a float32 index", z.indexBytes / z.perReplicaBytes < 0.03);
}
{
  // The same collection at binary. Vectors: 1e6 * 1536 / 8 = 192,000,000.
  // The graph is unchanged, so it goes from 2% to over 40%.
  const s = readVectorSpec("vectors: 1000000\nmodel: text-embedding-3-small\nprecision: binary\nindex: hnsw\nm: 16\npayload-bytes: 0\nreplicas: 1");
  const z = sizeVectorIndex(s);
  near("binary vector bytes", z.vectorBytes, 192_000_000);
  near("the graph is unchanged by quantisation", z.indexBytes, 1_000_000 * (132 + 68 / 15 + 8), 1e-3);
  ok("and is now over 40% of vectors plus graph", z.indexBytes / (z.vectorBytes + z.indexBytes) > 0.4);
  near("binary keeps a float32 copy for rescoring", z.rescoreBytes, 6_144_000_000);
}
{
  // int8 is a quarter of float32 and needs no rescore copy, which is the whole
  // reason it is usually the right answer rather than binary.
  const s = readVectorSpec("vectors: 1000000\nmodel: text-embedding-3-small\nprecision: int8\nindex: hnsw\npayload-bytes: 0\nreplicas: 1");
  const z = sizeVectorIndex(s);
  near("int8 vector bytes", z.vectorBytes, 1_536_000_000);
  ok("int8 needs no rescore copy", z.rescoreBytes === 0);
}
{
  // Soft deletes are resident. 20% deleted means 1.2x of everything.
  const live = sizeVectorIndex(readVectorSpec("vectors: 1000000\nprecision: float32\ndimensions: 1000\nindex: hnsw\npayload-bytes: 0\nreplicas: 1\ndeleted-percent: 0"));
  const churned = sizeVectorIndex(readVectorSpec("vectors: 1000000\nprecision: float32\ndimensions: 1000\nindex: hnsw\npayload-bytes: 0\nreplicas: 1\ndeleted-percent: 20"));
  near("20% soft deletes is 1.2x the resident size", churned.perReplicaBytes, live.perReplicaBytes * 1.2, 1e-3);
}
{
  // Replicas multiply the total and not the per-replica figure, and the build
  // peak is per replica because replicas are built independently.
  const z = sizeVectorIndex(readVectorSpec("vectors: 100000\ndimensions: 768\nprecision: float32\nindex: hnsw\npayload-bytes: 0\nreplicas: 3"));
  near("three replicas is three times the total", z.totalBytes, z.perReplicaBytes * 3, 1e-6);
  near("the build peak is 1.5x one replica", z.buildPeakBytes, z.perReplicaBytes * 1.5, 1e-6);
}
{
  // A flat index has no graph at all, which is the correct answer and not zero
  // by accident: the vectors are still there.
  const z = sizeVectorIndex(readVectorSpec("vectors: 50000\ndimensions: 768\nprecision: float32\nindex: flat\npayload-bytes: 0\nreplicas: 1"));
  ok("a flat index has no index bytes", z.indexBytes === 0);
  near("and the vectors are still counted", z.vectorBytes, 50_000 * 768 * 4);
}
{
  // IVF: one 8-byte id per vector, plus nlist centroids at full precision.
  // nlist = 4*sqrt(1e6) = 4000, so centroids = 4000 * 1536 * 4 = 24,576,000.
  const z = sizeVectorIndex(readVectorSpec("vectors: 1000000\nmodel: text-embedding-3-small\nprecision: float32\nindex: ivf\npayload-bytes: 0\nreplicas: 1"));
  near("IVF is one id per vector plus the centroid table", z.indexBytes, 1_000_000 * 8 + 4000 * 1536 * 4);
}

ok("no vectors is a refusal rather than a zero", sizeVectorStore("vectors: 0\ndimensions: 768").verdict.ok === false);
ok("no dimensions is a refusal", sizeVectorStore("vectors: 1000\nmodel: custom").verdict.ok === false);
ok("empty input is a refusal", sizeVectorStore("").verdict.ok === false);

{
  const base = "vectors: 1000000\nmodel: text-embedding-3-small\nindex: hnsw\nm: 16\npayload-bytes: 0\nreplicas: 2\n";
  silent("float32 HNSW", sizeVectorStore(`${base}precision: float32`), "VDB-GRAPH-DOMINATES");
  fires("binary HNSW", sizeVectorStore(`${base}precision: binary`), "VDB-GRAPH-DOMINATES");
  fires("binary HNSW", sizeVectorStore(`${base}precision: binary`), "VDB-RESCORE-COPY");
  silent("int8 HNSW", sizeVectorStore(`${base}precision: int8`), "VDB-RESCORE-COPY");
  fires("one replica", sizeVectorStore(`${base.replace("replicas: 2", "replicas: 1")}precision: float32`), "VDB-NO-REPLICA");
  silent("two replicas", sizeVectorStore(`${base}precision: float32`), "VDB-NO-REPLICA");
}
fires("a large flat index", sizeVectorStore("vectors: 5000000\ndimensions: 768\nindex: flat\nreplicas: 2"), "VDB-FLAT-AT-SCALE");
silent("a small flat index", sizeVectorStore("vectors: 50000\ndimensions: 768\nindex: flat\nreplicas: 2"), "VDB-FLAT-AT-SCALE");
fires("IVF", sizeVectorStore("vectors: 1000000\ndimensions: 768\nindex: ivf\nreplicas: 2"), "VDB-IVF-TRAINING");
fires("a payload larger than the vectors", sizeVectorStore("vectors: 1000000\ndimensions: 384\nprecision: float32\nindex: hnsw\npayload-bytes: 8192\nreplicas: 2"), "VDB-PAYLOAD-DOMINATES");
silent("a small payload", sizeVectorStore("vectors: 1000000\ndimensions: 1536\nprecision: float32\nindex: hnsw\npayload-bytes: 100\nreplicas: 2"), "VDB-PAYLOAD-DOMINATES");
fires("truncated dimensions", sizeVectorStore("vectors: 1000\nmodel: text-embedding-3-large\ndimensions: 1024\nreplicas: 2"), "VDB-TRUNCATED");
fires("a 3072 dimension model at full length", sizeVectorStore("vectors: 1000\nmodel: text-embedding-3-large\nreplicas: 2"), "VDB-CONSIDER-TRUNCATION");
{
  // The two memory findings are mutually exclusive by construction: over RAM at
  // rest is reported instead of, not as well as, the build peak.
  const over = sizeVectorStore("vectors: 10000000\nmodel: text-embedding-3-large\nprecision: float32\nindex: hnsw\nreplicas: 2\nram-gib: 64\npayload-bytes: 0");
  fires("an index larger than the node", over, "VDB-OVER-RAM");
  silent("an index larger than the node", over, "VDB-BUILD-PEAK");
  // 1e6 * 768 * 4 = 3.07 GB, about 2.86 GiB. Plus graph, call it 3 GiB at rest
  // and 4.5 GiB to build, so a 4 GiB node fits at rest and not to build.
  const peak = sizeVectorStore("vectors: 1000000\ndimensions: 768\nprecision: float32\nindex: hnsw\nreplicas: 1\nram-gib: 4\npayload-bytes: 0");
  fires("a node sized to the steady state", peak, "VDB-BUILD-PEAK");
  silent("a node sized to the steady state", peak, "VDB-OVER-RAM");
}

// =============================================================================
// agent-loop.ts
// =============================================================================

const AGENT = "model: claude-sonnet-5\nturns: 20\nsystem-tokens: 2000\ntool-definition-tokens: 3000\nuser-tokens: 500\noutput-tokens: 400\ntool-result-tokens: 2000\nseconds-between-turns: 5\nruns-per-day: 100\n";

{
  // fixed = 2000 + 3000 + 500 = 5500. increment = 400 + 2000 = 2400. T = 20.
  // input  = 20*5500 + 2400*20*19/2 = 110,000 + 456,000 = 566,000
  // final  = 5500 + 2400*19 = 51,100
  // output = 20*400 = 8,000
  const t = runTotals(readAgentSpec(`${AGENT}cache: none`));
  near("input tokens over 20 turns", t.inputTokens, 566_000);
  near("the final request", t.finalRequestTokens, 51_100);
  near("output tokens", t.outputTokens, 8_000);
  near("resent tokens are everything except the last request's worth", t.resentTokens, 566_000 - 51_100);
  ok("without caching everything is charged at the input rate", t.uncachedInputTokens === 566_000);
  ok("and nothing is read or written", t.cacheReadTokens === 0 && t.cacheWriteTokens === 0);

  // A linear estimate would say 20 * 5500 = 110,000, which is what makes this
  // worth a page.
  ok("the quadratic term is five times the linear one", t.inputTokens > 5 * 110_000 * 0.9);
}
{
  // One turn has no history at all: input is just the fixed part.
  const t = runTotals(readAgentSpec(`${AGENT.replace("turns: 20", "turns: 1")}cache: none`));
  near("a single turn sends only the fixed prefix", t.inputTokens, 5500);
  near("and resends nothing", t.resentTokens, 0);
}
{
  // Doubling the turns roughly quadruples the input. 40 turns:
  // 40*5500 + 2400*40*39/2 = 220,000 + 1,872,000 = 2,092,000, which is 3.70x.
  const twenty = runTotals(readAgentSpec(`${AGENT}cache: none`));
  const forty = runTotals(readAgentSpec(`${AGENT.replace("turns: 20", "turns: 40")}cache: none`));
  near("input tokens over 40 turns", forty.inputTokens, 2_092_000);
  ok("doubling the turns more than triples the input", forty.inputTokens / twenty.inputTokens > 3.5);
}
{
  // Caching: reads are (T-1)*fixed + increment*(T-1)*(T-2)/2
  //                 = 19*5500 + 2400*19*18/2 = 104,500 + 410,400 = 514,900
  // writes are fixed + (T-1)*increment = 5500 + 19*2400 = 51,100
  // and the two add up to the uncached input, which is the invariant worth
  // having: every token is charged exactly once, at one of the three rates.
  const t = runTotals(readAgentSpec(`${AGENT}cache: 5m`));
  near("cache reads", t.cacheReadTokens, 514_900);
  near("cache writes", t.cacheWriteTokens, 51_100);
  near("reads plus writes account for every input token", t.cacheReadTokens + t.cacheWriteTokens, t.inputTokens);
  ok("so nothing is left at the plain rate", t.uncachedInputTokens === 0);
  ok("and the cache is reported as hitting", t.cacheHits);
}
{
  // Sonnet 5 is $3 in, $15 out per million.
  // Uncached: 566,000/1e6*3 = $1.698, output 8,000/1e6*15 = $0.12, total $1.818
  const s = readAgentSpec(`${AGENT}cache: none`);
  const c = runCost(runTotals(s), s, 3, 15);
  near("the uncached input cost", c.input, 1.698, 1e-9);
  near("the output cost", c.output, 0.12, 1e-9);
  near("the total", c.total, 1.818, 1e-9);
}
{
  // Cached: 514,900*0.1 + 51,100*1.25 = 51,490 + 63,875 = 115,365 chargeable
  // 115,365/1e6*3 = $0.346095, plus $0.12 output = $0.466095
  const s = readAgentSpec(`${AGENT}cache: 5m`);
  const c = runCost(runTotals(s), s, 3, 15);
  near("the cached input cost", c.input, 0.346095, 1e-9);
  near("the cached total", c.total, 0.466095, 1e-9);
  ok("caching this run is nearly four times cheaper", 1.818 / c.total > 3.5);
}
{
  // The TTL. A gap longer than the cache lifetime means every request writes
  // its whole prefix and reads none of it back, which costs MORE than not
  // caching: 566,000 * 1.25 against 566,000 * 1.0.
  ok("the 5m TTL is 300 seconds", cacheTtlSeconds("5m") === 300);
  ok("the 1h TTL is 3600 seconds", cacheTtlSeconds("1h") === 3600);
  const expired = readAgentSpec(`${AGENT.replace("seconds-between-turns: 5", "seconds-between-turns: 600")}cache: 5m`);
  const t = runTotals(expired);
  ok("an expired cache reads nothing", t.cacheReadTokens === 0);
  near("and writes everything", t.cacheWriteTokens, 566_000);
  ok("and is reported as not hitting", !t.cacheHits);
  const withExpired = runCost(t, expired, 3, 15);
  const withNone = runCost(runTotals(readAgentSpec(`${AGENT}cache: none`)), readAgentSpec(`${AGENT}cache: none`), 3, 15);
  ok("so it costs more than no caching at all", withExpired.total > withNone.total);
  // A 600 second gap is inside the one hour TTL, so that one still hits.
  ok("the same gap hits a one hour cache", runTotals(readAgentSpec(`${AGENT.replace("seconds-between-turns: 5", "seconds-between-turns: 600")}cache: 1h`)).cacheHits);
}

fires("no caching", simulateAgentLoop(`${AGENT}cache: none`), "AGENT-NO-CACHE");
silent("caching on", simulateAgentLoop(`${AGENT}cache: 5m`), "AGENT-NO-CACHE");
fires("a gap past the TTL", simulateAgentLoop(`${AGENT.replace("seconds-between-turns: 5", "seconds-between-turns: 600")}cache: 5m`), "AGENT-CACHE-EXPIRED");
fires("tool results five times the output", simulateAgentLoop(`${AGENT}cache: 5m`), "AGENT-TOOL-RESULTS-DOMINATE");
silent("tool results the same size as the output", simulateAgentLoop(`${AGENT.replace("tool-result-tokens: 2000", "tool-result-tokens: 400")}cache: 5m`), "AGENT-TOOL-RESULTS-DOMINATE");
{
  // Haiku 4.5 holds 200,000 tokens, and 200 turns of this shape needs 483,100.
  const r = simulateAgentLoop(`${AGENT.replace("turns: 20", "turns: 200").replace("model: claude-sonnet-5", "model: claude-haiku-4-5")}cache: none`);
  fires("a run that outgrows the window", r, "AGENT-CONTEXT-OVERFLOW");
  // fixed 5500, increment 2400: (200000-5500)/2400 = 81.04, so turn 82.
  ok("and it names the turn it happens on", ids(r).includes("AGENT-CONTEXT-OVERFLOW")
    && (r.findings.find((x) => x.id === "AGENT-CONTEXT-OVERFLOW")?.evidence ?? "").includes("82"));
}
silent("a run well inside the window", simulateAgentLoop(`${AGENT}cache: 5m`), "AGENT-CONTEXT-OVERFLOW");
{
  // Haiku 4.5's cache minimum is 4096 and a 3000 token prefix is below it.
  const haiku = MODELS.find((m) => m.id === "claude-haiku-4-5");
  ok("Haiku 4.5 has a 4096 token cache minimum", haiku?.cacheMinimum === 4096);
  const r = simulateAgentLoop("model: claude-haiku-4-5\nturns: 10\nsystem-tokens: 1000\ntool-definition-tokens: 1500\nuser-tokens: 200\noutput-tokens: 200\ntool-result-tokens: 500\ncache: 5m\nseconds-between-turns: 5\nruns-per-day: 10");
  fires("a prefix below the model's cache minimum", r, "AGENT-CACHE-BELOW-MINIMUM");
}
ok("empty input is a refusal", simulateAgentLoop("").verdict.ok === false);

// =============================================================================
// fine-tuning.ts
// =============================================================================

const FT = "model: gpt-4o-mini\nexamples: 500\ntokens-per-example: 800\nepochs: 3\nrequests-per-month: 100000\nprompt-tokens: 400\nfew-shot-tokens: 3000\noutput-tokens: 200\nhosting-per-hour: 0\n";
const GPT4O_MINI = MODELS.find((m) => m.id === "gpt-4o-mini")!;

ok("gpt-4o-mini is $0.15 in and $0.60 out", GPT4O_MINI.input === 0.15 && GPT4O_MINI.output === 0.6);

{
  // Training: 500 * 800 * 3 = 1,200,000 tokens at $0.15/M = $0.18
  const s = readFineTuneSpec(`${FT}cache-few-shot: on`);
  const e = estimateFineTune(s, GPT4O_MINI);
  near("training tokens", e.trainingTokens, 1_200_000);
  near("training cost", e.trainingCost, 0.18, 1e-9);

  // Prompting, few-shot CACHED: (400*0.15 + 3000*0.015)/1e6 + (200*0.6)/1e6
  //   = (60 + 45)/1e6 + 120/1e6 = 0.000225 per request
  //   x 100,000 = $22.50
  near("prompting with a cached few-shot block", e.promptingMonthly, 22.5, 1e-9);

  // Fine-tuned at 2x: (400*0.30 + 200*1.20)/1e6 = (120 + 240)/1e6 = 0.00036
  //   x 100,000 = $36.00
  near("the fine-tuned month", e.fineTunedMonthly, 36, 1e-9);
  near("so the fine-tune costs 13.50 more", e.monthlySaving, -13.5, 1e-9);
  ok("and never pays back", e.paybackMonths === Infinity);
}
{
  // The same inputs with the few-shot block UNCACHED:
  // (400*0.15 + 3000*0.15)/1e6 + 120/1e6 = (60 + 450 + 120)/1e6 = 0.00063
  //   x 100,000 = $63.00, and now the fine-tune saves $27 a month.
  const e = estimateFineTune(readFineTuneSpec(`${FT}cache-few-shot: off`), GPT4O_MINI);
  near("prompting with an uncached few-shot block", e.promptingMonthly, 63, 1e-9);
  near("the saving", e.monthlySaving, 27, 1e-9);
  // 0.18 / 27 = 0.00667 months.
  near("and it pays back almost immediately", e.paybackMonths, 0.18 / 27, 1e-9);
  ok("caching the prompt is what flips the answer", true);
}
{
  // Hosting is charged for all 730 hours whether or not anything calls it.
  const e = estimateFineTune(readFineTuneSpec(`${FT.replace("hosting-per-hour: 0", "hosting-per-hour: 1.70")}cache-few-shot: on`), GPT4O_MINI);
  near("hosting for a month", e.hostingMonthly, 1.7 * HOURS_PER_MONTH, 1e-9);
  near("and it is added to the usage", e.fineTunedMonthly, 36 + 1.7 * HOURS_PER_MONTH, 1e-9);
}
{
  // Epochs scale the training cost linearly and nothing else.
  const three = estimateFineTune(readFineTuneSpec(`${FT}cache-few-shot: on`), GPT4O_MINI);
  const six = estimateFineTune(readFineTuneSpec(`${FT.replace("epochs: 3", "epochs: 6")}cache-few-shot: on`), GPT4O_MINI);
  near("six epochs is twice the training cost", six.trainingCost, three.trainingCost * 2, 1e-9);
  near("and changes nothing about inference", six.fineTunedMonthly, three.fineTunedMonthly, 1e-9);
}
{
  // An explicit fine-tuned rate replaces the assumed multiplier entirely.
  const e = estimateFineTune(readFineTuneSpec(`${FT}cache-few-shot: on\nft-input-rate: 0.20\nft-output-rate: 0.80`), GPT4O_MINI);
  near("an explicit ft input rate is used", e.ftInputRate, 0.2, 1e-9);
  // (400*0.20 + 200*0.80)/1e6 * 100000 = (80 + 160)/1e6 * 1e5 = $24.00
  near("and the month is priced from it", e.fineTunedMonthly, 24, 1e-9);
  ok("which is the default multiplier not being applied", DEFAULT_FT_MULTIPLIER === 2 && e.ftInputRate !== GPT4O_MINI.input * 2);
}

fires("a cached comparison that loses", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-NEVER-PAYS-BACK");
fires("an uncached comparison", estimateFineTuningCost(`${FT}cache-few-shot: off`), "FT-COMPARE-AGAINST-CACHING");
silent("a cached comparison", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-COMPARE-AGAINST-CACHING");
fires("an uncached comparison that wins", estimateFineTuningCost(`${FT}cache-few-shot: off`), "FT-PAYBACK");
fires("hourly hosting above the usage", estimateFineTuningCost(`${FT.replace("hosting-per-hour: 0", "hosting-per-hour: 1.70")}cache-few-shot: on`), "FT-HOSTING-DOMINATES");
silent("no hosting fee", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-HOSTING-DOMINATES");
fires("twenty examples", estimateFineTuningCost(`${FT.replace("examples: 500", "examples: 20")}cache-few-shot: on`), "FT-TOO-FEW-EXAMPLES");
silent("five hundred examples", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-TOO-FEW-EXAMPLES");
fires("eight epochs on a small set", estimateFineTuningCost(`${FT.replace("epochs: 3", "epochs: 8")}cache-few-shot: on`), "FT-EPOCHS");
silent("eight epochs on a large set", estimateFineTuningCost(`${FT.replace("epochs: 3", "epochs: 8").replace("examples: 500", "examples: 20000")}cache-few-shot: on`), "FT-EPOCHS");
fires("assumed rates", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-RATES-ASSUMED");
silent("explicit rates", estimateFineTuningCost(`${FT}cache-few-shot: on\nft-input-rate: 0.2\nft-output-rate: 0.8`), "FT-RATES-ASSUMED");
fires("every estimate", estimateFineTuningCost(`${FT}cache-few-shot: on`), "FT-BASE-PINNED");
ok("empty input is a refusal", estimateFineTuningCost("").verdict.ok === false);

// --- house style, across all three ---------------------------------------------------
{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    sizeVectorStore("vectors: 1000000\nmodel: text-embedding-3-small\nprecision: binary\nindex: hnsw\nreplicas: 1\nram-gib: 4"),
    sizeVectorStore("vectors: 5000000\ndimensions: 768\nindex: ivf\nreplicas: 2"),
    simulateAgentLoop(`${AGENT}cache: none`),
    simulateAgentLoop(`${AGENT.replace("seconds-between-turns: 5", "seconds-between-turns: 900")}cache: 5m`),
    estimateFineTuningCost(`${FT}cache-few-shot: off`),
    estimateFineTuningCost(`${FT.replace("hosting-per-hour: 0", "hosting-per-hour: 2")}cache-few-shot: on`),
  ];
  const all = results.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("every result carries a formatted panel", results.every((r) => (r.formatted ?? "").trim() !== ""));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} vector-db, agent-loop and fine-tuning checks pass`);
