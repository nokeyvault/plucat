# Redis Sentinel Config Generator

> Failover that can actually be authorised. Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.

- Canonical page: https://www.cloudopstoolkit.com/redis-sentinel-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Two sentinels

Losing one leaves no majority, so failover can never be authorised

```
master-name: mymaster
sentinels: 2
```

Produces: `REDIS-GEN-SENTINEL-TOOFEW`

### An even number

Four buys nothing over three and makes a split vote possible

```
master-name: mymaster
sentinels: 4
```

Produces: `REDIS-GEN-SENTINEL-EVEN`

## Common mistakes

### Running two sentinels

**Why it goes wrong.** A majority of two is two, so losing either one makes failover impossible. Two sentinels detect an outage and can do nothing about it.

**Instead.** Run three, on three separate hosts.

### Lowering the quorum to make failover easier

**Why it goes wrong.** The quorum only controls agreement that the primary is down. The majority requirement for performing the failover is separate and cannot be lowered.

**Instead.** Add sentinels rather than lowering the quorum.

### Pointing clients at the primary's address

**Why it goes wrong.** After a promotion the client keeps writing to the old primary, which now rejects writes with READONLY.

**Instead.** Use the client library's Sentinel support.

### Deploying sentinel.conf from configuration management on every restart

**Why it goes wrong.** Sentinel rewrites the file to record the current primary and its peers. Overwriting it discards that state.

**Instead.** Template it once, then exclude it.

## Others in Redis

- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.
- [Redis Cluster Config Generator](https://www.cloudopstoolkit.com/redis-cluster-config-generator.md): Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
