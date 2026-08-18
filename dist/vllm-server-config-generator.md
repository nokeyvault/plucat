# vLLM Server Config Generator

> Whether it will actually start. Build a vllm serve command and check the KV cache arithmetic: whether max-model-len fits, how many sequences really run, and where tensor parallelism breaks.

- Canonical page: https://www.cloudopstoolkit.com/vllm-server-config-generator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### 8B on one H100

The comfortable case. 15 GiB of weights against a 72 GiB budget leaves 57 GiB of KV cache, which is 57 sequences at 8k or one at 467k.

```
model: llama-3.1-8b
gpu-count: 1
gpu-vram: 80
max-model-len: 8192
max-num-seqs: 256
gpu-memory-utilization: 0.9
quant: fp16
kv-dtype: auto
prefix-caching: true
host: 127.0.0.1
port: 8000
```

Produces: `VLLM-CONCURRENCY-CAPPED`

### 70B on one card, which cannot work

131 GiB of weights against a 72 GiB budget. There is no KV cache to allocate because the model does not fit, and lowering max-model-len cannot help.

```
model: llama-3.1-70b
gpu-count: 1
gpu-vram: 80
max-model-len: 8192
max-num-seqs: 256
gpu-memory-utilization: 0.9
quant: fp16
kv-dtype: auto
prefix-caching: true
host: 127.0.0.1
port: 8000
```

Produces: `VLLM-WEIGHTS-DO-NOT-FIT`

### A tensor-parallel size that will not start

Three GPUs does not divide Llama 3.1's 32 attention heads. vLLM refuses, and the constraint is a property of the model rather than of the hardware.

```
model: llama-3.1-8b
gpu-count: 3
gpu-vram: 24
max-model-len: 8192
max-num-seqs: 64
gpu-memory-utilization: 0.9
quant: fp16
kv-dtype: auto
prefix-caching: true
host: 127.0.0.1
port: 8000
```

Produces: `VLLM-TP-NOT-DIVISOR`

### More GPUs, less usable cache

Sixteen GPUs against eight KV heads means the heads are replicated, so the total KV cache doubles. Adding a card can leave less context per card than before.

```
model: llama-3.1-8b
gpu-count: 16
gpu-vram: 24
max-model-len: 8192
max-num-seqs: 64
gpu-memory-utilization: 0.9
quant: fp16
kv-dtype: auto
prefix-caching: true
host: 127.0.0.1
port: 8000
```

Produces: `VLLM-KV-HEAD-REPLICATION`

## Common mistakes

### Lowering `--max-model-len` because the error named it

**Why it goes wrong.** The refusal to allocate a KV cache has three terms: the memory fraction, the weights and the context. The message names only the last one, so the fix people reach for is the one that costs the most capability.

**Instead.** Work out which term has room. Raising gpu-memory-utilization, quantising the weights or adding a GPU all fix the same error without shortening the context.

### Sizing the KV cache from the attention head count

**Why it goes wrong.** Every current model uses grouped-query attention, so the cache is sized by KV heads. On Llama 3.1 that is 8 against 64 attention heads, so the estimate comes out eight times too large and a configuration that fits looks impossible.

**Instead.** Use kv_heads from the model's config.json. The eightfold difference is the whole reason the number surprises people in both directions.

### Reading `--max-num-seqs` as the concurrency you get

**Why it goes wrong.** It is a ceiling. A request only runs when there are free KV blocks, so the real limit is the cache size. Leaving it at 256 on a card whose cache holds four full-length sequences does not fail, it queues.

**Instead.** Compute how many sequences the cache holds at your max-model-len and treat that as the floor. Shorter requests use fewer blocks, so the real number sits above it.

### Raising `--gpu-memory-utilization` to use the free memory

**Why it goes wrong.** The fraction is of TOTAL card memory, not free memory, and vLLM preallocates it. At 0.95 anything else on the card is competing for the remainder, and the failure is an out of memory error mid-request rather than at startup.

**Instead.** Leave it at 0.90 unless the card is doing nothing else. The CUDA context sits outside this fraction either way.

### Adding GPUs to get more KV cache

**Why it goes wrong.** A KV head cannot be split across devices, so past the KV head count the heads are replicated and the total cache grows rather than the usable cache. Going from 8 GPUs to 16 on a model with 8 KV heads doubles the cache demand.

**Instead.** Keep tensor-parallel-size at or below the KV head count and use pipeline parallelism beyond it. Also check the size divides the attention head count, or vLLM refuses to start.

## Related, and why

| Tool | Why |
|---|---|
| [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md) | for the same arithmetic without the command, including quantisation options vLLM does not serve |
| [What LLM Can I Run on My GPU](https://www.cloudopstoolkit.com/what-llm-can-i-run.md) | to pick the model first, because this page assumes you already know which one you are serving |
| [LiteLLM Proxy Config Generator](https://www.cloudopstoolkit.com/litellm-config-generator.md) | to put a proxy in front of it, which is what gives clients one endpoint and an alias instead of a repository path |

## Others in AI infrastructure

- [Ollama Modelfile Generator](https://www.cloudopstoolkit.com/ollama-modelfile-generator.md): Generate an Ollama Modelfile with num_ctx set deliberately, plus the server variables that decide the rest, including the one that divides context between requests.
- [LLM Model Cost Comparison](https://www.cloudopstoolkit.com/llm-model-cost-comparison.md): Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.
- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
