# Redis CLUSTER NODES Parser

> Read the topology, and find the gap. Parse CLUSTER NODES output into a readable topology and check slot coverage.

- Canonical page: https://www.cloudopstoolkit.com/redis-cluster-nodes-parser/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A healthy cluster

Three primaries covering all 16,384 slots, with the replica situation called out

```
07c37df 10.0.0.4:6379@16379 slave e7d1eec 0 1426238317239 4 connected
67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922
292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10923-16383
e7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460
```

Produces: `CLUSTER-NO-REPLICA`

### A missing slot

One unassigned slot, which stops the whole cluster serving

```
67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922
292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10924-16383
e7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460
```

Produces: `CLUSTER-GAPS`

### A failed node

A node a quorum agreed is down, and what that costs if it held slots

```
67ed2db 10.0.0.2:6379@16379 master,fail - 0 1426238316232 2 disconnected 8192-16383
e7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191
```

Produces: `CLUSTER-FAIL`

## Common mistakes

### Matching the flags field against `master`

**Why it goes wrong.** The node you asked carries `myself,master`, so a whole-string comparison fails on exactly one line in every output: the one describing the node you connected to.

**Instead.** Split the field on commas and check membership.

### Counting bracketed slots as coverage

**Why it goes wrong.** `[slot-<-id]` and `[slot->-id]` are migrating, not owned. Counting them makes a half-finished resharding look like a healthy cluster.

**Instead.** Count only bare slots and ranges, and report migration separately.

### Opening the client port and not the bus port

**Why it goes wrong.** Nodes gossip on the client port plus 10000. Blocking it while allowing the client port gives a cluster where every node believes every other is down, while clients connect fine.

**Instead.** Open both ports between all nodes.

## Others in Redis

- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Cluster Slot Distribution](https://www.cloudopstoolkit.com/redis-cluster-slot-visualizer.md): Show how the 16,384 slots are shared across primaries, how far each is from an even split, and exactly which ranges nobody owns.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.
- [Redis Cluster Config Generator](https://www.cloudopstoolkit.com/redis-cluster-config-generator.md): Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
