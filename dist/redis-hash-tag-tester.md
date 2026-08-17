# Redis Hash Tag Tester

> Will these keys survive a multi-key command?. Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.

- Canonical page: https://www.cloudopstoolkit.com/redis-hash-tag-tester/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### CROSSSLOT

The command will be rejected, and what to change so it is not

```
cart:1000
cart:1000:items
cart:1000:total
```

Produces: `REDIS-CROSSSLOT`

### Co-located by design

A shared tag guarantees these stay together across any resharding

```
{cart:1000}
{cart:1000}:items
{cart:1000}:total
```

Produces: `undefined`

## Common mistakes

### Relying on two untagged keys that happen to share a slot

**Why it goes wrong.** CRC16 has only 16,384 outputs, so collisions happen. The command works today and breaks the day somebody renames a key, with no warning.

**Instead.** If co-location is a requirement rather than luck, make it a hash tag.

### Expecting CROSSSLOT to depend on which node the keys are on

**Why it goes wrong.** It is a slot check, not a node check. Two slots on the same node today still fail, because the answer has to survive a resharding that has not happened yet.

**Instead.** Give the keys a shared tag, or issue one command per key.

### Tagging by operation instead of by entity

**Why it goes wrong.** A tag like `{batch1}` co-locates keys that only belong together briefly, and they stay clustered forever, producing a hot slot nothing can spread.

**Instead.** Tag the thing the keys are about: the user, the tenant, the order.

## Others in Redis

- [Redis Key Name Validator](https://www.cloudopstoolkit.com/redis-key-name-validator.md): Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.
- [Redis Cluster Compatibility Checker](https://www.cloudopstoolkit.com/redis-cluster-compatibility-checker.md): Check Redis commands for cluster mode problems: cross-slot multi-key operations, SELECT, and per-node commands read as cluster-wide.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Glob Pattern Tester](https://www.cloudopstoolkit.com/redis-glob-pattern-tester.md): Test a KEYS or SCAN MATCH pattern against real key names, using Redis's own matcher.
- [Redis Encoding Threshold Calculator](https://www.cloudopstoolkit.com/redis-encoding-threshold-calculator.md): Find the exact point where a hash, set or sorted set stops using the compact encoding. Crossing it costs 1.5 to 3.4 times the memory, and nothing warns you.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
