# Kafka Topic Regex Subscription Tester

> Kafka matches the whole name. Test a Kafka pattern subscription against real topic names. Kafka calls Matcher.matches(), so the pattern must match the whole name.

- Canonical page: https://www.cloudopstoolkit.com/kafka-topic-regex-tester/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A subscription pattern

Which topics a regex subscription matches, and when the consumer notices a new one

```
orders.created
orders.shipped
orders-legacy
inventory.updated
```

Produces: `KREGEX_METADATA_DELAY`

### An unescaped dot

A dot matches any character, so orders.created also matches ordersXcreated

```
orders.created
ordersXcreated
orders-created
```

Produces: `undefined`

## Common mistakes

### Leaving a dot unescaped

**Why it goes wrong.** In a regex a dot matches any character, so orders.created also matches ordersXcreated.

**Instead.** Escape it as orders\\.created.

### Expecting a new topic to be picked up immediately

**Why it goes wrong.** A pattern subscription re-evaluates on a metadata refresh, controlled by metadata.max.age.ms, which defaults to five minutes.

**Instead.** Lower it if faster discovery matters, and accept the extra metadata traffic.

### Using a pattern that matches internal topics

**Why it goes wrong.** A broad pattern can match __consumer_offsets or changelog topics, which a consumer should never read.

**Instead.** Anchor the pattern, and exclude names starting with two underscores.

## Others in Kafka

- [Kafka Connect SMT Predicate Tester](https://www.cloudopstoolkit.com/kafka-smt-predicate-tester.md): Describe a record, paste your predicate config, and get told which transforms actually run.
- [Kafka Topic Name Validator](https://www.cloudopstoolkit.com/kafka-topic-name-validator.md): Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.
- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
