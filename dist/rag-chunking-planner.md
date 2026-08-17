# RAG Chunking and Embedding Planner

> Overlap costs more than it looks. Plan RAG chunking: how many chunks a corpus becomes, how much overlap adds to the tokens embedded, and whether the retrieved passages fit your context budget.

- Canonical page: https://www.cloudopstoolkit.com/rag-chunking-planner/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Half the tokens are overlap

A 256 token overlap on a 512 token chunk halves the stride, so you embed roughly twice the corpus. The cost is paid on every chunk and again in full on every re-index.

```
documents: 10000
tokens-per-document: 2000
chunk-size: 512
overlap: 256
top-k: 3
context-budget: 8000
model: text-embedding-3-small
```

Produces: `RAG-OVERLAP-COST`

### Chunks that will not fit the prompt

The embedding model accepts 8,000 tokens happily. Five 2,000 token chunks then need 10,000 tokens of context, and the truncation happens at request time rather than at ingestion.

```
documents: 5000
tokens-per-document: 20000
chunk-size: 2000
overlap: 200
top-k: 5
context-budget: 8000
model: text-embedding-3-small
```

Produces: `RAG-RETRIEVAL-OVER-BUDGET`

### A chunk over the embedding model's limit

Cohere's embed-english-v3.0 takes 512 tokens. A larger chunk is rejected by the API rather than truncated, so the ingestion run fails partway and leaves the index half built.

```
documents: 1000
tokens-per-document: 4000
chunk-size: 1024
overlap: 128
top-k: 3
context-budget: 8000
model: cohere-embed-v3
```

Produces: `RAG-CHUNK-OVER-MODEL-LIMIT`

### No overlap at all

A passage spanning a boundary is split, and neither half holds the whole answer. This presents as the model being unable to answer a question whose answer is definitely in the corpus.

```
documents: 10000
tokens-per-document: 2000
chunk-size: 512
overlap: 0
top-k: 5
context-budget: 8000
model: text-embedding-3-small
```

Produces: `RAG-NO-OVERLAP`

## Common mistakes

### Treating overlap as a percentage added to the corpus

**Why it goes wrong.** The window advances by size minus overlap, so the stride divides the corpus. 512 with 128 of overlap embeds a third more tokens, not a quarter more, and it is paid again on every full re-index.

**Instead.** Compute from the stride. Split on structure so boundaries fall between paragraphs, which needs far less overlap than a fixed window.

### Sizing chunks against the embedding model's input limit

**Why it goes wrong.** A model with an 8,000 token window will embed 8,000 token chunks happily. Retrieving five of them then needs 40,000 tokens of context, and the truncation happens at request time.

**Instead.** Size against the context you reserved for retrieved text, divided by how many chunks you retrieve.

### Chunking with no overlap at all

**Why it goes wrong.** A passage spanning a boundary is split, and neither half contains the whole answer, so neither retrieves well. It presents as the model being unable to answer a question whose answer is definitely in the corpus.

**Instead.** Ten to twenty percent of the chunk size, or split on structure.

### Budgeting the vectors and forgetting the index

**Why it goes wrong.** An HNSW graph adds a neighbour list per node, and the working set has to be resident in memory for queries to be fast rather than merely correct.

**Instead.** Budget both. float16 halves the vectors and product quantisation cuts further, both at a recall cost worth measuring.

### Estimating tokens per document from the character count

**Why it goes wrong.** Characters divided by four is off by up to 69% on real content, and the whole plan is built on that one number.

**Instead.** Measure it with a real tokenizer. The token counter on this site does it in your browser.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Token Counter](https://www.cloudopstoolkit.com/llm-token-counter.md) | to measure the tokens per document exactly, because characters divided by four is off by up to 69% on real content |
| [Vector Database Sizing Calculator](https://www.cloudopstoolkit.com/vector-database-sizing-calculator.md) | to turn that chunk count into the memory the index needs, where the graph does not shrink when the vectors do |

## Others in AI infrastructure

- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.
- [LLM Prompt Caching Planner](https://www.cloudopstoolkit.com/llm-prompt-caching-planner.md): Plan LLM prompt caching breakpoints and get the break-even read count: cache writes cost 1.25x at five minutes and 2x at one hour, reads cost 0.1x.
- [LLM API Rate Limit Planner](https://www.cloudopstoolkit.com/llm-rate-limit-planner.md): Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.
- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
