# Redis Persistence Config Generator

> How much you can afford to lose. Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.

- Canonical page: https://www.cloudopstoolkit.com/redis-persistence-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Nothing written to disk

The right answer for a pure cache, and data loss for anything else

```
durability: none
```

Produces: `REDIS-GEN-NONE`

### Every write waits for an fsync

The strongest durability, and roughly an order of magnitude slower

```
durability: strict
```

Produces: `REDIS-GEN-FSYNC-ALWAYS`

## Common mistakes

### Sizing the machine for the dataset and not the fork

**Why it goes wrong.** A background save forks, and copy-on-write means the extra memory is proportional to the writes during the save. On a write-heavy instance that approaches a second copy.

**Instead.** Size for the peak during a save.

### Choosing appendfsync always for safety

**Why it goes wrong.** It costs roughly an order of magnitude in throughput to remove a one second window that almost nobody actually needs removed.

**Instead.** Use everysec unless you can state why one second matters.

### Turning off stop-writes-on-bgsave-error

**Why it goes wrong.** It is usually turned off to stop an alert. It makes a failed save silent, so a full disk produces no symptom until the snapshot is needed.

**Instead.** Leave it on and fix the underlying failure.

### Backing up by copying the AOF while it is being written

**Why it goes wrong.** The copy can land mid-rewrite and be unusable. There is no lock to tell you this happened.

**Instead.** Copy the RDB, or use BGSAVE and copy the result.

## Others in Redis

- [Redis RDB and AOF Size Calculator](https://www.cloudopstoolkit.com/redis-persistence-size-calculator.md): Estimate RDB and AOF disk needs, including the peak during a rewrite when both copies exist.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.
- [Redis Sentinel Config Generator](https://www.cloudopstoolkit.com/redis-sentinel-config-generator.md): Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
