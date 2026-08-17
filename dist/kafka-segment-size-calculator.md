# Kafka Segment and Index Sizing

> Why retention.ms is a lower bound. Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.

- Canonical page: https://www.cloudopstoolkit.com/kafka-segment-size-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Expecting retention.ms to delete on time

**Why it goes wrong.** Retention applies to CLOSED segments. An open segment is never deleted, so data older than the retention stays until the segment rolls, which segment.bytes and segment.ms control.

**Instead.** Set segment.ms if timely deletion matters. retention.ms alone is a lower bound.

### Using very small segments to delete sooner

**Why it goes wrong.** Each segment costs file handles and index memory, and a topic with thousands of tiny segments slows broker startup and recovery noticeably.

**Instead.** Balance the two. Segments in the hundreds of megabytes are typical.

### Forgetting compacted topics keep the active segment forever

**Why it goes wrong.** Compaction never touches the active segment, so the latest value per key can sit uncompacted indefinitely on a low-traffic topic.

**Instead.** Set segment.ms on compacted topics too.

## Others in Kafka

- [Kafka Retention and Unit Converter](https://www.cloudopstoolkit.com/kafka-unit-converter.md): Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.
- [Kafka Producer Batching Calculator](https://www.cloudopstoolkit.com/kafka-batching-calculator.md): Work out how large your producer batches actually get, and which of batch.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.
- [Kafka Protobuf Binary Decoder](https://www.cloudopstoolkit.com/protobuf-binary-decoder.md): Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.
- [Kafka Compression Comparison](https://www.cloudopstoolkit.com/kafka-compression-comparison.md): Measure real gzip, snappy and lz4 ratios on your own Kafka records, because compression ratio depends almost entirely on the data.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
