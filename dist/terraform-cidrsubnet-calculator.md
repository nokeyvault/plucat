# Terraform cidrsubnet Calculator

> newbits is added, not the target. Resolve cidrsubnet, cidrhost and cidrnetmask exactly, and catch the mistake that breaks every plan: newbits is added to the prefix, not the prefix you want.

- Canonical page: https://www.cloudopstoolkit.com/terraform-cidrsubnet-calculator/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### newbits read as the target prefix

16 plus 24 is 40, so the plan fails and the error is about the extension rather than the argument

```
cidrsubnet("10.0.0.0/16", 24, 1)
```

Produces: `TF_CIDR_NEWBITS_RELATIVE`

### A netnum past the end

Two newbits gives four subnets, so netnum 4 does not exist

```
cidrsubnet("10.0.0.0/16", 2, 4)
```

Produces: `TF_CIDR_NETNUM_RANGE`

### Two calls that overlap

Different newbits off one prefix, so netnum means a different step in each

```
cidrsubnet("10.0.0.0/16", 8, 1)
cidrsubnet("10.0.0.0/16", 4, 0)
```

Produces: `TF_CIDR_OVERLAP`

## Common mistakes

### Passing the wanted prefix length as newbits

**Why it goes wrong.** newbits is added to the prefix you gave. From a /16, newbits 24 asks for a /40 and the error is about the extension being too large rather than about the argument meaning.

**Instead.** Subtract: for a /24 out of a /16, newbits is 8.

### Using different newbits for subnets off the same prefix

**Why it goes wrong.** netnum steps by a different size for each newbits value, so two calls that look unrelated produce overlapping ranges and the create fails.

**Instead.** Pick one newbits for the whole prefix and give each subnet a distinct netnum.

### Sizing subnets from the RFC address count

**Why it goes wrong.** AWS reserves five addresses in every subnet regardless of size, so a /28 gives 11 usable rather than 16.

**Instead.** Subtract five when planning, and remember /28 is the smallest subnet AWS will create.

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
