# Redis Cache Hit Rate Calculator

> 99% to 90% is ten times the backend load. Translate a cache hit rate into backend request rate and average latency.

- Canonical page: https://www.cloudopstoolkit.com/redis-cache-hit-rate-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A high hit rate

Where the backend sees very little, and a small drop changes that sharply

```
requests-per-second: 50000
hit-rate: 99
backend-latency-ms: 40
```

Produces: `REDIS-CACHE-NONLINEAR`

### A degraded cache

The same traffic at 80%, which is four times the backend load of 95%

```
requests-per-second: 50000
hit-rate: 80
backend-latency-ms: 40
```

Produces: `REDIS-CACHE-STAMPEDE`

## Common mistakes

### Sizing the backend for the steady-state hit rate

**Why it goes wrong.** A restart, a flush or a mass eviction sends everything to the backend at once. The backend must survive a cold cache.

**Instead.** Size for the cold case, or add a stampede guard so only one request per key repopulates.

### Setting the same TTL on a batch of keys

**Why it goes wrong.** They expire together and produce a synchronised miss spike.

**Instead.** Jitter the TTLs by a random fraction.

### Reporting the average latency

**Why it goes wrong.** Hits and misses are orders of magnitude apart, so the average describes almost no real request.

**Instead.** Report percentiles. The p99 is roughly the backend latency once misses exceed 1%.

## Others in Redis

- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Encoding Threshold Calculator](https://www.cloudopstoolkit.com/redis-encoding-threshold-calculator.md): Find the exact point where a hash, set or sorted set stops using the compact encoding. Crossing it costs 1.5 to 3.4 times the memory, and nothing warns you.
- [Redis Bitmap Memory Calculator](https://www.cloudopstoolkit.com/redis-bitmap-memory-calculator.md): A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
