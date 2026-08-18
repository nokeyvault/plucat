# MCP Structured Output Validator

> The contract only the server has to keep. Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.

- Canonical page: https://www.cloudopstoolkit.com/mcp-structured-output-validator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The schema says number, the server sent a string

A declared schema is a MUST for the server, and only a SHOULD for the client to check, so nothing else in the chain reports this

```
{
  "tool": {"name": "get_weather_data", "outputSchema": {"type": "object", "properties": {"temperature": {"type": "number"}, "conditions": {"type": "string"}, "humidity": {"type": "number"}}, "required": ["temperature", "conditions", "humidity"]}},
  "result": {"content": [{"type": "text", "text": "{\"temperature\":\"22.5\",\"conditions\":\"Partly cloudy\"}"}], "structuredContent": {"temperature": "22.5", "conditions": "Partly cloudy"}}
}
```

Produces: `MCP-RESULT-SCHEMA-VIOLATION`

### Structured data and an empty content array

Any client that does not read structuredContent sees a tool that returned nothing at all, and the call still succeeds

```
{
  "tool": {"name": "list_items", "outputSchema": {"type": "object", "properties": {"items": {"type": "array"}}}},
  "result": {"content": [], "structuredContent": {"items": []}}
}
```

Produces: `MCP-RESULT-EMPTY-CONTENT`

### A schema describing the envelope instead of the payload

outputSchema describes structuredContent only, so this one can never match any result the server returns

```
{
  "tool": {"name": "search", "outputSchema": {"type": "object", "properties": {"content": {"type": "array"}, "isError": {"type": "boolean"}}}},
  "result": {"content": [{"type": "text", "text": "{}"}], "structuredContent": {}}
}
```

Produces: `MCP-RESULT-SCHEMA-DESCRIBES-ENVELOPE`

### A failure with nothing the model can act on

The point of reporting a failure in the result rather than as a protocol error is that the model reads the reason

```
{
  "result": {"content": [], "isError": true}
}
```

Produces: `MCP-RESULT-ERROR-NO-REASON`

## Common mistakes

### Writing an output schema that describes the whole result

**Why it goes wrong.** `outputSchema` describes the contents of `structuredContent`, not the envelope. A schema declaring `content` or `isError` is one level too high and can never match anything the server returns.

**Instead.** Describe the payload fields only, and leave `content` and `isError` out of the schema entirely.

### Returning structured content with no text block beside it

**Why it goes wrong.** The specification asks for the serialized JSON in a TextContent block for backwards compatibility. Without it, any client that does not read `structuredContent` sees a tool that returned nothing, and no error is raised anywhere.

**Instead.** Emit both from one value: `JSON.stringify` the structured object into a text block as well.

### Building the text block separately from the structured data

**Why it goes wrong.** Two serialisations drift. Once they disagree, two clients reading the same result get different answers and neither sees a problem, which is worse than the block being absent.

**Instead.** Serialize once and use the result twice. If the text is a human summary, keep it as well as the JSON rather than instead of it.

### Reporting a failed operation as a JSON-RPC error

**Why it goes wrong.** A protocol error is handled by the client, so the model usually learns only that the call failed. A rate limit, a missing record or a rejected business rule is a tool execution error, and reporting it as a protocol error takes the reason away from the participant who could act on it.

**Instead.** Return a normal result with `isError: true` and the reason in a text block. Keep protocol errors for requests you could not process at all.

### Testing the schema against one populated response

**Why it goes wrong.** The shape that drifts is usually the empty one. A field that is present when a list has items and omitted when it does not will pass every test written against a successful call.

**Instead.** Validate the empty case and the failure case as well, and decide deliberately whether structured content is returned at all when `isError` is true.

## Related, and why

| Tool | Why |
|---|---|
| [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md) | for the input side, because a schema can be perfectly valid and still constrain nothing once a client hands it to a model |
| [MCP JSON-RPC Message Validator](https://www.cloudopstoolkit.com/mcp-jsonrpc-message-validator.md) | if the result is not the problem and the envelope around it is, since a protocol error and a tool failure are different shapes |

## Others in MCP

- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Resource URI Validator](https://www.cloudopstoolkit.com/mcp-resource-uri-validator.md): Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
