# Kafka Avro Schema Diff

> Which direction each change breaks. Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.

- Canonical page: https://www.cloudopstoolkit.com/avro-schema-diff/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Assuming a compatible change is compatible in both directions

**Why it goes wrong.** Adding a field with a default is backward compatible and not forward compatible. Which one you need depends on whether readers or writers upgrade first.

**Instead.** Decide the deployment order first, then pick the compatibility mode that matches it.

### Renaming a field

**Why it goes wrong.** Avro matches by name, so a rename is a delete plus an add. Readers on the old schema lose the value entirely.

**Instead.** Add an alias instead, which schema resolution understands.

### Changing a field's type to a union

**Why it goes wrong.** Promoting string to [null, string] is not compatible in either direction unless defaults line up exactly, because the encoding changes.

**Instead.** Add a new field and deprecate the old one.

## Others in Kafka

- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Config Diff](https://www.cloudopstoolkit.com/kafka-config-diff.md): Compare two Kafka configs by what they mean rather than by their text.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka Protobuf to Avro Schema](https://www.cloudopstoolkit.com/protobuf-to-avro-schema.md): Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.
- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
