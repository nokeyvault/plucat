# Kafka Confluent Wire Format Decoder

> The five junk bytes in front of your payload. Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

- Canonical page: https://www.cloudopstoolkit.com/confluent-wire-format-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A valid wire-format record

The magic byte, the four-byte schema id, and where the Avro payload starts

```
00000000010c48656c6c6f
```

Produces: `CW_SCHEMA_NOT_RESOLVED`

### A non-zero magic byte

The single most common cause of a deserializer failing on the first byte

```
0100000001
```

Produces: `CW_MAGIC_BYTE_NOT_ZERO`

## Common mistakes

### Feeding the whole payload to an Avro decoder

**Why it goes wrong.** The first five bytes are a magic byte and a schema id, not Avro. Decoding from byte zero fails or, worse, decodes into nonsense.

**Instead.** Skip five bytes. Every Confluent deserializer does this for you, which is why raw decoding surprises people.

### Assuming a non-zero first byte means corruption

**Why it goes wrong.** It usually means the data was never written by a Confluent serializer: plain Avro, JSON or Protobuf all start with something else.

**Instead.** Check what produced the topic before debugging the bytes.

### Treating the schema id as a version

**Why it goes wrong.** It is a globally unique registry id, not a per-subject version number. Two subjects can be at version 1 with completely different ids.

**Instead.** Look the id up in the registry to get the subject and version.

## Others in Kafka

- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.
- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.
- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.
- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.
- [Kafka ksqlDB Query Builder](https://www.cloudopstoolkit.com/ksqldb-query-builder.md): Build a ksqlDB statement with the rules attached to the choices that trigger them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
