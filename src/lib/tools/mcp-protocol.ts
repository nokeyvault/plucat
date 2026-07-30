// The MCP wire protocol: one message, a whole stdio session, and the handshake.
//
// MCP is JSON-RPC 2.0 with a fixed method set and a few rules of its own that
// are stricter than base JSON-RPC. Those extra rules are where most of the
// confusion lives, because a message can be perfectly valid JSON-RPC and still
// be rejected by an MCP peer.
//
// Everything below is derived from the message text. Nothing connects to a
// server, so nothing here can tell you whether the server would have answered.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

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

/**
 * Protocol revisions, newest first. MCP versions are dates, not semver, and
 * the string is compared exactly: there is no "compatible with" range.
 */
export const PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];

/**
 * Every method the protocol defines, and which side is allowed to send it.
 *
 * The direction matters and is routinely got wrong: `sampling/createMessage`
 * and `roots/list` travel server-to-client, which surprises people who assume
 * the server only ever answers.
 */
export const METHODS: Record<string, { from: "client" | "server"; kind: "request" | "notification"; capability?: string }> = {
  "initialize": { from: "client", kind: "request" },
  "ping": { from: "client", kind: "request" },
  "notifications/initialized": { from: "client", kind: "notification" },
  "notifications/cancelled": { from: "client", kind: "notification" },
  "notifications/progress": { from: "client", kind: "notification" },

  "tools/list": { from: "client", kind: "request", capability: "tools" },
  "tools/call": { from: "client", kind: "request", capability: "tools" },
  "notifications/tools/list_changed": { from: "server", kind: "notification", capability: "tools.listChanged" },

  "resources/list": { from: "client", kind: "request", capability: "resources" },
  "resources/read": { from: "client", kind: "request", capability: "resources" },
  "resources/templates/list": { from: "client", kind: "request", capability: "resources" },
  "resources/subscribe": { from: "client", kind: "request", capability: "resources.subscribe" },
  "resources/unsubscribe": { from: "client", kind: "request", capability: "resources.subscribe" },
  "notifications/resources/updated": { from: "server", kind: "notification", capability: "resources.subscribe" },
  "notifications/resources/list_changed": { from: "server", kind: "notification", capability: "resources.listChanged" },

  "prompts/list": { from: "client", kind: "request", capability: "prompts" },
  "prompts/get": { from: "client", kind: "request", capability: "prompts" },
  "notifications/prompts/list_changed": { from: "server", kind: "notification", capability: "prompts.listChanged" },

  "completion/complete": { from: "client", kind: "request", capability: "completions" },
  "logging/setLevel": { from: "client", kind: "request", capability: "logging" },
  "notifications/message": { from: "server", kind: "notification", capability: "logging" },

  "sampling/createMessage": { from: "server", kind: "request", capability: "sampling" },
  "roots/list": { from: "server", kind: "request", capability: "roots" },
  "notifications/roots/list_changed": { from: "client", kind: "notification", capability: "roots.listChanged" },
  "elicitation/create": { from: "server", kind: "request", capability: "elicitation" },
};

/** The reserved JSON-RPC error codes, plus what each actually means in MCP. */
export const ERROR_CODES: Record<number, string> = {
  [-32700]: "Parse error: the peer could not parse the bytes as JSON at all",
  [-32600]: "Invalid Request: parsed as JSON, but is not a well-formed JSON-RPC object",
  [-32601]: "Method not found: the method name is not one this peer implements",
  [-32602]: "Invalid params: the method exists, the arguments do not match its schema",
  [-32603]: "Internal error: the handler threw",
};

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Classify one parsed JSON-RPC object. */
type Shape = "request" | "notification" | "response-result" | "response-error" | "unknown";

const classify = (m: Json): Shape => {
  const hasMethod = typeof m.method === "string";
  const hasId = "id" in m;
  const hasResult = "result" in m;
  const hasError = "error" in m;
  if (hasMethod && hasId) return "request";
  if (hasMethod && !hasId) return "notification";
  if (hasResult && !hasError) return "response-result";
  if (hasError && !hasResult) return "response-error";
  return "unknown";
};

/**
 * Checks that apply to any single JSON-RPC object, appended to `out`.
 * `where` labels the message so a session log can point at a specific line.
 */
function checkMessage(m: Json, where: string, out: Finding[]): Shape {
  const shape = classify(m);

  if (m.jsonrpc !== "2.0") {
    out.push(f(
      "MCP-RPC-VERSION", "high", "validity",
      m.jsonrpc === undefined
        ? "Missing the jsonrpc field"
        : "jsonrpc must be the string \"2.0\"",
      where,
      "Every MCP message carries jsonrpc: \"2.0\" verbatim. It is a string, not the number 2.0, and a peer that checks it rejects the message before looking at anything else.",
      "Add \"jsonrpc\": \"2.0\" as a field on the message object.",
      m.jsonrpc === undefined ? undefined : JSON.stringify(m.jsonrpc),
    ));
  }

  // Checked before the unknown-shape bail-out below, because a response that
  // carries both members classifies as unknown and this is the actual reason.
  if ("result" in m && "error" in m) {
    out.push(f(
      "MCP-RPC-BOTH-RESULT-ERROR", "critical", "validity",
      "A response carries both result and error",
      where,
      "The two are mutually exclusive. A peer reading result-first treats this as a success and a peer reading error-first treats it as a failure, so the two ends of the connection disagree about what happened.",
      "Send exactly one. An error response has no result field at all, not a null one.",
    ));
    return shape;
  }

  if (shape === "unknown") {
    out.push(f(
      "MCP-RPC-SHAPE", "critical", "validity",
      "This is not a request, a notification or a response",
      where,
      "A JSON-RPC object is one of four things: a request (method and id), a notification (method, no id), a success response (id and result) or an error response (id and error). This has neither a method nor exactly one of result and error.",
      "Add a method to make it a request or notification, or exactly one of result and error to make it a response.",
    ));
    return shape;
  }

  // The MCP-specific id rules, which are stricter than base JSON-RPC.
  if (shape === "request" || shape === "response-result" || shape === "response-error") {
    const id = m.id;
    if (id === null) {
      out.push(f(
        "MCP-RPC-ID-NULL", "high", "validity",
        "id is null, which MCP forbids",
        where,
        "Base JSON-RPC 2.0 allows a null id on an error response when the request could not be parsed. MCP removes that allowance: the id on a request or a response must not be null.",
        "Use a string or an integer. If you are reporting a parse failure and genuinely have no id to echo, that is a transport-level problem rather than a message to send.",
      ));
    } else if (typeof id !== "string" && typeof id !== "number") {
      out.push(f(
        "MCP-RPC-ID-TYPE", "high", "validity",
        "id must be a string or a number",
        where,
        "An object or an array as an id is not something the peer can match a response against.",
        "Use a string or an integer.",
        JSON.stringify(id),
      ));
    } else if (typeof id === "number" && !Number.isInteger(id)) {
      out.push(f(
        "MCP-RPC-ID-FRACTIONAL", "medium", "validity",
        "A fractional id invites a rounding mismatch",
        where,
        "JSON-RPC permits a number, but implementations differ on how a non-integer is parsed and re-serialised, and a response whose id does not compare equal is an unmatched response.",
        "Use an integer or a string.",
        String(id),
      ));
    }
  }

  if (shape === "notification" && "id" in m) {
    out.push(f(
      "MCP-RPC-NOTIF-HAS-ID", "high", "validity",
      "A notification must not carry an id",
      where,
      "The id is what makes a message a request. Including one turns this into a request, and the peer will then wait for a response to a method that is defined never to answer.",
      "Remove the id field entirely. Setting it to null does not make it a notification either, because null is separately forbidden.",
    ));
  }

  if (typeof m.method === "string") {
    const name = m.method;
    const def = METHODS[name];

    if (def === undefined) {
      const known = Object.keys(METHODS);
      const near = known.find((k) => k.toLowerCase() === name.toLowerCase())
        ?? known.find((k) => k.replace(/[^a-z]/gi, "") === name.replace(/[^a-z]/gi, ""));
      out.push(f(
        "MCP-RPC-METHOD-UNKNOWN",
        name.startsWith("notifications/") || near !== undefined ? "high" : "medium",
        "validity",
        near !== undefined
          ? `Unknown method, but ${near} differs only in case or punctuation`
          : "Not a method the protocol defines",
        where,
        near !== undefined
          ? "Method names are matched exactly and are case-sensitive. A peer answers -32601 Method not found, which reads like a missing feature rather than a typo."
          : "The peer will answer -32601 Method not found. This is legitimate for an experimental method, and a mistake otherwise.",
        near !== undefined ? `Use ${near}.` : "Check the method against the protocol's method list, or treat this as an intentional extension.",
        name,
      ));
    } else {
      if (def.kind === "request" && shape === "notification") {
        out.push(f(
          "MCP-RPC-REQUEST-AS-NOTIF", "high", "validity",
          `${name} is a request, but this has no id`,
          where,
          "Sent without an id this is a notification, so the peer may act on it and will certainly not answer. The sender then waits for a result that the protocol says will never come.",
          "Add an id.",
        ));
      }
      if (def.kind === "notification" && shape === "request") {
        out.push(f(
          "MCP-RPC-NOTIF-AS-REQUEST", "high", "validity",
          `${name} is a notification, but this has an id`,
          where,
          "Notifications are defined to produce no response. With an id present the sender is waiting for one, which is a hang rather than an error.",
          "Remove the id.",
        ));
      }
    }

    if (name === "initialize" && isObject(m.params)) {
      checkInitializeParams(m.params, where, out);
    }

    if (name === "tools/call" && isObject(m.params)) {
      if (typeof m.params.name !== "string") {
        out.push(f(
          "MCP-RPC-CALL-NO-NAME", "high", "validity",
          "tools/call has no name",
          where,
          "The params are { name, arguments }. Without name there is no tool to invoke.",
          "Add \"name\": \"<the tool name from tools/list>\".",
        ));
      }
      if ("args" in m.params && !("arguments" in m.params)) {
        out.push(f(
          "MCP-RPC-CALL-ARGS-KEY", "high", "validity",
          "The argument object is called arguments, not args",
          where,
          "This one is quiet: the call reaches the tool with no arguments at all, so the tool reports a missing required field and the mistake looks like a schema problem.",
          "Rename args to arguments.",
        ));
      }
    }
  }

  if (shape === "response-error") {
    const err = m.error;
    if (!isObject(err)) {
      out.push(f(
        "MCP-RPC-ERROR-SHAPE", "high", "validity",
        "error is not an object",
        where,
        "The error member is an object with a numeric code and a string message. A bare string here is not something a client can branch on.",
        "Use { \"code\": -32603, \"message\": \"…\" }.",
      ));
    } else {
      if (typeof err.code !== "number" || !Number.isInteger(err.code)) {
        out.push(f(
          "MCP-RPC-ERROR-CODE", "high", "validity",
          "error.code must be an integer",
          where,
          "Clients branch on the numeric code. A string code, or a missing one, leaves them with only the human-readable message to match on.",
          "Use an integer. -32602 for bad arguments, -32601 for an unknown method, -32603 for a handler that threw, or your own code in the -32000 to -32099 range.",
          JSON.stringify(err.code),
        ));
      } else if (err.code >= -32768 && err.code <= -32000 && !(err.code in ERROR_CODES) && !(err.code >= -32099 && err.code <= -32000)) {
        out.push(f(
          "MCP-RPC-ERROR-RESERVED", "medium", "validity",
          "This code is in the reserved range but is not one of the defined codes",
          where,
          "-32768 to -32000 is reserved by JSON-RPC. The implementation-defined server range is only -32099 to -32000; the rest is spoken for even where no code is currently assigned.",
          "Use -32099 to -32000 for your own errors, or one of the defined codes.",
          String(err.code),
        ));
      }
      if (typeof err.message !== "string" || err.message === "") {
        out.push(f(
          "MCP-RPC-ERROR-MESSAGE", "medium", "validity",
          "error.message is missing or empty",
          where,
          "The message is the only part a human reads when a tool call fails. An empty one produces a client that reports a numeric code and nothing else.",
          "Give it a single sentence saying what was wrong.",
        ));
      }
    }
  }

  // A protocol error and a tool failure are different things, and conflating
  // them is the most common design mistake in a server.
  if (shape === "response-result" && isObject(m.result) && m.result.isError === true) {
    out.push(f(
      "MCP-RPC-TOOL-ERROR-OK", "info", "reliability",
      "This is a tool that failed, reported correctly",
      where,
      "A tool whose work failed returns a normal result with isError true and the failure described in content. That reaches the model, which can then react to it. A JSON-RPC error would not: it is a protocol-level failure and is handled by the client, not shown to the model.",
      "Nothing to change. Reserve JSON-RPC errors for protocol problems, and isError for the tool's own failures.",
    ));
  }

  return shape;
}

/** initialize params, shared by the message validator and the handshake checker. */
function checkInitializeParams(params: Json, where: string, out: Finding[]): void {
  const version = params.protocolVersion;

  if (typeof version !== "string") {
    out.push(f(
      "MCP-INIT-NO-VERSION", "critical", "validity",
      "initialize has no protocolVersion",
      where,
      "Version negotiation is the first thing the handshake does. Without it the peer has nothing to agree to and will reject the connection.",
      `Send the version your implementation targets, for example "${LATEST_PROTOCOL}".`,
    ));
  } else if (!(PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(version);
    out.push(f(
      "MCP-INIT-VERSION-UNKNOWN", isDate ? "medium" : "high", "validity",
      isDate
        ? "Not a protocol revision this tool knows about"
        : "protocolVersion is not a date string",
      where,
      isDate
        ? `Revisions are dated strings and are compared exactly. The ones this tool knows are ${PROTOCOL_VERSIONS.join(", ")}. A newer one may simply postdate this page.`
        : "MCP revisions are dates such as 2025-06-18, not semantic versions. A value like 1.0 or 0.1.0 matches no revision and the peer has nothing to negotiate against.",
      isDate
        ? "Check it against the revision your peer supports. A server that does not recognise the version answers with one it does, and the client then decides whether it can speak that."
        : `Use a dated revision, for example "${LATEST_PROTOCOL}".`,
      version,
    ));
  }

  if (!isObject(params.capabilities)) {
    out.push(f(
      "MCP-INIT-NO-CAPS", "high", "validity",
      "initialize has no capabilities object",
      where,
      "capabilities is how each side says what it supports. It is required even when empty, and an absent one is a malformed initialize rather than a minimal client.",
      "Send \"capabilities\": {} if the client supports none of the optional features.",
    ));
  }

  const info = params.clientInfo;
  if (!isObject(info)) {
    out.push(f(
      "MCP-INIT-NO-CLIENTINFO", "medium", "validity",
      "initialize has no clientInfo",
      where,
      "clientInfo carries the name and version of the implementation. Servers use it for compatibility shims and for logging, and its absence is what turns a bug report into a guess about which client you were using.",
      "Send \"clientInfo\": { \"name\": \"…\", \"version\": \"…\" }.",
    ));
  } else if (typeof info.name !== "string" || typeof info.version !== "string") {
    out.push(f(
      "MCP-INIT-CLIENTINFO-FIELDS", "low", "validity",
      "clientInfo is missing name or version",
      where,
      "Both are strings and both are expected.",
      "Fill in whichever is missing.",
    ));
  }
}

// --- 1. Single message validator --------------------------------------------

export function validateJsonRpcMessage(input: string): AnalysisResult {
  const text = input.trim();
  if (text === "") return empty("Paste one JSON-RPC message, or a JSON array of them.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      verdict: bad(
        "Not valid JSON",
        `${message}. A peer answers this with -32700 Parse error and, because it has no id to echo, cannot tell you which request failed.`,
      ),
      findings: text.includes("\n") && text.split("\n").filter((l) => l.trim() !== "").length > 1
        ? [f(
          "MCP-RPC-MULTIPLE-LINES", "info", "validity",
          "This looks like several messages rather than one",
          "input",
          "Over stdio each message is its own line, so a log holds many JSON documents separated by newlines. JSON.parse reads exactly one.",
          "Validate a single line here, or use the stdio session debugger for a whole log.",
        )]
        : [],
    };
  }

  const findings: Finding[] = [];

  if (Array.isArray(parsed)) {
    findings.push(f(
      "MCP-RPC-BATCH", "high", "validity",
      "JSON-RPC batching was removed from MCP in revision 2025-06-18",
      "batch",
      "An array of messages was valid under 2025-03-26 and is not under 2025-06-18 or later. A current peer rejects the array outright, which reads as a parse failure rather than a version problem.",
      "Send each message on its own, one line at a time on stdio. If you must batch, both peers have to have negotiated 2025-03-26 or earlier.",
      `array of ${parsed.length}`,
    ));
    parsed.forEach((m, i) => {
      if (isObject(m)) checkMessage(m, `[${i}]`, findings);
    });
    return {
      verdict: bad("A batch, which current MCP does not accept", `${parsed.length} messages in one array.`),
      findings,
    };
  }

  if (!isObject(parsed)) {
    return {
      verdict: bad("Not a JSON object", "A JSON-RPC message is an object. A bare string, number or boolean is not one."),
      findings: [],
    };
  }

  const shape = checkMessage(parsed, "message", findings);

  const label: Record<Shape, string> = {
    "request": `Request: ${String(parsed.method)}`,
    "notification": `Notification: ${String(parsed.method)}`,
    "response-result": "Success response",
    "response-error": "Error response",
    "unknown": "Unrecognised shape",
  };

  const def = typeof parsed.method === "string" ? METHODS[parsed.method] : undefined;
  const direction = def === undefined
    ? ""
    : ` Sent by the ${def.from}.`;

  const codeNote = shape === "response-error" && isObject(parsed.error) && typeof parsed.error.code === "number"
    ? ` ${ERROR_CODES[parsed.error.code] ?? "Implementation-defined error code."}`
    : "";

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(label[shape], `Well-formed.${direction}${codeNote}`)
      : bad(label[shape], `${blocking} problem${blocking === 1 ? "" : "s"} a peer would reject or mishandle.${direction}${codeNote}`),
    findings,
  };
}

// --- 2. stdio session debugger ----------------------------------------------

/**
 * The stdio transport is newline-delimited JSON on stdout, and the framing is
 * unforgiving in a way that produces baffling symptoms: one stray write and
 * every subsequent message is misread, not just the corrupted one.
 */
export function debugStdioSession(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste the server's stdout, one message per line. Interleaved stderr is fine; it is identified separately.");

  const lines = input.split("\n");
  const findings: Finding[] = [];

  let messages = 0;
  let pollution = 0;
  let firstMethod: string | null = null;
  let sawInitializeRequest = false;
  let sawInitializeResult = false;
  let sawInitializedNotification = false;
  let initializeId: unknown;
  const openRequests = new Map<string, { method: string; line: number }>();
  const seenIds = new Set<string>();
  const answered = new Set<string>();

  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      pollution++;
      if (pollution <= 3) {
        // The single most common reason a server "does not work in the client
        // but works in the inspector": something wrote a human-readable line.
        const looksLikeLog = /^\s*(\[|\d{4}-\d{2}-\d{2}|DEBUG|INFO|WARN|WARNING|ERROR|TRACE|npm |yarn |>|\()/i.test(line)
          || /Server (running|started|listening)/i.test(line);
        findings.push(f(
          "MCP-STDIO-POLLUTION", "critical", "reliability",
          looksLikeLog
            ? "A log line on stdout, which corrupts the message stream"
            : "A line on stdout that is not JSON",
          `line ${lineNo}`,
          "stdout IS the transport. Anything written there that is not a complete JSON-RPC message is read as one, fails to parse, and in most clients desynchronises the reader for everything after it. This is why a server can behave perfectly under a manual test and fail the moment a client attaches: the noisy line only appears on some code paths.",
          "Route every log, banner and progress line to stderr. In Node that means console.error rather than console.log, and it includes anything a dependency prints on import.",
          line.length > 120 ? line.slice(0, 117) + "..." : line,
        ));
      }
      return;
    }

    if (!isObject(parsed)) {
      findings.push(f(
        "MCP-STDIO-NOT-OBJECT", "high", "validity",
        "A line parsed as JSON but is not an object",
        `line ${lineNo}`,
        "Valid JSON is not the same as a valid message. A bare string or number on its own line is still a framing error.",
        "Every line must be a JSON-RPC object.",
        line.slice(0, 120),
      ));
      return;
    }

    messages++;
    const shape = checkMessage(parsed, `line ${lineNo}`, findings);
    const method = typeof parsed.method === "string" ? parsed.method : null;

    if (firstMethod === null && method !== null) firstMethod = method;

    if (method === "initialize") {
      sawInitializeRequest = true;
      initializeId = parsed.id;
      if (messages > 1) {
        findings.push(f(
          "MCP-STDIO-INIT-LATE", "high", "reliability",
          "initialize is not the first message in the session",
          `line ${lineNo}`,
          "Nothing may be exchanged before the handshake completes, apart from ping. A request that arrives first is answered with an error by a strict peer and silently accepted by a lax one, which is worse because it works until it does not.",
          "Send initialize first, wait for its result, then send notifications/initialized before anything else.",
        ));
      }
    }

    if (method === "notifications/initialized") {
      sawInitializedNotification = true;
      if (!sawInitializeResult) {
        findings.push(f(
          "MCP-STDIO-INITIALIZED-EARLY", "high", "reliability",
          "notifications/initialized was sent before the initialize result arrived",
          `line ${lineNo}`,
          "The notification means \"I have read your capabilities and I am ready\". Sending it before the server has answered means the client is asserting agreement to a capability set it has not seen.",
          "Wait for the initialize response, then send the notification.",
        ));
      }
    }

    if (shape === "request") {
      const key = JSON.stringify(parsed.id);
      if (seenIds.has(key)) {
        findings.push(f(
          "MCP-STDIO-ID-REUSED", "high", "reliability",
          "An id is reused within the session",
          `line ${lineNo}`,
          "MCP requires request ids to be unique for the lifetime of the session, not merely unique among the currently open ones. Reusing one means a late response to the first request is matched against the second, and the caller receives another request's answer as its own.",
          "Use a monotonically increasing counter for the whole session rather than one that resets.",
          `id ${key}`,
        ));
      }
      seenIds.add(key);
      openRequests.set(key, { method: method ?? "(unknown)", line: lineNo });
    }

    if (shape === "response-result" || shape === "response-error") {
      const key = JSON.stringify(parsed.id);
      if (method === null && parsed.id !== undefined) {
        if (initializeId !== undefined && key === JSON.stringify(initializeId)) {
          sawInitializeResult = true;
          if (shape === "response-result" && isObject(parsed.result)) {
            checkInitializeResult(parsed.result, `line ${lineNo}`, findings);
          }
        }
        if (!openRequests.has(key) && !answered.has(key)) {
          findings.push(f(
            "MCP-STDIO-ORPHAN-RESPONSE", "medium", "reliability",
            "A response whose request is not in this log",
            `line ${lineNo}`,
            "Either the log starts mid-session, or the id does not match the request it is answering. A mismatched id is the worse case: the caller's promise is never settled and the call hangs until it times out.",
            "Check that the server echoes the request's id exactly, including its type. The string \"3\" and the number 3 are different ids.",
            `id ${key}`,
          ));
        }
        openRequests.delete(key);
        answered.add(key);
      }
    }
  });

  // Ordering conclusions, drawn once over the whole log.
  if (messages > 0 && !sawInitializeRequest) {
    findings.push(f(
      "MCP-STDIO-NO-INIT", "medium", "validity",
      "No initialize request in this log",
      "session",
      "Every session opens with one. Its absence means the log starts after the handshake, which is fine, or that the client never performed one, which is not.",
      "If this is a full session capture, send initialize first.",
    ));
  }

  if (sawInitializeRequest && !sawInitializeResult) {
    findings.push(f(
      "MCP-STDIO-INIT-UNANSWERED", "critical", "reliability",
      "initialize was sent and never answered",
      "session",
      "This is the shape of a server that started but died, or one that is blocked before its message loop. If a non-JSON line appears above, that line is very likely the whole story: the server printed something, crashed, or is waiting on a prompt.",
      "Check the process's stderr and its exit code. A server that exits immediately usually failed to import a module or could not read a required environment variable.",
    ));
  }

  if (sawInitializeResult && !sawInitializedNotification) {
    findings.push(f(
      "MCP-STDIO-NO-INITIALIZED", "medium", "reliability",
      "The handshake was never completed with notifications/initialized",
      "session",
      "The handshake is three messages, not two. A server that waits for the notification before serving requests will refuse everything that follows, and the symptom is a tool list that stays empty.",
      "Send notifications/initialized after receiving the initialize result.",
    ));
  }

  for (const [key, { method, line }] of openRequests) {
    findings.push(f(
      "MCP-STDIO-UNANSWERED", "high", "reliability",
      `${method} was never answered`,
      `line ${line}`,
      "Every request gets exactly one response, success or error. A request with no response leaves the caller waiting; whether that surfaces as a timeout or a permanent hang depends on the client.",
      "Make sure the handler answers on every path, including the ones that throw. An uncaught exception in an async handler is the usual cause, because it rejects a promise nobody awaited rather than producing an error response.",
      `id ${key}`,
    ));
  }

  if (pollution > 3) {
    findings.push(f(
      "MCP-STDIO-POLLUTION-MANY", "critical", "reliability",
      `${pollution} lines on stdout are not JSON, ${pollution - 3} beyond those listed`,
      "stdout",
      "At this volume stdout is being used as a log stream rather than a transport, so nothing in this session was ever going to work.",
      "Find the logger's destination and change it to stderr once, rather than fixing the call sites one at a time.",
    ));
  }

  const blocking = findings.filter((x) => x.severity === "critical").length;

  return {
    verdict: blocking > 0
      ? bad(
        `${messages} message${messages === 1 ? "" : "s"}, ${pollution} corrupt line${pollution === 1 ? "" : "s"}`,
        "At least one thing here breaks the session outright rather than degrading it.",
      )
      : ok(
        `${messages} message${messages === 1 ? "" : "s"} parsed`,
        `${openRequests.size} request${openRequests.size === 1 ? "" : "s"} still open at the end of the log. Handshake: ${sawInitializeRequest ? "initialize sent" : "no initialize"}${sawInitializeResult ? ", answered" : ""}${sawInitializedNotification ? ", completed" : ""}.`,
      ),
    findings,
  };
}

// --- 3. Capability negotiation checker --------------------------------------

function checkInitializeResult(result: Json, where: string, out: Finding[]): void {
  if (typeof result.protocolVersion !== "string") {
    out.push(f(
      "MCP-INIT-RESULT-NO-VERSION", "high", "validity",
      "The initialize result has no protocolVersion",
      where,
      "The server's answer names the version it will actually speak, which may not be the one the client asked for. Without it the client cannot decide whether to continue.",
      "Echo the requested version if it is supported, or return the newest one the server does support.",
    ));
  }
  if (!isObject(result.capabilities)) {
    out.push(f(
      "MCP-INIT-RESULT-NO-CAPS", "high", "validity",
      "The initialize result has no capabilities object",
      where,
      "This is the list of features the client is allowed to use. An absent one means the client should assume nothing is available, which usually shows up as an empty tool list.",
      "Return \"capabilities\": { \"tools\": {} } at minimum for a server with tools.",
    ));
  }
  if (!isObject(result.serverInfo)) {
    out.push(f(
      "MCP-INIT-RESULT-NO-SERVERINFO", "low", "validity",
      "The initialize result has no serverInfo",
      where,
      "serverInfo names and versions the implementation. Clients show it in their server list and include it in diagnostics.",
      "Return \"serverInfo\": { \"name\": \"…\", \"version\": \"…\" }.",
    ));
  }
}

/** Flatten a capabilities object to the dotted names used in METHODS. */
const flattenCaps = (caps: Json): Set<string> => {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(caps)) {
    out.add(k);
    if (isObject(v)) {
      for (const [sub, val] of Object.entries(v)) {
        if (val === true) out.add(`${k}.${sub}`);
      }
    }
  }
  return out;
};

export function checkCapabilityNegotiation(input: string): AnalysisResult {
  const text = input.trim();
  if (text === "")
    return empty("Paste the initialize request, the initialize result, or both as a JSON array of two messages.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      verdict: bad("Not valid JSON", err instanceof Error ? err.message : String(err)),
      findings: [],
    };
  }

  const findings: Finding[] = [];
  let request: Json | undefined;
  let response: Json | undefined;

  const take = (m: unknown) => {
    if (!isObject(m)) return;
    if (m.method === "initialize") request = m;
    else if (isObject(m.result) && "capabilities" in m.result) response = m;
    // Bare params or a bare result, pasted without the envelope.
    else if ("protocolVersion" in m && "clientInfo" in m) request = { method: "initialize", params: m };
    else if ("protocolVersion" in m && "serverInfo" in m) response = { result: m };
    else if ("protocolVersion" in m && "capabilities" in m) response = { result: m };
  };

  if (Array.isArray(parsed)) parsed.forEach(take);
  else take(parsed);

  if (request === undefined && response === undefined) {
    return {
      verdict: bad(
        "Neither an initialize request nor an initialize result",
        "Expected a message whose method is initialize, or a result carrying protocolVersion and capabilities.",
      ),
      findings: [],
    };
  }

  let clientVersion: string | undefined;
  let serverVersion: string | undefined;
  let clientCaps = new Set<string>();
  let serverCaps = new Set<string>();

  if (request !== undefined) {
    const params = isObject(request.params) ? request.params : {};
    checkInitializeParams(params, "initialize request", findings);
    if (typeof params.protocolVersion === "string") clientVersion = params.protocolVersion;
    if (isObject(params.capabilities)) clientCaps = flattenCaps(params.capabilities);
  }

  if (response !== undefined) {
    const result = isObject(response.result) ? response.result : {};
    checkInitializeResult(result, "initialize result", findings);
    if (typeof result.protocolVersion === "string") serverVersion = result.protocolVersion;
    if (isObject(result.capabilities)) serverCaps = flattenCaps(result.capabilities);

    if (typeof result.instructions === "string" && result.instructions.length > 4000) {
      findings.push(f(
        "MCP-CAP-INSTRUCTIONS-LONG", "medium", "cost",
        `The instructions field is ${result.instructions.length} characters`,
        "instructions",
        "Instructions are injected into the model's context for the whole session, on every request, not once. At this length they are a standing cost paid per turn, and they compete for attention with the actual task.",
        "Move detail into the tool descriptions, where it is read alongside the tool it describes. Keep instructions to what the model needs before it has looked at any tool.",
      ));
    }
  }

  // The version negotiation outcome, which is the point of the exchange.
  if (clientVersion !== undefined && serverVersion !== undefined) {
    if (clientVersion !== serverVersion) {
      const clientIdx = (PROTOCOL_VERSIONS as readonly string[]).indexOf(clientVersion);
      const serverIdx = (PROTOCOL_VERSIONS as readonly string[]).indexOf(serverVersion);
      const serverIsOlder = clientIdx !== -1 && serverIdx !== -1 && serverIdx > clientIdx;

      findings.push(f(
        "MCP-CAP-VERSION-MISMATCH", serverIsOlder ? "medium" : "high", "reliability",
        serverIsOlder
          ? "The server answered with an older revision than the client asked for"
          : "The server answered with a revision the client did not request",
        "protocolVersion",
        serverIsOlder
          ? "This is the negotiation working as designed. The client now has to decide whether it can speak the older revision, and if it continues regardless it will eventually use a feature the server does not have."
          : "The server named a version the client did not offer. A client that cannot speak it is required to close the connection rather than continue.",
        serverIsOlder
          ? `Confirm the client actually supports ${serverVersion}, and disable anything added after it. Between 2025-03-26 and 2025-06-18 that includes JSON-RPC batching, which was removed.`
          : "Check the server's negotiation logic: it should echo the requested version when supported, and otherwise return its own newest.",
        `client ${clientVersion} → server ${serverVersion}`,
      ));
    } else {
      findings.push(f(
        "MCP-CAP-VERSION-AGREED", "info", "validity",
        `Both sides agreed on ${clientVersion}`,
        "protocolVersion",
        "The versions match exactly, which is what a successful negotiation looks like.",
        "Nothing to change.",
      ));
    }
  }

  // What each side can actually use, given what the other declared.
  const serverFeatures = ["tools", "resources", "prompts", "logging", "completions"];
  const available = serverFeatures.filter((c) => serverCaps.has(c));
  const clientFeatures = ["roots", "sampling", "elicitation"];
  const offered = clientFeatures.filter((c) => clientCaps.has(c));

  if (response !== undefined && available.length === 0) {
    findings.push(f(
      "MCP-CAP-SERVER-EMPTY", "high", "reliability",
      "The server declared no capabilities, so the client may call nothing",
      "capabilities",
      "A server that implements tools but declares an empty capabilities object gets an empty tool list in every client, because a well-behaved client does not send tools/list for a capability that was not declared. The server is working and appears broken.",
      "Declare each area the server implements: \"tools\": {}, and add \"listChanged\": true only if the server actually emits the notification.",
    ));
  }

  for (const cap of ["tools", "resources", "prompts"]) {
    if (serverCaps.has(`${cap}.listChanged`)) {
      findings.push(f(
        "MCP-CAP-LISTCHANGED", "low", "reliability",
        `${cap}.listChanged is declared, which is a promise to send the notification`,
        `capabilities.${cap}`,
        `Declaring it tells the client it can cache the ${cap} list and rely on notifications/${cap}/list_changed to know when to refresh. A server that declares it and never sends it leaves the client on a stale list indefinitely.`,
        `Either emit notifications/${cap}/list_changed when the list changes, or drop the flag so clients re-list instead.`,
      ));
    }
  }

  if (serverCaps.has("resources.subscribe")) {
    findings.push(f(
      "MCP-CAP-SUBSCRIBE", "low", "reliability",
      "resources.subscribe commits the server to per-resource update notifications",
      "capabilities.resources",
      "subscribe and listChanged are different promises. subscribe is about one resource's contents changing; listChanged is about which resources exist. Declaring subscribe without handling resources/subscribe produces a method-not-found on a call the client was told it could make.",
      "Implement resources/subscribe and resources/unsubscribe, and emit notifications/resources/updated.",
    ));
  }

  if (request !== undefined && offered.length === 0) {
    findings.push(f(
      "MCP-CAP-CLIENT-EMPTY", "info", "validity",
      "The client offered no optional capabilities",
      "capabilities",
      "Perfectly valid. It does mean the server must not call sampling/createMessage, roots/list or elicitation/create, because each requires the matching client capability. A server that calls one anyway gets a method-not-found from the client.",
      "Nothing to change on the client. On the server, gate those calls on what was declared here.",
    ));
  }

  if (clientCaps.has("sampling")) {
    findings.push(f(
      "MCP-CAP-SAMPLING", "info", "security",
      "The client offered sampling, so the server can ask it to run a model",
      "capabilities.sampling",
      "sampling/createMessage travels server to client: the server asks the client's model to complete something, and the client pays for it. This is the one capability where a hostile or careless server can spend the user's tokens.",
      "Nothing wrong with declaring it. Make sure the client puts a human approval step in front of it, which the protocol expects rather than requires.",
    ));
  }

  const both = available.length + offered.length;

  return {
    verdict: findings.some((x) => x.severity === "critical" || x.severity === "high")
      ? bad(
        "The handshake has a problem",
        `Server offers: ${available.join(", ") || "nothing"}. Client offers: ${offered.join(", ") || "nothing"}.`,
      )
      : ok(
        `${both} capabilit${both === 1 ? "y" : "ies"} negotiated`,
        `Server offers: ${available.join(", ") || "nothing"}. Client offers: ${offered.join(", ") || "nothing"}.${clientVersion !== undefined ? ` Revision ${serverVersion ?? clientVersion}.` : ""}`,
      ),
    findings,
  };
}
