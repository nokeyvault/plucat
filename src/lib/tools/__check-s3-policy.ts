// Harness for s3-policy.ts, and specifically for the GENERATOR half, which had
// none.
//
// The analyzer was covered indirectly through __check-contract.ts and
// __check-examples.ts. `generateS3Policy` was covered by nothing at all, which
// is how three guardrails came to be emitted in a form that does not guard.
//
// All three were the same mistake, the absent-key rule: a condition operator
// that is not the ...IfExists form does not match when the key is missing from
// the request context, so a Deny built on one does not apply to exactly the
// request nobody wanted. Every assertion below is written in BOTH directions,
// because "the policy contains the word Null" would have passed on a policy
// where the Null test sat in the wrong statement.

import { generateS3Policy, analyzeS3Policy, s3PolicyNotes, DEFAULT_S3_SPEC } from "./s3-policy";
import type { S3PolicySpec } from "./s3-policy";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const spec = (extra: Partial<S3PolicySpec> = {}): S3PolicySpec => ({
  ...DEFAULT_S3_SPEC,
  bucket: "my-bucket",
  ...extra,
});

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: unknown;
  Resource?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

const parse = (input: S3PolicySpec): Statement[] => {
  const doc = JSON.parse(generateS3Policy(input));
  return Array.isArray(doc.Statement) ? doc.Statement : [doc.Statement];
};

const sid = (input: S3PolicySpec, name: string): Statement | undefined =>
  parse(input).find((s) => s.Sid === name);

// --- the generator produces a document at all -------------------------------

ok("the default spec produces valid JSON", parse(spec()).length > 0);
ok(
  "and every statement names the bucket",
  JSON.stringify(parse(spec())).includes("arn:aws:s3:::my-bucket"),
);

// --- SSE-KMS: the two statements, and why one is not enough ------------------

{
  const kms = spec({ enforceKms: true });
  const missing = sid(kms, "DenyMissingEncryptionHeader");
  const wrong = sid(kms, "DenyWrongEncryptionAlgorithm");

  ok("enforceKms emits a statement for the absent header", missing !== undefined);
  ok("enforceKms emits a statement for the wrong algorithm", wrong !== undefined);

  // The whole bug. s3:x-amz-server-side-encryption reflects the request HEADER,
  // and S3 has encrypted every new object with SSE-S3 since January 2023, so a
  // PUT that sends no header succeeds with the key absent from the request
  // context. A lone StringNotEquals does not match an absent key, so the Deny
  // written to require KMS permitted every header-less upload.
  ok(
    "the absent-header statement uses Null true",
    missing?.Condition?.Null?.["s3:x-amz-server-side-encryption"] === "true",
  );
  ok(
    "the wrong-algorithm statement uses StringNotEquals aws:kms",
    wrong?.Condition?.StringNotEquals?.["s3:x-amz-server-side-encryption"] === "aws:kms",
  );

  // They must be SEPARATE statements. Conditions inside one block combine with
  // AND, so a merged version denies only a request that both omits the header
  // and sets it to something else, which is no request at all.
  ok(
    "the two tests are not merged into one statement",
    missing !== wrong
      && missing?.Condition?.StringNotEquals === undefined
      && wrong?.Condition?.Null === undefined,
  );

  ok(
    "both are a Deny on PutObject",
    missing?.Effect === "Deny"
      && wrong?.Effect === "Deny"
      && missing?.Action === "s3:PutObject"
      && wrong?.Action === "s3:PutObject",
  );

  // The object ARN, not the bucket ARN. PutObject is an object-level action and
  // a Deny scoped to the bucket ARN alone matches nothing.
  ok(
    "and both are scoped to the object ARN",
    String(missing?.Resource).includes("/*") && String(wrong?.Resource).includes("/*"),
  );

  ok("neither statement is emitted without enforceKms", sid(spec(), "DenyMissingEncryptionHeader") === undefined);
}

{
  const keyed = spec({ enforceKms: true, kmsKeyArn: "arn:aws:kms:eu-west-1:111122223333:key/abcd" });
  ok(
    "a key ARN adds the wrong-key statement",
    sid(keyed, "DenyWrongKmsKey")?.Condition?.StringNotEquals?.[
      "s3:x-amz-server-side-encryption-aws-kms-key-id"
    ] === "arn:aws:kms:eu-west-1:111122223333:key/abcd",
  );
  ok(
    "and it is absent when no key is named",
    sid(spec({ enforceKms: true }), "DenyWrongKmsKey") === undefined,
  );
}

// --- VPC endpoint and organization: IfExists is load-bearing -----------------

{
  const vpce = spec({ vpceId: "vpce-0abc123" });
  const deny = sid(vpce, "DenyOutsideVpcEndpoint");

  ok("a vpce id emits the statement", deny !== undefined);
  // aws:SourceVpce is absent on a request that came through no endpoint at all,
  // which is the internet. Under a plain StringNotEquals that Deny does not
  // apply, so the statement written to keep the internet out is the one the
  // internet walks past. IfExists evaluates true on an absent key.
  ok(
    "and it uses StringNotEqualsIfExists, not StringNotEquals",
    deny?.Condition?.StringNotEqualsIfExists?.["aws:SourceVpce"] === "vpce-0abc123"
      && deny?.Condition?.StringNotEquals === undefined,
  );
  ok(
    "the note claims every outside request is denied, which is now true",
    s3PolicyNotes(vpce).some((n) => n.includes("vpce-0abc123") && n.includes("denied")),
  );
  ok("no statement without a vpce id", sid(spec(), "DenyOutsideVpcEndpoint") === undefined);
}

{
  const org = spec({ orgId: "o-abc123" });
  const deny = sid(org, "DenyOutsideOrganization");

  ok("an org id emits the statement", deny !== undefined);
  ok(
    "and it uses StringNotEqualsIfExists",
    deny?.Condition?.StringNotEqualsIfExists?.["aws:PrincipalOrgID"] === "o-abc123"
      && deny?.Condition?.StringNotEquals === undefined,
  );
  // Without this, the Deny also catches CloudTrail and Config writing to the
  // bucket, because a service principal carries no org id and IfExists now
  // treats that absence as a match.
  ok(
    "and it exempts AWS service principals",
    deny?.Condition?.BoolIfExists?.["aws:PrincipalIsAWSService"] === "false",
  );
  ok("no statement without an org id", sid(spec(), "DenyOutsideOrganization") === undefined);
}

// --- TLS: the one key that is always present --------------------------------

{
  const tls = spec({ enforceTls: true });
  const deny = sid(tls, "DenyInsecureTransport");
  ok("enforceTls emits the statement", deny !== undefined);
  // aws:SecureTransport IS present on every request, so a plain Bool is correct
  // here and IfExists would be noise. This asserts the distinction rather than
  // applying IfExists everywhere as a superstition.
  ok(
    "and uses a plain Bool, because aws:SecureTransport is always present",
    deny?.Condition?.Bool?.["aws:SecureTransport"] === "false",
  );
  // Both ARNs: ListBucket is bucket-level and GetObject is object-level, so a
  // Deny with only the /* form leaves bucket-level actions uncovered.
  ok(
    "and covers the bucket ARN as well as the objects",
    Array.isArray(deny?.Resource)
      && (deny?.Resource as string[]).some((r) => !r.endsWith("/*"))
      && (deny?.Resource as string[]).some((r) => r.endsWith("/*")),
  );
  ok("and is absent when not requested", sid(spec({ enforceTls: false }), "DenyInsecureTransport") === undefined);
}

// --- the generator's own output survives the analyzer -----------------------
//
// The page shows "Checked by our bucket policy analyzer", which is only worth
// printing if it is true of every pattern rather than of the default one.

// `verdict.ok` on THIS analyzer means "no anonymous access granted", not "no
// findings". So the three private patterns must come back ok and the public one
// must not, and asserting ok on all four would have been asserting that the
// public-read generator produces a non-public bucket.
for (const access of ["private", "cloudfront", "cross-account"] as const) {
  const input = spec({
    access,
    enforceTls: true,
    distributionArn:
      access === "cloudfront" ? "arn:aws:cloudfront::111122223333:distribution/E1ABC" : "",
    principals: access === "cross-account" ? "arn:aws:iam::444455556666:role/reader" : "",
  });
  const result = analyzeS3Policy(generateS3Policy(input));
  ok(`the ${access} policy grants no anonymous access`, result.verdict.ok);
  // high AND critical. An earlier version of this line checked only "high" and
  // passed on a policy carrying two criticals, which is the kind of assertion
  // that looks like coverage and is not.
  ok(
    `and the ${access} policy raises nothing above medium`,
    result.findings.every((f) => f.severity !== "high" && f.severity !== "critical"),
  );
}

// public-read is the pattern that is SUPPOSED to be public. The generator is
// doing what was asked, and the analyzer saying so is the tool working.
{
  const result = analyzeS3Policy(generateS3Policy(spec({ access: "public-read", enforceTls: true })));
  ok("the public-read policy is reported as public", !result.verdict.ok);
  ok("and names the public read explicitly", result.findings.some((f) => f.id === "S3_PUBLIC_READ"));
  ok(
    "and the private pattern is not reported as public",
    analyzeS3Policy(generateS3Policy(spec({ access: "private" }))).findings.every(
      (f) => f.id !== "S3_PUBLIC_READ",
    ),
  );
}

// The cloudfront pattern without a distribution ARN is the confused-deputy
// case, and it must NOT come out clean: the service principal is shared by
// every CloudFront distribution in AWS.
{
  const bare = spec({ access: "cloudfront", distributionArn: "" });
  const result = analyzeS3Policy(generateS3Policy(bare));
  ok(
    "cloudfront with no distribution ARN is reported",
    result.findings.some((f) => f.detail.includes("SourceArn") || f.fix.includes("SourceArn")),
  );
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`all ${checks} s3-policy checks pass`);
