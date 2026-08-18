# MCP Tool Schema Validator

> The keywords the client ignores. Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.

- Canonical page: https://www.cloudopstoolkit.com/mcp-tool-schema-validator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The Anthropic spelling

input_schema is camelCased inputSchema in MCP, and the client reads a tool with no schema at all

```
{
  "name": "read_file",
  "input_schema": {
    "type": "object",
    "properties": { "path": { "type": "string" } }
  }
}
```

Produces: `MCP-SCHEMA-SNAKE-CASE`

### Constraints that get dropped

maximum and maxLength are accepted and then not applied, so your tool receives values that violate them

```
{
  "type": "object",
  "properties": {
    "name": { "type": "string", "description": "The name.", "maxLength": 40 },
    "count": { "type": "integer", "description": "How many.", "maximum": 100 }
  },
  "required": ["name"]
}
```

Produces: `MCP-SCHEMA-WEAK-KEYWORDS`

### A recursive schema

Fine where the schema is advisory, and rejected outright under strict structured output

```
{
  "type": "object",
  "properties": {
    "value": { "type": "string", "description": "This node." },
    "child": { "$ref": "#" }
  },
  "required": ["value"]
}
```

Produces: `MCP-SCHEMA-RECURSIVE`

## Common mistakes

### Copying `input_schema` from an Anthropic tool definition

**Why it goes wrong.** MCP uses `inputSchema`. Under the other spelling the client sees a tool with no schema, tells the model it takes no arguments, and every call arrives empty. Nothing in the error mentions a field name.

**Instead.** Rename it. The two protocols are close enough that this survives review.

### Relying on `maximum` or `maxLength` to constrain the model

**Why it goes wrong.** These keywords are frequently accepted and then not applied, so the model produces a violating value and your tool receives it. Under a strict mode the same keywords are rejected outright instead.

**Instead.** Validate in the tool, and put the bound in the description as well. "between 1 and 100" changes behaviour where the keyword does not.

### Leaving property descriptions off

**Why it goes wrong.** The description is the only thing telling the model what a parameter means. A property called `id` could be a row, a user, a session or a request, and the model picks one.

**Instead.** A sentence each, naming the format when it is not obvious: "ISO 8601 date, for example 2026-07-30".

## Related, and why

| Tool | Why |
|---|---|
| [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md) | for the output side, where a declared schema is a MUST for the server and only a SHOULD for the client to check |

## Others in MCP

- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP JSON-RPC Message Validator](https://www.cloudopstoolkit.com/mcp-jsonrpc-message-validator.md): Validate an MCP JSON-RPC message: the id rules that separate a request from a notification, and the method names the protocol actually defines.
- [MCP Resource URI Validator](https://www.cloudopstoolkit.com/mcp-resource-uri-validator.md): Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
