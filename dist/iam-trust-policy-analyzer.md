# AWS IAM Trust Policy Analyzer

> Account root means the whole account. Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.

- Canonical page: https://www.cloudopstoolkit.com/iam-trust-policy-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An account root principal

Delegates to the entire account, which is not what it looks like

```
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:root" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

Produces: `AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT`

### GitHub OIDC without a subject check

Assumable from every repository on GitHub, not just yours

```
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Federated": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": { "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" } }
    }
  ]
}
```

Produces: `AWS_TRUST_OIDC_NO_SUBJECT_CONDITION`

### A service principal with no source guard

The confused deputy problem, for a principal every AWS customer shares

```
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "s3.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

Produces: `AWS_TRUST_CONFUSED_DEPUTY`

## Common mistakes

### Trusting an account root to keep the grant narrow

**Why it goes wrong.** It delegates to the whole account, so any principal there whose IAM policy allows the call can assume the role.

**Instead.** Name the specific role or user ARN. It is still subject to that principal's own policy.

### Adding an OIDC provider with only an aud condition

**Why it goes wrong.** aud is the same value for every identity that provider serves, so the role is assumable by all of them, which for GitHub Actions means every repository on GitHub.

**Instead.** Add a condition on the sub claim, and check the exact format for your provider.

### Trusting an AWS service principal with no source condition

**Why it goes wrong.** The principal is shared by every customer of that service, so it can be pointed at your role from another account's resource.

**Instead.** Add aws:SourceAccount with your account id, and aws:SourceArn where you can be that specific.

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS KMS Key Policy Analyzer](https://www.cloudopstoolkit.com/kms-key-policy-analyzer.md): Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
