# Build spec: LLM local-inference hardware tools

The owner's spec, received 2026-08-17, kept verbatim.

Two notes before reading it:

- **It is quoted, not house prose.** It uses em dashes throughout and the house
  style bans them. That is why this file is in `docs/` rather than at the repo
  root: `npm run check` applies the dash rule to root markdown only, and
  rewriting somebody else's spec to satisfy our style would make it no longer
  the thing that was asked for.
- **Six points in it collide with what is already here**, and they are tabulated
  in `NEXT-SESSION.md` under "Planned next: LLM local-inference hardware tools".
  Read those before writing code. The two that matter most: three of the four
  pages already exist in part, one of them by name, and the datasets should be
  `.ts` rather than `.json` so the existing verification harness applies.

---

## Context

You are adding four new tools to CloudOps Toolkit, an Astro static site of ~350
client-side developer tools. Everything must run in the browser: no API calls, no
network requests at runtime, no analytics, no storage. Static JSON data files are
fine and expected.

**Before writing any code**, read these existing files and mirror their conventions
exactly — component structure, styling approach, page layout, the "Common mistakes"
section pattern, the related-tools footer, the meta/SEO frontmatter, and how state is
held:

- `src/pages/llm-context-window-planner.*`
- `src/pages/llm-api-cost-calculator.*`
- `src/pages/kubernetes-node-capacity-calculator.*`
- `src/pages/kafka-cluster-sizing-calculator.*`
- whatever shared layout, tool-shell, and category-registry files those import

Do not introduce new dependencies, a new CSS framework, or a new state library.
Do not add analytics, cookies, telemetry, or localStorage.

Report back what conventions you found before you start building.

## What to build

Four pages, sharing one calculation engine and two static datasets.

| Route | Job |
|---|---|
| `/llm-vram-calculator` | Model + quant + context + hardware → does it fit, and how fast |
| `/what-llm-can-i-run` | Hardware → ranked list of models that actually fit |
| `/llm-inference-speed-calculator` | Estimated tokens/sec, prefill and decode separately |
| `/llm-quantization-comparison` | One model, every quant level, side by side |

Shared engine: `src/lib/llm-hardware/` — pure functions, no framework imports, fully
unit-testable. Every page imports from it. All four pages must agree to the byte.

## The formulas (implement exactly these)

### 1. Model weights

```
weight_bytes = params × bits_per_weight / 8
```

`bits_per_weight` is the **effective** bpw, not the nominal name. GGUF K-quants keep
embedding and output tensors at higher precision, so `Q4_K_M` is not 4.0 bpw. Use a
table keyed by quant name. Ship these as data with a `source` field, and verify each
against llama.cpp's quantization documentation and the ggml quant type definitions
before committing — if you cannot verify a value from an upstream source, mark it
`verified: false` and say so in the UI.

Quant levels to support, at minimum:

```
F32, F16/BF16, FP8, Q8_0, Q6_K, Q5_K_M, Q5_K_S, Q4_K_M, Q4_K_S, Q4_0,
Q3_K_M, Q3_K_S, Q2_K, IQ4_XS, IQ3_XXS, IQ2_XXS,
AWQ-4bit, GPTQ-4bit, GPTQ-8bit
```

Nominal starting points to verify (do not ship unverified):
F16=16, Q8_0≈8.5, Q6_K≈6.6, Q5_K_M≈5.7, Q4_K_M≈4.85, Q4_0≈4.55,
Q3_K_M≈3.9, Q2_K≈3.35.

### 2. KV cache — this is the part everyone gets wrong

```
head_dim  = hidden_size / n_attention_heads     (unless config gives head_dim directly)
kv_bytes  = 2 × n_layers × n_kv_heads × head_dim × context_len × kv_bytes_per_elem × batch
```

The leading `2` is K and V. **`n_kv_heads`, not `n_attention_heads`** — with grouped-query
attention these differ by 4–8x, and using the wrong one is the single most common error
in existing calculators. Llama 3 70B has 64 attention heads and 8 KV heads.

`kv_bytes_per_elem`: F16 = 2, Q8_0 = 1, Q4_0 = 0.5. Expose KV cache quantization as a
control — it is often the difference between fitting and not.

Special cases you must handle rather than silently get wrong:
- **MLA models (DeepSeek V2/V3/R1 family)** compress KV into a latent vector. The formula
  above massively overestimates. Flag these models and either implement the MLA formula
  from the model's config or state plainly that the estimate does not apply.
- **Sliding-window attention (Mistral, Gemma)** caps effective KV at the window size for
  the windowed layers. Note it where it applies.

### 3. Overhead

```
overhead_bytes = cuda_context + compute_buffer
cuda_context   ≈ 400–1000 MB per GPU (0 for Apple Silicon / CPU)
compute_buffer ≈ scales with context and batch size
```

Do not pretend to precision here. Use a clearly-labelled allowance, state the assumption
on the page, and let the user override it.

### 4. Total

```
total_bytes = weight_bytes + kv_bytes + overhead_bytes
```

### 5. Decode speed — memory bandwidth bound

```
tok_per_sec ≈ (memory_bandwidth_GBps × efficiency) / bytes_read_per_token
bytes_read_per_token = active_weight_bytes + kv_bytes_read
efficiency ≈ 0.7–0.85   (expose as a tunable, default 0.8, label it an assumption)
```

**MoE models: memory is total params, speed is active params.** Mixtral 8x7B is 46.7B
total, ~12.9B active. Qwen3-235B-A22B is 235B total, 22B active. Getting this right is
the main thing that will make this tool better than the alternatives.

### 6. Prefill speed — compute bound

```
flops_per_token ≈ 2 × active_params
prefill_tok_per_sec ≈ (device_TFLOPS × MFU) / flops_per_token
MFU ≈ 0.2–0.5, default 0.3, labelled as an assumption
```

Report prefill and decode separately, plus time-to-first-token for a given prompt length.
A user with a 4090 and a long prompt cares far more about TTFT than about tok/s.

### 7. Partial offload (CPU + GPU split)

When the model does not fit in VRAM, llama.cpp offloads N of L layers to GPU:

```
gpu_fraction     = layers_on_gpu / total_layers
effective_tps    = 1 / (gpu_fraction / gpu_tps + (1 - gpu_fraction) / cpu_tps)
```

CPU tok/s uses system RAM bandwidth (DDR4-3200 dual channel ≈ 51 GB/s,
DDR5-5600 dual channel ≈ 89 GB/s — verify before shipping). Solve for and display
**the maximum `--n-gpu-layers` that fits**, because that is the number the user actually
needs to type. Show the speed cliff: a 90% offload is often 5x faster than 70%.

### 8. Apple Silicon unified memory

Not all RAM is available to the GPU. Default wired limit is roughly 67% below 36GB and
roughly 75% at or above 36GB, raisable with `sudo sysctl iogpu.wired_limit_mb`. Verify
the exact thresholds against Apple/llama.cpp sources. Show both the default ceiling and
the raised ceiling, and print the sysctl command.

### 9. Multi-GPU

Support N identical GPUs with tensor-parallel or layer-split. Note that tensor parallel
requires `n_kv_heads % world_size == 0` — a 2-GPU split of an 8-KV-head model is fine,
a 3-GPU split is not. Flag illegal splits.

## Datasets

### `src/data/llm-models.json`

Every entry sourced from the model's `config.json` on Hugging Face. Required fields:

```json
{
  "id": "meta-llama/Llama-3.3-70B-Instruct",
  "display_name": "Llama 3.3 70B Instruct",
  "family": "llama",
  "params_total": 70553706496,
  "params_active": 70553706496,
  "is_moe": false,
  "n_layers": 80,
  "hidden_size": 8192,
  "n_attention_heads": 64,
  "n_kv_heads": 8,
  "head_dim": 128,
  "vocab_size": 128256,
  "max_context": 131072,
  "attention_type": "gqa",
  "sliding_window": null,
  "license_note": "Llama 3.3 Community License",
  "source": "https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct/blob/main/config.json",
  "verified": true
}
```

Cover roughly 60–100 models across: Llama 3.x, Qwen 2.5 / Qwen 3 (dense and MoE),
Mistral / Mixtral / Ministral, Gemma 2 / 3, Phi-4, DeepSeek V3 / R1 and distills,
Command R / R+, Yi, InternLM, GLM, Granite, SmolLM, and the popular coding models.
Include the small end (0.5B, 1B, 3B) — "what can I run on a laptop" is a real query.

Note: I do not have reliable knowledge of models released after mid-2026. Fetch each
`config.json` yourself rather than filling values from memory, and set `verified: false`
on anything you could not fetch. Never invent an `n_kv_heads`.

### `src/data/llm-hardware.json`

```json
{
  "id": "rtx-4090",
  "display_name": "NVIDIA GeForce RTX 4090",
  "vendor": "nvidia",
  "class": "consumer-gpu",
  "vram_gb": 24,
  "bandwidth_gbps": 1008,
  "fp16_tflops": 165.2,
  "unified_memory": false,
  "source": "https://www.techpowerup.com/gpu-specs/geforce-rtx-4090.c3889",
  "verified": true
}
```

Cover: RTX 30/40/50 consumer series, RTX A-series and Ada workstation cards,
A100/H100/H200/L40S datacenter, AMD RX 7000/9000 and Instinct, Intel Arc,
all Apple Silicon variants (M1→M4, base/Pro/Max/Ultra), and a generic
"CPU + system RAM" option with selectable memory bandwidth.

Same rule: fetch and cite, or mark `verified: false`.

## Page requirements

**`/what-llm-can-i-run` is the most important page.** Input is hardware (or raw
VRAM/RAM numbers), output is a ranked table of model + quant combinations that fit,
each with estimated tok/s and remaining headroom. Group by "comfortable" /
"tight" / "requires offload". This is the page that will earn the traffic.

All four pages must:

- Update live as the user types, no submit button
- Produce a copyable text report (match the `llm-cost.txt` pattern from the API cost
  calculator — download + copy buttons)
- Emit a runnable command for the chosen config: `ollama run …`, the matching
  `llama-server` invocation with `--n-gpu-layers` and `--ctx-size` filled in, and the
  `vllm serve` equivalent with `--max-model-len` and `--gpu-memory-utilization`
- Work with keyboard only, and be readable at 360px wide
- Deep-link into each other and into `llm-context-window-planner`,
  `llm-api-cost-calculator`, and `llm-model-cost-comparison`

### Shareable permalinks

Encode the full input state into the URL **hash fragment** (`#s=…`), never the query
string. The fragment is never transmitted to a server, so the site's no-upload guarantee
holds exactly as before. Add a "copy link" button. Say on the page why it is the
fragment and not the query string.

## Editorial requirements

Match the existing site voice: short declarative sentences, specific numbers, name the
failure rather than the feature. Existing subtitles for reference — "json-file never
rotates", "137 is two different problems", "The five junk bytes in front of your payload".

Each page needs a **"Common mistakes"** section in the existing format. Use these:

1. **Sizing on the model file size alone.** The KV cache at 32k context can exceed the
   weights on a small model. A 7B Q4 file is ~4GB and will not run in 4GB of VRAM.
2. **Using attention heads instead of KV heads.** With GQA these differ by up to 8x, so
   the cache estimate comes out multiples too large and people buy hardware they do not need.
3. **Assuming an MoE model runs at its total size, or at its total speed.** Memory is
   total params. Speed is active params. Mixing them up is wrong in both directions.
4. **Reading all of a Mac's RAM as available VRAM.** The default wired limit leaves
   roughly a quarter to a third unreachable until you raise it.
5. **Treating "it fits" as "it is usable".** A 70B at 1.5 tok/s technically fits and is
   unusable for chat. Fit and speed are separate questions.

Each page also needs a **"What this cannot see"** section, matching the honesty of the
existing API cost calculator:

- Real allocator behaviour and fragmentation
- Flash Attention, paged attention and other implementation-specific savings
- Speculative decoding, draft models, batching effects
- Thermal and power throttling on laptops
- Whatever the specific inference runtime does differently

State that estimates are typically within 10–15% of measured, and that the only
authority is running it.

## SEO / discoverability

- Distinct meta title and description per page, targeting the real query phrasing:
  "what LLM can I run", "VRAM calculator", "how much VRAM for 70B", "local LLM
  hardware requirements"
- Register each tool in the site's category registry under **AI infrastructure**
- Add `SoftwareApplication` and `FAQPage` JSON-LD, matching whatever the existing
  pages already emit (if they emit none, add it to these four and tell me, so it can be
  rolled out site-wide)
- Add a static, crawlable reference table at the bottom of `/llm-vram-calculator`:
  common model × quant → VRAM required, pre-rendered in HTML, not generated by JS.
  This is the part LLMs and search engines will cite.
- Put a dated `last_verified` line on both datasets, visible on the page

## Deliverables

1. `src/lib/llm-hardware/` — engine, pure functions, exported types
2. `src/lib/llm-hardware/__tests__/` — unit tests, including at least one hand-checked
   worked example per formula, plus the GQA, MoE, MLA and Apple-unified-memory cases
3. `src/data/llm-models.json` and `src/data/llm-hardware.json`, every row with `source`
   and `verified`
4. The four pages
5. A short `NOTES.md` listing every value you could not verify against an upstream
   source, so it can be checked before launch

Work in order: engine and tests first, then data, then pages. Show me the engine and its
tests before building any UI.
