# Terraform Version Constraint Parser

> What ~> actually allows. Spell out what a Terraform version constraint allows. ~> 1.2 and ~> 1.2.0 permit different things, and this shows the range for each.

- Canonical page: https://www.cloudopstoolkit.com/terraform-version-constraint-parser/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A minor-freedom constraint

Two components, so the minor may move and the next major cannot arrive

```
"~> 5.0"
```

Produces: `TF_VER_PESSIMISTIC_MINOR`

### No upper bound

Satisfied by any future major, so a breaking release can land with no change from you

```
">= 1.5.0"
```

Produces: `TF_VER_NO_UPPER`

### A set nothing satisfies

Init fails every run, and the message sounds like a missing version in the registry

```
">= 2.0.0, < 1.0.0"
```

Produces: `TF_VER_IMPOSSIBLE`

## Common mistakes

### Writing ~> 5.2.0 when you meant to allow minor releases

**Why it goes wrong.** Three components pins the minor. 5.3.0 is excluded, so a minor release with a fix you want never arrives and the constraint looks like it should allow it.

**Instead.** Write ~> 5.2 for minor freedom, and ~> 5.2.0 only when you genuinely want patches only.

### Leaving a provider constraint open-ended

**Why it goes wrong.** A major release can remove arguments, and with no upper bound the next init picks it up. Nothing in your repository changed, so the break is not attributable to any commit.

**Instead.** Use ~> with two components. It allows everything useful and excludes the next major.

### Pinning a provider to an exact patch version

**Why it goes wrong.** The lock file already records the exact version, so the constraint adds nothing except blocking provider bug fixes.

**Instead.** Constrain with ~> and let .terraform.lock.hcl hold the exact version. Commit the lock file.

## Others in Terraform

- [Terraform Resource Address Parser](https://www.cloudopstoolkit.com/terraform-resource-address-parser.md): Break a Terraform resource address into its parts, and find the two things that break CLI commands: an attribute on the end and unquoted brackets.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
