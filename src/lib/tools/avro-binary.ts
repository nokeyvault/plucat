// The Avro binary encoding, and the Avro JSON encoding, both directions.
//
// ## The fact the whole decoder is built around
//
// **Avro binary carries no type information at all.** A record is its fields
// back to back, with no names, no tags and no lengths. That is what makes it
// small and it is also why decoding with the wrong schema does not fail: it
// reads plausible-looking garbage and returns it. Every generic Avro decoder
// prints that garbage.
//
// So the useful signals are the ones this module goes out of its way to
// produce, because they are the only evidence available that the schema is
// wrong:
//
//   - **bytes left over.** A correct schema consumes the buffer exactly. Any
//     remainder is reported as the primary finding rather than ignored.
//   - **a length that cannot fit.** A string or bytes field whose declared
//     length runs past the end of the buffer is not a truncated payload as
//     often as it is a misaligned read.
//   - **an implausible block count.** A random byte read as an array count
//     becomes a request for billions of items. Decoding is refused rather than
//     attempted, because the alternative is a browser tab that stops
//     responding.
//   - **a union index out of range**, which cannot happen in valid data.
//
// ## Longs
//
// Avro's long is 64-bit and a JavaScript number is not. A long is decoded as a
// number while it fits exactly and as a `bigint` past that, rather than being
// rounded silently: a timestamp in microseconds is already at 2^50, and the
// point at which a decoder starts quietly lying is not a good thing to
// discover from a reconciliation report. The JSON emitters below write a
// `bigint` as a bare number literal, which is what a JSON document holding a
// large integer looks like.
//
// ## Bytes and fixed
//
// The specification's JSON encoding writes them as a string whose code points
// are the byte values. Both emitters here follow it, so the plain JSON and the
// Avro JSON forms differ in exactly one thing: union wrapping. That is what
// makes the converter's claim testable. The binary decoder page shows the raw
// bytes as hex separately, where being readable matters more than round
// tripping.

import {
  branchKey,
  deref,
  type AvroSchema,
  type SchemaRegistry,
} from "./avro-schema";

export type AvroValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | AvroValue[]
  | { [key: string]: AvroValue };

/**
 * A refusal to guess. Every count and length below is checked against this
 * before anything is allocated, because the input is attacker-controlled and
 * the failure mode of not checking is a hung tab rather than a wrong answer.
 */
const MAX_ITEMS = 100_000;
const MAX_LENGTH = 50_000_000;

export interface TraceEntry {
  /** Dotted path into the value, e.g. `order.items[0].sku`. */
  path: string;
  /** The Avro type that was read. */
  type: string;
  /** Byte offset the read started at, and the number of bytes it took. */
  start: number;
  length: number;
  /** Short rendering of the value, for a breakdown table. */
  display: string;
}

export interface CodecFailure {
  ok: false;
  error: string;
  /** Path into the value where it went wrong. */
  path: string;
  /** Byte offset, for the binary direction. */
  offset?: number;
  /** Whatever was read before the failure, which is often the useful half. */
  trace?: TraceEntry[];
}

export interface DecodeSuccess {
  ok: true;
  value: AvroValue;
  /** How many bytes the schema consumed, which is the wrong-schema signal. */
  bytesRead: number;
  trace: TraceEntry[];
}

export type DecodeResult = DecodeSuccess | CodecFailure;
export type EncodeResult = { ok: true; bytes: Uint8Array } | CodecFailure;
export type ConvertResult = { ok: true; value: AvroValue } | CodecFailure;

class CodecError extends Error {
  constructor(
    readonly path: string,
    message: string,
    readonly offset?: number,
  ) {
    super(message);
  }
}

const displayOf = (value: AvroValue): string => {
  if (value === null) return "null";
  if (value instanceof Uint8Array) {
    const hex = [...value.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    return value.length > 12 ? `${hex} ... (${value.length} bytes)` : hex || "(empty)";
  }
  if (typeof value === "string") {
    return value.length > 40 ? `${JSON.stringify(value.slice(0, 40))}...` : JSON.stringify(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  if (typeof value === "object") return `${Object.keys(value).length} field${Object.keys(value).length === 1 ? "" : "s"}`;
  return String(value);
};

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

class Reader {
  pos = 0;
  readonly view: DataView;
  readonly trace: TraceEntry[] = [];

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  need(count: number, path: string, what: string): void {
    if (count > this.remaining) {
      throw new CodecError(
        path,
        `${what} needs ${count} byte${count === 1 ? "" : "s"} and only ${this.remaining} remain${this.remaining === 1 ? "s" : ""}. Either the payload is truncated or this is not the schema it was written with.`,
        this.pos,
      );
    }
  }

  /**
   * A zig-zag variable-length integer.
   *
   * Read as a bigint throughout and narrowed by the caller. Reading into a
   * number and shifting would lose the top bits of a 64-bit value, and the
   * result would look entirely reasonable.
   */
  readVarLong(path: string): bigint {
    let value = 0n;
    let shift = 0n;
    let bytes = 0;
    for (;;) {
      if (this.pos >= this.bytes.length) {
        throw new CodecError(path, "The buffer ended in the middle of a variable-length integer.", this.pos);
      }
      const byte = this.bytes[this.pos++];
      bytes += 1;
      value |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7n;
      // Ten bytes of seven bits is 70, which is the most a 64-bit value can
      // occupy. An eleventh continuation byte is not a large number, it is a
      // misaligned read that will otherwise loop to the end of the buffer.
      if (bytes >= 10) {
        throw new CodecError(
          path,
          "A variable-length integer ran past ten bytes, which cannot encode a 64-bit value. This is a misaligned read rather than a large number.",
          this.pos,
        );
      }
    }
    // Zig-zag: the low bit is the sign.
    return (value >> 1n) ^ -(value & 1n);
  }

  readLongValue(path: string): number | bigint {
    const value = this.readVarLong(path);
    return value >= -9007199254740991n && value <= 9007199254740991n ? Number(value) : value;
  }

  readIntValue(path: string): number {
    const value = this.readVarLong(path);
    if (value < -2147483648n || value > 2147483647n) {
      throw new CodecError(
        path,
        `An int decoded to ${value}, which is outside the 32-bit range. The field is probably a long, or this is not the right schema.`,
        this.pos,
      );
    }
    return Number(value);
  }

  /**
   * A byte length, for a string, a bytes field or a map key.
   *
   * Deliberately not the same limit as a block count. A 200 kB string in a
   * payload is ordinary and an array of 200,000 items in a pasted record is
   * not, so sharing one ceiling would either refuse real data or accept a
   * length that hangs the tab. The real bound is the buffer: `readRaw` refuses
   * anything that does not fit in what remains, which is the check that
   * actually catches a misaligned read.
   */
  readLength(path: string, what: string): number {
    const value = this.readVarLong(path);
    if (value < 0n || value > BigInt(MAX_LENGTH)) {
      throw new CodecError(
        path,
        `${what} declares a length of ${value} bytes, which is not a length. This is a byte being read as a length rather than a large value.`,
        this.pos,
      );
    }
    return Number(value);
  }

  readCount(path: string, what: string): number {
    const value = this.readVarLong(path);
    if (value < -BigInt(MAX_ITEMS) || value > BigInt(MAX_ITEMS)) {
      throw new CodecError(
        path,
        `${what} declares ${value} items. Decoding was refused rather than attempted: a count that large in a pasted payload is a byte being read as a length, and trying it would hang rather than fail.`,
        this.pos,
      );
    }
    return Number(value);
  }

  readRaw(count: number, path: string, what: string): Uint8Array {
    if (count < 0 || count > MAX_LENGTH) {
      throw new CodecError(path, `${what} declares a length of ${count} bytes, which is not a length.`, this.pos);
    }
    this.need(count, path, what);
    const out = this.bytes.slice(this.pos, this.pos + count);
    this.pos += count;
    return out;
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: false });

const decodeInto = (
  reader: Reader,
  schema: AvroSchema,
  registry: SchemaRegistry,
  path: string,
): AvroValue => {
  const node = deref(schema, registry);
  const start = reader.pos;

  const leaf = (type: string, value: AvroValue): AvroValue => {
    reader.trace.push({
      path,
      type,
      start,
      length: reader.pos - start,
      display: displayOf(value),
    });
    return value;
  };

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          return leaf("null", null);
        case "boolean": {
          reader.need(1, path, "A boolean");
          const byte = reader.bytes[reader.pos++];
          if (byte > 1) {
            throw new CodecError(
              path,
              `A boolean is one byte holding 0 or 1, and this one holds ${byte}. That is a misaligned read.`,
              start,
            );
          }
          return leaf("boolean", byte === 1);
        }
        case "int":
          return leaf("int", reader.readIntValue(path));
        case "long":
          return leaf("long", reader.readLongValue(path));
        case "float": {
          reader.need(4, path, "A float");
          const value = reader.view.getFloat32(reader.pos, true);
          reader.pos += 4;
          return leaf("float", value);
        }
        case "double": {
          reader.need(8, path, "A double");
          const value = reader.view.getFloat64(reader.pos, true);
          reader.pos += 8;
          return leaf("double", value);
        }
        case "bytes": {
          const length = reader.readLength(path, "A bytes field");
          return leaf("bytes", reader.readRaw(length, path, "A bytes field"));
        }
        case "string": {
          const length = reader.readLength(path, "A string");
          const raw = reader.readRaw(length, path, "A string");
          return leaf("string", UTF8.decode(raw));
        }
      }
      return null;

    case "fixed":
      return leaf(`fixed[${node.size}]`, reader.readRaw(node.size, path, `The fixed ${node.fullname}`));

    case "enum": {
      const index = reader.readIntValue(path);
      const symbol = node.symbols[index];
      if (symbol === undefined) {
        throw new CodecError(
          path,
          `The enum ${node.fullname} has ${node.symbols.length} symbols and the data selected index ${index}. In valid data written with this schema that cannot happen, so either the writer's schema had more symbols or this is a misaligned read.`,
          start,
        );
      }
      return leaf(`enum ${node.fullname}`, symbol);
    }

    case "union": {
      const index = reader.readIntValue(path);
      const branch = node.branches[index];
      if (branch === undefined) {
        throw new CodecError(
          path,
          `A union of ${node.branches.length} branch${node.branches.length === 1 ? "" : "es"} selected branch ${index}, which does not exist. A union index is written by the encoder, so this is the clearest single sign that the schema does not match the data.`,
          start,
        );
      }
      reader.trace.push({
        path,
        type: "union index",
        start,
        length: reader.pos - start,
        display: `branch ${index}`,
      });
      return decodeInto(reader, branch, registry, path);
    }

    case "array": {
      const items: AvroValue[] = [];
      let count = reader.readCount(path, "An array");
      while (count !== 0) {
        if (count < 0) {
          count = -count;
          // A negative count is followed by the block's size in bytes, which
          // exists so a reader can skip the block. It is read and discarded.
          reader.readLongValue(path);
        }
        if (items.length + count > MAX_ITEMS) {
          throw new CodecError(path, `An array ran past ${MAX_ITEMS} items, which is refused rather than attempted.`, reader.pos);
        }
        for (let i = 0; i < count; i++) {
          items.push(decodeInto(reader, node.items, registry, `${path}[${items.length}]`));
        }
        count = reader.readCount(path, "An array block");
      }
      return items;
    }

    case "map": {
      const out: { [key: string]: AvroValue } = {};
      let count = reader.readCount(path, "A map");
      let seen = 0;
      while (count !== 0) {
        if (count < 0) {
          count = -count;
          reader.readLongValue(path);
        }
        if (seen + count > MAX_ITEMS) {
          throw new CodecError(path, `A map ran past ${MAX_ITEMS} entries, which is refused rather than attempted.`, reader.pos);
        }
        for (let i = 0; i < count; i++) {
          const keyLength = reader.readLength(path, "A map key");
          const key = UTF8.decode(reader.readRaw(keyLength, path, "A map key"));
          out[key] = decodeInto(reader, node.values, registry, `${path}.${key}`);
          seen += 1;
        }
        count = reader.readCount(path, "A map block");
      }
      return out;
    }

    case "record": {
      const out: { [key: string]: AvroValue } = {};
      for (const field of node.fields) {
        out[field.name] = decodeInto(reader, field.type, registry, path === "" ? field.name : `${path}.${field.name}`);
      }
      return out;
    }

    case "ref":
      // deref already handled this; an unresolvable ref cannot reach here from
      // a parsed schema, and returning null is better than throwing on it.
      return null;
  }
};

/** Decode a whole buffer against a schema. */
export const decodeDatum = (
  bytes: Uint8Array,
  schema: AvroSchema,
  registry: SchemaRegistry,
): DecodeResult => {
  const reader = new Reader(bytes);
  try {
    const value = decodeInto(reader, schema, registry, "");
    return { ok: true, value, bytesRead: reader.pos, trace: reader.trace };
  } catch (error) {
    if (error instanceof CodecError) {
      return { ok: false, error: error.message, path: error.path, offset: error.offset, trace: reader.trace };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      path: "",
      offset: reader.pos,
      trace: reader.trace,
    };
  }
};

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

class Writer {
  private out: number[] = [];

  get bytes(): Uint8Array {
    return Uint8Array.from(this.out);
  }

  byte(value: number): void {
    this.out.push(value & 0xff);
  }

  raw(values: Uint8Array): void {
    for (const value of values) this.out.push(value);
  }

  varLong(value: bigint): void {
    // Zig-zag, then seven bits at a time with a continuation flag.
    //
    // No mask on the result, and that took a mutation run to settle. There was
    // one, on the reasoning that the arithmetic shift below is unbounded on a
    // BigInt and a negative value would stay negative. It cannot: for any
    // negative v, `(v << 1) ^ -1` is `-2v - 1`, which is positive. The mask was
    // therefore dead for every value in the 64-bit range and removing it
    // changed nothing, which is exactly what the mutation reported. What it was
    // covering for is a value **outside** that range, and masking one is not a
    // correct answer either: `encodeInto` refuses those now, which is.
    let zig = (value << 1n) ^ (value >> 63n);
    for (;;) {
      const chunk = Number(zig & 0x7fn);
      zig >>= 7n;
      if (zig === 0n) {
        this.byte(chunk);
        return;
      }
      this.byte(chunk | 0x80);
    }
  }

  float(value: number): void {
    const buffer = new DataView(new ArrayBuffer(4));
    buffer.setFloat32(0, value, true);
    for (let i = 0; i < 4; i++) this.byte(buffer.getUint8(i));
  }

  double(value: number): void {
    const buffer = new DataView(new ArrayBuffer(8));
    buffer.setFloat64(0, value, true);
    for (let i = 0; i < 8; i++) this.byte(buffer.getUint8(i));
  }
}

const UTF8_ENCODER = new TextEncoder();

const asBytes = (value: AvroValue, path: string, what: string): Uint8Array => {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") {
    // The specification's JSON form: one code point per byte.
    const out = new Uint8Array([...value].length);
    let i = 0;
    for (const ch of value) {
      const code = ch.codePointAt(0) ?? 0;
      if (code > 0xff) {
        throw new CodecError(path, `${what} was given a string containing a character above U+00FF, which is not a byte.`);
      }
      out[i++] = code;
    }
    return out;
  }
  throw new CodecError(path, `${what} expects bytes, written as a string of code points 0 to 255.`);
};

const encodeInto = (
  writer: Writer,
  value: AvroValue,
  schema: AvroSchema,
  registry: SchemaRegistry,
  path: string,
): void => {
  const node = deref(schema, registry);

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          if (value !== null) throw new CodecError(path, "Expected null.");
          return;
        case "boolean":
          if (typeof value !== "boolean") throw new CodecError(path, "Expected true or false.");
          writer.byte(value ? 1 : 0);
          return;
        case "int":
          if (typeof value !== "number" || !Number.isInteger(value)) {
            throw new CodecError(path, `Expected a 32-bit integer, got ${JSON.stringify(String(value))}.`);
          }
          if (value < -2147483648 || value > 2147483647) {
            throw new CodecError(path, `${value} does not fit in an int. Use a long.`);
          }
          writer.varLong(BigInt(value));
          return;
        case "long": {
          if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isInteger(value))) {
            throw new CodecError(path, "Expected an integer.");
          }
          const asBig = typeof value === "bigint" ? value : BigInt(value);
          // Avro's long is signed 64-bit and a BigInt is not bounded at all, so
          // this is the only place the range can be enforced. Without it an
          // out-of-range value zig-zags past 2^64 and the varint loop emits
          // more than ten bytes, which no Avro reader will accept and which
          // nothing here would have reported.
          if (asBig < -9223372036854775808n || asBig > 9223372036854775807n) {
            throw new CodecError(path, `${asBig} does not fit in a 64-bit long.`);
          }
          writer.varLong(asBig);
          return;
        }
        case "float":
          if (typeof value !== "number") throw new CodecError(path, "Expected a number.");
          writer.float(value);
          return;
        case "double":
          if (typeof value !== "number") throw new CodecError(path, "Expected a number.");
          writer.double(value);
          return;
        case "bytes": {
          const raw = asBytes(value, path, "A bytes field");
          writer.varLong(BigInt(raw.length));
          writer.raw(raw);
          return;
        }
        case "string": {
          if (typeof value !== "string") throw new CodecError(path, "Expected a string.");
          const raw = UTF8_ENCODER.encode(value);
          writer.varLong(BigInt(raw.length));
          writer.raw(raw);
          return;
        }
      }
      return;

    case "fixed": {
      const raw = asBytes(value, path, `The fixed ${node.fullname}`);
      if (raw.length !== node.size) {
        throw new CodecError(path, `${node.fullname} is ${node.size} bytes and this value is ${raw.length}.`);
      }
      writer.raw(raw);
      return;
    }

    case "enum": {
      if (typeof value !== "string") throw new CodecError(path, `Expected one of ${node.symbols.join(", ")}.`);
      const index = node.symbols.indexOf(value);
      if (index === -1) {
        throw new CodecError(path, `"${value}" is not a symbol of ${node.fullname}. Expected one of ${node.symbols.join(", ")}.`);
      }
      writer.varLong(BigInt(index));
      return;
    }

    case "union": {
      const index = unionBranchFor(value, node.branches, registry);
      if (index === -1) {
        throw new CodecError(path, `No branch of ${node.branches.length} matches this value.`);
      }
      writer.varLong(BigInt(index));
      encodeInto(writer, value, node.branches[index], registry, path);
      return;
    }

    case "array": {
      if (!Array.isArray(value)) throw new CodecError(path, "Expected an array.");
      if (value.length > 0) {
        writer.varLong(BigInt(value.length));
        value.forEach((item, i) => encodeInto(writer, item, node.items, registry, `${path}[${i}]`));
      }
      writer.varLong(0n);
      return;
    }

    case "map": {
      if (value === null || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array) {
        throw new CodecError(path, "Expected an object.");
      }
      const entries = Object.entries(value as Record<string, AvroValue>);
      if (entries.length > 0) {
        writer.varLong(BigInt(entries.length));
        for (const [key, item] of entries) {
          const raw = UTF8_ENCODER.encode(key);
          writer.varLong(BigInt(raw.length));
          writer.raw(raw);
          encodeInto(writer, item, node.values, registry, `${path}.${key}`);
        }
      }
      writer.varLong(0n);
      return;
    }

    case "record": {
      if (value === null || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array) {
        throw new CodecError(path, `Expected an object for ${node.fullname}.`);
      }
      const record = value as Record<string, AvroValue>;
      for (const field of node.fields) {
        if (!Object.prototype.hasOwnProperty.call(record, field.name)) {
          throw new CodecError(
            path === "" ? field.name : `${path}.${field.name}`,
            `The field "${field.name}" is missing. Avro binary has no way to omit a field: every field is written in order, so a value has to be supplied even when the schema has a default.`,
          );
        }
        encodeInto(writer, record[field.name], field.type, registry, path === "" ? field.name : `${path}.${field.name}`);
      }
      return;
    }

    case "ref":
      return;
  }
};

/**
 * Which branch of a union a value belongs to.
 *
 * Structural, because the value carries no tag. This is where the plain JSON
 * form is genuinely ambiguous and the Avro JSON form is not, which is the
 * reason the Avro JSON form wraps at all.
 */
export const unionBranchFor = (
  value: AvroValue,
  branches: AvroSchema[],
  registry: SchemaRegistry,
): number => {
  const matches = (schema: AvroSchema): boolean => {
    const node = deref(schema, registry);
    switch (node.kind) {
      case "primitive":
        switch (node.type) {
          case "null":
            return value === null;
          case "boolean":
            return typeof value === "boolean";
          case "int":
            return typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
          case "long":
            return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
          case "float":
          case "double":
            return typeof value === "number";
          case "bytes":
            return value instanceof Uint8Array || typeof value === "string";
          case "string":
            return typeof value === "string";
        }
        return false;
      case "enum":
        return typeof value === "string" && node.symbols.includes(value);
      case "fixed":
        return (
          (value instanceof Uint8Array && value.length === node.size) ||
          (typeof value === "string" && [...value].length === node.size)
        );
      case "array":
        return Array.isArray(value);
      case "map":
      case "record":
        return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
      default:
        return false;
    }
  };

  return branches.findIndex(matches);
};

export const encodeDatum = (
  value: AvroValue,
  schema: AvroSchema,
  registry: SchemaRegistry,
): EncodeResult => {
  const writer = new Writer();
  try {
    encodeInto(writer, value, schema, registry, "");
    return { ok: true, bytes: writer.bytes };
  } catch (error) {
    if (error instanceof CodecError) {
      return { ok: false, error: error.message, path: error.path };
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error), path: "" };
  }
};

// ---------------------------------------------------------------------------
// The JSON encodings
// ---------------------------------------------------------------------------

/**
 * The key a union branch takes in the Avro JSON encoding.
 *
 * The specification: null is written bare, and every other branch is wrapped in
 * a one-key object whose key is the type's name, using the **fullname** for a
 * record, enum or fixed. Getting the short name here is the single most common
 * reason `kafka-avro-console-producer` rejects a hand-written line.
 */
export const unionJsonKey = (schema: AvroSchema, registry: SchemaRegistry): string => {
  const node = deref(schema, registry);
  return branchKey(node);
};

const jsonString = (value: string): string => JSON.stringify(value);

const latin1 = (bytes: Uint8Array): string => {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
};

/** Bytes as `0a 1b`, for a breakdown panel rather than for round tripping. */
export const toHex = (bytes: Uint8Array, separator = " "): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(separator);

interface EmitOptions {
  /** Wrap union branches the way the Avro JSON encoding requires. */
  wrapUnions: boolean;
  indent: string;
}

const emit = (
  value: AvroValue,
  schema: AvroSchema,
  registry: SchemaRegistry,
  options: EmitOptions,
  depth: number,
  path: string,
): string => {
  const node = deref(schema, registry);
  const pad = options.indent === "" ? "" : `\n${options.indent.repeat(depth + 1)}`;
  const closePad = options.indent === "" ? "" : `\n${options.indent.repeat(depth)}`;
  const gap = options.indent === "" ? "" : " ";

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          return "null";
        case "boolean":
          return value === true ? "true" : "false";
        case "int":
        case "long":
          return typeof value === "bigint" ? value.toString() : String(value);
        case "float":
        case "double":
          // A non-finite number has no JSON literal. Avro cannot carry one in
          // the JSON encoding at all, so it is named rather than emitted as
          // something that will not parse.
          return typeof value === "number" && Number.isFinite(value) ? String(value) : "null";
        case "bytes":
          return jsonString(value instanceof Uint8Array ? latin1(value) : String(value));
        case "string":
          return jsonString(String(value));
      }
      return "null";

    case "fixed":
      return jsonString(value instanceof Uint8Array ? latin1(value) : String(value));

    case "enum":
      return jsonString(String(value));

    case "array": {
      const items = Array.isArray(value) ? value : [];
      if (items.length === 0) return "[]";
      const body = items
        .map((item, i) => `${pad}${emit(item, node.items, registry, options, depth + 1, `${path}[${i}]`)}`)
        .join(",");
      return `[${body}${closePad}]`;
    }

    case "map": {
      const entries = Object.entries((value ?? {}) as Record<string, AvroValue>);
      if (entries.length === 0) return "{}";
      const body = entries
        .map(([key, item]) => `${pad}${jsonString(key)}:${gap}${emit(item, node.values, registry, options, depth + 1, `${path}.${key}`)}`)
        .join(",");
      return `{${body}${closePad}}`;
    }

    case "record": {
      const record = (value ?? {}) as Record<string, AvroValue>;
      if (node.fields.length === 0) return "{}";
      const body = node.fields
        .map(
          (field) =>
            `${pad}${jsonString(field.name)}:${gap}${emit(record[field.name] ?? null, field.type, registry, options, depth + 1, `${path}.${field.name}`)}`,
        )
        .join(",");
      return `{${body}${closePad}}`;
    }

    case "union": {
      const index = unionBranchFor(value, node.branches, registry);
      if (index === -1) return "null";
      const branch = deref(node.branches[index], registry);
      const inner = emit(value, branch, registry, options, options.wrapUnions ? depth + 1 : depth, path);
      if (!options.wrapUnions) return inner;
      if (branch.kind === "primitive" && branch.type === "null") return "null";
      return `{${pad}${jsonString(unionJsonKey(branch, registry))}:${gap}${inner}${closePad}}`;
    }

    case "ref":
      return "null";
  }
};

/** The specification's JSON encoding: unions wrapped, null bare. */
export const toAvroJson = (
  value: AvroValue,
  schema: AvroSchema,
  registry: SchemaRegistry,
  indent = "  ",
): string => emit(value, schema, registry, { wrapUnions: true, indent }, 0, "");

/** The same data with unions unwrapped, which is what everything else calls JSON. */
export const toPlainJson = (
  value: AvroValue,
  schema: AvroSchema,
  registry: SchemaRegistry,
  indent = "  ",
): string => emit(value, schema, registry, { wrapUnions: false, indent }, 0, "");

// --- reading JSON back -----------------------------------------------------

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const readJson = (
  json: unknown,
  schema: AvroSchema,
  registry: SchemaRegistry,
  wrapped: boolean,
  path: string,
): AvroValue => {
  const node = deref(schema, registry);

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          if (json !== null) throw new CodecError(path, "Expected null.");
          return null;
        case "boolean":
          if (typeof json !== "boolean") throw new CodecError(path, "Expected true or false.");
          return json;
        case "int":
          if (typeof json !== "number" || !Number.isInteger(json)) throw new CodecError(path, "Expected an integer.");
          return json;
        case "long":
          if (typeof json !== "number" || !Number.isInteger(json)) throw new CodecError(path, "Expected an integer.");
          return json;
        case "float":
        case "double":
          if (typeof json !== "number") throw new CodecError(path, "Expected a number.");
          return json;
        case "bytes":
        case "string":
          if (typeof json !== "string") throw new CodecError(path, "Expected a string.");
          return node.type === "bytes" ? asBytes(json, path, "A bytes field") : json;
      }
      return null;

    case "fixed":
      if (typeof json !== "string") throw new CodecError(path, `Expected a string of ${node.size} code points.`);
      return asBytes(json, path, `The fixed ${node.fullname}`);

    case "enum":
      if (typeof json !== "string" || !node.symbols.includes(json)) {
        throw new CodecError(path, `Expected one of ${node.symbols.join(", ")}.`);
      }
      return json;

    case "array":
      if (!Array.isArray(json)) throw new CodecError(path, "Expected an array.");
      return json.map((item, i) => readJson(item, node.items, registry, wrapped, `${path}[${i}]`));

    case "map": {
      if (!isPlainObject(json)) throw new CodecError(path, "Expected an object.");
      const out: { [key: string]: AvroValue } = {};
      for (const [key, item] of Object.entries(json)) {
        out[key] = readJson(item, node.values, registry, wrapped, `${path}.${key}`);
      }
      return out;
    }

    case "record": {
      if (!isPlainObject(json)) throw new CodecError(path, `Expected an object for ${node.fullname}.`);
      const out: { [key: string]: AvroValue } = {};
      for (const field of node.fields) {
        const here = path === "" ? field.name : `${path}.${field.name}`;
        if (!Object.prototype.hasOwnProperty.call(json, field.name)) {
          if (field.hasDefault) {
            out[field.name] = readJson(field.default, field.type, registry, false, here);
            continue;
          }
          throw new CodecError(here, `The field "${field.name}" is missing and has no default.`);
        }
        out[field.name] = readJson(json[field.name], field.type, registry, wrapped, here);
      }
      return out;
    }

    case "union": {
      if (!wrapped) {
        const index = unionBranchFor(jsonToProbe(json), node.branches, registry);
        if (index === -1) throw new CodecError(path, "No branch of the union matches this value.");
        return readJson(json, node.branches[index], registry, wrapped, path);
      }
      if (json === null) {
        const nullBranch = node.branches.findIndex((b) => {
          const inner = deref(b, registry);
          return inner.kind === "primitive" && inner.type === "null";
        });
        if (nullBranch === -1) throw new CodecError(path, "This union has no null branch, so null is not a legal value here.");
        return null;
      }
      if (!isPlainObject(json) || Object.keys(json).length !== 1) {
        throw new CodecError(
          path,
          'In the Avro JSON encoding a union value is wrapped: {"string": "abc"}, or a bare null for the null branch. A bare value is the plain JSON form, which is not the same thing.',
        );
      }
      const [key, inner] = Object.entries(json)[0];
      const index = node.branches.findIndex((branch) => unionJsonKey(branch, registry) === key);
      if (index === -1) {
        throw new CodecError(
          path,
          `"${key}" is not a branch of this union. The branches are ${node.branches.map((b) => unionJsonKey(b, registry)).join(", ")}, and a record, enum or fixed uses its fullname rather than its short name.`,
        );
      }
      return readJson(inner, node.branches[index], registry, wrapped, path);
    }

    case "ref":
      return null;
  }
};

/** A probe value for structural union selection from raw JSON. */
const jsonToProbe = (json: unknown): AvroValue => {
  if (json === null) return null;
  if (typeof json === "boolean" || typeof json === "number" || typeof json === "string") return json;
  if (Array.isArray(json)) return [];
  return {};
};

/** Read the specification's JSON encoding, with unions wrapped. */
export const fromAvroJson = (
  json: unknown,
  schema: AvroSchema,
  registry: SchemaRegistry,
): ConvertResult => {
  try {
    return { ok: true, value: readJson(json, schema, registry, true, "") };
  } catch (error) {
    if (error instanceof CodecError) return { ok: false, error: error.message, path: error.path };
    return { ok: false, error: error instanceof Error ? error.message : String(error), path: "" };
  }
};

/** Read ordinary JSON, choosing union branches structurally. */
export const fromPlainJson = (
  json: unknown,
  schema: AvroSchema,
  registry: SchemaRegistry,
): ConvertResult => {
  try {
    return { ok: true, value: readJson(json, schema, registry, false, "") };
  } catch (error) {
    if (error instanceof CodecError) return { ok: false, error: error.message, path: error.path };
    return { ok: false, error: error instanceof Error ? error.message : String(error), path: "" };
  }
};

/**
 * Every union in a schema where the plain JSON form cannot say which branch was
 * meant, which is the thing a converter has to disclose rather than resolve.
 */
export const ambiguousUnions = (
  schema: AvroSchema,
  registry: SchemaRegistry,
): Array<{ path: string; branches: string[] }> => {
  const out: Array<{ path: string; branches: string[] }> = [];
  const seen = new Set<string>();

  const jsonShape = (node: AvroSchema): string => {
    const inner = deref(node, registry);
    switch (inner.kind) {
      case "primitive":
        switch (inner.type) {
          case "null":
            return "null";
          case "boolean":
            return "boolean";
          case "int":
          case "long":
          case "float":
          case "double":
            return "number";
          default:
            return "string";
        }
      case "enum":
      case "fixed":
        return "string";
      case "array":
        return "array";
      default:
        return "object";
    }
  };

  const walk = (node: AvroSchema, path: string): void => {
    const inner = deref(node, registry);
    switch (inner.kind) {
      case "union": {
        const shapes = new Map<string, string[]>();
        for (const branch of inner.branches) {
          const shape = jsonShape(branch);
          shapes.set(shape, [...(shapes.get(shape) ?? []), unionJsonKey(branch, registry)]);
        }
        for (const [, names] of shapes) {
          if (names.length > 1) out.push({ path: path || "(the value)", branches: names });
        }
        for (const branch of inner.branches) walk(branch, path);
        return;
      }
      case "array":
        walk(inner.items, `${path}[]`);
        return;
      case "map":
        walk(inner.values, `${path}.*`);
        return;
      case "record": {
        if (seen.has(inner.fullname)) return;
        seen.add(inner.fullname);
        for (const field of inner.fields) {
          walk(field.type, path === "" ? field.name : `${path}.${field.name}`);
        }
        return;
      }
      default:
        return;
    }
  };

  walk(schema, "");
  return out;
};
