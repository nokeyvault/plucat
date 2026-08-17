# AWS Access Key ID Identifier

> AKIA never expires, ASIA does. Identify what an AWS access key ID actually is from its prefix: a permanent credential, a temporary session, or an id that is not a credential at all.

- Canonical page: https://www.cloudopstoolkit.com/aws-access-key-identifier/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A long-lived user key

Never expires, and is the credential type that leaks

```
AKIAIOSFODNN7EXAMPLE
```

Produces: `AWS_KEY_AKIA`

### A temporary session key

Expires, and is useless without the session token

```
ASIAIOSFODNN7EXAMPLE
```

Produces: `AWS_KEY_ASIA`

### A role unique id

Not a credential at all, and the thing aws:userid matches on

```
AROAIOSFODNN7EXAMPLE
```

Produces: `AWS_KEY_AROA`

## Common mistakes

### Treating a leaked AKIA key as low risk because the repository is private

**Why it goes wrong.** Private repositories get cloned, forked and made public. A permanent key is compromised from the moment it is committed, and deleting the commit does not remove it from every clone.

**Instead.** Deactivate the key, check CloudTrail, then delete it. Treat it as used until you know otherwise.

### Deleting a leaked key immediately

**Why it goes wrong.** It stops the access and also removes the ability to attribute what the key did while it was out.

**Instead.** Deactivate first, which is instant and reversible, then investigate, then delete.

### Creating IAM user keys for a service

**Why it goes wrong.** They never expire, so somebody owns rotating them forever, and everything on EC2, ECS or Lambda already has a role that gives temporary credentials automatically.

**Instead.** Use the instance or task role. For CI, use an OIDC trust policy.

## Others in AWS

- [AWS KMS Key Policy Analyzer](https://www.cloudopstoolkit.com/kms-key-policy-analyzer.md): Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
