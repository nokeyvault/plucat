// Worked scenarios, for tools whose input is a set of fields rather than one
// pasted document.
//
// The IAM policy evaluator takes an action, a resource, a principal, a same
// account flag, any number of context keys and up to four policies. A
// ToolExample carries a single `input` string and the loader in tool-examples.ts
// fills a single textarea, so neither could ever drive it. That is why the
// evaluator sat with no examples while `npm run check` reported full coverage:
// the coverage line counted only pages using mountWorkbench, and silently
// dropped the ones it could not serve. Both halves of that are fixed now.
//
// `expectOutcome` is to a scenario what `expectFinding` is to an example: a
// claim about behaviour that __check-scenarios.ts runs through the real
// evaluate() on every check. A scenario whose label says "denied" and whose
// evaluation says otherwise fails the build rather than teaching the wrong rule.

import type { Outcome, PolicyKind } from "../lib/tools/iam-evaluate";

export interface ToolScenario {
  /** Card heading. A few words. */
  label: string;
  /** One line: the rule this demonstrates. Not what it contains. */
  shows: string;
  /** The request being evaluated. */
  request: {
    action: string;
    resource: string;
    principal: string;
    /** False means the caller and the resource are in different accounts. */
    sameAccount: boolean;
    /** Condition keys the caller supplies. */
    context?: Record<string, string>;
  };
  /** The policies in play. Omitted kinds are left empty in the form. */
  policies: Partial<Record<PolicyKind, string>>;
  /** The outcome this MUST produce. Checked against the real evaluator. */
  expectOutcome: Outcome;
}

const ALLOW_S3 = `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "AllowS3", "Effect": "Allow", "Action": "s3:*", "Resource": "*" }
  ]
}`;

export const TOOL_SCENARIOS: Record<string, ToolScenario[]> = {
  "iam-policy-evaluator": [
    {
      label: "An explicit Deny wins",
      shows:
        "No Allow anywhere overrides it, however specific. This is the first rule of IAM evaluation and the answer to most access questions.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        resource: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideVpc",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": "arn:aws:s3:::my-bucket/*"
    }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      label: "Cross-account needs both sides",
      shows:
        "The identity policy allows it and nothing on the resource does. Within one account either is enough; across accounts both are required.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::partner-bucket/feed.json",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: false,
      },
      policies: { identity: ALLOW_S3 },
      expectOutcome: "denied",
    },
    {
      label: "A service control policy is a ceiling",
      shows:
        "The identity policy allows s3:*, and the SCP only allows ec2. An SCP grants nothing, so anything outside it is denied however permissive the identity policy is.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        scp: `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ComputeOnly", "Effect": "Allow", "Action": "ec2:*", "Resource": "*" }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      label: "A permissions boundary is a ceiling too",
      shows:
        "Effective permissions are the intersection of the boundary and the identity policy. The identity policy allows the write and the boundary only allows reads.",
      request: {
        action: "s3:PutObject",
        resource: "arn:aws:s3:::my-bucket/uploads/new.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        boundary: `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ReadOnly", "Effect": "Allow", "Action": "s3:Get*", "Resource": "*" }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      label: "A condition nobody supplied",
      shows:
        "The statement matches and its condition cannot be evaluated, so the answer is neither allowed nor denied. Treating an unknown condition as satisfied is how a tool tells you that you are safe when you are not.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "MfaOnly",
      "Effect": "Allow",
      "Action": "s3:*",
      "Resource": "*",
      "Condition": { "Bool": { "aws:MultiFactorAuthPresent": "true" } }
    }
  ]
}`,
      },
      expectOutcome: "conditional",
    },
    {
      label: "The shape that works across accounts",
      shows:
        "The same cross-account call as above, with the bucket policy naming the calling role. Both sides allow it, so it is allowed.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::partner-bucket/feed.json",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: false,
      },
      policies: {
        identity: ALLOW_S3,
        resource: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowPartner",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:role/App" },
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::partner-bucket/*"
    }
  ]
}`,
      },
      expectOutcome: "allowed",
    },
  ],
};
