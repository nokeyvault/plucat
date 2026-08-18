# MCP Resource URI Validator

> Expand the template, see the result. Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.

- Canonical page: https://www.cloudopstoolkit.com/mcp-resource-uri-validator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A glob, not a template

The asterisk is a literal asterisk, so this addresses exactly one resource whose name contains one

```
file:///logs/*.log
```

Produces: `MCP-URI-GLOB`

### Reserved expansion

{+var} deliberately does not escape slashes, which is what lets a value contribute path structure and what lets it traverse

```
file:///project/{+path}/{name}.log
path=logs/2026
name=app
```

Produces: `MCP-URI-RESERVED-EXPANSION`

### Two slashes in a file URI

file://etc/hosts parses etc as a HOST; the empty authority in file:/// is what makes the rest a path

```
file://etc/hosts
```

Produces: `MCP-URI-FILE-SLASHES`

## Common mistakes

### Writing a glob where a URI template belongs

**Why it goes wrong.** `uriTemplate` is RFC 6570, not a shell pattern. An asterisk outside an expression is a literal asterisk, so the template addresses one resource whose name contains one and matches nothing else.

**Instead.** Use a named variable: `file:///logs/{name}.log`.

### Reaching for `{+var}` to make a path work

**Why it goes wrong.** Reserved expansion leaves slashes unescaped, which is the point and also the hole: a value of `../../etc/passwd` expands to exactly that, and the URI addresses something other than the template implies.

**Instead.** Use plain `{var}` unless the variable genuinely needs to contribute path structure, and validate the value server-side when it does.

### Assuming a missing variable produces an error

**Why it goes wrong.** An undefined variable expands to nothing at all. `file:///{dir}/{name}` with no `dir` still produces a syntactically valid URI, pointing somewhere you did not intend.

**Instead.** Supply every variable, and have the server reject a read whose URI is missing a component rather than resolving it.

## Others in MCP

- [MCP OAuth Flow Debugger](https://www.cloudopstoolkit.com/mcp-oauth-debugger.md): Check an MCP authorization flow: the resource parameter that binds a token to one server, PKCE, and the 401 challenge a client needs to discover anything.
- [MCP Server Scaffolding Generator](https://www.cloudopstoolkit.com/mcp-server-scaffolding-generator.md): Generate an MCP server skeleton with capabilities declared, logging on stderr where stdio needs it, and a tool description written as an interface.
- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
