# LLM Rate Limit Header Decoder

> Which bucket actually 429s. Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.

- Canonical page: https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Requests to spare, tokens nearly gone

95% of the request budget left and 0.6% of the input token budget, which is why a 429 arrives looking unexplained

```
anthropic-ratelimit-requests-limit: 1000
anthropic-ratelimit-requests-remaining: 950
anthropic-ratelimit-requests-reset: 2026-08-17T15:01:00Z
anthropic-ratelimit-input-tokens-limit: 200000
anthropic-ratelimit-input-tokens-remaining: 1200
anthropic-ratelimit-input-tokens-reset: 2026-08-17T15:00:30Z
```

Produces: `RL-BUCKET-NEARLY-EMPTY`

### OpenAI's relative reset

1m30s is a duration, and code written for Anthropic's timestamp gets NaN from it rather than an error

```
x-ratelimit-limit-requests: 5000
x-ratelimit-remaining-requests: 4999
x-ratelimit-reset-requests: 12ms
x-ratelimit-limit-tokens: 160000
x-ratelimit-remaining-tokens: 158000
x-ratelimit-reset-tokens: 1m30s
```

Produces: `RL-RESET-IS-DURATION`

### A 429 with retry-after

The provider has already answered the only question worth asking, and it beats any arithmetic on the reset fields

```
HTTP/1.1 429 Too Many Requests
retry-after: 26
anthropic-ratelimit-input-tokens-limit: 200000
anthropic-ratelimit-input-tokens-remaining: 0
anthropic-ratelimit-input-tokens-reset: 2026-08-17T15:00:30Z
```

Produces: `RL-RETRY-AFTER`

## Common mistakes

### Watching the request bucket

**Why it goes wrong.** Requests, input tokens and output tokens meter separately, and on a token-metered API the request count is almost never the binding one. A long prompt spends the input token bucket many times faster, which is why a 429 so often arrives with request quota apparently to spare.

**Instead.** Track every bucket and pace against whichever is closest to empty as a fraction of its limit, not as a raw number.

### Parsing the reset field the same way for both providers

**Why it goes wrong.** Anthropic sends an absolute RFC 3339 timestamp and OpenAI sends a relative duration such as `6ms` or `1m30s`. Neither wrong parse throws: `Date.parse("6ms")` is NaN and `parseInt` on a timestamp gives the year, so one path waits forever and the other retries immediately into another 429.

**Instead.** Detect the shape before parsing. A leading digit followed by a unit suffix is a duration; anything with a `T` and a `Z` is a timestamp.

### Computing a backoff when `retry-after` is present

**Why it goes wrong.** On a 429 the provider is telling you exactly how long to wait, and arithmetic on the reset fields cannot beat it. Retrying sooner is what turns a brief limit into a sustained one.

**Instead.** Honour `retry-after` first, add jitter so a fleet does not all return at the same instant, and fall back to the reset fields only when it is absent.

### Comparing an absolute reset against the local clock

**Why it goes wrong.** The bucket refills on the server's clock. A machine a few seconds fast computes a shorter wait than the server intended and retries into the limit it was waiting out.

**Instead.** Use the response's own `Date` header as the reference point. It is the server's clock, delivered with the number you are comparing against.

## Related, and why

| Tool | Why |
|---|---|
| [LLM API Rate Limit Planner](https://www.cloudopstoolkit.com/llm-rate-limit-planner.md) | to work out the throughput those limits allow, rather than reading a single response's remaining counts |

## Others in AI infrastructure

- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
