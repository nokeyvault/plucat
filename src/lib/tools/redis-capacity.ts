// The thirteen Redis capacity calculators.
//
// Every one of these answers a sizing question, and every one of them can be
// answered wrongly in a way that looks authoritative. The discipline here is
// the same throughout: show a RANGE where the answer is a range, name the
// assumption that decides it, and say what the number cannot account for.
//
// The input format is deliberately uniform: `key: value` lines. A calculator
// with eleven separate numeric controls is a form nobody fills in, and a
// textarea people can paste into and edit is both faster and copy-pasteable
// between colleagues.

import type { AnalysisResult, Finding, Severity } from "./findings";
import {
  DEFAULT_ENCODING,
  bitmapBytes,
  encodingFor,
  estimateMemory,
  formatBytes,
  formatRange,
  hyperloglog,
  jemalloc,
  type CollectionInput,
  type EncodingConfig,
  type RedisType,
  type RedisVersion,
} from "./redis-memory";

// --- shared input parsing ---------------------------------------------------

export type Params = Map<string, string>;

/** Parse `key: value` lines, tolerating `=` and ignoring comments. */
export function parseParams(input: string): Params {
  const out: Params = new Map();
  for (const raw of input.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const at = line.search(/[:=]/);
    if (at === -1) continue;
    out.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return out;
}

const num = (p: Params, key: string, fallback: number): number => {
  const raw = p.get(key);
  if (raw === undefined) return fallback;
  const cleaned = raw.replace(/[_,\s]/g, "");
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]i?b?)?$/i.exec(cleaned);
  if (m === null) return fallback;
  const value = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase();
  const scale: Record<string, number> = {
    "": 1, k: 1000, kb: 1024, ki: 1024, kib: 1024,
    m: 1e6, mb: 1024 ** 2, mi: 1024 ** 2, mib: 1024 ** 2,
    g: 1e9, gb: 1024 ** 3, gi: 1024 ** 3, gib: 1024 ** 3,
    t: 1e12, tb: 1024 ** 4, ti: 1024 ** 4, tib: 1024 ** 4,
  };
  return value * (scale[unit] ?? 1);
};

const str = (p: Params, key: string, fallback: string): string => p.get(key) ?? fallback;
const bool = (p: Params, key: string, fallback: boolean): boolean => {
  const raw = p.get(key);
  if (raw === undefined) return fallback;
  return /^(yes|true|1|on)$/i.test(raw.trim());
};

const ok = (title: string, detail: string): AnalysisResult["verdict"] => ({ ok: true, title, detail });
const bad = (title: string, detail: string): AnalysisResult["verdict"] => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({ verdict: bad("Nothing to calculate", what), findings: [] });

const f = (
  id: string,
  severity: Severity,
  title: string,
  resource: string,
  detail: string,
  fix: string,
): Finding => ({ id, severity, lens: "cost", title, resource, detail, fix });

/** Every capacity page carries this. It is the most important line on them. */
const RANGE_CAVEAT = f(
  "REDIS-CAP-RANGE",
  "info",
  "This is a range, and a real instance can fall outside it",
  "method",
  "Memory depends on the encoding, on jemalloc rounding, on fragmentation and on data this cannot see. The estimate models the first two and approximates the third.",
  "Load a representative sample and read used_memory, then scale from a measurement rather than from an estimate. MEMORY USAGE on a real key is the ground truth.",
);

const encodingConfig = (p: Params): EncodingConfig => ({
  hashMaxListpackEntries: num(p, "hash-max-listpack-entries", DEFAULT_ENCODING.hashMaxListpackEntries),
  hashMaxListpackValue: num(p, "hash-max-listpack-value", DEFAULT_ENCODING.hashMaxListpackValue),
  listMaxListpackSize: num(p, "list-max-listpack-size", DEFAULT_ENCODING.listMaxListpackSize),
  setMaxIntsetEntries: num(p, "set-max-intset-entries", DEFAULT_ENCODING.setMaxIntsetEntries),
  setMaxListpackEntries: num(p, "set-max-listpack-entries", DEFAULT_ENCODING.setMaxListpackEntries),
  setMaxListpackValue: num(p, "set-max-listpack-value", DEFAULT_ENCODING.setMaxListpackValue),
  zsetMaxListpackEntries: num(p, "zset-max-listpack-entries", DEFAULT_ENCODING.zsetMaxListpackEntries),
  zsetMaxListpackValue: num(p, "zset-max-listpack-value", DEFAULT_ENCODING.zsetMaxListpackValue),
});

const versionOf = (p: Params): RedisVersion => {
  const v = str(p, "version", "7.2");
  return (["6.2", "7.0", "7.2", "7.4"].includes(v) ? v : "7.2") as RedisVersion;
};

const typeOf = (p: Params): RedisType => {
  const t = str(p, "type", "hash").toLowerCase();
  return (["string", "hash", "list", "set", "zset", "stream"].includes(t) ? t : "hash") as RedisType;
};

const collectionFrom = (p: Params): CollectionInput => ({
  type: typeOf(p),
  elements: num(p, "elements", num(p, "fields", 10)),
  elementBytes: num(p, "value-bytes", 32),
  fieldBytes: typeOf(p) === "hash" ? num(p, "field-bytes", 12) : undefined,
  allIntegers: bool(p, "all-integers", false),
});

// --- 1. memory calculator ---------------------------------------------------

export function analyzeMemory(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the keys: type, count, elements and sizes.");
  const p = parseParams(input);
  const keys = num(p, "keys", 1_000_000);
  const keyBytes = num(p, "key-bytes", 24);
  const collection = collectionFrom(p);
  const est = estimateMemory(keys, keyBytes, collection, encodingConfig(p), versionOf(p));

  const findings: Finding[] = [RANGE_CAVEAT];

  if (!est.encoding.compact) {
    findings.unshift(
      f("REDIS-CAP-ENCODING", "high", `These keys use ${est.encoding.encoding}, not a compact encoding`, est.encoding.reason,
        `The pointer-based encoding costs meaningfully more per key than a listpack: measured at 1.5x to 3.4x here depending on value size, and largest when values are small. ${est.encoding.reason}.`,
        "If the data allows it, staying under the threshold is the single largest memory saving available. Raising the threshold trades CPU for memory, because operations on a listpack are linear."),
    );
  }
  if (est.overheadShare > 0.5) {
    findings.push(
      f("REDIS-CAP-OVERHEAD", "medium", `${Math.round(est.overheadShare * 100)}% of this is overhead, not data`, "per key",
        "Key names, the dictionary entry, the robj wrapper and allocator rounding dominate when values are small. A million tiny keys is mostly bookkeeping.",
        "Shorten key names, and consider packing many small values into one hash, which pays the per-key overhead once instead of N times."),
    );
  }
  if (keyBytes > 40) {
    findings.push(
      f("REDIS-CAP-KEYNAME", "medium", `Key names average ${keyBytes} bytes`, "key-bytes",
        `At ${keys.toLocaleString("en-US")} keys that is ${formatBytes(keyBytes * keys)} of key names alone, before any value.`,
        "Shorten the prefix. Key names are stored in full, per key, forever."),
    );
  }

  const lines = [
    `encoding        ${est.encoding.encoding}  (${est.encoding.reason})`,
    `key name        ${formatBytes(est.keyBytes)} including the dict entry`,
    `value           ${formatRange(est.valueLow, est.valueHigh)}`,
    `per key         ${formatRange(est.perKeyLow, est.perKeyHigh)}`,
    ``,
    `${keys.toLocaleString("en-US")} keys   ${formatRange(est.totalLow, est.totalHigh)}`,
  ];

  return {
    verdict: ok(
      `${formatRange(est.totalLow, est.totalHigh)} for ${keys.toLocaleString("en-US")} keys`,
      `${est.encoding.encoding} encoding on Redis ${versionOf(p)}. Set maxmemory above the top of this range, with headroom for replication and client buffers.`,
    ),
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Breakdown",
    formattedApply: false,
  };
}

// --- 2. key count to memory -------------------------------------------------

export function analyzeKeyMemory(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give a key count and an average key and value size.");
  const p = parseParams(input);
  const keyBytes = num(p, "key-bytes", 30);
  const valueBytes = num(p, "value-bytes", 100);
  const counts = [100_000, 1_000_000, 10_000_000, 100_000_000];
  const given = num(p, "keys", 0);
  if (given > 0) counts.unshift(given);

  const rows = counts.map((n) => {
    const est = estimateMemory(n, keyBytes, { type: "string", elements: 1, elementBytes: valueBytes });
    return `${n.toLocaleString("en-US").padStart(13)}  ${formatRange(est.totalLow, est.totalHigh)}`;
  });

  const one = estimateMemory(1, keyBytes, { type: "string", elements: 1, elementBytes: valueBytes });

  return {
    verdict: ok(
      `${formatBytes(one.perKeyLow)} per key`,
      `A ${valueBytes} byte string under a ${keyBytes} byte name. ${Math.round(one.overheadShare * 100)}% of that is overhead rather than data.`,
    ),
    findings: [
      RANGE_CAVEAT,
      f("REDIS-CAP-SMALLVALUE", valueBytes < 64 ? "medium" : "info",
        valueBytes < 64 ? "Small values pay a large fixed cost" : "Per-key overhead is fixed",
        "per key",
        `Every key costs roughly ${formatBytes(one.keyBytes)} before its value, whatever the value is. At small values that dominates.`,
        "Group related small values into a hash. One hash of 100 fields costs far less than 100 keys."),
    ],
    formatted: `        keys  memory\n${rows.join("\n")}`,
    formattedLabel: "At each scale",
    formattedApply: false,
  };
}

// --- 3. encoding threshold --------------------------------------------------

export function analyzeEncodingThreshold(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the collection: type, elements and value size.");
  const p = parseParams(input);
  const config = encodingConfig(p);
  const version = versionOf(p);
  const base = collectionFrom(p);
  const keys = num(p, "keys", 1_000_000);
  const keyBytes = num(p, "key-bytes", 24);

  const at = (elements: number) => {
    const est = estimateMemory(keys, keyBytes, { ...base, elements }, config, version);
    return { elements, est };
  };

  const limit =
    base.type === "hash" ? config.hashMaxListpackEntries
    : base.type === "zset" ? config.zsetMaxListpackEntries
    : base.type === "set" ? config.setMaxListpackEntries
    : config.listMaxListpackSize;

  const below = at(limit);
  const above = at(limit + 1);
  const ratio = below.est.totalLow === 0 ? 0 : above.est.totalLow / below.est.totalLow;
  const current = at(base.elements);

  const findings: Finding[] = [RANGE_CAVEAT];
  if (ratio > 1.4) {
    findings.unshift(
      f("REDIS-CAP-CLIFF", "high", `Crossing the threshold multiplies memory by about ${ratio.toFixed(1)}x`, `${limit} to ${limit + 1} elements`,
        `At ${limit} elements the collection is a ${below.est.encoding.encoding} and at ${limit + 1} it is a ${above.est.encoding.encoding}. One extra field per key is the difference between ${formatBytes(below.est.totalLow)} and ${formatBytes(above.est.totalLow)}.`,
        "This is why a dataset can grow sharply with no code change. The multiple is largest when values are small, because the per-element overhead dominates. Either keep collections under the threshold by design, or raise it knowing that listpack operations are O(n)."),
    );
  }
  if (base.elements > limit) {
    findings.push(
      f("REDIS-CAP-OVER", "high", "The described collection is already past the threshold", `${base.elements} elements`,
        `It uses ${current.est.encoding.encoding}. ${current.est.encoding.reason}.`,
        `Raising the threshold above ${base.elements} would return it to the compact encoding, at the cost of linear-time lookups within each key.`),
    );
  }

  const rows = [limit - 1, limit, limit + 1, limit * 2].map((n) => {
    const r = at(n);
    return `${String(n).padStart(6)}  ${r.est.encoding.encoding.padEnd(10)} ${formatRange(r.est.totalLow, r.est.totalHigh)}`;
  });

  return {
    verdict: ok(
      `The cliff is between ${limit} and ${limit + 1} elements`,
      `A ${base.type} on Redis ${version} switches from ${below.est.encoding.encoding} to ${above.est.encoding.encoding} there, for about ${ratio.toFixed(1)}x the memory.`,
    ),
    findings,
    formatted: `elements  encoding   total for ${keys.toLocaleString("en-US")} keys\n${rows.join("\n")}`,
    formattedLabel: "Across the threshold",
    formattedApply: false,
  };
}

// --- 4. bitmap --------------------------------------------------------------

export function analyzeBitmap(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the highest bit offset you will set.");
  const p = parseParams(input);
  const highest = num(p, "highest-bit", num(p, "users", 1_000_000));
  const setBits = num(p, "set-bits", 0);
  const keys = num(p, "keys", 1);
  const bytes = bitmapBytes(highest);

  const findings: Finding[] = [
    f("REDIS-BITMAP-DENSE", "high", "A bitmap is allocated by its HIGHEST bit, not its set bits", `bit ${highest.toLocaleString("en-US")}`,
      `SETBIT key ${highest} 1 allocates ${formatBytes(bytes)} immediately, even with one bit set. Redis strings are not sparse.`,
      "If the ids are sparse, a set or a Bloom filter is far smaller. A bitmap wins only when the population is dense."),
  ];

  if (setBits > 0 && setBits < highest / 100) {
    const density = (setBits / highest) * 100;
    findings.push(
      f("REDIS-BITMAP-SPARSE", "high", `Only ${density.toFixed(2)}% of the bits are set`, "density",
        `${formatBytes(bytes)} is being spent to record ${setBits.toLocaleString("en-US")} values. A set of 64-bit integers holding the same information would be roughly ${formatBytes(setBits * 16)}.`,
        "Use a set, or an intset if the values are integers, until the density justifies a bitmap. The crossover is around 1 in 64."),
    );
  }

  return {
    verdict: ok(
      `${formatBytes(bytes)} per bitmap`,
      `${keys > 1 ? `${formatBytes(bytes * keys)} across ${keys.toLocaleString("en-US")} bitmaps. ` : ""}Decided entirely by the highest bit offset.`,
    ),
    findings: [...findings, RANGE_CAVEAT],
    formatted: [
      `highest bit     ${highest.toLocaleString("en-US")}`,
      `raw bytes       ${formatBytes(Math.floor(highest / 8) + 1)}`,
      `with overhead   ${formatBytes(bytes)}`,
      keys > 1 ? `across ${keys} keys  ${formatBytes(bytes * keys)}` : "",
    ].filter((l) => l !== "").join("\n"),
    formattedLabel: "Bitmap size",
    formattedApply: false,
  };
}

// --- 5. hyperloglog ---------------------------------------------------------

export function analyzeHyperloglog(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the cardinality you expect to count.");
  const p = parseParams(input);
  const cardinality = num(p, "cardinality", 1_000_000);
  const keys = num(p, "keys", 1);
  const hll = hyperloglog(cardinality);
  const exact = cardinality * 16 + cardinality * 24;

  return {
    verdict: ok(
      `${formatBytes(hll.bytes)} regardless of cardinality`,
      `${hll.representation} representation, with a standard error of ${hll.errorPercent}%. A set holding the same ${cardinality.toLocaleString("en-US")} members would be roughly ${formatBytes(exact)}.`,
    ),
    findings: [
      f("REDIS-HLL-FIXED", "info", "The dense representation is capped at 12 KB", "size",
        "That ceiling holds whether you count a thousand distinct values or a billion. The error stays at 0.81% either way, because it is a function of the register count rather than of cardinality.",
        "Nothing to change. This is the property that makes HyperLogLog worth using."),
      f("REDIS-HLL-APPROX", cardinality < 1000 ? "medium" : "info",
        cardinality < 1000 ? "At small cardinalities a set is exact and barely larger" : "The count is approximate, always",
        "accuracy",
        cardinality < 1000
          ? `${formatBytes(exact)} for an exact set against ${formatBytes(hll.bytes)} for an approximate one is not a saving worth the error.`
          : `Roughly ±${Math.round(cardinality * hll.errorPercent / 100).toLocaleString("en-US")} at this cardinality. PFCOUNT never returns an exact number.`,
        cardinality < 1000 ? "Use a set below a few thousand distinct values." : "Do not use it where the number is reported as exact, for billing or for reconciliation."),
      f("REDIS-HLL-MERGE", "info", "PFMERGE is the reason to use it", "merging",
        "Two HyperLogLogs merge into one with no loss beyond the standard error, which is what makes daily uniques roll up into weekly and monthly without storing the members.",
        "Store one per period and merge on read."),
      RANGE_CAVEAT,
    ],
    formatted: [
      `cardinality     ${cardinality.toLocaleString("en-US")}`,
      `representation  ${hll.representation}`,
      `size            ${formatBytes(hll.bytes)}${keys > 1 ? `  (${formatBytes(hll.bytes * keys)} across ${keys})` : ""}`,
      `standard error  ${hll.errorPercent}%  (about ±${Math.round(cardinality * hll.errorPercent / 100).toLocaleString("en-US")})`,
      `exact set       ${formatBytes(exact)}`,
    ].join("\n"),
    formattedLabel: "HyperLogLog against an exact set",
    formattedApply: false,
  };
}

// --- 6. cluster sizing ------------------------------------------------------

export function analyzeClusterSizing(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the dataset size and the memory per node.");
  const p = parseParams(input);
  const dataset = num(p, "dataset", 100 * 1024 ** 3);
  const nodeMemory = num(p, "node-memory", 32 * 1024 ** 3);
  const replicas = num(p, "replicas", 1);
  const usable = num(p, "usable-fraction", 0.6);

  const perNodeUsable = nodeMemory * usable;
  const primaries = Math.max(1, Math.ceil(dataset / perNodeUsable));
  const total = primaries * (1 + replicas);
  const slotsPer = Math.floor(16384 / primaries);

  const findings: Finding[] = [
    f("REDIS-CLUSTER-HEADROOM", "high", `Only ${Math.round(usable * 100)}% of each node is usable for data`, "usable-fraction",
      "The rest goes to replication buffers, client output buffers, the fork a BGSAVE performs and allocator fragmentation. A node run at 90% of its memory will be OOM killed during a save.",
      "Keep maxmemory at roughly 60 to 70% of the machine. This is the assumption most cluster plans get wrong."),
    RANGE_CAVEAT,
  ];

  if (primaries < 3) {
    findings.unshift(
      f("REDIS-CLUSTER-MIN", "high", "Redis Cluster needs at least three primaries", `${primaries} would fit the data`,
        "With fewer than three, the failover quorum cannot be reached: a majority of primaries must agree a node is down.",
        "Use three primaries even when one would hold the data, or run a single instance with replicas instead of a cluster."),
    );
  }
  if (replicas === 0) {
    findings.unshift(
      f("REDIS-CLUSTER-NOREPLICA", "critical", "No replicas means no failover", "replicas",
        "If a primary fails, its slots are unserved. With cluster-require-full-coverage on, which is the default, the entire cluster stops serving.",
        "One replica per primary is the minimum for a cluster that can survive a node loss."),
    );
  }

  return {
    verdict: ok(
      `${Math.max(3, primaries)} primaries and ${Math.max(3, primaries) * replicas} replicas`,
      `${formatBytes(dataset)} across nodes with ${formatBytes(nodeMemory)} each, at ${Math.round(usable * 100)}% usable. About ${slotsPer.toLocaleString("en-US")} slots per primary.`,
    ),
    findings,
    formatted: [
      `dataset          ${formatBytes(dataset)}`,
      `per node usable  ${formatBytes(perNodeUsable)} of ${formatBytes(nodeMemory)}`,
      `primaries        ${Math.max(3, primaries)}${primaries < 3 ? "  (raised to the cluster minimum)" : ""}`,
      `replicas         ${Math.max(3, primaries) * replicas}`,
      `total nodes      ${Math.max(3, primaries) + Math.max(3, primaries) * replicas}`,
      `slots per node   ${slotsPer.toLocaleString("en-US")}`,
      `total memory     ${formatBytes(nodeMemory * total)}`,
    ].join("\n"),
    formattedLabel: "Cluster shape",
    formattedApply: false,
  };
}

// --- 7. persistence size ----------------------------------------------------

export function analyzePersistenceSize(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the dataset size and the write rate.");
  const p = parseParams(input);
  const dataset = num(p, "dataset", 10 * 1024 ** 3);
  const writesPerSecond = num(p, "writes-per-second", 5000);
  const bytesPerWrite = num(p, "bytes-per-write", 120);
  const rewritePercentage = num(p, "auto-aof-rewrite-percentage", 100);

  const rdb = Math.round(dataset * 0.7);
  const aofPerHour = writesPerSecond * bytesPerWrite * 3600;
  const aofAtRewrite = dataset * (1 + rewritePercentage / 100);
  const peakDisk = rdb + aofAtRewrite + dataset;

  return {
    verdict: ok(
      `Plan for ${formatBytes(peakDisk)} of disk`,
      `An RDB of about ${formatBytes(rdb)}, an AOF that grows to ${formatBytes(aofAtRewrite)} before rewriting, and the rewrite needs room for both copies at once.`,
    ),
    findings: [
      f("REDIS-PERSIST-FORK", "critical", "BGSAVE and AOF rewrite fork the process", "memory, not disk",
        "The child shares memory copy-on-write, so the extra memory needed is proportional to how much is WRITTEN during the save, not to the dataset. On a write-heavy instance this can approach a full second copy.",
        "Size the machine for the fork, not only for the dataset. This is the most common cause of a Redis instance being OOM killed."),
      f("REDIS-PERSIST-PEAK", "high", "A rewrite needs the old and new AOF at the same time", "disk",
        `Peak disk is roughly ${formatBytes(peakDisk)}, not the ${formatBytes(dataset)} the dataset suggests.`,
        "Provision for the peak. A full disk during a rewrite stops writes with MISCONF."),
      f("REDIS-PERSIST-GROWTH", "medium", `The AOF grows about ${formatBytes(aofPerHour)} per hour at this write rate`, "aof growth",
        "auto-aof-rewrite-percentage triggers a rewrite when the file has grown by that percentage over its size after the last one, so the rewrite interval depends on the write rate rather than on the clock.",
        "Check that the rewrite frequency is acceptable. Very frequent rewrites mean constant forking."),
      RANGE_CAVEAT,
    ],
    formatted: [
      `dataset            ${formatBytes(dataset)}`,
      `RDB (compressed)   ${formatBytes(rdb)}`,
      `AOF growth / hour  ${formatBytes(aofPerHour)}`,
      `AOF at rewrite     ${formatBytes(aofAtRewrite)}`,
      `peak disk needed   ${formatBytes(peakDisk)}`,
    ].join("\n"),
    formattedLabel: "Disk",
    formattedApply: false,
  };
}

// --- 8. replication bandwidth -----------------------------------------------

export function analyzeReplicationBandwidth(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the write rate and the replica count.");
  const p = parseParams(input);
  const writesPerSecond = num(p, "writes-per-second", 10000);
  const bytesPerWrite = num(p, "bytes-per-write", 150);
  const replicas = num(p, "replicas", 2);
  const dataset = num(p, "dataset", 10 * 1024 ** 3);
  const backlog = num(p, "repl-backlog-size", 1024 ** 2);

  const perReplica = writesPerSecond * bytesPerWrite;
  const total = perReplica * replicas;
  const backlogSeconds = perReplica === 0 ? Infinity : backlog / perReplica;

  const findings: Finding[] = [
    f("REDIS-REPL-FULLSYNC", "high", `A full resync transfers ${formatBytes(dataset)} per replica`, "resync",
      "It happens whenever a replica falls outside the backlog, which includes any restart of a replica that was disconnected for longer than the backlog covers.",
      "Size repl-backlog-size for the longest expected disconnection, and stagger replica restarts."),
    RANGE_CAVEAT,
  ];

  if (backlogSeconds < 60) {
    findings.unshift(
      f("REDIS-REPL-BACKLOG", "critical", `The backlog covers only ${backlogSeconds.toFixed(1)} seconds of writes`, "repl-backlog-size",
        `At ${formatBytes(perReplica)}/s per replica, a ${formatBytes(backlog)} backlog is exhausted almost immediately. Any disconnection longer than that forces a full resync of the whole dataset.`,
        `Raise repl-backlog-size. To cover five minutes at this write rate it needs to be about ${formatBytes(perReplica * 300)}.`),
    );
  }

  return {
    verdict: ok(
      `${formatBytes(total)}/s of replication traffic`,
      `${formatBytes(perReplica)}/s to each of ${replicas} replicas. The backlog covers ${backlogSeconds === Infinity ? "unlimited" : `${backlogSeconds.toFixed(1)} seconds`} of disconnection before a full resync is required.`,
    ),
    findings,
    formatted: [
      `write rate         ${writesPerSecond.toLocaleString("en-US")}/s at ${bytesPerWrite} bytes`,
      `per replica        ${formatBytes(perReplica)}/s`,
      `total outbound     ${formatBytes(total)}/s  (${formatBytes(total * 86400)} per day)`,
      `backlog covers     ${backlogSeconds === Infinity ? "unlimited" : `${backlogSeconds.toFixed(1)} s`}`,
      `full resync cost   ${formatBytes(dataset)} per replica`,
    ].join("\n"),
    formattedLabel: "Replication",
    formattedApply: false,
  };
}

// --- 9. connection pool -----------------------------------------------------

export function analyzeConnectionPool(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the instance count, pool size and command latency.");
  const p = parseParams(input);
  const instances = num(p, "app-instances", 20);
  const poolSize = num(p, "pool-size", 10);
  const maxclients = num(p, "maxclients", 10000);
  const latencyMs = num(p, "command-latency-ms", 0.2);

  const connections = instances * poolSize;
  const share = (connections / maxclients) * 100;
  const perConnectionMemory = 20 * 1024;
  const throughputPerConnection = 1000 / latencyMs;

  const findings: Finding[] = [
    f("REDIS-POOL-SINGLETHREAD", "info", "More connections do not mean more throughput", "concurrency",
      `Redis executes commands on one thread, so ${connections} connections share the same executor. At ${latencyMs} ms per command a single connection sustains about ${Math.round(throughputPerConnection).toLocaleString("en-US")} ops/s.`,
      "Size the pool for concurrency of the application, not for Redis throughput. Pipelining raises throughput; more connections mostly does not."),
    RANGE_CAVEAT,
  ];

  if (share > 70) {
    findings.unshift(
      f("REDIS-POOL-MAXCLIENTS", "critical", `${connections.toLocaleString("en-US")} connections is ${share.toFixed(0)}% of maxclients`, "maxclients",
        "At the limit new connections are refused, and a deployment that briefly doubles instance count will cross it.",
        `Raise maxclients, or lower the pool size. Also note each connection costs roughly ${formatBytes(perConnectionMemory)} of buffers, so ${connections} of them is about ${formatBytes(connections * perConnectionMemory)}.`),
    );
  }

  return {
    verdict: ok(
      `${connections.toLocaleString("en-US")} connections`,
      `${instances} instances at ${poolSize} each, which is ${share.toFixed(0)}% of maxclients and roughly ${formatBytes(connections * perConnectionMemory)} of connection buffers.`,
    ),
    findings,
    formatted: [
      `app instances      ${instances}`,
      `pool per instance  ${poolSize}`,
      `total connections  ${connections.toLocaleString("en-US")}`,
      `share of maxclients ${share.toFixed(1)}%`,
      `buffer memory      ${formatBytes(connections * perConnectionMemory)}`,
      `per connection ops  about ${Math.round(throughputPerConnection).toLocaleString("en-US")}/s`,
    ].join("\n"),
    formattedLabel: "Pool",
    formattedApply: false,
  };
}

// --- 10. pipeline -----------------------------------------------------------

export function analyzePipeline(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the command count and the network round-trip time.");
  const p = parseParams(input);
  const commands = num(p, "commands", 10000);
  const rttMs = num(p, "rtt-ms", 0.5);
  const batch = num(p, "pipeline-depth", 100);
  const serverMs = num(p, "server-time-ms", 0.02);

  const sequential = commands * (rttMs + serverMs);
  const pipelined = Math.ceil(commands / batch) * rttMs + commands * serverMs;
  const speedup = pipelined === 0 ? 0 : sequential / pipelined;

  return {
    verdict: ok(
      `${speedup.toFixed(0)}x faster pipelined`,
      `${(sequential / 1000).toFixed(2)} s sequentially against ${(pipelined / 1000).toFixed(2)} s in batches of ${batch}. The saving is round trips, not server work.`,
    ),
    findings: [
      f("REDIS-PIPE-RTT", "info", "Pipelining removes round trips, not execution time", "method",
        `Server time is ${serverMs} ms per command either way. What disappears is ${(commands - Math.ceil(commands / batch)).toLocaleString("en-US")} network round trips.`,
        "This is why pipelining helps enormously over a network and barely at all over a unix socket."),
      f("REDIS-PIPE-MEMORY", batch > 10000 ? "high" : "medium",
        batch > 10000 ? `A batch of ${batch.toLocaleString("en-US")} is large enough to be a problem` : "Replies for the whole batch buffer in memory",
        "pipeline-depth",
        "The client holds every reply until the batch completes, and the server holds the output in the client output buffer. A very large batch can hit client-output-buffer-limit and have the connection closed.",
        "Batches of a few hundred to a few thousand capture almost all the benefit. Beyond that the returns are small and the risks are not."),
      f("REDIS-PIPE-ATOMIC", "info", "A pipeline is not a transaction", "semantics",
        "Commands from other clients can interleave between the commands in a pipeline. Only MULTI/EXEC or a script is atomic.",
        "Use MULTI or a Lua script where atomicity is required."),
      RANGE_CAVEAT,
    ],
    formatted: [
      `commands           ${commands.toLocaleString("en-US")}`,
      `round trip         ${rttMs} ms`,
      `sequential         ${(sequential / 1000).toFixed(2)} s`,
      `pipelined (${batch})   ${(pipelined / 1000).toFixed(2)} s`,
      `speedup            ${speedup.toFixed(1)}x`,
    ].join("\n"),
    formattedLabel: "Round trips",
    formattedApply: false,
  };
}

// --- 11. cache hit rate -----------------------------------------------------

export function analyzeCacheHitRate(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the request rate and the hit ratio.");
  const p = parseParams(input);
  const requests = num(p, "requests-per-second", 10000);
  const hitRate = num(p, "hit-rate", 95) / 100;
  const backendMs = num(p, "backend-latency-ms", 50);
  const cacheMs = num(p, "cache-latency-ms", 0.3);

  const misses = requests * (1 - hitRate);
  const avgLatency = hitRate * cacheMs + (1 - hitRate) * backendMs;
  const at99 = requests * 0.01;
  const at90 = requests * 0.1;

  return {
    verdict: ok(
      `${misses.toLocaleString("en-US")} requests/s reach the backend`,
      `At ${(hitRate * 100).toFixed(1)}% hit rate. Average latency ${avgLatency.toFixed(2)} ms, dominated by the ${((1 - hitRate) * backendMs / avgLatency * 100).toFixed(0)}% of it that is misses.`,
    ),
    findings: [
      f("REDIS-CACHE-NONLINEAR", "high", "Hit rate and backend load are not proportional", "sensitivity",
        `Going from 99% to 90% hit rate is a 9 point drop and a ${(at90 / at99).toFixed(0)}x increase in backend traffic: ${at99.toLocaleString("en-US")}/s becomes ${at90.toLocaleString("en-US")}/s.`,
        "Size the backend for the hit rate you get during a cache flush or a cold start, not for the steady state."),
      f("REDIS-CACHE-STAMPEDE", "high", "A cold cache sends every request to the backend at once", "stampede",
        `At ${requests.toLocaleString("en-US")}/s a restart or a mass eviction means the backend briefly sees all of it.`,
        "Use a lock or a single-flight so only one request per key repopulates, and stagger TTLs so a batch of keys does not expire together."),
      f("REDIS-CACHE-LATENCY", "info", "The average hides the shape", "latency",
        `Hits are ${cacheMs} ms and misses ${backendMs} ms. The average of ${avgLatency.toFixed(2)} ms describes almost no individual request.`,
        "Report percentiles. The p99 is roughly the backend latency whenever the miss rate exceeds 1%."),
      RANGE_CAVEAT,
    ],
    formatted: [
      `requests/s         ${requests.toLocaleString("en-US")}`,
      `hit rate           ${(hitRate * 100).toFixed(1)}%`,
      `backend requests/s ${misses.toLocaleString("en-US")}`,
      `average latency    ${avgLatency.toFixed(2)} ms`,
      ``,
      `at 99% hit rate    ${at99.toLocaleString("en-US")}/s to the backend`,
      `at 95% hit rate    ${(requests * 0.05).toLocaleString("en-US")}/s`,
      `at 90% hit rate    ${at90.toLocaleString("en-US")}/s`,
    ].join("\n"),
    formattedLabel: "Backend load",
    formattedApply: false,
  };
}

// --- 12. eviction simulator -------------------------------------------------

export function analyzeEviction(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give maxmemory, the policy and the write rate.");
  const p = parseParams(input);
  const maxmemory = num(p, "maxmemory", 4 * 1024 ** 3);
  const policy = str(p, "maxmemory-policy", "noeviction").toLowerCase();
  const dataset = num(p, "dataset", 6 * 1024 ** 3);
  const withTtl = num(p, "keys-with-ttl-percent", 0);

  const over = dataset > maxmemory;
  const excess = Math.max(0, dataset - maxmemory);
  const findings: Finding[] = [RANGE_CAVEAT];

  if (policy === "noeviction") {
    findings.unshift(
      f("REDIS-EVICT-NOEVICTION", over ? "critical" : "high", "noeviction refuses writes at the limit", "maxmemory-policy",
        over
          ? `The dataset is ${formatBytes(excess)} over maxmemory, so every write is already failing with OOM while reads keep working.`
          : "This is the default. When the limit is reached, writes fail with OOM and reads continue, which for a cache is an outage and for a datastore is correct.",
        "allkeys-lru or allkeys-lfu for a cache. Keep noeviction only where losing data is worse than refusing writes."),
    );
  } else if (policy.startsWith("volatile-") && withTtl < 100) {
    findings.unshift(
      f("REDIS-EVICT-VOLATILE", withTtl === 0 ? "critical" : "high", `${policy} can only evict the ${withTtl}% of keys that have a TTL`, "maxmemory-policy",
        withTtl === 0
          ? "No key has a TTL, so there is nothing eligible to evict and this behaves exactly like noeviction: writes fail at the limit."
          : `Only ${withTtl}% of the keyspace is eligible, so the pressure falls entirely on those keys and they are evicted far earlier than their TTL.`,
        "Either give every key a TTL, or use the allkeys- variant."),
    );
  }

  findings.push(
    f("REDIS-EVICT-APPROX", "info", "LRU and LFU are approximate", "sampling",
      `Redis samples maxmemory-samples keys, 5 by default, and evicts the best candidate from the sample rather than the true least-recently-used key.`,
      "Raising maxmemory-samples improves accuracy and costs CPU on every eviction. 10 is a common compromise."),
    f("REDIS-EVICT-LAZY", "info", "Expired keys are not freed on time", "expiry",
      "Expiry is lazy plus a sampling cycle, so memory does not drop the moment a batch of TTLs passes. Under memory pressure eviction picks up the slack, which makes the two hard to tell apart.",
      "Compare expired_keys against evicted_keys in INFO. They are different events with different meanings."),
  );

  return {
    verdict: over
      ? bad(`${formatBytes(excess)} over maxmemory`, `With ${policy}, ${policy === "noeviction" ? "writes are refused" : "keys are being evicted continuously to stay under the limit"}.`)
      : ok(`${formatBytes(maxmemory - dataset)} of headroom`, `${formatBytes(dataset)} against a ${formatBytes(maxmemory)} limit, with policy ${policy}.`),
    findings,
    formatted: [
      `maxmemory        ${formatBytes(maxmemory)}`,
      `dataset          ${formatBytes(dataset)}`,
      `policy           ${policy}`,
      `keys with a TTL  ${withTtl}%`,
      over ? `OVER by          ${formatBytes(excess)}` : `headroom         ${formatBytes(maxmemory - dataset)}`,
    ].join("\n"),
    formattedLabel: "Eviction",
    formattedApply: false,
  };
}

// --- 13. cost estimator -----------------------------------------------------

export function analyzeCost(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the node shape, the count and your own rates.");
  const p = parseParams(input);
  const nodes = num(p, "nodes", 6);
  const hourlyPerNode = num(p, "node-hourly", 0.2);
  const memoryPerNode = num(p, "node-memory", 16 * 1024 ** 3);
  const egressGib = num(p, "egress-gib-month", 500);
  const egressRate = num(p, "egress-per-gib", 0.09);
  const backupGib = num(p, "backup-gib", 200);
  const backupRate = num(p, "backup-per-gib-month", 0.023);

  const compute = nodes * hourlyPerNode * 730;
  const egress = egressGib * egressRate;
  const backup = backupGib * backupRate;
  const total = compute + egress + backup;
  const money = (n: number) => `$${n.toFixed(2)}`;

  return {
    verdict: ok(
      `${money(total)} per month`,
      `${money(compute)} compute, ${money(egress)} egress, ${money(backup)} backup, at the rates you supplied.`,
    ),
    findings: [
      f("REDIS-COST-RATES", "info", "These are your rates, so nothing here goes stale", "method",
        "No price table is bundled, because rates differ by region, commitment and negotiated discount and any table shipped in a tool is wrong within months.",
        "Keep the rates in the input so the calculation can be re-run when they change."),
      f("REDIS-COST-EGRESS", egress > compute * 0.2 ? "high" : "info",
        egress > compute * 0.2 ? `Egress is ${((egress / total) * 100).toFixed(0)}% of the bill` : "Cross-zone traffic is billable on most clouds",
        "egress",
        "Replication between availability zones and consumer reads both cross zone boundaries and are usually charged per gigabyte. On a busy cluster this can exceed the instance cost.",
        "Consider replica reads from the same zone, and check whether your provider charges for intra-region cross-AZ traffic."),
      f("REDIS-COST-MEMORY", "info", `${formatBytes(memoryPerNode * nodes)} of memory provisioned`, "capacity",
        "Only about 60 to 70% of it is usable for data once replication buffers, client buffers and fork headroom are accounted for.",
        `Usable dataset is roughly ${formatBytes(memoryPerNode * nodes * 0.65)}, not the provisioned figure.`),
      RANGE_CAVEAT,
    ],
    formatted: [
      `compute   ${nodes} x ${money(hourlyPerNode)}/h x 730 h   ${money(compute)}`,
      `egress    ${egressGib} GiB x ${money(egressRate)}          ${money(egress)}`,
      `backup    ${backupGib} GiB x ${money(backupRate)}          ${money(backup)}`,
      ``,
      `total per month                    ${money(total)}`,
      `per year                           ${money(total * 12)}`,
    ].join("\n"),
    formattedLabel: "Monthly cost",
    formattedApply: false,
  };
}
