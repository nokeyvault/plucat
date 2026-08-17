# Redis Glob Pattern Tester

> Redis globs are not shell globs. Test a KEYS or SCAN MATCH pattern against real key names, using Redis's own matcher.

- Canonical page: https://www.cloudopstoolkit.com/redis-glob-pattern-tester/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A prefix match

A single star crosses colons, because Redis keys have no path structure

```
user:1000:profile
user:1000:session
admin:1:profile
cache:user:1000
```

Produces: `undefined`

### KEYS * on production

The pattern that walks the entire keyspace and blocks the server while it does

```
user:1000:profile
session:abc
cache:xyz
```

Produces: `REDIS-GLOB-0`

## Common mistakes

### Using `**` expecting it to cross a separator

**Why it goes wrong.** Redis collapses consecutive stars, so `**` is exactly `*`. Redis keys have no path structure for a recursive star to descend.

**Instead.** Use a single `*`, which already crosses colons.

### Writing `{a,b}` as alternation

**Why it goes wrong.** Redis has no brace expansion; those are five literal characters. In cluster mode braces mean a hash tag, so the pattern can accidentally interact with routing.

**Instead.** Run two SCAN calls, or use a character class if the alternatives are single characters.

### Running KEYS on a production instance

**Why it goes wrong.** KEYS walks the entire keyspace in one blocking operation. On a large instance that is a stall for every other client, caused by a command that looks read-only and harmless.

**Instead.** SCAN with MATCH, which returns a cursor and does bounded work per call.

## Others in Redis

- [Redis SCAN Iteration Planner](https://www.cloudopstoolkit.com/redis-scan-planner.md): Plan a Redis SCAN iteration with COUNT, MATCH and TYPE, and understand the duplicate guarantee that breaks naive key counting.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis Bigkeys Output Analyzer](https://www.cloudopstoolkit.com/redis-bigkeys-analyzer.md): Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
