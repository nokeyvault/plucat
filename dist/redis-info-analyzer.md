# Redis INFO Analyzer

> The numbers INFO does not print. Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.

- Canonical page: https://www.cloudopstoolkit.com/redis-info-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Swapping

A fragmentation ratio below 1, the worst signal in INFO

```
# Memory
used_memory:3221225472
maxmemory:4294967296
mem_fragmentation_ratio:0.72
# Stats
keyspace_hits:12000
keyspace_misses:48000
evicted_keys:91043
```

Produces: `INFO-MEMORY-FRAGMENTATION-RATIO`

### Writes refused

A failed background save, which makes Redis reject every write with MISCONF

```
# Persistence
rdb_last_bgsave_status:err
# Memory
used_memory:1000000
maxmemory:0
```

Produces: `INFO-LAST-BACKGROUND-SAVE`

### A healthy instance

What normal looks like, so the concerning values above are recognisable

```
# Server
redis_version:7.2.4
# Memory
used_memory:1073741824
maxmemory:4294967296
mem_fragmentation_ratio:1.08
# Stats
keyspace_hits:98000
keyspace_misses:2000
evicted_keys:0
```

Produces: `INFO-CUMULATIVE`

## Common mistakes

### Reading a single INFO sample as a rate

**Why it goes wrong.** keyspace_hits, expired_keys, evicted_keys and the rest count from startup. On an instance up for a month, a collapse an hour ago is averaged away to nothing.

**Instead.** Take two samples a minute apart and subtract. The difference is the rate.

### Ignoring a fragmentation ratio below 1

**Why it goes wrong.** Below 1 means the OS has swapped part of the dataset to disk. Redis is single threaded, so a page fault stalls every client. It is the worst number in INFO and it looks like a small one.

**Instead.** Fix the memory pressure or disable swap for the process. Tuning Redis will not help.

### Treating evicted_keys and expired_keys as the same thing

**Why it goes wrong.** Expired means a TTL elapsed, which was intended. Evicted means memory pressure removed a key that had not expired, which for a datastore is silent data loss.

**Instead.** Alert on evicted_keys separately, and at a threshold of zero for anything that is not a cache.

## Others in Redis

- [Redis SLOWLOG Analyzer](https://www.cloudopstoolkit.com/redis-slowlog-analyzer.md): Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.
- [Redis Bigkeys Output Analyzer](https://www.cloudopstoolkit.com/redis-bigkeys-analyzer.md): Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.
- [Redis CLIENT LIST Analyzer](https://www.cloudopstoolkit.com/redis-client-list-analyzer.md): Read Redis CLIENT LIST output to find MONITOR sessions, slow consumers with large output buffers, and connection leaks.
- [Redis LATENCY Report Analyzer](https://www.cloudopstoolkit.com/redis-latency-analyzer.md): Read Redis LATENCY LATEST output and see what caused each spike, including why an empty report usually means the monitor was never enabled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
