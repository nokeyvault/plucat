# LLM API Rate Limit Planner

> Which limit you hit first. Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.

- Canonical page: https://www.cloudopstoolkit.com/llm-rate-limit-planner/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Checking the request limit and assuming you fit

**Why it goes wrong.** Three limits are enforced separately and only the smallest matters. A generous request limit means nothing if the token limit permits a fraction of that throughput.

**Instead.** Divide each token limit by the tokens a request uses. The smallest resulting rate is your real ceiling.

### Expecting prompt caching to relieve the rate limit

**Why it goes wrong.** Caching cuts the price of a cached read to a tenth. It does not shrink the prompt, so those tokens count in full against the input limit. A workload caching made affordable can still be throttled.

**Instead.** Budget cost on the cached split and rate limits on total prompt size. They are different numbers.

### Treating a per-minute limit as a per-minute budget

**Why it goes wrong.** Enforcement is continuous, not reset on the minute. Sending a minute's traffic in ten seconds hits the limit even though the average is fine, and that shape comes from concurrency rather than throughput.

**Instead.** Cap concurrency, throttle on `x-ratelimit-remaining`, and honour `retry-after` rather than a fixed backoff.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md) | to read the limits off a real response, because the headers say what your account actually has rather than what the docs list |

## Others in AI infrastructure

- [LLM API Cost Calculator](https://www.cloudopstoolkit.com/llm-api-cost-calculator.md): Calculate LLM API cost from your own token volumes and rates, including cache reads and writes, so the number matches the invoice rather than a guess.
- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.
- [LLM Prompt Caching Planner](https://www.cloudopstoolkit.com/llm-prompt-caching-planner.md): Plan LLM prompt caching breakpoints and get the break-even read count: cache writes cost 1.25x at five minutes and 2x at one hour, reads cost 0.1x.
- [RAG Chunking and Embedding Planner](https://www.cloudopstoolkit.com/rag-chunking-planner.md): Plan RAG chunking: how many chunks a corpus becomes, how much overlap adds to the tokens embedded, and whether the retrieved passages fit your context budget.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
