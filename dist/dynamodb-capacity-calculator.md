# AWS DynamoDB Capacity Calculator

> Every index costs a write. Work out AWS DynamoDB read and write capacity units from item size and rate, including the index multiplier and the per-partition ceiling.

- Canonical page: https://www.cloudopstoolkit.com/dynamodb-capacity-calculator/
- Category: AWS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two global secondary indexes

Each write is charged three times, not once

```
item size: 6
reads per second: 100
writes per second: 50
indexes: 2
```

Produces: `AWS_DDB_GSI_MULTIPLIES_WRITES`

### More writes than a partition can take

Throttles at 1,000 write units however much the table has

```
item size: 1
writes per second: 2000
```

Produces: `AWS_DDB_PARTITION_WRITE_CEILING`

### A scan with a filter

Charged for the whole table, however few items come back

```
item size: 2
reads per second: 10
scan with a filter expression
```

Produces: `AWS_DDB_SCAN_READS_EVERYTHING`

## Common mistakes

### Sizing capacity from the write rate alone

**Why it goes wrong.** Each global secondary index is charged as an extra write, so three indexes make every write cost four times what the table alone suggests.

**Instead.** Multiply by the number of indexes plus one, and project only the attributes each index needs.

### Provisioning a large amount of capacity and still being throttled

**Why it goes wrong.** Capacity is spread across partitions by partition key, and one partition serves at most 3,000 read units and 1,000 write units.

**Instead.** Check that the partition key spreads the load. A sequential key such as a timestamp sends everything to one partition.

### Using a Scan with a filter to find a few items

**Why it goes wrong.** The filter runs after the read, so you are charged for every item in the table.

**Instead.** Design a key or an index that supports a Query.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md) | for the same question on Cosmos DB, where throughput is divided evenly across partitions rather than adaptively |

## Others in AWS

- [AWS SQS Visibility Timeout Calculator](https://www.cloudopstoolkit.com/sqs-visibility-timeout-calculator.md): Work out an AWS SQS visibility timeout from the consumer's timeout, and see why a dead letter queue with the same retention catches nothing.
- [AWS IAM Policy Validator & Analyzer](https://www.cloudopstoolkit.com/iam-policy-analyzer.md): Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.
- [AWS IAM Policy Evaluator](https://www.cloudopstoolkit.com/iam-policy-evaluator.md): Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.
- [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md): Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.
- [AWS S3 Bucket Policy Generator](https://www.cloudopstoolkit.com/s3-bucket-policy-generator.md): Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
