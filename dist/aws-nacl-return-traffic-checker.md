# AWS Network ACL Return Traffic Checker

> Stateless, so replies need a rule. Check AWS network ACL rules for the missing ephemeral port range that drops return traffic while the security group looks perfectly correct.

- Canonical page: https://www.cloudopstoolkit.com/aws-nacl-return-traffic-checker/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Inbound allowed, replies not

Establishes and then hangs, with a security group that is plainly correct

```
100 inbound allow tcp 443 0.0.0.0/0
100 outbound allow tcp 443 0.0.0.0/0
```

Produces: `AWS_NACL_NO_OUTBOUND_EPHEMERAL`

### A deny numbered below an allow

Evaluation stops at the first match, so the allow never runs

```
100 inbound deny tcp 443 0.0.0.0/0
200 inbound allow tcp 443 0.0.0.0/0
100 outbound allow tcp 1024-65535 0.0.0.0/0
```

Produces: `AWS_NACL_FIRST_MATCH_WINS`

## Common mistakes

### Adding an outbound rule for the service port

**Why it goes wrong.** The reply goes to the client's ephemeral port, not back out through 443, so the rule covers nothing and the connection still hangs.

**Instead.** Add an outbound allow for 1024-65535.

### Expecting an explicit deny to override an allow

**Why it goes wrong.** Network ACL rules stop at the first match in number order, so a deny only wins if it is reached first.

**Instead.** Renumber so the specific rules come first, and leave gaps of a hundred.

### Attaching a hand-made network ACL to a live subnet

**Why it goes wrong.** A custom ACL starts with nothing but the implicit deny, so every connection stops the moment it is attached.

**Instead.** Add the rules first, then associate the subnet.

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
