# Redis HyperLogLog Calculator

> 12 KB whether you count a thousand or a billion. Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.

- Canonical page: https://www.cloudopstoolkit.com/redis-hyperloglog-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Ten million uniques

Where the saving against a set is enormous

```
cardinality: 10000000
```

Produces: `REDIS-HLL-FIXED`

### A small cardinality

Where a set is exact and barely larger, so the approximation buys nothing

```
cardinality: 500
```

Produces: `REDIS-HLL-APPROX`

## Common mistakes

### Reporting a PFCOUNT as exact

**Why it goes wrong.** It is an estimate with a 0.81% standard error. At ten million that is roughly plus or minus eighty thousand.

**Instead.** Never use it for billing, reconciliation or anything audited.

### Using it below a few thousand distinct values

**Why it goes wrong.** A set is exact and costs about the same at that scale.

**Instead.** Switch to a set. The saving only appears at large cardinalities.

### Forgetting PFMERGE is the real feature

**Why it goes wrong.** Daily HyperLogLogs merge into weekly and monthly with no extra loss, which storing the members cannot do cheaply.

**Instead.** Store one per period and merge on read.

## Others in Redis

- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Bitmap Memory Calculator](https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator.md): A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.
- [Redis Memory Unit Converter](https://www.cloudopstoolkit.com/redis-memory-unit-converter.md): Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
