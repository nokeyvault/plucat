# Kafka Connect Source Connector Generator

> tasks.max is a ceiling, not a count. Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-source-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading tasks.max as the number of tasks

**Why it goes wrong.** It is a ceiling. A JDBC source with one table produces one task regardless, so the extra capacity is imaginary.

**Instead.** Match it to the real parallelism: tables, partitions or whatever the connector can split.

### Omitting a converter for the key

**Why it goes wrong.** Key and value converters are separate settings. Leaving the key at the worker default while setting the value produces records with a mismatched key format.

**Instead.** Set both explicitly on the connector.

### Assuming a source connector resumes exactly where it stopped

**Why it goes wrong.** Offsets are committed periodically, so a crash re-reads from the last commit. Sources are at-least-once unless the sink de-duplicates.

**Instead.** Make the downstream idempotent.

## Others in Kafka

- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.
- [Kafka Record Header Viewer](https://www.cloudopstoolkit.com/kafka-record-header-viewer.md): Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
