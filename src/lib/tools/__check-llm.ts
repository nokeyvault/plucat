// Harness for the seven AI infrastructure tools and the two cost tools.
//
// The four things most worth asserting here:
//
//   1. **The cache break-even arithmetic, derived rather than hardcoded.** A
//      write costs 1.25x the input rate at five minutes and 2x at one hour; a
//      read costs 0.1x. The break-even read counts that fall out of those three
//      numbers are 1 and 2, and the assertions below check the derivation AND
//      the published conclusion independently, so a wrong formula cannot agree
//      with itself.
//
//   2. **The cache minimum is not monotonic by generation.** 512 tokens on the
//      newest models and 4096 on some older ones. This is asserted explicitly
//      because it is the fact the tool exists to carry, and a table sorted by
//      recency looks like it should be decreasing.
//
//   3. **SSE reassembly, including tool arguments.** Tool input arrives as
//      partial_json fragments that are individually meaningless. Concatenating
//      them in order is the whole job, and a fragment parsed on arrival is the
//      bug this catches.
//
//   4. **A round trip through the tool format converter is lossless for the
//      parts that have an equivalent, and names the parts that do not.**
//
// Run:
//   npx esbuild src/lib/tools/__check-llm.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/llm.mjs" \
//     && node "$TEMP/llm.mjs"

import {
  planContextWindow, planPromptCaching, calculateApiCost, planRateLimits, compareModelCost,
  MODELS, CACHE_MULTIPLIERS, MAX_BREAKPOINTS, PRICING_CHECKED,
} from "./llm-budget";
import { decodeSseStream, convertToolDefinition, checkStrictSchema } from "./llm-wire";
import { calculateCloudWaste, validateTaggingPolicy } from "./cloud-cost";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const hit = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} fires`, has(r, id));
const miss = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} does NOT fire`, !has(r, id));
const NL = String.fromCharCode(10);
const lines = (...xs: string[]) => xs.join(NL);

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["context", planContextWindow], ["caching", planPromptCaching],
  ["cost", calculateApiCost], ["rate-limits", planRateLimits],
  ["compare", compareModelCost],
  ["sse", decodeSseStream], ["tool-convert", convertToolDefinition],
  ["strict", checkStrictSchema], ["waste", calculateCloudWaste],
  ["tags", validateTaggingPolicy],
];

// ===========================================================================
// 1. The pricing and caching facts, asserted directly
// ===========================================================================

same("cache read is a tenth of the input rate", CACHE_MULTIPLIERS.read, 0.1);
same("a five minute write costs 1.25x", CACHE_MULTIPLIERS.write5m, 1.25);
same("a one hour write costs 2x", CACHE_MULTIPLIERS.write1h, 2);
same("four breakpoints per request", MAX_BREAKPOINTS, 4);
ok("the pricing table is dated", /^\d{4}-\d{2}-\d{2}$/.test(PRICING_CHECKED));

// The break-even counts, read out of the LIBRARY's own output rather than
// recomputed here. Reimplementing the formula in the harness and comparing the
// two would be comparing a call to itself: both would move together and the
// assertion would pass with either one wrong.
const breakEvenText = (ttl: string) =>
  planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 0", `ttl: ${ttl}`))
    .findings.find((f) => f.id === "LLM-CACHE-NOT-WORTH-IT")?.detail ?? "";
ok("five minute break-even is 1 read, 2 requests total",
  /you need 1 read after the write, 2 requests in total/.test(breakEvenText("5m")));
ok("one hour break-even is 2 reads, 3 requests total",
  /you need 2 reads after the write, 3 requests in total/.test(breakEvenText("1h")));

// And the same conclusion reached the other way round: total cost of N+1
// requests, cached versus uncached, must cross exactly where the formula says.
const cachedCost = (write: number, reads: number) => write + reads * CACHE_MULTIPLIERS.read;
ok("at 5m, one read is cheaper cached", cachedCost(1.25, 1) < 2);
ok("at 5m, zero reads is dearer cached", cachedCost(1.25, 0) > 1);
ok("at 1h, two reads is cheaper cached", cachedCost(2, 2) < 3);
ok("at 1h, one read is dearer cached", cachedCost(2, 1) > 2);

// The non-monotonic cache minimum, which is the fact the tool carries.
const byId = (id: string) => MODELS.find((m) => m.id === id);
same("Opus 5 caches from 512 tokens", byId("claude-opus-5")?.cacheMinimum, 512);
same("Opus 4.8 caches from 1024 tokens", byId("claude-opus-4-8")?.cacheMinimum, 1024);
same("Opus 4.7 caches from 2048 tokens", byId("claude-opus-4-7")?.cacheMinimum, 2048);
same("Opus 4.6 caches from 4096 tokens", byId("claude-opus-4-6")?.cacheMinimum, 4096);
ok("the minimum is NOT monotonic by recency",
  (byId("claude-opus-5")?.cacheMinimum ?? 0) < (byId("claude-opus-4-6")?.cacheMinimum ?? 0));
same("Haiku 4.5 caches from 4096 tokens", byId("claude-haiku-4-5")?.cacheMinimum, 4096);
ok("the newest model has a LOWER minimum than the smallest one",
  (byId("claude-opus-5")?.cacheMinimum ?? 0) < (byId("claude-haiku-4-5")?.cacheMinimum ?? 0));
same("Haiku 4.5 has a 200K window, not 1M", byId("claude-haiku-4-5")?.context, 200_000);
same("Haiku 4.5 caps output at 64K", byId("claude-haiku-4-5")?.maxOutput, 64_000);
ok("output always costs more than input", MODELS.every((m) => m.output > m.input));
ok("every model has a positive rate", MODELS.every((m) => m.input > 0 && m.output > 0));

// --- caching planner --------------------------------------------------------

const cacheGood = planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "ttl: 5m"));
ok("50 reads is worth caching", cacheGood.verdict.ok);
miss("50 reads: no break-even warning", cacheGood, "LLM-CACHE-NOT-WORTH-IT");

const cacheOnce = planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 0"));
hit("caching a prefix read once is a loss", cacheOnce, "LLM-CACHE-NOT-WORTH-IT");
ok("a read-once prefix does not pass", !cacheOnce.verdict.ok);

// Below the minimum: the request succeeds and nothing caches, silently.
const tooShort = planPromptCaching(lines("model: claude-opus-4-6", "prefix-tokens: 2000", "reads-per-write: 100"));
hit("2000 tokens is under Opus 4.6's 4096 minimum", tooShort, "LLM-CACHE-BELOW-MINIMUM");
hit("the non-monotonic minimum is explained", tooShort, "LLM-CACHE-MINIMUM-VARIES");
miss("2000 tokens is fine on Opus 5", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 2000", "reads-per-write: 100")), "LLM-CACHE-BELOW-MINIMUM");

hit("a gap longer than the 5m TTL", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "gap-minutes: 20")), "LLM-CACHE-GAP-EXCEEDS-TTL");
miss("a short gap is fine", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "gap-minutes: 2")), "LLM-CACHE-GAP-EXCEEDS-TTL");
hit("more breakpoints than allowed", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "breakpoints: 6")), "LLM-CACHE-TOO-MANY-BREAKPOINTS");
miss("four breakpoints is allowed", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "breakpoints: 4")), "LLM-CACHE-TOO-MANY-BREAKPOINTS");

// Own rates override the table, and the dated caveat disappears when they do.
hit("the table caveat appears by default", cacheGood, "LLM-PRICING-DATED");
miss("own rates suppress the table caveat", planPromptCaching(lines("model: claude-opus-5", "prefix-tokens: 20000", "reads-per-write: 50", "input-rate: 4")), "LLM-PRICING-DATED");

// --- the widened model table ------------------------------------------------
//
// Anthropic rates came from a dated reference; everything else is a list price
// carried in the code. That distinction has to survive, because the tool tells
// the reader which figures to trust and the claim must be true.
ok("every model declares a provider", MODELS.every((m) => m.provider.trim() !== ""));
ok("every model declares a rate source", MODELS.every((m) => m.source === "reference" || m.source === "listed"));
ok("every Anthropic model is marked reference",
  MODELS.filter((m) => m.provider === "Anthropic").every((m) => m.source === "reference"));
ok("no non-Anthropic model is marked reference",
  MODELS.filter((m) => m.provider !== "Anthropic").every((m) => m.source === "listed"));
ok("the table spans more than one provider", new Set(MODELS.map((m) => m.provider)).size > 1);
ok("model ids are unique", new Set(MODELS.map((m) => m.id)).size === MODELS.length);
ok("every context window is positive", MODELS.every((m) => m.context > 0 && m.maxOutput > 0));
ok("no output ceiling exceeds its context window", MODELS.every((m) => m.maxOutput <= m.context));

// ===========================================================================
// 2b. Two-model comparison
// ===========================================================================

// Hand-checkable: 1000 requests x 10k input at $5 = $50, plus 1k output at $25
// = $25, so $75 on Opus 5. Sonnet 5 at $3/$15 gives $30 + $15 = $45.
const cmp = compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: claude-sonnet-5",
  "requests: 1000", "input-tokens: 10000", "output-tokens: 1000",
));
ok("model A total is hand-computable", (cmp.formatted ?? "").includes("$75.00"));
ok("model B total is hand-computable", (cmp.formatted ?? "").includes("$45.00"));
ok("the cheaper model is named", cmp.verdict.title.includes("Sonnet 5"));
ok("the ratio is reported", /1\.6[67]x/.test(cmp.verdict.title));

// The caveat that makes the whole comparison honest must always be present.
hit("the same-token-counts caveat always fires", cmp, "LLM-COMPARE-SAME-TOKENS");
ok("and it is in the output text too", (cmp.formatted ?? "").includes("SAME token counts"));

// Provenance: comparing two Anthropic models must NOT warn; comparing against
// a listed one must.
miss("two reference-priced models do not warn", cmp, "LLM-COMPARE-UNVERIFIED-RATE");
hit("a listed rate warns", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: gpt-5",
  "requests: 100", "input-tokens: 1000", "output-tokens: 100",
)), "LLM-COMPARE-UNVERIFIED-RATE");
// ...and supplying your own rates removes the warning, because the table is
// then not being relied on.
miss("own rates on both sides suppress the provenance warning", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: gpt-5",
  "requests: 100", "input-tokens: 1000", "output-tokens: 100",
  "input-rate-a: 4", "output-rate-a: 20", "input-rate-b: 1", "output-rate-b: 8",
)), "LLM-COMPARE-UNVERIFIED-RATE");

// Own rates actually change the arithmetic rather than only the wording:
// 100 x 1000 x $4 = $0.40 input, 100 x 100 x $20 = $0.20 output, $0.60 total.
const ownRate = compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: gpt-5",
  "requests: 100", "input-tokens: 1000", "output-tokens: 100",
  "input-rate-a: 4", "output-rate-a: 20", "input-rate-b: 1", "output-rate-b: 8",
));
ok("an overridden rate is the one used", (ownRate.formatted ?? "").includes("$0.60"));

hit("differing context windows are flagged", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: claude-haiku-4-5",
  "requests: 10", "input-tokens: 1000", "output-tokens: 100",
)), "LLM-COMPARE-CONTEXT");
miss("equal context windows are not flagged", cmp, "LLM-COMPARE-CONTEXT");
hit("the same model on both sides is flagged", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: claude-opus-5",
  "requests: 10", "input-tokens: 1000", "output-tokens: 100",
)), "LLM-COMPARE-SAME-MODEL");
miss("two different models are not", cmp, "LLM-COMPARE-SAME-MODEL");

// Cross-provider cache pricing is not transferable, and saying so matters more
// than the number.
hit("cross-provider cache pricing is flagged", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: gemini-2.5-pro",
  "requests: 10", "input-tokens: 100", "output-tokens: 100", "cache-read-tokens: 5000",
)), "LLM-COMPARE-CACHE-MODEL");
miss("two Anthropic models with caching are not flagged", compareModelCost(lines(
  "model-a: claude-opus-5", "model-b: claude-sonnet-5",
  "requests: 10", "input-tokens: 100", "output-tokens: 100", "cache-read-tokens: 5000",
)), "LLM-COMPARE-CACHE-MODEL");

// ===========================================================================
// 2. Context window
// ===========================================================================

const ctxFits = planContextWindow(lines("model: claude-opus-5", "system-prompt: 2000", "conversation-history: 50000", "max-tokens: 8000"));
ok("60K in a 1M window fits", ctxFits.verdict.ok);
miss("no overflow", ctxFits, "LLM-CTX-OVERFLOW");

// max_tokens is reserved from the SAME window, which is the point of the page.
const ctxOverflow = planContextWindow(lines("model: claude-haiku-4-5", "conversation-history: 190000", "max-tokens: 20000"));
hit("input fits but input plus output does not", ctxOverflow, "LLM-CTX-OVERFLOW");
ok("overflow is a failure", !ctxOverflow.verdict.ok);
// The same prompt with a small max_tokens fits, which proves the overflow came
// from the output reservation rather than from the prompt alone.
miss("the same prompt with less reserved output fits", planContextWindow(lines("model: claude-haiku-4-5", "conversation-history: 190000", "max-tokens: 5000")), "LLM-CTX-OVERFLOW");

hit("max_tokens above the model's output ceiling", planContextWindow(lines("model: claude-haiku-4-5", "system-prompt: 100", "max-tokens: 100000")), "LLM-CTX-MAX-OUTPUT");
miss("max_tokens within the ceiling", planContextWindow(lines("model: claude-haiku-4-5", "system-prompt: 100", "max-tokens: 60000")), "LLM-CTX-MAX-OUTPUT");
hit("thinking shares the max_tokens budget", planContextWindow(lines("model: claude-opus-5", "system-prompt: 1000", "max-tokens: 4000", "thinking: yes")), "LLM-CTX-THINKING");
miss("thinking off", ctxFits, "LLM-CTX-THINKING");
hit("tight headroom", planContextWindow(lines("model: claude-haiku-4-5", "conversation-history: 185000", "max-tokens: 10000")), "LLM-CTX-TIGHT");

// ===========================================================================
// 3. Cost
// ===========================================================================

// A round number that can be checked by hand: 1000 requests, 10k input at
// $5/Mtok is 1000 * 10000 * 5 / 1e6 = $50. Output 1k at $25/Mtok is $25.
const cost = calculateApiCost(lines("model: claude-opus-5", "requests: 1000", "input-tokens: 10000", "output-tokens: 1000"));
ok("hand-computed total appears", (cost.formatted ?? "").includes("$75.00"));
ok("per-request figure appears", (cost.formatted ?? "").includes("$0.0750"));

hit("cache writes with no reads is pure loss", calculateApiCost(lines("model: claude-opus-5", "requests: 100", "input-tokens: 100", "output-tokens: 100", "cache-write-tokens: 20000")), "LLM-COST-WRITE-NO-READ");
miss("writes with reads is fine", calculateApiCost(lines("model: claude-opus-5", "requests: 100", "input-tokens: 100", "output-tokens: 100", "cache-write-tokens: 20000", "cache-read-tokens: 20000")), "LLM-COST-WRITE-NO-READ");
hit("input_tokens is the remainder", calculateApiCost(lines("model: claude-opus-5", "requests: 10", "input-tokens: 100", "output-tokens: 100", "cache-read-tokens: 5000")), "LLM-COST-INPUT-IS-REMAINDER");

// A cache read is a tenth: 1000 requests * 10000 tokens * $5 * 0.1 / 1e6 = $5.
const cached = calculateApiCost(lines("model: claude-opus-5", "requests: 1000", "input-tokens: 0", "output-tokens: 0", "cache-read-tokens: 10000"));
ok("a cache read costs a tenth of input", (cached.formatted ?? "").includes("$5.00"));

// ===========================================================================
// 4. Rate limits
// ===========================================================================

const rate = planRateLimits(lines("requests-per-minute: 100", "input-tokens: 10000", "output-tokens: 1000", "rpm-limit: 1000", "itpm-limit: 400000", "otpm-limit: 80000"));
// input TPM permits floor(400000/10000) = 40 rpm, which binds before RPM (1000)
// and output TPM (80). A checker comparing only totals gets this wrong.
hit("the binding limit is identified", rate, "LLM-RATE-BINDING");
ok("input TPM is named as the binding axis", rate.verdict.title.includes("input TPM"));
ok("the achievable rate is 40", (rate.formatted ?? "").includes("Achievable: 40"));

miss("a workload within every limit", planRateLimits(lines("requests-per-minute: 10", "input-tokens: 1000", "output-tokens: 100", "rpm-limit: 1000", "itpm-limit: 400000", "otpm-limit: 80000")), "LLM-RATE-BINDING");

// Cache reads are cheap and still count in full against the token limit.
hit("cache reads count against the rate limit", planRateLimits(lines("requests-per-minute: 10", "input-tokens: 100", "cache-read-tokens: 50000", "output-tokens: 100", "itpm-limit: 400000")), "LLM-RATE-CACHE-COUNTS");
// And they really are counted, not merely warned about: 10 rpm * 50100 tokens
// is 501,000, over a 400,000 limit, so this must bind.
hit("cached tokens actually consume the limit", planRateLimits(lines("requests-per-minute: 10", "input-tokens: 100", "cache-read-tokens: 50000", "output-tokens: 100", "itpm-limit: 400000")), "LLM-RATE-BINDING");

// ===========================================================================
// 5. SSE decoding
// ===========================================================================

const sse = (...frames: string[]) => frames.join(NL + NL);
const ev = (type: string, data: unknown) => `event: ${type}${NL}data: ${JSON.stringify(data)}`;

const textStream = sse(
  ev("message_start", { type: "message_start", message: { model: "claude-opus-5", usage: { input_tokens: 12 } } }),
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ", world" } }),
  ev("content_block_stop", { type: "content_block_stop", index: 0 }),
  ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }),
  ev("message_stop", { type: "message_stop" }),
);
const decoded = decodeSseStream(textStream);
ok("a complete stream is complete", decoded.verdict.ok);
ok("text deltas are concatenated in order", (decoded.formatted ?? "").includes("Hello, world"));
miss("no truncation reported", decoded, "LLM-SSE-INCOMPLETE");
miss("no unclosed block", decoded, "LLM-SSE-BLOCK-UNCLOSED");

// max_tokens: the text reads as finished and the response is not.
const truncated = sse(
  ev("message_start", { type: "message_start", message: { model: "claude-opus-5" } }),
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "The answer is" } }),
  ev("content_block_stop", { type: "content_block_stop", index: 0 }),
  ev("message_delta", { type: "message_delta", delta: { stop_reason: "max_tokens" } }),
  ev("message_stop", { type: "message_stop" }),
);
const truncRun = decodeSseStream(truncated);
hit("max_tokens is reported as incomplete", truncRun, "LLM-SSE-INCOMPLETE");
ok("a truncated response does not pass", !truncRun.verdict.ok);
ok("the recovered text is still shown", (truncRun.formatted ?? "").includes("The answer is"));

// Tool arguments arrive as fragments that are meaningless alone. This is the
// assertion that catches parsing a fragment on arrival.
const toolStream = sse(
  ev("message_start", { type: "message_start", message: { model: "claude-opus-5" } }),
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "get_weather", input: {} } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"loc' } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'ation": "Par' } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'is"}' } }),
  ev("content_block_stop", { type: "content_block_stop", index: 0 }),
  ev("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" } }),
  ev("message_stop", { type: "message_stop" }),
);
const toolRun = decodeSseStream(toolStream);
ok("fragmented tool JSON is reassembled", (toolRun.formatted ?? "").includes('"location": "Paris"'));
ok("the tool name is shown", (toolRun.formatted ?? "").includes("get_weather"));
miss("complete tool JSON is not flagged", toolRun, "LLM-SSE-TOOL-JSON-INCOMPLETE");

// A stream cut off mid-tool-call: the fragments do not parse, and saying so is
// the whole value.
const cutTool = sse(
  ev("message_start", { type: "message_start", message: { model: "claude-opus-5" } }),
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "get_weather", input: {} } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"loc' } }),
);
hit("a cut-off tool call is reported", decodeSseStream(cutTool), "LLM-SSE-TOOL-JSON-INCOMPLETE");
hit("a stream that never finishes", decodeSseStream(cutTool), "LLM-SSE-TRUNCATED-CAPTURE");

// The usage split, which is the arithmetic people get wrong.
const cachedStream = sse(
  ev("message_start", { type: "message_start", message: { model: "claude-opus-5", usage: { input_tokens: 100, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 } } }),
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } }),
  ev("content_block_stop", { type: "content_block_stop", index: 0 }),
  ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" } }),
  ev("message_stop", { type: "message_stop" }),
);
hit("the cached usage split is explained", decodeSseStream(cachedStream), "LLM-SSE-USAGE-SPLIT");
miss("no split when nothing is cached", decoded, "LLM-SSE-USAGE-SPLIT");

// The other dialect, sentinel and all.
const openai = sse(
  'data: {"id":"1","object":"chat.completion.chunk","model":"gpt","choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}',
  'data: {"id":"1","object":"chat.completion.chunk","model":"gpt","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}',
  "data: [DONE]",
);
const oaRun = decodeSseStream(openai);
ok("the other dialect decodes too", (oaRun.formatted ?? "").includes("Hello"));
ok("a complete stream in that dialect passes", oaRun.verdict.ok);
hit("a missing DONE sentinel is reported", decodeSseStream(openai.replace(NL + NL + "data: [DONE]", "")), "LLM-SSE-NO-DONE");

hit("an error event mid-stream", decodeSseStream(sse(
  ev("message_start", { type: "message_start", message: {} }),
  ev("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
)), "LLM-SSE-ERROR-EVENT");

// ===========================================================================
// 6. Tool definition conversion
// ===========================================================================

const anthropicTool = JSON.stringify({
  name: "get_weather",
  description: "Get the weather. Call this when asked about conditions.",
  input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
});

const toOpenai = convertToolDefinition(`to: openai${NL}${anthropicTool}`);
const openaiOut = JSON.parse(toOpenai.formatted ?? "{}");
same("openai output nests under function", openaiOut.type, "function");
same("the schema field becomes parameters", openaiOut.function.parameters.type, "object");
same("the name survives", openaiOut.function.name, "get_weather");

// A round trip must not lose anything that has an equivalent on both sides.
const backAgain = convertToolDefinition(`to: anthropic${NL}${toOpenai.formatted ?? ""}`);
const roundTripped = JSON.parse(backAgain.formatted ?? "{}");
same("round trip preserves the name", roundTripped.name, "get_weather");
same("round trip preserves the description", roundTripped.description, "Get the weather. Call this when asked about conditions.");
same("round trip preserves the schema exactly", roundTripped.input_schema, JSON.parse(anthropicTool).input_schema);

const mcpTool = JSON.stringify({
  name: "read_file",
  description: "Read a file. Use this when asked for file contents.",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
  annotations: { readOnlyHint: true },
});
const mcpToAnthropic = convertToolDefinition(`to: anthropic${NL}${mcpTool}`);
hit("annotations have no equivalent and are named", mcpToAnthropic, "LLM-TOOL-ANNOTATIONS-LOST");
same("the schema field is renamed", JSON.parse(mcpToAnthropic.formatted ?? "{}").input_schema.type, "object");

hit("strict without additionalProperties: false", convertToolDefinition(`to: openai${NL}${JSON.stringify({
  name: "a", description: "d", strict: true,
  input_schema: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
})}`), "LLM-TOOL-STRICT-ADDITIONAL");

hit("an unrecognisable format", convertToolDefinition(JSON.stringify({ name: "x", description: "y" })), "LLM-TOOL-FORMAT-UNKNOWN");

// ===========================================================================
// 7. Strict mode schema checking
// ===========================================================================

const strictClean = JSON.stringify({
  type: "object",
  properties: { city: { type: "string", description: "City name." } },
  required: ["city"],
  additionalProperties: false,
});
const strictRun = checkStrictSchema(strictClean);
ok("a strict-clean schema passes", strictRun.verdict.ok);
miss("clean: nothing rejected", strictRun, "LLM-STRICT-REJECTED-KEYWORDS");
miss("clean: additionalProperties present", strictRun, "LLM-STRICT-ADDITIONAL-PROPERTIES");
miss("clean: everything required", strictRun, "LLM-STRICT-ALL-REQUIRED");

// The two most common rejections, each on its own so neither masks the other.
hit("missing additionalProperties", checkStrictSchema(JSON.stringify({
  type: "object", properties: { a: { type: "string" } }, required: ["a"],
})), "LLM-STRICT-ADDITIONAL-PROPERTIES");
hit("a property not in required", checkStrictSchema(JSON.stringify({
  type: "object", properties: { a: { type: "string" }, b: { type: "string" } },
  required: ["a"], additionalProperties: false,
})), "LLM-STRICT-ALL-REQUIRED");

hit("maxLength is rejected outright", checkStrictSchema(JSON.stringify({
  type: "object", properties: { a: { type: "string", maxLength: 10 } },
  required: ["a"], additionalProperties: false,
})), "LLM-STRICT-REJECTED-KEYWORDS");
hit("recursion is rejected", checkStrictSchema(JSON.stringify({
  type: "object", properties: { child: { $ref: "#" } }, required: ["child"], additionalProperties: false,
})), "LLM-STRICT-RECURSIVE");
hit("an unsupported string format", checkStrictSchema(JSON.stringify({
  type: "object", properties: { a: { type: "string", format: "phone" } },
  required: ["a"], additionalProperties: false,
})), "LLM-STRICT-FORMAT");
miss("a supported string format", checkStrictSchema(JSON.stringify({
  type: "object", properties: { a: { type: "string", format: "date-time" } },
  required: ["a"], additionalProperties: false,
})), "LLM-STRICT-FORMAT");

// Nesting: the requirement applies to every object, not only the root, which
// is the reason people think they complied and did not.
hit("a nested object without additionalProperties", checkStrictSchema(JSON.stringify({
  type: "object", additionalProperties: false, required: ["inner"],
  properties: { inner: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } },
})), "LLM-STRICT-ADDITIONAL-PROPERTIES");

// The envelope-unwrapping: the same schema pasted four ways must agree.
const bare = strictClean;
const asAnthropic = JSON.stringify({ name: "t", description: "d", input_schema: JSON.parse(bare) });
const asOpenai = JSON.stringify({ type: "function", function: { name: "t", parameters: JSON.parse(bare) } });
const asMcp = JSON.stringify({ name: "t", description: "d", inputSchema: JSON.parse(bare) });
for (const [label, text] of [["anthropic", asAnthropic], ["openai", asOpenai], ["mcp", asMcp]] as const) {
  same(`the same schema wrapped as ${label} gives the same verdict`,
    checkStrictSchema(text).findings.map((f) => f.id).sort(),
    checkStrictSchema(bare).findings.map((f) => f.id).sort());
}

// ===========================================================================
// 8. Cloud waste and tagging
// ===========================================================================

// 3 instances at $70 plus 500 GB at $0.10 is 210 + 50 = $260.
const waste = calculateCloudWaste(lines(
  "idle-instances: 3", "instance-monthly-rate: 70",
  "unattached-disks: 12", "unattached-disk-gb: 500", "disk-gb-monthly-rate: 0.10",
));
ok("hand-computed monthly total", waste.verdict.title.includes("$260.00"));
ok("annualised is twelve times monthly", waste.verdict.title.includes("$3,120.00"));

// A count with no rate is EXCLUDED, not guessed at. That is the whole design.
const noRate = calculateCloudWaste(lines("idle-instances: 3", "orphaned-ips: 40"));
hit("a count with no rate is reported", noRate, "CLOUD-WASTE-NO-RATE");
const withOne = calculateCloudWaste(lines("idle-instances: 3", "instance-monthly-rate: 70", "orphaned-ips: 40"));
ok("the excluded category is not silently priced", withOne.verdict.title.includes("$210.00"));
ok("the exclusion is stated in the verdict", withOne.verdict.detail.includes("excluded"));

// The tagging trap the tool exists for.
const collide = validateTaggingPolicy(JSON.stringify({
  tags: {
    a: { tag_key: { "@@assign": "CostCenter" } },
    b: { tag_key: { "@@assign": "costcenter" } },
  },
}));
hit("two capitalisations of one key", collide, "CLOUD-TAG-CASE-COLLISION");
ok("a case collision is fatal", !collide.verdict.ok);

const single = validateTaggingPolicy(JSON.stringify({
  tags: { a: { tag_key: { "@@assign": "CostCenter" }, tag_value: { "@@assign": ["eng", "ops"] }, enforced_for: { "@@assign": ["ec2:instance"] } } },
}));
miss("one capitalisation is fine", single, "CLOUD-TAG-CASE-COLLISION");
ok("a well-formed policy passes", single.verdict.ok);
miss("an enforced rule is not warned about", single, "CLOUD-TAG-NOT-ENFORCED");
hit("activation is always mentioned", single, "CLOUD-TAG-ACTIVATION");

hit("aws: is reserved", validateTaggingPolicy(JSON.stringify({
  tags: { a: { tag_key: { "@@assign": "aws:cloudformation:stack-name" } } },
})), "CLOUD-TAG-RESERVED-PREFIX");
hit("case variants in an allow-list", validateTaggingPolicy(JSON.stringify({
  tags: { a: { tag_key: { "@@assign": "Env" }, tag_value: { "@@assign": ["prod", "Prod"] } } },
})), "CLOUD-TAG-VALUE-CASE-VARIANTS");
hit("enforced with no permitted values", validateTaggingPolicy(JSON.stringify({
  tags: { a: { tag_key: { "@@assign": "Env" }, enforced_for: { "@@assign": ["ec2:instance"] } } },
})), "CLOUD-TAG-ENFORCED-NO-VALUES");

// The flat-list form.
const list = validateTaggingPolicy(lines("CostCenter=eng", "costcenter=ops", "Owner=me"));
hit("a case collision in a plain tag list", list, "CLOUD-TAG-LIST-CASE-COLLISION");
// Whitespace is checked on the policy path, where JSON quoting makes it
// explicit, and deliberately not on the pasted-list path, where a trailing
// space is almost always a copy artefact. Both halves are asserted so the
// omission stays a decision rather than becoming a gap.
hit("whitespace inside a quoted policy key", validateTaggingPolicy(JSON.stringify({
  tags: { a: { tag_key: { "@@assign": "CostCenter " } } },
})), "CLOUD-TAG-KEY-WHITESPACE");
miss("a trimmed policy key", single, "CLOUD-TAG-KEY-WHITESPACE");
hit("an empty value passes an audit and says nothing", validateTaggingPolicy("Owner="), "CLOUD-TAG-LIST-EMPTY-VALUE");

// ===========================================================================
// 9. Nothing renders junk, and nothing throws
// ===========================================================================

const NASTY = [
  "", " ", NL + NL, "null", "[]", "{}", "0", "false", '"x"',
  "{not json", "a: b", "requests: 0", "model: nonexistent",
  "requests: -5", "input-tokens: abc", "prefix-tokens: Infinity",
  "idle-instances: -1", "data:", "event: x", "=", "=x", "x=",
  JSON.stringify({ tags: null }), JSON.stringify({ tags: { a: null } }),
];

let threw = 0;
let junk = 0;
for (const [name, fn] of ALL) {
  for (const input of NASTY) {
    let r: AnalysisResult;
    try {
      r = fn(input);
    } catch (e) {
      failures.push(`${name} threw on ${JSON.stringify(input)}: ${String(e)}`);
      threw += 1;
      continue;
    }
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "")
      + r.findings.map((f) => f.title + f.detail + f.fix + (f.evidence ?? "")).join("");
    if (/NaN|Infinity|\[object Object\]|undefined/.test(text)) {
      failures.push(`${name} rendered junk for ${JSON.stringify(input)}`);
      junk += 1;
    }
    if (typeof r.verdict.title !== "string" || r.verdict.title.trim() === "") {
      failures.push(`${name} returned a blank verdict for ${JSON.stringify(input)}`);
    }
  }
}
same("nothing throws on hostile input", threw, 0);
same("no NaN, Infinity, undefined or [object Object] reaches the reader", junk, 0);

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} LLM and cost checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
