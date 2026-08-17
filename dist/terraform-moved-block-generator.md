# Terraform moved Block Generator

> Rename without destroying. Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.

- Canonical page: https://www.cloudopstoolkit.com/terraform-moved-block-generator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A rename between two types

Terraform rejects it: the stored attributes belong to the old schema

```
aws_instance.a -> aws_db_instance.a
```

Produces: `TF_MOVED_TYPE_CHANGE`

### Two resources swapping names

A cycle has no end state, so it needs a temporary name and two applies

```
aws_instance.a -> aws_instance.b
aws_instance.b -> aws_instance.a
```

Produces: `TF_MOVED_CYCLE`

### A module rename with the resources listed too

The module move already covers them, so the extra lines only hide it

```
module.old -> module.new
module.old.aws_instance.web -> module.new.aws_instance.web
```

Produces: `TF_MOVED_REDUNDANT_INSIDE_MODULE`

## Common mistakes

### Removing the moved blocks in the commit after the rename

**Why it goes wrong.** Any environment that has not applied yet still has the old address. Its next apply sees an object with no matching configuration and destroys it.

**Instead.** Keep them until every workspace and environment has applied once. Leaving them permanently costs nothing but reading.

### Using a moved block to change a resource's type

**Why it goes wrong.** The attributes in state belong to the old schema. Terraform rejects the move rather than attempting a conversion.

**Instead.** Remove the old resource from state and import the object as the new type.

### Writing one moved block per resource when renaming a module

**Why it goes wrong.** The module-level move already covers everything inside it, so the extra blocks do nothing and hide the single line that matters in the diff.

**Instead.** Write moved from module.old to module.new and delete the rest.

## Others in Terraform

- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform Provider Block Generator](https://www.cloudopstoolkit.com/terraform-provider-block-generator.md): Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.
- [Terraform Import Block Generator](https://www.cloudopstoolkit.com/terraform-import-block-generator.md): Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
