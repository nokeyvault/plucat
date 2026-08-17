# Kafka ksqlDB Query Builder

> It looks like SQL and the rules are not. Build a ksqlDB statement with the rules attached to the choices that trigger them.

- Canonical page: https://www.cloudopstoolkit.com/ksqldb-query-builder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Creating a STREAM over a topic that should be a TABLE

**Why it goes wrong.** A stream is an append-only log of events and a table is the latest value per key. Choosing wrongly gives either duplicate rows or lost history, and the fix is a rewrite.

**Instead.** Events are a stream. State keyed by an identifier is a table.

### Joining a stream to a stream with no window

**Why it goes wrong.** A stream-stream join requires a WITHIN clause, because without one the join has unbounded state.

**Instead.** Specify the window, and size it against the real skew between the two streams.

### Expecting a persistent query to survive a schema change

**Why it goes wrong.** A CREATE ... AS SELECT query is bound to the schema at creation. An incompatible change to the source breaks it, and it must be dropped and recreated.

**Instead.** Plan schema evolution around the queries, and use compatible changes where possible.

## Others in Kafka

- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.
- [Kafka CLI Command Builder](https://www.cloudopstoolkit.com/kcat-command-builder.md): Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
