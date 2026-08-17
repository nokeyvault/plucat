# Redis RDB and AOF Size Calculator

> The fork needs memory, not disk. Estimate RDB and AOF disk needs, including the peak during a rewrite when both copies exist.

- Canonical page: https://www.cloudopstoolkit.com/redis-persistence-size-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A write-heavy instance

Where the AOF grows quickly and rewrites are frequent

```
dataset: 20gb
writes-per-second: 20000
bytes-per-write: 200
```

Produces: `REDIS-PERSIST-FORK`

### A read-heavy instance

The same dataset with light writes, where the AOF barely grows

```
dataset: 20gb
writes-per-second: 200
bytes-per-write: 150
```

Produces: `REDIS-PERSIST-PEAK`

## Common mistakes

### Sizing the machine for the dataset only

**Why it goes wrong.** BGSAVE and AOF rewrite fork. Copy-on-write means the extra memory needed is proportional to what is WRITTEN during the save, and on a busy instance approaches a full second copy.

**Instead.** Size for the fork. This is the most common cause of a Redis instance being OOM killed.

### Provisioning disk for the dataset size

**Why it goes wrong.** A rewrite needs the old and the new AOF at the same time, plus the RDB.

**Instead.** Provision for the peak. A full disk during a rewrite stops writes with MISCONF.

### Leaving stop-writes-on-bgsave-error off

**Why it goes wrong.** Its default of yes makes a failed save loud. Turning it off means a full disk produces no symptom until you need the snapshot.

**Instead.** Leave it on, and alert on rdb_last_bgsave_status.

## Others in Redis

- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.
- [Redis Replication Bandwidth Calculator](https://www.cloudopstoolkit.com/redis-replication-bandwidth-calculator.md): Work out replication traffic per replica and how many seconds of disconnection the backlog covers before a full resync of the whole dataset is forced.
- [Redis Connection Pool Calculator](https://www.cloudopstoolkit.com/redis-connection-pool-calculator.md): Size a client connection pool against maxclients and against what a single-threaded server can actually do.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
