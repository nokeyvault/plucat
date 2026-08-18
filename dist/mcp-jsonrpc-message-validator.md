# MCP JSON-RPC Message Validator

> Request, response or notification. Validate an MCP JSON-RPC message: the id rules that separate a request from a notification, and the method names the protocol actually defines.

- Canonical page: https://www.cloudopstoolkit.com/mcp-jsonrpc-message-validator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A null id

Legal JSON-RPC 2.0 and forbidden by MCP, so a generic validator passes it

```
{"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}
```

Produces: `MCP-RPC-ID-NULL`

### args instead of arguments

The tool runs with no arguments at all and reports a missing required field, which reads as a schema problem

```
{"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "read_file", "args": {"path": "/tmp/a"}}}
```

Produces: `MCP-RPC-CALL-ARGS-KEY`

### A batch array

Valid under revision 2025-03-26 and removed in 2025-06-18, so it now fails as a parse error rather than a version error

```
[{"jsonrpc": "2.0", "id": 1, "method": "ping"},
 {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}]
```

Produces: `MCP-RPC-BATCH`

## Common mistakes

### Sending `"id": null` on an error response

**Why it goes wrong.** Base JSON-RPC 2.0 permits it when a request could not be parsed. MCP removes that allowance, so a message a JSON-RPC library happily produces is rejected.

**Instead.** Use a string or an integer. A genuinely unparseable request is a transport problem, not a message to send.

### Giving a notification an id

**Why it goes wrong.** The id is what makes a message a request. `notifications/initialized` with an id turns into a request for a method defined never to answer, so the sender waits forever.

**Instead.** Omit the field entirely. Setting it to null does not help, because null is separately forbidden.

### Returning a JSON-RPC error when a tool fails

**Why it goes wrong.** A protocol error is handled by the client and never reaches the model, so the model cannot react to it. Reporting "file not found" as `-32603` hides the failure from the only participant that could recover.

**Instead.** Return a normal result with `isError: true` and the reason in `content`. Reserve JSON-RPC errors for protocol problems.

## Related, and why

| Tool | Why |
|---|---|
| [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md) | when the envelope is valid and the payload inside it is the question, since a schema the server declared is one only the server has to keep |

## Others in MCP

- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.
- [MCP Resource URI Validator](https://www.cloudopstoolkit.com/mcp-resource-uri-validator.md): Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
