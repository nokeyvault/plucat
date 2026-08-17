# Terraform Resource Count Calculator

> How many objects, not how many blocks. Work out how many instances Terraform count and for_each expressions actually create, and catch the ones that expand to zero.

- Canonical page: https://www.cloudopstoolkit.com/terraform-resource-count-calculator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two blocks, five objects

The count that matters is the instances, not the blocks in the file

```
zones = ["a", "b", "c"]

resource "aws_subnet" "private" {
  for_each = toset(zones)
}

resource "aws_instance" "web" {
  count = 2
}
```

Produces: `undefined`

### A variable that came through false

Plans as a destroy of everything that exists, and looks like a deliberate removal

```
enabled = false

resource "aws_instance" "bastion" {
  count = enabled ? 1 : 0
}
```

Produces: `TF_EXPANSION_ZERO`

### for_each on a string

Terraform needs a map or a set: a list has positions, which is what for_each avoids

```
resource "aws_subnet" "private" {
  for_each = "a-string"
}
```

Produces: `TF_EXPANSION_FOREACH_TYPE`

## Common mistakes

### Raising -parallelism to speed up a large apply

**Why it goes wrong.** The bottleneck is usually the provider's API rate limit rather than Terraform. More concurrency produces throttling and retries, which is slower.

**Instead.** Check the provider's limits first. If the apply is genuinely too big, split the state instead.

### Passing a list to for_each

**Why it goes wrong.** A list has positions, not keys, and for_each exists to avoid positions. Terraform refuses rather than converting.

**Instead.** Wrap it in toset(), and check the count afterwards because toset drops duplicates.

### Letting a variable arrive empty in CI

**Why it goes wrong.** An empty collection means zero instances, which plans as a destroy of everything that exists. It looks identical to a deliberate removal.

**Instead.** Add a validation block on the variable, and read the destroy count in every plan before approving it.

## Others in Terraform

- [Terraform count to for_each Converter](https://www.cloudopstoolkit.com/terraform-count-to-foreach.md): Convert Terraform count to for_each and get the moved blocks the change needs, so the refactor does not destroy every existing instance.
- [Terraform Resource Address Parser](https://www.cloudopstoolkit.com/terraform-resource-address-parser.md): Break a Terraform resource address into its parts, and find the two things that break CLI commands: an attribute on the end and unquoted brackets.
- [Terraform cidrsubnet Calculator](https://www.cloudopstoolkit.com/terraform-cidrsubnet-calculator.md): Resolve cidrsubnet, cidrhost and cidrnetmask exactly, and catch the mistake that breaks every plan: newbits is added to the prefix, not the prefix you want.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
