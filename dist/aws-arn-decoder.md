# AWS ARN Decoder

> Split it up, and check it is right. Break an AWS ARN into its fields and catch what makes one silently match nothing: wrong partition, missing region, or bucket versus object.

- Canonical page: https://www.cloudopstoolkit.com/aws-arn-decoder/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A malformed ARN

A missing colon, located rather than reported as generally invalid

```
arn:aws:s3:my-bucket/key
arn:aws:iam::123456789012:role/AppRole
```

Produces: `ARN_NOT_AN_ARN`

### Real ARNs broken down

Partition, service, region, account and resource, including why S3 has no region

```
arn:aws:iam::123456789012:role/AppRole
arn:aws:s3:::my-bucket/*
arn:aws:lambda:eu-west-1:123456789012:function:processor
```

Produces: `undefined`

## Common mistakes

### Expecting every ARN to have a region and an account

**Why it goes wrong.** S3 bucket ARNs have neither, because bucket names are globally unique. IAM ARNs have an account but no region.

**Instead.** Read the empty segments as meaningful rather than as a formatting error.

### Using a wildcard account in a trust policy

**Why it goes wrong.** arn:aws:iam::*:role/* trusts every AWS account in existence, which is one of the few genuinely catastrophic IAM mistakes.

**Instead.** Name the account, and add an ExternalId condition for third-party access.

### Confusing the bucket ARN with the object ARN

**Why it goes wrong.** arn:aws:s3:::bucket grants bucket-level actions and arn:aws:s3:::bucket/* grants object-level ones. A policy needs both for most workflows.

**Instead.** List both ARNs, with the actions each supports.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Resource Name Parser](https://www.cloudopstoolkit.com/gcp-resource-name-parser.md) | for the same job on GCP, where one ARN is replaced by four different name forms |

## Others in AWS

- [AWS S3 Presigned URL Decoder](https://www.cloudopstoolkit.com/s3-presigned-url-decoder.md): Decode an AWS S3 presigned URL: who signed it, when it expires, and why a temporary credential makes X-Amz-Expires a number that does not apply.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
