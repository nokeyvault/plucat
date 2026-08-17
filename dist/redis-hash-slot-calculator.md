# Redis Hash Slot Calculator

> Which of the 16,384 slots does this key land in?. CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.

- Canonical page: https://www.cloudopstoolkit.com/redis-hash-slot-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A tag that works

Two keys sharing a hash tag land in the same slot, which is what makes a multi-key command over them legal

```
{user1000}:profile
{user1000}:sessions
{user1000}:cart
```

Produces: `undefined`

### Braces that do nothing

Empty braces are not a tag, so the whole key is hashed and the co-location the author expected does not happen

```
{}user:1000:profile
{}user:1000:sessions
```

Produces: `REDIS-TAG-INERT`

### Untagged siblings

Keys that look related are spread across slots, so MGET over them is rejected

```
user:1000:profile
user:1000:sessions
user:1000:cart
```

Produces: `REDIS-CROSSSLOT`

## Common mistakes

### Writing `{}` as a hash tag

**Why it goes wrong.** Empty braces are not a tag. Redis hashes the whole key including the braces, so keys the author believes are co-located are spread across slots.

**Instead.** A tag needs at least one byte between the braces. `{user1000}:profile`, never `{}user1000:profile`.

### Assuming an even slot split means an even key split

**Why it goes wrong.** Slots are the unit of assignment, not of work. A tag used by a large tenant puts all of that tenant's keys in one slot, and no rebalance can separate them.

**Instead.** Choose the tag so it partitions the data, usually per user or per tenant, not per batch or per job.

### Reading the node column as the real topology

**Why it goes wrong.** Slot-to-node assignment lives in the cluster and changes with every resharding. Nothing computed in a browser can know it.

**Instead.** Use CLUSTER NODES or CLUSTER SLOTS for the actual mapping. The node column here only illustrates distribution.

## Others in Redis

- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Cluster Slot Distribution](https://www.cloudopstoolkit.com/redis-cluster-slot-visualizer.md): Show how the 16,384 slots are shared across primaries, how far each is from an even split, and exactly which ranges nobody owns.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis Encoding Threshold Calculator](https://www.cloudopstoolkit.com/redis-encoding-threshold-calculator.md): Find the exact point where a hash, set or sorted set stops using the compact encoding. Crossing it costs 1.5 to 3.4 times the memory, and nothing warns you.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
