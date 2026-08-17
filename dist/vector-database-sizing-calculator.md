# Vector Database Sizing Calculator

> The graph does not shrink. Size a vector collection: raw vectors, the HNSW or IVF index, payload, replicas and the build peak. Quantisation shrinks the vectors and not the graph.

- Canonical page: https://www.cloudopstoolkit.com/vector-database-sizing-calculator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A million vectors at float32

The baseline. 1,536 dimensions at four bytes is 5.72 GiB of vectors against 138 MiB of HNSW links, so the graph is 2% and beneath notice.

```
vectors: 1000000
model: text-embedding-3-small
payload-bytes: 0
index: hnsw
m: 16
precision: float32
replicas: 2
deleted-percent: 0
```

### The same collection at binary

The vectors drop 32x to 183 MiB and the graph does not move, so it is now the larger share of the two. The full-precision copies are still there for rescoring, which is why the total barely falls.

```
vectors: 1000000
model: text-embedding-3-small
payload-bytes: 0
index: hnsw
m: 16
precision: binary
replicas: 2
deleted-percent: 0
```

Produces: `VDB-GRAPH-DOMINATES`

### Chunk text stored beside the vectors

Two kilobytes of payload per point against a 384 dimension vector, which is the ordinary shape of a RAG collection and the line every sizing guide leaves out.

```
vectors: 2000000
model: all-minilm-l6
payload-bytes: 2048
index: hnsw
m: 16
precision: float32
replicas: 2
```

Produces: `VDB-PAYLOAD-DOMINATES`

### A node sized to the steady state

It fits at rest and the index build needs half as much again, so the first full rebuild is killed partway through. That rebuild is what you do after losing a replica.

```
vectors: 1000000
model: custom
dimensions: 768
payload-bytes: 0
index: hnsw
m: 16
precision: float32
replicas: 1
ram-gib: 4
```

Produces: `VDB-BUILD-PEAK`

## Common mistakes

### Budgeting quantisation off the vector bytes

**Why it goes wrong.** The HNSW graph is about 145 bytes per vector at M=16 and does not change when the vectors do. Next to a float32 vector that is 2%; next to a binary code it is more than the vector, so a 32x saving on the vectors is nothing like 32x on the index.

**Instead.** Size the graph separately. If it dominates, lower M, which is the parameter that trades links against recall, and measure recall at your own top-k before committing.

### Treating binary quantisation as a replacement for the vectors

**Why it goes wrong.** Recall at one bit per component needs a rescoring pass, and rescoring reads the original float32 vectors. They are still stored. The saving is on the hot path rather than on total storage.

**Instead.** Budget both copies, and compare against int8, which is usually within a point or two of float32 recall with no rescoring pass at all.

### Leaving the payload out of the estimate

**Why it goes wrong.** In a retrieval collection the chunk text beside each vector is routinely larger than the vector. Almost every sizing guide counts vectors and index and stops there.

**Instead.** Store the chunk id rather than the chunk, and fetch the text by primary key after the search returns. That is one lookup for the largest line on the page.

### Sizing the node to the steady state

**Why it goes wrong.** An index build holds the graph under construction alongside the data it is reading, at roughly half as much again as the resident size. A node sized to the steady state is one where the first full rebuild is killed partway through, which is exactly when you are rebuilding after losing a replica.

**Instead.** Size to the build, or build on a larger node and load the result.

### Assuming deleted vectors free their memory

**Why it goes wrong.** An HNSW delete marks the node and leaves it in the graph, because removing it would mean repairing every link that pointed at it. It stays resident and is still traversed during search until a segment rebuild.

**Instead.** Schedule the compaction or optimizer pass your database offers, and check its threshold rather than trusting the default on a collection that churns.

## Related, and why

| Tool | Why |
|---|---|
| [RAG Chunking and Embedding Planner](https://www.cloudopstoolkit.com/rag-chunking-planner.md) | to get the vector count in the first place, because it is the chunk count and that is decided by the stride rather than the chunk size |

## Others in AI infrastructure

- [LLM Agent Loop Cost Calculator](https://www.cloudopstoolkit.com/llm-agent-cost-calculator.md): Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.
- [LLM Fine-Tuning Cost Calculator](https://www.cloudopstoolkit.com/llm-fine-tuning-cost-calculator.md): Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.
- [GPU VRAM Calculator for LLM Inference](https://www.cloudopstoolkit.com/gpu-vram-calculator.md): Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.
- [LLM Context Window Planner](https://www.cloudopstoolkit.com/llm-context-window-planner.md): Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
