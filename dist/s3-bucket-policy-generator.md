# AWS S3 Bucket Policy Generator

> Pick a pattern, get a safe policy. Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

- Canonical page: https://www.cloudopstoolkit.com/s3-bucket-policy-generator/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Making a bucket public to serve static files

**Why it goes wrong.** Principal * grants to the entire internet, and the bucket then also answers ListBucket if that is permitted. Almost every S3 leak starts here.

**Instead.** Use CloudFront with origin access control and keep the bucket private.

### Omitting the deny on insecure transport

**Why it goes wrong.** Without an explicit Deny on aws:SecureTransport false, the bucket accepts plain HTTP.

**Instead.** Add that Deny to every bucket policy as a matter of course.

### Granting on the bucket ARN when objects were meant

**Why it goes wrong.** arn:aws:s3:::bucket covers bucket-level actions and arn:aws:s3:::bucket/* covers objects. GetObject on the bucket ARN grants nothing.

**Instead.** List both, with the right actions on each.

## Others in AWS

- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
