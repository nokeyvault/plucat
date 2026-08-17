# Terraform outputs.tf Generator

> Outputs are not sensitive by default. Generate outputs.tf from Terraform resource blocks, with the resources whose outputs need sensitive = true called out first.

- Canonical page: https://www.cloudopstoolkit.com/terraform-outputs-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A database taking a password

Any output derived from this needs sensitive = true, because outputs print by default

```
resource "aws_db_instance" "main" {
  identifier = "main"
  password   = var.db_password
}
```

Produces: `TF_OUT_SENSITIVE_SOURCE`

### A resource with for_each

A map, not a single value, so the output has to preserve the keys

```
resource "aws_subnet" "private" {
  for_each = var.subnets
  vpc_id   = var.vpc_id
}
```

Produces: `TF_OUT_EXPANDED_RESOURCE`

## Common mistakes

### Outputting a password without marking it sensitive

**Why it goes wrong.** Terraform prints every output at the end of the apply and terraform output shows it on request. The CI log then holds it permanently.

**Instead.** Add sensitive = true, and consider not outputting it at all if the consumer can read it from a secret manager.

### Outputting everything a module creates

**Why it goes wrong.** Every output is part of the module's public interface, and removing one later is a breaking change for callers you cannot see.

**Instead.** Output what callers actually need. Add more when somebody asks.

### Referencing a for_each resource without a key

**Why it goes wrong.** The resource is a map, so a bare .id does not exist and the error names the resource rather than the collection type.

**Instead.** Use a for expression that preserves the keys: { for k, v in aws_subnet.private : k => v.id }.

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform Atlantis YAML Generator](https://www.cloudopstoolkit.com/atlantis-yaml-generator.md): Generate an atlantis.yaml for Terraform projects, with the when_modified paths that shared modules need or a module change plans nothing.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
