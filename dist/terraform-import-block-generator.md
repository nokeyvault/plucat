# Terraform Import Block Generator

> The id is not the name. Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.

- Canonical page: https://www.cloudopstoolkit.com/terraform-import-block-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A bucket and a queue

The queue is the interesting one: it imports by URL, not by name and not by ARN

```
resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
}

resource "aws_sqs_queue" "jobs" {
  name = "jobs"
}
```

Produces: `TF_IMPORT_ID_KNOWN`

### A resource with for_each

One import block is not enough, and the error will not mention the missing key

```
resource "aws_subnet" "private" {
  for_each = var.subnets
  vpc_id   = var.vpc_id
}
```

Produces: `TF_IMPORT_EXPANDED`

## Common mistakes

### Using the resource name as the import id

**Why it goes wrong.** The id is whatever the provider uses to identify the object. A security group takes sg-..., not the group name, and the failure comes back from the cloud API as not-found.

**Instead.** Check the Import section at the bottom of the provider's documentation page for that resource type.

### Writing one import block for a resource with for_each

**Why it goes wrong.** An import block targets a single instance, so an unindexed address refers to a resource that does not exist and the error does not mention the missing key.

**Instead.** Write one block per key, with to = aws_subnet.private["that-key"].

### Reaching for terraform import instead

**Why it goes wrong.** It writes to state immediately with no plan to review, so a wrong id or a wrong address is discovered after the fact.

**Instead.** Use import blocks on 1.5 or later. plan shows exactly what would be imported before anything changes.

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.
- [Terraform Provider Block Generator](https://www.cloudopstoolkit.com/terraform-provider-block-generator.md): Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
