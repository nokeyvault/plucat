# Redis Lua Script Generator

> Atomic, and short enough to stay that way. Generate a Redis Lua script for a common atomic operation, with every key passed through KEYS so it still routes correctly on a cluster.

- Canonical page: https://www.cloudopstoolkit.com/redis-lua-script-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A counter with a ceiling

The TTL is set on the first write only, so the window does not slide

```
operation: atomic-counter
```

Produces: `REDIS-GEN-LUA-TTL`

### Delete only if unchanged

The comparison and the delete happen with nothing in between

```
operation: compare-and-delete
```

Produces: `REDIS-GEN-LUA-KEYS`

## Common mistakes

### Building a key name inside the script

**Why it goes wrong.** Redis Cluster routes by the keys in KEYS. A key constructed in the body is invisible to routing, so the script works on one instance and breaks when the data is sharded.

**Instead.** Compute key names in the client and pass them in KEYS.

### Expecting a failed script to roll back

**Why it goes wrong.** Atomic means uninterrupted, not transactional. Commands that already ran stay applied when a later one raises.

**Instead.** Validate everything before the first write.

### Iterating a large collection inside a script

**Why it goes wrong.** The whole server is stopped for the duration. Once it passes busy-reply-threshold, SCRIPT KILL will not work if the script has written.

**Instead.** Bound the work, or do it in the client across several calls.

### Sending only EVALSHA and never the body

**Why it goes wrong.** The script cache is in memory and is not replicated. After a restart or a failover every call fails with NOSCRIPT.

**Instead.** Handle NOSCRIPT by resending the script once.

### Getting the key count wrong in EVALSHA

**Why it goes wrong.** The number after the sha is the key count. Too low and the extra names land in ARGV, so the script reads empty values and does nothing, silently.

**Instead.** Count the keys, and let the client library do it.

## Others in Redis

- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis ACL Generator](https://www.cloudopstoolkit.com/redis-acl-generator.md): Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
