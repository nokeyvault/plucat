# Terraform Resource Address Parser

> Quote it before the shell eats it. Break a Terraform resource address into its parts, and find the two things that break CLI commands: an attribute on the end and unquoted brackets.

- Canonical page: https://www.cloudopstoolkit.com/terraform-resource-address-parser/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A for_each key inside a module

Two steps, a stable key, and brackets that need quoting on the command line

```
module.vpc.aws_subnet.private["eu-west-1a"]
```

Produces: `TF_ADDR_SHELL_QUOTING`

### An attribute on the end

Valid as an expression and rejected as an address, and the error names the resource

```
aws_instance.web.id
```

Produces: `TF_ADDR_ATTRIBUTE_SUFFIX`

### A count index

Positional, so removing an earlier element makes this address point somewhere else

```
aws_instance.web[0]
```

Produces: `TF_ADDR_COUNT_INDEX`

## Common mistakes

### Passing an address with an attribute on the end

**Why it goes wrong.** terraform state show aws_instance.web.id reports that no such resource is in state. The address is fine up to the attribute, so the error points at the wrong thing.

**Instead.** Drop everything after the resource name. Keep the attribute only inside expressions.

### Not quoting an address that contains brackets

**Why it goes wrong.** zsh fails on the glob before Terraform runs; bash silently strips the double quotes and hands Terraform a different address.

**Instead.** Always single-quote the whole address: terraform state rm 'module.a["k"]'.

### Reading a count index as a stable identity

**Why it goes wrong.** web[1] is the second element of a list, not a particular server. Removing web[0] renumbers everything, so the addresses now point at different objects.

**Instead.** Use for_each keyed by something meaningful when the collection can change in the middle.

## Others in Terraform

- [Terraform Resource Count Calculator](https://www.cloudopstoolkit.com/terraform-resource-count-calculator.md): Work out how many instances Terraform count and for_each expressions actually create, and catch the ones that expand to zero.
- [Terraform Version Constraint Parser](https://www.cloudopstoolkit.com/terraform-version-constraint-parser.md): Spell out what a Terraform version constraint allows. ~> 1.2 and ~> 1.2.0 permit different things, and this shows the range for each.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
