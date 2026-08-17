// Harness for mcp-http.ts, chat-template.ts, llm-rate-limit-headers.ts and
// mcp-scaffold.ts.
//
// Three claims here are load-bearing and each is asserted in both directions:
//
//   - The OAuth `resource` parameter. Its absence is the finding the tool
//     exists for, so a request that HAS it must produce silence, and a
//     non-canonical one must produce a different finding rather than the same
//     one.
//   - The reset field's TYPE. Anthropic sends an RFC 3339 timestamp and OpenAI
//     sends a duration, and the whole value of the decoder is that it does not
//     confuse them. `parseDuration("6ms")` is 0.006 seconds, and a `parseInt`
//     implementation would give 6.
//   - Chat template rendering is pinned to the exact strings the formats
//     define, including the whitespace, because the whitespace is what people
//     get wrong and a renderer that is close is a renderer that is broken.

import { analyzeMcpOAuth, analyzeMcpTransport, canonicalResource, parseHeaders } from "./mcp-http";
import { renderChatTemplate, render, parseMessages, findTemplate, TEMPLATES } from "./chat-template";
import { decodeRateLimitHeaders, parseDuration, secondsUntil, readBuckets, parseHeaderLines } from "./llm-rate-limit-headers";
import { generateMcpServer, readScaffoldSpec } from "./mcp-scaffold";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// --- shared header parsing ----------------------------------------------------

ok("a plain header line parses", parseHeaders("Accept: application/json").get("accept") === "application/json");
ok("a curl request prefix is stripped", parseHeaders("> Accept: text/event-stream").get("accept") === "text/event-stream");
ok("a curl response prefix is stripped", parseHeaders("< Content-Type: application/json").get("content-type") === "application/json");
ok("a URL is not mistaken for a header", parseHeaders("https://example.com/mcp").size === 0);

// --- canonical resource -------------------------------------------------------

ok("a trailing slash is removed", canonicalResource("https://mcp.example.com/") === "https://mcp.example.com");
ok("a path is kept", canonicalResource("https://example.com/mcp") === "https://example.com/mcp");
ok("a trailing slash on a path is removed", canonicalResource("https://example.com/mcp/") === "https://example.com/mcp");
ok("the host is lowercased", canonicalResource("https://MCP.Example.COM/x") === "https://mcp.example.com/x");
ok("a fragment is removed", canonicalResource("https://example.com/mcp#frag") === "https://example.com/mcp");
ok("a query is removed", canonicalResource("https://example.com/mcp?a=1") === "https://example.com/mcp");

// --- MCP OAuth ----------------------------------------------------------------

const AUTH_OK = "https://auth.example.com/authorize?response_type=code&client_id=abc"
  + "&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcb&state=xyz"
  + "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256"
  + "&resource=https%3A%2F%2Fmcp.example.com";

ok("empty input is not an error", analyzeMcpOAuth("").findings.length === 0);
ok("unrecognisable input is reported", analyzeMcpOAuth("hello world").verdict.title.includes("Nothing recognisable"));

{
  const r = analyzeMcpOAuth(AUTH_OK);
  silent("a correct authorization request", r, "MCP-OAUTH-NO-RESOURCE");
  silent("a correct authorization request", r, "MCP-OAUTH-NO-PKCE");
  silent("a correct authorization request", r, "MCP-OAUTH-PKCE-PLAIN");
  silent("a correct authorization request", r, "MCP-OAUTH-NO-STATE");
  silent("a correct authorization request", r, "MCP-OAUTH-RESOURCE-NOT-CANONICAL");
  ok("and nothing critical is raised", !r.findings.some((x) => x.severity === "critical"));
  // The passthrough rule is server-side and is stated on every run.
  fires("every run", r, "MCP-OAUTH-NO-PASSTHROUGH");
}

// THE finding.
fires("a request with no resource parameter",
  analyzeMcpOAuth(AUTH_OK.replace("&resource=https%3A%2F%2Fmcp.example.com", "")), "MCP-OAUTH-NO-RESOURCE");
// A non-canonical resource is a DIFFERENT finding, not the same one.
{
  const r = analyzeMcpOAuth(AUTH_OK.replace("resource=https%3A%2F%2Fmcp.example.com", "resource=https%3A%2F%2FMCP.example.com%2F"));
  fires("a non-canonical resource", r, "MCP-OAUTH-RESOURCE-NOT-CANONICAL");
  silent("a non-canonical resource", r, "MCP-OAUTH-NO-RESOURCE");
}

fires("no PKCE", analyzeMcpOAuth(AUTH_OK.replace(/&code_challenge=[^&]*&code_challenge_method=S256/, "")), "MCP-OAUTH-NO-PKCE");
fires("plain PKCE", analyzeMcpOAuth(AUTH_OK.replace("code_challenge_method=S256", "code_challenge_method=plain")), "MCP-OAUTH-PKCE-PLAIN");
fires("a missing challenge method", analyzeMcpOAuth(AUTH_OK.replace("&code_challenge_method=S256", "")), "MCP-OAUTH-PKCE-PLAIN");
fires("response_type=token", analyzeMcpOAuth(AUTH_OK.replace("response_type=code", "response_type=token")), "MCP-OAUTH-RESPONSE-TYPE");
fires("no state", analyzeMcpOAuth(AUTH_OK.replace("&state=xyz", "")), "MCP-OAUTH-NO-STATE");
fires("an http redirect", analyzeMcpOAuth(AUTH_OK.replace("https%3A%2F%2Fapp.example.com%2Fcb", "http%3A%2F%2Fapp.example.com%2Fcb")), "MCP-OAUTH-INSECURE-REDIRECT");
// Loopback over http is explicitly permitted for native clients.
silent("an http loopback redirect", analyzeMcpOAuth(AUTH_OK.replace("https%3A%2F%2Fapp.example.com%2Fcb", "http%3A%2F%2Flocalhost%3A8080%2Fcb")), "MCP-OAUTH-INSECURE-REDIRECT");

// The request-line form, which is what a curl -v or proxy paste looks like. The
// only absolute URL in it is the percent-encoded redirect_uri, so reading the
// first URL in the text analyses the CALLBACK and reports nothing at all. That
// was the behaviour until requestLineUrl existed.
{
  const query = AUTH_OK.slice(AUTH_OK.indexOf("?"));
  const trace = `> GET /authorize${query.replace("&resource=https%3A%2F%2Fmcp.example.com", "")} HTTP/1.1\n> Host: auth.example.com\n> User-Agent: curl/8.4.0`;
  fires("a request-line paste with no resource", analyzeMcpOAuth(trace), "MCP-OAUTH-NO-RESOURCE");
  // And the same trace WITH the resource stays quiet, so the rule above is not
  // firing merely because the request-line form is unparsed.
  const withResource = `> GET /authorize${query} HTTP/1.1\n> Host: auth.example.com`;
  silent("a request-line paste with a resource", analyzeMcpOAuth(withResource), "MCP-OAUTH-NO-RESOURCE");
  fires("plain PKCE in a request-line paste", analyzeMcpOAuth(withResource.replace("code_challenge_method=S256", "code_challenge_method=plain")), "MCP-OAUTH-PKCE-PLAIN");
  // A request line with no Host cannot become a URL, and must not silently fall
  // back to the redirect_uri.
  ok("a request line with no Host reports nothing recognisable",
    analyzeMcpOAuth("GET /authorize?response_type=code&client_id=abc HTTP/1.1").findings.length === 0);

  // The ORDER matters, and this is the paste that proves it: the 401 and the
  // authorization request it provoked, together, which is how anybody debugging
  // this actually collects the evidence. The first absolute URL in that text is
  // the resource_metadata one, which carries no response_type, so reading it
  // instead of the request line makes the whole authorization analysis vanish
  // rather than report anything wrong.
  const both = 'HTTP/1.1 401 Unauthorized\n'
    + 'WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"\n\n'
    + `> GET /authorize${query.replace("&resource=https%3A%2F%2Fmcp.example.com", "")} HTTP/1.1\n> Host: auth.example.com`;
  fires("a 401 and the authorization request pasted together", analyzeMcpOAuth(both), "MCP-OAUTH-NO-RESOURCE");
}

{
  const good = 'WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"';
  silent("a complete challenge", analyzeMcpOAuth(good), "MCP-OAUTH-NO-RESOURCE-METADATA");
  fires("a bare challenge", analyzeMcpOAuth("WWW-Authenticate: Bearer"), "MCP-OAUTH-NO-RESOURCE-METADATA");
  fires("a non-Bearer challenge", analyzeMcpOAuth('WWW-Authenticate: Basic realm="x"'), "MCP-OAUTH-SCHEME");
}

{
  const prm = JSON.stringify({ resource: "https://mcp.example.com", authorization_servers: ["https://auth.example.com"] });
  const r = analyzeMcpOAuth(prm);
  silent("complete metadata", r, "MCP-PRM-NO-AUTH-SERVERS");
  silent("complete metadata", r, "MCP-PRM-NO-RESOURCE");
  silent("complete metadata", r, "MCP-PRM-RESOURCE-NOT-CANONICAL");
  fires("metadata with no authorization_servers",
    analyzeMcpOAuth(JSON.stringify({ resource: "https://mcp.example.com" })), "MCP-PRM-NO-AUTH-SERVERS");
  fires("metadata with a trailing slash",
    analyzeMcpOAuth(JSON.stringify({ resource: "https://mcp.example.com/", authorization_servers: ["https://a"] })),
    "MCP-PRM-RESOURCE-NOT-CANONICAL");
}

// --- MCP transport ------------------------------------------------------------

const STREAMABLE = [
  "> POST /mcp HTTP/1.1",
  "> Accept: application/json, text/event-stream",
  "> Content-Type: application/json",
  "> Mcp-Session-Id: 1868a90c",
  "> MCP-Protocol-Version: 2025-06-18",
  "> Origin: http://localhost:3000",
  "< HTTP/1.1 200 OK",
  "< Content-Type: application/json",
].join("\n");

ok("empty input is not an error", analyzeMcpTransport("").findings.length === 0);
{
  const r = analyzeMcpTransport(STREAMABLE);
  ok("a correct exchange is recognised as Streamable HTTP", r.verdict.title === "Streamable HTTP");
  silent("a correct exchange", r, "MCP-TRANSPORT-ACCEPT");
  silent("a correct exchange", r, "MCP-TRANSPORT-NO-VERSION-HEADER");
  silent("a correct exchange", r, "MCP-TRANSPORT-DEPRECATED");
  silent("a correct exchange", r, "MCP-TRANSPORT-NO-ORIGIN-CHECK");
  ok("and nothing critical is raised", !r.findings.some((x) => x.severity === "critical"));
}
fires("an Accept naming only JSON",
  analyzeMcpTransport(STREAMABLE.replace("application/json, text/event-stream", "application/json")),
  "MCP-TRANSPORT-ACCEPT");
fires("a request with no protocol version",
  analyzeMcpTransport(STREAMABLE.replace("> MCP-Protocol-Version: 2025-06-18\n", "")),
  "MCP-TRANSPORT-NO-VERSION-HEADER");
fires("a 404 with a session id",
  analyzeMcpTransport(STREAMABLE.replace("< HTTP/1.1 200 OK", "< HTTP/1.1 404 Not Found")),
  "MCP-TRANSPORT-SESSION-EXPIRED");
{
  const sse = [
    "> GET /sse HTTP/1.1",
    "< HTTP/1.1 200 OK",
    "< Content-Type: text/event-stream",
    "",
    "event: endpoint",
    "data: /messages?sessionId=abc",
  ].join("\n");
  const r = analyzeMcpTransport(sse);
  fires("the old two-endpoint transport", r, "MCP-TRANSPORT-DEPRECATED");
  ok("and it is named as such", r.verdict.title.includes("deprecated"));
  silent("the old transport", r, "MCP-TRANSPORT-DEPRECATED-TWICE" as never);
}
fires("a stream with no data lines",
  analyzeMcpTransport("> POST /mcp HTTP/1.1\n> Accept: application/json, text/event-stream\n< HTTP/1.1 200 OK\n< Content-Type: text/event-stream"),
  "MCP-TRANSPORT-NO-DATA-LINES");

// --- chat templates -----------------------------------------------------------

const MSGS = [
  { role: "system", content: "Be terse." },
  { role: "user", content: "Hi" },
];

// Pinned to the exact strings each format defines, whitespace included.
ok("ChatML renders exactly",
  render(findTemplate("chatml"), MSGS, true)
  === "<|im_start|>system\nBe terse.<|im_end|>\n<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n");
ok("Llama 3 renders exactly",
  render(findTemplate("llama3"), MSGS, true)
  === "<|begin_of_text|><|start_header_id|>system<|end_header_id|>\n\nBe terse.<|eot_id|>"
  + "<|start_header_id|>user<|end_header_id|>\n\nHi<|eot_id|>"
  + "<|start_header_id|>assistant<|end_header_id|>\n\n");
ok("Llama 2 puts the system prompt inside the first INST block",
  render(findTemplate("llama2"), MSGS, true) === "<s>[INST] <<SYS>>\nBe terse.\n<</SYS>>\n\nHi [/INST]");
// Mistral has NO system role, so it folds into the first user turn.
ok("Mistral folds the system message into the first user turn",
  render(findTemplate("mistral"), MSGS, true) === "<s>[INST] Be terse.\n\nHi [/INST]");
// Gemma has no system role AND calls the model's turns "model".
ok("Gemma folds the system message and uses the model role",
  render(findTemplate("gemma"), MSGS, true)
  === "<bos><start_of_turn>user\nBe terse.\n\nHi<end_of_turn>\n<start_of_turn>model\n");
ok("without a generation prompt ChatML stops after the last turn",
  render(findTemplate("chatml"), MSGS, false) === "<|im_start|>system\nBe terse.<|im_end|>\n<|im_start|>user\nHi<|im_end|>\n");

// Parsing both input shapes.
{
  const json = parseMessages('[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}]');
  ok("a JSON array parses", json.from === "json" && json.messages.length === 2);
  const wrapped = parseMessages('{"messages":[{"role":"user","content":"hi"}]}');
  ok("a wrapped messages object parses", wrapped.messages.length === 1);
  const text = parseMessages("system: Be terse.\nuser: Hi\nthere");
  ok("a transcript parses", text.from === "text" && text.messages.length === 2);
  ok("and a continuation line joins the previous message", text.messages[1].content === "Hi\nthere");
  const parts = parseMessages('[{"role":"user","content":[{"type":"text","text":"a"},{"type":"image_url"}]}]');
  ok("a content-parts array keeps the text", parts.messages[0].content === "a");
}

// `messages` LAST, always. Everything after that marker is the conversation, so
// an option emitted after it is swallowed into the transcript rather than read.
// The SpecForm puts the textarea last for the same reason, and the first version
// of this helper used object insertion order and silently lost two options.
const chat = (o: Record<string, string | boolean>): AnalysisResult => {
  const { messages = "", ...options } = o;
  const lines = Object.entries(options).map(([k, v]) => `${k}: ${v}`);
  lines.push(`messages: ${messages}`);
  return renderChatTemplate(lines.join("\n"));
};

ok("empty input is not an error", renderChatTemplate("").findings.length === 0);
ok("no messages is reported", chat({ template: "chatml", messages: "" }).verdict.title === "No messages found");

fires("a template that emits BOS with add_special_tokens on",
  chat({ template: "llama3", messages: "user: hi", "tokenizer-adds-bos": true }), "CHAT-DOUBLE-BOS");
silent("the same template with add_special_tokens off",
  chat({ template: "llama3", messages: "user: hi", "tokenizer-adds-bos": false }), "CHAT-DOUBLE-BOS");
// ChatML emits no BOS of its own, so there is nothing to double.
silent("ChatML, which emits no BOS",
  chat({ template: "chatml", messages: "user: hi", "tokenizer-adds-bos": true }), "CHAT-DOUBLE-BOS");

fires("a system message on Mistral",
  chat({ template: "mistral", messages: "system: be terse\nuser: hi" }), "CHAT-NO-SYSTEM-ROLE");
silent("a system message on ChatML",
  chat({ template: "chatml", messages: "system: be terse\nuser: hi" }), "CHAT-NO-SYSTEM-ROLE");
silent("no system message on Mistral",
  chat({ template: "mistral", messages: "user: hi" }), "CHAT-NO-SYSTEM-ROLE");

fires("an assistant role on Gemma",
  chat({ template: "gemma", messages: "user: hi\nassistant: hello\nuser: again" }), "CHAT-ROLE-NAME");
silent("an assistant role on ChatML",
  chat({ template: "chatml", messages: "user: hi\nassistant: hello" }), "CHAT-ROLE-NAME");

fires("no generation prompt", chat({ template: "chatml", messages: "user: hi", "generation-prompt": false }), "CHAT-NO-GENERATION-PROMPT");
silent("a generation prompt", chat({ template: "chatml", messages: "user: hi", "generation-prompt": true }), "CHAT-NO-GENERATION-PROMPT");
fires("two user turns in a row", chat({ template: "chatml", messages: "user: a\nuser: b" }), "CHAT-CONSECUTIVE-ROLES");
silent("alternating turns", chat({ template: "chatml", messages: "user: a\nassistant: b\nuser: c" }), "CHAT-CONSECUTIVE-ROLES");
fires("starting with an assistant turn", chat({ template: "chatml", messages: "assistant: hello" }), "CHAT-STARTS-WITH-ASSISTANT");

ok("every template names its assistant role", TEMPLATES.every((t) => t.assistantRole.length > 0));
ok("exactly two templates have no system role", TEMPLATES.filter((t) => !t.systemRole).length === 2);

// --- rate limit headers -------------------------------------------------------

// The duration parser, which is the half a parseInt implementation gets wrong.
ok("6ms is 0.006 seconds", parseDuration("6ms") === 0.006);
ok("1s is 1 second", parseDuration("1s") === 1);
ok("1m30s is 90 seconds", parseDuration("1m30s") === 90);
ok("2h is 7200 seconds", parseDuration("2h") === 7200);
ok("a bare number is seconds", parseDuration("30") === 30);
ok("an unparseable value is undefined, not zero", parseDuration("soon") === undefined);
ok("and empty is undefined", parseDuration("") === undefined);
// The trap made concrete: parseInt would give 6 rather than 0.006.
ok("6ms is a thousand times smaller than parseInt would give", (parseDuration("6ms") ?? 0) * 1000 === 6);

const NOW = new Date("2026-08-17T15:00:00Z");
ok("a timestamp 60 seconds out is 60", secondsUntil("2026-08-17T15:01:00Z", NOW) === 60);
ok("a past timestamp is negative", (secondsUntil("2026-08-17T14:59:00Z", NOW) ?? 0) < 0);
ok("a duration string is not a timestamp", secondsUntil("6ms", NOW) === undefined);

const ANTHROPIC = [
  "HTTP/1.1 200 OK",
  "anthropic-ratelimit-requests-limit: 1000",
  "anthropic-ratelimit-requests-remaining: 950",
  "anthropic-ratelimit-requests-reset: 2026-08-17T15:01:00Z",
  "anthropic-ratelimit-input-tokens-limit: 200000",
  "anthropic-ratelimit-input-tokens-remaining: 1200",
  "anthropic-ratelimit-input-tokens-reset: 2026-08-17T15:00:30Z",
].join("\n");

const OPENAI = [
  "HTTP/1.1 200 OK",
  "x-ratelimit-limit-requests: 500",
  "x-ratelimit-remaining-requests: 499",
  "x-ratelimit-reset-requests: 6ms",
  "x-ratelimit-limit-tokens: 150000",
  "x-ratelimit-remaining-tokens: 149000",
  "x-ratelimit-reset-tokens: 1m30s",
].join("\n");

ok("empty input is not an error", decodeRateLimitHeaders("").findings.length === 0);
ok("headers with no rate limits are reported", decodeRateLimitHeaders("HTTP/1.1 200 OK\nContent-Type: application/json").verdict.title === "No rate limit headers found");

{
  const buckets = readBuckets(parseHeaderLines(ANTHROPIC), NOW);
  ok("both Anthropic buckets are read", buckets.length === 2);
  ok("the timestamp reset is converted to seconds", buckets.find((b) => b.name === "input tokens")?.resetSeconds === 30);
  const r = decodeRateLimitHeaders(ANTHROPIC, NOW);
  // The point of the tool: input tokens at 0.6% is the binding bucket, not
  // requests at 95%.
  fires("a nearly empty token bucket", r, "RL-BUCKET-NEARLY-EMPTY");
  ok("and it names input tokens rather than requests",
    (r.findings.find((x) => x.id === "RL-BUCKET-NEARLY-EMPTY")?.title ?? "").includes("input tokens"));
  fires("Anthropic headers", r, "RL-RESET-IS-TIMESTAMP");
  silent("Anthropic headers", r, "RL-RESET-IS-DURATION");
}
{
  const buckets = readBuckets(parseHeaderLines(OPENAI), NOW);
  ok("both OpenAI buckets are read", buckets.length === 2);
  ok("the duration reset is converted to seconds", buckets.find((b) => b.name === "tokens")?.resetSeconds === 90);
  const r = decodeRateLimitHeaders(OPENAI, NOW);
  fires("OpenAI headers", r, "RL-RESET-IS-DURATION");
  silent("OpenAI headers", r, "RL-RESET-IS-TIMESTAMP");
  silent("a comfortable workload", r, "RL-BUCKET-NEARLY-EMPTY");
}
fires("both families at once", decodeRateLimitHeaders(ANTHROPIC + "\n" + OPENAI, NOW), "RL-MIXED-FORMATS");
fires("every decode", decodeRateLimitHeaders(OPENAI, NOW), "RL-CONTINUOUS-REFILL");
{
  const r = decodeRateLimitHeaders("HTTP/1.1 429 Too Many Requests\nretry-after: 30\nx-ratelimit-limit-tokens: 100\nx-ratelimit-remaining-tokens: 0\nx-ratelimit-reset-tokens: 1s", NOW);
  fires("a 429", r, "RL-RETRY-AFTER");
  ok("and the wait is stated in seconds", (r.findings.find((x) => x.id === "RL-RETRY-AFTER")?.title ?? "").includes("30"));
}

// --- MCP scaffolding ----------------------------------------------------------

const scaffold = (o: Record<string, string | number | boolean>): AnalysisResult =>
  generateMcpServer(Object.entries(o).map(([k, v]) => `${k}: ${v}`).join("\n"));

ok("empty input is not an error", generateMcpServer("").findings.length === 0);
{
  const spec = readScaffoldSpec("name: Docs Search\nlanguage: python\ntransport: http\nport: 4000");
  ok("the spec reads the language", spec.language === "python");
  ok("the spec reads the transport", spec.transport === "http");
  ok("the spec reads the port", spec.port === 4000);
}
{
  const r = scaffold({ name: "docs-search", language: "typescript", transport: "stdio", "tool-name": "search_docs", "tool-when": "when the user asks about the internal documentation" });
  const code = r.formatted ?? "";
  // The stdout rule is the one that breaks a first server.
  ok("stdio code logs to stderr", code.includes("console.error"));
  ok("and never to stdout", !/console\.log\(/.test(code));
  ok("capabilities are declared", code.includes("tools: {}"));
  ok("the tool description says WHEN", code.includes("Use when the user asks"));
  ok("and includes a negative case", code.includes("Do not use"));
  ok("the client config is emitted", code.includes("mcpServers"));
  fires("a stdio server", r, "MCP-SCAFFOLD-STDOUT");
  fires("every scaffold", r, "MCP-SCAFFOLD-CAPABILITIES");
  silent("a stdio server", r, "MCP-SCAFFOLD-BIND-LOCAL");
}
{
  const r = scaffold({ name: "docs", language: "typescript", transport: "http", port: 3000, "tool-name": "search_docs", "tool-when": "when the user asks about internal documentation" });
  const code = r.formatted ?? "";
  ok("http code binds loopback", code.includes('"127.0.0.1"'));
  // Not a bare substring test: the code explains in a comment WHY it is not
  // 0.0.0.0, and that comment is the most useful line in the file.
  ok("and never listens on 0.0.0.0", !/listen\([^)]*0\.0\.0\.0/.test(code));
  ok("but does explain why not", code.includes("not 0.0.0.0"));
  ok("and validates Origin", code.includes("ALLOWED_ORIGINS"));
  fires("an http server", r, "MCP-SCAFFOLD-BIND-LOCAL");
  silent("an http server", r, "MCP-SCAFFOLD-STDOUT");
  ok("the config points at the http url", code.includes("http://127.0.0.1:3000/mcp"));
}
{
  const r = scaffold({ name: "docs", language: "python", transport: "stdio", "tool-name": "search_docs", "tool-when": "when the user asks about internal documentation" });
  const code = r.formatted ?? "";
  ok("python logs to stderr", code.includes("stream=sys.stderr"));
  ok("and has no bare print", !/^\s*print\(/m.test(code));
  ok("the docstring becomes the description", code.includes('"""Use when the user asks'));
}
fires("a tool name with a hyphen", scaffold({ "tool-name": "search-docs" }), "MCP-SCAFFOLD-TOOL-NAME");
silent("a snake_case tool name", scaffold({ "tool-name": "search_docs", "tool-when": "when the user asks about internal documentation" }), "MCP-SCAFFOLD-TOOL-NAME");
fires("a two word description", scaffold({ "tool-when": "for docs" }), "MCP-SCAFFOLD-THIN-DESCRIPTION");

// --- house style --------------------------------------------------------------
{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [
    analyzeMcpOAuth(AUTH_OK),
    analyzeMcpTransport(STREAMABLE),
    chat({ template: "llama3", messages: "user: hi" }),
    decodeRateLimitHeaders(ANTHROPIC, NOW),
    scaffold({ "tool-when": "when the user asks about internal documentation" }),
  ];
  ok("no em or en dashes anywhere in the output", !dashes.test(rs.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n")));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} mcp-http, chat-template, rate-limit and scaffold checks pass`);
