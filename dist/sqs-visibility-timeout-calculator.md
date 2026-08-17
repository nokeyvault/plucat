# AWS SQS Visibility Timeout Calculator

> Six times the function timeout. Work out an AWS SQS visibility timeout from the consumer's timeout, and see why a dead letter queue with the same retention catches nothing.

- Canonical page: https://www.cloudopstoolkit.com/sqs-visibility-timeout-calculator/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Visibility under the function timeout

Every message delivered twice, with no error anywhere

```
function timeout: 60
visibility timeout: 30
maxReceiveCount: 5
wait time: 20
```

Produces: `AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT`

### A dead letter queue with matching retention

Deletes what it catches, because the clock started on the source queue

```
function timeout: 30
visibility timeout: 180
maxReceiveCount: 5
wait time: 20
retention: 345600
dlq retention: 345600
```

Produces: `AWS_SQS_DLQ_RETENTION_TOO_SHORT`

### A FIFO queue

One poison message stops its whole message group

```
fifo
function timeout: 30
visibility timeout: 180
maxReceiveCount: 5
wait time: 20
```

Produces: `AWS_SQS_FIFO_HEAD_OF_LINE_BLOCKING`

## Common mistakes

### Setting the visibility timeout equal to the function timeout

**Why it goes wrong.** It leaves no margin, so a slow invocation releases the message while it is still being handled and a second consumer starts on it.

**Instead.** Use six times the function timeout, which is what AWS recommends for a Lambda event source mapping.

### Giving the dead letter queue the same retention as the source queue

**Why it goes wrong.** A message carries its original enqueue timestamp, so anything that failed for the full period is deleted on arrival.

**Instead.** Set the dead letter queue to fourteen days, always.

### Leaving ReceiveMessageWaitTimeSeconds at zero

**Why it goes wrong.** Short polling samples a subset of servers, so a receive can come back empty while the queue is not, and every empty receive is billed.

**Instead.** Set it to 20. It lowers both the cost and the latency.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md) | for the same question on Pub/Sub, where the client library extends the deadline for you up to a limit you probably have not set |

## Others in AWS

- [AWS DynamoDB Capacity Calculator](https://www.cloudopstoolkit.com/dynamodb-capacity-calculator.md): Work out AWS DynamoDB read and write capacity units from item size and rate, including the index multiplier and the per-partition ceiling.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
