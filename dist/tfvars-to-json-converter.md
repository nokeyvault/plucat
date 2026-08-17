# Terraform tfvars to JSON Converter

> The JSON file wins. Convert a .tfvars file to terraform.tfvars.json. The JSON form is loaded after the HCL form, so leaving both in place changes which values apply.

- Canonical page: https://www.cloudopstoolkit.com/tfvars-to-json-converter/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A file with a comment

The values convert and the comment cannot, so it is quoted back before it is lost

```
# Raised for TICKET-4821, do not lower without asking.
instance_count = 12
region = "eu-west-1"
```

Produces: `TFVARS_JSON_COMMENTS_LOST`

### A reference in a tfvars file

Already invalid: there is no expression language while a tfvars file is read

```
region = var.region
```

Produces: `TFVARS_JSON_EXPRESSION`

### A credential

Converting changes the filename, and a .gitignore rule for *.tfvars will not match the new one

```
db_password = "REPLACE_ME"
region = "eu-west-1"
```

Produces: `TFVARS_JSON_SECRET`

## Common mistakes

### Leaving both terraform.tfvars and terraform.tfvars.json in place

**Why it goes wrong.** The JSON is loaded second, so it wins for every name it defines and the HCL still applies for the rest. Both files look right on their own.

**Instead.** Delete the .tfvars file in the same commit that adds the .tfvars.json.

### Converting and losing the comments

**Why it goes wrong.** JSON has no comments, and a tfvars comment is usually the only record of why a value is what it is.

**Instead.** Move the reasoning into the variable descriptions in variables.tf first, then convert.

### Forgetting the new filename in .gitignore

**Why it goes wrong.** A pattern for *.tfvars does not match *.tfvars.json, so a file that was ignored becomes committable.

**Instead.** Add *.tfvars.json alongside *.tfvars.

## Others in Terraform

- [Terraform HCL to JSON Converter](https://www.cloudopstoolkit.com/hcl-to-json-converter.md): Convert Terraform HCL to its JSON syntax, with the expressions that become strings named rather than silently changed.
- [Terraform tfvars to Env Vars Converter](https://www.cloudopstoolkit.com/tfvars-to-env-vars.md): Convert a .tfvars file to TF_VAR_ exports. Lists and maps must be JSON, and env vars lose to any tfvars file in the directory.
- [Terraform Plan JSON Viewer](https://www.cloudopstoolkit.com/terraform-plan-json-viewer.md): Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
