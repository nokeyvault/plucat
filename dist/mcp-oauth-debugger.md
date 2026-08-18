# MCP OAuth Flow Debugger

> The token that works everywhere. Check an MCP authorization flow: the resource parameter that binds a token to one server, PKCE, and the 401 challenge a client needs to discover anything.

- Canonical page: https://www.cloudopstoolkit.com/mcp-oauth-debugger/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An authorization request with no resource

The token comes back valid and bound to nothing, so every MCP server the user authorized will accept it

```
GET /authorize?response_type=code&client_id=abc123&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=xyz HTTP/1.1
Host: auth.example.com
```

Produces: `MCP-OAUTH-NO-RESOURCE`

### PKCE in name only

code_challenge_method=plain sends the verifier in the clear, so anything that can read the authorization request can complete the exchange

```
GET /authorize?response_type=code&client_id=abc123&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&resource=https%3A%2F%2Fmcp.example.com%2Fmcp&code_challenge=abc&code_challenge_method=plain&state=xyz HTTP/1.1
Host: auth.example.com
```

Produces: `MCP-OAUTH-PKCE-PLAIN`

### A 401 that discovers nothing

Without resource_metadata in the challenge the client has no way to find the authorization server, and reports a credentials failure instead

```
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer
Content-Type: application/json
```

Produces: `MCP-OAUTH-NO-RESOURCE-METADATA`

## Common mistakes

### Leaving out the `resource` parameter

**Why it goes wrong.** Without it the authorization server issues a token with no audience binding, so any MCP server the token is presented to will accept it. One compromised or merely careless server can then replay it against every other one the user authorized.

**Instead.** Send `resource` on both the authorization request and the token request, set to the server's canonical URI. RFC 8707 is what makes the token specific to one server.

### Accepting a token the client happened to have

**Why it goes wrong.** Passing a token through that was not issued for this server defeats the audience check entirely, and it is the single thing the MCP specification calls out as forbidden. The server becomes a confused deputy for whatever the token was really for.

**Instead.** Validate the audience against your own canonical URI and reject anything else with a 401, even when the token is otherwise valid and signed by an issuer you trust.

### Returning a bare 401 with no `WWW-Authenticate` header

**Why it goes wrong.** The challenge is how a client discovers where the protected resource metadata lives. Without it the client has nothing to go on and reports a generic authentication failure, which reads as a credentials problem rather than a missing discovery document.

**Instead.** Return `WWW-Authenticate: Bearer resource_metadata="https://server/.well-known/oauth-protected-resource"`, which is the whole entry point to the flow.

### Treating PKCE as optional for a confidential client

**Why it goes wrong.** MCP requires PKCE for every client, not only public ones, and `code_challenge_method=plain` is PKCE in name only: anything that can see the request can see the verifier.

**Instead.** Always `S256`, always with `state` alongside it. They defend different attacks and neither substitutes for the other.

## Related, and why

| Tool | Why |
|---|---|
| [MCP Transport Checker](https://www.cloudopstoolkit.com/mcp-transport-checker.md) | if the connection fails before authorization matters, because the two HTTP transports fail with a 404 rather than a version error |

## Others in MCP

- [MCP stdio Session Debugger](https://www.cloudopstoolkit.com/mcp-stdio-session-debugger.md): Debug an MCP stdio session log and find the stdout writes that corrupt the JSON-RPC stream, the framing errors, and an out-of-order handshake.
- [MCP Resource URI Validator](https://www.cloudopstoolkit.com/mcp-resource-uri-validator.md): Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.
- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
