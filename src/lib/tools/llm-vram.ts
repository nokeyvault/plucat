// VRAM for local LLM inference.
//
// "How much VRAM for a 70B at q4" is arithmetic, and it is arithmetic that
// almost every answer on the internet gets wrong in one of four specific ways.
// Those four are the reason this page exists rather than a rule of thumb:
//
//   1. **Grouped-query attention.** The KV cache is sized by the number of KV
//      heads, not the number of attention heads. Llama 3.1 70B has 64 attention
//      heads and 8 KV heads, so an estimate built on 64 is EIGHT TIMES too
//      large. This is the single biggest error in circulation.
//   2. **"4-bit" is not four bits.** GGUF K-quants are mixed precision, so
//      q4_K_M averages about 4.85 bits per weight rather than 4. Multiplying
//      parameters by 0.5 bytes underestimates the weights by roughly a fifth,
//      which is the difference between fitting on a card and not.
//   3. **KV cache scales with context AND batch, weights do not.** At 128k
//      context a Llama 3.1 8B KV cache is several times the size of its
//      quantised weights. Anyone sizing from the weights alone is sizing for
//      the wrong thing.
//   4. **GB is not GiB.** A "24 GB" card holds 24 GiB, which is 25.77 GB. Model
//      files are quoted in GB by some tools and GiB by others, and the 7.4%
//      gap decides borderline cases.
//
// Nothing here is a benchmark. It is a memory budget computed from the model's
// architecture, and the page says which parts it cannot see.
//
// **No price table, per the decision in NEXT-SESSION.md.** Card prices rot;
// architecture does not. Llama 3.1 70B will have 80 layers and 8 KV heads
// forever, so the table below is safe in a way a rate card never is.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const empty = (what: string): AnalysisResult => ({
  verdict: { ok: false, title: "Nothing to calculate", detail: what },
  findings: [],
});

// --- units -------------------------------------------------------------------
//
// Everything internal is BYTES. Presentation converts once, at the edge, and
// always says which unit it used. Mixing GB and GiB halfway through is how the
// 7.4% error gets in, and 7.4% is larger than the margin most of these
// decisions come down to.

const GIB = 1024 ** 3;
const GB = 1000 ** 3;

const gib = (bytes: number): string => `${(bytes / GIB).toFixed(2)} GiB`;
const gibNum = (bytes: number): number => bytes / GIB;

// --- the architecture table --------------------------------------------------
//
// SOURCED, not written. Until 2026-08-18 this file carried eleven architectures
// typed out by hand, and `scripts/fetch-llm-models.mjs` now generates 103 from
// each model's own config.json. Keeping both was the real hazard: two engines
// that are each correct and disagree about which models exist, so the same
// question gets a different answer on two pages of one site.
//
// The shape below is preserved because `llm-serving.ts` reads it, so that page
// gained ninety more models and the sliding-window arithmetic without being
// touched. What changed underneath is the cache: `kvCacheBytes` no longer
// multiplies layers by heads, it delegates to the per-layer-class model in
// `llm-hardware.ts`, because a 2026 model can mix full attention, sliding
// windows and linear layers in one stack and one formula is wrong for all
// three.

import { LLM_MODELS, MODELS_FETCHED } from "../../data/llm-models";
import {
  kvCacheBytes as classedKvCacheBytes,
  type LlmModel,
  type KvClass,
} from "./llm-hardware";

export interface ModelArch {
  id: string;
  label: string;
  /** Total parameters, all of which have to be resident. */
  params: number;
  /** Parameters read per token. Equal to `params` on a dense model. */
  paramsActive: number;
  layers: number;
  hidden: number;
  /** Fewer than `heads` means grouped-query attention, and a smaller KV cache. */
  heads: number;
  kvHeads: number;
  headDim: number;
  intermediate: number | null;
  vocab: number;
  /** The config's own `model_type`, used to say which shapes an oracle models. */
  modelType: string;
  /** The Hugging Face repository the architecture was read from. */
  repo: string;
  tiedEmbeddings: boolean;
  /**
   * Mixture-of-experts models: parameters are large and only some are active,
   * but ALL of them sit in VRAM. That distinction is the whole point of listing
   * it, because "active parameters" is what gets advertised.
   */
  experts?: number;
  /** What each layer caches per token, which is no longer one number. */
  kvClasses: KvClass[];
  maxContext: number | null;
  note?: string;
}

/** The date every row was fetched from its own config. */
export const ARCH_CHECKED = MODELS_FETCHED;

const adapt = (m: LlmModel): ModelArch => ({
  id: m.id,
  label: m.label,
  params: m.paramsTotal ?? 0,
  paramsActive: m.paramsActive ?? m.paramsTotal ?? 0,
  layers: m.layers,
  hidden: m.hidden,
  heads: m.heads,
  kvHeads: m.kvHeads,
  headDim: m.headDim,
  intermediate: m.intermediate,
  vocab: m.vocab,
  modelType: m.modelType,
  repo: m.repo,
  tiedEmbeddings: m.tiedEmbeddings,
  experts: m.experts ?? undefined,
  kvClasses: m.kvClasses,
  maxContext: m.maxContext,
  note: (m.notes ?? [])[0],
});

/**
 * Every model whose cache this page can size.
 *
 * The latent-attention family is excluded rather than estimated: the standard
 * expression reads DeepSeek V3 several times too high, and a number that wrong
 * is worse than no entry.
 */
export const MODELS: ModelArch[] = LLM_MODELS
  .filter((m) => !m.unsupported && m.paramsTotal)
  .map(adapt);

export const findModel = (id: string): ModelArch | undefined =>
  MODELS.find((m) => m.id === id);

/**
 * Parameter count recomputed from the dimensions.
 *
 * Kept because it is a real oracle: the dimensions never feed into the
 * published total, so a row that reproduces its own advertised size is almost
 * certainly right. It models ONE architecture, a dense transformer with a
 * three-matrix gated MLP, so the harness applies it only to rows of that shape
 * and names the ones it skips rather than dropping them silently.
 */
export const computedParams = (m: ModelArch): number => {
  const qDim = m.heads * m.headDim;
  const kvDim = m.kvHeads * m.headDim;
  const intermediate = m.intermediate ?? 0;

  const attention = m.hidden * qDim + 2 * (m.hidden * kvDim) + qDim * m.hidden;
  // Gated MLP: gate, up and down. An MoE model has one of these per expert.
  const mlpOne = 3 * m.hidden * intermediate;
  const mlp = mlpOne * (m.experts ?? 1) + (m.experts ? m.hidden * m.experts : 0);
  const norms = 2 * m.hidden;

  const perLayer = attention + mlp + norms;
  const embedding = m.vocab * m.hidden;
  const output = m.tiedEmbeddings ? 0 : m.vocab * m.hidden;

  return perLayer * m.layers + embedding + output + m.hidden;
};

// --- quantisation ------------------------------------------------------------

export interface Quant {
  id: string;
  label: string;
  /** Bits per weight, AVERAGED. K-quants are mixed precision. */
  bpw: number;
  note?: string;
}

/**
 * Bits per weight.
 *
 * The block overheads are why none of these is a round number. q8_0 stores 32
 * weights at 8 bits plus one 16-bit scale, which is 8.5 bits per weight, not 8.
 * q4_0 is the same shape at 4 bits, so 4.5. The K-quants are mixed precision by
 * design, keeping attention and embedding tensors at higher accuracy, and their
 * figures are published averages rather than derivable from a block layout.
 *
 * **This is trap 2 in the header.** Sizing q4_K_M as "4 bits" underestimates a
 * 70B model's weights by about 7.5 GiB.
 */
export const QUANTS: Quant[] = [
  { id: "fp16", label: "fp16 / bf16", bpw: 16, note: "The unquantised baseline for inference." },
  { id: "fp8", label: "fp8", bpw: 8, note: "Hardware fp8 on Hopper and Ada. No block overhead, unlike q8_0." },
  { id: "q8_0", label: "q8_0 (GGUF)", bpw: 8.5, note: "32 weights at 8 bits plus a 16-bit scale, so 8.5 and not 8." },
  { id: "q6_K", label: "q6_K (GGUF)", bpw: 6.5625 },
  { id: "q5_K_M", label: "q5_K_M (GGUF)", bpw: 5.6875 },
  { id: "q4_K_M", label: "q4_K_M (GGUF)", bpw: 4.85, note: "The usual default. Mixed precision, so 4.85 bits on average rather than 4." },
  { id: "q4_0", label: "q4_0 (GGUF)", bpw: 4.5 },
  { id: "gptq-4bit", label: "GPTQ / AWQ 4-bit", bpw: 4.16, note: "4 bits plus an fp16 scale and a 4-bit zero point per group of 128." },
  { id: "q3_K_M", label: "q3_K_M (GGUF)", bpw: 3.91, note: "Quality falls off noticeably below q4 on most models." },
  { id: "q2_K", label: "q2_K (GGUF)", bpw: 3.35, note: "Usually a last resort. Often worse than a smaller model at q4." },
];

/** KV cache element sizes. The same block overhead applies to the GGUF ones. */
export const KV_QUANTS: Quant[] = [
  { id: "fp16", label: "fp16", bpw: 16 },
  { id: "q8_0", label: "q8_0", bpw: 8.5, note: "Halves the cache for a small quality cost. Widely used." },
  { id: "q4_0", label: "q4_0", bpw: 4.5, note: "Quarters the cache. Measurable quality cost on long contexts." },
];

export const findQuant = (list: Quant[], id: string): Quant | undefined =>
  list.find((q) => q.id === id);

// --- the arithmetic ----------------------------------------------------------

export interface VramBreakdown {
  weights: number;
  kvCache: number;
  overhead: number;
  total: number;
  /** Bytes of KV cache for a single token of a single sequence. */
  kvPerToken: number;
  /** KV heads actually materialised, after tensor-parallel replication. */
  effectiveKvHeads: number;
}

/**
 * KV cache bytes.
 *
 * `2` is K and V. The rest is per layer, per KV head, per head dimension, per
 * token, per sequence.
 *
 * **kvHeads, not heads.** On Llama 3.1 70B that is 8 rather than 64, an eight
 * fold difference, and it is the error this tool exists to stop people making.
 */
/**
 * KV cache bytes.
 *
 * Delegates to the per-layer-class model rather than multiplying layers by
 * heads, because that expression is only right for a stack where every layer
 * is full attention. Gemma 2 caps half its layers at a 4096 window, Qwen3-Next
 * caches on one layer in four, and Gemma 4 gives its global layers a different
 * head count: one formula over all of them is wrong by a different factor for
 * each.
 *
 * The signature is unchanged, so `llm-serving.ts` reads the corrected figure
 * without knowing anything happened. `kvHeads` is still the count AFTER
 * tensor-parallel replication, and it is applied as a ratio against the model's
 * own count.
 */
export const kvCacheBytes = (
  m: ModelArch, context: number, batch: number, bitsPerElement: number, kvHeads: number,
): number => {
  const replication = m.kvHeads > 0 ? kvHeads / m.kvHeads : 1;
  const model = { ...m, paramsTotal: m.params } as unknown as LlmModel;
  return classedKvCacheBytes(model, context, batch, bitsPerElement / 8, 1) * replication;
};

export const weightBytes = (m: ModelArch, bpw: number): number => m.params * (bpw / 8);

/**
 * Tensor parallelism replicates KV heads when there are fewer of them than
 * GPUs, because a head cannot be split across two devices. Eight KV heads
 * across 16 GPUs means each head lives on two of them, and the total KV cache
 * doubles. Splitting a model further can therefore cost more memory rather than
 * less, which is the opposite of what people expect from adding a GPU.
 */
export const effectiveKvHeads = (m: ModelArch, tensorParallel: number): number =>
  tensorParallel > m.kvHeads ? tensorParallel : m.kvHeads;

export interface VramInput {
  model: ModelArch;
  quantBpw: number;
  kvBpw: number;
  context: number;
  batch: number;
  gpuCount: number;
  /** Per-GPU VRAM, in GiB, as the vendor prints it on the box. */
  gpuGib: number;
  overheadGib: number;
}

export const computeVram = (input: VramInput): VramBreakdown => {
  const kvHeads = effectiveKvHeads(input.model, input.gpuCount);
  const weights = weightBytes(input.model, input.quantBpw);
  const kvCache = kvCacheBytes(input.model, input.context, input.batch, input.kvBpw, kvHeads);
  const kvPerToken = kvCacheBytes(input.model, 1, 1, input.kvBpw, kvHeads);
  const overhead = input.overheadGib * GIB * input.gpuCount;
  return {
    weights, kvCache, overhead,
    total: weights + kvCache + overhead,
    kvPerToken,
    effectiveKvHeads: kvHeads,
  };
};

/**
 * The largest context that fits, given everything else.
 *
 * Solved rather than searched: only the KV term varies with context, so the
 * remaining budget divided by the per-token cost is the answer exactly.
 * Returns 0 when the weights alone do not fit.
 */
export const maxContext = (input: VramInput, budgetBytes: number): number => {
  const kvHeads = effectiveKvHeads(input.model, input.gpuCount);
  const fixed = weightBytes(input.model, input.quantBpw) + input.overheadGib * GIB * input.gpuCount;
  const remaining = budgetBytes - fixed;
  if (remaining <= 0) return 0;
  const perToken = kvCacheBytes(input.model, 1, input.batch, input.kvBpw, kvHeads);
  return Math.floor(remaining / perToken);
};

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = (p.get(key) ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw.replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};

const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

// --- the tool ----------------------------------------------------------------

export function planVram(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Pick a model, a quantisation and a context length.");

  const p = parseParams(input);
  const model = findModel(str(p, "model", "llama-3.1-70b-instruct")) ?? MODELS[2];
  const quant = findQuant(QUANTS, str(p, "quant", "q4_K_M")) ?? QUANTS[5];
  const kvQuant = findQuant(KV_QUANTS, str(p, "kv-quant", "fp16")) ?? KV_QUANTS[0];

  const context = Math.max(0, num(p, "context", 8192));
  const batch = Math.max(1, num(p, "batch", 1));
  const gpuCount = Math.max(1, num(p, "gpu-count", 1));
  const gpuGib = Math.max(0, num(p, "gpu-vram", 24));
  const overheadGib = Math.max(0, num(p, "overhead", 1));

  if (context === 0) return empty("Context length is zero. Set the context you intend to serve.");

  const vramInput: VramInput = {
    model, quantBpw: quant.bpw, kvBpw: kvQuant.bpw,
    context, batch, gpuCount, gpuGib, overheadGib,
  };
  const b = computeVram(vramInput);
  const available = gpuGib * GIB * gpuCount;
  const headroom = available - b.total;
  const findings: Finding[] = [];

  // 1. The verdict finding. Fits or does not, with the number either way.
  if (headroom < 0) {
    findings.push(f(
      "VRAM-OVERFLOW", "critical", "reliability",
      `Short by ${gib(-headroom)}`,
      model.label,
      `${gib(b.total)} needed against ${gib(available)} available. Weights are ${gib(b.weights)}, the KV cache at ${int(context)} tokens is ${gib(b.kvCache)}, and reserved overhead is ${gib(b.overhead)}.`,
      `Options in the order that usually costs least: quantise the KV cache, shorten the context, drop to a smaller weight quantisation, or add a GPU. A context of ${int(maxContext(vramInput, available))} tokens fits everything else unchanged.`,
      `${gib(b.weights)} weights + ${gib(b.kvCache)} KV + ${gib(b.overhead)} overhead = ${gib(b.total)}`,
    ));
  } else if (headroom < available * 0.05) {
    findings.push(f(
      "VRAM-TIGHT", "high", "reliability",
      `Fits with only ${gib(headroom)} spare, ${((headroom / available) * 100).toFixed(1)}% of the card`,
      model.label,
      "This is inside the margin that allocator fragmentation and a long prefill can take on their own. vLLM reserves a fraction of the card up front through gpu_memory_utilization, which defaults to 0.9, so a plan that needs the last 5% will not start under default settings.",
      `Leave a real margin: at this configuration ${int(maxContext(vramInput, available * 0.9))} tokens of context fits inside a 90% budget.`,
    ));
  }

  // 2. The KV cache overtaking the weights. This is the one that surprises
  //    people, because every rule of thumb in circulation is about weights.
  if (b.kvCache > b.weights) {
    findings.push(f(
      "VRAM-KV-EXCEEDS-WEIGHTS", "high", "cost",
      `The KV cache is larger than the weights: ${gib(b.kvCache)} against ${gib(b.weights)}`,
      model.label,
      "Weights are a fixed cost and the KV cache grows linearly with context length and with the number of concurrent sequences. Past a certain context the cache is the model's memory footprint and the quantisation of the weights barely matters.",
      kvQuant.bpw > 8.5
        ? `Quantising the KV cache to q8_0 would take it to ${gib(b.kvCache * (8.5 / kvQuant.bpw))}. Halving the context or the batch halves it exactly.`
        : `The cache is already quantised. Halving the context or the batch halves it exactly, and both are the only levers left.`,
      `${int(context)} tokens x ${int(batch)} sequence${batch === 1 ? "" : "s"} at ${(b.kvPerToken / 1024).toFixed(1)} KiB per token`,
    ));
  }

  // 3. Grouped-query attention, stated as an INFO because it is the number
  //    people get wrong rather than a problem with their configuration.
  if (model.kvHeads < model.heads) {
    const naive = kvCacheBytes(model, context, batch, kvQuant.bpw, model.heads);
    findings.push(f(
      "VRAM-GQA", "info", "cost",
      `Grouped-query attention: ${model.kvHeads} KV heads against ${model.heads} attention heads`,
      model.label,
      `The KV cache is sized by KV heads, not attention heads. Estimates built on the attention head count are ${(model.heads / model.kvHeads).toFixed(0)} times too large here, which is the most common error in published VRAM guidance.`,
      "Nothing to change. This is the figure this page already uses.",
      `${gib(b.kvCache)} using ${model.kvHeads} KV heads, against ${gib(naive)} if the ${model.heads} attention heads were used`,
    ));
  } else {
    findings.push(f(
      "VRAM-NO-GQA", "info", "cost",
      `No grouped-query attention: ${model.heads} KV heads for ${model.heads} attention heads`,
      model.label,
      "Every attention head keeps its own K and V, so this model's cache is several times larger per parameter than a Llama-style model of similar size. It is the reason a small model can still be context-limited.",
      "Quantise the KV cache, or pick a model with GQA if long context matters more than this model's quality.",
      `${(b.kvPerToken / 1024).toFixed(1)} KiB per token`,
    ));
  }

  // 4. The bits-per-weight trap.
  if (quant.bpw > 4 && quant.bpw < 5 && quant.id !== "q4_0") {
    const naive = model.params * 0.5;
    findings.push(f(
      "VRAM-QUANT-NOT-EXACT", "medium", "validity",
      `${quant.label} is ${quant.bpw} bits per weight, not 4`,
      quant.label,
      "K-quants are mixed precision: attention and embedding tensors are kept at higher accuracy than the name suggests, so the average is above the nominal bit width. Sizing from the nominal figure is the most common way a model that was expected to fit does not.",
      "Nothing to change here, the figure above already uses the real average. Use it when reading advice elsewhere.",
      `${gib(b.weights)} at ${quant.bpw} bpw, against ${gib(naive)} if 4 bits were assumed, a difference of ${gib(b.weights - naive)}`,
    ));
  }

  // 5. Tensor parallelism, two separate problems.
  if (gpuCount > 1) {
    if (model.heads % gpuCount !== 0) {
      findings.push(f(
        "VRAM-TP-INDIVISIBLE", "high", "validity",
        `${model.heads} attention heads do not divide across ${gpuCount} GPUs`,
        model.label,
        "Tensor parallelism splits attention heads across devices, so the head count has to be divisible by the parallel size. vLLM refuses to start with exactly this arithmetic rather than falling back to something slower.",
        `Use a GPU count that divides ${model.heads}: ${[1, 2, 4, 8, 16].filter((n) => model.heads % n === 0).join(", ")}. Pipeline parallelism splits by layer instead and has no such constraint.`,
      ));
    }
    if (gpuCount > model.kvHeads) {
      findings.push(f(
        "VRAM-TP-REPLICATES-KV", "medium", "cost",
        `${gpuCount} GPUs against ${model.kvHeads} KV heads, so the KV cache is replicated`,
        model.label,
        "A KV head cannot be split across two devices, so when there are more devices than heads the heads are duplicated. The total KV cache grows with the GPU count instead of being divided by it, which is the reverse of what adding a GPU is expected to do.",
        `Keep the tensor-parallel size at or below ${model.kvHeads}, and use pipeline parallelism above that if more devices are needed.`,
        `${b.effectiveKvHeads} KV heads materialised rather than ${model.kvHeads}, so ${gib(b.kvCache)} rather than ${gib(kvCacheBytes(model, context, batch, kvQuant.bpw, model.kvHeads))}`,
      ));
    }
  }

  // 6. GB against GiB, which decides borderline cases.
  findings.push(f(
    "VRAM-GIB-NOT-GB", "info", "validity",
    `A "${int(gpuGib)} GB" card holds ${int(gpuGib)} GiB, which is ${(gpuGib * GIB / GB).toFixed(2)} GB`,
    "units",
    "Card capacity is printed in GB and allocated in GiB, and model files are quoted in whichever unit the tool that wrote them preferred. The gap is 7.4% and it is larger than the margin most of these decisions come down to.",
    "Every figure on this page is GiB, the unit the allocator actually works in.",
  ));

  // 7. What this cannot see. Stated as a finding rather than a footnote,
  //    because a total with no stated error bar reads as a measurement.
  findings.push(f(
    "VRAM-ESTIMATE-ONLY", "info", "validity",
    "This is a budget, not a measurement",
    "method",
    `Weights and KV cache are exact arithmetic from the published architecture, checked on ${ARCH_CHECKED}. The ${gib(b.overhead)} of overhead is an allowance you set: real usage depends on the CUDA context, the allocator, activation buffers during prefill, and whether the framework preallocates.`,
    "Treat the total as a floor. vLLM's gpu_memory_utilization, llama.cpp's context and batch settings, and a long prefill all take memory this arithmetic does not model.",
  ));

  if (model.note !== undefined) {
    findings.push(f(
      "VRAM-MODEL-NOTE", "info", "cost",
      `About ${model.label}`, model.label, model.note,
      "Nothing to change. Context for the numbers above.",
    ));
  }

  const fits = headroom >= 0;
  const lines = [
    `${model.label} at ${quant.label}, ${int(context)} token context, batch ${int(batch)}`,
    "",
    `${"Weights".padEnd(22)} ${gibNum(b.weights).toFixed(2).padStart(9)} GiB`,
    `${"KV cache".padEnd(22)} ${gibNum(b.kvCache).toFixed(2).padStart(9)} GiB`,
    `${"Overhead (allowance)".padEnd(22)} ${gibNum(b.overhead).toFixed(2).padStart(9)} GiB`,
    `${"-".repeat(22)} ${"-".repeat(13)}`,
    `${"Total".padEnd(22)} ${gibNum(b.total).toFixed(2).padStart(9)} GiB`,
    `${"Available".padEnd(22)} ${gibNum(available).toFixed(2).padStart(9)} GiB  (${int(gpuCount)} x ${int(gpuGib)} GiB)`,
    `${(fits ? "Spare" : "Short by").padEnd(22)} ${gibNum(Math.abs(headroom)).toFixed(2).padStart(9)} GiB`,
    "",
    `KV cache per token     ${(b.kvPerToken / 1024).toFixed(1)} KiB  (${b.effectiveKvHeads} KV heads x ${model.headDim} dim x ${model.layers} layers x 2)`,
    `Largest context fitting ${int(maxContext(vramInput, available))} tokens at this batch size`,
  ];

  return {
    verdict: fits
      ? {
        ok: true,
        title: `Fits: ${gib(b.total)} of ${gib(available)}`,
        detail: `${gib(b.weights)} of weights and ${gib(b.kvCache)} of KV cache at ${int(context)} tokens, with ${gib(headroom)} spare.`,
      }
      : {
        ok: true,
        title: `Does not fit: ${gib(b.total)} needed, ${gib(available)} available`,
        detail: `Short by ${gib(-headroom)}. The largest context that fits unchanged is ${int(maxContext(vramInput, available))} tokens.`,
      },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Memory budget",
  };
}

// --- the form ----------------------------------------------------------------
//
// A form rather than a textarea, because the input is a set of fields and not a
// document. A select of the ten real quantisations is a different tool from a
// text box that accepts "4bit" and silently uses a default.

export const VRAM_SECTIONS: SpecSection[] = [
  {
    legend: "Model",
    hint: `${MODELS.length} architectures, each read from its own config.json on ${ARCH_CHECKED}. Layer counts and head counts do not change once a model ships, which is why they are safe to bundle when a price list is not.`,
    fields: [
      {
        name: "model", label: "Model", type: "select", value: "llama-3.1-70b-instruct",
        options: MODELS.map((m) => ({ value: m.id, label: m.label })),
      },
    ],
  },
  {
    legend: "Quantisation",
    fields: [
      {
        name: "quant", label: "Weights", type: "select", value: "q4_K_M",
        options: QUANTS.map((q) => ({ value: q.id, label: q.label })),
        hint: "K-quants are mixed precision, so q4_K_M averages 4.85 bits per weight rather than 4. Sizing from the nominal number is the usual reason a model does not fit.",
      },
      {
        name: "kv-quant", label: "KV cache", type: "select", value: "fp16",
        options: KV_QUANTS.map((q) => ({ value: q.id, label: q.label })),
        hint: "Separate from the weights. At long context this is the larger of the two.",
      },
    ],
  },
  {
    legend: "Workload",
    fields: [
      {
        name: "context", label: "Context length, tokens", type: "number", min: 1, value: 8192,
        hint: "The KV cache grows linearly with this. Doubling the context doubles the cache exactly.",
      },
      {
        name: "batch", label: "Concurrent sequences", type: "number", min: 1, value: 1,
        hint: "Each concurrent request keeps its own KV cache. This multiplies the cache, not the weights.",
      },
    ],
  },
  {
    legend: "Hardware",
    fields: [
      {
        name: "gpu-vram", label: "VRAM per GPU, GiB", type: "number", min: 1, value: 24,
        hint: 'A card sold as "24 GB" holds 24 GiB. Every figure here is GiB.',
      },
      {
        name: "gpu-count", label: "Number of GPUs", type: "number", min: 1, value: 1,
        hint: "Tensor parallelism needs the attention head count to divide by this, and replicates KV heads when there are more GPUs than KV heads.",
      },
      {
        name: "overhead", label: "Overhead allowance per GPU, GiB", type: "number", min: 0, value: 1,
        hint: "CUDA context, allocator and activation buffers. An allowance you set, because this page cannot measure your runtime.",
      },
    ],
  },
];

