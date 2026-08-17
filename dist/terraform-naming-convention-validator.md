# Terraform Naming Convention Validator

> A hyphen makes a resource unreferenceable. Check Terraform resource, variable and output names for the hyphen that breaks every reference, duplicates across files, and names that repeat their own type.

- Canonical page: https://www.cloudopstoolkit.com/terraform-naming-convention-validator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A hyphen in the name

The label is legal and the reference is not, so the resource can never be used

```
resource "aws_s3_bucket" "my-logs" {}
```

Produces: `TF-NAME-HYPHEN`

### The same address twice

Terraform rejects it, and neither block looks wrong on its own when they are in different files

```
resource "aws_s3_bucket" "logs" {}
resource "aws_s3_bucket" "logs" {}
```

Produces: `TF-NAME-DUPLICATE`

## Common mistakes

### Using a hyphen in a resource name

**Why it goes wrong.** The label accepts it and a reference cannot: aws_instance.my-server.id parses as a subtraction. The resource can be declared and never used, and the error appears in a different file from the cause.

**Instead.** Use lower_snake_case. This is a correctness rule, not a style one.

### Naming a resource after its own type

**Why it goes wrong.** aws_s3_bucket.bucket puts the word twice in every reference, plan line and error message, and carries no information about which bucket this is.

**Instead.** Name what distinguishes the instance, or main if there is only one.

### Hand-numbering copies of a resource

**Why it goes wrong.** web_1 through web_3 is the shape that becomes for_each later, and that refactor moves every resource in state. It gets more expensive the longer it is left.

**Instead.** Use for_each with a map keyed by something meaningful. Keys survive additions and removals; count indices renumber.

## Others in Terraform

- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform Module Source Validator](https://www.cloudopstoolkit.com/terraform-module-source-validator.md): Check Terraform module sources for the pinning mistakes that let a module change under you: version on a git source, a branch ref, or no constraint at all.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
