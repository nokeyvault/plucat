# Kafka Timestamp Converter

> Two sentinels and two meanings. Convert Kafka record timestamps, which are milliseconds since the epoch, from whichever unit you have.

- Canonical page: https://www.cloudopstoolkit.com/kafka-timestamp-converter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The -1 sentinel

Kafka's no-timestamp value, which is not a date and must not be converted as one

```
1700000000000
1700000000
-1
```

Produces: `KAFKA_TS_SENTINEL`

### Four possible units

The same digits read as seconds, milliseconds, microseconds and nanoseconds

```
1700000000000000
```

Produces: `undefined`

## Common mistakes

### Converting -1 as a date

**Why it goes wrong.** It is Kafka's sentinel for no timestamp, and it is also what offsetsForTimes returns when no record matches.

**Instead.** Treat it as a sentinel. Converting gives December 1969.

### Reading seconds as milliseconds

**Why it goes wrong.** The result lands in 1970, which looks like an uninitialised value and gets investigated as a bug.

**Instead.** Count the digits. Thirteen is milliseconds.

### Assuming a record timestamp is the event time

**Why it goes wrong.** With the default CreateTime it is whatever the producer set, which can be wrong or in the future. With LogAppendTime the broker overwrites it.

**Instead.** Check message.timestamp.type on the topic before trusting it.

## Others in Kafka

- [Kafka Retention and Unit Converter](https://www.cloudopstoolkit.com/kafka-unit-converter.md): Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.
- [Kafka .properties to YAML Converter](https://www.cloudopstoolkit.com/kafka-properties-to-yaml.md): Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.
- [Kafka ZooKeeper to KRaft Config Converter](https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter.md): Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.
- [Kafka Config to Strimzi](https://www.cloudopstoolkit.com/kafka-config-to-strimzi.md): Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
