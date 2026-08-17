// RAG chunk planning: how many chunks, how much overlap costs, and what the
// embedding run comes to.
//
// The arithmetic is short and it is the part people skip. Three things follow
// from it that are consistently surprising:
//
//   1. **Overlap is paid on every chunk, forever.** At 512 tokens with 128 of
//      overlap you are not paying 25% more, you are paying 33% more, because
//      the stride is 384 and not 512. It is charged again on every re-index.
//   2. **Chunk size is bounded from above by the RETRIEVAL budget, not by the
//      embedding model.** A model with an 8k input window happily embeds 8k
//      chunks, and then five of them will not fit in the context you reserved
//      for retrieved passages.
//   3. **Vector storage is usually dominated by the index, not the vectors.**
//      HNSW adds a graph on top of the raw floats, and the working set has to
//      be in memory for queries to be fast.
//
// No bundled price list, per the decision in NEXT-SESSION.md: the embedding
// rate is entered by the visitor. The dimension table is architecture rather
// than pricing, which is the same distinction the VRAM calculator draws, so it
// is safe to ship.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface EmbeddingModel {
  id: string;
  label: string;
  dimensions: number;
  /** Maximum input tokens per embedding call. */
  maxInput: number;
}

/** Dimensions and input limits. Architecture, not pricing: these do not rot. */
export const EMBEDDING_MODELS: EmbeddingModel[] = [
  { id: "text-embedding-3-small", label: "OpenAI text-embedding-3-small", dimensions: 1536, maxInput: 8191 },
  { id: "text-embedding-3-large", label: "OpenAI text-embedding-3-large", dimensions: 3072, maxInput: 8191 },
  { id: "text-embedding-ada-002", label: "OpenAI text-embedding-ada-002", dimensions: 1536, maxInput: 8191 },
  { id: "voyage-3", label: "Voyage voyage-3", dimensions: 1024, maxInput: 32000 },
  { id: "cohere-embed-v3", label: "Cohere embed-english-v3.0", dimensions: 1024, maxInput: 512 },
  { id: "bge-large-en", label: "BAAI bge-large-en-v1.5", dimensions: 1024, maxInput: 512 },
  { id: "all-minilm-l6", label: "all-MiniLM-L6-v2", dimensions: 384, maxInput: 256 },
  { id: "custom", label: "Custom", dimensions: 0, maxInput: 0 },
];

export const findEmbeddingModel = (id: string): EmbeddingModel =>
  EMBEDDING_MODELS.find((m) => m.id === id) ?? EMBEDDING_MODELS[0];

/**
 * Chunks produced by a sliding window.
 *
 * The stride is size minus overlap, and that is the whole insight: the number
 * of chunks is driven by the STRIDE, not by the chunk size, so overlap
 * multiplies the count rather than adding to it.
 */
export const chunkCount = (documentTokens: number, size: number, overlap: number): number => {
  const stride = size - overlap;
  if (stride <= 0) return Infinity;
  if (documentTokens <= size) return 1;
  return 1 + Math.ceil((documentTokens - size) / stride);
};

/** Tokens actually embedded, which exceeds the corpus by the overlap factor. */
export const embeddedTokens = (chunks: number, size: number): number => chunks * size;

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = (p.get(key) ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw.replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};
const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const int = (n: number): string => Math.round(n).toLocaleString("en-US");
const money = (n: number): string =>
  n < 0.01 ? `$${n.toFixed(4)}` : n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString("en-US")}`;

export function planChunking(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to plan", detail: "Describe the corpus and the chunking you intend." }, findings: [] };
  }

  const p = parseParams(input);
  const model = findEmbeddingModel(str(p, "model", "text-embedding-3-small"));
  const dimensions = model.id === "custom" ? num(p, "dimensions", 1536) : model.dimensions;
  const maxInput = model.id === "custom" ? num(p, "max-input", 8191) : model.maxInput;

  const documents = Math.max(1, num(p, "documents", 10000));
  const tokensPerDocument = Math.max(1, num(p, "tokens-per-document", 2000));
  const size = Math.max(1, num(p, "chunk-size", 512));
  const overlap = Math.max(0, num(p, "overlap", 64));
  const topK = Math.max(1, num(p, "top-k", 5));
  const contextBudget = Math.max(0, num(p, "context-budget", 8000));
  const ratePerMillion = num(p, "embedding-rate", 0);

  const findings: Finding[] = [];

  if (overlap >= size) {
    return {
      verdict: {
        ok: false,
        title: "The overlap is not smaller than the chunk",
        detail: `An overlap of ${int(overlap)} against a chunk of ${int(size)} gives a stride of zero or less, so the window never advances and chunking never terminates.`,
      },
      findings: [f(
        "RAG-OVERLAP-TOO-BIG", "critical", "validity",
        "Overlap must be smaller than the chunk size", "overlap",
        "The stride is size minus overlap. At zero or below the sliding window makes no progress, which in a naive implementation is an infinite loop rather than an error.",
        `Use an overlap well below ${int(size)}. Ten to twenty percent of the chunk is the usual range.`,
      )],
    };
  }

  const perDocument = chunkCount(tokensPerDocument, size, overlap);
  const chunks = perDocument * documents;
  const corpusTokens = documents * tokensPerDocument;
  const embedded = embeddedTokens(chunks, size);
  const overlapFactor = embedded / corpusTokens;

  // Vector storage. float32 by default, which is what most stores hold.
  const vectorBytes = chunks * dimensions * 4;
  // HNSW adds roughly M*2 neighbour ids per node at the base layer. M=16 is the
  // common default, so 64 links at 4 bytes plus per-node overhead.
  const indexBytes = chunks * 16 * 2 * 4;

  if (size > maxInput && model.id !== "custom") {
    findings.push(f(
      "RAG-CHUNK-OVER-MODEL-LIMIT", "critical", "validity",
      `A ${int(size)} token chunk is over ${model.label}'s ${int(maxInput)} token input limit`,
      model.label,
      "The API rejects the call rather than truncating, so the ingestion run fails partway through and leaves the index half built.",
      `Reduce the chunk to ${int(maxInput)} tokens or fewer, or choose a model with a larger input window.`,
    ));
  }

  const retrievalTokens = topK * size;
  if (retrievalTokens > contextBudget && contextBudget > 0) {
    findings.push(f(
      "RAG-RETRIEVAL-OVER-BUDGET", "critical", "reliability",
      `${topK} chunks of ${int(size)} tokens is ${int(retrievalTokens)} tokens, over the ${int(contextBudget)} you budgeted`,
      "retrieval",
      "The limit on chunk size is the retrieval budget, not the embedding model's input window. A model that will happily embed 8,000 tokens gives you chunks you cannot fit five of into a prompt, and the truncation happens at request time when it is hardest to see.",
      `Either reduce the chunk to ${int(Math.floor(contextBudget / topK))} tokens, or retrieve ${Math.max(1, Math.floor(contextBudget / size))} instead of ${topK}.`,
      `${topK} x ${int(size)} = ${int(retrievalTokens)} against ${int(contextBudget)}`,
    ));
  }

  const overlapPercent = (overlapFactor - 1) * 100;
  if (overlap > 0) {
    findings.push(f(
      "RAG-OVERLAP-COST", overlapPercent > 40 ? "high" : "info", "cost",
      `Overlap makes you embed ${overlapPercent.toFixed(0)}% more tokens than the corpus holds`,
      "overlap",
      `The stride is ${int(size - overlap)}, not ${int(size)}, so the chunk count is driven by the stride and the extra is paid on every chunk. An overlap of ${((overlap / size) * 100).toFixed(0)}% of the chunk size costs ${overlapPercent.toFixed(0)}% more, not ${((overlap / size) * 100).toFixed(0)}% more, and it is charged again on every full re-index.`,
      overlapPercent > 40
        ? "Reduce the overlap, or switch to splitting on structure. Overlap exists to stop a sentence being cut in half, and a splitter that respects paragraph boundaries achieves that with far less of it."
        : "Reasonable. Overlap earns its cost when it prevents a relevant passage being cut across two chunks.",
      `${int(corpusTokens)} tokens of corpus, ${int(embedded)} embedded`,
    ));
  } else {
    findings.push(f(
      "RAG-NO-OVERLAP", "medium", "reliability",
      "No overlap, so a passage spanning a boundary is split across two chunks",
      "overlap",
      "Neither half then contains the whole answer, and each retrieves poorly on its own. This is the failure that looks like the model being unable to answer a question whose answer is definitely in the corpus.",
      "Ten to twenty percent of the chunk size is the usual starting point, or split on structure so boundaries fall between paragraphs.",
    ));
  }

  if (size < 128) {
    findings.push(f(
      "RAG-CHUNK-TOO-SMALL", "medium", "reliability",
      `${int(size)} tokens is small enough to lose the context a passage needs`,
      "chunk-size",
      "Short chunks embed a sentence with no surrounding meaning, so they match on wording rather than on subject and the retrieved passage often cannot answer the question by itself.",
      "256 to 512 tokens suits most prose. Small chunks are right for dense reference material such as API parameters, where each entry is self-contained.",
    ));
  }
  if (size > 1024) {
    findings.push(f(
      "RAG-CHUNK-LARGE", "medium", "reliability",
      `${int(size)} tokens per chunk dilutes the embedding`,
      "chunk-size",
      "A single vector has to represent the whole chunk, so a long one averages several topics together and matches everything weakly. It also means each retrieved passage spends a lot of the prompt on text that is not relevant.",
      "Consider a smaller chunk for retrieval with the surrounding text fetched separately, which keeps precision without losing context.",
    ));
  }

  if (ratePerMillion > 0) {
    const cost = (embedded / 1_000_000) * ratePerMillion;
    const wasted = ((embedded - corpusTokens) / 1_000_000) * ratePerMillion;
    findings.push(f(
      "RAG-EMBEDDING-COST", "info", "cost",
      `${money(cost)} to embed the corpus once, of which ${money(wasted)} is overlap`,
      "cost",
      "This is one full ingestion. Re-indexing after a chunking change, a model change or a corpus refresh pays it again in full, which is what makes the overlap decision worth making deliberately rather than by default.",
      "Enter the rate from your own invoice. The figure above uses the rate you supplied and nothing else.",
      `${int(embedded)} tokens at ${money(ratePerMillion)} per million`,
    ));
  } else {
    findings.push(f(
      "RAG-NO-RATE", "info", "cost",
      "No embedding rate given, so no cost is shown",
      "cost",
      "This page ships no price list, deliberately: published rates change and a static table would be wrong without anything noticing.",
      "Enter the per-million-token rate from your provider to see the cost of one ingestion.",
    ));
  }

  findings.push(f(
    "RAG-INDEX-OVERHEAD", "info", "cost",
    `The HNSW index adds about ${(indexBytes / 1024 ** 2).toFixed(0)} MB on top of ${(vectorBytes / 1024 ** 2).toFixed(0)} MB of vectors`,
    "storage",
    "Raw float32 vectors are only part of it: a graph index stores neighbour lists per node, roughly M times two links at the base layer with M commonly 16. For fast queries the working set needs to be resident in memory rather than on disk.",
    "Halve the vector memory with float16, or far more with product quantisation, at a measurable recall cost. Reducing dimensions where the model supports it is the other lever.",
    `${int(chunks)} chunks x ${int(dimensions)} dimensions x 4 bytes`,
  ));

  const panel = [
    `Corpus            ${int(documents)} documents x ${int(tokensPerDocument)} tokens = ${int(corpusTokens)} tokens`,
    `Chunking          ${int(size)} tokens, ${int(overlap)} overlap, stride ${int(size - overlap)}`,
    `Chunks            ${int(perDocument)} per document, ${int(chunks)} total`,
    `Tokens embedded   ${int(embedded)}  (${overlapFactor.toFixed(2)}x the corpus)`,
    "",
    `Retrieval         top ${int(topK)} = ${int(retrievalTokens)} tokens per query`,
    `Context budget    ${contextBudget > 0 ? int(contextBudget) : "(not set)"}`,
    "",
    `Vectors           ${(vectorBytes / 1024 ** 2).toFixed(0)} MB at ${int(dimensions)} dimensions, float32`,
    `Index overhead    ${(indexBytes / 1024 ** 2).toFixed(0)} MB, HNSW at M=16`,
    `Total memory      ${((vectorBytes + indexBytes) / 1024 ** 2).toFixed(0)} MB`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${int(chunks)} chunks, with ${criticals} problem${criticals === 1 ? "" : "s"}`
        : `${int(chunks)} chunks, ${int(embedded)} tokens to embed`,
      detail: `${overlapFactor.toFixed(2)}x the corpus size because of overlap, and ${((vectorBytes + indexBytes) / 1024 ** 2).toFixed(0)} MB of vector storage.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Plan",
  };
}

export const CHUNKING_SECTIONS: SpecSection[] = [
  {
    legend: "Corpus",
    fields: [
      { name: "documents", label: "Number of documents", type: "number", min: 1, value: 10000 },
      {
        name: "tokens-per-document", label: "Average tokens per document", type: "number", min: 1, value: 2000,
        hint: "Count these with the token counter on this site rather than estimating: characters divided by four is off by up to 69%.",
      },
    ],
  },
  {
    legend: "Chunking",
    fields: [
      { name: "chunk-size", label: "Chunk size, tokens", type: "number", min: 1, value: 512 },
      {
        name: "overlap", label: "Overlap, tokens", type: "number", min: 0, value: 64,
        hint: "The stride is size minus overlap, so overlap multiplies the chunk COUNT rather than adding a fixed amount.",
      },
    ],
  },
  {
    legend: "Retrieval",
    fields: [
      { name: "top-k", label: "Chunks retrieved per query", type: "number", min: 1, value: 5 },
      {
        name: "context-budget", label: "Tokens reserved for retrieved text", type: "number", min: 0, value: 8000,
        hint: "This, not the embedding model's input limit, is what bounds the chunk size from above.",
      },
    ],
  },
  {
    legend: "Embedding model",
    fields: [
      {
        name: "model", label: "Model", type: "select", value: "text-embedding-3-small",
        options: EMBEDDING_MODELS.map((m) => ({ value: m.id, label: m.label })),
      },
      { name: "dimensions", label: "Dimensions, if custom", type: "number", min: 1, placeholder: "from the model" },
      { name: "max-input", label: "Max input tokens, if custom", type: "number", min: 1, placeholder: "from the model" },
      {
        name: "embedding-rate", label: "Rate per million tokens", type: "number", min: 0, placeholder: "from your invoice",
        hint: "No price list is bundled. Published rates change and a static table would go wrong with nothing to notice.",
      },
    ],
  },
];
