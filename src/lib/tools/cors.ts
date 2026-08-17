// CORS, decided rather than described.
//
// Almost every CORS question is really one question: **will the browser let my
// JavaScript read this response?** That is answerable exactly, from the request
// shape and the response headers, and it is answered wrongly all the time
// because of four rules that are counterintuitive:
//
//   1. **`Access-Control-Allow-Origin: *` is incompatible with credentials.**
//      If the request carries cookies or an Authorization header set by
//      `credentials: "include"`, the wildcard is rejected outright and the
//      origin must be echoed literally. Same for `Allow-Headers: *`.
//   2. **A preflight is triggered by the method, the headers, OR the
//      content type**, and `application/json` is the usual culprit. A form
//      post of the same data would not preflight; the JSON one does.
//   3. **The server must ECHO the origin, and then it must vary on it.**
//      Echoing without `Vary: Origin` poisons any shared cache: the first
//      origin's allowance is served to the second.
//   4. **The browser hides the reason.** A failed CORS check surfaces as a
//      network error with no status and no body, which is why this looks like
//      a server outage from the client side.
//
// The response headers are entered by the visitor because there is no backend
// and no fetch: this decides the outcome from what you paste, and says so.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

/** Methods that never trigger a preflight on their own. */
export const SIMPLE_METHODS = new Set(["GET", "HEAD", "POST"]);

/** Request headers a page may set without triggering a preflight. */
export const SIMPLE_HEADERS = new Set([
  "accept", "accept-language", "content-language", "content-type", "range",
]);

/** The only content types a simple request may carry. */
export const SIMPLE_CONTENT_TYPES = new Set([
  "application/x-www-form-urlencoded", "multipart/form-data", "text/plain",
]);

/** Response headers JavaScript can read without Access-Control-Expose-Headers. */
export const SAFELISTED_RESPONSE_HEADERS = new Set([
  "cache-control", "content-language", "content-length", "content-type",
  "expires", "last-modified", "pragma",
]);

const str = (p: Map<string, string>, k: string, d = ""): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string): boolean => /^(yes|true|1)$/i.test(str(p, k));
const list = (v: string): string[] =>
  v.split(",").map((x) => x.trim()).filter(Boolean);

export interface CorsDecision {
  preflight: boolean;
  preflightReasons: string[];
  allowed: boolean;
  blockedBy: string[];
}

export function analyzeCors(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to decide", detail: "Describe the request and the response headers the server sends." },
      findings: [],
    };
  }

  const p = parseParams(input);
  const origin = str(p, "origin", "https://app.example.com");
  const method = str(p, "method", "GET").toUpperCase();
  const requestHeaders = list(str(p, "request-headers"));
  const contentType = str(p, "content-type").toLowerCase().split(";")[0].trim();
  const credentials = yes(p, "credentials");

  const allowOrigin = str(p, "allow-origin");
  const allowMethods = list(str(p, "allow-methods")).map((x) => x.toUpperCase());
  const allowHeaders = list(str(p, "allow-headers")).map((x) => x.toLowerCase());
  const allowCredentials = yes(p, "allow-credentials");
  const exposeHeaders = list(str(p, "expose-headers")).map((x) => x.toLowerCase());
  const maxAge = str(p, "max-age");
  const vary = list(str(p, "vary")).map((x) => x.toLowerCase());

  const findings: Finding[] = [];
  const blockedBy: string[] = [];

  // --- is this a preflight? --------------------------------------------------
  const preflightReasons: string[] = [];
  if (!SIMPLE_METHODS.has(method)) preflightReasons.push(`the method is ${method}`);
  const unsafeHeaders = requestHeaders.filter((h) => !SIMPLE_HEADERS.has(h.toLowerCase()));
  if (unsafeHeaders.length > 0) preflightReasons.push(`of the header${unsafeHeaders.length === 1 ? "" : "s"} ${unsafeHeaders.join(", ")}`);
  if (contentType !== "" && !SIMPLE_CONTENT_TYPES.has(contentType)) {
    preflightReasons.push(`the content type is ${contentType}`);
  }
  const preflight = preflightReasons.length > 0;

  if (preflight) {
    findings.push(f(
      "CORS-PREFLIGHT", "info", "reliability",
      `This request is preflighted, because ${preflightReasons.join(" and ")}`,
      "OPTIONS",
      "The browser sends an OPTIONS request first and only sends the real one if the answer permits it. That doubles the round trips, and it means the server has to answer OPTIONS at all: a router that only handles POST returns 404 or 405 to the preflight and the request never happens.",
      contentType === "application/json"
        ? "application/json is the usual trigger. It cannot be avoided for a JSON API, so make sure OPTIONS is routed and cache the preflight with Access-Control-Max-Age."
        : "Make sure the server answers OPTIONS on this path.",
      preflightReasons.join("; "),
    ));
  }

  // --- the wildcard and credentials conflict, which is the big one -----------
  if (credentials && allowOrigin === "*") {
    blockedBy.push("Access-Control-Allow-Origin is * on a credentialed request");
    findings.push(f(
      "CORS-WILDCARD-CREDENTIALS", "critical", "validity",
      "Access-Control-Allow-Origin: * cannot be used with credentials",
      "Access-Control-Allow-Origin",
      "When the request is made with credentials the browser rejects the wildcard outright, so the response is blocked even though the server said yes. This is the most common CORS failure and the error message does not mention credentials.",
      `Echo the origin literally: Access-Control-Allow-Origin: ${origin}. Then add Vary: Origin, because the response now differs per origin.`,
    ));
  }
  if (credentials && !allowCredentials) {
    blockedBy.push("Access-Control-Allow-Credentials is not true");
    findings.push(f(
      "CORS-NO-ALLOW-CREDENTIALS", "critical", "validity",
      "The request sends credentials and the response does not set Access-Control-Allow-Credentials: true",
      "Access-Control-Allow-Credentials",
      "Cookies are sent by the browser and then the response is discarded, so the server sees an authenticated request, acts on it, and the caller sees a network error. A non-idempotent request can therefore succeed while appearing to fail.",
      "Set Access-Control-Allow-Credentials: true, and echo the origin rather than using a wildcard.",
    ));
  }
  if (credentials && allowHeaders.includes("*")) {
    findings.push(f(
      "CORS-WILDCARD-HEADERS-CREDENTIALS", "critical", "validity",
      "Access-Control-Allow-Headers: * is treated literally on a credentialed request",
      "Access-Control-Allow-Headers",
      "With credentials, the wildcard stops being a wildcard: it matches a header actually named \"*\" and nothing else. The same is true of Allow-Methods and Expose-Headers.",
      "List the headers explicitly when credentials are involved.",
    ));
  }

  // --- origin match ----------------------------------------------------------
  if (allowOrigin === "") {
    blockedBy.push("no Access-Control-Allow-Origin header");
    findings.push(f(
      "CORS-NO-ALLOW-ORIGIN", "critical", "validity",
      "The response has no Access-Control-Allow-Origin header",
      "Access-Control-Allow-Origin",
      "Without it the browser blocks the response from the page's JavaScript. The request itself was still sent and the server still processed it, which is why the server logs show a success for a call the client reported as failed.",
      `Send Access-Control-Allow-Origin: ${origin}, or * if the endpoint is public and takes no credentials.`,
    ));
  } else if (allowOrigin !== "*" && allowOrigin !== origin) {
    blockedBy.push(`Access-Control-Allow-Origin is ${allowOrigin}, not ${origin}`);
    findings.push(f(
      "CORS-ORIGIN-MISMATCH", "critical", "validity",
      `The allowed origin does not match the requesting origin`,
      "Access-Control-Allow-Origin",
      "The comparison is exact and includes the scheme, the host and the port. https and http are different origins, and so are example.com and www.example.com. A trailing slash makes it invalid entirely, because an origin has no path.",
      `Echo exactly ${origin}.`,
      `sent "${allowOrigin}", request was from "${origin}"`,
    ));
  }
  if (allowOrigin.endsWith("/")) {
    findings.push(f(
      "CORS-ORIGIN-TRAILING-SLASH", "critical", "validity",
      "The allowed origin has a trailing slash",
      "Access-Control-Allow-Origin",
      "An origin is a scheme, a host and a port, with no path component. A trailing slash makes the value invalid and the browser rejects it, which looks identical to the header being absent.",
      `Send ${allowOrigin.replace(/\/+$/, "")} with no trailing slash.`,
    ));
  }
  if (allowOrigin.includes(",")) {
    findings.push(f(
      "CORS-MULTIPLE-ORIGINS", "critical", "validity",
      "Access-Control-Allow-Origin lists more than one origin",
      "Access-Control-Allow-Origin",
      "The header takes exactly one origin or the wildcard. A comma-separated list is invalid and blocks everything, including the origins on the list.",
      "Check the request's Origin against your allowlist on the server and echo the single matching value.",
    ));
  }

  // --- preflight specifics ---------------------------------------------------
  if (preflight) {
    if (allowMethods.length > 0 && !allowMethods.includes(method) && !allowMethods.includes("*")) {
      blockedBy.push(`${method} is not in Access-Control-Allow-Methods`);
      findings.push(f(
        "CORS-METHOD-NOT-ALLOWED", "critical", "validity",
        `${method} is not listed in Access-Control-Allow-Methods`,
        "Access-Control-Allow-Methods",
        "The preflight fails and the real request is never sent. Note that the safelisted methods are not implied: listing POST does not permit PUT.",
        `Add ${method}: Access-Control-Allow-Methods: ${[...new Set([...allowMethods, method])].join(", ")}.`,
      ));
    }
    if (allowMethods.length === 0) {
      blockedBy.push("no Access-Control-Allow-Methods on a preflighted request");
      findings.push(f(
        "CORS-NO-ALLOW-METHODS", "critical", "validity",
        "A preflighted request needs Access-Control-Allow-Methods and there is none",
        "Access-Control-Allow-Methods",
        "The preflight response must say which methods are permitted. Without the header the browser assumes none.",
        `Send Access-Control-Allow-Methods: ${method}.`,
      ));
    }
    const missing = unsafeHeaders.filter((h) => !allowHeaders.includes(h.toLowerCase()) && !allowHeaders.includes("*"));
    if (missing.length > 0) {
      blockedBy.push(`${missing.join(", ")} not in Access-Control-Allow-Headers`);
      findings.push(f(
        "CORS-HEADER-NOT-ALLOWED", "critical", "validity",
        `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not listed in Access-Control-Allow-Headers`,
        "Access-Control-Allow-Headers",
        "Every non-safelisted request header has to be named in the preflight response. Authorization is the one people miss, because it feels like part of the protocol rather than a custom header.",
        `Send Access-Control-Allow-Headers: ${[...new Set([...allowHeaders, ...missing.map((x) => x.toLowerCase())])].join(", ")}.`,
      ));
    }
    if (maxAge === "") {
      findings.push(f(
        "CORS-NO-MAX-AGE", "medium", "cost",
        "No Access-Control-Max-Age, so every request is preflighted",
        "Access-Control-Max-Age",
        "Without it the browser uses a small default, typically five seconds, and a chatty client pays a full extra round trip on almost every call.",
        "Set Access-Control-Max-Age: 86400. Chromium caps it at 2 hours and Firefox at 24 hours, so the value is an upper bound rather than a promise.",
      ));
    }
  }

  // --- caching ---------------------------------------------------------------
  if (allowOrigin !== "" && allowOrigin !== "*" && !vary.includes("origin")) {
    findings.push(f(
      "CORS-NO-VARY-ORIGIN", "high", "security",
      "The origin is echoed and the response does not set Vary: Origin",
      "Vary",
      "Any shared cache, a CDN or a corporate proxy, will store the response for the first origin that asks and serve it to the next. That both breaks the second origin and can hand one tenant a response allowed for another.",
      "Add Vary: Origin whenever Access-Control-Allow-Origin is computed from the request.",
    ));
  }

  // --- reading the response --------------------------------------------------
  const wanted = list(str(p, "read-headers")).map((x) => x.toLowerCase());
  const unreadable = wanted.filter((h) => !SAFELISTED_RESPONSE_HEADERS.has(h) && !exposeHeaders.includes(h) && !exposeHeaders.includes("*"));
  if (unreadable.length > 0) {
    findings.push(f(
      "CORS-HEADER-NOT-EXPOSED", "high", "validity",
      `JavaScript cannot read ${unreadable.join(", ")} from this response`,
      "Access-Control-Expose-Headers",
      "Only seven response headers are readable across origins by default. Everything else is present on the wire, visible in the network tab, and returns null from headers.get(), which is why this reads as a server that is not sending the header.",
      `Add Access-Control-Expose-Headers: ${[...new Set([...exposeHeaders, ...unreadable])].join(", ")}.`,
      `safelisted: ${[...SAFELISTED_RESPONSE_HEADERS].join(", ")}`,
    ));
  }

  const allowed = blockedBy.length === 0;
  const panel = [
    `Request       ${method} from ${origin}`,
    `Credentials   ${credentials ? "yes" : "no"}`,
    `Preflight     ${preflight ? `yes, because ${preflightReasons.join(" and ")}` : "no, this is a simple request"}`,
    "",
    `Outcome       ${allowed ? "the browser allows the page to read this response" : "BLOCKED"}`,
    ...(allowed ? [] : blockedBy.map((b) => `  because     ${b}`)),
  ];

  return {
    verdict: {
      ok: true,
      title: allowed
        ? preflight ? "Allowed, after a preflight" : "Allowed"
        : `Blocked: ${blockedBy.length} reason${blockedBy.length === 1 ? "" : "s"}`,
      detail: allowed
        ? "The browser will let the page read this response. Findings below cover caching and readable headers."
        : "The browser blocks the response. The request was still sent and the server still processed it, which is why the two sides disagree about whether the call happened.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Decision",
  };
}

// --- the form ----------------------------------------------------------------
//
// Fields rather than a textarea: the input is a request shape plus a set of
// response headers, not one document. A select of the real methods is a
// different tool from a text box that accepts "post " and silently preflights.

export const CORS_SECTIONS: SpecSection[] = [
  {
    legend: "The request the browser makes",
    fields: [
      { name: "origin", label: "Origin of the page", type: "text", value: "https://app.example.com" },
      {
        name: "method", label: "Method", type: "select", value: "GET",
        options: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        hint: "GET, HEAD and POST are the only methods that never preflight on their own.",
      },
      {
        name: "content-type", label: "Content-Type sent", type: "text", placeholder: "application/json",
        hint: "application/json triggers a preflight. The same body as a form post would not.",
      },
      {
        name: "request-headers", label: "Extra request headers", type: "text", placeholder: "authorization, x-request-id",
        hint: "Comma separated. Anything outside the safelist triggers a preflight and must be named in Allow-Headers.",
      },
      {
        name: "credentials", label: "Sent with credentials", type: "checkbox", checked: false,
        hint: "fetch credentials: include, or withCredentials. This is what makes the wildcard illegal.",
      },
      {
        name: "read-headers", label: "Response headers your code reads", type: "text", placeholder: "x-request-id",
        hint: "Only seven response headers are readable across origins without Expose-Headers.",
      },
    ],
  },
  {
    legend: "The response headers the server sends",
    fields: [
      { name: "allow-origin", label: "Access-Control-Allow-Origin", type: "text", placeholder: "* or https://app.example.com" },
      { name: "allow-methods", label: "Access-Control-Allow-Methods", type: "text", placeholder: "GET, POST, PUT" },
      { name: "allow-headers", label: "Access-Control-Allow-Headers", type: "text", placeholder: "authorization, content-type" },
      { name: "expose-headers", label: "Access-Control-Expose-Headers", type: "text", placeholder: "x-request-id" },
      { name: "allow-credentials", label: "Access-Control-Allow-Credentials: true", type: "checkbox", checked: false },
      {
        name: "max-age", label: "Access-Control-Max-Age", type: "number", min: 0, placeholder: "86400",
        hint: "Without it the preflight is repeated on almost every request. Chromium caps it at 2 hours.",
      },
      {
        name: "vary", label: "Vary", type: "text", placeholder: "Origin",
        hint: "Required whenever the allowed origin is computed from the request, or a shared cache serves one origin's answer to another.",
      },
    ],
  },
];
