# MCP Capability Negotiation Checker

> What the two sides actually agreed. Check an MCP initialize handshake: protocol version mismatch, and the capabilities a client declares but never honours.

- Canonical page: https://www.cloudopstoolkit.com/mcp-capability-negotiation-checker/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A server that declares nothing

It implements tools and gets an empty tool list in every client, because a client does not call tools/list for an undeclared capability

```
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"s","version":"1.0"}}}
```

Produces: `MCP-CAP-SERVER-EMPTY`

### The server answered an older revision

Negotiation working as designed, and the client now has to decide whether it can actually speak that revision

```
[{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}},
 {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}]
```

Produces: `MCP-CAP-VERSION-MISMATCH`

### listChanged as a promise

Declaring it tells clients to cache the list and wait for a notification, so never sending one leaves them stale forever

```
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"s","version":"1"}}}
```

Produces: `MCP-CAP-LISTCHANGED`

## Common mistakes

### Returning an empty capabilities object from a server that has tools

**Why it goes wrong.** A well-behaved client does not call `tools/list` for a capability that was not declared, so the tool list comes back empty. The server is working correctly and appears broken.

**Instead.** Declare each area you implement: `"tools": {}` at minimum.

### Declaring `listChanged` without emitting the notification

**Why it goes wrong.** The flag tells clients they may cache the list and wait to be told when it changes. A server that never tells them leaves every client on a stale list indefinitely.

**Instead.** Emit the notification, or drop the flag so clients re-list instead.

### Treating the protocol version as a range

**Why it goes wrong.** Revisions are dated strings compared exactly. There is no compatible-with, and the differences are real: JSON-RPC batching exists in 2025-03-26 and not in 2025-06-18.

**Instead.** Echo the requested version when you support it, otherwise return your newest. If the client cannot speak what comes back, it should close the connection.

## Others in MCP

- [MCP Transport Checker](https://www.cloudopstoolkit.com/mcp-transport-checker.md): Work out which MCP transport an exchange uses and why it failed. Streamable HTTP and the older HTTP+SSE mismatch as a 404 or a hang, never a version error.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
