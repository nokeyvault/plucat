# AWS Lambda Configuration Analyzer

> Memory is the CPU dial. Check an AWS Lambda function's configuration for deprecated runtimes, a reserved concurrency of zero, secrets in environment variables and the VPC trap.

- Canonical page: https://www.cloudopstoolkit.com/lambda-config-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Reserved concurrency of zero

Every invocation throttled, which is how you switch a function off

```
{
  "FunctionName": "api-handler",
  "Runtime": "nodejs22.x",
  "Timeout": 10,
  "MemorySize": 1024,
  "Architectures": ["arm64"],
  "ReservedConcurrentExecutions": 0,
  "TracingConfig": { "Mode": "Active" },
  "DeadLetterConfig": { "TargetArn": "arn:aws:sqs:eu-west-1:111122223333:dlq" }
}
```

Produces: `AWS_LAMBDA_RESERVED_CONCURRENCY_ZERO`

### A password in the environment

Returned in full by every read-only role

```
{
  "FunctionName": "api-handler",
  "Runtime": "nodejs22.x",
  "Timeout": 10,
  "MemorySize": 1024,
  "Architectures": ["arm64"],
  "Environment": { "Variables": { "DB_PASSWORD": "hunter2" } },
  "TracingConfig": { "Mode": "Active" },
  "DeadLetterConfig": { "TargetArn": "arn:aws:sqs:eu-west-1:111122223333:dlq" }
}
```

Produces: `AWS_LAMBDA_SECRET_IN_ENVIRONMENT`

### Attached to a VPC

No route to S3, Secrets Manager or anything else without help

```
{
  "FunctionName": "api-handler",
  "Runtime": "nodejs22.x",
  "Timeout": 10,
  "MemorySize": 1024,
  "Architectures": ["arm64"],
  "VpcConfig": { "SubnetIds": ["subnet-a", "subnet-b"], "SecurityGroupIds": ["sg-1"] },
  "TracingConfig": { "Mode": "Active" },
  "DeadLetterConfig": { "TargetArn": "arn:aws:sqs:eu-west-1:111122223333:dlq" }
}
```

Produces: `AWS_LAMBDA_IN_VPC_HAS_NO_INTERNET`

## Common mistakes

### Setting memory as low as it will go to save money

**Why it goes wrong.** CPU scales with memory, so a CPU-bound function runs proportionally longer and can cost more at 128 MB than at 1024.

**Instead.** Measure at several settings. Billing is memory multiplied by duration, so the two often cancel out and the latency does not.

### Setting reserved concurrency to zero

**Why it goes wrong.** It throttles every invocation. It is how you disable a function, and it looks like a default.

**Instead.** Remove the setting entirely to use the shared pool.

### Putting a function in a VPC to reach a database, and losing every AWS API call

**Why it goes wrong.** A VPC-attached function has no route to the internet or to AWS endpoints without NAT or a VPC endpoint, and the symptom is a timeout rather than a network error.

**Instead.** Use private subnets with a NAT gateway, or add VPC endpoints. Gateway endpoints for S3 and DynamoDB are free.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md) | for the same question on Cloud Run, where concurrency is per instance and CPU is throttled between requests |

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS ECS Task Definition Analyzer](https://www.cloudopstoolkit.com/ecs-task-definition-analyzer.md): Check an AWS ECS task definition for the execution role, the legal Fargate CPU and memory pairings, secrets in the environment and blocking log writes.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS CLI Profile Analyzer](https://www.cloudopstoolkit.com/aws-cli-profile-analyzer.md): Check an AWS CLI config or credentials file for the profile prefix rule, broken role chains, missing regions and permanent keys held on disk.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
