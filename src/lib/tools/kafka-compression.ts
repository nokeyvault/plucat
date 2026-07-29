// Kafka compression codecs, measured on your own payload.
//
// ## Why measuring beats a table of typical ratios
//
// Every published comparison of Kafka's codecs is measured on somebody else's
// data, and compression ratio depends almost entirely on the data. JSON with
// repeated keys compresses five or six times; an already-compressed image does
// not compress at all and gets slightly larger. A table of typical numbers is
// therefore the one thing that cannot answer "which codec should I use", which
// is why this page compresses the bytes you paste.
//
// ## Four facts that decide the answer more often than the ratio does
//
//   1. **Kafka compresses a BATCH, not a record.** The producer's `batch.size`
//      and `linger.ms` decide how much data the codec sees at once, and a codec
//      given one 200-byte record has almost nothing to work with. Measuring a
//      single record therefore understates every codec, badly, which is why this
//      page repeats the sample to a realistic batch before measuring.
//   2. **`compression.type=producer` on the topic is what avoids recompression.**
//      Any other value makes the broker decompress and recompress every batch,
//      which costs broker CPU on the hot path and is the commonest accidental
//      cause of broker saturation.
//   3. **The saving is paid three times.** Network to the broker, disk on every
//      replica, and network again to every consumer. A replication factor of 3
//      means a 60% saving is 60% off roughly four transfers and three copies.
//   4. **zstd is usually the right answer and cannot be measured here**, for the
//      reason in the header of `zstdNote` below.
//
// ## The dependency decision, measured
//
// `snappyjs` and `lz4js` are installed: together they are 9.9 kB minified and
// 4.1 kB gzipped, which is a rounding error against the value of a real
// measurement. gzip and deflate need nothing at all, because every browser has
// `CompressionStream`.
//
// **`fzstd` was approved and cannot be used.** Despite describing itself as
// "(de)compression" it exports `decompress`, `Decompress` and `ZstdErrorCode`
// and has no compress function at all. Every browser zstd compressor is a
// WebAssembly build of the reference library, the smallest around 900 kB, and
// loading one requires a `fetch()` in a shipped chunk, which is exactly what the
// client-side checks in the engine README exist to catch. So zstd is reported as
// a limit with the command that measures it locally, rather than guessed at.

import type { AnalysisResult, Finding } from "./findings";
import type { Diagram, DiagramSegment } from "./diagram";

// ---------------------------------------------------------------------------
// Codecs
// ---------------------------------------------------------------------------

export type CodecName = "none" | "gzip" | "snappy" | "lz4" | "zstd";

export interface CodecResult {
  codec: CodecName;
  /** Bytes after compression, or undefined when it could not be measured. */
  size?: number;
  /** Compressed size divided by original, so lower is better. */
  ratio?: number;
  /** Milliseconds to compress the sample batch. Indicative, not a benchmark. */
  ms?: number;
  note?: string;
  unavailable?: string;
}

/**
 * A realistic batch size to measure against.
 *
 * Measuring a single record is the mistake this constant exists to prevent: a
 * codec given 200 bytes finds almost no repetition and reports a ratio far
 * worse than production. Kafka's default `batch.size` is 16 kB, so the sample is
 * repeated up to at least that before anything is measured.
 */
export const TARGET_BATCH_BYTES = 16 * 1024;

/** Past this the page stops being interactive, and the ratio has converged. */
const MAX_SAMPLE_BYTES = 4 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------


/**
 * Build the batch the codecs actually see.
 *
 * Repeating the sample is a deliberate approximation and it is stated on the
 * page: real batches hold different records, so the repetition makes every codec
 * look slightly better than production. What it corrects for is far larger,
 * which is a single small record making every codec look useless.
 */
export const buildBatch = (sample: Uint8Array, target = TARGET_BATCH_BYTES): { batch: Uint8Array; repeats: number } => {
  if (sample.length === 0) return { batch: sample, repeats: 0 };
  if (sample.length >= target) return { batch: sample, repeats: 1 };

  const repeats = Math.ceil(target / sample.length);
  const batch = new Uint8Array(sample.length * repeats);
  for (let i = 0; i < repeats; i++) batch.set(sample, i * sample.length);
  return { batch, repeats };
};

export interface MeasureOptions {
  /** Injected so the harness can run without a browser. */
  gzip?: (bytes: Uint8Array) => Promise<Uint8Array>;
  snappy?: (bytes: Uint8Array) => Uint8Array;
  lz4?: (bytes: Uint8Array) => Uint8Array;
  now?: () => number;
}

export const measureCodecs = async (
  batch: Uint8Array,
  options: MeasureOptions = {},
): Promise<CodecResult[]> => {
  const now = options.now ?? (() => (typeof performance === "undefined" ? 0 : performance.now()));
  const results: CodecResult[] = [
    { codec: "none", size: batch.length, ratio: 1, ms: 0 },
  ];

  const time = async (codec: CodecName, run: () => Uint8Array | Promise<Uint8Array>): Promise<CodecResult> => {
    try {
      const start = now();
      const out = await run();
      const ms = now() - start;
      return {
        codec,
        size: out.length,
        ratio: batch.length === 0 ? 1 : out.length / batch.length,
        ms,
      };
    } catch (error) {
      return { codec, unavailable: `Could not compress with ${codec}: ${String(error)}` };
    }
  };

  if (options.gzip) results.push(await time("gzip", () => options.gzip!(batch)));
  if (options.snappy) results.push(await time("snappy", () => options.snappy!(batch)));
  if (options.lz4) results.push(await time("lz4", () => options.lz4!(batch)));

  results.push({
    codec: "zstd",
    unavailable: zstdNote(),
  });

  return results;
};

export const zstdNote = (): string =>
  "Not measured here. Every browser zstd compressor is a WebAssembly build of the reference library, the smallest around 900 kB, and loading one needs a network fetch from a shipped chunk, which this site does not do. The command below measures it on the same bytes in a second.";

// ---------------------------------------------------------------------------
// What the numbers mean
// ---------------------------------------------------------------------------

export interface CompressionInput {
  sample: string;
  /** Records per second, for the saving arithmetic. Zero means do not project. */
  recordsPerSecond: number;
  replicationFactor: number;
  consumerGroups: number;
  retentionDays: number;
}

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const humanBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes)) return "n/a";
  const units = ["B", "kB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(2) : Math.round(value).toLocaleString()} ${units[unit]}`;
};

export const compressionFindings = (
  input: CompressionInput,
  sampleBytes: number,
  results: CodecResult[],
): Finding[] => {
  const findings: Finding[] = [];
  const best = results
    .filter((r) => r.ratio !== undefined && r.codec !== "none")
    .sort((a, b) => a.ratio! - b.ratio!)[0];

  // The batching fact, which decides more than the codec choice does.
  if (sampleBytes < TARGET_BATCH_BYTES) {
    findings.push(finding(
      "KZ001", "high", "cost",
      `Your sample is ${humanBytes(sampleBytes)}, and Kafka compresses a BATCH`,
      "(sample)",
      `A codec given one small record has almost nothing to find. The measurement below repeats your sample to ${humanBytes(TARGET_BATCH_BYTES)}, which is Kafka's default batch.size, because that is closer to what the codec really sees. If your producer sends records one at a time with linger.ms=0, the real ratios are much worse than these and the fix is batching rather than a different codec.`,
      "Set `linger.ms` to something above zero, 5 to 100 ms depending on your latency budget, so records accumulate into a batch worth compressing. That single change usually beats any codec choice.",
      `batch.size=16384\nlinger.ms=20`,
    ));
  }

  if (best?.ratio !== undefined && best.ratio > 0.95) {
    findings.push(finding(
      "KZ002", "high", "cost",
      "This data does not compress",
      "(sample)",
      `The best codec managed ${(best.ratio * 100).toFixed(0)}% of the original size. That is what already-compressed or encrypted data looks like: an image, a video, a base64-encoded blob that was compressed before encoding, or random bytes. Compressing it again costs CPU on the producer, on every replica if the topic recompresses, and on every consumer, and saves nothing.`,
      "Use `compression.type=none` for this topic and spend the CPU elsewhere. If the payload is base64, sending the raw bytes instead would help far more than any codec.",
    ));
  }

  // The three-times saving, which is what makes the ratio worth money.
  if (best?.ratio !== undefined && best.ratio <= 0.95 && input.recordsPerSecond > 0) {
    const perDayRaw = input.recordsPerSecond * 86400 * sampleBytes;
    const saved = perDayRaw * (1 - best.ratio);
    const diskSaved = saved * input.replicationFactor * input.retentionDays;
    const networkSaved = saved * (input.replicationFactor - 1 + 1 + input.consumerGroups);

    findings.push(finding(
      "KZ003", "info", "cost",
      `${best.codec} saves about ${humanBytes(diskSaved)} of disk and ${humanBytes(networkSaved)} of daily network`,
      "(projection)",
      `The saving is paid more than once: ${humanBytes(saved)} a day of raw volume becomes ${humanBytes(diskSaved)} of disk across ${input.replicationFactor} replicas over ${input.retentionDays} days of retention, and ${humanBytes(networkSaved)} a day of network across the produce, the ${input.replicationFactor - 1} replication transfers and ${input.consumerGroups} consumer group${input.consumerGroups === 1 ? "" : "s"}. That multiplier is why compression usually pays even when the ratio looks unexciting.`,
      "Nothing to fix. This is the number to put in the ticket.",
    ));
  }

  // The recompression trap.
  findings.push(finding(
    "KZ004", "high", "cost",
    "Set `compression.type=producer` on the topic, not a codec name",
    "compression.type",
    "The topic-level default is `producer`, which means the broker stores the batch exactly as it arrived. Setting any codec name there instead makes the broker decompress and recompress every batch it receives, on the request-handling path, for every partition. That is the commonest accidental cause of broker CPU saturation, and it is invisible unless you know to look for it.",
    "Leave `compression.type=producer` on the topic and choose the codec on the producer. Only set a codec on the topic when you deliberately want to normalise mixed producers, and expect to pay broker CPU for it.",
    `kafka-configs.sh --bootstrap-server broker:9092 \\
  --describe --entity-type topics --entity-name orders \\
  | grep compression.type`,
  ));

  // CPU is the other half of the trade and this page cannot measure it properly.
  const fastest = results
    .filter((r) => r.ms !== undefined && r.codec !== "none")
    .sort((a, b) => a.ms! - b.ms!)[0];
  if (fastest && best && fastest.codec !== best.codec) {
    findings.push(finding(
      "KZ005", "medium", "cost",
      `${best.codec} compresses hardest and ${fastest.codec} compresses fastest`,
      "(trade-off)",
      "These are the two ends of the trade and your throughput decides which matters. The timings here are from a JavaScript implementation in your browser and are indicative of the ordering only: the relative cost of the codecs is roughly right, the absolute numbers have nothing to do with what a JVM producer will do.",
      `If the producer is CPU-bound, prefer ${fastest.codec}. If the network or the disk is the constraint, prefer ${best.codec}. Measure on a real producer before committing either way.`,
    ));
  }

  findings.push(finding(
    "KZ006", "info", "reliability",
    "zstd is usually the right answer and is not measured here",
    "zstd",
    zstdNote(),
    "Run the command below on the same bytes to get the number. zstd at level 3, its default, typically compresses better than gzip while costing less CPU, which is why it is the usual recommendation for Kafka since 2.1.",
    `# same bytes, real zstd
zstd -3 -c sample.json | wc -c
gzip -6 -c sample.json | wc -c`,
  ));

  return findings;
};

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

export const compressionDiagram = (results: CodecResult[], batchBytes: number): Diagram | null => {
  const measured = results.filter((r) => r.size !== undefined);
  if (measured.length < 2) return null;

  const tones: Record<string, DiagramSegment["tone"]> = {
    none: "free",
    gzip: "brand",
    snappy: "sky",
    lz4: "violet",
    zstd: "emerald",
  };

  const worst = Math.max(...measured.map((r) => r.size!));

  return {
    start: "0",
    end: humanBytes(worst),
    segments: [],
    tracks: {
      axisStart: 0,
      axisSize: worst,
      rows: measured.map((r) => ({
        label: r.codec,
        spans: [
          {
            start: 0,
            size: r.size!,
            tone: tones[r.codec] ?? "free",
            title: `${r.codec}: ${humanBytes(r.size!)}, ${(r.ratio! * 100).toFixed(1)}% of the original`,
          },
        ],
      })),
    },
    legend: measured.map((r) => ({ label: `${r.codec} ${(r.ratio! * 100).toFixed(0)}%`, tone: tones[r.codec] ?? "free" })),
    caption: `Compressed size of a ${humanBytes(batchBytes)} batch. Shorter is better. zstd is absent because it cannot be measured in a browser without a large WebAssembly module.`,
  };
};

// ---------------------------------------------------------------------------
// The analyzer
// ---------------------------------------------------------------------------

export const analyzeCompression = async (
  input: CompressionInput,
  options: MeasureOptions,
): Promise<AnalysisResult> => {
  const encoded = new TextEncoder().encode(input.sample);

  if (encoded.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Paste a sample record",
        detail:
          "One representative record is enough. It is repeated to a realistic batch before anything is measured, because Kafka compresses a batch and a single record understates every codec.",
      },
      findings: [],
    };
  }

  if (encoded.length > MAX_SAMPLE_BYTES) {
    return {
      verdict: {
        ok: false,
        title: `That sample is ${humanBytes(encoded.length)}, which is more than this page will compress`,
        detail: `The cap is ${humanBytes(MAX_SAMPLE_BYTES)}. The ratio converges long before this, so a larger sample costs a frozen tab and tells you nothing extra.`,
      },
      findings: [],
    };
  }

  const { batch, repeats } = buildBatch(encoded);
  const results = await measureCodecs(batch, options);
  const findings = compressionFindings(input, encoded.length, results);

  const best = results
    .filter((r) => r.ratio !== undefined && r.codec !== "none")
    .sort((a, b) => a.ratio! - b.ratio!)[0];

  return {
    verdict: {
      ok: true,
      title: best
        ? `${best.codec} compresses this best, to ${(best.ratio! * 100).toFixed(0)}% of the original`
        : "Nothing could be measured",
      detail: `Measured on a ${humanBytes(batch.length)} batch${repeats > 1 ? `, your ${humanBytes(encoded.length)} sample repeated ${repeats} times` : ""}, because Kafka compresses a batch rather than a record. The timings are indicative of the ordering only: they come from JavaScript in your browser and have nothing to do with a JVM producer's absolute speed.`,
    },
    findings,
    diagram: compressionDiagram(results, batch.length) ?? undefined,
    formatted: renderTable(results, batch.length),
    formattedLabel: "Measured on your sample",
    formattedApply: false,
  };
};

const renderTable = (results: CodecResult[], batchBytes: number): string => {
  const lines: string[] = [];
  lines.push(`batch measured: ${humanBytes(batchBytes)}`);
  lines.push("");
  lines.push("codec     size          ratio    time");
  lines.push("------------------------------------------");
  for (const r of results) {
    if (r.size === undefined) {
      lines.push(`${r.codec.padEnd(9)} not measured`);
      continue;
    }
    lines.push(
      `${r.codec.padEnd(9)} ${humanBytes(r.size).padEnd(13)} ${(r.ratio! * 100).toFixed(1).padStart(5)}%  ${r.ms === undefined ? "" : `${r.ms.toFixed(1)} ms`}`,
    );
  }
  return lines.join("\n");
};
