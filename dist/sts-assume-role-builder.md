# AWS STS Assume Role Command Builder

> Chaining caps at one hour. Build an aws sts assume-role command or a config profile, with the session duration rules that are not documented where you look for them.

- Canonical page: https://www.cloudopstoolkit.com/sts-assume-role-builder/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A twelve hour session

Needs the role's MaxSessionDuration raised, and is capped at an hour if chained

```
session: alice@example.com
duration: 43200
role: arn:aws:iam::111122223333:role/Deployer
```

Produces: `AWS_STS_CHAINING_CAPS_AT_ONE_HOUR`

### A third-party role

Almost always needs an external id, which their trust policy will require

```
role: arn:aws:iam::999988887777:role/Vendor
external-id: 
```

Produces: `AWS_STS_EXTERNAL_ID_MISSING`

## Common mistakes

### Raising DurationSeconds and finding it ignored

**Why it goes wrong.** If the credentials you are using came from an assumed role, this is chaining, and STS caps it at one hour without erroring.

**Instead.** Assume the second role from the original credentials rather than from the first role.

### Assuming that deleting a role kills its sessions

**Why it goes wrong.** Credentials already issued keep working until they expire. There is no revoke call.

**Instead.** Add a deny with a condition on aws:TokenIssueTime, and keep durations short.

### Using a generic session name

**Why it goes wrong.** CloudTrail then shows a stream of identical assumed-role identities with nothing to distinguish who or what was behind each.

**Instead.** Use an email address, a pipeline run id or a hostname.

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
