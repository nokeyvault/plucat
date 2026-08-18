# LLM Model Cost Comparison

> Two models, one workload, your rates. Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.

- Canonical page: https://www.cloudopstoolkit.com/llm-model-cost-comparison/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Applying one model's measured token counts to another model's rates

**Why it goes wrong.** A cheaper model usually needs more tokens for the same task: more retries, longer reasoning, more tool calls to reach the same answer. Pricing one measurement against both rate cards systematically flatters the cheaper side, sometimes by more than the rate difference itself.

**Instead.** Run both models over the same sample of real work, measure each, then price each against its own rates. A ratio from one measurement is a hypothesis.

### Comparing on the input rate

**Why it goes wrong.** Output is priced several times higher almost everywhere, so on a typical workload the output rate decides the ranking and the input rate is a rounding difference. It also means prompt caching, which only touches input, will not reorder the two.

**Instead.** Compare on output first. Treat input-side optimisation as secondary unless your workload is genuinely prompt-heavy and answer-light.

### Treating a cheaper model with a smaller context window as a substitute

**Why it goes wrong.** Cost per request is irrelevant for a request that cannot be made. The same applies to the per-response output ceiling, which is a separate and much smaller limit than the window.

**Instead.** Check your longest prompt against the smaller window and your longest expected answer against the smaller output cap before this is a choice at all.

## Others in AI infrastructure

- [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md): Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.
- [LLM API Cost Calculator](https://www.cloudopstoolkit.com/llm-api-cost-calculator.md): Calculate LLM API cost from your own token volumes and rates, including cache reads and writes, so the number matches the invoice rather than a guess.
- [vLLM Server Config Generator](https://www.cloudopstoolkit.com/vllm-server-config-generator.md): Build a vllm serve command and check the KV cache arithmetic: whether max-model-len fits, how many sequences really run, and where tensor parallelism breaks.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
