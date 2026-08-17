# JSON Validator & Formatter

> Valid? And where exactly is it wrong?. Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment.

- Canonical page: https://www.cloudopstoolkit.com/json-validator/
- Category: Data formats
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A duplicate key

Valid JSON that silently keeps only the last value, which no parser warns about

```
{"a": 1, "a": 2}
```

Produces: `JSON_DUPLICATE_KEY`

### A trailing comma

The error located to a line and column rather than reported generally

```
{"a": 1,}
```

Produces: `undefined`

## Common mistakes

### Assuming a duplicate key is an error

**Why it goes wrong.** It is valid JSON. Parsers keep the last value silently, so a config with a key written twice uses the second and the first looks authoritative.

**Instead.** Check for duplicates explicitly. No parser will tell you.

### Writing a trailing comma

**Why it goes wrong.** JSON does not allow it, unlike JavaScript. It is the most common hand-editing error and the message is usually about an unexpected token.

**Instead.** Use JSON5 or YAML if you want trailing commas, and keep strict JSON for interchange.

### Relying on key order

**Why it goes wrong.** Objects are unordered by specification. Most parsers preserve insertion order in practice, but nothing guarantees it across languages.

**Instead.** Use an array if order is meaningful.

## Others in Data formats

- [YAML Validator](https://www.cloudopstoolkit.com/yaml-validator.md): Validate any YAML and get the exact position of a syntax error in plain language.
- [YAML to JSON Converter](https://www.cloudopstoolkit.com/yaml-json-converter.md): Convert YAML to JSON or back, with the direction detected automatically and key order preserved.
- [jq Filter Tester](https://www.cloudopstoolkit.com/jq-filter-tester.md): Run a jq filter against JSON in your browser. Verified against real jq, with anything outside the supported subset reported rather than ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
