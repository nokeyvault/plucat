# Terraform Interpolation Tester

> null becomes an empty string. Test Terraform string interpolation and see what each part converts to, including the null that silently renders as nothing.

- Canonical page: https://www.cloudopstoolkit.com/terraform-interpolation-tester/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A null in the middle

Renders as nothing, so the result looks valid and is missing a piece

```
name = "web"
suffix = null

"${name}-${suffix}"
```

Produces: `TF_INTERP_NULL_IS_EMPTY`

### A whole-string interpolation

The quotes are doing nothing but converting the result to a string

```
count = 3

"${count}"
```

Produces: `TF_INTERP_REDUNDANT`

### Joining with +

Arithmetic only, and the error message does not mention strings

```
a = "hello"
b = "world"

a + b
```

Produces: `TF_INTERP_NO_CONCAT`

## Common mistakes

### Interpolating a value that can be null

**Why it goes wrong.** It renders as an empty string, so the result is a valid-looking value that is quietly missing a piece. Nothing errors and nothing warns.

**Instead.** Guard it: "${x == null ? "default" : x}", or use coalesce(x, "default").

### Writing "${var.thing}" when the whole value is the expression

**Why it goes wrong.** The quotes convert the result to a string, so a number or a list stops being one and the type error appears somewhere else entirely.

**Instead.** Write var.thing bare.

### Putting a shell script with ${ } into a Terraform string

**Why it goes wrong.** Terraform tries to resolve every ${ } as an expression and fails on names that belong to the shell.

**Instead.** Escape them as ${ }, or move the script to a file and use templatefile with an explicit map.

## Others in Terraform

- [Terraform Function Tester and HCL Console](https://www.cloudopstoolkit.com/terraform-function-tester.md): Evaluate Terraform expressions and built-in functions in your browser. No init, no state, no provider, and nothing leaves the page.
- [Terraform for Expression Tester](https://www.cloudopstoolkit.com/terraform-for-expression-tester.md): Test a Terraform for expression against real data and find the duplicate keys that silently drop elements when it feeds a for_each.
- [Terraform templatefile Tester](https://www.cloudopstoolkit.com/terraform-templatefile-tester.md): Render a Terraform template with its variables, including the if and for directives, and find the shell syntax that collides with interpolation.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
