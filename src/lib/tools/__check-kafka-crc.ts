// Harness for CRC32C and CRC32.
//
// Two independent sources of truth, because a table-driven CRC checked against
// itself is the classic way to ship one that is self-consistent and matches
// nothing else in the world:
//
//   1. The published vectors. RFC 3720 appendix B.4 gives four 32-byte CRC32C
//      values, and the "123456789" check value is the standard one every CRC
//      catalogue lists. These were typed from the specification, not read out of
//      the implementation.
//   2. A bitwise oracle written from the polynomial directly, with no table.
//      It shares no code with the library, so agreement over thousands of random
//      buffers means the table is right, and it covers the lengths the published
//      vectors never reach.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-crc.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kcrc.mjs" \
//     && node "$TEMP/kcrc.mjs"

import {
  crc32c,
  crc32,
  decodeInput,
  detectRecordBatch,
  toHex32,
  toBigEndianBytes,
  toSignedInt32,
} from "./kafka-crc";
import { analyzeKafkaCrc } from "./kafka-crc-analyze";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};
const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

const bytesOf = (s: string) => new TextEncoder().encode(s);
const hex = (n: number) => `0x${toHex32(n)}`;

// --- the independent oracle -------------------------------------------------
//
// Bit at a time, straight from the reflected polynomial. No lookup table, so it
// cannot inherit a mistake from the one under test.

function bitwise(bytes: Uint8Array, poly: number): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (c ^ bytes[i]) >>> 0;
    for (let b = 0; b < 8; b += 1) {
      c = c & 1 ? ((c >>> 1) ^ poly) >>> 0 : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}
const oracleC = (bytes: Uint8Array) => bitwise(bytes, 0x82f63b78);
const oracle32 = (bytes: Uint8Array) => bitwise(bytes, 0xedb88320);

// --- published CRC32C vectors ----------------------------------------------

// The standard check value, listed for CRC-32/ISCSI in every CRC catalogue.
eq("CRC32C of \"123456789\" is the catalogue check value", hex(crc32c(bytesOf("123456789"))), "0xe3069283");
eq("CRC32C of the empty input is zero", hex(crc32c(new Uint8Array(0))), "0x00000000");
eq("CRC32C of \"a\"", hex(crc32c(bytesOf("a"))), "0xc1d04330");
eq("CRC32C of \"abc\"", hex(crc32c(bytesOf("abc"))), "0x364b3fb7");

// RFC 3720 appendix B.4, the four 32-byte cases.
const zeros32 = new Uint8Array(32);
const ones32 = new Uint8Array(32).fill(0xff);
const incrementing32 = Uint8Array.from({ length: 32 }, (_, i) => i);
const decrementing32 = Uint8Array.from({ length: 32 }, (_, i) => 31 - i);

eq("RFC 3720: 32 bytes of zero", hex(crc32c(zeros32)), "0x8a9136aa");
eq("RFC 3720: 32 bytes of 0xff", hex(crc32c(ones32)), "0x62a8ab43");
eq("RFC 3720: 32 bytes 0x00 to 0x1f", hex(crc32c(incrementing32)), "0x46dd794e");
eq("RFC 3720: 32 bytes 0x1f to 0x00", hex(crc32c(decrementing32)), "0x113fdb5c");

// --- published CRC32 vectors -----------------------------------------------

eq("CRC32 of \"123456789\" is the catalogue check value", hex(crc32(bytesOf("123456789"))), "0xcbf43926");
eq("CRC32 of the empty input is zero", hex(crc32(new Uint8Array(0))), "0x00000000");
eq("CRC32 of \"a\"", hex(crc32(bytesOf("a"))), "0xe8b7be43");
eq("CRC32 of \"abc\"", hex(crc32(bytesOf("abc"))), "0x352441c2");
eq(
  "CRC32 of the quick brown fox",
  hex(crc32(bytesOf("The quick brown fox jumps over the lazy dog"))),
  "0x414fa339",
);

// The two must not agree. If a refactor pointed both at one table this is the
// check that notices, and it is the whole reason the page exists: a checksum
// that disagrees with the broker is usually the other algorithm.
check(
  "CRC32C and CRC32 give different answers for the same bytes",
  crc32c(bytesOf("123456789")) !== crc32(bytesOf("123456789")),
);

// --- the oracle, over every short length and then at random ----------------
//
// The published vectors are all 0, 1, 3, 9 or 32 bytes long. The table is
// consumed one byte at a time so length is exactly what a table bug would be
// sensitive to, and nothing above covers 2, 4 to 8, or anything past 32.

let oracleChecks = 0;
for (let len = 0; len <= 64; len += 1) {
  // A deterministic pattern rather than a random one, so a failure is
  // reproducible without a seed.
  const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + len * 11) & 0xff);
  if (crc32c(bytes) !== oracleC(bytes)) {
    check(`CRC32C matches the oracle at length ${len}`, false, { len, table: hex(crc32c(bytes)), oracle: hex(oracleC(bytes)) });
  } else oracleChecks += 1;
  if (crc32(bytes) !== oracle32(bytes)) {
    check(`CRC32 matches the oracle at length ${len}`, false, { len });
  } else oracleChecks += 1;
}
check(`both CRCs match the bitwise oracle at every length 0 to 64 (${oracleChecks} comparisons)`, oracleChecks === 130, oracleChecks);

// A larger sweep, still deterministic. A linear congruential generator so this
// does not depend on Math.random and stays reproducible.
let seed = 0x12345678;
const nextByte = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed >>> 16) & 0xff;
};
let fuzzed = 0;
let mismatches = 0;
for (let n = 0; n < 2000; n += 1) {
  const len = nextByte() + (nextByte() << 2); // 0 to ~1275 bytes
  const bytes = Uint8Array.from({ length: len }, () => nextByte());
  if (crc32c(bytes) !== oracleC(bytes)) mismatches += 1;
  if (crc32(bytes) !== oracle32(bytes)) mismatches += 1;
  fuzzed += 2;
}
eq(`no mismatch against the oracle over ${fuzzed} fuzzed buffers`, mismatches, 0);

// --- the high bit, which is where a signed shift goes wrong ----------------
//
// Every intermediate here is a signed 32-bit integer in JavaScript, so a missing
// `>>> 0` produces a negative result that is correct in bits and wrong in print.

let sawHighBit = false;
for (let n = 0; n < 2000 && !sawHighBit; n += 1) {
  const bytes = Uint8Array.from({ length: 16 }, () => nextByte());
  if (crc32c(bytes) > 0x7fffffff) sawHighBit = true;
}
check("a CRC above 0x7fffffff was produced, so the unsigned path is exercised", sawHighBit);
check(
  "every CRC is a non-negative 32-bit value",
  Array.from({ length: 200 }, (_, i) => crc32c(Uint8Array.from({ length: i }, (_, j) => j & 0xff))).every(
    (v) => v >= 0 && v <= 0xffffffff && Number.isInteger(v),
  ),
);
// Kafka's CRC field is an int32, so a value above 0x7fffffff prints negative in
// Java. Both readings are shown for exactly this reason.
eq("0xffffffff reads as -1 signed", toSignedInt32(0xffffffff), -1);
eq("0x80000000 reads as the most negative int32", toSignedInt32(0x80000000), -2147483648);
eq("0x7fffffff is unchanged", toSignedInt32(0x7fffffff), 2147483647);

// --- formatting -------------------------------------------------------------

eq("a small CRC is padded to eight digits", toHex32(0x1234), "00001234");
eq("zero pads to eight zeroes", toHex32(0), "00000000");
eq("the top of the range is not truncated", toHex32(0xffffffff), "ffffffff");
// Big-endian, because every integer in the Kafka protocol is network order. A
// little-endian reading is the other classic reason a checksum "does not match".
eq("bytes are big-endian", toBigEndianBytes(0x0a0b0c0d), "0a 0b 0c 0d");
eq("and a high bit does not flip the order", toBigEndianBytes(0xe3069283), "e3 06 92 83");

// --- input decoding ---------------------------------------------------------

eq("plain hex is read as hex", decodeInput("0a1b2c3d").encoding, "hex");
eq("and gives the right bytes", Array.from(decodeInput("0a1b2c3d").bytes), [10, 27, 44, 61]);
eq("spaced hex works", Array.from(decodeInput("0a 1b 2c 3d").bytes), [10, 27, 44, 61]);
eq("colon separated hex works", Array.from(decodeInput("0a:1b:2c:3d").bytes), [10, 27, 44, 61]);
eq("a 0x prefix is stripped", Array.from(decodeInput("0x0a 0x1b").bytes), [10, 27]);
eq("uppercase hex works", Array.from(decodeInput("0A1B").bytes), [10, 27]);
eq("newlines in hex are ignored", Array.from(decodeInput("0a1b\n2c3d").bytes), [10, 27, 44, 61]);

// An odd digit count is the single most common hex paste mistake, and it must be
// named rather than silently dropping or padding a nibble.
const odd = decodeInput("0a1b2");
check("odd length hex is refused", odd.error !== undefined, odd);
check("and the message names the count", (odd.error ?? "").includes("5"), odd.error);
eq("with no bytes returned", odd.bytes.length, 0);

// Hex is preferred over base64 for a string that is valid as both, because
// somebody pasting 0a1b2c3d never means base64.
const ambiguous = decodeInput("deadbeef");
eq("a string valid as both is read as hex", ambiguous.encoding, "hex");
eq("giving four bytes rather than three", ambiguous.bytes.length, 4);

// Base64 that cannot be hex.
const b64 = decodeInput("SGVsbG8=");
eq("base64 is detected", b64.encoding, "base64");
eq("and decodes correctly", new TextDecoder().decode(b64.bytes), "Hello");

// Anything else is bytes of text.
const text = decodeInput("hello world!");
eq("text falls back to utf8", text.encoding, "utf8");
eq("and encodes as UTF-8", Array.from(text.bytes.slice(0, 5)), [104, 101, 108, 108, 111]);
// Multi-byte UTF-8 must not be mangled, since the byte count is what is hashed.
const emoji = decodeInput("héllo");
eq("a two-byte character produces two bytes", emoji.bytes.length, 6);

// Forcing an encoding overrides detection, which is the point of the selector.
eq("forcing utf8 on a hex-looking string", decodeInput("0a1b", "utf8").encoding, "utf8");
eq("and it hashes the characters, not the bytes they name", decodeInput("0a1b", "utf8").bytes.length, 4);
check("forcing hex on text reports an error", decodeInput("hello world", "hex").error !== undefined);
check("forcing base64 on non-base64 reports an error", decodeInput("!!!!", "base64").error !== undefined);
check("detection is flagged when it happened", decodeInput("0a1b").detected);
check("and not when the encoding was stated", !decodeInput("0a1b", "hex").detected);

// Empty input is not an error, it is empty.
eq("empty input yields no bytes", decodeInput("").bytes.length, 0);
check("and no error", decodeInput("").error === undefined);
eq("whitespace only yields no bytes", decodeInput("   \n ").bytes.length, 0);

// --- record batch detection and verification --------------------------------
//
// A v2 batch header is 61 bytes: baseOffset(8) batchLength(4)
// partitionLeaderEpoch(4) magic(1) crc(4) attributes(2) lastOffsetDelta(4)
// baseTimestamp(8) maxTimestamp(8) producerId(8) producerEpoch(2)
// baseSequence(4) recordsCount(4). Built here rather than pasted from a capture
// so the expected checksum is derived from the construction, and the assertions
// are about the tool finding what was deliberately put there.

const writeUint32BE = (b: Uint8Array, at: number, v: number) => {
  b[at] = (v >>> 24) & 0xff;
  b[at + 1] = (v >>> 16) & 0xff;
  b[at + 2] = (v >>> 8) & 0xff;
  b[at + 3] = v & 0xff;
};

/** A syntactically valid v2 batch with a correct CRC32C. */
function buildV2Batch(payloadLength = 20): Uint8Array {
  const total = 61 + payloadLength;
  const b = new Uint8Array(total);
  for (let i = 61; i < total; i += 1) b[i] = (i * 7) & 0xff; // some record bytes
  b[16] = 2; // magic
  writeUint32BE(b, 8, total - 12); // batchLength counts everything after itself
  writeUint32BE(b, 17, crc32c(b.subarray(21)));
  return b;
}

const validBatch = buildV2Batch();
const shape = detectRecordBatch(validBatch);
check("a v2 batch is recognised", shape !== null, shape);
eq("its magic is 2", shape?.magic, 2);
eq("the CRC field is at offset 17", shape?.crcOffset, 17);
eq("coverage starts at the attributes field, offset 21", shape?.coverageStart, 21);
eq("and the algorithm is CRC32C", shape?.algorithm, "crc32c");
eq(
  "the stored CRC is read big-endian and matches a fresh computation",
  shape?.storedCrc,
  crc32c(validBatch.subarray(21)),
);
eq("the declared length counts everything after the length field", shape?.declaredLength, validBatch.length - 12);

// Coverage is the trap: the whole buffer gives a different answer, and that
// difference is the entire reason the tool reports the range.
check(
  "checksumming the whole buffer gives a different value than the covered range",
  crc32c(validBatch) !== crc32c(validBatch.subarray(21)),
);
check(
  "and so does starting at the v1 offset of 16",
  crc32c(validBatch.subarray(16)) !== crc32c(validBatch.subarray(21)),
);

// v0 and v1 put the CRC at 12 and cover from 16, with the other algorithm.
for (const magic of [0, 1] as const) {
  const legacy = new Uint8Array(40);
  legacy[16] = magic;
  writeUint32BE(legacy, 12, crc32(legacy.subarray(16)));
  const s = detectRecordBatch(legacy);
  check(`a v${magic} message is recognised`, s !== null);
  eq(`v${magic} puts its CRC at offset 12`, s?.crcOffset, 12);
  eq(`v${magic} covers from offset 16`, s?.coverageStart, 16);
  eq(`v${magic} uses CRC32, not CRC32C`, s?.algorithm, "crc32");
  eq(`v${magic} stored CRC round-trips`, s?.storedCrc, crc32(legacy.subarray(16)));
}

// Detection must be strict: guessing that arbitrary bytes are a batch would put
// a confident "checksum mismatch" on somebody who pasted a message value.
check("an unknown magic byte is not treated as a batch", detectRecordBatch(Uint8Array.from({ length: 80 }, (_, i) => (i === 16 ? 7 : i))) === null);
check("a buffer too short for any header is not a batch", detectRecordBatch(new Uint8Array(21)) === null);
// Byte 16 being 2 is not enough on its own: a v2 header is 61 bytes.
const shortV2 = new Uint8Array(40);
shortV2[16] = 2;
check("a short buffer with magic 2 is refused, since a v2 header is 61 bytes", detectRecordBatch(shortV2) === null);
eq("but 61 bytes is accepted", detectRecordBatch((() => { const b = new Uint8Array(61); b[16] = 2; return b; })())?.magic, 2);

// --- the analyzer over those batches ---------------------------------------

const hexOf = (b: Uint8Array) => Array.from(b).map((v) => v.toString(16).padStart(2, "0")).join("");
const idsOf = (r: { findings: Array<{ id: string }> }) => r.findings.map((f) => f.id);
const has = (r: { findings: Array<{ id: string }> }, id: string) => r.findings.some((f) => f.id === id);

const good = analyzeKafkaCrc(hexOf(validBatch));
check("a valid batch verifies", good.verdict.ok, good.verdict);
check("and says the checksum matches", has(good, "KAFKA_CRC_MATCH"), idsOf(good));
check("and names the message format", has(good, "KAFKA_CRC_FORMAT"), idsOf(good));
check("with no mismatch finding", !has(good, "KAFKA_CRC_MISMATCH"));

// Flip one byte inside the covered range: real corruption, no candidate cause.
const corrupt = validBatch.slice();
corrupt[70] ^= 0xff;
writeUint32BE(corrupt, 8, corrupt.length - 12);
const bad = analyzeKafkaCrc(hexOf(corrupt));
check("a flipped byte fails verification", !bad.verdict.ok, bad.verdict);
check("and is reported as a mismatch", has(bad, "KAFKA_CRC_MISMATCH"), idsOf(bad));
check("with no wrong-algorithm claim, since that is not the cause", !has(bad, "KAFKA_CRC_WRONG_ALGORITHM"));
check("and no wrong-coverage claim either", !has(bad, "KAFKA_CRC_WRONG_COVERAGE"));

// A batch whose CRC was computed with the v1 algorithm over the right range.
// This is a real library bug and the tool must name it rather than saying
// "corrupt", which is the whole value of the finding.
const wrongAlgo = buildV2Batch();
writeUint32BE(wrongAlgo, 17, crc32(wrongAlgo.subarray(21)));
const algoResult = analyzeKafkaCrc(hexOf(wrongAlgo));
check("a CRC32 checksum on a v2 batch fails", !algoResult.verdict.ok);
check("and the wrong algorithm is identified", has(algoResult, "KAFKA_CRC_WRONG_ALGORITHM"), idsOf(algoResult));
check("rather than being left as unexplained corruption", !has(algoResult, "KAFKA_CRC_TRUNCATED"));

// A batch whose CRC covers the whole buffer instead of from offset 21.
//
// Built with the checksum field zeroed, because that is the only way this bug
// can exist: every range starting before offset 17 contains the checksum field,
// so covering it un-zeroed would make the value an input to computing itself.
// An earlier version of both the analyzer and this test ignored that and
// checked for a value no implementation can produce.
const wrongCoverage = buildV2Batch();
writeUint32BE(wrongCoverage, 17, 0);
writeUint32BE(wrongCoverage, 17, crc32c(wrongCoverage.slice().fill(0, 17, 21)));
const coverageResult = analyzeKafkaCrc(hexOf(wrongCoverage));
check("a whole-buffer checksum fails", !coverageResult.verdict.ok);
check("and the coverage mistake is identified", has(coverageResult, "KAFKA_CRC_WRONG_COVERAGE"), idsOf(coverageResult));
check(
  "and the detail says the field was zeroed, since otherwise it is impossible",
  (coverageResult.findings.find((f) => f.id === "KAFKA_CRC_WRONG_COVERAGE")?.detail ?? "").includes("zeroed"),
);

// The other realistic coverage bug: v1's rule, cover from the magic byte at 16,
// applied to a v2 batch.
const v1Coverage = buildV2Batch();
writeUint32BE(v1Coverage, 17, 0);
writeUint32BE(v1Coverage, 17, crc32c(v1Coverage.slice().fill(0, 17, 21).subarray(16)));
const v1CoverageResult = analyzeKafkaCrc(hexOf(v1Coverage));
check("v1 coverage on a v2 batch fails", !v1CoverageResult.verdict.ok);
check("and is identified as a coverage mistake", has(v1CoverageResult, "KAFKA_CRC_WRONG_COVERAGE"), idsOf(v1CoverageResult));
check(
  "naming byte 16 as where v0 and v1 start",
  (v1CoverageResult.findings.find((f) => f.id === "KAFKA_CRC_WRONG_COVERAGE")?.detail ?? "").includes("Byte 16"),
);

// A truncated paste. The batch length field makes this detectable, and it is the
// most common cause of all, so it must not be reported as corruption alone.
const truncated = validBatch.slice(0, validBatch.length - 6);
const truncResult = analyzeKafkaCrc(hexOf(truncated));
check("a truncated batch fails verification", !truncResult.verdict.ok);
check("and the length mismatch is reported", has(truncResult, "KAFKA_CRC_TRUNCATED"), idsOf(truncResult));
check(
  "the finding says the paste is short rather than the data being wrong",
  (truncResult.findings.find((f) => f.id === "KAFKA_CRC_TRUNCATED")?.detail ?? "").includes("short"),
);

// Two batches concatenated: more bytes than declared.
const doubled = new Uint8Array(validBatch.length * 2);
doubled.set(validBatch, 0);
doubled.set(validBatch, validBatch.length);
const doubledResult = analyzeKafkaCrc(hexOf(doubled));
check("concatenated batches are detected by the length field", has(doubledResult, "KAFKA_CRC_TRUNCATED"), idsOf(doubledResult));
check(
  "and the advice is to checksum one at a time",
  (doubledResult.findings.find((f) => f.id === "KAFKA_CRC_TRUNCATED")?.fix ?? "").includes("one batch at a time"),
);

// The calculator path, for anything that is not a batch.
const plain = analyzeKafkaCrc("123456789", "utf8");
check("a plain payload still returns a verdict", plain.verdict.ok);
check("both algorithms are reported", has(plain, "KAFKA_CRC_CRC32C") && has(plain, "KAFKA_CRC_CRC32"), idsOf(plain));
check("and it says nothing was verified", has(plain, "KAFKA_CRC_NOT_A_BATCH"), idsOf(plain));
check("the catalogue check value appears in the verdict", plain.verdict.title.includes("e3069283"), plain.verdict.title);

// Empty and unreadable input.
eq("empty input has its own verdict", analyzeKafkaCrc("").verdict.title, "Nothing to checksum");
check("odd hex is refused with a reason", !analyzeKafkaCrc("0a1b2", "hex").verdict.ok);
check("and the reason is the digit count", analyzeKafkaCrc("0a1b2", "hex").verdict.detail.includes("even"));

// Every finding must be complete, same bar as everywhere else.
const CRC_SAMPLES = [good, bad, algoResult, coverageResult, v1CoverageResult, truncResult, doubledResult, plain];
let crcCards = 0;
const crcIncomplete: string[] = [];
for (const r of CRC_SAMPLES) {
  for (const f of r.findings) {
    crcCards += 1;
    if (!f.id || !f.title || !f.detail || !f.fix || !f.resource) crcIncomplete.push(f.id || "(no id)");
    if (/[–—]/.test(`${f.title}${f.detail}${f.fix}`)) crcIncomplete.push(`${f.id} em dash`);
    if (/\.$/.test(f.title)) crcIncomplete.push(`${f.id} title ends in a stop`);
  }
}
check(`every one of ${crcCards} CRC findings is complete`, crcIncomplete.length === 0, crcIncomplete.slice(0, 8));

// --- nothing throws ---------------------------------------------------------

const HOSTILE = ["", " ", "z", "0x", "==", "=", "!!!", "\u0000", "0".repeat(10001), "ÿ".repeat(500), "0a1b2c3", ":::", "0x0x0x"];
for (const [i, src] of HOSTILE.entries()) {
  for (const forced of [undefined, "hex", "base64", "utf8"] as const) {
    try {
      const result = decodeInput(src, forced);
      check(
        `hostile ${i} as ${forced ?? "auto"}: returns a result`,
        result.bytes instanceof Uint8Array && typeof result.encoding === "string",
      );
      // And whatever came back must be hashable.
      crc32c(result.bytes);
      crc32(result.bytes);
    } catch (err) {
      check(`hostile ${i} as ${forced ?? "auto"}: returns a result`, false, err instanceof Error ? err.message : String(err));
    }
  }
}

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka crc checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
