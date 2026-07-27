// Kubernetes ServiceAccount token decoding.
//
// A ServiceAccount token is a JWT, so any generic decoder will print its
// claims. What a generic decoder cannot tell you is the part that decides what
// to do next: whether this is a legacy token that has no expiry and can only be
// withdrawn by deleting a Secret, or a bound token that dies with its pod, and
// whether the audience it was minted for is one the API server will accept at
// all. Those two questions are the reason this page exists next to the JWT one.
//
// The generic JWT checks are not repeated here. `analyzeJwt` already reports
// alg: none, an empty signature, non-numeric time claims and milliseconds where
// seconds belong, so this calls it and layers the Kubernetes findings on top.
// Four of its findings are replaced rather than kept, each marked at the point
// of replacement, because the Kubernetes-specific version of the same fact
// carries a different fix.
//
// Nothing here verifies a signature. Doing that means the cluster's public key,
// from its JWKS or through a TokenReview against the API server, and this page
// makes no network requests at all. Every successful decode says so, in the
// same place and for the same reason as jwt.ts.

import type { AnalysisResult, Finding, Verdict } from "./findings";
import { analyzeJwt } from "./jwt";
import { parseYaml } from "./yaml-lint";

// --- small helpers ---------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * base64url segment to parsed JSON, or null.
 *
 * jwt.ts keeps its own segment decoder private and this file is not allowed to
 * change it, so the twelve lines are repeated rather than the module edited.
 * fatal:true for the same reason it has it there: a segment that is not really
 * UTF-8 should be reported, not rendered as replacement characters that read
 * like a bug in the decoder.
 */
const decodeSegment = (segment: string): unknown => {
  const cleaned = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
};

/** Plain base64 (not base64url) to text, for the value under a Secret's data. */
const decodeBase64 = (value: string): string | null => {
  const cleaned = value.replace(/\s/g, "");
  if (cleaned === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  try {
    const binary = atob(cleaned);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
};

const pretty = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const isoOf = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace(".000", "");

/** "in 42 minutes" / "3 hours ago", for the timestamp rows. */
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
      return `${ahead ? "in " : ""}${n} ${name}${n === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
    }
  }
  return "now";
};

/**
 * "1 hour", "364 days 23 hours". Two units at most: the third is noise.
 * Truncating rather than rounding, so this never says "1 day left" next to
 * relative()'s "in 23 hours" for the same instant.
 */
const duration = (seconds: number): string => {
  let left = Math.abs(Math.floor(seconds));
  const units: Array<[string, number]> = [
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ];
  const parts: string[] = [];
  for (const [name, size] of units) {
    const n = Math.floor(left / size);
    if (n > 0) {
      parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
      left -= n * size;
    }
    if (parts.length === 2) break;
  }
  return parts.length === 0 ? "0 seconds" : parts.join(" ");
};

// --- getting a token out of whatever was pasted -----------------------------

/**
 * A JWT run inside a larger paste. The header of a JWT is always a JSON object,
 * so the first segment always begins `eyJ`, which is what makes this safe to
 * look for inside a `kubectl describe` dump or a curl command.
 */
const JWT_RUN = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/;

type Source = "bare" | "embedded" | "base64" | "secret-data" | "secret-stringdata";

interface Extracted {
  token: string;
  source: Source;
  /** Secret name, when the token came out of a manifest. */
  secretName?: string;
}

/**
 * A Secret of type kubernetes.io/service-account-token, pasted whole. This is
 * the common case for a legacy token, because the only way to read one is to
 * read the Secret, and the token there is base64 under `data`.
 */
const fromSecretYaml = (src: string): Extracted | null => {
  // Cheap guard: parsing every paste as YAML to find out it was a bare token is
  // wasted work, and a YAML parser will happily read a bare JWT as a string.
  if (!/kind:\s*["']?Secret/.test(src)) return null;

  // parseYaml rather than js-yaml directly: it already turns a parse failure
  // into a result instead of an exception, and here a failure just means this
  // was not a Secret after all, so the caller moves on to the next shape.
  const { verdict, documents } = parseYaml(src);
  if (!verdict.ok) return null;

  for (const doc of documents) {
    if (!isRecord(doc) || doc.kind !== "Secret") continue;
    const name = str((isRecord(doc.metadata) ? doc.metadata.name : undefined)) ?? "secret";

    const encoded = isRecord(doc.data) ? str(doc.data.token) : undefined;
    if (encoded) {
      const text = decodeBase64(encoded);
      if (text && text.trimStart().startsWith("eyJ")) {
        return { token: text.trim(), source: "secret-data", secretName: name };
      }
    }

    const plain = isRecord(doc.stringData) ? str(doc.stringData.token) : undefined;
    if (plain && plain.trimStart().startsWith("eyJ")) {
      return { token: plain.trim(), source: "secret-stringdata", secretName: name };
    }
  }
  return null;
};

const extractToken = (raw: string): Extracted | null => {
  // Tolerate the whole header line, which is what is usually on the clipboard.
  const stripped = raw
    .replace(/^authorization\s*:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .trim();

  const fromYaml = fromSecretYaml(raw);
  if (fromYaml) return fromYaml;

  const collapsed = stripped.replace(/\s+/g, "");
  if (/^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*$/.test(collapsed)) {
    // Whitespace is removed because a token copied out of a terminal or a
    // wrapped log line arrives with newlines in the middle of a segment.
    return { token: collapsed, source: "bare" };
  }

  const embedded = JWT_RUN.exec(stripped);
  if (embedded) return { token: embedded[0], source: "embedded" };

  // Still base64: `kubectl get secret -o jsonpath='{.data.token}'` without the
  // `| base64 -d`. A JWT contains dots, which are not in the base64 alphabet,
  // so this cannot fire on a token that was already decoded.
  const decoded = decodeBase64(collapsed);
  if (decoded && decoded.trimStart().startsWith("eyJ")) {
    const inner = decoded.trim().replace(/\s+/g, "");
    if (/^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*$/.test(inner)) {
      return { token: inner, source: "base64" };
    }
  }

  // A malformed token still deserves a diagnosis. Anything that starts like a
  // JWT is handed through so analyzeJwt can name the actual fault, which is
  // usually two segments because a log truncated it, or five because it is a
  // JWE. "No token found" would be true and useless.
  if (/^eyJ[A-Za-z0-9_-]*\./.test(collapsed)) {
    return { token: collapsed, source: "bare" };
  }

  return null;
};

// --- audiences --------------------------------------------------------------

/**
 * Audiences worth naming. Each of these means the token was minted to be
 * exchanged somewhere other than the Kubernetes API, which is by design and is
 * also why it returns 401 when someone tries it against the API server.
 */
const KNOWN_AUDIENCE: Array<{ test: RegExp; label: string }> = [
  { test: /^sts\.amazonaws\.com$/, label: "AWS STS, for AssumeRoleWithWebIdentity (IRSA)" },
  { test: /\.svc\.id\.goog$/, label: "GKE Workload Identity" },
  { test: /^api:\/\/AzureADTokenExchange$/, label: "Microsoft Entra workload identity federation" },
  { test: /^istio-ca$/, label: "Istio's certificate authority, for workload certificates" },
  { test: /^vault$/, label: "HashiCorp Vault's Kubernetes auth method" },
];

/**
 * Whether an audience looks like the API server's own identifier.
 *
 * `--api-audiences` defaults to the value of `--service-account-issuer`, so an
 * audience equal to `iss` is the default audience by definition. The literals
 * cover the in-cluster names used when the issuer is set to something else.
 * This is a heuristic and the finding it drives says so: multiple audiences can
 * be configured, and nothing in the token lists them.
 */
const IN_CLUSTER_AUDIENCE =
  /^(https:\/\/)?kubernetes\.default\.svc(\.cluster\.local)?(:\d+)?$/;

const looksDefaultAudience = (aud: string, iss: string | undefined): boolean =>
  (iss !== undefined && aud === iss) || IN_CLUSTER_AUDIENCE.test(aud) || aud === "api";

// --- the analyzer -----------------------------------------------------------

const failure = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

const LEGACY_PREFIX = "kubernetes.io/serviceaccount/";

export const decodeServiceAccountToken = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return failure(
      "Nothing to decode",
      "Paste a ServiceAccount token, the contents of /var/run/secrets/kubernetes.io/serviceaccount/token, or the whole Secret it came from. Everything is decoded in this tab.",
    );
  }

  const extracted = extractToken(src);
  if (!extracted) {
    return failure(
      "No token found in that input",
      "Nothing here looks like a JWT. A ServiceAccount token is three base64url segments joined by dots and starts with eyJ. If you pasted a Secret, check it has a token key under data or stringData.",
    );
  }

  // The structural checks belong to the JWT decoder, and a token that fails
  // them is not a ServiceAccount token problem: it is a damaged token, and its
  // wording is already right.
  const base = analyzeJwt(extracted.token);
  if (!base.verdict.ok) return base;

  const parts = extracted.token.split(".");
  const header = decodeSegment(parts[0] ?? "");
  const payload = decodeSegment(parts[1] ?? "");
  // Unreachable while analyzeJwt reports ok, and kept so a future change there
  // degrades to the JWT output rather than throwing on a null claim lookup.
  if (!isRecord(header) || !isRecord(payload)) return base;

  const now = Date.now();
  const findings: Finding[] = [];
  /** Findings from analyzeJwt whose Kubernetes-specific version is emitted below. */
  const replaced = new Set<string>();

  // --- what kind of token is this ------------------------------------------

  const legacyClaims = Object.keys(payload).filter((key) =>
    key.startsWith(LEGACY_PREFIX),
  );
  const bound = isRecord(payload["kubernetes.io"]) ? payload["kubernetes.io"] : null;
  const sub = str(payload.sub);
  const iss = str(payload.iss);

  const subParts = sub?.split(":") ?? [];
  const subIsServiceAccount = subParts[0] === "system" && subParts[1] === "serviceaccount";

  const isLegacy = legacyClaims.length > 0;
  const isBound = bound !== null;

  if (!isLegacy && !isBound && !subIsServiceAccount) {
    return {
      verdict: {
        ok: false,
        title: "This is a JWT, but not a ServiceAccount token",
        detail: `It decodes cleanly, and it carries none of the claims Kubernetes puts in a ServiceAccount token: no kubernetes.io object, no kubernetes.io/serviceaccount claims, and sub is ${
          sub === undefined ? "absent" : `"${sub}"`
        } rather than system:serviceaccount:<namespace>:<name>. Use the JWT decoder for a token like this.`,
      },
      findings: [],
    };
  }

  // Identity, read from whichever shape this token uses. Both are recorded so
  // a disagreement between sub and the claims can be reported rather than
  // silently resolved in favour of one of them.
  const boundSa = bound && isRecord(bound.serviceaccount) ? bound.serviceaccount : null;
  const boundPod = bound && isRecord(bound.pod) ? bound.pod : null;
  const boundNode = bound && isRecord(bound.node) ? bound.node : null;
  const boundSecret = bound && isRecord(bound.secret) ? bound.secret : null;

  const namespace =
    str(payload[`${LEGACY_PREFIX}namespace`]) ??
    (bound ? str(bound.namespace) : undefined) ??
    (subIsServiceAccount ? subParts[2] : undefined);
  const saName =
    str(payload[`${LEGACY_PREFIX}service-account.name`]) ??
    (boundSa ? str(boundSa.name) : undefined) ??
    (subIsServiceAccount ? subParts[3] : undefined);
  const saUid =
    str(payload[`${LEGACY_PREFIX}service-account.uid`]) ??
    (boundSa ? str(boundSa.uid) : undefined);
  const legacySecretName = str(payload[`${LEGACY_PREFIX}secret.name`]);

  const identity =
    namespace && saName
      ? `system:serviceaccount:${namespace}:${saName}`
      : (sub ?? "system:serviceaccount:?:?");

  const exp = num(payload.exp);
  const iat = num(payload.iat);
  const nbf = num(payload.nbf);
  const warnAfter = bound ? num(bound.warnafter) : undefined;
  const expired = exp !== undefined && exp * 1000 < now;
  const lifetime = exp !== undefined && iat !== undefined ? exp - iat : undefined;

  // --- how it was pasted ----------------------------------------------------

  if (extracted.source === "base64" || extracted.source === "secret-data") {
    findings.push({
      id: "SA_TOKEN_WAS_BASE64",
      severity: "info",
      lens: "validity",
      title: "The token was still base64-encoded, and was decoded first",
      resource: extracted.secretName ?? "input",
      detail:
        "Everything under a Secret's data field is base64, and the token is a JWT that is itself base64, so an undecoded value looks like a plausible token and fails authentication with no useful error. What was pasted here decoded once into a JWT, and that JWT is what is reported below.",
      fix: "Add `| base64 -d` to the jsonpath command, or use `kubectl get secret NAME -o go-template='{{.data.token | base64decode}}'`.",
    });
  }

  if (extracted.source === "secret-stringdata") {
    findings.push({
      id: "SA_TOKEN_IN_STRINGDATA",
      severity: "high",
      lens: "security",
      title: "The token is in stringData, in plain text in the manifest",
      resource: extracted.secretName ?? "secret",
      detail:
        "stringData is written as-is into the manifest, so this credential is in the file, in the git history of the file, and in every CI log that echoed it. Kubernetes never emits a service account token this way: something wrote it there by hand.",
      fix: "Delete the Secret and let the TokenRequest API mint tokens instead. Treat this token as leaked: rotate by deleting the Secret, which is the only thing that invalidates it.",
    });
  }

  // --- legacy versus bound --------------------------------------------------

  if (isLegacy) {
    // Replaces JWT_NO_EXPIRY. Same fact, different weight: a JWT with no expiry
    // is a bad habit, and a Kubernetes token with no expiry is a permanent
    // credential for a cluster identity, which is a different order of problem.
    replaced.add("JWT_NO_EXPIRY");

    if (exp === undefined) {
      findings.push({
        id: "SA_LEGACY_TOKEN_NEVER_EXPIRES",
        severity: "critical",
        lens: "security",
        title: "Legacy ServiceAccount token: it has no exp and never expires",
        resource: identity,
        detail:
          "This token was minted from a Secret of type kubernetes.io/service-account-token, the pre-1.24 mechanism. It carries no expiry, so it authenticates as this ServiceAccount for as long as the Secret exists. Anywhere it has ever been copied, a log line, a CI variable, a screenshot, a support ticket, it is still a working credential today.",
        fix: `Delete the Secret, which is the only thing that revokes it: kubectl delete secret ${
          legacySecretName ?? "<name>"
        } -n ${namespace ?? "<namespace>"}. Replace the workload's usage with a projected token volume, or with kubectl create token for a one-off, both of which expire on their own.`,
        evidence: legacyClaims.map((key) => `"${key}": ${pretty(payload[key])}`).join("\n"),
      });
    } else {
      findings.push({
        id: "SA_LEGACY_TOKEN_FORMAT",
        severity: "high",
        lens: "security",
        title: "Legacy-format ServiceAccount token, with an expiry added",
        resource: identity,
        detail:
          "The claims are the pre-1.24 kubernetes.io/serviceaccount/* set, which normally means a token stored in a Secret and never expiring, but this one carries exp as well. That combination does not come from the built-in controller, so something else issued it.",
        fix: "Confirm what mints these. If it is a controller or an operator, move it to the TokenRequest API so the kubelet handles rotation.",
      });
    }

    findings.push({
      id: "SA_LEGACY_SECRET_IS_THE_CREDENTIAL",
      severity: "high",
      lens: "security",
      title: "Anyone who can read this Secret holds this identity",
      resource: `Secret/${namespace ?? "?"}/${legacySecretName ?? "?"}`,
      detail:
        "The token sits in a Secret, so `get secrets` in this namespace is equivalent to being this ServiceAccount, permanently and without a further check. A Role granting get or list on secrets is usually reviewed as read access, not as an identity grant.",
      fix: `Audit who can read it: kubectl auth can-i get secret/${
        legacySecretName ?? "<name>"
      } -n ${namespace ?? "<namespace>"} --list. Since 1.24 these Secrets are no longer created automatically, and since 1.29 auto-generated ones unused for a year are deleted by the cleanup controller, so the usual fix is to stop creating them.`,
    });
  }

  if (isBound) {
    if (boundPod) {
      findings.push({
        id: "SA_TOKEN_ROTATES_IN_PLACE",
        severity:
          lifetime !== undefined &&
          exp !== undefined &&
          (exp * 1000 - now) / (lifetime * 1000) < 0.2
            ? "medium"
            : "low",
        lens: "reliability",
        title: "Projected token: the file is rewritten under the running process",
        resource: `Pod/${namespace ?? "?"}/${str(boundPod.name) ?? "?"}`,
        detail:
          "The kubelet refreshes a projected token when it is 80 percent through its lifetime, or after 24 hours, by replacing the file at /var/run/secrets/kubernetes.io/serviceaccount/token. A process that read that file once at startup keeps the old string and starts getting 401s at the expiry, long after the file on disk became valid again.",
        fix: "Re-read the token file before each request, or on a 401. The official client libraries do this; hand-rolled HTTP calls and shell scripts usually do not.",
      });
    } else {
      findings.push({
        id: "SA_TOKEN_NOT_POD_BOUND",
        severity: "low",
        lens: "security",
        title: "Bound token with no pod claim: nothing invalidates it early",
        resource: identity,
        detail:
          "There is no kubernetes.io/pod claim, so this came from the TokenRequest API directly, from `kubectl create token`, or from a controller. A pod-bound token stops working the moment the pod is deleted; this one is valid until exp regardless of what happens in the cluster.",
        fix: "For a workload, use a projected serviceAccountToken volume so the token is bound to the pod. For an out-of-cluster client, keep the lifetime short and mint a new one rather than storing this.",
      });
    }

    if (boundNode) {
      findings.push({
        id: "SA_TOKEN_NODE_BOUND",
        severity: "info",
        lens: "security",
        title: `Also bound to node ${str(boundNode.name) ?? "?"}`,
        resource: identity,
        detail:
          "A node claim means the token is tied to that Node object as well, so it stops being accepted if the node is deleted. This is the 1.30 node binding, and it narrows a stolen token to the machine it was issued for.",
        fix: "Nothing to change. Worth knowing when debugging a token that stops working after a node is replaced.",
      });
    }

    if (boundSecret) {
      findings.push({
        id: "SA_TOKEN_SECRET_BOUND",
        severity: "info",
        lens: "security",
        title: `Bound to Secret ${str(boundSecret.name) ?? "?"}`,
        resource: identity,
        detail:
          "The token is tied to that Secret's existence as well as to its own expiry, so deleting the Secret invalidates it immediately.",
        fix: "Nothing to change.",
      });
    }
  }

  if (!isLegacy && !isBound) {
    // Reached only when sub says system:serviceaccount but neither claim set is
    // there. Kubernetes has never issued a token in that shape, so the identity
    // is read from sub alone and everything else is reported as absent.
    findings.push({
      id: "SA_TOKEN_UNRECOGNISED_SHAPE",
      severity: "medium",
      lens: "validity",
      title: "sub names a ServiceAccount, but the Kubernetes claims are missing",
      resource: identity,
      detail:
        "A real token carries either the legacy kubernetes.io/serviceaccount/* claims or a kubernetes.io object with the namespace and the ServiceAccount's uid. Neither is here, so this was not minted by an API server: it is a hand-made token, a test fixture, or a payload that was edited.",
      fix: "Check what produced it. The uid in a genuine token is what stops a deleted and recreated ServiceAccount inheriting the old one's tokens, and nothing here has that.",
    });
  }

  // --- validity in time -----------------------------------------------------

  if (expired && exp !== undefined) {
    // Replaces JWT_EXPIRED, whose fix is "refresh the token". For a projected
    // token there is nothing to refresh: the file on disk is already new.
    replaced.add("JWT_EXPIRED");
    findings.push({
      id: "SA_TOKEN_EXPIRED",
      severity: "medium",
      lens: "validity",
      title: `Expired ${relative(exp, now)}`,
      resource: identity,
      detail: `exp is ${isoOf(exp)}. The API server rejects this token now, so a 401 with "Unauthorized" is the correct behaviour rather than an RBAC problem. Nothing about the ServiceAccount's permissions is involved.`,
      fix: boundPod
        ? "Read /var/run/secrets/kubernetes.io/serviceaccount/token again: the kubelet has already replaced it. If the process caches the value, that cache is the bug."
        : `Mint another: kubectl create token ${saName ?? "<name>"} -n ${namespace ?? "<namespace>"}.`,
    });
  }

  if (nbf !== undefined && nbf * 1000 > now) {
    findings.push({
      id: "SA_TOKEN_NOT_YET_VALID",
      severity: "high",
      lens: "validity",
      title: `Not accepted until ${relative(nbf, now)}`,
      resource: identity,
      detail: `nbf is ${isoOf(nbf)}, in the future against this machine's clock. Kubernetes sets nbf to the issue time, so a future nbf is clock skew between the API server and here rather than a deliberate delay.`,
      fix: "Compare the clocks. The API server allows no leeway on nbf for service account tokens.",
    });
  }

  if (warnAfter !== undefined && exp !== undefined && exp > warnAfter) {
    // The API server only sets warnafter when it has extended the expiration,
    // so its presence is the signal, not a guess about the lifetime. This is
    // the same year-long window JWT_LONG_LIFETIME would report, with the cause
    // named, so that one goes.
    replaced.add("JWT_LONG_LIFETIME");
    findings.push({
      id: "SA_TOKEN_EXPIRATION_EXTENDED",
      severity: "medium",
      lens: "reliability",
      title: "The API server extended this token's expiry for compatibility",
      resource: identity,
      detail: `warnafter is ${isoOf(warnAfter)} and exp is ${isoOf(
        exp,
      )}, ${duration(exp - warnAfter)} later. That gap is --service-account-extend-token-expiration, which stretches a default-audience token to a year so workloads with old client libraries keep working. Every use after warnafter is counted in serviceaccount_stale_tokens_total, and the extension is meant to be temporary.`,
      fix: "Update the client library so it re-reads the token file, then confirm the metric drops to zero before turning --service-account-extend-token-expiration off.",
    });
  }

  if (lifetime !== undefined && lifetime > 86_400 && warnAfter === undefined) {
    // Replaces JWT_LONG_LIFETIME. The threshold is the same, the reasoning is
    // not: a long-lived Kubernetes token is a legacy token with extra steps.
    replaced.add("JWT_LONG_LIFETIME");
    const veryLong = lifetime > 90 * 86_400;
    findings.push({
      id: "SA_TOKEN_LONG_LIFETIME",
      severity: veryLong ? "high" : "medium",
      lens: "security",
      title: `Valid for ${duration(lifetime)} from issue`,
      resource: identity,
      detail: `iat to exp is ${duration(
        lifetime,
      )}. A bound token cannot be revoked before exp except by deleting what it is bound to, so that window is exactly how long a copy of it stays useful to whoever has it. Anything past a few hours has most of the properties of the legacy token it was meant to replace.`,
      fix: "Set expirationSeconds on the projected volume, or --duration on kubectl create token. The API server enforces a minimum of 600 seconds, and one hour is the default for a reason.",
    });
  }

  // --- audience -------------------------------------------------------------

  const rawAud = payload.aud;
  const audiences = Array.isArray(rawAud)
    ? rawAud.filter((a): a is string => typeof a === "string")
    : str(rawAud) !== undefined
      ? [rawAud as string]
      : [];

  if (audiences.length === 0) {
    if (isBound) {
      findings.push({
        id: "SA_TOKEN_NO_AUDIENCE",
        severity: "medium",
        lens: "validity",
        title: "A bound token with no aud claim",
        resource: identity,
        detail:
          "The TokenRequest API always stamps an audience, defaulting to --api-audiences. A bound-shaped token without one did not come from a current API server, and an authenticator that checks the audience will reject it.",
        fix: "Check what issued this. If it is a test fixture, say so; if it is a real token, the issuer needs looking at.",
      });
    }
  } else {
    const nonDefault = audiences.filter((a) => !looksDefaultAudience(a, iss));

    if (nonDefault.length > 0) {
      const known = KNOWN_AUDIENCE.find((entry) =>
        nonDefault.some((a) => entry.test.test(a)),
      );
      findings.push({
        id: "SA_TOKEN_NON_DEFAULT_AUDIENCE",
        severity: "medium",
        lens: "validity",
        title: known
          ? `Audience ${nonDefault[0]}: minted for ${known.label}`
          : `Audience ${nonDefault[0]} is not the API server's own identifier`,
        resource: "payload.aud",
        detail: `The API server accepts a token only if its aud matches one of --api-audiences, which defaults to the value of --service-account-issuer (${
          iss ?? "not set in this token"
        }). ${
          known
            ? `This one is for ${known.label}, so it is correct for that exchange and will return 401 against the Kubernetes API. That is the intended behaviour: it is what keeps a token given to an external service from also being usable as cluster credentials.`
            : "If this value is not in the API server's --api-audiences list, the token authenticates nowhere in Kubernetes. The token cannot tell you which audiences are configured, so this is worth confirming rather than assuming."
        }`,
        fix: known
          ? "Nothing to change if the exchange works. If you meant to call the Kubernetes API with it, request a second token with the default audience instead of reusing this one."
          : "Compare with `kubectl get --raw /.well-known/openid-configuration` for the issuer, and with the API server's --api-audiences flag.",
      });
    }

    if (audiences.length > 1) {
      findings.push({
        id: "SA_TOKEN_MULTIPLE_AUDIENCES",
        severity: "low",
        lens: "security",
        title: `Accepted by ${audiences.length} audiences`,
        resource: "payload.aud",
        detail: `aud is ${audiences.join(
          ", ",
        )}. Every system in that list accepts this token, so each one can replay it against the others. The point of an audience is that the token given to one party is useless to another.`,
        fix: "Mint one token per audience. A projected volume can declare several volumes, each with its own audience and its own path.",
      });
    }
  }

  // --- identity consistency -------------------------------------------------

  if (sub !== undefined && namespace && saName && subIsServiceAccount) {
    const expectedSub = `system:serviceaccount:${namespace}:${saName}`;
    if (sub !== expectedSub) {
      findings.push({
        id: "SA_TOKEN_SUB_MISMATCH",
        severity: "medium",
        lens: "validity",
        title: "sub disagrees with the Kubernetes claims",
        resource: identity,
        detail: `sub is "${sub}" but the claims name ${expectedSub}. The API server builds the username from these, and they are written together when a token is issued, so a disagreement means the payload was edited after issue.`,
        fix: "Treat this token as untrusted and check where it came from. The signature would not survive an edit, and this page does not check the signature.",
      });
    }
  }

  if (str(payload.jti) !== undefined) {
    findings.push({
      id: "SA_TOKEN_HAS_JTI",
      severity: "info",
      lens: "security",
      title: "This token has a jti, so its use is traceable in the audit log",
      resource: "payload.jti",
      detail:
        "Since 1.30 the API server records the jti of the token that authenticated a request, as the authentication.kubernetes.io/credential-id annotation on the audit event. That turns a suspicious request into a specific token rather than just a ServiceAccount.",
      fix: `Search the audit log for credential-id containing ${str(payload.jti)} to see everything this exact token did.`,
    });
  }

  // The thing people most often expect a decoder to tell them and it cannot.
  findings.push({
    id: "SA_TOKEN_CARRIES_NO_PERMISSIONS",
    severity: "info",
    lens: "security",
    title: "The token does not say what this ServiceAccount can do",
    resource: identity,
    detail:
      "There are no roles or scopes in a Kubernetes token. The authenticator turns it into a username and a group list, and the groups it adds, system:serviceaccounts and system:serviceaccounts:" +
      `${namespace ?? "<namespace>"}, are derived from the claims rather than carried in them. RBAC is then evaluated against every Role and ClusterRole bound to any of those, none of which is visible here.`,
    fix: `Ask the cluster: kubectl auth can-i --list --as=${identity}. To read the bindings from manifests instead, use the Kubernetes RBAC viewer on this site.`,
  });

  // Replaces JWT_SIGNATURE_NOT_VERIFIED, which points at a JWKS endpoint. For a
  // cluster token there is a better answer, and naming it is the site's rule.
  replaced.add("JWT_SIGNATURE_NOT_VERIFIED");
  findings.push({
    id: "SA_TOKEN_SIGNATURE_NOT_VERIFIED",
    severity: "info",
    lens: "validity",
    title: "The signature was not verified, and cannot be here",
    resource: "signature",
    detail:
      "Everything above is what the token says about itself. Proving it is genuine means checking the signature against the cluster's public key, which needs a network request, and this page makes none. A token can be edited freely and will still decode exactly like this.",
    fix: "Ask the cluster instead: POST a TokenReview to authentication.k8s.io/v1 and read back the authenticated flag, the username and the groups. `kubectl create -o yaml -f tokenreview.yaml` does it in one step, and it is the only answer that accounts for revocation.",
  });

  // The reason the page is a page and not a curl to somebody's API.
  findings.push({
    id: "SA_TOKEN_IS_A_LIVE_CREDENTIAL",
    severity: "info",
    lens: "security",
    title: "What you pasted is a working credential",
    resource: "input",
    detail: `Until ${
      exp === undefined ? "the Secret behind it is deleted" : isoOf(exp)
    }, anyone holding this string can act as ${identity} against the API server. That is why this runs in your browser: it was decoded here, nothing was uploaded, and there is nothing on a server to delete afterwards.`,
    fix: "Clear the box when you are done, and treat any token that has been in a chat, a ticket or a shared terminal as leaked.",
  });

  // --- output ---------------------------------------------------------------

  const kind = isLegacy
    ? "Legacy (Secret-based, pre-1.24)"
    : isBound
      ? boundPod
        ? "Bound (TokenRequest, projected into a pod)"
        : "Bound (TokenRequest)"
      : "ServiceAccount token, unrecognised claim layout";

  const rows: string[] = [];
  const row = (label: string, value: string) => rows.push(`  ${label.padEnd(16)}${value}`);

  rows.push("Token type", `  ${kind}`, "", "Identity");
  row("sub", sub ?? "(absent)");
  row("namespace", namespace ?? "(absent)");
  row("serviceaccount", saName ?? "(absent)");
  if (saUid) row("uid", saUid);
  if (boundPod) {
    row("pod", `${str(boundPod.name) ?? "?"}${str(boundPod.uid) ? `  uid ${str(boundPod.uid)}` : ""}`);
  }
  if (boundNode) {
    row("node", `${str(boundNode.name) ?? "?"}${str(boundNode.uid) ? `  uid ${str(boundNode.uid)}` : ""}`);
  }
  if (legacySecretName) row("secret", legacySecretName);
  if (boundSecret) row("secret", str(boundSecret.name) ?? "?");

  rows.push("", "Issuer and audience");
  row("iss", iss ?? "(absent)");
  row(
    "aud",
    audiences.length === 0
      ? "(absent: legacy tokens carry no audience)"
      : audiences
          .map((a) => `${a}${looksDefaultAudience(a, iss) ? "  (API server default)" : "  (not the API server)"}`)
          .join("\n" + " ".repeat(18)),
  );

  rows.push("", "Validity");
  if (exp === undefined && iat === undefined && nbf === undefined) {
    rows.push("  no time claims at all: this token does not expire");
  } else {
    for (const [name, value] of [
      ["iat", iat],
      ["nbf", nbf],
      ["exp", exp],
      ["warnafter", warnAfter],
    ] as Array<[string, number | undefined]>) {
      if (value === undefined) continue;
      row(name, `${String(value).padEnd(13)}${isoOf(value).padEnd(22)}${relative(value, now)}`);
    }
    if (lifetime !== undefined) {
      row("lifetime", duration(lifetime));
      // The rotation point is the number people actually need, and no client
      // prints it: the kubelet refreshes at 80 percent, not at expiry.
      if (boundPod && iat !== undefined) {
        row("kubelet refresh", `${isoOf(iat + lifetime * 0.8)}  (80 percent of lifetime)`);
      }
    }
    if (exp !== undefined) {
      row(
        "remaining",
        expired ? `expired ${relative(exp, now)}` : duration(exp - now / 1000),
      );
    }
  }

  rows.push(
    "",
    "Groups RBAC will evaluate (derived by the authenticator, not in the token)",
    "  system:serviceaccounts",
    `  system:serviceaccounts:${namespace ?? "<namespace>"}`,
    "  system:authenticated",
    "",
    `Header\n${pretty(header)}`,
    "",
    `Payload\n${pretty(payload)}`,
  );

  // --- verdict --------------------------------------------------------------

  let state: string;
  if (exp === undefined) state = "it never expires";
  else if (expired) state = `expired ${relative(exp, now)}`;
  else if (nbf !== undefined && nbf * 1000 > now) state = `not accepted until ${relative(nbf, now)}`;
  else state = `it has ${duration(exp - now / 1000)} left, expiring at ${isoOf(exp)}`;

  const audienceNote =
    audiences.length > 0 && audiences.every((a) => !looksDefaultAudience(a, iss))
      ? ` Its audience is ${audiences.join(", ")}, which is not the API server's own identifier, so it authenticates to that system rather than to Kubernetes.`
      : "";

  const verdict: Verdict = {
    // A legacy token is accepted by the cluster and is still a red banner: the
    // question the page answers is what kind of credential this is, and a
    // permanent one is a failure whatever the API server thinks of it. An
    // unrecognised shape is red for the opposite reason, that we cannot say
    // what it is.
    ok:
      !isLegacy &&
      isBound &&
      !expired &&
      !(nbf !== undefined && nbf * 1000 > now),
    title: isLegacy
      ? `Legacy ServiceAccount token for ${identity}`
      : isBound
        ? `${boundPod ? "Projected bound" : "Bound"} ServiceAccount token for ${identity}`
        : `ServiceAccount token for ${identity}, with claims Kubernetes does not issue`,
    detail: `${
      isLegacy
        ? "This is the pre-1.24 kind, read out of a Secret, and"
        : isBound
          ? "Issued by the TokenRequest API, and"
          : "The identity comes from sub alone, because neither the legacy claims nor the kubernetes.io object is present. As it stands,"
    } ${state}.${audienceNote} The signature has not been checked: that needs the cluster.`,
  };

  return {
    verdict,
    findings: [...findings, ...base.findings.filter((f) => !replaced.has(f.id))],
    formatted: rows.join("\n"),
    formattedLabel: "Decoded token",
    formattedNote:
      "Read from the token itself. What the cluster will do with it depends on the API server's --api-audiences, on whether the ServiceAccount and the pod still exist, and on the RBAC bindings, none of which are in the token.",
    formattedApply: false,
  };
};
