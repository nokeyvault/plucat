// Which partition does this key land on, and what happens when the count changes.
//
// Two questions bring people here, and both have an exact answer that no
// dashboard shows them:
//
//   1. "Partition 3 is twice the size of the others. Why?"
//   2. "We went from 6 partitions to 12 and ordering broke. Why?"
//
// The Java client's built-in partitioner, for a record that has a key and no
// explicit partition, is one line:
//
//   Utils.toPositive(Utils.murmur2(serializedKey)) % numPartitions
//
// So the answer is fully computable from the key bytes and the count. Nothing
// about the cluster is needed, which is exactly why this belongs in a tab.
//
// murmur2 is implemented here rather than pulled in, because it is thirty lines
// and because every dependency that claims "murmur2" has to be checked for the
// seed anyway. Kafka uses 0x9747b28c, which is not the murmur2 reference seed,
// so a generic murmurhash package gives a different answer.
//
// Three things this file is careful about, because each is a silent wrong
// answer rather than an error:
//
//   - **The bytes, not the characters.** A StringSerializer key is UTF-8, so
//     `é` is two bytes and hashing its code unit gives a different partition.
//     Everything below hashes `TextEncoder` output.
//   - **toPositive is a mask, not an absolute value.** `hash & 0x7fffffff`, so
//     -790332482 becomes 1357151166 and not 790332482. Those give different
//     partitions. JavaScript makes this worse than Java does: `-6 % 12` is `-6`
//     here, so a missing mask produces negative partition numbers rather than
//     merely wrong ones.
//   - **32-bit multiply.** `Math.imul`, because `k * 0x5bd1e995` in doubles
//     loses the low bits it is supposed to keep once the product passes 2^53.
//
// What this cannot see: a custom `partitioner.class`, an explicit partition set
// on the ProducerRecord (which overrides everything), and what any client other
// than Java does by default. The last one is a finding, not a silence: the
// librdkafka family defaults to a CRC32 partitioner and lands the same key
// somewhere else entirely.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import type {
  Diagram,
  DiagramSegment,
  DiagramTone,
  DiagramTrack,
} from "./diagram";

// ---------------------------------------------------------------------------
// murmur2
// ---------------------------------------------------------------------------

/** The seed Kafka's `Utils.murmur2` uses. Not the murmur2 reference seed. */
export const KAFKA_MURMUR2_SEED = 0x9747b28c;

/**
 * Kafka's `org.apache.kafka.common.utils.Utils.murmur2`, byte for byte.
 *
 * Verified against the six vectors in Kafka's own `UtilsTest.testMurmur2`, and
 * against an independent bigint implementation over random inputs, in
 * `__check-partitioner.ts`. Do not "tidy" this: the shift widths, the
 * fall-through tail and the seed are all load-bearing.
 */
export const murmur2 = (data: Uint8Array): number => {
  const length = data.length;
  const m = 0x5bd1e995;
  const r = 24;

  let h = (KAFKA_MURMUR2_SEED ^ length) | 0;
  const blocks = Math.floor(length / 4);

  for (let i = 0; i < blocks; i++) {
    const at = i * 4;
    // Little-endian, assembled with shifts the way the Java source does. Java
    // writes `+` between the four lanes rather than `|`; the lanes are disjoint
    // so there is never a carry and the two are identical.
    let k =
      data[at] |
      (data[at + 1] << 8) |
      (data[at + 2] << 16) |
      (data[at + 3] << 24);
    k = Math.imul(k, m);
    // Java's `>>>` is a logical shift, so this must not become `>>`. On a
    // negative k the two differ, and roughly half of all k values are negative.
    k ^= k >>> r;
    k = Math.imul(k, m);
    h = Math.imul(h, m);
    h ^= k;
  }

  // The tail. Java writes this as a switch with deliberate fall-through, so
  // case 3 also runs cases 2 and 1, and only case 1 carries the multiply. It is
  // unrolled here because a fall-through switch reads as a bug to every linter
  // and to most readers.
  const tail = length & ~3;
  const rest = length % 4;
  if (rest === 3) h ^= data[tail + 2] << 16;
  if (rest >= 2) h ^= data[tail + 1] << 8;
  if (rest >= 1) {
    h ^= data[tail];
    h = Math.imul(h, m);
  }

  h ^= h >>> 13;
  h = Math.imul(h, m);
  h ^= h >>> 15;

  return h | 0;
};

/**
 * Kafka's `Utils.toPositive`: a mask, not an absolute value. It clears the sign
 * bit, so the result is in [0, 2^31 - 1].
 */
export const toPositive = (hash: number): number => hash & 0x7fffffff;

/** UTF-8 bytes, which is what a `StringSerializer` key is on the wire. */
export const keyBytes = (key: string): Uint8Array =>
  new TextEncoder().encode(key);

/**
 * The partition the Java client's built-in partitioner picks for a keyed
 * record. `partitions` must be at least 1; the caller validates that.
 */
export const partitionForBytes = (
  bytes: Uint8Array,
  partitions: number,
): number => toPositive(murmur2(bytes)) % partitions;

/** Same, from a string key, encoded as UTF-8 first. */
export const partitionForKey = (key: string, partitions: number): number =>
  partitionForBytes(keyBytes(key), partitions);

// ---------------------------------------------------------------------------
// How much a resize moves
// ---------------------------------------------------------------------------

const gcd = (a: number, b: number): number => {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
};

/**
 * The fraction of keys that keep their partition when the count changes from
 * `from` to `to`, for a hash spread evenly over 2^31.
 *
 * It is exactly `gcd(from, to) / max(from, to)`, which is worth knowing because
 * it is so much smaller than people expect. Doubling keeps half. 6 to 7 keeps
 * one key in seven. There is no count you can pick that keeps most of them.
 *
 * Derivation: `h % to === h % from` needs the same residue r under both, so
 * h = r + n*to for some n with n*to divisible by from. Over one period of
 * lcm(from, to) that holds for gcd(from, to) values of h out of max(from, to)
 * candidates per residue class. Checked against the observed rate over 20,000
 * keys in the harness rather than taken on trust.
 */
export const expectedStayFraction = (from: number, to: number): number => {
  if (from < 1 || to < 1) return 0;
  return gcd(from, to) / Math.max(from, to);
};

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/**
 * One line of the key list, decoded.
 *
 * `isNull` is a real state and not a missing value: a record with no key does
 * not reach the hash at all, and saying so is most of the value of this page.
 */
export interface ParsedKey {
  /** 1-based line in the pasted input. */
  line: number;
  /** The line exactly as pasted, before quote decoding. */
  raw: string;
  /** The key, after JSON-quote decoding. Empty string when `isNull`. */
  key: string;
  isNull: boolean;
  /** True when the line was a JSON-quoted string. */
  quoted: boolean;
}

export interface PartitionerInput {
  keys: ParsedKey[];
  partitions: number;
  /** A second count to compare against, from `compare:` or `6 -> 12`. */
  compare: number | null;
}

/**
 * Directive names accepted at the top of the input, with the separators people
 * actually type. `num.partitions` is the broker property, `partitions` is what
 * `kafka-topics --describe` prints, and both get pasted.
 */
const DIRECTIVE =
  /^[ \t]*(partitions?|partition[-_.]?count|num[-_.]?partitions|compare|after|new[-_.]?partitions)[ \t]*[:=][ \t]*(.*?)[ \t]*$/i;

/** `12`, or `6 -> 12` which sets both counts at once. */
const COUNT_VALUE = /^(\d+)(?:[ \t]*(?:->|=>)[ \t]*(\d+))?$/;

/** Kafka's partition index is a signed 32-bit int, so this is the hard ceiling. */
const MAX_PARTITIONS = 2_147_483_647;

/** Above this the tab, not the arithmetic, is the limit. */
const MAX_KEYS = 50_000;

interface Directive {
  name: string;
  value: string;
  line: number;
  /** 1-based column of the first character of the value, for a caret. */
  column: number;
}

interface ParseFailure {
  title: string;
  detail: string;
  line?: number;
  column?: number;
}

/**
 * Split the pasted text into directives and keys.
 *
 * Directives are recognised **only in the leading block**: blank lines and
 * `name: value` lines, up to the first line that is neither. After that every
 * non-blank line is a key exactly as written, including one that happens to
 * look like a directive. That rule exists because a key is arbitrary bytes and
 * quietly dropping a line that could have been a key is the one mistake this
 * tool must never make. It also means there is no comment syntax, on purpose.
 */
export const parsePartitionerInput = (
  src: string,
): PartitionerInput | ParseFailure => {
  // Split on all three line endings. A CRLF file pasted from Windows would
  // otherwise leave a \r on the end of every key, which is a different byte
  // string and a different partition, and nothing on screen would show it.
  const lines = src.split(/\r\n|\r|\n/);

  const directives: Directive[] = [];
  let firstKeyIndex = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const match = DIRECTIVE.exec(line);
    if (!match) {
      firstKeyIndex = i;
      break;
    }
    const value = match[2];
    directives.push({
      name: match[1].toLowerCase().replace(/[-_.]/g, ""),
      value,
      line: i + 1,
      column: value === "" ? line.length + 1 : line.indexOf(value, match[1].length) + 1,
    });
  }

  // --- the counts ----------------------------------------------------------

  let partitions: number | null = null;
  let partitionsLine = 0;
  let compare: number | null = null;
  let compareLine = 0;

  for (const directive of directives) {
    const isCompare =
      directive.name === "compare" ||
      directive.name === "after" ||
      directive.name === "newpartitions";

    if (directive.value === "") {
      return {
        title: `\`${directive.name}\` has no value`,
        detail: `Line ${directive.line} names a setting but gives nothing to read. Write a whole number, for example \`partitions: 12\`.`,
        line: directive.line,
        column: directive.column,
      };
    }

    const value = COUNT_VALUE.exec(directive.value);
    if (!value) {
      return {
        title: `\`${directive.value}\` is not a partition count`,
        detail: describeBadCount(directive.value),
        line: directive.line,
        column: directive.column,
      };
    }

    const first = Number(value[1]);
    const second = value[2] === undefined ? null : Number(value[2]);

    if (isCompare) {
      compare = second ?? first;
      compareLine = directive.line;
      continue;
    }

    if (partitions !== null) {
      return {
        title: "The partition count is given twice",
        detail: `Line ${partitionsLine} and line ${directive.line} both set the count. Delete one, or use \`partitions: ${partitions} -> ${first}\` if you meant to compare the two.`,
        line: directive.line,
        column: directive.column,
      };
    }

    partitions = first;
    partitionsLine = directive.line;
    if (second !== null) {
      compare = second;
      compareLine = directive.line;
    }
  }

  const badCount = (label: string, n: number, line: number) => {
    if (n === 0) {
      return {
        title: `A topic cannot have 0 partitions`,
        detail:
          "The partitioner divides by the count, so zero has no answer. Kafka refuses a topic created with 0 partitions, and `--partitions 0` fails at the CLI. The lowest real value is 1, which means every keyed record goes to the same partition.",
        line,
        column: 1,
      };
    }
    if (n > MAX_PARTITIONS) {
      return {
        title: `${label} is past the maximum partition count`,
        detail: `A partition index is a signed 32-bit integer, so the highest count Kafka can express is ${MAX_PARTITIONS.toLocaleString("en-US")}. Nothing near that is operable, but that is where the arithmetic stops.`,
        line,
        column: 1,
      };
    }
    return null;
  };

  if (partitions === null) {
    return {
      title: "No partition count given",
      detail:
        "The partition a key lands on is the hash modulo the count, so the count is not optional: the same key answers differently for every topic. Add a first line reading `partitions: 12`, using the number `kafka-topics --describe` reports for your topic.",
    };
  }

  const partitionsProblem = badCount("That", partitions, partitionsLine);
  if (partitionsProblem) return partitionsProblem;

  if (compare !== null) {
    const compareProblem = badCount("The compared count", compare, compareLine);
    if (compareProblem) return compareProblem;
  }

  // --- the keys ------------------------------------------------------------

  const keys: ParsedKey[] = [];

  for (let i = firstKeyIndex; i < lines.length; i++) {
    const raw = lines[i];
    // A blank line is list formatting, not a key. The empty key is a real and
    // different thing, and it is written `""`.
    if (raw.trim() === "") continue;

    if (keys.length >= MAX_KEYS) {
      return {
        title: `More than ${MAX_KEYS.toLocaleString("en-US")} keys`,
        detail: `This runs in your tab, so there is a ceiling on how much it will chew through at once. Everything the page tells you about a distribution is already visible in the first ${MAX_KEYS.toLocaleString("en-US")} keys.`,
        line: i + 1,
      };
    }

    const trimmed = raw.trim();

    // `null` on its own line means a record with no key, which is the case
    // people are usually looking at when they arrive about skew.
    if (trimmed === "null") {
      keys.push({ line: i + 1, raw, key: "", isNull: true, quoted: false });
      continue;
    }

    // A JSON-quoted line is decoded, which is the only way to write a key with
    // meaningful leading or trailing whitespace, an empty key, or the literal
    // four characters `null`.
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      const decoded = decodeJsonString(trimmed);
      if (decoded !== null) {
        keys.push({ line: i + 1, raw, key: decoded, isNull: false, quoted: true });
        continue;
      }
    }

    keys.push({ line: i + 1, raw, key: raw, isNull: false, quoted: false });
  }

  if (keys.length === 0) {
    return {
      title: "No keys to map",
      detail:
        "Paste one message key per line under the `partitions:` line. A record with no key at all is written `null`, since that case does not reach the hash and is worth seeing separately.",
    };
  }

  return { keys, partitions, compare };
};

const decodeJsonString = (text: string): string | null => {
  try {
    const value = JSON.parse(text);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
};

const describeBadCount = (value: string): string => {
  if (/^-/.test(value)) {
    return "A partition count cannot be negative. Partition indexes start at 0 and run to the count minus one, so there is nothing for a negative count to mean.";
  }
  if (/^\d+\.\d+$/.test(value)) {
    return "A partition count is a whole number. Kafka has no fractional partitions, and the CLI rejects the value before the topic is created.";
  }
  return "Write the count as plain digits, for example `partitions: 12`. `6 -> 12` also works and shows what moves when the count changes.";
};

const isParseFailure = (
  value: PartitionerInput | ParseFailure,
): value is ParseFailure => "title" in value;

// ---------------------------------------------------------------------------
// Distribution
// ---------------------------------------------------------------------------

export interface Assignment {
  key: ParsedKey;
  /** null for a null key, which never reaches the hash. */
  partition: number | null;
  /** The partition under the compared count, when one was given. */
  comparePartition: number | null;
  hash: number;
}

export interface Distribution {
  /** partition index to key count. Sparse, because the count can be huge. */
  counts: Map<number, number>;
  max: number;
  /** Partitions that received nothing. Counted, never enumerated. */
  empty: number;
}

const distribute = (
  assignments: Assignment[],
  partitions: number,
  pick: (a: Assignment) => number | null,
): Distribution => {
  const counts = new Map<number, number>();
  let max = 0;

  for (const assignment of assignments) {
    const partition = pick(assignment);
    if (partition === null) continue;
    const next = (counts.get(partition) ?? 0) + 1;
    counts.set(partition, next);
    if (next > max) max = next;
  }

  // `partitions` can be in the millions, so the empty count is arithmetic on
  // the map size and never an allocation of one slot per partition.
  return { counts, max, empty: partitions - counts.size };
};

/** Probability that at least two of `n` keys share a partition, exactly. */
const collisionProbability = (n: number, partitions: number): number => {
  if (n > partitions) return 1;
  let none = 1;
  for (let i = 0; i < n; i++) none *= (partitions - i) / partitions;
  return 1 - none;
};

/**
 * Is one partition hotter than chance explains?
 *
 * Bin counts are multinomial, so the standard deviation of one bin is
 * sqrt(mean * (1 - 1/partitions)). Four of those, plus a floor on the sample
 * size, keeps this quiet on the small key lists people paste to try the tool
 * out. Warning about skew on 5 keys across 12 partitions would be noise, and
 * the tool says so in its own finding instead.
 */
const SKEW_SIGMA = 4;
const SKEW_MIN_KEYS = 30;

const skewThreshold = (hashed: number, partitions: number): number => {
  const mean = hashed / partitions;
  const sd = Math.sqrt(mean * (1 - 1 / partitions));
  return mean + SKEW_SIGMA * sd;
};

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

const s = (n: number) => (n === 1 ? "" : "s");
const num = (n: number) => n.toLocaleString("en-US");
const pct = (part: number, whole: number) =>
  whole === 0 ? "0%" : `${((part / whole) * 100).toFixed(1)}%`;

/** A printable form of a key, so a tab or a newline is visible in the table. */
const showKey = (parsed: ParsedKey): string => {
  if (parsed.isNull) return "null (no key)";
  if (parsed.key === "") return '"" (empty key)';
  if (/[\x00-\x1f\x7f]/.test(parsed.key) || /^\s|\s$/.test(parsed.key)) {
    return JSON.stringify(parsed.key);
  }
  return parsed.key;
};

/** Hex dump, capped, and honest about the cap. */
const hex = (bytes: Uint8Array, limit = 24): string =>
  Array.from(bytes.slice(0, limit), (b) => b.toString(16).padStart(2, "0")).join(
    " ",
  ) + (bytes.length > limit ? ` ... ${num(bytes.length)} bytes total` : "");

/** Fixed-width text table. Column alignment is per column: "l" or "r". */
const table = (rows: string[][], align: Array<"l" | "r">): string => {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, i) =>
          i === row.length - 1 && align[i] === "l"
            ? cell
            : align[i] === "r"
              ? cell.padStart(widths[i])
              : cell.padEnd(widths[i]),
        )
        .join("  ")
        .replace(/\s+$/, ""),
    )
    .join("\n");
};

/** Rows of the diagram, capped so a 4,096 partition topic stays readable. */
const TRACK_LIMIT = 40;

const buildDiagram = (
  partitions: number,
  hashed: number,
  distribution: Distribution,
  moved: number | null,
  compare: number | null,
): Diagram | undefined => {
  if (hashed === 0) return undefined;

  const shown: number[] = [];
  let truncated = false;

  if (partitions <= TRACK_LIMIT) {
    for (let p = 0; p < partitions; p++) shown.push(p);
  } else {
    // Too many partitions to draw one lane each, so draw the hottest, which is
    // the half of the picture somebody debugging skew came for. The empty
    // partitions are still counted in the caption.
    truncated = true;
    shown.push(
      ...[...distribution.counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, TRACK_LIMIT)
        .map(([p]) => p),
    );
    shown.sort((a, b) => a - b);
  }

  const evenShare = hashed / partitions;
  const indexWidth = Math.max(...shown.map((p) => String(p).length));
  const countWidth = String(distribution.max).length;

  let anyHot = false;

  const rows: DiagramTrack[] = shown.map((p) => {
    const count = distribution.counts.get(p) ?? 0;
    // Twice the even share is the visual threshold, which is looser than the
    // one the skew finding uses. The colour draws the eye; the finding is what
    // makes the claim.
    const hot = count > 1 && count >= evenShare * 2;
    if (hot) anyHot = true;
    const tone: DiagramTone = hot ? "violet" : "sky";

    return {
      // Padded so every label is the same width. The gutter is right aligned,
      // so ragged labels would not line up.
      label: `p${String(p).padStart(indexWidth)} ${String(count).padStart(countWidth)}`,
      spans:
        count === 0
          ? []
          : [
              {
                start: 0,
                size: count,
                tone,
                title: `partition ${p}: ${num(count)} key${s(count)}, ${pct(count, hashed)} of the ${num(hashed)} hashed`,
              },
            ],
    };
  });

  const legend: Array<{ label: string; tone: DiagramTone }> = [
    { label: "keys on this partition", tone: "sky" },
  ];
  if (anyHot) {
    legend.push({ label: "at least twice the even share", tone: "violet" });
  }
  if (moved !== null && compare !== null) {
    legend.push(
      { label: "moves on the resize", tone: "brand" },
      { label: "keeps its partition", tone: "emerald" },
    );
  }

  const captionParts = [
    `${num(hashed)} key${s(hashed)} over ${num(partitions)} partition${s(partitions)}, so an even spread would be ${evenShare.toFixed(evenShare < 10 ? 2 : 1)} per partition.`,
  ];
  if (distribution.empty > 0) {
    captionParts.push(
      `${num(distribution.empty)} partition${s(distribution.empty)} received nothing.`,
    );
  }
  if (truncated) {
    captionParts.push(
      `Only the ${TRACK_LIMIT} busiest partitions are drawn, out of ${num(partitions)}.`,
    );
  }

  const diagram: Diagram = {
    start: "0 keys",
    end: `${num(distribution.max)} key${s(distribution.max)}`,
    // No proportional bar above the lanes. Each partition is a lane so that an
    // empty one is visible as an empty lane, which a share-of-total bar cannot
    // show at all.
    segments: [],
    tracks: { axisStart: 0, axisSize: Math.max(distribution.max, 1), rows },
    legend,
    caption: captionParts.join(" "),
  };

  if (moved !== null && compare !== null) {
    const stayed = hashed - moved;
    // A zero-size segment renders as an empty labelled block, so both ends of
    // this bar are filtered out when they are zero. Which happens often: a
    // compared count equal to the current one moves nothing at all.
    const both: DiagramSegment[] = [
      { label: `${num(moved)} moved`, size: moved, tone: "brand" },
      { label: `${num(stayed)} stayed`, size: stayed, tone: "emerald" },
    ];

    diagram.zoom = {
      label: `${num(moved)} of ${num(hashed)} key${s(hashed)} land on a different partition at ${num(compare)} partitions`,
      segments: both.filter((segment) => segment.size > 0),
    };
  }

  return diagram;
};

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

/**
 * What every other client does, which is the finding people are most surprised
 * by. Deliberately does not compute the librdkafka partition: that is a CRC32
 * consistent scheme and a guess at it would be worse than naming it.
 */
const clientMismatchFinding = (): Finding => ({
  id: "KAFKA_PARTITION_CLIENT_DEFAULTS_DIFFER",
  severity: "medium",
  lens: "reliability",
  title: "Only the Java client uses murmur2 by default",
  resource: "producer partitioner",
  detail:
    "librdkafka defaults to `consistent_random`, a CRC32 scheme, and every client built on it inherits that: confluent-kafka-python, confluent-kafka-go, confluent-kafka-dotnet, node-rdkafka and kcat. Sarama, the other common Go client, defaults to FNV-1a instead. So a Java producer and a Python producer writing the same key put it on different partitions, and per-key ordering across the two is not preserved even though both are 'hashing the key'.",
  fix: "For librdkafka clients set `partitioner=murmur2_random`, which matches Java exactly, including sending a null key to a random partition. Sarama needs a custom Partitioner that implements murmur2. kafka-python's default partitioner already matches Java. Everything on this page is the Java answer.",
});

/**
 * A null key. The behaviour has changed twice and the current default is not
 * named in most documentation, so this is stated in full.
 */
const nullKeyFinding = (nulls: number): Finding => ({
  id: "KAFKA_PARTITION_NULL_KEY",
  severity: nulls > 0 ? "medium" : "info",
  lens: "reliability",
  title:
    nulls > 0
      ? `${num(nulls)} record${s(nulls)} ha${nulls === 1 ? "s" : "ve"} no key, so ${nulls === 1 ? "it is" : "they are"} not hashed at all`
      : "A record with no key is not hashed, and does not go to partition 0",
  resource: "null key",
  detail:
    "With no key there is nothing to hash, so the partitioner picks on its own and the choice is not reproducible from the record. The old `DefaultPartitioner` round-robined every record. `UniformStickyPartitioner` sent a whole batch to one partition and then switched. Since Kafka 3.3, KIP-794 deprecated both and `partitioner.class` defaults to null, which turns on the built-in adaptive sticky partitioner: it keeps using one partition until the batch is full or `linger.ms` elapses, and prefers brokers that are keeping up. A short burst therefore lands almost entirely on one partition, which on a graph is indistinguishable from key skew.",
  fix: "If you are chasing skew, check how many of your records have a key before looking at the hash. If you want the old round-robin spread, set `partitioner.ignore.keys=true` for keyless spreading or lower `batch.size`, but note that ignoring keys discards per-key ordering entirely.",
});

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export const analyzeKafkaPartitioner = (src: string): AnalysisResult => {
  const parsed = parsePartitionerInput(src);

  if (isParseFailure(parsed)) {
    return {
      verdict: {
        ok: false,
        title: parsed.title,
        detail: parsed.detail,
        line: parsed.line,
        column: parsed.column,
        excerpt:
          parsed.line === undefined
            ? undefined
            : buildExcerpt(src, parsed.line, parsed.column),
      },
      findings: [],
    };
  }

  const { keys, partitions, compare } = parsed;
  const findings: Finding[] = [];

  // --- assign --------------------------------------------------------------

  const assignments: Assignment[] = keys.map((key) => {
    if (key.isNull) {
      return { key, partition: null, comparePartition: null, hash: 0 };
    }
    const bytes = keyBytes(key.key);
    const hash = murmur2(bytes);
    return {
      key,
      partition: toPositive(hash) % partitions,
      comparePartition: compare === null ? null : toPositive(hash) % compare,
      hash,
    };
  });

  const nulls = assignments.filter((a) => a.partition === null).length;
  const hashed = assignments.length - nulls;

  if (hashed === 0) {
    findings.push(nullKeyFinding(nulls), clientMismatchFinding());
    return {
      verdict: {
        ok: false,
        title: `None of those ${num(nulls)} record${s(nulls)} has a key to hash`,
        detail:
          "Every line said `null`, and a record with no key never reaches murmur2, so there is no partition to work out. The finding below is what actually decides where those records go.",
      },
      findings,
    };
  }

  const distribution = distribute(assignments, partitions, (a) => a.partition);
  const compareDistribution =
    compare === null
      ? null
      : distribute(assignments, compare, (a) => a.comparePartition);

  const moved =
    compare === null
      ? null
      : assignments.filter(
          (a) => a.partition !== null && a.partition !== a.comparePartition,
        ).length;

  // --- the resize, which is the fact this page exists for ------------------

  if (compare !== null && moved !== null) {
    const stayed = hashed - moved;
    const expected = expectedStayFraction(partitions, compare);

    const examples = assignments
      .filter((a) => a.partition !== null)
      .slice(0, 8)
      .map((a) => [
        String(a.partition),
        "->",
        String(a.comparePartition),
        a.partition === a.comparePartition ? "same" : "moved",
        showKey(a.key),
      ]);

    findings.push({
      id:
        compare === partitions
          ? "KAFKA_PARTITION_COUNT_UNCHANGED"
          : "KAFKA_PARTITION_RESIZE_BREAKS_ORDER",
      severity: compare === partitions ? "info" : "high",
      lens: "reliability",
      title:
        compare === partitions
          ? "Both counts are the same, so nothing moves"
          : `${num(moved)} of ${num(hashed)} key${s(hashed)} change partition going from ${num(partitions)} to ${num(compare)}`,
      resource: `${num(partitions)} -> ${num(compare)} partitions`,
      detail:
        compare === partitions
          ? "The compared count matches the current one, so every key maps to where it already is. Change one of the two numbers to see what a resize would do."
          : `The partition is the hash modulo the count, so changing the count re-maps almost everything: only ${num(stayed)} key${s(stayed)} stayed, against the ${(expected * 100).toFixed(1)}% an even hash predicts (exactly gcd(${partitions}, ${compare}) / ${Math.max(partitions, compare)}). Kafka never moves the messages already written, so each moved key now has its history on the old partition and its new records on a different one. Two consumers read them in parallel and the per-key ordering you had is gone, with no error anywhere.`,
      fix:
        compare === partitions
          ? "Nothing to do."
          : "There is no partition count that keeps most keys in place, so treat a resize as a breaking change. If per-key ordering has to survive it, produce to a new topic with the new count and cut consumers over once the old topic is drained, or move to a partitioner that maps keys explicitly rather than by modulo. Size the topic for peak throughput up front: growing it later is the expensive direction.",
      evidence:
        examples.length === 0
          ? undefined
          : `${table(
              [
                [`p@${partitions}`, "", `p@${compare}`, "", "key"],
                ...examples,
              ],
              ["r", "l", "r", "l", "l"],
            )}${hashed > examples.length ? `\n... and ${num(hashed - examples.length)} more` : ""}`,
    });
  } else {
    // No comparison asked for, so state the arithmetic rather than stay quiet.
    // This is the least-known fact on the page and a visitor filtering the
    // findings should still meet it.
    const options = [partitions + 1, partitions + 2, partitions * 2]
      .filter((to, i, all) => to !== partitions && all.indexOf(to) === i)
      .filter((to) => to <= MAX_PARTITIONS)
      .map(
        (to) =>
          `${num(partitions)} -> ${num(to)}   ${(expectedStayFraction(partitions, to) * 100).toFixed(1)}% of keys keep their partition`,
      );

    findings.push({
      id: "KAFKA_PARTITION_RESIZE_MOVES_KEYS",
      severity: "info",
      lens: "reliability",
      title: "Adding partitions later re-maps most of these keys",
      resource: `${num(partitions)} partitions`,
      detail:
        "The partition is the hash modulo the count, so a different count is a different answer for almost every key. The share that stays put is exactly gcd(old, new) / max(old, new): doubling keeps half, and anything coprime keeps one key in new-count. Kafka does not move messages that are already written, so a key's history stays on the old partition while its new records go elsewhere, and per-key ordering across the change is lost silently.",
      fix: `Add \`compare: ${partitions * 2}\` to the input above to see exactly which of your keys move. Size the topic for peak throughput now rather than growing it later.`,
      evidence: options.join("\n"),
    });
  }

  // --- skew, and the honesty about small samples ---------------------------

  const evenShare = hashed / partitions;
  const threshold = skewThreshold(hashed, partitions);
  const hottest = [...distribution.counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0] - b[0],
  );

  if (
    partitions > 1 &&
    hashed >= SKEW_MIN_KEYS &&
    distribution.max > threshold
  ) {
    const [hotPartition, hotCount] = hottest[0];
    findings.push({
      id: "KAFKA_PARTITION_SKEW",
      severity: hotCount >= evenShare * 3 ? "high" : "medium",
      lens: "reliability",
      title: `Partition ${hotPartition} holds ${pct(hotCount, hashed)} of the keys, against an even share of ${pct(1, partitions)}`,
      resource: `partition ${hotPartition}`,
      detail: `${num(hotCount)} of ${num(hashed)} key${s(hashed)} hash to partition ${hotPartition}. An even spread would put ${evenShare.toFixed(1)} there, and random variation on ${num(hashed)} keys would not reasonably exceed ${threshold.toFixed(1)}, so this is the key set rather than chance. murmur2 spreads distinct keys well, so a hot partition almost always means a few keys carry most of the volume rather than that the hash is uneven.`,
      fix: "Look at which keys landed there, in the table below. If one key dominates, no partition count fixes it: a key is pinned to one partition by design, so the fix is a more granular key, a composite key with a bucket suffix, or accepting that this key does not need per-key ordering and giving it a null key.",
      evidence: table(
        [
          ["partition", "keys", "share"],
          ...hottest
            .slice(0, 5)
            .map(([p, count]) => [
              String(p),
              num(count),
              pct(count, hashed),
            ]),
        ],
        ["r", "r", "r"],
      ),
    });
  } else if (hashed < SKEW_MIN_KEYS || hashed < partitions * 10) {
    // Said out loud rather than left implied. The alternative is a page that
    // reports skew on five keys across twelve partitions, which is noise and
    // teaches the visitor to distrust the finding when it is real.
    const sample = Math.min(hashed, 64);
    const collision = collisionProbability(sample, partitions);
    const birthday =
      hashed < 2
        ? ""
        : ` With ${num(sample)} key${s(sample)} the chance that at least two share a partition is ${(collision * 100).toFixed(0)}%, purely from the pigeonhole effect, so a partition holding two or three of them is expected and is not skew.`;

    findings.push({
      id: "KAFKA_PARTITION_SMALL_SAMPLE",
      severity: "info",
      lens: "validity",
      title: "This key set is too small for the spread to mean anything",
      resource: `${num(hashed)} key${s(hashed)}`,
      detail: `${num(hashed)} key${s(hashed)} over ${num(partitions)} partition${s(partitions)} averages ${evenShare.toFixed(2)} per partition, and a fair hash produces a visibly lumpy picture at that size.${birthday}`,
      fix: `No action. The mapping below is exact for these keys, and it is only the shape of the distribution that needs more of them. Paste a real sample, roughly ten times the partition count or at least ${num(SKEW_MIN_KEYS)} keys, before reading anything into the bars.`,
    });
  }

  // --- what the key set itself implies -------------------------------------

  const occurrences = new Map<string, number>();
  for (const assignment of assignments) {
    if (assignment.partition === null) continue;
    occurrences.set(
      assignment.key.key,
      (occurrences.get(assignment.key.key) ?? 0) + 1,
    );
  }
  const distinct = occurrences.size;
  const duplicates = hashed - distinct;

  if (duplicates > 0) {
    const top = [...occurrences.entries()].sort((a, b) => b[1] - a[1])[0];
    const topShare = top[1] / hashed;
    findings.push({
      id: "KAFKA_PARTITION_REPEATED_KEYS",
      severity: topShare >= 0.2 && hashed >= 20 ? "low" : "info",
      lens: "reliability",
      title: `${num(hashed)} line${s(hashed)} but only ${num(distinct)} distinct key${s(distinct)}`,
      resource: "key cardinality",
      detail: `The busiest key appears ${num(top[1])} time${s(top[1])}, which is ${pct(top[1], hashed)} of what you pasted. Every occurrence of a key goes to the same partition: that is the guarantee, not a bug, so a key carrying a large share of traffic is a hot partition by construction and no partition count changes it.`,
      fix: "If that key is genuinely your traffic shape, the choice is between per-key ordering and an even spread. A bucketed key (`customer-42#3`) keeps ordering within a bucket and splits the load; dropping the key spreads it fully and gives up ordering.",
      evidence: table(
        [
          ["count", "share", "key"],
          ...[...occurrences.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 5)
            .map(([key, count]) => [
              num(count),
              pct(count, hashed),
              showKey({ line: 0, raw: key, key, isNull: false, quoted: false }),
            ]),
        ],
        ["r", "r", "l"],
      ),
    });
  }

  if (distinct < partitions && hashed >= partitions) {
    findings.push({
      id: "KAFKA_PARTITION_FEWER_KEYS_THAN_PARTITIONS",
      severity: distinct * 4 <= partitions ? "medium" : "low",
      lens: "cost",
      title: `${num(distinct)} distinct key${s(distinct)} cannot fill ${num(partitions)} partitions`,
      resource: `${num(distribution.empty)} unused partition${s(distribution.empty)}`,
      detail: `A key is pinned to one partition, so ${num(distinct)} distinct key${s(distinct)} can reach at most ${num(distinct)} partition${s(distinct)}. ${num(distribution.empty)} of the ${num(partitions)} received nothing from this sample. Those partitions still cost their share of broker file handles, replica fetches, controller metadata and consumer group rebalance time, and they still hold a consumer each in a group sized to the topic.`,
      fix: "Either raise the key cardinality, or lower the partition count on the next topic. Do not raise the partition count expecting the spread to improve: it cannot exceed the number of distinct keys.",
    });
  }

  if (partitions === 1) {
    findings.push({
      id: "KAFKA_PARTITION_SINGLE_PARTITION",
      severity: "info",
      lens: "reliability",
      title: "One partition means total ordering and one broker's throughput",
      resource: "1 partition",
      detail:
        "Every record goes to partition 0 whatever the key is, so the topic is totally ordered and a single consumer instance handles all of it. Throughput is capped by one leader broker and one consumer thread.",
      fix: "Keep it at one only if global ordering is a requirement. If it is not, pick the count now: raising it later re-maps every key, and the ordering guarantee you were relying on goes with it.",
    });
  }

  if (partitions > 10_000) {
    findings.push({
      id: "KAFKA_PARTITION_COUNT_IMPRACTICAL",
      severity: "low",
      lens: "cost",
      title: `${num(partitions)} partitions is far past what a cluster runs comfortably`,
      resource: `${num(partitions)} partitions`,
      detail:
        "The arithmetic works at any count, and the cluster does not. Every partition is an open file set and a replica fetch on each broker, and the usual guidance is low thousands of partitions per broker in total, across all topics. Rebalance and controller failover time scale with the count.",
      fix: "Confirm the number came from `kafka-topics --describe` rather than a typo. If it is real, the partition count is likely not the tuning knob you want.",
    });
  }

  // --- the byte-level traps ------------------------------------------------

  const whitespace = assignments.filter(
    (a) => !a.key.isNull && !a.key.quoted && /^\s|\s$/.test(a.key.key),
  );

  if (whitespace.length > 0) {
    findings.push({
      id: "KAFKA_PARTITION_KEY_WHITESPACE",
      severity: "medium",
      lens: "validity",
      title: `${num(whitespace.length)} key${s(whitespace.length)} start${whitespace.length === 1 ? "s" : ""} or end${whitespace.length === 1 ? "s" : ""} with whitespace`,
      resource: `line ${whitespace[0].key.line}`,
      detail:
        "The key is hashed as bytes, so a leading space or a trailing tab is part of the key and changes the partition. Nothing was trimmed here, deliberately: a stray space is one of the two reasons a key that 'should' be together is split across partitions, and trimming it would hide exactly the thing you came to see.",
      fix: "If the whitespace is real, this is your answer. If it came from the paste rather than from your data, remove it and compare the two partitions below. To hash a key whose whitespace is deliberate, wrap the line in double quotes so it is read as a JSON string.",
      evidence: table(
        [
          ["as pasted", "trimmed", "key"],
          ...whitespace.slice(0, 5).map((a) => [
            String(a.partition),
            String(partitionForKey(a.key.key.trim(), partitions)),
            JSON.stringify(a.key.key),
          ]),
        ],
        ["r", "r", "l"],
      ),
    });
  }

  const nonAscii = assignments.filter(
    (a) => !a.key.isNull && /[^\x00-\x7f]/.test(a.key.key),
  );

  if (nonAscii.length > 0) {
    const example = nonAscii[0];
    const bytes = keyBytes(example.key.key);
    findings.push({
      id: "KAFKA_PARTITION_NON_ASCII_KEY",
      severity: "info",
      lens: "validity",
      title: `${num(nonAscii.length)} key${s(nonAscii.length)} contain${nonAscii.length === 1 ? "s" : ""} non-ASCII characters, so the encoding decides the partition`,
      resource: `line ${example.key.line}`,
      detail:
        "These are hashed as UTF-8, which is what `StringSerializer` uses unless `key.serializer.encoding` says otherwise. Under ISO-8859-1 or UTF-16 the same characters are different bytes, so the same key lands on a different partition, and neither producer reports anything wrong.",
      fix: "Confirm your producer and any consumer-side tooling agree on UTF-8. If a key is a Long, an Integer or an Avro record rather than a String, its serialised bytes are not text at all and the partition below does not apply.",
      evidence: table(
        [
          ["key", showKey(example.key)],
          ["characters", String(example.key.key.length)],
          ["UTF-8 bytes", String(bytes.length)],
          ["UTF-8 hex", hex(bytes)],
          ["partition", String(example.partition)],
        ],
        ["l", "l"],
      ),
    });
  }

  const allNumeric =
    hashed >= 2 &&
    assignments.every((a) => a.key.isNull || /^-?\d{1,19}$/.test(a.key.key));

  if (allNumeric) {
    findings.push({
      id: "KAFKA_PARTITION_NUMERIC_KEY_SERIALIZER",
      severity: "info",
      lens: "validity",
      title: "Every key is a number, and the answer depends on which serializer wrote it",
      resource: "key.serializer",
      detail:
        "This page hashed the digits as text, which is right for a `StringSerializer`. `LongSerializer` writes eight bytes big-endian and `IntegerSerializer` writes four, so the bytes on the wire are not the characters you pasted and murmur2 sees something completely different. The partition below is the string answer.",
      fix: "Check `key.serializer` in your producer config. If it is `LongSerializer` or `IntegerSerializer`, work the partition out from the fixed-width big-endian bytes rather than from these digits.",
    });
  }

  // --- the two that always apply -------------------------------------------

  findings.push(nullKeyFinding(nulls));
  findings.push(clientMismatchFinding());

  // --- output --------------------------------------------------------------

  const ROW_LIMIT = 250;
  const shownRows = assignments.slice(0, ROW_LIMIT);

  const mappingHeader =
    compare === null
      ? [["partition", "key"], ["---------", "---"]]
      : [
          [`p@${num(partitions)}`, `p@${num(compare)}`, "", "key"],
          ["-----", "-----", "", "---"],
        ];

  const mappingRows = shownRows.map((a) =>
    compare === null
      ? [a.partition === null ? "-" : String(a.partition), showKey(a.key)]
      : [
          a.partition === null ? "-" : String(a.partition),
          a.comparePartition === null ? "-" : String(a.comparePartition),
          a.partition === null
            ? ""
            : a.partition === a.comparePartition
              ? "same"
              : "moved",
          showKey(a.key),
        ],
  );

  const blocks: string[] = [
    `key -> partition, murmur2 seed 0x9747b28c, hash & 0x7fffffff % ${num(partitions)}`,
    "",
    table(
      [...mappingHeader, ...mappingRows],
      compare === null ? ["r", "l"] : ["r", "r", "l", "l"],
    ),
  ];

  if (assignments.length > ROW_LIMIT) {
    blocks.push(
      `... ${num(assignments.length - ROW_LIMIT)} more key${s(assignments.length - ROW_LIMIT)} not listed. The distribution below counts all of them.`,
    );
  }

  // The distribution as text as well as a picture, because this is the panel
  // people paste into a ticket and a screenshot is not searchable.
  const distributionRows = (
    partitions <= 200
      ? Array.from({ length: partitions }, (_, p) => p)
      : hottest.slice(0, 50).map(([p]) => p)
  ).map((p) => {
    const count = distribution.counts.get(p) ?? 0;
    return [`p${p}`, num(count), pct(count, hashed), "#".repeat(Math.min(count, 40))];
  });

  blocks.push(
    "",
    `distribution over ${num(partitions)} partition${s(partitions)}${partitions > 200 ? ", 50 busiest" : ""}`,
    "",
    table(
      [["partition", "keys", "share", ""], ...distributionRows],
      ["l", "r", "r", "l"],
    ),
  );

  if (compareDistribution !== null && compare !== null && compare !== partitions) {
    const compareRows = (
      compare <= 200
        ? Array.from({ length: compare }, (_, p) => p)
        : [...compareDistribution.counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0] - b[0])
            .slice(0, 50)
            .map(([p]) => p)
    ).map((p) => {
      const count = compareDistribution.counts.get(p) ?? 0;
      return [`p${p}`, num(count), pct(count, hashed), "#".repeat(Math.min(count, 40))];
    });

    blocks.push(
      "",
      `distribution after the change, over ${num(compare)} partition${s(compare)}${compare > 200 ? ", 50 busiest" : ""}`,
      "",
      table(
        [["partition", "keys", "share", ""], ...compareRows],
        ["l", "r", "r", "l"],
      ),
    );
  }

  const verdictDetail = [
    `murmur2 with seed 0x9747b28c over the UTF-8 key bytes, then \`hash & 0x7fffffff % ${num(partitions)}\`, which is what the Java client's built-in partitioner does for a keyed record.`,
    distribution.empty > 0
      ? `The busiest partition holds ${num(distribution.max)} and ${num(distribution.empty)} partition${s(distribution.empty)} received nothing.`
      : `The busiest partition holds ${num(distribution.max)} and every partition received at least one.`,
  ];

  if (moved !== null && compare !== null && compare !== partitions) {
    verdictDetail.push(
      `${num(moved)} of ${num(hashed)} would move to a different partition at ${num(compare)}.`,
    );
  }

  return {
    verdict: {
      ok: true,
      title: `${num(hashed)} key${s(hashed)} mapped across ${num(partitions)} partition${s(partitions)}${nulls > 0 ? `, ${num(nulls)} null key${s(nulls)} skipped` : ""}`,
      detail: verdictDetail.join(" "),
    },
    findings,
    diagram: buildDiagram(partitions, hashed, distribution, moved, compare),
    formatted: blocks.join("\n"),
    formattedLabel: "Key to partition",
    formattedNote:
      "This assumes the Java client, a record with a key, and no explicit partition on the ProducerRecord, which overrides the partitioner entirely. A custom `partitioner.class` is not visible from here. Note also that a keyed record uses every partition, including one whose leader is offline, so the send fails rather than being routed elsewhere.",
    formattedApply: false,
  };
};
