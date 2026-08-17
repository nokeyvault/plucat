// MCP over HTTP: the authorization handshake, and the transport.
//
// Two tools, one file, because both are about the layer underneath JSON-RPC and
// both fail with an error that names the wrong thing.
//
// **The authorization one has a single load-bearing parameter: `resource`.**
// MCP requires RFC 8707 Resource Indicators, so the client sends the MCP
// server's canonical URI on both the authorization request and the token
// request, and the authorization server binds the token's audience to it. Leave
// it out and you get a token that works, right up until somebody replays it
// against a different MCP server that also trusts that authorization server.
// The spec forbids a server accepting a token not issued for it, and the only
// way a server CAN check is if the audience is there to check.
//
// **The transport one is about two protocols with the same name.** HTTP+SSE
// from 2024-11-05 used two endpoints: a GET that streams and a separate POST
// URL delivered in an `endpoint` event. Streamable HTTP from 2025-03-26 uses
// ONE endpoint that takes POSTs and may answer with either JSON or an SSE
// stream. Clients and servers on different sides of that change fail with a 404
// or a hanging connection rather than with a version error.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// --- shared parsing -----------------------------------------------------------

/** Header lines from a pasted request or curl -v output, lowercased keys. */
export const parseHeaders = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    // curl -v prefixes with > or <, and some tools indent.
    const line = raw.replace(/^\s*[<>*]\s?/, "").trim();
    // A URL is not a header. "https://example.com" splits at the first colon
    // into a name of "https", which matches the name pattern perfectly and
    // produced a phantom header on every input that contained a link.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(name)) continue;
    out.set(name, line.slice(colon + 1).trim());
  }
  return out;
};

const firstUrl = (text: string): URL | null => {
  const m = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (m === null) return null;
  try { return new URL(m[0]); } catch { return null; }
};

/**
 * The request line's path plus the Host header, rebuilt into a URL.
 *
 * An authorization request is pasted two ways. Copied from the browser bar it is
 * an absolute URL, which `firstUrl` handles. Copied from `curl -v` or a proxy it
 * is a request line and a Host header, with the only absolute URL in the whole
 * paste being the percent-encoded `redirect_uri` inside the query string, which
 * is emphatically not the request. Reading that one would analyse the callback
 * instead of the authorization request and report nothing, which is exactly what
 * it did before this existed.
 */
const requestLineUrl = (text: string): URL | null => {
  const host = parseHeaders(text).get("host");
  if (host === undefined) return null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[<>*]\s?/, "").trim();
    const m = /^(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+(\/\S*)/.exec(line);
    if (m === null) continue;
    // Scheme is unknowable from a request line. https is the only one an
    // authorization server may use, and assuming it never turns a safe paste
    // into an unsafe finding: the http case is caught on the redirect_uri.
    try { return new URL(`https://${host}${m[1]}`); } catch { return null; }
  }
  return null;
};

/**
 * The canonical resource URI, per RFC 8707 as MCP applies it.
 *
 * Lowercase scheme and host, no fragment, and no trailing slash unless the
 * server's canonical URI genuinely has a path. A mismatch here is not cosmetic:
 * the authorization server binds the audience to this exact string, and the MCP
 * server compares it exactly.
 */
export const canonicalResource = (raw: string): string => {
  try {
    const u = new URL(raw);
    u.hash = "";
    u.search = "";
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${path}`;
  } catch {
    return raw;
  }
};

// --- 1. the authorization handshake -------------------------------------------

export function analyzeMcpOAuth(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste an authorization request URL, a WWW-Authenticate header, or a protected resource metadata document. Any of the three, or all of them." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const seen: string[] = [];

  // A protected resource metadata document, if one was pasted.
  let metadata: Record<string, unknown> | null = null;
  const jsonStart = input.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed: unknown = JSON.parse(input.slice(jsonStart, input.lastIndexOf("}") + 1));
      if (isRecord(parsed)) metadata = parsed;
    } catch { /* not JSON, which is fine */ }
  }

  const headers = parseHeaders(input);
  const wwwAuth = headers.get("www-authenticate");
  // The request-line form is tried FIRST. When both are present the absolute URL
  // in the paste is the redirect_uri, not the request.
  const authUrl = requestLineUrl(input) ?? firstUrl(input);
  const isAuthorizeRequest = authUrl !== null
    && (authUrl.searchParams.has("response_type") || authUrl.searchParams.has("client_id"));

  // --- the authorization request ---------------------------------------------
  if (isAuthorizeRequest && authUrl !== null) {
    seen.push("authorization request");
    const q = authUrl.searchParams;

    // THE finding.
    const resource = q.get("resource");
    if (resource === null) {
      findings.push(f(
        "MCP-OAUTH-NO-RESOURCE", "critical", "security",
        "No resource parameter, so the token will not be bound to this MCP server",
        "resource",
        "MCP requires RFC 8707 Resource Indicators on both the authorization request and the token request. Without one the authorization server has nothing to put in the audience, so the token it issues is valid at every MCP server that trusts that authorization server. That is the confused deputy the requirement exists to prevent, and it fails open: everything works until somebody replays the token elsewhere.",
        `Add resource=${canonicalResource(authUrl.origin)} to this request and to the token request. It has to be on BOTH: the authorization server binds the audience from the token request.`,
      ));
    } else {
      const canon = canonicalResource(resource);
      if (canon !== resource) {
        findings.push(f(
          "MCP-OAUTH-RESOURCE-NOT-CANONICAL", "high", "validity",
          "The resource value is not in canonical form",
          "resource",
          "The authorization server binds the audience to this exact string and the MCP server compares it exactly. A trailing slash, an uppercase host or a fragment makes the two differ, and the failure is a 401 from a server that issued the token itself.",
          `Use ${canon}: lowercase scheme and host, no fragment, no query, and no trailing slash unless the canonical URI has a path.`,
          `sent "${resource}", canonical is "${canon}"`,
        ));
      }
    }

    // PKCE.
    const challenge = q.get("code_challenge");
    const method = (q.get("code_challenge_method") ?? "").toLowerCase();
    if (challenge === null) {
      findings.push(f(
        "MCP-OAUTH-NO-PKCE", "critical", "security",
        "No code_challenge, so this is an authorization code flow with no PKCE",
        "code_challenge",
        "MCP clients are OAuth 2.1 public clients, and OAuth 2.1 makes PKCE mandatory for every authorization code request. Without it an intercepted authorization code can be redeemed by anyone who catches the redirect, which on a native or CLI client is a real interception path.",
        "Generate a verifier, send code_challenge with code_challenge_method=S256, and send code_verifier on the token request.",
      ));
    } else if (method !== "s256") {
      findings.push(f(
        "MCP-OAUTH-PKCE-PLAIN", "critical", "security",
        method === "" ? "code_challenge_method is missing, which defaults to plain" : `code_challenge_method=${method} is not S256`,
        "code_challenge_method",
        "The plain method sends the verifier as the challenge, so anyone who sees the authorization request also has the verifier and PKCE protects nothing. OAuth 2.1 requires S256.",
        "Set code_challenge_method=S256 and make the challenge the base64url of the SHA-256 of the verifier.",
      ));
    }

    if (q.get("response_type") !== "code") {
      findings.push(f(
        "MCP-OAUTH-RESPONSE-TYPE", "critical", "security",
        `response_type=${q.get("response_type") ?? "(missing)"} rather than code`,
        "response_type",
        "OAuth 2.1 removed the implicit flow. A response type of token returns an access token in the URL fragment, where it lands in browser history and in any referrer.",
        "Use response_type=code with PKCE.",
      ));
    }

    if (q.get("state") === null) {
      findings.push(f(
        "MCP-OAUTH-NO-STATE", "high", "security",
        "No state parameter",
        "state",
        "PKCE protects the code and state protects the session: without it the client cannot tell its own callback from one an attacker triggered, which is CSRF on the authorization endpoint.",
        "Send an unguessable state and check it on the callback.",
      ));
    }

    const redirect = q.get("redirect_uri");
    if (redirect !== null && /^http:\/\/(?!localhost|127\.0\.0\.1)/i.test(redirect)) {
      findings.push(f(
        "MCP-OAUTH-INSECURE-REDIRECT", "critical", "security",
        "The redirect URI is plain HTTP to a non-loopback host",
        "redirect_uri",
        "The authorization code arrives on that URL. Over HTTP it is readable by anything on the path, and PKCE does not help because the verifier is sent by the client on a different connection.",
        "Use https, or a loopback address for a native client, which OAuth 2.1 permits on http.",
      ));
    }
  }

  // --- the WWW-Authenticate challenge ----------------------------------------
  if (wwwAuth !== undefined) {
    seen.push("WWW-Authenticate header");
    if (!/resource_metadata\s*=/.test(wwwAuth)) {
      findings.push(f(
        "MCP-OAUTH-NO-RESOURCE-METADATA", "high", "validity",
        "The 401 challenge carries no resource_metadata",
        "WWW-Authenticate",
        "MCP servers signal where their protected resource metadata lives by putting resource_metadata in the challenge, per RFC 9728. Without it the client has nothing to discover from and cannot find the authorization server, so the flow stops at the first 401 with no useful error.",
        'Return WWW-Authenticate: Bearer resource_metadata="https://your-server/.well-known/oauth-protected-resource".',
        wwwAuth.slice(0, 120),
      ));
    }
    if (!/^bearer/i.test(wwwAuth.trim())) {
      findings.push(f(
        "MCP-OAUTH-SCHEME", "high", "validity",
        "The challenge does not name the Bearer scheme",
        "WWW-Authenticate",
        "MCP uses bearer tokens in the Authorization header. A challenge naming another scheme leaves the client with nothing it can satisfy.",
        "Start the header value with Bearer.",
      ));
    }
  }

  // --- protected resource metadata -------------------------------------------
  if (metadata !== null) {
    seen.push("metadata document");
    const isPrm = "authorization_servers" in metadata || "resource" in metadata;
    if (isPrm) {
      if (!Array.isArray(metadata.authorization_servers) || metadata.authorization_servers.length === 0) {
        findings.push(f(
          "MCP-PRM-NO-AUTH-SERVERS", "critical", "validity",
          "Protected resource metadata with no authorization_servers",
          "authorization_servers",
          "That array is the entire point of the document: it tells the client which authorization server to go to. Without it discovery dead-ends.",
          "Add authorization_servers with the issuer URL of your authorization server.",
        ));
      }
      const res = typeof metadata.resource === "string" ? metadata.resource : "";
      if (res === "") {
        findings.push(f(
          "MCP-PRM-NO-RESOURCE", "high", "validity",
          "No resource field, so clients cannot learn the canonical URI to request",
          "resource",
          "The client sends this value as the resource parameter, and the server compares the token's audience against it. If the document does not state it, every client guesses, and a guess that differs by a trailing slash produces a token the server rejects.",
          "Add resource with the server's canonical URI.",
        ));
      } else if (canonicalResource(res) !== res) {
        findings.push(f(
          "MCP-PRM-RESOURCE-NOT-CANONICAL", "high", "validity",
          "The resource field is not in canonical form",
          "resource",
          "Clients copy this value verbatim into the authorization and token requests, so a non-canonical value here becomes a non-canonical audience everywhere.",
          `Use ${canonicalResource(res)}.`,
          `document says "${res}"`,
        ));
      }
    }
  }

  if (seen.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing recognisable found",
        detail: "Paste an authorization request URL with its query string, a WWW-Authenticate header line, or a protected resource metadata JSON document.",
      },
      findings: [],
    };
  }

  // Always stated, because it is the rule the server side gets wrong and it is
  // invisible in anything the client pastes.
  findings.push(f(
    "MCP-OAUTH-NO-PASSTHROUGH", "info", "security",
    "An MCP server must reject a token that was not issued for it",
    "audience",
    "The specification forbids token passthrough: accepting a token whose audience names a different resource turns your server into a way to use somebody else's credential, and accepting one your own upstream issued turns it into a confused deputy for that upstream. Validating the audience is the server's half of the resource parameter.",
    "On every request, check that the token's aud matches your canonical resource URI, and reject it otherwise. Never forward a client's token to an upstream API.",
  ));

  const panel: string[] = [];
  panel.push(`Recognised: ${seen.join(", ")}`);
  if (isAuthorizeRequest && authUrl !== null) {
    panel.push("", "Authorization request");
    for (const key of ["response_type", "client_id", "redirect_uri", "scope", "state", "resource", "code_challenge_method"]) {
      const v = authUrl.searchParams.get(key);
      panel.push(`  ${key.padEnd(22)} ${v ?? "(absent)"}`);
    }
    const challenge = authUrl.searchParams.get("code_challenge");
    panel.push(`  ${"code_challenge".padEnd(22)} ${challenge === null ? "(absent)" : `present, ${challenge.length} characters`}`);
  }
  if (wwwAuth !== undefined) panel.push("", `WWW-Authenticate  ${wwwAuth.slice(0, 100)}`);
  if (metadata !== null) {
    panel.push("", "Metadata document");
    for (const [k, v] of Object.entries(metadata).slice(0, 8)) {
      panel.push(`  ${k.padEnd(28)} ${JSON.stringify(v).slice(0, 60)}`);
    }
  }

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that make this flow unsafe`
        : `${seen.length} part${seen.length === 1 ? "" : "s"} checked, nothing critical`,
      detail: "The resource parameter is what binds the token to one MCP server. Without it a token issued for any server works at all of them.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Flow",
  };
}

// --- 2. the transport ---------------------------------------------------------

export type McpTransport = "streamable-http" | "http-sse" | "unknown";

export function analyzeMcpTransport(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste the request and response headers, for example from curl -v against your MCP endpoint." },
      findings: [],
    };
  }

  const headers = parseHeaders(input);
  const findings: Finding[] = [];

  const method = (/^\s*[>*]?\s*(GET|POST|DELETE|OPTIONS)\s+\S+/im.exec(input)?.[1] ?? "").toUpperCase();
  const status = /HTTP\/[\d.]+\s+(\d{3})/i.exec(input)?.[1] ?? "";
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  const accept = (headers.get("accept") ?? "").toLowerCase();
  const sessionId = headers.get("mcp-session-id");
  const protocolVersion = headers.get("mcp-protocol-version");
  const origin = headers.get("origin");

  // Which transport is this?
  let transport: McpTransport = "unknown";
  if (method === "POST" && (accept.includes("text/event-stream") || contentType.includes("application/json"))) {
    transport = "streamable-http";
  }
  if (/event:\s*endpoint/i.test(input) || (method === "GET" && contentType.includes("text/event-stream") && sessionId === undefined)) {
    transport = "http-sse";
  }
  if (sessionId !== undefined || protocolVersion !== undefined) transport = "streamable-http";

  if (transport === "http-sse") {
    findings.push(f(
      "MCP-TRANSPORT-DEPRECATED", "high", "validity",
      "This is the 2024-11-05 HTTP+SSE transport, which Streamable HTTP replaced",
      "transport",
      "The old transport uses two endpoints: a GET that streams, and a separate POST URL delivered to the client in an endpoint event. Streamable HTTP uses one endpoint that accepts POSTs and answers with either JSON or a stream. A client expecting one against a server speaking the other gets a 404 or a connection that hangs, never a version error.",
      "Move to Streamable HTTP, introduced in protocol version 2025-03-26. For a transition, a client can POST first and fall back to opening the SSE stream on a 4xx.",
    ));
  }

  if (transport === "streamable-http" || transport === "unknown") {
    if (method === "POST" && accept !== "" && !(accept.includes("application/json") && accept.includes("text/event-stream"))) {
      findings.push(f(
        "MCP-TRANSPORT-ACCEPT", "critical", "validity",
        "A Streamable HTTP POST must accept BOTH application/json and text/event-stream",
        "Accept",
        "The server chooses which to send: a single response comes back as JSON, and a response that needs to stream progress or server-initiated messages comes back as an SSE body. A client that accepts only one of them gets a 406, or worse, works until the first request the server decides to stream.",
        "Send Accept: application/json, text/event-stream on every POST.",
        `sent "${accept}"`,
      ));
    }

    if (protocolVersion === undefined && status !== "" && sessionId !== undefined) {
      findings.push(f(
        "MCP-TRANSPORT-NO-VERSION-HEADER", "high", "validity",
        "No MCP-Protocol-Version header on a request after initialization",
        "MCP-Protocol-Version",
        "Since 2025-06-18 the client sends the negotiated version on every subsequent HTTP request. A server that does not see it is told to assume 2025-03-26, so a client on a newer version silently gets older behaviour rather than an error.",
        "Send MCP-Protocol-Version with the version returned by initialize.",
      ));
    }

    if (status === "404" && sessionId !== undefined) {
      findings.push(f(
        "MCP-TRANSPORT-SESSION-EXPIRED", "info", "reliability",
        "A 404 on a request carrying Mcp-Session-Id means the session is gone",
        "Mcp-Session-Id",
        "That is the documented signal for an expired or terminated session rather than a missing endpoint, which is why it is so often read as a routing problem. The server has forgotten the session and the client has to start again.",
        "On a 404 with a session id, discard it and send a fresh initialize request rather than retrying.",
      ));
    }

    if (origin === undefined && method !== "") {
      findings.push(f(
        "MCP-TRANSPORT-NO-ORIGIN-CHECK", "medium", "security",
        "No Origin header in this exchange, and the server must validate one when it is present",
        "Origin",
        "A local MCP server listening on HTTP is reachable from any web page the user visits unless it checks Origin, which is DNS rebinding. The specification requires servers to validate it.",
        "Validate Origin against an allowlist, and bind local servers to 127.0.0.1 rather than 0.0.0.0.",
      ));
    }
  }

  if (contentType.includes("text/event-stream") && !/^\s*[<>*]?\s*data:/im.test(input)) {
    findings.push(f(
      "MCP-TRANSPORT-NO-DATA-LINES", "medium", "validity",
      "The response is text/event-stream and no data: lines were pasted",
      "content-type",
      "An SSE body is made of data: lines separated by blank lines. A stream that opens and sends nothing usually means the server is buffering: a proxy, a compression filter or a framework that waits for the response to complete will hold the whole stream until it ends.",
      "Check for a proxy buffering the response, and make sure the server flushes after each event.",
    ));
  }

  if (transport === "unknown") {
    findings.push(f(
      "MCP-TRANSPORT-UNRECOGNISED", "info", "validity",
      "Could not tell which transport this is",
      "transport",
      "Streamable HTTP shows a POST with an Accept naming both types, or an Mcp-Session-Id. The older HTTP+SSE shows a GET returning text/event-stream and an endpoint event carrying the POST URL.",
      "Paste both the request and the response headers, for example the output of curl -v.",
    ));
  }

  const panel = [
    `Transport         ${transport === "streamable-http" ? "Streamable HTTP (2025-03-26 onwards)" : transport === "http-sse" ? "HTTP+SSE (2024-11-05, deprecated)" : "unrecognised"}`,
    `Method            ${method || "(not seen)"}`,
    `Status            ${status || "(not seen)"}`,
    `Accept            ${accept || "(absent)"}`,
    `Content-Type      ${contentType || "(absent)"}`,
    `Mcp-Session-Id    ${sessionId ?? "(absent)"}`,
    `MCP-Protocol-Version ${protocolVersion ?? "(absent)"}`,
    `Origin            ${origin ?? "(absent)"}`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that will break this connection`
        : transport === "http-sse"
          ? "The deprecated HTTP+SSE transport"
          : transport === "streamable-http"
            ? "Streamable HTTP"
            : "Transport not recognised",
      detail: "Streamable HTTP and HTTP+SSE are different protocols with similar names, and a mismatch shows up as a 404 or a hang rather than a version error.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Exchange",
  };
}
