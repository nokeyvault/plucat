# MCP Server Config Generator

> The config, and why yours does not start. Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.

- Canonical page: https://www.cloudopstoolkit.com/mcp-server-config-generator/
- Category: MCP
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using a relative path because it works in your shell

**Why it goes wrong.** The client spawns the process from the application directory or your home folder, never from where the config file lives. `./build/index.js` resolves against a directory you have never looked at.

**Instead.** Absolute paths, or a PATH command such as `npx` with an absolute script argument.

### Relying on PATH additions from .zshrc or .bashrc

**Why it goes wrong.** Those apply to interactive shells. An app launched from a dock or start menu is not one, so nvm's node, pyenv's python and every exported variable are simply absent.

**Instead.** Name each variable in the `env` block, and point at an interpreter by absolute path rather than trusting a version-manager shim.

### Pasting a real token into `env`

**Why it goes wrong.** A project `.mcp.json` is committed by definition, a desktop config is picked up by settings sync, and both get pasted into issue reports. The token is disclosed by all three routes.

**Instead.** Reference it: `${VAR}` from the environment, or `${input:name}` with an inputs entry in VS Code. Rotate anything already committed.

## Others in MCP

- [MCP Server Config Validator](https://www.cloudopstoolkit.com/mcp-server-config-validator.md): Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.
- [MCP Server Scaffolding Generator](https://www.cloudopstoolkit.com/mcp-server-scaffolding-generator.md): Generate an MCP server skeleton with capabilities declared, logging on stderr where stdio needs it, and a tool description written as an interface.
- [MCP Tool Schema Validator](https://www.cloudopstoolkit.com/mcp-tool-schema-validator.md): Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.
- [MCP Tool Definition Linter](https://www.cloudopstoolkit.com/mcp-tool-definition-linter.md): Lint an MCP tools/list response for naming collisions, missing parameter descriptions and the token cost your tool definitions add to every request.
- [MCP JSON-RPC Message Validator](https://www.cloudopstoolkit.com/mcp-jsonrpc-message-validator.md): Validate an MCP JSON-RPC message: the id rules that separate a request from a notification, and the method names the protocol actually defines.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
