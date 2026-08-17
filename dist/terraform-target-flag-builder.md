# Terraform target Flag Builder

> And why to stop using it. Build quoted terraform -target and -replace flags from a list of addresses, with the reason Terraform calls targeting an escape hatch.

- Canonical page: https://www.cloudopstoolkit.com/terraform-target-flag-builder/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A single resource

The commands come out quoted, and the untargeted plan afterwards is part of the output

```
aws_instance.web
```

Produces: `TF_TARGET_ESCAPE_HATCH`

### A whole module

Targets everything the module declares, which is rarely what narrowing meant

```
module.vpc
```

Produces: `TF_TARGET_WHOLE_MODULE`

### Six addresses

A sign the root module holds things with unrelated lifecycles

```
aws_instance.a
aws_instance.b
aws_instance.c
aws_instance.d
aws_instance.e
aws_instance.f
```

Produces: `TF_TARGET_TOO_MANY`

## Common mistakes

### Using -target as part of a normal workflow

**Why it goes wrong.** Every targeted apply leaves the unnamed resources unreconciled, so drift accumulates invisibly and surfaces later as a large, surprising plan.

**Instead.** Use it to break a deadlock or recover from a failed apply, then run an untargeted plan and read it.

### Using -target plus taint to recreate a resource

**Why it goes wrong.** That marks state and hides the rest of the plan. -replace does the same job with a full plan you can review first.

**Instead.** Use terraform apply -replace='ADDRESS'.

### Targeting a module to narrow a plan

**Why it goes wrong.** A module address includes every resource inside it and their dependencies, which for most modules is not narrow at all.

**Instead.** Target the specific resource: module.vpc.aws_subnet.private.

## Others in Terraform

- [Terraform state mv Command Builder](https://www.cloudopstoolkit.com/terraform-state-mv-builder.md): Build terraform state mv commands with correct shell quoting, plus the backup command to run first, because state mv takes effect immediately.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.
- [Terraform check and precondition Generator](https://www.cloudopstoolkit.com/terraform-check-block-generator.md): Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.
- [Terraform variables.tf Generator](https://www.cloudopstoolkit.com/terraform-variables-generator.md): Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
