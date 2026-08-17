# Terraform Variables Checker

> A missing value hangs CI. Compare variables.tf against your tfvars: find the required variable that will make Terraform prompt, and the typo'd key Terraform only warns about.

- Canonical page: https://www.cloudopstoolkit.com/terraform-variables-checker/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A required variable with no value

Terraform prompts on stdin rather than failing, which is how a pipeline hangs silently

```
variable "region" {
  type        = string
  description = "Where to deploy."
}
```

Produces: `TF_VAR_REQUIRED_MISSING`

### A typo in a tfvars key

Only a warning, so the apply succeeds and the variable keeps its default

```
variable "instance_count" {
  type    = number
  default = 1
}

instance_cout = 3
```

Produces: `TF_VAR_UNDECLARED`

### A string where a list is declared

Terraform converts what it can, and this is not one of those cases

```
variable "zones" {
  type = list(string)
}

zones = "eu-west-1a"
```

Produces: `TF_VAR_TYPE_MISMATCH`

## Common mistakes

### Running Terraform in CI without -input=false

**Why it goes wrong.** A missing required variable prompts on stdin instead of failing. The job produces the prompt and then hangs until the runner times out, with nothing in the log naming the variable.

**Instead.** Add -input=false to every plan and apply in automation. The run then fails immediately and says which variable is missing.

### Trusting an apply that warned about an undeclared variable

**Why it goes wrong.** The warning means a tfvars key matched no variable, so the value was thrown away and the default was used. The apply succeeds with configuration nobody intended.

**Instead.** Treat that warning as an error. It is almost always a typo in the key.

### Putting a sensitive value in a committed tfvars file

**Why it goes wrong.** sensitive = true only stops Terraform printing it. The file still holds the plaintext, and so does state.

**Instead.** Pass it as TF_VAR_name from your CI secret store, or read it from a secret manager with a data source.

## Others in Terraform

- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform Deprecated Syntax Checker](https://www.cloudopstoolkit.com/terraform-deprecation-checker.md): Find Terraform syntax that a current version rejects or warns on: quoted types, list() and map(), template_file, and interpolation-only strings.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
