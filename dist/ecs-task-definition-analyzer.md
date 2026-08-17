# AWS ECS Task Definition Analyzer

> Two roles, and they are not the same. Check an AWS ECS task definition for the execution role, the legal Fargate CPU and memory pairings, secrets in the environment and blocking log writes.

- Canonical page: https://www.cloudopstoolkit.com/ecs-task-definition-analyzer/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An illegal Fargate pairing

Rejected with an error that names the memory, not the pairing

```
{
  "family": "app",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "256",
  "memory": "4096",
  "executionRoleArn": "arn:aws:iam::111122223333:role/ecsTaskExecutionRole",
  "taskRoleArn": "arn:aws:iam::111122223333:role/appTaskRole",
  "containerDefinitions": [
    {
      "name": "app",
      "image": "app:1.4.2",
      "essential": true,
      "readonlyRootFilesystem": true,
      "stopTimeout": 60,
      "logConfiguration": { "logDriver": "awslogs", "options": { "mode": "non-blocking" } }
    }
  ]
}
```

Produces: `AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED`

### No execution role

CannotPullContainerError, before any of your code runs

```
{
  "family": "app",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "512",
  "memory": "1024",
  "taskRoleArn": "arn:aws:iam::111122223333:role/appTaskRole",
  "containerDefinitions": [
    {
      "name": "app",
      "image": "app:1.4.2",
      "essential": true,
      "readonlyRootFilesystem": true,
      "stopTimeout": 60,
      "logConfiguration": { "logDriver": "awslogs", "options": { "mode": "non-blocking" } }
    }
  ]
}
```

Produces: `AWS_ECS_NO_EXECUTION_ROLE`

### A password in the environment array

In every revision of the definition, readable by every read-only role

```
{
  "family": "app",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "512",
  "memory": "1024",
  "executionRoleArn": "arn:aws:iam::111122223333:role/ecsTaskExecutionRole",
  "taskRoleArn": "arn:aws:iam::111122223333:role/appTaskRole",
  "containerDefinitions": [
    {
      "name": "app",
      "image": "app:1.4.2",
      "essential": true,
      "readonlyRootFilesystem": true,
      "stopTimeout": 60,
      "environment": [{ "name": "DB_PASSWORD", "value": "hunter2" }],
      "logConfiguration": { "logDriver": "awslogs", "options": { "mode": "non-blocking" } }
    }
  ]
}
```

Produces: `AWS_ECS_SECRET_IN_ENVIRONMENT`

## Common mistakes

### Giving the task role permission to read the secrets in the definition

**Why it goes wrong.** The ECS agent resolves those secrets before the container starts, using the execution role. The task role is not involved and the task fails to start with a ResourceInitializationError.

**Instead.** Put secretsmanager:GetSecretValue and any KMS decrypt permission on the execution role.

### Choosing a Fargate memory that is not in the table for that CPU

**Why it goes wrong.** Only certain pairings exist. 256 CPU with 4096 MiB is rejected, and the error names the memory rather than the combination.

**Instead.** Check the pairing before registering. Raising the CPU is usually cheaper than the outage.

### Leaving the awslogs driver in its default blocking mode

**Why it goes wrong.** A CloudWatch Logs problem becomes an application outage, because the container blocks on writing to stdout.

**Instead.** Set "mode": "non-blocking" and a max-buffer-size in the log options.

## Others in AWS

- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md): Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.
- [AWS Lambda Configuration Analyzer](https://www.cloudopstoolkit.com/lambda-config-analyzer.md): Check an AWS Lambda function's configuration for deprecated runtimes, a reserved concurrency of zero, secrets in environment variables and the VPC trap.
- [AWS CLI Profile Analyzer](https://www.cloudopstoolkit.com/aws-cli-profile-analyzer.md): Check an AWS CLI config or credentials file for the profile prefix rule, broken role chains, missing regions and permanent keys held on disk.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
