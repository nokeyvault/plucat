# Terraform templatefile Tester

> Render it before you apply it. Render a Terraform template with its variables, including the if and for directives, and find the shell syntax that collides with interpolation.

- Canonical page: https://www.cloudopstoolkit.com/terraform-templatefile-tester/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A server list

The ~ markers keep the output tight, which is what makes it a usable config file

```
ips = ["10.0.0.1", "10.0.0.2"]
port = 8080
---
%{ for ip in ips ~}
server ${ip}:${port}
%{ endfor ~}
```

Produces: `undefined`

### A shell variable in a script

Terraform tries to resolve it and fails before the file is ever written

```
user = "app"
---
#!/bin/sh
export HOME=${HOME}
useradd ${user}
```

Produces: `TF_TPL_SHELL_COLLISION`

### A for with no trim markers

Every iteration emits the directive's own newline as a blank line

```
names = ["a", "b"]
---
%{ for n in names }
- ${n}
%{ endfor }
```

Produces: `TF_TPL_NO_TRIM`

## Common mistakes

### Referring to var.something inside a template

**Why it goes wrong.** A template's scope is exactly the map passed to templatefile. Variables and locals from the configuration do not exist inside it.

**Instead.** Pass what the template needs explicitly: templatefile(path, { name = var.name }).

### Putting a shell script in a template without escaping

**Why it goes wrong.** Every ${ } in the script is read as a template expression, so the render fails on names that belong to the shell.

**Instead.** Write ${VAR} for anything the shell should expand, and pass only what Terraform should fill in.

### Omitting the ~ on a for directive

**Why it goes wrong.** The newline after the directive is emitted on every iteration, which puts a blank line between every entry and breaks any format that cares.

**Instead.** Write %{ for x in xs ~} and %{ endfor ~}.

## Others in Terraform

- [Terraform Function Tester and HCL Console](https://www.cloudopstoolkit.com/terraform-function-tester.md): Evaluate Terraform expressions and built-in functions in your browser. No init, no state, no provider, and nothing leaves the page.
- [Terraform for Expression Tester](https://www.cloudopstoolkit.com/terraform-for-expression-tester.md): Test a Terraform for expression against real data and find the duplicate keys that silently drop elements when it feeds a for_each.
- [Terraform Interpolation Tester](https://www.cloudopstoolkit.com/terraform-interpolation-tester.md): Test Terraform string interpolation and see what each part converts to, including the null that silently renders as nothing.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
