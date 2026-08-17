# Terraform check and precondition Generator

> A failed check does not stop the apply. Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.

- Canonical page: https://www.cloudopstoolkit.com/terraform-check-block-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Assertions for a resource

The generated skeleton marks which condition can use self and which cannot

```
resource "aws_instance" "web" {
  ami           = var.ami_id
  instance_type = var.instance_type
}
```

Produces: `TF_CHECK_IS_A_WARNING`

### A data source

Data sources take conditions too, and one inside a check block fails softly

```
data "aws_ami" "ubuntu" {
  most_recent = true
}
```

Produces: `TF_CHECK_WHEN_EACH_RUNS`

## Common mistakes

### Using a check block to stop a bad apply

**Why it goes wrong.** A failed check is a warning. The apply proceeds, so the guard exists, reports the problem, and changes nothing about the outcome.

**Instead.** Use a precondition or a postcondition when the run must stop. Keep check blocks for what you want reported.

### Referring to self in a precondition

**Why it goes wrong.** It runs before the object exists, so there is nothing for self to refer to, and using the resource's own address instead is a dependency cycle.

**Instead.** Check inputs and other resources in a precondition; check the result in a postcondition through self.

### Writing a generic error_message

**Why it goes wrong.** Terraform prints the message and the address and nothing else, so a message without the offending value leaves the reader to work out what happened from the configuration.

**Instead.** Interpolate the value: "Expected at least two subnets, got ${length(var.subnets)}."

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.
- [Terraform Provider Block Generator](https://www.cloudopstoolkit.com/terraform-provider-block-generator.md): Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.
- [Terraform Import Block Generator](https://www.cloudopstoolkit.com/terraform-import-block-generator.md): Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
