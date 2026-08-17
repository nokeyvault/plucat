# Terraform .gitignore Generator and Checker

> .terraform* eats the lock file. Check a Terraform .gitignore for the pattern that excludes .terraform.lock.hcl, plus the state, plan and tfvars files that must not be committed.

- Canonical page: https://www.cloudopstoolkit.com/terraform-gitignore-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The wildcard that eats the lock file

Matches .terraform.lock.hcl as well as the directory, so provider versions stop being pinned

```
.terraform*
*.tfstate
*.tfstate.*
*.tfvars
!terraform.tfvars.example
```

Produces: `TF_GITIGNORE_LOCK_EXCLUDED`

### State ignored, backups not

terraform.tfstate.backup holds the same secrets and *.tfstate does not match it

```
.terraform/
*.tfstate
*.tfplan
*.tfvars
```

Produces: `TF_GITIGNORE_NO_TFSTATE_BACKUP`

## Common mistakes

### Writing .terraform* instead of .terraform/

**Why it goes wrong.** The wildcard matches .terraform.lock.hcl as well as the directory, so the lock file is never committed and provider versions stop being pinned. Nothing reports it.

**Instead.** Use .terraform/ with the trailing slash, and commit .terraform.lock.hcl.

### Ignoring *.tfstate and not *.tfstate.*

**Why it goes wrong.** Terraform writes terraform.tfstate.backup next to the state, and the first pattern does not match it. The backup holds the same secrets.

**Instead.** Add both patterns, or use *.tfstate* to cover them together.

### Ignoring every tfvars file with nothing left as a template

**Why it goes wrong.** Safe, and it leaves each new contributor to reconstruct the variable list from variables.tf.

**Instead.** Keep the blanket ignore and add !terraform.tfvars.example with placeholder values in it.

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
