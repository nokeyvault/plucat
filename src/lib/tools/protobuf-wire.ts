// The protobuf wire format, and the fact that makes the decoder page worth
// having: these bytes are *partially* self-describing.
//
// ## Why this can decode with no schema, and Avro cannot
//
// `avro-binary.ts` opens by saying Avro binary carries no type information, so
// the wrong schema decodes rather than failing. Protobuf is the other case.
// Every field is prefixed with a tag holding its field number and one of five
// wire types, so a payload can be walked with no `.proto` at all: field 1 is a
// varint holding 27, field 2 is 3 bytes of something. That is most of what
// somebody who pulled bytes off a topic and cannot find the schema actually
// wants.
//
// What the tag does *not* say is the declared type. Wire type 0 is shared by
// int32, int64, uint32, uint64, sint32, sint64, bool and every enum, and the
// bytes are identical for all of them. Wire type 2 is worse: it is shared by
// string, bytes, every embedded message and every packed repeated field, and
// those readings are genuinely indistinguishable from the bytes alone. A
// three-byte payload `08 96 01` is both the message `{1: 150}` and the
// perfectly ordinary byte string `08 96 01`.
//
// So this module does not guess. `readLength` returns **every** reading the
// bytes admit, ordered by a documented heuristic, and the page shows that a
// field was ambiguous rather than picking one and sounding certain. Picking one
// is what every "protobuf decoder" that produces confident nonsense does, and
// it is the failure this page exists to not repeat.
//
// ## Exactness
//
// 64-bit values are `bigint` throughout. A protobuf uint64 runs to
// 18446744073709551615 and an sfixed64 to the full signed range, and both are
// past `Number.MAX_SAFE_INTEGER`, so reading them as `number` silently rounds.
// The same decision `avro-binary.ts` took for Avro longs, for the same reason.
//
// ## References
//
// Field numbers, wire types, varint and zigzag encodings are from the protobuf
// Encoding documentation. The expectations in `__check-protobuf-wire.ts` were
// written from its worked examples before this file existed.

// ---------------------------------------------------------------------------
// Constants, all from the protobuf specification
// ---------------------------------------------------------------------------

/** Wire type 0. int32, int64, uint32, uint64, sint32, sint64, bool, enum. */
export const WIRE_VARINT = 0;
/** Wire type 1. fixed64, sfixed64, double. */
export const WIRE_I64 = 1;
/** Wire type 2. string, bytes, embedded messages, packed repeated fields. */
export const WIRE_LEN = 2;
/** Wire type 3. Start of a proto2 group. Deprecated, and still in the wild. */
export const WIRE_SGROUP = 3;
/** Wire type 4. End of a proto2 group. */
export const WIRE_EGROUP = 4;
/** Wire type 5. fixed32, sfixed32, float. */
export const WIRE_I32 = 5;

export type WireType = 0 | 1 | 2 | 3 | 4 | 5;

export const WIRE_TYPE_NAME: Record<number, string> = {
  0: "varint",
  1: "64-bit",
  2: "length-delimited",
  3: "start group",
  4: "end group",
  5: "32-bit",
};

/** The declared types that share each wire type. Shown to explain ambiguity. */
export const WIRE_TYPE_CANDIDATES: Record<number, string> = {
  0: "int32, int64, uint32, uint64, sint32, sint64, bool, enum",
  1: "fixed64, sfixed64, double",
  2: "string, bytes, embedded message, packed repeated",
  3: "group (proto2)",
  4: "group (proto2)",
  5: "fixed32, sfixed32, float",
};

/** Lowest legal field number. Zero is not a field number, it is a parse error. */
export const MIN_FIELD_NUMBER = 1;

/**
 * Highest legal field number, 2^29 - 1. The tag is a varint holding
 * `number << 3 | wireType`, so three bits go to the wire type and 29 remain.
 */
export const MAX_FIELD_NUMBER = 536_870_911;

/**
 * 19000 to 19999 inclusive is reserved for the protobuf implementation itself.
 * `protoc` refuses a field declared in it. Worth stating because protobufjs
 * accepts it silently, which is how a schema that `protoc` will reject gets as
 * far as a code review.
 */
export const RESERVED_RANGE_START = 19_000;
export const RESERVED_RANGE_END = 19_999;

/** A varint is at most ten bytes: nine groups of seven bits plus one. */
const MAX_VARINT_BYTES = 10;

/** Depth guard for nested messages. Adversarial input can nest without limit. */
const MAX_DEPTH = 64;

/** Field-count guard, so a hostile buffer cannot make the page unresponsive. */
const MAX_FIELDS = 20_000;

const U64_MASK = (1n << 64n) - 1n;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class WireError extends Error {
  readonly offset: number;
  constructor(message: string, offset: number) {
    super(message);
    this.name = "WireError";
    this.offset = offset;
  }
}

// ---------------------------------------------------------------------------
// Primitive reads
// ---------------------------------------------------------------------------

export interface VarintRead {
  /** The raw 64 bits, unsigned. Interpretation is the caller's job. */
  value: bigint;
  /** Offset just past the varint. */
  next: number;
  /** Bytes consumed. Ten with a low value means a sign-extended negative. */
  size: number;
  /**
   * True when the encoding used more bytes than the value needs. Legal to read,
   * and never produced by a conformant writer, so it is a signal that the
   * offset is wrong rather than that the data is unusual.
   */
  nonCanonical: boolean;
}

/**
 * Base-128 varint, low group first, high bit as the continuation flag.
 *
 * The tenth byte is the trap. An int32 holding -1 is sign-extended to 64 bits
 * before encoding, so it occupies ten bytes rather than the five somebody
 * counting bits expects, and a buffer truncated inside one of those runs is the
 * usual cause of "the last field is garbage".
 */
export const readVarint = (bytes: Uint8Array, start: number): VarintRead => {
  let value = 0n;
  let shift = 0n;
  let pos = start;

  for (let i = 0; i < MAX_VARINT_BYTES; i++) {
    if (pos >= bytes.length) {
      throw new WireError(
        i === 0
          ? "buffer ended where a varint was expected"
          : `buffer ended inside a varint that began at offset ${start}`,
        pos,
      );
    }
    const byte = bytes[pos]!;
    pos++;
    value |= BigInt(byte & 0x7f) << shift;
    shift += 7n;

    if ((byte & 0x80) === 0) {
      const size = pos - start;
      // A trailing 0x00 group contributes nothing, so anything but a one-byte
      // zero that ends on 0x00 was padded.
      const nonCanonical = size > 1 && byte === 0x00;
      return { value: value & U64_MASK, next: pos, size, nonCanonical };
    }
  }

  throw new WireError(
    `varint at offset ${start} did not terminate within ${MAX_VARINT_BYTES} bytes, so these bytes are not a varint`,
    start,
  );
};

/** Little-endian fixed width. Protobuf is little-endian throughout. */
const readFixed = (bytes: Uint8Array, start: number, width: number): bigint => {
  if (start + width > bytes.length) {
    throw new WireError(
      `buffer ended inside a ${width * 8}-bit field at offset ${start}, ${bytes.length - start} of ${width} bytes present`,
      start,
    );
  }
  let value = 0n;
  for (let i = width - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[start + i]!);
  return value;
};

/** Zigzag decode, which is what sint32 and sint64 wrap their value in. */
export const zigzagDecode = (value: bigint): bigint =>
  (value >> 1n) ^ -(value & 1n);

/**
 * Zigzag encode.
 *
 * Refuses a value outside the signed 64-bit range rather than masking it, which
 * is the same call `avro-binary.ts` made for Avro longs and for the same reason:
 * the mask is dead for everything in range, and for anything out of range
 * masking is not a correct answer either, it just makes a wrong number look
 * like a right one.
 *
 * A note for anyone mutation-testing this file: the `>> 63n` may be changed to
 * any shift of 63 or more without changing a single in-range result, because
 * these are arbitrary-precision BigInts and the sign fill saturates. That is an
 * equivalent mutant, not a coverage gap. The assertion that has teeth is the
 * range refusal below.
 */
export const zigzagEncode = (value: bigint): bigint => {
  if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
    throw new WireError(
      `${value} is outside the signed 64-bit range, so no sint32 or sint64 field can carry it`,
      0,
    );
  }
  return ((value << 1n) ^ (value >> 63n)) & U64_MASK;
};

/** Reinterpret 64 raw bits as a signed value, which is what int64 does. */
export const asSigned64 = (value: bigint): bigint =>
  value >= 1n << 63n ? value - (1n << 64n) : value;

/** Reinterpret 32 raw bits as signed, for sfixed32. */
export const asSigned32 = (value: bigint): bigint =>
  value >= 1n << 31n ? value - (1n << 32n) : value;

/** IEEE 754 double from 64 raw bits. */
export const asDouble = (bits: bigint): number => {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigUint64(0, bits & U64_MASK, true);
  return new DataView(buf).getFloat64(0, true);
};

/** IEEE 754 float from 32 raw bits. */
export const asFloat = (bits: bigint): number => {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, Number(bits & 0xffffffffn), true);
  return new DataView(buf).getFloat32(0, true);
};

// ---------------------------------------------------------------------------
// The schemaless model
// ---------------------------------------------------------------------------

/**
 * One reading a length-delimited field admits. Never one of these: always the
 * full set, because the bytes do not choose between them.
 */
export type LenReading =
  | { kind: "message"; fields: WireField[]; truncated: boolean }
  | { kind: "string"; text: string }
  | { kind: "bytes" }
  | { kind: "packed"; of: "varint" | "fixed32" | "fixed64"; values: bigint[] };

export interface WireField {
  /** Field number from the tag. */
  number: number;
  wireType: WireType;
  /** Offset of the first byte of the tag. */
  offset: number;
  /** Bytes consumed in total, tag and any length prefix included. */
  length: number;
  /** The value bytes alone, tag and length prefix excluded. */
  value: Uint8Array;
  /** Wire types 0, 1 and 5: the raw bits, unsigned. */
  bits?: bigint;
  /** Wire type 0 only: whether the varint was longer than it needed to be. */
  nonCanonical?: boolean;
  /** Wire type 2 only: every reading these bytes admit, best guess first. */
  readings?: LenReading[];
  /** Wire type 3 only: the fields between the start and end group markers. */
  group?: WireField[];
}

export interface DecodeResult {
  fields: WireField[];
  /**
   * True when the walk stopped before the end of the buffer. Always a real
   * signal: either the payload is truncated, or the offset it was read from is
   * wrong, which for a Kafka payload usually means Confluent's five-byte header
   * or the protobuf message-index array was left in front of it.
   */
  truncated: boolean;
  /** Why it stopped, when it stopped early. */
  error?: WireError;
  /** Bytes not consumed. */
  remaining: number;
}

const utf8Strict = new TextDecoder("utf-8", { fatal: true });

/**
 * Whether a decoded string is plausible rather than merely valid UTF-8. Almost
 * any short byte run decodes as UTF-8 by accident, so validity alone would rank
 * `string` first for most embedded messages. Control characters other than tab,
 * newline and carriage return are the discriminator: real text has none.
 */
const looksLikeText = (text: string): boolean => {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
};

/** Does this buffer parse cleanly as a message, consuming every byte? */
const tryMessage = (
  bytes: Uint8Array,
  depth: number,
): { fields: WireField[]; truncated: boolean } | undefined => {
  if (depth >= MAX_DEPTH) return undefined;
  if (bytes.length === 0) return { fields: [], truncated: false };
  const result = decodeMessage(bytes, depth + 1);
  if (result.truncated || result.fields.length === 0) return undefined;
  return { fields: result.fields, truncated: false };
};

/** Does this buffer read as a packed repeated field of one of the three kinds? */
const tryPacked = (bytes: Uint8Array): LenReading[] => {
  const out: LenReading[] = [];

  if (bytes.length > 0) {
    try {
      const values: bigint[] = [];
      let pos = 0;
      while (pos < bytes.length) {
        const read = readVarint(bytes, pos);
        values.push(read.value);
        pos = read.next;
      }
      if (pos === bytes.length) out.push({ kind: "packed", of: "varint", values });
    } catch {
      // Not a clean run of varints, so not a packed varint field.
    }
  }

  if (bytes.length > 0 && bytes.length % 4 === 0) {
    const values: bigint[] = [];
    for (let pos = 0; pos < bytes.length; pos += 4) values.push(readFixed(bytes, pos, 4));
    out.push({ kind: "packed", of: "fixed32", values });
  }

  if (bytes.length > 0 && bytes.length % 8 === 0) {
    const values: bigint[] = [];
    for (let pos = 0; pos < bytes.length; pos += 8) values.push(readFixed(bytes, pos, 8));
    out.push({ kind: "packed", of: "fixed64", values });
  }

  return out;
};

/**
 * Every reading a length-delimited payload admits, ordered by a heuristic that
 * is stated rather than hidden:
 *
 *   1. **message**, when it parses and consumes exactly. A byte run that happens
 *      to be a well-formed message is unlikely by accident, and the nested
 *      structure is the reading a reader can check against their own knowledge.
 *   2. **string**, when it is valid UTF-8 with no stray control characters.
 *   3. **packed**, which is common but only inside a `repeated` field, so it is
 *      below the two that can appear anywhere.
 *   4. **bytes**, which every payload admits and which is therefore never
 *      evidence of anything.
 *
 * The order is a presentation choice, not a verdict. All of them are returned.
 */
export const readLength = (bytes: Uint8Array, depth: number): LenReading[] => {
  const readings: LenReading[] = [];

  const message = tryMessage(bytes, depth);
  if (message) readings.push({ kind: "message", ...message });

  try {
    const text = utf8Strict.decode(bytes);
    if (looksLikeText(text)) readings.push({ kind: "string", text });
  } catch {
    // Not valid UTF-8, so not a protobuf string: the spec requires UTF-8.
  }

  readings.push(...tryPacked(bytes));
  readings.push({ kind: "bytes" });

  return readings;
};

/**
 * Walk a buffer as a protobuf message with no schema.
 *
 * Stops at the first byte it cannot read and reports how much was left, rather
 * than throwing. A partial answer plus "it stopped here" is far more use than
 * nothing, and stopping early is itself the diagnosis most of the time.
 */
export const decodeMessage = (bytes: Uint8Array, depth = 0): DecodeResult => {
  const fields: WireField[] = [];
  let pos = 0;

  while (pos < bytes.length) {
    const fieldStart = pos;

    if (fields.length >= MAX_FIELDS) {
      return {
        fields,
        truncated: true,
        error: new WireError(
          `stopped after ${MAX_FIELDS} fields, which is past anything a real message carries`,
          pos,
        ),
        remaining: bytes.length - pos,
      };
    }

    try {
      const tag = readVarint(bytes, pos);
      pos = tag.next;

      const wireType = Number(tag.value & 0x7n) as WireType;
      const number = Number(tag.value >> 3n);

      if (number < MIN_FIELD_NUMBER) {
        throw new WireError(
          `field number 0 at offset ${fieldStart}, which no field may use, so these bytes are not a message at this offset`,
          fieldStart,
        );
      }
      if (number > MAX_FIELD_NUMBER) {
        throw new WireError(
          `field number ${number} at offset ${fieldStart} is above the maximum ${MAX_FIELD_NUMBER}`,
          fieldStart,
        );
      }

      if (wireType === WIRE_EGROUP) {
        throw new WireError(
          `end-group marker for field ${number} at offset ${fieldStart} with no matching start`,
          fieldStart,
        );
      }

      if (wireType === WIRE_VARINT) {
        const read = readVarint(bytes, pos);
        pos = read.next;
        fields.push({
          number,
          wireType,
          offset: fieldStart,
          length: pos - fieldStart,
          value: bytes.subarray(read.next - read.size, read.next),
          bits: read.value,
          nonCanonical: read.nonCanonical,
        });
      } else if (wireType === WIRE_I64 || wireType === WIRE_I32) {
        const width = wireType === WIRE_I64 ? 8 : 4;
        const bits = readFixed(bytes, pos, width);
        fields.push({
          number,
          wireType,
          offset: fieldStart,
          length: pos + width - fieldStart,
          value: bytes.subarray(pos, pos + width),
          bits,
        });
        pos += width;
      } else if (wireType === WIRE_LEN) {
        const lenRead = readVarint(bytes, pos);
        const length = Number(lenRead.value);
        pos = lenRead.next;
        if (length < 0 || pos + length > bytes.length) {
          throw new WireError(
            `field ${number} at offset ${fieldStart} declares ${length} bytes but only ${bytes.length - pos} remain, so the payload is truncated or this offset is not a field boundary`,
            fieldStart,
          );
        }
        const value = bytes.subarray(pos, pos + length);
        fields.push({
          number,
          wireType,
          offset: fieldStart,
          length: pos + length - fieldStart,
          value,
          readings: readLength(value, depth),
        });
        pos += length;
      } else {
        // WIRE_SGROUP. Read until the matching end-group for this number.
        const inner = decodeGroup(bytes, pos, number, depth + 1);
        fields.push({
          number,
          wireType,
          offset: fieldStart,
          length: inner.next - fieldStart,
          value: bytes.subarray(pos, inner.contentEnd),
          group: inner.fields,
        });
        pos = inner.next;
      }
    } catch (err) {
      const error =
        err instanceof WireError ? err : new WireError(String(err), fieldStart);
      return { fields, truncated: true, error, remaining: bytes.length - fieldStart };
    }
  }

  return { fields, truncated: false, remaining: 0 };
};

/** Proto2 groups: fields until the end-group tag carrying the same number. */
const decodeGroup = (
  bytes: Uint8Array,
  start: number,
  number: number,
  depth: number,
): { fields: WireField[]; next: number; contentEnd: number } => {
  if (depth >= MAX_DEPTH) {
    throw new WireError(`groups nested more than ${MAX_DEPTH} deep`, start);
  }
  const fields: WireField[] = [];
  let pos = start;

  while (pos < bytes.length) {
    const tagStart = pos;
    const tag = readVarint(bytes, pos);
    const wireType = Number(tag.value & 0x7n) as WireType;
    const fieldNumber = Number(tag.value >> 3n);

    if (wireType === WIRE_EGROUP) {
      if (fieldNumber !== number) {
        throw new WireError(
          `group ${number} closed by an end marker for field ${fieldNumber} at offset ${tagStart}`,
          tagStart,
        );
      }
      return { fields, next: tag.next, contentEnd: tagStart };
    }

    // Re-walk this one field by decoding the slice from here. Cheaper to write
    // than to duplicate the switch, and groups are rare enough that the extra
    // pass costs nothing anybody will measure.
    const sub = decodeMessage(bytes.subarray(tagStart), depth);
    if (sub.fields.length === 0 || sub.error) {
      throw new WireError(
        `group ${number} beginning at offset ${start} has no end marker before the buffer ends`,
        tagStart,
      );
    }
    const first = sub.fields[0]!;
    fields.push({ ...first, offset: tagStart + first.offset });
    pos = tagStart + first.length;
  }

  throw new WireError(
    `group ${number} beginning at offset ${start} has no end marker before the buffer ends`,
    start,
  );
};

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");

/**
 * Standard base64 with padding, which is what the proto3 JSON mapping emits for
 * a `bytes` field.
 *
 * `btoa` with no `Buffer` fallback, the way `confluent-wire.ts` uses `atob`.
 * Node has had both as globals since 16, so the fallback bought nothing and cost
 * a reference to `Buffer` in a module that ships to a browser.
 */
export const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

/**
 * Every way the raw bits of a varint can be read, which is the whole point of
 * showing them: the same three bytes are a different number depending on a
 * declaration that is not in the buffer.
 */
export interface VarintReadings {
  uint64: bigint;
  int64: bigint;
  int32: number;
  sint64: bigint;
  sint32: number;
  bool?: boolean;
}

export const varintReadings = (bits: bigint): VarintReadings => {
  const signed = asSigned64(bits);
  const zigzag = zigzagDecode(bits);
  return {
    uint64: bits,
    int64: signed,
    // int32 on the wire is the low 32 bits of the sign-extended 64-bit value.
    int32: Number(asSigned32(bits & 0xffffffffn)),
    sint64: zigzag,
    sint32: Number(asSigned32(zigzagDecode(bits & 0xffffffffn) & 0xffffffffn)),
    bool: bits === 0n ? false : bits === 1n ? true : undefined,
  };
};

export interface FixedReadings {
  unsigned: bigint;
  signed: bigint;
  float: number;
}

export const fixed64Readings = (bits: bigint): FixedReadings => ({
  unsigned: bits,
  signed: asSigned64(bits),
  float: asDouble(bits),
});

export const fixed32Readings = (bits: bigint): FixedReadings => ({
  unsigned: bits & 0xffffffffn,
  signed: asSigned32(bits & 0xffffffffn),
  float: asFloat(bits),
});

/** Parse a hex or base64 paste into bytes. Shared by the decoder page. */
export const parseWireBytes = (
  input: string,
): { ok: true; bytes: Uint8Array; format: "hex" | "base64" } | { ok: false; error: string } => {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false, error: "Paste some bytes to decode." };

  const hexish = trimmed.replace(/^0x/i, "").replace(/[\s,_-]|0x/gi, "");
  if (/^[0-9a-f]+$/i.test(hexish) && hexish.length % 2 === 0) {
    const bytes = new Uint8Array(hexish.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(hexish.slice(i * 2, i * 2 + 2), 16);
    }
    return { ok: true, bytes, format: "hex" };
  }

  const b64 = trimmed.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64) && b64.length > 0) {
    try {
      const normal = b64.replace(/-/g, "+").replace(/_/g, "/");
      const binary = atob(normal);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return { ok: true, bytes, format: "base64" };
    } catch {
      return { ok: false, error: "That is not valid base64, and it is not hex either." };
    }
  }

  return {
    ok: false,
    error:
      "Paste hex (`08 96 01`) or base64. Odd-length hex is the usual cause: one nibble went missing on the way in.",
  };
};
