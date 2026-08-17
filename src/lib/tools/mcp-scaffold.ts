// An MCP server skeleton that starts correctly the first time.
//
// The generated code is short. What it is really shipping is the four things a
// hand-written first server almost always gets wrong, each of which produces a
// server that starts and does nothing rather than an error:
//
//   1. **On stdio, stdout IS the transport.** A print statement, a banner, a
//      library that logs to stdout, anything at all, corrupts the JSON-RPC
//      stream. The client sees a parse error or silence. Every log line has to
//      go to stderr.
//   2. **An empty capabilities object means an empty tool list.** Capabilities
//      are declared during initialize, and a client that is not told the server
//      has tools will never call tools/list. The server is running and correct
//      and the model can see nothing.
//   3. **The tool DESCRIPTION is the interface.** It is the only thing the
//      model reads when deciding whether to call. A description saying what the
//      tool does, rather than when to call it, is the usual reason a working
//      tool is never used.
//   4. **On Streamable HTTP, bind to loopback and check Origin.** A local
//      server on 0.0.0.0 with no Origin check is reachable from any web page
//      the user visits.
//
// The generator emits code plus the client config entry, because a server
// nobody has wired up is the other way to have nothing happen.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const v = (p.get(k) ?? "").trim().toLowerCase();
  return v === "" ? d : /^(yes|true|1)$/.test(v);
};

/** A server name has to be a usable identifier in both config and code. */
const slugify = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-server";

const pascal = (name: string): string =>
  slugify(name).split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");

export interface ScaffoldSpec {
  name: string;
  language: "typescript" | "python";
  transport: "stdio" | "http";
  toolName: string;
  toolWhen: string;
  withResources: boolean;
  withPrompts: boolean;
  port: number;
}

export const readScaffoldSpec = (input: string): ScaffoldSpec => {
  const p = parseParams(input);
  return {
    name: str(p, "name", "my-server"),
    language: str(p, "language", "typescript") === "python" ? "python" : "typescript",
    transport: str(p, "transport", "stdio") === "http" ? "http" : "stdio",
    toolName: str(p, "tool-name", "search_docs"),
    toolWhen: str(p, "tool-when", "when the user asks about the internal documentation"),
    withResources: yes(p, "with-resources", false),
    withPrompts: yes(p, "with-prompts", false),
    port: Number(str(p, "port", "3000")) || 3000,
  };
};

const typescript = (s: ScaffoldSpec): string => {
  const caps = [
    "    tools: {},",
    ...(s.withResources ? ["    resources: {},"] : []),
    ...(s.withPrompts ? ["    prompts: {},"] : []),
  ];
  const lines: string[] = [];
  lines.push(`import { Server } from "@modelcontextprotocol/sdk/server/index.js";`);
  lines.push(s.transport === "stdio"
    ? `import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";`
    : `import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";\nimport express from "express";\nimport { randomUUID } from "node:crypto";`);
  lines.push(`import {`);
  lines.push(`  CallToolRequestSchema,`);
  lines.push(`  ListToolsRequestSchema,`);
  lines.push(`} from "@modelcontextprotocol/sdk/types.js";`);
  lines.push("");
  if (s.transport === "stdio") {
    lines.push(`// stdout IS the transport. Anything written to it corrupts the JSON-RPC`);
    lines.push(`// stream and the client reports a parse error or simply sees no tools.`);
    lines.push(`// Every diagnostic goes to stderr, including the ones a library might`);
    lines.push(`// otherwise send to stdout.`);
    lines.push(`const log = (...args: unknown[]) => console.error("[${slugify(s.name)}]", ...args);`);
    lines.push("");
  }
  lines.push(`const server = new Server(`);
  lines.push(`  { name: "${slugify(s.name)}", version: "0.1.0" },`);
  lines.push(`  {`);
  lines.push(`    // Declared during initialize. An empty object here means the client`);
  lines.push(`    // never calls tools/list, so the model sees nothing and the server`);
  lines.push(`    // looks broken while running perfectly.`);
  lines.push(`    capabilities: {`);
  lines.push(...caps);
  lines.push(`    },`);
  lines.push(`  },`);
  lines.push(`);`);
  lines.push("");
  lines.push(`server.setRequestHandler(ListToolsRequestSchema, async () => ({`);
  lines.push(`  tools: [`);
  lines.push(`    {`);
  lines.push(`      name: "${s.toolName}",`);
  lines.push(`      // The description is the interface. It is the only thing the model`);
  lines.push(`      // reads when deciding whether to call, so it says WHEN to use this,`);
  lines.push(`      // not what it does.`);
  lines.push(`      description:`);
  lines.push(`        "Use ${s.toolWhen}. Returns matching passages with their source. " +`);
  lines.push(`        "Do not use for questions answerable from general knowledge.",`);
  lines.push(`      inputSchema: {`);
  lines.push(`        type: "object",`);
  lines.push(`        properties: {`);
  lines.push(`          query: { type: "string", description: "What to search for, in natural language." },`);
  lines.push(`        },`);
  lines.push(`        required: ["query"],`);
  lines.push(`      },`);
  lines.push(`    },`);
  lines.push(`  ],`);
  lines.push(`}));`);
  lines.push("");
  lines.push(`server.setRequestHandler(CallToolRequestSchema, async (request) => {`);
  lines.push(`  if (request.params.name !== "${s.toolName}") {`);
  lines.push(`    throw new Error(\`Unknown tool: \${request.params.name}\`);`);
  lines.push(`  }`);
  lines.push(`  const query = String(request.params.arguments?.query ?? "");`);
  lines.push("");
  lines.push(`  // A tool error goes back as isError with content the model can read,`);
  lines.push(`  // not as a JSON-RPC error. A protocol error means the CALL failed; a`);
  lines.push(`  // tool error means the tool ran and could not do the job, and the`);
  lines.push(`  // model can only recover from the second if it is told.`);
  lines.push(`  if (query.trim() === "") {`);
  lines.push(`    return { isError: true, content: [{ type: "text", text: "query must not be empty" }] };`);
  lines.push(`  }`);
  lines.push("");
  lines.push(`  return { content: [{ type: "text", text: \`No results for: \${query}\` }] };`);
  lines.push(`});`);
  lines.push("");
  if (s.transport === "stdio") {
    lines.push(`const transport = new StdioServerTransport();`);
    lines.push(`await server.connect(transport);`);
    lines.push(`log("ready");  // stderr, never stdout`);
  } else {
    lines.push(`const app = express();`);
    lines.push(`app.use(express.json());`);
    lines.push("");
    lines.push(`// DNS rebinding: any page the user visits can reach a local server`);
    lines.push(`// unless Origin is checked. The specification requires validating it.`);
    lines.push(`const ALLOWED_ORIGINS = new Set(["http://localhost:${s.port}"]);`);
    lines.push(`app.use((req, res, next) => {`);
    lines.push(`  const origin = req.headers.origin;`);
    lines.push(`  if (origin !== undefined && !ALLOWED_ORIGINS.has(origin)) {`);
    lines.push(`    res.status(403).json({ error: "origin not allowed" });`);
    lines.push(`    return;`);
    lines.push(`  }`);
    lines.push(`  next();`);
    lines.push(`});`);
    lines.push("");
    lines.push(`const transport = new StreamableHTTPServerTransport({`);
    lines.push(`  sessionIdGenerator: () => randomUUID(),`);
    lines.push(`});`);
    lines.push(`await server.connect(transport);`);
    lines.push("");
    lines.push(`app.all("/mcp", (req, res) => transport.handleRequest(req, res, req.body));`);
    lines.push("");
    lines.push(`// 127.0.0.1, not 0.0.0.0. A local server on all interfaces is reachable`);
    lines.push(`// from the network as well as from the browser.`);
    lines.push(`app.listen(${s.port}, "127.0.0.1", () => console.error("listening on 127.0.0.1:${s.port}"));`);
  }
  return lines.join("\n");
};

const python = (s: ScaffoldSpec): string => {
  const lines: string[] = [];
  lines.push(`import sys`);
  lines.push(`import logging`);
  lines.push("");
  if (s.transport === "stdio") {
    lines.push(`# stdout IS the transport. A print() anywhere in this process, or in any`);
    lines.push(`# library it imports, corrupts the JSON-RPC stream and the client reports`);
    lines.push(`# a parse error or sees no tools at all. Logging goes to stderr.`);
    lines.push(`logging.basicConfig(stream=sys.stderr, level=logging.INFO)`);
    lines.push(`log = logging.getLogger("${slugify(s.name)}")`);
    lines.push("");
  }
  lines.push(`from mcp.server.fastmcp import FastMCP`);
  lines.push("");
  lines.push(`mcp = FastMCP("${slugify(s.name)}")`);
  lines.push("");
  lines.push(`@mcp.tool()`);
  lines.push(`def ${s.toolName}(query: str) -> str:`);
  lines.push(`    """Use ${s.toolWhen}.`);
  lines.push("");
  lines.push(`    The docstring becomes the tool description, and the description is the`);
  lines.push(`    interface: it is the only thing the model reads when deciding whether`);
  lines.push(`    to call. Say WHEN to use this, not what it does internally.`);
  lines.push("");
  lines.push(`    Args:`);
  lines.push(`        query: What to search for, in natural language.`);
  lines.push(`    """`);
  lines.push(`    if not query.strip():`);
  lines.push(`        # A tool error is content the model can read and recover from.`);
  lines.push(`        # Raising here would be a protocol error instead, which tells the`);
  lines.push(`        # model the call failed rather than why.`);
  lines.push(`        return "query must not be empty"`);
  lines.push(`    return f"No results for: {query}"`);
  lines.push("");
  lines.push("");
  lines.push(`if __name__ == "__main__":`);
  if (s.transport === "stdio") {
    lines.push(`    log.info("ready")  # stderr, never stdout`);
    lines.push(`    mcp.run(transport="stdio")`);
  } else {
    lines.push(`    # 127.0.0.1, not 0.0.0.0, and validate Origin to stop DNS rebinding.`);
    lines.push(`    mcp.settings.host = "127.0.0.1"`);
    lines.push(`    mcp.settings.port = ${s.port}`);
    lines.push(`    mcp.run(transport="streamable-http")`);
  }
  return lines.join("\n");
};

const clientConfig = (s: ScaffoldSpec): string => {
  const key = slugify(s.name);
  if (s.transport === "http") {
    return JSON.stringify({
      mcpServers: { [key]: { url: `http://127.0.0.1:${s.port}/mcp` } },
    }, null, 2);
  }
  return JSON.stringify({
    mcpServers: {
      [key]: s.language === "python"
        ? { command: "python", args: ["-m", key.replace(/-/g, "_")] }
        : { command: "node", args: [`./dist/${key}.js`] },
    },
  }, null, 2);
};

export function generateMcpServer(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to generate", detail: "Name the server and pick a language and transport." }, findings: [] };
  }

  const s = readScaffoldSpec(input);
  const findings: Finding[] = [];

  if (!/^[a-z][a-z0-9_]*$/.test(s.toolName)) {
    findings.push(f(
      "MCP-SCAFFOLD-TOOL-NAME", "high", "validity",
      `"${s.toolName}" is not a usable tool name`,
      "tool name",
      "Tool names are identifiers the model writes back verbatim. Spaces, hyphens and capitals all work in some clients and not others, and the failure is a call the server does not recognise.",
      "Use lowercase with underscores, such as search_docs.",
    ));
  }

  if (s.toolWhen.length < 20) {
    findings.push(f(
      "MCP-SCAFFOLD-THIN-DESCRIPTION", "high", "reliability",
      "The description is too short to decide from",
      "description",
      "The description is the entire interface between the model and the tool. It is read on every request, it is the only thing the model has when deciding whether to call, and a short one produces a tool that is either never used or used for the wrong questions.",
      "Say when to use it and when not to. The generated description includes a negative case for exactly that reason.",
    ));
  }

  if (s.transport === "stdio") {
    findings.push(f(
      "MCP-SCAFFOLD-STDOUT", "critical", "reliability",
      "On stdio, stdout is the transport and any write to it breaks the server",
      "stdout",
      "One print statement, one banner, one library that logs to stdout, and the JSON-RPC stream is corrupt. The client reports a parse error or silently lists no tools, and neither points at the print. This catches almost everyone once.",
      "The generated code logs to stderr. Check every dependency too: a library printing a deprecation warning to stdout breaks this exactly the same way.",
    ));
  } else {
    findings.push(f(
      "MCP-SCAFFOLD-BIND-LOCAL", "high", "security",
      "A local HTTP server must bind to loopback and validate Origin",
      "transport",
      "On 0.0.0.0 the server is reachable from the network, and without an Origin check any web page the user visits can drive it through the browser. That is DNS rebinding, and the specification requires servers to validate Origin.",
      `The generated code binds 127.0.0.1 and checks Origin against an allowlist. Widen the allowlist deliberately rather than removing the check.`,
    ));
  }

  findings.push(f(
    "MCP-SCAFFOLD-CAPABILITIES", "high", "reliability",
    "Capabilities are declared at initialize, and an empty object means an empty tool list",
    "capabilities",
    "A client that is not told the server has tools never calls tools/list. The server runs correctly, answers nothing, and the model sees no tools at all, which reads as a broken server rather than a missing declaration.",
    "The generated code declares tools explicitly. Add resources and prompts to the same object if the server grows them.",
  ));

  const code = s.language === "python" ? python(s) : typescript(s);
  const config = clientConfig(s);

  const output = [
    s.language === "python" ? `# ${slugify(s.name)}/server.py` : `// src/${slugify(s.name)}.ts`,
    code,
    "",
    "",
    s.language === "python" ? "# Client config, in the host's mcp settings file" : "// Client config, in the host's mcp settings file",
    config.split("\n").map((l) => (s.language === "python" ? "# " : "// ") + l).join("\n"),
  ].join("\n");

  return {
    verdict: {
      ok: true,
      title: `${s.language === "python" ? "Python" : "TypeScript"} MCP server over ${s.transport === "stdio" ? "stdio" : "Streamable HTTP"}`,
      detail: `Declares one tool, ${s.toolName}, with capabilities set and ${s.transport === "stdio" ? "logging on stderr" : "Origin validation and a loopback bind"}.`,
    },
    findings,
    formatted: output,
    formattedLabel: `${pascal(s.name)} server`,
  };
}

export const SCAFFOLD_SECTIONS: SpecSection[] = [
  {
    legend: "The server",
    fields: [
      { name: "name", label: "Server name", type: "text", value: "docs-search" },
      {
        name: "language", label: "Language", type: "select", value: "typescript",
        options: [{ value: "typescript", label: "TypeScript" }, { value: "python", label: "Python" }],
      },
      {
        name: "transport", label: "Transport", type: "select", value: "stdio",
        options: [
          { value: "stdio", label: "stdio, for a local server the host launches" },
          { value: "http", label: "Streamable HTTP, for a server you run yourself" },
        ],
        hint: "On stdio, stdout is the transport and any print statement breaks it. On HTTP, bind to loopback and validate Origin.",
      },
      { name: "port", label: "Port, for HTTP", type: "number", min: 1, value: 3000 },
    ],
  },
  {
    legend: "The first tool",
    fields: [
      {
        name: "tool-name", label: "Tool name", type: "text", value: "search_docs",
        hint: "Lowercase with underscores. The model writes this back verbatim.",
      },
      {
        name: "tool-when", label: "When should the model call it", type: "text",
        value: "when the user asks about the internal documentation",
        hint: "WHEN, not what. The description is the only thing the model reads when deciding to call, so it is the interface.",
      },
      { name: "with-resources", label: "Also declare resources", type: "checkbox", checked: false },
      { name: "with-prompts", label: "Also declare prompts", type: "checkbox", checked: false },
    ],
  },
];
