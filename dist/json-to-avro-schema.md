# Kafka JSON to Avro Schema

> What JSON cannot tell you. Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.

- Canonical page: https://www.cloudopstoolkit.com/json-to-avro-schema/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Inferred from samples

A number with no decimal part is inferred as int, which overflows above two billion

```
{"id":1,"name":"a"}
{"id":2,"name":null}
```

Produces: `AVRO_INT_FROM_JSON`

### A field missing from one sample

Fields absent in any sample become nullable, because the inference cannot assume

```
{"id":1,"email":"a@b.com"}
{"id":2}
```

Produces: `undefined`

## Common mistakes

### Inferring from one sample

**Why it goes wrong.** A field absent in the sample is absent from the schema, and a null is inferred as null-only.

**Instead.** Give several samples covering the real variation.

### Accepting int for an id

**Why it goes wrong.** A number with no decimal part infers as int, which overflows at 2,147,483,647. Ids reach that.

**Instead.** Widen to long for anything that counts up.

### Trusting inferred nullability

**Why it goes wrong.** A field present in every sample is inferred required, which breaks the first time it is absent.

**Instead.** Mark optional fields explicitly rather than relying on the samples.

## Others in Kafka

- [Kafka Avro Sample Data Generator](https://www.cloudopstoolkit.com/avro-schema-to-sample-data.md): Generate sample records from an Avro schema, one JSON document per line, in either the plain form or the Avro JSON encoding a producer takes.
- [Kafka JSON Schema to Avro](https://www.cloudopstoolkit.com/json-schema-to-avro.md): Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
