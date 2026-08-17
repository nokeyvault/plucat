# Terraform HCL to JSON Converter

> And what the conversion loses. Convert Terraform HCL to its JSON syntax, with the expressions that become strings named rather than silently changed.

- Canonical page: https://www.cloudopstoolkit.com/hcl-to-json-converter/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An expression becomes a string

JSON has no expression type, so a bare reference has to be wrapped and is then indistinguishable from literal text

```
resource "aws_s3_bucket" "logs" {
  bucket = var.bucket_name
}
```

Produces: `TF-JSON-EXPRESSIONS`

### A literal-only block

With no expressions the conversion is lossless, which is the case JSON syntax is good for

```
resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
  versioning = true
}
```

Produces: `TF-JSON-EQUIVALENT`

## Common mistakes

### Converting a hand-written module to JSON to make it machine-editable

**Why it goes wrong.** Every expression becomes a string, so the file gets harder to read and no easier to edit correctly. The information about which strings are expressions is gone.

**Instead.** Keep HCL for anything a human maintains. Use JSON syntax only for files a program generates from scratch.

### Naming the output .tf

**Why it goes wrong.** Terraform picks the parser from the extension, so JSON in a .tf file is a syntax error rather than an alternative syntax.

**Instead.** Name it .tf.json.

### Assuming a round trip is safe

**Why it goes wrong.** HCL to JSON and back cannot recover which strings were expressions, so a bare reference and a literal string containing the same text collapse into one representation.

**Instead.** Treat the conversion as one-way. Keep the HCL as the source of truth.

## Others in Terraform

- [Terraform tfvars to JSON Converter](https://www.cloudopstoolkit.com/tfvars-to-json-converter.md): Convert a .tfvars file to terraform.tfvars.json. The JSON form is loaded after the HCL form, so leaving both in place changes which values apply.
- [Terraform Plan JSON Viewer](https://www.cloudopstoolkit.com/terraform-plan-json-viewer.md): Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
