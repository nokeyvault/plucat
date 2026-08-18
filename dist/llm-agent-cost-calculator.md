# LLM Agent Loop Cost Calculator

> Turn 20 pays for turns 1 to 19. Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.

- Canonical page: https://www.cloudopstoolkit.com/llm-agent-cost-calculator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Twenty turns, no caching

566,000 input tokens to produce 8,000 of output, because turn 20 carries turns 1 to 19 with it. A cost-per-turn estimate says 110,000.

```
model: claude-sonnet-5
turns: 20
runs-per-day: 100
system-tokens: 2000
tool-definition-tokens: 3000
user-tokens: 500
output-tokens: 400
tool-result-tokens: 2000
cache: none
seconds-between-turns: 5
```

Produces: `AGENT-NO-CACHE`

### The same run with caching on

The resent prefix is charged at a tenth and only the increment is written, which takes the same run to under a quarter of the price. The token counts do not change at all.

```
model: claude-sonnet-5
turns: 20
runs-per-day: 100
system-tokens: 2000
tool-definition-tokens: 3000
user-tokens: 500
output-tokens: 400
tool-result-tokens: 2000
cache: 5m
seconds-between-turns: 5
```

### An agent with a person in the loop

Ten minutes between turns is longer than the five minute cache lives, so every request writes its whole prefix at the premium and reads none of it back. Caching here costs more than not caching.

```
model: claude-sonnet-5
turns: 20
runs-per-day: 100
system-tokens: 2000
tool-definition-tokens: 3000
user-tokens: 500
output-tokens: 400
tool-result-tokens: 2000
cache: 5m
seconds-between-turns: 600
```

Produces: `AGENT-CACHE-EXPIRED`

### A run that outgrows the window

Two hundred turns against a 200,000 token window. The loop does not slow down as it approaches the limit, it is rejected at about turn 82 with every turn before it already paid for.

```
model: claude-haiku-4-5
turns: 200
runs-per-day: 10
system-tokens: 2000
tool-definition-tokens: 3000
user-tokens: 500
output-tokens: 400
tool-result-tokens: 2000
cache: 5m
seconds-between-turns: 5
```

Produces: `AGENT-CONTEXT-OVERFLOW`

## Common mistakes

### Estimating cost as turns times the cost of a turn

**Why it goes wrong.** Every request carries the whole conversation, so the input over T turns is the fixed prefix T times plus the increment times T(T-1)/2. At twenty turns the resent history is around 90% of the input tokens, and a linear estimate is off by a factor of five.

**Instead.** Cap the loop, and attack the increment rather than the turn count, because the increment is the term that is squared.

### Optimising the system prompt before the tool results

**Why it goes wrong.** The system prompt is a constant charged once per turn. A tool result is charged once for every turn that follows it, so a token added at turn 3 of 30 is paid for 27 more times. The tool results are usually ten to a hundred times larger to begin with.

**Instead.** Truncate and paginate tool output first, with an explicit marker so the model knows there is more. Halving it roughly halves the quadratic term.

### Enabling prompt caching on an agent that waits for a person

**Why it goes wrong.** The default cache lives five minutes. A loop with a human between turns writes the whole prefix at the write premium on every request and reads none of it back, which costs more than not caching at all.

**Instead.** Use the one hour cache for an interactive agent, or turn caching off. Which one wins depends on how many turns follow the pause.

### Handling the context limit as a slow degradation

**Why it goes wrong.** It is not one. The request is rejected outright, partway through whatever the agent was doing, after the money for every earlier turn has been spent. Long runs are disproportionately the ones already going badly.

**Instead.** Track the running total and compact before the limit: summarise older turns, or drop tool results while keeping the calls that produced them.

### Exposing every tool the platform has

**Why it goes wrong.** Each tool's schema and description is resent on every request whether or not it is called. Forty tools where the run uses four is forty definitions paid for on every turn.

**Instead.** Cache the definitions, then narrow the set to what this agent needs. It usually improves tool selection as well as the bill.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Prompt Caching Planner](https://www.cloudopstoolkit.com/llm-prompt-caching-planner.md) | to work out where the breakpoints go, since caching is what turns the quadratic term from expensive into affordable |
| [LLM Token Counter](https://www.cloudopstoolkit.com/llm-token-counter.md) | to count the system prompt and tool definitions exactly, because the fixed part is multiplied by every turn |

## Others in AI infrastructure

- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.
- [LLM API Cost Calculator](https://www.cloudopstoolkit.com/llm-api-cost-calculator.md): Calculate LLM API cost from your own token volumes and rates, including cache reads and writes, so the number matches the invoice rather than a guess.
- [LLM Model Cost Comparison](https://www.cloudopstoolkit.com/llm-model-cost-comparison.md): Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.
- [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md): Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.
- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
