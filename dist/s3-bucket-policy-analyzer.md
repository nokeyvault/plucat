# AWS S3 Bucket Policy Analyzer

> Is this bucket actually public?. Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.

- Canonical page: https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A public bucket

Principal * on GetObject, which is how an S3 bucket becomes readable by the internet

```
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::b/*"}]}
```

Produces: `S3_PUBLIC_READ`

### No TLS enforcement

A policy that permits plaintext requests, because nothing denies aws:SecureTransport false

```
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::123456789012:root"},"Action":"s3:GetObject","Resource":"arn:aws:s3:::b/*"}]}
```

Produces: `S3_NO_TLS_ENFORCEMENT`

## Common mistakes

### Using Principal * to make a bucket public

**Why it goes wrong.** It grants to everyone on the internet, including unauthenticated requests. Almost every S3 leak is this line.

**Instead.** Use a specific principal, or CloudFront with origin access control for public content.

### Forgetting to deny plaintext requests

**Why it goes wrong.** Without a Deny on aws:SecureTransport false, the bucket accepts HTTP.

**Instead.** Add an explicit Deny with that condition.

### Confusing the bucket ARN with the object ARN

**Why it goes wrong.** arn:aws:s3:::bucket covers bucket-level actions and arn:aws:s3:::bucket/* covers objects. ListBucket needs the first, GetObject the second.

**Instead.** List both, with the right actions on each.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md) | for the same question on Cloud Storage, where per-object ACLs are a second access system a policy audit does not see |

## Others in AWS

- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.
- [AWS KMS Key Policy Analyzer](https://www.cloudopstoolkit.com/kms-key-policy-analyzer.md): Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
