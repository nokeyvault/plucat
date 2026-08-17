# Redis Memory Calculator

> The encoding decides, not the data. Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.

- Canonical page: https://www.cloudopstoolkit.com/redis-memory-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A hash under the threshold

Twenty fields per key, which stays in the compact encoding

```
type: hash
keys: 1000000
fields: 20
field-bytes: 12
value-bytes: 32
```

Produces: `undefined`

### Past the threshold

The same keys with 200 fields, which switches to a hashtable

```
type: hash
keys: 1000000
fields: 200
field-bytes: 12
value-bytes: 32
```

Produces: `REDIS-CAP-ENCODING`

## Common mistakes

### Sizing from the data alone

**Why it goes wrong.** Key names, the dict entry, the robj and allocator rounding are frequently more than the values, and none of it appears in a back-of-envelope calculation.

**Instead.** Include the per-key overhead. For small values it dominates.

### Treating the estimate as a measurement

**Why it goes wrong.** Fragmentation, copy-on-write during a save and client buffers all sit outside this model.

**Instead.** Load a sample and read used_memory. MEMORY USAGE on a real key is the ground truth.

### Ignoring the version

**Why it goes wrong.** 7.0 replaced ziplist with listpack and 7.2 added listpack for sets. The same data occupies different amounts on different versions.

**Instead.** Set the version. It changes the encoding and therefore the answer.

## Related, and why

| Tool | Why |
|---|---|
| [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md) | if all you have is a key count and an average size, because that reports how much of the total is per-key overhead rather than data |
| [Redis Encoding Threshold Calculator](https://www.cloudopstoolkit.com/redis-encoding-threshold-calculator.md) | if you want the exact threshold where an encoding flips, because that is the cliff this calculator's range is wide because of |

## Others in Redis

- [Redis Bitmap Memory Calculator](https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator.md): A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.
- [Redis HyperLogLog Calculator](https://www.cloudopstoolkit.com/redis-hyperloglog-calculator.md): Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.
- [Redis Keyspace Notification Flags](https://www.cloudopstoolkit.com/redis-keyspace-notification-flags.md): Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.
- [Redis Keyspace Prefix Analyzer](https://www.cloudopstoolkit.com/redis-keyspace-analyzer.md): Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
