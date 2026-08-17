# Redis Config File Generator

> A redis.conf with the reasons in it. Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.

- Canonical page: https://www.cloudopstoolkit.com/redis-conf-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Bound to every interface

The one that turns a data leak into remote code execution. CONFIG SET dir plus SAVE writes a file anywhere Redis can write, so an exposed port with no password is enough.

```
role: cache
bind: 0.0.0.0
maxmemory: 4gb
```

Produces: `REDIS-GEN-BIND`

### A cache that refuses writes

noeviction on a cache, which is the Redis default and so arrives by omission rather than by choice. Reads keep working while every write fails with OOM.

```
role: cache
maxmemory-policy: noeviction
maxmemory: 2gb
```

Produces: `REDIS-GEN-NOEVICT`

### A datastore with no AOF

Snapshots alone lose every write since the last one. That is correct for a cache and is data loss for anything else.

```
role: datastore
appendonly: false
maxmemory: 8gb
```

Produces: `REDIS-GEN-NOAOF`

## Common mistakes

### Setting maxmemory to the size of the machine

**Why it goes wrong.** Replication buffers, client buffers and the fork during a save all live outside that limit, so resident memory goes above it and the kernel kills the process.

**Instead.** Leave 30 to 40 percent free.

### Leaving maxmemory-policy at the default on a cache

**Why it goes wrong.** The default is noeviction. Writes start failing at the limit while reads keep working, so the instance looks healthy and stops caching anything new.

**Instead.** Set allkeys-lru or allkeys-lfu explicitly.

### Putting requirepass in the file and committing it

**Why it goes wrong.** The credential is then in the repository history, and it outlives every rotation. Removing the line later does not remove it from history.

**Instead.** Inject it at runtime from a secret store.

### Assuming CONFIG SET changes survive a restart

**Why it goes wrong.** CONFIG SET applies immediately and is lost on restart unless CONFIG REWRITE is run. A setting fixed during an incident quietly reverts.

**Instead.** Run CONFIG REWRITE, or change the file and restart.

## Others in Redis

- [redis.conf to CONFIG SET](https://www.cloudopstoolkit.com/redis-conf-to-config-set.md): Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.
- [Redis Sentinel Config Generator](https://www.cloudopstoolkit.com/redis-sentinel-config-generator.md): Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
