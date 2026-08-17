# Kafka JSON Schema to Avro

> What does not survive the conversion. Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.

- Canonical page: https://www.cloudopstoolkit.com/json-schema-to-avro/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An integer that must be a long

JSON Schema integer has no width, so it maps to long rather than int

```
{"type":"object","properties":{"id":{"type":"integer"},"name":{"type":"string"}},"required":["id"]}
```

Produces: `JS_INTEGER_LONG`

### Optional fields

A property not in required becomes a nullable union with a null default

```
{"type":"object","properties":{"id":{"type":"integer"},"note":{"type":"string"}},"required":["id"]}
```

Produces: `undefined`

## Common mistakes

### Expecting integer to become int

**Why it goes wrong.** JSON Schema integer has no width, so the safe mapping is long. Choosing int silently overflows above two billion.

**Instead.** Constrain with maximum if you want int, and say so.

### Assuming a JSON Schema union maps cleanly

**Why it goes wrong.** oneOf and anyOf are not Avro unions. Avro unions are ordered and resolved by position.

**Instead.** Simplify the schema first, or hand-write the union.

### Skipping the namespace

**Why it goes wrong.** Avro records without a namespace collide in a registry as soon as two subjects share a record name.

**Instead.** Set a namespace on every generated schema.

## Others in Kafka

- [Kafka JSON to Avro Schema](https://www.cloudopstoolkit.com/json-to-avro-schema.md): Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.
- [Kafka Protobuf to Avro Schema](https://www.cloudopstoolkit.com/protobuf-to-avro-schema.md): Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka Protobuf JSON Converter](https://www.cloudopstoolkit.com/protobuf-to-json-converter.md): Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
