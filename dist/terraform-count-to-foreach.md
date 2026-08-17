# Terraform count to for_each Converter

> With the moved blocks it needs. Convert Terraform count to for_each and get the moved blocks the change needs, so the refactor does not destroy every existing instance.

- Canonical page: https://www.cloudopstoolkit.com/terraform-count-to-foreach/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A count over a list of zones

Converts, and every instance address changes, so moved blocks are required

```
resource "aws_subnet" "private" {
  count             = length(var.availability_zones)
  availability_zone = var.availability_zones[count.index]
}
```

Produces: `TF_REFACTOR_STATE_MOVES`

### A conditional count

Deliberately not converted: this is the one count that beats for_each

```
resource "aws_instance" "bastion" {
  count         = var.enable_bastion ? 1 : 0
  instance_type = "t3.micro"
}
```

Produces: `TF_REFACTOR_CONDITIONAL_COUNT`

### A bare number

Nothing to key by, so converting would mean inventing keys that carry no information

```
resource "aws_instance" "web" {
  count = 3
}
```

Produces: `TF_REFACTOR_NO_COLLECTION`

## Common mistakes

### Converting count to for_each and applying without moved blocks

**Why it goes wrong.** Every instance address changes, so Terraform destroys all the existing instances and creates replacements. The plan shows it and it is easy to approve while thinking of the change as a refactor.

**Instead.** Write one moved block per instance, then plan and confirm zero changes. If the plan shows destroys, stop: the moved blocks are wrong.

### Converting a conditional count

**Why it goes wrong.** count = condition ? 1 : 0 becomes a set that is empty or has one member, which is more code, less readable, and adds a key nobody uses.

**Instead.** Leave it as a count. That is the case count is genuinely better at.

### Wrapping a list of objects in toset

**Why it goes wrong.** A set of objects cannot be keyed usefully, and duplicates collapse silently, so you get fewer resources than the count produced with nothing to say why.

**Instead.** Build the map explicitly: for_each = { for item in var.items : item.name => item }.

## Others in Terraform

- [Terraform Resource Count Calculator](https://www.cloudopstoolkit.com/terraform-resource-count-calculator.md): Work out how many instances Terraform count and for_each expressions actually create, and catch the ones that expand to zero.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
