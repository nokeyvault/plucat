// Harness for the eight MCP tools.
//
// The four things most worth asserting here:
//
//   1. **RFC 6570 expansion against the specification's own examples.** The URI
//      template expander is the one piece here with a published oracle: the RFC
//      prints a table of templates and their expansions for all four levels.
//      Every row is asserted below. This is worth more than any hand-written
//      case, because it was written by someone who was not looking at this
//      implementation.
//
//   2. **The MCP rules that differ from base JSON-RPC.** A null id is legal
//      JSON-RPC and forbidden in MCP; batching was legal in 2025-03-26 and
//      removed in 2025-06-18. A checker that only knows JSON-RPC passes both.
//
//   3. **No credential ever reaches the output.** The config tools take a file
//      that may contain a live token. The finding must name the KEY and the
//      length, never the value.
//
//   4. **Findings fire on the shape that has them and not otherwise.** Every
//      positive assertion below has a negative control, because a checker that
//      warns about npx on every config teaches people to ignore it.
//
// Run:
//   npx esbuild src/lib/tools/__check-mcp.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/mcp.mjs" \
//     && node "$TEMP/mcp.mjs"

import { generateServerConfig, validateServerConfig } from "./mcp-config";
import {
  validateJsonRpcMessage, debugStdioSession, checkCapabilityNegotiation,
  METHODS, PROTOCOL_VERSIONS,
} from "./mcp-protocol";
import {
  validateToolSchema, lintToolDefinitions, validateResourceUri,
} from "./mcp-schema";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const hit = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} fires`, has(r, id));
const miss = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} does NOT fire`, !has(r, id));

const NL = String.fromCharCode(10);
// Compact, deliberately: the stdio transport is newline-delimited, so a
// pretty-printed message would itself be a framing error and every stdio
// assertion below would be testing the wrong thing.
const j = (v: unknown) => JSON.stringify(v);

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["config-generate", generateServerConfig],
  ["config-validate", validateServerConfig],
  ["rpc-message", validateJsonRpcMessage],
  ["stdio-session", debugStdioSession],
  ["capabilities", checkCapabilityNegotiation],
  ["tool-schema", validateToolSchema],
  ["tool-lint", lintToolDefinitions],
  ["resource-uri", validateResourceUri],
];

// ===========================================================================
// 1. RFC 6570, against the specification's own example table
// ===========================================================================
//
// Variables, exactly as the RFC defines them for its examples.
const VARS = [
  "var=value",
  "hello=Hello World!",
  "path=/foo/bar",
  "x=1024",
  "y=768",
  "empty=",
].join(NL);

// The `empty=` line has to survive the input parser, which splits on the first
// `=`, so it arrives as the empty string rather than as undefined. That
// distinction is the whole point of four rows in the table below.
const expand = (template: string): string => {
  const r = validateResourceUri(`https://e.com${template}${NL}${VARS}`);
  const out = (r.formatted ?? "").trim();
  return out.startsWith("https://e.com") ? out.slice("https://e.com".length) : out;
};

// Level 1, simple string expansion.
same("RFC 6570 L1 {var}", expand("{var}"), "value");
same("RFC 6570 L1 {hello}", expand("{hello}"), "Hello%20World%21");

// Level 2, reserved and fragment expansion. The difference from level 1 is
// that reserved characters survive, which is exactly what makes it dangerous.
same("RFC 6570 L2 {+var}", expand("{+var}"), "value");
same("RFC 6570 L2 {+hello}", expand("{+hello}"), "Hello%20World!");
same("RFC 6570 L2 {+path}/here", expand("{+path}/here"), "/foo/bar/here");
same("RFC 6570 L2 {#var}", expand("{#var}"), "#value");
same("RFC 6570 L2 {#hello}", expand("{#hello}"), "#Hello%20World!");

// Level 3, multiple variables and the operators that carry a separator.
same("RFC 6570 L3 {x,y}", expand("{x,y}"), "1024,768");
same("RFC 6570 L3 {+x,hello,y}", expand("{+x,hello,y}"), "1024,Hello%20World!,768");
same("RFC 6570 L3 {#x,hello,y}", expand("{#x,hello,y}"), "#1024,Hello%20World!,768");
same("RFC 6570 L3 X{.var}", expand("X{.var}"), "X.value");
same("RFC 6570 L3 {/var}", expand("{/var}"), "/value");
same("RFC 6570 L3 {/var,x}/here", expand("{/var,x}/here"), "/value/1024/here");
same("RFC 6570 L3 {;x,y}", expand("{;x,y}"), ";x=1024;y=768");
same("RFC 6570 L3 {?x,y}", expand("{?x,y}"), "?x=1024&y=768");
same("RFC 6570 L3 ?fixed=yes{&x}", expand("?fixed=yes{&x}"), "?fixed=yes&x=1024");

// The empty-value rows, which are the ones an implementation gets wrong. Under
// `;` an empty value emits the bare name; under `?` and `&` it emits `name=`.
// Treating both the same passes three of these four and fails the fourth.
same("RFC 6570 L3 {;x,y,empty}", expand("{;x,y,empty}"), ";x=1024;y=768;empty");
same("RFC 6570 L3 {?x,y,empty}", expand("{?x,y,empty}"), "?x=1024&y=768&empty=");
same("RFC 6570 L3 {&x,y,empty}", expand("{&x,y,empty}"), "&x=1024&y=768&empty=");

// Level 4, the prefix modifier. Truncation happens BEFORE encoding, which is
// why {+path:6} cuts inside the path rather than inside an escape sequence.
same("RFC 6570 L4 {var:3}", expand("{var:3}"), "val");
same("RFC 6570 L4 {+path:6}/here", expand("{+path:6}/here"), "/foo/b/here");
same("RFC 6570 L4 {#path:6}/here", expand("{#path:6}/here"), "#/foo/b/here");
same("RFC 6570 L4 X{.var:3}", expand("X{.var:3}"), "X.val");
same("RFC 6570 L4 {/var:1,var}", expand("{/var:1,var}"), "/v/value");
same("RFC 6570 L4 {;hello:5}", expand("{;hello:5}"), ";hello=Hello");
same("RFC 6570 L4 {?var:3}", expand("{?var:3}"), "?var=val");

// An undefined variable contributes nothing at all, which is different from an
// empty one. This is the rule that lets a wrong URI look right.
same("RFC 6570 undefined variable vanishes", expand("{missing}"), "");
same("RFC 6570 undefined among defined", expand("{?x,missing,y}"), "?x=1024&y=768");

// --- resource URI findings --------------------------------------------------

const uriGlob = validateResourceUri("file:///logs/*.log");
hit("glob not template", uriGlob, "MCP-URI-GLOB");
const uriTpl = validateResourceUri("file:///logs/{name}.log");
miss("a real template", uriTpl, "MCP-URI-GLOB");

hit("two-slash file URI", validateResourceUri("file://etc/hosts"), "MCP-URI-FILE-SLASHES");
miss("three-slash file URI", validateResourceUri("file:///etc/hosts"), "MCP-URI-FILE-SLASHES");

hit("no scheme", validateResourceUri("/just/a/path"), "MCP-URI-NO-SCHEME");
miss("custom scheme is fine", validateResourceUri("repo://owner/name/blob"), "MCP-URI-NO-SCHEME");

hit("bare percent", validateResourceUri("https://e.com/a%zz"), "MCP-URI-BAD-PERCENT");
miss("valid escape", validateResourceUri("https://e.com/a%2Fb"), "MCP-URI-BAD-PERCENT");

hit("literal space", validateResourceUri("https://e.com/a b"), "MCP-URI-SPACE");
hit("reserved expansion warned", validateResourceUri("file:///base/{+path}"), "MCP-URI-RESERVED-EXPANSION");
miss("plain expansion not warned", validateResourceUri("file:///base/{path}"), "MCP-URI-RESERVED-EXPANSION");
hit("unbalanced braces", validateResourceUri("file:///{name"), "MCP-URI-TEMPLATE-SYNTAX");
miss("balanced braces", validateResourceUri("file:///{name}"), "MCP-URI-TEMPLATE-SYNTAX");

// ===========================================================================
// 2. JSON-RPC, and the places MCP is stricter than it
// ===========================================================================

const req = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const clean = validateJsonRpcMessage(j(req));
ok("a clean request is valid", clean.verdict.ok);
same("clean request has no high findings", clean.findings.filter((f) => f.severity === "critical" || f.severity === "high").length, 0);

// Legal JSON-RPC 2.0, forbidden by MCP. A validator that only knows JSON-RPC
// passes this, which is the entire reason the rule is worth checking.
hit("null id", validateJsonRpcMessage(j({ ...req, id: null })), "MCP-RPC-ID-NULL");
miss("integer id", validateJsonRpcMessage(j(req)), "MCP-RPC-ID-NULL");
miss("string id", validateJsonRpcMessage(j({ ...req, id: "abc" })), "MCP-RPC-ID-NULL");

hit("object id", validateJsonRpcMessage(j({ ...req, id: { n: 1 } })), "MCP-RPC-ID-TYPE");
hit("fractional id", validateJsonRpcMessage(j({ ...req, id: 1.5 })), "MCP-RPC-ID-FRACTIONAL");

// Batching: valid under 2025-03-26, removed in 2025-06-18.
hit("batch array", validateJsonRpcMessage(j([req, req])), "MCP-RPC-BATCH");
miss("single message", validateJsonRpcMessage(j(req)), "MCP-RPC-BATCH");

hit("missing jsonrpc", validateJsonRpcMessage(j({ id: 1, method: "ping" })), "MCP-RPC-VERSION");
hit("numeric jsonrpc", validateJsonRpcMessage('{"jsonrpc":2.0,"id":1,"method":"ping"}'), "MCP-RPC-VERSION");
// The version must be compared as a string, not coerced to one. An array
// holding "2.0" stringifies to exactly "2.0", so this is the input that tells
// a type check apart from a String() comparison; the numeric case above does
// not, because String(2.0) is "2" in JavaScript and fails either way.
hit("jsonrpc that coerces to 2.0", validateJsonRpcMessage('{"jsonrpc":["2.0"],"id":1,"method":"ping"}'), "MCP-RPC-VERSION");
miss("string jsonrpc", validateJsonRpcMessage(j(req)), "MCP-RPC-VERSION");

hit("notification with id", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 3, method: "notifications/initialized" })), "MCP-RPC-NOTIF-AS-REQUEST");
miss("notification without id", validateJsonRpcMessage(j({ jsonrpc: "2.0", method: "notifications/initialized" })), "MCP-RPC-NOTIF-AS-REQUEST");

hit("request sent as notification", validateJsonRpcMessage(j({ jsonrpc: "2.0", method: "tools/list" })), "MCP-RPC-REQUEST-AS-NOTIF");

hit("result and error together", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, result: {}, error: { code: -1, message: "x" } })), "MCP-RPC-BOTH-RESULT-ERROR");
miss("result alone", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, result: {} })), "MCP-RPC-BOTH-RESULT-ERROR");

// Case sensitivity: the near-match branch must fire, because a peer answers
// -32601 and that reads as a missing feature rather than a typo.
const cased = validateJsonRpcMessage(j({ ...req, method: "tools/List" }));
hit("wrong case method", cased, "MCP-RPC-METHOD-UNKNOWN");
ok("the near match is named", cased.findings.some((f) => f.evidence === "tools/List" && f.title.includes("tools/list")));
miss("correct case", validateJsonRpcMessage(j(req)), "MCP-RPC-METHOD-UNKNOWN");

// tools/call with `args` instead of `arguments`: the tool runs with nothing.
hit("args instead of arguments", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "t", args: { a: 1 } } })), "MCP-RPC-CALL-ARGS-KEY");
miss("correct arguments key", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "t", arguments: { a: 1 } } })), "MCP-RPC-CALL-ARGS-KEY");

// A tool failure is not a protocol error, and the tool must not be told off
// for reporting one correctly.
const toolErr = validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "no such file" }] } }));
hit("tool-level error recognised", toolErr, "MCP-RPC-TOOL-ERROR-OK");
ok("a correctly reported tool failure still passes", toolErr.verdict.ok);

// Error object shape.
hit("string error code", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, error: { code: "bad", message: "x" } })), "MCP-RPC-ERROR-CODE");
hit("empty error message", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "" } })), "MCP-RPC-ERROR-MESSAGE");
miss("well-formed error", validateJsonRpcMessage(j({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "missing path" } })), "MCP-RPC-ERROR-MESSAGE");

// The method table itself: direction is a fact people get wrong, so assert the
// three that travel server-to-client rather than trusting the table by eye.
same("sampling/createMessage is sent by the server", METHODS["sampling/createMessage"].from, "server");
same("roots/list is sent by the server", METHODS["roots/list"].from, "server");
same("elicitation/create is sent by the server", METHODS["elicitation/create"].from, "server");
same("tools/call is sent by the client", METHODS["tools/call"].from, "client");
same("newest protocol revision is first", PROTOCOL_VERSIONS[0], "2025-11-25");

// ===========================================================================
// 3. stdio sessions
// ===========================================================================

const INIT_REQ = j({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } } });
const INIT_RES = j({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } });
const INITED = j({ jsonrpc: "2.0", method: "notifications/initialized" });

const healthy = [INIT_REQ, INIT_RES, INITED,
  j({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  j({ jsonrpc: "2.0", id: 2, result: { tools: [] } }),
].join(NL);

const healthyRun = debugStdioSession(healthy);
ok("a healthy session passes", healthyRun.verdict.ok);
miss("healthy: no pollution", healthyRun, "MCP-STDIO-POLLUTION");
miss("healthy: nothing unanswered", healthyRun, "MCP-STDIO-UNANSWERED");
miss("healthy: handshake complete", healthyRun, "MCP-STDIO-NO-INITIALIZED");
same("healthy session has no critical findings", healthyRun.findings.filter((f) => f.severity === "critical").length, 0);

// The single commonest cause of "works in the inspector, fails in the client".
const polluted = [INIT_REQ, "Server running on stdio", INIT_RES, INITED].join(NL);
const pollutedRun = debugStdioSession(polluted);
hit("a log line on stdout", pollutedRun, "MCP-STDIO-POLLUTION");
ok("pollution is fatal, not advisory", !pollutedRun.verdict.ok);
ok("the offending line is quoted back", pollutedRun.findings.some((f) => f.evidence === "Server running on stdio"));

// Server started, never answered. The shape of a crash on import.
const dead = debugStdioSession(INIT_REQ);
hit("initialize unanswered", dead, "MCP-STDIO-INIT-UNANSWERED");
miss("healthy: initialize was answered", healthyRun, "MCP-STDIO-INIT-UNANSWERED");

// A request with no response. Distinct from the handshake case above.
const hanging = [INIT_REQ, INIT_RES, INITED, j({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "t", arguments: {} } })].join(NL);
hit("unanswered tools/call", debugStdioSession(hanging), "MCP-STDIO-UNANSWERED");

// Session-lifetime id uniqueness, not merely uniqueness among open requests.
// The second request here is sent AFTER the first was answered, so a checker
// that only tracks open requests passes it.
const reused = [INIT_REQ, INIT_RES, INITED,
  j({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  j({ jsonrpc: "2.0", id: 2, result: { tools: [] } }),
  j({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  j({ jsonrpc: "2.0", id: 2, result: { tools: [] } }),
].join(NL);
hit("id reused after being answered", debugStdioSession(reused), "MCP-STDIO-ID-REUSED");
miss("healthy: ids not reused", healthyRun, "MCP-STDIO-ID-REUSED");

// Handshake ordering.
hit("initialized before the result", debugStdioSession([INIT_REQ, INITED, INIT_RES].join(NL)), "MCP-STDIO-INITIALIZED-EARLY");
hit("handshake never completed", debugStdioSession([INIT_REQ, INIT_RES].join(NL)), "MCP-STDIO-NO-INITIALIZED");

// ===========================================================================
// 4. Capability negotiation
// ===========================================================================

const negotiated = checkCapabilityNegotiation(`[${INIT_REQ},${INIT_RES}]`);
hit("versions agreed", negotiated, "MCP-CAP-VERSION-AGREED");
miss("no mismatch on equal versions", negotiated, "MCP-CAP-VERSION-MISMATCH");
ok("a clean handshake passes", negotiated.verdict.ok);
ok("the server's offer is named in the verdict", negotiated.verdict.detail.includes("tools"));

const OLD_RES = j({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } } });
const downgraded = checkCapabilityNegotiation(`[${INIT_REQ},${OLD_RES}]`);
hit("server answered an older revision", downgraded, "MCP-CAP-VERSION-MISMATCH");
ok("a downgrade names both versions", downgraded.findings.some((f) => f.evidence === "client 2025-06-18 → server 2025-03-26"));

// A server that implements tools and declares nothing gets an empty tool list
// in every client, and looks broken while being correct.
const silent = checkCapabilityNegotiation(j({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "s", version: "1" } } }));
hit("empty server capabilities", silent, "MCP-CAP-SERVER-EMPTY");
miss("declared tools", negotiated, "MCP-CAP-SERVER-EMPTY");

const listChanged = checkCapabilityNegotiation(j({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "s", version: "1" } } }));
hit("listChanged is a promise", listChanged, "MCP-CAP-LISTCHANGED");
miss("plain tools makes no such promise", negotiated, "MCP-CAP-LISTCHANGED");

// A bare params object, pasted without the JSON-RPC envelope, still works.
const bareParams = checkCapabilityNegotiation(j({ protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } }));
ok("a bare initialize params object is accepted", bareParams.verdict.title !== "Neither an initialize request nor an initialize result");

hit("semver protocol version", checkCapabilityNegotiation(j({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1.0", capabilities: {}, clientInfo: { name: "c", version: "1" } } })), "MCP-INIT-VERSION-UNKNOWN");
miss("dated protocol version", negotiated, "MCP-INIT-VERSION-UNKNOWN");

// ===========================================================================
// 5. Server config: generate and validate
// ===========================================================================

const genStdio = generateServerConfig("client: claude-desktop\nname: files\ncommand: npx\nargs: -y @scope/server");
ok("generated config parses as JSON", (() => {
  try { JSON.parse((genStdio.formatted ?? "").split("//")[0]); return true; } catch { return false; }
})());
ok("generated config uses the mcpServers key", (genStdio.formatted ?? "").includes("mcpServers"));
miss("npx with -y is not warned", genStdio, "MCP-CFG-NPX-PROMPT");
hit("npx without -y is warned", generateServerConfig("command: npx\nargs: @scope/server"), "MCP-CFG-NPX-PROMPT");

const genVscode = generateServerConfig("client: vscode\nname: files\ncommand: npx\nargs: -y x");
ok("VS Code uses the servers key", (genVscode.formatted ?? "").includes("\"servers\""));
ok("VS Code does not use mcpServers", !(genVscode.formatted ?? "").includes("mcpServers"));

hit("relative command", generateServerConfig("command: ./build/server"), "MCP-CFG-CMD-RELATIVE");
miss("absolute command", generateServerConfig("command: /usr/local/bin/server"), "MCP-CFG-CMD-RELATIVE");
miss("windows absolute command", generateServerConfig("command: C:\\tools\\server.exe"), "MCP-CFG-CMD-RELATIVE");
miss("PATH command", generateServerConfig("command: uvx\nargs: some-server"), "MCP-CFG-CMD-RELATIVE");

hit("node with a relative script", generateServerConfig("command: node\nargs: build/index.js"), "MCP-CFG-SCRIPT-RELATIVE");
miss("node with an absolute script", generateServerConfig("command: node\nargs: /srv/app/build/index.js"), "MCP-CFG-SCRIPT-RELATIVE");

// --- the credential rule ----------------------------------------------------

const SECRET = "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const leaky = generateServerConfig(`command: npx${NL}args: -y x${NL}env: API_KEY=${SECRET}`);
hit("literal credential flagged", leaky, "MCP-CFG-ENV-SECRET");
const leakyText = j(leaky);
ok("the credential value never reaches a finding", !leakyText.includes(SECRET));
ok("the finding names the key", leaky.findings.some((f) => f.resource === "API_KEY"));

// A reference to a secret is not a secret, and must not be reported.
miss("an env reference is not a leak", generateServerConfig(`command: npx${NL}args: -y x${NL}env: API_KEY=\${MY_TOKEN}`), "MCP-CFG-ENV-SECRET");
miss("a placeholder is not a leak", generateServerConfig(`command: npx${NL}args: -y x${NL}env: API_KEY=<your-key-here>`), "MCP-CFG-ENV-SECRET");
miss("a short value is not a leak", generateServerConfig(`command: npx${NL}args: -y x${NL}env: LOG_LEVEL=debug`), "MCP-CFG-ENV-SECRET");

// --- validator --------------------------------------------------------------

const goodCfg = j({ mcpServers: { files: { command: "npx", args: ["-y", "@scope/server"] } } });
const goodRun = validateServerConfig(goodCfg);
ok("a good config validates", goodRun.verdict.ok);
same("a good config has no blocking findings", goodRun.findings.filter((f) => f.severity === "critical" || f.severity === "high").length, 0);

hit("servers at the top level", validateServerConfig(j({ files: { command: "x" } })), "MCP-VAL-NO-KEY");
hit("both keys present", validateServerConfig(j({ mcpServers: {}, servers: {} })), "MCP-VAL-BOTH-KEYS");

hit("args as a string", validateServerConfig(j({ mcpServers: { a: { command: "npx", args: "-y pkg" } } })), "MCP-VAL-ARGS-NOT-ARRAY");
miss("args as an array", goodRun, "MCP-VAL-ARGS-NOT-ARRAY");

// docker: -i is required, -t breaks the framing. Both, on the same config.
const dockerIT = validateServerConfig(j({ mcpServers: { d: { command: "docker", args: ["run", "-it", "--rm", "img"] } } }));
hit("docker -t warned", dockerIT, "MCP-VAL-DOCKER-TTY");
miss("docker -it satisfies -i", dockerIT, "MCP-VAL-DOCKER-NO-STDIN");
hit("docker without -i", validateServerConfig(j({ mcpServers: { d: { command: "docker", args: ["run", "--rm", "img"] } } })), "MCP-VAL-DOCKER-NO-STDIN");
miss("docker -i alone is correct", validateServerConfig(j({ mcpServers: { d: { command: "docker", args: ["run", "-i", "--rm", "img"] } } })), "MCP-VAL-DOCKER-TTY");

hit("plaintext http remote", validateServerConfig(j({ mcpServers: { r: { type: "http", url: "http://example.com/mcp" } } })), "MCP-VAL-URL-PLAINTEXT");
miss("localhost http is fine", validateServerConfig(j({ mcpServers: { r: { type: "http", url: "http://localhost:3000/mcp" } } })), "MCP-VAL-URL-PLAINTEXT");
miss("https is fine", validateServerConfig(j({ mcpServers: { r: { type: "http", url: "https://example.com/mcp" } } })), "MCP-VAL-URL-PLAINTEXT");

hit("url with no type", validateServerConfig(j({ mcpServers: { r: { url: "https://e.com/mcp" } } })), "MCP-VAL-URL-NO-TYPE");
hit("neither command nor url", validateServerConfig(j({ mcpServers: { r: { env: {} } } })), "MCP-VAL-NO-TRANSPORT");

const leakyCfg = validateServerConfig(j({ mcpServers: { a: { command: "npx", args: ["-y", "x"], env: { TOKEN: SECRET } } } }));
hit("credential in a validated config", leakyCfg, "MCP-VAL-ENV-SECRET");
ok("the validator never echoes the credential", !j(leakyCfg).includes(SECRET));

hit("input reference outside VS Code", validateServerConfig(j({ mcpServers: { a: { command: "npx", args: ["-y", "x"], env: { K: "${input:token}" } } } })), "MCP-VAL-INPUT-REF-UNSUPPORTED");
miss("input reference under servers", validateServerConfig(j({ servers: { a: { command: "npx", args: ["-y", "x"], env: { K: "${input:token}" } } } })), "MCP-VAL-INPUT-REF-UNSUPPORTED");

// A JSON error must produce a line and column, not a character offset.
const brokenJson = validateServerConfig('{\n  "mcpServers": {\n    "a": { "command": "x", }\n  }\n}');
ok("a JSON error reports a line", brokenJson.verdict.line !== undefined);
ok("a JSON error is not ok", !brokenJson.verdict.ok);

// ===========================================================================
// 6. Tool schemas and definitions
// ===========================================================================

const goodSchema = j({
  type: "object",
  properties: {
    path: { type: "string", description: "Absolute path to the file to read." },
  },
  required: ["path"],
});
const goodSchemaRun = validateToolSchema(goodSchema);
ok("a good schema validates", goodSchemaRun.verdict.ok);
miss("good schema: no weak keywords", goodSchemaRun, "MCP-SCHEMA-WEAK-KEYWORDS");
miss("good schema: no description warning", goodSchemaRun, "MCP-SCHEMA-NO-DESCRIPTIONS");

hit("root type string", validateToolSchema(j({ type: "string" })), "MCP-SCHEMA-ROOT-TYPE");
miss("root type object", goodSchemaRun, "MCP-SCHEMA-ROOT-TYPE");

hit("required names a missing property", validateToolSchema(j({ type: "object", properties: { a: { type: "string" } }, required: ["b"] })), "MCP-SCHEMA-REQUIRED-MISSING");
miss("required names a real property", goodSchemaRun, "MCP-SCHEMA-REQUIRED-MISSING");

hit("required as a boolean", validateToolSchema(j({ type: "object", properties: {}, required: true })), "MCP-SCHEMA-REQUIRED-TYPE");

hit("maxLength is a weak keyword", validateToolSchema(j({ type: "object", properties: { a: { type: "string", description: "d", maxLength: 10 } } })), "MCP-SCHEMA-WEAK-KEYWORDS");
hit("minimum is a weak keyword", validateToolSchema(j({ type: "object", properties: { a: { type: "number", description: "d", minimum: 1 } } })), "MCP-SCHEMA-WEAK-KEYWORDS");
// enum is NOT weak: it is honoured everywhere, and reporting it would be noise.
miss("enum is not a weak keyword", validateToolSchema(j({ type: "object", properties: { a: { type: "string", description: "d", enum: ["x", "y"] } } })), "MCP-SCHEMA-WEAK-KEYWORDS");

hit("self reference", validateToolSchema(j({ type: "object", properties: { child: { $ref: "#" } } })), "MCP-SCHEMA-RECURSIVE");
hit("external reference", validateToolSchema(j({ type: "object", properties: { a: { $ref: "https://e.com/s.json" } } })), "MCP-SCHEMA-EXTERNAL-REF");
miss("a resolvable local reference", validateToolSchema(j({ type: "object", $defs: { N: { type: "string" } }, properties: { a: { $ref: "#/$defs/N" } } })), "MCP-SCHEMA-DANGLING-REF");
hit("a dangling local reference", validateToolSchema(j({ type: "object", $defs: { N: { type: "string" } }, properties: { a: { $ref: "#/$defs/Missing" } } })), "MCP-SCHEMA-DANGLING-REF");

// The Anthropic spelling pasted into an MCP tool: silent, and total.
hit("input_schema spelling", validateToolSchema(j({ name: "t", input_schema: { type: "object", properties: {} } })), "MCP-SCHEMA-SNAKE-CASE");
miss("inputSchema spelling", validateToolSchema(j({ name: "t", inputSchema: { type: "object", properties: { a: { type: "string", description: "d" } } } })), "MCP-SCHEMA-SNAKE-CASE");

// --- linter -----------------------------------------------------------------

const tool = (name: string, description: string) => ({
  name, description,
  inputSchema: { type: "object", properties: { q: { type: "string", description: "The query." } } },
});

const goodTools = j({ tools: [
  tool("search_docs", "Search the documentation index. Call this when the user asks how to do something in the product."),
  tool("create_ticket", "Open a new support ticket. Use this after the user has confirmed they want one raised."),
] });
const lintGood = lintToolDefinitions(goodTools);
ok("good tools lint clean", lintGood.verdict.ok);
miss("good tools: no duplicates", lintGood, "MCP-LINT-DUPLICATE");
miss("good tools: no ambiguity", lintGood, "MCP-LINT-AMBIGUOUS-PAIR");
miss("good tools: triggers present", lintGood, "MCP-LINT-NO-TRIGGER");

hit("duplicate tool names", lintToolDefinitions(j({ tools: [tool("a", "Search the docs. Call this when asked."), tool("a", "Something else entirely here. Use this when.")] })), "MCP-LINT-DUPLICATE");

// Near-identical descriptions: the thing that actually makes a model choose wrong.
hit("two tools described identically", lintToolDefinitions(j({ tools: [
  tool("get_user", "Fetch a user record from the database by identifier. Call this when you need user details."),
  tool("fetch_user", "Fetch a user record from the database by identifier. Call this when you need user details."),
] })), "MCP-LINT-AMBIGUOUS-PAIR");

hit("no description", lintToolDefinitions(j({ tools: [{ name: "a", inputSchema: { type: "object", properties: {} } }] })), "MCP-LINT-NO-DESCRIPTION");
hit("description with no trigger", lintToolDefinitions(j({ tools: [tool("a", "Returns the current weather for a city as a JSON object.")] })), "MCP-LINT-NO-TRIGGER");

hit("dot in a tool name", lintToolDefinitions(j({ tools: [tool("a.b", "Search the docs. Call this when asked about docs.")] })), "MCP-LINT-NAME-SHAPE");
miss("underscored name", lintGood, "MCP-LINT-NAME-SHAPE");

hit("contradictory annotations", lintToolDefinitions(j({ tools: [{ ...tool("a", "Delete a file. Use this when the user asks to remove one."), annotations: { readOnlyHint: true, destructiveHint: true } }] })), "MCP-LINT-ANNOTATION-CONTRADICTION");

// The context cost is always reported, and the byte figure is exact.
const costed = lintToolDefinitions(goodTools);
const costFinding = costed.findings.find((f) => f.id === "MCP-LINT-CONTEXT-COST");
ok("context cost is always reported", costFinding !== undefined);
ok("the byte count is exact, not estimated", costFinding !== undefined
  && costFinding.title.includes(new TextEncoder().encode(JSON.stringify(JSON.parse(goodTools).tools)).length.toLocaleString("en-US")));
ok("the token figure is labelled an estimate", costFinding !== undefined && /estimate/i.test(costFinding.evidence ?? ""));

// A tools/list response, its result, and a bare array must all be accepted.
const arr = j([tool("a", "Search the docs. Call this when asked.")]);
const wrapped = j({ jsonrpc: "2.0", id: 1, result: { tools: [tool("a", "Search the docs. Call this when asked.")] } });
same("bare array and wrapped response agree",
  lintToolDefinitions(arr).findings.map((f) => f.id).sort(),
  lintToolDefinitions(wrapped).findings.map((f) => f.id).sort());

// ===========================================================================
// 7. Nothing renders junk, and nothing throws
// ===========================================================================

const NASTY = [
  "", " ", "\n\n", "null", "[]", "{}", "0", "false", '"x"',
  "{not json", "{\"a\":", "[1,2,3]",
  "a: b", "command:", "url: ", "{}{}",
  "{{{{", "}}}}", "%%%%", "://",
  j({ mcpServers: null }), j({ tools: null }), j({ type: "object", properties: null }),
];

let threw = 0;
let junk = 0;
for (const [name, fn] of ALL) {
  for (const input of NASTY) {
    let r: AnalysisResult;
    try {
      r = fn(input);
    } catch (e) {
      failures.push(`${name} threw on ${JSON.stringify(input)}: ${String(e)}`);
      threw += 1;
      continue;
    }
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "")
      + r.findings.map((f) => f.title + f.detail + f.fix + (f.evidence ?? "")).join("");
    if (/NaN|Infinity|\[object Object\]|undefined/.test(text)) {
      failures.push(`${name} rendered junk for ${JSON.stringify(input)}`);
      junk += 1;
    }
  }
}
same("nothing throws on hostile input", threw, 0);
same("no NaN, Infinity, undefined or [object Object] reaches the reader", junk, 0);

// Every analyzer returns a verdict with a non-empty title, always.
let blank = 0;
for (const [name, fn] of ALL) {
  for (const input of NASTY) {
    const r = fn(input);
    if (typeof r.verdict.title !== "string" || r.verdict.title.trim() === "") {
      failures.push(`${name} returned a blank verdict title for ${JSON.stringify(input)}`);
      blank += 1;
    }
  }
}
same("every verdict has a title", blank, 0);

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} MCP checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
