# LLM Fine-Tuning Cost Calculator

> Training is the cheap part. Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.

- Canonical page: https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Against a cached prompt

The honest comparison. Few-shot examples are a fixed prefix, so they cost a tenth, and the fine-tune's inference premium never earns the training run back.

```
model: gpt-4o-mini
examples: 500
tokens-per-example: 800
epochs: 3
prompt-tokens: 400
few-shot-tokens: 3000
output-tokens: 200
cache-few-shot: true
requests-per-month: 100000
hosting-per-hour: 0
```

Produces: `FT-NEVER-PAYS-BACK`

### Against an uncached prompt

The same numbers with caching off. The prompting option nearly triples, the fine-tune now saves money, and nothing about the fine-tune changed.

```
model: gpt-4o-mini
examples: 500
tokens-per-example: 800
epochs: 3
prompt-tokens: 400
few-shot-tokens: 3000
output-tokens: 200
cache-few-shot: false
requests-per-month: 100000
hosting-per-hour: 0
```

Produces: `FT-COMPARE-AGAINST-CACHING`

### A deployment billed by the hour

At $1.70 an hour the hosting is over $1,200 a month whether or not anything calls it, which is more than the token cost by a wide margin and appears in no per-token estimate.

```
model: gpt-4o-mini
examples: 500
tokens-per-example: 800
epochs: 3
prompt-tokens: 400
few-shot-tokens: 3000
output-tokens: 200
cache-few-shot: true
requests-per-month: 100000
hosting-per-hour: 1.70
```

Produces: `FT-HOSTING-DOMINATES`

### Twenty examples, eight epochs

A job will run on this. The difference from the base model is inside the variance, and eight passes over twenty examples memorises them rather than generalising.

```
model: gpt-4o-mini
examples: 20
tokens-per-example: 800
epochs: 8
prompt-tokens: 400
few-shot-tokens: 3000
output-tokens: 200
cache-few-shot: true
requests-per-month: 100000
hosting-per-hour: 0
```

Produces: `FT-TOO-FEW-EXAMPLES`

## Common mistakes

### Comparing the training run against the prompt

**Why it goes wrong.** Training is a one-off in the tens of dollars. The fine-tuned inference premium is charged on every request forever, and at any real volume it passes the training cost within days. The comparison is between two ongoing costs, not between a one-off and an ongoing one.

**Instead.** Price a month of each and find the break-even. The training run is a rounding error in that arithmetic.

### Comparing against an uncached few-shot prompt

**Why it goes wrong.** Few-shot examples are a fixed prefix, which is exactly what prompt caching is for, so their real cost is a tenth of the input rate. Pricing them at full rate makes fine-tuning look inevitable, and on most realistic inputs it flips the answer.

**Instead.** Put a cache breakpoint after the example block and price it as a cache read before deciding.

### Leaving hourly hosting out of the estimate

**Why it goes wrong.** A deployment billed by the hour costs the same at zero requests as at ten thousand, and there are 730 hours in a month. It never appears in a per-token estimate because it is not a rate per token.

**Instead.** Add it as a fixed monthly line. If the traffic is bursty, check whether the deployment can be torn down between runs.

### Ignoring that the fine-tune retires with its base snapshot

**Why it goes wrong.** The weights are derived from one version of the base model. When the provider retires it the fine-tune goes with it, and the work is repeated. A payback period longer than the snapshot's remaining life is not a payback.

**Instead.** Keep the training data and the evaluation set in version control so retraining is a pipeline, and budget for it at whatever cadence snapshots are retired.

### Fine-tuning on thirty examples

**Why it goes wrong.** A job will run on ten. The difference between the fine-tune and the base model on a set that small is inside the variance, and what comes out reproduces the examples it saw rather than generalising.

**Instead.** Collect fifty at minimum, hold back a validation split, and count the cost of producing good examples in the comparison. It is usually larger than the training run.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Prompt Caching Planner](https://www.cloudopstoolkit.com/llm-prompt-caching-planner.md) | because the alternative to a fine-tune is a cached prompt, and how well it caches is what decides between them |
| [LLM API Cost Calculator](https://www.cloudopstoolkit.com/llm-api-cost-calculator.md) | to price the base model on its own, without the comparison |

## Others in AI infrastructure

- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Model Cost Comparison](https://www.cloudopstoolkit.com/llm-model-cost-comparison.md): Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.
- [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/llm-vram-calculator.md): Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.
- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
