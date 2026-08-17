# redis.conf Validator

> Will Redis start with this file?. Parse a redis.conf and find what stops Redis starting or silently does nothing, like a directive set twice where only the last counts.

- Canonical page: https://www.cloudopstoolkit.com/redis-conf-validator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Set twice

Redis silently uses the last one, so the edit above it does nothing

```
maxmemory 1gb
appendonly yes
maxmemory 2gb
```

Produces: `CONF-DUPLICATE`

### An invalid policy

A value that stops the server starting, named exactly

```
maxmemory 1gb
maxmemory-policy allkeys-mru
```

Produces: `CONF-POLICY`

## Common mistakes

### Editing a directive that appears twice in the file

**Why it goes wrong.** Redis uses the last occurrence and ignores earlier ones silently. An edit made above another copy has no effect and looks like Redis ignored it.

**Instead.** Search the whole file for the directive before changing it.

### Splitting config lines on whitespace when reading them

**Why it goes wrong.** Values can be quoted. `save ""` disables snapshotting entirely, and a naive split reads it as something else.

**Instead.** Respect the quoting, which is the same splitter Redis uses for inline commands.

### Putting an include at the top and expecting it to win

**Why it goes wrong.** Includes are processed positionally, so a file included at the top is overridden by everything below it, and one at the end overrides everything above.

**Instead.** Place the include according to which side you want to win, and say so in a comment.

## Others in Redis

- [redis.conf to CONFIG SET](https://www.cloudopstoolkit.com/redis-conf-to-config-set.md): Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.
- [Redis ACL Validator](https://www.cloudopstoolkit.com/redis-acl-validator.md): Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Key Name Validator](https://www.cloudopstoolkit.com/redis-key-name-validator.md): Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
