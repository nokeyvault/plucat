# Redis Cluster Config Generator

> Three primaries, and the bus port open. Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.

- Canonical page: https://www.cloudopstoolkit.com/redis-cluster-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Two primaries

Below three, no majority exists, so failover cannot happen

```
primaries: 2
replicas-per-primary: 1
```

Produces: `REDIS-GEN-CLUSTER-MIN`

### No replicas

Losing one primary stops the whole cluster under the default setting

```
primaries: 3
replicas-per-primary: 0
```

Produces: `REDIS-GEN-CLUSTER-NOREPLICA`

## Common mistakes

### Opening the client port and not the bus port

**Why it goes wrong.** Nodes gossip on the client port plus 10000. Without it every node believes the others are down while clients connect normally.

**Instead.** Open both between all nodes.

### Running fewer than three primaries

**Why it goes wrong.** Failover needs a majority of primaries, which cannot exist below three.

**Instead.** Run three, even if one would hold the data.

### Copying nodes.conf between nodes

**Why it goes wrong.** It is written by Redis and carries the node's own id and its view of the cluster. Two nodes with the same id will not form a cluster.

**Instead.** Let each node create its own.

### Leaving a database index in the connection string

**Why it goes wrong.** Cluster mode supports database 0 only, and SELECT fails on anything else.

**Instead.** Remove the index from every connection URL.

## Others in Redis

- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Cluster Sizing](https://www.cloudopstoolkit.com/redis-cluster-sizing-calculator.md): Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
