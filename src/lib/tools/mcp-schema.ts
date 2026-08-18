// MCP tool schemas, tool definitions and resource URIs.
//
// These three share a failure mode: the server is correct by its own lights and
// the model still cannot use it. A schema keyword the client drops, two tools
// whose descriptions do not distinguish them, a URI template written as a glob.
// None of these produce an error anywhere; they produce a model that picks the
// wrong tool, or no tool.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to check", what),
  findings: [],
});

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const parseJson = (text: string): { value: unknown } | { error: string } => {
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
};

/**
 * The four shapes people paste when they mean "my tool list".
 *
 * Exported because `mcp-poison.ts` reads the same input, and two parsers that
 * disagree about what counts as a tool list is a way for one tool to scan
 * something the other refused. A visitor pastes what their client logged, which
 * is the whole JSON-RPC envelope as often as it is the array.
 */
export const readToolList = (
  input: string,
): { tools: unknown[] } | { error: string; detail: string } => {
  const parsed = parseJson(input);
  if ("error" in parsed) return { error: "Not valid JSON", detail: parsed.error };

  const v = parsed.value;
  if (Array.isArray(v)) return { tools: v };
  if (isObject(v) && Array.isArray(v.tools)) return { tools: v.tools };
  if (isObject(v) && isObject(v.result) && Array.isArray(v.result.tools))
    return { tools: v.result.tools };
  if (isObject(v) && typeof v.name === "string") return { tools: [v] };

  return {
    error: "No tool array found",
    detail: "Expected a tools/list response, an object with a tools array, or a bare array of tool definitions.",
  };
};

/**
 * JSON Schema keywords that are widely dropped rather than enforced when a
 * schema is handed to a model.
 *
 * The distinction that matters: a keyword being "unsupported" does not mean the
 * request is rejected. It means the constraint is not applied, so the model may
 * produce a value that violates it and the tool receives it. Validation has to
 * happen in the tool, not in the schema.
 */
const WEAK_KEYWORDS: Record<string, string> = {
  minimum: "a numeric lower bound",
  maximum: "a numeric upper bound",
  exclusiveMinimum: "a numeric bound",
  exclusiveMaximum: "a numeric bound",
  multipleOf: "a divisibility constraint",
  minLength: "a string length bound",
  maxLength: "a string length bound",
  pattern: "a regular expression constraint",
  minItems: "an array length bound",
  maxItems: "an array length bound",
  uniqueItems: "an array uniqueness constraint",
  minProperties: "an object size bound",
  maxProperties: "an object size bound",
  patternProperties: "property matching by regex",
  dependentRequired: "a conditional requirement",
  dependentSchemas: "a conditional schema",
  if: "a conditional branch",
  then: "a conditional branch",
  else: "a conditional branch",
  not: "a negated schema",
  contains: "an array containment constraint",
  propertyNames: "a constraint on key names",
};

/** Walk a schema, calling `visit` for every subschema with its JSON pointer. */
function walkSchema(
  node: unknown,
  path: string,
  visit: (node: Json, path: string) => void,
  depth = 0,
): void {
  if (depth > 40 || !isObject(node)) return;
  visit(node, path);

  const props = node.properties;
  if (isObject(props)) {
    for (const [k, v] of Object.entries(props)) {
      walkSchema(v, `${path}/properties/${k}`, visit, depth + 1);
    }
  }
  if (isObject(node.items)) walkSchema(node.items, `${path}/items`, visit, depth + 1);
  if (Array.isArray(node.items)) {
    node.items.forEach((v, i) => walkSchema(v, `${path}/items/${i}`, visit, depth + 1));
  }
  if (isObject(node.additionalProperties)) {
    walkSchema(node.additionalProperties, `${path}/additionalProperties`, visit, depth + 1);
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    const branch = node[key];
    if (Array.isArray(branch)) {
      branch.forEach((v, i) => walkSchema(v, `${path}/${key}/${i}`, visit, depth + 1));
    }
  }
  const defs = node.$defs ?? node.definitions;
  if (isObject(defs)) {
    for (const [k, v] of Object.entries(defs)) {
      walkSchema(v, `${path}/$defs/${k}`, visit, depth + 1);
    }
  }
}

/** Collect every $ref target in a schema, with where it appeared. */
function collectRefs(schema: unknown): Array<{ ref: string; at: string }> {
  const out: Array<{ ref: string; at: string }> = [];
  walkSchema(schema, "", (node, path) => {
    if (typeof node.$ref === "string") out.push({ ref: node.$ref, at: path || "(root)" });
  });
  return out;
}

// --- 1. Tool inputSchema validator ------------------------------------------

/**
 * Check one tool's inputSchema, or a whole tool definition object.
 *
 * Accepts either shape because both get pasted: people copy the `inputSchema`
 * out of a tools/list response, and they also copy the whole tool object.
 */
export function validateToolSchema(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a tool's inputSchema, or the whole tool object from a tools/list response.");

  const parsed = parseJson(input);
  if ("error" in parsed) {
    return { verdict: bad("Not valid JSON", parsed.error), findings: [] };
  }

  if (!isObject(parsed.value)) {
    return {
      verdict: bad("Not a JSON object", "A schema is an object."),
      findings: [],
    };
  }

  const root = parsed.value;
  const findings: Finding[] = [];

  // Unwrap a whole tool definition if that is what was pasted.
  let schema: Json;
  let toolName: string | null = null;
  if (isObject(root.inputSchema)) {
    schema = root.inputSchema;
    toolName = typeof root.name === "string" ? root.name : null;
  } else if (isObject(root.input_schema)) {
    // The Anthropic API spelling. Worth naming, because pasting an Anthropic
    // tool into an MCP server is a real and silent mistake.
    schema = root.input_schema;
    toolName = typeof root.name === "string" ? root.name : null;
    findings.push(f(
      "MCP-SCHEMA-SNAKE-CASE", "high", "validity",
      "The field is input_schema, which is the Anthropic API spelling, not MCP's",
      "input_schema",
      "MCP uses inputSchema in camelCase. A tool whose schema is under input_schema is read by the client as a tool with no schema at all, so the model is told the tool takes no arguments and calls it with none.",
      "Rename it to inputSchema. The two protocols are close enough that this survives review.",
    ));
  } else {
    schema = root;
  }

  const where = toolName === null ? "inputSchema" : `${toolName}.inputSchema`;

  if (schema.type !== "object") {
    findings.push(f(
      "MCP-SCHEMA-ROOT-TYPE", "critical", "validity",
      schema.type === undefined
        ? "The schema has no type at the root"
        : `The root type is ${JSON.stringify(schema.type)}, and it must be "object"`,
      where,
      "A tool's arguments are always a named set, so the root of an inputSchema is an object schema. A root of type string or array has no property names for the model to fill in, and clients either reject the tool or drop it from the list without saying so.",
      "Set \"type\": \"object\" at the root and put the arguments under properties, even for a single argument.",
    ));
  }

  const props = schema.properties;
  const hasProps = isObject(props);

  if (!hasProps && schema.type === "object") {
    findings.push(f(
      "MCP-SCHEMA-NO-PROPERTIES", "medium", "validity",
      "An object schema with no properties",
      where,
      "This declares a tool that takes an argument object with nothing in it. That is valid and occasionally correct, for a tool that genuinely takes no arguments, but it is far more often a schema that was not filled in.",
      "Add \"properties\": {} explicitly if the tool really takes nothing, so the intent is readable.",
    ));
  }

  const required = Array.isArray(schema.required)
    ? schema.required.filter((x): x is string => typeof x === "string")
    : [];

  if ("required" in schema && !Array.isArray(schema.required)) {
    findings.push(f(
      "MCP-SCHEMA-REQUIRED-TYPE", "high", "validity",
      "required must be an array of property names",
      where,
      "A boolean here is the JSON Schema draft-3 spelling, where required was a flag on each property. In every current draft it is an array on the parent object.",
      "Write \"required\": [\"name\", \"other\"] on the object, not \"required\": true on each property.",
      JSON.stringify(schema.required),
    ));
  }

  if (hasProps) {
    const names = Object.keys(props);

    for (const name of required) {
      if (!names.includes(name)) {
        findings.push(f(
          "MCP-SCHEMA-REQUIRED-MISSING", "high", "validity",
          `required names "${name}", which is not in properties`,
          where,
          "The model is told a property is mandatory and given no description, type or place to put it. Most validators reject any call at all, because the required property can never be satisfied.",
          `Either add ${name} to properties or remove it from required.`,
        ));
      }
    }

    let undescribed = 0;
    for (const [name, value] of Object.entries(props)) {
      if (!isObject(value)) {
        findings.push(f(
          "MCP-SCHEMA-PROP-NOT-OBJECT", "high", "validity",
          `Property ${name} is not a schema object`,
          `${where}.properties.${name}`,
          "Each entry under properties is itself a schema. A bare string such as \"string\" is a common shorthand from other formats and is not valid JSON Schema.",
          `Write { "type": "string", "description": "…" }.`,
        ));
        continue;
      }
      if (typeof value.description !== "string" || value.description.trim() === "") {
        undescribed++;
      }
      if (value.type === undefined && value.enum === undefined && value.$ref === undefined
        && value.anyOf === undefined && value.oneOf === undefined && value.const === undefined) {
        findings.push(f(
          "MCP-SCHEMA-PROP-NO-TYPE", "medium", "validity",
          `Property ${name} has no type`,
          `${where}.properties.${name}`,
          "A schema with no type accepts anything, so the model has nothing to constrain its guess and will supply whatever shape the description implies. That is usually a string where the tool wanted a number.",
          "Give it a type, or an enum, or a const.",
        ));
      }
      if (Array.isArray(value.type)) {
        findings.push(f(
          "MCP-SCHEMA-UNION-TYPE", "medium", "validity",
          `Property ${name} uses a type array`,
          `${where}.properties.${name}`,
          "A type array such as [\"string\", \"null\"] is valid JSON Schema and is not accepted everywhere a tool schema is consumed. Support for it is the most uneven part of the subset.",
          "Use anyOf with one branch per type, which is understood more widely. For an optional value, simply leave it out of required instead.",
          JSON.stringify(value.type),
        ));
      }
    }

    if (undescribed > 0) {
      findings.push(f(
        "MCP-SCHEMA-NO-DESCRIPTIONS", undescribed === names.length ? "high" : "medium", "reliability",
        `${undescribed} of ${names.length} properties have no description`,
        where,
        "The description is the only thing telling the model what a parameter means. A property called `id` with no description could be a database row, a user, a session or a request; the model picks one and is wrong roughly as often as you would expect.",
        "Describe each parameter in a sentence, including the format when it is not obvious. \"ISO 8601 date, for example 2026-07-30\" saves an entire failed call.",
      ));
    }
  }

  // Keywords that are accepted and then not applied.
  const weakFound = new Map<string, string[]>();
  walkSchema(schema, "", (node, path) => {
    for (const key of Object.keys(node)) {
      if (key in WEAK_KEYWORDS) {
        const list = weakFound.get(key) ?? [];
        list.push(path || "(root)");
        weakFound.set(key, list);
      }
    }
  });

  if (weakFound.size > 0) {
    const names = [...weakFound.keys()].sort();
    findings.push(f(
      "MCP-SCHEMA-WEAK-KEYWORDS", "medium", "reliability",
      `${names.length} keyword${names.length === 1 ? "" : "s"} that may be dropped rather than enforced`,
      where,
      "These are valid JSON Schema and are frequently not applied when the schema is handed to a model. Nothing errors: the constraint is simply absent, so the model may produce a value that violates it and your tool receives it. Under a strict structured-output mode the same keywords are rejected outright instead, which at least fails loudly.",
      "Keep them for documentation if you like, but validate in the tool as well. Put the constraint in the description too, because that part the model does read: \"between 1 and 100\" is more effective than a maximum keyword.",
      names.map((n) => `${n} (${WEAK_KEYWORDS[n]}) at ${(weakFound.get(n) ?? []).slice(0, 2).join(", ")}`).join("\n"),
    ));
  }

  // Recursion, which is the one thing strict modes uniformly refuse.
  const refs = collectRefs(schema);
  const localDefs = new Set<string>();
  const defsObj = schema.$defs ?? schema.definitions;
  if (isObject(defsObj)) for (const k of Object.keys(defsObj)) {
    localDefs.add(`#/$defs/${k}`);
    localDefs.add(`#/definitions/${k}`);
  }

  for (const { ref, at } of refs) {
    if (!ref.startsWith("#")) {
      findings.push(f(
        "MCP-SCHEMA-EXTERNAL-REF", "high", "validity",
        "A $ref pointing outside this document",
        `${where}${at}`,
        "Nothing on the receiving side fetches a remote schema. The reference is left unresolved, so that branch of the schema is effectively empty and the model is told nothing about the property.",
        "Inline the definition, or move it into $defs in the same document.",
        ref,
      ));
    } else if (ref !== "#" && localDefs.size > 0 && !localDefs.has(ref) && !ref.startsWith("#/properties")) {
      findings.push(f(
        "MCP-SCHEMA-DANGLING-REF", "high", "validity",
        "A $ref that does not resolve within this document",
        `${where}${at}`,
        "The pointer names something that is not there. Resolution fails silently in most consumers and the subschema becomes unconstrained.",
        "Check the pointer against the keys actually present under $defs.",
        ref,
      ));
    }
    if (ref === "#") {
      findings.push(f(
        "MCP-SCHEMA-RECURSIVE", "high", "validity",
        "The schema references itself, which strict structured output rejects",
        `${where}${at}`,
        "A recursive schema has no bounded shape, so a constrained decoder cannot compile it. Where the schema is merely advisory this works; under strict tool use or structured outputs it is refused with a schema error at request time.",
        "Flatten the recursion to a fixed depth, or take the nested structure as a JSON string and parse it in the tool.",
      ));
    }
  }

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  const propCount = hasProps ? Object.keys(props).length : 0;

  return {
    verdict: blocking === 0
      ? ok(
        `Valid: ${propCount} propert${propCount === 1 ? "y" : "ies"}, ${required.length} required`,
        toolName === null ? "Usable as an inputSchema." : `Schema for ${toolName}.`,
      )
      : bad(
        `${blocking} problem${blocking === 1 ? "" : "s"} in the schema`,
        `${propCount} propert${propCount === 1 ? "y" : "ies"}, ${required.length} required.`,
      ),
    findings,
  };
}

// --- 2. Tool definition linter ----------------------------------------------

/** Tool name rule that the strictest common consumer applies. */
const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Words too generic to distinguish one tool from another. */
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "for", "on", "with", "from",
  "this", "that", "it", "is", "be", "by", "as", "at", "if", "you", "your",
  "use", "used", "using", "get", "return", "returns", "tool", "will", "can",
]);

const contentWords = (s: string): Set<string> =>
  new Set(
    s.toLowerCase().split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );

export function lintToolDefinitions(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a tools/list response, or a JSON array of tool definitions.");

  // Accept a tools/list response, its result, or a bare array. Shared with the
  // poisoning scanner rather than restated, so both read the same thing.
  const read = readToolList(input);
  if ("error" in read) {
    return { verdict: bad(read.error, read.detail), findings: [] };
  }
  const tools = read.tools;

  if (tools.length === 0) {
    return { verdict: ok("No tools", "The list is empty."), findings: [] };
  }

  const findings: Finding[] = [];
  const seen = new Map<string, number>();
  const described: Array<{ name: string; words: Set<string> }> = [];

  tools.forEach((raw, i) => {
    if (!isObject(raw)) {
      findings.push(f(
        "MCP-LINT-NOT-OBJECT", "high", "validity",
        `Entry ${i} is not an object`,
        `tools[${i}]`,
        "Each element of the tools array is a tool definition object.",
        "Give it { name, description, inputSchema }.",
      ));
      return;
    }

    const name = typeof raw.name === "string" ? raw.name : "";
    const label = name === "" ? `tools[${i}]` : name;

    if (name === "") {
      findings.push(f(
        "MCP-LINT-NO-NAME", "critical", "validity",
        "A tool with no name",
        label,
        "The name is the identifier the model calls and the client namespaces. Without it the tool cannot be invoked at all.",
        "Add a name.",
      ));
    } else {
      if (!TOOL_NAME_RE.test(name)) {
        const why = name.length > 64
          ? `it is ${name.length} characters, and 64 is the limit the strictest consumer applies`
          : "it contains something outside letters, digits, underscore and hyphen";
        findings.push(f(
          "MCP-LINT-NAME-SHAPE", "high", "validity",
          `The name is rejected by at least one consumer because ${why}`,
          label,
          "Clients prefix the server name onto each tool name, so the combined string is longer than what you wrote here. A name that is legal on its own can exceed the limit once prefixed, and a dot or space is rejected outright.",
          "Use letters, digits, underscore and hyphen, and leave room for the prefix. Roughly forty characters is a safe ceiling.",
          name,
        ));
      }
      const prev = seen.get(name);
      if (prev !== undefined) {
        findings.push(f(
          "MCP-LINT-DUPLICATE", "critical", "validity",
          "Two tools share a name",
          label,
          `Also declared at index ${prev}. Which one the model reaches is undefined: most clients keep the last and drop the first without reporting it, so a tool silently stops existing.`,
          "Rename one of them.",
        ));
      }
      seen.set(name, i);
    }

    const description = typeof raw.description === "string" ? raw.description.trim() : "";

    if (description === "") {
      findings.push(f(
        "MCP-LINT-NO-DESCRIPTION", "high", "reliability",
        "A tool with no description",
        label,
        "The description is the entire basis on which a model decides whether to call this tool. With only a name to go on it will guess from the name, which works for get_weather and fails for anything with a domain-specific term in it.",
        "Write one or two sentences saying what the tool does AND when to call it. The second half matters more: a description that only says what the tool does under-triggers.",
      ));
    } else {
      if (description.length < 20) {
        findings.push(f(
          "MCP-LINT-DESCRIPTION-THIN", "medium", "reliability",
          `The description is ${description.length} characters`,
          label,
          "Too short to say when the tool applies. A model comparing several tools has nothing to discriminate on and falls back to name similarity.",
          "Say what it does and when to reach for it, and name the cases where it is the wrong choice.",
          description,
        ));
      }
      // The trigger condition is the half people leave out.
      if (!/\b(when|if|use this|call this|whenever|for questions|after|before)\b/i.test(description)) {
        findings.push(f(
          "MCP-LINT-NO-TRIGGER", "low", "reliability",
          "The description says what the tool does but not when to call it",
          label,
          "A description that only states capability under-triggers. Models reach for tools more reliably when the trigger condition is written out, and that lift comes from the tool's own description rather than the system prompt.",
          "Add a clause: \"Call this when the user asks about current prices or recent events.\"",
        ));
      }
      described.push({ name: name || `tools[${i}]`, words: contentWords(description) });
    }

    if (!isObject(raw.inputSchema)) {
      findings.push(f(
        "MCP-LINT-NO-SCHEMA", isObject(raw.input_schema) ? "high" : "critical", "validity",
        isObject(raw.input_schema)
          ? "The schema is under input_schema, which is the Anthropic spelling"
          : "A tool with no inputSchema",
        label,
        isObject(raw.input_schema)
          ? "MCP reads inputSchema. Under input_schema the client sees a tool with no schema and tells the model it takes no arguments."
          : "inputSchema is required on every tool. Without it the model is told the tool takes nothing.",
        isObject(raw.input_schema)
          ? "Rename input_schema to inputSchema."
          : "Add \"inputSchema\": { \"type\": \"object\", \"properties\": {} }.",
      ));
    } else if (raw.inputSchema.type !== "object") {
      findings.push(f(
        "MCP-LINT-SCHEMA-ROOT", "high", "validity",
        "inputSchema does not have type object at its root",
        label,
        "Tool arguments are always a named set, so the root schema is an object.",
        "Set \"type\": \"object\" and move the arguments under properties.",
      ));
    }

    const ann = raw.annotations;
    if (isObject(ann)) {
      if (ann.readOnlyHint === true && ann.destructiveHint === true) {
        findings.push(f(
          "MCP-LINT-ANNOTATION-CONTRADICTION", "medium", "validity",
          "readOnlyHint and destructiveHint are both true",
          label,
          "A read-only tool cannot be destructive. Clients use these to decide what needs human confirmation, so a contradiction means the tool is gated according to whichever flag that client happens to check first.",
          "Set readOnlyHint true for a tool that only reads, and destructiveHint true for one that can remove or overwrite. Not both.",
        ));
      }
      if (ann.destructiveHint === true && ann.idempotentHint !== true) {
        findings.push(f(
          "MCP-LINT-DESTRUCTIVE-NOT-IDEMPOTENT", "info", "reliability",
          "A destructive tool that is not marked idempotent",
          label,
          "Correct and worth knowing about. A retry after a timeout runs this twice, and the model cannot tell a timeout from a failure. Nothing in the protocol dedupes for you.",
          "If the operation can be made idempotent by taking a caller-supplied key, do that and set idempotentHint.",
        ));
      }
    } else if (raw.annotations !== undefined) {
      findings.push(f(
        "MCP-LINT-ANNOTATIONS-SHAPE", "low", "validity",
        "annotations is not an object",
        label,
        "annotations carries the hint flags and an optional human title.",
        "Use an object, or remove the field.",
      ));
    }
  });

  // Near-duplicate descriptions, which is what actually makes a model pick wrong.
  for (let i = 0; i < described.length; i++) {
    for (let j = i + 1; j < described.length; j++) {
      const a = described[i];
      const b = described[j];
      if (a.words.size < 3 || b.words.size < 3) continue;
      let shared = 0;
      for (const w of a.words) if (b.words.has(w)) shared++;
      const overlap = shared / Math.min(a.words.size, b.words.size);
      if (overlap >= 0.8) {
        findings.push(f(
          "MCP-LINT-AMBIGUOUS-PAIR", "medium", "reliability",
          `${a.name} and ${b.name} describe themselves almost identically`,
          `${a.name} / ${b.name}`,
          `${Math.round(overlap * 100)}% of the meaningful words are shared. A model choosing between them has no basis for the choice, so it picks by position or by name similarity and gets it right about half the time.`,
          "Say what makes each the right choice, not just what each does. \"Use this for a single record; use the bulk variant above ten.\" naming the other tool explicitly works well.",
        ));
      }
    }
  }

  // The standing cost of the tool list, measured exactly in bytes rather than
  // estimated in tokens. See the page for why this is not a token count.
  const serialized = JSON.stringify(tools);
  const bytes = new TextEncoder().encode(serialized).length;
  const lowEstimate = Math.round(bytes / 4.2);
  const highEstimate = Math.round(bytes / 2.9);

  findings.push(f(
    "MCP-LINT-CONTEXT-COST",
    bytes > 40000 ? "high" : bytes > 16000 ? "medium" : "info",
    "cost",
    `The tool definitions are ${bytes.toLocaleString("en-US")} bytes, paid on every request`,
    `${tools.length} tools`,
    "Tool definitions sit in the prompt prefix for the whole conversation, so this is not a one-off. It is also the part of the prefix that invalidates the most: adding or removing a tool mid-conversation changes byte zero and discards the entire prompt cache, not just the tool section.",
    bytes > 16000
      ? "Trim descriptions to what changes the model's decision, drop parameters nobody sets, and consider splitting rarely-used tools into a second server the client can enable separately."
      : "Nothing to do at this size. Keep the tool set stable within a conversation so the cache prefix survives.",
    `Roughly ${lowEstimate.toLocaleString("en-US")} to ${highEstimate.toLocaleString("en-US")} tokens. That range is a byte-based estimate, not a tokenizer result; for an exact figure use the provider's token counting endpoint.`,
  ));

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(
        `${tools.length} tool${tools.length === 1 ? "" : "s"}, nothing broken`,
        `${bytes.toLocaleString("en-US")} bytes of definitions on every request.`,
      )
      : bad(
        `${blocking} problem${blocking === 1 ? "" : "s"} across ${tools.length} tool${tools.length === 1 ? "" : "s"}`,
        `${bytes.toLocaleString("en-US")} bytes of definitions on every request.`,
      ),
    findings,
  };
}

// --- 3. Resource URI and template validator ---------------------------------

/**
 * RFC 6570 expression operators, and what each does to the expansion.
 *
 * MCP resource templates are RFC 6570, which is a bigger language than the
 * `{var}` most people use. Getting the operator wrong changes the output
 * silently rather than erroring.
 */
const OPERATORS: Record<string, { name: string; prefix: string; sep: string; named: boolean; reserved: boolean }> = {
  "": { name: "simple", prefix: "", sep: ",", named: false, reserved: false },
  "+": { name: "reserved", prefix: "", sep: ",", named: false, reserved: true },
  "#": { name: "fragment", prefix: "#", sep: ",", named: false, reserved: true },
  ".": { name: "label", prefix: ".", sep: ".", named: false, reserved: false },
  "/": { name: "path segment", prefix: "/", sep: "/", named: false, reserved: false },
  ";": { name: "path parameter", prefix: ";", sep: ";", named: true, reserved: false },
  "?": { name: "query", prefix: "?", sep: "&", named: true, reserved: false },
  "&": { name: "query continuation", prefix: "&", sep: "&", named: true, reserved: false },
};

/** Characters left unescaped under a reserved-expansion operator. */
const RESERVED_SAFE = ":/?#[]@!$&'()*+,;=";

const pctEncode = (s: string, reserved: boolean): string => {
  let out = "";
  for (const ch of s) {
    if (/[A-Za-z0-9\-._~]/.test(ch) || (reserved && RESERVED_SAFE.includes(ch))) {
      out += ch;
    } else {
      out += encodeURIComponent(ch).replace(/[!'()*]/g, (c) =>
        "%" + c.charCodeAt(0).toString(16).toUpperCase());
    }
  }
  return out;
};

interface Expression {
  raw: string;
  operator: string;
  vars: Array<{ name: string; explode: boolean; prefixLength: number | null }>;
}

/** Parse the `{…}` expressions out of a template. Returns null on a bad one. */
function parseTemplate(template: string): { expressions: Expression[]; errors: string[] } {
  const expressions: Expression[] = [];
  const errors: string[] = [];
  const re = /\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(template)) !== null) {
    const body = m[1];
    if (body === "") {
      errors.push("An empty expression {}");
      continue;
    }
    const opChar = body[0];
    const hasOp = opChar in OPERATORS && opChar !== "";
    const operator = hasOp ? opChar : "";
    if (!hasOp && !/[A-Za-z0-9_%]/.test(opChar)) {
      errors.push(`{${body}} starts with "${opChar}", which is not an RFC 6570 operator`);
      continue;
    }
    const list = (hasOp ? body.slice(1) : body).split(",");
    const vars: Expression["vars"] = [];
    for (const item of list) {
      const explode = item.endsWith("*");
      const bare = explode ? item.slice(0, -1) : item;
      const colon = bare.indexOf(":");
      let name = bare;
      let prefixLength: number | null = null;
      if (colon !== -1) {
        name = bare.slice(0, colon);
        const n = Number(bare.slice(colon + 1));
        if (!Number.isInteger(n) || n < 0 || n > 10000) {
          errors.push(`{${body}} has a prefix modifier that is not an integer under 10000`);
        } else {
          prefixLength = n;
        }
      }
      if (!/^[A-Za-z0-9_%.]+$/.test(name)) {
        errors.push(`"${name}" is not a valid variable name`);
        continue;
      }
      vars.push({ name, explode, prefixLength });
    }
    expressions.push({ raw: m[0], operator, vars });
  }

  // Unbalanced braces are the commonest template typo and the regex above
  // simply skips them, so count them separately.
  const opens = (template.match(/\{/g) ?? []).length;
  const closes = (template.match(/\}/g) ?? []).length;
  if (opens !== closes) {
    errors.push(`${opens} opening braces and ${closes} closing braces`);
  }

  return { expressions, errors };
}

/** Expand a template against variable values. Undefined variables are skipped. */
function expandTemplate(template: string, values: Map<string, string>): string {
  return template.replace(/\{([^{}]*)\}/g, (whole, body: string) => {
    if (body === "") return whole;
    const opChar = body[0];
    const hasOp = opChar in OPERATORS && opChar !== "";
    const op = OPERATORS[hasOp ? opChar : ""];
    const list = (hasOp ? body.slice(1) : body).split(",");
    const parts: string[] = [];

    for (const item of list) {
      const explode = item.endsWith("*");
      const bare = explode ? item.slice(0, -1) : item;
      const colon = bare.indexOf(":");
      const name = colon === -1 ? bare : bare.slice(0, colon);
      const maxLen = colon === -1 ? null : Number(bare.slice(colon + 1));

      const raw = values.get(name);
      if (raw === undefined || raw === "") {
        // An undefined variable contributes nothing; an empty one still
        // contributes its name under a named operator.
        if (raw === "" && op.named) parts.push(name + (op.prefix === ";" ? "" : "="));
        continue;
      }

      let value = raw;
      if (maxLen !== null && Number.isInteger(maxLen)) value = value.slice(0, maxLen);
      const encoded = pctEncode(value, op.reserved);

      if (op.named) {
        parts.push(op.prefix === ";" && value === "" ? name : `${name}=${encoded}`);
      } else {
        parts.push(encoded);
      }
    }

    if (parts.length === 0) return "";
    return op.prefix + parts.join(op.sep);
  });
}

export function validateResourceUri(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a resource URI or an RFC 6570 uriTemplate. Add variables as name=value on their own lines to see the expansion.");

  // The first non-empty line is the URI or template; later name=value lines
  // supply variables. This keeps a plain URI a one-line paste.
  const lines = input.split("\n");
  let template = "";
  const values = new Map<string, string>();

  for (const raw of lines) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (template === "") {
      // Strip a JSON wrapper if the whole uriTemplate field was pasted.
      const quoted = /^"?(?:uriTemplate|uri)"?\s*:\s*"(.*)"\s*,?$/.exec(line);
      template = quoted !== null ? quoted[1] : line.replace(/^"(.*)",?$/, "$1");
      continue;
    }
    const at = line.indexOf("=");
    if (at > 0) values.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }

  if (template === "") return empty("No URI on the first line.");

  const findings: Finding[] = [];
  const { expressions, errors } = parseTemplate(template);
  const isTemplate = expressions.length > 0 || template.includes("{");

  for (const e of errors) {
    findings.push(f(
      "MCP-URI-TEMPLATE-SYNTAX", "high", "validity",
      "The template does not parse as RFC 6570",
      "uriTemplate",
      `${e}. A template that does not parse is not matched against anything, so the resource is unreachable rather than reachable at a wrong address.`,
      "Fix the expression. Every one is {name}, optionally with a leading operator and a trailing * or :n.",
      template,
    ));
  }

  // Scheme.
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(template);
  if (schemeMatch === null) {
    findings.push(f(
      "MCP-URI-NO-SCHEME", "high", "validity",
      "The URI has no scheme",
      "uri",
      "A resource URI is absolute. Without a scheme it is a relative reference, and there is no base to resolve it against: the client has only the string the server gave it.",
      "Add one. file:// for local files, https:// for fetched documents, or a scheme of your own such as db:// or repo:// for anything else. A custom scheme is explicitly allowed.",
      template,
    ));
  } else {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === "file" && !template.startsWith("file:///") && !template.startsWith("file://{")) {
      findings.push(f(
        "MCP-URI-FILE-SLASHES", "medium", "validity",
        "A file URI with two slashes rather than three",
        "uri",
        "file://path parses path as a HOST, not a path, so file://etc/hosts refers to a host called etc. The empty authority in file:///etc/hosts is what makes the rest a path.",
        "Write file:///absolute/path, with three slashes.",
        template,
      ));
    }
    if (scheme === "http" && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(template)) {
      findings.push(f(
        "MCP-URI-PLAINTEXT", "medium", "security",
        "A plain HTTP resource URI",
        "uri",
        "The contents of this resource travel unencrypted, and resource contents are exactly the kind of thing a resource server exists to hold.",
        "Use https.",
      ));
    }
  }

  // The wrong-language mistake: a glob or a printf placeholder where a
  // template belongs.
  if (/\*(?![*}])|\?\?|\[\w+\]/.test(template.replace(/\{[^}]*\}/g, "")) && !isTemplate) {
    findings.push(f(
      "MCP-URI-GLOB", "high", "validity",
      "This looks like a glob pattern rather than a URI template",
      "uriTemplate",
      "A uriTemplate is RFC 6570, not a shell glob and not a regular expression. A * outside an expression is a literal asterisk in the URI, so the template matches exactly one address that happens to contain an asterisk.",
      "Use a named variable: file:///logs/{name}.log rather than file:///logs/*.log.",
      template,
    ));
  }

  if (/%(?![0-9A-Fa-f]{2})/.test(template)) {
    findings.push(f(
      "MCP-URI-BAD-PERCENT", "high", "validity",
      "A percent sign that is not a valid escape",
      "uri",
      "Percent must introduce two hex digits. A bare % is invalid and strict parsers reject the whole URI; lenient ones pass it through and the receiver decodes something unintended.",
      "Escape a literal percent as %25.",
      template,
    ));
  }

  if (/ /.test(template)) {
    findings.push(f(
      "MCP-URI-SPACE", "high", "validity",
      "The URI contains a literal space",
      "uri",
      "Spaces are not permitted in a URI. Some consumers encode it for you and some reject the string, so the same resource resolves in one client and not another.",
      "Encode it as %20, or use a variable so the expansion escapes it for you.",
    ));
  }

  if (isTemplate) {
    const allVars = expressions.flatMap((e) => e.vars.map((v) => v.name));
    const unique = [...new Set(allVars)];

    if (allVars.length !== unique.length) {
      findings.push(f(
        "MCP-URI-VAR-REPEATED", "low", "validity",
        "A variable appears in more than one expression",
        "uriTemplate",
        "Legal, and it means the same value is substituted in both places. Worth confirming that is what you meant rather than two variables that were given the same name.",
        "Rename one if they are different things.",
      ));
    }

    for (const e of expressions) {
      const op = OPERATORS[e.operator];
      if (e.operator === "+" || e.operator === "#") {
        findings.push(f(
          "MCP-URI-RESERVED-EXPANSION", "medium", "security",
          `{${e.operator}…} is reserved expansion: slashes and other delimiters are NOT escaped`,
          e.raw,
          "This is the whole point of the operator, and it is also how a path traversal gets in. A variable expanded with + can contain ../.. or a query string, and the resulting URI addresses something other than what the template implies.",
          "Use plain {var} unless you specifically need the variable to contribute path structure. If you do need it, validate the value in the server before using it to reach anything.",
        ));
      }
      if (e.operator === "/" ) {
        findings.push(f(
          "MCP-URI-PATH-OPERATOR", "info", "validity",
          `{/…} supplies its own leading slash`,
          e.raw,
          "The operator emits the separator, so writing a slash before it as well produces a double slash in the expansion.",
          "Write files{/path} rather than files/{/path}.",
        ));
      }
      for (const v of e.vars) {
        if (v.explode && !op.named && e.operator === "") {
          findings.push(f(
            "MCP-URI-EXPLODE-SIMPLE", "low", "validity",
            `{${v.name}*} on the simple operator joins a list with commas`,
            e.raw,
            "Explode on the simple operator produces comma-separated values, which is rarely what people expect from the asterisk. Under ? or / it produces repeated parameters or path segments instead.",
            "Use {?var*} for repeated query parameters or {/var*} for path segments.",
          ));
        }
      }
    }

    const missing = unique.filter((n) => !values.has(n));
    if (values.size > 0 && missing.length > 0) {
      findings.push(f(
        "MCP-URI-VAR-UNDEFINED", "medium", "validity",
        `${missing.length} variable${missing.length === 1 ? "" : "s"} had no value supplied`,
        missing.join(", "),
        "An undefined variable expands to nothing rather than to an error, so the URI is shorter than intended and usually still parses. That is how a template produces a valid address for the wrong resource.",
        "Supply every variable, or check that the server rejects a read for a URI with a component missing.",
      ));
    }
  }

  const expanded = isTemplate && values.size > 0
    ? expandTemplate(template, values)
    : null;

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  const varCount = new Set(expressions.flatMap((e) => e.vars.map((v) => v.name))).size;

  return {
    verdict: blocking === 0
      ? ok(
        isTemplate
          ? `Valid template, ${varCount} variable${varCount === 1 ? "" : "s"}`
          : "Valid resource URI",
        isTemplate
          ? (expanded !== null
            ? `Expands to ${expanded}`
            : "Add name=value lines below the template to see it expanded.")
          : "No template expressions, so this addresses one fixed resource.",
      )
      : bad(
        isTemplate ? "The template has problems" : "The URI has problems",
        `${blocking} would change or break what this addresses.`,
      ),
    findings,
    formatted: expanded === null ? undefined : expanded + "\n",
    formattedLabel: expanded === null ? undefined : "Expanded URI",
    formattedNote: expanded === null
      ? undefined
      : "Expanded per RFC 6570. Values are percent-encoded according to the operator: plain {var} escapes reserved characters, {+var} and {#var} do not.",
    formattedApply: false,
  };
}
