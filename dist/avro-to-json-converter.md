# Kafka Avro JSON Converter

> Why the console producer rejects your line. Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.

- Canonical page: https://www.cloudopstoolkit.com/avro-to-json-converter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An unwrapped union

Plain JSON that the console producer rejects, because Avro JSON wraps union values in their type

```
{"id":1,"email":"a@b.com"}
```

Produces: `AVRO_WRAPPED_OUTPUT`

### Already in Avro JSON

The same record with the union wrapped, which is what Avro tooling expects

```
{"id":1,"email":{"string":"a@b.com"}}
```

Produces: `undefined`

## Common mistakes

### Writing a union value unwrapped

**Why it goes wrong.** Avro JSON wraps a non-null union value in its type name. Plain JSON is rejected by the console producer with a message about the union.

**Instead.** Wrap it: {"string":"value"}, or null for the null branch.

### Assuming Avro JSON is ordinary JSON

**Why it goes wrong.** Bytes are encoded as ISO-8859-1 strings and unions are wrapped. Round-tripping through a normal JSON tool corrupts both.

**Instead.** Use the Avro JSON encoding when talking to Avro tooling, and plain JSON everywhere else.

### Omitting a field that has a default

**Why it goes wrong.** Avro JSON requires every field to be present, defaults included. Defaults apply to schema resolution, not to the encoding.

**Instead.** Write every field.

## Others in Kafka

- [Kafka Avro Sample Data Generator](https://www.cloudopstoolkit.com/avro-schema-to-sample-data.md): Generate sample records from an Avro schema, one JSON document per line, in either the plain form or the Avro JSON encoding a producer takes.
- [Kafka JSON Schema to Avro](https://www.cloudopstoolkit.com/json-schema-to-avro.md): Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka JSON to Avro Schema](https://www.cloudopstoolkit.com/json-to-avro-schema.md): Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.
- [Kafka Protobuf JSON Converter](https://www.cloudopstoolkit.com/protobuf-to-json-converter.md): Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
