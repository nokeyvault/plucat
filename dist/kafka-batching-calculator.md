# Kafka Producer Batching Calculator

> linger.ms=0 still batches. Work out how large your producer batches actually get, and which of batch.

- Canonical page: https://www.cloudopstoolkit.com/kafka-batching-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Believing linger.ms=0 disables batching

**Why it goes wrong.** It does not. The producer still batches whatever has accumulated while the previous request was in flight, so throughput under load is far better than the setting suggests.

**Instead.** Raise linger.ms only if latency budget allows. At high throughput it changes little.

### Raising batch.size without raising buffer.memory

**Why it goes wrong.** batch.size is per partition. With many partitions the producer blocks on buffer.memory long before batches fill.

**Instead.** Size buffer.memory against batch.size times the partitions one producer writes to.

### Assuming a larger batch always compresses better

**Why it goes wrong.** It usually does, but the batch is capped by max.request.size and by the broker's max.message.bytes, and exceeding either fails the send.

**Instead.** Check all three limits together.

## Others in Kafka

- [Kafka Compression Comparison](https://www.cloudopstoolkit.com/kafka-compression-comparison.md): Measure real gzip, snappy and lz4 ratios on your own Kafka records, because compression ratio depends almost entirely on the data.
- [Kafka Segment and Index Sizing](https://www.cloudopstoolkit.com/kafka-segment-size-calculator.md): Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.
- [Kafka CRC32C Calculator](https://www.cloudopstoolkit.com/kafka-crc32c-calculator.md): Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
