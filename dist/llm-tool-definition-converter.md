# LLM Tool Definition Converter

> Anthropic, OpenAI and MCP, both ways. Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.

- Canonical page: https://www.cloudopstoolkit.com/llm-tool-definition-converter/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### MCP annotations have nowhere to go

readOnlyHint and its siblings are how a client decides what needs confirmation, and no other format has them

```
to: anthropic
{
  "name": "delete_file",
  "description": "Delete a file. Use this when the user asks to remove one.",
  "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } } },
  "annotations": { "destructiveHint": true, "idempotentHint": false }
}
```

Produces: `LLM-TOOL-ANNOTATIONS-LOST`

### strict without the conditions it requires

Strict mode needs additionalProperties: false on every object, and the request is rejected rather than the call

```
to: openai
{
  "name": "book",
  "description": "Book a seat. Call this once the user confirms.",
  "strict": true,
  "input_schema": {
    "type": "object",
    "properties": { "seat": { "type": "string" } },
    "required": ["seat"]
  }
}
```

Produces: `LLM-TOOL-STRICT-ADDITIONAL`

## Common mistakes

### Assuming the formats differ only in nesting

**Why it goes wrong.** The envelope is a rename, and the guarantees are not portable. MCP annotations and `outputSchema` have no equivalent elsewhere, and `strict` has no equivalent in MCP.

**Instead.** Check what was dropped after converting, and carry the missing metadata yourself if the calling side depends on it.

### Setting `strict: true` on an existing schema

**Why it goes wrong.** Strict mode also requires `additionalProperties: false` on every object and every property listed in `required`. The flag alone turns a working schema into a rejected request.

**Instead.** Add both conditions, then check the schema with the strict mode checker before shipping.

### Expecting the schema to behave the same after conversion

**Why it goes wrong.** The JSON Schema is passed through byte for byte. What differs between the targets is which keywords each one enforces, and that is not visible in the document.

**Instead.** Convert the envelope here, then validate the schema against the target's actual subset.

## Others in AI infrastructure

- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.
- [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md): Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
