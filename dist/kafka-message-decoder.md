# Kafka Message Payload Decoder

> The first five bytes are usually not data. Decode a Kafka record payload from base64 or hex and find out what it actually is.

- Canonical page: https://www.cloudopstoolkit.com/kafka-message-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A base64 JSON payload

What a consumer actually received, decoded through the encodings Kafka tooling prints

```
eyJpZCI6MTIzfQ==
```

Produces: `KAFKA_PAYLOAD_JSON`

### A plain JSON value

A payload that is already readable, and what the tool says about its shape

```
{"orderId":1001,"status":"shipped"}
```

Produces: `undefined`

## Common mistakes

### Assuming a payload is UTF-8 because it looks like text

**Why it goes wrong.** Avro and Protobuf payloads contain readable substrings, so a payload can look like broken text while being perfectly valid binary.

**Instead.** Check the first bytes. A Confluent payload starts with a zero magic byte and a schema id.

### Reading console-consumer output as the raw bytes

**Why it goes wrong.** kafka-console-consumer applies a deserializer, by default a string one, so anything not valid UTF-8 is replaced with substitution characters before you see it.

**Instead.** Use a ByteArrayDeserializer with base64 output when the bytes matter.

## Others in Kafka

- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.
- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Quota Generator](https://www.cloudopstoolkit.com/kafka-quota-generator.md): Generate Kafka client quotas. Byte rates are per broker, not per cluster, so a 10 MB/s quota on six brokers permits 60 MB/s.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
