// `.proto` to an Avro schema, and an honest account of what does not survive.
//
// ## Why this is the interesting half of the conversion
//
// Both formats describe records of typed fields, so the easy 80% maps straight
// across and is not why anybody needs a page. The reason to build this is the
// part that does **not** map, because a converter that silently picks something
// plausible produces a schema the registry accepts and the data does not fit.
//
// The genuine mismatches, every one of which is reported rather than papered
// over:
//
//   - **`uint64` and `fixed64` have no Avro type.** Avro's `long` is signed
//     64-bit, so every value above 2^63 - 1 is unrepresentable. There is no
//     widening available: Avro has no unsigned types and no int128.
//   - **`uint32` and `fixed32` do not fit Avro's `int`**, which is signed
//     32-bit, so they widen to `long`. That is lossless but changes the
//     generated Java type from `int` to `long`.
//   - **Avro enums have no numbers.** A protobuf enum is a name-to-number
//     mapping and the number is what is on the wire; an Avro enum is an ordered
//     list of symbols and the ORDINAL is what is on the wire. They coincide only
//     when the protobuf numbers happen to be 0, 1, 2, ... in declaration order.
//   - **Avro enum symbols must be valid names**, so a protobuf value that is not
//     `[A-Za-z_][A-Za-z0-9_]*` cannot be one.
//   - **proto3 has no presence for singular scalars**, so "absent" and "zero"
//     are the same thing and there is nothing to map a nullable union onto. The
//     conversion gives them an Avro default instead, which is the closest true
//     statement.
//   - **`google.protobuf.Timestamp` carries nanoseconds.** Avro's finest
//     timestamp logical type is micros, so the conversion loses three digits.
//   - **`google.protobuf.Duration` has no Avro counterpart.** Avro's `duration`
//     is a 12-byte fixed of months, days and milliseconds, which cannot express
//     a signed seconds-plus-nanos span at all.
//   - **A `map` with a non-string key is not an Avro map**, because Avro map
//     keys are always strings. It becomes an array of key/value records.
//
// ## The output is checked by our own Avro parser
//
// Every schema this produces is run back through `parseAvroSchema` before it is
// returned, which is the same rule every generator on this site follows: the
// output passes an analyzer already published here, or the generator is wrong.
// That is what catches a namespace this builds that Avro will not accept.

import type { Finding } from "./findings";
import { parseAvroSchema } from "./avro-schema";
import {
  allMessages,
  isScalar,
  resolveTypeName,
  wellKnownName,
  WRAPPER_TYPES,
  type ProtoEnum,
  type ProtoField,
  type ProtoMessage,
  type ProtoParse,
  type ScalarType,
} from "./protobuf-schema";

// ---------------------------------------------------------------------------
// The scalar mapping
// ---------------------------------------------------------------------------

/** Avro type for each protobuf scalar, and `undefined` where none exists. */
const SCALAR_MAP: Record<ScalarType, string | undefined> = {
  double: "double",
  float: "float",
  int32: "int",
  sint32: "int",
  sfixed32: "int",
  int64: "long",
  sint64: "long",
  sfixed64: "long",
  // Signed 32-bit `int` cannot hold the top half of a uint32, so it widens.
  uint32: "long",
  fixed32: "long",
  // Nothing in Avro holds an unsigned 64-bit value.
  uint64: undefined,
  fixed64: undefined,
  bool: "boolean",
  string: "string",
  bytes: "bytes",
};

/** The Avro default for a proto3 singular field of each type. */
const SCALAR_DEFAULT: Record<string, unknown> = {
  double: 0,
  float: 0,
  int: 0,
  long: 0,
  boolean: false,
  string: "",
  bytes: "",
};


export interface AvroConversion {
  /** The Avro schema, or undefined when the input did not convert at all. */
  schema?: unknown;
  findings: Finding[];
}

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  line?: number,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line });

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

interface Context {
  parse: ProtoParse;
  findings: Finding[];
  /** Fullnames already emitted, so a second reference is a name rather than a
   *  second definition. Avro requires exactly one definition per name, and a
   *  recursive message is only representable this way. */
  defined: Set<string>;
  namespace: string;
}

/** Avro namespace for a protobuf fullname. */
const namespaceOf = (fullName: string): string => {
  const cut = fullName.lastIndexOf(".");
  return cut === -1 ? "" : fullName.slice(0, cut);
};

const shortName = (fullName: string): string => {
  const cut = fullName.lastIndexOf(".");
  return cut === -1 ? fullName : fullName.slice(cut + 1);
};

/**
 * Convert one message and everything it reaches.
 *
 * `root` becomes the top-level record. Nested and referenced types are emitted
 * inline at their first use, which is how Avro expects them.
 */
export const protoToAvro = (parse: ProtoParse, root: ProtoMessage): AvroConversion => {
  const ctx: Context = {
    parse,
    findings: [],
    defined: new Set(),
    namespace: parse.file.package,
  };

  const schema = convertMessage(root, ctx);

  // Every generator here checks its own output through an analyzer already on
  // this site. A namespace or a symbol this builds that Avro will not accept is
  // a bug in the conversion, and this is what catches it.
  const verified = parseAvroSchema(JSON.stringify(schema));
  if (!verified.ok) {
    ctx.findings.push(finding(
      "PA000", "critical", "validity",
      "The converted schema is not valid Avro",
      root.fullName,
      `The conversion produced something our own Avro parser rejects: ${verified.error.message}. That is a defect in this tool rather than in your .proto, and the output below should not be trusted.`,
      "Please report the .proto that produced this.",
    ));
  }

  return { schema, findings: ctx.findings };
};

const convertMessage = (message: ProtoMessage, ctx: Context): unknown => {
  if (ctx.defined.has(message.fullName)) return message.fullName;
  ctx.defined.add(message.fullName);

  const fields: unknown[] = [];
  const handledOneofs = new Set<string>();

  for (const field of message.fields) {
    if (field.oneof) {
      if (handledOneofs.has(field.oneof)) continue;
      handledOneofs.add(field.oneof);
      fields.push(convertOneof(message, field.oneof, ctx));
      continue;
    }
    const converted = convertField(message, field, ctx);
    if (converted) fields.push(converted);
  }

  const namespace = namespaceOf(message.fullName);
  return {
    type: "record",
    name: shortName(message.fullName),
    ...(namespace === "" ? {} : { namespace }),
    fields,
  };
};

/**
 * A oneof becomes one Avro field holding a union of its members, plus `null`.
 *
 * This is the closest true mapping and it is still lossy in one direction: Avro
 * unions are resolved by TYPE, so two oneof members with the same protobuf type
 * collapse into one branch and which of them was set is no longer recoverable.
 * That is reported rather than silently accepted.
 */
const convertOneof = (message: ProtoMessage, oneofName: string, ctx: Context): unknown => {
  const members = message.fields.filter((f) => f.oneof === oneofName);
  const branches: unknown[] = ["null"];
  const seen = new Map<string, string>();

  for (const member of members) {
    const raw = avroTypeFor(message, member, ctx);
    if (raw === undefined) continue;
    // A wrapper member is already `["null", T]`, and a union inside a union is
    // not legal Avro. Take its branches rather than the union itself: `null` is
    // already the first branch of the oneof.
    const types = Array.isArray(raw) ? raw.filter((b) => b !== "null") : [raw];
    for (const type of types) {
    const key = typeof type === "string" ? type : JSON.stringify(type);
    const clash = seen.get(key);
    if (clash !== undefined) {
      ctx.findings.push(finding(
        "PA010", "high", "reliability",
        `\`${member.name}\` and \`${clash}\` collapse into one union branch`,
        `${message.fullName}.${oneofName}`,
        `An Avro union is resolved by type, and both of these map to the same Avro type. A reader can tell that the oneof was set but not which member was set, which the protobuf form does record.`,
        `Wrap one of them in its own record so the branches differ, or carry the oneof's case as a separate enum field.`,
        member.pos.line,
      ));
      continue;
    }
    seen.set(key, member.name);
    branches.push(type);
    }
  }

  return { name: oneofName, type: branches, default: null, doc: `oneof ${oneofName}` };
};

const convertField = (message: ProtoMessage, field: ProtoField, ctx: Context): unknown | undefined => {
  const where = `${message.fullName}.${field.name}`;

  // Maps.
  if (field.map) {
    const valueType = avroTypeForName(message, field.map.valueType, field, ctx);
    if (valueType === undefined) return undefined;

    if (field.map.keyType === "string") {
      return { name: field.name, type: { type: "map", values: valueType }, default: {} };
    }

    // Avro map keys are always strings, so any other key type has to become an
    // array of pairs. Stated rather than silently stringified, because a reader
    // expecting a map will not find one.
    ctx.findings.push(finding(
      "PA011", "medium", "reliability",
      `\`${field.name}\` has a \`${field.map.keyType}\` key, which an Avro map cannot hold`,
      where,
      "Avro map keys are always strings. A protobuf map with any other key type has to become an array of key/value records, which is a different shape for every consumer.",
      `Change the key of \`${field.name}\` to \`string\`, or expect an array of records on the Avro side.`,
      field.pos.line,
    ));

    const keyType = avroTypeForName(message, field.map.keyType, field, ctx);
    return {
      name: field.name,
      type: {
        type: "array",
        items: {
          type: "record",
          name: `${shortName(message.fullName)}_${field.name}_entry`,
          fields: [
            { name: "key", type: keyType ?? "string" },
            { name: "value", type: valueType },
          ],
        },
      },
      default: [],
    };
  }

  const type = avroTypeFor(message, field, ctx);
  if (type === undefined) return undefined;

  if (field.label === "repeated") {
    return { name: field.name, type: { type: "array", items: type }, default: [] };
  }

  // Presence decides whether this is a nullable union or a plain field with a
  // default, and getting that wrong is the whole point of the presence lint in
  // `protobuf-schema.ts`.
  // `proto3Optional` is deliberately NOT tested here: the parser sets
  // `label = "optional"` for it as well, so naming both was redundant and a
  // mutation removing the first half changed nothing. One condition, one
  // meaning.
  const hasPresence =
    field.label === "optional" ||
    (!isScalar(field.typeName) && !isEnum(message, field, ctx));

  if (hasPresence) {
    return { name: field.name, type: nullable(type), default: null };
  }

  if (ctx.parse.file.syntax === "proto3" && isScalar(field.typeName)) {
    ctx.findings.push(finding(
      "PA012", "medium", "reliability",
      `\`${field.name}\` becomes a defaulted field, not a nullable one`,
      where,
      "A singular proto3 scalar has no presence: absent and zero are the same thing on the wire. There is nothing to map a nullable union onto, so it becomes a plain Avro field with the type's default. A consumer cannot recover the distinction because the protobuf side never had it.",
      `Add \`optional\` to \`${field.name}\` in the .proto if the difference matters, then convert again to get \`["null", ...]\`.`,
      field.pos.line,
    ));
  }

  const defaultValue = typeof type === "string" ? SCALAR_DEFAULT[type] : undefined;
  const enumNode = isEnum(message, field, ctx);
  if (enumNode) {
    // An Avro enum's default must be one of its symbols. The protobuf zero
    // value is the right one, and proto3 guarantees there is one.
    const zero = enumNode.values.find((v) => v.number === 0);
    return {
      name: field.name,
      type,
      ...(zero ? { default: zero.name } : {}),
    };
  }

  return { name: field.name, type, ...(defaultValue === undefined ? {} : { default: defaultValue }) };
};

/**
 * `["null", type]`, FLATTENED.
 *
 * Avro refuses a union that immediately contains another union, and the wrapper
 * types already return one: `google.protobuf.StringValue` maps to
 * `["null", "string"]` because having presence is its entire purpose. Wrapping
 * that again produced `["null", ["null", "string"]]`, which our own Avro parser
 * rejected through the converter's self check.
 *
 * This is the same defect the JSON Schema to Avro converter shipped with and had
 * to fix, for the same reason: the wrapping step did not ask whether the thing
 * it was wrapping was already a union.
 */
const nullable = (type: unknown): unknown[] => {
  if (Array.isArray(type)) {
    const branches = type.filter((b) => b !== "null");
    return ["null", ...branches];
  }
  return ["null", type];
};

const isEnum = (message: ProtoMessage, field: ProtoField, ctx: Context): ProtoEnum | undefined => {
  if (isScalar(field.typeName)) return undefined;
  const resolved = resolveTypeName(field.typeName, message.fullName, ctx.parse.symbols);
  if (resolved.ok && resolved.kind === "enum") return ctx.parse.symbols.enums.get(resolved.fullName);
  return undefined;
};

const avroTypeFor = (message: ProtoMessage, field: ProtoField, ctx: Context): unknown | undefined =>
  avroTypeForName(message, field.typeName, field, ctx);

const avroTypeForName = (
  message: ProtoMessage,
  typeName: string,
  field: ProtoField,
  ctx: Context,
): unknown | undefined => {
  const where = `${message.fullName}.${field.name}`;

  if (isScalar(typeName)) {
    const mapped = SCALAR_MAP[typeName];
    if (mapped === undefined) {
      ctx.findings.push(finding(
        "PA001", "high", "reliability",
        `\`${typeName}\` has no Avro equivalent`,
        where,
        `Avro's \`long\` is signed 64-bit, so it cannot hold a \`${typeName}\` above 2^63 - 1. Avro has no unsigned types and nothing wider, so there is no lossless choice available.`,
        `Use \`long\` and accept that values above 9223372036854775807 wrap, or change \`${field.name}\` to \`int64\` in the .proto if the full unsigned range was never used.`,
        field.pos.line,
      ));
      return "long";
    }
    if ((typeName === "uint32" || typeName === "fixed32") && mapped === "long") {
      ctx.findings.push(finding(
        "PA002", "low", "reliability",
        `\`${field.name}\` widens from \`${typeName}\` to Avro \`long\``,
        where,
        "Avro's `int` is signed 32-bit, so the top half of an unsigned 32-bit range does not fit. Widening to `long` is lossless, and it changes the generated Java accessor from `int` to `long`.",
        "No action needed unless a downstream consumer pins the narrower type.",
        field.pos.line,
      ));
    }
    return mapped;
  }

  // Well-known types.
  const known = wellKnownName(typeName);
  if (known === "google.protobuf.Timestamp") {
    ctx.findings.push(finding(
      "PA003", "medium", "reliability",
      `\`${field.name}\` loses nanosecond precision`,
      where,
      "`google.protobuf.Timestamp` carries seconds plus nanoseconds. Avro's finest timestamp logical type is microseconds, so the last three digits are dropped.",
      "If nanosecond precision matters, carry the value as a record of `seconds` and `nanos` rather than as a logical type.",
      field.pos.line,
    ));
    return { type: "long", logicalType: "timestamp-micros" };
  }
  if (known === "google.protobuf.Duration") {
    ctx.findings.push(finding(
      "PA004", "high", "reliability",
      `\`google.protobuf.Duration\` has no Avro equivalent`,
      where,
      "Avro's `duration` logical type is a 12-byte fixed holding months, days and milliseconds. It cannot express a signed span of seconds plus nanoseconds, and it is not a superset either.",
      `\`${field.name}\` is converted to a record of \`seconds\` and \`nanos\`, which is lossless. Change it only if a consumer needs Avro's own duration.`,
      field.pos.line,
    ));
    return {
      type: "record",
      name: "Duration",
      namespace: "google.protobuf",
      fields: [
        { name: "seconds", type: "long", default: 0 },
        { name: "nanos", type: "int", default: 0 },
      ],
    };
  }
  if (WRAPPER_TYPES[known]) {
    const inner = SCALAR_MAP[WRAPPER_TYPES[known]!];
    // A wrapper exists to have presence, so it becomes a nullable union, which
    // is the one well-known type that maps onto Avro exactly.
    return ["null", inner ?? "long"];
  }
  if (known === "google.protobuf.Empty") {
    return { type: "record", name: "Empty", namespace: "google.protobuf", fields: [] };
  }
  if (known.startsWith("google.protobuf.")) {
    ctx.findings.push(finding(
      "PA005", "high", "reliability",
      `\`${known}\` is converted to a string`,
      where,
      `\`${known}\` has no structural counterpart in Avro. \`Struct\`, \`Value\` and \`Any\` are all dynamically typed, and Avro is not.`,
      `Carry \`${field.name}\` as a JSON string on the Avro side, which is what this conversion assumes, or model the shape explicitly.`,
      field.pos.line,
    ));
    return "string";
  }

  const resolved = resolveTypeName(typeName, message.fullName, ctx.parse.symbols);
  if (!resolved.ok) {
    ctx.findings.push(finding(
      "PA006", "critical", "validity",
      `Type \`${typeName}\` is not defined in this file`,
      where,
      "The conversion cannot produce a schema for a type it cannot see. This page reads one .proto at a time.",
      `Paste the definition of \`${typeName}\` into the same document.`,
      field.pos.line,
    ));
    return undefined;
  }

  if (resolved.kind === "enum") {
    const node = ctx.parse.symbols.enums.get(resolved.fullName)!;
    return convertEnum(node, ctx, where, field);
  }

  const nested = ctx.parse.symbols.messages.get(resolved.fullName)!;
  return convertMessage(nested, ctx);
};

const convertEnum = (node: ProtoEnum, ctx: Context, where: string, field: ProtoField): unknown => {
  if (ctx.defined.has(node.fullName)) return node.fullName;
  ctx.defined.add(node.fullName);

  // There is deliberately no "is this a legal Avro symbol" check here.
  //
  // An Avro name must match `[A-Za-z_][A-Za-z0-9_]*`, and that is the SAME
  // grammar the tokenizer in `protobuf-schema.ts` enforces for an identifier, so
  // every enum value that reached this point already satisfies it. A check would
  // be unreachable, and unreachable validation reads as coverage in exactly the
  // way an assertion that cannot fail does. One was written here and removed
  // after a mutation deleting it changed nothing, which is the correct verdict.
  const symbols: string[] = [];
  for (const value of node.values) {
    if (symbols.includes(value.name)) continue;
    symbols.push(value.name);
  }

  // The ordinal problem. Avro enums carry no numbers: the position in the
  // symbol list is what goes on the wire. Protobuf enums carry explicit
  // numbers, and the two agree only when the numbers happen to be 0, 1, 2, ...
  // in declaration order. Anything else silently renumbers.
  const dense = node.values.every((v, i) => v.number === i);
  if (!dense) {
    ctx.findings.push(finding(
      "PA008", "high", "reliability",
      `Enum \`${node.name}\` renumbers on the way to Avro`,
      where,
      `An Avro enum has no numbers: the ORDINAL of each symbol is what is encoded. \`${node.name}\` uses ${node.values.map((v) => `${v.name}=${v.number}`).join(", ")}, which is not 0, 1, 2 in order, so every symbol after the first gap changes value.`,
      "Keep the protobuf numbers dense and in order if the two encodings have to agree, or carry the enum as a string on the Avro side.",
      node.pos.line,
    ));
  }

  if (node.allowAlias && new Set(node.values.map((v) => v.number)).size !== node.values.length) {
    ctx.findings.push(finding(
      "PA009", "medium", "reliability",
      `Enum \`${node.name}\` has aliases, which Avro cannot express`,
      where,
      "Two protobuf enum values sharing a number are aliases. Avro symbols are distinct by position, so the aliases become separate symbols with different ordinals and stop being equal.",
      "Drop the aliases before converting, or accept that they are distinct values on the Avro side.",
      node.pos.line,
    ));
  }

  const namespace = namespaceOf(node.fullName);
  const zero = node.values.find((v) => v.number === 0);
  return {
    type: "enum",
    name: shortName(node.fullName),
    ...(namespace === "" ? {} : { namespace }),
    symbols: symbols.length > 0 ? symbols : ["UNKNOWN"],
    ...(zero && symbols.includes(zero.name) ? { default: zero.name } : {}),
  };
};

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/** Every message a page can offer as the conversion root. */
export const convertibleMessages = (parse: ProtoParse): ProtoMessage[] =>
  allMessages(parse.file).filter((m) => !m.isGroup);

export const formatAvro = (schema: unknown): string => JSON.stringify(schema, null, 2);
