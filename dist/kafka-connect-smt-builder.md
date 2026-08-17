# Kafka Connect SMT Chain Builder

> The order is the transforms list. Build a single message transform chain and see what each transform does to a record that does not match its expectations.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-smt-builder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Assuming transforms apply in the order written in the file

**Why it goes wrong.** They apply in the order named in the transforms list. The property order in the file is irrelevant.

**Instead.** Read the list, not the file layout.

### Chaining a transform that changes the record shape

**Why it goes wrong.** A later transform sees the record as the earlier one left it, so a field reference valid at the start can be missing by the time it runs.

**Instead.** Test the whole chain against a real record rather than each transform alone.

### Using a predicate expecting it to filter

**Why it goes wrong.** A predicate decides whether the TRANSFORM applies. Records that do not match pass through unchanged rather than being dropped.

**Instead.** Use the Filter transform with a predicate to actually drop records.

## Others in Kafka

- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Connect SMT Predicate Tester](https://www.cloudopstoolkit.com/kafka-smt-predicate-tester.md): Describe a record, paste your predicate config, and get told which transforms actually run.
- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.
- [Kafka ksqlDB Query Builder](https://www.cloudopstoolkit.com/ksqldb-query-builder.md): Build a ksqlDB statement with the rules attached to the choices that trigger them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
