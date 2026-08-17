# Kafka Avro Binary Decoder

> Wrong schema, no error. Decode an Avro payload against its schema, byte by byte with an offset per field.

- Canonical page: https://www.cloudopstoolkit.com/avro-binary-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Ambiguous encoding

Bytes that could be raw Avro or Confluent wire format, and why the tool refuses to guess

```
0c48656c6c6f
```

Produces: `AVRO_AMBIGUOUS_ENCODING`

### A record payload

An int and a string decoded against the schema, field by field

```
9601 0a 68 65 6c 6c 6f
```

Produces: `undefined`

## Common mistakes

### Feeding Confluent-framed bytes to a raw Avro decoder

**Why it goes wrong.** The first five bytes are a magic byte and a schema id. Decoding from byte zero either fails or produces nonsense that looks like corruption.

**Instead.** Strip five bytes, or let the tool detect the framing.

### Assuming Avro binary is self-describing

**Why it goes wrong.** It is not. The bytes carry no field names and no types; without the writer schema they are unreadable.

**Instead.** Keep the schema with the data, or use a registry.

### Reading a long as if it were fixed width

**Why it goes wrong.** Avro encodes integers as zigzag varints, so a value's byte length depends on its magnitude.

**Instead.** Decode with the schema rather than by offset.

## Others in Kafka

- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.
- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
