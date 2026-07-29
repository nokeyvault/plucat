// Harness for the compression comparator.
//
// The codecs themselves are `snappyjs` and `lz4js` and are not this file's
// business: they have their own tests and re-testing somebody else's library is
// noise. What IS asserted is everything around them, which is where every real
// mistake in a tool like this lives:
//
//   1. **The batch is built before anything is measured.** Kafka compresses a
//      batch, and measuring one 200-byte record understates every codec badly.
//      This is the single most consequential thing the tool does.
//   2. **The ratio arithmetic**, at both boundaries: data that does not compress
//      and data that compresses enormously.
//   3. **zstd is reported as unmeasurable, never estimated.** A guessed number
//      here would be the worst possible failure, because it would look like a
//      measurement.
//   4. **The recompression finding always fires**, because it is the one piece
//      of advice on the page that applies whatever the data is.
//   5. **Hostile input**, including a sample that cannot be compressed at all
//      and a codec that throws.
//
// The codecs are injected rather than imported, so this runs under plain node
// with no `CompressionStream` and no browser.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-compression.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kz.mjs" \
//     && node "$TEMP/kz.mjs"

import {
  TARGET_BATCH_BYTES,
  analyzeCompression,
  buildBatch,
  compressionDiagram,
  compressionFindings,
  measureCodecs,
  zstdNote,
  type CodecResult,
  type CompressionInput,
} from "./kafka-compression";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A stand-in codec that halves its input, so the arithmetic is checkable. */
const halving = (input: Uint8Array): Uint8Array => new Uint8Array(Math.ceil(input.length / 2));
/** One that cannot compress, which is what already-compressed data looks like. */
const expanding = (input: Uint8Array): Uint8Array => new Uint8Array(input.length + 8);
const throwing = (): Uint8Array => {
  throw new Error("codec exploded");
};

const OPTIONS = {
  gzip: async (b: Uint8Array) => halving(b),
  snappy: halving,
  lz4: halving,
  now: () => 0,
};

const INPUT: CompressionInput = {
  sample: "",
  recordsPerSecond: 1000,
  replicationFactor: 3,
  consumerGroups: 2,
  retentionDays: 7,
};

// ---------------------------------------------------------------------------
// 1. The batch is built before anything is measured
// ---------------------------------------------------------------------------

{
  const small = bytes("x".repeat(200));
  const { batch, repeats } = buildBatch(small);
  check("a small sample is repeated up to a batch", batch.length >= TARGET_BATCH_BYTES, `${batch.length}`);
  same("and the repeat count is reported", repeats, Math.ceil(TARGET_BATCH_BYTES / 200));
  same("the batch is a whole number of copies", batch.length % 200, 0);
  // The repeated content must actually be the sample, or the ratio is measured
  // on the wrong bytes entirely.
  same("the first byte is the sample's", batch[0], small[0]);
  same("and so is the byte one sample-length in", batch[200], small[0]);
}
{
  const large = bytes("y".repeat(TARGET_BATCH_BYTES * 2));
  const { batch, repeats } = buildBatch(large);
  same("a sample already past the batch size is not repeated", repeats, 1);
  same("and is measured as it is", batch.length, TARGET_BATCH_BYTES * 2);
}
{
  const { batch, repeats } = buildBatch(bytes(""));
  same("an empty sample repeats zero times", repeats, 0);
  same("and produces an empty batch", batch.length, 0);
}

// ---------------------------------------------------------------------------
// 2. The ratio arithmetic
// ---------------------------------------------------------------------------

{
  const batch = bytes("z".repeat(1000));
  const results = await measureCodecs(batch, OPTIONS);
  const none = results.find((r) => r.codec === "none")!;
  same("uncompressed is reported at its own size", none.size, 1000);
  same("with a ratio of exactly 1", none.ratio, 1);

  const gzip = results.find((r) => r.codec === "gzip")!;
  same("a codec halving the input reports half the size", gzip.size, 500);
  same("and a ratio of 0.5", gzip.ratio, 0.5);
}
{
  const batch = bytes("q".repeat(1000));
  const results = await measureCodecs(batch, { ...OPTIONS, snappy: expanding });
  const snappy = results.find((r) => r.codec === "snappy")!;
  same("a codec that expands reports a ratio above 1", snappy.ratio! > 1, true);
  same("with the larger size", snappy.size, 1008);
}
{
  const results = await measureCodecs(bytes(""), OPTIONS);
  const none = results.find((r) => r.codec === "none")!;
  same("an empty batch does not divide by zero", none.ratio, 1);
  check("and every ratio is finite", results.every((r) => r.ratio === undefined || Number.isFinite(r.ratio)));
}
{
  const results = await measureCodecs(bytes("a".repeat(100)), { ...OPTIONS, lz4: throwing });
  const lz4 = results.find((r) => r.codec === "lz4")!;
  check("a codec that throws is reported, not propagated", lz4.unavailable !== undefined, JSON.stringify(lz4));
  same("and has no size", lz4.size, undefined);
  check("while the other codecs still measured", results.find((r) => r.codec === "gzip")!.size !== undefined);
}

// ---------------------------------------------------------------------------
// 3. zstd is reported as unmeasurable, never estimated
// ---------------------------------------------------------------------------

{
  const results = await measureCodecs(bytes("a".repeat(1000)), OPTIONS);
  const zstd = results.find((r) => r.codec === "zstd")!;
  same("zstd is present in the results", zstd !== undefined, true);
  same("with NO size", zstd.size, undefined);
  same("and NO ratio, because a guess would look like a measurement", zstd.ratio, undefined);
  check("and an explanation instead", (zstd.unavailable ?? "").length > 40, zstd.unavailable);
  check(
    "which says why rather than just that",
    (zstd.unavailable ?? "").includes("WebAssembly"),
    zstd.unavailable,
  );
}
check("the zstd note names the size of the obstacle", zstdNote().includes("900 kB"), zstdNote());

{
  // The diagram must not draw a bar for something that was not measured.
  const results: CodecResult[] = [
    { codec: "none", size: 1000, ratio: 1 },
    { codec: "gzip", size: 400, ratio: 0.4 },
    { codec: "zstd", unavailable: "not measured" },
  ];
  const diagram = compressionDiagram(results, 1000)!;
  same("the diagram draws only the measured codecs", diagram.tracks!.rows.length, 2);
  check("and zstd is not one of them", !diagram.tracks!.rows.some((r) => r.label === "zstd"));
  check("the caption says why zstd is absent", diagram.caption.includes("zstd"), diagram.caption);
}
{
  const nothing = compressionDiagram([{ codec: "none", size: 10, ratio: 1 }], 10);
  same("a single measurement draws no comparison", nothing, null);
}

// ---------------------------------------------------------------------------
// 4. The findings
// ---------------------------------------------------------------------------

const idsOf = (sampleBytes: number, results: CodecResult[], input = INPUT): string[] =>
  compressionFindings(input, sampleBytes, results).map((f) => f.id);

const GOOD: CodecResult[] = [
  { codec: "none", size: 16384, ratio: 1, ms: 0 },
  { codec: "gzip", size: 4096, ratio: 0.25, ms: 10 },
  { codec: "snappy", size: 8192, ratio: 0.5, ms: 2 },
];

{
  const ids = idsOf(200, GOOD);
  check("a small sample raises the batching finding", ids.includes("KZ001"), ids.join(","));
}
{
  const ids = idsOf(TARGET_BATCH_BYTES * 2, GOOD);
  check("a sample already batch-sized does not", !ids.includes("KZ001"), ids.join(","));
}
{
  const incompressible: CodecResult[] = [
    { codec: "none", size: 16384, ratio: 1, ms: 0 },
    { codec: "gzip", size: 16300, ratio: 0.995, ms: 10 },
  ];
  const ids = idsOf(TARGET_BATCH_BYTES, incompressible);
  check("data that does not compress is reported", ids.includes("KZ002"), ids.join(","));
  check("and no saving is projected for it", !ids.includes("KZ003"), ids.join(","));
}
{
  const ids = idsOf(TARGET_BATCH_BYTES, GOOD);
  check("data that does compress gets a saving projection", ids.includes("KZ003"), ids.join(","));
  check("and is not called incompressible", !ids.includes("KZ002"), ids.join(","));
}
{
  const ids = idsOf(TARGET_BATCH_BYTES, GOOD, { ...INPUT, recordsPerSecond: 0 });
  check("no projection when no rate was given", !ids.includes("KZ003"), ids.join(","));
}
{
  // The recompression advice applies whatever the data is, so it always fires.
  const cases: Array<[string, CodecResult[], number]> = [
    ["good data", GOOD, TARGET_BATCH_BYTES],
    ["tiny sample", GOOD, 100],
    ["nothing measured", [{ codec: "none", size: 10, ratio: 1 }], 10],
  ];
  for (const [label, results, size] of cases) {
    check(`the recompression finding fires for ${label}`, idsOf(size, results).includes("KZ004"));
  }
}
{
  const ids = idsOf(TARGET_BATCH_BYTES, GOOD);
  check("the hardest and fastest trade-off is stated", ids.includes("KZ005"), ids.join(","));
  check("and zstd is always mentioned", ids.includes("KZ006"), ids.join(","));
}
{
  // When one codec is both best and fastest there is no trade to report.
  const single: CodecResult[] = [
    { codec: "none", size: 16384, ratio: 1, ms: 0 },
    { codec: "gzip", size: 4096, ratio: 0.25, ms: 1 },
    { codec: "snappy", size: 8192, ratio: 0.5, ms: 9 },
  ];
  const ids = idsOf(TARGET_BATCH_BYTES, single);
  check("no trade-off finding when one codec wins both", !ids.includes("KZ005"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 5. The analyzer
// ---------------------------------------------------------------------------

{
  const result = await analyzeCompression({ ...INPUT, sample: JSON.stringify({ a: 1, b: "x".repeat(300) }) }, OPTIONS);
  check("a real sample gets a passing verdict", result.verdict.ok, result.verdict.title);
  check("naming the best codec", /gzip|snappy|lz4/.test(result.verdict.title), result.verdict.title);
  check("the detail says the timings are indicative only", result.verdict.detail.includes("indicative"), result.verdict.detail);
  check("a table is produced", (result.formatted ?? "").includes("codec"), result.formatted);
  check("and a diagram", result.diagram !== undefined && result.diagram !== null);
}
{
  const result = await analyzeCompression({ ...INPUT, sample: "" }, OPTIONS);
  check("an empty sample is refused with a reason", !result.verdict.ok);
  check("that explains the batching", result.verdict.detail.includes("batch"), result.verdict.detail);
}
{
  const huge = "x".repeat(5 * 1024 * 1024);
  const result = await analyzeCompression({ ...INPUT, sample: huge }, OPTIONS);
  check("an oversized sample is refused rather than freezing the tab", !result.verdict.ok, result.verdict.title);
}

// ---------------------------------------------------------------------------
// 6. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE: CompressionInput[] = [
  { sample: "", recordsPerSecond: 0, replicationFactor: 0, consumerGroups: 0, retentionDays: 0 },
  { sample: "a", recordsPerSecond: -1, replicationFactor: -3, consumerGroups: -2, retentionDays: -7 },
  { sample: "a", recordsPerSecond: Infinity, replicationFactor: 3, consumerGroups: 1, retentionDays: 7 },
  { sample: "a", recordsPerSecond: NaN, replicationFactor: NaN, consumerGroups: NaN, retentionDays: NaN },
  { sample: "\u0000￿", recordsPerSecond: 1, replicationFactor: 1, consumerGroups: 1, retentionDays: 1 },
  { sample: "x".repeat(100000), recordsPerSecond: 1e9, replicationFactor: 100, consumerGroups: 100, retentionDays: 3650 },
];

let survived = 0;
for (const input of HOSTILE) {
  try {
    const result = await analyzeCompression(input, OPTIONS);
    if (typeof result.verdict.ok === "boolean") survived += 1;
    // No finding may leak a NaN or an Infinity into its text, which is what
    // unchecked arithmetic on a hostile number looks like on the page.
    for (const f of result.findings) {
      const text = `${f.title} ${f.detail} ${f.fix}`;
      // The infinity SYMBOL matters as much as the word. `Number.toLocaleString`
      // renders Infinity as U+221E, so a check for the word alone passes while
      // the page shows a bare mathematical symbol where a size belongs. A
      // mutation removing the guard in `humanBytes` survived this check until
      // the symbol was added to it.
      if (/\bNaN\b|\bInfinity\b|\bundefined\b|∞/.test(text)) {
        failures.push(`a finding leaked a non-finite number: ${f.id}\n       ${text.slice(0, 160)}`);
      }
    }
  } catch (error) {
    failures.push(`hostile input threw\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} kafka compression checks passed`
    : `${pass}/${pass + failures.length} kafka compression checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
