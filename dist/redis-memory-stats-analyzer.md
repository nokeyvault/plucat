# Redis MEMORY STATS Analyzer

> Which number actually matters. Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.

- Canonical page: https://www.cloudopstoolkit.com/redis-memory-stats-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Swapping, not fragmentation

A ratio below 1.0, which is the more urgent problem and the better-looking number

```
total.allocated
536870912
fragmentation
0.85
```

Produces: `REDIS-MEM-SWAP`

### Real fragmentation

Above 1.5 the allocator is holding memory the dataset is not using

```
total.allocated
1073741824
fragmentation
2.10
fragmentation.bytes
400000000
```

Produces: `REDIS-MEM-FRAG`

### Overhead dominating

Most of the memory is bookkeeping, which means too many tiny keys

```
total.allocated
1000000000
overhead.total
700000000
keys.count
5000000
keys.bytes-per-key
60
```

Produces: `REDIS-MEM-OVERHEAD`

## Common mistakes

### Reading a fragmentation ratio below 1.0 as good

**Why it goes wrong.** It means resident memory is smaller than allocated, so the process is partly in swap. That is worse than fragmentation, not better.

**Instead.** Check the operating system and remove the swap pressure.

### Running activedefrag because the ratio is not 1.0

**Why it goes wrong.** Defragmentation cannot help a ratio below 1.0, and it costs CPU. It only addresses the case above roughly 1.5.

**Instead.** Read which side of 1.0 the number is on first.

### Sizing the machine from current allocation

**Why it goes wrong.** Memory is released to the allocator but often not to the operating system, so resident size tracks the peak rather than the current total.

**Instead.** Size for peak.allocated.

### Treating one node's output as the cluster's

**Why it goes wrong.** Each node reports only its own memory. A shard with a problem does not appear in another shard's numbers.

**Instead.** Collect it from every node.

## Others in Redis

- [Redis Memory Unit Converter](https://www.cloudopstoolkit.com/redis-memory-unit-converter.md): Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.
- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Bitmap Memory Calculator](https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator.md): A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.
- [Redis HyperLogLog Calculator](https://www.cloudopstoolkit.com/redis-hyperloglog-calculator.md): Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
