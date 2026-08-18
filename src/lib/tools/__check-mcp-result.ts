// Harness for mcp-result.ts.
//
// Two halves, and the second is the one that needed the care.
//
// The envelope rules are quotations from the specification, so they are
// asserted in both directions: a result that keeps the contract must produce no
// finding, because a validator that complains about correct output is one
// people stop running.
//
// The JSON Schema subset is an IMPLEMENTATION, so it is tested the way an
// implementation has to be. Every keyword is checked for a violation it should
// catch AND a valid instance it must not flag, integer against number is
// asserted in both directions because that asymmetry is the classic bug, and
// nested paths are checked so a violation three levels down reports where it
// is rather than at the root.
//
// Mutation sweep: 24 of 24 killed.

import {
  checkToolResult, validateAgainstSchema, uncheckedKeywords, readResultInput,
  SUPPORTED_KEYWORDS,
} from "./mcp-result";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const ids = (r: AnalysisResult): string[] => r.findings.map((x) => x.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

const run = (value: unknown): AnalysisResult => checkToolResult(JSON.stringify(value));

/** The specification's own worked example, which keeps every rule. */
const goodTool = {
  name: "get_weather_data",
  title: "Weather Data Retriever",
  description: "Get current weather data for a location",
  inputSchema: { type: "object", properties: { location: { type: "string" } }, required: ["location"] },
  outputSchema: {
    type: "object",
    properties: {
      temperature: { type: "number" },
      conditions: { type: "string" },
      humidity: { type: "number" },
    },
    required: ["temperature", "conditions", "humidity"],
  },
};

const goodResult = {
  content: [{ type: "text", text: '{"temperature": 22.5, "conditions": "Partly cloudy", "humidity": 65}' }],
  structuredContent: { temperature: 22.5, conditions: "Partly cloudy", humidity: 65 },
};

// --- input handling ----------------------------------------------------------

ok("empty input is not an error", checkToolResult("").findings.length === 0);
ok("empty input says what to paste", checkToolResult("").verdict.title === "Nothing to check");
ok("invalid JSON is reported", checkToolResult("{nope").verdict.title === "Not valid JSON");
ok("a scalar is refused", checkToolResult("42").verdict.ok === false);
ok("an unrecognisable object is refused",
  checkToolResult('{"hello":"world"}').verdict.title === "Could not tell what this is");

{
  // The four shapes people paste.
  const pair = readResultInput({ tool: goodTool, result: goodResult });
  ok("a tool and result pair is read", "tool" in pair && "result" in pair);

  const rpc = readResultInput({ jsonrpc: "2.0", id: 5, result: goodResult });
  ok("a whole JSON-RPC response is read", "result" in rpc && !("tool" in rpc));

  const bare = readResultInput(goodResult);
  ok("a bare result is read", "result" in bare);

  const lone = readResultInput(goodTool);
  ok("a lone tool definition is read", "tool" in lone && !("result" in lone));

  const err = readResultInput({ jsonrpc: "2.0", id: 3, error: { code: -32602, message: "Unknown tool" } });
  ok("an error response is read", "rpcError" in err);
}

// --- the specification's own example must be clean ---------------------------

{
  const r = run({ tool: goodTool, result: goodResult });
  ok("the specification's worked example produces no real finding",
    r.findings.filter((x) => x.severity !== "info").length === 0);
  ok("and says nothing needs fixing", /Nothing to fix/.test(r.verdict.title));
  ok("and reports conformance in the summary", /matches the checked keywords/.test(r.formatted ?? ""));
  silent("the good example", r, "MCP-RESULT-SCHEMA-VIOLATION");
  silent("the good example", r, "MCP-RESULT-NO-TEXT-MIRROR");
  silent("the good example", r, "MCP-RESULT-SCHEMA-NO-STRUCTURED");
}

// --- the MUST: a declared schema with no structured content ------------------

{
  const r = run({ tool: goodTool, result: { content: [{ type: "text", text: "22.5 degrees" }] } });
  fires("a schema with no structured content", r, "MCP-RESULT-SCHEMA-NO-STRUCTURED");
  ok("and it is critical, because the specification says MUST",
    r.findings.find((x) => x.id === "MCP-RESULT-SCHEMA-NO-STRUCTURED")?.severity === "critical");

  silent("a tool with no schema at all",
    run({ tool: { name: "x", description: "y" }, result: { content: [{ type: "text", text: "hi" }] } }),
    "MCP-RESULT-SCHEMA-NO-STRUCTURED");
}

// --- the SHOULD: the text mirror ---------------------------------------------

{
  const noMirror = run({
    tool: goodTool,
    result: { content: [{ type: "text", text: "It is partly cloudy." }], structuredContent: { temperature: 22.5, conditions: "Partly cloudy", humidity: 65 } },
  });
  fires("structured content with prose instead of the serialized JSON", noMirror, "MCP-RESULT-NO-TEXT-MIRROR");

  const empty = run({
    tool: goodTool,
    result: { content: [], structuredContent: { temperature: 22.5, conditions: "Partly cloudy", humidity: 65 } },
  });
  fires("structured content with an empty content array", empty, "MCP-RESULT-EMPTY-CONTENT");
  ok("which is worse than a missing mirror and rated so",
    empty.findings.find((x) => x.id === "MCP-RESULT-EMPTY-CONTENT")?.severity === "high");

  // A mirror that disagrees is worse than no mirror: two clients, two answers.
  const diverges = run({
    tool: goodTool,
    result: {
      content: [{ type: "text", text: '{"temperature": 19, "conditions": "Partly cloudy", "humidity": 65}' }],
      structuredContent: { temperature: 22.5, conditions: "Partly cloudy", humidity: 65 },
    },
  });
  fires("a text block that disagrees with the structured data", diverges, "MCP-RESULT-MIRROR-DIVERGES");
  silent("a divergent mirror", diverges, "MCP-RESULT-NO-TEXT-MIRROR");

  // Prose beside structured data is the SHOULD miss, not a divergence.
  silent("prose beside structured data", noMirror, "MCP-RESULT-MIRROR-DIVERGES");
}

// --- content is always present ------------------------------------------------

{
  fires("a result with no content array",
    run({ tool: goodTool, result: { structuredContent: { temperature: 1, conditions: "x", humidity: 2 } } }),
    "MCP-RESULT-NO-CONTENT");
  silent("a result with a content array", run({ tool: goodTool, result: goodResult }), "MCP-RESULT-NO-CONTENT");
}

// --- the schema that describes the envelope ------------------------------------

{
  const enveloped = {
    name: "get_weather_data",
    outputSchema: {
      type: "object",
      properties: {
        content: { type: "array" },
        isError: { type: "boolean" },
        structuredContent: { type: "object" },
      },
    },
  };
  const r = run({ tool: enveloped, result: goodResult });
  fires("a schema declaring content and isError", r, "MCP-RESULT-SCHEMA-DESCRIBES-ENVELOPE");
  ok("and it names the offending properties",
    /content/.test(r.findings.find((x) => x.id === "MCP-RESULT-SCHEMA-DESCRIBES-ENVELOPE")?.detail ?? ""));
  silent("a schema describing the payload", run({ tool: goodTool, result: goodResult }),
    "MCP-RESULT-SCHEMA-DESCRIBES-ENVELOPE");
}

// --- isError ------------------------------------------------------------------

{
  fires("a failed call with no explanation",
    run({ result: { content: [], isError: true } }),
    "MCP-RESULT-ERROR-NO-REASON");
  silent("a failed call that explains itself",
    run({ result: { content: [{ type: "text", text: "Rate limited, retry in 30 seconds." }], isError: true } }),
    "MCP-RESULT-ERROR-NO-REASON");
  silent("a successful call", run({ tool: goodTool, result: goodResult }), "MCP-RESULT-ERROR-NO-REASON");

  const r = run({ jsonrpc: "2.0", id: 3, error: { code: -32602, message: "Unknown tool: nope" } });
  fires("a JSON-RPC error response", r, "MCP-RESULT-PROTOCOL-ERROR");
  ok("and it explains that the model never learns why",
    /model is usually told only that the call failed/.test(
      r.findings.find((x) => x.id === "MCP-RESULT-PROTOCOL-ERROR")?.detail ?? ""));

  const closed = run({ jsonrpc: "2.0", id: 3, error: { code: -32000, message: "Connection closed" } });
  ok("a -32000 is named as an SDK code rather than an MCP one",
    /not an MCP code/.test(closed.findings.find((x) => x.id === "MCP-RESULT-PROTOCOL-ERROR")?.fix ?? ""));
}

// --- structuredContent that is not an object ----------------------------------

{
  fires("an array in structuredContent",
    run({ result: { content: [{ type: "text", text: "[]" }], structuredContent: [] } }),
    "MCP-RESULT-STRUCTURED-NOT-OBJECT");
  silent("an object in structuredContent", run({ tool: goodTool, result: goodResult }),
    "MCP-RESULT-STRUCTURED-NOT-OBJECT");
}

// --- the validator: types ------------------------------------------------------

{
  const v = (instance: unknown, schema: unknown) => validateAgainstSchema(instance, schema);

  ok("a matching type passes", v({ a: 1 }, { type: "object", properties: { a: { type: "number" } } }).length === 0);
  ok("a wrong type fails", v({ a: "1" }, { type: "object", properties: { a: { type: "number" } } }).length === 1);
  ok("the message names both types",
    /expected number, got string/.test(v({ a: "1" }, { type: "object", properties: { a: { type: "number" } } })[0].message));

  // The classic asymmetry: every integer is a number, no number is an integer.
  ok("an integer satisfies number", v(5, { type: "number" }).length === 0);
  ok("a float does NOT satisfy integer", v(5.5, { type: "integer" }).length === 1);
  ok("an integer satisfies integer", v(5, { type: "integer" }).length === 0);

  ok("null is its own type", v(null, { type: "null" }).length === 0);
  ok("null does not satisfy object", v(null, { type: "object" }).length === 1);
  ok("an array does not satisfy object", v([], { type: "object" }).length === 1);
  ok("a type union passes when one matches", v("x", { type: ["string", "null"] }).length === 0);
  ok("a type union fails when none match", v(1, { type: ["string", "null"] }).length === 1);

  // A wrong type stops the descent: reporting twenty child failures under a
  // value that is a string rather than an object is noise, not detail.
  ok("a wrong type does not also report its children",
    v("nope", { type: "object", properties: { a: { type: "number" } }, required: ["a"] }).length === 1);

  // The case above cannot actually detect a runaway descent, because a string
  // instance skips the object branch anyway. A mutation sweep caught that. This
  // one can: the instance IS an object, so continuing would apply the object
  // rules to a value whose type has already been rejected.
  ok("a mismatched type reports once, not once plus every child rule",
    v({}, { type: "string", required: ["a"] }).length === 1);
  ok("and the one it reports is the type",
    /expected string, got object/.test(v({}, { type: "string", required: ["a"] })[0].message));
}

// --- the validator: required, properties, paths --------------------------------

{
  const schema = {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      },
    },
    required: ["items"],
  };

  ok("a missing required field is reported",
    validateAgainstSchema({}, schema).some((x) => x.path === "items" && /required/.test(x.message)));
  ok("a valid instance passes", validateAgainstSchema({ items: [{ id: "a" }] }, schema).length === 0);

  const nested = validateAgainstSchema({ items: [{ id: "a" }, { id: 7 }] }, schema);
  ok("a violation three levels down is found", nested.length === 1);
  ok("and the path says exactly where", nested[0].path === "items[1].id");

  const missingNested = validateAgainstSchema({ items: [{}] }, schema);
  ok("a required field missing inside an array element is found", missingNested.length === 1);
  ok("with the element path", missingNested[0].path === "items[0].id");

  ok("additionalProperties false rejects an extra key",
    validateAgainstSchema({ a: 1, b: 2 }, { type: "object", properties: { a: { type: "number" } }, additionalProperties: false })
      .some((x) => x.path === "b"));
  ok("and permits it when not set",
    validateAgainstSchema({ a: 1, b: 2 }, { type: "object", properties: { a: { type: "number" } } }).length === 0);
}

// --- the validator: value constraints -------------------------------------------

{
  const v = validateAgainstSchema;
  ok("enum rejects a value outside it", v("d", { enum: ["a", "b"] }).length === 1);
  ok("enum accepts a member", v("a", { enum: ["a", "b"] }).length === 0);
  ok("const rejects a different value", v(2, { const: 1 }).length === 1);
  ok("const accepts the same value", v(1, { const: 1 }).length === 0);
  ok("const compares deeply", v({ a: [1, 2] }, { const: { a: [1, 2] } }).length === 0);

  ok("minimum rejects below", v(3, { type: "number", minimum: 5 }).length === 1);
  ok("minimum accepts equal", v(5, { type: "number", minimum: 5 }).length === 0);
  // One below the bound, which is the value an off-by-one lets through. Testing
  // only "well below" and "exactly equal" leaves the boundary itself untested,
  // and a sweep shifting the comparison by one survived both of them.
  ok("minimum rejects exactly one below", v(4, { type: "number", minimum: 5 }).length === 1);
  ok("maximum accepts exactly the bound", v(5, { type: "number", maximum: 5 }).length === 0);
  ok("maximum rejects exactly one above", v(6, { type: "number", maximum: 5 }).length === 1);
  ok("maximum rejects above", v(9, { type: "number", maximum: 5 }).length === 1);
  ok("exclusiveMinimum rejects equal", v(5, { type: "number", exclusiveMinimum: 5 }).length === 1);
  ok("exclusiveMaximum rejects equal", v(5, { type: "number", exclusiveMaximum: 5 }).length === 1);

  ok("minLength rejects short", v("ab", { type: "string", minLength: 3 }).length === 1);
  ok("maxLength rejects long", v("abcd", { type: "string", maxLength: 3 }).length === 1);
  ok("pattern rejects a non-match", v("abc", { type: "string", pattern: "^[0-9]+$" }).length === 1);
  ok("pattern accepts a match", v("123", { type: "string", pattern: "^[0-9]+$" }).length === 0);
  ok("an uncompilable pattern is ignored rather than throwing",
    v("abc", { type: "string", pattern: "[" }).length === 0);

  ok("minItems rejects too few", v([1], { type: "array", minItems: 2 }).length === 1);
  ok("maxItems rejects too many", v([1, 2, 3], { type: "array", maxItems: 2 }).length === 1);
  ok("uniqueItems rejects duplicates", v([1, 1], { type: "array", uniqueItems: true }).length === 1);
  ok("uniqueItems accepts distinct values", v([1, 2], { type: "array", uniqueItems: true }).length === 0);

  ok("a non-object schema validates nothing", v({ a: 1 }, true).length === 0);
}

// --- honesty about the subset ----------------------------------------------------

{
  ok("the supported list is not empty", SUPPORTED_KEYWORDS.length > 10);
  ok("anyOf is detected as unchecked", uncheckedKeywords({ anyOf: [{ type: "string" }] }).has("anyOf"));
  ok("a nested $ref is detected", uncheckedKeywords({ properties: { a: { $ref: "#/x" } } }).has("$ref"));
  ok("an unchecked keyword inside an array is detected",
    uncheckedKeywords({ allOf: [{ properties: { a: { oneOf: [] } } }] }).has("oneOf"));
  ok("a plain schema reports nothing unchecked", uncheckedKeywords({ type: "object" }).size === 0);

  const r = run({
    tool: { name: "x", outputSchema: { type: "object", properties: { a: { anyOf: [{ type: "string" }] } } } },
    result: { content: [{ type: "text", text: "{}" }], structuredContent: {} },
  });
  fires("a schema using a combinator", r, "MCP-RESULT-PARTIALLY-CHECKED");
  ok("and it is informational rather than a defect",
    r.findings.find((x) => x.id === "MCP-RESULT-PARTIALLY-CHECKED")?.severity === "info");
  ok("and it names what it did not check",
    /anyOf/.test(r.findings.find((x) => x.id === "MCP-RESULT-PARTIALLY-CHECKED")?.detail ?? ""));
  silent("a schema without combinators", run({ tool: goodTool, result: goodResult }),
    "MCP-RESULT-PARTIALLY-CHECKED");
}

// --- conformance findings end to end ----------------------------------------------

{
  const drifted = run({
    tool: goodTool,
    result: {
      content: [{ type: "text", text: '{"temperature":"22.5","conditions":"Partly cloudy"}' }],
      structuredContent: { temperature: "22.5", conditions: "Partly cloudy" },
    },
  });
  fires("a result that drifted from its schema", drifted, "MCP-RESULT-SCHEMA-VIOLATION");
  ok("both the wrong type and the missing field are reported",
    drifted.findings.filter((x) => x.id === "MCP-RESULT-SCHEMA-VIOLATION").length === 2);
  ok("the summary lists the violations", /humidity/.test(drifted.formatted ?? ""));

  // A schema for a different tool entirely, which is a real mistake and reads
  // as dozens of unrelated failures.
  const wrongSchema = {
    name: "x",
    outputSchema: {
      type: "object",
      required: Array.from({ length: 20 }, (_, i) => `f${i}`),
      properties: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, { type: "string" }])),
    },
  };
  const many = run({ tool: wrongSchema, result: { content: [{ type: "text", text: "{}" }], structuredContent: {} } });
  fires("a wholly mismatched schema", many, "MCP-RESULT-MANY-VIOLATIONS");
  ok("and the listed violations are capped",
    many.findings.filter((x) => x.id === "MCP-RESULT-SCHEMA-VIOLATION").length === 12);
}

// --- structured content with no schema to check it against -------------------------

{
  fires("structured content and no schema",
    run({ tool: { name: "x", description: "y" }, result: { content: [{ type: "text", text: "{}" }], structuredContent: { a: 1 } } }),
    "MCP-RESULT-STRUCTURED-NO-SCHEMA");
  silent("a result pasted without any tool definition",
    run({ result: { content: [{ type: "text", text: "{}" }], structuredContent: { a: 1 } } }),
    "MCP-RESULT-STRUCTURED-NO-SCHEMA");
  ok("and the summary says conformance was not checked",
    /Only the envelope was checked/.test(
      run({ result: { content: [{ type: "text", text: "{}" }], structuredContent: { a: 1 } } }).formatted ?? ""));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} mcp-result checks pass`);
