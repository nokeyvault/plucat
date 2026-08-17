# Redis Cluster Slot Distribution

> Who owns how much, and what is missing. Show how the 16,384 slots are shared across primaries, how far each is from an even split, and exactly which ranges nobody owns.

- Canonical page: https://www.cloudopstoolkit.com/redis-cluster-slot-visualizer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An uneven split

One primary holding most of the slots, and how far from even that is

```
a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-15000
e4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 15001-16383
```

Produces: `CLUSTER-SKEW`

### An even split

What a rebalanced cluster looks like, which is still not proof of even load

```
a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191
e4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 8192-16383
```

Produces: `CLUSTER-NO-REPLICA`

## Common mistakes

### Rebalancing slots to fix uneven memory

**Why it goes wrong.** Slots are not keys and not bytes. One slot can hold one small string or a hash with millions of fields, so two nodes with identical slot counts can differ by an order of magnitude.

**Instead.** Compare used_memory per node from INFO first, then decide whether slot movement is the right lever.

### Adding a node and expecting it to take traffic

**Why it goes wrong.** A new primary joins with zero slots and stays idle until slots are moved to it. It is not a load balancer pool.

**Instead.** Run redis-cli --cluster rebalance after adding, during a quiet period.

## Others in Redis

- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.
- [Redis Cluster Config Generator](https://www.cloudopstoolkit.com/redis-cluster-config-generator.md): Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
