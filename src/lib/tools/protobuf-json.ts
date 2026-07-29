// The canonical proto3 JSON mapping, and the schema-guided wire decode it
// reads through.
//
// ## Why this exists at all
//
// This is the module that decided `protobufjs` was not worth installing.
// `protobufjs` has no canonical JSON mapping: `toObject` returns
// `{seconds, nanos}` for a `google.protobuf.Timestamp`, bytes as an index-keyed
// object, and zero-valued fields the mapping omits. What a Java service using
// `JsonFormat.printer()` actually emits, and what a Confluent JSON-Schema
// consumer actually receives, is none of those.
//
// The rules people get wrong, all of which cost somebody an afternoon:
//
//   - **64-bit integers become quoted strings.** `int64`, `uint64`, `sint64`,
//     `fixed64` and `sfixed64` all do. 32-bit ones stay numbers. The reason is
//     that JSON numbers are IEEE 754 doubles, which cannot hold 2^63 - 1.
//   - **Field names become lowerCamelCase**, by protoc's `ToJsonName`, which
//     does NOT lowercase the first letter.
//   - **Default values are omitted entirely.** A `bool` that is `false` is not
//     in the document. Distinguishing that from "absent" is impossible without
//     `optional`, which is why the presence lint exists.
//   - **Timestamp is an RFC 3339 string**, with 0, 3, 6 or 9 fractional digits
//     and never any other number.
//   - **Duration is a string ending in `s`**, same fractional rule, and the sign
//     lives on both `seconds` and `nanos`.
//   - **FieldMask is a comma-joined string AND its paths are camel-cased**, so
//     `c_d` becomes `cD`. This one surprises everybody.
//   - **Wrapper types collapse to the bare value**, and still appear when they
//     hold the zero value, because a wrapper exists precisely to have presence.
//   - **Enums are names, not numbers**, and the zero value is omitted.
//   - **NaN and the infinities are strings**, `"NaN"`, `"Infinity"`,
//     `"-Infinity"`. Negative zero emits as `0`.
//
// ## Where the expectations came from
//
// Every rule above was verified against `@bufbuild/protobuf`, which is the only
// JavaScript protobuf implementation that passes the protobuf conformance
// suite, driven from a descriptor set built by `buf` 1.72.0. Neither is a
// dependency of this site: both live in a scratch directory and produced the
// golden vectors pinned in `__check-protobuf-json.ts`. The FieldMask camel-casing
// and the 0/3/6/9 fractional-digit rule both came from that run rather than from
// anybody's memory, and both would have been written wrong otherwise.

import type { Finding } from "./findings";
import {
  allMessages,
  findMessage,
  isScalar,
  resolveTypeName,
  toJsonName,
  wellKnownName,
  WRAPPER_TYPES,
  type ProtoEnum,
  type ProtoField,
  type ProtoMessage,
  type ProtoParse,
  type ScalarType,
} from "./protobuf-schema";
import {
  asDouble,
  asFloat,
  asSigned32,
  asSigned64,
  decodeMessage,
  readVarint,
  toBase64,
  WIRE_I32,
  WIRE_I64,
  WIRE_LEN,
  WIRE_VARINT,
  zigzagDecode,
  type WireField,
} from "./protobuf-wire";

// ---------------------------------------------------------------------------
// The decoded value model
// ---------------------------------------------------------------------------

export interface MessageValue {
  /** Values by field name, in declaration order of what was actually present. */
  fields: Map<string, ProtoValue>;
  /** Field numbers present on the wire that the schema does not declare. */
  unknown: WireField[];
}

export type ProtoValue =
  | { kind: "int"; value: bigint; type: ScalarType }
  | { kind: "double"; value: number; type: ScalarType }
  | { kind: "bool"; value: boolean }
  | { kind: "string"; value: string }
  | { kind: "bytes"; value: Uint8Array }
  | { kind: "enum"; value: number; enumName: string }
  | { kind: "message"; value: MessageValue; typeName: string }
  | { kind: "list"; value: ProtoValue[] }
  | { kind: "map"; value: Array<[ProtoValue, ProtoValue]> };

/** The 64-bit integer types, which the JSON mapping quotes. */
const SIXTY_FOUR_BIT = new Set<string>(["int64", "uint64", "sint64", "fixed64", "sfixed64"]);

const UNSIGNED = new Set<string>(["uint32", "uint64", "fixed32", "fixed64"]);

// ---------------------------------------------------------------------------
// Schema-guided wire decode
// ---------------------------------------------------------------------------

export interface DecodeWithSchema {
  value: MessageValue;
  findings: Finding[];
  /** True when the walk did not consume the whole buffer. */
  truncated: boolean;
  error?: string;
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

/** Resolve a field's declared type to an enum, when it is one. */
const enumFor = (parse: ProtoParse, typeName: string, scope: string): ProtoEnum | undefined => {
  const resolved = resolveTypeName(typeName, scope, parse.symbols);
  if (resolved.ok && resolved.kind === "enum") return parse.symbols.enums.get(resolved.fullName);
  return undefined;
};

/** Resolve a field's declared type to a message, when it is one. */
const messageFor = (parse: ProtoParse, typeName: string, scope: string): ProtoMessage | undefined => {
  const resolved = resolveTypeName(typeName, scope, parse.symbols);
  if (resolved.ok && resolved.kind === "message") return parse.symbols.messages.get(resolved.fullName);
  return undefined;
};

/** Read one scalar out of a wire field, given the declared type. */
const readScalar = (field: WireField, type: ScalarType): ProtoValue | undefined => {
  if (field.wireType === WIRE_VARINT && field.bits !== undefined) {
    switch (type) {
      case "int32":
        return { kind: "int", value: asSigned32(field.bits & 0xffffffffn), type };
      case "int64":
        return { kind: "int", value: asSigned64(field.bits), type };
      case "uint32":
        return { kind: "int", value: field.bits & 0xffffffffn, type };
      case "uint64":
        return { kind: "int", value: field.bits, type };
      case "sint32":
        return { kind: "int", value: asSigned32(zigzagDecode(field.bits) & 0xffffffffn), type };
      case "sint64":
        return { kind: "int", value: zigzagDecode(field.bits), type };
      case "bool":
        return { kind: "bool", value: field.bits !== 0n };
      default:
        return undefined;
    }
  }
  if (field.wireType === WIRE_I64 && field.bits !== undefined) {
    if (type === "fixed64") return { kind: "int", value: field.bits, type };
    if (type === "sfixed64") return { kind: "int", value: asSigned64(field.bits), type };
    if (type === "double") return { kind: "double", value: asDouble(field.bits), type };
    return undefined;
  }
  if (field.wireType === WIRE_I32 && field.bits !== undefined) {
    if (type === "fixed32") return { kind: "int", value: field.bits & 0xffffffffn, type };
    if (type === "sfixed32") return { kind: "int", value: asSigned32(field.bits & 0xffffffffn), type };
    if (type === "float") return { kind: "double", value: asFloat(field.bits), type };
    return undefined;
  }
  if (field.wireType === WIRE_LEN) {
    if (type === "string") {
      const reading = field.readings?.find((r) => r.kind === "string");
      if (reading && reading.kind === "string") return { kind: "string", value: reading.text };
      // Declared string, not valid UTF-8. Reported by the caller as a finding.
      return undefined;
    }
    if (type === "bytes") return { kind: "bytes", value: field.value };
    return undefined;
  }
  return undefined;
};

const VARINT_SCALARS = new Set<string>([
  "int32", "int64", "uint32", "uint64", "sint32", "sint64", "bool",
]);

/**
 * The types a repeated field may be packed into one length-delimited run.
 *
 * Every numeric scalar, `bool`, **and every enum**. Enums are the one people
 * forget, including this module on its first pass: `repeated Colour` is packed
 * by default in proto3 exactly like `repeated int32`, and a decoder that only
 * unpacks scalars silently drops the whole field. The golden vector for a
 * repeated enum is what caught it.
 */
const isPackable = (type: string, isEnum: boolean): boolean =>
  isEnum || (isScalar(type) && type !== "string" && type !== "bytes");

/** Unpack a packed repeated run. Returns what it read if the run is truncated. */
const readPacked = (bytes: Uint8Array, type: ScalarType): ProtoValue[] => {
  const out: ProtoValue[] = [];
  let pos = 0;

  if (VARINT_SCALARS.has(type)) {
    // A truncated run must not throw: the caller is decoding attacker-supplied
    // bytes, and what was read before the fault is still worth showing.
    while (pos < bytes.length) {
      let read;
      try {
        read = readVarint(bytes, pos);
      } catch {
        break;
      }
      pos = read.next;
      const scalar = readScalar(
        { number: 0, wireType: WIRE_VARINT, offset: 0, length: 0, value: bytes, bits: read.value },
        type,
      );
      if (scalar) out.push(scalar);
    }
    return out;
  }

  const width = type === "double" || type === "fixed64" || type === "sfixed64" ? 8 : 4;
  while (pos + width <= bytes.length) {
    let bits = 0n;
    for (let i = width - 1; i >= 0; i--) bits = (bits << 8n) | BigInt(bytes[pos + i]!);
    pos += width;
    const scalar = readScalar(
      { number: 0, wireType: width === 8 ? WIRE_I64 : WIRE_I32, offset: 0, length: 0, value: bytes, bits },
      type,
    );
    if (scalar) out.push(scalar);
  }
  return out;
};

/** Unpack a packed repeated enum, which is a run of varints. */
const readPackedEnum = (bytes: Uint8Array, enumName: string): ProtoValue[] => {
  const out: ProtoValue[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    let read;
    try {
      read = readVarint(bytes, pos);
    } catch {
      break;
    }
    pos = read.next;
    out.push({ kind: "enum", value: Number(asSigned32(read.value & 0xffffffffn)), enumName });
  }
  return out;
};

/**
 * Decode `bytes` as `message`, using the schema for names and types.
 *
 * A map field is not a special wire construct: it is a repeated message with
 * `key = 1` and `value = 2`, which is why maps and messages share this path.
 */
export const decodeWithSchema = (
  bytes: Uint8Array,
  message: ProtoMessage,
  parse: ProtoParse,
  depth = 0,
): DecodeWithSchema => {
  const findings: Finding[] = [];
  const walk = decodeMessage(bytes);
  const value = buildValue(walk.fields, message, parse, findings, depth);

  return {
    value,
    findings,
    truncated: walk.truncated,
    error: walk.error?.message,
  };
};

const buildValue = (
  wireFields: WireField[],
  message: ProtoMessage,
  parse: ProtoParse,
  findings: Finding[],
  depth: number,
): MessageValue => {
  const byNumber = new Map<number, ProtoField>();
  for (const field of message.fields) byNumber.set(field.number, field);

  const out: MessageValue = { fields: new Map(), unknown: [] };
  if (depth > 32) return out;

  for (const wire of wireFields) {
    const declared = byNumber.get(wire.number);
    if (!declared) {
      out.unknown.push(wire);
      continue;
    }

    const decoded = decodeOne(wire, declared, message, parse, findings, depth);
    if (decoded === undefined) continue;

    if (declared.map) {
      const existing = out.fields.get(declared.name);
      const entries = existing && existing.kind === "map" ? existing.value : [];
      if (decoded.kind === "message") {
        const k = decoded.value.fields.get("key");
        const v = decoded.value.fields.get("value");
        entries.push([k ?? { kind: "string", value: "" }, v ?? { kind: "string", value: "" }]);
      }
      out.fields.set(declared.name, { kind: "map", value: entries });
      continue;
    }

    if (declared.label === "repeated") {
      const existing = out.fields.get(declared.name);
      const list = existing && existing.kind === "list" ? existing.value : [];
      if (decoded.kind === "list") list.push(...decoded.value);
      else list.push(decoded);
      out.fields.set(declared.name, { kind: "list", value: list });
      continue;
    }

    // Singular. Protobuf's rule is last-one-wins for scalars, and merge for
    // messages, and the pages say so rather than silently doing one of them.
    if (out.fields.has(declared.name)) {
      findings.push(finding(
        "PJ001", "low", "validity",
        `Field \`${declared.name}\` appears more than once`,
        `${message.fullName}.${declared.name}`,
        "A singular field repeated on the wire is legal: protobuf keeps the last value for a scalar and merges for a message. It usually means two writers concatenated their output.",
        "Nothing to fix if that was intended. If it was not, the producer is writing the field twice.",
      ));
    }
    out.fields.set(declared.name, decoded);
  }

  return out;
};

const decodeOne = (
  wire: WireField,
  declared: ProtoField,
  message: ProtoMessage,
  parse: ProtoParse,
  findings: Finding[],
  depth: number,
): ProtoValue | undefined => {
  const scope = message.fullName;
  const typeName = declared.map ? declared.map.valueType : declared.typeName;

  // A map entry is a synthetic message with key = 1 and value = 2.
  if (declared.map) {
    if (wire.wireType !== WIRE_LEN) return undefined;
    const inner = decodeMessage(wire.value);
    const entry: MessageValue = { fields: new Map(), unknown: [] };
    for (const f of inner.fields) {
      const which = f.number === 1 ? "key" : f.number === 2 ? "value" : undefined;
      if (!which) continue;
      const t = which === "key" ? declared.map.keyType : declared.map.valueType;
      const v = decodeTyped(f, t, scope, parse, findings, depth, declared, message);
      if (v !== undefined) entry.fields.set(which, v);
    }
    return { kind: "message", value: entry, typeName: "(map entry)" };
  }

  // Packed repeated: one length-delimited field holding many values. Enums pack
  // exactly like the numeric scalars, which is why the enum case is here too.
  if (declared.label === "repeated" && wire.wireType === WIRE_LEN) {
    const enumNode = isScalar(typeName) ? undefined : enumFor(parse, typeName, scope);
    if (isPackable(typeName, enumNode !== undefined)) {
      return enumNode
        ? { kind: "list", value: readPackedEnum(wire.value, enumNode.fullName) }
        : { kind: "list", value: readPacked(wire.value, typeName as ScalarType) };
    }
  }

  return decodeTyped(wire, typeName, scope, parse, findings, depth, declared, message);
};

const decodeTyped = (
  wire: WireField,
  typeName: string,
  scope: string,
  parse: ProtoParse,
  findings: Finding[],
  depth: number,
  declared: ProtoField,
  message: ProtoMessage,
): ProtoValue | undefined => {
  if (isScalar(typeName)) {
    const scalar = readScalar(wire, typeName);
    if (scalar === undefined) {
      findings.push(finding(
        "PJ002", "high", "validity",
        `Field ${wire.number} does not match the declared type \`${typeName}\``,
        `${message.fullName}.${declared.name}`,
        `The wire type here is ${wire.wireType}, which cannot carry a \`${typeName}\`. Either these bytes were written against a different version of this schema, or the payload is not this message at all.`,
        "Check the schema version the producer used, and that the message you picked is the one these bytes were written as.",
      ));
    }
    return scalar;
  }

  const enumNode = enumFor(parse, typeName, scope);
  if (enumNode) {
    if (wire.bits === undefined) return undefined;
    const number = Number(asSigned32(wire.bits & 0xffffffffn));
    if (!enumNode.values.some((v) => v.number === number)) {
      findings.push(finding(
        "PJ003", "medium", "validity",
        `\`${declared.name}\` holds ${number}, which is not a value of \`${enumNode.name}\``,
        `${message.fullName}.${declared.name}`,
        "proto3 enums are open: an unrecognised number is preserved rather than rejected, which is what lets a new producer add a value without breaking old consumers. It also means this reader cannot name it.",
        `Check whether \`${enumNode.name}\` has gained a value since this copy of the schema.`,
      ));
    }
    return { kind: "enum", value: number, enumName: enumNode.fullName };
  }

  const nested = messageFor(parse, typeName, scope);
  if (nested) {
    if (wire.wireType !== WIRE_LEN) return undefined;
    const inner = decodeMessage(wire.value);
    return { kind: "message", value: buildValue(inner.fields, nested, parse, findings, depth + 1), typeName: nested.fullName };
  }

  // A well-known type, which has no definition in this file by design.
  const known = wellKnownName(typeName);
  if (WELL_KNOWN_DECODERS[known]) {
    if (wire.wireType !== WIRE_LEN) return undefined;
    return WELL_KNOWN_DECODERS[known]!(wire.value);
  }

  return undefined;
};

// ---------------------------------------------------------------------------
// Well-known types, decoded from their real field layouts
// ---------------------------------------------------------------------------

/** Timestamp and Duration are both `int64 seconds = 1; int32 nanos = 2;`. */
const readSecondsNanos = (bytes: Uint8Array): { seconds: bigint; nanos: number } => {
  let seconds = 0n;
  let nanos = 0;
  for (const f of decodeMessage(bytes).fields) {
    if (f.number === 1 && f.bits !== undefined) seconds = asSigned64(f.bits);
    if (f.number === 2 && f.bits !== undefined) nanos = Number(asSigned32(f.bits & 0xffffffffn));
  }
  return { seconds, nanos };
};

const WELL_KNOWN_DECODERS: Record<string, (bytes: Uint8Array) => ProtoValue> = {
  "google.protobuf.Timestamp": (bytes) => {
    const { seconds, nanos } = readSecondsNanos(bytes);
    return { kind: "message", value: secondsNanosValue(seconds, nanos), typeName: "google.protobuf.Timestamp" };
  },
  "google.protobuf.Duration": (bytes) => {
    const { seconds, nanos } = readSecondsNanos(bytes);
    return { kind: "message", value: secondsNanosValue(seconds, nanos), typeName: "google.protobuf.Duration" };
  },
  "google.protobuf.FieldMask": (bytes) => {
    const paths: ProtoValue[] = [];
    for (const f of decodeMessage(bytes).fields) {
      if (f.number !== 1) continue;
      const reading = f.readings?.find((r) => r.kind === "string");
      if (reading && reading.kind === "string") paths.push({ kind: "string", value: reading.text });
    }
    const value: MessageValue = { fields: new Map([["paths", { kind: "list", value: paths } as ProtoValue]]), unknown: [] };
    return { kind: "message", value, typeName: "google.protobuf.FieldMask" };
  },
  "google.protobuf.Empty": () => ({
    kind: "message",
    value: { fields: new Map(), unknown: [] },
    typeName: "google.protobuf.Empty",
  }),
};

// Wrapper types all carry their payload in field 1.
for (const [name, scalar] of Object.entries(WRAPPER_TYPES)) {
  WELL_KNOWN_DECODERS[name] = (bytes: Uint8Array): ProtoValue => {
    const fields = decodeMessage(bytes).fields;
    const inner = fields.find((f) => f.number === 1);
    const decoded = inner ? readScalar(inner, scalar) : undefined;
    const value: MessageValue = {
      fields: new Map(decoded ? [["value", decoded]] : []),
      unknown: [],
    };
    return { kind: "message", value, typeName: name };
  };
}

const secondsNanosValue = (seconds: bigint, nanos: number): MessageValue => ({
  fields: new Map<string, ProtoValue>([
    ["seconds", { kind: "int", value: seconds, type: "int64" }],
    ["nanos", { kind: "int", value: BigInt(nanos), type: "int32" }],
  ]),
  unknown: [],
});

// ---------------------------------------------------------------------------
// The canonical JSON mapping
// ---------------------------------------------------------------------------

/**
 * Fractional seconds with 0, 3, 6 or 9 digits and never any other number.
 *
 * The specification allows exactly those four widths, and the implementation
 * picks the shortest that loses nothing. Verified against the conformance
 * implementation: 0 nanos gives no fraction, 500000000 gives `.500` rather than
 * `.5`, and 123456789 gives all nine.
 */
const fractional = (nanos: number): string => {
  const abs = Math.abs(nanos);
  if (abs === 0) return "";
  const nine = String(abs).padStart(9, "0");
  if (abs % 1_000_000 === 0) return "." + nine.slice(0, 3);
  if (abs % 1_000 === 0) return "." + nine.slice(0, 6);
  return "." + nine;
};

/** RFC 3339 in UTC, which is the only form the mapping emits. */
export const timestampToJson = (seconds: bigint, nanos: number): string => {
  const ms = Number(seconds) * 1000;
  const date = new Date(ms);
  if (!Number.isFinite(ms) || Number.isNaN(date.getTime())) {
    return `${seconds}s (outside the range a timestamp can express)`;
  }
  const iso = date.toISOString();
  return `${iso.slice(0, 19)}${fractional(nanos)}Z`;
};

/** `3.500s`, `-3.500s`, `10s`. The sign is on both seconds and nanos. */
export const durationToJson = (seconds: bigint, nanos: number): string => {
  const negative = seconds < 0n || nanos < 0;
  const abs = seconds < 0n ? -seconds : seconds;
  return `${negative ? "-" : ""}${abs}${fractional(nanos)}s`;
};

const numberToJson = (value: number): unknown => {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Infinity";
  if (value === -Infinity) return "-Infinity";
  // Negative zero emits as 0. Confirmed against the conformance implementation.
  if (Object.is(value, -0)) return 0;
  return value;
};

/** Is this value the type's default, and therefore omitted? */
const isDefault = (value: ProtoValue): boolean => {
  switch (value.kind) {
    case "int":
      return value.value === 0n;
    case "double":
      // `Object.is`, not `===`. Negative zero has distinct bits, so a writer
      // that emitted it meant it, and the reference implementation emits the
      // field (formatted as `0`) rather than omitting it. `-0 === 0` is true,
      // so `===` here silently swallowed the field.
      return Object.is(value.value, 0);
    case "bool":
      return value.value === false;
    case "string":
      return value.value === "";
    case "bytes":
      return value.value.length === 0;
    case "enum":
      return value.value === 0;
    case "list":
      return value.value.length === 0;
    case "map":
      return value.value.length === 0;
    case "message":
      return false;
  }
};

const enumNameFor = (parse: ProtoParse, enumName: string, number: number): unknown => {
  const node = parse.symbols.enums.get(enumName);
  const match = node?.values.find((v) => v.number === number);
  // An unrecognised value keeps its number, which is what the mapping requires
  // and what makes open enums survivable across versions.
  return match ? match.name : number;
};

const valueToJson = (value: ProtoValue, parse: ProtoParse): unknown => {
  switch (value.kind) {
    case "int":
      // The rule the pages exist to teach: 64-bit becomes a quoted string.
      return SIXTY_FOUR_BIT.has(value.type) ? String(value.value) : Number(value.value);
    case "double":
      return numberToJson(value.value);
    case "bool":
      return value.value;
    case "string":
      return value.value;
    case "bytes":
      return toBase64(value.value);
    case "enum":
      return enumNameFor(parse, value.enumName, value.value);
    case "list":
      return value.value.map((v) => valueToJson(v, parse));
    case "map": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of value.value) {
        // Map keys are always strings in JSON, whatever they are on the wire.
        const key = k.kind === "string" ? k.value : String(valueToJson(k, parse));
        out[key] = valueToJson(v, parse);
      }
      return out;
    }
    case "message":
      return messageToJson(value, parse);
  }
};

const messageToJson = (value: Extract<ProtoValue, { kind: "message" }>, parse: ProtoParse): unknown => {
  const known = wellKnownName(value.typeName);

  if (known === "google.protobuf.Timestamp") {
    const s = value.value.fields.get("seconds");
    const n = value.value.fields.get("nanos");
    return timestampToJson(
      s && s.kind === "int" ? s.value : 0n,
      n && n.kind === "int" ? Number(n.value) : 0,
    );
  }
  if (known === "google.protobuf.Duration") {
    const s = value.value.fields.get("seconds");
    const n = value.value.fields.get("nanos");
    return durationToJson(
      s && s.kind === "int" ? s.value : 0n,
      n && n.kind === "int" ? Number(n.value) : 0,
    );
  }
  if (known === "google.protobuf.FieldMask") {
    const paths = value.value.fields.get("paths");
    if (!paths || paths.kind !== "list") return "";
    // Comma-joined AND camel-cased. `c_d` becomes `cD`, which is the part
    // nobody expects and which a hand-written mask therefore gets wrong.
    return paths.value.map((p) => (p.kind === "string" ? toJsonName(p.value) : "")).join(",");
  }
  if (WRAPPER_TYPES[known]) {
    // A wrapper collapses to its bare value, and appears even when that value
    // is the zero: having presence is the entire reason a wrapper exists.
    const inner = value.value.fields.get("value");
    if (!inner) return WRAPPER_DEFAULT_JSON[known] ?? null;
    return valueToJson(inner, parse);
  }

  const message = findMessage(parse, value.typeName);
  const out: Record<string, unknown> = {};

  for (const [name, field] of value.value.fields) {
    const declared = message?.fields.find((f) => f.name === name);
    const jsonName = declared ? declared.jsonName : toJsonName(name);

    // Omission rules. A default value is omitted UNLESS the field has presence:
    // `optional`, a oneof member, or a message field.
    const hasPresence =
      declared !== undefined &&
      (declared.proto3Optional || declared.oneof !== undefined || field.kind === "message");
    if (!hasPresence && isDefault(field)) continue;

    out[jsonName] = valueToJson(field, parse);
  }

  return out;
};

const WRAPPER_DEFAULT_JSON: Record<string, unknown> = {
  "google.protobuf.DoubleValue": 0,
  "google.protobuf.FloatValue": 0,
  "google.protobuf.Int64Value": "0",
  "google.protobuf.UInt64Value": "0",
  "google.protobuf.Int32Value": 0,
  "google.protobuf.UInt32Value": 0,
  "google.protobuf.BoolValue": false,
  "google.protobuf.StringValue": "",
  "google.protobuf.BytesValue": "",
};

/** The canonical proto3 JSON for a decoded message. */
export const toCanonicalJson = (
  value: MessageValue,
  message: ProtoMessage,
  parse: ProtoParse,
): unknown => messageToJson({ kind: "message", value, typeName: message.fullName }, parse);

// ---------------------------------------------------------------------------
// The other direction, and what it is really for
// ---------------------------------------------------------------------------

export interface JsonReadResult {
  /** The document rewritten into canonical form. */
  canonical: unknown;
  /** Every place the input differed from what the mapping requires. */
  findings: Finding[];
}

/**
 * Read a JSON document against a schema, accepting the forms people actually
 * write and reporting each one that the canonical mapping would not produce.
 *
 * The point is not to be lenient for its own sake. It is that somebody hand-
 * writing a document for `kafka-json-schema-console-producer`, or comparing what
 * their service emits against what a Java service emits, needs to be told
 * exactly which of their fields will not round-trip and why.
 */
export const fromJsonDocument = (
  input: unknown,
  message: ProtoMessage,
  parse: ProtoParse,
): JsonReadResult => {
  const findings: Finding[] = [];
  const canonical = readObject(input, message, parse, findings, message.fullName);
  return { canonical, findings };
};

const readObject = (
  input: unknown,
  message: ProtoMessage,
  parse: ProtoParse,
  findings: Finding[],
  path: string,
): unknown => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    findings.push(finding(
      "PJ010", "high", "validity",
      `\`${path}\` should be a JSON object`,
      path,
      `A protobuf message maps to a JSON object. Found ${input === null ? "null" : Array.isArray(input) ? "an array" : typeof input}.`,
      "Wrap the value in an object whose keys are the field names.",
    ));
    return {};
  }

  const out: Record<string, unknown> = {};
  const source = input as Record<string, unknown>;

  for (const [key, raw] of Object.entries(source)) {
    // Both the JSON name and the original proto name are accepted, which is what
    // the specification requires of a parser. Only one is what it emits.
    const byJson = message.fields.find((f) => f.jsonName === key);
    const byProto = message.fields.find((f) => f.name === key);
    const declared = byJson ?? byProto;

    if (!declared) {
      findings.push(finding(
        "PJ011", "medium", "validity",
        `\`${key}\` is not a field of \`${message.name}\``,
        `${path}.${key}`,
        "The canonical mapping rejects an unknown field by default, and most parsers follow it unless explicitly told to ignore unknowns.",
        `Remove \`${key}\`, or check it against the schema: field names are case-sensitive.`,
      ));
      continue;
    }

    if (!byJson && byProto && byProto.jsonName !== key) {
      findings.push(finding(
        "PJ012", "low", "validity",
        `\`${key}\` is accepted but is not what the mapping emits`,
        `${path}.${declared.name}`,
        `A parser accepts the original proto field name, but the canonical form is \`${declared.jsonName}\`. A document written with proto names round-trips into a document with JSON names, so a byte comparison of the two will not match.`,
        `Write \`${declared.jsonName}\` if the document is meant to match what a producer emits.`,
      ));
    }

    if (SIXTY_FOUR_BIT.has(declared.typeName) && typeof raw === "number") {
      findings.push(finding(
        "PJ013", "high", "reliability",
        `\`${declared.jsonName}\` is a 64-bit integer written as a JSON number`,
        `${path}.${declared.name}`,
        `The mapping quotes 64-bit integers because a JSON number is an IEEE 754 double, which loses precision above 2^53. ${Number.isSafeInteger(raw) ? "This particular value survives, but the next one past 9007199254740991 will not." : "This value is already past the safe range and has been rounded."}`,
        `Write \`"${declared.jsonName}": "${raw}"\` as a quoted string.`,
      ));
    }

    if (UNSIGNED.has(declared.typeName) && typeof raw === "number" && raw < 0) {
      findings.push(finding(
        "PJ014", "high", "validity",
        `\`${declared.jsonName}\` is unsigned but holds ${raw}`,
        `${path}.${declared.name}`,
        `\`${declared.typeName}\` cannot carry a negative value.`,
        "Use a signed type, or correct the value.",
      ));
    }

    out[declared.jsonName] = raw;
  }

  // Fields present in the schema and absent from the document read as their
  // default, which is worth stating only where it changes an answer.
  for (const declared of message.fields) {
    if (declared.jsonName in out) continue;
    if (declared.proto3Optional || declared.oneof) continue;
    if (isScalar(declared.typeName) && declared.label !== "repeated") {
      // Silent by design: naming every absent field would bury the real findings.
      continue;
    }
  }

  return out;
};

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/** Stable JSON text, two-space indented, for the output panel. */
export const formatJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** Every message a page can offer as the decode target. */
export const decodableMessages = (parse: ProtoParse): ProtoMessage[] =>
  allMessages(parse.file).filter((m) => !m.isGroup);
