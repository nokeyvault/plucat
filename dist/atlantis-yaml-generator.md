# Terraform Atlantis YAML Generator

> when_modified misses your modules. Generate an atlantis.yaml for Terraform projects, with the when_modified paths that shared modules need or a module change plans nothing.

- Canonical page: https://www.cloudopstoolkit.com/atlantis-yaml-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two environments

The generated file names the module paths, because the default would not plan them

```
environments/prod
environments/staging
```

Produces: `TF_ATLANTIS_WHEN_MODIFIED_RELATIVE`

### One directory, two workspaces

A project is a directory and a workspace together, and the workspace has to exist

```
infra prod
infra staging
```

Produces: `TF_ATLANTIS_WORKSPACE_STATE`

### The same project twice

Two plans against one state, serialised behind the same lock

```
environments/prod
environments/prod
```

Produces: `TF_ATLANTIS_DUPLICATE_PROJECT`

## Common mistakes

### Leaving when_modified at its default with shared modules

**Why it goes wrong.** The paths are relative to the project directory, so a change to a module outside it triggers no plan. The pull request shows nothing and looks safe.

**Instead.** List the module paths explicitly, then test it by changing a module and confirming a plan appears.

### Putting atlantis.yaml inside each project directory

**Why it goes wrong.** Atlantis reads one repo-level file, from the repository root. Copies elsewhere are ignored without complaint.

**Instead.** Keep one atlantis.yaml at the root.

### Adding apply_requirements without checking the server config

**Why it goes wrong.** The server decides what a repository may override, and an unpermitted key makes Atlantis reject the entire file rather than that setting.

**Instead.** Confirm the server-side repos.yaml allows it, or set the requirement server-side instead.

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.
- [Terraform moved Block Generator](https://www.cloudopstoolkit.com/terraform-moved-block-generator.md): Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.
- [Terraform outputs.tf Generator](https://www.cloudopstoolkit.com/terraform-outputs-generator.md): Generate outputs.tf from Terraform resource blocks, with the resources whose outputs need sensitive = true called out first.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
