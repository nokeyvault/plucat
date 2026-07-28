// Four Kafka inspection tools: OAuth bearer tokens, record headers, topic regex
// subscriptions and ACL bindings.
//
// Each answers a Kafka-specific question rather than a general one, which matters
// most for the first: this site already has a JWT decoder, and a second base64
// splitter would be pointless. What is here instead is whether Kafka will accept
// the token and whether the client can refresh it before it expires, which is
// arithmetic over `sasl.login.refresh.*` that no general JWT tool does.
//
// Nothing here verifies a signature. That needs the issuer's key, fetching it would
// be a network call, and a decoder that says "valid" without checking the signature
// is worse than one that says plainly that it cannot.

import type { AnalysisResult, Finding, Severity } from "./findings";

// ---------------------------------------------------------------------------
// shared
// ---------------------------------------------------------------------------

const decodeBase64Url = (segment: string): string | null => {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  const full = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  try {
    const binary = atob(full);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
};

const asSeconds = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
};

/**
 * Seconds as a readable span. Signed, because "expired 3 hours ago" is the point.
 *
 * The boundaries step at the unit rather than at 1.5 of it, so a one hour token
 * reads as "1.0 hours" and not "60.0 minutes". Token lifetimes cluster exactly on
 * these round numbers, which is where the difference is most visible.
 */
const span = (seconds: number): string => {
  const abs = Math.abs(seconds);
  if (abs < 60) return `${abs.toFixed(0)} seconds`;
  if (abs < 3600) return `${(abs / 60).toFixed(1)} minutes`;
  if (abs < 86400) return `${(abs / 3600).toFixed(1)} hours`;
  return `${(abs / 86400).toFixed(1)} days`;
};

const iso = (epochSeconds: number): string => {
  const ms = epochSeconds * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return "(out of range)";
  return new Date(ms).toISOString().replace(".000", "");
};

// ---------------------------------------------------------------------------
// 1. OAuth bearer token
// ---------------------------------------------------------------------------

/** Kafka's own defaults for the login refresh machinery. */
export const REFRESH_DEFAULTS = {
  /** `sasl.login.refresh.window.factor` */
  windowFactor: 0.8,
  /** `sasl.login.refresh.window.jitter` */
  windowJitter: 0.05,
  /** `sasl.login.refresh.min.period.seconds` */
  minPeriodSeconds: 60,
  /** `sasl.login.refresh.buffer.seconds` */
  bufferSeconds: 300,
};

export interface OauthInput {
  token: string;
  /** `sasl.oauthbearer.sub.claim.name`, default "sub". */
  subClaim: string;
  /** `sasl.oauthbearer.scope.claim.name`, default "scope". */
  scopeClaim: string;
  /** Unix seconds to evaluate expiry against. Supplied so the tool is testable. */
  now: number;
}

const HEADER_ALG_NONE = /^none$/i;

export function analyzeKafkaOauthToken(input: OauthInput): AnalysisResult {
  const raw = input.token.trim().replace(/^Bearer\s+/i, "");

  if (raw === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to decode",
        detail:
          "Paste the bearer token your OAUTHBEARER callback handler returns. It is decoded in your browser and nothing is sent anywhere, which is why the signature cannot be checked: that needs the issuer's key.",
      },
      findings: [],
    };
  }

  const parts = raw.split(".");
  if (parts.length !== 3) {
    return {
      verdict: {
        ok: false,
        title: `Not a JWS compact serialization: ${parts.length} dot-separated part${parts.length === 1 ? "" : "s"}, expected 3`,
        detail:
          "Kafka's OAUTHBEARER support expects a JWT in compact form, header.payload.signature. An opaque token works with a custom validator callback handler but not with Kafka's built-in one, which parses the token as a JWT to read its claims.",
      },
      findings: [],
    };
  }

  const headerText = decodeBase64Url(parts[0]);
  const payloadText = decodeBase64Url(parts[1]);

  let header: Record<string, unknown> = {};
  let payload: Record<string, unknown> = {};
  let parseError = "";
  try {
    header = JSON.parse(headerText ?? "") as Record<string, unknown>;
  } catch {
    parseError = "the header is not JSON";
  }
  try {
    payload = JSON.parse(payloadText ?? "") as Record<string, unknown>;
  } catch {
    parseError = parseError === "" ? "the payload is not JSON" : "neither the header nor the payload is JSON";
  }

  if (parseError !== "") {
    return {
      verdict: {
        ok: false,
        title: `Cannot read this token: ${parseError}`,
        detail:
          "Both segments must be base64url of a JSON object. A token that is URL-encoded, wrapped in quotes, or truncated by a copy is the usual cause.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];

  const alg = typeof header.alg === "string" ? header.alg : "(absent)";
  const typ = typeof header.typ === "string" ? header.typ : "(absent)";
  const kid = typeof header.kid === "string" ? header.kid : null;

  lines.push("Header");
  lines.push("------");
  lines.push(`  alg             ${alg}`);
  lines.push(`  typ             ${typ}`);
  if (kid !== null) lines.push(`  kid             ${kid}`);

  const sub = payload[input.subClaim];
  const exp = asSeconds(payload.exp);
  const iat = asSeconds(payload.iat);
  const nbf = asSeconds(payload.nbf);
  const scope = payload[input.scopeClaim];

  lines.push("");
  lines.push("Claims Kafka reads");
  lines.push("------------------");
  lines.push(`  ${input.subClaim.padEnd(14)}${typeof sub === "string" || typeof sub === "number" ? String(sub) : "(absent)"}`);
  lines.push(`  exp           ${exp === null ? "(absent)" : `${exp}  ${iso(exp)}`}`);
  lines.push(`  iat           ${iat === null ? "(absent)" : `${iat}  ${iso(iat)}`}`);
  if (nbf !== null) lines.push(`  nbf           ${nbf}  ${iso(nbf)}`);
  lines.push(
    `  ${input.scopeClaim.padEnd(14)}${
      Array.isArray(scope) ? scope.join(" ") : typeof scope === "string" ? scope : "(absent)"
    }`,
  );

  const iss = typeof payload.iss === "string" ? payload.iss : null;
  const aud = payload.aud;
  if (iss !== null) lines.push(`  iss           ${iss}`);
  if (aud !== undefined) lines.push(`  aud           ${Array.isArray(aud) ? aud.join(", ") : String(aud)}`);

  // Lifetime and refresh, which is the part a general JWT decoder does not do.
  let lifetime: number | null = null;
  if (exp !== null && iat !== null) lifetime = exp - iat;

  lines.push("");
  lines.push("Lifetime");
  lines.push("--------");
  if (exp === null) {
    lines.push("  No exp claim, so Kafka cannot schedule a refresh.");
  } else {
    const remaining = exp - input.now;
    lines.push(`  Expires in      ${remaining >= 0 ? span(remaining) : `expired ${span(remaining)} ago`}`);
    if (lifetime !== null) {
      lines.push(`  Total lifetime  ${span(lifetime)}`);
      // Kafka refreshes at windowFactor of the lifetime, plus jitter, and clamps
      // so that the refresh happens no sooner than minPeriod and no later than
      // bufferSeconds before expiry.
      const refreshAt = lifetime * REFRESH_DEFAULTS.windowFactor;
      lines.push(
        `  Refresh at      ${span(refreshAt)} in, which is ${REFRESH_DEFAULTS.windowFactor} of the lifetime plus up to ${REFRESH_DEFAULTS.windowJitter * 100}% jitter`,
      );
      lines.push(
        `  Buffer          ${REFRESH_DEFAULTS.bufferSeconds} seconds before expiry, and no refresh sooner than ${REFRESH_DEFAULTS.minPeriodSeconds} seconds`,
      );
    }
  }

  // --- findings ---

  if (HEADER_ALG_NONE.test(alg)) {
    findings.push({
      id: "KOAUTH_ALG_NONE",
      severity: "critical",
      lens: "security",
      title: "alg is none, so this token is unsigned",
      resource: "header.alg",
      detail:
        "This is Kafka's unsecured JWS mode, which OAuthBearerUnsecuredLoginCallbackHandler and OAuthBearerUnsecuredValidatorCallbackHandler implement for development. Anyone who can reach the broker can mint a token for any principal, including a superuser, because there is nothing to forge: the signature segment is ignored.",
      fix: "Use a real issuer with OAuthBearerLoginCallbackHandler and OAuthBearerValidatorCallbackHandler, and confirm no broker still has the unsecured handler configured. The presence of this token usually means a test config reached an environment it was not meant for.",
    });
  }

  if (exp === null) {
    findings.push({
      id: "KOAUTH_NO_EXP",
      severity: "critical",
      lens: "security",
      title: "No exp claim",
      resource: "payload.exp",
      detail:
        "Kafka's validator requires an expiry and rejects a token without one, so this fails authentication rather than working forever. If a custom validator accepts it, the token never expires and cannot be revoked short of rotating the signing key.",
      fix: "Have the issuer set exp. Kafka also uses it to schedule the login refresh, so without it the client cannot renew and the session ends when the broker decides it has.",
    });
  } else if (exp <= input.now) {
    findings.push({
      id: "KOAUTH_EXPIRED",
      severity: "critical",
      lens: "reliability",
      title: `Expired ${span(exp - input.now)} ago, at ${iso(exp)}`,
      resource: "payload.exp",
      detail:
        "The broker rejects this at authentication with an SaslAuthenticationException. On an existing connection Kafka re-authenticates before expiry when the client supports it, so a token expiring in the middle of a session is a symptom of the refresh not running rather than of the token being short.",
      fix: "Check that the client is refreshing: a login callback handler that returns a cached token forever produces exactly this. Compare the refresh figures above against how long your producer stays up.",
    });
  } else if (exp - input.now < REFRESH_DEFAULTS.bufferSeconds) {
    findings.push({
      id: "KOAUTH_EXPIRING",
      severity: "high",
      lens: "reliability",
      title: `Expires in ${span(exp - input.now)}, inside the ${REFRESH_DEFAULTS.bufferSeconds} second refresh buffer`,
      resource: "payload.exp",
      detail: `sasl.login.refresh.buffer.seconds is ${REFRESH_DEFAULTS.bufferSeconds} by default, so Kafka wants to have refreshed before this point. A token handed to a client this close to expiry gives the refresh machinery no room, and Kafka refreshes immediately instead of on schedule.`,
      fix: "Issue tokens with more remaining lifetime, or lower sasl.login.refresh.buffer.seconds knowing that it trades margin for fewer refreshes.",
    });
  }

  if (lifetime !== null && lifetime > 0) {
    const minimumWorkable = REFRESH_DEFAULTS.minPeriodSeconds + REFRESH_DEFAULTS.bufferSeconds;
    if (lifetime < minimumWorkable) {
      findings.push({
        id: "KOAUTH_LIFETIME_TOO_SHORT",
        severity: "high",
        lens: "reliability",
        title: `A ${span(lifetime)} lifetime is shorter than the refresh machinery can work with`,
        resource: "payload.exp",
        detail: `Kafka will not refresh more often than sasl.login.refresh.min.period.seconds, ${REFRESH_DEFAULTS.minPeriodSeconds} seconds, and wants to be done sasl.login.refresh.buffer.seconds, ${REFRESH_DEFAULTS.bufferSeconds} seconds, before expiry. Those two add to ${minimumWorkable} seconds, so a shorter lifetime leaves no valid window: Kafka logs a warning and refreshes as early as it is allowed, which means every token spends most of its life already being replaced.`,
        fix: `Ask the issuer for a lifetime above ${minimumWorkable} seconds, or lower sasl.login.refresh.buffer.seconds to fit. Raising the lifetime is the safer of the two.`,
      });
    }
  }

  if (sub === undefined || sub === null || sub === "") {
    findings.push({
      id: "KOAUTH_NO_SUB",
      severity: "high",
      lens: "security",
      title: `No ${input.subClaim} claim, so there is no principal`,
      resource: `payload.${input.subClaim}`,
      detail: `Kafka takes the principal name from ${input.subClaim}, set by sasl.oauthbearer.sub.claim.name. Without it there is nothing to write an ACL against and authentication fails.`,
      fix: `Either have the issuer populate ${input.subClaim}, or point sasl.oauthbearer.sub.claim.name at the claim your issuer actually uses, which is often client_id or azp for a service account.`,
    });
  }

  if (nbf !== null && nbf > input.now) {
    findings.push({
      id: "KOAUTH_NOT_YET_VALID",
      severity: "high",
      lens: "reliability",
      title: `Not valid until ${iso(nbf)}, which is ${span(nbf - input.now)} from now`,
      resource: "payload.nbf",
      detail:
        "A validator honouring nbf rejects this until then. A small positive skew usually means the issuer's clock is ahead of the broker's rather than that the token is genuinely future-dated.",
      fix: "Check clock sync between the issuer and the brokers before changing the token.",
    });
  }

  if (iat !== null && iat > input.now + 60) {
    findings.push({
      id: "KOAUTH_ISSUED_IN_FUTURE",
      severity: "medium",
      lens: "reliability",
      title: `Issued ${span(iat - input.now)} in the future`,
      resource: "payload.iat",
      detail:
        "Either the issuer's clock is ahead or the time you are comparing against is behind. It matters because the refresh schedule is computed from iat and exp, so a skewed iat skews the refresh.",
      fix: "Sync clocks. This is not something to fix in the token.",
    });
  }

  if (scope === undefined) {
    findings.push({
      id: "KOAUTH_NO_SCOPE",
      severity: "info",
      lens: "security",
      title: `No ${input.scopeClaim} claim`,
      resource: `payload.${input.scopeClaim}`,
      detail:
        "Kafka does not require a scope and does not use it for authorization: ACLs are matched on the principal. It is only worth noting if your validator is configured to expect one.",
      fix: "Nothing to do unless sasl.oauthbearer.expected.scope is set on the brokers, in which case a missing scope fails validation.",
    });
  }

  findings.push({
    id: "KOAUTH_SIGNATURE_UNCHECKED",
    severity: "info",
    lens: "validity",
    title: "The signature was not verified, and cannot be here",
    resource: "signature",
    detail:
      "Verifying it needs the issuer's public key from a JWKS endpoint, which would be a network request. This page runs entirely in your browser, so it reports what the token says rather than whether it is genuine. A broker with sasl.oauthbearer.jwks.endpoint.url set does check it.",
    fix: "Treat every claim above as a claim rather than a fact.",
  });

  const worst = findings.reduce<Severity>((acc, f) => {
    const order: Severity[] = ["info", "low", "medium", "high", "critical"];
    return order.indexOf(f.severity) > order.indexOf(acc) ? f.severity : acc;
  }, "info");

  const principal = typeof sub === "string" || typeof sub === "number" ? String(sub) : null;

  return {
    verdict: {
      ok: worst === "info",
      title:
        principal === null
          ? "Decoded, with no usable principal"
          : exp !== null && exp <= input.now
            ? `${principal}, expired`
            : `${principal}, valid for ${exp === null ? "an unstated period" : span(exp - input.now)}`,
      detail:
        worst === "info"
          ? "The claims Kafka needs are present and the lifetime leaves room for a refresh. The signature is not checked here, so this is what the token says rather than proof of who issued it."
          : "The problems below are read from the claims alone. Nothing here checks the signature, so a token that looks correct may still be rejected by a broker that can verify it.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Claims, and what Kafka does with them",
    formattedNote:
      "The signature segment is deliberately not shown or decoded. Everything above is from the header and payload, decoded in your browser: no part of this token is sent anywhere.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 2. Record headers
// ---------------------------------------------------------------------------

export interface ParsedHeader {
  key: string;
  /** Raw bytes, so a binary header can be reported as binary. */
  value: Uint8Array;
  /** How the value was written in the input. */
  form: "text" | "hex" | "base64" | "null";
}

const HEX_VALUE = /^0x([0-9a-f]+)$/i;

const fromHex = (hex: string): Uint8Array => {
  const even = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(even.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(even.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * Headers from a pasted dump.
 *
 * Duplicate keys are kept rather than collapsed, because Kafka headers are a list
 * and not a map: the same key may legally appear many times, and losing that here
 * would hide the most useful finding this tool has.
 */
export function parseRecordHeaders(src: string): ParsedHeader[] {
  const trimmed = src.trim();

  // A JSON array of {key, value} is what several clients print.
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        const out: ParsedHeader[] = [];
        for (const entry of parsed) {
          if (entry === null || typeof entry !== "object") continue;
          const record = entry as Record<string, unknown>;
          const key = typeof record.key === "string" ? record.key : null;
          if (key === null) continue;
          const value = record.value;
          if (value === null || value === undefined) {
            out.push({ key, value: new Uint8Array(0), form: "null" });
          } else if (typeof value === "string") {
            const hex = HEX_VALUE.exec(value);
            out.push(
              hex === null
                ? { key, value: utf8(value), form: "text" }
                : { key, value: fromHex(hex[1]), form: "hex" },
            );
          } else {
            out.push({ key, value: utf8(String(value)), form: "text" });
          }
        }
        return out;
      }
    } catch {
      // Fall through to line parsing, which is a reasonable reading of a
      // truncated JSON paste.
    }
  }

  const out: ParsedHeader[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    // First separator wins, because a header value very often contains one: a
    // traceparent is full of dashes and a Connect DLQ header holds a stack trace.
    const at = text.search(/[=:]/);
    if (at === -1) {
      out.push({ key: text, value: new Uint8Array(0), form: "null" });
      continue;
    }
    const key = text.slice(0, at).trim();
    const rest = text.slice(at + 1).trim();
    if (key === "") continue;
    if (rest === "" || rest === "null") {
      out.push({ key, value: new Uint8Array(0), form: rest === "null" ? "null" : "text" });
      continue;
    }
    const hex = HEX_VALUE.exec(rest);
    out.push(hex === null ? { key, value: utf8(rest), form: "text" } : { key, value: fromHex(hex[1]), form: "hex" });
  }
  return out;
}

/** Headers whose meaning is worth naming, and where they come from. */
const KNOWN_HEADERS: Array<[RegExp, string]> = [
  [/^__connect\.errors\.topic$/, "Kafka Connect dead letter queue: the original topic"],
  [/^__connect\.errors\.partition$/, "Connect DLQ: the original partition"],
  [/^__connect\.errors\.offset$/, "Connect DLQ: the original offset"],
  [/^__connect\.errors\.connector\.name$/, "Connect DLQ: the connector that failed"],
  [/^__connect\.errors\.task\.id$/, "Connect DLQ: the task that failed"],
  [/^__connect\.errors\.stage$/, "Connect DLQ: which stage failed, e.g. VALUE_CONVERTER"],
  [/^__connect\.errors\.class\.name$/, "Connect DLQ: the class of the failing stage"],
  [/^__connect\.errors\.exception\.class\.name$/, "Connect DLQ: the exception type"],
  [/^__connect\.errors\.exception\.message$/, "Connect DLQ: the exception message"],
  [/^__connect\.errors\.exception\.stacktrace$/, "Connect DLQ: the stack trace, often the largest header on the record"],
  [/^traceparent$/, "W3C Trace Context: the trace and span this record belongs to"],
  [/^tracestate$/, "W3C Trace Context: vendor state"],
  [/^b3$/, "B3 single-header tracing, from Zipkin and Brave"],
  [/^X-B3-/i, "B3 multi-header tracing"],
  [/^__TypeId__$/, "Spring Kafka: the Java class to deserialize into"],
  [/^spring_json_header_types$/, "Spring Kafka: the types of the other headers"],
  [/^kafka_dlt-/, "Spring Kafka dead letter topic metadata"],
  [/^kafka_/, "Spring Kafka message header"],
  [/^__debezium/, "Debezium internal header"],
  [/^ce_/, "CloudEvents in binary content mode"],
  [/^content-type$/i, "Content type, often set by a CloudEvents or HTTP bridge"],
];

/** The bytes a header costs on the wire, including the two varint lengths. */
const varintSize = (value: number): number => {
  // Kafka writes header key and value lengths as zig-zag varints. Anything under
  // 64 fits in one byte, which is why small headers are cheap and many small
  // headers are not.
  let remaining = (value << 1) ^ (value >> 31);
  let bytes = 1;
  while ((remaining & ~0x7f) !== 0) {
    remaining >>>= 7;
    bytes += 1;
  }
  return bytes;
};

export const headerWireBytes = (header: ParsedHeader): number => {
  const keyBytes = utf8(header.key).length;
  const valueLength = header.form === "null" ? -1 : header.value.length;
  return varintSize(keyBytes) + keyBytes + varintSize(valueLength) + Math.max(0, header.value.length);
};

const printable = (bytes: Uint8Array): string | null => {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // The replacement character means the bytes were not valid UTF-8, and a control
  // character means they are not text even if they decoded.
  if (text.includes("�")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) return null;
  return text;
};

const hexOf = (bytes: Uint8Array, limit = 32): string => {
  const shown = Array.from(bytes.slice(0, limit))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(" ");
  return bytes.length > limit ? `${shown} ... (${bytes.length} bytes)` : shown;
};

export interface HeaderInput {
  src: string;
  /** `max.message.bytes` for the topic, so the header overhead has a scale. */
  maxMessageBytes: number;
}

export function analyzeRecordHeaders(input: HeaderInput): AnalysisResult {
  const headers = parseRecordHeaders(input.src);

  if (headers.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No headers found",
        detail:
          "Paste headers as key=value or key: value lines, one per line, or as a JSON array of objects with key and value. A value written as 0x followed by hex digits is read as bytes.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];
  const totalBytes = headers.reduce((sum, h) => sum + headerWireBytes(h), 0);

  const keyWidth = Math.min(44, Math.max(3, ...headers.map((h) => h.key.length)));

  lines.push(`${headers.length} header${headers.length === 1 ? "" : "s"}, ${totalBytes} bytes on the wire`);
  lines.push("=".repeat(48));
  lines.push("");

  for (const [i, header] of headers.entries()) {
    const shownKey = header.key.length > keyWidth ? `${header.key.slice(0, keyWidth - 3)}...` : header.key;
    const text = printable(header.value);
    const wire = headerWireBytes(header);

    lines.push(`${String(i + 1).padStart(2)}. ${shownKey.padEnd(keyWidth)}  ${wire} bytes`);
    if (header.form === "null") {
      lines.push(`    value: null (a header with no value, which is legal and not the same as empty)`);
    } else if (header.value.length === 0) {
      lines.push(`    value: empty, zero bytes`);
    } else if (text === null) {
      lines.push(`    value: binary, ${header.value.length} bytes`);
      lines.push(`    hex:   ${hexOf(header.value)}`);
    } else {
      const oneLine = text.replace(/\r?\n/g, " ");
      lines.push(`    value: ${oneLine.length > 120 ? `${oneLine.slice(0, 117)}...` : oneLine}`);
    }

    const known = KNOWN_HEADERS.find(([pattern]) => pattern.test(header.key));
    if (known !== undefined) lines.push(`    means: ${known[1]}`);
    lines.push("");
  }

  // --- findings ---

  // Duplicate keys are the headline. Headers are a list in Kafka, so this is
  // legal, and every client resolves it differently.
  const byKey = new Map<string, number>();
  for (const header of headers) byKey.set(header.key, (byKey.get(header.key) ?? 0) + 1);
  const duplicated = [...byKey.entries()].filter(([, count]) => count > 1);
  if (duplicated.length > 0) {
    findings.push({
      id: "KHDR_DUPLICATE_KEY",
      severity: "high",
      lens: "validity",
      title: `${duplicated.length} header key${duplicated.length === 1 ? " appears" : "s appear"} more than once: ${duplicated.map(([k, c]) => `${k} x${c}`).join(", ")}`,
      resource: duplicated[0][0],
      detail:
        "Kafka headers are an ordered list rather than a map, so this is legal and the broker stores every copy. What reads them disagrees: the Java client's Headers.lastHeader returns the last, headers(key) returns all of them, and plenty of application code takes the first entry it finds. The same record then means two different things depending on which library reads it.",
      fix: "Decide which one is authoritative and remove the rest at the producer. If you need multiple values, make that explicit in the value rather than by repeating the key.",
    });
  }

  // Deliberately the same set the fix recommends, rather than only non-ASCII. A
  // space is legal in Kafka and awkward everywhere else, and the first version of
  // this rule described spaces as a problem while not detecting them.
  const AWKWARD_KEY = /[^A-Za-z0-9._-]/;
  const oddKeys = headers.filter((h) => AWKWARD_KEY.test(h.key));
  if (oddKeys.length > 0) {
    findings.push({
      id: "KHDR_ODD_KEY",
      severity: "medium",
      lens: "validity",
      title: `${oddKeys.length} header key${oddKeys.length === 1 ? " uses" : "s use"} characters outside letters, digits, dot, dash and underscore`,
      resource: oddKeys[0].key,
      detail:
        "Kafka stores a header key as UTF-8 bytes and restricts nothing, so this works. It breaks tooling rather than Kafka: a key with a space, a colon, a control character or a non-ASCII letter is awkward to match in kcat, in a Connect SMT predicate and in most header filters, and a key containing the separator your own tooling splits on is worse than awkward.",
      fix: "Keep keys to ASCII letters, digits, dots, dashes and underscores.",
    });
  }

  if (input.maxMessageBytes > 0 && totalBytes > input.maxMessageBytes * 0.1) {
    findings.push({
      id: "KHDR_LARGE_OVERHEAD",
      severity: totalBytes > input.maxMessageBytes ? "critical" : "medium",
      lens: "cost",
      title:
        totalBytes > input.maxMessageBytes
          ? `Headers alone are ${totalBytes} bytes, over max.message.bytes of ${input.maxMessageBytes}`
          : `Headers are ${totalBytes} bytes, ${((totalBytes / input.maxMessageBytes) * 100).toFixed(0)}% of max.message.bytes`,
      resource: "headers",
      detail:
        "Header bytes count toward the record size the broker checks against max.message.bytes, and toward what you store and replicate. They are also poorly compressed relative to a payload, because each one is short and distinct. A Connect dead letter queue record carrying a full stack trace as a header is the usual way this gets large.",
      fix:
        totalBytes > input.maxMessageBytes
          ? "The produce will be rejected with RecordTooLargeException. Drop or shorten the largest headers, or raise both max.message.bytes on the topic and message.max.bytes on the broker."
          : "Consider whether the largest header needs to travel with every record.",
    });
  }

  const stacktrace = headers.find((h) => /stacktrace$/i.test(h.key));
  if (stacktrace !== undefined && stacktrace.value.length > 1024) {
    findings.push({
      id: "KHDR_STACKTRACE",
      severity: "medium",
      lens: "cost",
      title: `A stack trace header is ${stacktrace.value.length} bytes`,
      resource: stacktrace.key,
      detail:
        "Connect writes the full stack trace into a header on every dead letter record when errors.deadletterqueue.context.headers.enable is true. That is the right setting, because without it a dead letter record has no diagnosis, but on a high-volume failure it makes the DLQ topic much larger than the topic it came from.",
      fix: "Keep the header and give the dead letter topic a short retention. It is a diagnostic buffer rather than a store.",
    });
  }

  const nulls = headers.filter((h) => h.form === "null");
  if (nulls.length > 0) {
    findings.push({
      id: "KHDR_NULL_VALUE",
      severity: "info",
      lens: "validity",
      title: `${nulls.length} header${nulls.length === 1 ? " has" : "s have"} a null value`,
      resource: nulls[0].key,
      detail:
        "A null header value is legal in Kafka and is distinct from an empty one: the wire format writes a length of -1 rather than 0. Some deserializers treat the two the same and some throw on null, so a header used as a flag by its presence is safer than one whose value is null.",
      fix: "Nothing to change unless a consumer is failing on it.",
    });
  }

  const known = headers.filter((h) => KNOWN_HEADERS.some(([p]) => p.test(h.key)));
  if (known.length > 0) {
    findings.push({
      id: "KHDR_RECOGNISED",
      severity: "info",
      lens: "validity",
      title: `${known.length} of ${headers.length} header${headers.length === 1 ? "" : "s"} recognised`,
      resource: "headers",
      detail: `Named above where the origin is known: ${known
        .slice(0, 5)
        .map((h) => h.key)
        .join(", ")}${known.length > 5 ? `, and ${known.length - 5} more` : ""}. The rest are yours or come from a library this page does not know, which is not a problem.`,
      fix: "Nothing to do.",
    });
  }

  const serious = findings.filter((f) => f.severity !== "info");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${headers.length} header${headers.length === 1 ? "" : "s"}, ${totalBytes} bytes on the wire`,
      detail:
        serious.length === 0
          ? "Every header decoded, no duplicate keys, and the total is a reasonable share of the record. Header bytes count toward max.message.bytes and toward what you store and replicate."
          : "The bytes figure includes the varint lengths Kafka writes for each key and value, so it is what the record actually costs rather than the sum of the strings.",
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Headers, in order",
    formattedNote:
      "Order is preserved because Kafka preserves it, and duplicate keys are shown separately rather than merged, because Kafka headers are a list and not a map. A value that is not valid UTF-8 is shown as hex rather than guessed at.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 3. Topic regex subscription
// ---------------------------------------------------------------------------

/**
 * Constructs `java.util.regex.Pattern` supports that JavaScript does not, or reads
 * differently. Each one either throws in JS or silently means something else, and
 * the second kind is what makes this tool worth having: a pattern that works in
 * both languages and matches different topics is undetectable without a list.
 */
const JAVA_ONLY: Array<{ pattern: RegExp; label: string; silent: boolean; detail: string }> = [
  {
    pattern: /\[[^\]]*&&/,
    label: "character class intersection, [a-z&&[^m]]",
    silent: true,
    detail:
      "Java intersects the two classes. JavaScript has no such syntax and reads && as two literal ampersands inside the class, so the pattern still compiles and matches a different set of topics.",
  },
  {
    pattern: /\\Q|\\E/,
    label: "literal quoting, \\Q ... \\E",
    silent: true,
    detail:
      "Java treats everything between them as literal text. JavaScript reads \\Q as an escaped Q, which is just Q, so every metacharacter inside the block keeps its meaning.",
  },
  {
    pattern: /[*+?}]\+/,
    label: "possessive quantifier, a*+ or a++",
    silent: false,
    detail:
      "Java's possessive quantifiers never give back what they matched. JavaScript has no equivalent and rejects the pattern, so this cannot be evaluated here at all.",
  },
  {
    pattern: /\(\?>/,
    label: "atomic group, (?>...)",
    silent: false,
    detail:
      "Java supports atomic grouping. Most JavaScript engines do not, so the pattern fails to compile here.",
  },
  {
    pattern: /\\[Az]|\\Z/,
    label: "input boundary, \\A \\z or \\Z",
    silent: false,
    detail:
      "Java's absolute input anchors. JavaScript has no \\A or \\z and reads \\Z as a literal Z, which silently changes the pattern. Kafka matches the whole topic name anyway, so these are unnecessary as well as unportable.",
  },
  {
    pattern: /\\v/,
    label: "\\v",
    silent: true,
    detail:
      "In Java 8 and later \\v is a class of vertical whitespace characters. In JavaScript \\v is exactly one character, the vertical tab U+000B. Both compile and they match different things, which is the most easily missed difference on this list.",
  },
  {
    pattern: /\\h|\\H/,
    label: "\\h or \\H",
    silent: true,
    detail:
      "Java's horizontal whitespace classes. JavaScript reads \\h as a literal h, so the pattern compiles and matches the letter instead.",
  },
  {
    pattern: /\\p\{(?!L|Lu|Ll|N|Nd|P|S|Z|C|Alpha|Digit|Alnum|Punct|Space|Upper|Lower|ASCII)/,
    label: "\\p{...} with a Java-specific property name",
    silent: true,
    detail:
      "Java and JavaScript both have \\p{...} but their property names only partly overlap, and JavaScript needs the u flag for it to mean anything at all. Without that flag \\p is a literal p.",
  },
  {
    pattern: /\(\?<[=!]/,
    label: "lookbehind",
    silent: false,
    detail:
      "Both support it in current versions, but older JavaScript engines do not, so a pattern relying on it may work in your browser and not in an older one. Kafka itself is unaffected: it uses Java's engine.",
  },
];

export interface RegexInput {
  pattern: string;
  topics: string[];
}

export function analyzeTopicRegex(input: RegexInput): AnalysisResult {
  const pattern = input.pattern.trim();

  if (pattern === "") {
    return {
      verdict: {
        ok: false,
        title: "No pattern",
        detail:
          "Enter the pattern you pass to subscribe(Pattern.compile(...)), and a list of topic names to test it against. Kafka uses java.util.regex, so the differences from JavaScript are reported rather than glossed over.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const divergences = JAVA_ONLY.filter((entry) => entry.pattern.test(pattern));
  const blocking = divergences.filter((d) => !d.silent);

  let compiled: RegExp | null = null;
  let compileError = "";
  try {
    // Anchored, because Kafka calls Matcher.matches(), which requires the whole
    // topic name to match. Using an unanchored test here would report topics as
    // matching that Kafka would not subscribe to, which is the single most common
    // misunderstanding of pattern subscription.
    compiled = new RegExp(`^(?:${pattern})$`);
  } catch (error) {
    compileError = error instanceof Error ? error.message : String(error);
  }

  const lines: string[] = [];
  lines.push(`Pattern:  ${pattern}`);
  lines.push(`Matched as: ^(?:${pattern})$   because Kafka calls Matcher.matches()`);
  lines.push("");

  const matched: string[] = [];
  const missed: string[] = [];

  if (compiled !== null) {
    const width = Math.max(5, ...input.topics.map((t) => t.length));
    lines.push(`${"Topic".padEnd(width)}  Subscribed`);
    lines.push(`${"-".repeat(width)}  ----------`);
    for (const topic of input.topics) {
      const hit = compiled.test(topic);
      (hit ? matched : missed).push(topic);
      lines.push(`${topic.padEnd(width)}  ${hit ? "yes" : "no"}`);
    }
    if (input.topics.length === 0) {
      lines.push("(no topics given, so only the pattern was checked)");
    }
  } else {
    lines.push(`This pattern does not compile in JavaScript: ${compileError}`);
    lines.push("Java may still accept it, so the topic list could not be evaluated here.");
  }

  // Kafka's whole-match rule, demonstrated where it bites. A substring match that
  // is not a full match is the case people expect to work and it does not.
  if (compiled !== null && missed.length > 0) {
    let unanchored: RegExp | null = null;
    try {
      unanchored = new RegExp(pattern);
    } catch {
      unanchored = null;
    }
    const partial = unanchored === null ? [] : missed.filter((t) => unanchored.test(t));
    if (partial.length > 0) {
      findings.push({
        id: "KREGEX_NOT_FULL_MATCH",
        severity: "high",
        lens: "validity",
        title: `${partial.length} topic${partial.length === 1 ? "" : "s"} contain the pattern but are not matched by it: ${partial.slice(0, 5).join(", ")}${partial.length > 5 ? ", and more" : ""}`,
        resource: pattern,
        detail:
          "Kafka calls Matcher.matches(), which requires the pattern to match the entire topic name. A pattern of orders does not subscribe to orders-v2, and there is no error: the consumer simply joins with fewer partitions than expected and reads nothing from the topics you meant to include.",
        fix: `Add what you are missing explicitly, for example ${pattern}.* rather than ${pattern}, and re-test here.`,
      });
    }
  }

  for (const divergence of divergences) {
    findings.push({
      id: divergence.silent ? "KREGEX_SILENT_DIFFERENCE" : "KREGEX_UNSUPPORTED",
      severity: divergence.silent ? "high" : "medium",
      lens: "validity",
      title: divergence.silent
        ? `${divergence.label} means something different in Java and in JavaScript`
        : `${divergence.label} is Java-only, so the result above is not reliable`,
      resource: pattern,
      detail: divergence.detail,
      fix: divergence.silent
        ? "The table above was produced by JavaScript's engine, so treat it as wrong for this construct. Rewrite the pattern using syntax both engines share, then the table means something."
        : "Rewrite using syntax JavaScript also supports if you want to test it here. Kafka itself will accept it.",
    });
  }

  if (compiled === null) {
    findings.push({
      id: "KREGEX_UNCOMPILABLE",
      severity: "high",
      lens: "validity",
      title: "This pattern does not compile in JavaScript, so no topics could be tested",
      resource: pattern,
      detail: `The engine reported: ${compileError}. Java's regex syntax is a superset in places, so the pattern may be valid for Kafka and simply untestable in a browser.`,
      fix: "Rewrite it in syntax both engines accept, or test it against a real cluster.",
    });
  }

  if (matched.length === 0 && input.topics.length > 0 && compiled !== null) {
    findings.push({
      id: "KREGEX_MATCHES_NOTHING",
      severity: "high",
      lens: "reliability",
      title: "The pattern matches none of these topics",
      resource: pattern,
      detail:
        "A pattern subscription that matches nothing is not an error in Kafka. The consumer joins the group, is assigned no partitions, polls successfully and returns no records forever, which looks exactly like an upstream that has gone quiet.",
      fix: "Check the anchoring first: Kafka matches the whole name, so a prefix needs an explicit .* on the end.",
    });
  }

  if (/^\.\*$|^\.\+$/.test(pattern)) {
    findings.push({
      id: "KREGEX_MATCHES_EVERYTHING",
      severity: "medium",
      lens: "reliability",
      title: "This pattern subscribes to every topic in the cluster",
      resource: pattern,
      detail:
        "That includes internal topics such as __consumer_offsets and __transaction_state unless exclude.internal.topics is left at its default of true, and it includes every topic created in future. A new unrelated topic then rebalances this group, and a large cluster can assign far more partitions than the group can handle.",
      fix: "Narrow the pattern to a prefix you control, for example orders\\..* rather than .*",
    });
  }

  if (pattern.startsWith("__")) {
    findings.push({
      id: "KREGEX_INTERNAL",
      severity: "medium",
      lens: "reliability",
      title: "This pattern targets internal topics",
      resource: pattern,
      detail:
        "exclude.internal.topics defaults to true, so a pattern subscription will not see __consumer_offsets or __transaction_state at all. Reading them directly is possible with that setting turned off and is rarely what you want, since the formats are internal and change between releases.",
      fix: "If you are trying to inspect offsets, kafka-consumer-groups gives you the same information through the protocol.",
    });
  }

  findings.push({
    id: "KREGEX_METADATA_DELAY",
    severity: "info",
    lens: "reliability",
    title: "A new matching topic is picked up on the next metadata refresh, not immediately",
    resource: pattern,
    detail:
      "The consumer re-evaluates the pattern when it refreshes metadata, which is metadata.max.age.ms and defaults to five minutes. So a topic created now can take that long to be subscribed, and the delay looks like a broken subscription if you are watching for it.",
    fix: "Lower metadata.max.age.ms if you need topics picked up faster, knowing it costs more metadata requests.",
  });

  const serious = findings.filter((f) => f.severity !== "info");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        compiled === null
          ? "Pattern could not be evaluated here"
          : `${matched.length} of ${input.topics.length} topic${input.topics.length === 1 ? "" : "s"} would be subscribed`,
      detail:
        blocking.length > 0
          ? "This pattern uses Java syntax JavaScript does not share, so the table is not a reliable answer. The differences are listed below rather than hidden."
          : serious.length === 0
            ? "Evaluated as a whole-name match, which is what Kafka does. Nothing in the pattern reads differently between Java and JavaScript."
            : "Evaluated with JavaScript's regex engine as a whole-name match. Where Java would differ, it is reported below.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Subscription result",
    formattedNote:
      "Kafka calls Matcher.matches(), so the pattern is anchored at both ends before testing. This runs JavaScript's engine, not Java's, and any construct where the two differ is reported as a finding rather than quietly assumed equivalent.",
    formattedApply: false,
  };
}

// ---------------------------------------------------------------------------
// 4. ACL bindings
// ---------------------------------------------------------------------------

export interface AclBinding {
  principal: string;
  host: string;
  operation: string;
  permission: "ALLOW" | "DENY";
  resourceType: string;
  resourceName: string;
  patternType: "LITERAL" | "PREFIXED" | "MATCH" | "ANY";
}

const RESOURCE_LINE =
  /resourceType=([A-Z_]+),\s*name=(.*?),\s*patternType=([A-Z_]+)/i;
const ENTRY_LINE =
  /principal=([^,]+),\s*host=([^,]+),\s*operation=([A-Z_]+),\s*permissionType=([A-Z]+)/i;

/**
 * Bindings from `kafka-acls --list` output, or from a simple one-per-line form.
 *
 * The CLI prints a resource header followed by indented entries, so the current
 * resource is carried between lines. The simple form exists because the CLI output
 * is awkward to paste out of a terminal that has wrapped it.
 */
export function parseAclBindings(src: string): { bindings: AclBinding[]; unparsed: string[] } {
  const bindings: AclBinding[] = [];
  const unparsed: string[] = [];
  let current: { type: string; name: string; pattern: string } | null = null;

  for (const line of src.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;

    const resource = RESOURCE_LINE.exec(text);
    if (resource !== null) {
      current = { type: resource[1].toUpperCase(), name: resource[2].trim(), pattern: resource[3].toUpperCase() };
      // A resource line can also carry an entry on the same line in some versions.
      if (!ENTRY_LINE.test(text)) continue;
    }

    const entry = ENTRY_LINE.exec(text);
    if (entry !== null && current !== null) {
      bindings.push({
        principal: entry[1].trim(),
        host: entry[2].trim(),
        operation: entry[3].toUpperCase(),
        permission: entry[4].toUpperCase() === "DENY" ? "DENY" : "ALLOW",
        resourceType: current.type,
        resourceName: current.name,
        patternType: (current.pattern as AclBinding["patternType"]) ?? "LITERAL",
      });
      continue;
    }

    // The simple form: `User:app ALLOW READ TOPIC:orders` with an optional
    // trailing `PREFIXED` and an optional `host=...`.
    const simple =
      /^(\S+)\s+(ALLOW|DENY)\s+([A-Z_]+)\s+([A-Z_]+):(\S+)(?:\s+(LITERAL|PREFIXED))?(?:\s+host=(\S+))?$/i.exec(text);
    if (simple !== null) {
      bindings.push({
        principal: simple[1],
        host: simple[7] ?? "*",
        operation: simple[3].toUpperCase(),
        permission: simple[2].toUpperCase() === "DENY" ? "DENY" : "ALLOW",
        resourceType: simple[4].toUpperCase(),
        resourceName: simple[5],
        patternType: (simple[6]?.toUpperCase() as AclBinding["patternType"]) ?? "LITERAL",
      });
      continue;
    }

    if (entry === null && resource === null) unparsed.push(text);
  }

  return { bindings, unparsed };
}

/** What a working consumer needs, and what a working producer needs. */
const CONSUMER_NEEDS: Array<[string, string]> = [
  ["TOPIC", "READ"],
  ["GROUP", "READ"],
];

export interface AclInput {
  src: string;
  /** 3.0 and later imply IDEMPOTENT_WRITE from WRITE, which changes the advice. */
  version: string;
}

export function analyzeKafkaAcls(input: AclInput): AnalysisResult {
  const { bindings, unparsed } = parseAclBindings(input.src);

  if (bindings.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No ACL bindings found",
        detail:
          "Paste the output of kafka-acls --list, or one binding per line as `User:app ALLOW READ TOPIC:orders`, with an optional PREFIXED at the end.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];

  const principals = [...new Set(bindings.map((b) => b.principal))].sort();
  const resources = [
    ...new Set(bindings.map((b) => `${b.resourceType}:${b.resourceName}${b.patternType === "PREFIXED" ? "*" : ""}`)),
  ].sort();

  // The matrix is the product: a principal against a resource, with the
  // operations it is allowed and denied. Denials are shown separately because in
  // Kafka a DENY beats any ALLOW, so merging them would misstate the result.
  const cell = new Map<string, { allow: Set<string>; deny: Set<string> }>();
  for (const b of bindings) {
    const key = `${b.principal}\u0000${b.resourceType}:${b.resourceName}${b.patternType === "PREFIXED" ? "*" : ""}`;
    const entry = cell.get(key) ?? { allow: new Set<string>(), deny: new Set<string>() };
    (b.permission === "DENY" ? entry.deny : entry.allow).add(b.operation);
    cell.set(key, entry);
  }

  const principalWidth = Math.max(9, ...principals.map((p) => p.length));
  lines.push("Permission matrix");
  lines.push("=================");
  lines.push("");
  for (const resource of resources) {
    lines.push(resource);
    lines.push("-".repeat(resource.length));
    for (const principal of principals) {
      const entry = cell.get(`${principal}\u0000${resource}`);
      if (entry === undefined) continue;
      const allow = [...entry.allow].sort().join(", ");
      const deny = [...entry.deny].sort().join(", ");
      lines.push(
        `  ${principal.padEnd(principalWidth)}  ${allow === "" ? "-" : allow}${deny === "" ? "" : `   DENY: ${deny}`}`,
      );
    }
    lines.push("");
  }

  // --- findings ---

  const denies = bindings.filter((b) => b.permission === "DENY");
  if (denies.length > 0) {
    // A DENY that overlaps an ALLOW for the same principal and operation is the
    // one worth naming, because the ALLOW looks effective and is not.
    const shadowed = denies.filter((d) =>
      bindings.some(
        (a) =>
          a.permission === "ALLOW" &&
          a.principal === d.principal &&
          a.operation === d.operation &&
          a.resourceType === d.resourceType,
      ),
    );
    findings.push({
      id: "KACL_DENY_WINS",
      severity: shadowed.length > 0 ? "high" : "info",
      lens: "security",
      title:
        shadowed.length > 0
          ? `${shadowed.length} ALLOW binding${shadowed.length === 1 ? " is" : "s are"} overridden by a DENY on the same operation`
          : `${denies.length} DENY binding${denies.length === 1 ? "" : "s"}`,
      resource: denies[0].principal,
      detail:
        "Kafka's authorizer checks denials first: any matching DENY wins over every ALLOW, whatever the pattern specificity. So a broad DENY plus a narrow ALLOW does not carve out an exception, it just denies. Superusers listed in super.users bypass the authorizer entirely and are not affected by either.",
      fix:
        shadowed.length > 0
          ? "Remove the DENY and narrow the ALLOW instead, since a DENY cannot be overridden by a more specific ALLOW."
          : "Nothing to change. Worth knowing that these cannot be carved out with an ALLOW.",
    });
  }

  const wildcardPrincipals = bindings.filter((b) => b.principal === "User:*" || b.principal === "*");
  if (wildcardPrincipals.length > 0) {
    findings.push({
      id: "KACL_WILDCARD_PRINCIPAL",
      severity: "critical",
      lens: "security",
      title: `${wildcardPrincipals.length} binding${wildcardPrincipals.length === 1 ? "" : "s"} grant to every authenticated principal`,
      resource: wildcardPrincipals[0].principal,
      detail: `User:* means any principal that authenticated, whatever its identity, on operations ${[...new Set(wildcardPrincipals.map((b) => b.operation))].join(", ")}. Authentication then establishes only that someone holds a valid credential, not that they should have this access, which is most of the value of having ACLs at all.`,
      fix: "Enumerate the principals that need it. If the list is genuinely open-ended, that is a sign the resource needs splitting rather than a wildcard.",
    });
  }

  const wildcardResources = bindings.filter((b) => b.resourceName === "*");
  if (wildcardResources.length > 0) {
    findings.push({
      id: "KACL_WILDCARD_RESOURCE",
      severity: "high",
      lens: "security",
      title: `${wildcardResources.length} binding${wildcardResources.length === 1 ? "" : "s"} cover every resource of their type`,
      resource: `${wildcardResources[0].resourceType}:*`,
      detail:
        "A literal name of * matches every resource of that type, including topics that do not exist yet. Combined with a CREATE grant it means the principal can also read or write whatever it creates, and nobody reviews a topic into existence.",
      fix: "Use a PREFIXED pattern over a namespace you control, for example a prefix of orders. rather than a literal *. That keeps future topics in scope without covering someone else's.",
    });
  }

  const hostRestricted = bindings.filter((b) => b.host !== "*");
  if (hostRestricted.length === 0) {
    findings.push({
      id: "KACL_NO_HOST_RESTRICTION",
      severity: "info",
      lens: "security",
      title: "Every binding applies from any host",
      resource: "host=*",
      detail:
        "That is the normal setting and usually the right one: in a container platform the source address is an implementation detail that changes on every deploy, so pinning it makes ACLs fragile without making them meaningfully tighter.",
      fix: "Nothing to change unless you have a genuinely fixed set of client addresses.",
    });
  }

  // The classic incomplete consumer: READ on the topic and nothing on the group.
  const readTopics = bindings.filter(
    (b) => b.permission === "ALLOW" && b.resourceType === "TOPIC" && b.operation === "READ",
  );
  for (const grant of readTopics) {
    const hasGroup = bindings.some(
      (b) =>
        b.permission === "ALLOW" &&
        b.principal === grant.principal &&
        b.resourceType === "GROUP" &&
        (b.operation === "READ" || b.operation === "ALL"),
    );
    if (!hasGroup) {
      findings.push({
        id: "KACL_CONSUMER_NO_GROUP",
        severity: "high",
        lens: "reliability",
        title: `${grant.principal} can read ${grant.resourceType.toLowerCase()} ${grant.resourceName} but has no GROUP grant`,
        resource: grant.principal,
        detail:
          "A consumer group needs READ on the group as well as on the topic: joining the group, committing offsets and fetching committed offsets are all authorized against the GROUP resource. Without it the consumer fails with GroupAuthorizationException at the first poll, having already authenticated successfully, which makes it look like a topic permission problem.",
        fix: `Add a GROUP READ binding for ${grant.principal}. A PREFIXED group pattern is usual, since group ids often carry an environment or instance suffix.`,
      });
      break;
    }
  }

  // A transactional producer needs the TransactionalId resource, and this is the
  // grant most often missing because everything works without it until you turn
  // transactions on.
  const writeTopics = bindings.filter(
    (b) => b.permission === "ALLOW" && b.resourceType === "TOPIC" && b.operation === "WRITE",
  );
  const hasTxnId = bindings.some((b) => b.resourceType === "TRANSACTIONAL_ID");
  if (writeTopics.length > 0 && !hasTxnId) {
    findings.push({
      id: "KACL_NO_TXN_ID",
      severity: "info",
      lens: "reliability",
      title: "No TRANSACTIONAL_ID binding, so no principal here can use transactions",
      resource: "TRANSACTIONAL_ID",
      detail:
        "A transactional producer needs WRITE and DESCRIBE on the TransactionalId resource in addition to its topic grants. Nothing fails until transactional.id is set, at which point initTransactions() throws TransactionalIdAuthorizationException, so this is usually discovered during the change that enables exactly-once rather than before it.",
      fix: "If exactly-once is planned, add the TransactionalId grants alongside the topic ones now.",
    });
  }

  // IDEMPOTENT_WRITE, whose requirement changed in 3.0.
  const major = Number(input.version.split(".")[0]);
  const idempotent = bindings.some((b) => b.operation === "IDEMPOTENT_WRITE");
  if (writeTopics.length > 0 && !idempotent && Number.isFinite(major) && major < 3) {
    findings.push({
      id: "KACL_NO_IDEMPOTENT_WRITE",
      severity: "high",
      lens: "reliability",
      title: `On Kafka ${input.version} an idempotent producer needs IDEMPOTENT_WRITE on the cluster`,
      resource: "CLUSTER",
      detail:
        "Before 3.0, enable.idempotence=true required a separate IDEMPOTENT_WRITE grant on the CLUSTER resource, and without it the producer fails with ClusterAuthorizationException. From 3.0 onward WRITE on any topic implies it, which is why this requirement is easy to miss on an older cluster after reading current documentation.",
      fix: "Add IDEMPOTENT_WRITE on CLUSTER for the producing principals, or leave enable.idempotence off until the brokers are on 3.0 or later.",
    });
  } else if (idempotent && Number.isFinite(major) && major >= 3) {
    findings.push({
      id: "KACL_IDEMPOTENT_WRITE_REDUNDANT",
      severity: "low",
      lens: "security",
      title: `IDEMPOTENT_WRITE on CLUSTER is no longer needed on Kafka ${input.version}`,
      resource: "CLUSTER",
      detail:
        "From 3.0, WRITE on any topic implies IDEMPOTENT_WRITE, so this grant adds nothing. It is not dangerous, but a cluster-scoped grant that does nothing is worth removing while you know why it was there.",
      fix: "Remove it once every broker is on 3.0 or later.",
    });
  }

  const createGrants = bindings.filter((b) => b.permission === "ALLOW" && b.operation === "CREATE");
  if (createGrants.length > 0) {
    findings.push({
      id: "KACL_CREATE_GRANT",
      severity: "medium",
      lens: "security",
      title: `${createGrants.length} principal grant${createGrants.length === 1 ? "" : "s"} CREATE`,
      resource: createGrants[0].principal,
      detail:
        "CREATE on a topic pattern or on the cluster lets a client bring topics into existence with whatever partition count and replication factor the broker defaults give them, which is where a topic with replication factor 1 in production usually comes from. auto.create.topics.enable makes it happen without any explicit request at all.",
      fix: "Prefer creating topics through a reviewed path and turning auto.create.topics.enable off on the brokers. Where CREATE is genuinely needed, keep it inside a PREFIXED pattern.",
    });
  }

  if (unparsed.length > 0) {
    findings.push({
      id: "KACL_UNPARSED",
      severity: "medium",
      lens: "validity",
      title: `${unparsed.length} line${unparsed.length === 1 ? "" : "s"} could not be read as an ACL binding`,
      resource: "input",
      detail: `Skipped rather than guessed at, because a binding read wrongly would put a grant in the matrix that does not exist. First one: ${unparsed[0].slice(0, 80)}`,
      fix: "Paste kafka-acls --list output unmodified, or use the simple form: User:app ALLOW READ TOPIC:orders",
    });
  }

  const serious = findings.filter((f) => f.severity !== "info" && f.severity !== "low");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${bindings.length} binding${bindings.length === 1 ? "" : "s"}, ${principals.length} principal${principals.length === 1 ? "" : "s"}, ${resources.length} resource${resources.length === 1 ? "" : "s"}`,
      detail:
        serious.length === 0
          ? "The matrix below is what the authorizer would allow, with denials listed separately because a DENY beats every ALLOW regardless of how specific the ALLOW is."
          : "Denials are shown separately from grants, because in Kafka a DENY wins over any ALLOW however specific, so merging them would misstate what the cluster actually permits.",
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Principals against resources",
    formattedNote:
      "A resource name ending in * is a PREFIXED pattern rather than a literal star. Superusers in super.users bypass the authorizer entirely and will not appear here at all, so an empty matrix does not mean nobody has access.",
    formattedApply: false,
  };
}
