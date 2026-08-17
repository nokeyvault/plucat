# Kafka Schema Compatibility Checker

> What the registry will say, before you ask it. Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.

- Canonical page: https://www.cloudopstoolkit.com/schema-compatibility-checker/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Checking compatibility in the wrong direction

**Why it goes wrong.** BACKWARD means a new schema can read old data, FORWARD means old readers can read new data. Which you need depends on whether producers or consumers upgrade first.

**Instead.** Decide the deployment order, then set the compatibility mode to match.

### Assuming the default mode is what you want

**Why it goes wrong.** Confluent Schema Registry defaults to BACKWARD, which permits deleting a field and blocks adding a required one. That is right for consumer-first upgrades and wrong for producer-first.

**Instead.** Set it explicitly per subject.

### Testing only the latest version

**Why it goes wrong.** BACKWARD checks against the immediately previous schema. BACKWARD_TRANSITIVE checks against all of them, and only the transitive mode protects a consumer reading old data.

**Instead.** Use the transitive mode where old data is still readable in the topic.

## Others in Kafka

- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.
- [Kafka Protobuf to Avro Schema](https://www.cloudopstoolkit.com/protobuf-to-avro-schema.md): Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Avro Schema Diff](https://www.cloudopstoolkit.com/avro-schema-diff.md): Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.
- [Kafka Avro Binary Decoder](https://www.cloudopstoolkit.com/avro-binary-decoder.md): Decode an Avro payload against its schema, byte by byte with an offset per field.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
