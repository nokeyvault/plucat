# LLM Prompt Caching Planner

> Where to put the breakpoint. Plan LLM prompt caching breakpoints and get the break-even read count: cache writes cost 1.25x at five minutes and 2x at one hour, reads cost 0.1x.

- Canonical page: https://www.cloudopstoolkit.com/llm-prompt-caching-planner/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Caching a prefix that is read once

**Why it goes wrong.** A write costs 1.25x the input rate at five minutes and 2x at one hour, against 1x for sending it uncached. Below the break-even, caching is a cost.

**Instead.** Cache what is read at least twice on the five minute TTL, three times on the hour.

### Assuming a prompt caches because you set `cache_control`

**Why it goes wrong.** A prefix under the model's minimum is silently not cached. No error, no warning, and the cache-creation count comes back zero. The minimum ranges from 512 to 4096 tokens and is not lower on newer models as a rule.

**Instead.** Check the minimum for your specific model, and verify with `cache_read_input_tokens` on a real response.

### Interpolating anything dynamic into the system prompt

**Why it goes wrong.** Caching is a prefix match, and the render order is tools, then system, then messages. A timestamp, a user id or an unsorted JSON serialization near the front invalidates everything after it, on every request.

**Instead.** Stable content first, volatile content after the last breakpoint. Inject per-request context as a later message.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md) | if the prompt being cached is an agent's conversation, because that grows with the square of the turn count |
| [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md) | if the alternative on the table is a fine-tune, because how well the prompt caches is what decides between them |

## Others in AI infrastructure

- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.
- [LLM API Rate Limit Planner](https://www.cloudopstoolkit.com/llm-rate-limit-planner.md): Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.
- [RAG Chunking and Embedding Planner](https://www.cloudopstoolkit.com/rag-chunking-planner.md): Plan RAG chunking: how many chunks a corpus becomes, how much overlap adds to the tokens embedded, and whether the retrieved passages fit your context budget.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
