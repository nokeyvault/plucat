# Ollama Modelfile Generator

> num_ctx is not the model's context. Generate an Ollama Modelfile with num_ctx set deliberately, plus the server variables that decide the rest, including the one that divides context between requests.

- Canonical page: https://www.cloudopstoolkit.com/ollama-modelfile-generator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### The default, on a 128k model

The model card says 131,072 and Ollama gives you 4,096. Everything past it is dropped from the front of the prompt, which is where the system prompt lives.

```
base: llama3.1:8b
model-context-limit: 131072
num-ctx: 4096
num-predict: -1
temperature: 0.7
top-p: 0.9
repeat-penalty: 1.1
num-parallel: 1
keep-alive: 5m
host: 127.0.0.1
```

Produces: `OLLAMA-DEFAULT-CTX`

### Fixed the context, then broke it again

16k of context and four parallel requests is 4k each. The context is allocated once and divided between the slots, and both settings look correct on their own.

```
base: llama3.1:8b
model-context-limit: 131072
num-ctx: 16384
num-predict: -1
temperature: 0.7
top-p: 0.9
repeat-penalty: 1.1
num-parallel: 4
keep-alive: 5m
host: 127.0.0.1
```

Produces: `OLLAMA-PARALLEL-DIVIDES-CTX`

### An unauthenticated API on every interface

Ollama has no authentication and no key to set. Bound to 0.0.0.0 anyone on the network can run inference, pull models onto your disk, and delete the ones you have.

```
base: llama3.1:8b
model-context-limit: 131072
num-ctx: 8192
num-predict: -1
temperature: 0.7
top-p: 0.9
repeat-penalty: 1.1
num-parallel: 1
keep-alive: 5m
host: 0.0.0.0
```

Produces: `OLLAMA-EXPOSED`

### A context large enough to fall off the GPU

The KV cache is allocated up front. When the model plus the cache stop fitting, Ollama moves layers to the CPU and keeps serving an order of magnitude slower with nothing in the output to say so.

```
base: llama3.1:70b
model-context-limit: 131072
num-ctx: 65536
num-predict: -1
temperature: 0.7
top-p: 0.9
repeat-penalty: 1.1
num-parallel: 1
keep-alive: 5m
host: 127.0.0.1
```

Produces: `OLLAMA-CTX-MEMORY`

## Common mistakes

### Assuming Ollama uses the model's context length

**Why it goes wrong.** It uses its own default, which is far below what any current model supports, and everything past it is dropped from the FRONT of the prompt. No error, no warning, nothing in the response. The system prompt is what disappears first, so the model stops following instructions it was never shown.

**Instead.** Set `PARAMETER num_ctx` explicitly to what you need. `ollama show <model>` prints the value actually in effect.

### Raising OLLAMA_NUM_PARALLEL without raising num_ctx

**Why it goes wrong.** The context is allocated once and DIVIDED between the concurrent slots, so four parallel requests each get a quarter. Both settings look correct on their own and the truncation is the same silent one.

**Instead.** Multiply num_ctx by the parallelism, then check the memory that costs before committing to it.

### Raising num_ctx until the model gets slow

**Why it goes wrong.** When the model plus the KV cache stop fitting in VRAM, Ollama does not fail. It moves layers to the CPU and keeps serving an order of magnitude slower, with nothing in the output to say so.

**Instead.** Run `ollama ps` after loading and read the GPU and CPU split. Anything other than 100% GPU is the answer to why it got slow.

### Binding OLLAMA_HOST to 0.0.0.0

**Why it goes wrong.** Ollama has no authentication at all, and there is no key to set. On every interface it lets anyone on the network run inference on your GPU, pull models onto your disk and delete the ones you have.

**Instead.** Keep it on 127.0.0.1 and put a reverse proxy in front if it has to be reachable. The network is the only control there is.

### Treating temperature 0 as reproducible

**Why it goes wrong.** It makes sampling greedy, which removes one source of variation. GPU floating point non-determinism, batching effects and any change in surrounding context still move the output.

**Instead.** Use it for consistency rather than reproducibility, and pin the model tag: a bare tag follows the registry and moves under you.

## Related, and why

| Tool | Why |
|---|---|
| [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/gpu-vram-calculator.md) | before raising num_ctx, because when the model and the cache stop fitting Ollama moves layers to the CPU rather than failing |

## Others in AI infrastructure

- [LiteLLM Proxy Config Generator](https://www.cloudopstoolkit.com/litellm-config-generator.md): Generate a LiteLLM config.yaml with the provider prefix that routes the request, keys as environment variable names, and a load-balanced deployment group.
- [vLLM Server Config Generator](https://www.cloudopstoolkit.com/vllm-server-config-generator.md): Build a vllm serve command and check the KV cache arithmetic: whether max-model-len fits, how many sequences really run, and where tensor parallelism breaks.
- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
