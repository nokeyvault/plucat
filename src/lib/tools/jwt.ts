// JWT decoding and inspection.
//
// The single most misunderstood thing about a JWT is that it is not encrypted.
// It is three base64url segments joined by dots, and anyone holding the token
// can read every claim in it. That is exactly why this decodes in your own tab:
// pasting a live token into someone else's server hands them the token.
//
// What this deliberately does not do is verify the signature. Checking it
// properly means fetching the issuer's JWKS, which is a network request this
// site does not make. Verifying against a key pasted by hand is possible with
// WebCrypto and is left out rather than half-done, because a tool that says
// "signature valid" while checking it against a key the visitor supplied has
// answered a question nobody asked.

import type { AnalysisResult, Finding, Verdict } from "./findings";

interface Segment {
  /** UTF-8 text, or null when the segment is not valid base64url UTF-8. */
  text: string | null;
  bytes: number;
}

const decodeSegment = (segment: string): Segment => {
  const cleaned = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);

  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    // fatal:true so a segment that is not really UTF-8 is reported rather than
    // rendered as replacement characters that look like a decoding bug.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, bytes: bytes.length };
  } catch {
    return { text: null, bytes: 0 };
  }
};

/** Pretty-print without throwing on anything. */
const pretty = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const isoOf = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace(".000", "");

/** "in 3 hours" / "2 days ago", for the timestamp table. */
const relative = (seconds: number, now: number): string => {
  const delta = seconds * 1000 - now;
  const ahead = delta >= 0;
  const abs = Math.abs(delta);

  const units: Array<[string, number]> = [
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1000],
  ];

  for (const [name, ms] of units) {
    if (abs >= ms) {
      const n = Math.floor(abs / ms);
      const plural = n === 1 ? "" : "s";
      return ahead ? `in ${n} ${name}${plural}` : `${n} ${name}${plural} ago`;
    }
  }
  return "now";
};

/**
 * Claim names that should never appear in a JWT payload, because the payload
 * is readable by anyone holding the token. Matched on the key, not the value,
 * so this never has to look at what is actually in there.
 */
const SENSITIVE_KEY =
  /^(pass(word|wd)?|secret|api[_-]?key|private[_-]?key|client[_-]?secret|ssn|social[_-]?security|card([_-]?number)?|cvv|pin)$/i;

/** Keys that are ordinary but are still personal data sitting in plain sight. */
const PERSONAL_KEY = /^(email|phone|mobile|address|dob|birth(date|day)?|name)$/i;

const TIME_CLAIMS = ["iat", "nbf", "exp"] as const;

/** Registered claims worth naming, so the payload is not just a blob of keys. */
const CLAIM_MEANING: Record<string, string> = {
  iss: "issuer",
  sub: "subject",
  aud: "audience",
  exp: "expires at",
  nbf: "not valid before",
  iat: "issued at",
  jti: "token id",
};

const failure = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

export const analyzeJwt = (src: string): AnalysisResult => {
  const raw = src.trim();

  if (raw === "") {
    return failure(
      "Nothing to decode",
      "Paste a JWT. It looks like three chunks of base64 joined by dots, and usually starts with eyJ.",
    );
  }

  // Tolerate the whole Authorization header being pasted, which is what people
  // actually have on their clipboard.
  const token = raw.replace(/^bearer\s+/i, "").replace(/\s+/g, "");
  const parts = token.split(".");

  if (parts.length === 5) {
    return failure(
      "This is a JWE, not a JWT",
      "Five segments means JSON Web Encryption: the payload really is encrypted, and cannot be read without the decryption key. Nothing here can decode it, and no browser tool can.",
    );
  }

  if (parts.length !== 3) {
    return failure(
      `Not a JWT: ${parts.length} segment${parts.length === 1 ? "" : "s"}, expected 3`,
      parts.length < 3
        ? "A JWT is header.payload.signature. Fewer segments usually means the token was truncated in a log or a copy."
        : "More than three segments is not a JWT. Check whether something else was copied along with it.",
    );
  }

  const [headerPart, payloadPart, signaturePart] = parts;
  const headerSeg = decodeSegment(headerPart);
  const payloadSeg = decodeSegment(payloadPart);

  if (headerSeg.text === null) {
    return failure(
      "The header does not decode",
      "The first segment is not valid base64url. The token is corrupt, or what was pasted is not a JWT at all.",
    );
  }

  let header: Record<string, unknown>;
  try {
    header = JSON.parse(headerSeg.text) as Record<string, unknown>;
  } catch {
    return failure(
      "The header is not JSON",
      `It decoded to ${headerSeg.bytes} bytes, but not to a JSON object. A JWT header is always JSON.`,
    );
  }

  if (payloadSeg.text === null) {
    return failure(
      "The payload does not decode",
      "The header is fine but the second segment is not valid base64url, so the token has been damaged somewhere between issuing and here.",
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(payloadSeg.text) as Record<string, unknown>;
  } catch {
    return failure(
      "The payload is not JSON",
      `It decoded to ${payloadSeg.bytes} bytes of text, but not to a JSON object.`,
    );
  }

  const findings: Finding[] = [];
  const now = Date.now();
  const alg = typeof header.alg === "string" ? header.alg : "";

  // --- algorithm -----------------------------------------------------------

  if (alg.toLowerCase() === "none") {
    findings.push({
      id: "JWT_ALG_NONE",
      severity: "critical",
      lens: "security",
      title: "alg is none: this token is not signed at all",
      resource: "header.alg",
      detail:
        "Anyone can edit the payload and the token stays acceptable, because there is no signature to check. This is the classic JWT attack: take a real token, change sub or role, set alg to none, and send it back.",
      fix: "Reject alg: none at the verifier and pin the accepted algorithm explicitly rather than trusting the one named in the header.",
      evidence: pretty(header),
    });
  } else if (alg === "") {
    findings.push({
      id: "JWT_ALG_MISSING",
      severity: "high",
      lens: "validity",
      title: "The header has no alg",
      resource: "header",
      detail:
        "Every JWS header carries alg. Without it a verifier has to guess which algorithm to check against, and guessing is how algorithm-confusion bugs start.",
      fix: "Issue tokens with an explicit alg, and pin the expected value when verifying.",
    });
  }

  if (signaturePart === "" && alg.toLowerCase() !== "none") {
    findings.push({
      id: "JWT_NO_SIGNATURE",
      severity: "critical",
      lens: "security",
      title: `The signature is empty but alg says ${alg}`,
      resource: "signature",
      detail:
        "The header claims the token is signed, and there is nothing after the final dot. A verifier that does not treat an empty signature as a failure will accept anything.",
      fix: "Treat an empty signature as invalid. Check the issuer too, since it should never emit this.",
    });
  }

  if (typeof header.kid !== "string" && /^(RS|ES|PS)/.test(alg)) {
    findings.push({
      id: "JWT_NO_KID",
      severity: "low",
      lens: "reliability",
      title: "Asymmetric algorithm with no kid in the header",
      resource: "header",
      detail:
        "Without a key id the verifier cannot tell which key in the JWKS signed this, so key rotation means trying every published key or breaking every live token.",
      fix: "Include kid when issuing, so the signing key can be rotated without a flag day.",
    });
  }

  // --- time claims ---------------------------------------------------------

  const times = new Map<string, number>();
  for (const claim of TIME_CLAIMS) {
    const value = payload[claim];
    if (typeof value === "number" && Number.isFinite(value)) {
      times.set(claim, value);
    } else if (value !== undefined) {
      findings.push({
        id: "JWT_TIME_NOT_NUMERIC",
        severity: "medium",
        lens: "validity",
        title: `${claim} is not a number`,
        resource: `payload.${claim}`,
        detail:
          "RFC 7519 defines exp, nbf and iat as NumericDate: seconds since the Unix epoch, as a number. A string here is rejected by strict libraries and silently ignored by lax ones.",
        fix: `Emit ${claim} as a JSON number of seconds, not a string and not milliseconds.`,
        evidence: `"${claim}": ${pretty(value)}`,
      });
    }
  }

  // Milliseconds where seconds belong is common and puts every expiry in the
  // year 55000, which reads as "never expires" to a human skimming the output.
  for (const [claim, value] of times) {
    if (value > 100_000_000_000) {
      findings.push({
        id: "JWT_TIME_IN_MILLISECONDS",
        severity: "high",
        lens: "validity",
        title: `${claim} looks like milliseconds, not seconds`,
        resource: `payload.${claim}`,
        detail: `${value} as seconds is over a thousand years from now, which means it was almost certainly produced by Date.now() instead of Date.now() / 1000. An exp like this never expires.`,
        fix: "Divide by 1000 when issuing. NumericDate is seconds.",
      });
    }
  }

  const exp = times.get("exp");
  const nbf = times.get("nbf");
  const iat = times.get("iat");

  if (exp === undefined) {
    findings.push({
      id: "JWT_NO_EXPIRY",
      severity: "high",
      lens: "security",
      title: "No exp claim: this token never expires",
      resource: "payload",
      detail:
        "A token with no expiry stays valid until the signing key is rotated. If it leaks into a log, a browser history or a support ticket, it stays useful to whoever finds it, forever.",
      fix: "Set exp on every token. Minutes for an access token, and use a refresh token for anything longer.",
    });
  } else if (exp * 1000 < now) {
    findings.push({
      id: "JWT_EXPIRED",
      severity: "medium",
      lens: "validity",
      title: `Expired ${relative(exp, now)}`,
      resource: "payload.exp",
      detail: `exp is ${isoOf(exp)}, which has passed. A correct verifier rejects this token now, so a 401 from the API is the expected behaviour rather than a bug.`,
      fix: "Refresh the token. If it expired sooner than you expected, compare iat and exp below for the real lifetime.",
    });
  }

  if (nbf !== undefined && nbf * 1000 > now) {
    findings.push({
      id: "JWT_NOT_YET_VALID",
      severity: "high",
      lens: "validity",
      title: `Not valid until ${relative(nbf, now)}`,
      resource: "payload.nbf",
      detail: `nbf is ${isoOf(nbf)}, in the future, so a correct verifier rejects this token right now. Usually this is clock skew between the issuer and the verifier rather than an intentional delay.`,
      fix: "Check the clocks on both machines. Most libraries allow a small leeway for exactly this.",
    });
  }

  if (iat !== undefined && iat * 1000 > now + 60_000) {
    findings.push({
      id: "JWT_ISSUED_IN_FUTURE",
      severity: "medium",
      lens: "reliability",
      title: "Issued in the future",
      resource: "payload.iat",
      detail: `iat is ${isoOf(iat)}, which is ahead of this machine's clock. One of the two is wrong, and token lifetimes computed from iat will be wrong with it.`,
      fix: "Sync the clocks. NTP on the issuer is the usual fix.",
    });
  }

  if (exp !== undefined && iat !== undefined && exp > iat) {
    const hours = (exp - iat) / 3600;
    if (hours > 24) {
      const span =
        hours >= 48
          ? `${Math.round(hours / 24)} days`
          : `${Math.round(hours)} hours`;
      findings.push({
        id: "JWT_LONG_LIFETIME",
        severity: "medium",
        lens: "security",
        title: `Long lifetime: valid for ${span}`,
        resource: "payload",
        detail:
          "A JWT cannot be revoked once issued, short of rotating the signing key or maintaining a denylist. The window between exp and iat is exactly how long a leaked copy stays useful.",
        fix: "Shorten the access token and use a refresh token, so a leak costs minutes rather than days.",
      });
    }
  }

  // --- what is in the payload ----------------------------------------------

  const sensitive = Object.keys(payload).filter((key) => SENSITIVE_KEY.test(key));
  if (sensitive.length > 0) {
    findings.push({
      id: "JWT_SECRET_IN_PAYLOAD",
      severity: "critical",
      lens: "security",
      title: `Secret-looking claim in the payload: ${sensitive.join(", ")}`,
      resource: "payload",
      detail:
        "A JWT payload is base64, not encryption. Every one of these values is readable by anyone who holds the token, including the browser it was sent to and anything that logged the request.",
      fix: "Take these out of the token. If the value is a credential, treat it as leaked and rotate it.",
      evidence: sensitive.map((key) => `"${key}": <redacted>`).join("\n"),
    });
  }

  const personal = Object.keys(payload).filter((key) => PERSONAL_KEY.test(key));
  if (personal.length > 0) {
    findings.push({
      id: "JWT_PII_IN_PAYLOAD",
      severity: "low",
      lens: "security",
      title: `Personal data in the payload: ${personal.join(", ")}`,
      resource: "payload",
      detail:
        "Not a vulnerability by itself, and often deliberate. Worth knowing anyway: these travel in plain sight through every proxy, browser devtools panel and access log the token passes.",
      fix: "Keep it if you meant it. Drop it if the API can look the value up from sub instead.",
    });
  }

  if (Object.keys(payload).length === 0) {
    findings.push({
      id: "JWT_EMPTY_PAYLOAD",
      severity: "medium",
      lens: "validity",
      title: "The payload is an empty object",
      resource: "payload",
      detail:
        "It decodes and parses, but carries no claims at all: no subject, no expiry, nothing to authorise against.",
      fix: "Check what issued this. An empty payload usually means a template or a test fixture rather than a real token.",
    });
  }

  // Always say what was not checked. This is the honest limit of the tool and
  // the site's rule is to state it rather than let the green verdict imply it.
  findings.push({
    id: "JWT_SIGNATURE_NOT_VERIFIED",
    severity: "info",
    lens: "validity",
    title: "The signature was not verified",
    resource: "signature",
    detail:
      "Decoding proves what the token says, not that it is genuine. Verifying means checking the signature against the issuer's public key, which needs a network request to their JWKS endpoint, and this page makes none.",
    fix: "Verify server-side with a library that pins the expected alg and issuer. Never trust a decoded payload for an authorisation decision.",
  });

  // --- output --------------------------------------------------------------

  const blocks: string[] = [
    `Header\n${pretty(header)}`,
    `Payload\n${pretty(payload)}`,
  ];

  if (times.size > 0) {
    const rows = [...times]
      .sort((a, b) => a[1] - b[1])
      .map(([claim, value]) => {
        const label = CLAIM_MEANING[claim] ?? claim;
        return `  ${claim.padEnd(4)} ${String(value).padEnd(13)} ${isoOf(
          value,
        ).padEnd(21)} ${relative(value, now)}  (${label})`;
      });
    blocks.push(`Timestamps\n${rows.join("\n")}`);
  }

  const named = Object.keys(payload)
    .filter((key) => CLAIM_MEANING[key] && !TIME_CLAIMS.includes(key as never))
    .map((key) => `  ${key.padEnd(4)} ${CLAIM_MEANING[key]}: ${pretty(payload[key])}`);
  if (named.length > 0) blocks.push(`Registered claims\n${named.join("\n")}`);

  blocks.push(
    `Signature\n  ${
      signaturePart === ""
        ? "empty"
        : `${signaturePart.length} base64url characters${alg ? `, ${alg}` : ""}`
    }\n  Not verified: that needs the issuer's key, and this page makes no network requests.`,
  );

  // The verdict answers "is this a well-formed JWT", which is the question
  // people arrive with. Whether it is currently accepted is the sentence after.
  const expired = exp !== undefined && exp * 1000 < now;
  const pending = nbf !== undefined && nbf * 1000 > now;

  let state: string;
  if (expired) state = `expired ${relative(exp!, now)}`;
  else if (pending) state = `not valid until ${relative(nbf!, now)}`;
  else if (exp !== undefined) state = `expires ${relative(exp, now)}`;
  else state = "no expiry set";

  const verdict: Verdict = {
    ok: true,
    title: `Decoded ${alg ? `(${alg})` : ""}`.trim(),
    detail: `Well-formed JWT with ${Object.keys(payload).length} claim${
      Object.keys(payload).length === 1 ? "" : "s"
    }: ${state}. The signature has not been checked.`,
  };

  return {
    verdict,
    findings,
    formatted: blocks.join("\n\n"),
    formattedLabel: "Decoded token",
    formattedApply: false,
  };
};
