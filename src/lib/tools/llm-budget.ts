// Four calculators over the arithmetic of running an LLM API in production:
// context window budgeting, prompt cache break-even, cost, and rate limits.
//
// **On the pricing table below.** Published rates change, and a table baked
// into a static page goes stale silently. Two things guard against that: every
// figure carries the date it was checked and the page says so, and every
// calculator here accepts your own rates, which override the table entirely.
// If you are pricing something that matters, enter your own numbers; the table
// is a convenience, not an authority.
//
// Nothing here calls an API. The token counts you supply are yours to measure,
// because an accurate count needs the provider's tokenizer and this page ships
// none: see the note on every page about why an approximation is not offered.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";
import { readText } from "./spec-form";
import { toParams } from "./form-report";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to calculate", what),
  findings: [],
});

/** The date the rates below were last checked against published pricing. */
export const PRICING_CHECKED = "2026-06-24";

export interface ModelFacts {
  id: string;
  label: string;
  /** Who bills you for it. Shown in the picker so the list stays readable. */
  provider: string;
  /**
   * How much to trust the two rates below.
   *
   * "reference" was taken from a dated pricing reference. "listed" came from
   * published list prices and has NOT been re-checked against a live source,
   * so it is a starting point rather than an authority. The distinction is
   * surfaced on the page rather than hidden, because a cost forecast that is
   * quietly wrong is worse than one that says it might be.
   *
   * Either way the visitor's own rates override the table entirely, which is
   * the path the tool is really built around.
   */
  source: "reference" | "listed";
  /** Context window, in tokens. */
  context: number;
  /** Maximum output tokens in one response. */
  maxOutput: number;
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
  /**
   * Smallest prefix that will cache, in tokens. Below this the request is
   * accepted and simply not cached, with no error and no warning.
   *
   * This is NOT monotonic across generations, which is the trap: it is 512 on
   * the newest models and 4096 on some older ones, so a prompt that caches on
   * a new model silently stops caching if you move it back.
   */
  cacheMinimum: number;
}

export const MODELS: ModelFacts[] = [
  // Anthropic. Taken from a dated pricing reference, see PRICING_CHECKED.
  { id: "claude-fable-5", label: "Claude Fable 5", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 10, output: 50, cacheMinimum: 512 },
  { id: "claude-opus-5", label: "Claude Opus 5", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 5, output: 25, cacheMinimum: 512 },
  { id: "claude-opus-4-8", label: "Claude Opus 4.8", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 5, output: 25, cacheMinimum: 1024 },
  { id: "claude-opus-4-7", label: "Claude Opus 4.7", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 5, output: 25, cacheMinimum: 2048 },
  { id: "claude-opus-4-6", label: "Claude Opus 4.6", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 5, output: 25, cacheMinimum: 4096 },
  { id: "claude-sonnet-5", label: "Claude Sonnet 5", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 3, output: 15, cacheMinimum: 1024 },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", provider: "Anthropic", source: "reference", context: 1_000_000, maxOutput: 128_000, input: 3, output: 15, cacheMinimum: 1024 },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", provider: "Anthropic", source: "reference", context: 200_000, maxOutput: 64_000, input: 1, output: 5, cacheMinimum: 4096 },

  // Everything below is "listed": published list prices that have NOT been
  // re-checked against a live source. They are here so a comparison is not
  // Anthropic-only, and they are prefills rather than claims. Enter your own
  // rates for anything you are actually budgeting against.
  //
  // Cache economics differ per provider and several do automatic caching with
  // no minimum you control, so cacheMinimum is 0 where it is not a knob. The
  // caching planner refuses to reason about those rather than guessing.
  { id: "gpt-5", label: "GPT-5", provider: "OpenAI", source: "listed", context: 400_000, maxOutput: 128_000, input: 1.25, output: 10, cacheMinimum: 1024 },
  { id: "gpt-5-mini", label: "GPT-5 mini", provider: "OpenAI", source: "listed", context: 400_000, maxOutput: 128_000, input: 0.25, output: 2, cacheMinimum: 1024 },
  { id: "gpt-5-nano", label: "GPT-5 nano", provider: "OpenAI", source: "listed", context: 400_000, maxOutput: 128_000, input: 0.05, output: 0.4, cacheMinimum: 1024 },
  { id: "gpt-4.1", label: "GPT-4.1", provider: "OpenAI", source: "listed", context: 1_047_576, maxOutput: 32_768, input: 2, output: 8, cacheMinimum: 1024 },
  { id: "gpt-4.1-mini", label: "GPT-4.1 mini", provider: "OpenAI", source: "listed", context: 1_047_576, maxOutput: 32_768, input: 0.4, output: 1.6, cacheMinimum: 1024 },
  { id: "gpt-4o", label: "GPT-4o", provider: "OpenAI", source: "listed", context: 128_000, maxOutput: 16_384, input: 2.5, output: 10, cacheMinimum: 1024 },
  { id: "gpt-4o-mini", label: "GPT-4o mini", provider: "OpenAI", source: "listed", context: 128_000, maxOutput: 16_384, input: 0.15, output: 0.6, cacheMinimum: 1024 },
  { id: "o3", label: "o3", provider: "OpenAI", source: "listed", context: 200_000, maxOutput: 100_000, input: 2, output: 8, cacheMinimum: 1024 },

  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "Google", source: "listed", context: 1_048_576, maxOutput: 65_536, input: 1.25, output: 10, cacheMinimum: 0 },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", provider: "Google", source: "listed", context: 1_048_576, maxOutput: 65_536, input: 0.3, output: 2.5, cacheMinimum: 0 },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite", provider: "Google", source: "listed", context: 1_048_576, maxOutput: 65_536, input: 0.1, output: 0.4, cacheMinimum: 0 },

  { id: "deepseek-chat", label: "DeepSeek V3", provider: "DeepSeek", source: "listed", context: 128_000, maxOutput: 8_192, input: 0.27, output: 1.1, cacheMinimum: 0 },
  { id: "deepseek-reasoner", label: "DeepSeek R1", provider: "DeepSeek", source: "listed", context: 128_000, maxOutput: 64_000, input: 0.55, output: 2.19, cacheMinimum: 0 },

  { id: "mistral-large", label: "Mistral Large", provider: "Mistral", source: "listed", context: 128_000, maxOutput: 128_000, input: 2, output: 6, cacheMinimum: 0 },
  { id: "grok-4", label: "Grok 4", provider: "xAI", source: "listed", context: 256_000, maxOutput: 64_000, input: 3, output: 15, cacheMinimum: 0 },
];

/**
 * Cache pricing multipliers, applied to the base input rate.
 *
 * A read is a tenth of the input price. A write is MORE than the input price,
 * which is the part people leave out of the arithmetic: caching something read
 * only once costs more than not caching it.
 */
export const CACHE_MULTIPLIERS = {
  read: 0.1,
  write5m: 1.25,
  write1h: 2.0,
} as const;

/** Maximum cache_control breakpoints in one request. */
export const MAX_BREAKPOINTS = 4;

const findModel = (raw: string): ModelFacts | undefined => {
  const v = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (v === "") return undefined;
  return MODELS.find((m) => m.id.replace(/[^a-z0-9]/g, "") === v)
    ?? MODELS.find((m) => m.label.toLowerCase().replace(/[^a-z0-9]/g, "") === v)
    ?? MODELS.find((m) => m.id.replace(/[^a-z0-9]/g, "").includes(v))
    ?? MODELS.find((m) => m.label.toLowerCase().replace(/[^a-z0-9]/g, "").includes(v));
};

/** A plain number, with underscores, commas and a k/m suffix all accepted. */
const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = p.get(key);
  if (raw === undefined) return fallback;
  const cleaned = raw.replace(/[_,\s$]/g, "");
  const m = /^(-?\d+(?:\.\d+)?)\s*([km])?$/i.exec(cleaned);
  if (m === null) return fallback;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return fallback;
  const unit = (m[2] ?? "").toLowerCase();
  return unit === "k" ? value * 1000 : unit === "m" ? value * 1_000_000 : value;
};

const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const raw = p.get(k);
  return raw === undefined ? d : /^(yes|true|1|on)$/i.test(raw.trim());
};

const usd = (n: number): string =>
  n === 0 ? "$0.00"
    : n < 0.01 ? `$${n.toFixed(5)}`
      : n < 1 ? `$${n.toFixed(4)}`
        : n < 1000 ? `$${n.toFixed(2)}`
          : `$${Math.round(n).toLocaleString("en-US")}`;

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

/** The dated-table caveat, attached to any result that used the built-in rates. */
const tableCaveat = (model: ModelFacts): Finding => f(
  "LLM-PRICING-DATED", "info", "cost",
  `Rates came from a table last checked on ${PRICING_CHECKED}`,
  model.id,
  "This page is static and cannot look up current pricing, so the built-in figures are a snapshot with a date on it rather than a live feed. Published rates change, and introductory rates expire.",
  "Enter input-rate and output-rate to override the table with the numbers on your own invoice. Those are the ones that matter, and they are what this calculator is really for.",
  `${model.label}: $${model.input} in, $${model.output} out, per million tokens.`,
);

// --- 1. Context window planner ----------------------------------------------

export function planContextWindow(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Describe the request: the model, and the token counts for each part of the prompt.");

  const p = parseParams(input);
  const model = findModel(str(p, "model", "claude-opus-5")) ?? MODELS[1];
  const context = num(p, "context-window", model.context);

  const system = num(p, "system-prompt", 0);
  const tools = num(p, "tool-definitions", 0);
  const history = num(p, "conversation-history", 0);
  const documents = num(p, "documents", 0);
  const userTurn = num(p, "user-message", 0);
  const maxTokens = num(p, "max-tokens", 0);
  const thinking = yes(p, "thinking", false);

  const promptTokens = system + tools + history + documents + userTurn;
  const findings: Finding[] = [];

  if (promptTokens === 0 && maxTokens === 0) {
    return empty("Every part is zero. Fill in at least one token count.");
  }

  // The distinction the whole page exists for: max_tokens is a cap on OUTPUT,
  // and output has to fit in the window alongside the input.
  const total = promptTokens + maxTokens;
  const headroom = context - total;

  if (maxTokens > model.maxOutput && !p.has("context-window")) {
    findings.push(f(
      "LLM-CTX-MAX-OUTPUT", "high", "validity",
      `max_tokens of ${int(maxTokens)} is above this model's ceiling of ${int(model.maxOutput)}`,
      model.id,
      "The per-response output cap is a separate limit from the context window and is much smaller. A request above it is rejected outright rather than truncated.",
      `Lower max_tokens to ${int(model.maxOutput)} or below. If you genuinely need more output than that, the answer is to split the work, not to raise the number.`,
    ));
  }

  if (headroom < 0) {
    findings.push(f(
      "LLM-CTX-OVERFLOW", "critical", "reliability",
      `The request is ${int(-headroom)} tokens over the window`,
      model.id,
      "The context window holds the prompt AND the response together. Input that fits on its own can still overflow once max_tokens is reserved for the answer, and the failure arrives as a rejected request or as a response that stops mid-sentence.",
      `Reduce the prompt by ${int(-headroom)} tokens, or lower max_tokens. Conversation history is usually the part that grew.`,
      `${int(promptTokens)} prompt + ${int(maxTokens)} max_tokens = ${int(total)} against a ${int(context)} window`,
    ));
  } else if (headroom < context * 0.1) {
    findings.push(f(
      "LLM-CTX-TIGHT", "high", "reliability",
      `Only ${int(headroom)} tokens of headroom, ${(headroom / context * 100).toFixed(1)}% of the window`,
      model.id,
      "This fits now and will not fit in three turns. Conversation history is the part that grows without anyone deciding it should, so a margin this thin is a failure scheduled for later rather than avoided.",
      "Decide now what gets dropped when the window fills: compaction, clearing old tool results, or summarising. Something will have to, and choosing under pressure is worse.",
    ));
  }

  // The output-truncation case, which is separate from overflow and much more
  // common: the input fits, the answer does not.
  if (maxTokens > 0 && maxTokens < 1000 && promptTokens > 20000) {
    findings.push(f(
      "LLM-CTX-SMALL-MAX", "medium", "reliability",
      `A ${int(promptTokens)} token prompt with max_tokens of only ${int(maxTokens)}`,
      "max_tokens",
      "The response will very likely stop at the cap rather than at the end of the answer. That surfaces as a truncated reply with a max_tokens stop reason, not as an error, so it is easy to read as the model being unhelpful.",
      "Raise max_tokens, and branch on the stop reason so a truncated answer is detected rather than shown.",
    ));
  }

  if (thinking) {
    findings.push(f(
      "LLM-CTX-THINKING", "high", "reliability",
      "With thinking on, max_tokens caps the reasoning and the answer together",
      "thinking",
      "Thinking tokens are output tokens. They are billed as output and they count against max_tokens, so a budget sized around the visible answer can be consumed almost entirely by reasoning, leaving a response that is truncated after producing nothing readable.",
      "Give max_tokens real headroom above the answer you expect. On a hard task at high effort, several times the expected answer length is not unreasonable.",
    ));
  }

  if (tools > 0 && tools > promptTokens * 0.4 && promptTokens > 0) {
    findings.push(f(
      "LLM-CTX-TOOL-HEAVY", "medium", "cost",
      `Tool definitions are ${(tools / promptTokens * 100).toFixed(0)}% of the prompt`,
      "tool-definitions",
      "Tool definitions render before everything else, so they are paid on every single request and they sit at the front of the cache prefix. At this proportion the tool list is the request.",
      "Trim descriptions to what changes the model's decision, and consider whether every tool needs to be present on every call.",
    ));
  }

  if (system > 0 && system < model.cacheMinimum && !yes(p, "caching", false)) {
    findings.push(f(
      "LLM-CTX-BELOW-CACHE-MIN", "info", "cost",
      `A ${int(system)} token system prompt is below this model's ${int(model.cacheMinimum)} token cache minimum`,
      model.id,
      "A prefix shorter than the minimum is not cached. No error is returned; the cache-creation count simply comes back as zero. Worth knowing before you conclude caching does not work.",
      "Either accept it, or check the prompt caching planner: the minimum differs by model and is not monotonic across generations.",
    ));
  }

  const rows = [
    ["System prompt", system],
    ["Tool definitions", tools],
    ["Conversation history", history],
    ["Documents", documents],
    ["User message", userTurn],
  ].filter(([, v]) => (v as number) > 0) as Array<[string, number]>;

  const width = Math.max(20, ...rows.map(([l]) => l.length));
  const bar = (n: number) => "#".repeat(Math.max(0, Math.round(n / context * 40)));

  const breakdown = [
    `${model.label}: ${int(context)} token window`,
    "",
    ...rows.map(([label, v]) =>
      `${label.padEnd(width)}  ${int(v).padStart(9)}  ${(v / context * 100).toFixed(1).padStart(5)}%  ${bar(v)}`),
    // A rule made of em dashes is still em dashes, and the house rule is
    // literal. Hyphens draw the same line and survive a grep for the character.
    `${"-".repeat(width)}  ${"-".repeat(9)}`,
    `${"Prompt total".padEnd(width)}  ${int(promptTokens).padStart(9)}  ${(promptTokens / context * 100).toFixed(1).padStart(5)}%`,
    `${"Reserved for output".padEnd(width)}  ${int(maxTokens).padStart(9)}  ${(maxTokens / context * 100).toFixed(1).padStart(5)}%`,
    `${"Headroom".padEnd(width)}  ${int(headroom).padStart(9)}  ${(headroom / context * 100).toFixed(1).padStart(5)}%`,
    "",
    `Output ceiling for this model: ${int(model.maxOutput)} tokens per response.`,
  ].join("\n");

  return {
    verdict: headroom < 0
      ? bad(`Over the window by ${int(-headroom)} tokens`, `${int(total)} needed against ${int(context)} available.`)
      : ok(
        `${int(headroom)} tokens of headroom`,
        `${int(promptTokens)} prompt plus ${int(maxTokens)} reserved for output, in a ${int(context)} token window.`,
      ),
    findings,
    formatted: breakdown + "\n",
    formattedLabel: "Budget",
    formattedNote: "Token counts are the ones you supplied. This page ships no tokenizer, so use the provider's token counting endpoint for exact figures.",
    formattedApply: false,
  };
}

// --- 2. Prompt caching planner ----------------------------------------------

export function planPromptCaching(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Describe the cached prefix: its size in tokens, how often it is read, and which model.");

  const p = parseParams(input);
  const model = findModel(str(p, "model", "claude-opus-5")) ?? MODELS[1];
  const prefix = num(p, "prefix-tokens", 0);
  const reads = num(p, "reads-per-write", 0);
  const ttlRaw = str(p, "ttl", "5m").toLowerCase();
  const oneHour = /1h|hour|60m/.test(ttlRaw);
  const breakpoints = num(p, "breakpoints", 1);
  const gapMinutes = num(p, "gap-minutes", 0);
  const inputRate = num(p, "input-rate", model.input);
  const usedOwnRate = p.has("input-rate");

  if (prefix === 0) return empty("Set prefix-tokens to the size of the part you want to cache.");

  const findings: Finding[] = [];
  const writeMultiplier = oneHour ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m;

  // Break-even: one write plus N reads, against N+1 uncached requests.
  //   write*m + N*0.1  <  (N+1)*1
  // Solving for N gives the read count at which caching starts paying.
  const breakEven = Math.ceil((writeMultiplier - 1) / (1 - CACHE_MULTIPLIERS.read));
  const requestsToBreakEven = breakEven + 1;

  const perMillion = inputRate / 1_000_000;
  const uncachedCost = (reads + 1) * prefix * perMillion;
  const cachedCost = prefix * perMillion * (writeMultiplier + reads * CACHE_MULTIPLIERS.read);
  const saving = uncachedCost - cachedCost;

  if (prefix < model.cacheMinimum) {
    findings.push(f(
      "LLM-CACHE-BELOW-MINIMUM", "critical", "cost",
      `${int(prefix)} tokens is below the ${int(model.cacheMinimum)} token minimum for ${model.label}`,
      model.id,
      "A prefix shorter than the minimum is silently not cached. The request succeeds, the cache-creation and cache-read counts both come back zero, and you pay the full input rate every time while believing caching is on. Nothing warns you.",
      `Either grow the cached prefix past ${int(model.cacheMinimum)} tokens, or accept that this content is not cacheable on this model.`,
    ));

    // The non-monotonic trap, stated with the actual numbers.
    const cheaper = MODELS.filter((m) => m.cacheMinimum < model.cacheMinimum && prefix >= m.cacheMinimum);
    if (cheaper.length > 0) {
      findings.push(f(
        "LLM-CACHE-MINIMUM-VARIES", "high", "cost",
        "The minimum is not the same across models, and it is not monotonic by generation",
        "cacheMinimum",
        `This prefix is too short to cache on ${model.label} and long enough on ${cheaper.map((m) => m.label).join(", ")}. The figure ranges from 512 to 4096 tokens depending on the model, and a newer model does not reliably have a lower one, so moving a workload between models can turn caching off without any code change.`,
        "Check the minimum for the specific model before assuming a prompt caches, and re-check it when you migrate.",
        MODELS.map((m) => `${m.label}: ${int(m.cacheMinimum)}`).join("\n"),
      ));
    }
  }

  if (reads < breakEven) {
    findings.push(f(
      "LLM-CACHE-NOT-WORTH-IT", reads === 0 ? "high" : "medium", "cost",
      `At ${int(reads)} read${reads === 1 ? "" : "s"} per write, caching costs MORE than not caching`,
      oneHour ? "1h TTL" : "5m TTL",
      `A cache write costs ${writeMultiplier}x the input rate, not 1x. Reads cost ${CACHE_MULTIPLIERS.read}x. With a ${oneHour ? "one hour" : "five minute"} TTL you need ${breakEven} read${breakEven === 1 ? "" : "s"} after the write, ${requestsToBreakEven} requests in total, before the write premium is repaid.`,
      reads === 0
        ? "Do not cache a prefix that is read once. The write premium is pure loss."
        : `Either raise the reuse, or drop to the five minute TTL where the write is only ${CACHE_MULTIPLIERS.write5m}x.`,
      `Uncached ${usd(uncachedCost)} versus cached ${usd(cachedCost)}: ${usd(-saving)} worse.`,
    ));
  }

  if (oneHour && reads >= 1 && reads < 3) {
    findings.push(f(
      "LLM-CACHE-TTL-TOO-LONG", "medium", "cost",
      "The one hour TTL doubles the write cost, and at this reuse the five minute TTL is cheaper",
      "ttl",
      `A one hour write is ${CACHE_MULTIPLIERS.write1h}x against ${CACHE_MULTIPLIERS.write5m}x for five minutes. The longer window only pays when it rescues reads that would otherwise have missed, which means traffic with gaps longer than five minutes.`,
      gapMinutes > 5
        ? `Your stated gap of ${gapMinutes} minutes does justify it: at five minutes those reads would all be misses paying full price.`
        : "Use the five minute TTL unless your traffic actually has gaps longer than that.",
    ));
  }

  if (!oneHour && gapMinutes > 5) {
    findings.push(f(
      "LLM-CACHE-GAP-EXCEEDS-TTL", "high", "cost",
      `A ${int(gapMinutes)} minute gap against a five minute TTL means every read is a miss`,
      "ttl",
      "The entry expires between requests, so each request writes a fresh cache and none of them ever reads one. You pay the write premium on every single call and get nothing back, which is strictly worse than not caching at all.",
      "Either use the one hour TTL, or pre-warm on a schedule shorter than five minutes, or stop caching this.",
    ));
  }

  if (breakpoints > MAX_BREAKPOINTS) {
    findings.push(f(
      "LLM-CACHE-TOO-MANY-BREAKPOINTS", "high", "validity",
      `${int(breakpoints)} breakpoints, and the limit is ${MAX_BREAKPOINTS}`,
      "cache_control",
      "Requests above the limit are rejected.",
      `Use at most ${MAX_BREAKPOINTS}. They are cheap to place well: one at the end of the stable prefix does most of the work.`,
    ));
  }

  findings.push(f(
    "LLM-CACHE-PREFIX-RULE", "info", "reliability",
    "Caching is a prefix match, so one changed byte anywhere invalidates everything after it",
    "ordering",
    "The rendered order is tools, then system, then messages. A timestamp in the system prompt, an unsorted JSON serialisation, a per-user id interpolated near the front, or a tool set that varies by request all change the prefix and produce a cache that never reads. The request still succeeds, so the only symptom is the bill.",
    "Put stable content first and volatile content after the last breakpoint. Verify with cache_read_input_tokens on the response: if it is zero across repeated calls, something in the prefix is moving.",
  ));

  findings.push(f(
    "LLM-CACHE-TOOLS-FIRST", "info", "cost",
    "Tool definitions render at position zero, so changing them discards the entire cache",
    "tools",
    "Not just the tool section. Adding or removing one tool mid-conversation changes the first byte of the prefix, which invalidates every breakpoint after it including the whole conversation history.",
    "Keep the tool set fixed for the life of a conversation, and serialise it deterministically: sort by name rather than relying on object key order.",
  ));

  const table = [
    `${model.label}, ${int(prefix)} token prefix, ${oneHour ? "1 hour" : "5 minute"} TTL`,
    `Input rate: $${inputRate} per million tokens${usedOwnRate ? " (yours)" : ` (table, checked ${PRICING_CHECKED})`}`,
    "",
    `Cache write   ${writeMultiplier}x  ${usd(prefix * perMillion * writeMultiplier).padStart(10)}`,
    `Cache read    ${CACHE_MULTIPLIERS.read}x  ${usd(prefix * perMillion * CACHE_MULTIPLIERS.read).padStart(10)}  each`,
    `Uncached      1.0x  ${usd(prefix * perMillion).padStart(10)}  each`,
    "",
    `Break-even at ${breakEven} read${breakEven === 1 ? "" : "s"} after the write (${requestsToBreakEven} requests total).`,
    "",
    `At ${int(reads)} read${reads === 1 ? "" : "s"}:`,
    `  uncached  ${usd(uncachedCost)}`,
    `  cached    ${usd(cachedCost)}`,
    `  ${saving >= 0 ? "saving" : "LOSS  "}    ${usd(Math.abs(saving))}${saving >= 0 && uncachedCost > 0 ? `  (${(saving / uncachedCost * 100).toFixed(0)}%)` : ""}`,
  ].join("\n");

  if (!usedOwnRate) findings.push(tableCaveat(model));

  return {
    verdict: saving > 0 && prefix >= model.cacheMinimum
      ? ok(
        `Caching saves ${usd(saving)} over ${int(reads + 1)} requests`,
        `Break-even is ${breakEven} read${breakEven === 1 ? "" : "s"}; you have ${int(reads)}.`,
      )
      : bad(
        prefix < model.cacheMinimum
          ? "This prefix will not cache at all"
          : `Caching costs ${usd(-saving)} more than not caching`,
        prefix < model.cacheMinimum
          ? `${int(prefix)} tokens is under the ${int(model.cacheMinimum)} token minimum for ${model.label}.`
          : `Break-even is ${breakEven} read${breakEven === 1 ? "" : "s"}; you have ${int(reads)}.`,
      ),
    findings,
    formatted: table + "\n",
    formattedLabel: "Break-even",
    formattedApply: false,
  };
}

// --- 3. API cost calculator -------------------------------------------------

export function calculateApiCost(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Describe the workload: requests, tokens per request, and the model or your own rates.");

  const p = parseParams(input);
  const model = findModel(str(p, "model", "claude-opus-5")) ?? MODELS[1];
  const inputRate = num(p, "input-rate", model.input);
  const outputRate = num(p, "output-rate", model.output);
  const usedOwnRate = p.has("input-rate") || p.has("output-rate");

  const requests = num(p, "requests", 0);
  const inputTokens = num(p, "input-tokens", 0);
  const outputTokens = num(p, "output-tokens", 0);
  const cacheReadTokens = num(p, "cache-read-tokens", 0);
  const cacheWriteTokens = num(p, "cache-write-tokens", 0);
  const oneHour = /1h|hour/.test(str(p, "ttl", "5m").toLowerCase());

  if (requests === 0) return empty("Set requests to the number of calls in the period you are pricing.");

  const findings: Finding[] = [];
  const per = 1_000_000;

  const writeMultiplier = oneHour ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m;
  const inCost = requests * inputTokens * inputRate / per;
  const outCost = requests * outputTokens * outputRate / per;
  const readCost = requests * cacheReadTokens * inputRate * CACHE_MULTIPLIERS.read / per;
  const writeCost = requests * cacheWriteTokens * inputRate * writeMultiplier / per;
  const total = inCost + outCost + readCost + writeCost;

  // The single arithmetic mistake that makes a forecast wrong: treating
  // input_tokens as the whole prompt when it is only the uncached remainder.
  if (cacheReadTokens > 0 || cacheWriteTokens > 0) {
    findings.push(f(
      "LLM-COST-INPUT-IS-REMAINDER", "high", "cost",
      "input_tokens in the usage block is the UNCACHED remainder, not the whole prompt",
      "usage",
      "The full prompt size is input_tokens plus cache_creation_input_tokens plus cache_read_input_tokens. Reading input_tokens alone and multiplying by the input rate under-reports a cached workload badly, and the error grows with how well caching is working.",
      "Sum all three when you reconcile against an invoice. If a dashboard shows a suspiciously small prompt on an agent that ran for hours, this is why.",
    ));
  }

  if (outputTokens > 0 && inputTokens > 0 && outCost > inCost * 2) {
    findings.push(f(
      "LLM-COST-OUTPUT-DOMINATES", "medium", "cost",
      `Output is ${(outCost / (inCost + readCost + writeCost || 1)).toFixed(1)}x the cost of everything on the input side`,
      "output",
      `Output tokens are ${(outputRate / inputRate).toFixed(0)}x the price of input on this model. A workload whose bill is dominated by output is not helped by prompt caching, which only touches input.`,
      "Shorten what you ask for rather than what you send. Instructing the model to be concise, or lowering the effort level, moves this number where trimming the prompt does not.",
    ));
  }

  if (cacheWriteTokens > 0 && cacheReadTokens === 0) {
    findings.push(f(
      "LLM-COST-WRITE-NO-READ", "high", "cost",
      "Cache writes with no reads, which is pure loss",
      "caching",
      `Every write costs ${writeMultiplier}x the input rate. With no reads against them, caching is making this workload ${((writeMultiplier - 1) * 100).toFixed(0)}% more expensive than sending the prompt uncached.`,
      "Check cache_read_input_tokens on a real response. Zero across repeated requests means something in the prefix changes every time; a timestamp or an unsorted serialisation is the usual cause.",
    ));
  }

  if (!usedOwnRate) findings.push(tableCaveat(model));

  const lines = [
    `${model.label}${usedOwnRate ? " (your rates)" : ""}: ${int(requests)} request${requests === 1 ? "" : "s"}`,
    "",
    `                        per request        total`,
    `Input       $${inputRate.toFixed(2).padStart(6)}/Mtok  ${int(inputTokens).padStart(10)}  ${usd(inCost).padStart(11)}`,
    ...(cacheReadTokens > 0 ? [`Cache read  $${(inputRate * CACHE_MULTIPLIERS.read).toFixed(2).padStart(6)}/Mtok  ${int(cacheReadTokens).padStart(10)}  ${usd(readCost).padStart(11)}`] : []),
    ...(cacheWriteTokens > 0 ? [`Cache write $${(inputRate * writeMultiplier).toFixed(2).padStart(6)}/Mtok  ${int(cacheWriteTokens).padStart(10)}  ${usd(writeCost).padStart(11)}`] : []),
    `Output      $${outputRate.toFixed(2).padStart(6)}/Mtok  ${int(outputTokens).padStart(10)}  ${usd(outCost).padStart(11)}`,
    `${"-".repeat(56)}`,
    `Total${" ".repeat(38)}${usd(total).padStart(11)}`,
    "",
    `Per request: ${usd(total / requests)}`,
    ...(requests >= 1000 ? [`Per 1,000:   ${usd(total / requests * 1000)}`] : []),
  ].join("\n");

  return {
    verdict: ok(
      `${usd(total)} for ${int(requests)} request${requests === 1 ? "" : "s"}`,
      `${usd(total / requests)} each. ${usedOwnRate ? "Priced at your rates." : `Priced from the built-in table, checked ${PRICING_CHECKED}.`}`,
    ),
    findings,
    formatted: lines + "\n",
    formattedLabel: "Cost",
    formattedNote: "Token counts are yours. This page has no tokenizer and calls no API, so the accuracy of the total is exactly the accuracy of the counts you entered.",
    formattedApply: false,
  };
}

// --- 4. Rate limit planner --------------------------------------------------

export function planRateLimits(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Describe the traffic and your limits: requests per minute, tokens per request, and the RPM, ITPM and OTPM on your tier.");

  const p = parseParams(input);
  const rpmWanted = num(p, "requests-per-minute", 0);
  const inputTokens = num(p, "input-tokens", 0);
  const outputTokens = num(p, "output-tokens", 0);
  const cacheReadTokens = num(p, "cache-read-tokens", 0);

  const rpmLimit = num(p, "rpm-limit", 0);
  const itpmLimit = num(p, "itpm-limit", 0);
  const otpmLimit = num(p, "otpm-limit", 0);

  if (rpmWanted === 0) return empty("Set requests-per-minute to the throughput you need.");

  const findings: Finding[] = [];

  const inputPerMinute = rpmWanted * (inputTokens + cacheReadTokens);
  const outputPerMinute = rpmWanted * outputTokens;

  // Which limit binds first, expressed as the throughput each one permits.
  const ceilings: Array<{ name: string; permitted: number; limit: number; used: number }> = [];
  if (rpmLimit > 0) ceilings.push({ name: "RPM", permitted: rpmLimit, limit: rpmLimit, used: rpmWanted });
  if (itpmLimit > 0 && inputTokens + cacheReadTokens > 0) {
    ceilings.push({
      name: "input TPM",
      permitted: Math.floor(itpmLimit / (inputTokens + cacheReadTokens)),
      limit: itpmLimit,
      used: inputPerMinute,
    });
  }
  if (otpmLimit > 0 && outputTokens > 0) {
    ceilings.push({
      name: "output TPM",
      permitted: Math.floor(otpmLimit / outputTokens),
      limit: otpmLimit,
      used: outputPerMinute,
    });
  }

  if (ceilings.length === 0) {
    return empty("Set at least one of rpm-limit, itpm-limit or otpm-limit. They are on your organisation's rate limit page.");
  }

  ceilings.sort((a, b) => a.permitted - b.permitted);
  const binding = ceilings[0];

  if (binding.permitted < rpmWanted) {
    findings.push(f(
      "LLM-RATE-BINDING", "critical", "reliability",
      `${binding.name} caps you at ${int(binding.permitted)} requests per minute, and you want ${int(rpmWanted)}`,
      binding.name,
      `This limit binds before the others. At the requested throughput you would consume ${int(binding.used)} against a limit of ${int(binding.limit)}, so roughly ${((1 - binding.permitted / rpmWanted) * 100).toFixed(0)}% of requests get a 429.`,
      binding.name === "RPM"
        ? "Batch more work into fewer requests, or request a higher tier."
        : `Reduce ${binding.name === "input TPM" ? "the prompt size" : "max_tokens and the length of the answers you ask for"}, or request a higher tier.`,
    ));
  }

  if (ceilings.length > 1) {
    const second = ceilings[1];
    if (second.permitted > binding.permitted * 3) {
      findings.push(f(
        "LLM-RATE-LOPSIDED", "medium", "cost",
        `${binding.name} binds ${(second.permitted / binding.permitted).toFixed(1)}x sooner than ${second.name}`,
        binding.name,
        `You will exhaust ${binding.name} while using a small fraction of ${second.name}. A tier upgrade raises all of them together, so you would be buying headroom you already have on one axis to get it on another.`,
        "Reshape the request first. Moving work between the axes is usually cheaper than moving tiers.",
      ));
    }
  }

  // Cache reads still count against the input token limit, which surprises
  // people who assume the discount applies to the quota as well as the bill.
  if (cacheReadTokens > 0) {
    findings.push(f(
      "LLM-RATE-CACHE-COUNTS", "high", "reliability",
      "Cache reads are cheap to buy and are not free against the rate limit",
      "input TPM",
      `Prompt caching cuts the price of a cached read to a tenth. It does not shrink the prompt. Those ${int(cacheReadTokens)} tokens per request are still tokens the service processed, so they count toward the input limit at full size, and a workload that caching made affordable can still be rate-limited on exactly the tokens it stopped paying full price for.`,
      "Budget rate limits on total prompt size and budget cost on the cached split. They are different numbers.",
    ));
  }

  findings.push(f(
    "LLM-RATE-HEADERS", "info", "reliability",
    "The response headers tell you where you are before the 429 does",
    "headers",
    "Every response carries the limit and the remaining allowance for each axis, and a 429 carries retry-after in seconds. Backing off on retry-after rather than on a fixed schedule is the difference between recovering and hammering a limit you are already over.",
    "Read x-ratelimit-remaining-* to throttle before you hit the wall, and honour retry-after when you do. The official SDKs retry 429 and 5xx automatically with backoff; if you are on raw HTTP you own that.",
  ));

  findings.push(f(
    "LLM-RATE-BURST", "medium", "reliability",
    "A per-minute limit is not a per-minute budget",
    "burst",
    "Limits are typically enforced continuously rather than reset on the minute, so sending a minute's worth of traffic in the first ten seconds hits the limit even though the per-minute average is fine. Concurrency, not throughput, is what produces that shape.",
    "Space requests out, or cap concurrency to roughly your permitted rate divided by sixty times the average request duration in seconds.",
  ));

  const table = [
    `Wanted: ${int(rpmWanted)} requests per minute`,
    "",
    ...ceilings.map((c) =>
      `${c.name.padEnd(12)} ${int(c.used).padStart(10)} / ${int(c.limit).padStart(10)}  ` +
      `${(c.used / c.limit * 100).toFixed(0).padStart(4)}%  permits ${int(c.permitted).padStart(7)} rpm` +
      (c === binding ? "   <-- binds first" : "")),
    "",
    `Achievable: ${int(Math.min(rpmWanted, binding.permitted))} requests per minute.`,
  ].join("\n");

  return {
    verdict: binding.permitted >= rpmWanted
      ? ok(
        `${int(rpmWanted)} rpm fits, with ${binding.name} closest at ${(binding.used / binding.limit * 100).toFixed(0)}%`,
        `${binding.name} is the axis that will bind as you grow.`,
      )
      : bad(
        `${binding.name} limits you to ${int(binding.permitted)} rpm`,
        `You asked for ${int(rpmWanted)}.`,
      ),
    findings,
    formatted: table + "\n",
    formattedLabel: "Limits",
    formattedApply: false,
  };
}

// --- 5. Two-model cost comparison -------------------------------------------

/**
 * Price the same workload on two models side by side.
 *
 * The comparison is deliberately NOT a recommendation. Two models that differ
 * fourfold in price also differ in how many tokens they spend on the same task,
 * and this page cannot see that: it prices the token counts you supply, which
 * are one model's counts applied to both. That caveat is stated in the output
 * rather than left for the reader to work out.
 */
export function compareModelCost(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Pick two models and describe the workload.");

  const p = parseParams(input);
  const a = findModel(str(p, "model-a", "claude-opus-5")) ?? MODELS[1];
  const b = findModel(str(p, "model-b", "claude-sonnet-5")) ?? MODELS[5];

  const aIn = num(p, "input-rate-a", a.input);
  const aOut = num(p, "output-rate-a", a.output);
  const bIn = num(p, "input-rate-b", b.input);
  const bOut = num(p, "output-rate-b", b.output);
  const ownRates = p.has("input-rate-a") || p.has("output-rate-a")
    || p.has("input-rate-b") || p.has("output-rate-b");

  const requests = num(p, "requests", 0);
  const inputTokens = num(p, "input-tokens", 0);
  const outputTokens = num(p, "output-tokens", 0);
  const cacheRead = num(p, "cache-read-tokens", 0);
  const cacheWrite = num(p, "cache-write-tokens", 0);
  const oneHour = /1h|hour/.test(str(p, "ttl", "5m").toLowerCase());

  if (requests === 0) return empty("Set requests to the number of calls you are pricing.");

  const findings: Finding[] = [];
  const per = 1_000_000;
  const writeMul = oneHour ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m;

  const priceOn = (inRate: number, outRate: number) => {
    const inCost = requests * inputTokens * inRate / per;
    const outCost = requests * outputTokens * outRate / per;
    const readCost = requests * cacheRead * inRate * CACHE_MULTIPLIERS.read / per;
    const writeCost = requests * cacheWrite * inRate * writeMul / per;
    return { inCost, outCost, readCost, writeCost, total: inCost + outCost + readCost + writeCost };
  };

  const costA = priceOn(aIn, aOut);
  const costB = priceOn(bIn, bOut);
  const cheaper = costA.total <= costB.total ? a : b;
  const dearer = costA.total <= costB.total ? b : a;
  const low = Math.min(costA.total, costB.total);
  const high = Math.max(costA.total, costB.total);
  const saving = high - low;
  const ratio = low === 0 ? 0 : high / low;

  // The thing that makes a naive comparison wrong.
  findings.push(f(
    "LLM-COMPARE-SAME-TOKENS", "high", "cost",
    "Both columns price the SAME token counts, which is not how the two models behave",
    "method",
    "A cheaper model very often needs more tokens for the same task: more retries, longer reasoning, more tool calls to reach the same answer. Pricing one model's measured counts against another's rates therefore flatters the cheaper one, sometimes by more than the rate difference itself.",
    "Measure the token counts on BOTH models over the same sample of real work, then come back and put each set against its own rates. A ratio derived from one measurement is a starting hypothesis, not a saving.",
  ));

  if (a.id === b.id) {
    findings.push(f(
      "LLM-COMPARE-SAME-MODEL", "medium", "validity",
      "Both sides are the same model",
      a.label,
      "The comparison is trivially equal unless you override one side's rates, which is a legitimate thing to do: it prices list against your negotiated rate.",
      "Pick a different model on one side, or set rates on one side only.",
    ));
  }

  // Provenance, which is the honest part of a price table on a static page.
  const listed = [a, b].filter((m) => m.source === "listed");
  if (listed.length > 0 && !ownRates) {
    findings.push(f(
      "LLM-COMPARE-UNVERIFIED-RATE", "high", "cost",
      `${listed.map((m) => m.label).join(" and ")} ${listed.length === 1 ? "uses a rate that has" : "use rates that have"} not been verified against a live source`,
      listed.map((m) => m.provider).join(", "),
      `The Anthropic figures in this table came from a dated pricing reference. Everything else is a published list price carried in the code and NOT re-checked, so it is a prefill rather than an authority. Provider pricing changes, introductory rates expire, and none of that is visible to a static page.`,
      "Put the rates from your own invoice into the four rate fields. They override the table completely, and they are the only numbers that will match a bill.",
    ));
  }

  if (outputTokens > 0 && (costA.outCost > costA.total * 0.6 || costB.outCost > costB.total * 0.6)) {
    findings.push(f(
      "LLM-COMPARE-OUTPUT-DOMINATES", "medium", "cost",
      "Output dominates the bill, so the output rate is the number that decides this",
      "output",
      "Comparing input rates is the usual instinct and it is the smaller half here. It also means prompt caching, which only touches input, will not change the ranking.",
      "Compare on the output rate, and treat any input-side optimisation as secondary for this workload.",
    ));
  }

  if (a.context !== b.context) {
    const smaller = a.context < b.context ? a : b;
    findings.push(f(
      "LLM-COMPARE-CONTEXT", "medium", "reliability",
      `Different context windows: ${a.label} holds ${int(a.context)}, ${b.label} holds ${int(b.context)}`,
      smaller.label,
      "A cheaper model with a smaller window is not a like-for-like substitute if your prompt does not fit in it. The cost per request is irrelevant for a request that cannot be made.",
      `Check your prompt against ${int(smaller.context)} tokens before treating this as a choice.`,
    ));
  }

  if (a.maxOutput !== b.maxOutput) {
    const smaller = a.maxOutput < b.maxOutput ? a : b;
    findings.push(f(
      "LLM-COMPARE-MAX-OUTPUT", "low", "reliability",
      `Different output ceilings: ${int(a.maxOutput)} against ${int(b.maxOutput)}`,
      smaller.label,
      "The per-response output cap is a separate limit from the window and is much smaller. A workload that needs long answers can be blocked by it regardless of price.",
      `Confirm ${int(smaller.maxOutput)} tokens is enough for your longest expected response.`,
    ));
  }

  if ((cacheRead > 0 || cacheWrite > 0) && (a.cacheMinimum === 0 || b.cacheMinimum === 0)) {
    findings.push(f(
      "LLM-COMPARE-CACHE-MODEL", "medium", "cost",
      "Cache economics are not the same across providers, and this prices them as if they were",
      "caching",
      "The read and write multipliers used here are Anthropic's. Other providers price cached input differently, several cache automatically with no breakpoint you control, and at least one charges nothing to write. The cache columns below are therefore only meaningful for the Anthropic side.",
      "For a non-Anthropic model, put its real cached-input rate in the input rate field and set the cache columns to zero.",
    ));
  }

  const width = Math.max(a.label.length, b.label.length, 12);
  const row = (label: string, x: number, y: number) =>
    `${label.padEnd(20)}  ${usd(x).padStart(12)}  ${usd(y).padStart(12)}`;

  const table = [
    `${"".padEnd(20)}  ${a.label.padStart(12)}  ${b.label.padStart(12)}`,
    `${"".padEnd(20)}  ${("$" + aIn + "/" + aOut).padStart(12)}  ${("$" + bIn + "/" + bOut).padStart(12)}`,
    "-".repeat(48),
    row("Input", costA.inCost, costB.inCost),
    ...(cacheRead > 0 ? [row("Cache read", costA.readCost, costB.readCost)] : []),
    ...(cacheWrite > 0 ? [row("Cache write", costA.writeCost, costB.writeCost)] : []),
    row("Output", costA.outCost, costB.outCost),
    "-".repeat(48),
    row("Total", costA.total, costB.total),
    row("Per request", costA.total / requests, costB.total / requests),
    "",
    saving === 0
      ? "The two are the same price on these numbers."
      : `${cheaper.label} is ${usd(saving)} cheaper over ${int(requests)} requests` +
        (ratio > 1 ? `, ${ratio.toFixed(2)}x` : "") + ".",
    "",
    `Rates: ${ownRates ? "yours where entered, otherwise the table" : `the built-in table, checked ${PRICING_CHECKED}`}.`,
    a.source === "listed" || b.source === "listed"
      ? "At least one is a list price that has NOT been re-verified. Treat it as a prefill."
      : "Both came from a dated pricing reference.",
    "",
    "Both columns use the SAME token counts. A cheaper model usually needs more",
    "of them for the same task, so this ratio is a hypothesis, not a saving.",
  ].join("\n");

  void width;
  void dearer;

  return {
    verdict: ok(
      saving === 0
        ? `Level: ${usd(low)} either way`
        : `${cheaper.label} is ${ratio.toFixed(2)}x cheaper`,
      `${usd(costA.total)} against ${usd(costB.total)} over ${int(requests)} request${requests === 1 ? "" : "s"}.`,
    ),
    findings,
    formatted: table + "\n",
    formattedLabel: "Comparison",
    formattedApply: false,
  };
}

// --- Form schemas -----------------------------------------------------------
//
// All four calculators take a fixed set of numbers rather than a document, so
// they are forms rather than a textarea. Each `read*Spec` serialises to exactly
// the `key: value` text the calculator above already parses, which keeps one
// implementation of the arithmetic: the form is a different way of typing the
// same input, not a second engine.

// The provider is in the label because the list is no longer Anthropic-only,
// and "GPT-5 mini" next to "Claude Haiku 4.5" with no provider reads as one
// vendor's range. The asterisk marks a rate that has NOT been re-verified.
const MODEL_OPTIONS = MODELS.map((m) => ({
  value: m.id,
  label: `${m.provider} ${m.label}${m.source === "listed" ? " *" : ""}`,
}));

const RATE_SOURCE_HINT =
  `Anthropic rates come from a reference checked ${PRICING_CHECKED}. Entries marked * are list prices carried in the code and NOT re-verified: treat them as a prefill and enter your own rates for anything you are budgeting against.`;

/** The rate override, identical on the two money forms. */
const INPUT_RATE_FIELD = {
  name: "input-rate",
  label: "Input rate, $ per million tokens",
  type: "number" as const,
  step: 0.01,
  placeholder: "from the table",
  hint: `Leave blank to use the built-in table, last checked ${PRICING_CHECKED}. Fill it in to price against your own invoice, which is what this is for.`,
};

const OUTPUT_RATE_FIELD = {
  name: "output-rate",
  label: "Output rate, $ per million tokens",
  type: "number" as const,
  step: 0.01,
  placeholder: "from the table",
  hint: "Output is priced several times higher than input on every model here.",
};

export const CONTEXT_SECTIONS: SpecSection[] = [
  {
    legend: "Model",
    fields: [
      { name: "model", label: "Model", type: "select", options: MODEL_OPTIONS, value: "claude-opus-5" },
      {
        name: "context-window", label: "Context window override", type: "number", min: 0,
        placeholder: "from the model",
        hint: "Only needed for a model not in the list.",
      },
    ],
  },
  {
    legend: "The prompt",
    hint: "Token counts, not characters. This page ships no tokenizer and will not guess: measure with the provider's token counting endpoint against a real prompt.",
    fields: [
      { name: "system-prompt", label: "System prompt", type: "number", min: 0, value: 2000 },
      {
        name: "tool-definitions", label: "Tool definitions", type: "number", min: 0, value: 6000,
        hint: "These render first, ahead of the system prompt, and are paid on every request.",
      },
      { name: "conversation-history", label: "Conversation history", type: "number", min: 0, value: 45000 },
      { name: "documents", label: "Documents", type: "number", min: 0, value: 0 },
      { name: "user-message", label: "User message", type: "number", min: 0, value: 500 },
    ],
  },
  {
    legend: "The response",
    fields: [
      {
        name: "max-tokens", label: "max_tokens", type: "number", min: 0, value: 8000,
        hint: "Reserved out of the SAME window the prompt occupies, which is the arithmetic people skip.",
      },
      {
        name: "thinking", label: "Thinking is on", type: "checkbox", checked: true,
        hint: "Reasoning tokens are output tokens: billed as output, and counted against max_tokens alongside the answer.",
      },
    ],
  },
];

export const readContextSpec = (data: FormData): string =>
  toParams([
    ["model", readText(data, "model", "claude-opus-5")],
    ["context-window", readText(data, "context-window")],
    ["system-prompt", readText(data, "system-prompt", "0")],
    ["tool-definitions", readText(data, "tool-definitions", "0")],
    ["conversation-history", readText(data, "conversation-history", "0")],
    ["documents", readText(data, "documents", "0")],
    ["user-message", readText(data, "user-message", "0")],
    ["max-tokens", readText(data, "max-tokens", "0")],
    ["thinking", data.get("thinking") !== null],
  ]);

export const CACHING_SECTIONS: SpecSection[] = [
  {
    legend: "The cached prefix",
    fields: [
      { name: "model", label: "Model", type: "select", options: MODEL_OPTIONS, value: "claude-opus-5" },
      {
        name: "prefix-tokens", label: "Prefix size, tokens", type: "number", min: 0, value: 20000,
        hint: "Below the model's minimum nothing caches, no error is returned, and the cache-creation count comes back zero.",
      },
      {
        name: "reads-per-write", label: "Reads per write", type: "number", min: 0, value: 40,
        hint: "How many times the cached prefix is read before it expires or changes.",
      },
    ],
  },
  {
    legend: "Lifetime",
    fields: [
      {
        name: "ttl", label: "TTL", type: "select",
        options: [
          { value: "5m", label: "5 minutes, write costs 1.25x" },
          { value: "1h", label: "1 hour, write costs 2x" },
        ],
        hint: "The longer window only pays when it rescues reads that would otherwise have missed.",
      },
      {
        name: "gap-minutes", label: "Gap between requests, minutes", type: "number", min: 0, value: 1,
        hint: "A gap longer than the TTL means every read is a miss, so you pay the write premium and get nothing back.",
      },
      {
        name: "breakpoints", label: "cache_control breakpoints", type: "number", min: 1, max: 8, value: 1,
        hint: `The limit is ${MAX_BREAKPOINTS}. Requests above it are rejected.`,
      },
    ],
  },
  { legend: "Your rate", fields: [INPUT_RATE_FIELD] },
];

export const readCachingSpec = (data: FormData): string =>
  toParams([
    ["model", readText(data, "model", "claude-opus-5")],
    ["prefix-tokens", readText(data, "prefix-tokens", "0")],
    ["reads-per-write", readText(data, "reads-per-write", "0")],
    ["ttl", readText(data, "ttl", "5m")],
    ["gap-minutes", readText(data, "gap-minutes", "0")],
    ["breakpoints", readText(data, "breakpoints", "1")],
    ["input-rate", readText(data, "input-rate")],
  ]);

export const COST_SECTIONS: SpecSection[] = [
  {
    legend: "The workload",
    fields: [
      { name: "model", label: "Model", type: "select", options: MODEL_OPTIONS, value: "claude-opus-5" },
      { name: "requests", label: "Requests in the period", type: "number", min: 0, value: 10000 },
    ],
  },
  {
    legend: "Tokens per request",
    hint: "From the usage block on a real response. input_tokens is the UNCACHED remainder, not the whole prompt.",
    fields: [
      { name: "input-tokens", label: "input_tokens", type: "number", min: 0, value: 2000 },
      {
        name: "cache-read-tokens", label: "cache_read_input_tokens", type: "number", min: 0, value: 18000,
        hint: "Priced at a tenth of the input rate.",
      },
      {
        name: "cache-write-tokens", label: "cache_creation_input_tokens", type: "number", min: 0, value: 0,
        hint: "Priced ABOVE the input rate. Writes with no reads against them cost more than not caching.",
      },
      {
        name: "output-tokens", label: "output_tokens", type: "number", min: 0, value: 800,
        hint: "Includes thinking tokens, which are billed as output.",
      },
      {
        name: "ttl", label: "Cache TTL", type: "select",
        options: [{ value: "5m", label: "5 minutes" }, { value: "1h", label: "1 hour" }],
      },
    ],
  },
  { legend: "Your rates", fields: [INPUT_RATE_FIELD, OUTPUT_RATE_FIELD] },
];

export const readCostSpec = (data: FormData): string =>
  toParams([
    ["model", readText(data, "model", "claude-opus-5")],
    ["requests", readText(data, "requests", "0")],
    ["input-tokens", readText(data, "input-tokens", "0")],
    ["cache-read-tokens", readText(data, "cache-read-tokens", "0")],
    ["cache-write-tokens", readText(data, "cache-write-tokens", "0")],
    ["output-tokens", readText(data, "output-tokens", "0")],
    ["ttl", readText(data, "ttl", "5m")],
    ["input-rate", readText(data, "input-rate")],
    ["output-rate", readText(data, "output-rate")],
  ]);

export const RATE_LIMIT_SECTIONS: SpecSection[] = [
  {
    legend: "The traffic you want",
    fields: [
      { name: "requests-per-minute", label: "Requests per minute", type: "number", min: 0, value: 100 },
      { name: "input-tokens", label: "Input tokens per request", type: "number", min: 0, value: 8000 },
      {
        name: "cache-read-tokens", label: "Cached tokens per request", type: "number", min: 0, value: 0,
        hint: "Cheap to buy and NOT free here: a cached read counts in full against the input token limit.",
      },
      { name: "output-tokens", label: "Output tokens per request", type: "number", min: 0, value: 1200 },
    ],
  },
  {
    legend: "Your limits",
    hint: "From your own rate limit page. They vary by organisation, tier and model, so there is nothing sensible to default them to.",
    fields: [
      { name: "rpm-limit", label: "Requests per minute limit", type: "number", min: 0, value: 1000 },
      { name: "itpm-limit", label: "Input tokens per minute limit", type: "number", min: 0, value: 400000 },
      { name: "otpm-limit", label: "Output tokens per minute limit", type: "number", min: 0, value: 80000 },
    ],
  },
];

export const COMPARE_SECTIONS: SpecSection[] = [
  {
    legend: "The two models",
    hint: RATE_SOURCE_HINT,
    fields: [
      { name: "model-a", label: "Model A", type: "select", options: MODEL_OPTIONS, value: "claude-opus-5" },
      { name: "model-b", label: "Model B", type: "select", options: MODEL_OPTIONS, value: "claude-sonnet-5" },
    ],
  },
  {
    legend: "The workload",
    hint: "The same counts are priced on both sides. That is the honest limit of this comparison and it is stated in the output too: a cheaper model usually needs MORE tokens for the same task.",
    fields: [
      { name: "requests", label: "Requests in the period", type: "number", min: 0, value: 10000 },
      { name: "input-tokens", label: "Input tokens per request", type: "number", min: 0, value: 8000 },
      { name: "output-tokens", label: "Output tokens per request", type: "number", min: 0, value: 800 },
      {
        name: "cache-read-tokens", label: "Cached input tokens", type: "number", min: 0, value: 0,
        hint: "Only meaningful for Anthropic here: the cache multipliers used are theirs, and other providers price cached input differently.",
      },
      { name: "cache-write-tokens", label: "Cache write tokens", type: "number", min: 0, value: 0 },
      {
        name: "ttl", label: "Cache TTL", type: "select",
        options: [{ value: "5m", label: "5 minutes" }, { value: "1h", label: "1 hour" }],
      },
    ],
  },
  {
    legend: "Your rates",
    hint: "These override the table completely, per side. They are the only numbers that will match an invoice, and the reason this tool is worth using on a model whose listed rate is unverified.",
    fields: [
      { name: "input-rate-a", label: "A: input $ per Mtok", type: "number", min: 0, step: 0.01, placeholder: "from the table" },
      { name: "output-rate-a", label: "A: output $ per Mtok", type: "number", min: 0, step: 0.01, placeholder: "from the table" },
      { name: "input-rate-b", label: "B: input $ per Mtok", type: "number", min: 0, step: 0.01, placeholder: "from the table" },
      { name: "output-rate-b", label: "B: output $ per Mtok", type: "number", min: 0, step: 0.01, placeholder: "from the table" },
    ],
  },
];

export const readCompareSpec = (data: FormData): string =>
  toParams([
    ["model-a", readText(data, "model-a", "claude-opus-5")],
    ["model-b", readText(data, "model-b", "claude-sonnet-5")],
    ["requests", readText(data, "requests", "0")],
    ["input-tokens", readText(data, "input-tokens", "0")],
    ["output-tokens", readText(data, "output-tokens", "0")],
    ["cache-read-tokens", readText(data, "cache-read-tokens", "0")],
    ["cache-write-tokens", readText(data, "cache-write-tokens", "0")],
    ["ttl", readText(data, "ttl", "5m")],
    ["input-rate-a", readText(data, "input-rate-a")],
    ["output-rate-a", readText(data, "output-rate-a")],
    ["input-rate-b", readText(data, "input-rate-b")],
    ["output-rate-b", readText(data, "output-rate-b")],
  ]);

export const readRateLimitSpec = (data: FormData): string =>
  toParams([
    ["requests-per-minute", readText(data, "requests-per-minute", "0")],
    ["input-tokens", readText(data, "input-tokens", "0")],
    ["cache-read-tokens", readText(data, "cache-read-tokens", "0")],
    ["output-tokens", readText(data, "output-tokens", "0")],
    ["rpm-limit", readText(data, "rpm-limit", "0")],
    ["itpm-limit", readText(data, "itpm-limit", "0")],
    ["otpm-limit", readText(data, "otpm-limit", "0")],
  ]);
