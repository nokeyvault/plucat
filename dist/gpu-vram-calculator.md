# GPU VRAM Calculator for LLM Inference

> Weights, KV cache and what actually fits. Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.

- Canonical page: https://www.cloudopstoolkit.com/gpu-vram-calculator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### 70B at q4 on one 24 GB card

The most-asked configuration, and it does not fit. The weights alone are 39.8 GiB against 24 GiB of card, so the answer is not close and no amount of KV quantisation reaches it.

```
model: llama-3.1-70b
quant: q4_K_M
kv-quant: fp16
context: 8192
batch: 1
gpu-vram: 24
gpu-count: 1
```

Produces: `VRAM-OVERFLOW`

### 8B at 128k context, where the cache wins

A small model that is nonetheless memory-bound. At 128k tokens the KV cache is several times the size of the quantised weights, so sizing from the model card is sizing for the wrong number.

```
model: llama-3.1-8b
quant: q4_K_M
kv-quant: fp16
context: 131072
batch: 1
gpu-vram: 24
gpu-count: 1
```

Produces: `VRAM-KV-EXCEEDS-WEIGHTS`

### Sixteen GPUs, eight KV heads

Splitting further to gain memory and losing it instead. A KV head cannot be split across two devices, so past eight GPUs the heads are replicated and the cache grows with the GPU count.

```
model: llama-3.1-70b
quant: q4_K_M
kv-quant: fp16
context: 8192
batch: 1
gpu-vram: 80
gpu-count: 16
```

Produces: `VRAM-TP-REPLICATES-KV`

### Six GPUs, which vLLM will refuse

64 attention heads do not divide by 6. Tensor parallelism splits heads across devices, so this fails at startup with an arithmetic error rather than running slowly.

```
model: llama-3.1-70b
quant: q4_K_M
kv-quant: fp16
context: 8192
batch: 1
gpu-vram: 48
gpu-count: 6
```

Produces: `VRAM-TP-INDIVISIBLE`

## Common mistakes

### Multiplying parameters by 0.5 bytes for a 4-bit quantisation

**Why it goes wrong.** GGUF K-quants are mixed precision, so `q4_K_M` averages about 4.85 bits per weight. On a 70B model that is 39.8 GiB rather than 32.9 GiB, and the 7 GiB difference decides whether it fits.

**Instead.** Use the real average for the quantisation you are running. Even `q8_0` is 8.5 bits, because every block of 32 weights carries a 16-bit scale.

### Sizing the KV cache from the attention head count

**Why it goes wrong.** Grouped-query attention shares one K and V across several queries, so the cache is sized by KV heads. Llama 3.1 70B has 64 attention heads and 8 KV heads, so the attention count overstates the cache eightfold.

**Instead.** Use `num_key_value_heads` from the model's config, not `num_attention_heads`.

### Budgeting the weights and treating the cache as a rounding error

**Why it goes wrong.** The KV cache is linear in context length and in concurrent sequences, while the weights are fixed. At 128k context an 8B model needs several times more memory for its cache than for its weights.

**Instead.** Budget at the context and concurrency you intend to serve, not at the default. Quantising the cache to `q8_0` halves it and is usually the cheapest lever.

### Assuming another GPU always buys more usable memory

**Why it goes wrong.** Tensor parallelism needs the attention head count to divide by the GPU count, and a KV head cannot be split at all. With more GPUs than KV heads the heads are replicated and the total cache grows rather than shrinking.

**Instead.** Keep the tensor-parallel size at or below the KV head count and use pipeline parallelism above it.

### Filling the card to the last gigabyte

**Why it goes wrong.** vLLM reserves a fraction of the device up front through `gpu_memory_utilization`, which defaults to 0.9, and a long prefill allocates activation buffers this arithmetic does not model.

**Instead.** Leave a real margin. A plan that needs the final 5% of the card will not start under default settings.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md) | if the question is whether a prompt fits the model's context window rather than whether the model fits your card |
| [vLLM Server Config Generator](https://www.cloudopstoolkit.com/vllm-server-config-generator.md) | to turn the same arithmetic into a command, with the flags that decide whether vLLM starts at all |
| [Ollama Modelfile Generator](https://www.cloudopstoolkit.com/ollama-modelfile-generator.md) | if you run it through Ollama, because raising num_ctx is what pushes a model off the GPU and it keeps serving from the CPU rather than failing |

## Others in AI infrastructure

- [LLM Model Cost Comparison](https://www.cloudopstoolkit.com/llm-model-cost-comparison.md): Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.
- [Vector Database Sizing Calculator](https://www.cloudopstoolkit.com/vector-database-sizing-calculator.md): Size a vector collection: raw vectors, the HNSW or IVF index, payload, replicas and the build peak. Quantisation shrinks the vectors and not the graph.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
