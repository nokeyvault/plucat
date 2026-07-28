// Harness for kafka-partitioner.ts.
//
// The whole page is worthless if murmur2 is wrong, and a wrong murmur2 does not
// look wrong: it returns a plausible partition number for every key. So the
// hash is not checked against itself. Three separate grounds are used, in
// descending order of authority:
//
//   1. **Kafka's own test vectors.** `UtilsTest.testMurmur2` in the Apache Kafka
//      source pins six inputs to six expected int32 values. Those are copied
//      verbatim below and were read from both `trunk` and the `3.9` branch, which
//      agree. This is ground truth: it is the output of the implementation this
//      file is a port of.
//
//   2. **An independent bigint implementation.** `murmur2Oracle` below does the
//      same algorithm with BigInt arithmetic masked to 32 bits: no Math.imul, no
//      `>>>`, no reliance on JavaScript's int32 coercion. It shares nothing with
//      the library but the spec, so it catches exactly the class of bug the
//      library is exposed to. It is validated against the six vectors first, and
//      only then used as an oracle over random input.
//
//      This matters more than it looks: **none of Kafka's six vectors has a
//      length of 0 or 1 mod 4.** Their lengths are 2, 6, 24, 26, 48 and 3, so
//      the vectors alone never exercise the empty input or the one-trailing-byte
//      branch of the tail. The fuzz does.
//
//   3. **Arithmetic worked by hand.** The partition numbers asserted here were
//      computed from the published hashes with a calculator, not by running the
//      code: 0x7fffffff masking of -790332482 gives 1357151166, and 1357151166
//      mod 12 is 6. A missing mask would give -2 and Math.abs would give 2, so
//      the assertion distinguishes all three.
//
// Run:
//   npx esbuild src/lib/tools/__check-partitioner.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/part.mjs" \
//     && node "$TEMP/part.mjs"

import {
  analyzeKafkaPartitioner,
  expectedStayFraction,
  keyBytes,
  murmur2,
  parsePartitionerInput,
  partitionForBytes,
  partitionForKey,
  toPositive,
} from "./kafka-partitioner";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const eq = (label: string, actual: unknown, expected: unknown) =>
  check(
    label,
    actual === expected,
    `expected ${String(expected)}, got ${String(actual)}`,
  );

const ascii = (text: string): Uint8Array =>
  new Uint8Array(Array.from(text, (c) => c.charCodeAt(0)));

// ---------------------------------------------------------------------------
// The independent oracle
// ---------------------------------------------------------------------------

const MASK32 = (1n << 32n) - 1n;

/**
 * murmur2 with Kafka's seed, in BigInt.
 *
 * Deliberately written from the algorithm rather than from the library: every
 * 32-bit operation is an explicit mask, every shift is on a non-negative bigint
 * so `>>` is already logical, and the signed result is produced at the very end.
 * If the library's Math.imul, `>>>` or `| 0` handling were wrong, this would
 * disagree.
 */
const murmur2Oracle = (data: Uint8Array): number => {
  const m = 0x5bd1e995n;
  const mul = (a: bigint, b: bigint) => (a * b) & MASK32;

  let h = (0x9747b28cn ^ BigInt(data.length)) & MASK32;
  const blocks = Math.floor(data.length / 4);

  for (let i = 0; i < blocks; i++) {
    const at = i * 4;
    let k =
      (BigInt(data[at]) |
        (BigInt(data[at + 1]) << 8n) |
        (BigInt(data[at + 2]) << 16n) |
        (BigInt(data[at + 3]) << 24n)) &
      MASK32;
    k = mul(k, m);
    k = (k ^ (k >> 24n)) & MASK32;
    k = mul(k, m);
    h = mul(h, m);
    h = (h ^ k) & MASK32;
  }

  const rest = data.length % 4;
  const tail = data.length - rest;
  if (rest === 3) h = (h ^ (BigInt(data[tail + 2]) << 16n)) & MASK32;
  if (rest >= 2) h = (h ^ (BigInt(data[tail + 1]) << 8n)) & MASK32;
  if (rest >= 1) {
    h = (h ^ BigInt(data[tail])) & MASK32;
    h = mul(h, m);
  }

  h = (h ^ (h >> 13n)) & MASK32;
  h = mul(h, m);
  h = (h ^ (h >> 15n)) & MASK32;

  return Number(h >= 1n << 31n ? h - (1n << 32n) : h);
};

// ---------------------------------------------------------------------------
// 1. Kafka's published vectors
// ---------------------------------------------------------------------------
//
// Copied from clients/src/test/java/org/apache/kafka/common/utils/UtilsTest.java
//
//   cases.put("21".getBytes(), -973932308);
//   cases.put("foobar".getBytes(), -790332482);
//   cases.put("a-little-bit-long-string".getBytes(), -985981536);
//   cases.put("a-little-bit-longer-string".getBytes(), -1486304829);
//   cases.put("lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8".getBytes(), -58897971);
//   cases.put(new byte[] {'a', 'b', 'c'}, 479470107);

const KAFKA_VECTORS: Array<[string, number]> = [
  ["21", -973932308],
  ["foobar", -790332482],
  ["a-little-bit-long-string", -985981536],
  ["a-little-bit-longer-string", -1486304829],
  ["lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8", -58897971],
  ["abc", 479470107],
];

console.log("\n1. Kafka's own murmur2 vectors (UtilsTest.testMurmur2)");

for (const [input, expected] of KAFKA_VECTORS) {
  eq(`oracle   murmur2("${input.slice(0, 24)}")`, murmur2Oracle(ascii(input)), expected);
  eq(`library  murmur2("${input.slice(0, 24)}")`, murmur2(ascii(input)), expected);
}

// The vectors are all pure ASCII, so `.getBytes()` and UTF-8 agree on them and
// the string entry point must give the same answer.
for (const [input, expected] of KAFKA_VECTORS) {
  eq(`library  murmur2(utf8("${input.slice(0, 12)}"))`, murmur2(keyBytes(input)), expected);
}

// Five of the six are negative, which is what makes the toPositive assertions
// below able to fail. Worth pinning: if somebody "fixed" the vectors, this goes.
check(
  "five of the six published hashes are negative, so the mask is exercised",
  KAFKA_VECTORS.filter(([, h]) => h < 0).length === 5,
);

// ---------------------------------------------------------------------------
// 2. Library against the oracle, over the lengths the vectors miss
// ---------------------------------------------------------------------------

console.log("\n2. library against an independent bigint implementation");

// Deterministic pseudorandom so a failure is reproducible. xorshift32, which is
// not a good PRNG and does not need to be.
let seed = 0x2545f491;
const rand = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed |= 0;
  return (seed >>> 0) / 4294967296;
};

let mismatch: string | null = null;
const lengthsSeen = new Set<number>();

for (let n = 0; n < 6000 && mismatch === null; n++) {
  const length = Math.floor(rand() * 81);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = Math.floor(rand() * 256);
  lengthsSeen.add(length % 4);
  const mine = murmur2(bytes);
  const theirs = murmur2Oracle(bytes);
  if (mine !== theirs) {
    mismatch = `length ${length}, bytes ${Array.from(bytes).join(",")}: library ${mine}, oracle ${theirs}`;
  }
}

check("6,000 random byte arrays, lengths 0 to 80, agree with the oracle", mismatch === null, mismatch ?? undefined);
check(
  "the fuzz covered all four tail lengths, including the 1 the vectors miss",
  lengthsSeen.size === 4,
  `saw length%4 of ${[...lengthsSeen].sort().join(",")}`,
);

// The empty key is a real key and is not a null key. No published vector covers
// it, so the oracle is the reference.
eq("empty input matches the oracle", murmur2(new Uint8Array(0)), murmur2Oracle(new Uint8Array(0)));
check(
  "the empty key still maps to a partition",
  Number.isInteger(partitionForKey("", 12)) && partitionForKey("", 12) >= 0,
);

// Every single-byte value, which is the whole of the length-1 tail branch.
let singleByteBad: string | null = null;
for (let b = 0; b < 256; b++) {
  const bytes = new Uint8Array([b]);
  if (murmur2(bytes) !== murmur2Oracle(bytes)) singleByteBad = `byte ${b}`;
}
check("all 256 one-byte inputs agree with the oracle", singleByteBad === null, singleByteBad ?? undefined);

// ---------------------------------------------------------------------------
// 3. UTF-8, which is where a non-ASCII key goes silently wrong
// ---------------------------------------------------------------------------

console.log("\n3. UTF-8 encoding of the key");

const bytesOf = (text: string) => Array.from(keyBytes(text));

check(
  'keyBytes("é") is the two UTF-8 bytes c3 a9',
  JSON.stringify(bytesOf("é")) === JSON.stringify([0xc3, 0xa9]),
  JSON.stringify(bytesOf("é")),
);
check(
  'keyBytes("日本") is six UTF-8 bytes',
  JSON.stringify(bytesOf("日本")) ===
    JSON.stringify([0xe6, 0x97, 0xa5, 0xe6, 0x9c, 0xac]),
  JSON.stringify(bytesOf("日本")),
);
check(
  'keyBytes("👍") is four UTF-8 bytes, not two surrogate halves',
  bytesOf("👍").length === 4,
  JSON.stringify(bytesOf("👍")),
);

// The bug this guards: charCodeAt-based encoding. For "é" that produces the
// single byte 0xe9 (ISO-8859-1), which hashes differently and would land the key
// on another partition with nothing on screen to show it.
const utf8Hash = murmur2(keyBytes("é"));
const latin1Hash = murmur2(new Uint8Array([0xe9]));
eq("murmur2 of a UTF-8 key matches the oracle", utf8Hash, murmur2Oracle(new Uint8Array([0xc3, 0xa9])));
check(
  "a UTF-8 key does not hash like its ISO-8859-1 bytes",
  utf8Hash !== latin1Hash,
  "the two encodings gave the same hash, so the encoding is not being applied",
);
check(
  "a non-ASCII key lands on a different partition than its latin-1 form",
  partitionForBytes(keyBytes("é"), 12) !== partitionForBytes(new Uint8Array([0xe9]), 12),
);

// A three byte character exercises the length-3 tail on non-ASCII input.
eq(
  'murmur2("日") matches the oracle',
  murmur2(keyBytes("日")),
  murmur2Oracle(new Uint8Array([0xe6, 0x97, 0xa5])),
);

// ---------------------------------------------------------------------------
// 4. toPositive, and the modulo
// ---------------------------------------------------------------------------

console.log("\n4. toPositive is a mask, and the modulo is taken after it");

// Worked by hand from -790332482: 2^32 - 790332482 = 3504634814, and clearing
// bit 31 subtracts 2147483648 to give 1357151166.
eq("toPositive(-790332482) clears the sign bit", toPositive(-790332482), 1357151166);
check(
  "toPositive is not an absolute value",
  toPositive(-790332482) !== 790332482,
);
eq("toPositive leaves a positive hash alone", toPositive(479470107), 479470107);
eq("toPositive(-1) is 0x7fffffff", toPositive(-1), 0x7fffffff);
eq("toPositive(0x80000000 | 0) is 0", toPositive(-2147483648), 0);

// Partition numbers computed by hand from the published hashes. Each of these
// would come out negative if the mask were dropped, and differently again if
// Math.abs were used instead, so the assertion pins the exact operation.
//
//   "foobar" -> 1357151166: mod 12 = 6, mod 8 = 6, mod 3 = 0
//   "21"     -> 1173551340: mod 12 = 0, mod 8 = 4, mod 3 = 0
//   "abc"    ->  479470107: mod 12 = 3, mod 8 = 3
//   "a-little-bit-long-string"   -> 1161502112: mod 12 = 8, mod 8 = 0
//   "a-little-bit-longer-string" ->  661178819: mod 12 = 11, mod 8 = 3
//   "lkjh234..."                 -> 2088585677: mod 12 = 5, mod 8 = 5
eq('partitionForKey("foobar", 12)', partitionForKey("foobar", 12), 6);
eq('partitionForKey("foobar", 8)', partitionForKey("foobar", 8), 6);
eq('partitionForKey("foobar", 3)', partitionForKey("foobar", 3), 0);
eq('partitionForKey("21", 12)', partitionForKey("21", 12), 0);
eq('partitionForKey("21", 8)', partitionForKey("21", 8), 4);
eq('partitionForKey("abc", 12)', partitionForKey("abc", 12), 3);
eq('partitionForKey("abc", 8)', partitionForKey("abc", 8), 3);
eq('partitionForKey("a-little-bit-long-string", 12)', partitionForKey("a-little-bit-long-string", 12), 8);
eq('partitionForKey("a-little-bit-long-string", 8)', partitionForKey("a-little-bit-long-string", 8), 0);
eq('partitionForKey("a-little-bit-longer-string", 12)', partitionForKey("a-little-bit-longer-string", 12), 11);
eq('partitionForKey("a-little-bit-longer-string", 8)', partitionForKey("a-little-bit-longer-string", 8), 3);
eq('partitionForKey("lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8", 12)', partitionForKey("lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8", 12), 5);
eq('partitionForKey("lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8", 8)', partitionForKey("lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8", 8), 5);

// No key, at any count, may produce a partition outside range. This is the
// generalisation of the mask check and would catch a negative slipping through
// on an input the hand-worked cases happen not to cover.
let outOfRange: string | null = null;
for (let i = 0; i < 3000 && outOfRange === null; i++) {
  const key = `key-${Math.floor(rand() * 1e9)}`;
  for (const count of [1, 2, 3, 7, 12, 64, 1000, 2147483647]) {
    const p = partitionForKey(key, count);
    if (!Number.isInteger(p) || p < 0 || p >= count) {
      outOfRange = `${key} at ${count} partitions gave ${p}`;
      break;
    }
  }
}
check("3,000 keys over eight counts all land in [0, count)", outOfRange === null, outOfRange ?? undefined);

// The largest count Kafka can express must not overflow into a float.
check(
  "a count of 2^31 - 1 still gives an integer partition",
  Number.isInteger(partitionForKey("foobar", 2147483647)),
);

// ---------------------------------------------------------------------------
// 5. A resize moves keys, in the proportion the arithmetic predicts
// ---------------------------------------------------------------------------

console.log("\n5. changing the count re-maps keys at the predicted rate");

eq("expectedStayFraction(6, 12) is a half", expectedStayFraction(6, 12), 0.5);
eq("expectedStayFraction(6, 7) is a seventh", expectedStayFraction(6, 7), 1 / 7);
eq("expectedStayFraction(3, 4) is a quarter", expectedStayFraction(3, 4), 0.25);
eq("expectedStayFraction(12, 12) is one", expectedStayFraction(12, 12), 1);
eq("expectedStayFraction(4, 2) is a half", expectedStayFraction(4, 2), 0.5);

// The formula is checked against reality, not just against itself: 20,000 real
// keys hashed with the real murmur2 and counted. If either the formula or the
// partition function were wrong this would drift well outside the tolerance.
const SAMPLE = 20_000;
const observedStay = (from: number, to: number) => {
  let stayed = 0;
  for (let i = 0; i < SAMPLE; i++) {
    const key = `user-${i}`;
    if (partitionForKey(key, from) === partitionForKey(key, to)) stayed += 1;
  }
  return stayed / SAMPLE;
};

for (const [from, to] of [
  [6, 12],
  [6, 7],
  [3, 4],
  [8, 32],
  [10, 15],
] as Array<[number, number]>) {
  const observed = observedStay(from, to);
  const expected = expectedStayFraction(from, to);
  check(
    `${from} -> ${to}: ${(observed * 100).toFixed(1)}% stayed, predicted ${(expected * 100).toFixed(1)}%`,
    Math.abs(observed - expected) < 0.02,
    `observed ${observed}, expected ${expected}`,
  );
}

// A specific key, moved by hand from the published hash. "foobar" is 6 at 12
// partitions and 6 at 8, so it needs a count where it differs to be a real test.
eq('"foobar" is on 6 at 12 partitions', partitionForKey("foobar", 12), 6);
eq('"foobar" moves to 1 at 5 partitions', partitionForKey("foobar", 5), 1);
// 1357151166 mod 5: 1357151165 is divisible by 5, so the remainder is 1.

// ---------------------------------------------------------------------------
// 6. The contract: a verdict, never a throw
// ---------------------------------------------------------------------------

console.log("\n6. every input returns a verdict rather than throwing");

const returnsVerdict = (label: string, src: string): AnalysisResult | null => {
  try {
    const result = analyzeKafkaPartitioner(src);
    const ok = !!result.verdict && typeof result.verdict.ok === "boolean";
    check(`verdict  ${label}`, ok, "returned without a usable verdict");
    return ok ? result : null;
  } catch (err) {
    check(
      `verdict  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
    return null;
  }
};

const bigList = (n: number) =>
  `partitions: 12\n${Array.from({ length: n }, (_, i) => `user-${i}`).join("\n")}`;

returnsVerdict("empty input", "");
returnsVerdict("a single blank line", "\n");
returnsVerdict("only whitespace", "   \n\t\n  ");
returnsVerdict("only a partition count", "partitions: 12");
returnsVerdict("keys but no count", "user-1\nuser-2");
returnsVerdict("count of 0", "partitions: 0\nuser-1");
returnsVerdict("negative count", "partitions: -4\nuser-1");
returnsVerdict("non-numeric count", "partitions: twelve\nuser-1");
returnsVerdict("fractional count", "partitions: 12.5\nuser-1");
returnsVerdict("empty count value", "partitions:\nuser-1");
returnsVerdict("count past 2^31", "partitions: 99999999999999999999\nuser-1");
returnsVerdict("count of 2^31 - 1", "partitions: 2147483647\nuser-1\nuser-2");
returnsVerdict("count given twice", "partitions: 6\npartitions: 12\nuser-1");
returnsVerdict("compare only", "compare: 12\nuser-1");
returnsVerdict("keys with tabs", "partitions: 6\na\tb\n\tleading\ntrailing\t");
returnsVerdict("keys with unicode", "partitions: 6\nné\n日本語\n👍🏽\n\u0000\u001F");
returnsVerdict("lone surrogate", "partitions: 6\n\ud800");
returnsVerdict("all null keys", "partitions: 6\nnull\nnull");
returnsVerdict("quoted keys", 'partitions: 6\n""\n" leading"\n"tab\\there"\n"null"');
returnsVerdict("a malformed quoted key", 'partitions: 6\n"unterminated\n"bad\\qescape"');
returnsVerdict("CRLF input", "partitions: 6\r\nuser-1\r\nuser-2\r\n");
returnsVerdict("CR-only input", "partitions: 6\ruser-1\ruser-2");
returnsVerdict("1 partition", "partitions: 1\nuser-1\nuser-2");
returnsVerdict("more partitions than keys", "partitions: 4096\nuser-1\nuser-2");
returnsVerdict("10,000 keys", bigList(10_000));
returnsVerdict("past the key ceiling", bigList(50_100));
returnsVerdict("a key that looks like a directive, after the keys start", "partitions: 6\nuser-1\npartitions: 99");
returnsVerdict("html in a key", 'partitions: 6\n<img src=x onerror="alert(1)">');
returnsVerdict("a very long single key", `partitions: 6\n${"a".repeat(100_000)}`);

// ---------------------------------------------------------------------------
// 7. The verdicts say the right thing
// ---------------------------------------------------------------------------

console.log("\n7. the verdict and the findings are the ones the input earns");

const ids = (result: AnalysisResult) => result.findings.map((f) => f.id);
const has = (result: AnalysisResult, id: string) => ids(result).includes(id);

const zeroCount = analyzeKafkaPartitioner("partitions: 0\nuser-1");
check("a count of 0 fails", !zeroCount.verdict.ok);
check(
  "a count of 0 says why, and does not divide by it",
  /cannot have 0 partitions/i.test(zeroCount.verdict.title),
  zeroCount.verdict.title,
);

const negative = analyzeKafkaPartitioner("partitions: -4\nuser-1");
check("a negative count fails", !negative.verdict.ok);
eq("a negative count reports its line", negative.verdict.line, 1);
check("a negative count reports a column", negative.verdict.column !== undefined);
check("a negative count shows an excerpt", typeof negative.verdict.excerpt === "string");

const words = analyzeKafkaPartitioner("partitions: twelve\nuser-1");
check("a non-numeric count fails", !words.verdict.ok);
eq("a non-numeric count reports its line", words.verdict.line, 1);

const noCount = analyzeKafkaPartitioner("user-1\nuser-2");
check("keys with no count fail", !noCount.verdict.ok);
check(
  "keys with no count say to add the directive",
  /partitions: 12/.test(noCount.verdict.detail),
  noCount.verdict.detail,
);

const noKeys = analyzeKafkaPartitioner("partitions: 12");
check("a count with no keys fails", !noKeys.verdict.ok);

const twice = analyzeKafkaPartitioner("partitions: 6\npartitions: 12\nuser-1");
check("two counts fail rather than one silently winning", !twice.verdict.ok);
check(
  "two counts name both lines",
  /Line 1 and line 2/.test(twice.verdict.detail),
  twice.verdict.detail,
);

const good = analyzeKafkaPartitioner("partitions: 12\nfoobar\n21\nabc");
check("a good input passes", good.verdict.ok, good.verdict.title);
check(
  "the verdict names the count and the keys",
  /3 keys mapped across 12 partitions/.test(good.verdict.title),
  good.verdict.title,
);
check(
  "the mapping panel carries the hand-checked partitions",
  (good.formatted ?? "").includes("6  foobar") &&
    (good.formatted ?? "").includes("0  21") &&
    (good.formatted ?? "").includes("3  abc"),
  good.formatted?.split("\n").slice(0, 8).join(" | "),
);
check("the mapping panel is not offered as a replacement input", good.formattedApply === false);

// The two findings that always apply.
check("the client-defaults finding always fires", has(good, "KAFKA_PARTITION_CLIENT_DEFAULTS_DIFFER"));
check("the null-key finding always fires", has(good, "KAFKA_PARTITION_NULL_KEY"));
check(
  "the client-defaults finding names librdkafka and the setting that aligns it",
  good.findings.some(
    (f) =>
      f.id === "KAFKA_PARTITION_CLIENT_DEFAULTS_DIFFER" &&
      /librdkafka/.test(f.detail) &&
      /murmur2_random/.test(f.fix),
  ),
);
check(
  "the null-key finding names the sticky partitioner and the KIP",
  good.findings.some(
    (f) =>
      f.id === "KAFKA_PARTITION_NULL_KEY" &&
      /KIP-794/.test(f.detail) &&
      /partitioner\.ignore\.keys/.test(f.fix),
  ),
);
check(
  "no finding claims a partition for a null key",
  !good.findings.some((f) => /null.*partition 0|partition 0.*null/i.test(f.title)),
);

// Nothing user-derived may be rendered anywhere but through textContent, so the
// analyzer must not be building markup. Cheap guard against a future edit.
const hostile = analyzeKafkaPartitioner('partitions: 6\n<img src=x onerror="alert(1)">');
check("hostile input still passes", hostile.verdict.ok);
check(
  "hostile input is carried verbatim, not escaped or stripped",
  (hostile.formatted ?? "").includes('<img src=x onerror="alert(1)">'),
);

// --- null keys -------------------------------------------------------------

const allNull = analyzeKafkaPartitioner("partitions: 6\nnull\nnull\nnull");
check("all-null keys give a failing verdict, not partition 0", !allNull.verdict.ok);
check(
  "all-null keys are described as never reaching the hash",
  /never reaches murmur2/.test(allNull.verdict.detail),
  allNull.verdict.detail,
);
check("all-null keys still get the null-key finding", has(allNull, "KAFKA_PARTITION_NULL_KEY"));
check("all-null keys draw no diagram", allNull.diagram === undefined);

const someNull = analyzeKafkaPartitioner("partitions: 6\nuser-1\nnull\nuser-2");
check("a mix of null and real keys passes", someNull.verdict.ok);
check(
  "the verdict counts the null keys separately",
  /1 null key skipped/.test(someNull.verdict.title),
  someNull.verdict.title,
);
check(
  "a present null key raises the finding above info",
  someNull.findings.some(
    (f) => f.id === "KAFKA_PARTITION_NULL_KEY" && f.severity === "medium",
  ),
);
check(
  "an absent null key leaves the finding at info",
  good.findings.some(
    (f) => f.id === "KAFKA_PARTITION_NULL_KEY" && f.severity === "info",
  ),
);

// `"null"` in quotes is the four character key, not a missing key.
const quotedNull = analyzeKafkaPartitioner('partitions: 6\n"null"');
check("a quoted null is a real key", quotedNull.verdict.ok);
check(
  "a quoted null is hashed",
  /1 key mapped/.test(quotedNull.verdict.title),
  quotedNull.verdict.title,
);

// --- quoted keys -----------------------------------------------------------

const quoted = parsePartitionerInput('partitions: 6\n""\n" a "\n"tab\\there"');
check("quoted keys parse", !("title" in quoted));
if (!("title" in quoted)) {
  eq("the empty key decodes to an empty string", quoted.keys[0].key, "");
  eq("a quoted key keeps its spaces", quoted.keys[1].key, " a ");
  eq("a quoted key decodes its escapes", quoted.keys[2].key, "tab\there");
  check("quoted keys are marked as quoted", quoted.keys.every((k) => k.quoted));
}

// An unterminated quote is not a decode failure to report, it is a key that
// happens to start with a quote. Dropping it would be the one unforgivable bug.
const badQuote = parsePartitionerInput('partitions: 6\n"unterminated');
check("an unterminated quote is kept as a literal key", !("title" in badQuote));
if (!("title" in badQuote)) {
  eq("the literal key includes the quote character", badQuote.keys[0].key, '"unterminated');
}

// --- whitespace, which changes the bytes ------------------------------------

const spaced = analyzeKafkaPartitioner("partitions: 12\nuser-1 \n user-2\nuser-3");
check("trailing whitespace is reported", has(spaced, "KAFKA_PARTITION_KEY_WHITESPACE"));
check(
  "the whitespace finding shows both partitions",
  spaced.findings.some(
    (f) => f.id === "KAFKA_PARTITION_KEY_WHITESPACE" && /trimmed/.test(f.evidence ?? ""),
  ),
);
check(
  "whitespace is not trimmed away before hashing",
  partitionForKey("user-1 ", 12) !== partitionForKey("user-1", 12) ||
    partitionForKey("user-1 ", 999) !== partitionForKey("user-1", 999),
);
check(
  "clean keys raise no whitespace finding",
  !has(analyzeKafkaPartitioner("partitions: 12\nuser-1\nuser-2"), "KAFKA_PARTITION_KEY_WHITESPACE"),
);
// A quoted key's whitespace is deliberate, so it must not be reported as a slip.
check(
  "a quoted key with spaces raises no whitespace finding",
  !has(analyzeKafkaPartitioner('partitions: 12\n" user-1 "'), "KAFKA_PARTITION_KEY_WHITESPACE"),
);

// CRLF must not leave a \r on the end of every key, which would be a silent
// wrong answer for every key in a file pasted from Windows.
const crlf = analyzeKafkaPartitioner("partitions: 12\r\nfoobar\r\n21\r\n");
check(
  "CRLF input gives the same partitions as LF input",
  (crlf.formatted ?? "").includes("6  foobar"),
  crlf.formatted?.split("\n")[3],
);
check("CRLF input raises no whitespace finding", !has(crlf, "KAFKA_PARTITION_KEY_WHITESPACE"));

// --- non-ASCII and numeric keys --------------------------------------------

const unicode = analyzeKafkaPartitioner("partitions: 12\ncafé\n日本語");
check("a non-ASCII key is reported", has(unicode, "KAFKA_PARTITION_NON_ASCII_KEY"));
check(
  "the non-ASCII finding shows the byte count differing from the char count",
  unicode.findings.some(
    (f) => f.id === "KAFKA_PARTITION_NON_ASCII_KEY" && /UTF-8 bytes/.test(f.evidence ?? ""),
  ),
);
check(
  "an ASCII key set raises no encoding finding",
  !has(analyzeKafkaPartitioner("partitions: 12\nuser-1\nuser-2"), "KAFKA_PARTITION_NON_ASCII_KEY"),
);

const numeric = analyzeKafkaPartitioner("partitions: 12\n1001\n1002\n1003");
check("all-numeric keys raise the serializer finding", has(numeric, "KAFKA_PARTITION_NUMERIC_KEY_SERIALIZER"));
check(
  "mixed keys do not",
  !has(analyzeKafkaPartitioner("partitions: 12\n1001\nuser-2"), "KAFKA_PARTITION_NUMERIC_KEY_SERIALIZER"),
);

// --- skew, and the honesty about small samples ------------------------------

const tiny = analyzeKafkaPartitioner(
  `partitions: 12\n${["a", "b", "c", "d", "e"].join("\n")}`,
);
check("five keys over twelve partitions is not called skew", !has(tiny, "KAFKA_PARTITION_SKEW"));
check("five keys over twelve partitions says the sample is too small", has(tiny, "KAFKA_PARTITION_SMALL_SAMPLE"));

const hotKey = analyzeKafkaPartitioner(
  `partitions: 8\n${Array.from({ length: 200 }, (_, i) => (i < 150 ? "hot-key" : `user-${i}`)).join("\n")}`,
);
check("one key carrying most of the volume is reported as skew", has(hotKey, "KAFKA_PARTITION_SKEW"));
check("the repeated key is named as the cause", has(hotKey, "KAFKA_PARTITION_REPEATED_KEYS"));
check("the small-sample caveat is suppressed once the sample is big enough", !has(hotKey, "KAFKA_PARTITION_SMALL_SAMPLE"));

// The false-positive gate. 2,000 distinct keys over 8 partitions is what a
// healthy topic looks like, and a page that calls that skew is worthless.
const healthy = analyzeKafkaPartitioner(
  `partitions: 8\n${Array.from({ length: 2000 }, (_, i) => `order-${i}`).join("\n")}`,
);
check("2,000 distinct keys over 8 partitions is not reported as skew", !has(healthy, "KAFKA_PARTITION_SKEW"), ids(healthy).join(","));
check("a healthy spread raises no repeated-key finding", !has(healthy, "KAFKA_PARTITION_REPEATED_KEYS"));
check("a healthy spread raises no unused-partition finding", !has(healthy, "KAFKA_PARTITION_FEWER_KEYS_THAN_PARTITIONS"));
check(
  "a healthy spread leaves only the two always-on findings",
  ids(healthy).sort().join(",") ===
    ["KAFKA_PARTITION_CLIENT_DEFAULTS_DIFFER", "KAFKA_PARTITION_NULL_KEY", "KAFKA_PARTITION_RESIZE_MOVES_KEYS"].sort().join(","),
  ids(healthy).join(","),
);

// Low cardinality: three keys repeated across 12 partitions can never fill it.
const lowCardinality = analyzeKafkaPartitioner(
  `partitions: 12\n${Array.from({ length: 60 }, (_, i) => `tenant-${i % 3}`).join("\n")}`,
);
check("fewer distinct keys than partitions is reported", has(lowCardinality, "KAFKA_PARTITION_FEWER_KEYS_THAN_PARTITIONS"));
check(
  "the unused-partition count is right",
  lowCardinality.findings.some(
    (f) => f.id === "KAFKA_PARTITION_FEWER_KEYS_THAN_PARTITIONS" && /9 unused partitions/.test(f.resource),
  ),
  lowCardinality.findings.find((f) => f.id === "KAFKA_PARTITION_FEWER_KEYS_THAN_PARTITIONS")?.resource,
);

const single = analyzeKafkaPartitioner("partitions: 1\nuser-1\nuser-2");
check("one partition is called out", has(single, "KAFKA_PARTITION_SINGLE_PARTITION"));
check(
  "every key lands on 0 with one partition",
  (single.formatted ?? "").split("\n").every((line) => !/^\s*[1-9]/.test(line) || !/user-/.test(line)),
);

const huge = analyzeKafkaPartitioner("partitions: 200000\nuser-1\nuser-2");
check("a very large count still answers", huge.verdict.ok);
check("a very large count is flagged as impractical", has(huge, "KAFKA_PARTITION_COUNT_IMPRACTICAL"));

// --- the resize ------------------------------------------------------------

const resize = analyzeKafkaPartitioner(
  `partitions: 6 -> 12\n${Array.from({ length: 100 }, (_, i) => `user-${i}`).join("\n")}`,
);
check("the arrow form sets both counts", resize.verdict.ok, resize.verdict.title);
check("a resize reports the broken ordering", has(resize, "KAFKA_PARTITION_RESIZE_BREAKS_ORDER"));
check(
  "the resize finding is high severity",
  resize.findings.some(
    (f) => f.id === "KAFKA_PARTITION_RESIZE_BREAKS_ORDER" && f.severity === "high",
  ),
);
check(
  "the resize finding says Kafka does not move existing messages",
  resize.findings.some(
    (f) =>
      f.id === "KAFKA_PARTITION_RESIZE_BREAKS_ORDER" &&
      /never moves the messages already written/.test(f.detail),
  ),
);
check(
  "the resize finding shows a before and after per key",
  resize.findings.some(
    (f) => f.id === "KAFKA_PARTITION_RESIZE_BREAKS_ORDER" && /->/.test(f.evidence ?? ""),
  ),
);
check("the resize replaces the generic nudge", !has(resize, "KAFKA_PARTITION_RESIZE_MOVES_KEYS"));
check(
  "the mapping panel gains a second column",
  (resize.formatted ?? "").includes("p@6") && (resize.formatted ?? "").includes("p@12"),
);
check(
  "the panel shows the distribution both before and after",
  /distribution after the change/.test(resize.formatted ?? ""),
);
check(
  "the verdict counts what moved",
  /would move to a different partition at 12/.test(resize.verdict.detail),
  resize.verdict.detail,
);

const compareSame = analyzeKafkaPartitioner("partitions: 6\ncompare: 6\nuser-1\nuser-2");
check("comparing a count to itself is not called a break", has(compareSame, "KAFKA_PARTITION_COUNT_UNCHANGED"));
check("comparing a count to itself is not high severity", !has(compareSame, "KAFKA_PARTITION_RESIZE_BREAKS_ORDER"));

check("without a compare, the resize arithmetic is still stated", has(good, "KAFKA_PARTITION_RESIZE_MOVES_KEYS"));
check(
  "the nudge quotes the gcd rule",
  good.findings.some(
    (f) => f.id === "KAFKA_PARTITION_RESIZE_MOVES_KEYS" && /gcd\(old, new\)/.test(f.detail),
  ),
);

// --- directive spellings ----------------------------------------------------

for (const spelling of [
  "partitions: 12",
  "partition: 12",
  "partitions = 12",
  "partition-count: 12",
  "partition.count: 12",
  "num.partitions: 12",
  "numpartitions=12",
  "PARTITIONS: 12",
  "  partitions:12",
]) {
  const parsed = parsePartitionerInput(`${spelling}\nfoobar`);
  check(
    `\`${spelling}\` sets the count`,
    !("title" in parsed) && parsed.partitions === 12,
    "title" in parsed ? parsed.title : `got ${(parsed as { partitions: number }).partitions}`,
  );
}

for (const spelling of ["compare: 24", "after = 24", "new-partitions: 24"]) {
  const parsed = parsePartitionerInput(`partitions: 12\n${spelling}\nfoobar`);
  check(
    `\`${spelling}\` sets the compared count`,
    !("title" in parsed) && parsed.compare === 24,
    "title" in parsed ? parsed.title : `got ${String((parsed as { compare: number | null }).compare)}`,
  );
}

// A directive-looking line after the keys have started is a key, because a key
// is arbitrary bytes and dropping one would be a wrong answer with no warning.
const lateDirective = parsePartitionerInput("partitions: 6\nuser-1\npartitions: 99");
check("a directive after the keys start is a key", !("title" in lateDirective));
if (!("title" in lateDirective)) {
  eq("the count is not overridden by it", lateDirective.partitions, 6);
  eq("it is counted as a key", lateDirective.keys.length, 2);
  eq("and kept verbatim", lateDirective.keys[1].key, "partitions: 99");
}

// --- blank lines are formatting, the empty key is not -----------------------

const blanks = parsePartitionerInput("partitions: 6\n\nuser-1\n\n\nuser-2\n");
check("blank lines between keys are skipped", !("title" in blanks));
if (!("title" in blanks)) eq("two keys, not five", blanks.keys.length, 2);

// ---------------------------------------------------------------------------
// 8. The diagram
// ---------------------------------------------------------------------------

console.log("\n8. the diagram is drawable and to scale");

const diagramOf = (src: string) => analyzeKafkaPartitioner(src).diagram;

const smallDiagram = diagramOf("partitions: 12\nfoobar\n21\nabc");
check("a small key set gets a diagram", smallDiagram !== undefined && smallDiagram !== null);
if (smallDiagram) {
  eq("one lane per partition", smallDiagram.tracks?.rows.length, 12);
  check(
    "an empty partition has no span, so its lane draws empty",
    (smallDiagram.tracks?.rows ?? []).filter((r) => r.spans.length === 0).length === 9,
    `${(smallDiagram.tracks?.rows ?? []).filter((r) => r.spans.length === 0).length} empty lanes`,
  );
  check(
    "the spans sum to the number of hashed keys",
    (smallDiagram.tracks?.rows ?? []).reduce(
      (sum, r) => sum + r.spans.reduce((s2, span) => s2 + span.size, 0),
      0,
    ) === 3,
  );
  check("no span has a negative or zero size", (smallDiagram.tracks?.rows ?? []).every((r) => r.spans.every((span) => span.size > 0)));
  check("no proportional bar is drawn above the lanes", smallDiagram.segments.length === 0);
  check("the legend is supplied explicitly, since there are no segments", (smallDiagram.legend ?? []).length > 0);
  check(
    "every lane label is the same width, so the gutter lines up",
    new Set((smallDiagram.tracks?.rows ?? []).map((r) => r.label.length)).size === 1,
    (smallDiagram.tracks?.rows ?? []).map((r) => r.label).join(" / "),
  );
  check("the caption names the even share", /even spread would be/.test(smallDiagram.caption));
}

const wideDiagram = diagramOf(`partitions: 4096\n${Array.from({ length: 500 }, (_, i) => `k-${i}`).join("\n")}`);
check("a 4,096 partition topic still draws", wideDiagram !== undefined && wideDiagram !== null);
if (wideDiagram) {
  check(
    "the lane count is capped rather than drawing 4,096 rows",
    (wideDiagram.tracks?.rows.length ?? 0) <= 40,
    `${wideDiagram.tracks?.rows.length} rows`,
  );
  check("the caption says the picture is truncated", /busiest partitions are drawn/.test(wideDiagram.caption));
}

const resizeDiagram = diagramOf(`partitions: 6 -> 12\n${Array.from({ length: 50 }, (_, i) => `user-${i}`).join("\n")}`);
check("a resize adds the moved-versus-stayed bar", resizeDiagram?.zoom !== undefined);
if (resizeDiagram?.zoom) {
  check("no zero-size segment reaches the bar", resizeDiagram.zoom.segments.every((seg) => seg.size > 0));
  check(
    "moved plus stayed is every hashed key",
    resizeDiagram.zoom.segments.reduce((sum, seg) => sum + seg.size, 0) === 50,
  );
  check("the legend covers the moved and stayed tones", (resizeDiagram.legend ?? []).some((l) => l.tone === "brand"));
}

const sameCountDiagram = diagramOf("partitions: 6\ncompare: 6\nuser-1\nuser-2");
check(
  "comparing a count to itself filters the empty moved segment out",
  (sameCountDiagram?.zoom?.segments ?? []).every((seg) => seg.size > 0) &&
    (sameCountDiagram?.zoom?.segments ?? []).length === 1,
  JSON.stringify(sameCountDiagram?.zoom?.segments),
);

// A million partitions must not allocate a million anything.
const millionStart = Date.now();
const million = analyzeKafkaPartitioner("partitions: 1000000\nuser-1\nuser-2\nuser-3");
check("a million partitions answers", million.verdict.ok);
check(
  "and answers quickly, so nothing is allocated per partition",
  Date.now() - millionStart < 1000,
  `${Date.now() - millionStart}ms`,
);

const bigStart = Date.now();
const tenThousand = analyzeKafkaPartitioner(bigList(10_000));
check("10,000 keys answer", tenThousand.verdict.ok);
check(
  "10,000 keys answer in under a second",
  Date.now() - bigStart < 1000,
  `${Date.now() - bigStart}ms`,
);
check(
  "the mapping table is capped, and says so",
  /more keys not listed/.test(tenThousand.formatted ?? ""),
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} partitioner checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
