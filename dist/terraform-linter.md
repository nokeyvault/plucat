# Terraform Unused Declaration Linter

> Dead variables, locals and data sources. Find Terraform variables, locals and data sources that are declared and never used, plus references with no declaration behind them.

- Canonical page: https://www.cloudopstoolkit.com/terraform-linter/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An unused variable and an unused data source

The data source is the expensive one: an API call on every plan for nothing

```
variable "unused" {
  type = string
}

data "aws_ami" "ubuntu" {
  most_recent = true
}

resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
}
```

Produces: `TF_LINT_UNUSED_DATA`

### A reference with no declaration

Fails at plan, and in a real module the declaration may just be in another file

```
variable "declared" {
  type = string
}

resource "aws_s3_bucket" "a" {
  bucket = var.declared
  tags   = var.missing
}
```

Produces: `TF_LINT_UNDECLARED_VARIABLE`

### A local left behind by a refactor

Nothing consumes it, and unlike a variable there is no interface to preserve

```
locals {
  used   = "a"
  unused = "b"
}

output "o" {
  value = local.used
}
```

Produces: `TF_LINT_UNUSED_LOCAL`

## Common mistakes

### Deleting an unused variable from a shared module

**Why it goes wrong.** It is part of the module's published interface. Every caller setting it breaks on the next upgrade, with an error about an undeclared variable in a module they did not change.

**Instead.** Deprecate it in the description, and remove it on a major version.

### Leaving a data source in place after the thing using it went away

**Why it goes wrong.** It is still read on every plan and apply, still counts against the provider's rate limit, and still fails the plan if it cannot be read.

**Instead.** Delete it, or move it inside the check block that needs it if it is there to probe something.

### Running a linter like this against one file of a module

**Why it goes wrong.** Terraform treats every .tf file in the directory as one module, so a variable used elsewhere in the same module looks unused.

**Instead.** Concatenate the module's files before checking, or verify each finding against the whole directory.

## Others in Terraform

- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform Atlantis YAML Generator](https://www.cloudopstoolkit.com/atlantis-yaml-generator.md): Generate an atlantis.yaml for Terraform projects, with the when_modified paths that shared modules need or a module change plans nothing.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
