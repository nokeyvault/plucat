# Kafka Connect SMT Predicate Tester

> negate reads backwards. Describe a record, paste your predicate config, and get told which transforms actually run.

- Canonical page: https://www.cloudopstoolkit.com/kafka-smt-predicate-tester/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Dropping tombstones

A predicate wired to a transform, and what happens to records that do not match

```
predicates=isTombstone
predicates.isTombstone.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone
transforms=drop
transforms.drop.predicate=isTombstone
```

Produces: `SMT001`

### A negated predicate

negate inverts the match, which is the usual source of an inverted transform chain

```
predicates=isOrders
predicates.isOrders.type=org.apache.kafka.connect.transforms.predicates.TopicNameMatches
predicates.isOrders.pattern=orders.*
transforms=mask
transforms.mask.predicate=isOrders
transforms.mask.negate=true
```

Produces: `undefined`

## Common mistakes

### Assuming a predicate filters records

**Why it goes wrong.** It does not. A predicate decides whether the TRANSFORM applies; records that do not match pass through unchanged.

**Instead.** Use the Filter transform with a predicate to actually drop records.

### Forgetting negate

**Why it goes wrong.** negate: true inverts the predicate, and it is easy to read a chain as doing the opposite of what it does.

**Instead.** Check every predicate for negate before reasoning about the chain.

### Ordering transforms wrongly

**Why it goes wrong.** They apply in the order named in the transforms list, and a predicate evaluates against the record as it is at that point, not the original.

**Instead.** Name them in execution order and test with a real record.

## Others in Kafka

- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.
- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Topic Regex Subscription Tester](https://www.cloudopstoolkit.com/kafka-topic-regex-tester.md): Test a Kafka pattern subscription against real topic names. Kafka calls Matcher.matches(), so the pattern must match the whole name.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
