# Terraform Function Tester and HCL Console

> terraform console, in a tab. Evaluate Terraform expressions and built-in functions in your browser. No init, no state, no provider, and nothing leaves the page.

- Canonical page: https://www.cloudopstoolkit.com/terraform-function-tester/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Building names from a list

The bindings above are used below, exactly like a locals block

```
zones = ["eu-west-1a", "eu-west-1b"]
prefix = "app"

[for z in zones : "${prefix}-${z}"]
```

Produces: `undefined`

### Concatenating with +

The commonest expression mistake, and Terraform's own error does not mention strings

```
a = "hello"
b = "world"

a + b
```

Produces: `TF_EXPR_FAILED`

### A function that reads the clock

Refused by name rather than approximated, because a wrong answer would be believed

```
timestamp()
```

Produces: `TF_EXPR_REFUSED_FUNCTION`

## Common mistakes

### Using + to join two strings

**Why it goes wrong.** Terraform has no concatenation operator, so this is an error about types rather than about strings. Almost every other language does it the other way round.

**Instead.** Use an interpolation: "${a}${b}". For several parts, join("", [a, b]) reads better than a chain.

### Assuming a map keeps the order you wrote it in

**Why it goes wrong.** keys(), values() and a for expression over a map all use sorted key order. The output will not match the input order, which looks like a bug and is a deliberate choice for plan stability.

**Instead.** If order matters, use a list. If you need both, keep the list and build the map from it.

### Reaching for timestamp() or uuid() in configuration

**Why it goes wrong.** Both return a different value on every evaluation, so every plan shows a change. Terraform's own documentation warns against them for this reason.

**Instead.** Use a fixed value, or a resource whose provider generates one once and records it in state, such as random_id.

## Others in Terraform

- [Terraform for Expression Tester](https://www.cloudopstoolkit.com/terraform-for-expression-tester.md): Test a Terraform for expression against real data and find the duplicate keys that silently drop elements when it feeds a for_each.
- [Terraform Interpolation Tester](https://www.cloudopstoolkit.com/terraform-interpolation-tester.md): Test Terraform string interpolation and see what each part converts to, including the null that silently renders as nothing.
- [Terraform templatefile Tester](https://www.cloudopstoolkit.com/terraform-templatefile-tester.md): Render a Terraform template with its variables, including the if and for directives, and find the shell syntax that collides with interpolation.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
