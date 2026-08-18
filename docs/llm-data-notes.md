# LLM hardware data: what is not verified

This is deliverable 5 of `llm-hardware-spec.md`, which asked for "a short
NOTES.md listing every value you could not verify against an upstream source, so
it can be checked before launch". Written 2026-08-18, against the datasets
generated that day.

Read it before trusting any number on `/what-llm-can-i-run` or
`/llm-vram-calculator` for a purchase.

Regenerate everything with:

```bash
node scripts/fetch-llm-models.mjs      # architectures
node scripts/fetch-llm-quants.mjs      # bits per weight
node scripts/fetch-llm-hardware.mjs    # devices
node scripts/fetch-llm-models.mjs --discover   # proposes models not yet pinned
```

---

## What IS verified, so the gaps below are read in proportion

- **Every architecture row** comes from that model's own `config.json`, fetched
  from the URL in its `source` field. Nothing was filled in from memory.
- **Every parameter total** is the Hugging Face safetensors index total for the
  same repository, which counts the weights rather than quoting a model card.
- **Every bits-per-weight figure** is measured: the published size of a real
  `.gguf` file divided by the parameter count of the model it came from, taken
  across six models and reported with the spread.
- **Every device's memory size, memory type, memory clock and bus width** is
  fetched from the TechPowerUp entry named in its `source`.

---

## 1. Device bandwidth is derived, not fetched

TechPowerUp answers a non-browser request with a captcha page. Its Open Graph
description survives that and carries memory size, type, clock and bus width,
but not bandwidth. So bandwidth is computed:

```
GB/s = memory clock (MHz) x transfers per clock x bus width (bits) / 8 / 1000
```

`transfers per clock` is a property of the memory standard and is NOT the same
for all of them. Each multiplier used reproduces a published figure:

| Memory | Transfers | Check |
|---|---:|---|
| HBM2e | 2 | A100 SXM4 80GB: 1593 x 2 x 5120 / 8 / 1000 = 2039 GB/s |
| HBM3 | 4 | H100 SXM5 80GB: 1313 x 4 x 5120 / 8 / 1000 = 3361 GB/s |
| GDDR6 | 8 | RX 7900 XTX: 2500 x 8 x 384 / 8 / 1000 = 960 GB/s |
| GDDR6X | 16 | RTX 4090: 1313 x 16 x 384 / 8 / 1000 = 1008 GB/s |
| GDDR7 | 16 | RTX 5090: 1750 x 16 x 512 / 8 / 1000 = 1792 GB/s |

**The trap this table exists for:** assuming one multiplier for all of them puts
every AMD card out by exactly two, and 1920 GB/s for a 7900 XTX looks like a
perfectly real number. `__check-llm-hardware.ts` recomputes each row from the
arithmetic written into its own note, so a wrong multiplier fails rather than
shipping.

## 2. Apple bandwidth is read from prose, and ships `verified: false`

Apple silicon is not in the TechPowerUp database and apple.com is not reachable
from the build environment. Those rows come from Wikipedia, and the sentence
each figure was taken from is kept in the row's `note`.

This is a transcription, not a specification, and it already went wrong once:
a first attempt at the base M3 matched the sentence explaining that the M3 Pro
has a narrower bus than its predecessor, and filed the M3 Pro's 150 GB/s under
"Apple M3", which is wrong by half. The base M3 is now not shipped at all rather
than carrying a number from a neighbouring chip.

Affected rows: `m1`, `m1-pro`, `m1-max`, `m2`, `m2-pro`, `m2-max`, `m2-ultra`,
`m3-pro`, `m4`. **Check these against Apple's own specifications before launch.**

Not shipped, because no sentence states them unambiguously: the base M3, every
M3 Max variant, and the M4 Pro, M4 Max and M4 Ultra.

## 3. Devices missing entirely

Three cards people ask about are not in the dataset, because Wikidata carries no
TechPowerUp id for them and the id is what selects the page:

- NVIDIA GeForce RTX 4080 SUPER
- NVIDIA GeForce RTX 4060 Ti 16 GB
- NVIDIA GeForce RTX 3060 12 GB

Two more were resolved on 2026-08-18 and are now included: the RTX 5070 Ti and
the RTX 4070 Ti SUPER.

Also absent: every workstation card, L40S, H200, MI300X and Intel Arc. The
Custom option covers all of them, and it is the honest fallback until the ids
are pinned by hand.

## 4. RESOLVED 2026-08-18 for NVIDIA. Compute throughput

Shader throughput is now DERIVED, and only where the derivation is validated:

```
TFLOPS = cores x boost clock x 2      (a fused multiply-add is two operations)
```

Both terms come from the same fetched Open Graph description as the memory
figures. The formula reproduces the published number on every NVIDIA part
checked: RTX 4090 at 82.6, RTX 5090 at 104.8, A100 80GB at 19.5, H100 SXM at
66.9.

**It is wrong by exactly two on RDNA 3**, whose shaders dual-issue: the formula
gives 30.7 for a 7900 XTX against a published 61.4. Rather than add a
per-architecture multiplier that would be a guess for the next architecture,
AMD and Apple rows carry `null`, `/llm-inference-speed-calculator` skips prefill
for them and says why, and the field accepts the number by hand.

`fp16Tflops` remains `null` everywhere. No reachable source publishes dense fp16
throughput, and tensor-core rates are a marketing surface with too many
qualifiers to derive.

## 5. Gated repositories are read through mirrors

`meta-llama`, `google` (Gemma 2 and 3) and `CohereForAI` answer an
unauthenticated `config.json` request with 401. Where a mirror publishes the
identical config it is used, and the `source` field cites the URL that was
actually read, not the canonical one. Affected: all Llama 3.x rows, Llama 4
Scout, and Gemma 2 and Gemma 3 rows, via `unsloth`.

Gemma 4 is NOT gated and comes from `google` directly.

**Not shipped, because no ungated mirror was found:** Llama 3.1 405B, and the
whole Command R family (`c4ai-command-r-v01`, `c4ai-command-r-plus`,
`c4ai-command-r7b`).

## 6. Two parameter counts that describe more than the file

Both were found by the calibration gate in `fetch-llm-quants.mjs`, which rejects
a model whose unquantised GGUF does not measure 16 bits per weight:

- **Qwen3 0.6B: FIXED 2026-08-18.** The index totalled 0.75B against the 0.596B
  a runtime holds, because embeddings are tied and the checkpoint writes the
  output projection separately anyway, so the same matrix is counted twice. The
  fetch script now reads the safetensors HEADER over a range request, which
  names every tensor without downloading any weights, and subtracts one
  embedding matrix where a tied model stores an `lm_head` of its own. The row
  reads 596,049,920, matching the GGUF measurement exactly. Granite 4.1 8B was
  corrected the same way.

  A second, independent correction compares the parameters the index claims at
  each dtype against the bytes the weights actually occupy, and prefers the
  bytes. That one caught DeepSeek V4 Flash, DeepSeek V4 Pro and Kimi K3.
- **Gemma 3 12B**: its total includes a vision tower the text-only GGUF leaves
  out, measuring 15.45 bits per weight. The same applies to the other multimodal
  Gemma 3 and Gemma 4 rows, so their weight figures are high by a few percent
  for text-only use. NOT corrected, because the split is not derivable from the
  config, but every affected row now carries a note saying the count covers the
  whole checkpoint including the vision tower.

## 7. Active parameter counts that disagree with their own model name

`paramsActive` is computed from the config: total, less the experts not
selected, less the input embedding table, which is a lookup rather than a
matmul. Where a vendor put an active count in the repository name it is kept
alongside as `activeClaimed` and the two are compared. Two disagree by more than
25%:

| Model | Computed | Claimed in the name |
|---|---:|---:|
| Qwen3 Next 80B A3B | 5.2B | 3B |
| Qwen3.6 35B A3B | 4.2B | 3B |

Both are hybrid linear-attention models whose non-expert parameters are large.
The vendor definition of "active" is published nowhere in the config, and the
computed figure is the one used, because it is the one derived from a stated
formula. It makes these two models look slower than their marketing does.

## 8. Gemma 4 caches K and V as one tensor, and we do not halve it

Gemma 4 models set `attention_k_eq_v`, which the transformers documentation
defines as "the key projection output is reused as the value projection". The
cached key and value are therefore the same tensor, and a runtime that stores it
once needs about half the cache this page reports.

Whether a given runtime deduplicates it is the runtime's choice and was not
confirmed for llama.cpp or vLLM, so the figure stays at two tensors per layer.
Overestimating is the safe direction for a question shaped "will it fit", and
the row carries a note saying so.

## 9. Models whose cache this cannot size at all

Eleven models cache a compressed latent rather than keys and values per head:
the DeepSeek V3, V3.2, R1, V4 Flash and V4 Pro rows, GLM-4.7 Flash, GLM-5,
GLM-5.2, and the Kimi K2, K3 and Linear rows. The standard formula reads them
several times too high.

They ship with `unsupported: "mla"`, no KV classes, and a note stating what they
cache instead. `/what-llm-can-i-run` names them in its report rather than
dropping them, because silence reads as "there is nothing else".

## 10. Assumptions that are labelled as assumptions, not gaps

- **80% of peak memory bandwidth** for decode. In the middle of what gets
  measured, and exposed in the engine rather than buried.
- **30% MFU** for prefill, where prefill is used at all.
- **The overhead allowance** is a field the user sets, because context,
  allocator behaviour and activation buffers cannot be known from here. vLLM
  additionally reserves a fraction of the card up front through
  `gpu_memory_utilization`, which defaults to 0.9.
- **Estimates of this kind land within 10 to 15% of measured.** The only
  authority is running it.
