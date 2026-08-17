# Redis Maxmemory Config Generator

> The limit, and the headroom it needs. Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.

- Canonical page: https://www.cloudopstoolkit.com/redis-maxmemory-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A policy that may evict nothing

volatile-lru with no TTLs behaves exactly like noeviction

```
machine-memory: 16gb
maxmemory-policy: volatile-lru
```

Produces: `REDIS-GEN-VOLATILE`

### A small machine

The headroom matters more, not less, as the machine gets smaller

```
machine-memory: 2gb
role: cache
```

Produces: `REDIS-GEN-HEADROOM`

## Common mistakes

### Setting maxmemory to the machine size

**Why it goes wrong.** The fork during a background save needs memory proportional to the write rate, and it comes from outside the limit. The kernel kills the process during the save.

**Instead.** Use about 65 percent, and less if writes are heavy.

### Choosing a volatile- policy without setting TTLs

**Why it goes wrong.** Nothing is eligible for eviction, so writes fail at the limit exactly as they would under noeviction.

**Instead.** Confirm keys get a TTL, or use the allkeys- variant.

### Setting the container memory limit equal to maxmemory

**Why it goes wrong.** Resident size is always larger, so the container is killed instead of the policy applying.

**Instead.** Set the container limit above maxmemory.

### Leaving maxmemory-samples at 5

**Why it goes wrong.** LRU and LFU are approximate: Redis samples that many keys and evicts the best of the sample. At 5 the choice is noticeably worse than true LRU.

**Instead.** Use 10 unless CPU is the bottleneck.

## Others in Redis

- [Redis Eviction Policy Simulator](https://www.cloudopstoolkit.com/redis-eviction-simulator.md): Work out what happens at maxmemory under each policy. The trap is volatile-lru with keys that have no TTL, which silently behaves exactly like refusing writes.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.
- [Redis Sentinel Config Generator](https://www.cloudopstoolkit.com/redis-sentinel-config-generator.md): Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
