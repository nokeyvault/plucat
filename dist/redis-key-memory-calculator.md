# Redis Key Count to Memory

> The fixed cost per key. How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.

- Canonical page: https://www.cloudopstoolkit.com/redis-key-memory-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Small values

An 8 byte value under a 30 byte key, where overhead is most of the cost

```
keys: 1000000
key-bytes: 30
value-bytes: 8
```

Produces: `REDIS-CAP-SMALLVALUE`

### Larger values

A 1 KB value, where the data dominates and overhead is noise

```
keys: 1000000
key-bytes: 30
value-bytes: 1024
```

Produces: `undefined`

## Common mistakes

### Storing many small values as separate keys

**Why it goes wrong.** Each pays the full per-key cost. A hundred keys of 8 bytes costs far more than one hash with a hundred fields.

**Instead.** Group related values into a hash, which pays the per-key overhead once.

### Using long descriptive key prefixes

**Why it goes wrong.** The name is stored in full per key, forever. A 60 byte prefix across ten million keys is 600 MB of prefix.

**Instead.** Shorten the prefix. The saving is exact and permanent.

### Forgetting the dictionary itself

**Why it goes wrong.** The main hash table sizes to a power of two, so it is between one and two pointers per key on top of the entry.

**Instead.** Budget for it. It is invisible in any calculation based on key and value size alone.

## Related, and why

| Tool | Why |
|---|---|
| [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md) | if the keys hold hashes, sets or lists rather than plain strings, because then the encoding decides the answer and a per-key figure will understate it |

## Others in Redis

- [Redis Bitmap Memory Calculator](https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator.md): A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.
- [Redis HyperLogLog Calculator](https://www.cloudopstoolkit.com/redis-hyperloglog-calculator.md): Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.
- [Redis SCAN Iteration Planner](https://www.cloudopstoolkit.com/redis-scan-planner.md): Plan a Redis SCAN iteration with COUNT, MATCH and TYPE, and understand the duplicate guarantee that breaks naive key counting.
- [Redis Keyspace Prefix Analyzer](https://www.cloudopstoolkit.com/redis-keyspace-analyzer.md): Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
