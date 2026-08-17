# AWS IAM Policy Evaluator

> Is this actually allowed?. Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.

- Canonical page: https://www.cloudopstoolkit.com/iam-policy-evaluator/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### An explicit Deny wins

No Allow anywhere overrides it, however specific. This is the first rule of IAM evaluation and the answer to most access questions.

### Cross-account needs both sides

The identity policy allows it and nothing on the resource does. Within one account either is enough; across accounts both are required.

### A service control policy is a ceiling

The identity policy allows s3:*, and the SCP only allows ec2. An SCP grants nothing, so anything outside it is denied however permissive the identity policy is.

### A permissions boundary is a ceiling too

Effective permissions are the intersection of the boundary and the identity policy. The identity policy allows the write and the boundary only allows reads.

### A condition nobody supplied

The statement matches and its condition cannot be evaluated, so the answer is neither allowed nor denied. Treating an unknown condition as satisfied is how a tool tells you that you are safe when you are not.

### The shape that works across accounts

The same cross-account call as above, with the bucket policy naming the calling role. Both sides allow it, so it is allowed.

## Common mistakes

### Reading an Allow as the final answer

**Why it goes wrong.** Evaluation is: explicit Deny wins, then an SCP or permission boundary can remove it, then a resource policy can grant it. An Allow in the identity policy is one input of several.

**Instead.** Check the boundaries and the resource policy too. A permission that works in one account can fail in another with the same identity policy.

### Forgetting the resource policy can grant on its own

**Why it goes wrong.** For S3, KMS and a few others, a resource policy can permit a principal with no matching identity policy at all. Cross-account access usually works this way.

**Instead.** Evaluate both sides when the principal is in another account.

### Assuming NotAction means Deny

**Why it goes wrong.** NotAction in an Allow grants everything EXCEPT the listed actions, which is almost always wider than intended.

**Instead.** Prefer listing actions explicitly. NotAction is for a small number of genuine exclusions.

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
