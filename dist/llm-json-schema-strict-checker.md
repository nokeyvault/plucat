# LLM JSON Schema Strict Mode Checker

> What structured output will refuse. Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.

- Canonical page: https://www.cloudopstoolkit.com/llm-json-schema-strict-checker/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The two most common rejections

additionalProperties: false is required on every object, and every property must appear in required

```
{
  "type": "object",
  "properties": {
    "city": { "type": "string", "description": "City name." },
    "units": { "type": "string", "description": "Units." }
  },
  "required": ["city"]
}
```

Produces: `LLM-STRICT-ADDITIONAL-PROPERTIES`

### A bound that is refused rather than ignored

The same keyword is silently dropped in a non-strict request and rejects the request outright in a strict one

```
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "days": { "type": "integer", "description": "How many days.", "maximum": 14 }
  },
  "required": ["days"]
}
```

Produces: `LLM-STRICT-REJECTED-KEYWORDS`

### Recursion cannot be compiled

A self-reference has no bounded shape, so there is no grammar to build from it

```
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "name": { "type": "string", "description": "This node." },
    "child": { "$ref": "#" }
  },
  "required": ["name", "child"]
}
```

Produces: `LLM-STRICT-RECURSIVE`

## Common mistakes

### Putting `additionalProperties: false` on the root only

**Why it goes wrong.** Strict mode requires it on every object, including ones nested inside `properties`, `items` and each `anyOf` branch. A schema with it at the top looks compliant and is rejected.

**Instead.** Add it to each object schema. This is the single most common rejection.

### Leaving optional properties out of `required`

**Why it goes wrong.** Strict mode has no concept of an optional property, so a property missing from `required` is a schema error rather than an optional field.

**Instead.** List every property in `required`, and express optionality by giving the value an `anyOf` with a null branch.

### Keeping `minimum`, `pattern` or `maxLength` because they are harmless

**Why it goes wrong.** They are harmless in a non-strict request, where they are ignored. In a strict one they are refused, so the same schema works in one mode and fails in the other.

**Instead.** Remove them and enforce after parsing. Put the constraint in the description, which does influence generation.

## Others in AI infrastructure

- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md): Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
