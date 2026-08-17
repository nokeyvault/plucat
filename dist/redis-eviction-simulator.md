# Redis Eviction Policy Simulator

> volatile- with no TTLs is noeviction. Work out what happens at maxmemory under each policy. The trap is volatile-lru with keys that have no TTL, which silently behaves exactly like refusing writes.

- Canonical page: https://www.cloudopstoolkit.com/redis-eviction-simulator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The default policy

noeviction, which refuses writes at the limit while reads keep working

```
maxmemory: 4gb
dataset: 3gb
```

Produces: `REDIS-EVICT-NOEVICTION`

### volatile with no TTLs

A policy that cannot evict anything, so it behaves exactly like noeviction

```
maxmemory: 4gb
dataset: 3gb
maxmemory-policy: volatile-lru
keys-with-ttl-percent: 0
```

Produces: `REDIS-EVICT-VOLATILE`

## Common mistakes

### Leaving the default on a cache

**Why it goes wrong.** noeviction refuses writes at the limit. For a cache that is an outage, and it arrives by omission rather than by decision.

**Instead.** allkeys-lru or allkeys-lfu for a cache.

### Choosing volatile- without TTLs on the keys

**Why it goes wrong.** Only keys with a TTL are eligible. With none, nothing can be evicted and writes fail exactly as with noeviction.

**Instead.** Confirm keys actually get a TTL, or use the allkeys- variant.

### Expecting LRU to be exact

**Why it goes wrong.** Redis samples maxmemory-samples keys and evicts the best of the sample, not the true least-recently-used key.

**Instead.** Raise the sample size for accuracy, at a CPU cost. LFU is usually better where a small set is hot.

## Others in Redis

- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Memory Unit Converter](https://www.cloudopstoolkit.com/redis-memory-unit-converter.md): Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
