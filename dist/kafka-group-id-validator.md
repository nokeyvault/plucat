# Kafka Consumer Group Id Validator

> Which broker coordinates the group. Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.

- Canonical page: https://www.cloudopstoolkit.com/kafka-group-id-validator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An empty group id

A blank line, which is a real and distinct mistake rather than nothing

```
my-consumer-group
My Group

```

Produces: `KGID_EMPTY`

### Which partition holds the offsets

The __consumer_offsets partition a group hashes to, which decides its coordinator

```
orders-consumer
payments-consumer
inventory-consumer
```

Produces: `undefined`

## Common mistakes

### Using a group id with spaces or unusual characters

**Why it goes wrong.** It becomes part of metrics and file paths, and the same dot-versus-underscore collision as topic names applies.

**Instead.** Stick to lowercase, hyphens and dots, and be consistent about which.

### Sharing one group id across unrelated consumers

**Why it goes wrong.** They will rebalance against each other and split partitions, so each sees only some of the messages.

**Instead.** One group id per logical consumer application.

### Changing the group id to reset offsets

**Why it goes wrong.** A new group starts from auto.offset.reset, which usually means reprocessing everything or skipping the backlog.

**Instead.** Use kafka-consumer-groups --reset-offsets on the existing group.

## Others in Kafka

- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Consumer Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer.md): Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.
- [Kafka Topic Name Validator](https://www.cloudopstoolkit.com/kafka-topic-name-validator.md): Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.
- [Kafka ACL Permission Matrix Viewer](https://www.cloudopstoolkit.com/kafka-acl-viewer.md): Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.
- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
