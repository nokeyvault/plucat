// What a fine-tune costs, against the thing it is competing with.
//
// The training run is almost never the number that decides this, and it is the
// only number most estimates contain. Three things matter more:
//
//   **Fine-tuned inference is priced above the base model, forever.** Training
//   is a one-off in the tens of dollars. The inference premium is charged on
//   every request for as long as the model is in service, so at any real volume
//   it passes the training cost within days.
//
//   **Some deployments bill per hour whether or not you call them.** A hosted
//   fine-tune with an hourly fee costs the same at zero requests as at ten
//   thousand, and 730 hours a month makes even a small hourly rate the largest
//   line on the page. This is the one that surprises people, because it is not
//   a rate per token and so it never appears in a token-based estimate.
//
//   **The alternative is not "a longer prompt", it is "a longer prompt that
//   caches".** Few-shot examples are a fixed prefix, which is exactly what
//   prompt caching is for, so the honest comparison prices them at a tenth.
//   Doing it at full rate makes fine-tuning look far better than it is, and
//   that comparison is the one in circulation.
//
// And the obligation nobody prices: a fine-tune is pinned to one base model
// snapshot. When that snapshot is retired the fine-tune goes with it and the
// work is repeated, so the payback period has to be shorter than the base
// model's remaining life to mean anything.
//
// Base rates come from the table in llm-budget.ts with the date it was checked.
// Fine-tuning rates are NOT bundled: they move faster, they differ per provider
// and per method, and a wrong one here would be a wrong recommendation rather
// than a wrong total. Left blank they default to twice the base rate, which is
// stated in the output rather than hidden.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import { MODELS, CACHE_MULTIPLIERS, PRICING_CHECKED, type ModelFacts } from "./llm-budget";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

/** Hours in a 30 day month, which is what an hourly hosting fee is charged for. */
export const HOURS_PER_MONTH = 730;

/**
 * The multiplier applied to the base rate when no fine-tuned rate is given.
 *
 * Published fine-tuning inference rates have run between 1.5 and 2 times the
 * base model's, so 2 is the conservative end of the observed range rather than
 * a figure with a source. It is a PREFILL and the output says so: the whole
 * decision turns on this number, so it is the first one to replace with your
 * provider's own.
 */
export const DEFAULT_FT_MULTIPLIER = 2;

/** Below this an evaluation is measuring noise rather than the fine-tune. */
export const MIN_USEFUL_EXAMPLES = 50;

export interface FineTuneSpec {
  model: string;
  examples: number;
  tokensPerExample: number;
  epochs: number;
  trainingRate?: number;
  requestsPerMonth: number;
  promptTokens: number;
  fewShotTokens: number;
  outputTokens: number;
  cacheFewShot: boolean;
  baseInputRate?: number;
  baseOutputRate?: number;
  ftInputRate?: number;
  ftOutputRate?: number;
  hostingPerHour: number;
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

const yes = (p: Map<string, string>, key: string, fallback: boolean): boolean => {
  const raw = p.get(key);
  return raw === undefined ? fallback : /^(yes|true|1|on)$/i.test(raw.trim());
};

export const readFineTuneSpec = (input: string): FineTuneSpec => {
  const p = parseParams(input);
  return {
    model: p.get("model") ?? "gpt-4o-mini",
    examples: Math.max(0, num(p, "examples", 500)),
    tokensPerExample: Math.max(0, num(p, "tokens-per-example", 800)),
    epochs: Math.max(1, num(p, "epochs", 3)),
    trainingRate: optional(p, "training-rate"),
    requestsPerMonth: Math.max(0, num(p, "requests-per-month", 100000)),
    promptTokens: Math.max(0, num(p, "prompt-tokens", 400)),
    fewShotTokens: Math.max(0, num(p, "few-shot-tokens", 3000)),
    outputTokens: Math.max(0, num(p, "output-tokens", 200)),
    cacheFewShot: yes(p, "cache-few-shot", true),
    baseInputRate: optional(p, "base-input-rate"),
    baseOutputRate: optional(p, "base-output-rate"),
    ftInputRate: optional(p, "ft-input-rate"),
    ftOutputRate: optional(p, "ft-output-rate"),
    hostingPerHour: Math.max(0, num(p, "hosting-per-hour", 0)),
  };
};

// --- the arithmetic ------------------------------------------------------------

export interface FineTuneEstimate {
  trainingTokens: number;
  trainingCost: number;
  /** Monthly cost of staying on the base model with few-shot examples in the prompt. */
  promptingMonthly: number;
  /** Monthly cost of the fine-tuned model, hosting included. */
  fineTunedMonthly: number;
  hostingMonthly: number;
  /** Positive when the fine-tune is the cheaper month. */
  monthlySaving: number;
  /** Months for the training run to pay for itself. Infinite when it never does. */
  paybackMonths: number;
  baseInputRate: number;
  baseOutputRate: number;
  ftInputRate: number;
  ftOutputRate: number;
  trainingRate: number;
}

export const estimateFineTune = (s: FineTuneSpec, model: ModelFacts): FineTuneEstimate => {
  const baseInputRate = s.baseInputRate ?? model.input;
  const baseOutputRate = s.baseOutputRate ?? model.output;
  const ftInputRate = s.ftInputRate ?? baseInputRate * DEFAULT_FT_MULTIPLIER;
  const ftOutputRate = s.ftOutputRate ?? baseOutputRate * DEFAULT_FT_MULTIPLIER;
  // With no published training rate to lean on, the base input rate is the only
  // defensible stand-in, and it is flagged in the output as exactly that.
  const trainingRate = s.trainingRate ?? baseInputRate;

  const trainingTokens = s.examples * s.tokensPerExample * s.epochs;
  const trainingCost = (trainingTokens / 1e6) * trainingRate;

  // Few-shot examples are a fixed prefix, so they cache. Pricing them at full
  // rate is the mistake that makes fine-tuning look inevitable.
  const fewShotRate = s.cacheFewShot ? baseInputRate * CACHE_MULTIPLIERS.read : baseInputRate;
  const promptingPerRequest =
    ((s.promptTokens * baseInputRate) + (s.fewShotTokens * fewShotRate)) / 1e6
    + (s.outputTokens * baseOutputRate) / 1e6;

  const fineTunedPerRequest =
    (s.promptTokens * ftInputRate) / 1e6 + (s.outputTokens * ftOutputRate) / 1e6;

  const promptingMonthly = promptingPerRequest * s.requestsPerMonth;
  const hostingMonthly = s.hostingPerHour * HOURS_PER_MONTH;
  const fineTunedMonthly = fineTunedPerRequest * s.requestsPerMonth + hostingMonthly;

  const monthlySaving = promptingMonthly - fineTunedMonthly;
  const paybackMonths = monthlySaving > 0 ? trainingCost / monthlySaving : Infinity;

  return {
    trainingTokens, trainingCost,
    promptingMonthly, fineTunedMonthly, hostingMonthly,
    monthlySaving, paybackMonths,
    baseInputRate, baseOutputRate, ftInputRate, ftOutputRate, trainingRate,
  };
};

const usd = (n: number): string =>
  n === 0 ? "$0.00"
    : Math.abs(n) < 0.01 ? `$${n.toFixed(5)}`
      : Math.abs(n) < 1 ? `$${n.toFixed(4)}`
        : Math.abs(n) < 1000 ? `$${n.toFixed(2)}`
          : `$${Math.round(n).toLocaleString("en-US")}`;

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

const findModel = (id: string): ModelFacts =>
  MODELS.find((m) => m.id === id) ?? MODELS.find((m) => m.id === "gpt-4o-mini") ?? MODELS[0];

// --- the analyzer --------------------------------------------------------------------

export function estimateFineTuningCost(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to estimate", detail: "Give a dataset size, a request volume, and the prompt you would use instead." },
      findings: [],
    };
  }

  const s = readFineTuneSpec(input);
  const model = findModel(s.model);
  const e = estimateFineTune(s, model);
  const findings: Finding[] = [];

  // --- the number that actually decides it ---------------------------------------
  const monthsOfTrainingInPremium = e.trainingCost > 0 && e.monthlySaving < 0
    ? e.trainingCost / Math.abs(e.monthlySaving)
    : Infinity;

  if (e.monthlySaving <= 0) {
    findings.push(f(
      "FT-NEVER-PAYS-BACK", "high", "cost",
      `At ${int(s.requestsPerMonth)} requests a month the fine-tune costs ${usd(-e.monthlySaving)} MORE per month, so the training run never pays back`,
      "break-even",
      `Prompting comes to ${usd(e.promptingMonthly)} a month and the fine-tune to ${usd(e.fineTunedMonthly)}. The training cost of ${usd(e.trainingCost)} is not the problem: it is spent again in premium every ${monthsOfTrainingInPremium < 1 ? "few days" : `${monthsOfTrainingInPremium.toFixed(1)} months`}. Fine-tuning wins on latency, on output format reliability and on tasks a prompt cannot express, and on these numbers it does not win on cost.`,
      "If cost is the reason, stop here. If quality or format compliance is the reason, that is a fair trade and this page is not the argument against it.",
      `${usd(e.promptingMonthly)} against ${usd(e.fineTunedMonthly)} per month`,
    ));
  } else {
    findings.push(f(
      "FT-PAYBACK", e.paybackMonths > 12 ? "medium" : "info", "cost",
      `The training run pays for itself in ${e.paybackMonths < 1 ? "under a month" : `${e.paybackMonths.toFixed(1)} months`}`,
      "break-even",
      `Saving ${usd(e.monthlySaving)} a month against ${usd(e.trainingCost)} of training. ${e.paybackMonths > 12 ? "That is longer than most base model snapshots stay available, and when the snapshot is retired the fine-tune goes with it and the training is repeated." : "That is short enough that a base model deprecation part way through does not undo it."}`,
      e.paybackMonths > 12
        ? "Check how long the base snapshot is supported before committing. A payback longer than the model's remaining life is not a payback."
        : "Confirm the fine-tuned inference rate against your provider's own price list, because it is the number this whole comparison turns on.",
      `${usd(e.monthlySaving)} a month, ${usd(e.trainingCost)} to train`,
    ));
  }

  if (e.hostingMonthly > 0) {
    const usageMonthly = e.fineTunedMonthly - e.hostingMonthly;
    if (e.hostingMonthly > usageMonthly) {
      findings.push(f(
        "FT-HOSTING-DOMINATES", "high", "cost",
        `Hosting is ${usd(e.hostingMonthly)} a month, more than the ${usd(usageMonthly)} of actual usage`,
        "hosting",
        `An hourly deployment fee is charged for all ${HOURS_PER_MONTH} hours whether or not anything calls the model, so at this volume you are mostly paying for the model to exist. It is also the line that never appears in a per-token estimate, which is why a fine-tune so often costs several times what was budgeted.`,
        "Raise the volume through the one deployment rather than running several, or use a provider that bills per token with no hosting fee. If the traffic is bursty, check whether the deployment can be torn down between runs.",
        `${usd(s.hostingPerHour)} per hour times ${HOURS_PER_MONTH} hours`,
      ));
    }
  }

  if (!s.cacheFewShot && s.fewShotTokens > 0) {
    const cached = estimateFineTune({ ...s, cacheFewShot: true }, model);
    findings.push(f(
      "FT-COMPARE-AGAINST-CACHING", "high", "cost",
      `The prompting option is priced without caching, and caching the few-shot block takes it from ${usd(e.promptingMonthly)} to ${usd(cached.promptingMonthly)}`,
      "caching",
      `Few-shot examples are a fixed prefix that never changes between requests, which is precisely the case prompt caching exists for. A cache read is a tenth of the input rate, so the option fine-tuning is being compared against is nine tenths cheaper than this estimate says. Comparing against an uncached prompt is how fine-tuning ends up looking inevitable.`,
      "Put a cache breakpoint after the few-shot block and re-run this with caching on. The write premium is paid when the prefix changes, which for a stable example set is rarely.",
      `${usd(e.promptingMonthly)} uncached against ${usd(cached.promptingMonthly)} cached`,
    ));
  }

  // --- the dataset -------------------------------------------------------------------
  if (s.examples > 0 && s.examples < MIN_USEFUL_EXAMPLES) {
    findings.push(f(
      "FT-TOO-FEW-EXAMPLES", "high", "reliability",
      `${int(s.examples)} examples is below the ${MIN_USEFUL_EXAMPLES} where a result starts to mean something`,
      "dataset",
      "A job will run on far fewer, and the difference between the fine-tune and the base model on a set this small is inside the noise. What you get is a model that reproduces the handful of examples it saw and generalises no better than the prompt would have.",
      "Collect more, and hold back a validation split you never train on. If the examples are expensive to produce, that cost belongs in this comparison too, and it is usually larger than the training run.",
    ));
  }

  if (s.epochs > 4 && s.examples < 1000) {
    findings.push(f(
      "FT-EPOCHS", "medium", "reliability",
      `${s.epochs} epochs over ${int(s.examples)} examples`,
      "epochs",
      "Small datasets memorise. Each additional pass costs proportionally more and pushes the model further towards reproducing the training set exactly, which shows up as confident wrong answers on inputs that differ slightly from the examples.",
      "Three is the usual starting point and most providers pick it automatically for a set this size. Raise it only when a held-out validation loss is still falling.",
      `training cost scales linearly with this: ${usd(e.trainingCost)} at ${s.epochs} epochs, ${usd(e.trainingCost / s.epochs * 3)} at 3`,
    ));
  }

  if (s.ftInputRate === undefined || s.ftOutputRate === undefined) {
    findings.push(f(
      "FT-RATES-ASSUMED", "info", "cost",
      `Fine-tuned inference is assumed at ${DEFAULT_FT_MULTIPLIER} times the base rate, which is a prefill and not a quote`,
      "rates",
      "No fine-tuning price list is bundled here. Published rates move, they differ by provider and by method, and the whole comparison turns on this multiplier: at 1.5x rather than 2x the break-even moves substantially.",
      "Enter ft-input-rate and ft-output-rate from your provider's price list. It is the single most load-bearing number on this page.",
      `assumed $${e.ftInputRate.toFixed(2)} in, $${e.ftOutputRate.toFixed(2)} out per million`,
    ));
  }
  if (s.trainingRate === undefined) {
    findings.push(f(
      "FT-TRAINING-RATE-ASSUMED", "info", "cost",
      "The training rate is standing in as the base input rate",
      "rates",
      "Training is billed per token of training data, at a rate that is neither the input rate nor the output rate. Without a figure to use, the base input rate is the closest defensible stand-in, and the real one is usually higher.",
      "Enter training-rate from your provider. Training is the smallest line here, so this changes the total less than the inference rates do.",
      `${int(e.trainingTokens)} training tokens at $${e.trainingRate} per million`,
    ));
  }

  findings.push(f(
    "FT-BASE-PINNED", "info", "reliability",
    "A fine-tune is pinned to one base model snapshot and retires with it",
    "lifecycle",
    "The fine-tuned weights are derived from a specific snapshot. When the provider retires it, the fine-tune stops being callable and the only path forward is to train again on the successor, which is a fresh training run and a fresh evaluation of whether it still behaves.",
    "Keep the training data and the evaluation set in version control alongside the code, so retraining is a pipeline rather than an archaeology exercise. Budget for it at whatever cadence the provider retires snapshots.",
  ));

  if (s.baseInputRate === undefined && s.baseOutputRate === undefined) {
    findings.push(f(
      "FT-PRICING-DATED", "info", "cost",
      `Base rates came from a table last checked on ${PRICING_CHECKED}`,
      model.id,
      "This page is static and looks nothing up, so the built-in figures are a dated snapshot. Published rates change and introductory rates expire.",
      "Enter base-input-rate and base-output-rate from your invoice.",
      `${model.label}: $${model.input} in, $${model.output} out, per million tokens.`,
    ));
  }

  // --- output ---------------------------------------------------------------------------
  const panel = [
    `${int(s.examples)} examples x ${int(s.tokensPerExample)} tokens x ${s.epochs} epochs`,
    "",
    `  Training tokens        ${int(e.trainingTokens).padStart(12)}`,
    `  Training run, one off  ${usd(e.trainingCost).padStart(12)}`,
    "",
    `  Per month, at ${int(s.requestsPerMonth)} requests`,
    `    ${"Base model + few-shot".padEnd(21)} ${usd(e.promptingMonthly).padStart(11)}${s.cacheFewShot ? "  (few-shot cached)" : "  (uncached)"}`,
    `    ${"Fine-tuned".padEnd(21)} ${usd(e.fineTunedMonthly - e.hostingMonthly).padStart(11)}`,
  ];
  if (e.hostingMonthly > 0) {
    panel.push(`    ${"Hosting".padEnd(21)} ${usd(e.hostingMonthly).padStart(11)}  ${HOURS_PER_MONTH} hours`);
    panel.push(`    ${"Fine-tuned, total".padEnd(21)} ${usd(e.fineTunedMonthly).padStart(11)}`);
  }
  panel.push(
    "",
    e.monthlySaving > 0
      ? `  Fine-tuning saves      ${usd(e.monthlySaving).padStart(12)} a month`
      : `  Fine-tuning costs      ${usd(-e.monthlySaving).padStart(12)} a month more`,
    e.paybackMonths === Infinity
      ? "  Payback                        never"
      : `  Payback                ${(e.paybackMonths < 1 ? "under a month" : `${e.paybackMonths.toFixed(1)} months`).padStart(12)}`,
    "",
    `  Rates per million: base $${e.baseInputRate.toFixed(2)} in, $${e.baseOutputRate.toFixed(2)} out`,
    `                     tuned $${e.ftInputRate.toFixed(2)} in, $${e.ftOutputRate.toFixed(2)} out${s.ftInputRate === undefined ? " (assumed)" : ""}`,
  );

  return {
    verdict: {
      ok: true,
      title: e.monthlySaving > 0
        ? `Fine-tuning saves ${usd(e.monthlySaving)} a month and pays back in ${e.paybackMonths < 1 ? "under a month" : `${e.paybackMonths.toFixed(1)} months`}`
        : `Fine-tuning costs ${usd(-e.monthlySaving)} a month more than prompting`,
      detail: `Training is ${usd(e.trainingCost)} once. The decision is the inference rates and the hosting fee, not that. Rates you did not enter are prefills, and the fine-tuned ones are assumptions rather than quotes.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Estimate",
  };
}

const MODEL_OPTIONS = MODELS.map((m) => ({
  value: m.id,
  label: `${m.provider} ${m.label}${m.source === "listed" ? " *" : ""}`,
}));

export const FINE_TUNING_SECTIONS: SpecSection[] = [
  {
    legend: "Training set",
    fields: [
      {
        name: "model", label: "Base model", type: "select", options: MODEL_OPTIONS, value: "gpt-4o-mini",
        hint: `Used for the base rates only. Entries marked * are list prices carried in the code and not re-verified; Anthropic rates were checked ${PRICING_CHECKED}.`,
      },
      { name: "examples", label: "Training examples", type: "number", min: 0, value: 500 },
      {
        name: "tokens-per-example", label: "Tokens per example", type: "number", min: 0, value: 800,
        hint: "Prompt and completion together. Both are billed as training tokens.",
      },
      {
        name: "epochs", label: "Epochs", type: "number", min: 1, value: 3,
        hint: "Passes over the whole set. Training cost scales linearly with this, and so does the tendency to memorise a small set.",
      },
      {
        name: "training-rate", label: "Training rate, $ per million tokens", type: "number", step: 0.01, placeholder: "base input rate",
        hint: "Billed per token of training data, at a rate that is neither the input nor the output rate. No table is bundled for it.",
      },
    ],
  },
  {
    legend: "What you would do instead",
    fields: [
      {
        name: "prompt-tokens", label: "Prompt tokens, without the examples", type: "number", min: 0, value: 400,
        hint: "The instruction and the request. This is what the fine-tuned model also receives.",
      },
      {
        name: "few-shot-tokens", label: "Few-shot example tokens", type: "number", min: 0, value: 3000,
        hint: "The examples you would put in the prompt rather than train on. This is the cost fine-tuning removes.",
      },
      { name: "output-tokens", label: "Output tokens per request", type: "number", min: 0, value: 200 },
      {
        name: "cache-few-shot", label: "The few-shot block is cached", type: "checkbox", checked: true,
        hint: "It is a fixed prefix, so it caches at a tenth of the input rate. Comparing against an uncached prompt is how fine-tuning ends up looking inevitable.",
      },
    ],
  },
  {
    legend: "Volume and rates",
    fields: [
      { name: "requests-per-month", label: "Requests per month", type: "number", min: 0, value: 100000 },
      {
        name: "hosting-per-hour", label: "Hosting, $ per hour", type: "number", min: 0, step: 0.01, value: 0,
        hint: `Some providers bill a deployed fine-tune by the hour whether or not it is called. At ${HOURS_PER_MONTH} hours a month this is often the largest line, and it never shows up in a per-token estimate.`,
      },
      { name: "base-input-rate", label: "Base input rate, $ per million", type: "number", step: 0.01, placeholder: "from the table" },
      { name: "base-output-rate", label: "Base output rate, $ per million", type: "number", step: 0.01, placeholder: "from the table" },
      {
        name: "ft-input-rate", label: "Fine-tuned input rate, $ per million", type: "number", step: 0.01, placeholder: `${DEFAULT_FT_MULTIPLIER}x base`,
        hint: "The number the whole comparison turns on. Take it from your provider's price list rather than the default.",
      },
      { name: "ft-output-rate", label: "Fine-tuned output rate, $ per million", type: "number", step: 0.01, placeholder: `${DEFAULT_FT_MULTIPLIER}x base` },
    ],
  },
];
