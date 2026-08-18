# MCP Tool Definition Linter

> What your tool list costs every request. Lint an MCP tools/list response for naming collisions, missing parameter descriptions and the token cost your tool definitions add to every request.

- Canonical page: https://www.cloudopstoolkit.com/mcp-tool-definition-linter/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two tools a model cannot tell apart

With the same vocabulary in both descriptions there is nothing to choose on, so it picks by name similarity

```
{"tools": [
  {"name": "get_user", "description": "Fetch a user record from the database by identifier. Call this when you need user details.", "inputSchema": {"type": "object", "properties": {}}},
  {"name": "fetch_user", "description": "Fetch a user record from the database by identifier. Call this when you need user details.", "inputSchema": {"type": "object", "properties": {}}}
]}
```

Produces: `MCP-LINT-AMBIGUOUS-PAIR`

### A description with no trigger

Stating capability without stating when to call it under-triggers, and the lift comes from the tool's own description

```
{"tools": [
  {"name": "get_weather", "description": "Returns the current weather for a city as a JSON object.", "inputSchema": {"type": "object", "properties": {"city": {"type": "string", "description": "City name."}}}}
]}
```

Produces: `MCP-LINT-NO-TRIGGER`

### Two tools with one name

Most clients keep the last and drop the first without reporting it, so a tool silently stops existing

```
{"tools": [
  {"name": "search", "description": "Search the docs. Call this when asked how something works.", "inputSchema": {"type": "object", "properties": {}}},
  {"name": "search", "description": "Search the issue tracker. Call this when asked about bugs.", "inputSchema": {"type": "object", "properties": {}}}
]}
```

Produces: `MCP-LINT-DUPLICATE`

## Common mistakes

### Writing descriptions that say what the tool does and not when to call it

**Why it goes wrong.** Capability alone under-triggers. Models reach for a tool far more reliably when the trigger condition is written out, and that lift comes from the tool's own description rather than the system prompt.

**Instead.** Add the clause: "Call this when the user asks about current prices or recent events."

### Distinguishing two similar tools by name alone

**Why it goes wrong.** When both descriptions share the same vocabulary the model has nothing to choose on, so it falls back to name similarity or list position and is right about half the time.

**Instead.** Write contrastively and name the other tool: "Use this for a single record. For more than ten, use bulk_fetch."

### Adding and removing tools during a conversation

**Why it goes wrong.** Tool definitions render at position zero, ahead of the system prompt. Changing them changes the first byte of the prefix, which discards the entire prompt cache including the conversation history, not just the tool section.

**Instead.** Keep the tool set fixed for the life of a conversation, and serialize it deterministically.

## Related, and why

| Tool | Why |
|---|---|
| [MCP Tool Poisoning Scanner](https://www.cloudopstoolkit.com/mcp-tool-poisoning-scanner.md) | before you trust the definitions at all, because this page reads them as documentation and that one reads them as instructions to the model |

## Others in MCP

- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
