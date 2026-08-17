# Terraform Validator & Formatter

> Does it parse, and is it formatted?. Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.

- Canonical page: https://www.cloudopstoolkit.com/terraform-scanner/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### SSH open to the world

0.0.0.0/0 on port 22, found before it reaches an apply

```
resource "aws_security_group_rule" "all" {
  type = "ingress"
  cidr_blocks = ["0.0.0.0/0"]
  from_port = 22
  to_port = 22
}
```

Produces: `AWS_SG_SENSITIVE_PORT_OPEN`

### Formatting drift

What terraform fmt would change, without running terraform

```
resource "aws_s3_bucket" "logs" {
  bucket   = "my-logs"
  acl = "private"
}
```

Produces: `TF_FMT_ALIGN`

## Common mistakes

### Opening a management port to 0.0.0.0/0 temporarily

**Why it goes wrong.** Temporary rules outlive the reason for them, and scanners find port 22 within minutes of it opening.

**Instead.** Use a bastion or SSM Session Manager. If a rule must be temporary, give it an expiry in the ticket and a follow-up.

### Putting credentials in a provider block

**Why it goes wrong.** They end up in version control and in state. Terraform state stores them in plain text regardless of where they came from.

**Instead.** Use the provider's own credential chain: environment, profile or instance role.

### Treating terraform validate as a security check

**Why it goes wrong.** It checks syntax and internal consistency. It has no opinion about whether a bucket is public.

**Instead.** Run a security scanner as a separate step. This page does the same rules without installing one.

## Others in Terraform

- [Terraform Module Source Validator](https://www.cloudopstoolkit.com/terraform-module-source-validator.md): Check Terraform module sources for the pinning mistakes that let a module change under you: version on a git source, a branch ref, or no constraint at all.
- [Terraform Naming Convention Validator](https://www.cloudopstoolkit.com/terraform-naming-convention-validator.md): Check Terraform resource, variable and output names for the hyphen that breaks every reference, duplicates across files, and names that repeat their own type.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
