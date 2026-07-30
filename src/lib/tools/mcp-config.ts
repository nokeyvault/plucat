// MCP server configuration: generate one, or find out why yours does not start.
//
// The shared theme across both tools here is that an MCP server that fails to
// launch says almost nothing about why. The client shows "server disconnected"
// or a red dot, the server process exited before it ever spoke JSON-RPC, and
// the actual cause is one of a small, well-known set: a command resolved
// against the wrong working directory, an environment the GUI process never
// inherited, or a package manager waiting on a prompt nobody can answer.
//
// Everything checked here is a property of the config text. Nothing contacts a
// registry, runs a command or resolves a path on the visitor's machine, and the
// limits that follow from that are stated on the page.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";
import { readText } from "./spec-form";
import { toParams } from "./form-report";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to check", what),
  findings: [],
});

const str = (p: Map<string, string>, k: string, d: string): string =>
  (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const raw = p.get(k);
  return raw === undefined ? d : /^(yes|true|1|on)$/i.test(raw.trim());
};

/**
 * The three config shapes in circulation, and the key each nests servers under.
 *
 * They are NOT interchangeable, and pasting one into the other's file is the
 * quietest failure of the lot: the file parses as JSON, the client finds no
 * key it recognises, and you get an empty server list rather than an error.
 */
export const CLIENT_SHAPES = {
  "claude-desktop": {
    label: "Claude Desktop",
    file: "claude_desktop_config.json",
    key: "mcpServers",
    supportsInputs: false,
  },
  "project": {
    label: "Project scope (.mcp.json)",
    file: ".mcp.json",
    key: "mcpServers",
    supportsInputs: false,
  },
  "vscode": {
    label: "VS Code",
    file: ".vscode/mcp.json",
    key: "servers",
    supportsInputs: true,
  },
} as const;

export type ClientShape = keyof typeof CLIENT_SHAPES;

const asClient = (raw: string): ClientShape => {
  const v = raw.toLowerCase().replace(/[^a-z]/g, "");
  if (v.startsWith("vscode") || v.startsWith("code")) return "vscode";
  if (v.startsWith("project") || v.startsWith("mcpjson")) return "project";
  return "claude-desktop";
};

/**
 * Absolute-path detection for both platform conventions, because the config is
 * routinely written on one machine and run on another.
 *
 * `C:\tools\srv.exe` and `/usr/local/bin/srv` are absolute. `./srv`, `srv` and
 * `node build/index.js` are not. A bare `node` IS resolvable from PATH and is
 * treated separately below: the interpreter is fine, its script argument is
 * the thing that has to be absolute.
 */
const isAbsolutePath = (s: string): boolean =>
  s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\");

/** Commands that are resolved from PATH rather than from the config's folder. */
const PATH_COMMANDS = new Set([
  "npx", "node", "bun", "deno", "python", "python3", "uv", "uvx", "pipx",
  "docker", "podman", "go", "cargo", "ruby", "php", "java", "dotnet", "sh", "bash",
]);

/** Values that look like a credential rather than a reference to one. */
const looksLikeSecret = (value: string): boolean => {
  const v = value.trim();
  if (v === "") return false;
  // A reference to a secret, not a secret. These are the shapes we want people
  // using, so they must never be reported.
  if (/^\$\{?[A-Za-z_]/.test(v)) return false;
  if (/^<.*>$/.test(v)) return false;
  return (
    /^(sk|pk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AKIA|ASIA|glpat|dop_v1|shpat)[-_]/i.test(v) ||
    /^ey[A-Za-z0-9_-]{10,}\./.test(v) ||
    (v.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(v) && /[0-9]/.test(v) && /[A-Za-z]/.test(v))
  );
};

// --- 1. Config generator ----------------------------------------------------

export function generateServerConfig(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Describe the server: which client, the transport, and the command or URL.");

  const p = parseParams(input);
  const client = asClient(str(p, "client", "claude-desktop"));
  const shape = CLIENT_SHAPES[client];
  const name = str(p, "name", "my-server");
  const transport = str(p, "transport", "stdio").toLowerCase();
  const command = str(p, "command", "npx");
  const argsRaw = str(p, "args", "");
  const url = str(p, "url", "");
  const envRaw = str(p, "env", "");
  const cwd = str(p, "cwd", "");
  const findings: Finding[] = [];

  const isHttp = transport === "http" || transport === "sse" || url !== "";
  const args = argsRaw === ""
    ? []
    : argsRaw.split(/\s+/).filter((a) => a !== "");

  // env is `KEY=VALUE,KEY2=VALUE2` on one line, because the outer parser is
  // itself line-oriented and a nested block would need a second grammar.
  const env: Array<[string, string]> = [];
  for (const pair of envRaw.split(",")) {
    const at = pair.indexOf("=");
    if (at === -1) continue;
    const k = pair.slice(0, at).trim();
    if (k === "") continue;
    env.push([k, pair.slice(at + 1).trim()]);
  }

  // --- name -----------------------------------------------------------------

  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    findings.push(f(
      "MCP-CFG-NAME-CHARS", "medium", "validity",
      "The server name has characters that are awkward in a tool prefix",
      name,
      "Clients namespace a server's tools by prefixing the server name, and several build that prefix into an identifier. A name containing a space, a dot or a slash produces tool names that some clients then reject or mangle.",
      "Use letters, digits, hyphen and underscore only. The name is a key you choose, not something the server reports, so renaming it costs nothing.",
    ));
  }

  const entry: Record<string, unknown> = {};

  if (isHttp) {
    const kind = transport === "sse" ? "sse" : "http";
    entry.type = kind;
    entry.url = url === "" ? "https://example.com/mcp" : url;

    if (url !== "" && !/^https?:\/\//i.test(url)) {
      findings.push(f(
        "MCP-CFG-URL-SCHEME", "high", "validity",
        "The URL has no http or https scheme",
        url,
        "A remote MCP server is addressed by an absolute URL. A bare host or a path is not resolved against anything, so the client has nowhere to connect.",
        "Write the full origin and path, for example https://example.com/mcp.",
      ));
    }

    if (/^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(url)) {
      findings.push(f(
        "MCP-CFG-URL-PLAINTEXT", "high", "security",
        "Plain HTTP to a non-local host sends the session token in the clear",
        url,
        "Everything an MCP session carries goes over this connection, including any Authorization header and every tool argument. On plain HTTP that is readable by anything on the path.",
        "Use https. Plain http is only reasonable against localhost, where there is no network hop.",
      ));
    }

    if (kind === "sse") {
      findings.push(f(
        "MCP-CFG-SSE-LEGACY", "medium", "reliability",
        "SSE is the older HTTP transport and is being replaced by Streamable HTTP",
        "type: sse",
        "The HTTP+SSE transport used two endpoints and a long-lived event stream. Streamable HTTP replaced it with a single endpoint that can answer with either JSON or a stream, and newer servers implement only that.",
        "Use type http if the server supports Streamable HTTP. Keep sse only for a server that has not been updated.",
      ));
    }
  } else {
    entry.command = command;
    if (args.length > 0) entry.args = args;

    const base = command.split(/[\\/]/).pop() ?? command;

    if (!isAbsolutePath(command) && !PATH_COMMANDS.has(base.replace(/\.(exe|cmd|bat)$/i, ""))) {
      findings.push(f(
        "MCP-CFG-CMD-RELATIVE", "high", "reliability",
        "A relative command is resolved against the client's working directory, not the config's",
        command,
        "The config file's own folder is not the working directory of the process the client spawns. For a desktop client that directory is usually the application bundle or the user's home, so a path that works in your shell resolves to nothing there.",
        "Use an absolute path to the executable, or a command that is on PATH such as npx or node with an absolute script argument.",
      ));
    }

    if (base === "npx" && !args.includes("-y") && !args.includes("--yes")) {
      findings.push(f(
        "MCP-CFG-NPX-PROMPT", "high", "reliability",
        "npx without -y can stop on a confirmation prompt with no terminal to answer it",
        "npx",
        "When the package is not already in the local cache, npx asks whether to install it. The client spawned this process with pipes rather than a terminal, so the prompt is written to a stream nobody reads and the process never reaches the point of speaking JSON-RPC.",
        "Add -y as the first argument. The symptom otherwise is a server that starts on the machine where you tested it and hangs on a clean one.",
      ));
    }

    if ((base === "node" || base === "bun" || base === "deno" || base === "python" || base === "python3")) {
      const script = args.find((a) => !a.startsWith("-"));
      if (script !== undefined && !isAbsolutePath(script)) {
        findings.push(f(
          "MCP-CFG-SCRIPT-RELATIVE", "high", "reliability",
          "The interpreter is on PATH but its script argument is a relative path",
          script,
          "Putting node on PATH solves half the problem. The script path is still resolved against the spawned process's working directory, which is not where the config file lives.",
          `Make the script path absolute, or set cwd on this server entry so the relative path has something to resolve against.`,
        ));
      }
    }

    if (cwd !== "") {
      entry.cwd = cwd;
      if (!isAbsolutePath(cwd)) {
        findings.push(f(
          "MCP-CFG-CWD-RELATIVE", "medium", "reliability",
          "cwd is itself a relative path",
          cwd,
          "A relative cwd is resolved against the working directory you were trying to escape, so it moves the problem rather than fixing it.",
          "Give cwd an absolute path.",
        ));
      }
    }

    // The single most under-appreciated stdio fact, and the reason a server
    // that works under `npx @modelcontextprotocol/inspector` breaks in a client.
    findings.push(f(
      "MCP-CFG-STDIO-STDOUT", "info", "reliability",
      "On stdio, the server must write nothing to stdout except JSON-RPC messages",
      "stdio",
      "stdout is the transport. A stray print, a banner, a progress bar or a dependency's warning lands in the middle of the message stream and the client fails to parse the frame it was reading.",
      "Send every log line to stderr instead. Clients read stderr and either discard it or surface it as server logs, which is what you want.",
    ));
  }

  if (env.length > 0) {
    const envObj: Record<string, string> = {};
    for (const [k, v] of env) {
      // A value that looks like a live credential is NOT written into the
      // generated config. Emitting it would mean this tool hands back a file
      // whose whole problem is that it contains the secret, which is the
      // opposite of the advice in the finding below.
      envObj[k] = looksLikeSecret(v)
        ? (shape.supportsInputs ? `\${input:${k.toLowerCase()}}` : `\${${k}}`)
        : v;
    }
    entry.env = envObj;

    for (const [k, v] of env) {
      if (looksLikeSecret(v)) {
        findings.push(f(
          "MCP-CFG-ENV-SECRET", "critical", "security",
          "A literal credential in the config file",
          k,
          "This config is a plain file. It is routinely committed when it is a project .mcp.json, synced by a settings backup, and pasted into issue reports when a server will not start. A token written here leaks by all three routes. The generated config below has the reference form substituted in already: the value you pasted is not in it.",
          shape.supportsInputs
            ? "Rotate this credential, then keep the ${input:…} reference below and add a matching entry to the inputs array. VS Code prompts once and stores the value in secret storage."
            : "Rotate this credential, then keep the ${…} reference below and export the variable in the environment the client is launched from.",
          `"${k}": "${v.slice(0, 4)}…"  (${v.length} characters)`,
        ));
      }
    }
  }

  // The GUI-inheritance trap. Worth stating on every stdio config, because it
  // is invisible: the same command works in a terminal and fails from the app.
  if (!isHttp) {
    findings.push(f(
      "MCP-CFG-ENV-INHERIT", "medium", "reliability",
      "A desktop client does not inherit the environment your shell exports",
      "env",
      "PATH additions, version-manager shims and exported variables set in .zshrc or .bashrc are applied to interactive shells. An application launched from a dock or start menu is not one, so nvm's node, pyenv's python and any exported token are simply absent.",
      "Name every variable the server needs in the env block, and use an absolute interpreter path rather than relying on a shim being on PATH.",
    ));
  }

  const doc = { [shape.key]: { [name]: entry } };
  const inputsNote = shape.supportsInputs
    ? "\n\n// Secrets: add an inputs array beside servers and reference it as ${input:name}."
    : "";

  return {
    verdict: ok(
      `${shape.label} config for ${name}`,
      `Goes in ${shape.file}, under the ${shape.key} key. ${isHttp ? "Remote server over " + (transport === "sse" ? "SSE" : "Streamable HTTP") : "Local server over stdio"}.`,
    ),
    findings,
    formatted: JSON.stringify(doc, null, 2) + "\n" + inputsNote,
    formattedLabel: shape.file,
    formattedNote:
      "Merge this into the existing file rather than replacing it: the servers key holds every server, and overwriting the file removes the others.",
    formattedApply: false,
  };
}

// --- Form schema for the generator ------------------------------------------
//
// This tool has a fixed set of choices rather than a document to paste, so its
// input is a form. The fields serialise to the same `key: value` text
// `generateServerConfig` already parses, which is why there is one engine here
// and not two.

export const MCP_CONFIG_SECTIONS: SpecSection[] = [
  {
    legend: "Where it goes",
    hint: "The three clients nest servers under different keys. Putting one file's shape in another's path parses cleanly and produces an empty server list with no error.",
    fields: [
      {
        name: "client",
        label: "Client",
        type: "select",
        options: [
          { value: "claude-desktop", label: "Claude Desktop (claude_desktop_config.json)" },
          { value: "project", label: "Project scope (.mcp.json)" },
          { value: "vscode", label: "VS Code (.vscode/mcp.json)" },
        ],
        hint: "VS Code uses the servers key and supports ${input:…}; the other two use mcpServers and do not.",
      },
      {
        name: "name",
        label: "Server name",
        value: "filesystem",
        hint: "Clients prefix this onto each tool name, so keep it short. Letters, digits, hyphen and underscore.",
      },
    ],
  },
  {
    legend: "Transport",
    fields: [
      {
        name: "transport",
        label: "Transport",
        type: "select",
        options: [
          { value: "stdio", label: "stdio (local process)" },
          { value: "http", label: "Streamable HTTP (remote)" },
          { value: "sse", label: "SSE (remote, superseded)" },
        ],
        hint: "SSE is the older two-endpoint HTTP transport. Newer servers implement only Streamable HTTP.",
      },
      {
        name: "command",
        label: "Command",
        value: "npx",
        hint: "An absolute path, or a command on PATH. A relative path resolves against the client's working directory, which is not this file's folder.",
      },
      {
        name: "args",
        label: "Arguments",
        value: "-y @modelcontextprotocol/server-filesystem /Users/me/projects",
        wide: true,
        hint: "Space separated. Put -y first for npx, or it can block on an install prompt with no terminal to answer it.",
      },
      {
        name: "cwd",
        label: "Working directory",
        placeholder: "/absolute/path (optional)",
        wide: true,
        hint: "Only needed if the command takes relative paths. Must itself be absolute.",
      },
      {
        name: "url",
        label: "URL",
        placeholder: "https://example.com/mcp",
        wide: true,
        hint: "Use https. Everything a session carries, including tool arguments, travels over this connection.",
      },
    ],
  },
  {
    legend: "Environment",
    hint: "A desktop client does not inherit your shell profile, so PATH additions and exported variables are absent unless named here.",
    fields: [
      {
        name: "env",
        label: "Variables",
        placeholder: "LOG_LEVEL=info,API_KEY=${MY_TOKEN}",
        wide: true,
        hint: "Comma separated KEY=VALUE. Paste a real credential and it is replaced with a reference in the output rather than written into the file.",
      },
    ],
  },
];

/** Form state, serialised to the text `generateServerConfig` parses. */
export const readMcpConfigSpec = (data: FormData): string =>
  toParams([
    ["client", readText(data, "client", "claude-desktop")],
    ["name", readText(data, "name", "my-server")],
    ["transport", readText(data, "transport", "stdio")],
    ["command", readText(data, "command")],
    ["args", readText(data, "args")],
    ["cwd", readText(data, "cwd")],
    ["url", readText(data, "url")],
    ["env", readText(data, "env")],
  ]);

/** Which fields apply to the transport currently selected. */
export const mcpConfigVisibility = (
  spec: string,
  show: (name: string, visible: boolean) => void,
): void => {
  const remote = /transport:\s*(http|sse)/.test(spec);
  show("command", !remote);
  show("args", !remote);
  show("cwd", !remote);
  show("url", remote);
};

/** The file the generated config belongs in, for the download button. */
export const mcpConfigFilename = (spec: string): string => {
  const m = /client:\s*(\S+)/.exec(spec);
  const client = asClient(m === null ? "" : m[1]);
  return CLIENT_SHAPES[client].file;
};

// --- 2. Config validator ----------------------------------------------------

/** Where a server entry was found, for the resource field on a finding. */
interface ServerEntry {
  name: string;
  value: Record<string, unknown>;
}

export function validateServerConfig(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste the contents of claude_desktop_config.json, .mcp.json or .vscode/mcp.json.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    // A JSON error message carries a character offset on V8; turn it into a
    // line and column, because "position 412" is not something anyone can act
    // on while looking at a file.
    const message = err instanceof Error ? err.message : String(err);
    const at = /position (\d+)/.exec(message);
    let line: number | undefined;
    let column: number | undefined;
    if (at !== null) {
      const offset = Math.min(Number(at[1]), input.length);
      const before = input.slice(0, offset);
      line = before.split("\n").length;
      column = offset - before.lastIndexOf("\n");
    }
    return {
      verdict: {
        ok: false,
        title: "Not valid JSON",
        detail: `${message}. A config that does not parse is skipped in full, so every server in the file is missing rather than the one you last edited.`,
        line,
        column,
      },
      findings: [
        f(
          "MCP-VAL-JSON-COMMENT", "info", "validity",
          "JSON has no comments, and a trailing comma is an error",
          "syntax",
          "Both are the usual causes here, because the file looks like the JavaScript config formats that allow them. VS Code's mcp.json is JSONC and does accept comments; claude_desktop_config.json and .mcp.json do not.",
          "Remove any // or /* */ comment and any comma before a closing brace or bracket.",
        ),
      ],
    };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      verdict: bad("The top level is not an object", "A config file is a JSON object with a servers key inside it."),
      findings: [],
    };
  }

  const root = parsed as Record<string, unknown>;
  const findings: Finding[] = [];

  // Which key holds the servers, and whether the file is in the wrong shape
  // for where it is going.
  const hasMcpServers = typeof root.mcpServers === "object" && root.mcpServers !== null;
  const hasServers = typeof root.servers === "object" && root.servers !== null;

  if (!hasMcpServers && !hasServers) {
    return {
      verdict: bad(
        "No server list found",
        "Neither mcpServers nor servers is present at the top level, so the client reads this file and finds nothing to start.",
      ),
      findings: [
        f(
          "MCP-VAL-NO-KEY", "critical", "validity",
          "The servers are not under a key any client looks for",
          Object.keys(root).slice(0, 4).join(", ") || "(empty object)",
          "Claude Desktop and .mcp.json read mcpServers. VS Code reads servers. A file whose servers sit at the top level, or under some other name, parses cleanly and produces an empty server list with no error anywhere.",
          "Wrap the server entries in \"mcpServers\": { … }, or \"servers\": { … } for VS Code.",
        ),
      ],
    };
  }

  if (hasMcpServers && hasServers) {
    findings.push(f(
      "MCP-VAL-BOTH-KEYS", "medium", "validity",
      "Both mcpServers and servers are present",
      "root",
      "Each client reads exactly one of these and ignores the other, so half the file is dead in any given client. This usually means two configs were merged.",
      "Keep the key the target client reads, and delete the other.",
    ));
  }

  const key = hasMcpServers ? "mcpServers" : "servers";
  const container = root[key] as Record<string, unknown>;
  const entries: ServerEntry[] = [];

  for (const [name, value] of Object.entries(container)) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      findings.push(f(
        "MCP-VAL-ENTRY-SHAPE", "high", "validity",
        "A server entry is not an object",
        name,
        "Each value under the servers key is an object describing one server. A string or an array there is skipped, or rejects the whole file depending on the client.",
        "Give it an object with either command and args, or type and url.",
      ));
      continue;
    }
    entries.push({ name, value: value as Record<string, unknown> });
  }

  if (entries.length === 0 && findings.length === 0) {
    return {
      verdict: ok("Valid JSON, no servers configured", `The ${key} object is empty.`),
      findings: [],
    };
  }

  if ("inputs" in root && key === "mcpServers") {
    findings.push(f(
      "MCP-VAL-INPUTS-WRONG-FILE", "medium", "validity",
      "An inputs array only means something to VS Code",
      "inputs",
      "The ${input:name} substitution and its inputs array are a VS Code feature. In claude_desktop_config.json or .mcp.json the array is ignored and any ${input:…} reference is passed to the server as that literal string.",
      "Either move this config to .vscode/mcp.json, or replace the references with ${ENV_VAR} or a real value supplied another way.",
    ));
  }

  for (const { name, value } of entries) {
    const command = typeof value.command === "string" ? value.command : "";
    const url = typeof value.url === "string" ? value.url : "";
    const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
    const args = Array.isArray(value.args) ? value.args : [];
    const env = (value.env !== null && typeof value.env === "object" && !Array.isArray(value.env))
      ? (value.env as Record<string, unknown>)
      : {};

    if (command === "" && url === "") {
      findings.push(f(
        "MCP-VAL-NO-TRANSPORT", "critical", "validity",
        "The entry has neither a command nor a url",
        name,
        "A server is either local, launched by command over stdio, or remote, reached at url over HTTP. With neither, there is nothing for the client to do with this entry.",
        "Add command (plus args) for a local server, or type and url for a remote one.",
      ));
      continue;
    }

    if (command !== "" && url !== "") {
      findings.push(f(
        "MCP-VAL-BOTH-TRANSPORTS", "high", "validity",
        "Both command and url are set on the same server",
        name,
        "These describe two different transports. Which one wins is client-specific, so the server you get depends on which client opened the file.",
        "Delete whichever is not intended.",
      ));
    }

    if (url !== "") {
      if (!/^https?:\/\//i.test(url)) {
        findings.push(f(
          "MCP-VAL-URL-SCHEME", "high", "validity",
          "The url has no http or https scheme",
          `${name}.url`,
          "A remote server URL is absolute. Without a scheme there is no host to connect to.",
          "Write the full URL, scheme included.",
          url,
        ));
      } else if (/^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(url)) {
        findings.push(f(
          "MCP-VAL-URL-PLAINTEXT", "high", "security",
          "Plain HTTP to a remote host",
          `${name}.url`,
          "Tool arguments, tool results and any Authorization header travel over this connection in the clear.",
          "Use https.",
          url,
        ));
      }

      if (type === "") {
        findings.push(f(
          "MCP-VAL-URL-NO-TYPE", "medium", "validity",
          "A url with no type leaves the transport to be guessed",
          name,
          "Clients differ on what they assume when type is absent, and the two HTTP transports are not wire-compatible. Guessing wrong produces a connection that opens and then never completes a handshake.",
          "Set type to http for Streamable HTTP, or sse for the older two-endpoint transport.",
        ));
      } else if (type === "sse") {
        findings.push(f(
          "MCP-VAL-SSE-LEGACY", "low", "reliability",
          "type sse is the superseded HTTP transport",
          name,
          "Streamable HTTP replaced HTTP+SSE with a single endpoint. Servers written since do not implement the SSE shape at all.",
          "Try type http. Keep sse only if the server predates the change.",
        ));
      } else if (type !== "http" && type !== "streamable-http") {
        findings.push(f(
          "MCP-VAL-TYPE-UNKNOWN", "medium", "validity",
          "Unrecognised transport type",
          `${name}.type = ${type}`,
          "The transports are stdio, http and sse. Anything else is not something a client knows how to open.",
          "Use http for a remote server, or remove type and use command for a local one.",
        ));
      }
    }

    if (command !== "") {
      const base = (command.split(/[\\/]/).pop() ?? command).replace(/\.(exe|cmd|bat)$/i, "");

      if (!isAbsolutePath(command) && !PATH_COMMANDS.has(base)) {
        findings.push(f(
          "MCP-VAL-CMD-RELATIVE", "high", "reliability",
          "A relative command will not resolve from the client's working directory",
          `${name}.command`,
          "The spawned process does not start in the folder holding this config. For a desktop client it usually starts in the application directory or the user's home, so a relative path finds nothing.",
          "Use an absolute path, or a PATH command such as npx.",
          command,
        ));
      }

      if (base === "npx") {
        const flat = args.map(String);
        if (!flat.includes("-y") && !flat.includes("--yes")) {
          findings.push(f(
            "MCP-VAL-NPX-PROMPT", "high", "reliability",
            "npx without -y can block on an install prompt",
            name,
            "If the package is not already cached, npx asks for confirmation. There is no terminal attached, so the prompt is never answered and the process hangs before the handshake. On the machine where you first tested it the package was already cached, which is why it worked there.",
            "Add -y as the first entry in args.",
          ));
        }
      }

      if (["node", "bun", "deno", "python", "python3"].includes(base)) {
        const script = args.map(String).find((a) => !a.startsWith("-"));
        if (script !== undefined && !isAbsolutePath(script) && typeof value.cwd !== "string") {
          findings.push(f(
            "MCP-VAL-SCRIPT-RELATIVE", "high", "reliability",
            "The interpreter resolves from PATH, but its script argument does not",
            `${name}.args`,
            "node being on PATH says nothing about where build/index.js is. That path is resolved against the spawned process's working directory.",
            "Make the script path absolute, or add a cwd to this entry.",
            script,
          ));
        }
      }

      if (typeof value.cwd === "string" && !isAbsolutePath(value.cwd)) {
        findings.push(f(
          "MCP-VAL-CWD-RELATIVE", "medium", "reliability",
          "cwd is relative",
          `${name}.cwd`,
          "cwd exists to give relative paths something to resolve against. A relative cwd is itself resolved against the unknown directory, so nothing is fixed.",
          "Use an absolute path.",
          value.cwd,
        ));
      }

      if (base === "docker" || base === "podman") {
        const flat = args.map(String);
        // Short flags cluster: -it is -i and -t. Matching the exact strings
        // alone misses the form almost everybody actually writes.
        const shortFlag = (letter: string) =>
          flat.some((a) => /^-[a-zA-Z]+$/.test(a) && a.slice(1).includes(letter));
        if (!shortFlag("i") && !flat.includes("--interactive")) {
          findings.push(f(
            "MCP-VAL-DOCKER-NO-STDIN", "high", "reliability",
            "docker run without -i closes the container's stdin",
            name,
            "stdio transport needs stdin held open in both directions. Without -i the container gets no stdin at all, so the server reads end-of-file immediately and exits before answering initialize.",
            "Add -i. Do not add -t: a TTY makes the stream line-buffered and echoes input, which corrupts the framing.",
          ));
        }
        if (shortFlag("t") || flat.includes("--tty")) {
          findings.push(f(
            "MCP-VAL-DOCKER-TTY", "high", "reliability",
            "docker run with -t allocates a TTY, which corrupts the message stream",
            name,
            "A TTY echoes what is written to it and translates line endings. Both changes land in the middle of the JSON-RPC stream, so the client reads back its own requests and fails to parse them.",
            "Use -i alone. -it is a habit from interactive shells and is wrong here.",
          ));
        }
        if (!flat.includes("--rm")) {
          findings.push(f(
            "MCP-VAL-DOCKER-NO-RM", "low", "cost",
            "No --rm, so every client restart leaves a stopped container behind",
            name,
            "The client starts a fresh container each time it launches. Without --rm they accumulate, and on a laptop that is a slow disk leak nobody attributes to this.",
            "Add --rm.",
          ));
        }
      }
    }

    for (const [k, v] of Object.entries(env)) {
      if (typeof v !== "string") {
        findings.push(f(
          "MCP-VAL-ENV-NOT-STRING", "medium", "validity",
          "An env value is not a string",
          `${name}.env.${k}`,
          "Environment variables are strings. A number or boolean here is either rejected or coerced, and which one depends on the client.",
          `Quote it: "${k}": "${String(v)}".`,
        ));
        continue;
      }
      if (looksLikeSecret(v)) {
        findings.push(f(
          "MCP-VAL-ENV-SECRET", "critical", "security",
          "A literal credential in the config file",
          `${name}.env.${k}`,
          "This value is sitting in a plain file that gets committed, synced and pasted into bug reports. Treat it as already disclosed.",
          "Rotate the credential now, then reference it rather than inlining it: ${VAR} from the ambient environment, or ${input:name} with an inputs entry in VS Code.",
          `"${k}": "${v.slice(0, 4)}…"  (${v.length} characters)`,
        ));
      }
      if (/\$\{input:/.test(v) && key === "mcpServers") {
        findings.push(f(
          "MCP-VAL-INPUT-REF-UNSUPPORTED", "high", "validity",
          "An ${input:…} reference outside VS Code is passed through literally",
          `${name}.env.${k}`,
          "Only VS Code resolves this form. Elsewhere the server receives the eight-or-so characters of the placeholder as its API key and fails to authenticate, which reads as a credential problem rather than a config one.",
          "Move the file to .vscode/mcp.json, or supply the value another way.",
          v,
        ));
      }
    }

    if (Array.isArray(value.args) && value.args.some((a) => typeof a !== "string")) {
      findings.push(f(
        "MCP-VAL-ARGS-NOT-STRINGS", "medium", "validity",
        "args contains a value that is not a string",
        `${name}.args`,
        "Process arguments are strings. A number here is coerced by some clients and rejected by others.",
        "Quote every entry in args.",
      ));
    }

    if ("args" in value && !Array.isArray(value.args)) {
      findings.push(f(
        "MCP-VAL-ARGS-NOT-ARRAY", "high", "validity",
        "args is not an array",
        `${name}.args`,
        "A single string here is the commonest version of this: \"args\": \"-y some-package\" is one argument containing a space, not two arguments, and the command receives it as a single odd-looking token.",
        "Write it as an array: [\"-y\", \"some-package\"].",
      ));
    }
  }

  const criticals = findings.filter((x) => x.severity === "critical").length;
  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(
        `Valid: ${entries.length} server${entries.length === 1 ? "" : "s"} under ${key}`,
        "Nothing here would stop a server starting. The checks below cover the config text only, not whether the command exists on this machine.",
      )
      : bad(
        `${blocking} problem${blocking === 1 ? "" : "s"} that would stop a server working`,
        criticals > 0
          ? "At least one is a credential written into the file. Rotate it before anything else."
          : `Parsed ${entries.length} server${entries.length === 1 ? "" : "s"} under ${key}.`,
      ),
    findings,
  };
}
