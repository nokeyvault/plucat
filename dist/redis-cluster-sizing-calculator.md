# Redis Cluster Sizing

> Only 60% of each node is usable. Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.

- Canonical page: https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A large dataset

400 GB across 64 GB nodes with one replica each

```
dataset: 400gb
node-memory: 64gb
replicas: 1
```

Produces: `REDIS-CLUSTER-HEADROOM`

### No replicas

The same cluster with no failover, which is a cluster that cannot survive a node loss

```
dataset: 400gb
node-memory: 64gb
replicas: 0
```

Produces: `REDIS-CLUSTER-NOREPLICA`

## Common mistakes

### Setting maxmemory to the machine's memory

**Why it goes wrong.** Replication buffers, client output buffers and the copy-on-write during a BGSAVE all sit outside it. The process is then OOM killed during a save.

**Instead.** 60 to 70% of the machine is the usual starting point.

### Running a cluster with fewer than three primaries

**Why it goes wrong.** Failover needs a majority of primaries to agree a node is down, which is impossible below three.

**Instead.** Three primaries minimum, even when one would hold the data.

### Assuming an even slot split means even load

**Why it goes wrong.** Slots are the unit of assignment, not of work. A hash tag concentrating a large tenant puts all of it on one node.

**Instead.** Check per-node memory, not slot counts.

## Others in Redis

- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Cluster Config Generator](https://www.cloudopstoolkit.com/redis-cluster-config-generator.md): Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.
- [Redis RDB and AOF Size Calculator](https://www.cloudopstoolkit.com/redis-persistence-size-calculator.md): Estimate RDB and AOF disk needs, including the peak during a rewrite when both copies exist.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
