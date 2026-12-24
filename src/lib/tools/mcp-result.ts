// MCP tool results: the envelope, and the contract nobody enforces.
//
// `outputSchema` is a promise with an asymmetry built into it. The
// specification says servers **MUST** provide structured results that conform
// to the schema, and clients **SHOULD** validate them. So the party that is
// required to be correct is not the party that is required to check, and a
// server that drifts from its own schema produces no error at all: the client
// hands the result on, and something downstream reads a field that is not the
// shape it was promised.
//
// Three rules from the 2025-06-18 revision are worth stating, because each one
// fails silently and each one has its own finding here:
//
//   1. **`outputSchema` describes `structuredContent`, not the result.** A
//      schema with `content` and `isError` in its properties is describing the
//      envelope, will never match, and looks entirely reasonable.
//   2. **A tool returning structured content SHOULD also return the serialized
//      JSON in a TextContent block.** It is the compatibility rule, it is a
//      SHOULD, and skipping it means any client that does not read
//      `structuredContent` gets an empty result rather than an error.
//   3. **`isError: true` is not a JSON-RPC error.** A tool that ran and failed
//      reports it in the result, where the model can read the reason and act on
//      it. A protocol error is handled by the client and the model usually
//      never learns why.
//
// The validator below is a SUBSET of JSON Schema, and says so rather than
// implying otherwise. What it implements is listed at `SUPPORTED_KEYWORDS`,
// and anything it does not understand is reported as unchecked rather than
// silently passed, because "no violations" from a validator that ignored half
// the schema is the wrong kind of reassurance.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const empty = (what: string): AnalysisResult => ({
  verdict: { ok: false, title: "Nothing to check", detail: what },
  findings: [],
});

// --- the JSON Schema subset, extracted -------------------------------------
//
// This validator moved to `json-schema.ts` on 2026-08-20. It was never
// MCP-specific, and three planned batches need it. Re-exported here so the
// names still resolve where a reader of this module looks for them, which is
// the same shape `prometheus-relabel.ts` uses for `fnv.ts`.

import {
  type Json,
  type Violation,
  isObject,
  typeOf,
  deepEqual,
  SUPPORTED_KEYWORDS,
  validateAgainstSchema,
  uncheckedKeywords,
} from "./json-schema";

export {
  type Json,
  type Violation,
  SUPPORTED_KEYWORDS,
  validateAgainstSchema,
  uncheckedKeywords,
};

// --- reading what was pasted -------------------------------------------------

export interface Parsed {
  tool?: Json;
  result?: Json;
  /** A JSON-RPC error object, when that is what came back. */
  rpcError?: Json;
}

/**
 * Work out what the visitor pasted.
 *
 * Five shapes, because people paste what their client logged rather than the
 * thing a form asks for: a `{tool, result}` pair, a whole JSON-RPC response, a
 * bare result, a lone tool definition, or an error response.
 */
export const readResultInput = (value: unknown): Parsed | { error: string; detail: string } => {
  if (!isObject(value))
    return { error: "Not an object", detail: "Expected a tool result, a tool definition, or an object holding both." };

  const out: Parsed = {};

  if (isObject(value.tool)) out.tool = value.tool;
  if (isObject(value.result)) out.result = value.result;
  if (isObject(value.error) && typeof value.error.code === "number") out.rpcError = value.error;

  // A whole JSON-RPC response: the result is nested and there is no tool.
  if (!out.tool && out.result) return out;
  if (out.rpcError) return out;

  // A bare result.
  if (!out.tool && (Array.isArray(value.content) || "structuredContent" in value)) {
    out.result = value;
    return out;
  }

  // A lone tool definition.
  if (!out.tool && typeof value.name === "string" && ("inputSchema" in value || "outputSchema" in value)) {
    out.tool = value;
    return out;
  }

  if (out.tool) return out;

  return {
    error: "Could not tell what this is",
    detail: "Expected a tool result with a content array, a tool definition with an outputSchema, or an object with both under `tool` and `result`.",
  };
};

// --- the tool ----------------------------------------------------------------

const ENVELOPE_KEYS = ["content", "isError", "structuredContent"];

export function checkToolResult(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a tools/call result, a tool definition with an outputSchema, or an object with both.");

  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch (err) {
    return {
      verdict: { ok: false, title: "Not valid JSON", detail: err instanceof Error ? err.message : String(err) },
      findings: [],
    };
  }

  const read = readResultInput(value);
  if ("error" in read)
    return { verdict: { ok: false, title: read.error, detail: read.detail }, findings: [] };

  const findings: Finding[] = [];
  const { tool, result, rpcError } = read;
  const toolName = typeof tool?.name === "string" ? tool.name : "the tool";

  // A protocol error is a different mechanism from a tool failure, and the
  // difference decides whether the model ever learns what went wrong.
  if (rpcError) {
    const code = rpcError.code;
    findings.push(f(
      "MCP-RESULT-PROTOCOL-ERROR", "info", "validity",
      `This is a protocol error, code ${String(code)}`,
      "error",
      `A JSON-RPC error is handled by the client, and the model is usually told only that the call failed. If the tool ran and the operation failed, that belongs in a normal result with isError true, where the reason reaches the model as content it can act on.`,
      code === -32000
        ? "Note that -32000 is not an MCP code. It is the SDK's ConnectionClosed, which means the transport went away rather than the tool failing."
        : "Use a protocol error only for a request you could not process at all, such as an unknown tool or arguments that do not parse.",
      JSON.stringify(rpcError).slice(0, 160),
    ));
  }

  const outputSchema = tool?.outputSchema;
  const hasSchema = isObject(outputSchema);

  // The schema that describes the envelope instead of the payload. It looks
  // completely reasonable and can never match anything.
  if (hasSchema && isObject(outputSchema.properties)) {
    const envelope = ENVELOPE_KEYS.filter((k) => k in (outputSchema.properties as Json));
    if (envelope.length > 0) {
      findings.push(f(
        "MCP-RESULT-SCHEMA-DESCRIBES-ENVELOPE", "high", "validity",
        "The output schema is describing the result envelope",
        `${toolName}.outputSchema`,
        `It declares ${envelope.map((k) => `\`${k}\``).join(" and ")}, which belong to the result rather than to the payload. An output schema describes the contents of structuredContent only, so this can never match what the server returns.`,
        "Move the schema down one level: describe the fields inside structuredContent, and leave content and isError out of it.",
        `properties: ${envelope.join(", ")}`,
      ));
    }
  }

  if (hasSchema) {
    const unchecked = uncheckedKeywords(outputSchema);
    if (unchecked.size > 0) {
      findings.push(f(
        "MCP-RESULT-PARTIALLY-CHECKED", "info", "validity",
        `${unchecked.size} schema keyword${unchecked.size === 1 ? "" : "s"} here are not checked by this page`,
        `${toolName}.outputSchema`,
        `This validator implements a subset of JSON Schema: ${SUPPORTED_KEYWORDS.join(", ")}. It does not evaluate ${[...unchecked].join(", ")}, so a violation involving those would not be reported below.`,
        "For full validation, run the same schema and instance through a complete JSON Schema validator in your own tests. A clean result here means the checked keywords passed.",
      ));
    }
  }

  if (result) {
    const content = result.content;
    const structured = result.structuredContent;
    const hasStructured = typeof structured !== "undefined";

    // `content` is always present, whether or not there is structured data.
    if (!Array.isArray(content)) {
      findings.push(f(
        "MCP-RESULT-NO-CONTENT", "high", "validity",
        "The result has no content array",
        "result.content",
        "A tool result always carries a content array, and it is what the model reads. A result without one gives the model nothing, regardless of what else is in the envelope.",
        "Return a content array. If the tool has structured data, put the serialized JSON in a text block inside it.",
      ));
    }

    const textBlocks = Array.isArray(content)
      ? content.filter((b): b is Json => isObject(b) && b.type === "text" && typeof b.text === "string")
      : [];

    if (hasStructured && Array.isArray(content) && content.length === 0) {
      findings.push(f(
        "MCP-RESULT-EMPTY-CONTENT", "high", "reliability",
        "Structured data, and an empty content array",
        "result.content",
        "Any client that does not read structuredContent sees a tool that returned nothing at all. It is not an error, so nothing reports it: the call succeeds and the model is handed an empty result.",
        "Add a text block carrying the serialized JSON. The specification asks for exactly this for backwards compatibility.",
      ));
    } else if (hasStructured && textBlocks.length === 0 && Array.isArray(content)) {
      findings.push(f(
        "MCP-RESULT-NO-TEXT-MIRROR", "medium", "reliability",
        "Structured data with no text block beside it",
        "result.content",
        "The specification says a tool returning structured content SHOULD also return the serialized JSON in a TextContent block. Without it, a client that reads only content gets whatever else is in there and none of the data.",
        "Add a text block containing JSON.stringify of the same object.",
      ));
    } else if (hasStructured && textBlocks.length > 0) {
      // The mirror exists. Does it say the same thing? A divergent copy is
      // worse than a missing one, because two clients now disagree about the
      // answer and neither reports a problem.
      const mirrored = textBlocks.some((b) => {
        try { return deepEqual(JSON.parse(String(b.text)), structured); }
        catch { return false; }
      });
      const parsable = textBlocks.some((b) => {
        try { JSON.parse(String(b.text)); return true; } catch { return false; }
      });
      if (!mirrored && parsable) {
        findings.push(f(
          "MCP-RESULT-MIRROR-DIVERGES", "high", "reliability",
          "The text block and the structured data disagree",
          "result.content",
          "A text block parses as JSON but does not match structuredContent. Two clients reading the same result now get different answers, and neither of them sees an error.",
          "Serialize the same object into both, from one value, rather than building the text separately.",
        ));
      } else if (!mirrored) {
        // Text is present, and it is prose rather than the serialized JSON. The
        // compatibility rule is still unmet: a client reading only `content`
        // gets a sentence where the data should be. Easy to miss, because the
        // result looks populated and a check for "is there a text block" passes.
        findings.push(f(
          "MCP-RESULT-NO-TEXT-MIRROR", "medium", "reliability",
          "The text block is prose, not the serialized JSON",
          "result.content",
          "The specification says a tool returning structured content SHOULD also return the serialized JSON in a TextContent block. There is text here, but it is not that, so a client reading only content gets a description of the answer rather than the answer.",
          "Add a block containing JSON.stringify of the structured object. A human-readable summary alongside it is fine, and is not a substitute for it.",
        ));
      }
    }

    if (hasStructured && !isObject(structured)) {
      findings.push(f(
        "MCP-RESULT-STRUCTURED-NOT-OBJECT", "medium", "validity",
        `structuredContent is ${typeOf(structured)}, not an object`,
        "result.structuredContent",
        "The 2025-06-18 revision describes structured content as a JSON object in the structuredContent field. A bare array or scalar there may be accepted by some clients and rejected by others.",
        "Wrap it: return an object with a named field holding the array or the value.",
      ));
    }

    if (hasSchema && !hasStructured) {
      findings.push(f(
        "MCP-RESULT-SCHEMA-NO-STRUCTURED", "critical", "validity",
        "The tool declares an output schema and returned no structured content",
        `${toolName}`,
        "The specification is a MUST here: a server that provides an output schema must provide structured results conforming to it. A client validating the contract will treat this result as a defect, and one that is not validating will silently read nothing.",
        "Either return structuredContent conforming to the schema, or remove the schema from the tool definition. A declared schema that is not always honoured is worse than none.",
      ));
    }

    if (!hasSchema && hasStructured && tool) {
      findings.push(f(
        "MCP-RESULT-STRUCTURED-NO-SCHEMA", "low", "validity",
        "Structured content with no output schema to validate it against",
        `${toolName}`,
        "This is allowed. It also means no client can check the shape, so nothing downstream has a contract: the fields are whatever today's build returned.",
        "Declare an outputSchema if a program consumes these fields. If only the model reads them, the text block is doing the work and the structured copy may not be earning its place.",
      ));
    }

    if (result.isError === true) {
      if (textBlocks.length === 0) {
        findings.push(f(
          "MCP-RESULT-ERROR-NO-REASON", "high", "reliability",
          "isError is true and there is no text explaining why",
          "result",
          "The point of reporting a failure in the result rather than as a protocol error is that the model can read the reason and decide what to do. Without text, it learns only that something failed, which is the situation a protocol error would have given it anyway.",
          "Put the reason in a text block: what failed, and whether retrying could help.",
        ));
      }
      if (hasSchema && hasStructured) {
        findings.push(f(
          "MCP-RESULT-ERROR-WITH-STRUCTURED", "low", "validity",
          "A failed call that still carries structured content",
          "result",
          "Not forbidden, and worth a look. If the call failed, the structured payload is either a partial result or left over from the success path, and a client validating it against the schema will check it either way.",
          "Decide deliberately: either omit structuredContent on failure, or make the schema describe the failure shape too.",
        ));
      }
    }

    // The conformance check itself.
    if (hasSchema && isObject(structured)) {
      const violations = validateAgainstSchema(structured, outputSchema);
      for (const v of violations.slice(0, 12)) {
        findings.push(f(
          "MCP-RESULT-SCHEMA-VIOLATION", "critical", "validity",
          `structuredContent does not match the declared schema at ${v.path}`,
          `structuredContent.${v.path}`,
          `${v.path} ${v.message}. The server declared this schema, so conforming to it is a MUST, and a client that trusts the declaration will read a field that is not the shape it was promised.`,
          "Fix the server or the schema. If the shape varies legitimately, say so in the schema rather than leaving callers to discover it.",
        ));
      }
      if (violations.length > 12) {
        findings.push(f(
          "MCP-RESULT-MANY-VIOLATIONS", "high", "validity",
          `${violations.length - 12} further violations are not listed`,
          "structuredContent",
          "Past a dozen, the list stops being a list of defects and starts being evidence that the schema describes something else entirely.",
          "Check that this schema belongs to this tool before fixing them one at a time.",
        ));
      }
    }
  }

  const real = findings.filter((x) => x.severity !== "info").length;
  const lines: string[] = [];
  lines.push(tool ? `Tool: ${toolName}` : "No tool definition supplied.");
  lines.push(hasSchema ? "Output schema: declared" : "Output schema: none");
  if (result) {
    lines.push(`content blocks: ${Array.isArray(result.content) ? result.content.length : "missing"}`);
    lines.push(`structuredContent: ${typeof result.structuredContent === "undefined" ? "absent" : typeOf(result.structuredContent)}`);
    lines.push(`isError: ${result.isError === true ? "true" : "false or absent"}`);
  }
  if (hasSchema && result && isObject(result.structuredContent)) {
    const violations = validateAgainstSchema(result.structuredContent, outputSchema);
    lines.push("");
    lines.push(violations.length === 0
      ? "Conformance: the structured content matches the checked keywords of the schema."
      : `Conformance: ${violations.length} violation${violations.length === 1 ? "" : "s"}.`);
    for (const v of violations) lines.push(`  ${v.path}: ${v.message}`);
  }
  if (!tool && result) {
    lines.push("");
    lines.push("Only the envelope was checked. Paste the tool definition alongside the");
    lines.push("result, as {\"tool\": ..., \"result\": ...}, to check conformance too.");
  }

  return {
    verdict: {
      ok: true,
      title: real === 0 ? "Nothing to fix in what was checked" : `${real} problem${real === 1 ? "" : "s"} in this result`,
      detail: hasSchema
        ? "A declared output schema is a MUST for the server and only a SHOULD for the client, so nothing else in the chain is checking this."
        : "No output schema was supplied, so only the envelope rules were checked.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Result summary",
    formattedApply: false,
  };
}
