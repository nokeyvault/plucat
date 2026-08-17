# Kafka Protobuf Binary Decoder

> Works without the .proto. Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.

- Canonical page: https://www.cloudopstoolkit.com/protobuf-binary-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Schemaless decode

Every reading the wire format admits for these bytes, because a field tag alone does not fix the type

```
089601120548656c6c6f
```

Produces: `PX021`

### A nested message

A length-delimited field that could be a string, bytes or a sub-message

```
0a0508961612 03616263
```

Produces: `undefined`

## Common mistakes

### Assuming a field tag identifies the type

**Why it goes wrong.** The wire type distinguishes varint from length-delimited and nothing more. A length-delimited field could be a string, bytes, a packed array or a nested message.

**Instead.** Decode with the .proto, or read every possible interpretation, which is what this page shows.

### Expecting an unknown field to be an error

**Why it goes wrong.** Protobuf ignores unknown fields by design, which is what makes it forward compatible. A typo in a field number is silently dropped.

**Instead.** Check the field numbers against the schema.

### Reading a negative int32 as a small number

**Why it goes wrong.** A negative value encoded as int32 uses ten bytes, because it is sign-extended. sint32 uses zigzag and is much smaller.

**Instead.** Use sint32 or sint64 for values that are often negative.

## Others in Kafka

- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.
- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Segment and Index Sizing](https://www.cloudopstoolkit.com/kafka-segment-size-calculator.md): Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
