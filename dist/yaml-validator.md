# YAML Validator

> The line, the column, and the reason. Validate any YAML and get the exact position of a syntax error in plain language.

- Canonical page: https://www.cloudopstoolkit.com/yaml-validator/
- Category: Data formats
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The Norway problem

Unquoted yes and NO become booleans, and a version number loses precision

```
on: yes
version: 1.0
country: NO
```

Produces: `YAML_IMPLICIT_BOOLEAN`

### Inconsistent indentation

A list indented two ways, which parses as something other than it looks like

```
a: 1
b:
 - x
  - y
```

Produces: `YAML_INDENT_STEP`

## Common mistakes

### Leaving yes, no, on and off unquoted

**Why it goes wrong.** YAML 1.1 reads them as booleans, so country: NO becomes false. This is the Norway problem and it is still live in most parsers.

**Instead.** Quote any string that could be read as a boolean.

### Writing a version as an unquoted number

**Why it goes wrong.** 1.0 becomes the number 1 and 1.10 becomes 1.1. Version numbers are strings.

**Instead.** Quote them.

### Mixing tabs and spaces

**Why it goes wrong.** YAML forbids tabs for indentation entirely, and the parse error is often reported on a later line.

**Instead.** Spaces only. Configure the editor to convert.

## Others in Data formats

- [JSON Validator & Formatter](https://www.cloudopstoolkit.com/json-validator.md): Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment.
- [YAML to JSON Converter](https://www.cloudopstoolkit.com/yaml-json-converter.md): Convert YAML to JSON or back, with the direction detected automatically and key order preserved.
- [jq Filter Tester](https://www.cloudopstoolkit.com/jq-filter-tester.md): Run a jq filter against JSON in your browser. Verified against real jq, with anything outside the supported subset reported rather than ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
