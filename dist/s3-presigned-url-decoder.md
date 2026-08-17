# AWS S3 Presigned URL Decoder

> It dies with the session. Decode an AWS S3 presigned URL: who signed it, when it expires, and why a temporary credential makes X-Amz-Expires a number that does not apply.

- Canonical page: https://www.cloudopstoolkit.com/s3-presigned-url-decoder/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A day-long link from a role session

The session expires long before the URL claims to

```
https://example-bucket.s3.eu-west-1.amazonaws.com/reports/q1.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=ASIAIOSFODNN7EXAMPLE%2F20260101%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20260101T120000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=example
```

Produces: `AWS_PRESIGN_OUTLIVES_ITS_SESSION`

### Signed for eight days

Over the SigV4 ceiling, and refused with an error about the parameter

```
https://example-bucket.s3.eu-west-1.amazonaws.com/reports/q1.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20260101%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20260101T120000Z&X-Amz-Expires=691200&X-Amz-SignedHeaders=host&X-Amz-Signature=example
```

Produces: `AWS_PRESIGN_OVER_MAXIMUM`

### A week-long link from a user key

A bearer credential in browser history for seven days

```
https://example-bucket.s3.eu-west-1.amazonaws.com/reports/q1.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20260101%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20260101T120000Z&X-Amz-Expires=604800&X-Amz-SignedHeaders=host&X-Amz-Signature=example
```

Produces: `AWS_PRESIGN_LONG_LIVED`

## Common mistakes

### Signing a seven day URL from a Lambda or an EC2 instance

**Why it goes wrong.** Those credentials are temporary, so the URL stops working when the session behind it expires, typically within the hour, and X-Amz-Expires says nothing about it.

**Instead.** Sign with a credential that outlives the link, or accept the shorter life and re-sign on demand.

### Treating a presigned URL as a private link

**Why it goes wrong.** It is a bearer credential. It works from anywhere, for anyone, until it expires, and it ends up in browser history and proxy logs.

**Instead.** Sign for minutes, not days, and generate on demand rather than storing links.

### Trying to revoke a link that leaked

**Why it goes wrong.** There is no revoke call, so nothing you do to the URL matters.

**Instead.** Remove the signing principal's permission to the object, or rotate the credential. Both affect more than the one link, which is the point.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Signed URL Decoder](https://www.cloudopstoolkit.com/gcp-signed-url-decoder.md) | for the same job on Cloud Storage, where V4 caps the expiry at seven days and V2 caps it at nothing |

## Others in AWS

- [AWS ARN Decoder](https://www.cloudopstoolkit.com/aws-arn-decoder.md): Break an AWS ARN into its fields and catch what makes one silently match nothing: wrong partition, missing region, or bucket versus object.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
