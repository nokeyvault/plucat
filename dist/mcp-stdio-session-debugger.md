# MCP stdio Session Debugger

> The print statement that broke the stream. Debug an MCP stdio session log and find the stdout writes that corrupt the JSON-RPC stream, the framing errors, and an out-of-order handshake.

- Canonical page: https://www.cloudopstoolkit.com/mcp-stdio-session-debugger/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A log line on stdout

One banner in the middle of the stream desynchronises the reader for everything after it

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}
Server running on stdio
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
```

Produces: `MCP-STDIO-POLLUTION`

### A request nobody answered

The usual cause is a handler that threw inside an async function, rejecting a promise nobody awaited

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"slow","arguments":{}}}
```

Produces: `MCP-STDIO-UNANSWERED`

### An id reused after being answered

MCP requires ids unique for the session, not merely unique among the requests still open

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}
```

Produces: `MCP-STDIO-ID-REUSED`

## Common mistakes

### Logging to stdout

**Why it goes wrong.** stdout is the transport. A banner, a progress bar or a dependency's warning on import lands mid-frame, and most clients stay desynchronised for everything after it rather than recovering.

**Instead.** Every log line to stderr. In Node that means `console.error`, and it includes anything printed by a package on import.

### Pretty-printing messages for readability

**Why it goes wrong.** The framing is one message per line. A multi-line JSON document is read as several broken frames, not as one nicely formatted message.

**Instead.** Serialize compactly. Read the log through a formatter afterwards if you need it readable.

### Resetting the request id counter

**Why it goes wrong.** MCP requires ids unique for the whole session, not merely unique among the requests currently open. A reused id means a late response is matched against the wrong caller, which returns another request's answer as yours.

**Instead.** One monotonically increasing counter for the session lifetime.

## Others in MCP

- [MCP OAuth Flow Debugger](https://www.cloudopstoolkit.com/mcp-oauth-debugger.md): Check an MCP authorization flow: the resource parameter that binds a token to one server, PKCE, and the 401 challenge a client needs to discover anything.
- [MCP Transport Checker](https://www.cloudopstoolkit.com/mcp-transport-checker.md): Work out which MCP transport an exchange uses and why it failed. Streamable HTTP and the older HTTP+SSE mismatch as a 404 or a hang, never a version error.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
