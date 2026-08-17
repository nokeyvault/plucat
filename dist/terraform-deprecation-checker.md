# Terraform Deprecated Syntax Checker

> What a current Terraform rejects. Find Terraform syntax that a current version rejects or warns on: quoted types, list() and map(), template_file, and interpolation-only strings.

- Canonical page: https://www.cloudopstoolkit.com/terraform-deprecation-checker/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A quoted type name

Correct in 0.11 and an error since 0.12

```
variable "region" {
  type = "string"
}
```

Produces: `TF_DEP_QUOTED_TYPE`

### The template_file data source

The provider has no Apple Silicon build, so init fails on a recent Mac

```
data "template_file" "init" {
  template = file("init.sh")
}
```

Produces: `TF_DEP_TEMPLATE_FILE`

### An interpolation-only string

Still works, and converts the result to a string on the way through

```
bucket = "${var.bucket_name}"
```

Produces: `TF_DEP_INTERPOLATION_ONLY`

## Common mistakes

### Treating an unknown function error as a provider problem

**Why it goes wrong.** list() and map() were removed in 0.12, and the error names an unknown function. People go looking for a provider that supplies it.

**Instead.** Use the literal syntax: ["a", "b"] and { a = "b" }.

### Wrapping every expression in quotes and ${ }

**Why it goes wrong.** It works and it converts the result to a string, so a number or a list becomes text and the type error appears far from the cause.

**Instead.** Write the expression bare: region = var.region.

### Keeping template_file because it still works

**Why it goes wrong.** The template provider has no darwin_arm64 build, so the configuration cannot init at all on a recent Mac. The failure arrives with a new laptop, not with a change to the code.

**Instead.** Use the built-in templatefile(path, vars) function. No provider needed.

## Others in Terraform

- [Terraform Variables Checker](https://www.cloudopstoolkit.com/terraform-variables-checker.md): Compare variables.tf against your tfvars: find the required variable that will make Terraform prompt, and the typo'd key Terraform only warns about.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
