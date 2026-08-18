# MCP Transport Checker

> Two protocols, one name. Work out which MCP transport an exchange uses and why it failed. Streamable HTTP and the older HTTP+SSE mismatch as a 404 or a hang, never a version error.

- Canonical page: https://www.cloudopstoolkit.com/mcp-transport-checker/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A POST that accepts only JSON

The server picks JSON or a stream per request, so this works until the first response it chooses to stream

```
> POST /mcp HTTP/1.1
> Host: localhost:3000
> Accept: application/json
> Content-Type: application/json
> MCP-Protocol-Version: 2025-06-18
> Origin: http://localhost:3000
< HTTP/1.1 200 OK
< Content-Type: application/json
```

Produces: `MCP-TRANSPORT-ACCEPT`

### A 404 carrying a session id

Not a routing fault: it is the documented signal that the session is gone, and retrying gets the same 404 forever

```
> POST /mcp HTTP/1.1
> Host: localhost:3000
> Accept: application/json, text/event-stream
> Content-Type: application/json
> MCP-Protocol-Version: 2025-06-18
> Mcp-Session-Id: 1868a90c-8d3f-4a1b-9e2c-7f5a6b3d0e11
> Origin: http://localhost:3000
< HTTP/1.1 404 Not Found
```

Produces: `MCP-TRANSPORT-SESSION-EXPIRED`

### The 2024-11-05 two-endpoint transport

A GET that streams plus an endpoint event is the deprecated HTTP+SSE form, which a Streamable HTTP client cannot talk to at all

```
> GET /sse HTTP/1.1
> Host: localhost:3000
> Accept: text/event-stream
< HTTP/1.1 200 OK
< Content-Type: text/event-stream

event: endpoint
data: /messages?sessionId=8f3a
```

Produces: `MCP-TRANSPORT-DEPRECATED`

## Common mistakes

### Assuming "MCP over HTTP" names one protocol

**Why it goes wrong.** HTTP+SSE from 2024-11-05 and Streamable HTTP from 2025-03-26 are different wire protocols. A client on one and a server on the other fail with a 404 on a path that exists, or a stream that opens and never delivers, never with a version error.

**Instead.** Check which one the server implements before debugging anything else. Two endpoints with an `endpoint` event is the old one; a single endpoint answering POSTs is the new one.

### Sending `Accept: application/json` alone on a POST

**Why it goes wrong.** The server chooses per request whether to answer with JSON or an SSE stream. A client that accepts only one gets a 406, or worse, works until the first response the server decides to stream.

**Instead.** Send `Accept: application/json, text/event-stream` on every POST, whatever you expect back.

### Retrying a 404 that carried a session id

**Why it goes wrong.** That 404 is the documented signal that the session expired or was terminated, not a routing fault. Retrying the same request with the same id gets the same 404 forever.

**Instead.** Discard the `Mcp-Session-Id` and run `initialize` again. Retry is correct for a 5xx and wrong here.

### Omitting `MCP-Protocol-Version` after initialization

**Why it goes wrong.** Since 2025-06-18 a server that does not see the header is told to assume 2025-03-26. So a newer client silently gets older behaviour rather than an error, and the difference surfaces later as a feature that quietly does nothing.

**Instead.** Send the negotiated version on every HTTP request after `initialize`, not only on the first one.

## Related, and why

| Tool | Why |
|---|---|
| [MCP OAuth Flow Debugger](https://www.cloudopstoolkit.com/mcp-oauth-debugger.md) | if the transport is right and the server still returns 401, because that is the authorization flow rather than the protocol |

## Others in MCP

- [MCP stdio Session Debugger](https://www.cloudopstoolkit.com/mcp-stdio-session-debugger.md): Debug an MCP stdio session log and find the stdout writes that corrupt the JSON-RPC stream, the framing errors, and an out-of-order handshake.
- [MCP Capability Negotiation Checker](https://www.cloudopstoolkit.com/mcp-capability-negotiation-checker.md): Check an MCP initialize handshake: protocol version mismatch, and the capabilities a client declares but never honours.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
