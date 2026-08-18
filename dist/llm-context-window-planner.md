# LLM Context Window Planner

> Where the budget runs out. Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.

- Canonical page: https://www.cloudopstoolkit.com/llm-context-window-planner/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Sizing the prompt against the context window and stopping there

**Why it goes wrong.** `max_tokens` reserves space in the same window. A prompt that fits alone overflows once the answer's budget is added, and the failure is a rejected request or a response that stops mid-sentence.

**Instead.** Budget prompt plus `max_tokens` against the window, not the prompt alone.

### Setting `max_tokens` from the expected answer length with thinking on

**Why it goes wrong.** Reasoning tokens are output tokens and count against the same cap. On a hard task they can consume the whole budget, producing a response that hit the limit having said nothing readable.

**Instead.** Several times the expected answer on demanding work, and branch on the stop reason so truncation is detected.

### Treating a comfortable margin as settled

**Why it goes wrong.** History grows every turn without anyone deciding it should. A margin that looks fine at turn three is gone by turn thirty, and nothing prompts you to look.

**Instead.** Decide the eviction strategy now, before you need it: compaction, clearing old tool results, or your own truncation.

## Related, and why

| Tool | Why |
|---|---|
| [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md) | if you are running the model yourself, because the limit there is the card's memory rather than the model's window |
| [What LLM Can I Run on My GPU](https://www.cloudopstoolkit.com/what-llm-can-i-run.md) | if you have not chosen a model yet, because that page starts from the hardware and ranks what fits on it |
| [LLM Token Counter](https://www.cloudopstoolkit.com/llm-token-counter.md) | if you do not have the token counts yet, because this page takes them as input and will not guess at them |

## Others in AI infrastructure

- [LLM Prompt Caching Planner](https://www.cloudopstoolkit.com/llm-prompt-caching-planner.md): Plan LLM prompt caching breakpoints and get the break-even read count: cache writes cost 1.25x at five minutes and 2x at one hour, reads cost 0.1x.
- [LLM API Rate Limit Planner](https://www.cloudopstoolkit.com/llm-rate-limit-planner.md): Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.
- [RAG Chunking and Embedding Planner](https://www.cloudopstoolkit.com/rag-chunking-planner.md): Plan RAG chunking: how many chunks a corpus becomes, how much overlap adds to the tokens embedded, and whether the retrieved passages fit your context budget.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
