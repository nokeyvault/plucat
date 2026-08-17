# Redis Replication Bandwidth Calculator

> How long the backlog actually covers. Work out replication traffic per replica and how many seconds of disconnection the backlog covers before a full resync of the whole dataset is forced.

- Canonical page: https://www.cloudopstoolkit.com/redis-replication-bandwidth-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A backlog that is too small

High write rate against the 1 MB default, which covers under a second

```
writes-per-second: 50000
bytes-per-write: 200
repl-backlog-size: 1mb
dataset: 30gb
```

Produces: `REDIS-REPL-BACKLOG`

### A sized backlog

The same write rate with a backlog covering several minutes

```
writes-per-second: 50000
bytes-per-write: 200
repl-backlog-size: 3gb
dataset: 30gb
```

Produces: `REDIS-REPL-FULLSYNC`

## Common mistakes

### Leaving repl-backlog-size at the default

**Why it goes wrong.** 1 MB covers well under a second on a busy instance, so any brief disconnection forces a full resync of the whole dataset.

**Instead.** Size it for the longest expected disconnection, including a replica restart.

### Forgetting each replica multiplies outbound traffic

**Why it goes wrong.** Every replica receives the full write stream. Three replicas is three times the outbound bandwidth, and across zones it is billed.

**Instead.** Include the replica count in the network budget.

### Restarting replicas together

**Why it goes wrong.** Simultaneous full resyncs saturate the primary's network and disk at once.

**Instead.** Stagger them, and watch for the resync completing before starting the next.

## Others in Redis

- [Redis RDB and AOF Size Calculator](https://www.cloudopstoolkit.com/redis-persistence-size-calculator.md): Estimate RDB and AOF disk needs, including the peak during a rewrite when both copies exist.
- [Redis Connection Pool Calculator](https://www.cloudopstoolkit.com/redis-connection-pool-calculator.md): Size a client connection pool against maxclients and against what a single-threaded server can actually do.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
