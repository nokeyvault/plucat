# Kafka Topic Name Validator

> Legal, risky, or 249 characters too long?. Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.

- Canonical page: https://www.cloudopstoolkit.com/kafka-topic-name-validator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Dot and underscore collision

Kafka's metric names treat . and _ as the same character, so these two topics collide

```
my.topic_name
my_topic.name
```

Produces: `KAFKA_TOPIC_COLLISION`

### Over the length limit

The 249 character ceiling, which exists because the topic name becomes a directory

```
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

Produces: `KAFKA_TOPIC_TOO_LONG`

## Common mistakes

### Mixing dots and underscores in topic names

**Why it goes wrong.** Kafka's metric names replace both with the same character, so my.topic_name and my_topic.name collide in JMX and one silently overwrites the other's metrics.

**Instead.** Pick one separator for the whole cluster and stay with it.

### Naming a topic after a path

**Why it goes wrong.** The topic name becomes a directory name on every broker, so length and characters are constrained by the filesystem as well as by Kafka.

**Instead.** Keep names short and flat. 249 characters is the hard ceiling and far shorter is better.

### Using a name that differs only by case

**Why it goes wrong.** Topic names are case sensitive to Kafka but the log directories may not be on a case-insensitive filesystem.

**Instead.** Use lowercase throughout.

## Others in Kafka

- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.
- [Kafka Topic Regex Subscription Tester](https://www.cloudopstoolkit.com/kafka-topic-regex-tester.md): Test a Kafka pattern subscription against real topic names. Kafka calls Matcher.matches(), so the pattern must match the whole name.
- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
