# Terraform for Expression Tester

> Where do the keys collide?. Test a Terraform for expression against real data and find the duplicate keys that silently drop elements when it feeds a for_each.

- Canonical page: https://www.cloudopstoolkit.com/terraform-for-expression-tester/
- Category: Terraform
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A key collision

Two users share a first name, and the expression only fails once the data contains one

```
users = ["alice.smith", "bob.jones", "alice.chen"]

{ for u in users : split(".", u)[0] => u }
```

Produces: `TF_FOR_DUPLICATE_KEY`

### The same expression with grouping

Collisions become lists, which changes the value type for whatever consumes it

```
users = ["alice.smith", "bob.jones", "alice.chen"]

{ for u in users : split(".", u)[0] => u... }
```

Produces: `TF_FOR_SHRANK`

### A map result

Every key here becomes part of a resource address if this feeds a for_each

```
items = ["a", "b"]

{ for i in items : i => upper(i) }
```

Produces: `TF_FOR_MAP_KEYS_ARE_ADDRESSES`

## Common mistakes

### Keying a for_each map by something not guaranteed unique

**Why it goes wrong.** Two elements produce the same key and Terraform stops, or with the grouping symbol they silently merge. Either way it appears the first time the data collides, long after the code was written.

**Instead.** Key by something unique by construction, such as an id, or add ... and handle the list.

### Using a list index as a for_each key

**Why it goes wrong.** The key is part of the resource address, so a change in list order renames every resource after the change, which Terraform reads as destroy and create.

**Instead.** Key by a stable attribute of the element itself.

### Expecting a for expression over a map to keep insertion order

**Why it goes wrong.** Map iteration is by sorted key, so a list built from a map comes out sorted rather than in the order you wrote it.

**Instead.** Build the list directly if the order is meaningful.

## Others in Terraform

- [Terraform Function Tester and HCL Console](https://www.cloudopstoolkit.com/terraform-function-tester.md): Evaluate Terraform expressions and built-in functions in your browser. No init, no state, no provider, and nothing leaves the page.
- [Terraform Interpolation Tester](https://www.cloudopstoolkit.com/terraform-interpolation-tester.md): Test Terraform string interpolation and see what each part converts to, including the null that silently renders as nothing.
- [Terraform templatefile Tester](https://www.cloudopstoolkit.com/terraform-templatefile-tester.md): Render a Terraform template with its variables, including the if and for directives, and find the shell syntax that collides with interpolation.
- [Terraform Validator & Formatter](https://www.cloudopstoolkit.com/terraform-scanner.md): Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.
- [Terraform dynamic Block Generator](https://www.cloudopstoolkit.com/terraform-dynamic-block-generator.md): Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
