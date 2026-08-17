# Terraform dynamic Block Generator

> It is ingress.value, not each.value. Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

- Canonical page: https://www.cloudopstoolkit.com/terraform-dynamic-block-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two ingress rules

Converts, and the iterator is named after the block rather than being each

```
resource "aws_security_group" "web" {
  ingress {
    from_port = 80
    to_port   = 80
  }

  ingress {
    from_port = 443
    to_port   = 443
  }
}
```

Produces: `TF_DYN_ITERATOR_NAME`

### Rules that set different attributes

Every iteration produces the same shape, so the odd one out needs a null

```
resource "aws_security_group" "web" {
  ingress {
    from_port   = 80
    description = "http"
  }

  ingress {
    from_port = 443
  }
}
```

Produces: `TF_DYN_UNEVEN_ATTRIBUTES`

### A repeated lifecycle block

Meta-argument blocks are built before any expression is evaluated, so they cannot be dynamic

```
resource "aws_instance" "web" {
  lifecycle {
    ignore_changes = [tags]
  }

  lifecycle {
    ignore_changes = [ami]
  }
}
```

Produces: `TF_DYN_NOT_ALLOWED`

## Common mistakes

### Writing each.value inside a dynamic block

**Why it goes wrong.** The iterator is named after the block, so it is ingress.value. The error says each is not available, which sends people to look for a missing for_each on the resource.

**Instead.** Use ingress.key and ingress.value, or set iterator = "x" and use x.value.

### Converting a block that appears once

**Why it goes wrong.** It adds a data structure and an indirection and removes nothing, so the resource gets harder to read for no benefit.

**Instead.** Convert when the number of blocks varies with a variable. Leave literal repetition literal.

### Building the list from entries that do not all set the same attributes

**Why it goes wrong.** Every iteration produces the same shape, so an attribute missing from one entry is an error rather than an omission.

**Instead.** Set the absent ones to null explicitly, and check the provider treats null as absent for that argument.

## Others in Terraform

- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.
- [Terraform Provider Block Generator](https://www.cloudopstoolkit.com/terraform-provider-block-generator.md): Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.
- [Terraform Import Block Generator](https://www.cloudopstoolkit.com/terraform-import-block-generator.md): Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
