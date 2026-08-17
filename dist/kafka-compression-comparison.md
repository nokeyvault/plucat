# Kafka Compression Comparison

> Measured on your bytes. Measure real gzip, snappy and lz4 ratios on your own Kafka records, because compression ratio depends almost entirely on the data.

- Canonical page: https://www.cloudopstoolkit.com/kafka-compression-comparison/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Choosing a codec from a general benchmark

**Why it goes wrong.** Compression ratio depends almost entirely on the data. A benchmark on text says nothing about your Avro or your JSON.

**Instead.** Measure on your own records, which is what this page does.

### Compressing at the producer and again at the broker

**Why it goes wrong.** If the topic's compression.type differs from the producer's, the broker decompresses and recompresses every batch, which costs broker CPU for no benefit.

**Instead.** Set the topic to producer so the batch is stored as sent.

### Measuring a single record

**Why it goes wrong.** Kafka compresses a batch, and a codec that looks poor on one 200-byte record performs completely differently across a full batch.

**Instead.** Measure a realistic batch. This tool builds one for that reason.

## Others in Kafka

- [Kafka Producer Batching Calculator](https://www.cloudopstoolkit.com/kafka-batching-calculator.md): Work out how large your producer batches actually get, and which of batch.
- [Kafka Segment and Index Sizing](https://www.cloudopstoolkit.com/kafka-segment-size-calculator.md): Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.
- [Kafka CRC32C Calculator](https://www.cloudopstoolkit.com/kafka-crc32c-calculator.md): Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
