# Kafka Quota Generator

> Byte rates are per broker, not per cluster. Generate Kafka client quotas. Byte rates are per broker, not per cluster, so a 10 MB/s quota on six brokers permits 60 MB/s.

- Canonical page: https://www.cloudopstoolkit.com/kafka-quota-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading a byte-rate quota as a cluster limit

**Why it goes wrong.** Quotas are per broker. A producer_byte_rate of 10 MB/s across six brokers permits 60 MB/s from that client.

**Instead.** Divide the cluster budget by the broker count.

### Applying a quota to the wrong entity

**Why it goes wrong.** Quotas resolve by a precedence over user, client-id and the defaults, and the most specific match wins. A user-level quota is silently overridden by a more specific user plus client-id one.

**Instead.** Check which level you are setting and what else exists at a more specific level.

### Setting request_percentage without understanding the unit

**Why it goes wrong.** It is a percentage of one thread's time multiplied by the thread count, so the ceiling is well above 100.

**Instead.** Read it against the number of network and IO threads.

## Others in Kafka

- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
