# AWS Resource Name Validator

> A dot in a bucket breaks TLS. Check AWS resource names against the per-service rules for S3, Lambda, DynamoDB, IAM, ECR, SQS and CloudFormation before something rejects them.

- Canonical page: https://www.cloudopstoolkit.com/aws-resource-name-validator/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A bucket name with dots

Created without complaint, and TLS fails later

```
s3: my.bucket.name
```

Produces: `AWS_NAME_S3_DOT_BREAKS_TLS`

### An uppercase bucket name

Rejected at creation, because the name is part of a DNS name

```
s3: My-Bucket
```

Produces: `AWS_NAME_S3_UPPERCASE`

### A path inside an IAM role name

Path is a separate field, and the error names neither

```
iam: team/deployer
```

Produces: `AWS_NAME_IAM_PATH_IN_NAME`

## Common mistakes

### Using dots in an S3 bucket name to mirror a domain

**Why it goes wrong.** It is legal at creation and breaks TLS on the virtual-hosted URL, so the failure appears later and in a different tool.

**Instead.** Use hyphens. If the bucket serves a domain, put CloudFront in front of it.

### Putting a path in an IAM role name

**Why it goes wrong.** Path is a separate field, and the API rejects a slash in the name with an error that names neither.

**Instead.** Set Path and RoleName separately.

### Naming a CloudFormation stack with underscores

**Why it goes wrong.** Stack names take letters, numbers and hyphens only, and must start with a letter.

**Instead.** Replace underscores with hyphens.

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.
- [AWS ARN Decoder](https://www.cloudopstoolkit.com/aws-arn-decoder.md): Break an AWS ARN into its fields and catch what makes one silently match nothing: wrong partition, missing region, or bucket versus object.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
