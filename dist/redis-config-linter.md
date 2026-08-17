# Redis Production Config Linter

> The settings that cause incidents. Check a redis.conf against the failures that actually happen: no password on an exposed bind, no maxmemory, and noeviction on a cache.

- Canonical page: https://www.cloudopstoolkit.com/redis-config-linter/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Exposed with no password

The configuration behind essentially every public Redis compromise

```
bind 0.0.0.0
protected-mode no
port 6379
```

Produces: `REDIS-BIND-ALL`

### A cache that refuses writes

noeviction is the default, so this arrives by omission rather than by choice

```
requirepass hunter2
maxmemory 2gb
```

Produces: `REDIS-NOEVICTION`

### Persistence off

A restart loses everything, which is fine for a cache and not stated anywhere

```
requirepass hunter2
maxmemory 2gb
maxmemory-policy allkeys-lru
appendonly no
save ""
```

Produces: `REDIS-NO-PERSISTENCE`

## Common mistakes

### Adding a bind line without setting a password

**Why it goes wrong.** protected-mode only refuses outside connections while there is no password and no bind. Adding a bind removes that guard, and an unauthenticated Redis on a network is remote code execution, not just a data leak.

**Instead.** Set requirepass or ACL users before changing bind or protected-mode.

### Running a cache on the default eviction policy

**Why it goes wrong.** noeviction is the default and refuses writes at the limit while reads keep working. For a cache that is an outage arriving by omission.

**Instead.** allkeys-lru or allkeys-lfu for a cache. Keep noeviction only where the data must not be dropped.

### Choosing a volatile- policy without TTLs on the keys

**Why it goes wrong.** Those policies only evict keys that have a TTL. With no TTLs there is nothing eligible, so they behave exactly like noeviction and the failure looks like a broken policy.

**Instead.** Confirm keys actually get a TTL, or use the allkeys- variant.

## Others in Redis

- [Redis ACL Validator](https://www.cloudopstoolkit.com/redis-acl-validator.md): Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.
- [redis.conf to CONFIG SET](https://www.cloudopstoolkit.com/redis-conf-to-config-set.md): Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
