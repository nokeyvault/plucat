# AWS S3 Lifecycle Policy Analyzer

> Minimum durations you still pay. Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.

- Canonical page: https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Archived at 30, expired at 60

Pays for 90 days of Glacier and uses 30 of them

```
{
  "Rules": [
    {
      "ID": "archive",
      "Status": "Enabled",
      "Filter": { "Prefix": "logs/" },
      "Transitions": [{ "Days": 30, "StorageClass": "GLACIER" }],
      "Expiration": { "Days": 60 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 7 },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    }
  ]
}
```

Produces: `AWS_S3_LIFECYCLE_EXPIRY_INSIDE_MINIMUM_DURATION`

### Nothing cleans up multipart uploads

Abandoned parts billed forever and invisible in every listing

```
{
  "Rules": [
    {
      "ID": "expire",
      "Status": "Enabled",
      "Filter": { "Prefix": "tmp/" },
      "Expiration": { "Days": 30 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 7 }
    }
  ]
}
```

Produces: `AWS_S3_LIFECYCLE_NO_ABORT_MULTIPART`

### Expiration on a versioned bucket

Writes a delete marker and keeps every version at full price

```
{
  "Rules": [
    {
      "ID": "expire",
      "Status": "Enabled",
      "Filter": { "Prefix": "logs/" },
      "Expiration": { "Days": 30 },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    }
  ]
}
```

Produces: `AWS_S3_LIFECYCLE_NO_NONCURRENT_EXPIRATION`

## Common mistakes

### Expiring objects shortly after archiving them

**Why it goes wrong.** Each storage class has a minimum billable duration charged whether or not the object lives that long, so a 30 day stay in Glacier is billed as 90.

**Instead.** Either keep the object past the minimum, or skip the transition and expire straight from Standard.

### Adding an expiration rule to a versioned bucket and expecting the bill to fall

**Why it goes wrong.** Expiration writes a delete marker and keeps every previous version at full price.

**Instead.** Add NoncurrentVersionExpiration, and ExpiredObjectDeleteMarker to clean up what is left.

### Never adding a multipart cleanup rule

**Why it goes wrong.** Abandoned parts are stored and billed indefinitely and are invisible in every object listing.

**Instead.** Add one unfiltered rule with AbortIncompleteMultipartUpload set to 7 days, and run aws s3api list-multipart-uploads to see what is already there.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md) | for the same question on Azure Blob Storage, where the minimum storage durations are longer and the penalty is larger |

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS IAM Trust Policy Analyzer](https://www.cloudopstoolkit.com/iam-trust-policy-analyzer.md): Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.
- [AWS KMS Key Policy Analyzer](https://www.cloudopstoolkit.com/kms-key-policy-analyzer.md): Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
