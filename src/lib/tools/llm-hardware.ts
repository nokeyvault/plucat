// Local LLM inference: what fits, and how fast it runs.
//
// This is the shared engine behind four pages. It exists because the arithmetic
// is easy and almost every published answer still gets it wrong, in ways that
// are worth naming because each one has a direction:
//
//   1. **KV heads, not attention heads.** Grouped-query attention gives Llama
//      3.1 70B 64 attention heads and 8 KV heads. An estimate built on 64 is
//      eight times too large, and people buy hardware they did not need.
//   2. **A quant name is not its width.** GGUF K-quants are mixed precision, so
//      Q4_K_M measures about 4.84 bits per weight rather than 4. Every figure
//      in `llm-quants.ts` is measured from real files, not quoted.
//   3. **Memory is total parameters, speed is active parameters.** A mixture of
//      experts holds every expert in memory and reads a few per token. Mixing
//      those up is wrong in both directions at once.
//   4. **Fitting is not running.** A 70B at 1.5 tokens a second fits and is
//      unusable for chat, so this returns a speed alongside every fit.
//
// The fifth error is newer and is why the cache model here is a list rather
// than a formula. By 2026 one model can mix three kinds of layer: Qwen3-Next
// runs standard attention on one layer in four and linear attention on the
// rest, Nemotron 3 spells out a Mamba and attention pattern per layer, and
// Gemma 4 gives its global layers a different head count from its sliding ones.
// A single `2 x layers x kv_heads x head_dim` over all of them is wrong by a
// different factor for each. Models whose cache this cannot express, the
// latent-attention family, are named as out of scope rather than estimated.
//
// The datasets are generated, never hand-edited:
//   node scripts/fetch-llm-models.mjs      architectures, from each config.json
//   node scripts/fetch-llm-quants.mjs      bits per weight, from real GGUF files
//   node scripts/fetch-llm-hardware.mjs    devices, memory and bandwidth
//
// Nothing here runs a benchmark. It is a memory budget and a bandwidth bound,
// and every page says which parts it cannot see.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";
import { LLM_MODELS, MODELS_FETCHED } from "../../data/llm-models";
import { QUANTS, QUANTS_MEASURED } from "../../data/llm-quants";
import { DEVICES, HARDWARE_FETCHED } from "../../data/llm-hardware";

// --- units -------------------------------------------------------------------
//
// Everything internal is BYTES. Presentation converts once, at the edge, and
// always says which unit it used. A "24 GB" card holds 24 GiB, which is 25.77
// GB, and that 7.4% is larger than the margin most of these decisions come down
// to.

export const GIB = 1024 ** 3;

export const gib = (bytes: number): string => `${(bytes / GIB).toFixed(2)} GiB`;
export const gibNum = (bytes: number): number => bytes / GIB;

// --- the data shapes ---------------------------------------------------------

/**
 * One class of layer, and what it caches per token.
 *
 * `elems` is elements per token for ONE layer of this class, already including
 * the factor of two for K and V. `window` caps how much of the context a
 * sliding layer keeps; a full-attention layer has none.
 */
export interface KvClass {
  kind: "full" | "sliding";
  layers: number;
  elems: number;
  window: number | null;
}

export interface LlmModel {
  id: string;
  label: string;
  family: string;
  /** The Hugging Face repository the config was read from. */
  repo: string;
  /** The exact URL fetched, so any row can be checked against its source. */
  source: string;
  modelType: string;
  verified: boolean;
  paramsTotal: number | null;
  /**
   * Parameters read per token. Equal to the total for a dense model. For a
   * mixture of experts it is the total less the experts that are not selected,
   * and less the input embedding table, which is a lookup rather than a matmul.
   */
  paramsActive: number | null;
  experts: number | null;
  expertsPerTok: number | null;
  /** The active count the vendor put in the repository name, where there is one. */
  activeClaimed: number | null;
  layers: number;
  hidden: number;
  heads: number;
  kvHeads: number;
  headDim: number;
  vocab: number;
  /**
   * Null on a model whose config gives only an expert width. Qwen3.6 35B A3B
   * and DeepSeek V4 are both like this: every layer is a mixture, so there is
   * no dense feed-forward size to state.
   */
  intermediate: number | null;
  maxContext: number | null;
  tiedEmbeddings: boolean;
  /** Set when the cache cannot be expressed as KV per head, so no fit is offered. */
  unsupported?: string;
  kvClasses: KvClass[];
  notes?: string[];
}

export interface Quant {
  id: string;
  /** Median effective bits per weight, measured across real files. */
  bpw: number;
  low: number;
  high: number;
  samples: number;
}

export interface Device {
  id: string;
  label: string;
  vendor: string;
  kind: "consumer-gpu" | "workstation-gpu" | "datacenter-gpu" | "apple" | "cpu";
  /** Memory in GiB, as the vendor prints it on the box. */
  memGib: number;
  /** Peak theoretical memory bandwidth, GB per second. */
  bandwidthGbps: number;
  /** Dense fp16 throughput in TFLOPS, where a figure could be sourced. */
  fp16Tflops: number | null;
  unifiedMemory: boolean;
  source: string;
  verified: boolean;
  note?: string;
}

// --- KV cache ----------------------------------------------------------------

/**
 * Bytes cached per token of context, summed over every layer.
 *
 * A sliding layer stops growing once the context passes its window, so this
 * takes the context rather than returning a per-token constant: at 4k context a
 * Gemma 2 sliding layer costs the same as a full one, and at 128k it costs a
 * thirty-second of it. Returning "bytes per token" alone cannot express that.
 */
export const kvCacheBytes = (
  model: LlmModel, context: number, batch: number, bytesPerElem: number, tensorParallel = 1,
): number => {
  let total = 0;
  for (const c of model.kvClasses) {
    const cached = c.window == null ? context : Math.min(context, c.window);
    total += c.layers * elemsAfterSplit(c.elems, model, tensorParallel) * cached;
  }
  return total * batch * bytesPerElem;
};

/**
 * Tensor parallelism replicates KV heads when there are fewer of them than
 * GPUs, because one head cannot be split across two devices. Eight KV heads
 * across 16 GPUs puts each head on two of them and doubles the cache, so
 * splitting a model further can cost memory rather than save it.
 */
export const elemsAfterSplit = (elems: number, model: LlmModel, tensorParallel: number): number =>
  tensorParallel > model.kvHeads ? (elems * tensorParallel) / model.kvHeads : elems;

/** Tensor parallel needs the KV heads to divide evenly across the GPUs. */
export const tensorParallelFits = (model: LlmModel, world: number): boolean =>
  world <= 1 || model.kvHeads % world === 0;

// --- weights and totals ------------------------------------------------------

export const weightBytes = (params: number, bpw: number): number => params * (bpw / 8);

export interface FitInput {
  model: LlmModel;
  quant: Quant;
  /** Bytes per cached element: 2 for fp16, 1 for q8_0, 0.5 for q4_0. */
  kvBytesPerElem: number;
  context: number;
  batch: number;
  gpuCount: number;
  /** Usable memory per device, GiB. */
  memGib: number;
  /** Fixed allowance per device, GiB. Not a precise figure, and labelled as one. */
  overheadGib: number;
}

export interface FitResult {
  weights: number;
  kvCache: number;
  overhead: number;
  total: number;
  available: number;
  headroom: number;
  fits: boolean;
}

export const computeFit = (input: FitInput): FitResult => {
  const { model, quant, context, batch, gpuCount, memGib, overheadGib } = input;
  const weights = weightBytes(model.paramsTotal ?? 0, quant.bpw);
  const kvCache = kvCacheBytes(model, context, batch, input.kvBytesPerElem, gpuCount);
  const overhead = overheadGib * GIB * gpuCount;
  const total = weights + kvCache + overhead;
  const available = memGib * GIB * gpuCount;
  return { weights, kvCache, overhead, total, available, headroom: available - total, fits: total <= available };
};

/**
 * The longest context that fits, everything else held still.
 *
 * Solved rather than searched where every layer is full attention, because only
 * the KV term varies and the remaining budget divided by the per-token cost is
 * exact. A model with sliding layers is not linear in context: past the window
 * those layers stop growing, so the answer is found by bisection instead.
 * Returns 0 when the weights alone do not fit.
 */
export const maxContextThatFits = (input: FitInput): number => {
  const fixed = weightBytes(input.model.paramsTotal ?? 0, input.quant.bpw)
    + input.overheadGib * GIB * input.gpuCount;
  const budget = input.memGib * GIB * input.gpuCount - fixed;
  if (budget <= 0) return 0;

  const ceiling = input.model.maxContext ?? 1_000_000;
  const cost = (ctx: number) =>
    kvCacheBytes(input.model, ctx, input.batch, input.kvBytesPerElem, input.gpuCount);

  if (cost(ceiling) <= budget) return ceiling;

  let lo = 0, hi = ceiling;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (cost(mid) <= budget) lo = mid; else hi = mid;
  }
  return lo;
};

// --- speed -------------------------------------------------------------------

/**
 * Decode speed, bounded by memory bandwidth.
 *
 * Generating one token reads every active weight once, plus the cache. That is
 * the bound that decides whether a model is usable, and it is why a 70B is slow
 * on a fast GPU: the arithmetic is trivial and the memory traffic is not.
 *
 * `efficiency` is the fraction of peak bandwidth a real runtime reaches. It is
 * an assumption, exposed as one, and 0.8 is the middle of what gets measured.
 */
export const decodeTokensPerSec = (
  activeWeightBytes: number, kvBytesRead: number, bandwidthGbps: number, efficiency: number,
): number => {
  const perToken = activeWeightBytes + kvBytesRead;
  if (perToken <= 0 || bandwidthGbps <= 0) return 0;
  return (bandwidthGbps * 1e9 * efficiency) / perToken;
};

/**
 * Prefill speed, bounded by compute rather than bandwidth.
 *
 * Roughly two floating point operations per active parameter per token. `mfu`
 * is model FLOPS utilisation, the fraction of peak the runtime achieves, and
 * 0.3 is a defensible default for a single stream.
 */
export const prefillTokensPerSec = (
  activeParams: number, tflops: number, mfu: number,
): number => {
  const flopsPerToken = 2 * activeParams;
  if (flopsPerToken <= 0 || tflops <= 0) return 0;
  return (tflops * 1e12 * mfu) / flopsPerToken;
};

/** Time to first token, which is what a long prompt actually costs. */
export const timeToFirstToken = (promptTokens: number, prefillTps: number): number =>
  prefillTps > 0 ? promptTokens / prefillTps : 0;

/**
 * Speed with part of the model on the CPU.
 *
 * Every token passes through every layer, so the time per token is the sum of
 * the time spent on each device, and the rate is the harmonic combination
 * rather than the average. This is why the curve is so steep near the top: the
 * last few layers left on the CPU cost more than all the layers on the GPU.
 */
export const offloadTokensPerSec = (
  gpuFraction: number, gpuTps: number, cpuTps: number,
): number => {
  if (gpuTps <= 0 || cpuTps <= 0) return 0;
  const f = Math.min(1, Math.max(0, gpuFraction));
  return 1 / (f / gpuTps + (1 - f) / cpuTps);
};

/**
 * The largest `--n-gpu-layers` that fits, which is the number a user types.
 *
 * The KV cache for an offloaded layer moves to system memory with it, so both
 * terms scale together. Counted layer by layer rather than solved, because the
 * layers are not interchangeable once a model mixes sliding and full attention.
 */
export const maxGpuLayers = (input: FitInput): number => {
  const { model, quant, context, batch } = input;
  const budget = input.memGib * GIB * input.gpuCount - input.overheadGib * GIB * input.gpuCount;
  if (budget <= 0) return 0;

  const totalLayers = model.layers;
  const weightPerLayer = weightBytes(model.paramsTotal ?? 0, quant.bpw) / Math.max(1, totalLayers);
  const kvTotal = kvCacheBytes(model, context, batch, input.kvBytesPerElem, input.gpuCount);
  const kvPerLayer = kvTotal / Math.max(1, totalLayers);

  const perLayer = weightPerLayer + kvPerLayer;
  if (perLayer <= 0) return totalLayers;
  return Math.max(0, Math.min(totalLayers, Math.floor(budget / perLayer)));
};

// --- Apple unified memory ----------------------------------------------------

/**
 * How much of a Mac's memory the GPU may use.
 *
 * Not all of it, and the default catches people out: the wired limit leaves
 * roughly a quarter to a third unreachable until it is raised. The thresholds
 * are the ones llama.cpp documents, and the sysctl is printed on the page
 * because it is the thing to actually run.
 */
export const appleWiredLimitGib = (totalGib: number): number =>
  totalGib >= 36 ? totalGib * 0.75 : totalGib * 0.67;

/** The command that raises it, in the form it is typed. */
export const appleWiredLimitCommand = (targetGib: number): string =>
  `sudo sysctl iogpu.wired_limit_mb=${Math.round(targetGib * 1024)}`;

// --- helpers for the pages ---------------------------------------------------

export const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export const empty = (what: string): AnalysisResult => ({
  verdict: { ok: false, title: "Nothing to calculate", detail: what },
  findings: [],
});

/** Comfortable, tight, or only with layers on the CPU. */
export type FitBand = "comfortable" | "tight" | "offload" | "no";

export const bandOf = (fit: FitResult): FitBand => {
  if (!fit.fits) return "offload";
  return fit.headroom > fit.available * 0.15 ? "comfortable" : "tight";
};

// --- what can I run ----------------------------------------------------------
//
// The page people actually arrive at. Input is a device, output is the models
// that fit on it, ranked, with a speed beside each one because fitting and
// being usable are different questions.
//
// Two things it deliberately does NOT do. It does not rank by parameter count
// alone, because the largest model that fits is often the one nobody would
// want: a 70B squeezed onto a 24 GB card at 2 tokens a second technically fits.
// And it does not quietly drop the models whose cache it cannot size. Those are
// listed by name with the reason, because silence reads as "there is nothing
// else", which is the opposite of true.

/** Cached elements are fp16 by default; quantising the cache is the cheapest lever. */
const KV_WIDTHS: Array<{ id: string; label: string; bytes: number }> = [
  { id: "fp16", label: "fp16", bytes: 2 },
  { id: "q8_0", label: "q8_0", bytes: 1 },
  { id: "q4_0", label: "q4_0", bytes: 0.5 },
];

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = (p.get(key) ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw.replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};

const text = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();

/** Quants worth offering as a ladder, widest first, so the best fit is found. */
const LADDER = ["Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M", "IQ4_XS", "Q3_K_M", "Q2_K"];

export const WHAT_CAN_I_RUN_SECTIONS: SpecSection[] = [
  {
    legend: "Your hardware",
    hint: `Devices fetched ${HARDWARE_FETCHED}. Pick one, or choose Custom and type what you have.`,
    fields: [
      {
        name: "device", label: "Device", type: "select", value: "rtx-4090",
        options: [
          ...DEVICES.map((d) => ({ value: d.id, label: `${d.label}, ${d.memGib} GiB` })),
          { value: "custom", label: "Custom: enter memory and bandwidth" },
        ],
      },
      {
        name: "memory", label: "Memory, GiB", type: "number", min: 1, value: 24,
        hint: "Used when the device is Custom. On a Mac this is the whole machine memory, and the wired limit applies to it.",
      },
      {
        name: "bandwidth", label: "Memory bandwidth, GB/s", type: "number", min: 1, value: 1008,
        hint: "Used when the device is Custom. Decode speed is bounded by this far more than by compute.",
      },
      {
        name: "count", label: "How many", type: "number", min: 1, value: 1,
        hint: "Identical devices. Splitting a model across GPUs needs the KV heads to divide by this.",
      },
    ],
  },
  {
    legend: "How you want to use it",
    fields: [
      {
        name: "context", label: "Context length, tokens", type: "number", min: 1, value: 8192,
        hint: "The cache grows with this, and it is the term that decides most borderline cases.",
      },
      {
        name: "kv-quant", label: "KV cache precision", type: "select", value: "fp16",
        options: KV_WIDTHS.map((k) => ({ value: k.id, label: k.label })),
        hint: "Separate from the weights. Quantising it is usually the cheapest way to fit a longer context.",
      },
      {
        name: "min-tps", label: "Slowest speed you would accept, tokens per second", type: "number", min: 0, value: 10,
        hint: "Reading speed is roughly 10. Below about 5 a model is fine for a batch job and painful to chat with.",
      },
      {
        name: "overhead", label: "Overhead allowance per device, GiB", type: "number", min: 0, value: 1,
        hint: "Context, allocator and activation buffers. An allowance you set, because this page cannot measure your runtime.",
      },
    ],
  },
];

interface Candidate {
  model: LlmModel;
  quant: Quant;
  fit: FitResult;
  tps: number;
  band: FitBand;
}

/**
 * The widest quantisation of a model that fits, or nothing.
 *
 * Walks the ladder from most accurate down, so the answer is the best version
 * of the model that runs rather than the smallest one that squeezes in.
 */
const bestFit = (model: LlmModel, base: Omit<FitInput, "model" | "quant">): Candidate | null => {
  for (const id of LADDER) {
    const quant = QUANTS.find((q) => q.id === id);
    if (!quant) continue;
    const fit = computeFit({ ...base, model, quant });
    if (!fit.fits) continue;
    return { model, quant, fit, tps: 0, band: bandOf(fit) };
  }
  return null;
};

export function planWhatCanIRun(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Pick your hardware and a context length.");

  const p = parseParams(input);
  const device = DEVICES.find((d) => d.id === text(p, "device", "rtx-4090"));
  const count = Math.max(1, num(p, "count", 1));
  const context = Math.max(1, num(p, "context", 8192));
  const overheadGib = Math.max(0, num(p, "overhead", 1));
  const minTps = Math.max(0, num(p, "min-tps", 10));
  const kv = KV_WIDTHS.find((k) => k.id === text(p, "kv-quant", "fp16")) ?? KV_WIDTHS[0];

  const rawMem = device ? device.memGib : Math.max(1, num(p, "memory", 24));
  const bandwidth = device ? device.bandwidthGbps : Math.max(1, num(p, "bandwidth", 1008));
  const findings: Finding[] = [];

  // On Apple silicon the GPU cannot address all of the memory by default, and
  // the gap is a quarter to a third. Applying it silently would be wrong in the
  // other direction, so it is applied AND said.
  const unified = device?.unifiedMemory ?? false;
  const memGib = unified ? appleWiredLimitGib(rawMem) : rawMem;
  if (unified) {
    findings.push(f(
      "LLM-APPLE-WIRED", "info", "reliability",
      `Only about ${memGib.toFixed(1)} GiB of the ${rawMem} GiB is available to the GPU`,
      device?.label ?? "Apple silicon",
      `macOS caps what the GPU may wire down. The default is roughly two thirds below 36 GiB and three quarters at or above it, so a machine sold with ${rawMem} GiB offers about ${memGib.toFixed(1)} GiB to a model before anything else is running.`,
      `Raise it with ${appleWiredLimitCommand(Math.floor(rawMem * 0.85))} if you need to. Leave the system some memory: setting it to the full amount stalls the machine rather than running a larger model.`,
    ));
  }

  const base = {
    kvBytesPerElem: kv.bytes, context, batch: 1,
    gpuCount: count, memGib, overheadGib,
  };

  const usable: Candidate[] = [];
  const tooSlow: Candidate[] = [];
  const skipped = LLM_MODELS.filter((m) => m.unsupported);

  for (const model of LLM_MODELS) {
    if (model.unsupported || !model.paramsTotal) continue;
    if (model.maxContext != null && context > model.maxContext) continue;
    const candidate = bestFit(model, base);
    if (!candidate) continue;

    // Speed follows what is READ per token, which for a mixture of experts is a
    // small fraction of what is resident. The cache is read too, so it counts.
    const activeBytes = weightBytes(model.paramsActive ?? model.paramsTotal, candidate.quant.bpw);
    const kvRead = kvCacheBytes(model, context, 1, kv.bytes, count);
    candidate.tps = decodeTokensPerSec(activeBytes, kvRead, bandwidth * count, 0.8);
    (candidate.tps >= minTps ? usable : tooSlow).push(candidate);
  }

  // Ranked by size within each band, because somebody asking this question
  // wants the most capable model they can actually use.
  const bySize = (a: Candidate, b: Candidate) => (b.model.paramsTotal ?? 0) - (a.model.paramsTotal ?? 0);
  usable.sort(bySize);
  tooSlow.sort(bySize);

  const comfortable = usable.filter((c) => c.band === "comfortable");
  const tight = usable.filter((c) => c.band === "tight");

  const lines: string[] = [];
  const label = device ? device.label : `${rawMem} GiB at ${bandwidth} GB/s`;
  lines.push(`What runs on ${count > 1 ? `${count} x ` : ""}${label}`);
  lines.push(`${memGib.toFixed(1)} GiB usable, ${context.toLocaleString("en-US")} token context, ${kv.label} KV cache`);
  lines.push("");

  const row = (c: Candidate) =>
    `  ${c.model.label.padEnd(30)} ${c.quant.id.padEnd(8)} ${(c.fit.total / GIB).toFixed(1).padStart(6)} GiB  ${c.tps.toFixed(0).padStart(5)} tok/s`;

  if (usable.length === 0) {
    lines.push(`Nothing here fits at ${minTps} tokens a second or better.`);
    lines.push("");
  } else {
    if (comfortable.length) {
      lines.push(`Comfortable, more than 15% headroom (${comfortable.length}):`);
      for (const c of comfortable.slice(0, 12)) lines.push(row(c));
      if (comfortable.length > 12) lines.push(`  and ${comfortable.length - 12} more`);
      lines.push("");
    }
    if (tight.length) {
      lines.push(`Tight, under 15% headroom (${tight.length}):`);
      for (const c of tight.slice(0, 8)) lines.push(row(c));
      if (tight.length > 8) lines.push(`  and ${tight.length - 8} more`);
      lines.push("");
    }
  }

  if (tooSlow.length) {
    lines.push(`Fits but slower than ${minTps} tokens a second (${tooSlow.length}), largest first:`);
    for (const c of tooSlow.slice(0, 6))
      lines.push(`  ${c.model.label.padEnd(30)} ${c.quant.id.padEnd(8)} ${c.tps.toFixed(1).padStart(5)} tok/s`);
    lines.push("");
  }

  const top = usable[0];
  if (top) {
    lines.push("To run the largest of them:");
    lines.push(`  llama-server -hf ${top.model.repo} --ctx-size ${context} --n-gpu-layers ${maxGpuLayers({ ...base, model: top.model, quant: top.quant })}`);
    lines.push(`  vllm serve ${top.model.repo} --max-model-len ${context}${count > 1 ? ` --tensor-parallel-size ${count}` : ""}`);
    lines.push("");
  }

  lines.push(`Architectures fetched ${MODELS_FETCHED}, quant widths measured ${QUANTS_MEASURED}, devices ${HARDWARE_FETCHED}.`);
  if (skipped.length)
    lines.push(`${skipped.length} models are left out because their cache is not K and V per head: ${skipped.slice(0, 5).map((m) => m.label).join(", ")}${skipped.length > 5 ? ", and others" : ""}.`);

  if (usable.length === 0) {
    findings.push(f(
      "LLM-RUN-NONE", "high", "reliability",
      "Nothing fits at the speed you asked for",
      label,
      `${memGib.toFixed(1)} GiB at ${context.toLocaleString("en-US")} tokens leaves no model running at ${minTps} tokens a second or better${tooSlow.length ? `, though ${tooSlow.length} would fit more slowly` : ""}.`,
      "Shorten the context, quantise the KV cache, or accept a lower speed. The context is usually the cheapest of the three, because the cache is linear in it and the weights are not.",
    ));
  } else {
    findings.push(f(
      "LLM-RUN-BEST", "info", "reliability",
      `${top!.model.label} at ${top!.quant.id} is the largest that runs`,
      label,
      `${(top!.fit.total / GIB).toFixed(1)} GiB of the ${memGib.toFixed(1)} GiB available, at about ${top!.tps.toFixed(0)} tokens a second. ${usable.length} of ${LLM_MODELS.length} models fit at your speed floor.`,
      "The speed is bandwidth divided by the bytes read per token, at 80% of peak. It is an estimate of the bound rather than a benchmark, so measure before buying anything on it.",
    ));
  }

  // A mixture of experts is the answer people miss, so say it when one is in
  // reach: it is resident in full and reads a fraction of itself per token.
  const moe = usable.find((c) => c.model.experts);
  if (moe?.model.paramsActive && moe.model.paramsTotal) {
    findings.push(f(
      "LLM-RUN-MOE", "info", "cost",
      `${moe.model.label} runs faster than its size suggests`,
      moe.model.label,
      `It holds ${(moe.model.paramsTotal / 1e9).toFixed(0)}B parameters and reads about ${(moe.model.paramsActive / 1e9).toFixed(1)}B of them per token, so memory follows the total and speed follows the active count.`,
      "If a dense model of the same size is too slow, a mixture of experts is usually the trade worth making.",
    ));
  }

  if (device && !device.verified) {
    findings.push(f(
      "LLM-RUN-UNVERIFIED", "low", "validity",
      "This device bandwidth was read from prose rather than a specification",
      device.label,
      device.note ?? "",
      "Check it against the vendor own figure before relying on the speed. The memory size decides whether a model fits at all, and that number is firmer.",
    ));
  }

  const wontSplit = usable.filter((c) => !tensorParallelFits(c.model, count));
  if (count > 1 && wontSplit.length) {
    findings.push(f(
      "LLM-RUN-TP-SPLIT", "medium", "reliability",
      `${wontSplit.length} of them will not split across ${count} devices`,
      wontSplit.slice(0, 4).map((c) => c.model.label).join(", "),
      `Tensor parallelism needs the KV head count to divide by the number of devices, and these do not divide by ${count}. vLLM refuses to start rather than falling back.`,
      "Use a layer split instead, or a device count that divides the KV heads. More devices than KV heads replicates the cache rather than sharing it, so it costs memory.",
    ));
  }

  return {
    verdict: {
      ok: true,
      title: usable.length ? `${usable.length} models run on this` : "Nothing runs at that speed",
      detail: `Out of ${LLM_MODELS.length} architectures, at ${context.toLocaleString("en-US")} tokens of context with a ${kv.label} cache.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "What fits",
    formattedApply: false,
  };
}
