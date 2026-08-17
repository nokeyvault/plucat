# LLM API Cost Calculator

> The number that matches the invoice. Calculate LLM API cost from your own token volumes and rates, including cache reads and writes, so the number matches the invoice rather than a guess.

- Canonical page: https://www.cloudopstoolkit.com/llm-api-cost-calculator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Multiplying `input_tokens` by the input rate

**Why it goes wrong.** With caching on that field is the uncached remainder, not the prompt. A dashboard built on it under-reports by exactly as much as the cache is working.

**Instead.** Add `cache_creation_input_tokens` and `cache_read_input_tokens` before multiplying, at their own rates.

### Trying to cut an output-dominated bill with prompt caching

**Why it goes wrong.** Caching touches input only, and output is priced several times higher. On a workload dominated by output it changes nothing measurable.

**Instead.** Ask for less: a conciseness instruction or a lower effort level. Trim the prompt when input dominates, not before.

### Pricing against a published rate table

**Why it goes wrong.** Rates change, introductory pricing expires, and negotiated or partner-platform rates differ from list. A forecast built on someone else's table drifts from the invoice with nothing to signal it.

**Instead.** Use the rates on your own invoice. This tool takes them as input for exactly that reason.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md) | to compare that base model cost against a fine-tune, where the inference premium matters more than the training run |
| [LiteLLM Proxy Config Generator](https://www.cloudopstoolkit.com/litellm-config-generator.md) | if the calls go through a proxy, because that is where the model behind an alias is chosen |

## Others in AI infrastructure

- [LLM API Rate Limit Planner](https://www.cloudopstoolkit.com/llm-rate-limit-planner.md): Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Model Cost Comparison](https://www.cloudopstoolkit.com/llm-model-cost-comparison.md): Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.
- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
