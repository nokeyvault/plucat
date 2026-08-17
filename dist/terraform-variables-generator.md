# Terraform variables.tf Generator

> From the var. references you already wrote. Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

- Canonical page: https://www.cloudopstoolkit.com/terraform-variables-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### References with mixed usage

The count reference guesses a number and the rest guess string, each labelled as a guess

```
resource "aws_instance" "web" {
  ami           = var.ami_id
  instance_type = var.instance_type
  count         = var.instance_count
}
```

Produces: `TF_VARGEN_TYPE_GUESSED`

### A credential reference

Marked sensitive, with the reminder that sensitive does nothing about state

```
resource "aws_db_instance" "main" {
  password = var.db_password
}
```

Produces: `TF_VARGEN_SENSITIVE`

## Common mistakes

### Declaring variables without types

**Why it goes wrong.** Everything becomes any, and a wrong shape is caught wherever it is finally used rather than where it was set, often several modules away.

**Instead.** Give every variable a type. Narrow it as far as the real values allow.

### Trusting an inferred type

**Why it goes wrong.** Inference from usage cannot tell list(string) from set(string) or from a list of objects. The wrong one fails later and further away.

**Instead.** Check each against what callers actually pass before committing the file.

### Adding a default to make a variable optional

**Why it goes wrong.** A default that is not right for every caller becomes the value nobody meant to choose, silently, in whichever environment forgot to set it.

**Instead.** Leave it required and pass -input=false in automation so a missing value fails immediately.

## Others in Terraform

- [Terraform Variables Checker](https://www.cloudopstoolkit.com/terraform-variables-checker.md): Compare variables.tf against your tfvars: find the required variable that will make Terraform prompt, and the typo'd key Terraform only warns about.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform Atlantis YAML Generator](https://www.cloudopstoolkit.com/atlantis-yaml-generator.md): Generate an atlantis.yaml for Terraform projects, with the when_modified paths that shared modules need or a module change plans nothing.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
