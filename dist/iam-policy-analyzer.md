# AWS IAM Policy Validator & Analyzer

> Valid JSON? And what does it grant?. Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.

- Canonical page: https://www.cloudopstoolkit.com/iam-policy-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Action * on Resource *

Full administrative access, which is what a policy written to unblock a deploy usually becomes

```
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}
```

Produces: `IAM_ADMIN`

### A service wildcard

s3:* looks scoped because the resource is, but it includes DeleteBucket and PutBucketPolicy

```
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:*","Resource":"arn:aws:s3:::my-bucket/*"}]}
```

Produces: `IAM_SERVICE_WILDCARD`

## Common mistakes

### Granting s3:* because the resource is scoped

**Why it goes wrong.** The service wildcard includes DeleteBucket, PutBucketPolicy and PutBucketAcl. Scoping the resource does not stop the bucket being made public.

**Instead.** List the actions the application calls. CloudTrail shows exactly which those are.

### Reading Deny as a filter

**Why it goes wrong.** An explicit Deny always wins and cannot be overridden by any Allow, in any policy, including a resource policy. It is not a precedence hint.

**Instead.** Use Deny for guardrails you never want bypassed, and scope Allow properly for everything else.

### Assuming a wildcard resource is fine on a read-only action

**Why it goes wrong.** Read-only across every resource still exposes every secret, parameter and bucket the account holds.

**Instead.** Scope the resource ARN even for reads.

## Others in AWS

- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS Resource Name Validator](https://www.cloudopstoolkit.com/aws-resource-name-validator.md): Check AWS resource names against the per-service rules for S3, Lambda, DynamoDB, IAM, ECR, SQS and CloudFormation before something rejects them.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
