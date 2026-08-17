# Terraform Module Source Validator

> version only works for the registry. Check Terraform module sources for the pinning mistakes that let a module change under you: version on a git source, a branch ref, or no constraint at all.

- Canonical page: https://www.cloudopstoolkit.com/terraform-module-source-validator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### version on a git source

version is registry-only, and deleting it to fix the error leaves the module completely unpinned

```
module "vpc" {
  source  = "git::https://github.com/org/tf-vpc.git"
  version = "1.2.3"
}
```

Produces: `TF-MOD-VERSION-IGNORED`

### A git source with no ref

Terraform clones the default branch, so the module changes whenever somebody merges

```
module "vpc" {
  source = "git::https://github.com/org/tf-vpc.git"
}
```

Produces: `TF-MOD-GIT-UNPINNED`

## Common mistakes

### Writing version alongside a git source

**Why it goes wrong.** version is registry-only. Terraform errors, and the reflex fix is deleting the version line, which leaves the module tracking a branch with no pin at all.

**Instead.** Pin in the source: append ?ref=v1.2.3 for a tag, or a full commit sha for something that cannot move.

### Assuming the lock file pins modules

**Why it goes wrong.** .terraform.lock.hcl records providers only. Two inits weeks apart can fetch different module code with nothing in version control to show it.

**Instead.** Add a version constraint on every registry module and a ref on every git module. There is no lock file to fall back on.

### Interpolating the source address

**Why it goes wrong.** source is resolved before variables exist, so it must be a literal. The error Terraform gives names variables rather than the source line, which sends people looking in the wrong place.

**Instead.** Use separate module blocks with count or for_each rather than one dynamic source.

## Others in Terraform

- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform Naming Convention Validator](https://www.cloudopstoolkit.com/terraform-naming-convention-validator.md): Check Terraform resource, variable and output names for the hyphen that breaks every reference, duplicates across files, and names that repeat their own type.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
