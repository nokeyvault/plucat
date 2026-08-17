# Kafka Partition Reassignment Generator

> The throttle is not optional. Generate the reassignment JSON and the three commands that go with it, including the throttle.

- Canonical page: https://www.cloudopstoolkit.com/kafka-reassignment-json-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Running a reassignment without a throttle

**Why it goes wrong.** Replication of the moving partitions saturates the network and starves normal traffic, which turns a maintenance task into an outage.

**Instead.** Set a throttle, and remove it afterwards. A forgotten throttle silently slows all replication.

### Reassigning too many partitions at once

**Why it goes wrong.** The plan runs them concurrently, so a large batch moves an enormous amount of data simultaneously.

**Instead.** Split into waves and verify between them.

### Forgetting to verify

**Why it goes wrong.** The command returns as soon as the plan is submitted, not when it completes. Assuming completion leaves partially moved partitions.

**Instead.** Run with --verify until it reports complete, then remove the throttle.

## Others in Kafka

- [Kafka Rebalance Duration Estimator](https://www.cloudopstoolkit.com/kafka-rebalance-time-calculator.md): How long a consumer group rebalance takes, split into detecting the departure, waiting for the slowest member to poll, and assigning.
- [Kafka Protobuf JSON Converter](https://www.cloudopstoolkit.com/protobuf-to-json-converter.md): Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.
- [Kafka Avro JSON Converter](https://www.cloudopstoolkit.com/avro-to-json-converter.md): Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.
- [Kafka JSON to Avro Schema](https://www.cloudopstoolkit.com/json-to-avro-schema.md): Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.
- [Kafka JSON Schema to Avro](https://www.cloudopstoolkit.com/json-schema-to-avro.md): Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
