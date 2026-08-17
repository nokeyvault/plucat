# Kafka Avro Sample Data Generator

> Records that actually serialize. Generate sample records from an Avro schema, one JSON document per line, in either the plain form or the Avro JSON encoding a producer takes.

- Canonical page: https://www.cloudopstoolkit.com/avro-schema-to-sample-data/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Sample records

Data shaped by the schema, for a producer test that does not need real data

```
{"type":"record","name":"User","fields":[{"name":"id","type":"int"},{"name":"email","type":["null","string"],"default":null}]}
```

Produces: `AVRO_SAMPLE_IS_SHAPE`

### A schema with a union

How an optional field appears in Avro JSON, wrapped in its type

```
{"type":"record","name":"E","fields":[{"name":"ts","type":"long"},{"name":"tag","type":["null","string"],"default":null}]}
```

Produces: `undefined`

## Common mistakes

### Using generated data as a fixture

**Why it goes wrong.** It is shaped by the schema and means nothing. Assertions written against it test the generator.

**Instead.** Use it to exercise a pipeline, not to verify behaviour.

### Forgetting the union wrapping

**Why it goes wrong.** Sample data in Avro JSON wraps union values in their type. Feeding it to a plain JSON consumer fails.

**Instead.** Pick the output format that matches what will read it.

### Assuming defaults fill optional fields

**Why it goes wrong.** Avro JSON requires every field present. A default applies to schema resolution, not encoding.

**Instead.** Fill optional fields when the consumer expects them.

## Others in Kafka

- [Kafka JSON to Avro Schema](https://www.cloudopstoolkit.com/json-to-avro-schema.md): Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka Avro Schema Diff](https://www.cloudopstoolkit.com/avro-schema-diff.md): Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
