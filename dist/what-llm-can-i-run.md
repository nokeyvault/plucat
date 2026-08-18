# What LLM Can I Run on My GPU

> Fitting is not the same as usable. Pick your GPU or Mac and see which local LLMs actually run on it, ranked, with estimated tokens per second and the quantisation that fits.

- Canonical page: https://www.cloudopstoolkit.com/what-llm-can-i-run/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A 24 GB card at a normal context

The most common starting point. Plenty runs, and the ranking puts a mixture of experts near the top because it is resident in full and read in part, which is the answer people miss.

```
device: rtx-4090
memory: 24
bandwidth: 1008
count: 1
context: 8192
kv-quant: fp16
min-tps: 10
overhead: 1
```

Produces: `LLM-RUN-BEST`

### A 192 GB Mac, where a quarter is not yours

macOS caps what the GPU may wire down, so a machine sold with 192 GiB offers about 144 GiB to a model. Reading the sticker figure as usable memory is the usual way a Mac plan fails.

```
device: m2-ultra
memory: 192
bandwidth: 800
count: 1
context: 32768
kv-quant: q8_0
min-tps: 10
overhead: 1
```

Produces: `LLM-APPLE-WIRED`

### 4 GB asked for a 128k context, where nothing is left

The cache is what runs this out, not the weights. Even a 1B model caches several gigabytes at 128k tokens, so the answer names the cheapest lever rather than just reporting failure. At 8 GiB the same request succeeds, which is the shape of the problem.

```
device: custom
memory: 4
bandwidth: 360
count: 1
context: 131072
kv-quant: fp16
min-tps: 10
overhead: 1
```

Produces: `LLM-RUN-NONE`

## Common mistakes

### Sizing on the model file alone

**Why it goes wrong.** The KV cache at a long context can exceed the weights, and it is the term nobody budgets for. A 7B at Q4 is about a 4 GB download and will not run in 4 GB of VRAM at any useful context.

**Instead.** Budget the weights, the cache at the context you actually intend to use, and an overhead allowance. The cache is the one that grows.

### Using attention heads instead of KV heads

**Why it goes wrong.** Grouped-query attention shares one key and value across several queries, and the two counts differ by up to eight times. The cache then comes out multiples too large, and people buy hardware they never needed.

**Instead.** Read `num_key_value_heads` from the model config, not `num_attention_heads`. Every architecture on this page carries both.

### Assuming a mixture of experts runs at its total size, or at its total speed

**Why it goes wrong.** Memory follows the total parameter count because every expert stays resident. Speed follows the active count because only a few are read per token. Mixing them up is wrong in both directions at once.

**Instead.** Check the total against your memory and the active count against your bandwidth. A mixture is often the fastest thing that fits.

### Reading all of a Mac's memory as available to the GPU

**Why it goes wrong.** The default wired limit leaves roughly a quarter to a third unreachable, so a 64 GiB machine offers about 48 GiB before anything else is running.

**Instead.** Plan against the wired limit, and raise it deliberately with `sudo sysctl iogpu.wired_limit_mb` if you need to. Leave the system its share.

### Treating fits as usable

**Why it goes wrong.** A 70B squeezed onto a small card at 1.5 tokens a second technically fits and is unusable for anything interactive. Fit and speed are separate questions and only one of them is about memory.

**Instead.** Set a speed floor before you choose. Decode speed is bandwidth divided by the bytes read per token, so a smaller model on the same card is the usual fix.

## Related, and why

| Tool | Why |
|---|---|
| [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md) | once you have picked a model, because that page breaks one configuration down into weights, cache and overhead instead of ranking many |
| [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md) | if the question turned out to be whether your prompt fits the model's window rather than whether the model fits your card |
| [vLLM Server Config Generator](https://www.cloudopstoolkit.com/vllm-server-config-generator.md) | to turn the chosen model into a command, with the flags that decide whether vLLM starts at all |

## Others in AI infrastructure

- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.
- [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md): Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
