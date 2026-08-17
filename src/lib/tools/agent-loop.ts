// What a tool-calling agent costs, and why the answer is not turns times the
// cost of a turn.
//
// **An agent loop is quadratic in its turn count.** Every request carries the
// whole conversation so far, so turn 20 pays for the nineteen turns before it.
// With a uniform turn the total input over T turns is
//
//     T * (system + tools + user)  +  (output + tool result) * T * (T - 1) / 2
//
// The second term is the one that matters, and it is the one every "cost per
// turn times turns" estimate leaves out. Doubling the turn count roughly
// quadruples the bill.
//
// **The growth is driven by tool RESULTS, not by the model's output.** A file
// read, a search result or a page of logs is routinely ten to a hundred times
// the size of the assistant message that asked for it, and it stays in the
// history for the rest of the run. Truncating tool results is almost always
// the highest-leverage change available, and it is not the one people reach
// for first.
//
// **Prompt caching attacks exactly the quadratic term.** The resent prefix is
// charged at a tenth, and only the new increment is written at full rate plus
// a premium. It does not change the shape of the curve, it divides the
// dominant coefficient by ten, which for a long agent run is the difference
// between viable and not.
//
// **Caching has a TTL, and an agent with a human in it misses it.** Five
// minutes by default. A loop that runs to completion in one go hits every
// time; a loop that waits for someone to read the output and reply pays the
// write premium and gets nothing back for it, which is worse than not caching.
//
// Rates come from the table in llm-budget.ts, which carries the date it was
// checked, and the visitor's own rates override it. Same discipline as every
// other money page here.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import { MODELS, CACHE_MULTIPLIERS, PRICING_CHECKED, type ModelFacts } from "./llm-budget";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export type CacheMode = "none" | "5m" | "1h";

export interface AgentSpec {
  model: string;
  turns: number;
  systemTokens: number;
  toolDefinitionTokens: number;
  userTokens: number;
  outputTokens: number;
  toolResultTokens: number;
  cache: CacheMode;
  secondsBetweenTurns: number;
  runsPerDay: number;
  inputRate?: number;
  outputRate?: number;
}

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

const optional = (p: Map<string, string>, key: string): number | undefined => {
  const raw = p.get(key);
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw.replace(/[_,\s$]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

export const readAgentSpec = (input: string): AgentSpec => {
  const p = parseParams(input);
  const cache = (p.get("cache") ?? "5m") as CacheMode;
  return {
    model: p.get("model") ?? "claude-sonnet-5",
    turns: Math.max(1, Math.round(num(p, "turns", 20))),
    systemTokens: Math.max(0, num(p, "system-tokens", 2000)),
    toolDefinitionTokens: Math.max(0, num(p, "tool-definition-tokens", 3000)),
    userTokens: Math.max(0, num(p, "user-tokens", 500)),
    outputTokens: Math.max(0, num(p, "output-tokens", 400)),
    toolResultTokens: Math.max(0, num(p, "tool-result-tokens", 2000)),
    cache: cache === "none" || cache === "1h" ? cache : "5m",
    secondsBetweenTurns: Math.max(0, num(p, "seconds-between-turns", 5)),
    runsPerDay: Math.max(0, num(p, "runs-per-day", 100)),
    inputRate: optional(p, "input-rate"),
    outputRate: optional(p, "output-rate"),
  };
};

// --- the arithmetic ------------------------------------------------------------

export interface LoopTotals {
  /** Tokens sent as input across every request in one run. */
  inputTokens: number;
  /** The part of that which is the prefix being resent, turn after turn. */
  resentTokens: number;
  outputTokens: number;
  /** Tokens in the final request, which is the largest one. */
  finalRequestTokens: number;
  /** Charged at the cache read rate. Zero without caching. */
  cacheReadTokens: number;
  /** Charged at the cache write rate. Zero without caching. */
  cacheWriteTokens: number;
  /** Charged at the plain input rate. */
  uncachedInputTokens: number;
  /**
   * Whether a turn actually finds the previous turn's cache still alive.
   *
   * False when the gap between turns is longer than the TTL, and that case is
   * not "caching does nothing": every request still WRITES its whole prefix at
   * the write premium and reads none of it back, so it costs more than not
   * caching at all. Reporting the cached price there would have the tool say
   * the cache is never read and quote the price as though it were.
   */
  cacheHits: boolean;
}

/** How long a written prefix survives, in seconds. */
export const cacheTtlSeconds = (mode: CacheMode): number => (mode === "1h" ? 3600 : 300);

/**
 * Token totals for one run of the loop, with and without caching.
 *
 * The prefix at turn t is `fixed + (t-1) * increment`, where `fixed` is the
 * system prompt, tool definitions and opening user message, and `increment` is
 * one assistant message plus one tool result. Summing over T turns gives
 * `T*fixed + increment*T*(T-1)/2`, and the second term is the whole story.
 *
 * With caching the breakpoint moves to the end of the conversation on each
 * request, so turn t reads the prefix that turn t-1 left behind and writes only
 * the increment since. Turn 1 writes the fixed part and reads nothing. That is
 * the actual Anthropic mechanic rather than an approximation of it: reads are
 * the same quadratic sum shifted by one turn, writes are linear.
 */
export const runTotals = (s: AgentSpec): LoopTotals => {
  const fixed = s.systemTokens + s.toolDefinitionTokens + s.userTokens;
  const increment = s.outputTokens + s.toolResultTokens;
  const T = s.turns;

  const inputTokens = T * fixed + increment * (T * (T - 1)) / 2;
  const resentTokens = inputTokens - (fixed + increment * (T - 1));
  const outputTokens = T * s.outputTokens;
  const finalRequestTokens = fixed + increment * (T - 1);

  if (s.cache === "none") {
    return {
      inputTokens, resentTokens, outputTokens, finalRequestTokens,
      cacheReadTokens: 0, cacheWriteTokens: 0, uncachedInputTokens: inputTokens,
      cacheHits: false,
    };
  }

  // The prefix written on turn t-1 has to still be alive when turn t arrives.
  if (s.secondsBetweenTurns > cacheTtlSeconds(s.cache)) {
    return {
      inputTokens, resentTokens, outputTokens, finalRequestTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: inputTokens,
      uncachedInputTokens: 0,
      cacheHits: false,
    };
  }

  // Turn 1 writes the fixed prefix. Turns 2..T read what the previous turn
  // left and write their own increment.
  const cacheReadTokens = T < 2 ? 0 : (T - 1) * fixed + increment * ((T - 1) * (T - 2)) / 2;
  const cacheWriteTokens = fixed + (T - 1) * increment;

  return {
    inputTokens,
    resentTokens,
    outputTokens,
    finalRequestTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens: Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens),
    cacheHits: true,
  };
};

export interface LoopCost {
  input: number;
  output: number;
  total: number;
}

export const runCost = (
  totals: LoopTotals, s: AgentSpec, inputRate: number, outputRate: number,
): LoopCost => {
  const writeMultiplier = s.cache === "1h" ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m;
  const chargeableInput =
    totals.uncachedInputTokens
    + totals.cacheReadTokens * CACHE_MULTIPLIERS.read
    + totals.cacheWriteTokens * writeMultiplier;
  const input = (chargeableInput / 1e6) * inputRate;
  const output = (totals.outputTokens / 1e6) * outputRate;
  return { input, output, total: input + output };
};

const usd = (n: number): string =>
  n === 0 ? "$0.00"
    : n < 0.01 ? `$${n.toFixed(5)}`
      : n < 1 ? `$${n.toFixed(4)}`
        : n < 1000 ? `$${n.toFixed(2)}`
          : `$${Math.round(n).toLocaleString("en-US")}`;

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

const findModel = (id: string): ModelFacts =>
  MODELS.find((m) => m.id === id) ?? MODELS.find((m) => m.id === "claude-sonnet-5") ?? MODELS[0];

// --- the analyzer -----------------------------------------------------------------

export function simulateAgentLoop(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to simulate", detail: "Describe one run: how many turns, and roughly how large the system prompt, the tool definitions, the assistant messages and the tool results are." },
      findings: [],
    };
  }

  const s = readAgentSpec(input);
  const model = findModel(s.model);
  const usedOwnRates = s.inputRate !== undefined || s.outputRate !== undefined;
  const inputRate = s.inputRate ?? model.input;
  const outputRate = s.outputRate ?? model.output;

  const totals = runTotals(s);
  const cost = runCost(totals, s, inputRate, outputRate);

  // The same run priced with caching off, so the saving is a number rather than
  // a claim. Computed both ways whichever mode is selected.
  const withoutCache = runCost(
    runTotals({ ...s, cache: "none" }), { ...s, cache: "none" }, inputRate, outputRate,
  );
  const withCache = s.cache === "none"
    ? runCost(runTotals({ ...s, cache: "5m" }), { ...s, cache: "5m" }, inputRate, outputRate)
    : cost;

  const findings: Finding[] = [];
  const fixed = s.systemTokens + s.toolDefinitionTokens + s.userTokens;
  const increment = s.outputTokens + s.toolResultTokens;

  // --- THE finding ---------------------------------------------------------------
  if (s.turns > 1 && totals.inputTokens > 0) {
    const resentShare = totals.resentTokens / totals.inputTokens;
    const doubled = runTotals({ ...s, turns: s.turns * 2 });
    findings.push(f(
      "AGENT-QUADRATIC", resentShare > 0.5 ? "high" : "info", "cost",
      `${(resentShare * 100).toFixed(0)}% of the input tokens are the conversation being resent`,
      "turns",
      `Every request carries the whole history, so ${int(totals.inputTokens)} input tokens are sent to produce ${int(totals.outputTokens)} output tokens across ${s.turns} turns. Only ${int(totals.inputTokens - totals.resentTokens)} of those are text the model has not already been shown. Doubling the run to ${s.turns * 2} turns takes it to ${int(doubled.inputTokens)}, which is ${(doubled.inputTokens / totals.inputTokens).toFixed(1)} times as much for twice the work.`,
      "Cap the loop. Then attack the increment, because it is the term that is squared: truncate tool results, summarise or drop old turns, and use parallel tool calls so one turn does the work of three.",
      `${int(fixed)} fixed per turn, ${int(increment)} added per turn`,
    ));
  }

  if (increment > 0 && s.toolResultTokens > s.outputTokens * 2) {
    const share = s.toolResultTokens / increment;
    findings.push(f(
      "AGENT-TOOL-RESULTS-DOMINATE", "high", "cost",
      `Tool results are ${(share * 100).toFixed(0)}% of what each turn adds to the history`,
      "tool results",
      `Each turn adds ${int(s.toolResultTokens)} tokens of tool output against ${int(s.outputTokens)} of model output, and both stay in the conversation for the rest of the run. Because the history is resent every turn, a token added at turn 3 of ${s.turns} is paid for ${s.turns - 3} more times. That is why a chatty tool is expensive out of proportion to how often it is called.`,
      "Return less: page the results, cut the fields the model does not read, and truncate with an explicit marker so the model knows there is more rather than assuming that was all of it. Halving the tool result roughly halves the quadratic term.",
      `${int(s.toolResultTokens)} against ${int(s.outputTokens)} per turn`,
    ));
  }

  // --- caching ---------------------------------------------------------------------
  const ttlSeconds = cacheTtlSeconds(s.cache);
  if (s.cache !== "none" && s.secondsBetweenTurns > ttlSeconds) {
    findings.push(f(
      "AGENT-CACHE-EXPIRED", "critical", "cost",
      `${s.secondsBetweenTurns} seconds between turns is longer than the ${s.cache} cache lifetime, so nothing is ever read back`,
      "cache",
      `The cache is written on every turn at ${s.cache === "1h" ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m} times the input rate and has expired by the time the next turn arrives, so every write is paid for and no read ever happens. That is ${usd(cost.total)} against ${usd(withoutCache.total)} for the same run with caching switched off: the one case where the feature loses money rather than merely not helping. An agent that waits for a person between turns is exactly this shape.`,
      s.cache === "5m"
        ? "Either switch to the one hour cache, which costs double to write and survives a human-length pause, or turn caching off. Which one wins depends on how many turns follow the gap."
        : "Turn caching off for this shape of run, or restructure so the turns happen close together.",
      `gap ${s.secondsBetweenTurns}s, TTL ${ttlSeconds}s`,
    ));
  } else if (s.cache === "none" && withCache.total < cost.total) {
    findings.push(f(
      "AGENT-NO-CACHE", "high", "cost",
      `Caching this run would cost ${usd(withCache.total)} instead of ${usd(cost.total)}, a ${((1 - withCache.total / cost.total) * 100).toFixed(0)}% saving`,
      "cache",
      "The resent prefix is the dominant cost and a cache read is a tenth of the input rate, so caching divides the term that is squared. The write premium is paid once per increment and is linear, which is why the saving grows with the length of the run rather than shrinking.",
      "Put a cache breakpoint after the tool definitions and system prompt, and move a second one to the end of the conversation on each request. That is what makes turn t read what turn t-1 wrote.",
      `${usd(cost.total)} against ${usd(withCache.total)} per run`,
    ));
  } else if (s.cache !== "none" && model.cacheMinimum > 0 && fixed < model.cacheMinimum) {
    findings.push(f(
      "AGENT-CACHE-BELOW-MINIMUM", "high", "cost",
      `The cached prefix is ${int(fixed)} tokens and ${model.label} needs at least ${int(model.cacheMinimum)}`,
      "cache",
      "Below the minimum the request is accepted and simply not cached. There is no error and no warning: the usage response shows zero cache creation and zero cache read, and the cost is the uncached cost. The minimum is not the same across models, and it is not monotonic by generation, so a prompt that cached on one model stops caching on another.",
      "Move more into the cached prefix, or accept that the first breakpoint does nothing here and cache only the growing conversation.",
      `${int(fixed)} against a ${int(model.cacheMinimum)} minimum`,
    ));
  }

  // --- the wall the loop hits ------------------------------------------------------
  if (totals.finalRequestTokens > model.context) {
    const survives = increment > 0
      ? Math.floor((model.context - fixed) / increment) + 1
      : s.turns;
    findings.push(f(
      "AGENT-CONTEXT-OVERFLOW", "critical", "reliability",
      `The final request is ${int(totals.finalRequestTokens)} tokens and ${model.label} holds ${int(model.context)}`,
      "context",
      `The loop does not slow down as it approaches the window, it stops: the request is rejected outright. On these numbers that happens at about turn ${Math.max(1, survives)} of ${s.turns}, and an agent with no handling for it fails partway through whatever it was doing, having already spent the money for every turn before that.`,
      "Track the running total and compact before you reach the limit rather than after: summarise the older turns, or drop the tool results while keeping the calls that produced them. Handle the rejection as well, because the estimate here is not the tokenizer.",
      `overflows at about turn ${Math.max(1, survives)}`,
    ));
  } else if (totals.finalRequestTokens > model.context * 0.7) {
    findings.push(f(
      "AGENT-CONTEXT-CLOSE", "medium", "reliability",
      `The final request uses ${((totals.finalRequestTokens / model.context) * 100).toFixed(0)}% of ${model.label}'s window`,
      "context",
      "Nothing fails yet, and there is no room for a run that goes a few turns longer than the typical one. Agent runs have a long tail: the ones that need the most turns are the ones already going badly, and those are the ones that will hit the wall.",
      "Decide now what happens at 90%, and make it compaction rather than a rejected request.",
      `${int(totals.finalRequestTokens)} of ${int(model.context)}`,
    ));
  }

  // --- what the constant part costs -------------------------------------------------
  const fixedShare = totals.inputTokens > 0 ? (s.turns * fixed) / totals.inputTokens : 0;
  if (s.toolDefinitionTokens > 0 && s.turns > 1) {
    const toolDefTotal = s.turns * s.toolDefinitionTokens;
    if (toolDefTotal / totals.inputTokens > 0.2) {
      findings.push(f(
        "AGENT-TOOL-DEFINITIONS", "medium", "cost",
        `Tool definitions are ${int(toolDefTotal)} tokens over the run, ${((toolDefTotal / totals.inputTokens) * 100).toFixed(0)}% of the input`,
        "tools",
        `Every tool's schema and description is resent on every request whether or not it is called, so ${int(s.toolDefinitionTokens)} tokens of definitions cost ${int(toolDefTotal)} across ${s.turns} turns. A registry of forty tools where the run uses four pays for all forty, forty times.`,
        "Cache the definitions, which is the cheapest fix and works immediately. Then narrow the set: expose the tools this agent needs rather than everything available, and trim descriptions to what changes the model's choice.",
        `${int(s.toolDefinitionTokens)} per request`,
      ));
    }
  }

  if (usedOwnRates === false) {
    findings.push(f(
      "AGENT-PRICING-DATED", "info", "cost",
      `Rates came from a table last checked on ${PRICING_CHECKED}`,
      model.id,
      "This page is static and cannot look anything up, so the built-in figures are a dated snapshot rather than a live feed. Published rates change and introductory rates expire.",
      "Enter input-rate and output-rate from your own invoice. Those are the numbers a budget should be built on.",
      `${model.label}: $${model.input} in, $${model.output} out, per million tokens.`,
    ));
  }

  // --- output ------------------------------------------------------------------------
  const perDay = cost.total * s.runsPerDay;
  const panel = [
    `${s.turns} turns, ${model.label}${s.cache === "none" ? ", no caching" : `, ${s.cache} cache`}`,
    "",
    `  Input tokens sent      ${int(totals.inputTokens).padStart(12)}`,
    `    of which resent      ${int(totals.resentTokens).padStart(12)}  ${((totals.resentTokens / Math.max(1, totals.inputTokens)) * 100).toFixed(0)}%`,
    `  Output tokens          ${int(totals.outputTokens).padStart(12)}`,
    `  Largest request        ${int(totals.finalRequestTokens).padStart(12)}  of ${int(model.context)}`,
    "",
  ];
  if (s.cache !== "none") {
    panel.push(
      `  Cache reads            ${int(totals.cacheReadTokens).padStart(12)}  at ${CACHE_MULTIPLIERS.read}x${totals.cacheHits ? "" : ", none: the TTL passed"}`,
      `  Cache writes           ${int(totals.cacheWriteTokens).padStart(12)}  at ${s.cache === "1h" ? CACHE_MULTIPLIERS.write1h : CACHE_MULTIPLIERS.write5m}x`,
      `  Uncached input         ${int(totals.uncachedInputTokens).padStart(12)}`,
      "",
    );
  }
  panel.push(
    `  Input cost             ${usd(cost.input).padStart(12)}`,
    `  Output cost            ${usd(cost.output).padStart(12)}`,
    `  One run                ${usd(cost.total).padStart(12)}`,
  );
  if (s.runsPerDay > 0) {
    panel.push(
      "",
      `  ${int(s.runsPerDay)} runs per day        ${usd(perDay).padStart(12)}`,
      `  Per 30 days            ${usd(perDay * 30).padStart(12)}`,
    );
  }
  panel.push(
    "",
    s.cache === "none"
      ? `  Same run with a 5 minute cache: ${usd(withCache.total)}`
      : `  Same run with no caching:       ${usd(withoutCache.total)}`,
  );

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${usd(cost.total)} a run, and ${criticals === 1 ? "one thing" : `${criticals} things`} will stop it finishing`
        : `${usd(cost.total)} a run, ${usd(perDay)} a day at ${int(s.runsPerDay)} runs`,
      detail: `${int(totals.inputTokens)} input tokens for ${int(totals.outputTokens)} of output, because turn ${s.turns} carries turns 1 to ${s.turns - 1} with it. Estimates from the counts you gave, which is not the tokenizer: count the real prompt with the token counter on this site.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "One run",
  };
}

const MODEL_OPTIONS = MODELS.map((m) => ({
  value: m.id,
  label: `${m.provider} ${m.label}${m.source === "listed" ? " *" : ""}`,
}));

export const AGENT_LOOP_SECTIONS: SpecSection[] = [
  {
    legend: "The loop",
    fields: [
      {
        name: "model", label: "Model", type: "select", options: MODEL_OPTIONS, value: "claude-sonnet-5",
        hint: `Entries marked * are list prices carried in the code and not re-verified. Anthropic rates were checked ${PRICING_CHECKED}.`,
      },
      {
        name: "turns", label: "Turns in one run", type: "number", min: 1, value: 20,
        hint: "One turn is one API call: the model produces a tool call, the tool runs, the result goes back. This is the number the cost is quadratic in.",
      },
      {
        name: "runs-per-day", label: "Runs per day", type: "number", min: 0, value: 100,
      },
    ],
  },
  {
    legend: "What each request carries",
    fields: [
      { name: "system-tokens", label: "System prompt tokens", type: "number", min: 0, value: 2000 },
      {
        name: "tool-definition-tokens", label: "Tool definition tokens", type: "number", min: 0, value: 3000,
        hint: "Every tool's schema and description, resent on every request whether or not it is called.",
      },
      { name: "user-tokens", label: "Opening user message tokens", type: "number", min: 0, value: 500 },
    ],
  },
  {
    legend: "What each turn adds",
    fields: [
      {
        name: "output-tokens", label: "Assistant output tokens per turn", type: "number", min: 0, value: 400,
        hint: "Including any thinking tokens, which are billed as output and stay in the history.",
      },
      {
        name: "tool-result-tokens", label: "Tool result tokens per turn", type: "number", min: 0, value: 2000,
        hint: "Usually the largest number on this form, and the one worth attacking first: it is multiplied by every turn that comes after it.",
      },
    ],
  },
  {
    legend: "Caching and rates",
    fields: [
      {
        name: "cache", label: "Prompt caching", type: "select", value: "5m",
        options: [
          { value: "5m", label: "5 minute cache" },
          { value: "1h", label: "1 hour cache" },
          { value: "none", label: "No caching" },
        ],
      },
      {
        name: "seconds-between-turns", label: "Seconds between turns", type: "number", min: 0, value: 5,
        hint: "A loop running to completion is a few seconds. A loop waiting for a person is minutes, and that is longer than the default cache lives.",
      },
      {
        name: "input-rate", label: "Input rate, $ per million tokens", type: "number", step: 0.01, placeholder: "from the table",
        hint: "Leave blank for the built-in table. Fill it in to price against your own invoice, which is what this is for.",
      },
      {
        name: "output-rate", label: "Output rate, $ per million tokens", type: "number", step: 0.01, placeholder: "from the table",
      },
    ],
  },
];
