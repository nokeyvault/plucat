# LLM SSE Stream Decoder

> Reassemble the message from the wire. Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.

- Canonical page: https://www.cloudopstoolkit.com/llm-sse-stream-decoder/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An answer that was cut off

The text reads as finished and the stop reason says otherwise, which is the only place that fact appears

```
event: message_start
data: {"type":"message_start","message":{"model":"claude-opus-5"}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"The three main causes are"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}

event: message_stop
data: {"type":"message_stop"}
```

Produces: `LLM-SSE-INCOMPLETE`

### A tool call cut off mid-argument

Tool input arrives as partial_json fragments, and an incomplete concatenation is what a dropped stream looks like

```
event: message_start
data: {"type":"message_start","message":{"model":"claude-opus-5"}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"get_weather","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"loc"}}
```

Produces: `LLM-SSE-TOOL-JSON-INCOMPLETE`

### The cached usage split

input_tokens is the uncached remainder, so reading it alone under-reports the prompt by however well the cache is working

```
event: message_start
data: {"type":"message_start","message":{"model":"claude-opus-5","usage":{"input_tokens":120,"cache_read_input_tokens":18400,"cache_creation_input_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}

event: message_stop
data: {"type":"message_stop"}
```

Produces: `LLM-SSE-USAGE-SPLIT`

## Common mistakes

### Reading the text and ignoring the stop reason

**Why it goes wrong.** `max_tokens`, `refusal` and `pause_turn` all produce readable text that is not a finished answer, and nothing in the text says so. Only `end_turn` means the model was done.

**Instead.** Branch on the stop reason before you use the content. It arrives on `message_delta`, not on `message_stop`.

### Parsing each `input_json_delta` as it arrives

**Why it goes wrong.** The fragments are slices of one JSON document and are individually meaningless. This fails on the first tool call with more than a few characters of argument, and looks like the model emitting invalid JSON.

**Instead.** Accumulate every `partial_json` for the block and parse once, after `content_block_stop`.

### Treating `input_tokens` as the prompt size

**Why it goes wrong.** With caching on it is the uncached remainder only. The full prompt is that plus `cache_creation_input_tokens` plus `cache_read_input_tokens`, so the better your caching, the more wrong the number.

**Instead.** Sum all three.

## Others in AI infrastructure

- [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md): Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
