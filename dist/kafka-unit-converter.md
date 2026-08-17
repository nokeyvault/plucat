# Kafka Retention and Unit Converter

> log.retention.hours does not take milliseconds. Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.

- Canonical page: https://www.cloudopstoolkit.com/kafka-unit-converter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A week of retention

The millisecond values Kafka config actually takes, read back as durations

```
retention.ms=604800000
segment.bytes=1073741824
```

Produces: `KAFKA_UNIT_DURATION`

### A suspiciously small retention

100 ms of retention, which is a units mistake rather than a policy

```
retention.ms=100
max.message.bytes=1000000000
```

Produces: `KAFKA_UNIT_SIZE`

## Common mistakes

### Assuming a Kafka duration is in seconds

**Why it goes wrong.** Almost every duration in Kafka config is MILLISECONDS. retention.ms=3600 is one hour of retention in seconds and 3.6 seconds in reality.

**Instead.** Read the suffix. .ms is milliseconds, .seconds is seconds, and there are few of the latter.

### Setting retention.bytes expecting a topic-wide limit

**Why it goes wrong.** It is PER PARTITION. A topic with 12 partitions and retention.bytes=1GB can hold 12GB.

**Instead.** Divide by the partition count when sizing.

### Setting max.message.bytes on the broker only

**Why it goes wrong.** The topic-level override wins, and the producer's max.request.size and the consumer's fetch.max.bytes must both allow it too. Any one of them rejects the message.

**Instead.** Change all three together, and test with a message at the new size.

## Others in Kafka

- [Kafka Segment and Index Sizing](https://www.cloudopstoolkit.com/kafka-segment-size-calculator.md): Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.
- [Kafka Timestamp Converter](https://www.cloudopstoolkit.com/kafka-timestamp-converter.md): Convert Kafka record timestamps, which are milliseconds since the epoch, from whichever unit you have.
- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
