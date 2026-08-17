// LLM rate limit headers, decoded.
//
// Paste the response headers and get the answer to the only question that
// matters: which bucket are you actually about to hit, and when does it come
// back. Three things make that harder than it should be.
//
//   1. **The reset field is a different TYPE per provider.** Anthropic sends an
//      RFC 3339 timestamp, `2026-08-17T15:04:05Z`. OpenAI sends a DURATION,
//      `6ms` or `1m30s`. Code written against one and pointed at the other does
//      not error: `Date.parse("6ms")` is NaN and `parseInt("2026-08-17...")` is
//      2026, so one path waits forever and the other retries instantly.
//   2. **There is more than one bucket and any of them returns 429.** Anthropic
//      meters requests, input tokens and output tokens separately, and often a
//      combined token bucket as well. Watching the request count while the
//      input token bucket is the one at 2% left is the usual reason a 429
//      arrives "with plenty of quota".
//   3. **The buckets refill continuously.** Both providers use a token bucket,
//      so the reset is when the bucket is FULL again, not a window boundary
//      after which everything is fine. Waiting for it is correct and waiting is
//      usually longer than necessary.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface Bucket {
  /** What is metered: requests, input tokens, output tokens, tokens. */
  name: string;
  limit?: number;
  remaining?: number;
  /** The raw reset value, whatever form the provider used. */
  reset?: string;
  /** Seconds until this bucket is full again, once the form is understood. */
  resetSeconds?: number;
  provider: "anthropic" | "openai" | "unknown";
}

const num = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v.replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/**
 * OpenAI's duration form: `6ms`, `1s`, `1m30s`, `2h5m`.
 *
 * Returns undefined rather than 0 for anything unparsed, because a zero here
 * would be read as "reset now" and produce an immediate retry into a 429.
 */
export const parseDuration = (raw: string): number | undefined => {
  const text = raw.trim();
  if (text === "") return undefined;
  let total = 0;
  let matched = false;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) {
    matched = true;
    const value = Number(m[1]);
    const unit = m[2];
    total += unit === "ms" ? value / 1000
      : unit === "s" ? value
        : unit === "m" ? value * 60
          : unit === "h" ? value * 3600
            : value * 86400;
  }
  if (!matched) {
    // A bare number is seconds in some proxies.
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  }
  return total;
};

/** Seconds until an RFC 3339 timestamp, relative to now. */
export const secondsUntil = (iso: string, now: Date): number | undefined => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return undefined;
  return (t - now.getTime()) / 1000;
};

export const parseHeaderLines = (text: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[<>*]\s?/, "").trim();
    // A URL is not a header: "https://x" splits into a name of "https".
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(name)) continue;
    out.set(name, line.slice(colon + 1).trim());
  }
  return out;
};

export const readBuckets = (h: Map<string, string>, now: Date): Bucket[] => {
  const buckets: Bucket[] = [];

  // Anthropic: anthropic-ratelimit-<what>-limit / -remaining / -reset.
  // The reset is an RFC 3339 timestamp.
  for (const what of ["requests", "tokens", "input-tokens", "output-tokens"]) {
    const limit = h.get(`anthropic-ratelimit-${what}-limit`);
    const remaining = h.get(`anthropic-ratelimit-${what}-remaining`);
    const reset = h.get(`anthropic-ratelimit-${what}-reset`);
    if (limit === undefined && remaining === undefined && reset === undefined) continue;
    buckets.push({
      name: what.replace("-", " "),
      limit: num(limit),
      remaining: num(remaining),
      reset,
      resetSeconds: reset === undefined ? undefined : secondsUntil(reset, now),
      provider: "anthropic",
    });
  }

  // OpenAI: x-ratelimit-<field>-<what>. The reset is a DURATION.
  for (const what of ["requests", "tokens"]) {
    const limit = h.get(`x-ratelimit-limit-${what}`);
    const remaining = h.get(`x-ratelimit-remaining-${what}`);
    const reset = h.get(`x-ratelimit-reset-${what}`);
    if (limit === undefined && remaining === undefined && reset === undefined) continue;
    buckets.push({
      name: what,
      limit: num(limit),
      remaining: num(remaining),
      reset,
      resetSeconds: reset === undefined ? undefined : parseDuration(reset),
      provider: "openai",
    });
  }

  return buckets;
};

const pct = (b: Bucket): number | undefined =>
  b.limit !== undefined && b.limit > 0 && b.remaining !== undefined
    ? b.remaining / b.limit
    : undefined;

const humanSeconds = (s: number): string =>
  s < 0 ? "already passed"
    : s < 1 ? `${Math.round(s * 1000)} ms`
      : s < 60 ? `${s.toFixed(1)} s`
        : s < 3600 ? `${Math.floor(s / 60)} m ${Math.round(s % 60)} s`
          : `${(s / 3600).toFixed(1)} h`;

export function decodeRateLimitHeaders(input: string, now = new Date()): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to decode", detail: "Paste the response headers, for example from curl -i or your client's debug output." },
      findings: [],
    };
  }

  const h = parseHeaderLines(input);
  const buckets = readBuckets(h, now);
  const status = /HTTP\/[\d.]+\s+(\d{3})/i.exec(input)?.[1] ?? "";
  const retryAfter = h.get("retry-after");

  if (buckets.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No rate limit headers found",
        detail: "Looked for anthropic-ratelimit-* and x-ratelimit-*. Paste the full response headers, including the ones your client may be hiding.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const providers = new Set(buckets.map((b) => b.provider));

  // The bucket closest to empty is the one that will 429, and it is usually not
  // the one people watch.
  const ranked = [...buckets]
    .filter((b) => pct(b) !== undefined)
    .sort((a, b) => (pct(a) ?? 1) - (pct(b) ?? 1));
  const tightest = ranked[0];

  if (tightest !== undefined) {
    const share = pct(tightest) ?? 1;
    const others = ranked.slice(1);
    if (share < 0.1) {
      findings.push(f(
        "RL-BUCKET-NEARLY-EMPTY", share < 0.02 ? "critical" : "high", "reliability",
        `The ${tightest.name} bucket is at ${(share * 100).toFixed(1)}%, ${tightest.remaining} of ${tightest.limit}`,
        tightest.name,
        others.length > 0
          ? `This is the bucket that will return 429, and it is not the one with the largest number on it: ${others.map((b) => `${b.name} is at ${((pct(b) ?? 1) * 100).toFixed(0)}%`).join(", ")}. Any bucket hitting zero rejects the request, so watching the wrong one is why a 429 arrives with quota apparently to spare.`
          : "Any bucket reaching zero rejects the request regardless of the others.",
        tightest.resetSeconds !== undefined
          ? `It refills fully in ${humanSeconds(tightest.resetSeconds)}. Throttle against THIS bucket rather than against the request count.`
          : "Throttle against this bucket rather than against the request count.",
        buckets.map((b) => `${b.name}: ${b.remaining ?? "?"}/${b.limit ?? "?"}`).join("  "),
      ));
    } else if (others.length > 0 && tightest.name !== "requests") {
      findings.push(f(
        "RL-NOT-THE-REQUEST-BUCKET", "info", "reliability",
        `The tightest bucket is ${tightest.name}, not requests`,
        tightest.name,
        "Request count is the number most clients track because it is the easiest, and on a token-metered API it is almost never the binding one. A long prompt spends the input token bucket many times faster than the request bucket.",
        "Track every bucket the response reports, and back off on whichever is lowest as a fraction of its limit.",
      ));
    }
  }

  // The reset format trap, stated whenever a reset is present.
  const anthropicReset = buckets.find((b) => b.provider === "anthropic" && b.reset !== undefined);
  const openaiReset = buckets.find((b) => b.provider === "openai" && b.reset !== undefined);

  if (anthropicReset !== undefined && anthropicReset.resetSeconds === undefined) {
    findings.push(f(
      "RL-RESET-UNPARSEABLE", "high", "validity",
      `The reset value "${anthropicReset.reset}" is not a timestamp this could read`,
      "reset",
      "Anthropic sends RFC 3339, such as 2026-08-17T15:04:05Z. A value in another form usually means a proxy rewrote it, and code that calls Date.parse on it gets NaN and then waits forever or not at all.",
      "Check whether something between you and the API is rewriting headers.",
    ));
  }
  if (openaiReset !== undefined && openaiReset.resetSeconds === undefined) {
    findings.push(f(
      "RL-RESET-UNPARSEABLE", "high", "validity",
      `The reset value "${openaiReset.reset}" is not a duration this could read`,
      "reset",
      "OpenAI sends a duration such as 6ms, 1s or 1m30s. Passing that to Date.parse gives NaN, and passing it to parseInt gives the leading number with the unit thrown away, so 6ms becomes a six second wait.",
      "Parse the unit suffix rather than the leading digits.",
    ));
  }

  if (anthropicReset !== undefined && openaiReset !== undefined) {
    findings.push(f(
      "RL-MIXED-FORMATS", "high", "validity",
      "Both header families are present, and their reset values are different types",
      "reset",
      "Anthropic's is an absolute RFC 3339 timestamp and OpenAI's is a relative duration. One parser cannot read both, and neither fails loudly on the other: a timestamp through parseInt yields the year, and a duration through Date.parse yields NaN.",
      "Branch on which header family is present before parsing the reset.",
    ));
  } else if (providers.has("anthropic")) {
    findings.push(f(
      "RL-RESET-IS-TIMESTAMP", "info", "validity",
      "These reset values are absolute RFC 3339 timestamps, not durations",
      "reset",
      "Compute the wait as reset minus now. Client clock skew therefore matters: a machine several seconds fast computes a shorter wait than the server intends and retries into another 429.",
      "Use the server's Date header rather than the local clock when computing the difference.",
    ));
  } else if (providers.has("openai")) {
    findings.push(f(
      "RL-RESET-IS-DURATION", "info", "validity",
      "These reset values are relative durations, not timestamps",
      "reset",
      "The value is how long until that bucket is full again, with a unit suffix. There is no clock skew to worry about, and there is also no absolute deadline to log.",
      "Parse the unit. A bare parseInt turns 6ms into 6 seconds and 1m30s into 1 second.",
    ));
  }

  // Refill is continuous, which changes what waiting means.
  findings.push(f(
    "RL-CONTINUOUS-REFILL", "info", "cost",
    "The reset is when the bucket is FULL again, not a window boundary",
    "reset",
    "Both providers use a token bucket that refills continuously, so capacity comes back gradually rather than all at once at the reset. Waiting the whole reset is safe and is usually much longer than necessary.",
    "Back off with jitter and retry sooner than the reset, or pace requests so the bucket never empties. On a 429 the retry-after header is the authoritative wait.",
  ));

  if (status === "429" || retryAfter !== undefined) {
    const wait = retryAfter === undefined ? undefined : parseDuration(retryAfter);
    findings.push(f(
      "RL-RETRY-AFTER", "high", "reliability",
      retryAfter === undefined
        ? "A 429 with no retry-after header"
        : `retry-after says ${retryAfter}${wait !== undefined ? `, which is ${humanSeconds(wait)}` : ""}`,
      "retry-after",
      retryAfter === undefined
        ? "Without it there is nothing authoritative to wait for, so the reset values above are the best available signal."
        : "This is the provider telling you exactly how long to wait, and it takes precedence over anything computed from the reset fields. Retrying sooner is what turns a brief limit into a sustained one.",
      "Respect retry-after exactly, then add jitter so a fleet of clients does not all return at the same instant.",
    ));
  }

  const widest = Math.max(...buckets.map((b) => b.name.length), 12);
  const panel: string[] = [];
  panel.push(`${"bucket".padEnd(widest)}  ${"remaining".padStart(10)}  ${"limit".padStart(10)}  ${"left".padStart(6)}  resets in`);
  panel.push("-".repeat(widest + 44));
  for (const b of buckets) {
    const share = pct(b);
    panel.push(
      `${b.name.padEnd(widest)}  ${String(b.remaining ?? "?").padStart(10)}  ${String(b.limit ?? "?").padStart(10)}  ` +
      `${(share === undefined ? "?" : `${(share * 100).toFixed(0)}%`).padStart(6)}  ` +
      `${b.resetSeconds === undefined ? (b.reset ?? "(none)") : humanSeconds(b.resetSeconds)}`,
    );
  }
  panel.push("");
  panel.push(`Provider  ${[...providers].join(" and ")}`);
  panel.push(`Reset is  ${providers.has("anthropic") && providers.has("openai") ? "both an absolute timestamp AND a duration" : providers.has("anthropic") ? "an absolute RFC 3339 timestamp" : "a relative duration"}`);
  if (tightest !== undefined) panel.push(`Tightest  ${tightest.name}`);

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `About to be rate limited on ${tightest?.name ?? "a bucket"}`
        : tightest !== undefined
          ? `${buckets.length} bucket${buckets.length === 1 ? "" : "s"}, tightest is ${tightest.name} at ${((pct(tightest) ?? 1) * 100).toFixed(0)}%`
          : `${buckets.length} bucket${buckets.length === 1 ? "" : "s"} reported`,
      detail: "Any bucket reaching zero returns 429, so the binding one is whichever has the smallest share of its limit left.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Buckets",
  };
}
