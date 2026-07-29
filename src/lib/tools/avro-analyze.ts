// The workbench half of the Avro tools: five analyzers over the three pure
// modules beside this one.
//
// Split the way `kafka-crc.ts` and `kafka-crc-analyze.ts` are split, and for the
// same reason: the schema model, the codec and the resolution rules are checked
// against the Avro specification and have no idea a page exists, and everything
// that turns one of them into a verdict and a list of findings lives here.
//
// The five:
//
//   analyzeAvroSchema        is this a schema, and what will bite later
//   analyzeCompatibility     will the Schema Registry accept this version
//   analyzeSchemaDiff        what changed, and which direction each change breaks
//   analyzeAvroBinary        what these bytes say, and whether the schema fits
//   analyzeAvroJson          the union-wrapped form and the plain form

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseJson } from "./json-lint";
import { parseBytes, readWireHeader } from "./confluent-wire";
import {
  canonicalForm,
  deref,
  lintAvroSchema,
  namespaceOf,
  parseAvroSchema,
  schemaFingerprint,
  typeLabel,
  type AvroParse,
  type AvroParseResult,
} from "./avro-schema";
import {
  ambiguousUnions,
  decodeDatum,
  fromAvroJson,
  fromPlainJson,
  toAvroJson,
  toHex,
  toPlainJson,
  type AvroValue,
} from "./avro-binary";
import {
  checkCompatibility,
  diffSchemas,
  IMPACT_LABEL,
  MODE_MEANING,
  type ChangeImpact,
  type CompatMode,
} from "./avro-compat";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** A failing verdict from a schema that did not parse, with its position. */
const schemaFailure = (result: Exclude<AvroParseResult, { ok: true }>, label: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: `${label} is not a valid Avro schema`,
    detail:
      result.error.path === ""
        ? result.error.message
        : `At ${result.error.path || "the top level"}: ${result.error.message}`,
    line: result.line,
    column: result.column,
    excerpt: result.excerpt,
  },
  findings: [],
});

const nothingToDo = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

/** The summary panel every schema-shaped tool shows. */
const describe = (parse: AvroParse): string[] => {
  const lines: string[] = [];
  const top = deref(parse.schema, parse.registry);
  const name = top.kind === "record" || top.kind === "enum" || top.kind === "fixed" ? top.fullname : typeLabel(top, parse.registry);

  lines.push(name);
  lines.push("=".repeat(Math.max(24, name.length)));
  lines.push("");
  lines.push(`  fingerprint   ${schemaFingerprint(parse.schema, parse.registry)}  (CRC-64-AVRO)`);
  lines.push(`  named types   ${parse.named.length}`);
  if (top.kind === "record") {
    lines.push(`  fields        ${top.fields.length}`);
    lines.push("");
    const width = Math.max(6, ...top.fields.map((field) => field.name.length));
    lines.push(`  ${"Field".padEnd(width)}  Type`);
    lines.push(`  ${"-".repeat(width)}  ${"-".repeat(40)}`);
    for (const field of top.fields) {
      const suffix = field.hasDefault ? `  = ${JSON.stringify(field.default)}` : "  (no default)";
      lines.push(`  ${field.name.padEnd(width)}  ${typeLabel(field.type, parse.registry)}${suffix}`);
    }
  }
  lines.push("");
  lines.push("Parsing canonical form, which is what the fingerprint is taken over:");
  lines.push("");
  lines.push(canonicalForm(parse.schema, parse.registry));
  return lines;
};

// ---------------------------------------------------------------------------
// 1. The schema validator
// ---------------------------------------------------------------------------

export const analyzeAvroSchema = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return nothingToDo(
      "Nothing to validate",
      "Paste an Avro schema. Both the record form and a bare type work, and the errors below carry the path into the document rather than only a message.",
    );
  }

  const parse = parseAvroSchema(src);
  if (!parse.ok) return schemaFailure(parse, "This");

  const findings = lintAvroSchema(parse);
  const serious = findings.filter((f) => f.severity === "critical" || f.severity === "high");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        serious.length === 0
          ? "Valid Avro schema"
          : `Valid Avro, and ${serious.length} thing${serious.length === 1 ? "" : "s"} the parser accepts that will not work`,
      detail:
        serious.length === 0
          ? "It parses, every name resolves, every default matches its type and every union is well formed. The findings below, if any, are about what happens the next time this schema changes."
          : "Avro's own parser accepts this document. What is reported below is what happens afterwards: a default that a current parser rejects while an older one takes, or a logical type that is silently ignored.",
    },
    findings,
    formatted: describe(parse).join("\n"),
    formattedLabel: "What this schema says",
    formattedNote:
      "The fingerprint is Avro's CRC-64-AVRO over the parsing canonical form. It is not the Schema Registry's id, which is a sequence number the registry assigns and cannot be computed from a schema. Two schemas differing only in documentation, aliases, defaults or logical types have the same fingerprint.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Compatibility
// ---------------------------------------------------------------------------

export interface CompatibilityInput {
  /** One or more registered versions, oldest first, separated by a line of `---`. */
  registered: string;
  proposed: string;
  mode: CompatMode;
}

/** Split a pane holding several schemas. A line of three or more dashes only. */
export const splitVersions = (src: string): string[] =>
  src
    .split(/^\s*-{3,}\s*$/m)
    .map((part) => part.trim())
    .filter((part) => part !== "");

export const analyzeCompatibility = (input: CompatibilityInput): AnalysisResult => {
  const versions = splitVersions(input.registered);
  if (versions.length === 0 || input.proposed.trim() === "") {
    return nothingToDo(
      "Two schemas are needed",
      "Put the registered schema on the left and the one you want to register on the right. For a transitive check, put every registered version on the left, oldest first, separated by a line of three dashes.",
    );
  }

  const parsed: AvroParse[] = [];
  for (let i = 0; i < versions.length; i++) {
    const result = parseAvroSchema(versions[i]);
    if (!result.ok) return schemaFailure(result, versions.length === 1 ? "The registered schema" : `Registered version ${i + 1}`);
    parsed.push(result);
  }

  const proposed = parseAvroSchema(input.proposed);
  if (!proposed.ok) return schemaFailure(proposed, "The proposed schema");

  const report = checkCompatibility(parsed, proposed, input.mode);
  const findings: Finding[] = [];

  for (const result of report.results) {
    for (const item of result.incompatibilities) {
      findings.push({
        id: `AVRO_${item.type}`,
        severity: "critical",
        lens: "validity",
        title: `${result.direction === "backward" ? "Backward" : "Forward"} against version ${result.version}: ${item.type.toLowerCase().replace(/_/g, " ")}`,
        resource: item.path,
        detail: `${result.question} No. ${item.detail}`,
        fix:
          item.type === "READER_FIELD_MISSING_DEFAULT_VALUE"
            ? `Give ${item.reader} a default. If it is genuinely optional the type should be ["null", ...] with a default of null, and null has to be the first branch for that default to be legal.`
            : item.type === "MISSING_ENUM_SYMBOLS"
              ? "Add a default symbol to the enum in the version consumers are already using, then add the new symbol in a later version. A default added at the same time as the symbol helps nobody who is already running."
              : item.type === "MISSING_UNION_BRANCH"
                ? "Keep the branch for at least one version, so every consumer has moved to a schema that can read it before anything stops writing it."
                : item.type === "NAME_MISMATCH"
                  ? `Add "aliases": ["${item.writer}"] to the new type, which is how Avro carries a rename.`
                  : "Change the type back, or introduce the new shape as a second field and migrate over two versions.",
        evidence: `reader ${item.reader}\nwriter ${item.writer}`,
      });
    }
  }

  // The namespace warning, which is the one that passes and still breaks.
  const latest = parsed[parsed.length - 1];
  const before = deref(latest.schema, latest.registry);
  const after = deref(proposed.schema, proposed.registry);
  if (
    (before.kind === "record" || before.kind === "enum" || before.kind === "fixed") &&
    (after.kind === "record" || after.kind === "enum" || after.kind === "fixed") &&
    before.fullname !== after.fullname &&
    namespaceOf(before.fullname) !== namespaceOf(after.fullname)
  ) {
    findings.push({
      id: "AVRO_NAMESPACE_MOVED",
      severity: "medium",
      lens: "reliability",
      title: `The namespace moved from ${namespaceOf(before.fullname) || "(none)"} to ${namespaceOf(after.fullname) || "(none)"}`,
      resource: after.fullname,
      detail:
        "Avro compares the short name when it checks compatibility, so the registry does not report this and this page does not either. Everything else does: generated classes move package, the canonical form and therefore the fingerprint change, and a consumer that resolves by fullname stops finding the type.",
      fix: "Move the namespace in a release where the consumers are redeployed anyway, or keep the old fullname in aliases so a reader can still resolve it.",
    });
  }

  if (input.mode === "NONE") {
    findings.push({
      id: "AVRO_NO_COMPATIBILITY",
      severity: "medium",
      lens: "reliability",
      title: "NONE accepts every schema without checking anything",
      resource: "compatibility level",
      detail:
        "The registry stores the version and does not compare it with anything, so the first sign of a problem is a consumer failing to deserialize. The results below are what the other levels would have said.",
      fix: "Set a level on the subject with PUT /config/<subject>. BACKWARD is the default and is what you want when consumers are upgraded before producers.",
    });
  }

  if (!report.mode.endsWith("_TRANSITIVE") && parsed.length > 1) {
    findings.push({
      id: "AVRO_NOT_TRANSITIVE",
      severity: "info",
      lens: "reliability",
      title: `${parsed.length} versions were given and ${input.mode} checks only the latest`,
      resource: "compatibility level",
      detail:
        "That is the registry's behaviour rather than a shortcut here. It is also why a chain of individually safe versions can leave the oldest data unreadable: every step passes and the ends do not meet.",
      fix: `Switch the selector to ${input.mode}_TRANSITIVE to check every version, which is what the transitive levels exist for.`,
    });
  }

  const lines: string[] = [];
  lines.push(`${input.mode}: ${report.compatible ? "compatible" : "NOT compatible"}`);
  lines.push("=".repeat(56));
  lines.push("");
  lines.push(MODE_MEANING[input.mode]);
  lines.push("");
  if (report.results.length === 0) {
    lines.push("Nothing was checked.");
  } else {
    for (const result of report.results) {
      const status = result.incompatibilities.length === 0 ? "PASS" : `FAIL (${result.incompatibilities.length})`;
      lines.push(`  ${status.padEnd(10)} ${result.question}`);
    }
  }
  lines.push("");
  lines.push("Fingerprints, which move whenever the canonical form does:");
  for (let i = 0; i < parsed.length; i++) {
    lines.push(`  version ${i + 1}   ${schemaFingerprint(parsed[i].schema, parsed[i].registry)}`);
  }
  lines.push(`  proposed    ${schemaFingerprint(proposed.schema, proposed.registry)}`);

  return {
    verdict: {
      ok: report.compatible,
      title: report.compatible
        ? `${input.mode}: the registry will accept this version`
        : `${input.mode}: the registry will reject this version`,
      detail: report.compatible
        ? `${MODE_MEANING[input.mode]} Every check above passes, against ${report.versionsChecked} registered version${report.versionsChecked === 1 ? "" : "s"}.`
        : `${MODE_MEANING[input.mode]} The findings below are the exact incompatibilities, each with the path into the schema, which is what the registry's own error message leaves out.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "The checks that were run",
    formattedNote:
      "BACKWARD makes the new schema the reader, because it asks whether a consumer that has been upgraded can still read what is already in the topic. FORWARD is the other way round. This is the single most common thing to get backwards, and it inverts every answer on this page.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. The diff
// ---------------------------------------------------------------------------

const IMPACT_SEVERITY: Record<ChangeImpact, Severity> = {
  "breaks-both": "critical",
  "breaks-backward": "high",
  "breaks-forward": "high",
  safe: "info",
  cosmetic: "low",
};

export interface DiffInput {
  before: string;
  after: string;
}

export const analyzeSchemaDiff = (input: DiffInput): AnalysisResult => {
  if (input.before.trim() === "" || input.after.trim() === "") {
    return nothingToDo(
      "Two schemas are needed",
      "Put the older version on the left and the newer one on the right. Every change is listed with the direction it breaks, worked out from Avro's resolution rules rather than from the shape of the text.",
    );
  }

  const before = parseAvroSchema(input.before);
  if (!before.ok) return schemaFailure(before, "The first schema");
  const after = parseAvroSchema(input.after);
  if (!after.ok) return schemaFailure(after, "The second schema");

  const changes = diffSchemas(before, after);
  const findings: Finding[] = changes.map((change) => ({
    id: `AVRO_${change.id}`,
    // A namespace move is `cosmetic` to Avro and is not cosmetic to anything
    // else, so it is the one impact that does not take its severity from the
    // table. Reporting it as low beside a passing verdict is how it gets missed.
    severity: change.id === "NAMESPACE_CHANGED" ? "medium" : IMPACT_SEVERITY[change.impact],
    lens: change.impact === "safe" || change.impact === "cosmetic" ? "validity" : "reliability",
    title: change.summary,
    resource: change.path || "(the schema)",
    detail: `${IMPACT_LABEL[change.impact]}. ${change.detail}`,
    fix:
      change.impact === "safe" || change.impact === "cosmetic"
        ? "Nothing to do. Listed so the change is visible in review."
        : "Check this against the compatibility level on the subject before registering. The compatibility checker on this site gives the registry's own verdict for a chosen level.",
  }));

  const breaking = changes.filter((change) => change.impact !== "safe" && change.impact !== "cosmetic");
  const beforeFingerprint = schemaFingerprint(before.schema, before.registry);
  const afterFingerprint = schemaFingerprint(after.schema, after.registry);

  const lines: string[] = [];
  lines.push(`${changes.length} change${changes.length === 1 ? "" : "s"}`);
  lines.push("=".repeat(40));
  lines.push("");
  for (const change of changes) {
    lines.push(`  ${IMPACT_LABEL[change.impact].padEnd(16)} ${change.summary}`);
  }
  if (changes.length === 0) lines.push("  The two schemas are the same schema.");
  lines.push("");
  lines.push(`  before  ${beforeFingerprint}`);
  lines.push(`  after   ${afterFingerprint}`);
  if (beforeFingerprint === afterFingerprint && changes.length > 0) {
    lines.push("");
    lines.push("  Same fingerprint: everything that changed is outside the canonical form.");
  }

  return {
    verdict: {
      ok: breaking.length === 0,
      title:
        changes.length === 0
          ? "No difference"
          : breaking.length === 0
            ? `${changes.length} change${changes.length === 1 ? "" : "s"}, none of which breaks a reader`
            : `${breaking.length} of ${changes.length} change${changes.length === 1 ? "" : "s"} breaks a reader`,
      detail:
        changes.length === 0
          ? "The two documents describe the same schema. They may still differ as text: documentation, aliases and formatting are not part of the comparison because they are not part of what a reader resolves."
          : "Each change below carries the direction it breaks, derived from Avro's resolution rules. Whether that matters depends on the compatibility level set on the subject, which the compatibility checker on this site answers directly.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Changes",
    formattedNote:
      "Two schemas with the same fingerprint are the same schema to a reader. Documentation, aliases, defaults and logical types are outside the canonical form, so a change to any of them leaves the fingerprint alone while changing what generated code does.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. The binary decoder
// ---------------------------------------------------------------------------

export interface BinaryInput {
  schema: string;
  payload: string;
  /** Strip the Confluent 5-byte header before decoding. */
  stripWireHeader: "auto" | "always" | "never";
}

export const analyzeAvroBinary = (input: BinaryInput): AnalysisResult => {
  if (input.schema.trim() === "") {
    return nothingToDo(
      "A schema is needed",
      "Avro binary carries no type information, so the bytes cannot be read without the schema they were written with. Paste the writer's schema above.",
    );
  }

  const parse = parseAvroSchema(input.schema);
  if (!parse.ok) return schemaFailure(parse, "The schema");

  const bytes = parseBytes(input.payload);
  if (!bytes.ok) {
    return { verdict: { ok: false, title: bytes.title, detail: bytes.detail }, findings: [] };
  }

  const findings: Finding[] = [];
  const header = readWireHeader(bytes.bytes);
  const looksWire = header !== null && header.magic === 0;
  const strip = input.stripWireHeader === "always" || (input.stripWireHeader === "auto" && looksWire);
  const body = strip && header !== null ? header.payload : bytes.bytes;

  if (strip && header !== null) {
    findings.push({
      id: "AVRO_WIRE_HEADER",
      severity: "info",
      lens: "validity",
      title: `Five bytes of Confluent wire format were removed first, carrying schema id ${header.schemaId}`,
      resource: "bytes 0 to 4",
      detail:
        "A value produced by the Confluent Avro serializer starts with a zero magic byte and a big-endian schema id, and the Avro datum begins at byte 5. Decoding from byte 0 instead reads the magic byte as the first field and everything after it is misaligned.",
      fix: `Look the id up with: curl -s http://your-registry:8081/schemas/ids/${header.schemaId}. The Confluent wire format decoder on this site reads the header on its own.`,
    });
  } else if (!strip && looksWire && input.stripWireHeader === "never") {
    findings.push({
      id: "AVRO_WIRE_HEADER_KEPT",
      severity: "high",
      lens: "validity",
      title: "These bytes look like Confluent wire format and the header was not removed",
      resource: "byte 0",
      detail:
        "The first byte is zero and four more follow that read as a plausible schema id. Decoding from byte 0 reads the magic byte as the first field of the record, so everything after it is misaligned and the values below are meaningless rather than wrong in a small way.",
      fix: "Set the header option to auto or always.",
    });
  }

  if (bytes.ambiguous) {
    findings.push({
      id: "AVRO_AMBIGUOUS_ENCODING",
      severity: "medium",
      lens: "validity",
      title: `The payload was read as ${bytes.encoding} and is also valid ${bytes.alternativeEncoding}`,
      resource: "the payload",
      detail:
        "Every hex digit is also a base64 character, so a short payload made only of those characters has two readings that give completely different bytes. This one was read as the encoding whose first byte fits the format.",
      fix: "Paste more of the payload, or convert it to hex before pasting, which is never ambiguous once it contains a character outside the base64 set.",
    });
  }

  const decoded = decodeDatum(body, parse.schema, parse.registry);

  if (!decoded.ok) {
    const lines: string[] = [];
    if (decoded.trace && decoded.trace.length > 0) {
      lines.push("Read successfully before the failure:");
      lines.push("");
      for (const entry of decoded.trace) {
        lines.push(`  ${String(entry.start).padStart(5)}  ${entry.type.padEnd(14)} ${entry.path.padEnd(24)} ${entry.display}`);
      }
      lines.push("");
    }
    lines.push(`Bytes, ${body.length} of them:`);
    lines.push("");
    lines.push(toHex(body.slice(0, 256)) + (body.length > 256 ? " ..." : ""));

    return {
      verdict: {
        ok: false,
        title: "These bytes do not decode against that schema",
        detail: `${decoded.path === "" ? "" : `At ${decoded.path}, `}${decoded.error}`,
      },
      findings,
      formatted: lines.join("\n"),
      formattedLabel: "How far it got",
      formattedNote:
        "Avro binary has no field names, lengths or tags, so a decoder cannot tell a wrong schema from wrong data. What it can tell you is where the reading stopped making sense, which is usually one field before the real mistake.",
      formattedApply: false,
    };
  }

  const leftover = body.length - decoded.bytesRead;
  if (leftover > 0) {
    findings.push({
      id: "AVRO_TRAILING_BYTES",
      severity: "high",
      lens: "validity",
      title: `${leftover} byte${leftover === 1 ? "" : "s"} were left over after the record was read`,
      resource: `bytes ${decoded.bytesRead} to ${body.length - 1}`,
      detail:
        "A correct schema consumes the buffer exactly. Bytes left over mean the schema is missing fields the writer had, or that more than one record was pasted. This is the strongest signal available that the schema is wrong, because the values above will still look plausible.",
      fix: `Check the writer's schema, and if the payload came from the Confluent serializer make sure the five-byte header was removed. Leftover bytes begin: ${toHex(body.slice(decoded.bytesRead, decoded.bytesRead + 8))}.`,
    });
  } else {
    findings.push({
      id: "AVRO_EXACT_FIT",
      severity: "info",
      lens: "validity",
      title: "The schema consumed the buffer exactly",
      resource: "the payload",
      detail:
        "That is the best evidence available that this is the right schema, and it is evidence rather than proof: two schemas of the same shape decode the same bytes into different field names, and nothing in the encoding distinguishes them.",
      fix: "For certainty, take the schema id from the wire format header and fetch that schema from the registry.",
    });
  }

  const lines: string[] = [];
  lines.push(`${body.length} bytes, read as ${typeLabel(parse.schema, parse.registry)}`);
  lines.push("=".repeat(56));
  lines.push("");
  lines.push(`  ${"at".padStart(5)}  ${"len".padStart(4)}  ${"type".padEnd(14)} ${"field".padEnd(24)} value`);
  lines.push(`  ${"-".repeat(5)}  ${"-".repeat(4)}  ${"-".repeat(14)} ${"-".repeat(24)} ${"-".repeat(20)}`);
  for (const entry of decoded.trace) {
    lines.push(
      `  ${String(entry.start).padStart(5)}  ${String(entry.length).padStart(4)}  ${entry.type.padEnd(14)} ${(entry.path || "(value)").padEnd(24)} ${entry.display}`,
    );
  }
  lines.push("");
  lines.push("As JSON:");
  lines.push("");
  lines.push(toPlainJson(decoded.value, parse.schema, parse.registry));

  return {
    verdict: {
      ok: leftover === 0,
      title:
        leftover === 0
          ? "Decoded, and the schema fits the bytes exactly"
          : `Decoded, with ${leftover} byte${leftover === 1 ? "" : "s"} unaccounted for`,
      detail:
        leftover === 0
          ? "Every byte was consumed and no union index or enum index was out of range, which together are the only evidence a schema is the right one. Avro binary carries no names."
          : "The values below were produced by reading the bytes in the order this schema declares. Bytes were left over, so at least one of them is not what the writer meant.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Byte by byte",
    formattedNote:
      "Offsets are into the Avro datum, after any wire format header was removed. A union shows as two rows, the branch index and then the value, because that is what is on the wire.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 5. The JSON converter
// ---------------------------------------------------------------------------

export interface JsonConvertInput {
  schema: string;
  document: string;
  /** `auto` reads whichever form the document is in and emits the other. */
  direction: "auto" | "to-avro" | "to-plain";
}

export const analyzeAvroJson = (input: JsonConvertInput): AnalysisResult => {
  if (input.schema.trim() === "") {
    return nothingToDo(
      "A schema is needed",
      "Both JSON forms are defined against a schema: without one there is no way to know which object is a wrapped union and which is a record.",
    );
  }
  if (input.document.trim() === "") {
    return nothingToDo(
      "Nothing to convert",
      "Paste a record as either plain JSON or the Avro JSON encoding. The difference is that the Avro form wraps every non-null union value in its type name.",
    );
  }

  const parse = parseAvroSchema(input.schema);
  if (!parse.ok) return schemaFailure(parse, "The schema");

  const json = parseJson(input.document);
  if (!json.verdict.ok) return { verdict: json.verdict, findings: [] };

  const findings: Finding[] = [];

  // Try the Avro form first, then the plain one. Trying in the other order
  // would read `{"string": "x"}` as a map rather than a wrapped union whenever
  // the schema allowed both, which is the exact case the wrapping exists for.
  const asAvro = fromAvroJson(json.value, parse.schema, parse.registry);
  const asPlain = fromPlainJson(json.value, parse.schema, parse.registry);

  let value: AvroValue;
  let readAs: "avro" | "plain";

  if (input.direction === "to-plain") {
    if (!asAvro.ok) return convertFailure(asAvro.error, asAvro.path, "the Avro JSON encoding");
    value = asAvro.value;
    readAs = "avro";
  } else if (input.direction === "to-avro") {
    if (!asPlain.ok) return convertFailure(asPlain.error, asPlain.path, "plain JSON");
    value = asPlain.value;
    readAs = "plain";
  } else if (asAvro.ok) {
    value = asAvro.value;
    readAs = "avro";
  } else if (asPlain.ok) {
    value = asPlain.value;
    readAs = "plain";
  } else {
    return convertFailure(asPlain.error, asPlain.path, "either form");
  }

  const avroText = toAvroJson(value, parse.schema, parse.registry);
  const plainText = toPlainJson(value, parse.schema, parse.registry);
  const output = readAs === "avro" ? plainText : avroText;

  if (asAvro.ok && asPlain.ok && avroText !== plainText && input.direction === "auto") {
    findings.push({
      id: "AVRO_BOTH_FORMS",
      severity: "medium",
      lens: "validity",
      title: "This document is valid as both forms, and they do not mean the same thing",
      resource: "the document",
      detail:
        "Every union in this schema can be read either as a wrapped branch or as a plain value, so which one was meant is genuinely ambiguous. It was read as the Avro JSON encoding, because that is the form the wrapping exists to disambiguate.",
      fix: "Set the direction explicitly rather than leaving it on auto.",
    });
  }

  const ambiguities = ambiguousUnions(parse.schema, parse.registry);
  if (ambiguities.length > 0) {
    findings.push({
      id: "AVRO_AMBIGUOUS_UNION",
      severity: readAs === "plain" ? "high" : "medium",
      lens: "validity",
      title: `${ambiguities.length} union${ambiguities.length === 1 ? "" : "s"} cannot be resolved from plain JSON alone`,
      resource: ambiguities[0].path,
      detail: `A union of branches that share a JSON shape has no plain form: ${ambiguities
        .slice(0, 3)
        .map((item) => `${item.path} is ${item.branches.join(" or ")}`)
        .join("; ")}. Converting from plain JSON picks the first branch that fits, which is a guess, and it is exactly why the Avro JSON encoding wraps.`,
      fix: "Use the Avro JSON encoding for anything that goes through a producer. The plain form is fine for reading and unsafe for writing when a union like this exists.",
    });
  }

  if (readAs === "plain") {
    findings.push({
      id: "AVRO_WRAPPED_OUTPUT",
      severity: "info",
      lens: "validity",
      title: "The output is the Avro JSON encoding, which is what the console producer expects",
      resource: "the output",
      detail:
        "kafka-avro-console-producer, the REST proxy and every Avro JSON parser take the wrapped form. A record, enum or fixed branch is keyed by its fullname rather than its short name, which is the usual reason a hand-written line is rejected.",
      fix: "Nothing to do. The panel below is ready to pipe into the producer.",
    });
  }

  return {
    verdict: {
      ok: true,
      title:
        readAs === "avro"
          ? "Read as the Avro JSON encoding, converted to plain JSON"
          : "Read as plain JSON, converted to the Avro JSON encoding",
      detail:
        "Both forms carry the same data. The Avro form wraps every non-null union value in a one-key object named for the branch's type, and writes bytes and fixed as a string of code points. Everything else is identical.",
    },
    findings,
    formatted: output,
    formattedLabel: readAs === "avro" ? "Plain JSON" : "Avro JSON encoding",
    formattedNote:
      "A null union branch is written bare in both forms, so a field that is always null looks the same either way and tells you nothing about which form a document is in.",
    formattedApply: true,
  };
};

const convertFailure = (error: string, path: string, what: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: `This document is not valid as ${what}`,
    detail: `${path === "" ? "" : `At ${path}: `}${error}`,
  },
  findings: [],
});
