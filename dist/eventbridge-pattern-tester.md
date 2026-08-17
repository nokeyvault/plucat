# AWS EventBridge Pattern Tester

> Every leaf value is an array. Test an AWS EventBridge event pattern against an event in your browser, with prefix, suffix, numeric, anything-but, exists, wildcard and $or all evaluated.

- Canonical page: https://www.cloudopstoolkit.com/eventbridge-pattern-tester/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A bare string in the pattern

The rule is created and never fires

```
pattern:
{ "source": "aws.s3" }
event:
{ "source": "aws.s3", "detail-type": "Object Created" }
```

Produces: `AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY`

### A pattern that matches

Every named key found, and the rest of the event ignored

```
pattern:
{ "source": ["aws.s3"], "detail": { "object": { "key": [{ "suffix": ".pdf" }] } } }
event:
{ "source": "aws.s3", "detail-type": "Object Created", "detail": { "object": { "key": "uploads/report.pdf", "size": 4096 } } }
```

Produces: `AWS_EVENTBRIDGE_CASE_SENSITIVE`

### A pattern that does not

The exact place they disagree, rather than a rule that stays silent

```
pattern:
{ "source": ["aws.s3"], "detail": { "object": { "size": [{ "numeric": [">", 8192] }] } } }
event:
{ "source": "aws.s3", "detail": { "object": { "size": 4096 } } }
```

Produces: `AWS_EVENTBRIDGE_NO_MATCH_AT`

## Common mistakes

### Writing a pattern value as a plain string

**Why it goes wrong.** Every leaf in an event pattern is an array of alternatives, so a bare string matches nothing and the rule is created without complaint.

**Instead.** Wrap it: "source": ["aws.s3"].

### Expecting a pattern to match values that differ only in case

**Why it goes wrong.** Matching is exact. There is no case folding and no partial matching.

**Instead.** Use equals-ignore-case, or prefix and wildcard where the value is not under your control.

### Using two numeric filters to express a range

**Why it goes wrong.** Each leaf takes one list of alternatives, and two filters in the array are alternatives rather than requirements, so either one matching is enough.

**Instead.** Write both bounds in one filter: { "numeric": [">=", 100, "<", 200] }.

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
