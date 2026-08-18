// Builds the model architecture dataset from each model's own config.json on
// Hugging Face, which is the file the inference runtime reads, and is therefore
// the primary source rather than a transcription of one.
//
// Output, written to src/data/llm-models.ts:
//   one typed row per model, every field derived from a fetched config, with
//   the URL it came from and a `verified` flag on each row.
//
// Nothing here runs in the browser. This is a development step: the site makes
// no request at runtime, per the rule in src/lib/tools/README.md, which names
// build-time gathering as the preferred answer whenever the data is not
// genuinely live. Re-run it to refresh the dataset.
//
// Run:      node scripts/fetch-llm-models.mjs
//           node scripts/fetch-llm-models.mjs --offline    reuse the cache
//           node scripts/fetch-llm-models.mjs --discover   list popular models
//                                                          that are not pinned
//
// --discover PROPOSES, it does not add. Trending repositories are full of
// quantised copies, merges and uncensored forks whose config.json no longer
// matches the model people mean by the name. A row enters this dataset only by
// being pinned in MODELS below, so the list stays a set of decisions rather
// than whatever was popular the day it last ran.

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const CACHE = join(tmpdir(), "cot-llm-models-cache.json");
const OUT = new URL("../src/data/llm-models.ts", import.meta.url);
const offline = process.argv.includes("--offline");

// The pinned set. Gated repositories (meta-llama, google, CohereForAI) answer
// 401 to an unauthenticated config.json request, so where a mirror publishes
// the identical config it is named here instead and cited as the source that
// was actually read.
const MODELS = [
  // family, label, repo
  ["llama", "Llama 3.2 1B Instruct", "unsloth/Llama-3.2-1B-Instruct"],
  ["llama", "Llama 3.2 3B Instruct", "unsloth/Llama-3.2-3B-Instruct"],
  ["llama", "Llama 3.1 8B Instruct", "unsloth/Meta-Llama-3.1-8B-Instruct"],
  ["llama", "Llama 3.1 70B Instruct", "unsloth/Meta-Llama-3.1-70B-Instruct"],
  ["llama", "Llama 3.3 70B Instruct", "unsloth/Llama-3.3-70B-Instruct"],
  ["llama", "Llama 4 Scout 17B 16E", "unsloth/Llama-4-Scout-17B-16E-Instruct"],
  ["llama", "Hermes 3 Llama 3.1 8B", "NousResearch/Hermes-3-Llama-3.1-8B"],

  ["qwen", "Qwen2.5 0.5B Instruct", "Qwen/Qwen2.5-0.5B-Instruct"],
  ["qwen", "Qwen2.5 1.5B Instruct", "Qwen/Qwen2.5-1.5B-Instruct"],
  ["qwen", "Qwen2.5 3B Instruct", "Qwen/Qwen2.5-3B-Instruct"],
  ["qwen", "Qwen2.5 7B Instruct", "Qwen/Qwen2.5-7B-Instruct"],
  ["qwen", "Qwen2.5 14B Instruct", "Qwen/Qwen2.5-14B-Instruct"],
  ["qwen", "Qwen2.5 32B Instruct", "Qwen/Qwen2.5-32B-Instruct"],
  ["qwen", "Qwen2.5 72B Instruct", "Qwen/Qwen2.5-72B-Instruct"],
  ["qwen", "Qwen2.5 Coder 7B", "Qwen/Qwen2.5-Coder-7B-Instruct"],
  ["qwen", "Qwen2.5 Coder 32B", "Qwen/Qwen2.5-Coder-32B-Instruct"],
  ["qwen", "Qwen3 0.6B", "Qwen/Qwen3-0.6B"],
  ["qwen", "Qwen3 1.7B", "Qwen/Qwen3-1.7B"],
  ["qwen", "Qwen3 4B", "Qwen/Qwen3-4B"],
  ["qwen", "Qwen3 8B", "Qwen/Qwen3-8B"],
  ["qwen", "Qwen3 14B", "Qwen/Qwen3-14B"],
  ["qwen", "Qwen3 32B", "Qwen/Qwen3-32B"],
  ["qwen", "Qwen3 30B A3B Instruct", "Qwen/Qwen3-30B-A3B-Instruct-2507"],
  ["qwen", "Qwen3 235B A22B Instruct", "Qwen/Qwen3-235B-A22B-Instruct-2507"],
  ["qwen", "Qwen3 Coder 30B A3B", "Qwen/Qwen3-Coder-30B-A3B-Instruct"],
  ["qwen", "Qwen3 Next 80B A3B Instruct", "Qwen/Qwen3-Next-80B-A3B-Instruct"],
  ["qwen", "Qwen3.6 27B", "Qwen/Qwen3.6-27B"],
  ["qwen", "Qwen3.6 35B A3B", "Qwen/Qwen3.6-35B-A3B"],

  ["mistral", "Mistral 7B Instruct v0.3", "mistralai/Mistral-7B-Instruct-v0.3"],
  ["mistral", "Mistral Nemo 12B Instruct", "mistralai/Mistral-Nemo-Instruct-2407"],
  ["mistral", "Ministral 8B Instruct", "mistralai/Ministral-8B-Instruct-2410"],
  ["mistral", "Mistral Small 3.2 24B", "mistralai/Mistral-Small-3.2-24B-Instruct-2506"],
  ["mistral", "Magistral Small 2509", "mistralai/Magistral-Small-2509"],
  ["mistral", "Devstral Small 2507", "mistralai/Devstral-Small-2507"],
  ["mistral", "Mixtral 8x7B Instruct", "mistralai/Mixtral-8x7B-Instruct-v0.1"],
  ["mistral", "Mixtral 8x22B Instruct", "mistralai/Mixtral-8x22B-Instruct-v0.1"],

  ["gemma", "Gemma 2 2B", "unsloth/gemma-2-2b-it"],
  ["gemma", "Gemma 2 9B", "unsloth/gemma-2-9b-it"],
  ["gemma", "Gemma 2 27B", "unsloth/gemma-2-27b-it"],
  ["gemma", "Gemma 3 270M", "unsloth/gemma-3-270m"],
  ["gemma", "Gemma 3 1B", "unsloth/gemma-3-1b-it"],
  ["gemma", "Gemma 3 4B", "unsloth/gemma-3-4b-it"],
  ["gemma", "Gemma 3 12B", "unsloth/gemma-3-12b-it"],
  ["gemma", "Gemma 3 27B", "unsloth/gemma-3-27b-it"],
  ["gemma", "Gemma 4 E2B", "google/gemma-4-E2B-it"],
  ["gemma", "Gemma 4 E4B", "google/gemma-4-E4B-it"],
  ["gemma", "Gemma 4 12B", "google/gemma-4-12B-it"],
  ["gemma", "Gemma 4 31B", "google/gemma-4-31B-it"],
  ["gemma", "Gemma 4 26B A4B", "google/gemma-4-26B-A4B-it"],

  ["phi", "Phi-3.5 mini 3.8B", "microsoft/Phi-3.5-mini-instruct"],
  ["phi", "Phi-4 14B", "microsoft/phi-4"],
  ["phi", "Phi-4 mini 3.8B", "microsoft/Phi-4-mini-instruct"],
  ["phi", "Phi-3.5 MoE 42B", "microsoft/Phi-3.5-MoE-instruct"],

  ["deepseek", "DeepSeek V3", "deepseek-ai/DeepSeek-V3-0324"],
  ["deepseek", "DeepSeek V3.2", "deepseek-ai/DeepSeek-V3.2"],
  ["deepseek", "DeepSeek R1", "deepseek-ai/DeepSeek-R1"],
  ["deepseek", "DeepSeek V4 Flash", "deepseek-ai/DeepSeek-V4-Flash"],
  ["deepseek", "DeepSeek V4 Pro", "deepseek-ai/DeepSeek-V4-Pro"],
  ["deepseek", "R1 Distill Qwen 7B", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B"],
  ["deepseek", "R1 Distill Qwen 14B", "deepseek-ai/DeepSeek-R1-Distill-Qwen-14B"],
  ["deepseek", "R1 Distill Qwen 32B", "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B"],
  ["deepseek", "R1 Distill Llama 8B", "deepseek-ai/DeepSeek-R1-Distill-Llama-8B"],
  ["deepseek", "R1 Distill Llama 70B", "deepseek-ai/DeepSeek-R1-Distill-Llama-70B"],
  ["deepseek", "R1 0528 Qwen3 8B", "deepseek-ai/DeepSeek-R1-0528-Qwen3-8B"],

  ["glm", "GLM-4 9B Chat", "THUDM/glm-4-9b-chat"],
  ["glm", "GLM-4 32B 0414", "zai-org/GLM-4-32B-0414"],
  ["glm", "GLM-4.5 Air 110B", "zai-org/GLM-4.5-Air"],
  ["glm", "GLM-4.7", "zai-org/GLM-4.7"],
  ["glm", "GLM-4.7 Flash", "zai-org/GLM-4.7-Flash"],
  ["glm", "GLM-5", "zai-org/GLM-5"],
  ["glm", "GLM-5.2", "zai-org/GLM-5.2"],

  ["gpt-oss", "gpt-oss 20B", "openai/gpt-oss-20b"],
  ["gpt-oss", "gpt-oss 120B", "openai/gpt-oss-120b"],

  ["nemotron", "Nemotron 3 Nano 4B", "nvidia/NVIDIA-Nemotron-3-Nano-4B-BF16"],
  ["nemotron", "Nemotron 3 Nano 30B A3B", "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16"],
  ["nemotron", "Nemotron 3 Super 120B A12B", "nvidia/NVIDIA-Nemotron-3-Super-120B-A12B-BF16"],
  ["nemotron", "Nemotron Nano 9B v2", "nvidia/NVIDIA-Nemotron-Nano-9B-v2"],
  ["nemotron", "Llama 3.3 Nemotron Super 49B", "nvidia/Llama-3_3-Nemotron-Super-49B-v1"],

  ["kimi", "Kimi K2 Instruct", "moonshotai/Kimi-K2-Instruct"],
  ["kimi", "Kimi K3", "moonshotai/Kimi-K3"],
  ["kimi", "Kimi Linear 48B A3B", "moonshotai/Kimi-Linear-48B-A3B-Instruct"],

  ["granite", "Granite 4.0 micro 3B", "ibm-granite/granite-4.0-micro"],
  ["granite", "Granite 4.1 3B", "ibm-granite/granite-4.1-3b"],
  ["granite", "Granite 4.1 8B", "ibm-granite/granite-4.1-8b"],
  ["granite", "Granite 3.1 8B Instruct", "ibm-granite/granite-3.1-8b-instruct"],

  ["yi", "Yi 1.5 9B Chat", "01-ai/Yi-1.5-9B-Chat"],
  ["yi", "Yi 1.5 34B Chat", "01-ai/Yi-1.5-34B-Chat"],
  ["internlm", "InternLM 2.5 7B Chat", "internlm/internlm2_5-7b-chat"],
  ["internlm", "InternLM 2.5 20B Chat", "internlm/internlm2_5-20b-chat"],
  ["olmo", "Olmo 3 7B Instruct", "allenai/Olmo-3-7B-Instruct"],
  ["olmo", "Olmo 3.1 32B Instruct", "allenai/Olmo-3.1-32B-Instruct"],
  ["minicpm", "MiniCPM5 1B", "openbmb/MiniCPM5-1B"],
  ["minicpm", "MiniCPM4.1 8B", "openbmb/MiniCPM4.1-8B"],
  ["smollm", "SmolLM2 135M", "HuggingFaceTB/SmolLM2-135M-Instruct"],
  ["smollm", "SmolLM2 360M", "HuggingFaceTB/SmolLM2-360M-Instruct"],
  ["smollm", "SmolLM2 1.7B", "HuggingFaceTB/SmolLM2-1.7B-Instruct"],
  ["starcoder", "StarCoder2 7B", "bigcode/starcoder2-7b"],
  ["starcoder", "StarCoder2 15B", "bigcode/starcoder2-15b"],
  ["codellama", "CodeLlama 7B Instruct", "codellama/CodeLlama-7b-Instruct-hf"],
  ["codellama", "CodeLlama 13B Instruct", "codellama/CodeLlama-13b-Instruct-hf"],
  ["codellama", "CodeLlama 34B Instruct", "codellama/CodeLlama-34b-Instruct-hf"],
  ["falcon", "Falcon3 7B Instruct", "tiiuae/Falcon3-7B-Instruct"],
  ["deepseek", "DeepSeek Coder 6.7B", "deepseek-ai/deepseek-coder-6.7b-instruct"],
];

// Sliding-window alternation that a config states only by implication. Gemma 2
// alternates local and global attention by layer index, which its config does
// not spell out as a layer_types array the way Gemma 3 and later do.
const IMPLIED_PATTERN = {
  gemma2: { sliding: 1, cycle: 2, why: "Gemma 2 alternates local and global attention by layer index" },
};

const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};

const getJson = async (url) => {
  const res = await fetch(url, { headers: { "user-agent": "cloudopstoolkit-dev" } });
  if (!res.ok) return { status: res.status, body: null };
  try { return { status: 200, body: JSON.parse(await res.text()) }; }
  catch { return { status: -1, body: null }; }
};

const load = async (repo) => {
  // A cached entry is reused only when it carries everything the current
  // version of this script needs. Adding a field and reading straight from a
  // cache written before it existed is how a new check silently never runs.
  const complete = cache[repo] && cache[repo].config && cache[repo].weightBytes !== undefined && cache[repo].files !== undefined;
  if (complete || (offline && cache[repo])) return cache[repo];
  if (offline) return cache[repo] ?? null;
  const source = `https://huggingface.co/${repo}/raw/main/config.json`;
  const [cfg, api] = await Promise.all([
    getJson(source),
    getJson(`https://huggingface.co/api/models/${repo}?blobs=true`),
  ]);
  cache[repo] = {
    repo, source, config: cfg.body, configStatus: cfg.status,
    safetensors: api.body?.safetensors ?? null,
    // Actual bytes on disk, used to cross-examine the parameter count below.
    files: (api.body?.siblings ?? []).map((f) => f.rfilename).filter((n) => /\.safetensors$/.test(n)).sort(),
    weightBytes: (api.body?.siblings ?? [])
      .filter((f) => /\.safetensors$/.test(f.rfilename) && f.size)
      .reduce((n, f) => n + f.size, 0) || null,
  };
  writeFileSync(CACHE, JSON.stringify(cache));
  return cache[repo];
};


/**
 * Tensor names from a safetensors file, without downloading the weights.
 *
 * The format puts an 8-byte little-endian header length at offset zero,
 * followed by a JSON header naming every tensor. A range request for the first
 * megabyte is therefore enough to see what a multi-gigabyte checkpoint
 * contains, which is the only way to answer the question below.
 */
const tensorNames = async (repo, filename) => {
  const key = `tensors:${repo}:${filename}`;
  if (cache[key] !== undefined) return cache[key];
  if (offline) return null;
  try {
    const res = await fetch(`https://huggingface.co/${repo}/resolve/main/${filename}`, {
      headers: { Range: "bytes=0-1048575", "user-agent": "cloudopstoolkit-dev" },
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const length = Number(new DataView(buf.buffer, buf.byteOffset, 8).getBigUint64(0, true));
    if (!Number.isFinite(length) || length <= 0 || length + 8 > buf.length) return null;
    const header = JSON.parse(buf.subarray(8, 8 + length).toString("utf8"));
    const names = Object.keys(header).filter((k) => k !== "__metadata__");
    cache[key] = names;
    writeFileSync(CACHE, JSON.stringify(cache));
    return names;
  } catch {
    return null;
  }
};

// --- deriving a row ----------------------------------------------------------

const slugOf = (label) =>
  label.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-|-$/g, "");

/**
 * Which layers keep a cache that grows with context, and how many elements each
 * one stores per token.
 *
 * This is a per-layer-class answer rather than one formula, because by 2026 a
 * single model can mix three kinds of layer. Qwen3-Next runs standard attention
 * on one layer in four and a linear-attention layer on the rest; Nemotron 3
 * spells out a Mamba, MoE and attention pattern per layer; Gemma 4 gives its
 * global layers a different head count and head dimension from its sliding
 * ones. A single `2 x layers x kv_heads x head_dim` over all of them is wrong
 * in a different direction for each.
 */
const kvClasses = (c, type, layers, kvHeads, headDim) => {
  const classes = [];
  const notes = [];

  // Multi-head latent attention caches one compressed latent plus the rotary
  // part, not K and V per head. The standard formula overestimates it several
  // times over, which is why the spec asked for these to be named rather than
  // guessed at.
  if (c.kv_lora_rank != null) {
    return {
      classes: [], unsupported: "mla",
      notes: [`Caches a ${c.kv_lora_rank}-wide compressed latent plus a ${c.qk_rope_head_dim ?? "?"}-wide rotary key per layer, not K and V per head.`],
    };
  }

  // The same family without the `kv_lora_rank` key still splits the head into a
  // rotary and a non-rotary part and caches a compressed form. DeepSeek V4 is
  // the case in the pinned set: one KV head of 512 with a 64-wide rotary key,
  // which the standard formula would read as 1024 elements a layer. It is
  // named as out of scope rather than estimated at nearly twice the truth.
  if (c.qk_rope_head_dim != null) {
    return {
      classes: [], unsupported: "mla",
      notes: [`Splits each head into a ${c.qk_rope_head_dim}-wide rotary part and a compressed remainder, so the per-head cache is not K and V at the full head dimension.`],
    };
  }

  // Layer-by-layer patterns, in the four spellings that exist.
  let slidingLayers = 0, fullLayers = layers, linearLayers = 0;
  const window = c.use_sliding_window === false ? null : (c.sliding_window ?? null);

  if (Array.isArray(c.layer_types)) {
    slidingLayers = c.layer_types.filter((t) => t === "sliding_attention").length;
    linearLayers = c.layer_types.filter((t) => /linear|mamba|recurrent/.test(t)).length;
    fullLayers = c.layer_types.length - slidingLayers - linearLayers;
  } else if (typeof c.hybrid_override_pattern === "string") {
    // Nemotron: M mamba, * attention, E MoE or MLP. Only the attention layers
    // hold a KV cache; the Mamba layers hold a fixed-size state instead.
    const p = c.hybrid_override_pattern;
    fullLayers = (p.match(/\*/g) ?? []).length;
    linearLayers = (p.match(/M/g) ?? []).length;
    slidingLayers = 0;
  } else if (c.full_attention_interval) {
    // Qwen3-Next: one full-attention layer every `full_attention_interval`.
    fullLayers = Math.floor(layers / c.full_attention_interval);
    linearLayers = layers - fullLayers;
  } else if (c.sliding_window_pattern) {
    slidingLayers = layers - Math.floor(layers / c.sliding_window_pattern);
    fullLayers = layers - slidingLayers;
  } else if (IMPLIED_PATTERN[type] && window) {
    const { sliding, cycle, why } = IMPLIED_PATTERN[type];
    slidingLayers = Math.round((layers * sliding) / cycle);
    fullLayers = layers - slidingLayers;
    notes.push(`${why}, so ${slidingLayers} of ${layers} layers cap their cache at the window.`);
  } else if (window) {
    slidingLayers = layers; fullLayers = 0;
  }

  // K and V share a projection on some Gemma 4 models, so the cached key and
  // value are the same tensor. Recorded rather than halved: whether a runtime
  // stores it once is the runtime's choice, and overestimating is the safe
  // direction for a question shaped "will it fit".
  const tensors = 2;
  if (c.attention_k_eq_v === true)
    notes.push("K and V share one projection, so the cached tensors are identical. A runtime that stores them once needs about half the cache below.");

  // Gemma 4 gives its global layers their own head count and head dimension.
  const globalHeads = c.num_global_key_value_heads ?? kvHeads;
  const globalDim = c.global_head_dim ?? headDim;

  if (fullLayers > 0)
    classes.push({ kind: "full", layers: fullLayers, elems: tensors * globalHeads * globalDim, window: null });
  if (slidingLayers > 0 && window)
    classes.push({ kind: "sliding", layers: slidingLayers, elems: tensors * kvHeads * headDim, window });
  else if (slidingLayers > 0)
    classes.push({ kind: "full", layers: slidingLayers, elems: tensors * kvHeads * headDim, window: null });

  if (linearLayers > 0)
    notes.push(`${linearLayers} of ${layers} layers use linear or state-space attention, whose state does not grow with context and is not counted here.`);

  return { classes, unsupported: null, notes };
};

const derive = async (family, label, rec) => {
  const c0 = rec.config;
  const c = c0.text_config ?? c0;
  const type = c.model_type ?? c0.model_type;
  const isGlm = type === "chatglm";

  const layers = isGlm ? c.num_layers : c.num_hidden_layers;
  const hidden = c.hidden_size;
  const heads = c.num_attention_heads;
  const kvHeads = isGlm
    ? (c.multi_query_attention ? c.multi_query_group_num : heads)
    : (c.num_key_value_heads ?? heads);
  const headDim = c.head_dim ?? (isGlm ? c.kv_channels : null) ?? hidden / heads;
  const vocab = c.vocab_size ?? c.padded_vocab_size;
  const intermediate = c.intermediate_size ?? c.ffn_hidden_size;
  const maxContext = c.max_position_embeddings ?? c.seq_length ?? null;

  const experts = c.num_local_experts ?? c.num_experts ?? c.n_routed_experts ?? null;
  const perTok = c.num_experts_per_tok ?? c.experts_per_token ?? c.num_experts_per_token ?? c.top_k_experts ?? null;
  const moeInter = c.moe_intermediate_size ?? intermediate;
  const denseFirst = c.first_k_dense_replace ?? 0;

  // The parameter count, cross-examined against the bytes actually on disk.
  //
  // `safetensors.total` is the index's own sum, and on some repositories it
  // counts a tensor the file does not separately hold. Qwen3 0.6B is the case
  // in this set: it reports 0.75B against the 0.596B its weights occupy,
  // because the tied embedding is counted twice, and every figure derived from
  // it, the file size and the VRAM alike, was a fifth too large.
  //
  // The check needs no extra source. The index states how many parameters exist
  // at each dtype, so the bytes those parameters must occupy is arithmetic, and
  // the real file sizes are published beside them. When the two disagree by
  // more than a rounding error, the bytes are the thing that exists.
  const DTYPE_BYTES = { F64: 8, F32: 4, BF16: 2, F16: 2, F8_E4M3: 1, F8_E5M2: 1, I8: 1, U8: 1, I64: 8, I32: 4 };
  const indexTotal = rec.safetensors?.total ?? null;
  const byDtype = rec.safetensors?.parameters ?? {};
  const expectedBytes = Object.entries(byDtype)
    .reduce((n, [dtype, count]) => n + count * (DTYPE_BYTES[dtype] ?? 2), 0);
  const actualBytes = rec.weightBytes ?? null;

  let paramsTotal = indexTotal;
  let paramsNote = null;

  // Tied embeddings, counted twice.
  //
  // `tie_word_embeddings: true` means the output projection IS the embedding
  // matrix. Several checkpoints still write both tensors to disk, so the index
  // counts the same weights twice and the figure is high by exactly one
  // embedding matrix. Qwen3 0.6B is the clearest case: 0.75B in the index,
  // 0.596B once tied, which is why it is called 0.6B.
  //
  // Guessing is not necessary. The safetensors header names every tensor, and a
  // range request reads it without downloading the weights, so this asks the
  // checkpoint whether it holds a separate `lm_head` and subtracts only when it
  // does.
  const tied = c.tie_word_embeddings ?? c0.tie_word_embeddings ?? false;
  if (tied && indexTotal && vocab && hidden) {
    const first = (rec.files ?? []).find((f) => /\.safetensors$/.test(f)) ?? null;
    const names = first ? await tensorNames(rec.repo, first) : null;
    if (names && names.some((n) => /(^|\.)lm_head\./.test(n))) {
      paramsTotal = indexTotal - vocab * hidden;
      paramsNote = `Embeddings are tied, and the checkpoint stores the output projection separately anyway, so the index counts one matrix twice. ${(indexTotal / 1e9).toFixed(2)}B becomes ${(paramsTotal / 1e9).toFixed(2)}B once tied, which is what a runtime holds.`;
    }
  }
  if (!paramsNote && indexTotal && expectedBytes > 0 && actualBytes) {
    const ratio = actualBytes / expectedBytes;
    // Only correct downwards, and only well outside the noise. A repository
    // holding an extra file, or one sharded oddly, can read slightly high, and
    // inflating a parameter count on that basis would be the same mistake in
    // the other direction.
    if (ratio < 0.97) {
      paramsTotal = Math.round(indexTotal * ratio);
      paramsNote = `The safetensors index reports ${(indexTotal / 1e9).toFixed(2)}B parameters, and the weights occupy ${(actualBytes / 1e9).toFixed(2)} GB, which is ${(ratio * 100).toFixed(0)}% of what that count would need. The figure here is the one the bytes support.`;
    }
  }
  const kv = kvClasses(c, type, layers, kvHeads, headDim);

  // Active parameters, for the speed model. Memory follows the total, speed
  // follows what is read per token, and conflating them is wrong in both
  // directions. Computed from the config, then checked against the count the
  // vendor put in the repository name where there is one: an "A3B" suffix is an
  // independent claim of 3B active and the harness asserts against it.
  let paramsActive = paramsTotal;
  if (experts && perTok && paramsTotal) {
    const perExpert = 3 * hidden * moeInter;
    const moeLayers = layers - denseFirst;
    const idle = (experts - perTok) * perExpert * moeLayers;
    paramsActive = Math.max(0, paramsTotal - idle);
  }
  // The input embedding table is a lookup, not a matmul: one row is read per
  // token, not the matrix. Decode speed is bounded by the weights that are
  // actually streamed, so it comes off the active count. An untied output head
  // stays, because that one IS multiplied every token.
  if (paramsActive && vocab && hidden) paramsActive = Math.max(0, paramsActive - vocab * hidden);

  // What the vendor put in the repository name, where there is one. Kept beside
  // the computed figure rather than replacing it: "A3B" is a label whose
  // definition is published nowhere in the config, and the two disagree on
  // several models by more than the difference between fitting and not.
  const claimed = /-A(\d+(?:\.\d+)?)B/i.exec(rec.repo);
  const activeClaimed = claimed ? parseFloat(claimed[1]) * 1e9 : null;
  let activeNote = null;
  if (activeClaimed && paramsActive) {
    const off = Math.abs(paramsActive - activeClaimed) / activeClaimed;
    if (off > 0.25) activeNote = `computed active ${(paramsActive / 1e9).toFixed(1)}B against ${claimed[1]}B in the repository name`;
  }

  return {
    id: slugOf(label), label, family, repo: rec.repo, source: rec.source,
    modelType: type, paramsTotal, paramsActive,
    experts, expertsPerTok: perTok, activeClaimed,
    layers, hidden, heads, kvHeads, headDim, vocab, intermediate, maxContext,
    tiedEmbeddings: c.tie_word_embeddings ?? c0.tie_word_embeddings ?? false,
    kvClasses: kv.classes, unsupported: kv.unsupported,
    notes: [...kv.notes, ...(paramsNote ? [paramsNote] : []), ...(c0.text_config ? ["The parameter count covers the whole checkpoint, including the vision tower, so a text-only build of this model is smaller than the weights figure here."] : [])],
    activeNote,
    verified: Boolean(paramsTotal && layers && kvHeads && headDim && maxContext),
  };
};

// --- discover ----------------------------------------------------------------

const discover = async () => {
  const pinned = new Set(MODELS.map(([, , repo]) => repo.toLowerCase()));
  const junk = /GGUF|AWQ|GPTQ|bnb|FP8|NVFP4|MLX|mlx-|embedding|reranker|tiny|testing|onnx|int4|int8|w4a16|quantized|abliterated|uncensored|-base$|pruned|draft/i;
  const seen = new Map();
  for (const sort of ["downloads", "trendingScore"]) {
    for (let page = 0; page < 3; page++) {
      const j = await (await fetch(`https://huggingface.co/api/models?filter=text-generation&sort=${sort}&direction=-1&limit=100&skip=${page * 100}`)).json();
      for (const m of j) if (!junk.test(m.id) && !seen.has(m.id)) seen.set(m.id, m);
    }
  }
  const fresh = [...seen.values()]
    .filter((m) => !pinned.has(m.id.toLowerCase()))
    .sort((a, b) => b.downloads - a.downloads)
    .slice(0, 40);
  console.log("Popular text-generation repositories that are not pinned.");
  console.log("Add the ones that are real base or instruct releases to MODELS, then re-run.\n");
  for (const m of fresh) console.log(String(m.downloads).padStart(10), m.id);
};

// --- emit --------------------------------------------------------------------

const num = (n) => (n == null ? "null" : String(n));
const str = (s) => JSON.stringify(s);

const emit = (rows, stamp) => {
  const lines = [];
  lines.push(`// GENERATED by scripts/fetch-llm-models.mjs. Do not hand-edit: the next`);
  lines.push(`// refresh overwrites it. To add a model, pin it in that script and re-run.`);
  lines.push(`//`);
  lines.push(`// Every row is derived from the model's own config.json, fetched from the URL`);
  lines.push(`// in \`source\`. Parameter totals come from the Hugging Face safetensors index`);
  lines.push(`// for the same repository, so they are counted from the weights rather than`);
  lines.push(`// read off a model card.`);
  lines.push(``);
  lines.push(`import type { LlmModel } from "../lib/tools/llm-hardware";`);
  lines.push(``);
  lines.push(`/** The date every row below was fetched. Shown on the pages that use it. */`);
  lines.push(`export const MODELS_FETCHED = ${str(stamp)};`);
  lines.push(``);
  lines.push(`export const LLM_MODELS: LlmModel[] = [`);
  for (const r of rows) {
    lines.push(`  {`);
    lines.push(`    id: ${str(r.id)}, label: ${str(r.label)}, family: ${str(r.family)},`);
    lines.push(`    repo: ${str(r.repo)},`);
    lines.push(`    source: ${str(r.source)},`);
    lines.push(`    modelType: ${str(r.modelType)}, verified: ${r.verified},`);
    lines.push(`    paramsTotal: ${num(r.paramsTotal)}, paramsActive: ${num(r.paramsActive)},`);
    lines.push(`    experts: ${num(r.experts)}, expertsPerTok: ${num(r.expertsPerTok)}, activeClaimed: ${num(r.activeClaimed)},`);
    lines.push(`    layers: ${num(r.layers)}, hidden: ${num(r.hidden)}, heads: ${num(r.heads)}, kvHeads: ${num(r.kvHeads)},`);
    lines.push(`    headDim: ${num(r.headDim)}, vocab: ${num(r.vocab)}, intermediate: ${num(r.intermediate)},`);
    lines.push(`    maxContext: ${num(r.maxContext)}, tiedEmbeddings: ${r.tiedEmbeddings},`);
    if (r.unsupported) lines.push(`    unsupported: ${str(r.unsupported)},`);
    lines.push(`    kvClasses: [${r.kvClasses.map((k) => `{ kind: ${str(k.kind)}, layers: ${k.layers}, elems: ${k.elems}, window: ${num(k.window)} }`).join(", ")}],`);
    if (r.notes.length) lines.push(`    notes: [${r.notes.map(str).join(", ")}],`);
    lines.push(`  },`);
  }
  lines.push(`];`);
  lines.push(``);
  return lines.join("\n");
};

// --- run ---------------------------------------------------------------------

if (process.argv.includes("--discover")) {
  await discover();
} else {
  const rows = [];
  const failed = [];
  for (const [family, label, repo] of MODELS) {
    const rec = await load(repo);
    if (!rec?.config) { failed.push(repo); continue; }
    rows.push(await derive(family, label, rec));
  }

  const stamp = new Date().toISOString().slice(0, 10);
  writeFileSync(OUT, emit(rows, stamp));

  console.log(`${rows.length} models written to src/data/llm-models.ts`);
  const unsupported = rows.filter((r) => r.unsupported);
  const unverified = rows.filter((r) => !r.verified);
  const mismatched = rows.filter((r) => r.activeNote);
  if (failed.length) console.log(`\ncould not fetch (${failed.length}): ${failed.join(", ")}`);
  if (unverified.length) console.log(`\nincomplete (${unverified.length}): ${unverified.map((r) => r.repo).join(", ")}`);
  if (unsupported.length) console.log(`\nKV formula does not apply (${unsupported.length}): ${unsupported.map((r) => `${r.label} [${r.unsupported}]`).join(", ")}`);
  const corrected = rows.filter((r) => (r.notes ?? []).some((n) => /the bytes support/.test(n)));
  if (corrected.length) {
    console.log(`
parameter count corrected against the weight bytes (${corrected.length}):`);
    for (const r of corrected) console.log(`  ${r.repo}`);
  }
  if (mismatched.length) {
    console.log(`\nactive parameter count disagrees with the repository name:`);
    for (const r of mismatched) console.log(`  ${r.repo}: ${r.activeNote}`);
  }
}
