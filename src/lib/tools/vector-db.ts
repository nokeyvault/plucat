// Vector index sizing: what the vectors cost, what the index costs on top, and
// which of the two is actually the larger number.
//
// The arithmetic is simple and the conclusions are not the ones in circulation:
//
//   **The graph is small next to float32 vectors and large next to quantised
//   ones.** At 1536 dimensions an HNSW node's links are about 2% of the vector
//   it is attached to. Quantise the same vector to binary and the vector is 192
//   bytes against roughly 144 bytes of links, so the "32x saving" is nothing
//   like 32x. Every calculator that prices quantisation off the vector bytes
//   alone gets this wrong, and it is the number people budget against.
//
//   **Binary quantisation does not remove the full vectors.** Recall at 1 bit
//   per component is only usable with a rescoring pass, and rescoring reads the
//   original vectors, so they are still stored. They move off the hot path,
//   they do not disappear.
//
//   **Payload is not free and is not counted anywhere.** The chunk text you
//   store next to each vector is routinely larger than the vector, and it is
//   the part nobody includes in the estimate.
//
//   **Deletes in an HNSW graph are soft.** A deleted vector keeps its node and
//   its links until the segment is rebuilt, so a collection that churns is
//   larger than its live count says.
//
// The link accounting follows hnswlib's own layout rather than a rule of
// thumb: `maxM0 * 4 + 4` bytes at layer zero, `maxM * 4 + 4` per element per
// upper layer, and the expected number of upper layers per element is
// `1/(M-1)`, because the level distribution is geometric with parameter
// `1/ln(M)`. See the comment on `hnswBytesPerVector`.
//
// No prices. Memory is a property of the data and the index; what a gigabyte
// costs is a property of your invoice, so the tool takes a rate rather than
// carrying one.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import { EMBEDDING_MODELS, findEmbeddingModel } from "./rag-chunking";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// --- precision ----------------------------------------------------------------

export interface Precision {
  id: string;
  label: string;
  /** Bytes per vector component. Binary is one bit. */
  bytes: number;
  /**
   * Whether the full-precision vectors must still be kept for a rescoring pass.
   * True for the aggressive quantisations, where recall without rescoring is
   * not usable for anything.
   */
  needsRescore: boolean;
  /** Typical recall against exhaustive float32 search, before rescoring. */
  recallNote: string;
}

export const PRECISIONS: Precision[] = [
  { id: "float32", label: "float32, no quantisation", bytes: 4, needsRescore: false, recallNote: "the baseline" },
  { id: "float16", label: "float16 or bfloat16", bytes: 2, needsRescore: false, recallNote: "effectively lossless for retrieval" },
  { id: "int8", label: "int8, scalar quantisation", bytes: 1, needsRescore: false, recallNote: "typically within a point or two of float32" },
  { id: "binary", label: "binary, 1 bit per component", bytes: 0.125, needsRescore: true, recallNote: "unusable without a rescoring pass, good with one" },
];

export const findPrecision = (id: string): Precision =>
  PRECISIONS.find((p) => p.id === id) ?? PRECISIONS[0];

// --- index types ---------------------------------------------------------------

export type IndexKind = "hnsw" | "ivf" | "flat";

/**
 * Bytes of graph per vector, following hnswlib's element layout.
 *
 * Layer zero holds up to `maxM0 = 2M` neighbour ids as 4-byte integers, plus a
 * 4-byte count. Each upper layer an element appears in costs `M * 4 + 4`.
 *
 * The number of upper layers is the part usually hand-waved. hnswlib assigns
 * each element a level from a geometric distribution with `mult = 1/ln(M)`, so
 * `P(level >= l) = exp(-l/mult) = M^-l`, and the expected count of levels above
 * zero is the sum of that over l >= 1, which is `1/(M-1)`. At M=16 that is one
 * fifteenth of a level, so the upper layers are a rounding error and the layer
 * zero links are the whole cost. Worth deriving anyway: at M=4 it is a fifth,
 * and the rule of thumb that ignores it is then 5% low.
 *
 * The 8 bytes are the external label hnswlib stores per element. A database
 * built on top usually stores more than that per point, which is what the
 * payload field is for.
 */
export const hnswBytesPerVector = (m: number): number => {
  const layerZero = 2 * m * 4 + 4;
  const upperPerLayer = m * 4 + 4;
  const expectedUpperLayers = m > 1 ? 1 / (m - 1) : 1;
  return layerZero + upperPerLayer * expectedUpperLayers + 8;
};

/**
 * Bytes of IVF structure per vector, plus the centroid table.
 *
 * IVF stores an inverted list of vector ids per centroid, so the per-vector
 * cost is one id, and the fixed cost is `nlist` centroids at full precision.
 * `nlist` defaults to `4*sqrt(N)`, which is the FAISS guideline.
 */
export const ivfBytes = (
  vectors: number, dimensions: number, nlist: number,
): { perVector: number; centroids: number } => ({
  perVector: 8,
  centroids: nlist * dimensions * 4,
});

export const defaultNlist = (vectors: number): number =>
  Math.max(1, Math.round(4 * Math.sqrt(Math.max(vectors, 1))));

// --- the spec -------------------------------------------------------------------

export interface VectorSpec {
  vectors: number;
  model: string;
  dimensions: number;
  precision: string;
  index: IndexKind;
  m: number;
  nlist?: number;
  payloadBytes: number;
  replicas: number;
  deletedPercent: number;
  ramGib?: number;
  ratePerGibMonth?: number;
}

const num = (params: Map<string, string>, key: string, fallback: number): number => {
  const raw = params.get(key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

const optional = (params: Map<string, string>, key: string): number | undefined => {
  const raw = params.get(key);
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
};

export const readVectorSpec = (input: string): VectorSpec => {
  const p = parseParams(input);
  const modelId = p.get("model") ?? "text-embedding-3-small";
  const model = findEmbeddingModel(modelId);
  const declared = optional(p, "dimensions");
  const index = (p.get("index") ?? "hnsw") as IndexKind;
  return {
    vectors: Math.max(0, num(p, "vectors", 1_000_000)),
    model: modelId,
    // A custom model has no dimensions of its own, and matryoshka truncation is
    // an override of a real model's, so the declared value wins whenever it is
    // present rather than only when the model is custom.
    dimensions: declared ?? model.dimensions,
    precision: p.get("precision") ?? "float32",
    index: index === "ivf" || index === "flat" ? index : "hnsw",
    m: Math.max(2, num(p, "m", 16)),
    nlist: optional(p, "nlist"),
    payloadBytes: Math.max(0, num(p, "payload-bytes", 1024)),
    replicas: Math.max(1, num(p, "replicas", 2)),
    deletedPercent: Math.min(100, Math.max(0, num(p, "deleted-percent", 0))),
    ramGib: optional(p, "ram-gib"),
    ratePerGibMonth: optional(p, "rate-per-gib-month"),
  };
};

// --- the calculation --------------------------------------------------------------

export interface VectorSizing {
  /** Vectors actually occupying space, including soft-deleted ones. */
  storedVectors: number;
  vectorBytes: number;
  /** Full-precision copies kept for rescoring, when the precision needs them. */
  rescoreBytes: number;
  indexBytes: number;
  payloadBytes: number;
  /** One replica, everything above added together. */
  perReplicaBytes: number;
  totalBytes: number;
  /** Peak during an index build, which is above the steady state. */
  buildPeakBytes: number;
  nlist: number;
}

const GIB = 1024 ** 3;

export const sizeVectorIndex = (s: VectorSpec): VectorSizing => {
  const precision = findPrecision(s.precision);
  const storedVectors = s.vectors * (1 + s.deletedPercent / 100);
  const vectorBytes = storedVectors * s.dimensions * precision.bytes;
  const rescoreBytes = precision.needsRescore ? storedVectors * s.dimensions * 4 : 0;

  const nlist = s.nlist ?? defaultNlist(s.vectors);
  let indexBytes = 0;
  if (s.index === "hnsw") {
    indexBytes = storedVectors * hnswBytesPerVector(s.m);
  } else if (s.index === "ivf") {
    const ivf = ivfBytes(storedVectors, s.dimensions, nlist);
    indexBytes = storedVectors * ivf.perVector + ivf.centroids;
  }

  const payloadBytes = storedVectors * s.payloadBytes;
  const perReplicaBytes = vectorBytes + rescoreBytes + indexBytes + payloadBytes;

  // A build holds the graph under construction alongside the data it is reading
  // and the allocator has not compacted anything yet. 1.5x of the resident size
  // is the figure that keeps coming out of practice, and it is the number that
  // decides whether a build finishes or is killed.
  const buildPeakBytes = perReplicaBytes * 1.5;

  return {
    storedVectors,
    vectorBytes,
    rescoreBytes,
    indexBytes,
    payloadBytes,
    perReplicaBytes,
    totalBytes: perReplicaBytes * s.replicas,
    buildPeakBytes,
    nlist,
  };
};

const human = (bytes: number): string => {
  if (bytes < 1024) return `${bytes.toFixed(0)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value < 10 ? value.toFixed(2) : value < 100 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
};

/**
 * A percentage that never reads as zero when it is not.
 *
 * `toFixed(0)` on a real but tiny share prints "0%", which in a sizing table is
 * read as "this line costs nothing" rather than "this line is small". The
 * threshold form says which it is.
 */
const share = (part: number, whole: number): string => {
  if (whole === 0 || part === 0) return "0%";
  const ratio = part / whole;
  if (ratio < 0.005) return "<1%";
  if (ratio < 0.095) return `${(ratio * 100).toFixed(1)}%`;
  return `${Math.round(ratio * 100)}%`;
};

// --- the analyzer -------------------------------------------------------------------

export function sizeVectorStore(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to size", detail: "Give a vector count, a model or a dimension, and an index type." },
      findings: [],
    };
  }

  const s = readVectorSpec(input);
  const precision = findPrecision(s.precision);
  const model = findEmbeddingModel(s.model);
  const findings: Finding[] = [];

  if (s.dimensions <= 0) {
    return {
      verdict: { ok: false, title: "No dimension count", detail: "Pick a model, or enter the dimension count for a custom one." },
      findings: [],
    };
  }
  if (s.vectors <= 0) {
    return {
      verdict: { ok: false, title: "No vectors", detail: "Enter how many vectors the collection holds." },
      findings: [],
    };
  }

  const z = sizeVectorIndex(s);

  // --- THE finding: quantisation does not shrink the graph ------------------------
  if (s.index === "hnsw") {
    const graphShare = z.indexBytes / (z.vectorBytes + z.indexBytes);
    if (graphShare > 0.25) {
      const perVector = hnswBytesPerVector(s.m);
      findings.push(f(
        "VDB-GRAPH-DOMINATES", "high", "cost",
        `The HNSW graph is ${share(z.indexBytes, z.vectorBytes + z.indexBytes)} of the index, not the vectors`,
        "index",
        `At M=${s.m} each vector carries ${perVector.toFixed(0)} bytes of links, and quantisation does not touch them. Going from float32 to ${precision.label.split(",")[0]} shrinks the vector from ${(s.dimensions * 4).toFixed(0)} bytes to ${(s.dimensions * precision.bytes).toFixed(0)}, so the saving on the whole index is far below the headline ratio on the vectors alone. This is the number budgets are wrong about.`,
        `Lower M if recall allows it: the links scale linearly with it, so M=16 to M=8 halves them. Check recall at your own top-k before committing, because M is the parameter that trades memory against exactly that.`,
        `vectors ${human(z.vectorBytes)}, graph ${human(z.indexBytes)}`,
      ));
    }
  }

  if (precision.needsRescore && z.rescoreBytes > 0) {
    findings.push(f(
      "VDB-RESCORE-COPY", "high", "cost",
      "Binary quantisation still needs the full vectors, so both copies are stored",
      "precision",
      `Recall at one bit per component is not usable on its own: the search returns an oversized candidate set which is then rescored against the original vectors. That means ${human(z.rescoreBytes)} of float32 alongside the ${human(z.vectorBytes)} of binary codes. The binary copy is what has to be fast, so the saving is real, and it is a saving on RAM rather than on total storage.`,
      "Budget the full-precision copy explicitly, on disk or in a slower tier. Compare against int8, which is usually within a point or two of float32 recall with no rescoring pass at all.",
      `binary ${human(z.vectorBytes)} plus float32 ${human(z.rescoreBytes)}`,
    ));
  }

  if (z.payloadBytes > z.vectorBytes + z.indexBytes) {
    findings.push(f(
      "VDB-PAYLOAD-DOMINATES", "medium", "cost",
      `Payload is ${share(z.payloadBytes, z.perReplicaBytes)} of the total, more than the vectors and index together`,
      "payload",
      `At ${s.payloadBytes} bytes per point the stored text comes to ${human(z.payloadBytes)}. Most vector database sizing guides count vectors and ignore this, and in a RAG collection the chunk text is usually the larger half.`,
      "Store the chunk id rather than the chunk, and keep the text in whatever already holds your documents. Fetch it after the search returns, which is one lookup by primary key.",
      `payload ${human(z.payloadBytes)}, vectors plus index ${human(z.vectorBytes + z.indexBytes)}`,
    ));
  }

  if (s.deletedPercent > 0 && s.index === "hnsw") {
    findings.push(f(
      "VDB-SOFT-DELETES", "medium", "cost",
      `${s.deletedPercent}% soft-deleted vectors are still resident, adding ${human(z.perReplicaBytes - z.perReplicaBytes / (1 + s.deletedPercent / 100))}`,
      "deletes",
      "An HNSW delete marks the node and leaves it in the graph, because removing it would mean repairing every link that pointed at it. It occupies memory and it is still traversed during search, so a collection that churns pays for its history in both memory and latency until a segment is rebuilt.",
      "Trigger the compaction or optimizer pass your database offers, and check its threshold. A collection with continuous updates needs it scheduled rather than left to a default.",
    ));
  }

  if (s.index === "flat" && s.vectors > 100_000) {
    findings.push(f(
      "VDB-FLAT-AT-SCALE", "high", "reliability",
      `A flat index scans all ${s.vectors.toLocaleString("en")} vectors on every query`,
      "index",
      "Brute force is exact and its cost is linear, which is the right trade below roughly a hundred thousand vectors where an approximate index is not worth the recall loss or the build time. Above it the query latency grows with the collection and there is no parameter to tune, so the first sign is a p99 that climbs as the data does.",
      "Move to HNSW for low latency, or IVF if build time and memory matter more than tail latency.",
    ));
  }

  if (s.index === "ivf") {
    findings.push(f(
      "VDB-IVF-TRAINING", "medium", "reliability",
      `IVF needs training, and the ${z.nlist.toLocaleString("en")} centroids are fitted to the data you had at the time`,
      "index",
      "The centroids come from a k-means pass over a sample. As new vectors arrive with a different distribution the partitioning drifts, lists become unbalanced, and recall falls at the same nprobe. Nothing reports this: the queries keep returning results.",
      "Retrain when the collection has grown substantially or the content has shifted. Measure recall against exhaustive search on a held-out query set rather than assuming it held.",
      `nlist ${z.nlist}, about 4 times the square root of the vector count`,
    ));
  }

  if (s.replicas === 1) {
    findings.push(f(
      "VDB-NO-REPLICA", "medium", "reliability",
      "One replica, so losing the node means rebuilding the index",
      "replicas",
      "An HNSW build is not quick, and it is not a restore: it is a full re-insert of every vector. The collection is unavailable or degraded for as long as that takes, which for a large index is measured in hours rather than minutes.",
      "Keep a second replica, or keep a snapshot of the built index somewhere it can be loaded rather than rebuilt.",
    ));
  }

  if (model.dimensions > 0 && s.dimensions < model.dimensions) {
    findings.push(f(
      "VDB-TRUNCATED", "info", "cost",
      `Using ${s.dimensions} of ${model.label}'s ${model.dimensions} dimensions`,
      "dimensions",
      `Matryoshka-trained embeddings keep most of their quality when truncated, so this is ${((1 - s.dimensions / model.dimensions) * 100).toFixed(0)}% off every byte in the collection and off every distance computation. It is a property of the training and not of embeddings in general: a model not trained this way loses badly when truncated.`,
      "Measure recall at your own top-k on your own data before committing. Renormalise after truncating, because the truncated vector is no longer unit length.",
    ));
  } else if (model.dimensions >= 3072 && s.dimensions === model.dimensions) {
    findings.push(f(
      "VDB-CONSIDER-TRUNCATION", "info", "cost",
      `${model.label} supports shorter output, and ${s.dimensions} dimensions is its longest`,
      "dimensions",
      "This model is Matryoshka-trained, so a truncated vector is still a usable vector. Halving the dimension halves the vector bytes and the distance computation, and on published benchmarks costs a fraction of a point of retrieval quality.",
      "Try 1024 and compare recall at your top-k against the full length on your own queries. Renormalise after truncating.",
    ));
  }

  if (s.ramGib !== undefined && s.ramGib > 0) {
    const ramBytes = s.ramGib * GIB;
    if (z.perReplicaBytes > ramBytes) {
      findings.push(f(
        "VDB-OVER-RAM", "critical", "reliability",
        `One replica needs ${human(z.perReplicaBytes)} and the node has ${s.ramGib} GiB`,
        "memory",
        "HNSW search is random access across the whole graph. Once it does not fit, every query takes page faults on a structure with no locality, and the latency does not degrade gracefully, it falls off a cliff. This is a different failure from a database that gets slower as it grows.",
        "Shard across more nodes, quantise, cut the payload out of the store, or take a larger instance. Sharding is the one that keeps working as the collection grows.",
        `${human(z.perReplicaBytes)} against ${human(ramBytes)}`,
      ));
    } else if (z.buildPeakBytes > ramBytes) {
      findings.push(f(
        "VDB-BUILD-PEAK", "high", "reliability",
        `It fits at rest and the index BUILD needs about ${human(z.buildPeakBytes)}`,
        "memory",
        "A build holds the graph under construction alongside the vectors it is reading, and nothing has been compacted yet. Roughly 1.5 times the resident size is what this costs in practice, so a node sized to the steady state is a node where the first full rebuild is killed by the OOM killer partway through.",
        "Size to the build rather than to the steady state, or build on a larger node and load the result. Some engines let you cap the build memory at the cost of a much slower build, which is worth knowing before you need it.",
        `steady ${human(z.perReplicaBytes)}, build ${human(z.buildPeakBytes)}, node ${human(ramBytes)}`,
      ));
    }
  }

  // --- output -------------------------------------------------------------------
  const rows: Array<[string, number]> = [
    [`Vectors (${precision.label.split(",")[0]})`, z.vectorBytes],
  ];
  if (z.rescoreBytes > 0) rows.push(["Rescore copies (float32)", z.rescoreBytes]);
  if (z.indexBytes > 0) rows.push([s.index === "hnsw" ? `HNSW graph (M=${s.m})` : `IVF lists (nlist=${z.nlist})`, z.indexBytes]);
  if (z.payloadBytes > 0) rows.push(["Payload", z.payloadBytes]);

  const totalLabel = `Total, ${s.replicas} replica${s.replicas === 1 ? "" : "s"}`;
  const summaryLabels = ["Per replica", totalLabel, "Build peak, one replica"];
  // The summary labels are longer than every component label, so they have to be
  // in the width or the two halves of the table do not line up.
  const width = Math.max(...rows.map(([label]) => label.length), ...summaryLabels.map((l) => l.length));
  const panel = [
    `${s.vectors.toLocaleString("en")} vectors at ${s.dimensions} dimensions`,
    "",
    ...rows.map(([label, bytes]) =>
      `  ${label.padEnd(width)}  ${human(bytes).padStart(9)}  ${share(bytes, z.perReplicaBytes).padStart(5)}`),
    `  ${"-".repeat(width)}  ${"-".repeat(9)}`,
    `  ${"Per replica".padEnd(width)}  ${human(z.perReplicaBytes).padStart(9)}`,
    `  ${totalLabel.padEnd(width)}  ${human(z.totalBytes).padStart(9)}`,
    `  ${"Build peak, one replica".padEnd(width)}  ${human(z.buildPeakBytes).padStart(9)}`,
  ];

  if (s.ratePerGibMonth !== undefined && s.ratePerGibMonth > 0) {
    const gib = z.totalBytes / GIB;
    panel.push(
      "",
      `  ${gib.toFixed(1)} GiB at ${s.ratePerGibMonth} per GiB per month`,
      `  ${(gib * s.ratePerGibMonth).toFixed(2)} per month, ${(gib * s.ratePerGibMonth * 12).toFixed(2)} per year`,
    );
  }

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${human(z.totalBytes)} across ${s.replicas} replica${s.replicas === 1 ? "" : "s"}, and it does not fit`
        : `${human(z.totalBytes)} across ${s.replicas} replica${s.replicas === 1 ? "" : "s"}`,
      detail: `${human(z.perReplicaBytes)} per replica: ${share(z.vectorBytes, z.perReplicaBytes)} vectors, ${share(z.indexBytes, z.perReplicaBytes)} index, ${share(z.payloadBytes, z.perReplicaBytes)} payload. Resident memory, not disk: an approximate index is only fast while it is in RAM.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Sizing",
  };
}

export const VECTOR_DB_SECTIONS: SpecSection[] = [
  {
    legend: "Collection",
    fields: [
      { name: "vectors", label: "Number of vectors", type: "number", min: 1, value: 1000000 },
      {
        name: "model", label: "Embedding model", type: "select", value: "text-embedding-3-small",
        options: EMBEDDING_MODELS.map((m) => ({ value: m.id, label: m.label })),
      },
      {
        name: "dimensions", label: "Dimensions", type: "number", min: 1,
        placeholder: "from the model",
        hint: "Set this below the model's own length to size a Matryoshka-truncated vector, or to give a dimension for a custom model.",
      },
      {
        name: "payload-bytes", label: "Payload bytes per vector", type: "number", min: 0, value: 1024,
        hint: "The chunk text and metadata stored beside each vector. In a RAG collection this is usually the larger half, and it is the part every sizing guide leaves out.",
      },
    ],
  },
  {
    legend: "Index",
    fields: [
      {
        name: "index", label: "Index type", type: "select", value: "hnsw",
        options: [
          { value: "hnsw", label: "HNSW" },
          { value: "ivf", label: "IVF, inverted file" },
          { value: "flat", label: "Flat, exhaustive search" },
        ],
      },
      {
        name: "m", label: "M, connections per node", type: "number", min: 2, value: 16,
        hint: "HNSW only. Links scale linearly with M, and so does recall up to a point. 16 is the usual default.",
      },
      {
        name: "nlist", label: "nlist, centroids", type: "number", min: 1, placeholder: "4 x sqrt(vectors)",
        hint: "IVF only. The FAISS guideline is four times the square root of the vector count.",
      },
      {
        name: "precision", label: "Vector precision", type: "select", value: "float32",
        options: PRECISIONS.map((p) => ({ value: p.id, label: p.label })),
      },
    ],
  },
  {
    legend: "Deployment",
    fields: [
      { name: "replicas", label: "Replicas", type: "number", min: 1, value: 2 },
      {
        name: "deleted-percent", label: "Soft-deleted vectors, percent", type: "number", min: 0, value: 0,
        hint: "Deleted points keep their node and their links in an HNSW graph until the segment is rebuilt.",
      },
      {
        name: "ram-gib", label: "RAM per node, GiB", type: "number", min: 0, placeholder: "optional",
        hint: "Given, this checks the steady state and the index build separately. The build needs about half as much again.",
      },
      {
        name: "rate-per-gib-month", label: "Rate per GiB per month", type: "number", min: 0, placeholder: "from your invoice",
        hint: "No price list is bundled. Memory is a property of your data, and what it costs is a property of your bill.",
      },
    ],
  },
];
