# Redis Bitmap Memory Calculator

> Sized by the highest bit, not the set ones. A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.

- Canonical page: https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A sparse bitmap

Five thousand bits set across a million offsets, where a set is far smaller

```
highest-bit: 1000000
set-bits: 5000
```

Produces: `REDIS-BITMAP-SPARSE`

### Daily active users

One bitmap per day for a month, at a realistic density

```
highest-bit: 1000000
set-bits: 400000
keys: 30
```

Produces: `REDIS-BITMAP-DENSE`

## Common mistakes

### Using a bitmap for sparse ids

**Why it goes wrong.** The allocation is decided by the highest id, so one user with id 50 million costs 6 MB on its own.

**Instead.** Use a set below roughly 1 in 64 density, or remap ids to a dense range.

### Assuming SETBIT is cheap on a new key

**Why it goes wrong.** It allocates the whole string up to that offset in one go, which on a large offset is a noticeable pause on the main thread.

**Instead.** Pre-size deliberately, or avoid very large offsets.

### Forgetting BITCOUNT is O(N)

**Why it goes wrong.** It scans the whole string. On a 100 MB bitmap that blocks the server for the duration.

**Instead.** Use the range form, or keep a counter alongside.

## Others in Redis

- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis HyperLogLog Calculator](https://www.cloudopstoolkit.com/redis-hyperloglog-calculator.md): Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.
- [Redis Memory Unit Converter](https://www.cloudopstoolkit.com/redis-memory-unit-converter.md): Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
