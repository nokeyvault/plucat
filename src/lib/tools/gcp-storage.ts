// Cloud Storage buckets and the signed URLs that reach into them.
//
// **A bucket has two access systems and only one of them is visible.** Without
// uniform bucket-level access, per-object ACLs apply as well as IAM, so a
// single object can be public while the bucket's IAM policy says nothing of the
// sort, and the console's permissions page shows the IAM half. Turning uniform
// access on disables ACLs entirely, which is the only way to have one answer to
// "who can read this".
//
// **Public access prevention is the control that outranks both.** Set to
// `enforced`, `allUsers` and `allAuthenticatedUsers` cannot be granted at all,
// whatever an IAM policy or an ACL says. Left `inherited`, it follows an
// organisation policy that may not exist.
//
// **`allAuthenticatedUsers` is not "our users".** It is everyone with a Google
// account, which is most of the internet with an extra step. It reads like a
// restriction and is one of the widest grants available.
//
// And the signed URL half: **a signed URL is a bearer token written into a URL**,
// so it goes wherever URLs go, into browser history, referer headers, proxy
// logs and CDN caches, and it works for whoever has it until it expires. V4
// caps that at seven days, which is the one hard limit worth knowing.
//
// Nothing here calls Google. Signature verification would need the signer's
// key, which is exactly the thing that must never be pasted anywhere.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// =============================================================================
// 1. Bucket configuration
// =============================================================================

/**
 * Minimum storage duration per class, in days.
 *
 * Same shape as Azure's, different numbers, and billed the same way: leave
 * early and the remainder is charged anyway. Standard has none.
 */
export const CLASS_MINIMUM_DAYS: Record<string, number> = {
  NEARLINE: 30,
  COLDLINE: 90,
  ARCHIVE: 365,
};

/** Members that mean "the public", and what each one actually covers. */
export const PUBLIC_MEMBERS: Record<string, string> = {
  allUsers: "anyone at all, with no account and no authentication",
  allAuthenticatedUsers: "anyone with a Google account, which is most of the internet with an extra step",
};

export interface BucketConfig {
  name: string;
  uniformBucketLevelAccess: boolean;
  /** The date after which uniform access can no longer be reverted. */
  uniformLockedUntil?: string;
  publicAccessPrevention: string;
  versioningEnabled: boolean;
  storageClass: string;
  retentionPeriodSeconds?: number;
  retentionLocked: boolean;
  softDeleteSeconds?: number;
  requesterPays: boolean;
  /** Members from an IAM policy pasted alongside, when there is one. */
  publicGrants: Array<{ member: string; role: string }>;
  /** Object ACL entries pasted alongside, when there are any. */
  publicAcls: string[];
  hasLifecycle: boolean;
  logging: boolean;
}

export const parseBucket = (doc: unknown): BucketConfig | null => {
  if (!isRecord(doc)) return null;
  const iamConfig = isRecord(doc.iamConfiguration) ? doc.iamConfiguration : {};
  const ubla = isRecord(iamConfig.uniformBucketLevelAccess) ? iamConfig.uniformBucketLevelAccess : {};
  const pap = isRecord(iamConfig.publicAccessPrevention)
    ? "inherited" : String(iamConfig.publicAccessPrevention ?? "inherited");
  const versioning = isRecord(doc.versioning) ? doc.versioning : {};
  const retention = isRecord(doc.retentionPolicy) ? doc.retentionPolicy : undefined;
  const softDelete = isRecord(doc.softDeletePolicy) ? doc.softDeletePolicy : undefined;
  const billing = isRecord(doc.billing) ? doc.billing : {};
  const lifecycle = isRecord(doc.lifecycle) ? doc.lifecycle : undefined;
  const logging = isRecord(doc.logging) ? doc.logging : undefined;

  if (doc.name === undefined && doc.iamConfiguration === undefined && doc.storageClass === undefined) {
    return null;
  }

  // An IAM policy can be pasted in the same document, either as a sibling
  // `iamPolicy` or as the `bindings` array on its own.
  const policy = isRecord(doc.iamPolicy) ? doc.iamPolicy : doc;
  const bindings = Array.isArray(policy.bindings) ? policy.bindings : [];
  const publicGrants: Array<{ member: string; role: string }> = [];
  for (const binding of bindings) {
    if (!isRecord(binding)) continue;
    const role = String(binding.role ?? "");
    const members = Array.isArray(binding.members) ? binding.members.map((m) => String(m)) : [];
    for (const member of members) {
      if (PUBLIC_MEMBERS[member] !== undefined) publicGrants.push({ member, role });
    }
  }

  const acl = Array.isArray(doc.acl) ? doc.acl : Array.isArray(doc.defaultObjectAcl) ? doc.defaultObjectAcl : [];
  const publicAcls: string[] = [];
  for (const entry of acl) {
    if (!isRecord(entry)) continue;
    const entity = String(entry.entity ?? "");
    if (PUBLIC_MEMBERS[entity] !== undefined) publicAcls.push(`${entity}: ${String(entry.role ?? "")}`);
  }

  const seconds = (value: unknown): number | undefined => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };

  return {
    name: String(doc.name ?? "bucket"),
    uniformBucketLevelAccess: ubla.enabled === true,
    uniformLockedUntil: typeof ubla.lockedTime === "string" ? ubla.lockedTime : undefined,
    publicAccessPrevention: pap,
    versioningEnabled: versioning.enabled === true,
    storageClass: String(doc.storageClass ?? "STANDARD").toUpperCase(),
    retentionPeriodSeconds: retention === undefined ? undefined : seconds(retention.retentionPeriod),
    retentionLocked: retention !== undefined && retention.isLocked === true,
    softDeleteSeconds: softDelete === undefined ? undefined : seconds(softDelete.retentionDurationSeconds),
    requesterPays: billing.requesterPays === true,
    publicGrants,
    publicAcls,
    hasLifecycle: lifecycle !== undefined && Array.isArray(lifecycle.rule) && lifecycle.rule.length > 0,
    logging: logging !== undefined,
  };
};

export function analyzeBucket(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste a bucket, from gcloud storage buckets describe --format=json. Include the IAM policy in the same document if you have it." },
      findings: [],
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return { verdict: { ok: false, title: "Not valid JSON", detail: (e as Error).message }, findings: [] };
  }

  const b = parseBucket(doc);
  if (b === null) {
    return {
      verdict: { ok: false, title: "Not a bucket", detail: "Expected an object with a name, an iamConfiguration or a storageClass, which is what gcloud storage buckets describe prints." },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // --- THE finding: two access systems ---------------------------------------------
  if (!b.uniformBucketLevelAccess) {
    findings.push(f(
      "BUCKET-NO-UNIFORM-ACCESS", "high", "security",
      "Uniform bucket-level access is off, so per-object ACLs apply as well as IAM",
      "iamConfiguration",
      "There are two access systems and the console's permissions page shows one of them. A single object can carry an ACL making it public while the bucket's IAM policy grants nothing, and an audit of the IAM policy sees nothing wrong. Objects also inherit a default ACL at upload, so an object written by a client library can be public without anything in the bucket configuration saying so.",
      "Turn uniform bucket-level access on, which disables ACLs entirely and leaves one answer to who can read this. Check for objects relying on ACLs first, because they stop being readable the moment it is on.",
    ));
    if (b.uniformLockedUntil !== undefined) {
      findings.push(f(
        "BUCKET-UNIFORM-LOCK-WINDOW", "info", "validity",
        `Uniform access can be reverted until ${b.uniformLockedUntil}`,
        "iamConfiguration",
        "There is a 90 day window after enabling it in which the change can be undone. After that it is permanent for the life of the bucket. That is a feature rather than a trap, and it is worth knowing which side of the date you are on before planning a rollback.",
        "If it is going to stay on, nothing to do. If you are testing, note the date.",
      ));
    }
  }

  if (b.publicAccessPrevention !== "enforced") {
    findings.push(f(
      "BUCKET-NO-PUBLIC-PREVENTION", "high", "security",
      `publicAccessPrevention is ${b.publicAccessPrevention}, so allUsers can still be granted`,
      "publicAccessPrevention",
      "Enforced is the control that outranks both IAM and ACLs: with it set, allUsers and allAuthenticatedUsers cannot be granted at all and an attempt fails rather than succeeding quietly. Inherited means it follows an organisation policy, which may not exist, and then nothing stops a public grant.",
      "Set it to enforced on any bucket that should never be public, which is most of them. It is one API call and it closes the whole class.",
    ));
  }

  for (const grant of b.publicGrants) {
    findings.push(f(
      "BUCKET-PUBLIC-GRANT", "critical", "security",
      `${grant.member} has ${grant.role}`,
      grant.member,
      `${PUBLIC_MEMBERS[grant.member]}. ${grant.member === "allAuthenticatedUsers" ? "It reads like a restriction, which is what makes it worse than allUsers: somebody chose it believing it meant their own organisation." : "Anyone who finds the URL can read it, and bucket names are guessable."} ${/(admin|writer|creator|owner)/i.test(grant.role) ? "This role can WRITE, so the public can also put objects in the bucket and change what is there." : ""}`,
      "Remove the binding. If the content is genuinely public, serve it through a load balancer or a CDN with its own access controls rather than exposing the bucket, and set publicAccessPrevention to enforced afterwards so it cannot come back.",
      `${grant.role}`,
    ));
  }

  for (const acl of b.publicAcls) {
    findings.push(f(
      "BUCKET-PUBLIC-ACL", "critical", "security",
      `A public ACL entry: ${acl}`,
      "acl",
      "An ACL grant is invisible from the IAM policy, so this does not appear in an audit of bindings. It is also the reason uniform bucket-level access exists.",
      "Remove it and turn uniform bucket-level access on, which removes the whole mechanism rather than this one entry.",
    ));
  }

  // --- durability ---------------------------------------------------------------------
  if (!b.versioningEnabled) {
    findings.push(f(
      "BUCKET-NO-VERSIONING", "medium", "reliability",
      "Object versioning is off, so an overwrite is permanent",
      "versioning",
      "Writing a new object over an existing one replaces it with nothing kept. That is the shape of most accidental data loss: a job writes an empty or truncated file over a good one, and the good one never existed as far as the bucket is concerned.",
      "Enable versioning, and add a lifecycle rule with numNewerVersions so old versions expire rather than accumulating forever.",
    ));
  }

  if (b.softDeleteSeconds === undefined) {
    findings.push(f(
      "BUCKET-NO-SOFT-DELETE", "medium", "reliability",
      "No soft delete policy, so a deleted object is gone immediately",
      "softDeletePolicy",
      "Soft delete retains deleted objects for a window and is separate from versioning: versioning covers overwrites, soft delete covers deletes, and a bucket needs both to survive an ordinary mistake. Newer buckets get a default retention; older ones have none.",
      "Set a soft delete retention of at least seven days. It is billed as storage for what it holds, so pair it with a realistic window rather than the maximum.",
    ));
  }

  if (b.retentionPeriodSeconds !== undefined && b.retentionLocked) {
    findings.push(f(
      "BUCKET-RETENTION-LOCKED", "info", "reliability",
      `The retention policy is LOCKED at ${(b.retentionPeriodSeconds / 86400).toFixed(0)} days and cannot be shortened or removed`,
      "retentionPolicy",
      "Locking is irreversible. Objects cannot be deleted before the retention period, and the bucket cannot be deleted while it holds any, by anyone, including an organisation administrator. That is the point for a compliance hold, and it is worth being certain about, because the only way out is waiting.",
      "Nothing to fix. Confirm the period is what was intended, because it can be extended and never reduced.",
    ));
  }

  // --- cost ---------------------------------------------------------------------------
  const minimum = CLASS_MINIMUM_DAYS[b.storageClass];
  if (minimum !== undefined) {
    findings.push(f(
      "BUCKET-CLASS-MINIMUM", "info", "cost",
      `${b.storageClass} has a ${minimum} day minimum storage duration`,
      "storageClass",
      `Deleting, overwriting or moving an object out of ${b.storageClass} before ${minimum} days is billed for the remainder anyway. With versioning on, a new version is a new object and the old one starts its own minimum, so a bucket that is overwritten often in a cold class costs far more than its storage figure suggests.`,
      `Use STANDARD for anything that changes, and reserve ${b.storageClass} for data that is written once. If a lifecycle rule moves objects here, check the delete rule is at least ${minimum} days later.`,
    ));
  }

  if (b.requesterPays) {
    findings.push(f(
      "BUCKET-REQUESTER-PAYS", "medium", "cost",
      "Requester pays is on, so every request must carry a billing project",
      "billing",
      "A client that does not set a user project gets a 400 rather than the object, and most client libraries do not set one by default. It shifts egress and operation costs to the caller, which is the point, and it breaks every existing caller the moment it is enabled.",
      "Make sure callers pass a billing project. In gsutil that is -u PROJECT, and in the client libraries it is a user project on the client or the bucket handle.",
    ));
  }

  if (!b.logging) {
    findings.push(f(
      "BUCKET-NO-LOGGING", "low", "reliability",
      "No usage logging configured",
      "logging",
      "Data access logs for Cloud Storage are off by default and are separate from admin activity logs, which are always on. So there is a record of the bucket being created and no record of anything being read from it, which is the half you need after an incident.",
      "Enable data access audit logs for storage.googleapis.com, or bucket usage logs if you want them delivered as objects. Both cost, so scope them to the buckets that matter.",
    ));
  }

  const rows = [
    ["Uniform access", b.uniformBucketLevelAccess ? "on" : "OFF, ACLs apply"],
    ["Public access prevention", b.publicAccessPrevention],
    ["Public grants", b.publicGrants.length === 0 && b.publicAcls.length === 0 ? "none" : `${b.publicGrants.length + b.publicAcls.length}`],
    ["Storage class", `${b.storageClass}${minimum !== undefined ? `, ${minimum} day minimum` : ""}`],
    ["Versioning", b.versioningEnabled ? "on" : "off"],
    ["Soft delete", b.softDeleteSeconds === undefined ? "OFF" : `${(b.softDeleteSeconds / 86400).toFixed(0)} days`],
    ["Retention policy", b.retentionPeriodSeconds === undefined ? "none" : `${(b.retentionPeriodSeconds / 86400).toFixed(0)} days${b.retentionLocked ? ", LOCKED" : ""}`],
    ["Requester pays", b.requesterPays ? "on" : "off"],
  ] as const;
  const width = Math.max(...rows.map(([label]) => label.length));
  const panel = [b.name, "", ...rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`)];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} public grant${criticals === 1 ? "" : "s"} on this bucket`
        : b.uniformBucketLevelAccess && b.publicAccessPrevention === "enforced"
          ? `${b.name}: uniform access on, public access prevented`
          : `${b.name}: nothing public in what was pasted`,
      detail: "Read from the bucket. Without uniform bucket-level access, individual OBJECTS can carry their own ACLs, and those are not in this document: a bucket that looks closed here can still be serving a public object.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Bucket",
  };
}

// =============================================================================
// 2. Signed URLs
// =============================================================================

/** The longest a V4 signed URL may live. V2 had no limit at all. */
export const V4_MAX_EXPIRY_SECONDS = 7 * 24 * 3600;

export interface SignedUrl {
  version: "v4" | "v2" | "unknown";
  bucket?: string;
  object?: string;
  /** The service account that signed it, out of X-Goog-Credential. */
  signer?: string;
  /** The credential scope's date, which is when signing happened. */
  credentialDate?: string;
  algorithm?: string;
  expiresSeconds?: number;
  /** V2's Expires is an absolute epoch second rather than a duration. */
  expiresAt?: Date;
  signedHeaders: string[];
  hasSignature: boolean;
}

/**
 * A Cloud Storage signed URL, V4 or the older V2.
 *
 * The two differ in a way that matters for reading them: V4's `X-Goog-Expires`
 * is a DURATION in seconds from the credential date, and V2's `Expires` is an
 * absolute epoch second. Reading one as the other gives an expiry in 1970 or in
 * the far future, and both look like a number.
 */
export const parseSignedUrl = (raw: string): SignedUrl | null => {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const q = url.searchParams;

  // The object path is either /BUCKET/OBJECT on storage.googleapis.com, or
  // /OBJECT on BUCKET.storage.googleapis.com.
  const path = url.pathname.replace(/^\//, "");
  const hostBucket = /^(.+)\.storage\.googleapis\.com$/.exec(url.host);
  const bucket = hostBucket !== null ? hostBucket[1] : path.split("/")[0];
  const object = hostBucket !== null ? path : path.split("/").slice(1).join("/");

  const credential = q.get("X-Goog-Credential");
  const expires = q.get("X-Goog-Expires");
  const legacyExpires = q.get("Expires");

  if (credential === null && legacyExpires === null && q.get("Signature") === null) return null;

  // X-Goog-Credential is EMAIL/DATE/LOCATION/SERVICE/REQUEST_TYPE, so the
  // service account and the signing date are both readable without any key.
  const parts = credential === null ? [] : credential.split("/");

  return {
    version: credential !== null ? "v4" : legacyExpires !== null ? "v2" : "unknown",
    bucket: bucket === "" ? undefined : bucket,
    object: object === "" ? undefined : decodeURIComponent(object),
    signer: parts[0],
    credentialDate: parts[1],
    algorithm: q.get("X-Goog-Algorithm") ?? undefined,
    expiresSeconds: expires === null ? undefined : Number(expires),
    expiresAt: legacyExpires !== null && Number.isFinite(Number(legacyExpires))
      ? new Date(Number(legacyExpires) * 1000)
      : undefined,
    signedHeaders: (q.get("X-Goog-SignedHeaders") ?? "").split(";").filter((x) => x !== ""),
    hasSignature: q.get("X-Goog-Signature") !== null || q.get("Signature") !== null,
  };
};

export function decodeSignedUrl(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to decode", detail: "Paste a Cloud Storage signed URL. Nothing is sent anywhere, and the signature is not verified, because that would need the signer's key." },
      findings: [],
    };
  }

  const u = parseSignedUrl(input);
  if (u === null) {
    return {
      verdict: { ok: false, title: "Not a signed URL", detail: "Expected a URL with X-Goog-Credential and X-Goog-Signature, or the older Expires and Signature pair." },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // --- THE finding: it is a bearer token in a URL --------------------------------------
  findings.push(f(
    "SIGNED-URL-BEARER", "info", "security",
    "A signed URL is a bearer token, and it is written into a URL",
    "url",
    "Whoever holds it has the access it encodes, with no identity check and nothing to revoke short of removing the signer's permission or deleting the object. Being a URL, it goes where URLs go: browser history, the Referer header on any page it links from, proxy and load balancer access logs, CDN caches, and whatever chat application somebody pastes it into.",
    "Keep the expiry as short as the workflow allows, and prefer a short-lived URL generated per request over a long one shared around. Never put one in a page that links onwards, because the Referer header carries it to the next site.",
  ));

  if (u.version === "v2") {
    findings.push(f(
      "SIGNED-URL-V2", "medium", "security",
      "This is a V2 signed URL, which has no maximum expiry",
      "Expires",
      "V2 predates the seven day cap, so an Expires value years in the future is accepted and works. It also uses a weaker canonicalisation. Most tooling now produces V4 by default, so a V2 URL usually means an old library or a hand-rolled signer.",
      "Move to V4 signing. The seven day cap is a feature: it puts a ceiling on how long a leaked URL is useful.",
    ));
  }

  if (u.expiresSeconds !== undefined) {
    if (!Number.isFinite(u.expiresSeconds)) {
      findings.push(f(
        "SIGNED-URL-BAD-EXPIRY", "high", "validity",
        "X-Goog-Expires is not a number",
        "X-Goog-Expires",
        "The value is a duration in seconds. A timestamp here, which is the natural mistake coming from V2 or from S3, is either rejected or read as an enormous duration.",
        "Use a duration in seconds from the signing time, not an absolute time.",
      ));
    } else if (u.expiresSeconds > V4_MAX_EXPIRY_SECONDS) {
      findings.push(f(
        "SIGNED-URL-OVER-MAX", "critical", "validity",
        `X-Goog-Expires is ${u.expiresSeconds} seconds and the V4 maximum is ${V4_MAX_EXPIRY_SECONDS}`,
        "X-Goog-Expires",
        "Seven days is a hard limit on V4, so this URL is rejected rather than long-lived. The failure is a 400 mentioning the expiration, which reads as a clock problem.",
        "Cap it at 604800 seconds. If a workflow needs longer access than seven days, it needs a credential rather than a URL.",
      ));
    } else if (u.expiresSeconds > 86400) {
      findings.push(f(
        "SIGNED-URL-LONG-EXPIRY", "medium", "security",
        `This URL is valid for ${(u.expiresSeconds / 86400).toFixed(1)} days`,
        "X-Goog-Expires",
        "The expiry is the only thing limiting a leaked URL, because there is nothing else to check and nothing to revoke. A multi-day window means a URL in a proxy log is useful to whoever reads that log for the rest of the week.",
        "Minutes is usually enough for a download and an hour for an upload. Generate per request rather than reusing one.",
      ));
    }
  }

  if (u.expiresAt !== undefined) {
    // Compared against the real clock deliberately: a URL's expiry is only
    // meaningful against now, and a page that reported a past expiry as valid
    // would be worse than not saying.
    const expired = u.expiresAt.getTime() < Date.now();
    findings.push(f(
      expired ? "SIGNED-URL-EXPIRED" : "SIGNED-URL-V2-EXPIRY",
      expired ? "high" : "info", "validity",
      expired
        ? `This URL expired at ${u.expiresAt.toISOString()}`
        : `This URL is valid until ${u.expiresAt.toISOString()}`,
      "Expires",
      "V2 carries an absolute epoch second rather than a duration, which is the opposite of V4 and the reason a reader written for one gives nonsense for the other.",
      expired ? "Sign a new one." : "Nothing to fix. Note that this is read against your clock rather than Google's.",
    ));
  }

  if (u.signer !== undefined) {
    findings.push(f(
      "SIGNED-URL-SIGNER", "info", "validity",
      `Signed by ${u.signer}`,
      "X-Goog-Credential",
      "The credential parameter carries the service account and the date scope in the clear, so a signed URL says who signed it without revealing anything secret. That is useful twice: for tracing where a leaked URL came from, and for checking that the signer is the dedicated one rather than a default account with broad access.",
      "Cloud Storage evaluates the SIGNER's permissions at request time, not at signing time, so removing that service account's access to the object invalidates every URL it signed. That is the revocation mechanism, and it is all or nothing.",
      u.credentialDate === undefined ? undefined : `credential scope date ${u.credentialDate}`,
    ));
  }

  if (u.signedHeaders.length > 0 && !u.signedHeaders.includes("host")) {
    findings.push(f(
      "SIGNED-URL-NO-HOST", "medium", "validity",
      "The signature does not cover the host header",
      "X-Goog-SignedHeaders",
      "Host is normally signed, which binds the URL to the endpoint it was made for. Without it the same signature is valid against a different host that routes to the same bucket, which is a wider grant than intended.",
      "Include host in the signed headers. Every standard client library does.",
    ));
  }

  if (!u.hasSignature) {
    findings.push(f(
      "SIGNED-URL-NO-SIGNATURE", "critical", "validity",
      "There is no signature parameter",
      "X-Goog-Signature",
      "Without it the URL is just a path with query parameters and grants nothing. Usually this means the URL was truncated in transit, and a signature is long enough that a line-wrapping mail client is the usual culprit.",
      "Copy the whole URL. If it was generated without a signature, the signing step failed silently.",
    ));
  }

  const rows = [
    ["Version", u.version === "v4" ? "V4" : u.version === "v2" ? "V2, the older scheme" : "unrecognised"],
    ["Bucket", u.bucket ?? "(none)"],
    ["Object", u.object ?? "(none)"],
    ["Signer", u.signer ?? "(not carried by this version)"],
    ["Algorithm", u.algorithm ?? "(none)"],
    ["Expires", u.expiresSeconds !== undefined
      ? `${u.expiresSeconds} seconds after signing`
      : u.expiresAt !== undefined ? u.expiresAt.toISOString() : "(none)"],
    ["Signed headers", u.signedHeaders.length === 0 ? "(none)" : u.signedHeaders.join(", ")],
  ] as const;
  const width = Math.max(...rows.map(([label]) => label.length));

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that stop this URL working`
        : u.object !== undefined
          ? `${u.version.toUpperCase()} signed URL for ${u.object}`
          : `A ${u.version.toUpperCase()} signed URL`,
      detail: "The signature is not verified, because that would need the signer's private key and nothing on this site should ever be given one. What is read here is everything the URL states about itself.",
    },
    findings,
    formatted: rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`).join("\n"),
    formattedLabel: "Signed URL",
  };
}
