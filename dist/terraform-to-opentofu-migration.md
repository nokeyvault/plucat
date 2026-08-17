# Terraform to OpenTofu Migration Checker

> The state is the part to watch. Check what a Terraform configuration needs before moving to OpenTofu: the state format at the 1.5 fork point, the lock file, and the cloud block.

- Canonical page: https://www.cloudopstoolkit.com/terraform-to-opentofu-migration/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A constraint allowing Terraform 1.6

Past the fork point, so state may not come back

```
terraform {
  required_version = ">= 1.6.0"
}
```

Produces: `TOFU_STATE_MAY_NOT_RETURN`

### An HCP Terraform workspace

The one thing that does not port, and it decides the shape of the whole migration

```
terraform {
  cloud {
    organization = "acme"
    workspaces {
      name = "prod"
    }
  }
}
```

Produces: `TOFU_CLOUD_BLOCK`

### A configuration pinned at 1.5

At the fork point, so state moves both ways while you decide

```
terraform {
  required_version = "~> 1.5.0"

  backend "s3" {
    bucket = "my-state"
  }
}
```

Produces: `TOFU_STATE_COMPATIBLE`

## Common mistakes

### Migrating without copying state first

**Why it goes wrong.** State written by Terraform 1.6 or later may not be readable by OpenTofu, and once OpenTofu writes it, Terraform may refuse it. There is no downgrade path.

**Instead.** Run terraform state pull > before-tofu.tfstate and keep it. It is the only way back.

### Keeping the old lock file

**Why it goes wrong.** Its entries are keyed by registry.terraform.io, and OpenTofu resolves unqualified providers against its own registry, so the entries do not match what it installs.

**Instead.** Delete it, run tofu init, then tofu providers lock with a -platform flag per platform, and commit the result.

### Treating a cloud block as something to fix later

**Why it goes wrong.** It is the HCP Terraform integration, so state and runs both live there. It is not a line to edit, it is where the whole migration is decided.

**Instead.** Move to a standard backend first, as its own migration, then change tools.

## Others in Terraform

- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform Unused Declaration Linter](https://www.cloudopstoolkit.com/terraform-linter.md): Find Terraform variables, locals and data sources that are declared and never used, plus references with no declaration behind them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
