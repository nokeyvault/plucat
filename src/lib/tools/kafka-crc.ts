// CRC32C, and the older CRC32, for Kafka record batches.
//
// The reason this is worth a page is not the arithmetic, it is that there are two
// CRCs in Kafka's history and almost every tool that prints one does not say
// which. Kafka used **CRC32** (the zlib polynomial) for message formats v0 and
// v1, and switched to **CRC32C** (Castagnoli) in v2, which arrived with 0.11 in
// 2017. A checksum that disagrees with the broker is usually not a corrupt
// record, it is the other algorithm.
//
// The second thing people get wrong is the coverage. A v2 record batch's CRC
// does **not** cover the whole batch: the base offset, the batch length and the
// partition leader epoch sit in front of it, and the CRC field itself is
// obviously excluded. It covers from the attributes field to the end. Computing
// it over the whole buffer produces a number that is wrong in a way that looks
// like corruption.
//
// Both implementations are table-driven and reflected. The harness checks them
// against the published RFC 3720 vectors and against an independent bitwise
// implementation, because a table built by the same reasoning as the loop that
// uses it would agree with itself while both were wrong.

/** CRC32C, the Castagnoli polynomial, reflected. Kafka message format v2. */
const CRC32C_POLY = 0x82f63b78;
/** CRC32, the zlib and Ethernet polynomial, reflected. Kafka v0 and v1. */
const CRC32_POLY = 0xedb88320;

function buildTable(poly: number): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      // The reflected form shifts right and conditions on the low bit. Writing
      // this the other way round is the classic way to produce a CRC that is
      // self-consistent and matches nothing else.
      c = c & 1 ? poly ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

const CRC32C_TABLE = buildTable(CRC32C_POLY);
const CRC32_TABLE = buildTable(CRC32_POLY);

function crc(bytes: Uint8Array, table: Uint32Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  // The final xor, and `>>> 0` because everything above is signed 32-bit.
  return (c ^ 0xffffffff) >>> 0;
}

export const crc32c = (bytes: Uint8Array): number => crc(bytes, CRC32C_TABLE);
export const crc32 = (bytes: Uint8Array): number => crc(bytes, CRC32_TABLE);

// --- input, which is most of the work -------------------------------------

export type InputEncoding = "hex" | "base64" | "utf8";

export interface DecodedInput {
  bytes: Uint8Array;
  encoding: InputEncoding;
  /** True when the encoding was inferred rather than stated. */
  detected: boolean;
  /** Why the input could not be read, when it could not. */
  error?: string;
}

// `x` is in the class because `0x0a 0x1b` is a normal way to paste hex and the
// prefix has to survive this gate to reach the stripper below. Without it the
// whole string failed the gate, fell through to base64, and decoded to six
// unrelated bytes rather than two: wrong, and wrong silently. A stray `x` that
// is not a prefix is still caught, because `asHex` revalidates after stripping.
const HEX_ONLY = /^[0-9a-fA-FxX\s:,_-]+$/;
const BASE64_ONLY = /^[A-Za-z0-9+/=\s]+$/;

/**
 * Reads a pasted payload as bytes.
 *
 * Hex is tried before base64 because a hex string is also valid base64 far more
 * often than the reverse, and somebody pasting `0a1b2c3d` means hex every time.
 * The separators are stripped rather than rejected: real hex arrives out of
 * `xxd`, a hex editor or a log line, with spaces, colons or `0x` prefixes.
 */
export function decodeInput(src: string, forced?: InputEncoding): DecodedInput {
  const trimmed = src.trim();
  if (trimmed === "") return { bytes: new Uint8Array(0), encoding: forced ?? "hex", detected: !forced };

  const asHex = (): DecodedInput | null => {
    const cleaned = trimmed.replace(/0[xX]/g, "").replace(/[\s:,_-]/g, "");
    if (cleaned === "" || !/^[0-9a-fA-F]+$/.test(cleaned)) return null;
    if (cleaned.length % 2 !== 0) {
      return {
        bytes: new Uint8Array(0),
        encoding: "hex",
        detected: !forced,
        error: `Hex needs an even number of digits and this has ${cleaned.length}. A leading zero is the usual missing character, since a byte below 0x10 is often written with one digit.`,
      };
    }
    const bytes = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    }
    return { bytes, encoding: "hex", detected: !forced };
  };

  const asBase64 = (): DecodedInput | null => {
    const cleaned = trimmed.replace(/\s/g, "");
    if (!BASE64_ONLY.test(cleaned)) return null;
    try {
      // atob is correct here: this is binary, not text, so the UTF-8 problem
      // that base64.ts exists to solve does not apply.
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return { bytes, encoding: "base64", detected: !forced };
    } catch {
      return {
        bytes: new Uint8Array(0),
        encoding: "base64",
        detected: !forced,
        error: "This is not valid base64. Check for a truncated final group or a character outside the alphabet.",
      };
    }
  };

  const asUtf8 = (): DecodedInput => ({
    bytes: new TextEncoder().encode(src),
    encoding: "utf8",
    detected: !forced,
  });

  if (forced === "hex") return asHex() ?? { bytes: new Uint8Array(0), encoding: "hex", detected: false, error: "This is not hex." };
  if (forced === "base64") return asBase64() ?? { bytes: new Uint8Array(0), encoding: "base64", detected: false, error: "This is not base64." };
  if (forced === "utf8") return asUtf8();

  if (HEX_ONLY.test(trimmed)) {
    const hex = asHex();
    if (hex && !hex.error) return hex;
    if (hex?.error) return hex;
  }
  const b64 = asBase64();
  if (b64 && !b64.error) return b64;
  return asUtf8();
}

// --- formatting -----------------------------------------------------------

export const toHex32 = (value: number): string =>
  value.toString(16).padStart(8, "0");

/** The four bytes as Kafka writes them: big-endian, which is network order and
 *  what every Kafka protocol field uses. */
export const toBigEndianBytes = (value: number): string =>
  [24, 16, 8, 0].map((shift) => ((value >>> shift) & 0xff).toString(16).padStart(2, "0")).join(" ");

/** The signed 32-bit reading, because Kafka's CRC field is an int32 and a value
 *  above 0x7fffffff prints as negative in Java, a jshell session or a heap dump. */
export const toSignedInt32 = (value: number): number => value | 0;

// --- recognising a record batch --------------------------------------------
//
// This is what makes the tool a verifier rather than a calculator. A record
// batch carries its own CRC at a fixed offset, so if the paste is one, the
// answer is not "here is a number", it is "this matches" or "this does not, and
// here is which mistake produced the number you have".
//
// The magic byte sits at offset 16 in every format, which is the one convenient
// thing about the layout. Everything else moved:
//
//   v0 and v1:  offset(8) size(4) crc(4) magic(1) attributes(1) ...
//               CRC is at 12, covers from the magic byte at 16 to the end,
//               and the algorithm is CRC32.
//   v2:         baseOffset(8) batchLength(4) partitionLeaderEpoch(4) magic(1)
//               crc(4) attributes(2) ...
//               CRC is at 17, covers from attributes at 21 to the end,
//               and the algorithm is CRC32C.
//
// Both the offset and the algorithm changed at once, which is why a v2 batch
// checked with v1 assumptions produces a number that is wrong twice over.

export type RecordFormat = 0 | 1 | 2;

export interface RecordBatchShape {
  magic: RecordFormat;
  /** Offset of the stored CRC field. */
  crcOffset: number;
  /** First byte the CRC covers. */
  coverageStart: number;
  /** The CRC as stored in the buffer, big-endian. */
  storedCrc: number;
  /** Which algorithm this format uses. */
  algorithm: "crc32c" | "crc32";
  /** v2 only: the batchLength field, which should be the byte count after it. */
  declaredLength?: number;
}

const readUint32BE = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;

/**
 * Reads the batch header if the buffer looks like one, or null.
 *
 * Deliberately strict. Guessing that an arbitrary payload is a record batch
 * would attach a confident "checksum mismatch" to somebody who pasted a message
 * value, which is a false positive on the tool's headline claim. The magic byte
 * must be a format that exists and the buffer must be long enough to hold the
 * header that format implies.
 */
export function detectRecordBatch(bytes: Uint8Array): RecordBatchShape | null {
  if (bytes.length < 22) return null;
  const magic = bytes[16];
  if (magic === 2) {
    // A v2 header is 61 bytes before the first record, so anything shorter is
    // not a batch even if byte 16 happens to be 2.
    if (bytes.length < 61) return null;
    return {
      magic: 2,
      crcOffset: 17,
      coverageStart: 21,
      storedCrc: readUint32BE(bytes, 17),
      algorithm: "crc32c",
      declaredLength: readUint32BE(bytes, 8),
    };
  }
  if (magic === 0 || magic === 1) {
    return {
      magic,
      crcOffset: 12,
      coverageStart: 16,
      storedCrc: readUint32BE(bytes, 12),
      algorithm: "crc32",
    };
  }
  return null;
}

/** The CRC a given format expects over a given range. */
export const crcFor = (algorithm: "crc32c" | "crc32", bytes: Uint8Array): number =>
  algorithm === "crc32c" ? crc32c(bytes) : crc32(bytes);
