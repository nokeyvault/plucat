// Redis memory estimation.
//
// This module exists because "how much memory will N keys take" is the question
// people ask most and the one with the least honest answer available. The
// answer depends on four things, three of which nobody accounts for:
//
//   1. **The encoding**, which flips based on configurable thresholds. A hash
//      with 128 fields uses a listpack, one with 129 uses a hashtable, and the
//      difference is roughly an order of magnitude per key.
//   2. **The Redis version.** 7.0 replaced ziplist with listpack for hashes and
//      sorted sets, and 7.2 extended listpacks to sets. The same data on 6.2
//      and 7.2 occupies different amounts.
//   3. **jemalloc size classes.** Allocations round up to the next class, so a
//      57-byte allocation costs 64 bytes and a 129-byte one costs 160. Across
//      millions of keys the rounding IS the overhead.
//   4. **The key name**, which is a full sds string per key and is very often
//      longer than the value.
//
// So every figure here is a RANGE, and the module refuses to pretend otherwise.
// A single number would be more satisfying and would be wrong, and the failure
// mode of a wrong number is a capacity plan built on it.
//
// The constants are transcribed from Redis's own sizes on a 64-bit build. They
// are approximations of a real allocator's behaviour, not a simulation of it,
// and the page says so.

export type RedisVersion = "6.2" | "7.0" | "7.2" | "7.4";

/** The data types this estimates. */
export type RedisType = "string" | "hash" | "list" | "set" | "zset" | "stream";

/**
 * jemalloc size classes on a 64-bit build, up to 16 KiB.
 *
 * Below 16 KiB jemalloc uses these bins and rounds every allocation up to the
 * next one. Above it, allocations round to a 4 KiB page. This is the single
 * largest source of "why is my dataset twice what I calculated".
 */
const SIZE_CLASSES = [
  8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384,
  448, 512, 640, 768, 896, 1024, 1280, 1536, 1792, 2048, 2560, 3072, 3584, 4096,
  5120, 6144, 7168, 8192, 10240, 12288, 14336, 16384,
];

/** Round an allocation the way jemalloc does. */
export function jemalloc(bytes: number): number {
  if (bytes <= 0) return 0;
  for (const size of SIZE_CLASSES) {
    if (bytes <= size) return size;
  }
  // Above 16 KiB, round to the next 4 KiB page.
  return Math.ceil(bytes / 4096) * 4096;
}

/**
 * The sds header cost for a string of a given length.
 *
 * Redis picks the smallest header that fits, which is why a short key is
 * genuinely cheaper rather than just nominally so. Plus one byte for the
 * null terminator Redis keeps for C compatibility.
 */
export function sdsBytes(length: number): number {
  const header =
    length < 32 ? 3 : length < 256 ? 4 : length < 65536 ? 5 : length < 4294967296 ? 9 : 17;
  return jemalloc(header + length + 1);
}

/** A robj, the wrapper every top-level value carries. */
export const ROBJ_BYTES = 16;

/**
 * Per-key overhead in the main dictionary, before the key or value.
 *
 * A dictEntry is three pointers, and the hash table itself carries roughly one
 * more pointer per entry amortised across its bucket array, which is sized to a
 * power of two and so is between 1x and 2x the entry count.
 */
export const DICT_ENTRY_BYTES = 24;
export const DICT_BUCKET_BYTES = 8;

/** Thresholds that decide the encoding. Every one is configurable. */
export interface EncodingConfig {
  hashMaxListpackEntries: number;
  hashMaxListpackValue: number;
  listMaxListpackSize: number;
  setMaxIntsetEntries: number;
  setMaxListpackEntries: number;
  setMaxListpackValue: number;
  zsetMaxListpackEntries: number;
  zsetMaxListpackValue: number;
}

export const DEFAULT_ENCODING: EncodingConfig = {
  hashMaxListpackEntries: 128,
  hashMaxListpackValue: 64,
  listMaxListpackSize: 128,
  setMaxIntsetEntries: 512,
  setMaxListpackEntries: 128,
  setMaxListpackValue: 64,
  zsetMaxListpackEntries: 128,
  zsetMaxListpackValue: 64,
};

export interface CollectionInput {
  type: RedisType;
  /** Fields, elements or members per key. Ignored for a string. */
  elements: number;
  /** Average bytes per element value. For a hash this is the field VALUE. */
  elementBytes: number;
  /** Average bytes per field NAME, hashes only. */
  fieldBytes?: number;
  /** True when every set member is an integer, which enables intset. */
  allIntegers?: boolean;
}

export interface EncodingVerdict {
  encoding: string;
  compact: boolean;
  /** Which threshold decided it, so the reader can change the right one. */
  reason: string;
}

/**
 * Which encoding a collection lands in.
 *
 * Version matters: the compact encoding for hashes and sorted sets is a ziplist
 * before 7.0 and a listpack from 7.0, and sets gained listpack in 7.2. The
 * names differ and the memory behaviour is similar, so the important output is
 * compact or not.
 */
export function encodingFor(
  input: CollectionInput,
  config: EncodingConfig,
  version: RedisVersion,
): EncodingVerdict {
  const compactName = version === "6.2" ? "ziplist" : "listpack";
  const { elements, elementBytes } = input;
  const widest = Math.max(elementBytes, input.fieldBytes ?? 0);

  switch (input.type) {
    case "string": {
      if (input.elementBytes <= 44) {
        return { encoding: "embstr", compact: true, reason: "44 bytes or fewer is embedded in the robj" };
      }
      return { encoding: "raw", compact: false, reason: "over 44 bytes, so the sds is a separate allocation" };
    }
    case "hash":
      if (elements > config.hashMaxListpackEntries) {
        return { encoding: "hashtable", compact: false, reason: `more than hash-max-listpack-entries (${config.hashMaxListpackEntries})` };
      }
      if (widest > config.hashMaxListpackValue) {
        return { encoding: "hashtable", compact: false, reason: `a field or value longer than hash-max-listpack-value (${config.hashMaxListpackValue})` };
      }
      return { encoding: compactName, compact: true, reason: "within both hash listpack thresholds" };
    case "zset":
      if (elements > config.zsetMaxListpackEntries) {
        return { encoding: "skiplist", compact: false, reason: `more than zset-max-listpack-entries (${config.zsetMaxListpackEntries})` };
      }
      if (elementBytes > config.zsetMaxListpackValue) {
        return { encoding: "skiplist", compact: false, reason: `a member longer than zset-max-listpack-value (${config.zsetMaxListpackValue})` };
      }
      return { encoding: compactName, compact: true, reason: "within both sorted set listpack thresholds" };
    case "set":
      if (input.allIntegers === true && elements <= config.setMaxIntsetEntries) {
        return { encoding: "intset", compact: true, reason: `all integers and within set-max-intset-entries (${config.setMaxIntsetEntries})` };
      }
      if (version === "6.2") {
        return { encoding: "hashtable", compact: false, reason: "before 7.2 a non-integer set has no compact encoding" };
      }
      if (elements > config.setMaxListpackEntries) {
        return { encoding: "hashtable", compact: false, reason: `more than set-max-listpack-entries (${config.setMaxListpackEntries})` };
      }
      if (elementBytes > config.setMaxListpackValue) {
        return { encoding: "hashtable", compact: false, reason: `a member longer than set-max-listpack-value (${config.setMaxListpackValue})` };
      }
      return { encoding: "listpack", compact: true, reason: "within both set listpack thresholds" };
    case "list":
      if (elements <= config.listMaxListpackSize) {
        return { encoding: compactName, compact: true, reason: `within list-max-listpack-size (${config.listMaxListpackSize})` };
      }
      return { encoding: "quicklist", compact: false, reason: `more than list-max-listpack-size (${config.listMaxListpackSize}), so a linked list of listpacks` };
    case "stream":
      return { encoding: "stream", compact: false, reason: "streams use a radix tree of listpacks regardless of size" };
  }
}

export interface MemoryEstimate {
  /** Bytes for one key including its name, the dict entry and the value. */
  perKeyLow: number;
  perKeyHigh: number;
  /** Total across the key count. */
  totalLow: number;
  totalHigh: number;
  encoding: EncodingVerdict;
  /** How much of the per-key figure is overhead rather than data. */
  overheadShare: number;
  keyBytes: number;
  valueLow: number;
  valueHigh: number;
}

/**
 * Estimate memory for N keys of one shape.
 *
 * The range is deliberate. The low figure assumes the compact encoding packs
 * well and allocations land near a size class boundary; the high figure assumes
 * the pointer-based encoding and worst-case rounding. Real datasets fall
 * between, and which end depends on data this cannot see.
 */
export function estimateMemory(
  keyCount: number,
  keyNameBytes: number,
  input: CollectionInput,
  config: EncodingConfig = DEFAULT_ENCODING,
  version: RedisVersion = "7.2",
): MemoryEstimate {
  const encoding = encodingFor(input, config, version);
  const keyBytes = sdsBytes(keyNameBytes) + DICT_ENTRY_BYTES + DICT_BUCKET_BYTES;

  let valueLow: number;
  let valueHigh: number;

  if (input.type === "string") {
    // embstr packs the robj and the sds into one allocation.
    const raw = encoding.compact
      ? jemalloc(ROBJ_BYTES + 3 + input.elementBytes + 1)
      : ROBJ_BYTES + sdsBytes(input.elementBytes);
    valueLow = raw;
    valueHigh = raw;
  } else if (encoding.compact) {
    // A listpack stores each entry with a small header, typically 1 to 5 bytes
    // for the length plus one backlen byte, and integers are stored as integers.
    const perEntry = input.elementBytes + (input.fieldBytes ?? 0) + 6;
    const packed = 11 + perEntry * input.elements;
    valueLow = ROBJ_BYTES + jemalloc(packed);
    valueHigh = ROBJ_BYTES + jemalloc(Math.round(packed * 1.3));
  } else {
    // Pointer-based: every element is its own allocation plus table overhead.
    const perElementLow =
      sdsBytes(input.elementBytes) +
      (input.fieldBytes !== undefined ? sdsBytes(input.fieldBytes) : 0) +
      DICT_ENTRY_BYTES +
      DICT_BUCKET_BYTES;
    // A skiplist carries level pointers on top, averaging about 1.33 levels.
    const skiplistExtra = input.type === "zset" ? 32 : 0;
    valueLow = ROBJ_BYTES + (perElementLow + skiplistExtra) * input.elements;
    valueHigh = ROBJ_BYTES + Math.round((perElementLow + skiplistExtra) * 1.5) * input.elements;
  }

  const perKeyLow = keyBytes + valueLow;
  const perKeyHigh = keyBytes + valueHigh;
  const dataBytes =
    input.type === "string"
      ? input.elementBytes
      : (input.elementBytes + (input.fieldBytes ?? 0)) * input.elements;

  return {
    perKeyLow,
    perKeyHigh,
    totalLow: perKeyLow * keyCount,
    totalHigh: perKeyHigh * keyCount,
    encoding,
    overheadShare: perKeyLow === 0 ? 0 : 1 - dataBytes / perKeyLow,
    keyBytes,
    valueLow,
    valueHigh,
  };
}

// --- bitmaps and HyperLogLog ------------------------------------------------

/**
 * A bitmap is a plain string, so its size is decided by the HIGHEST bit set.
 *
 * This is the trap: SETBIT key 1000000 1 allocates 125 KB immediately, even
 * though exactly one bit is set. Redis does not store bitmaps sparsely.
 */
export function bitmapBytes(highestBit: number): number {
  if (highestBit < 0) return 0;
  const raw = Math.floor(highestBit / 8) + 1;
  return ROBJ_BYTES + sdsBytes(raw);
}

/** HyperLogLog: sparse below the threshold, dense above, with a fixed ceiling. */
export interface HllEstimate {
  bytes: number;
  representation: "sparse" | "dense";
  /** Standard error is fixed by the register count, not by cardinality. */
  errorPercent: number;
}

export const HLL_DENSE_BYTES = 12288;
export const HLL_STANDARD_ERROR = 0.81;

export function hyperloglog(cardinality: number, sparseMaxBytes = 3000): HllEstimate {
  // The sparse representation grows roughly linearly with distinct elements
  // before converting. The exact size depends on run-length encoding, so this
  // is an approximation and the page says so.
  const sparse = Math.min(sparseMaxBytes, 30 + cardinality * 3);
  if (sparse < sparseMaxBytes) {
    return { bytes: ROBJ_BYTES + sdsBytes(sparse), representation: "sparse", errorPercent: HLL_STANDARD_ERROR };
  }
  return {
    bytes: ROBJ_BYTES + sdsBytes(HLL_DENSE_BYTES),
    representation: "dense",
    errorPercent: HLL_STANDARD_ERROR,
  };
}

// --- formatting -------------------------------------------------------------

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  return `${(bytes / 1024 ** 4).toFixed(2)} TiB`;
}

/** A range, rendered so nobody mistakes it for a measurement. */
export function formatRange(low: number, high: number): string {
  return low === high ? formatBytes(low) : `${formatBytes(low)} to ${formatBytes(high)}`;
}
