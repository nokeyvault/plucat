// The workbench half of the CRC tool.
//
// Split from `kafka-crc.ts` so the arithmetic stays a pure module with no
// dependency on the findings types, which is what let the harness verify it
// against RFC vectors and a bitwise oracle without any of this in the way.
//
// The tool has two modes and picks between them itself, because they answer
// different questions:
//
//   - **A record batch was pasted.** Then the buffer carries its own CRC and the
//     answer is "this matches" or "it does not". When it does not, the useful
//     part is naming which mistake produced the number somebody already has,
//     which is why the wrong-algorithm and wrong-coverage values are computed
//     and reported rather than left for them to guess.
//   - **Anything else.** Then it is a checksum calculator, and the thing worth
//     saying is which of the two algorithms Kafka would use.

import type { AnalysisResult, Finding } from "./findings";
import {
  crc32,
  crc32c,
  crcFor,
  decodeInput,
  detectRecordBatch,
  toBigEndianBytes,
  toHex32,
  toSignedInt32,
  type InputEncoding,
} from "./kafka-crc";

const hex = (v: number) => `0x${toHex32(v)}`;

const FORMAT_NAME: Record<number, string> = {
  0: "v0, Kafka 0.8 to 0.9",
  1: "v1, Kafka 0.10",
  2: "v2, Kafka 0.11 and later",
};

/** Both readings of one value, since Kafka stores the CRC as an int32 and Java
 *  prints anything above 0x7fffffff as negative. */
const readings = (v: number) =>
  `${hex(v)}, unsigned ${v}, signed ${toSignedInt32(v)}, bytes ${toBigEndianBytes(v)}`;

export function analyzeKafkaCrc(src: string, forced?: InputEncoding): AnalysisResult {
  const decoded = decodeInput(src, forced);

  if (decoded.error) {
    return {
      verdict: {
        ok: false,
        title: `Cannot read the input as ${decoded.encoding}`,
        detail: decoded.error,
      },
      findings: [],
    };
  }

  if (decoded.bytes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to checksum",
        detail:
          "Paste a record batch, or any bytes as hex, base64 or text. A record batch is recognised by its magic byte and gets its stored checksum verified rather than just recalculated.",
      },
      findings: [],
    };
  }

  const bytes = decoded.bytes;
  const findings: Finding[] = [];
  const batch = detectRecordBatch(bytes);

  const encodingNote = decoded.detected
    ? `Read as ${decoded.encoding}, detected. Use the selector if that is wrong: the bytes decide the checksum, so reading 0a1b as four text characters rather than two bytes gives a different and equally valid answer to a different question.`
    : `Read as ${decoded.encoding}, as selected.`;

  // --- the verifier path ---------------------------------------------------

  if (batch) {
    const covered = bytes.subarray(batch.coverageStart);
    const computed = crcFor(batch.algorithm, covered);
    const matches = computed === batch.storedCrc;
    const algorithmLabel = batch.algorithm === "crc32c" ? "CRC32C" : "CRC32";

    findings.push({
      id: "KAFKA_CRC_FORMAT",
      severity: "info",
      lens: "validity",
      title: `Message format ${batch.magic} (${FORMAT_NAME[batch.magic]}), so the checksum is ${algorithmLabel}`,
      resource: `magic byte at offset 16`,
      detail: `Format ${batch.magic} stores its checksum at offset ${batch.crcOffset} and covers bytes ${batch.coverageStart} to ${bytes.length - 1}, which is ${covered.length} of the ${bytes.length} bytes pasted. ${
        batch.magic === 2
          ? "The base offset, batch length and partition leader epoch sit in front of the checksum and are not covered by it."
          : "The offset, message size and the checksum field itself are in front of it and not covered."
      }`,
      fix: encodingNote,
    });

    if (matches) {
      findings.push({
        id: "KAFKA_CRC_MATCH",
        severity: "info",
        lens: "validity",
        title: `The stored checksum matches`,
        resource: `offset ${batch.crcOffset}`,
        detail: `Stored and computed are both ${readings(computed)}. The bytes from offset ${batch.coverageStart} onward are intact as far as a checksum can tell.`,
        fix: "Nothing to do. A matching CRC means no accidental corruption; it is not a signature and does not establish where the batch came from.",
      });
    } else {
      // The two mistakes worth naming, because between them they explain almost
      // every mismatch that is not real corruption.
      const otherAlgorithm = batch.algorithm === "crc32c" ? "crc32" : "crc32c";
      const wrongAlgorithm = crcFor(otherAlgorithm, covered);

      // The wrong-coverage candidates have to be computed over a copy with the
      // CRC field zeroed, and that is not a detail. Any range that starts before
      // the CRC field contains it, so "the checksum covers the whole buffer" is
      // self-referential and no implementation can produce it: the value would
      // have to be an input to computing itself. A real library with this bug
      // zeroes the field first, which is what CRC formats that cover their own
      // checksum universally do, so that is the value worth comparing against.
      // Checking the un-zeroed range instead means checking for something that
      // cannot happen, which is a rule that can never fire.
      const zeroed = bytes.slice();
      zeroed.fill(0, batch.crcOffset, batch.crcOffset + 4);
      const wholeBuffer = crcFor(batch.algorithm, zeroed);
      const fromMagic = crcFor(batch.algorithm, zeroed.subarray(16));

      findings.push({
        id: "KAFKA_CRC_MISMATCH",
        severity: "critical",
        lens: "validity",
        title: "The stored checksum does not match the bytes",
        resource: `offset ${batch.crcOffset}`,
        detail: `Stored ${hex(batch.storedCrc)}, computed ${hex(computed)} as ${algorithmLabel} over bytes ${batch.coverageStart} onward. Either the bytes changed, or the paste is truncated, or the stored value was produced by a different calculation.`,
        fix: "Check the candidates below before concluding the data is corrupt. A truncated copy and paste is the most common cause of all, because the batch length field says how long the batch should be.",
      });

      if (wrongAlgorithm === batch.storedCrc) {
        findings.push({
          id: "KAFKA_CRC_WRONG_ALGORITHM",
          severity: "high",
          lens: "validity",
          title: `The stored value is ${otherAlgorithm === "crc32c" ? "CRC32C" : "CRC32"}, which is the wrong algorithm for format ${batch.magic}`,
          resource: `offset ${batch.crcOffset}`,
          detail: `Computing ${otherAlgorithm === "crc32c" ? "CRC32C" : "CRC32"} over the same range gives exactly the stored value. Kafka changed algorithm with the message format: v0 and v1 use CRC32, the zlib polynomial, and v2 uses CRC32C, the Castagnoli one. A library that hardcodes one of them writes a checksum the broker rejects.`,
          fix: `Use ${algorithmLabel} for format ${batch.magic}. This is a bug in whatever produced the batch, not corruption.`,
        });
      }

      if (wholeBuffer === batch.storedCrc || fromMagic === batch.storedCrc) {
        const start = wholeBuffer === batch.storedCrc ? 0 : 16;
        findings.push({
          id: "KAFKA_CRC_WRONG_COVERAGE",
          severity: "high",
          lens: "validity",
          title: `The stored value covers from byte ${start} rather than byte ${batch.coverageStart}`,
          resource: `offset ${batch.crcOffset}`,
          detail: `The same algorithm over bytes ${start} onward, with the checksum field zeroed, gives exactly the stored value, so the algorithm is right and the range is not. ${
            start === 0
              ? "Checksumming the whole buffer includes the header fields in front of the checksum. It only produces a stable number at all because the checksum field was zeroed first, which is the usual shape of this bug."
              : "Byte 16 is where the v0 and v1 checksum starts covering, so this looks like v1 coverage applied to a v2 batch."
          }`,
          fix: `Cover bytes ${batch.coverageStart} onward, which is the attributes field to the end of the batch.`,
        });
      }

      if (batch.declaredLength !== undefined) {
        // batchLength counts everything after itself, so offset 12 to the end.
        const expected = bytes.length - 12;
        if (batch.declaredLength !== expected) {
          findings.push({
            id: "KAFKA_CRC_TRUNCATED",
            severity: "critical",
            lens: "validity",
            title: `The batch length field says ${batch.declaredLength} bytes and ${expected} are present`,
            resource: "offset 8",
            detail: `batchLength counts every byte after itself, so a complete batch holds ${batch.declaredLength + 12} bytes in total and this paste holds ${bytes.length}. ${
              expected < batch.declaredLength
                ? "The paste is short, which explains the checksum mismatch on its own: there is nothing wrong with the data that is here, there is just less of it than the batch claims."
                : "There are more bytes than the batch declares, so this is probably several batches concatenated. A checksum over all of them cannot match."
            }`,
            fix:
              expected < batch.declaredLength
                ? `Copy ${batch.declaredLength + 12} bytes. A truncated paste is much more common than a corrupt batch.`
                : `Checksum one batch at a time: the first is the leading ${batch.declaredLength + 12} bytes.`,
          });
        }
      }
    }

    // Both values, always, because the whole point is being able to tell which
    // one a disagreeing tool produced.
    findings.push({
      id: "KAFKA_CRC_BOTH",
      severity: "info",
      lens: "validity",
      title: "Both algorithms over the covered range, for comparison",
      resource: `bytes ${batch.coverageStart} to ${bytes.length - 1}`,
      detail: `CRC32C is ${readings(crc32c(covered))}. CRC32 is ${readings(crc32(covered))}.`,
      fix: "If another tool disagrees with this page, compare against both before assuming corruption. Matching the other one identifies the bug immediately.",
    });

    return {
      verdict: matches
        ? {
            ok: true,
            title: `Checksum matches, message format ${batch.magic}`,
            detail: `${algorithmLabel} over bytes ${batch.coverageStart} onward is ${hex(computed)}, which is what the batch stores at offset ${batch.crcOffset}.`,
          }
        : {
            ok: false,
            title: `Checksum does not match, message format ${batch.magic}`,
            detail: `The batch stores ${hex(batch.storedCrc)} and ${algorithmLabel} over bytes ${batch.coverageStart} onward is ${hex(computed)}. The findings name the causes worth checking before concluding the data is corrupt.`,
          },
      findings,
    };
  }

  // --- the calculator path -------------------------------------------------

  const c = crc32c(bytes);
  const legacy = crc32(bytes);

  findings.push({
    id: "KAFKA_CRC_CRC32C",
    severity: "info",
    lens: "validity",
    title: `CRC32C is ${hex(c)}`,
    resource: `${bytes.length} byte${bytes.length === 1 ? "" : "s"}`,
    detail: `${readings(c)}. This is the Castagnoli polynomial, which is what Kafka uses for message format v2, so every record batch written by 0.11 or later.`,
    fix: encodingNote,
  });

  findings.push({
    id: "KAFKA_CRC_CRC32",
    severity: "info",
    lens: "validity",
    title: `CRC32 is ${hex(legacy)}`,
    resource: `${bytes.length} byte${bytes.length === 1 ? "" : "s"}`,
    detail: `${readings(legacy)}. This is the zlib and Ethernet polynomial, which Kafka used for message formats v0 and v1, and which is also what \`gzip\`, \`png\` and most \`crc32\` command line tools compute. It is shown because a checksum that disagrees with a broker is far more often the other algorithm than corrupt data.`,
    fix: "Compare against both before concluding anything is wrong with the bytes.",
  });

  findings.push({
    id: "KAFKA_CRC_NOT_A_BATCH",
    severity: "info",
    lens: "validity",
    title: "This does not look like a record batch, so nothing was verified",
    resource: `byte 16 is ${bytes.length > 16 ? `0x${bytes[16].toString(16).padStart(2, "0")}` : "absent"}`,
    detail:
      bytes.length < 22
        ? `A record batch header is at least 22 bytes and this is ${bytes.length}, so the two checksums above are simply the checksums of what was pasted.`
        : `The magic byte at offset 16 is not 0, 1 or 2, so this was treated as plain bytes. Paste a whole batch, starting at the base offset, to have its stored checksum checked instead of recalculated.`,
    fix: "That is not a problem if you wanted a checksum of these exact bytes. It is only worth knowing that no stored value was compared against.",
  });

  return {
    verdict: {
      ok: true,
      title: `CRC32C ${hex(c)} over ${bytes.length} byte${bytes.length === 1 ? "" : "s"}`,
      detail: `Read as ${decoded.encoding}${decoded.detected ? ", detected" : ""}. CRC32 is ${hex(legacy)} for comparison, since which algorithm applies depends on the message format.`,
    },
    findings,
  };
}
