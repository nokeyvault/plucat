# MCP Server Config Validator

> Why the server never came up. Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.

- Canonical page: https://www.cloudopstoolkit.com/mcp-server-config-validator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Servers under no recognised key

The file parses, the client finds nothing, and no error appears anywhere

```
{
  "filesystem": {
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me"]
  }
}
```

Produces: `MCP-VAL-NO-KEY`

### docker run -it

The -t is habit from interactive shells and it corrupts the framing by echoing input back

```
{
  "mcpServers": {
    "db": {
      "command": "docker",
      "args": ["run", "-it", "--rm", "my/mcp-server"]
    }
  }
}
```

Produces: `MCP-VAL-DOCKER-TTY`

### args written as a string

One argument containing a space, not two arguments

```
{
  "mcpServers": {
    "a": { "command": "npx", "args": "-y @scope/server" }
  }
}
```

Produces: `MCP-VAL-ARGS-NOT-ARRAY`

## Common mistakes

### Putting the servers under the wrong key

**Why it goes wrong.** Claude Desktop and `.mcp.json` read `mcpServers`; VS Code reads `servers`. The wrong one parses cleanly and produces an empty server list with no error anywhere, which is why it survives so long.

**Instead.** Match the key to the client that will read the file.

### Writing `docker run -it`

**Why it goes wrong.** `-i` is required to keep stdin open. `-t` allocates a TTY, which echoes input back and rewrites line endings, and both land in the middle of the JSON-RPC stream.

**Instead.** `-i` alone, plus `--rm` so a stopped container is not left behind on every client restart.

### Adding a comment to explain a server entry

**Why it goes wrong.** `claude_desktop_config.json` and `.mcp.json` are strict JSON with no comments and no trailing commas. One of either makes the whole file unparseable, which takes out every server rather than the one you edited.

**Instead.** Keep notes outside the file. Only VS Code's `mcp.json` is JSONC.

## Related, and why

| Tool | Why |
|---|---|
| [MCP Tool Poisoning Scanner](https://www.cloudopstoolkit.com/mcp-tool-poisoning-scanner.md) | after the server starts, because a config that works says nothing about what the tool descriptions tell the model to do |

## Others in MCP

- [MCP Server Config Generator](https://www.cloudopstoolkit.com/mcp-server-config-generator.md): Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.
- [MCP Server Scaffolding Generator](https://www.cloudopstoolkit.com/mcp-server-scaffolding-generator.md): Generate an MCP server skeleton with capabilities declared, logging on stderr where stdio needs it, and a tool description written as an interface.
- [MCP Structured Output Validator](https://www.cloudopstoolkit.com/mcp-structured-output-validator.md): Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.
- [MCP JSON-RPC Message Validator](https://www.cloudopstoolkit.com/mcp-jsonrpc-message-validator.md): Validate an MCP JSON-RPC message: the id rules that separate a request from a notification, and the method names the protocol actually defines.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
