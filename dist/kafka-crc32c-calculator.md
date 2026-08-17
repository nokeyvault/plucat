# Kafka CRC32C Calculator

> Which CRC, over which bytes. Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified.

- Canonical page: https://www.cloudopstoolkit.com/kafka-crc32c-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### CRC32C against CRC32

Kafka uses CRC32C (Castagnoli) since 0.11, and the two differ for the same bytes

```
hello world
```

Produces: `KAFKA_CRC_CRC32C`

### A longer payload

The same two checksums over a realistic record value

```
{"orderId":1001,"status":"shipped","total":42.5}
```

Produces: `undefined`

## Common mistakes

### Using CRC32 where Kafka uses CRC32C

**Why it goes wrong.** Kafka moved to CRC32C (Castagnoli) with the v2 record batch format in 0.11. The polynomials differ, so the checksums differ for the same bytes.

**Instead.** Use CRC32C for anything touching modern Kafka batches.

### Computing the CRC over the whole batch

**Why it goes wrong.** The batch CRC covers the bytes AFTER the CRC field, not the whole batch. Including the header bytes gives a value that will never match.

**Instead.** Start from the attributes field, which is where the broker starts.

## Others in Kafka

- [Kafka Producer Batching Calculator](https://www.cloudopstoolkit.com/kafka-batching-calculator.md): Work out how large your producer batches actually get, and which of batch.
- [Kafka Record Header Viewer](https://www.cloudopstoolkit.com/kafka-record-header-viewer.md): Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.
- [Kafka Compression Comparison](https://www.cloudopstoolkit.com/kafka-compression-comparison.md): Measure real gzip, snappy and lz4 ratios on your own Kafka records, because compression ratio depends almost entirely on the data.
- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
