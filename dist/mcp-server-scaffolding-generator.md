# MCP Server Scaffolding Generator

> Starts correctly the first time. Generate an MCP server skeleton with capabilities declared, logging on stderr where stdio needs it, and a tool description written as an interface.

- Canonical page: https://www.cloudopstoolkit.com/mcp-server-scaffolding-generator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A stdio server logs on stderr

stdout is the transport. The generated Node server uses console.error throughout, because one console.log corrupts the JSON-RPC stream and the client reports a parse error nowhere near the print.

```
name: docs-search
language: typescript
transport: stdio
tool-name: search_docs
tool-when: Call when the user asks about API behaviour documented in the handbook. Do not call for questions about their own code.
```

### An HTTP server validates Origin

A local server with no Origin check is reachable from any web page the user visits, which is DNS rebinding. The specification requires the check, so the skeleton ships with it.

```
name: metrics-bridge
language: typescript
transport: http
port: 3000
tool-name: query_metrics
tool-when: Call to read a recorded metric series by name. Do not call to write or delete anything.
```

### A description that says nothing

The description is the only thing the model reads when deciding whether to call, and it is read on every request. A summary of what the code does produces a tool that is either never used or used for the wrong questions.

```
name: docs-search
language: python
transport: stdio
tool-name: search_docs
tool-when: Searches docs
```

Produces: `MCP-SCAFFOLD-THIN-DESCRIPTION`

### A tool name the model has to guess at

Tool names are part of the interface too. camelCase and spaces are inconsistent with the convention every published server uses, and the model matches on the name before it reads the description.

```
name: docs-search
language: typescript
transport: stdio
tool-name: SearchDocs
tool-when: Call when the user asks about API behaviour documented in the handbook. Do not call for questions about their own code.
```

Produces: `MCP-SCAFFOLD-TOOL-NAME`

## Common mistakes

### Printing anything to stdout on a stdio server

**Why it goes wrong.** stdout is the transport. One startup banner, one `print` left in from debugging, or one dependency that logs on import, and the JSON-RPC stream is corrupt. The client reports a parse error or an empty tool list, and neither points anywhere near the print.

**Instead.** Every diagnostic to stderr. In Node that is `console.error`; in Python set `logging.basicConfig(stream=sys.stderr)` before anything else runs.

### Declaring an empty capabilities object

**Why it goes wrong.** A client that is not told the server has tools never calls `tools/list`, so a perfectly working server offers the model nothing. It presents as a broken server and it is a missing line in `initialize`.

**Instead.** Declare each area you implement, `"tools": {}` at minimum, and add `resources` or `prompts` only when you actually serve them.

### Writing the tool description for a human reader

**Why it goes wrong.** It is the only thing the model reads when deciding whether to call, and it is read on every request. "Searches the docs index" says what the code does and nothing about when to reach for it, which produces a tool that is either never used or used for the wrong questions.

**Instead.** Write when to call it and when not to. The negative case is usually what stops the misfires.

### Binding an HTTP server to 0.0.0.0 with no Origin check

**Why it goes wrong.** A local server is then reachable from the network and from any web page the user visits, which is DNS rebinding. The specification requires servers to validate Origin for exactly this.

**Instead.** Bind to 127.0.0.1 and validate Origin against an allowlist. Widening either should be a deliberate edit, not a deleted check.

## Others in MCP

- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Resource URI Validator](https://www.cloudopstoolkit.com/mcp-resource-uri-validator.md): Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
