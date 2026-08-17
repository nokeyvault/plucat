# AWS KMS Key Policy Analyzer

> The one AWS mistake with no undo. Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.

- Canonical page: https://www.cloudopstoolkit.com/kms-key-policy-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A policy with no IAM delegation

IAM policies cannot grant access to this key at all

```
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AppOnly",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:role/App" },
      "Action": ["kms:Decrypt", "kms:PutKeyPolicy"],
      "Resource": "*"
    }
  ]
}
```

Produces: `AWS_KMS_NO_IAM_ENABLEMENT`

### A policy nobody can edit

Permanently unmanageable, and the data is unrecoverable if it is ever deleted

```
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:role/App" },
      "Action": ["kms:Decrypt", "kms:Encrypt"],
      "Resource": "*"
    }
  ]
}
```

Produces: `AWS_KMS_NO_ADMINISTRATOR`

## Common mistakes

### Removing the Enable IAM User Permissions statement to tighten the policy

**Why it goes wrong.** It is what tells KMS to honour IAM policies for this key. Without it, IAM grants nothing and only the principals named here can use the key.

**Instead.** Leave it. Tighten access with IAM policies and conditions instead.

### Writing a key policy with no principal able to call kms:PutKeyPolicy

**Why it goes wrong.** Nobody can edit it afterwards, including AWS Support. The key becomes unmanageable and the data under it is at the mercy of a deletion nobody can prevent.

**Instead.** Always keep a durable administrator. The account root statement is the usual way.

### Auditing key access from the key policy alone

**Why it goes wrong.** Grants give principals use of the key without appearing there, and AWS services create them for you.

**Instead.** Run aws kms list-grants as well.

## Others in AWS

- [AWS Access Key ID Identifier](https://www.cloudopstoolkit.com/aws-access-key-identifier.md): Identify what an AWS access key ID actually is from its prefix: a permanent credential, a temporary session, or an id that is not a credential at all.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
