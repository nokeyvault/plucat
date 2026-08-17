# jq Filter Tester

> A filter is a stream, not a value. Run a jq filter against JSON in your browser. Verified against real jq, with anything outside the supported subset reported rather than ignored.

- Canonical page: https://www.cloudopstoolkit.com/jq-filter-tester/
- Category: Data formats
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A stream, not an array

Three separate results, printed one per line. Every downstream filter runs once per result, which is why piping into a function applies it per item.

```
filter: .items[] | .name
{
    "items": [
    { "name": "alpha", "active": true },
    { "name": "beta", "active": false },
    { "name": "gamma", "active": true }
  ]
}
```

Produces: `JQ-STREAM`

### select matching nothing

An empty stream rather than an error. A filter that matches nothing and a filter that is wrong produce identical output, which is why an empty result is ambiguous.

```
filter: .items[] | select(.qty > 1000)
{
    "items": [
    { "name": "alpha", "qty": 3 },
    { "name": "beta", "qty": 10 }
  ]
}
```

Produces: `JQ-EMPTY-STREAM`

### A misspelled key is null, not an error

A path that does not exist evaluates to null and a chain through it stays null. Nothing distinguishes a typo from a genuinely absent value.

```
filter: .meta.regoin
{
    "meta": { "region": "eu-west-1" }
}
```

Produces: `JQ-NULL-RESULT`

### Real jq that this tester does not implement

reduce is a jq construct outside the supported subset. It is reported by name rather than ignored, because a playground that silently skips a construct gives an answer that looks right and is not.

```
filter: reduce .items[] as $x (0; . + $x.qty)
{
    "items": [ { "qty": 3 }, { "qty": 10 } ]
}
```

Produces: `JQ-SUBSET`

## Common mistakes

### Expecting `.[]` to give you an array

**Why it goes wrong.** A jq filter emits a STREAM. `.items[] | .name` produces three separate results, and every downstream filter runs once per result rather than once on the collection.

**Instead.** Wrap the whole filter in `[ ... ]` to collect the stream into one array.

### Reading an empty output as a broken filter

**Why it goes wrong.** `select()` emits nothing when its condition is false, and that is not an error. A filter that matches nothing and a filter that is wrong produce identical output.

**Instead.** Build it left to right, and wrap in `[ ... ]` so an empty result shows as `[]` rather than as nothing.

### Trusting that a path with no error is a path that exists

**Why it goes wrong.** `.foo` on an object without `foo` is `null`, and a chain through it stays `null`. A misspelled key and a genuinely absent value are indistinguishable.

**Instead.** Use `has("key")` to tell them apart, and `keys` to see what the object actually contains.

### Assuming a filter that works on one document works on the next

**Why it goes wrong.** `.foo` on `null` is fine and on a number is fatal, so the same filter is silent on missing data and errors on data of the wrong shape.

**Instead.** Add `?` for an optional access, or filter by type first: `.items[] | objects | .name`.

### Building an object from a stream and expecting one object

**Why it goes wrong.** Object construction is a cartesian product over its values. `{n: .items[].name}` produces one object per name, not one object holding all of them.

**Instead.** Collect first: `{names: [.items[].name]}`.

## Others in Data formats

- [JSON Validator & Formatter](https://www.cloudopstoolkit.com/json-validator.md): Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment.
- [YAML Validator](https://www.cloudopstoolkit.com/yaml-validator.md): Validate any YAML and get the exact position of a syntax error in plain language.
- [YAML to JSON Converter](https://www.cloudopstoolkit.com/yaml-json-converter.md): Convert YAML to JSON or back, with the direction detected automatically and key order preserved.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
