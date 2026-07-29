// RESP, the Redis serialization protocol, both versions.
//
// Written by hand because it is small and exact. RESP2 has five types and
// RESP3 adds nine more, every one of them length-prefixed or CRLF-terminated,
// so there is no ambiguity to resolve and nothing to guess at.
//
// The decoder is deliberately strict about the two things that are actually
// wrong in pasted data, and deliberately forgiving about nothing else:
//
//   1. **A bare LF is not a terminator.** RESP terminates every part with CRLF.
//      Pasted captures routinely lose the CR, and a decoder that accepts LF
//      will happily decode a stream that a real client rejects, which is the
//      opposite of useful when the whole point is diagnosing a protocol error.
//      So it is reported, with the offset, rather than silently accepted.
//   2. **A bulk length must match the bytes that follow.** Truncated captures
//      are the single most common paste, and "unexpected end of input" with a
//      byte offset is the answer people need.
//
// Byte offsets, not character offsets. RESP is a byte protocol, a bulk string
// length counts bytes, and a paste containing any non-ASCII character makes the
// two disagree. Everything here works on Uint8Array for that reason.

export type RespVersion = 2 | 3;

export type RespValue =
  | { kind: "simple"; value: string }
  | { kind: "error"; value: string }
  | { kind: "integer"; value: bigint }
  | { kind: "bulk"; value: string; bytes: number }
  | { kind: "array"; items: RespValue[] }
  | { kind: "null" }
  | { kind: "boolean"; value: boolean }
  | { kind: "double"; value: number; raw: string }
  | { kind: "bignum"; value: string }
  | { kind: "blobError"; value: string }
  | { kind: "verbatim"; value: string; format: string }
  | { kind: "map"; entries: Array<[RespValue, RespValue]> }
  | { kind: "set"; items: RespValue[] }
  | { kind: "push"; items: RespValue[] }
  | { kind: "attribute"; entries: Array<[RespValue, RespValue]>; of: RespValue };

export interface RespNode {
  value: RespValue;
  /** Byte offset where this value starts. */
  start: number;
  /** Byte offset one past its last byte. */
  end: number;
  /** RESP2 or RESP3, per the type byte used. */
  version: RespVersion;
  children?: RespNode[];
}

export interface RespError {
  message: string;
  offset: number;
  hint?: string;
}

export interface RespDecodeResult {
  nodes: RespNode[];
  error?: RespError;
  /** True when any RESP3-only type byte appeared. */
  usesResp3: boolean;
  /** Bytes consumed before the error, or the whole input on success. */
  consumed: number;
}

const CR = 0x0d;
const LF = 0x0a;

const TYPE_NAMES: Record<string, string> = {
  "+": "simple string",
  "-": "error",
  ":": "integer",
  $: "bulk string",
  "*": "array",
  _: "null",
  "#": "boolean",
  ",": "double",
  "(": "big number",
  "!": "blob error",
  "=": "verbatim string",
  "%": "map",
  "~": "set",
  ">": "push",
  "|": "attribute",
};

/** Which type bytes exist only in RESP3. */
export const RESP3_ONLY = new Set(["_", "#", ",", "(", "!", "=", "%", "~", ">", "|"]);

export function respTypeName(marker: string): string {
  return TYPE_NAMES[marker] ?? "unknown";
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

class Reader {
  constructor(
    readonly bytes: Uint8Array,
    public pos = 0,
  ) {}

  /** Read to the next CRLF, returning the text between. Throws on a bare LF. */
  line(): string {
    const start = this.pos;
    for (let i = start; i < this.bytes.length; i += 1) {
      if (this.bytes[i] === CR) {
        if (i + 1 >= this.bytes.length) break;
        if (this.bytes[i + 1] !== LF) {
          throw fail(
            "A CR that is not followed by LF",
            i,
            "Every RESP part ends with CRLF. A lone CR is not a terminator.",
          );
        }
        this.pos = i + 2;
        return decoder.decode(this.bytes.subarray(start, i));
      }
      if (this.bytes[i] === LF) {
        throw fail(
          "A bare LF where CRLF was expected",
          i,
          "RESP terminates every part with CRLF. A capture that lost its CR decodes here but a real client rejects it, so this is reported rather than accepted.",
        );
      }
    }
    throw fail(
      "Input ended before the CRLF that terminates this part",
      this.bytes.length,
      "The paste is truncated, or the last line is missing its CRLF.",
    );
  }
}

function fail(message: string, offset: number, hint?: string): RespError & { __resp: true } {
  return { message, offset, hint, __resp: true };
}

function isRespError(e: unknown): e is RespError {
  return typeof e === "object" && e !== null && "__resp" in e;
}

function parseIntStrict(text: string, offset: number, what: string): bigint {
  if (!/^[+-]?\d+$/.test(text)) {
    throw fail(`${what} is not an integer: ${JSON.stringify(text)}`, offset);
  }
  return BigInt(text);
}

function parseValue(r: Reader, depth: number, seen: { resp3: boolean }): RespNode {
  if (depth > 64) {
    throw fail("Nesting deeper than 64 levels", r.pos, "This is almost certainly not real RESP.");
  }
  const start = r.pos;
  if (start >= r.bytes.length) {
    throw fail("Input ended where a value was expected", start);
  }

  const marker = String.fromCharCode(r.bytes[start]);
  if (!(marker in TYPE_NAMES)) {
    throw fail(
      `${JSON.stringify(marker)} is not a RESP type byte`,
      start,
      "Expected one of + - : $ * for RESP2, or _ # , ( ! = % ~ > | for RESP3.",
    );
  }
  if (RESP3_ONLY.has(marker)) seen.resp3 = true;
  const version: RespVersion = RESP3_ONLY.has(marker) ? 3 : 2;
  r.pos = start + 1;

  const done = (value: RespValue, children?: RespNode[]): RespNode => ({
    value,
    start,
    end: r.pos,
    version,
    children,
  });

  switch (marker) {
    case "+":
      return done({ kind: "simple", value: r.line() });
    case "-":
      return done({ kind: "error", value: r.line() });
    case ":":
      return done({ kind: "integer", value: parseIntStrict(r.line(), start, "Integer reply") });
    case "(":
      return done({ kind: "bignum", value: r.line() });
    case "_": {
      const rest = r.line();
      if (rest !== "") throw fail("Null must be exactly _CRLF", start);
      return done({ kind: "null" });
    }
    case "#": {
      const text = r.line();
      if (text !== "t" && text !== "f") {
        throw fail(`Boolean must be #t or #f, got ${JSON.stringify(text)}`, start);
      }
      return done({ kind: "boolean", value: text === "t" });
    }
    case ",": {
      const raw = r.line();
      const value =
        raw === "inf" ? Infinity : raw === "-inf" ? -Infinity : raw === "nan" ? NaN : Number(raw);
      if (Number.isNaN(value) && raw !== "nan") {
        throw fail(`Double is not a number: ${JSON.stringify(raw)}`, start);
      }
      return done({ kind: "double", value, raw });
    }
    case "$":
    case "!":
    case "=": {
      const lenText = r.line();
      const len = Number(parseIntStrict(lenText, start, "Length"));
      if (len === -1) {
        if (marker !== "$") throw fail(`${respTypeName(marker)} cannot be null`, start);
        // RESP2's null bulk string. RESP3 spells this _CRLF instead.
        return done({ kind: "null" });
      }
      if (len < 0) throw fail(`Negative length ${len}`, start);
      if (r.pos + len + 2 > r.bytes.length) {
        throw fail(
          `Declared ${len} bytes but only ${Math.max(0, r.bytes.length - r.pos)} remain`,
          r.pos,
          "The paste is truncated, or the length prefix disagrees with the data. The prefix counts BYTES, so a multi-byte character costs more than one.",
        );
      }
      const body = r.bytes.subarray(r.pos, r.pos + len);
      if (r.bytes[r.pos + len] !== CR || r.bytes[r.pos + len + 1] !== LF) {
        throw fail(
          `The ${len} bytes are not followed by CRLF`,
          r.pos + len,
          "The length prefix is wrong, or the data contains a byte count different from the one declared.",
        );
      }
      r.pos += len + 2;
      const text = decoder.decode(body);
      if (marker === "!") return done({ kind: "blobError", value: text });
      if (marker === "=") {
        const format = text.slice(0, 3);
        return done({ kind: "verbatim", value: text.slice(4), format });
      }
      return done({ kind: "bulk", value: text, bytes: len });
    }
    case "*":
    case "~":
    case ">": {
      const count = Number(parseIntStrict(r.line(), start, "Count"));
      if (count === -1) {
        if (marker !== "*") throw fail(`${respTypeName(marker)} cannot be null`, start);
        return done({ kind: "null" });
      }
      if (count < 0) throw fail(`Negative count ${count}`, start);
      const items: RespNode[] = [];
      for (let i = 0; i < count; i += 1) items.push(parseValue(r, depth + 1, seen));
      const values = items.map((n) => n.value);
      const value: RespValue =
        marker === "*"
          ? { kind: "array", items: values }
          : marker === "~"
            ? { kind: "set", items: values }
            : { kind: "push", items: values };
      return done(value, items);
    }
    case "%":
    case "|": {
      const pairs = Number(parseIntStrict(r.line(), start, "Count"));
      if (pairs < 0) throw fail(`Negative count ${pairs}`, start);
      const children: RespNode[] = [];
      const entries: Array<[RespValue, RespValue]> = [];
      for (let i = 0; i < pairs; i += 1) {
        const k = parseValue(r, depth + 1, seen);
        const v = parseValue(r, depth + 1, seen);
        children.push(k, v);
        entries.push([k.value, v.value]);
      }
      if (marker === "%") return done({ kind: "map", entries }, children);
      // An attribute decorates the NEXT value rather than standing alone.
      const of = parseValue(r, depth + 1, seen);
      children.push(of);
      return done({ kind: "attribute", entries, of: of.value }, children);
    }
    default:
      throw fail(`Unhandled type byte ${JSON.stringify(marker)}`, start);
  }
}

/** Decode a whole stream, which may hold several replies back to back. */
export function decodeResp(input: string | Uint8Array): RespDecodeResult {
  const bytes = typeof input === "string" ? encoder.encode(normalizeEscapes(input)) : input;
  const r = new Reader(bytes);
  const nodes: RespNode[] = [];
  const seen = { resp3: false };

  try {
    while (r.pos < bytes.length) {
      // Trailing whitespace after the last reply is a paste artefact, not data.
      if (bytes[r.pos] === CR || bytes[r.pos] === LF || bytes[r.pos] === 0x20) {
        r.pos += 1;
        continue;
      }
      nodes.push(parseValue(r, 0, seen));
    }
  } catch (error) {
    if (isRespError(error)) {
      return { nodes, error, usesResp3: seen.resp3, consumed: r.pos };
    }
    throw error;
  }
  return { nodes, usesResp3: seen.resp3, consumed: r.pos };
}

/**
 * Turn the `\r\n` people paste into real bytes.
 *
 * Copying RESP out of a log or a blog post almost always yields the two-
 * character sequence backslash-r rather than a carriage return, and a decoder
 * that refuses it is technically right and practically useless. Only these two
 * escapes are translated, and only when the input contains no real CR at all,
 * so a genuine capture that happens to include a literal backslash-r inside a
 * bulk string is left alone.
 */
export function normalizeEscapes(input: string): string {
  if (input.includes("\r")) return input;
  if (!input.includes("\\r")) return input;
  return input.replace(/\\r\\n/g, "\r\n");
}

// --- encoding ---------------------------------------------------------------

/**
 * Encode a command as the RESP array a client actually sends.
 *
 * A client always sends an array of bulk strings, whatever the reply type will
 * be. Inline commands exist and the server accepts them, but no client emits
 * them, so showing them here would teach the wrong thing.
 */
export function encodeCommand(args: string[]): string {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    out += `$${encoder.encode(arg).length}\r\n${arg}\r\n`;
  }
  return out;
}

/**
 * Split a command line the way redis-cli does.
 *
 * Handles single and double quotes and backslash escapes inside double quotes,
 * because `SET greeting "hello world"` is one argument and getting that wrong
 * changes the byte count on the wire.
 */
export function splitCommand(line: string): { args: string[]; error?: string } {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === null) {
      if (ch === " " || ch === "\t") {
        if (started) {
          args.push(current);
          current = "";
          started = false;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        started = true;
        continue;
      }
      current += ch;
      started = true;
      continue;
    }
    if (ch === "\\" && quote === '"' && i + 1 < line.length) {
      const next = line[i + 1];
      const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", '"': '"' };
      current += map[next] ?? next;
      i += 1;
      continue;
    }
    if (ch === quote) {
      quote = null;
      continue;
    }
    current += ch;
  }

  if (quote !== null) return { args, error: `Unclosed ${quote} quote` };
  if (started) args.push(current);
  return { args };
}

/** Render a decoded value the way redis-cli prints it. */
export function renderValue(value: RespValue, indent = ""): string {
  switch (value.kind) {
    case "simple":
      return value.value;
    case "error":
    case "blobError":
      return `(error) ${value.value}`;
    case "integer":
      return `(integer) ${value.value}`;
    case "bulk":
      return JSON.stringify(value.value);
    case "verbatim":
      return `${JSON.stringify(value.value)} (${value.format})`;
    case "null":
      return "(nil)";
    case "boolean":
      return value.value ? "(true)" : "(false)";
    case "double":
      return `(double) ${value.raw}`;
    case "bignum":
      return `(big number) ${value.value}`;
    case "array":
    case "set":
    case "push": {
      const label = value.kind === "set" ? "~" : value.kind === "push" ? ">" : "";
      if (value.items.length === 0) return "(empty array)";
      return value.items
        .map((item, i) => `${indent}${label}${i + 1}) ${renderValue(item, indent + "   ")}`)
        .join("\n");
    }
    case "map":
      if (value.entries.length === 0) return "(empty map)";
      return value.entries
        .map(
          ([k, v], i) =>
            `${indent}${i + 1}# ${renderValue(k, indent + "   ")} => ${renderValue(v, indent + "   ")}`,
        )
        .join("\n");
    case "attribute":
      return `(attribute, ${value.entries.length} pairs) ${renderValue(value.of, indent)}`;
  }
}
