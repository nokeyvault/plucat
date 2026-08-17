# AWS CLI Profile Analyzer

> The prefix rule is opposite. Check an AWS CLI config or credentials file for the profile prefix rule, broken role chains, missing regions and permanent keys held on disk.

- Canonical page: https://www.cloudopstoolkit.com/aws-cli-profile-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A config section without the prefix

Reported as a profile that does not exist

```
[dev]
region = eu-west-1
output = json
```

Produces: `AWS_PROFILE_MISSING_PREFIX_IN_CONFIG`

### A role with nothing to assume it from

No credential to sign the AssumeRole call with

```
[profile dev]
region = eu-west-1
role_arn = arn:aws:iam::111122223333:role/Deployer
```

Produces: `AWS_PROFILE_ROLE_WITHOUT_SOURCE`

### A permanent key on disk

Never expires, in a plain text file every backup tool copies

```
[default]
aws_access_key_id = AKIAIOSFODNN7EXAMPLE
aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY
```

Produces: `AWS_PROFILE_LONG_LIVED_KEY`

## Common mistakes

### Copying a section between the config and credentials files

**Why it goes wrong.** The prefix rule is opposite between them, so the section is either invisible or looked up under a name including the word profile.

**Instead.** Use [profile name] in config and [name] in credentials.

### Debugging a profile that is being ignored

**Why it goes wrong.** AWS_PROFILE and AWS_ACCESS_KEY_ID in the environment override the files entirely and nothing reports it.

**Instead.** Run env | grep AWS_ and aws sts get-caller-identity before changing anything in the files.

### Setting role_arn without source_profile

**Why it goes wrong.** Assuming a role needs a starting credential to sign the call with, and there is nothing to use.

**Instead.** Add source_profile, or credential_source on an instance.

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
