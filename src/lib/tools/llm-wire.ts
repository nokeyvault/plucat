// Three tools over the shapes an LLM API actually sends and accepts: the SSE
// frames on the wire, the tool definition formats, and the JSON Schema subset
// that survives a constrained decoder.
//
// All three are deterministic transforms over text you paste. Nothing here
// calls a model, and nothing needs to.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to decode", what),
  findings: [],
});

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// --- 1. SSE stream decoder --------------------------------------------------

/**
 * What a stop reason means, and specifically whether the answer is complete.
 * The distinction that matters when reading a captured stream: `end_turn` is
 * the model finishing, `max_tokens` is the response being cut off, and the two
 * look identical if you only read the text.
 */
const STOP_REASONS: Record<string, { complete: boolean; meaning: string }> = {
  end_turn: { complete: true, meaning: "the model finished on its own" },
  stop_sequence: { complete: true, meaning: "a stop sequence was produced" },
  tool_use: { complete: true, meaning: "the model is waiting for a tool result" },
  pause_turn: { complete: false, meaning: "a long-running server tool paused; resend to resume" },
  max_tokens: { complete: false, meaning: "the output cap was reached mid-answer" },
  refusal: { complete: false, meaning: "safety classifiers declined the request" },
  model_context_window_exceeded: { complete: false, meaning: "the context window filled" },
  // OpenAI spellings, so a stream from either side reads the same way.
  stop: { complete: true, meaning: "the model finished on its own" },
  length: { complete: false, meaning: "the output cap was reached mid-answer" },
  tool_calls: { complete: true, meaning: "the model is waiting for a tool result" },
  content_filter: { complete: false, meaning: "the content filter stopped generation" },
};

interface Block {
  index: number;
  type: string;
  text: string;
  /** Accumulated partial JSON from input_json_delta fragments. */
  partialJson: string;
  name?: string;
  stopped: boolean;
}

export function decodeSseStream(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a raw SSE stream: the event: and data: lines exactly as they came off the wire.");

  const findings: Finding[] = [];
  const blocks = new Map<number, Block>();

  let events = 0;
  let malformed = 0;
  let sawMessageStart = false;
  let sawMessageStop = false;
  let sawDone = false;
  let stopReason: string | null = null;
  let model: string | null = null;
  let usage: Json | null = null;
  let dialect: "anthropic" | "openai" | "unknown" = "unknown";
  let openaiText = "";

  // SSE frames are separated by a blank line, and a frame may carry several
  // data: lines that concatenate. Splitting on lines alone gets multi-line
  // data payloads wrong, which is a real shape in captured streams.
  const frames = input.replace(/\r\n/g, "\n").split(/\n\n+/);

  for (const frame of frames) {
    if (frame.trim() === "") continue;
    const dataLines: string[] = [];
    let sawAnyField = false;

    for (const line of frame.split("\n")) {
      if (line.trim() === "" || line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
        sawAnyField = true;
      } else if (/^(event|id|retry):/.test(line)) {
        sawAnyField = true;
      } else if (line.trim().startsWith("{")) {
        // A bare JSON line, which is what you get when a capture stripped the
        // SSE field names. Accept it rather than calling the whole paste junk.
        dataLines.push(line);
        sawAnyField = true;
      }
    }

    if (!sawAnyField) {
      malformed++;
      continue;
    }
    if (dataLines.length === 0) continue;

    const payload = dataLines.join("\n");
    events++;

    if (payload.trim() === "[DONE]") {
      sawDone = true;
      dialect = dialect === "unknown" ? "openai" : dialect;
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      malformed++;
      if (malformed <= 2) {
        findings.push(f(
          "LLM-SSE-BAD-JSON", "high", "validity",
          "A data payload is not valid JSON",
          `event ${events}`,
          "Usually one of two things: the capture wrapped long lines, or a multi-line data payload was reassembled with the field prefixes still in it. Either way the frame cannot be replayed.",
          "Capture with the field prefixes intact and without line wrapping. curl --no-buffer writes the frames verbatim.",
          payload.length > 120 ? payload.slice(0, 117) + "..." : payload,
        ));
      }
      continue;
    }

    if (!isObject(parsed)) continue;

    // Which dialect are we reading?
    if (typeof parsed.type === "string") dialect = "anthropic";
    else if (Array.isArray(parsed.choices)) dialect = "openai";

    if (dialect === "openai") {
      if (typeof parsed.model === "string") model = parsed.model;
      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      for (const c of choices) {
        if (!isObject(c)) continue;
        if (isObject(c.delta) && typeof c.delta.content === "string") {
          openaiText += c.delta.content;
        }
        if (typeof c.finish_reason === "string") stopReason = c.finish_reason;
      }
      if (isObject(parsed.usage)) usage = parsed.usage;
      continue;
    }

    const type = String(parsed.type);

    switch (type) {
      case "message_start": {
        sawMessageStart = true;
        if (isObject(parsed.message)) {
          if (typeof parsed.message.model === "string") model = parsed.message.model;
          if (isObject(parsed.message.usage)) usage = parsed.message.usage;
        }
        break;
      }
      case "content_block_start": {
        const index = typeof parsed.index === "number" ? parsed.index : blocks.size;
        const cb = isObject(parsed.content_block) ? parsed.content_block : {};
        blocks.set(index, {
          index,
          type: typeof cb.type === "string" ? cb.type : "unknown",
          text: typeof cb.text === "string" ? cb.text : "",
          partialJson: "",
          name: typeof cb.name === "string" ? cb.name : undefined,
          stopped: false,
        });
        break;
      }
      case "content_block_delta": {
        const index = typeof parsed.index === "number" ? parsed.index : 0;
        const block = blocks.get(index) ?? {
          index, type: "unknown", text: "", partialJson: "", stopped: false,
        };
        const delta = isObject(parsed.delta) ? parsed.delta : {};
        const dtype = typeof delta.type === "string" ? delta.type : "";
        if (dtype === "text_delta" && typeof delta.text === "string") block.text += delta.text;
        else if (dtype === "thinking_delta" && typeof delta.thinking === "string") block.text += delta.thinking;
        else if (dtype === "input_json_delta" && typeof delta.partial_json === "string") block.partialJson += delta.partial_json;
        blocks.set(index, block);
        break;
      }
      case "content_block_stop": {
        const index = typeof parsed.index === "number" ? parsed.index : 0;
        const block = blocks.get(index);
        if (block !== undefined) block.stopped = true;
        break;
      }
      case "message_delta": {
        const delta = isObject(parsed.delta) ? parsed.delta : {};
        if (typeof delta.stop_reason === "string") stopReason = delta.stop_reason;
        if (isObject(parsed.usage)) {
          usage = { ...(usage ?? {}), ...parsed.usage };
        }
        break;
      }
      case "message_stop":
        sawMessageStop = true;
        break;
      case "error": {
        const err = isObject(parsed.error) ? parsed.error : {};
        findings.push(f(
          "LLM-SSE-ERROR-EVENT", "critical", "reliability",
          "The stream carried an error event",
          String(err.type ?? "error"),
          "An error can arrive after the stream has already produced output, so a partial response followed by an error is a real shape. Code that only reads text blocks shows the partial answer as if it were complete.",
          "Handle the error event explicitly. Whatever text arrived before it is not a finished answer.",
          typeof err.message === "string" ? err.message : JSON.stringify(err),
        ));
        break;
      }
      default:
        break;
    }
  }

  if (events === 0) {
    return {
      verdict: bad(
        "No SSE events found",
        "Expected frames of `event:` and `data:` lines separated by blank lines, or bare JSON objects one per line.",
      ),
      findings,
    };
  }

  // --- reassemble --------------------------------------------------------

  const ordered = [...blocks.values()].sort((a, b) => a.index - b.index);
  const textParts: string[] = [];
  const toolCalls: Array<{ name: string; input: string; complete: boolean }> = [];

  for (const b of ordered) {
    if (b.type === "tool_use" || b.partialJson !== "") {
      let complete = true;
      let pretty = b.partialJson;
      try {
        pretty = JSON.stringify(JSON.parse(b.partialJson === "" ? "{}" : b.partialJson), null, 2);
      } catch {
        complete = false;
      }
      toolCalls.push({ name: b.name ?? "(unnamed)", input: pretty, complete });
    } else if (b.text !== "") {
      textParts.push(b.text);
    }
  }

  const text = dialect === "openai" ? openaiText : textParts.join("\n");

  // --- the things worth saying about it ----------------------------------

  const stop = stopReason === null ? null : STOP_REASONS[stopReason];

  if (stopReason !== null && stop !== undefined && stop !== null && !stop.complete) {
    findings.push(f(
      "LLM-SSE-INCOMPLETE", stopReason === "max_tokens" ? "high" : "critical", "reliability",
      `The response is not complete: stop reason ${stopReason}`,
      "stop_reason",
      `This means ${stop.meaning}. The text below is what arrived, and it is a fragment rather than an answer. Nothing in the text itself says so, which is why code that ignores the stop reason ships truncated output to users.`,
      stopReason === "max_tokens"
        ? "Raise max_tokens, or detect this and continue. Remember that thinking tokens count against the same cap, so a budget sized for the visible answer can be consumed before the answer starts."
        : stopReason === "pause_turn"
          ? "Append the assistant turn to the messages and send the request again. The server resumes; do not add a \"continue\" message."
          : "Branch on the stop reason before reading the content.",
    ));
  }

  if (stopReason === null && (sawMessageStop || sawDone)) {
    findings.push(f(
      "LLM-SSE-NO-STOP-REASON", "medium", "validity",
      "The stream ended without a stop reason",
      "message_delta",
      "The stop reason arrives on message_delta, not on message_stop. A capture that ends without one is either truncated at the transport level or was filtered before it was saved.",
      "Check that the capture includes every frame. A connection dropped mid-stream produces exactly this.",
    ));
  }

  if (sawMessageStart && !sawMessageStop && dialect === "anthropic") {
    findings.push(f(
      "LLM-SSE-TRUNCATED-CAPTURE", "high", "reliability",
      "The stream starts and never finishes",
      "message_stop",
      "No message_stop frame arrived. Either the connection dropped, the client stopped reading, or a read timeout fired. This is different from a max_tokens stop: the model may well have carried on producing output that nobody received.",
      "If this happens in production, check the client timeout. Long thinking phases produce a gap with no bytes on the wire, and a per-chunk read timeout fires during it.",
    ));
  }

  for (const b of ordered) {
    if (!b.stopped && (b.text !== "" || b.partialJson !== "")) {
      findings.push(f(
        "LLM-SSE-BLOCK-UNCLOSED", "medium", "reliability",
        `Content block ${b.index} was never closed`,
        `index ${b.index}`,
        "Every content block gets a content_block_stop. A block left open means the stream ended in the middle of it, so this block's content is a fragment even if the text reads as though it finished.",
        "Treat an unclosed block as incomplete regardless of how it looks.",
      ));
    }
  }

  for (const tc of toolCalls) {
    if (!tc.complete) {
      findings.push(f(
        "LLM-SSE-TOOL-JSON-INCOMPLETE", "high", "reliability",
        `Tool call arguments for ${tc.name} do not parse`,
        tc.name,
        "Tool arguments arrive as a series of input_json_delta fragments that mean nothing individually and have to be concatenated in order. An incomplete concatenation is the normal appearance of a stream that was cut off mid-call, and it is also what you get if fragments were dropped or reordered.",
        "Accumulate every partial_json for the block and parse only after content_block_stop. Never parse a fragment on arrival, and never assume a fragment is a whole JSON value.",
        tc.input.length > 200 ? tc.input.slice(0, 197) + "..." : tc.input,
      ));
    }
  }

  if (usage !== null) {
    const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
    const cacheWrite = Number(usage.cache_creation_input_tokens ?? 0);
    const plain = Number(usage.input_tokens ?? 0);
    if (cacheRead > 0 || cacheWrite > 0) {
      findings.push(f(
        "LLM-SSE-USAGE-SPLIT", "info", "cost",
        `Prompt was ${(plain + cacheRead + cacheWrite).toLocaleString("en-US")} tokens, of which input_tokens reports only ${plain.toLocaleString("en-US")}`,
        "usage",
        "input_tokens is the uncached remainder, not the whole prompt. The total is input_tokens plus cache_creation_input_tokens plus cache_read_input_tokens, and a dashboard reading the first field alone under-reports a cached workload by however well the cache is working.",
        "Sum all three when reconciling against an invoice.",
        `input ${plain.toLocaleString("en-US")}, cache read ${cacheRead.toLocaleString("en-US")}, cache write ${cacheWrite.toLocaleString("en-US")}`,
      ));
    }
  }

  if (dialect === "openai" && !sawDone) {
    findings.push(f(
      "LLM-SSE-NO-DONE", "medium", "reliability",
      "The stream has no [DONE] sentinel",
      "data: [DONE]",
      "This dialect ends with a literal `data: [DONE]` frame rather than a typed event. Its absence means the capture is truncated, and a client that waits for it will hang rather than finish.",
      "Check the capture. In a client, also break on the underlying connection closing, not only on the sentinel.",
    ));
  }

  const parts: string[] = [];
  if (model !== null) parts.push(`Model: ${model}`);
  if (stopReason !== null) parts.push(`Stop reason: ${stopReason}${stop !== undefined && stop !== null ? ` (${stop.meaning})` : ""}`);
  if (usage !== null) parts.push(`Usage: ${JSON.stringify(usage)}`);
  parts.push("");
  if (text !== "") {
    parts.push("--- text ---", text, "");
  }
  for (const tc of toolCalls) {
    parts.push(`--- tool call: ${tc.name}${tc.complete ? "" : "  (INCOMPLETE)"} ---`, tc.input, "");
  }
  if (text === "" && toolCalls.length === 0) {
    parts.push("(no content blocks produced any output)");
  }

  const complete = stop !== undefined && stop !== null && stop.complete
    && (dialect === "openai" ? sawDone : sawMessageStop);

  return {
    verdict: complete
      ? ok(
        `Complete response, ${events} events`,
        `${text.length.toLocaleString("en-US")} characters of text${toolCalls.length > 0 ? ` and ${toolCalls.length} tool call${toolCalls.length === 1 ? "" : "s"}` : ""}.`,
      )
      : bad(
        stopReason === null ? "Incomplete: the stream did not finish" : `Incomplete: ${stopReason}`,
        `${events} events, ${text.length.toLocaleString("en-US")} characters of text recovered.`,
      ),
    findings,
    formatted: parts.join("\n"),
    formattedLabel: "Reassembled",
    formattedApply: false,
  };
}

// --- 2. Tool definition converter -------------------------------------------

type ToolFormat = "anthropic" | "openai" | "mcp";

const detectFormat = (t: Json): ToolFormat | null => {
  if (t.type === "function" && isObject(t.function)) return "openai";
  if (isObject(t.input_schema)) return "anthropic";
  if (isObject(t.inputSchema)) return "mcp";
  if (isObject(t.parameters) && typeof t.name === "string") return "openai";
  return null;
};

export function convertToolDefinition(input: string): AnalysisResult {
  const text = input.trim();
  if (text === "")
    return empty("Paste a tool definition in Anthropic, OpenAI or MCP format. The target format is picked automatically, or set it with a `to:` line above the JSON.");

  // An optional `to: openai` directive on the first line.
  let target: ToolFormat | null = null;
  let body = text;
  const directive = /^to\s*[:=]\s*(anthropic|openai|mcp)\s*\n/i.exec(text);
  if (directive !== null) {
    target = directive[1].toLowerCase() as ToolFormat;
    body = text.slice(directive[0].length);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (err) {
    return {
      verdict: bad("Not valid JSON", err instanceof Error ? err.message : String(err)),
      findings: [],
    };
  }

  const list = Array.isArray(parsed) ? parsed
    : isObject(parsed) && Array.isArray(parsed.tools) ? parsed.tools
      : [parsed];

  const findings: Finding[] = [];
  const converted: unknown[] = [];
  let sourceFormat: ToolFormat | null = null;

  for (const raw of list) {
    if (!isObject(raw)) continue;
    const from = detectFormat(raw);
    if (from === null) {
      findings.push(f(
        "LLM-TOOL-FORMAT-UNKNOWN", "high", "validity",
        "Cannot tell which format this is",
        typeof raw.name === "string" ? raw.name : "tool",
        "A tool is recognised by its schema field: input_schema for Anthropic, parameters under a function object for OpenAI, inputSchema for MCP. None of the three is present.",
        "Check the schema field name. The three formats differ mainly in that one field, which is exactly why they get mixed up.",
      ));
      continue;
    }
    sourceFormat ??= from;

    // Normalise to a common shape, then emit the target.
    const fn = from === "openai" && isObject(raw.function) ? raw.function : raw;
    const name = typeof fn.name === "string" ? fn.name : "";
    const description = typeof fn.description === "string" ? fn.description : "";
    const schema = (isObject(fn.input_schema) ? fn.input_schema
      : isObject(fn.inputSchema) ? fn.inputSchema
        : isObject(fn.parameters) ? fn.parameters
          : {}) as Json;
    const strict = fn.strict === true || raw.strict === true;

    const to: ToolFormat = target ?? (from === "anthropic" ? "openai" : "anthropic");

    if (to === "anthropic") {
      const out: Json = { name, description, input_schema: schema };
      if (strict) out.strict = true;
      converted.push(out);
    } else if (to === "openai") {
      const out: Json = {
        type: "function",
        function: { name, description, parameters: schema, ...(strict ? { strict: true } : {}) },
      };
      converted.push(out);
    } else {
      const out: Json = { name, description, inputSchema: schema };
      if (isObject(raw.annotations)) out.annotations = raw.annotations;
      converted.push(out);
    }

    // Fields with no equivalent, named rather than dropped in silence.
    if (from === "mcp" && to !== "mcp" && isObject(raw.annotations)) {
      findings.push(f(
        "LLM-TOOL-ANNOTATIONS-LOST", "medium", "validity",
        "MCP annotations have no equivalent in the target format",
        name,
        "readOnlyHint, destructiveHint, idempotentHint and openWorldHint are MCP-only. They are what an MCP client uses to decide which calls need human confirmation, and there is nowhere to put them in a plain tool definition.",
        "If the calling side needs to gate destructive tools, carry the flag yourself: a naming convention, or a list held next to the tool definitions.",
        Object.keys(raw.annotations).join(", "),
      ));
    }
    if (from === "mcp" && to !== "mcp" && typeof raw.outputSchema === "object" && raw.outputSchema !== null) {
      findings.push(f(
        "LLM-TOOL-OUTPUT-SCHEMA-LOST", "medium", "validity",
        "outputSchema has no equivalent in the target format",
        name,
        "MCP lets a tool declare the shape of what it returns. The other formats describe inputs only, so the guarantee is dropped and the caller has to validate results itself.",
        "Validate the tool result on your side, or keep the schema alongside your own code.",
      ));
    }
    if (to === "mcp" && strict) {
      findings.push(f(
        "LLM-TOOL-STRICT-LOST", "low", "validity",
        "strict has no equivalent in MCP",
        name,
        "strict is a provider feature that constrains decoding to the schema. MCP has no such flag, so a schema that was guaranteed to validate becomes advisory once it is served over MCP.",
        "Validate arguments in the tool, which is what you should be doing regardless.",
      ));
    }
    if (name === "") {
      findings.push(f(
        "LLM-TOOL-NO-NAME", "high", "validity",
        "The tool has no name",
        "name",
        "Every format requires it, and it is the identifier the model calls.",
        "Add a name.",
      ));
    }
    if (description === "") {
      findings.push(f(
        "LLM-TOOL-NO-DESCRIPTION", "high", "reliability",
        "The tool has no description",
        name || "tool",
        "The description is how the model decides whether to call this. Without one it has only the name.",
        "Say what it does and, more importantly, when to call it.",
      ));
    }
    if (strict) {
      const needsAdditional = schema.type === "object" && schema.additionalProperties !== false;
      if (needsAdditional) {
        findings.push(f(
          "LLM-TOOL-STRICT-ADDITIONAL", "high", "validity",
          "strict is set but the schema does not have additionalProperties: false",
          name || "tool",
          "Strict mode requires additionalProperties: false on every object in the schema, and every property listed in required. A schema that omits it is rejected when the request is made, not when the tool is called.",
          "Add \"additionalProperties\": false to each object, and list every property in required.",
        ));
      }
    }
  }

  if (converted.length === 0) {
    return { verdict: bad("Nothing converted", "No recognisable tool definitions in the input."), findings };
  }

  const to: ToolFormat = target ?? (sourceFormat === "anthropic" ? "openai" : "anthropic");
  const labels: Record<ToolFormat, string> = {
    anthropic: "Anthropic Messages API",
    openai: "OpenAI function calling",
    mcp: "MCP tool definition",
  };

  findings.push(f(
    "LLM-TOOL-SCHEMA-UNCHANGED", "info", "validity",
    "The JSON Schema itself is passed through unchanged",
    "schema",
    "The three formats differ in their envelope, not in the schema language, so conversion is a rename of one field and a change of nesting. What does differ is which keywords each side ENFORCES, and that is not visible in the document.",
    "Run the converted schema through the strict mode checker if the target uses constrained decoding. A schema that is merely advisory in one place is a rejected request in another.",
  ));

  const output = converted.length === 1 ? converted[0] : converted;

  return {
    verdict: ok(
      `${converted.length} tool${converted.length === 1 ? "" : "s"} converted to ${labels[to]}`,
      sourceFormat === null ? "" : `From ${labels[sourceFormat]}.`,
    ),
    findings,
    formatted: JSON.stringify(output, null, 2) + "\n",
    formattedLabel: labels[to],
    formattedNote: "Add a first line of `to: anthropic`, `to: openai` or `to: mcp` above the JSON to pick the target explicitly.",
    formattedApply: false,
  };
}

// --- 3. Strict mode JSON Schema checker -------------------------------------

/** Keywords a constrained decoder refuses outright rather than ignoring. */
const STRICT_REJECTED: Record<string, string> = {
  minimum: "numeric bounds are not supported",
  maximum: "numeric bounds are not supported",
  exclusiveMinimum: "numeric bounds are not supported",
  exclusiveMaximum: "numeric bounds are not supported",
  multipleOf: "divisibility is not supported",
  minLength: "string length bounds are not supported",
  maxLength: "string length bounds are not supported",
  pattern: "regular expressions are not supported",
  minItems: "array length bounds are not supported",
  maxItems: "array length bounds are not supported",
  uniqueItems: "array uniqueness is not supported",
  minProperties: "object size bounds are not supported",
  maxProperties: "object size bounds are not supported",
  patternProperties: "regex-matched properties are not supported",
  contains: "array containment is not supported",
  propertyNames: "constraints on key names are not supported",
  if: "conditional schemas are not supported",
  then: "conditional schemas are not supported",
  else: "conditional schemas are not supported",
  not: "negated schemas are not supported",
  dependentRequired: "conditional requirements are not supported",
  dependentSchemas: "conditional schemas are not supported",
};

/** String formats a constrained decoder does understand. */
const SUPPORTED_FORMATS = new Set([
  "date-time", "time", "date", "duration",
  "email", "hostname", "uri", "ipv4", "ipv6", "uuid",
]);

export function checkStrictSchema(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a JSON schema, a tool definition, or an output_config format object.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    return {
      verdict: bad("Not valid JSON", err instanceof Error ? err.message : String(err)),
      findings: [],
    };
  }
  if (!isObject(parsed)) {
    return { verdict: bad("Not a JSON object", "A schema is an object."), findings: [] };
  }

  // Unwrap the several envelopes this gets pasted inside.
  let schema: Json = parsed;
  if (isObject(parsed.input_schema)) schema = parsed.input_schema;
  else if (isObject(parsed.inputSchema)) schema = parsed.inputSchema;
  else if (isObject(parsed.function) && isObject(parsed.function.parameters)) schema = parsed.function.parameters;
  else if (isObject(parsed.parameters)) schema = parsed.parameters;
  else if (isObject(parsed.format) && isObject(parsed.format.schema)) schema = parsed.format.schema;
  else if (isObject(parsed.schema)) schema = parsed.schema;

  const findings: Finding[] = [];
  const rejected: Array<{ keyword: string; path: string }> = [];
  const missingAdditional: string[] = [];
  const missingRequired: Array<{ path: string; props: string[] }> = [];
  const badFormats: Array<{ path: string; value: string }> = [];
  let selfRef = false;
  let externalRef = false;
  let objects = 0;

  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > 40 || !isObject(node)) return;

    for (const key of Object.keys(node)) {
      if (key in STRICT_REJECTED) rejected.push({ keyword: key, path: path || "(root)" });
    }

    if (typeof node.$ref === "string") {
      if (node.$ref === "#") selfRef = true;
      else if (!node.$ref.startsWith("#")) externalRef = true;
    }

    if (typeof node.format === "string" && !SUPPORTED_FORMATS.has(node.format)) {
      badFormats.push({ path: path || "(root)", value: node.format });
    }

    if (node.type === "object") {
      objects++;
      if (node.additionalProperties !== false) missingAdditional.push(path || "(root)");
      const props = isObject(node.properties) ? Object.keys(node.properties) : [];
      const required = Array.isArray(node.required)
        ? node.required.filter((x): x is string => typeof x === "string")
        : [];
      const notRequired = props.filter((n) => !required.includes(n));
      if (notRequired.length > 0) missingRequired.push({ path: path || "(root)", props: notRequired });
    }

    if (isObject(node.properties)) {
      for (const [k, v] of Object.entries(node.properties)) walk(v, `${path}/properties/${k}`, depth + 1);
    }
    if (isObject(node.items)) walk(node.items, `${path}/items`, depth + 1);
    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      const branch = node[key];
      if (Array.isArray(branch)) branch.forEach((v, i) => walk(v, `${path}/${key}/${i}`, depth + 1));
    }
    const defs = node.$defs ?? node.definitions;
    if (isObject(defs)) {
      for (const [k, v] of Object.entries(defs)) walk(v, `${path}/$defs/${k}`, depth + 1);
    }
  };

  walk(schema, "", 0);

  if (selfRef) {
    findings.push(f(
      "LLM-STRICT-RECURSIVE", "critical", "validity",
      "A recursive schema, which strict mode cannot compile",
      "$ref: #",
      "Constrained decoding needs a schema with a bounded shape so it can be turned into a grammar. A self-reference has no bound, so the request is rejected at validation time rather than producing bad output.",
      "Flatten to a fixed depth, or take the nested part as a JSON string and parse it yourself. A string field with the shape described in its description works well and costs one parse.",
    ));
  }

  if (externalRef) {
    findings.push(f(
      "LLM-STRICT-EXTERNAL-REF", "critical", "validity",
      "A $ref pointing outside the document",
      "$ref",
      "Nothing fetches a remote schema. The reference cannot be resolved, so the schema cannot be compiled.",
      "Inline the definition, or move it into $defs in the same document.",
    ));
  }

  if (rejected.length > 0) {
    const byKeyword = new Map<string, string[]>();
    for (const r of rejected) {
      const list = byKeyword.get(r.keyword) ?? [];
      list.push(r.path);
      byKeyword.set(r.keyword, list);
    }
    findings.push(f(
      "LLM-STRICT-REJECTED-KEYWORDS", "critical", "validity",
      `${byKeyword.size} keyword${byKeyword.size === 1 ? "" : "s"} that strict mode rejects`,
      "schema",
      "These are valid JSON Schema and are refused by a constrained decoder, because they express constraints a grammar cannot enforce during generation. The failure is at request time with a schema error, not at generation time. Note that the same keywords in a NON-strict schema are accepted and then silently ignored, which is why the same document behaves differently in the two modes.",
      "Remove them from the schema and enforce them after parsing. Put the constraint in the property's description as well, since that does influence what the model generates: \"between 1 and 100\" earns its place where a maximum keyword does not.",
      [...byKeyword.entries()]
        .map(([k, paths]) => `${k}: ${STRICT_REJECTED[k]}  (${paths.slice(0, 3).join(", ")})`)
        .join("\n"),
    ));
  }

  if (missingAdditional.length > 0) {
    findings.push(f(
      "LLM-STRICT-ADDITIONAL-PROPERTIES", "critical", "validity",
      `${missingAdditional.length} object${missingAdditional.length === 1 ? "" : "s"} without additionalProperties: false`,
      missingAdditional.slice(0, 4).join(", "),
      "Strict mode requires it on every object, not only the root, and the default of true is what you get by leaving it out. This is the most common reason a schema that looks fine is rejected.",
      "Add \"additionalProperties\": false to each object schema, including ones nested inside properties, items and anyOf branches.",
    ));
  }

  if (missingRequired.length > 0) {
    const total = missingRequired.reduce((n, m) => n + m.props.length, 0);
    findings.push(f(
      "LLM-STRICT-ALL-REQUIRED", "critical", "validity",
      `${total} propert${total === 1 ? "y is" : "ies are"} not listed in required`,
      missingRequired.slice(0, 3).map((m) => `${m.path || "(root)"}: ${m.props.join(", ")}`).join("; "),
      "Strict mode requires EVERY property to be in the required array. Optionality is expressed by making the type nullable instead, which is unintuitive and is the second most common rejection after additionalProperties.",
      "List every property in required. For one that is genuinely optional, keep it required and give it an anyOf with a null branch so the model can decline to fill it in.",
    ));
  }

  if (badFormats.length > 0) {
    findings.push(f(
      "LLM-STRICT-FORMAT", "high", "validity",
      `${badFormats.length} unsupported string format${badFormats.length === 1 ? "" : "s"}`,
      badFormats.slice(0, 4).map((b) => `${b.value} at ${b.path}`).join(", "),
      `The supported set is ${[...SUPPORTED_FORMATS].join(", ")}. Anything else is either rejected or ignored depending on the mode, and neither outcome is the one you wanted.`,
      "Use a supported format, or drop the keyword and describe the expected shape in the property's description with an example.",
    ));
  }

  findings.push(f(
    "LLM-STRICT-FIRST-CALL", "info", "cost",
    "The first request with a new schema pays a compilation cost",
    "latency",
    "A schema is compiled into a grammar the first time it is seen and then cached for about a day. A workload that generates a fresh schema per request never hits that cache and pays the cost every time.",
    "Keep schemas stable and reuse them. Generating a schema dynamically per request is the thing to avoid.",
  ));

  const blocking = findings.filter((x) => x.severity === "critical").length;

  return {
    verdict: blocking === 0
      ? ok(
        `Survives strict mode: ${objects} object${objects === 1 ? "" : "s"} checked`,
        "Nothing here would be rejected by a constrained decoder.",
      )
      : bad(
        `${blocking} thing${blocking === 1 ? "" : "s"} strict mode will reject`,
        `${objects} object${objects === 1 ? "" : "s"} checked. These fail at request time, not at generation time.`,
      ),
    findings,
  };
}
