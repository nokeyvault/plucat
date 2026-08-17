# Kafka Config Diff

> Which change actually changed something. Compare two Kafka configs by what they mean rather than by their text.

- Canonical page: https://www.cloudopstoolkit.com/kafka-config-diff/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Diffing a config file against a running broker

**Why it goes wrong.** Command line overrides and dynamic config beat the file, so a file diff can show a difference that does not exist and miss one that does.

**Instead.** Compare against kafka-configs --describe output for the truth.

### Treating an added default as a change

**Why it goes wrong.** A key absent from one side is not necessarily different: it may be at the same value by default. A textual diff cannot tell.

**Instead.** Compare resolved values, which is what this page does.

### Applying a diff without checking which settings need a restart

**Why it goes wrong.** Some settings are dynamic and some are not. Applying them all with kafka-configs silently skips the static ones.

**Instead.** Split the change into dynamic and restart-required.

## Others in Kafka

- [Kafka Avro Schema Diff](https://www.cloudopstoolkit.com/avro-schema-diff.md): Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.
- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
