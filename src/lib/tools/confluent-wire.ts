// The five bytes in front of a Kafka message, explained.
//
// Confluent's serialisers prefix every value with a magic byte 0x00 and a
// 4-byte big-endian schema id, then the serialised payload. That is the entire
// format. It is not self-describing, it is not mentioned in any error message
// that matters, and almost nobody knows it is there, which is why pointing a
// plain Avro, protobuf or JSON deserializer at these bytes fails in a way that
// reads as data corruption rather than as framing.
//
// What this deliberately does not do is decode the payload. Doing that needs
// the writer schema, and the only place the writer schema lives is the registry
// that issued the id. This page makes no network calls, so the id is reported
// and the curl that resolves it is printed instead. Guessing at a payload with
// no schema would produce a confident wrong answer, which is the one outcome
// worse than no answer here.
//
// The detail that costs people an afternoon is the protobuf message-index
// array. Confluent's protobuf serialiser writes it between the schema id and
// the payload, so the offset the payload begins at is 5 for Avro and JSON
// Schema and 5 plus that array for protobuf. Reading a protobuf payload from
// offset 5 leaves the array in front of it, which is exactly the
// off-by-a-few-bytes garbage decode this tool exists to name.
//
// Nothing in the buffer says which serialiser wrote it. So the protobuf
// reading is always presented as a conditional reading, never as a fact: the
// array is decoded and shown, with the "if this is protobuf" attached to it.

import type { AnalysisResult, Finding, Verdict } from "./findings";

/** Confluent's framing byte. Anything else is not this format. */
export const MAGIC_BYTE = 0x00;

/** Magic byte plus a 4-byte schema id. Nothing after that is fixed length. */
export const HEADER_LENGTH = 5;

/**
 * Schema ids are handed out sequentially from 1 by the registry, so an id past
 * this is not an id anything issued: it is a byte-order or an offset mistake
 * wearing an id's clothes. Set far above any real registry rather than close to
 * it, because a false positive here would call a working payload broken.
 */
const IMPLAUSIBLE_ID = 100_000_000;

/**
 * The range a genuine id lands in. Used only in one direction: to say "read the
 * other way round these four bytes would be a plausible id", which turns a
 * useless huge number into a named cause.
 */
const PLAUSIBLE_MAX_ID = 1_000_000;

const hex = (byte: number): string => byte.toString(16).padStart(2, "0");

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, hex).join(" ");

/** `00 01 02 ...`, capped, so a 2 MB value does not fill the layout table. */
const hexPreview = (bytes: Uint8Array, limit: number): string => {
  if (bytes.length <= limit) return hexOf(bytes);
  return `${hexOf(bytes.subarray(0, limit))} ...`;
};

const hexDump = (bytes: Uint8Array, limit = 128): string => {
  const lines: string[] = [];
  const shown = bytes.subarray(0, limit);

  for (let offset = 0; offset < shown.length; offset += 16) {
    const chunk = shown.subarray(offset, offset + 16);
    const ascii = Array.from(chunk, (b) =>
      b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".",
    ).join("");
    lines.push(
      `  ${offset.toString(16).padStart(8, "0")}  ${hexOf(chunk).padEnd(47)}  ${ascii}`,
    );
  }

  if (bytes.length > limit) {
    lines.push(`  ... ${bytes.length - limit} more bytes`);
  }
  return lines.join("\n");
};

// --- reading the input -------------------------------------------------------

export type InputEncoding = "base64" | "hex" | "decimal";

export interface ParsedBytes {
  ok: true;
  bytes: Uint8Array;
  encoding: InputEncoding;
  /**
   * True when the same characters were valid as hex *and* as base64. Every hex
   * digit is also a base64 character, so a short all-hex string is genuinely
   * both, and the two readings give completely different bytes.
   */
  ambiguous: boolean;
  /** First byte the rejected reading would have produced, for the note. */
  alternativeEncoding?: InputEncoding;
  alternativeFirstByte?: number;
}

export interface ParseFailure {
  ok: false;
  title: string;
  detail: string;
}

export type ParseResult = ParsedBytes | ParseFailure;

const decodeBase64 = (value: string): Uint8Array | null => {
  // base64url is not what Kafka tooling emits, but a payload that has been
  // through a JSON API on the way here can arrive in it, and translating costs
  // two replaces.
  const translated = value.replace(/-/g, "+").replace(/_/g, "/");
  const body = translated.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(body)) return null;
  // A remainder of one is impossible: 6 bits cannot encode any whole byte.
  if (body.length % 4 === 1) return null;

  const padded = body + "=".repeat((4 - (body.length % 4)) % 4);
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
};

/**
 * Even-length hex to bytes, and null for an odd count.
 *
 * The odd case is refused here rather than by the caller because refusing it
 * anywhere else is silent: `new Uint8Array(4.5)` does not throw, ToIndex floors
 * the fraction, and an odd paste quietly loses its last nibble. That turned a
 * truncated copy into a shorter buffer with a plausible-looking header instead
 * of into the answer "one character is missing".
 */
const decodeHex = (digits: string): Uint8Array | null => {
  if (digits.length % 2 === 1) return null;

  const bytes = new Uint8Array(digits.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
};

/**
 * Java's `Arrays.toString(byte[])`, which is what actually lands in an
 * exception message and in a log line. Bytes are signed there, so half of them
 * print negative.
 *
 * The discriminator against a hex dump is the token width: a dump writes every
 * byte as exactly two digits, so a one-digit token, a three-digit token or a
 * minus sign cannot be one, and all three are ordinary in this form. Where the
 * two readings genuinely overlap (every token two digits, none above 15) the
 * hex reading is taken, and for the bytes that matter here the two agree
 * anyway, because 0 through 9 read the same in both bases.
 */
const readDecimalArray = (raw: string): Uint8Array | null => {
  const body = raw.replace(/^\[/, "").replace(/\]$/, "").trim();
  const tokens = body.split(/[,\s]+/).filter((token) => token !== "");
  if (tokens.length < 2) return null;
  if (!tokens.every((token) => /^-?\d{1,3}$/.test(token))) return null;
  if (!tokens.some((token) => token.startsWith("-") || token.length !== 2)) return null;

  const bytes = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    const value = Number(tokens[i]);
    if (value < -128 || value > 255) return null;
    bytes[i] = value < 0 ? value + 256 : value;
  }
  return bytes;
};

/**
 * Bytes out of whatever was pasted: base64, hex, or a decimal byte array.
 *
 * The hard case is that every hex digit is also a base64 character, so
 * `AAAAABBB` is a legal reading of both and the two give different bytes. The
 * tie-break is domain knowledge rather than a coin toss: this format starts
 * with 0x00, so whichever reading produces a 0x00 first byte is the one taken,
 * and the rejected reading is reported so the choice is visible rather than
 * silent.
 */
export const parseBytes = (src: string): ParseResult => {
  const raw = src.trim();

  if (raw === "") {
    return {
      ok: false,
      title: "Nothing to decode",
      detail:
        "Paste a Kafka message value as base64 or hex. kcat gives you one with: kcat -C -t your-topic -c 1 -e -f '%s' | base64",
    };
  }

  const decimal = readDecimalArray(raw);
  if (decimal) {
    return { ok: true, bytes: decimal, encoding: "decimal", ambiguous: false };
  }

  // `0x` is stripped only when a hex digit follows, so it can never eat part of
  // a base64 string that happens to contain those two characters.
  const hexBody = raw
    .replace(/0[xX](?=[0-9a-fA-F])/g, "")
    .replace(/[\s:,;|-]/g, "");
  const noSpace = raw.replace(/\s/g, "");

  // An explicit marker means the visitor wrote hex on purpose, so the base64
  // reading is not considered at all and a bad digit count is reported as what
  // it is rather than retried as something else.
  const hexMarked =
    /0[xX][0-9a-fA-F]/.test(raw) ||
    /[0-9a-fA-F]{2}[\s:,;|-]+[0-9a-fA-F]{2}/.test(raw);

  if (hexBody !== "" && /^[0-9a-fA-F]+$/.test(hexBody)) {
    const asBase64 = hexMarked ? null : decodeBase64(hexBody);
    const asHex = decodeHex(hexBody);

    if (asHex === null) {
      // Odd digits cannot be hex, so this was either base64 all along or a hex
      // paste that lost a character. The same tie-break as below decides: the
      // base64 reading is taken only when it produces the magic byte, because
      // otherwise "one hex digit is missing" is the more useful answer and the
      // base64 reading is just noise that happens to decode.
      if (asBase64 && asBase64.length > 0 && asBase64[0] === MAGIC_BYTE) {
        return {
          ok: true,
          bytes: asBase64,
          encoding: "base64",
          ambiguous: true,
          alternativeEncoding: "hex",
        };
      }
      return {
        ok: false,
        title: `Odd number of hex digits: ${hexBody.length}`,
        detail:
          "Hex writes two digits per byte, so the count is always even. One character was lost, most likely at the end of a copy out of a log line or a truncated console window.",
      };
    }

    if (
      asBase64 &&
      asBase64.length > 0 &&
      asBase64[0] === MAGIC_BYTE &&
      asHex[0] !== MAGIC_BYTE
    ) {
      return {
        ok: true,
        bytes: asBase64,
        encoding: "base64",
        ambiguous: true,
        alternativeEncoding: "hex",
        alternativeFirstByte: asHex[0],
      };
    }

    return {
      ok: true,
      bytes: asHex,
      encoding: "hex",
      ambiguous: asBase64 !== null && asBase64.length > 0,
      alternativeEncoding: asBase64 === null ? undefined : "base64",
      alternativeFirstByte:
        asBase64 && asBase64.length > 0 ? asBase64[0] : undefined,
    };
  }

  const asBase64 = decodeBase64(noSpace);
  if (asBase64 && asBase64.length > 0) {
    return { ok: true, bytes: asBase64, encoding: "base64", ambiguous: false };
  }

  // Nothing read. Name the specific reason rather than shrugging, because each
  // of these is a different mistake with a different fix.
  if (/^[{["]/.test(raw)) {
    return {
      ok: false,
      title: "That is JSON text, not encoded bytes",
      detail:
        "This tool reads bytes, so it needs them as base64 or hex. Worth knowing the answer anyway: if your consumer hands you readable JSON then there is no Confluent framing on it, because a JSON Schema payload still sits behind five bytes that are not text.",
    };
  }

  const bad = [...noSpace].findIndex((ch) => !/[A-Za-z0-9+/=_-]/.test(ch));
  if (bad >= 0) {
    return {
      ok: false,
      title: `Character ${JSON.stringify(noSpace[bad])} is neither base64 nor hex`,
      detail: `It is at position ${bad + 1} counting from the start and ignoring whitespace. Usually this is a prompt, a field name or a quote copied along with the value.`,
    };
  }

  if (/=[^=]/.test(noSpace)) {
    return {
      ok: false,
      title: "There is a = in the middle of the input",
      detail:
        "base64 padding only ever appears at the very end. A = with characters after it means two separate values were pasted one after the other, so split them and decode one at a time.",
    };
  }

  if (noSpace.length % 4 === 1) {
    return {
      ok: false,
      title: `Not a usable base64 length: ${noSpace.length} characters`,
      detail:
        "base64 encodes three bytes as four characters, and a remainder of one character encodes no whole byte at all. The copy lost a character somewhere.",
    };
  }

  return {
    ok: false,
    title: "Could not read that as base64 or hex",
    detail:
      "The characters are all in the base64 alphabet but the string does not decode. Check for two values run together, or a line wrapped by whatever you copied it from.",
  };
};

// --- protobuf message indexes ------------------------------------------------

export interface MessageIndexes {
  /** The index path into the .proto file, for example [0] or [1, 2]. */
  indexes: number[];
  /** Bytes this array occupies, immediately after the schema id. */
  length: number;
  /** Confluent writes a single 0x00 as shorthand for [0]. */
  optimised: boolean;
}

/**
 * A base-128 varint. Accumulated by multiplication rather than by `<<`, because
 * a five-byte varint reaches bit 31 and `1 << 31` in JavaScript is negative,
 * which would turn a large count into a small negative one and read the array
 * off the front of the payload.
 */
const readVarint = (
  bytes: Uint8Array,
  offset: number,
): { value: number; length: number } | null => {
  let value = 0;
  let scale = 1;

  for (let i = 0; i < 5; i++) {
    if (offset + i >= bytes.length) return null;
    const byte = bytes[offset + i];
    value += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) return { value, length: i + 1 };
    scale *= 128;
  }

  // A sint32 never needs a sixth byte, so this is not a varint.
  return null;
};

/** ZigZag: 0, -1, 1, -2 map to 0, 1, 2, 3. What protobuf's sint32 uses. */
const zigZagDecode = (value: number): number =>
  value % 2 === 0 ? value / 2 : -(value + 1) / 2;

/**
 * The message-index array Confluent's protobuf serialiser writes between the
 * schema id and the payload.
 *
 * A schema id names a whole .proto file, which can declare several message
 * types and nest them, so the id alone does not say which message was
 * serialised. The array is that path: a ZigZag varint count, then that many
 * ZigZag varint indexes. A count of zero is the special case, written as a
 * single 0x00 byte, and means [0], the first message type in the file. That is
 * most files, which is why a protobuf payload is usually exactly one byte
 * further in than an Avro one, and why the mistake is so easy to miss.
 *
 * Avro and JSON Schema have no equivalent. Their payload starts at offset 5.
 *
 * Returns null when the bytes cannot be that array. That happens for real
 * reasons: a truncated buffer, or a payload whose first byte decodes to a
 * negative count, which is what a JSON Schema payload starting with `{` does.
 */
export const readMessageIndexes = (
  bytes: Uint8Array,
  offset: number,
): MessageIndexes | null => {
  const first = readVarint(bytes, offset);
  if (!first) return null;

  const count = zigZagDecode(first.value);
  if (count === 0) {
    return { indexes: [0], length: first.length, optimised: true };
  }
  // Nesting deeper than this is not something protoc produces, and accepting a
  // huge count would read hundreds of bytes of payload as indexes.
  if (count < 0 || count > 32) return null;

  const indexes: number[] = [];
  let cursor = offset + first.length;

  for (let i = 0; i < count; i++) {
    const next = readVarint(bytes, cursor);
    if (!next) return null;
    const index = zigZagDecode(next.value);
    if (index < 0) return null;
    indexes.push(index);
    cursor += next.length;
  }

  return { indexes, length: cursor - offset, optimised: false };
};

// --- the header --------------------------------------------------------------

export interface WireHeader {
  magic: number;
  /** Bytes 1 to 4 big-endian, unsigned. This is the id to look up. */
  schemaId: number;
  /** The same four bytes as a signed 32-bit int, which is what Java reads. */
  schemaIdSigned: number;
  /** The same four bytes the wrong way round, for the byte-order check. */
  schemaIdLittleEndian: number;
  /** Everything after byte 4: the payload for Avro and for JSON Schema. */
  payload: Uint8Array;
  /** The message-index array, if this value came from the protobuf serialiser. */
  protobufIndexes: MessageIndexes | null;
}

/**
 * Read the header. Null when there are not five bytes to read, which is its own
 * answer rather than a parse failure.
 *
 * The id is assembled by multiplication for the same reason the varint is: a
 * schema id with the top bit set would come out negative through `<<`, and the
 * whole point of this function is to be right about those four bytes.
 */
export const readWireHeader = (bytes: Uint8Array): WireHeader | null => {
  if (bytes.length < HEADER_LENGTH) return null;

  const schemaId =
    bytes[1] * 0x1000000 + bytes[2] * 0x10000 + bytes[3] * 0x100 + bytes[4];
  const littleEndian =
    bytes[4] * 0x1000000 + bytes[3] * 0x10000 + bytes[2] * 0x100 + bytes[1];

  return {
    magic: bytes[0],
    schemaId,
    schemaIdSigned: schemaId >= 0x80000000 ? schemaId - 0x100000000 : schemaId,
    schemaIdLittleEndian: littleEndian,
    payload: bytes.subarray(HEADER_LENGTH),
    protobufIndexes: readMessageIndexes(bytes, HEADER_LENGTH),
  };
};

// --- what it is, when it is not this format ----------------------------------

export interface Identification {
  /** One line naming what the bytes look like. */
  what: string;
  /** Why that is the reading. */
  detail: string;
  /** What to do about it. */
  fix: string;
}

const startsWith = (bytes: Uint8Array, ...signature: number[]): boolean =>
  signature.every((byte, i) => bytes[i] === byte);

const printableRatio = (bytes: Uint8Array): number => {
  if (bytes.length === 0) return 0;
  let printable = 0;
  for (const byte of bytes) {
    if ((byte >= 0x20 && byte <= 0x7e) || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      printable++;
    }
  }
  return printable / bytes.length;
};

/** Protobuf wire types that exist. 3 and 4 are the deprecated group pair. */
const PROTOBUF_WIRE_TYPES: Record<number, string> = {
  0: "varint",
  1: "64-bit",
  2: "length-delimited",
  5: "32-bit",
};

/**
 * Say what a buffer that is not Confluent wire format appears to be.
 *
 * The rule here is the site's rule: report the reading, never assert a decode.
 * A wrong confident answer about somebody's production payload is worse than
 * "these bytes match nothing I recognise", so the last branch says exactly
 * that.
 */
export const identify = (bytes: Uint8Array): Identification => {
  const first = bytes[0];

  // Exact container and compression magics first. Several of them also happen
  // to be plausible protobuf first bytes, and the four-byte match is the
  // stronger evidence.
  if (startsWith(bytes, 0x4f, 0x62, 0x6a, 0x01)) {
    return {
      what: "an Avro object container file (the bytes Obj\\x01)",
      detail:
        "This is a whole .avro file, not a Kafka message. It carries the writer schema in its own header, so nothing external is needed to read it, and there is no schema id anywhere in it.",
      fix: "Read it with: java -jar avro-tools.jar tojson your-file.avro . If this came off a topic, whatever produced it wrote files rather than records.",
    };
  }
  if (startsWith(bytes, 0x1f, 0x8b)) {
    return {
      what: "gzip-compressed data",
      detail:
        "Kafka's own compression is per record batch and is undone by the broker protocol before your deserializer sees anything, so a gzip member inside a single value means the producer compressed the value itself.",
      fix: "Decompress first, then paste the result back in here to check for framing underneath.",
    };
  }
  if (startsWith(bytes, 0x28, 0xb5, 0x2f, 0xfd)) {
    return {
      what: "a zstd frame",
      detail:
        "Same situation as gzip: this is a value the producer compressed on its own, not Kafka's batch compression, which never reaches a deserializer.",
      fix: "Decompress with zstd, then paste the result back in here.",
    };
  }
  if (startsWith(bytes, 0x04, 0x22, 0x4d, 0x18)) {
    return {
      what: "an LZ4 frame",
      detail:
        "A value the producer compressed itself. Kafka's own lz4 batch compression is undone by the broker protocol long before a deserializer runs.",
      fix: "Decompress with lz4, then paste the result back in here.",
    };
  }
  if (startsWith(bytes, 0x50, 0x4b, 0x03, 0x04)) {
    return {
      what: "a ZIP archive",
      detail: "A whole archive as one Kafka value, which is not a schema-registry payload of any kind.",
      fix: "Unpack it and look at what is inside.",
    };
  }
  if (startsWith(bytes, 0x30, 0x82)) {
    return {
      what: "DER-encoded ASN.1, most likely a certificate or a key",
      detail: "A SEQUENCE with a two-byte length. Not a Kafka payload format.",
      fix: "Use the certificate decoder on this site if that is what you meant to paste.",
    };
  }

  // AWS Glue Schema Registry frames its own way: a header version byte, a
  // compression byte, then a 16-byte schema version UUID. Worth naming because
  // the symptom is identical to the Confluent one and the fix is not.
  if (first === 0x03 && bytes.length >= 18) {
    const raw = Array.from(bytes.subarray(2, 18), hex).join("");
    const uuid = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
    return {
      what: "AWS Glue Schema Registry framing, not Confluent",
      detail: `Glue writes a header version byte 0x03, a compression byte (0x${hex(bytes[1])} here, 0x00 means none and 0x05 means zlib), then a 16-byte schema version UUID: ${uuid}. Eighteen bytes of framing rather than five, and the identifier is a UUID rather than an int, so no Confluent client will read it.`,
      fix: `Look the version up with: aws glue get-schema-version --schema-version-id ${uuid}`,
    };
  }

  // Text before protobuf: 0x22 is both a JSON quote and protobuf field 4, and
  // whether the rest of the buffer is printable settles it.
  const printable = printableRatio(bytes);
  if (printable > 0.9) {
    if (first === 0x7b || first === 0x5b) {
      return {
        what: first === 0x7b ? "plain JSON text, starting with an object" : "plain JSON text, starting with an array",
        detail:
          "There is no framing at all in front of this, so it was written by a plain JSON or String serializer rather than by Confluent's KafkaJsonSchemaSerializer. That one still writes the magic byte and a schema id first, then the JSON.",
        fix: "Read it as JSON. If a consumer expects a schema id in front of it, the producer needs the schema-registry serializer rather than a plain one.",
      };
    }
    if (first === 0x22) {
      return {
        what: "a JSON string",
        detail:
          "The whole buffer is printable text starting with a quote, so this is a JSON-encoded string with no framing in front of it.",
        fix: "Read it as JSON. Nothing here needs a schema registry.",
      };
    }
    return {
      what: "plain text",
      detail:
        "Every byte is printable, so this came from a StringSerializer or something similar. There is no schema id and no framing to strip.",
      fix: "Read it as a UTF-8 string.",
    };
  }

  // Bare protobuf. The first byte of a protobuf message is a field tag: the
  // field number in the top five bits and the wire type in the bottom three.
  // 0x0a is field 1, length-delimited, which is the commonest first byte of
  // any protobuf message in existence.
  const wireType = first & 0x07;
  const fieldNumber = first >> 3;
  if (fieldNumber >= 1 && PROTOBUF_WIRE_TYPES[wireType] !== undefined) {
    return {
      what: `possibly a bare protobuf message: field ${fieldNumber}, wire type ${wireType} (${PROTOBUF_WIRE_TYPES[wireType]})`,
      detail:
        "The first byte reads as a valid protobuf field tag, so this may be a message written with no registry framing at all. That is a reading and not a certainty: protobuf is not self-describing, and plenty of byte sequences read as a valid tag by accident.",
      fix: "Try protoc --decode_raw < your-bytes to see the field numbers and types without a .proto file. If the producer was meant to be registry-aware, it is using the plain protobuf serializer rather than Confluent's.",
    };
  }

  return {
    what: `binary data starting 0x${hex(first)}`,
    detail:
      "It matches no framing, container or compression signature this tool recognises, and it is not printable text. No guess is offered, because a wrong one about a production payload costs more than no answer.",
    fix: "Check what the producer actually serialises with. If it is a custom format, the five-byte Confluent header is simply not there and no registry-aware consumer will read it.",
  };
};

// --- the analyzer ------------------------------------------------------------

const ENCODING_LABEL: Record<InputEncoding, string> = {
  base64: "base64",
  hex: "hex",
  decimal: "a decimal byte array",
};

const registryCurl = (id: number): string =>
  [
    `  curl -s http://registry:8081/schemas/ids/${id}`,
    `  curl -s http://registry:8081/schemas/ids/${id}/versions`,
    `  # Confluent Cloud: curl -s -u KEY:SECRET https://psrc-xxxxx.eu-west-1.aws.confluent.cloud/schemas/ids/${id}`,
  ].join("\n");

const notWireFormat = (
  bytes: Uint8Array,
  encoding: InputEncoding,
  extra: Finding[],
): AnalysisResult => {
  const guess = identify(bytes);

  const verdict: Verdict = {
    ok: false,
    title: `Not Confluent wire format: the first byte is 0x${hex(bytes[0])}, not 0x00`,
    detail: `Confluent's serialisers always write 0x00 first. This starts 0x${hex(bytes[0])}, so there is no schema id in it and there are no five bytes to strip. It looks like ${guess.what}.`,
  };

  return {
    verdict,
    findings: [
      {
        id: "CW_MAGIC_BYTE_NOT_ZERO",
        severity: "high",
        lens: "validity",
        title: `First byte 0x${hex(bytes[0])}: this is ${guess.what}`,
        resource: "byte 0",
        detail: guess.detail,
        fix: guess.fix,
        evidence: `first 16 bytes: ${hexPreview(bytes, 16)}`,
      },
      ...extra,
    ],
    formatted: [
      "What these bytes are",
      `  read as       ${ENCODING_LABEL[encoding]}`,
      `  length        ${bytes.length} bytes`,
      `  first byte    0x${hex(bytes[0])}`,
      `  reading       ${guess.what}`,
      "",
      "Confluent wire format, for comparison",
      "  offset  bytes         meaning",
      "  0       00            magic byte, always 0x00",
      "  1-4     xx xx xx xx   schema id, 4-byte big-endian",
      "  5+      ...           serialised payload",
      "",
      "Hex dump",
      hexDump(bytes),
    ].join("\n"),
    formattedLabel: "What was in those bytes",
    formattedNote:
      "A reading of the bytes, not a decode. Nothing was sent anywhere to produce it.",
    formattedApply: false,
  };
};

export const analyzeConfluentWire = (src: string): AnalysisResult => {
  const parsed = parseBytes(src);
  if (!parsed.ok) {
    return { verdict: { ok: false, title: parsed.title, detail: parsed.detail }, findings: [] };
  }

  const { bytes, encoding } = parsed;
  const findings: Finding[] = [];

  // Say which reading was taken whenever the input was legal as both, because
  // the two produce different bytes and therefore different answers.
  if (parsed.ambiguous && parsed.alternativeEncoding) {
    const alt = parsed.alternativeFirstByte;
    findings.push({
      id: "CW_ENCODING_AMBIGUOUS",
      severity: "info",
      lens: "validity",
      title: `Read as ${ENCODING_LABEL[encoding]}, and the same characters are valid ${ENCODING_LABEL[parsed.alternativeEncoding]} too`,
      resource: "input",
      detail: `Every hex digit is also a base64 character, so a string of them is a legal reading of both, and the two give completely different bytes.${
        alt === undefined
          ? " The other reading did not decode at all, so this one was taken."
          : ` The ${ENCODING_LABEL[parsed.alternativeEncoding]} reading starts 0x${hex(alt)}, and the one taken starts 0x${hex(bytes[0])}.`
      }`,
      fix: "If this is the wrong reading, force the other one: separate hex bytes with spaces or colons, or add a character outside the hex alphabet to a base64 string by keeping its = padding.",
    });
  }

  if (bytes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "That decoded to zero bytes",
        detail:
          "The input read as valid padding and nothing else. A Kafka value of zero bytes is not a tombstone either: a tombstone is a null value, which has no bytes at all rather than an empty array.",
      },
      findings,
    };
  }

  if (bytes.length < HEADER_LENGTH) {
    return {
      verdict: {
        ok: false,
        title: `Only ${bytes.length} byte${bytes.length === 1 ? "" : "s"}: too short to be Confluent wire format`,
        detail: `The header alone is ${HEADER_LENGTH} bytes: one magic byte and a 4-byte schema id. With ${bytes.length} there is nowhere for the id to be, so this cannot be a wire-format value however it was produced.`,
      },
      findings: [
        {
          id: "CW_TOO_SHORT",
          severity: "high",
          lens: "validity",
          title: `${bytes.length} bytes, and the header needs ${HEADER_LENGTH}`,
          resource: "input",
          detail:
            "A wire-format value is the 5-byte header plus a payload, so the shortest one that exists is 5 bytes and a real one is longer. Fewer than 5 means the copy was truncated, or the value was never framed.",
          fix: "Copy the whole value. kcat -C -t your-topic -c 1 -e -f '%s' | base64 gives you every byte of one message with nothing added.",
          evidence: `${bytes.length} bytes: ${hexOf(bytes)}`,
        },
        ...findings,
      ],
      formatted: ["Hex dump", hexDump(bytes)].join("\n"),
      formattedLabel: "What was in those bytes",
      formattedApply: false,
    };
  }

  if (bytes[0] !== MAGIC_BYTE) {
    return notWireFormat(bytes, encoding, findings);
  }

  const header = readWireHeader(bytes)!;
  const { schemaId, schemaIdSigned, schemaIdLittleEndian, payload, protobufIndexes } = header;

  // --- the schema id ---------------------------------------------------------

  // The byte-order check has to be available to both of the bad-id branches
  // below, not only to the huge-id one. A small id written little-endian very
  // often lands with its top bit set: id 1234 written the wrong way round is
  // d2 04 00 00, which reads as a *negative* int rather than as a large one, so
  // attaching this note only to the huge case would miss the commonest form of
  // exactly the mistake it exists to name.
  const swappedIsPlausible =
    schemaIdLittleEndian >= 1 && schemaIdLittleEndian <= PLAUSIBLE_MAX_ID;
  const byteOrderNote = swappedIsPlausible
    ? ` Read the other way round these same four bytes are ${schemaIdLittleEndian}, which is an ordinary id, so whatever wrote or read this buffer used the host byte order where Confluent uses big-endian.`
    : "";
  const byteOrderFix =
    "Write and read the id big-endian. In Go that is binary.BigEndian.PutUint32, in Python struct.pack('>I', id), in Node buffer.writeUInt32BE.";

  // Two ways for a positive id to be wrong, and the second is the sensitive
  // one. `id 1` written little-endian is 01 00 00 00, which reads as 16,777,216:
  // large, but not large enough to trip a blunt threshold. Pairing a
  // past-plausible big-endian reading with a plausible reversed one catches it
  // and cannot fire on a real id without that id also being past a million,
  // which is a registry with a million schemas in it.
  const idImplausible =
    schemaId >= IMPLAUSIBLE_ID ||
    (schemaId > PLAUSIBLE_MAX_ID && swappedIsPlausible);
  const idUsable = schemaIdSigned > 0 && !idImplausible;

  if (schemaId === 0) {
    // Apicurio Registry's default id handler writes an 8-byte long here rather
    // than a 4-byte int. Global ids are small, so its top four bytes are zero,
    // and a Confluent-shaped read of an Apicurio payload therefore reports id 0
    // with the real id sitting in the next four bytes. Naming that is the whole
    // value of this branch: the symptom is identical to a corrupt buffer.
    const nextFour =
      bytes.length >= 9
        ? bytes[5] * 0x1000000 + bytes[6] * 0x10000 + bytes[7] * 0x100 + bytes[8]
        : null;
    const apicurio = nextFour !== null && nextFour >= 1 && nextFour <= PLAUSIBLE_MAX_ID;

    findings.push({
      id: "CW_SCHEMA_ID_ZERO",
      severity: "high",
      lens: "validity",
      title: "The schema id reads as 0, and no registry issues 0",
      resource: "bytes 1-4",
      detail: apicurio
        ? `Confluent hands out ids sequentially from 1, so 0 is never a real one. Bytes 5 to 8 read as ${nextFour}, which is a plausible id, and that is exactly what an Apicurio Registry payload looks like through a Confluent lens: its default id handler writes an 8-byte long where Confluent writes a 4-byte int, so the first four bytes of a small id are all zero.`
        : "Confluent hands out ids sequentially from 1, so 0 is never a real one. Either these are not the bytes you think they are, or the producer wrote a placeholder id.",
      fix: apicurio
        ? "If the producer is Apicurio, read the id as an 8-byte long from offset 1 and look it up with GET /apis/registry/v2/ids/globalIds/{id}. Its Legacy4ByteIdHandler writes the Confluent-compatible form if you need one."
        : "Check what serialised this. A registry-aware producer never emits id 0.",
      evidence: `bytes 1-4: ${hexOf(bytes.subarray(1, 5))}${nextFour === null ? "" : `\nbytes 5-8: ${hexOf(bytes.subarray(5, 9))}  (${nextFour} as a big-endian int)`}`,
    });
  } else if (schemaIdSigned < 0) {
    findings.push({
      id: "CW_SCHEMA_ID_NEGATIVE",
      severity: "high",
      lens: "validity",
      title: `The id has its top bit set: Java reads it as ${schemaIdSigned}`,
      resource: "bytes 1-4",
      detail: `Confluent reads these four bytes with ByteBuffer.getInt(), which is signed, so a top bit set means the client asks the registry for schema ${schemaIdSigned}. No such id exists and the lookup fails rather than returning the ${schemaId} an unsigned read would give.${byteOrderNote}`,
      fix: swappedIsPlausible
        ? byteOrderFix
        : "These are not the four bytes the producer wrote. Check whether the value was copied from the wrong offset, or whether a key was pasted where a value belongs.",
      evidence: `bytes 1-4: ${hexOf(bytes.subarray(1, 5))}\nunsigned:      ${schemaId}\nsigned:        ${schemaIdSigned}\nlittle-endian: ${schemaIdLittleEndian}`,
    });
  } else if (idImplausible) {
    findings.push({
      id: "CW_SCHEMA_ID_IMPLAUSIBLE",
      severity: "medium",
      lens: "validity",
      title: swappedIsPlausible
        ? `Schema id ${schemaId} is id ${schemaIdLittleEndian} with the four bytes the wrong way round`
        : `Schema id ${schemaId} is far larger than a registry issues`,
      resource: "bytes 1-4",
      detail: swappedIsPlausible
        ? `Ids are sequential from 1, so nothing reaches ${schemaId}.${byteOrderNote}`
        : `Ids are sequential from 1, so nothing reaches ${schemaId}. Reading the bytes the other way round gives ${schemaIdLittleEndian}, which is no better, so byte order is not the explanation and the buffer is probably being read from the wrong offset.`,
      fix: swappedIsPlausible
        ? byteOrderFix
        : "Check the offset the value starts at. A key and a value pasted together, or a length prefix left in front, both produce an id like this.",
      evidence: `bytes 1-4: ${hexOf(bytes.subarray(1, 5))}\nbig-endian:    ${schemaId}\nlittle-endian: ${schemaIdLittleEndian}`,
    });
  }

  // --- the payload -----------------------------------------------------------

  if (payload.length === 0) {
    findings.push({
      id: "CW_PAYLOAD_EMPTY",
      severity: "medium",
      lens: "validity",
      title: "The header is there and nothing follows it",
      resource: "bytes 5+",
      detail:
        "Exactly 5 bytes: magic byte, schema id, no payload. Avro can legitimately encode a record whose every field is empty as zero bytes, so this is not automatically broken, but far more often it means the value was truncated in transit or in the copy.",
      fix: "Compare the byte count against the producer. If the record really should carry data, the copy lost it.",
    });
  }

  // Always explain the offset, because it is the thing the page exists for and
  // it is invisible in every error message a deserializer produces.
  const protoOffset =
    protobufIndexes === null ? null : HEADER_LENGTH + protobufIndexes.length;

  findings.push({
    id: "CW_PAYLOAD_OFFSET_VARIES",
    severity: "info",
    lens: "validity",
    title: "Where the payload starts depends on which serialiser wrote it",
    resource: "bytes 5+",
    detail:
      "Avro and JSON Schema payloads begin at offset 5, straight after the id. Confluent's protobuf serialiser writes a message-index array first, because one schema id names a whole .proto file that may declare several message types: a ZigZag varint count, then that many ZigZag varint indexes, with a single 0x00 byte as shorthand for [0], the first message type. Nothing in the buffer says which serialiser wrote it.",
    fix: "Strip 5 bytes for Avro and JSON Schema. For protobuf, strip 5 and then the message-index array, which is usually the single 0x00 byte and is not always one byte.",
    evidence:
      protobufIndexes === null
        ? `Avro or JSON Schema: payload at offset 5, ${payload.length} bytes\nProtobuf: the bytes after the id do not read as a message-index array, so this is not protobuf as Confluent writes it`
        : `Avro or JSON Schema: payload at offset 5, ${payload.length} bytes\nProtobuf: message indexes [${protobufIndexes.indexes.join(", ")}] take ${protobufIndexes.length} byte${protobufIndexes.length === 1 ? "" : "s"}, payload at offset ${protoOffset}, ${bytes.length - protoOffset!} bytes`,
  });

  const firstPayloadByte = payload.length > 0 ? payload[0] : null;

  if (firstPayloadByte === 0x7b || firstPayloadByte === 0x5b) {
    findings.push({
      id: "CW_PAYLOAD_LOOKS_LIKE_JSON",
      severity: "info",
      lens: "validity",
      title: `The payload starts with ${firstPayloadByte === 0x7b ? "{" : "["}, so it is JSON text`,
      resource: "bytes 5+",
      detail:
        "That is what Confluent's JSON Schema serialiser writes: the same 5-byte header, then ordinary UTF-8 JSON. The payload begins at offset 5, there is no message-index array, and once the 5 bytes are off it is readable with any JSON parser.",
      fix: "Strip exactly 5 bytes and parse the rest as JSON. The schema id is still worth resolving, because the registry holds the JSON Schema the payload is supposed to satisfy.",
    });
  } else if (firstPayloadByte === MAGIC_BYTE) {
    findings.push({
      id: "CW_PAYLOAD_STARTS_ZERO",
      severity: "info",
      lens: "validity",
      title: "The first payload byte is 0x00, which is ambiguous",
      resource: "byte 5",
      detail:
        "In protobuf that byte is the message-index shorthand for [0] and the payload starts at offset 6. In Avro it is ordinary payload: the first branch of a union, a zero-length string, or the long 0. The buffer gives you no way to tell which, so the schema id is what settles it.",
      fix: "Resolve the id and read its schemaType field: AVRO, PROTOBUF or JSON. That is the only reliable way to know where the payload begins.",
    });
  }

  // Say the limit outright rather than letting a green verdict imply more.
  // Skipped when the id cannot be real: pointing somebody at a lookup that is
  // guaranteed to 404 would bury the finding that already explained why.
  if (idUsable) {
    findings.push({
      id: "CW_SCHEMA_NOT_RESOLVED",
      severity: "info",
      lens: "validity",
      title: `Schema id ${schemaId} was read, not resolved`,
      resource: "bytes 1-4",
      detail:
        "This page makes no network calls, which is the whole promise of the site, so it cannot turn an id into a schema. The id is only meaningful inside the registry that issued it: the same number is a different schema in your staging registry, and the payload cannot be decoded without the right one.",
      fix: `curl -s http://registry:8081/schemas/ids/${schemaId} returns the schema and its schemaType. Add /versions to see which subjects use it.`,
    });
  }

  // --- output ----------------------------------------------------------------

  const payloadRow =
    payload.length === 0
      ? "  5        (none)                     no payload: the value is the header and nothing else"
      : // Seven bytes and not eight: eight plus the " ..." is 27 characters and
        // the column is 26, which pushes the meaning column out by one on every
        // payload longer than eight bytes, which is nearly all of them.
        `  ${`5-${bytes.length - 1}`.padEnd(8)} ${hexPreview(payload, 7).padEnd(26)} serialised payload, ${payload.length} byte${payload.length === 1 ? "" : "s"}`;

  const layout = [
    "Byte layout",
    "  offset   bytes                      meaning",
    `  0        ${"00".padEnd(26)} magic byte: Confluent wire format`,
    `  1-4      ${hexOf(bytes.subarray(1, 5)).padEnd(26)} schema id ${schemaId}, 4-byte big-endian`,
    payloadRow,
  ].join("\n");

  const idBlock = [
    "Schema id",
    `  decimal        ${schemaId}`,
    `  hex            0x${Array.from(bytes.subarray(1, 5), hex).join("")}`,
    `  as Java reads  ${schemaIdSigned}  (ByteBuffer.getInt is signed)`,
    `  little-endian  ${schemaIdLittleEndian}  (the wrong order, shown so you can rule it out)`,
  ].join("\n");

  const startBlock = [
    "Where the payload starts, per serialisation format",
    `  Avro          offset 5   ${payload.length} bytes   no message-index array`,
    `  JSON Schema   offset 5   ${payload.length} bytes   no message-index array`,
    protobufIndexes === null
      ? "  Protobuf      not this: the bytes after the id do not read as a message-index array"
      : `  Protobuf      offset ${protoOffset}   ${bytes.length - protoOffset!} bytes   message indexes [${protobufIndexes.indexes.join(", ")}], ${protobufIndexes.length} byte${protobufIndexes.length === 1 ? "" : "s"}: ${hexOf(bytes.subarray(HEADER_LENGTH, HEADER_LENGTH + protobufIndexes.length))}${protobufIndexes.optimised ? " (the [0] shorthand)" : ""}`,
    "",
    "  Only the schema id tells you which of those three it is, and reading a",
    "  protobuf payload from offset 5 is the off-by-a-few-bytes garbage decode.",
  ].join("\n");

  const blocks = [layout, idBlock, startBlock];

  // The payload is shown as text only when it already is text. This is not a
  // decode of anything: it is the same bytes, and the label says so. Avro and
  // protobuf payloads are never shown this way, because rendering binary as
  // characters is what makes people think the data is corrupt.
  if (firstPayloadByte === 0x7b || firstPayloadByte === 0x5b) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
      blocks.push(
        `Payload as UTF-8 text (the bytes from offset 5, unchanged)\n${text
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n")}`,
      );
    } catch {
      // Starts like JSON and is not valid UTF-8, so it is not JSON. Say
      // nothing rather than print replacement characters.
    }
  }

  // The curl is only worth printing for an id that could exist. Printing one
  // for 0, for a negative id or for a byte-swapped one hands over a command
  // guaranteed to 404, which reads as the tool being confident about a lookup
  // it has already said will fail.
  if (idUsable) {
    blocks.push(
      `Resolve the id (this page makes no network calls, so it cannot)\n${registryCurl(schemaId)}`,
    );
  } else if (swappedIsPlausible) {
    blocks.push(
      `Resolve the id (for ${schemaIdLittleEndian}, the reading with the bytes the other way round)\n${registryCurl(schemaIdLittleEndian)}`,
    );
  } else {
    blocks.push(
      [
        "Resolve the id",
        `  There is no id here worth looking up: ${schemaIdSigned} is not something a`,
        "  registry issues, so the lookup would fail whatever registry you asked.",
      ].join("\n"),
    );
  }

  blocks.push(`Hex dump\n${hexDump(bytes)}`);

  const verdict: Verdict = {
    ok: idUsable,
    title: idUsable
      ? `Confluent wire format, schema id ${schemaId}`
      : `Confluent framing, but the schema id is not usable`,
    detail: idUsable
      ? `Magic byte 0x00, then ${schemaId} as a 4-byte big-endian schema id, then ${payload.length} byte${payload.length === 1 ? "" : "s"} of serialised payload. The payload is not decoded here: that needs the schema behind id ${schemaId}, and only your registry has it.`
      : `The first byte is 0x00, so the framing is Confluent's, but bytes 1 to 4 read as ${schemaIdSigned}. No registry issues that, so the lookup will fail and the payload cannot be decoded. The findings below name the likely cause.`,
  };

  return {
    verdict,
    findings,
    formatted: blocks.join("\n\n"),
    formattedLabel: "The header, byte by byte",
    formattedNote:
      "Read from the bytes you pasted, in this tab. The payload is described rather than decoded, because decoding it needs the schema from your registry.",
    formattedApply: false,
  };
};
