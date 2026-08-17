# Kafka Protobuf JSON Converter

> Why your JSON does not round-trip. Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.

- Canonical page: https://www.cloudopstoolkit.com/protobuf-to-json-converter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Field name casing

Protobuf JSON uses lowerCamelCase by default, so email_address becomes emailAddress

```
{"id":1,"email_address":"a@b.com"}
```

Produces: `PJ012`

### Default values omitted

Proto3 JSON leaves scalar defaults out entirely, which is not the same as null

```
{"id":0,"emailAddress":""}
```

Produces: `undefined`

## Common mistakes

### Expecting snake_case in the JSON

**Why it goes wrong.** Canonical protobuf JSON uses lowerCamelCase, so email_address becomes emailAddress. Most libraries accept both on input and emit camel.

**Instead.** Configure the printer if you need original names, and be consistent.

### Reading an absent field as null

**Why it goes wrong.** Proto3 JSON omits scalar defaults entirely. An absent field means zero, empty or false, not null.

**Instead.** Use wrappers or optional if you need to distinguish.

### Assuming 64-bit ints stay numbers

**Why it goes wrong.** int64 and uint64 are encoded as STRINGS in canonical protobuf JSON, because JSON numbers lose precision above 2^53.

**Instead.** Parse them as strings.

## Others in Kafka

- [Kafka Protobuf to Avro Schema](https://www.cloudopstoolkit.com/protobuf-to-avro-schema.md): Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka JSON Schema to Avro](https://www.cloudopstoolkit.com/json-schema-to-avro.md): Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.
- [Kafka mTLS Config Generator](https://www.cloudopstoolkit.com/kafka-mtls-config-generator.md): Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.
- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
