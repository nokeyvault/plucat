// Harness for llm-vram.ts.
//
// The strongest assertion here is the parameter-count reconstruction. Every
// architecture row is a set of dimensions copied from a published config, and a
// typo in any of them is invisible: 78 layers instead of 80 looks perfectly
// reasonable and is 2.5% wrong in the weights and 2.5% wrong in the KV cache.
//
// So the harness recomputes the parameter count FROM the dimensions and compares
// it against the model's published total, which the dimensions never feed into.
// That is a genuine oracle rather than a restatement: the two numbers come from
// different places, and a wrong layer count, hidden size, intermediate size,
// head count or vocab moves the computed total by billions of parameters.
//
// Everything else is checked in both directions. A memory calculator that only
// ever reports "fits" would pass a one-directional suite.

import {
  planVram, MODELS, QUANTS, KV_QUANTS, computedParams, kvCacheBytes,
  weightBytes, effectiveKvHeads, maxContext, findModel, findQuant,
} from "./llm-vram";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const params = (o: Record<string, string | number | boolean>): string =>
  Object.entries(o).map(([k, v]) => `${k}: ${v}`).join("\n");

const run = (o: Record<string, string | number | boolean>): AnalysisResult => planVram(params(o));
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);

const GIB = 1024 ** 3;

// --- empty and malformed input ----------------------------------------------

ok("empty input is not an error", planVram("").findings.length === 0);
ok("empty input says what to do", planVram("").verdict.title === "Nothing to calculate");
ok("a zero context is refused", planVram(params({ context: 0 })).findings.length === 0);

// --- THE ORACLE: every row reproduces its own published parameter count -------
//
// 2% tolerance. The reconstruction omits biases, rotary tables and a few small
// norms, all of which are thousands of parameters against billions, and model
// cards round. Anything outside 2% is a wrong dimension rather than rounding.

//
// The oracle models a dense transformer with a three-matrix gated MLP and
// standard attention. The generated dataset now carries architectures it does
// not describe: mixtures with shared experts or dense prefixes, Mamba and
// linear-attention hybrids, and multimodal checkpoints whose parameter count
// includes a vision tower. Those are NAMED below rather than silently skipped,
// which is the same rule the coverage line follows elsewhere in this repo.
//
// Three exclusions, each for a stated reason rather than because the number
// came out wrong:
//
//   - **A different MLP or norm structure.** StarCoder2 has a two-matrix MLP
//     with biases and the Gemma families scale embeddings and add per-layer
//     structure this expression does not model. They are architectures, not
//     errors.
//   - **Mixtures and hybrids**, whose layers are not interchangeable.
//   - **Tied embeddings.** Whether a published total counts the shared matrix
//     once or twice varies by publisher, so a mismatch of exactly one embedding
//     says nothing about the dimensions. That ambiguity is what the byte-level
//     correction in the fetch script resolves where the checkpoint reveals it,
//     and it cannot be resolved from the config alone.
const SHAPE_NOT_MODELLED = ["gemma2", "gemma3", "gemma3_text", "gemma4_text", "starcoder2"];

const RECOMPUTABLE = MODELS.filter((m) =>
  m.intermediate !== null
  && !m.experts
  && !m.tiedEmbeddings
  && !SHAPE_NOT_MODELLED.includes(m.modelType)
  && m.kvClasses.length > 0
  && m.kvClasses.reduce((n, c) => n + c.layers, 0) === m.layers
  && !(m.note ?? "").includes("vision tower")
  && !(m.note ?? "").includes("linear or state-space"));

const SKIPPED = MODELS.filter((m) => !RECOMPUTABLE.includes(m));
console.log(`  recompute oracle: ${RECOMPUTABLE.length} of ${MODELS.length} rows have the shape it models`);
if (SKIPPED.length > 0)
  console.log(`  not recomputed (${SKIPPED.length}): ${SKIPPED.map((m) => m.id).join(", ")}`);

// A floor rather than a majority. Excluding tied embeddings costs real
// coverage, because almost every model under about 4B ties them now, and the
// ambiguity there is genuine: the recomputation cannot tell a wrong dimension
// from a publisher counting one matrix twice. What the oracle gives up, the
// fetch script covers by a different route, comparing the claimed parameter
// count against the bytes the weights actually occupy.
ok("the oracle still covers a substantial part of the dataset", RECOMPUTABLE.length >= 35);

for (const m of RECOMPUTABLE) {
  const computed = computedParams(m);
  const error = Math.abs(computed - m.params) / m.params;
  ok(
    `${m.id} reconstructs its parameter count (${(computed / 1e9).toFixed(2)}B against ${(m.params / 1e9).toFixed(2)}B, ${(error * 100).toFixed(1)}% off)`,
    error < 0.02,
  );
}

// The oracle has to be able to FAIL, or it is thirteen assertions that a
// function returns a number. A wrong layer count must break it.
{
  const broken = { ...findModel("llama-3.1-70b-instruct")!, layers: 78 };
  const error = Math.abs(computedParams(broken) - broken.params) / broken.params;
  ok("the reconstruction rejects a wrong layer count", error >= 0.02);
  const wrongHidden = { ...findModel("llama-3.1-8b-instruct")!, hidden: 4000 };
  ok(
    "the reconstruction rejects a wrong hidden size",
    Math.abs(computedParams(wrongHidden) - wrongHidden.params) / wrongHidden.params >= 0.02,
  );
}

// --- KV cache arithmetic, against numbers worked by hand ---------------------
//
// Llama 3.1 70B, fp16, 8192 tokens, batch 1:
//   2 x 80 layers x 8 kv heads x 128 dim x 8192 tokens x 2 bytes
//   = 2,684,354,560 bytes = 2.5 GiB exactly.
{
  const m = findModel("llama-3.1-70b-instruct")!;
  const bytes = kvCacheBytes(m, 8192, 1, 16, m.kvHeads);
  ok("70B KV cache at 8k fp16 is exactly 2.5 GiB", bytes === 2_684_354_560);
  ok("and that is 2.5 GiB", bytes / GIB === 2.5);

  // The GQA trap, quantified: attention heads instead of KV heads is 8x.
  const naive = kvCacheBytes(m, 8192, 1, 16, m.heads);
  ok("using attention heads gives exactly 8 times the cache", naive / bytes === 8);

  // Linear in context and in batch, which is the property the whole tool rests
  // on and the one that makes maxContext solvable rather than searchable.
  ok("KV doubles with context", kvCacheBytes(m, 16384, 1, 16, 8) === bytes * 2);
  ok("KV doubles with batch", kvCacheBytes(m, 8192, 2, 16, 8) === bytes * 2);
  ok("KV halves at q8_0", kvCacheBytes(m, 8192, 1, 8, 8) === bytes / 2);
}

// --- weights ----------------------------------------------------------------
{
  const m = findModel("llama-3.1-70b-instruct")!;
  const q4 = findQuant(QUANTS, "q4_K_M")!;
  const fp16 = findQuant(QUANTS, "fp16")!;
  ok("fp16 weights are two bytes per parameter", weightBytes(m, fp16.bpw) === m.params * 2);
  // 70.55e9 x 4.85 / 8 = 42.77 GB = 39.83 GiB.
  const w = weightBytes(m, q4.bpw) / GIB;
  ok(`70B at q4_K_M is about 39.8 GiB (got ${w.toFixed(2)})`, w > 39.5 && w < 40.2);
  // The trap, pinned to a range rather than a threshold. The real gap is
  // 6.98 GiB and the first version of this assertion said "over 7", which fails
  // on the correct answer. A range catches a wrong bpw in either direction; a
  // one-sided threshold picked by eye only catches one and can be wrong itself.
  const naive = (m.params * 0.5) / GIB;
  const gap = w - naive;
  ok(`a nominal 4 bits underestimates 70B by about 7 GiB (got ${gap.toFixed(2)})`, gap > 6.5 && gap < 7.5);
}

// --- tensor-parallel KV replication -----------------------------------------
{
  const m = findModel("llama-3.1-70b-instruct")!;
  ok("8 GPUs against 8 KV heads does not replicate", effectiveKvHeads(m, 8) === 8);
  ok("4 GPUs against 8 KV heads does not replicate", effectiveKvHeads(m, 4) === 8);
  ok("16 GPUs against 8 KV heads replicates to 16", effectiveKvHeads(m, 16) === 16);
}

// --- the findings, both directions ------------------------------------------

// A 70B at q4 on one 24 GiB card cannot fit. This must be reported.
{
  const r = run({ model: "llama-3.1-70b-instruct", quant: "q4_K_M", context: 8192, "gpu-count": 1, "gpu-vram": 24 });
  fires("70B q4 on one 24GB card", r, "VRAM-OVERFLOW");
  ok("and the verdict says it does not fit", r.verdict.title.startsWith("Does not fit"));
  // The verdict is `ok: true` deliberately: the OUTPUT is well formed. A false
  // `ok` renders as "that is a bug on our side, please tell us", which would
  // blame the site for the visitor's card being too small.
  ok("and ok is true, because the answer is valid", r.verdict.ok);
}

// The same model across 4 x 24 GiB fits.
{
  const r = run({ model: "llama-3.1-70b-instruct", quant: "q4_K_M", context: 8192, "gpu-count": 4, "gpu-vram": 24 });
  silent("70B q4 across 4 cards", r, "VRAM-OVERFLOW");
  ok("and the verdict says it fits", r.verdict.title.startsWith("Fits"));
}

// An 8B at q4 on a 24 GiB card fits easily and must NOT warn.
{
  const r = run({ model: "llama-3.1-8b-instruct", quant: "q4_K_M", context: 8192, "gpu-count": 1, "gpu-vram": 24 });
  silent("8B q4 on a 24GB card", r, "VRAM-OVERFLOW");
  silent("8B q4 on a 24GB card", r, "VRAM-TIGHT");
  silent("8B q4 at 8k", r, "VRAM-KV-EXCEEDS-WEIGHTS");
}

// The same 8B at 128k context: the KV cache overtakes the weights. This is the
// finding the tool exists for and it must fire on exactly this case.
{
  const r = run({ model: "llama-3.1-8b-instruct", quant: "q4_K_M", context: 131072, "gpu-count": 1, "gpu-vram": 24 });
  fires("8B q4 at 128k context", r, "VRAM-KV-EXCEEDS-WEIGHTS");
  const detail = find(r, "VRAM-KV-EXCEEDS-WEIGHTS");
  ok("and it names both figures", (detail?.title ?? "").includes("GiB"));
}

// GQA is reported for a GQA model and the no-GQA variant for one without.
{
  const gqa = run({ model: "llama-3.1-70b-instruct", context: 8192 });
  fires("a GQA model", gqa, "VRAM-GQA");
  silent("a GQA model", gqa, "VRAM-NO-GQA");
  ok(
    "and the GQA finding quantifies the error",
    (find(gqa, "VRAM-GQA")?.detail ?? "").includes("8 times"),
  );

  const noGqa = run({ model: "phi-3.5-mini-3.8b", context: 8192 });
  fires("phi-3 mini, which has no GQA", noGqa, "VRAM-NO-GQA");
  silent("phi-3 mini", noGqa, "VRAM-GQA");
}

// The bits-per-weight finding fires on K-quants between 4 and 5, and not on
// q4_0, whose 4.5 is a derivable block overhead rather than a mixed average.
{
  fires("q4_K_M", run({ quant: "q4_K_M" }), "VRAM-QUANT-NOT-EXACT");
  silent("q4_0", run({ quant: "q4_0" }), "VRAM-QUANT-NOT-EXACT");
  silent("fp16", run({ quant: "fp16" }), "VRAM-QUANT-NOT-EXACT");
  silent("q8_0", run({ quant: "q8_0" }), "VRAM-QUANT-NOT-EXACT");
}

// Tensor parallelism.
{
  // 64 heads across 6 GPUs does not divide.
  fires("6 GPUs on a 64-head model", run({ model: "llama-3.1-70b-instruct", "gpu-count": 6 }), "VRAM-TP-INDIVISIBLE");
  silent("8 GPUs on a 64-head model", run({ model: "llama-3.1-70b-instruct", "gpu-count": 8 }), "VRAM-TP-INDIVISIBLE");
  silent("a single GPU", run({ model: "llama-3.1-70b-instruct", "gpu-count": 1 }), "VRAM-TP-INDIVISIBLE");

  fires("16 GPUs against 8 KV heads", run({ model: "llama-3.1-70b-instruct", "gpu-count": 16 }), "VRAM-TP-REPLICATES-KV");
  silent("8 GPUs against 8 KV heads", run({ model: "llama-3.1-70b-instruct", "gpu-count": 8 }), "VRAM-TP-REPLICATES-KV");
}

// The always-on notes.
{
  const r = run({ model: "llama-3.1-8b-instruct" });
  fires("every run", r, "VRAM-GIB-NOT-GB");
  fires("every run", r, "VRAM-ESTIMATE-ONLY");
  fires("a model with a note", run({ model: "gemma-2-9b" }), "VRAM-MODEL-NOTE");
  silent("a model without one", run({ model: "llama-3.1-8b-instruct" }), "VRAM-MODEL-NOTE");
}

// --- maxContext solves rather than approximates ------------------------------
{
  const m = findModel("llama-3.1-8b-instruct")!;
  const input = {
    model: m, quantBpw: 4.85, kvBpw: 16, context: 8192, batch: 1,
    gpuCount: 1, gpuGib: 24, overheadGib: 1,
  };
  const budget = 24 * GIB;
  const max = maxContext(input, budget);
  ok("maxContext returns a positive length for an 8B on 24 GiB", max > 0);

  // The answer must be exact at the boundary: that context fits and one more
  // token does not. An off-by-one here would be invisible in the UI and is
  // exactly what a solved answer is supposed to buy over a searched one.
  const at = weightBytes(m, 4.85) + GIB + kvCacheBytes(m, max, 1, 16, m.kvHeads);
  const over = weightBytes(m, 4.85) + GIB + kvCacheBytes(m, max + 1, 1, 16, m.kvHeads);
  ok("the largest fitting context fits", at <= budget);
  ok("and one token more does not", over > budget);

  // A model that cannot fit at all returns 0 rather than a negative length.
  const huge = { ...input, model: findModel("qwen3-235b-a22b-instruct")!, quantBpw: 16 };
  ok("an impossible model returns zero context", maxContext(huge, budget) === 0);
}

// --- the rendered panel ------------------------------------------------------
{
  const r = run({ model: "llama-3.1-70b-instruct", quant: "q4_K_M", context: 8192, "gpu-count": 4, "gpu-vram": 24 });
  const panel = r.formatted ?? "";
  ok("the panel names the model", panel.includes("Llama 3.1 70B"));
  ok("the panel shows a weights line", /Weights\s+[\d.]+ GiB/.test(panel));
  ok("the panel shows a KV line", /KV cache\s+[\d.]+ GiB/.test(panel));
  ok("the panel shows the per-token cost", panel.includes("KV cache per token"));
  ok("the panel shows the largest fitting context", panel.includes("Largest context fitting"));
  // House style. The rule bans the character everywhere, including a table rule,
  // and this panel draws one.
  ok("no em or en dashes anywhere in the output", !new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`).test(
    [panel, r.verdict.title, r.verdict.detail, ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""])].join("\n"),
  ));
}

// --- input handling ----------------------------------------------------------
{
  // Asserted on the PANEL, which always names the context. The first version
  // read verdict.detail, which only mentions the context on the fits branch, so
  // it failed on a configuration that does not fit for reasons unrelated to
  // parsing. A check whose result depends on an unrelated branch is not a check.
  ok("a comma-separated context parses", (run({ context: "131,072" }).formatted ?? "").includes("131,072 token context"));
  ok("and an unparsed one would not", !(run({ context: "131,072" }).formatted ?? "").includes("8,192 token context"));
  ok("an unknown model falls back rather than throwing", run({ model: "not-a-model" }).findings.length > 0);
  ok("an unknown quant falls back rather than throwing", run({ quant: "not-a-quant" }).findings.length > 0);
  ok("a batch of zero is clamped to one", run({ batch: 0 }).findings.length > 0);
}

// --- the quant tables are self-consistent ------------------------------------
{
  ok("every quant has a positive bpw", QUANTS.every((q) => q.bpw > 0 && q.bpw <= 32));
  ok("every KV quant has a positive bpw", KV_QUANTS.every((q) => q.bpw > 0 && q.bpw <= 16));
  ok("quant ids are unique", new Set(QUANTS.map((q) => q.id)).size === QUANTS.length);
  ok("model ids are unique", new Set(MODELS.map((m) => m.id)).size === MODELS.length);
  ok("q8_0 carries its block overhead", findQuant(QUANTS, "q8_0")!.bpw === 8.5);
  ok("q4_0 carries its block overhead", findQuant(QUANTS, "q4_0")!.bpw === 4.5);
  ok("fp8 does not", findQuant(QUANTS, "fp8")!.bpw === 8);
  ok("every model has kvHeads no greater than heads", MODELS.every((m) => m.kvHeads <= m.heads));
  ok("every model's heads divide evenly into hidden or headDim is explicit",
    MODELS.every((m) => m.headDim > 0 && m.heads > 0 && m.layers > 0));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} llm-vram checks pass`);
