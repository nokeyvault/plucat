# Redis Cluster Compatibility Checker

> Works now, breaks when you shard. Check Redis commands for cluster mode problems: cross-slot multi-key operations, SELECT, and per-node commands read as cluster-wide.

- Canonical page: https://www.cloudopstoolkit.com/redis-cluster-compatibility-checker/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Keys in different slots

A multi-key command that fails with CROSSSLOT once sharded

```
MGET user:1:name user:2:email
```

Produces: `REDIS-CC-CROSSSLOT`

### The same command, hash-tagged

The keys share a slot, so this one works on a cluster

```
MGET user:{42}:name user:{42}:email
```

Produces: `REDIS-CC-SAMESLOT`

## Common mistakes

### Assuming a multi-key command works because it works today

**Why it goes wrong.** On a single instance every key is in the same place. The failure appears only after sharding.

**Instead.** Hash-tag keys that are read together.

### Keeping a database index in the connection string

**Why it goes wrong.** Cluster mode has only database 0 and SELECT fails on anything else.

**Instead.** Remove the index and use key prefixes.

### Running KEYS or DBSIZE against one node for a cluster-wide answer

**Why it goes wrong.** Each node knows only its own slots, so the answer is a fraction.

**Instead.** Query every primary and combine.

### Building key names inside a Lua script

**Why it goes wrong.** Routing uses the declared KEYS. A key built in the body is invisible to it.

**Instead.** Pass every key through KEYS.

## Others in Redis

- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Cluster Slot Distribution](https://www.cloudopstoolkit.com/redis-cluster-slot-visualizer.md): Show how the 16,384 slots are shared across primaries, how far each is from an even split, and exactly which ranges nobody owns.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
