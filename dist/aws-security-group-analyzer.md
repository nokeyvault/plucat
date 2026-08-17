# AWS Security Group Analyzer

> They cannot deny anything. Check AWS security group rules for ports open to the internet, and see why a security group needs no return-traffic rule and cannot block anything.

- Canonical page: https://www.cloudopstoolkit.com/aws-security-group-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### SSH open to the internet

Scanned continuously, and Session Manager removes the need entirely

```
inbound tcp 22 0.0.0.0/0
```

Produces: `AWS_SG_SENSITIVE_PORT_TO_WORLD`

### The whole private range

Wider than your VPC, and a future peering widens it further

```
inbound tcp 5432 10.0.0.0/8
```

Produces: `AWS_SG_WHOLE_PRIVATE_RANGE`

### A group reference

Follows membership rather than addresses, which is what you want

```
inbound tcp 5432 sg-0123abcd
```

Produces: `AWS_SG_GROUP_REFERENCE`

## Common mistakes

### Adding a security group to restrict access

**Why it goes wrong.** Groups only allow, and the result is the union of all of them. Attaching another can only widen what is reachable.

**Instead.** Remove or narrow the rule that is too broad, or use a network ACL for a deny.

### Allowing the whole private range because it is not public

**Why it goes wrong.** It covers every peered network and every VPN, present and future, so a peering added later silently widens the rule.

**Instead.** Use the VPC's own CIDR, or reference the source security group.

### Opening SSH to 0.0.0.0/0 temporarily

**Why it goes wrong.** It is found by scanners within minutes, and temporary rules are the ones that stay.

**Instead.** Use Session Manager, which needs no inbound rule at all.

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS ECS Task Definition Analyzer](https://www.cloudopstoolkit.com/ecs-task-definition-analyzer.md): Check an AWS ECS task definition for the execution role, the legal Fargate CPU and memory pairings, secrets in the environment and blocking log writes.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS Lambda Configuration Analyzer](https://www.cloudopstoolkit.com/lambda-config-analyzer.md): Check an AWS Lambda function's configuration for deprecated runtimes, a reserved concurrency of zero, secrets in environment variables and the VPC trap.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
