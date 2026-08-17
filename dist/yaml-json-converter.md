# YAML to JSON Converter

> Either direction, and what it costs. Convert YAML to JSON or back, with the direction detected automatically and key order preserved.

- Canonical page: https://www.cloudopstoolkit.com/yaml-json-converter/
- Category: Data formats
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A tab in the indentation

YAML forbids tabs for indentation, and the error is usually reported far from the tab

```
name: api
ports:
	- 80
```

Produces: `YAML_TAB_INDENT`

### A clean document

Structure converted both ways, with types preserved

```
name: api
replicas: 3
ports:
  - 80
```

Produces: `undefined`

## Common mistakes

### Expecting YAML comments to survive

**Why it goes wrong.** JSON has no comments, so a round trip through JSON deletes every one of them silently.

**Instead.** Convert one way only, or keep the YAML as the source of truth.

### Assuming key order is preserved

**Why it goes wrong.** JSON objects are unordered by specification, and some converters sort keys.

**Instead.** Use an array if order matters.

### Converting a large integer

**Why it goes wrong.** Numbers beyond 2^53 lose precision in JSON. An ID written as a bare number can come back changed.

**Instead.** Quote large integers so they stay strings.

## Others in Data formats

- [JSON Validator & Formatter](https://www.cloudopstoolkit.com/json-validator.md): Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment.
- [YAML Validator](https://www.cloudopstoolkit.com/yaml-validator.md): Validate any YAML and get the exact position of a syntax error in plain language.
- [jq Filter Tester](https://www.cloudopstoolkit.com/jq-filter-tester.md): Run a jq filter against JSON in your browser. Verified against real jq, with anything outside the supported subset reported rather than ignored.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
