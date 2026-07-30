// Three tools about S3, chosen because each one has a rule that is invisible
// until it costs you something.
//
//   analyzeLifecyclePolicy - transitions have MINIMUM BILLABLE DURATIONS that
//                            are separate from the transition day, so expiring
//                            an object before the minimum still bills the
//                            minimum. And an incomplete multipart upload is
//                            billed forever while being invisible in every
//                            object listing.
//   decodePresignedUrl     - a presigned URL signed with TEMPORARY credentials
//                            dies with the session, whatever X-Amz-Expires
//                            says, and no presigned URL can be revoked.
//
// The presigned URL decoder handles a real signature, so nothing derived from
// X-Amz-Signature or X-Amz-Security-Token is ever put into a finding. They are
// reported by name and length only, per the rule in README.md.

import { type AnalysisResult, type Finding } from "./findings";
import { asArray } from "./iam";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const badJson = (e: unknown, what: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: "Not valid JSON",
    detail: `${e instanceof Error ? e.message : String(e)}. ${what}`,
  },
  findings: [],
});

// ---------------------------------------------------------------------------
// 1. Lifecycle configuration
// ---------------------------------------------------------------------------

/**
 * Minimum billable storage duration per class, in days. This is the number
 * nobody has in their head: it is charged whether or not the object survives
 * that long, so a lifecycle that archives at 30 and expires at 60 pays for 90
 * days of Glacier for 30 days of storage.
 *
 * Checked against the AWS storage class documentation on 2026-07-30.
 */
const MINIMUM_DURATION_CHECKED = "2026-07-30";
const MINIMUM_DAYS: Record<string, number> = {
  STANDARD_IA: 30,
  ONEZONE_IA: 30,
  GLACIER_IR: 90,
  GLACIER: 90,
  DEEP_ARCHIVE: 180,
  INTELLIGENT_TIERING: 0,
};

/**
 * The order a lifecycle transition may move through. S3 will not transition
 * back up this list, so a rule that tries to is rejected rather than ignored.
 */
const WATERFALL = [
  "STANDARD",
  "INTELLIGENT_TIERING",
  "STANDARD_IA",
  "ONEZONE_IA",
  "GLACIER_IR",
  "GLACIER",
  "DEEP_ARCHIVE",
];

/** Transitions S3 refuses before this many days, as an API error. */
const EARLIEST_TRANSITION: Record<string, number> = {
  STANDARD_IA: 30,
  ONEZONE_IA: 30,
};

interface Transition {
  Days?: number;
  Date?: string;
  StorageClass?: string;
}

interface LifecycleRule {
  ID?: string;
  Status?: string;
  Prefix?: string;
  Filter?: unknown;
  Transitions?: Transition | Transition[];
  Transition?: Transition | Transition[];
  Expiration?: Obj;
  NoncurrentVersionExpiration?: Obj;
  NoncurrentVersionTransitions?: unknown;
  AbortIncompleteMultipartUpload?: Obj;
}

const filterPrefix = (r: LifecycleRule): string | null => {
  if (typeof r.Prefix === "string") return r.Prefix;
  if (!isObj(r.Filter)) return null;
  if (typeof r.Filter.Prefix === "string") return r.Filter.Prefix;
  if (isObj(r.Filter.And) && typeof r.Filter.And.Prefix === "string") {
    return r.Filter.And.Prefix;
  }
  return null;
};

/** Whether the rule narrows to anything at all, prefix or tag or size. */
const hasFilter = (r: LifecycleRule): boolean => {
  if (typeof r.Prefix === "string" && r.Prefix !== "") return true;
  if (!isObj(r.Filter)) return false;
  const keys = Object.keys(r.Filter);
  if (keys.length === 0) return false;
  if (keys.length === 1 && r.Filter.Prefix === "") return false;
  return true;
};

export const analyzeLifecyclePolicy = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste the output of aws s3api get-bucket-lifecycle-configuration, or a Rules array.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(src);
  } catch (e) {
    return badJson(e, "A lifecycle configuration is JSON with a Rules array.");
  }

  const rules: LifecycleRule[] = Array.isArray(parsed)
    ? (parsed as LifecycleRule[])
    : isObj(parsed) && Array.isArray(parsed.Rules)
      ? (parsed.Rules as LifecycleRule[])
      : [];

  if (rules.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No rules found",
        detail:
          "Expected a Rules array. A bucket with no lifecycle configuration returns NoSuchLifecycleConfiguration rather than an empty one, which is itself worth knowing.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  let anyAbort = false;
  let anyEnabled = false;
  const enabledPrefixes: { id: string; prefix: string }[] = [];

  for (const [i, r] of rules.entries()) {
    const id = typeof r.ID === "string" && r.ID !== "" ? r.ID : `rule ${i + 1}`;
    const enabled = r.Status === "Enabled";
    if (enabled) anyEnabled = true;
    if (isObj(r.AbortIncompleteMultipartUpload) && enabled) anyAbort = true;

    const transitions = asArray(r.Transitions ?? r.Transition).filter((t): t is Transition =>
      isObj(t),
    );
    const expiryDays =
      isObj(r.Expiration) && typeof r.Expiration.Days === "number"
        ? r.Expiration.Days
        : null;

    rows.push(
      `${id}: ${enabled ? "Enabled" : "Disabled"}, ${transitions.length} transition(s)${
        expiryDays === null ? "" : `, expires at day ${expiryDays}`
      }`,
    );

    if (!enabled) {
      add({
        id: "AWS_S3_LIFECYCLE_RULE_DISABLED",
        severity: "medium",
        lens: "validity",
        title: "Rule is disabled, so nothing in it runs",
        resource: id,
        detail:
          "A disabled rule stays in the configuration and reads exactly like a working one. Reviews of a lifecycle usually count the rules rather than the enabled rules.",
        fix: 'Set "Status": "Enabled", or delete the rule so it stops being mistaken for coverage.',
      });
      continue;
    }

    if (!hasFilter(r)) {
      add({
        id: "AWS_S3_LIFECYCLE_NO_FILTER",
        severity: "medium",
        lens: "reliability",
        title: "Rule applies to every object in the bucket",
        resource: id,
        detail:
          "An empty filter is not a mistake in itself, but it means anything added to this bucket later is covered by it without anybody deciding that.",
        fix: 'Narrow with "Filter": { "Prefix": "logs/" } or a tag, unless the whole bucket really is one kind of data.',
      });
    }

    const prefix = filterPrefix(r);
    if (prefix !== null) enabledPrefixes.push({ id, prefix });

    // Transition ordering against the waterfall, and against the expiry.
    let previousRank = 0;
    let previousDay = -1;
    const sorted = [...transitions].sort(
      (a, b) => (a.Days ?? 0) - (b.Days ?? 0),
    );

    for (const t of sorted) {
      const cls = typeof t.StorageClass === "string" ? t.StorageClass : "";
      const days = typeof t.Days === "number" ? t.Days : null;
      const rank = WATERFALL.indexOf(cls);

      if (cls === "") {
        add({
          id: "AWS_S3_LIFECYCLE_TRANSITION_NO_CLASS",
          severity: "high",
          lens: "validity",
          title: "Transition has no StorageClass",
          resource: id,
          detail: "S3 rejects the whole configuration, not just this rule.",
          fix: `Set StorageClass to one of ${WATERFALL.slice(1).join(", ")}.`,
        });
        continue;
      }

      if (rank === -1) {
        add({
          id: "AWS_S3_LIFECYCLE_UNKNOWN_CLASS",
          severity: "high",
          lens: "validity",
          title: `${cls} is not a storage class a lifecycle can transition to`,
          resource: id,
          detail:
            "S3 rejects the configuration. Note that the console and the API spell some of these differently, and the API names are the ones that count here.",
          fix: `Use one of ${WATERFALL.slice(1).join(", ")}.`,
        });
        continue;
      }

      if (rank < previousRank) {
        add({
          id: "AWS_S3_LIFECYCLE_TRANSITION_BACKWARDS",
          severity: "high",
          lens: "validity",
          title: `Cannot transition back up to ${cls}`,
          resource: id,
          detail:
            "Lifecycle transitions only move down the chain toward colder storage. Moving an object back is a copy, not a lifecycle rule.",
          fix: "Remove the backwards transition. To bring archived data back, restore it and copy it over itself.",
        });
      }
      previousRank = Math.max(previousRank, rank);

      const earliest = EARLIEST_TRANSITION[cls];
      if (earliest !== undefined && days !== null && days < earliest) {
        add({
          id: "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY",
          severity: "high",
          lens: "validity",
          title: `S3 refuses a transition to ${cls} before day ${earliest}`,
          resource: id,
          detail: `This is an API error on the whole configuration rather than a rule that is quietly skipped. Day ${days} is not allowed.`,
          fix: `Set Days to ${earliest} or more, or transition to GLACIER_IR instead, which has no earliest day.`,
        });
      }

      const minimum = MINIMUM_DAYS[cls] ?? 0;
      if (minimum > 0 && days !== null && expiryDays !== null) {
        const lived = expiryDays - days;
        if (lived > 0 && lived < minimum) {
          add({
            id: "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION",
            severity: "medium",
            lens: "cost",
            title: `Objects are billed ${minimum} days of ${cls} but only stored for ${lived}`,
            resource: id,
            detail: `${cls} has a minimum billable duration of ${minimum} days, charged whether or not the object survives that long. Transitioning at day ${days} and expiring at day ${expiryDays} pays the full ${minimum} days either way.`,
            fix: `Either expire at day ${days + minimum} or later so the storage is used, or drop the transition and expire straight from Standard.`,
          });
        }
      }

      if (days !== null && expiryDays !== null && days >= expiryDays) {
        add({
          id: "AWS_S3_LIFECYCLE_TRANSITION_AFTER_EXPIRY",
          severity: "high",
          lens: "validity",
          title: `Transition at day ${days} never runs, because objects expire at day ${expiryDays}`,
          resource: id,
          detail:
            "The object is gone before the transition is due, so the rule reads like an archival policy and archives nothing.",
          fix: `Move the transition before day ${expiryDays}, or remove it.`,
        });
      }

      if (days !== null && days === previousDay) {
        add({
          id: "AWS_S3_LIFECYCLE_TRANSITIONS_SAME_DAY",
          severity: "medium",
          lens: "validity",
          title: `Two transitions on day ${days}`,
          resource: id,
          detail: "S3 rejects a rule with two transitions on the same day.",
          fix: "Give each transition its own day.",
        });
      }
      if (days !== null) previousDay = days;

      if (cls === "STANDARD_IA" || cls === "ONEZONE_IA") {
        add({
          id: "AWS_S3_LIFECYCLE_SMALL_OBJECTS_NOT_TRANSITIONED",
          severity: "info",
          lens: "cost",
          title: "Objects under 128 KB are not transitioned to IA at all",
          resource: id,
          detail:
            "S3 skips them, because the transition request would cost more than the saving. A bucket of small objects can have a lifecycle that appears to do nothing, and be working exactly as documented.",
          fix: "Check the object size distribution before assuming the rule covers the bucket. For many small objects, Intelligent-Tiering or nothing at all is usually better.",
        });
      }

      if (cls === "ONEZONE_IA") {
        add({
          id: "AWS_S3_LIFECYCLE_ONEZONE_IS_ONE_AZ",
          severity: "medium",
          lens: "reliability",
          title: "One Zone-IA is lost if its availability zone is",
          resource: id,
          detail:
            "It is the one S3 class without multi-AZ durability, and a lifecycle rule moves data there long after whoever wrote it has stopped thinking about the bucket.",
          fix: "Use it only for data you can regenerate. For anything else, STANDARD_IA is the same latency with the usual durability.",
        });
      }

      if (cls === "GLACIER" || cls === "DEEP_ARCHIVE" || cls === "GLACIER_IR") {
        add({
          id: "AWS_S3_LIFECYCLE_GLACIER_OVERHEAD",
          severity: "info",
          lens: "cost",
          title: `${cls} adds 40 KB of billable overhead per object`,
          resource: id,
          detail:
            "8 KB at Standard rates for the name and metadata, plus 32 KB at the archive rate for the index. For objects smaller than that, archiving costs more than leaving them where they are.",
          fix: "Aggregate small objects before archiving, or leave them in Standard.",
        });
      }
    }

    // Versioning. The rule people miss is that Expiration on a versioned
    // bucket does not delete anything.
    if (expiryDays !== null && !isObj(r.NoncurrentVersionExpiration)) {
      add({
        id: "AWS_S3_LIFECYCLE_NO_NONCURRENT_EXPIRATION",
        severity: "high",
        lens: "cost",
        title: "Expiration deletes nothing on a versioned bucket",
        resource: id,
        detail:
          "On a versioned bucket, expiring an object writes a delete marker and keeps every previous version at full price. The console shows the object as gone and the bill does not change.",
        fix: 'Add "NoncurrentVersionExpiration": { "NoncurrentDays": 30 }. If the bucket is not versioned, this rule is harmless.',
      });
    }

    if (isObj(r.NoncurrentVersionExpiration) && !isObj(r.Expiration)) {
      add({
        id: "AWS_S3_LIFECYCLE_NO_EXPIRED_DELETE_MARKER",
        severity: "low",
        lens: "cost",
        title: "Delete markers are left behind once every version is gone",
        resource: id,
        detail:
          "An object whose versions have all expired keeps its delete marker, which is billed as a zero-byte object and slows down every list operation over the prefix.",
        fix: 'Add "Expiration": { "ExpiredObjectDeleteMarker": true }. It cannot be combined with a Days or Date expiration in the same rule.',
      });
    }
  }

  if (anyEnabled && !anyAbort) {
    add({
      id: "AWS_S3_LIFECYCLE_NO_ABORT_MULTIPART",
      severity: "high",
      lens: "cost",
      title: "Nothing cleans up incomplete multipart uploads",
      resource: "the configuration",
      detail:
        "Parts of an upload that never completed are stored and billed indefinitely, and they do not appear in the console's object list or in a bucket's object count. Buckets have been found holding more in abandoned parts than in objects.",
      fix: 'Add a rule with "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 } and no filter. Run aws s3api list-multipart-uploads first to see what is already there.',
    });
  }

  for (let i = 0; i < enabledPrefixes.length; i += 1) {
    for (let j = i + 1; j < enabledPrefixes.length; j += 1) {
      const a = enabledPrefixes[i];
      const b = enabledPrefixes[j];
      if (a.prefix.startsWith(b.prefix) || b.prefix.startsWith(a.prefix)) {
        add({
          id: "AWS_S3_LIFECYCLE_OVERLAPPING_RULES",
          severity: "medium",
          lens: "cost",
          title: `${a.id} and ${b.id} both cover the same objects`,
          resource: `${a.id}, ${b.id}`,
          detail:
            "S3 does not pick one rule and ignore the other. It resolves the overlap toward the lower cost, so the shorter expiration and the cheaper transition win, which is rarely the one somebody had in mind when they added the second rule.",
          fix: "Make the prefixes disjoint, or fold them into one rule so the intent is written down rather than inferred.",
        });
      }
    }
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title: `${rules.length} rule${rules.length === 1 ? "" : "s"} read`,
      detail: `Minimum billable durations checked against the AWS storage class documentation on ${MINIMUM_DURATION_CHECKED}. Nothing here contacts AWS.`,
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Rules",
  };
};

// ---------------------------------------------------------------------------
// 2. Presigned URL
// ---------------------------------------------------------------------------

/** The SigV4 maximum, in seconds. Seven days. */
const MAX_PRESIGN_SECONDS = 604800;

const plural = (value: string, unit: string): string =>
  `${value} ${value === "1" ? unit : `${unit}s`}`;

const duration = (seconds: number): string => {
  if (seconds < 60) return plural(String(seconds), "second");
  if (seconds < 3600) return plural(String(Math.round(seconds / 60)), "minute");
  if (seconds < 86400) {
    return plural((seconds / 3600).toFixed(seconds % 3600 === 0 ? 0 : 1), "hour");
  }
  return plural((seconds / 86400).toFixed(seconds % 86400 === 0 ? 0 : 1), "day");
};

/** `20260730T120000Z` to a Date, which is the only format X-Amz-Date takes. */
const parseAmzDate = (v: string): Date | null => {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v);
  if (m === null) return null;
  const at = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
  return Number.isNaN(at) ? null : new Date(at);
};

export const decodePresignedUrl = (src: string): AnalysisResult => {
  const text = src.trim();
  if (text === "") {
    return empty(
      "decode",
      "Paste a presigned S3 URL. Everything happens in this page, and the signature is never put into any output.",
    );
  }

  let url: URL;
  try {
    url = new URL(text.split(/\s+/)[0]);
  } catch {
    return {
      verdict: {
        ok: false,
        title: "Not a URL",
        detail:
          "Expected something starting with https://. A presigned URL carries its whole signature in the query string, so it must be complete to read.",
      },
      findings: [],
    };
  }

  const q = url.searchParams;
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const algorithm = q.get("X-Amz-Algorithm");
  const credential = q.get("X-Amz-Credential");
  const amzDate = q.get("X-Amz-Date");
  const expires = q.get("X-Amz-Expires");
  const signedHeaders = q.get("X-Amz-SignedHeaders");
  const signature = q.get("X-Amz-Signature");
  const token = q.get("X-Amz-Security-Token");

  // SigV2, which is a different animal: Expires is an absolute epoch second
  // rather than a duration, and there is no seven day ceiling.
  const v2Key = q.get("AWSAccessKeyId");
  const v2Expires = q.get("Expires");

  if (algorithm === null && v2Key !== null) {
    const at = v2Expires === null ? null : new Date(Number(v2Expires) * 1000);
    add({
      id: "AWS_PRESIGN_SIGV2",
      severity: "high",
      lens: "security",
      title: "This is a SigV2 URL, not SigV4",
      resource: url.pathname,
      detail:
        "SigV2's Expires is an absolute Unix timestamp rather than a number of seconds, and it has no seven day ceiling, so these URLs are routinely signed to expire years away. SigV2 is unsupported in every region created after January 2014.",
      fix: "Re-sign with SigV4. Any current SDK does this by default.",
      evidence:
        at === null || Number.isNaN(at.getTime())
          ? undefined
          : `Expires ${at.toISOString()}`,
    });
  } else if (algorithm !== "AWS4-HMAC-SHA256") {
    return {
      verdict: {
        ok: false,
        title: "Not a presigned URL",
        detail:
          "No X-Amz-Algorithm and no AWSAccessKeyId. This looks like a plain S3 URL, which means access depends entirely on the bucket policy rather than on a signature.",
      },
      findings: [],
    };
  }

  const rows: string[] = [];
  rows.push(`Host       ${url.hostname}`);
  rows.push(`Key        ${decodeURIComponent(url.pathname).replace(/^\//, "")}`);

  // The credential scope is the useful half of the URL: it names the account's
  // key id, the date, the region and the service, none of which is secret.
  if (credential !== null) {
    const parts = credential.split("/");
    if (parts.length >= 5) {
      const [keyId, scopeDate, region, service] = parts;
      rows.push(`Key id     ${keyId}`);
      rows.push(`Scope      ${scopeDate} ${region} ${service}`);
      if (keyId.startsWith("ASIA")) {
        rows.push(`Credential temporary (ASIA)`);
      } else if (keyId.startsWith("AKIA")) {
        rows.push(`Credential permanent IAM user key (AKIA)`);
      }
    } else {
      rows.push(`Credential ${credential}`);
    }
  }

  const signedAt = amzDate === null ? null : parseAmzDate(amzDate);
  const ttl = expires === null ? null : Number(expires);

  if (signedAt !== null) rows.push(`Signed     ${signedAt.toISOString()}`);
  if (ttl !== null && Number.isFinite(ttl)) rows.push(`Valid for  ${duration(ttl)}`);
  if (signedAt !== null && ttl !== null && Number.isFinite(ttl)) {
    rows.push(`Expires    ${new Date(signedAt.getTime() + ttl * 1000).toISOString()}`);
  }
  if (signedHeaders !== null) rows.push(`Signed headers ${signedHeaders}`);

  // Neither of these is ever echoed. Presence and length only.
  if (signature !== null) rows.push(`Signature  present, ${signature.length} characters, not shown`);
  if (token !== null) rows.push(`Session token present, ${token.length} characters, not shown`);

  const keyId = credential === null ? "" : credential.split("/")[0];
  const temporary = keyId.startsWith("ASIA") || token !== null;

  if (temporary && ttl !== null && ttl > 3600) {
    add({
      id: "AWS_PRESIGN_OUTLIVES_ITS_SESSION",
      severity: "high",
      lens: "reliability",
      title: `Signed for ${duration(ttl)}, but the credential expires first`,
      resource: url.pathname,
      detail:
        "This was signed with temporary credentials, so the URL stops working when the session behind it ends, whatever X-Amz-Expires says. On an EC2 instance role or a Lambda that is usually an hour or less, and there is nothing in the URL that says when.",
      fix: "Sign with a credential that lives at least as long as the link, or accept the shorter life. A role session assumed with a longer MaxSessionDuration is the usual answer.",
    });
  }

  if (ttl !== null && ttl > MAX_PRESIGN_SECONDS) {
    add({
      id: "AWS_PRESIGN_OVER_MAXIMUM",
      severity: "high",
      lens: "validity",
      title: `X-Amz-Expires is ${duration(ttl)}, over the SigV4 maximum of seven days`,
      resource: url.pathname,
      detail:
        "S3 refuses the request with AuthorizationQueryParametersError. The error names the parameter rather than the ceiling, so it reads like a signing bug.",
      fix: "Use 604800 seconds or fewer, and hand out a short-lived link from an endpoint rather than a long-lived one from a file.",
    });
  }

  if (ttl !== null && ttl > 86400 && ttl <= MAX_PRESIGN_SECONDS && !temporary) {
    add({
      id: "AWS_PRESIGN_LONG_LIVED",
      severity: "medium",
      lens: "security",
      title: `Anybody holding this URL has access for ${duration(ttl)}`,
      resource: url.pathname,
      detail:
        "A presigned URL is a bearer credential. It will be in browser history, in a proxy log, in whatever chat application it was pasted into, and it works from anywhere until it expires.",
      fix: "Sign for minutes rather than days and re-sign on demand. If a long link is genuinely needed, put it behind something you can revoke.",
    });
  }

  if (signedAt !== null && ttl !== null && Number.isFinite(ttl)) {
    const expiresAt = signedAt.getTime() + ttl * 1000;
    if (expiresAt < Date.now()) {
      add({
        id: "AWS_PRESIGN_ALREADY_EXPIRED",
        severity: "info",
        lens: "validity",
        title: "This URL has already expired",
        resource: url.pathname,
        detail: `It stopped working at ${new Date(expiresAt).toISOString()}. S3 answers an expired presigned URL with AccessDenied and "Request has expired", which is easy to read as a permissions problem.`,
        fix: "Sign a new one. Nothing about the object or the bucket needs changing.",
      });
    }
  }

  add({
    id: "AWS_PRESIGN_CANNOT_BE_REVOKED",
    severity: "info",
    lens: "security",
    title: "There is no way to cancel a presigned URL",
    resource: url.pathname,
    detail:
      "No API call invalidates one. The only ways to stop it are to remove the signer's permission to the object, delete or rotate the credential that signed it, or delete the object.",
    fix: "Keep the expiry short. That is the only control you have after the link leaves your hands.",
  });

  add({
    id: "AWS_PRESIGN_CARRIES_SIGNER_PERMISSIONS",
    severity: "info",
    lens: "security",
    title: "The URL grants exactly what the signer could do, at the moment it was signed",
    resource: url.pathname,
    detail:
      "Signing does not narrow anything. A presigned PUT made by a role with s3:* is a write with that role's authority, and the recipient never authenticates as themselves.",
    fix: "Sign with a role scoped to the one object and the one action, not with the application's general role.",
  });

  if (signedHeaders !== null && !signedHeaders.split(";").includes("content-type")) {
    add({
      id: "AWS_PRESIGN_CONTENT_TYPE_UNSIGNED",
      severity: "low",
      lens: "security",
      title: "Content-Type is not signed, so the uploader chooses it",
      resource: url.pathname,
      detail:
        "For an upload URL that means the stored object can claim to be text/html, which matters if anything later serves the bucket to a browser. Only the headers listed in X-Amz-SignedHeaders are pinned by the signature.",
      fix: "Sign the Content-Type, or use a presigned POST policy, which can constrain the type and the size in a way a presigned PUT cannot.",
    });
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title: "Presigned URL read",
      detail:
        "The signature and any session token are reported by length only and never appear in the output or the export.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "What the URL says",
    formattedNote:
      "Everything above comes from the query string. Nothing was sent anywhere, and the signature is not shown.",
  };
};
