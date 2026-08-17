# Terraform tfvars to Env Vars Converter

> Lists and maps have to be JSON. Convert a .tfvars file to TF_VAR_ exports. Lists and maps must be JSON, and env vars lose to any tfvars file in the directory.

- Canonical page: https://www.cloudopstoolkit.com/tfvars-to-env-vars/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A map value

The export has to hold JSON, because Terraform only parses primitives from an environment variable

```
region = "eu-west-1"
tags = {
  env = "prod"
}
```

Produces: `TF_ENV_COMPLEX_JSON`

### A reference in a tfvars file

There is no expression language while a tfvars file is read, so this cannot work at all

```
region = var.region
```

Produces: `TF_ENV_EXPRESSION`

## Common mistakes

### Exporting TF_VAR_ and finding it ignored

**Why it goes wrong.** Environment variables are the lowest-precedence source. A terraform.tfvars or an *.auto.tfvars in the working directory silently wins.

**Instead.** Check the directory for a tfvars file setting the same name. Use -var on the command line if you need to override everything.

### Writing HCL syntax into an environment variable

**Why it goes wrong.** A list or a map in an environment variable must be JSON. TF_VAR_tags='{env="prod"}' fails as a type mismatch, which points at the declaration rather than the value.

**Instead.** Use JSON: TF_VAR_tags='{"env":"prod"}'.

### Uppercasing the variable name

**Why it goes wrong.** TF_VAR_REGION does not set var.region. On Windows the shell hides the difference, so the same script behaves differently across platforms.

**Instead.** Keep everything after TF_VAR_ identical to the variable name, character for character.

## Others in Terraform

- [Terraform tfvars to JSON Converter](https://www.cloudopstoolkit.com/tfvars-to-json-converter.md): Convert a .tfvars file to terraform.tfvars.json. The JSON form is loaded after the HCL form, so leaving both in place changes which values apply.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
