// Harness for aws-s3-tools.ts.
//
// The assertions worth reading are the ones about the minimum billable
// duration, because the arithmetic is the whole point of the tool: a
// transition at day 30 with an expiry at day 60 stores for 30 days and pays
// for 90, and getting that backwards would give people the opposite advice.
//
// The presigned URL decoder is checked against a real-shaped signature, and
// every assertion about it includes a leak check on a fragment of the
// signature as well as the whole string, since an excerpt leaks the front.

import { analyzeLifecyclePolicy, decodePresignedUrl } from "./aws-s3-tools";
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

const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);

/** Every rendered surface of a result, joined, for leak checks. */
const surface = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.verdict.excerpt ?? "",
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.resource, f.detail, f.fix, f.evidence ?? ""]),
  ].join("\n");

// ---------------------------------------------------------------------------
// 1. Lifecycle
// ---------------------------------------------------------------------------

const lifecycle = (rules: unknown[]) => analyzeLifecyclePolicy(JSON.stringify({ Rules: rules }));

const rule = (extra: Record<string, unknown>) => ({
  ID: "r",
  Status: "Enabled",
  Filter: { Prefix: "logs/" },
  ...extra,
});

ok("empty input is not an error", analyzeLifecyclePolicy("").findings.length === 0);
ok(
  "empty input says what to paste",
  analyzeLifecyclePolicy("").verdict.detail.includes("get-bucket-lifecycle-configuration"),
);
ok("bad JSON is reported", analyzeLifecyclePolicy("{not json").verdict.title === "Not valid JSON");
ok(
  "a bare array is accepted, not only a Rules object",
  analyzeLifecyclePolicy(JSON.stringify([rule({ Expiration: { Days: 30 } })])).findings.length > 0,
);
ok(
  "an empty Rules array is called out",
  analyzeLifecyclePolicy('{"Rules": []}').verdict.title === "No rules found",
);

// The headline arithmetic. Glacier's minimum is 90 days, so a transition at 30
// with expiry at 60 stores for 30 and bills for 90.
{
  const r = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "GLACIER" }],
      Expiration: { Days: 60 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  fires("archive at 30, expire at 60", r, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
  const f = find(r, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
  ok("the title names the minimum, 90", f !== undefined && f.title.includes("90 days"));
  ok("the title names what was actually stored, 30", f !== undefined && f.title.includes("for 30"));
  ok(
    "the fix suggests the day the minimum is reached",
    f !== undefined && f.fix.includes("day 120"),
  );
}

// Past the minimum, it must go quiet. If this fired at 120 days the tool would
// be telling people to keep data longer for no reason at all.
{
  const r = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "GLACIER" }],
      Expiration: { Days: 365 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  silent("archive at 30, expire at 365", r, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
}

// Exactly at the boundary: 30 + 90 = 120 is enough, and 119 is not.
{
  const at = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "GLACIER" }],
      Expiration: { Days: 120 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  silent("exactly the minimum", at, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
  const under = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "GLACIER" }],
      Expiration: { Days: 119 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  fires("one day under the minimum", under, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
}

// Deep Archive is 180, not 90. A single hard-coded minimum would pass the
// Glacier checks above and fail here.
{
  const r = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "DEEP_ARCHIVE" }],
      Expiration: { Days: 150 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  const f = find(r, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
  ok("Deep Archive minimum is 180", f !== undefined && f.title.includes("180 days"));
}

// STANDARD_IA is 30 days, and 30 + 30 = 60.
{
  const r = lifecycle([
    rule({
      Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" }],
      Expiration: { Days: 45 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  const f = find(r, "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION");
  ok("IA minimum is 30", f !== undefined && f.title.includes("30 days of STANDARD_IA"));
}

// S3 refuses an IA transition before day 30 outright, which is a different
// finding from the billing one.
{
  const r = lifecycle([rule({ Transitions: [{ Days: 10, StorageClass: "STANDARD_IA" }] })]);
  fires("IA at day 10", r, "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY");
  const f = find(r, "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY");
  ok("the earliest day is named", f !== undefined && f.title.includes("day 30"));
}
{
  const r = lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" }] })]);
  silent("IA at day 30", r, "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY");
}
// Day 29 is the boundary that matters. Day 30 passing and day 10 failing would
// both survive a check that was off by one in either direction.
fires(
  "IA at day 29",
  lifecycle([rule({ Transitions: [{ Days: 29, StorageClass: "STANDARD_IA" }] })]),
  "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY",
);
// Glacier has no earliest day, so day 1 is legal.
{
  const r = lifecycle([rule({ Transitions: [{ Days: 1, StorageClass: "GLACIER" }] })]);
  silent("Glacier at day 1", r, "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY");
}

// The waterfall only runs one way.
{
  const r = lifecycle([
    rule({
      Transitions: [
        { Days: 30, StorageClass: "GLACIER" },
        { Days: 60, StorageClass: "STANDARD_IA" },
      ],
    }),
  ]);
  fires("Glacier then IA", r, "AWS_S3_LIFECYCLE_TRANSITION_BACKWARDS");
}
{
  const r = lifecycle([
    rule({
      Transitions: [
        { Days: 30, StorageClass: "STANDARD_IA" },
        { Days: 90, StorageClass: "GLACIER" },
        { Days: 365, StorageClass: "DEEP_ARCHIVE" },
      ],
      Expiration: { Days: 3650 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  silent("a correct waterfall", r, "AWS_S3_LIFECYCLE_TRANSITION_BACKWARDS");
}
// Once a rule has been down to Glacier, everything warmer is backwards,
// including a class that is colder than the one immediately before it. The
// comparison has to be against the coldest reached, not the previous entry.
ok(
  "Glacier, then IA, then Glacier IR is two backwards steps and not one",
  ids(
    lifecycle([
      rule({
        Transitions: [
          { Days: 30, StorageClass: "GLACIER" },
          { Days: 60, StorageClass: "STANDARD_IA" },
          { Days: 90, StorageClass: "GLACIER_IR" },
        ],
      }),
    ]),
  ).filter((i) => i === "AWS_S3_LIFECYCLE_TRANSITION_BACKWARDS").length === 2,
);

// A configuration is not required to list transitions in day order, so they
// are sorted before the waterfall is checked. Without that, a correct rule
// written out of order reads as a backwards transition.
silent(
  "transitions listed newest first",
  lifecycle([
    rule({
      Transitions: [
        { Days: 90, StorageClass: "DEEP_ARCHIVE" },
        { Days: 30, StorageClass: "STANDARD_IA" },
      ],
    }),
  ]),
  "AWS_S3_LIFECYCLE_TRANSITION_BACKWARDS",
);

// A transition after the expiry never runs.
{
  const r = lifecycle([
    rule({
      Transitions: [{ Days: 90, StorageClass: "GLACIER" }],
      Expiration: { Days: 60 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    }),
  ]);
  fires("transition after expiry", r, "AWS_S3_LIFECYCLE_TRANSITION_AFTER_EXPIRY");
  // A transition due on the same day the object expires does not run either.
  fires(
    "transition on the expiry day",
    lifecycle([
      rule({
        Transitions: [{ Days: 60, StorageClass: "GLACIER" }],
        Expiration: { Days: 60 },
        NoncurrentVersionExpiration: { NoncurrentDays: 1 },
      }),
    ]),
    "AWS_S3_LIFECYCLE_TRANSITION_AFTER_EXPIRY",
  );
  silent(
    "and the billing finding does not also fire, since nothing is stored",
    r,
    "AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION",
  );
}

// Multipart cleanup is the one that costs money silently.
ok(
  "no abort rule anywhere is reported once",
  ids(lifecycle([rule({ Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } })])).filter(
    (i) => i === "AWS_S3_LIFECYCLE_NO_ABORT_MULTIPART",
  ).length === 1,
);
silent(
  "an abort rule silences it",
  lifecycle([
    rule({ Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } }),
    rule({ ID: "abort", AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 } }),
  ]),
  "AWS_S3_LIFECYCLE_NO_ABORT_MULTIPART",
);
// A disabled abort rule cleans up nothing, so it must not count.
fires(
  "a disabled abort rule does not count",
  lifecycle([
    rule({ Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } }),
    { ID: "abort", Status: "Disabled", AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 } },
  ]),
  "AWS_S3_LIFECYCLE_NO_ABORT_MULTIPART",
);

// Versioning.
fires(
  "expiration with no noncurrent expiration",
  lifecycle([rule({ Expiration: { Days: 30 } })]),
  "AWS_S3_LIFECYCLE_NO_NONCURRENT_EXPIRATION",
);
silent(
  "both present",
  lifecycle([rule({ Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 7 } })]),
  "AWS_S3_LIFECYCLE_NO_NONCURRENT_EXPIRATION",
);
fires(
  "noncurrent expiration with no delete marker cleanup",
  lifecycle([rule({ NoncurrentVersionExpiration: { NoncurrentDays: 7 } })]),
  "AWS_S3_LIFECYCLE_NO_EXPIRED_DELETE_MARKER",
);

// Disabled rules are skipped entirely, not analysed as if they ran.
{
  const r = lifecycle([{ ID: "off", Status: "Disabled", Expiration: { Days: 30 } }]);
  fires("a disabled rule", r, "AWS_S3_LIFECYCLE_RULE_DISABLED");
  silent("and is not analysed further", r, "AWS_S3_LIFECYCLE_NO_NONCURRENT_EXPIRATION");
}

// Filters.
fires(
  "no filter at all",
  lifecycle([{ ID: "all", Status: "Enabled", Expiration: { Days: 30 } }]),
  "AWS_S3_LIFECYCLE_NO_FILTER",
);
fires(
  "an empty prefix filter is still no filter",
  lifecycle([{ ID: "all", Status: "Enabled", Filter: { Prefix: "" }, Expiration: { Days: 30 } }]),
  "AWS_S3_LIFECYCLE_NO_FILTER",
);
silent(
  "a tag filter counts",
  lifecycle([
    {
      ID: "t",
      Status: "Enabled",
      Filter: { Tag: { Key: "class", Value: "temp" } },
      Expiration: { Days: 30 },
    },
  ]),
  "AWS_S3_LIFECYCLE_NO_FILTER",
);

// Overlapping prefixes, where S3 resolves toward the lower cost.
fires(
  "logs/ and logs/app/ overlap",
  lifecycle([
    { ID: "a", Status: "Enabled", Filter: { Prefix: "logs/" }, Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
    { ID: "b", Status: "Enabled", Filter: { Prefix: "logs/app/" }, Expiration: { Days: 365 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
  ]),
  "AWS_S3_LIFECYCLE_OVERLAPPING_RULES",
);
silent(
  "logs/ and data/ do not overlap",
  lifecycle([
    { ID: "a", Status: "Enabled", Filter: { Prefix: "logs/" }, Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
    { ID: "b", Status: "Enabled", Filter: { Prefix: "data/" }, Expiration: { Days: 365 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
  ]),
  "AWS_S3_LIFECYCLE_OVERLAPPING_RULES",
);
ok(
  "the overlap detail names the cost resolution, not a made-up precedence",
  (find(
    lifecycle([
      { ID: "a", Status: "Enabled", Filter: { Prefix: "logs/" }, Expiration: { Days: 30 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
      { ID: "b", Status: "Enabled", Filter: { Prefix: "logs/app/" }, Expiration: { Days: 365 }, NoncurrentVersionExpiration: { NoncurrentDays: 1 } },
    ]),
    "AWS_S3_LIFECYCLE_OVERLAPPING_RULES",
  )?.detail ?? "").includes("lower cost"),
);

// Class-specific notes.
fires(
  "IA transition warns about small objects",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" }] })]),
  "AWS_S3_LIFECYCLE_SMALL_OBJECTS_NOT_TRANSITIONED",
);
silent(
  "Glacier does not warn about the 128 KB rule, which is an IA rule",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "GLACIER" }] })]),
  "AWS_S3_LIFECYCLE_SMALL_OBJECTS_NOT_TRANSITIONED",
);
fires(
  "One Zone-IA warns about the single AZ",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "ONEZONE_IA" }] })]),
  "AWS_S3_LIFECYCLE_ONEZONE_IS_ONE_AZ",
);
silent(
  "STANDARD_IA does not",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" }] })]),
  "AWS_S3_LIFECYCLE_ONEZONE_IS_ONE_AZ",
);
fires(
  "Glacier warns about the 40 KB overhead",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "GLACIER" }] })]),
  "AWS_S3_LIFECYCLE_GLACIER_OVERHEAD",
);
silent(
  "IA does not, since the overhead is a Glacier-family charge",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" }] })]),
  "AWS_S3_LIFECYCLE_GLACIER_OVERHEAD",
);

// Malformed transitions.
fires(
  "a transition with no class",
  lifecycle([rule({ Transitions: [{ Days: 30 }] })]),
  "AWS_S3_LIFECYCLE_TRANSITION_NO_CLASS",
);
fires(
  "a class that does not exist",
  lifecycle([rule({ Transitions: [{ Days: 30, StorageClass: "GLACIER_DEEP" }] })]),
  "AWS_S3_LIFECYCLE_UNKNOWN_CLASS",
);
fires(
  "two transitions on the same day",
  lifecycle([
    rule({
      Transitions: [
        { Days: 30, StorageClass: "STANDARD_IA" },
        { Days: 30, StorageClass: "GLACIER" },
      ],
    }),
  ]),
  "AWS_S3_LIFECYCLE_TRANSITIONS_SAME_DAY",
);
silent(
  "different days are fine",
  lifecycle([
    rule({
      Transitions: [
        { Days: 30, StorageClass: "STANDARD_IA" },
        { Days: 90, StorageClass: "GLACIER" },
      ],
    }),
  ]),
  "AWS_S3_LIFECYCLE_TRANSITIONS_SAME_DAY",
);

// The singular Transition key is what the CLI emits for a single transition.
fires(
  "the singular Transition key is read too",
  lifecycle([rule({ Transition: { Days: 10, StorageClass: "STANDARD_IA" } })]),
  "AWS_S3_LIFECYCLE_TRANSITION_TOO_EARLY",
);

ok(
  "the formatted panel lists each rule",
  (lifecycle([rule({ ID: "archive", Expiration: { Days: 30 } })]).formatted ?? "").includes("archive"),
);
ok(
  "the verdict counts the rules",
  lifecycle([rule({}), rule({ ID: "b" })]).verdict.title.startsWith("2 rules"),
);
ok(
  "one rule is singular",
  lifecycle([rule({})]).verdict.title.startsWith("1 rule read"),
);
ok(
  "the verdict dates the duration table",
  lifecycle([rule({})]).verdict.detail.includes("2026-07-30"),
);

// ---------------------------------------------------------------------------
// 2. Presigned URL
// ---------------------------------------------------------------------------

const SIG = "a".repeat(60) + "b1c2d3";
const TOKEN = "FwoGZXIvYXdzE" + "X".repeat(40) + "SECRETTAIL";

const presigned = (opts: Record<string, string | null> = {}) => {
  const params: Record<string, string | null> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": "AKIAIOSFODNN7EXAMPLE/20260101/eu-west-1/s3/aws4_request",
    "X-Amz-Date": "20260101T120000Z",
    "X-Amz-Expires": "3600",
    "X-Amz-SignedHeaders": "host",
    "X-Amz-Signature": SIG,
    ...opts,
  };
  const q = Object.entries(params)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join("&");
  return `https://example-bucket.s3.eu-west-1.amazonaws.com/reports/q1.pdf?${q}`;
};

ok("empty input is not an error", decodePresignedUrl("").findings.length === 0);
ok(
  "something that is not a URL is reported",
  decodePresignedUrl("hello there").verdict.title === "Not a URL",
);
ok(
  "a plain S3 URL is distinguished from a presigned one",
  decodePresignedUrl("https://example-bucket.s3.amazonaws.com/a.txt").verdict.title ===
    "Not a presigned URL",
);

// The rule that stops nothing else: the signature never appears anywhere.
{
  const r = decodePresignedUrl(presigned({ "X-Amz-Security-Token": TOKEN }));
  const out = surface(r);
  ok("the signature is not echoed", !out.includes(SIG));
  ok("nor a fragment of it, which an excerpt would leak", !out.includes("b1c2d3"));
  ok("the session token is not echoed", !out.includes(TOKEN));
  ok("nor a fragment of it", !out.includes("SECRETTAIL"));
  ok("but the signature is reported as present", out.includes("Signature"));
  ok("with its length", out.includes("66 characters"));
  ok("and the token is reported as present", out.includes("Session token"));
}

// The key id and the scope are not secret, and they are the useful half.
{
  const out = surface(decodePresignedUrl(presigned()));
  ok("the key id is shown", out.includes("AKIAIOSFODNN7EXAMPLE"));
  ok("the region is shown", out.includes("eu-west-1"));
  ok("the object key is shown", out.includes("reports/q1.pdf"));
  ok("a permanent key is named as such", out.includes("permanent IAM user key"));
}
ok(
  "a temporary key is named as such",
  surface(
    decodePresignedUrl(
      presigned({ "X-Amz-Credential": "ASIAIOSFODNN7EXAMPLE/20260101/eu-west-1/s3/aws4_request" }),
    ),
  ).includes("temporary"),
);

// The headline: a long expiry on a temporary credential is a lie.
fires(
  "24 hours signed by an ASIA key",
  decodePresignedUrl(
    presigned({
      "X-Amz-Credential": "ASIAIOSFODNN7EXAMPLE/20260101/eu-west-1/s3/aws4_request",
      "X-Amz-Expires": "86400",
    }),
  ),
  "AWS_PRESIGN_OUTLIVES_ITS_SESSION",
);
fires(
  "a session token is enough on its own to make it temporary",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "86400", "X-Amz-Security-Token": TOKEN })),
  "AWS_PRESIGN_OUTLIVES_ITS_SESSION",
);
silent(
  "an hour on a temporary credential is fine",
  decodePresignedUrl(
    presigned({
      "X-Amz-Credential": "ASIAIOSFODNN7EXAMPLE/20260101/eu-west-1/s3/aws4_request",
      "X-Amz-Expires": "3600",
    }),
  ),
  "AWS_PRESIGN_OUTLIVES_ITS_SESSION",
);
silent(
  "a long expiry on a permanent key is not a session problem",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "86400" })),
  "AWS_PRESIGN_OUTLIVES_ITS_SESSION",
);

// The seven day ceiling.
fires(
  "eight days",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "691200" })),
  "AWS_PRESIGN_OVER_MAXIMUM",
);
silent(
  "exactly seven days",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "604800" })),
  "AWS_PRESIGN_OVER_MAXIMUM",
);
fires(
  "a long-lived link on a permanent key",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "604800" })),
  "AWS_PRESIGN_LONG_LIVED",
);
silent(
  "a day is not long-lived",
  decodePresignedUrl(presigned({ "X-Amz-Expires": "86400" })),
  "AWS_PRESIGN_LONG_LIVED",
);

// SigV2 is a different scheme with a different Expires meaning.
{
  const r = decodePresignedUrl(
    "https://example-bucket.s3.amazonaws.com/a.txt?AWSAccessKeyId=AKIAIOSFODNN7EXAMPLE&Expires=2147483647&Signature=abc123",
  );
  fires("a SigV2 URL", r, "AWS_PRESIGN_SIGV2");
  ok(
    "and the absolute expiry is decoded, since that is the confusing part",
    (find(r, "AWS_PRESIGN_SIGV2")?.evidence ?? "").includes("2038"),
  );
}

// Expiry against the clock. A 2026 signature with an hour of life is always in
// the past by the time anybody runs this, so the assertion stays true.
fires(
  "a URL signed in January 2026 for one hour",
  decodePresignedUrl(presigned()),
  "AWS_PRESIGN_ALREADY_EXPIRED",
);
// The instant it died is signing time PLUS the window. Subtracting instead
// would still be in the past, so the finding alone does not pin the sign.
ok(
  "the expiry instant is an hour after signing, not an hour before",
  (find(decodePresignedUrl(presigned()), "AWS_PRESIGN_ALREADY_EXPIRED")?.detail ?? "").includes(
    "2026-01-01T13:00:00.000Z",
  ),
);

// The two notes that always apply.
fires("any presigned URL", decodePresignedUrl(presigned()), "AWS_PRESIGN_CANNOT_BE_REVOKED");
fires(
  "any presigned URL carries the signer's permissions",
  decodePresignedUrl(presigned()),
  "AWS_PRESIGN_CARRIES_SIGNER_PERMISSIONS",
);

// Signed headers.
fires(
  "host only",
  decodePresignedUrl(presigned()),
  "AWS_PRESIGN_CONTENT_TYPE_UNSIGNED",
);
silent(
  "content-type signed",
  decodePresignedUrl(presigned({ "X-Amz-SignedHeaders": "content-type;host" })),
  "AWS_PRESIGN_CONTENT_TYPE_UNSIGNED",
);
// The list is semicolon-separated names, so a header that merely contains the
// string is a different header. Signing x-amz-meta-content-type pins a piece
// of metadata, not the Content-Type the object is served with.
fires(
  "x-amz-meta-content-type signed, Content-Type not",
  decodePresignedUrl(presigned({ "X-Amz-SignedHeaders": "host;x-amz-meta-content-type" })),
  "AWS_PRESIGN_CONTENT_TYPE_UNSIGNED",
);

// Durations are rendered in units people read rather than raw seconds.
{
  const out = surface(decodePresignedUrl(presigned({ "X-Amz-Expires": "604800" })));
  ok("seven days reads as days", out.includes("7 days"));
}
{
  const out = surface(decodePresignedUrl(presigned({ "X-Amz-Expires": "900" })));
  ok("fifteen minutes reads as minutes", out.includes("15 minutes"));
}
{
  const out = surface(decodePresignedUrl(presigned()));
  ok("one hour is singular, not \"1 hours\"", out.includes("1 hour") && !out.includes("1 hours"));
  ok(
    "thirty seconds is plural",
    surface(decodePresignedUrl(presigned({ "X-Amz-Expires": "30" }))).includes("30 seconds"),
  );
  ok(
    "one day is singular too",
    !surface(decodePresignedUrl(presigned({ "X-Amz-Expires": "86400" }))).includes("1 days"),
  );
  ok("the computed expiry instant is shown", out.includes("2026-01-01T13:00:00.000Z"));
}
ok(
  "the note says the signature is not shown",
  (decodePresignedUrl(presigned()).formattedNote ?? "").includes("not shown"),
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} aws s3 checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} aws s3 checks passed`);
