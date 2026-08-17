# Kafka Avro Schema Validator

> The defaults Avro accepts and rejects. Check an Avro schema and get the exact path to what is wrong, not a bare message.

- Canonical page: https://www.cloudopstoolkit.com/avro-schema-validator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A default that does not match the union

A default must match the FIRST branch of a union, so this schema is invalid

```
{"type":"record","name":"U","fields":[{"name":"x","type":["null","string"],"default":"a"}]}
```

Produces: `AVRO_BAD_DEFAULT`

### A field with no default

What blocks a backward-compatible schema evolution later

```
{"type":"record","name":"User","fields":[{"name":"id","type":"string"}]}
```

Produces: `AVRO_NO_DEFAULT`

## Common mistakes

### Giving a union a default that does not match its first branch

**Why it goes wrong.** Avro requires the default to match the FIRST type in the union. ["null","string"] must default to null, not to a string.

**Instead.** Order the union so the default type comes first, usually null.

### Adding a field with no default

**Why it goes wrong.** A reader using the old schema cannot supply a value, so the change is not backward compatible and the registry rejects it.

**Instead.** Give every new field a default, and null with a null union is the usual choice.

### Renaming a field

**Why it goes wrong.** Avro matches fields by name, so a rename is a delete plus an add. Old data loses the value entirely.

**Instead.** Add an alias instead, which Avro resolves during schema resolution.

## Others in Kafka

- [Kafka Avro Schema Diff](https://www.cloudopstoolkit.com/avro-schema-diff.md): Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka Protobuf to Avro Schema](https://www.cloudopstoolkit.com/protobuf-to-avro-schema.md): Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.
- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
