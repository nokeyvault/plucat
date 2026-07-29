// The workbench half of the protobuf tools: three analyzers over the four pure
// modules beside this one.
//
// Split the way `avro-analyze.ts` is split from `avro-schema.ts`, and for the
// same reason: the wire format, the schema model, the JSON mapping and the Avro
// conversion are each checked against an external authority and have no idea a
// page exists, and everything that turns one of them into a verdict and a list
// of findings lives here.
//
// The three:
//
//   analyzeProtobufBinary   what these bytes say, with or without a .proto
//   analyzeProtobufJson     the canonical JSON, and what a hand-written
//                            document gets wrong about it
//   analyzeProtobufAvro     the Avro schema, and everything that did not survive

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseBytes, readWireHeader } from "./confluent-wire";
import { parseJson } from "./json-lint";
import {
  findMessage,
  lintProto,
  messageNames,
  parseProto,
  validateProto,
  type ProtoMessage,
  type ProtoParse,
} from "./protobuf-schema";
import {
  decodeMessage,
  fixed32Readings,
  fixed64Readings,
  toHex,
  varintReadings,
  WIRE_LEN,
  WIRE_TYPE_CANDIDATES,
  WIRE_TYPE_NAME,
  WIRE_VARINT,
  type LenReading,
  type WireField,
} from "./protobuf-wire";
import {
  decodeWithSchema,
  formatJson,
  fromJsonDocument,
  toCanonicalJson,
} from "./protobuf-json";
import { formatAvro, protoToAvro } from "./protobuf-to-avro";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const finding = (
  id: string,
  severity: Severity,
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  line?: number,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line, evidence });

/** A failing verdict for a `.proto` that did not parse, with its position. */
const schemaFailure = (
  error: { message: string; line: number; column: number },
  source: string,
): AnalysisResult => ({
  verdict: {
    ok: false,
    title: "That is not a valid .proto file",
    detail: error.message,
    line: error.line,
    column: error.column,
    excerpt: buildProtoExcerpt(source, error.line, error.column),
  },
  findings: [],
});

const buildProtoExcerpt = (src: string, line: number, column: number): string => {
  const lines = src.split("\n");
  const first = Math.max(1, line - 2);
  const last = Math.min(lines.length, line + 2);
  const gutter = String(last).length;
  const out: string[] = [];
  for (let n = first; n <= last; n++) {
    const text = (lines[n - 1] ?? "").replace(/\t/g, "    ");
    out.push(`${String(n).padStart(gutter)} | ${text}`);
    if (n === line && column > 0) {
      const before = (lines[n - 1] ?? "").slice(0, column - 1).replace(/\t/g, "    ");
      out.push(`${" ".repeat(gutter)} | ${" ".repeat(before.length)}^`);
    }
  }
  return out.join("\n");
};

/**
 * Pick the message to work on. An explicit choice wins; otherwise the first
 * top-level message, which is what a single-message file makes obvious and what
 * a multi-message file has to be told.
 */
const pickMessage = (
  parse: ProtoParse,
  requested: string,
): { message?: ProtoMessage; finding?: Finding } => {
  const names = messageNames(parse);
  if (names.length === 0) {
    return {
      finding: finding(
        "PX001", "critical", "validity",
        "This .proto defines no messages",
        "(file)",
        "There is nothing to decode against. A file of only enums, options or services has no message to read bytes as.",
        "Paste a .proto containing the message these bytes were written as.",
      ),
    };
  }

  if (requested !== "") {
    const found = findMessage(parse, requested);
    if (found) return { message: found };
    return {
      message: findMessage(parse, names[0]!),
      finding: finding(
        "PX002", "medium", "validity",
        `No message called \`${requested}\``,
        requested,
        `This file defines ${names.map((n) => `\`${n}\``).join(", ")}. The first one was used instead.`,
        `Pick one of the messages this file actually defines.`,
      ),
    };
  }

  const topLevel = parse.file.messages[0];
  const message = topLevel ? findMessage(parse, topLevel.fullName) : findMessage(parse, names[0]!);
  const extra =
    names.length > 1
      ? finding(
          "PX003", "info", "validity",
          `Decoded as \`${message!.fullName}\`, the first message in the file`,
          message!.fullName,
          `This file defines ${names.length} messages and nothing in the bytes says which one they are. Protobuf payloads are not self-describing at the message level.`,
          "Pick the right message above if this is not it.",
        )
      : undefined;
  return { message, finding: extra };
};

/** Parse a `.proto` and fold its own validation into the finding list. */
const readSchema = (
  source: string,
): { parse?: ProtoParse; failure?: AnalysisResult; findings: Finding[] } => {
  const parsed = parseProto(source);
  if (!parsed.ok) return { failure: schemaFailure(parsed.error, source), findings: [] };

  const problems = validateProto(parsed);
  const fatal = problems.filter((f) => f.severity === "critical");
  if (fatal.length > 0) {
    return {
      failure: {
        verdict: {
          ok: false,
          title: `This .proto will not compile: ${fatal.length} problem${fatal.length === 1 ? "" : "s"}`,
          detail: `${fatal[0]!.title}. Everything protoc refuses is listed below. The schema was not used, because a schema that does not compile cannot be trusted to describe anything.`,
          line: fatal[0]!.line,
        },
        findings: problems,
      },
      findings: [],
    };
  }

  return { parse: parsed, findings: problems };
};

// ---------------------------------------------------------------------------
// 1. The binary decoder
// ---------------------------------------------------------------------------

export interface BinaryInput {
  payload: string;
  /** Optional. With no schema the decode is structural, which is the point. */
  schema: string;
  messageName: string;
  stripWireHeader: "auto" | "always" | "never";
}

/**
 * Decode a protobuf payload, with a schema when there is one and without when
 * there is not.
 *
 * The schemaless path is the reason this page is worth having. Protobuf's wire
 * format carries a field number and a wire type per field, so a payload can
 * always be walked structurally. What it does not carry is the declared type,
 * and wire type 2 is shared by string, bytes, embedded message and packed
 * repeated, so those readings are genuinely indistinguishable. Every one is
 * shown rather than one being guessed at.
 */
export const analyzeProtobufBinary = (input: BinaryInput): AnalysisResult => {
  const parsedBytes = parseBytes(input.payload);
  if (!parsedBytes.ok) {
    return { verdict: { ok: false, title: parsedBytes.title, detail: parsedBytes.detail }, findings: [] };
  }

  const findings: Finding[] = [];
  let bytes = parsedBytes.bytes;
  let headerNote = "";

  // Confluent's header, and the message-index array that follows it for
  // protobuf. This is the trap: the payload starts at 5 for Avro and JSON
  // Schema and at 5 plus the index array for protobuf, so reading a protobuf
  // payload from byte 5 leaves the array in front of it.
  const header = readWireHeader(bytes);
  const looksFramed = header !== null && header.magic === 0x00;
  const strip = input.stripWireHeader === "always" || (input.stripWireHeader === "auto" && looksFramed);

  if (strip && header) {
    const indexLength = header.protobufIndexes?.length ?? 0;
    bytes = bytes.subarray(5 + indexLength);
    headerNote = `Confluent header removed: schema id ${header.schemaId}${
      header.protobufIndexes
        ? `, message index [${header.protobufIndexes.indexes.join(", ")}] over ${indexLength} byte${indexLength === 1 ? "" : "s"}`
        : ""
    }.`;
    findings.push(finding(
      "PX010", "info", "validity",
      `Confluent wire header removed, schema id ${header.schemaId}`,
      "(payload)",
      header.protobufIndexes
        ? `The protobuf serialiser writes a message-index array between the schema id and the payload, so the payload begins at byte ${5 + indexLength} rather than at byte 5. Reading from byte 5 is the usual cause of a decode that is garbage by a few bytes.`
        : "The magic byte and four-byte schema id were removed. No message-index array was found, which is what an Avro or JSON Schema payload looks like.",
      `Fetch the schema with: curl -s http://registry:8081/schemas/ids/${header.schemaId} | jq -r .schema`,
    ));
  }

  if (bytes.length === 0) {
    return {
      verdict: {
        ok: true,
        title: "An empty message",
        detail:
          "Zero bytes is a valid protobuf message with every field at its default. It is indistinguishable from a message whose fields were all set to their defaults, because proto3 does not write those.",
      },
      findings,
    };
  }

  const walk = decodeMessage(bytes);

  if (walk.fields.length === 0 && walk.truncated) {
    return {
      verdict: {
        ok: false,
        title: "These bytes are not a protobuf message at this offset",
        detail: `${walk.error?.message ?? "the walk failed at the first byte"}. If this payload came from Confluent's serialiser the header is still in front of it, and for protobuf that header is five bytes plus a message-index array.`,
      },
      findings,
      formatted: toHex(bytes.subarray(0, 64)),
      formattedLabel: "First bytes, hex",
      formattedApply: false,
    };
  }

  // Without a schema, report the structure and every ambiguity in it.
  if (input.schema.trim() === "") {
    findings.push(...structuralFindings(walk.fields, ""));
    return {
      verdict: {
        ok: !walk.truncated,
        title: walk.truncated
          ? `${walk.fields.length} field${walk.fields.length === 1 ? "" : "s"} read, then the walk stopped`
          : `${walk.fields.length} field${walk.fields.length === 1 ? "" : "s"}, structurally valid`,
        detail: walk.truncated
          ? `${walk.error?.message ?? "the buffer ended early"}. ${walk.remaining} byte${walk.remaining === 1 ? "" : "s"} were not read.`
          : `Every byte was consumed. ${headerNote} Field numbers and wire types come from the payload itself; the declared types do not, so a length-delimited field is shown with every reading it admits rather than one guess.`,
      },
      findings,
      formatted: renderStructure(walk.fields, 0),
      formattedLabel: "Structure, with no schema",
      formattedNote:
        "Wire type 2 is shared by string, bytes, embedded message and packed repeated. Where more than one reading fits, all of them are listed: the bytes do not choose between them.",
      formattedApply: false,
    };
  }

  // With a schema, decode properly.
  const schema = readSchema(input.schema);
  if (schema.failure) return { ...schema.failure, findings: [...findings, ...schema.failure.findings] };
  const parse = schema.parse!;
  findings.push(...schema.findings.filter((f) => f.severity !== "info"));

  const picked = pickMessage(parse, input.messageName);
  if (picked.finding) findings.push(picked.finding);
  if (!picked.message) {
    return { verdict: { ok: false, title: "Nothing to decode against", detail: "This .proto defines no messages." }, findings };
  }

  const decoded = decodeWithSchema(bytes, picked.message, parse);
  findings.push(...decoded.findings);

  if (decoded.value.unknown.length > 0) {
    findings.push(finding(
      "PX011", "medium", "reliability",
      `${decoded.value.unknown.length} field${decoded.value.unknown.length === 1 ? "" : "s"} on the wire that \`${picked.message.name}\` does not declare`,
      picked.message.fullName,
      `Field ${decoded.value.unknown.map((u) => u.number).join(", ")} ${decoded.value.unknown.length === 1 ? "is" : "are"} present in the bytes and absent from this schema. That is what a producer running ahead of this copy of the schema looks like, and protobuf preserves such fields rather than failing, which is what makes rolling upgrades survivable.`,
      "Check whether the schema has gained fields since this copy was taken.",
      undefined,
      decoded.value.unknown.map((u) => `field ${u.number}, ${WIRE_TYPE_NAME[u.wireType]}, ${u.value.length} bytes`).join("\n"),
    ));
  }

  const json = toCanonicalJson(decoded.value, picked.message, parse);

  return {
    verdict: {
      ok: !decoded.truncated,
      title: decoded.truncated
        ? `Decoded as ${picked.message.name}, then the buffer ran out`
        : `Decoded as ${picked.message.name}`,
      detail: decoded.truncated
        ? `${decoded.error ?? "the buffer ended early"}. What was read before the fault is below.`
        : `Every byte was consumed. ${headerNote} The output is the canonical proto3 JSON, which is what a Java service using JsonFormat emits: 64-bit integers as quoted strings, field names in lowerCamelCase, and default values omitted.`,
    },
    findings,
    formatted: formatJson(json),
    formattedLabel: "Canonical proto3 JSON",
    formattedNote:
      "Fields holding their default value are absent by design. A singular proto3 scalar has no presence, so absent and zero are the same thing.",
    formattedApply: false,
  };
};

/** Findings about a schemaless walk: the ambiguities and the oddities. */
const structuralFindings = (fields: WireField[], prefix: string): Finding[] => {
  const out: Finding[] = [];

  for (const field of fields) {
    const where = `${prefix}field ${field.number}`;

    if (field.nonCanonical) {
      out.push(finding(
        "PX020", "medium", "validity",
        `The varint at ${where} is longer than it needs to be`,
        where,
        "A padded varint reads correctly and no conformant writer produces one. It is much more often a sign that this offset is not a field boundary than that the data is unusual.",
        "Check that the payload starts where you think it does, header and message-index array included.",
      ));
    }

    if (field.wireType === WIRE_LEN && field.readings && field.readings.length > 2) {
      const kinds = field.readings.map(describeReading);
      out.push(finding(
        "PX021", "info", "validity",
        `${where} could be ${field.readings.length} different things`,
        where,
        "Wire type 2 is shared by string, bytes, embedded message and packed repeated fields, and nothing in the bytes distinguishes them. Every reading these bytes admit is listed rather than one being chosen.",
        "Paste the .proto above to resolve it. Without one this genuinely cannot be settled.",
        undefined,
        kinds.join("\n"),
      ));
    }
  }

  return out;
};

const describeReading = (reading: LenReading): string => {
  switch (reading.kind) {
    case "message":
      return `embedded message, ${reading.fields.length} field${reading.fields.length === 1 ? "" : "s"}`;
    case "string":
      return `string: ${JSON.stringify(reading.text.slice(0, 60))}`;
    case "packed":
      return `packed repeated ${reading.of}, ${reading.values.length} value${reading.values.length === 1 ? "" : "s"}`;
    case "bytes":
      return "raw bytes";
  }
};

/** The structural view: one line per field, nested by indentation. */
const renderStructure = (fields: WireField[], depth: number): string => {
  const pad = "  ".repeat(depth);
  const out: string[] = [];

  for (const field of fields) {
    const type = WIRE_TYPE_NAME[field.wireType] ?? String(field.wireType);
    const head = `${pad}field ${field.number}  (${type}, offset ${field.offset}, ${field.length} bytes)`;

    if (field.wireType === WIRE_VARINT && field.bits !== undefined) {
      const r = varintReadings(field.bits);
      out.push(head);
      out.push(`${pad}  = ${r.uint64} as uint64, ${r.int64} as int64, ${r.int32} as int32, ${r.sint64} as sint64${r.bool !== undefined ? `, ${r.bool} as bool` : ""}`);
      out.push(`${pad}  could be: ${WIRE_TYPE_CANDIDATES[field.wireType]}`);
      continue;
    }

    if (field.wireType === 1 && field.bits !== undefined) {
      const r = fixed64Readings(field.bits);
      out.push(head);
      out.push(`${pad}  = ${r.unsigned} as fixed64, ${r.signed} as sfixed64, ${r.float} as double`);
      continue;
    }

    if (field.wireType === 5 && field.bits !== undefined) {
      const r = fixed32Readings(field.bits);
      out.push(head);
      out.push(`${pad}  = ${r.unsigned} as fixed32, ${r.signed} as sfixed32, ${r.float} as float`);
      continue;
    }

    if (field.wireType === WIRE_LEN && field.readings) {
      out.push(`${head}, ${field.value.length} byte${field.value.length === 1 ? "" : "s"} of payload`);
      for (const reading of field.readings) {
        if (reading.kind === "message") {
          out.push(`${pad}  as an embedded message:`);
          out.push(renderStructure(reading.fields, depth + 2));
        } else if (reading.kind === "string") {
          out.push(`${pad}  as a string: ${JSON.stringify(reading.text.slice(0, 120))}`);
        } else if (reading.kind === "packed") {
          out.push(`${pad}  as packed ${reading.of}: [${reading.values.slice(0, 16).join(", ")}${reading.values.length > 16 ? ", ..." : ""}]`);
        } else {
          out.push(`${pad}  as raw bytes: ${toHex(field.value.subarray(0, 24))}${field.value.length > 24 ? " ..." : ""}`);
        }
      }
      continue;
    }

    out.push(head);
  }

  return out.filter((line) => line !== "").join("\n");
};

// ---------------------------------------------------------------------------
// 2. The JSON converter
// ---------------------------------------------------------------------------

export interface JsonInput {
  schema: string;
  document: string;
  messageName: string;
}

/**
 * Read a JSON document against a `.proto` and report every place it differs
 * from what the canonical mapping produces.
 *
 * The value is not the conversion, which is mostly obvious. It is being told
 * which fields will not round-trip: a 64-bit integer written as a number, a
 * field written with its proto name rather than its JSON name, a value in an
 * unsigned field that cannot be there.
 */
export const analyzeProtobufJson = (input: JsonInput): AnalysisResult => {
  const schema = readSchema(input.schema);
  if (schema.failure) return schema.failure;
  const parse = schema.parse!;

  const findings: Finding[] = schema.findings.filter((f) => f.severity !== "info");

  const picked = pickMessage(parse, input.messageName);
  if (picked.finding) findings.push(picked.finding);
  if (!picked.message) {
    return { verdict: { ok: false, title: "Nothing to convert against", detail: "This .proto defines no messages." }, findings };
  }

  if (input.document.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Paste a JSON document to check",
        detail: `The schema parsed and \`${picked.message.fullName}\` is ready. Paste the JSON you want checked against it.`,
      },
      findings,
    };
  }

  const doc = parseJson(input.document);
  if (!doc.verdict.ok) {
    // The JSON parser already produces a verdict with a line, a column and an
    // excerpt, so it is passed through rather than reworded.
    return { verdict: doc.verdict, findings: [...findings, ...doc.findings] };
  }
  findings.push(...doc.findings);

  const result = fromJsonDocument(doc.value, picked.message, parse);
  findings.push(...result.findings);

  const problems = result.findings.filter((f) => f.severity === "high" || f.severity === "critical").length;

  return {
    verdict: {
      ok: problems === 0,
      title:
        problems === 0
          ? `This document matches \`${picked.message.name}\``
          : `${problems} field${problems === 1 ? "" : "s"} will not survive a round trip`,
      detail:
        problems === 0
          ? "Every field maps onto the schema and every value is in the form the canonical mapping produces. The canonical rewrite is below."
          : "The canonical form is below. The findings name each field that a protobuf JSON parser reads differently from how it was written, or that a producer would emit differently.",
    },
    findings,
    formatted: formatJson(result.canonical),
    formattedLabel: "Canonical proto3 JSON",
    formattedNote:
      "This is the form a producer emits: lowerCamelCase names, 64-bit integers quoted, and default values omitted.",
  };
};

// ---------------------------------------------------------------------------
// 3. The Avro converter
// ---------------------------------------------------------------------------

export interface AvroInput {
  schema: string;
  messageName: string;
}

/**
 * Convert a `.proto` to an Avro schema and report everything that does not
 * survive the trip.
 *
 * The conversion is checked with this site's own Avro parser before it is
 * returned, which is the rule every generator here follows.
 */
export const analyzeProtobufAvro = (input: AvroInput): AnalysisResult => {
  const schema = readSchema(input.schema);
  if (schema.failure) return schema.failure;
  const parse = schema.parse!;

  const findings: Finding[] = schema.findings.filter((f) => f.severity !== "info");

  const picked = pickMessage(parse, input.messageName);
  if (picked.finding) findings.push(picked.finding);
  if (!picked.message) {
    return { verdict: { ok: false, title: "Nothing to convert", detail: "This .proto defines no messages." }, findings };
  }

  const { schema: avro, findings: conversion } = protoToAvro(parse, picked.message);
  findings.push(...conversion);

  const lossy = conversion.filter((f) => f.severity === "critical" || f.severity === "high").length;
  const notes = conversion.filter((f) => f.severity === "medium").length;

  return {
    verdict: {
      ok: lossy === 0,
      title:
        lossy === 0
          ? notes === 0
            ? `\`${picked.message.name}\` converts cleanly`
            : `\`${picked.message.name}\` converts, with ${notes} thing${notes === 1 ? "" : "s"} worth knowing`
          : `${lossy} part${lossy === 1 ? "" : "s"} of \`${picked.message.name}\` do not survive the conversion`,
      detail:
        lossy === 0
          ? "Every type has an Avro counterpart that holds the same values. The schema below was parsed with this site's own Avro parser before being shown."
          : "The schema below is the closest Avro can get. The findings name each place where it is not equivalent, which matters because the registry will accept a schema the data does not fit.",
    },
    findings,
    formatted: formatAvro(avro),
    formattedLabel: "Avro schema",
    formattedNote:
      "Checked with this site's own Avro parser before being shown. Field order follows the .proto rather than the field numbers, because Avro has no field numbers.",
    formattedApply: false,
  };
};

/** The message list for a page's picker. Empty when the schema does not parse. */
export const messageOptions = (source: string): string[] => {
  if (source.trim() === "") return [];
  const parsed = parseProto(source);
  return parsed.ok ? messageNames(parsed) : [];
};

/** Lint findings for a `.proto`, for the pages that want them. */
export const protoLint = (source: string): Finding[] => {
  const parsed = parseProto(source);
  return parsed.ok ? lintProto(parsed) : [];
};
