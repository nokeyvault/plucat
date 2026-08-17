// S3 bucket policy analysis and generation.
//
// The analyzer answers one question first, because it is the one people
// actually arrive with: **can anyone on the internet read this bucket?** The
// general IAM rules run underneath it, so a bucket policy also gets the
// wildcard, escalation and ARN-shape checks from `iam.ts` for free.
//
// The generator is the same relationship as the Kubernetes pair: its output is
// piped back through the analyzer, so "this policy is safe" is demonstrated in
// front of the visitor rather than asserted.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { analyzePolicyDocument } from "./iam";
import { parseJson } from "./json-lint";

// --- shared helpers --------------------------------------------------------

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  Principal?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

const asArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const strings = (value: unknown): string[] =>
  asArray(value as string | string[] | undefined).filter(
    (v): v is string => typeof v === "string",
  );

const globToRegExp = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`,
    "i",
  );

const covers = (pattern: string, action: string): boolean =>
  pattern === "*" || globToRegExp(pattern).test(action);

const isAnonymous = (principal: unknown): boolean => {
  if (principal === "*") return true;
  if (principal && typeof principal === "object") {
    for (const value of Object.values(principal as Record<string, unknown>)) {
      if (strings(value).includes("*")) return true;
    }
  }
  return false;
};

const conditionKeys = (statement: Statement): string[] => {
  const out: string[] = [];
  for (const operands of Object.values(statement.Condition ?? {})) {
    if (operands && typeof operands === "object") {
      out.push(...Object.keys(operands).map((k) => k.toLowerCase()));
    }
  }
  return out;
};

/**
 * Condition keys that genuinely narrow an anonymous principal to a population
 * you control. An IP allowlist is deliberately absent: aws:SourceIp does not
 * apply when the request arrives over a VPC endpoint, so it is not a boundary.
 */
const NARROWING_KEYS = new Set([
  "aws:principalorgid",
  "aws:principalorgpaths",
  "aws:principalarn",
  "aws:principalaccount",
  "aws:sourcearn",
  "aws:sourceaccount",
  "aws:sourcevpce",
  "aws:sourcevpc",
  "s3:datasetaccessrole",
]);

const READ_ACTIONS = ["s3:GetObject", "s3:GetObjectVersion"];
const WRITE_ACTIONS = [
  "s3:PutObject",
  "s3:DeleteObject",
  "s3:DeleteObjectVersion",
  "s3:RestoreObject",
];
const LIST_ACTIONS = ["s3:ListBucket", "s3:ListBucketVersions"];
const CONTROL_ACTIONS = [
  "s3:PutBucketPolicy",
  "s3:PutBucketAcl",
  "s3:DeleteBucketPolicy",
  "s3:PutBucketPublicAccessBlock",
  "s3:PutObjectAcl",
];

interface Exposure {
  read: boolean;
  write: boolean;
  list: boolean;
  control: boolean;
  /** Statements that grant to an unconstrained anonymous principal. */
  openStatements: string[];
  /** Anonymous grants that a real condition key narrows. */
  conditioned: boolean;
}

const assessExposure = (statements: Statement[]): Exposure => {
  const exposure: Exposure = {
    read: false,
    write: false,
    list: false,
    control: false,
    openStatements: [],
    conditioned: false,
  };

  statements.forEach((statement, index) => {
    if ((statement.Effect ?? "").toLowerCase() !== "allow") return;
    if (!isAnonymous(statement.Principal)) return;

    const keys = conditionKeys(statement);
    const narrowed = keys.some((key) => NARROWING_KEYS.has(key));
    if (narrowed) {
      exposure.conditioned = true;
      return;
    }

    const actions = strings(statement.Action);
    const hit = (list: string[]) =>
      actions.some((pattern) => list.some((action) => covers(pattern, action)));

    const label = statement.Sid ?? `statement ${index + 1}`;
    let touched = false;

    if (hit(READ_ACTIONS)) {
      exposure.read = true;
      touched = true;
    }
    if (hit(WRITE_ACTIONS)) {
      exposure.write = true;
      touched = true;
    }
    if (hit(LIST_ACTIONS)) {
      exposure.list = true;
      touched = true;
    }
    if (hit(CONTROL_ACTIONS)) {
      exposure.control = true;
      touched = true;
    }

    if (touched) exposure.openStatements.push(label);
  });

  return exposure;
};

// --- analyzer --------------------------------------------------------------

const finding = (
  id: string,
  severity: Severity,
  title: string,
  detail: string,
  fix: string,
  resource = "bucket policy",
  evidence?: string,
): Finding => ({
  id,
  severity,
  lens: "security",
  title,
  resource,
  detail,
  fix,
  evidence,
});

const s3Rules = (statements: Statement[], exposure: Exposure): Finding[] => {
  const out: Finding[] = [];
  const where = exposure.openStatements.join(", ");

  if (exposure.control) {
    out.push(
      finding(
        "S3_PUBLIC_POLICY_CONTROL",
        "critical",
        "Anyone can change this bucket's own permissions",
        "An anonymous principal is allowed a bucket policy or ACL write action. Whoever finds this bucket can grant themselves anything else, so every other restriction in the policy is advisory.",
        "Remove the anonymous grant on the s3:Put*Policy, s3:Put*Acl and s3:PutBucketPublicAccessBlock actions immediately, and check CloudTrail for whether the policy has already been rewritten.",
        where,
      ),
    );
  }

  if (exposure.write) {
    out.push(
      finding(
        "S3_PUBLIC_WRITE",
        "critical",
        "Anyone on the internet can write to this bucket",
        "An anonymous principal can upload, overwrite or delete objects. Beyond the obvious defacement risk, anyone can also store whatever they like at your expense, and S3 bills the bucket owner for it.",
        "Remove the anonymous write grant. If this is an upload endpoint, issue presigned URLs from your application instead, which scopes each upload to one key and expires.",
        where,
      ),
    );
  }

  if (exposure.read) {
    out.push(
      finding(
        "S3_PUBLIC_READ",
        "critical",
        "Anyone on the internet can read this bucket's objects",
        "An anonymous principal is allowed s3:GetObject with no condition narrowing who that is. Every object is fetchable by anyone who knows or guesses the key.",
        "If this is a website or public asset bucket, that may be intended, and it should be behind CloudFront with an Origin Access Control rather than open directly. If it is not intended, remove the anonymous grant and turn on the account-level public access block.",
        where,
      ),
    );
  }

  if (exposure.list) {
    out.push(
      finding(
        "S3_PUBLIC_LIST",
        "critical",
        "Anyone can list every object key in this bucket",
        "Anonymous s3:ListBucket turns key guessing into key reading. It is what makes public read catastrophic rather than merely careless, because there is no longer any obscurity in the key names.",
        "Remove the anonymous ListBucket grant. Public asset buckets essentially never need it: clients fetch known URLs.",
        where,
      ),
    );
  }

  // CloudFront's Origin Access Control pattern is only safe with the
  // source-ARN condition. Without it the grant is to the CloudFront service
  // itself, which means any distribution in any AWS account can read the
  // bucket, and that reads as a perfectly normal policy in review.
  statements.forEach((statement, index) => {
    if ((statement.Effect ?? "").toLowerCase() !== "allow") return;

    const principal = statement.Principal;
    const services =
      principal && typeof principal === "object"
        ? strings((principal as Record<string, unknown>).Service)
        : [];
    if (!services.some((s) => s.toLowerCase() === "cloudfront.amazonaws.com")) {
      return;
    }

    const keys = conditionKeys(statement);
    if (keys.includes("aws:sourcearn")) return;

    out.push(
      finding(
        "S3_CLOUDFRONT_NO_SOURCE_ARN",
        "high",
        "Any CloudFront distribution can read this bucket",
        "The grant is to the cloudfront.amazonaws.com service principal with no aws:SourceArn condition, so it is not scoped to your distribution. Anyone who can create a CloudFront distribution, in any AWS account, can point it at this bucket and serve its contents.",
        'Add Condition: {"StringEquals": {"AWS:SourceArn": "arn:aws:cloudfront::<account>:distribution/<id>"}} naming your distribution.',
        statement.Sid ?? `statement ${index + 1}`,
      ),
    );
  });

  // The two guardrails every bucket policy should have, and most do not.
  const denies = statements.filter((s) => (s.Effect ?? "").toLowerCase() === "deny");

  const enforcesTls = denies.some((statement) =>
    Object.entries(statement.Condition ?? {}).some(([operator, operands]) =>
      Object.entries(operands ?? {}).some(
        ([key, value]) =>
          key.toLowerCase() === "aws:securetransport" &&
          /bool/i.test(operator) &&
          String(value).toLowerCase() === "false",
      ),
    ),
  );

  if (!enforcesTls) {
    out.push(
      finding(
        "S3_NO_TLS_ENFORCEMENT",
        "medium",
        "Nothing denies plaintext HTTP requests",
        "S3 accepts both HTTP and HTTPS by default. Without an explicit Deny on aws:SecureTransport false, a misconfigured client can send objects and credentials in the clear, and there is no signal when it happens.",
        'Add a Deny statement for Principal "*" on "s3:*" with Condition {"Bool": {"aws:SecureTransport": "false"}} covering both the bucket ARN and bucket/*.',
      ),
    );
  }

  const enforcesEncryption = denies.some((statement) =>
    Object.values(statement.Condition ?? {}).some((operands) =>
      Object.keys(operands ?? {}).some((key) =>
        key.toLowerCase().startsWith("s3:x-amz-server-side-encryption"),
      ),
    ),
  );

  if (!enforcesEncryption) {
    out.push(
      finding(
        "S3_NO_ENCRYPTION_ENFORCEMENT",
        "low",
        "Uploads are not required to be encrypted with a key you choose",
        "S3 applies SSE-S3 by default now, so data is encrypted at rest either way. What is missing is the ability to say which key protects it, which is what an auditor asks for on regulated data.",
        'Add TWO Deny statements on s3:PutObject: one with Null on s3:x-amz-server-side-encryption set to "true", which catches a request that sends no header at all and is stored as SSE-S3, and one with StringNotEquals on the same key set to "aws:kms". A single StringNotEquals misses the first case, because an absent key does not match.',
      ),
    );
  }

  return out;
};

export const analyzeS3Policy = (text: string): AnalysisResult => {
  const trimmed = text.trim();

  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste an S3 bucket policy to check it.",
      },
      findings: [],
    };
  }

  const parsed = parseJson(trimmed);
  if (!parsed.verdict.ok) {
    return { verdict: parsed.verdict, findings: parsed.findings };
  }

  const doc = parsed.value as { Statement?: Statement | Statement[] } | null;
  const statements = asArray(doc?.Statement).filter(
    (s): s is Statement => !!s && typeof s === "object",
  );

  if (statements.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Not a bucket policy",
        detail:
          "The JSON is well-formed but has no Statement array, so it is not a policy document. If you meant to check an ACL or a public access block config, those are different shapes and this tool reads bucket policies.",
      },
      findings: parsed.findings,
    };
  }

  const exposure = assessExposure(statements);
  const findings = [
    ...parsed.findings,
    ...s3Rules(statements, exposure),
    // The general IAM rules still apply to a bucket policy: wildcards, ARN
    // shape mistakes, conditions that do not hold.
    ...analyzePolicyDocument(parsed.value, { resource: "bucket policy", raw: trimmed }),
  ];

  const publicWays = [
    exposure.read && "read objects",
    exposure.write && "write objects",
    exposure.list && "list keys",
    exposure.control && "change the policy",
  ].filter((v): v is string => typeof v === "string");

  const pretty = `${JSON.stringify(parsed.value, null, 2)}\n`;

  return {
    verdict: {
      ok: publicWays.length === 0,
      title:
        publicWays.length > 0
          ? "This bucket is public"
          : "No anonymous access granted",
      detail:
        publicWays.length > 0
          ? `Anyone on the internet can ${publicWays.join(", ")}. That is what this policy grants today, before any account-level public access block is taken into account: if the block is on, it overrides this, and if it is ever turned off the bucket is exposed immediately.`
          : `Valid bucket policy with ${statements.length} statement${statements.length === 1 ? "" : "s"}, and no statement grants to an anonymous principal without a narrowing condition. The findings below are about everything else.`,
    },
    findings,
    formatted: pretty === `${trimmed}\n` ? undefined : pretty,
    formattedLabel: "Formatted JSON",
    formattedNote: "Two-space indentation, keys in the order they appear.",
  };
};

// --- generator -------------------------------------------------------------

export type S3Access = "private" | "public-read" | "cloudfront" | "cross-account";

export interface S3PolicySpec {
  bucket: string;
  access: S3Access;
  /** CloudFront distribution ARN, for the OAC pattern. */
  distributionArn: string;
  /** Comma-separated account ids or principal ARNs, for cross-account. */
  principals: string;
  /** Cross-account grants get write as well as read. */
  allowWrite: boolean;
  /** Allow listing the bucket's keys. */
  allowList: boolean;
  enforceTls: boolean;
  enforceKms: boolean;
  kmsKeyArn: string;
  /** Restrict every request to one VPC endpoint. */
  vpceId: string;
  /** Restrict every request to one AWS organization. */
  orgId: string;
}

export const DEFAULT_S3_SPEC: S3PolicySpec = {
  bucket: "my-bucket",
  access: "private",
  distributionArn: "",
  principals: "",
  allowWrite: false,
  allowList: false,
  enforceTls: true,
  enforceKms: false,
  kmsKeyArn: "",
  vpceId: "",
  orgId: "",
};

const bucketName = (value: string): string => {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9.-]/g, "-");
  return cleaned === "" ? "my-bucket" : cleaned;
};

export const generateS3Policy = (input: S3PolicySpec): string => {
  const bucket = bucketName(input.bucket);
  const bucketArn = `arn:aws:s3:::${bucket}`;
  const objectArn = `${bucketArn}/*`;
  const statements: Record<string, unknown>[] = [];

  const objectReads = ["s3:GetObject"];
  if (input.allowList) objectReads.push("s3:GetObjectVersion");

  if (input.access === "public-read") {
    statements.push({
      Sid: "PublicRead",
      Effect: "Allow",
      Principal: "*",
      Action: "s3:GetObject",
      Resource: objectArn,
    });
  }

  if (input.access === "cloudfront") {
    const distribution = input.distributionArn.trim();
    statements.push({
      Sid: "AllowCloudFrontServicePrincipal",
      Effect: "Allow",
      Principal: { Service: "cloudfront.amazonaws.com" },
      Action: "s3:GetObject",
      Resource: objectArn,
      // The source-ARN condition is what stops any other CloudFront
      // distribution, in any account, reading this bucket.
      ...(distribution
        ? { Condition: { StringEquals: { "AWS:SourceArn": distribution } } }
        : {}),
    });
  }

  if (input.access === "cross-account") {
    const principals = input.principals
      .split(/[,\s]+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => (/^\d{12}$/.test(p) ? `arn:aws:iam::${p}:root` : p));

    if (principals.length > 0) {
      const actions = [...objectReads];
      if (input.allowWrite) actions.push("s3:PutObject", "s3:DeleteObject");

      statements.push({
        Sid: "CrossAccountObjectAccess",
        Effect: "Allow",
        Principal: { AWS: principals.length === 1 ? principals[0] : principals },
        Action: actions,
        Resource: objectArn,
      });

      if (input.allowList) {
        statements.push({
          Sid: "CrossAccountList",
          Effect: "Allow",
          Principal: { AWS: principals.length === 1 ? principals[0] : principals },
          Action: "s3:ListBucket",
          Resource: bucketArn,
        });
      }
    }
  }

  // Guardrails last, because a Deny always wins regardless of order and
  // reading them at the bottom matches how people describe them.
  if (input.enforceTls) {
    statements.push({
      Sid: "DenyInsecureTransport",
      Effect: "Deny",
      Principal: "*",
      Action: "s3:*",
      Resource: [bucketArn, objectArn],
      Condition: { Bool: { "aws:SecureTransport": "false" } },
    });
  }

  if (input.enforceKms) {
    // TWO statements, and the second one is the half that was missing.
    //
    // s3:x-amz-server-side-encryption reflects the REQUEST HEADER, not the
    // encryption the object ends up with. Since January 2023 S3 encrypts every
    // new object with SSE-S3 whether or not the client asks, so a PUT that sends
    // no header succeeds and carries no such key in its request context. A
    // StringNotEquals on an absent key does not match, so the Deny does not
    // apply, so the policy written to require KMS permits exactly the uploads
    // people write it to stop.
    //
    // Conditions inside ONE block combine with AND, so these cannot be merged:
    // "the header is missing" and "the header says something else" are two
    // different requests and each needs its own statement.
    statements.push({
      Sid: "DenyMissingEncryptionHeader",
      Effect: "Deny",
      Principal: "*",
      Action: "s3:PutObject",
      Resource: objectArn,
      Condition: {
        Null: { "s3:x-amz-server-side-encryption": "true" },
      },
    });
    statements.push({
      Sid: "DenyWrongEncryptionAlgorithm",
      Effect: "Deny",
      Principal: "*",
      Action: "s3:PutObject",
      Resource: objectArn,
      Condition: {
        StringNotEquals: { "s3:x-amz-server-side-encryption": "aws:kms" },
      },
    });

    if (input.kmsKeyArn.trim() !== "") {
      statements.push({
        Sid: "DenyWrongKmsKey",
        Effect: "Deny",
        Principal: "*",
        Action: "s3:PutObject",
        Resource: objectArn,
        Condition: {
          StringNotEquals: {
            "s3:x-amz-server-side-encryption-aws-kms-key-id": input.kmsKeyArn.trim(),
          },
        },
      });
    }
  }

  // IfExists on both of these, and it is load-bearing rather than defensive.
  //
  // aws:SourceVpce is absent on a request that did not come through a VPC
  // endpoint, and aws:PrincipalOrgID is absent on an anonymous request. Under a
  // plain StringNotEquals an absent key does not match, so the Deny does not
  // apply, and the statement written to keep the internet out is precisely the
  // one the internet walks past.
  //
  // The ...IfExists form evaluates TRUE when the key is absent, so the Deny
  // applies. That is what makes the accompanying note honest: it says every
  // request not arriving through the endpoint is denied, and with the plain
  // operator that sentence was false.
  if (input.vpceId.trim() !== "") {
    statements.push({
      Sid: "DenyOutsideVpcEndpoint",
      Effect: "Deny",
      Principal: "*",
      Action: "s3:*",
      Resource: [bucketArn, objectArn],
      Condition: { StringNotEqualsIfExists: { "aws:SourceVpce": input.vpceId.trim() } },
    });
  }

  if (input.orgId.trim() !== "") {
    statements.push({
      Sid: "DenyOutsideOrganization",
      Effect: "Deny",
      Principal: "*",
      Action: "s3:*",
      Resource: [bucketArn, objectArn],
      Condition: {
        StringNotEqualsIfExists: { "aws:PrincipalOrgID": input.orgId.trim() },
        // Without this, the Deny also catches AWS service principals such as
        // CloudTrail and Config writing to the bucket, which carry no org id.
        BoolIfExists: { "aws:PrincipalIsAWSService": "false" },
      },
    });
  }

  return `${JSON.stringify({ Version: "2012-10-17", Statement: statements }, null, 2)}\n`;
};

/** Caveats shown beside the generated policy. */
export const s3PolicyNotes = (spec: S3PolicySpec): string[] => {
  const notes: string[] = [];
  const bucket = bucketName(spec.bucket);

  if (spec.access === "public-read") {
    notes.push(
      "This policy makes every object in the bucket readable by anyone. It also cannot take effect while the account or bucket public access block is on, which is the safety net you have to deliberately remove first. Prefer CloudFront with an Origin Access Control unless you specifically need direct S3 URLs.",
    );
  }
  if (spec.access === "cloudfront" && spec.distributionArn.trim() === "") {
    notes.push(
      "Without a distribution ARN, the condition that pins this to your distribution is omitted, which lets any CloudFront distribution in any AWS account read the bucket. Fill in the ARN.",
    );
  }
  if (spec.access === "cross-account" && spec.principals.trim() === "") {
    notes.push(
      "No principals given, so no cross-account statement was generated. Enter account ids or role ARNs, comma separated.",
    );
  }
  if (spec.access === "cross-account") {
    notes.push(
      "A bucket policy is only half of cross-account access. The other account also needs an identity policy allowing the same actions, or the request is denied by their side.",
    );
  }
  if (!spec.enforceTls) {
    notes.push(
      "Without the SecureTransport deny, S3 will serve this bucket over plain HTTP as well as HTTPS, and nothing reports when a client does.",
    );
  }
  if (spec.enforceKms && spec.kmsKeyArn.trim() === "") {
    notes.push(
      "Uploads must use SSE-KMS, but any KMS key is accepted. Add a key ARN to require yours specifically, otherwise a caller can encrypt with a key you cannot read.",
    );
  }
  if (spec.vpceId.trim() !== "") {
    notes.push(
      `Every request not arriving through ${spec.vpceId.trim()} is denied, including from the AWS console. Make sure your own access path goes through that endpoint before applying this.`,
    );
  }
  notes.push(
    `Apply with: aws s3api put-bucket-policy --bucket ${bucket} --policy file://policy.json`,
  );

  return notes;
};
