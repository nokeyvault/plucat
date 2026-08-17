# Redis Encoding Threshold Calculator

> One field more, several times the memory. Find the exact point where a hash, set or sorted set stops using the compact encoding. Crossing it costs 1.5 to 3.4 times the memory, and nothing warns you.

- Canonical page: https://www.cloudopstoolkit.com/redis-encoding-threshold-calculator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### At the default threshold

A hash near 128 fields, showing the cost either side of the cliff

```
type: hash
keys: 1000000
elements: 100
value-bytes: 32
```

Produces: `REDIS-CAP-CLIFF`

### Already past it

A collection that is already using the pointer-based encoding

```
type: hash
keys: 1000000
elements: 500
value-bytes: 32
```

Produces: `REDIS-CAP-OVER`

## Common mistakes

### Raising the threshold without understanding the trade

**Why it goes wrong.** A listpack is a flat array, so lookups within it are linear. Raising the limit to 5000 saves memory and makes every field access scan.

**Instead.** Raise it modestly, and only where the collection is read whole rather than by field.

### Assuming the threshold applies to the value only

**Why it goes wrong.** Both hash-max-listpack-entries and hash-max-listpack-value apply. One long field name or value converts the whole key.

**Instead.** Check both. A single outlier converts the key permanently.

### Expecting the encoding to convert back

**Why it goes wrong.** Redis never converts a collection back to the compact encoding, even after elements are removed.

**Instead.** The conversion is one way. Only recreating the key restores it.

## Related, and why

| Tool | Why |
|---|---|
| [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md) | if you want the memory total rather than the threshold itself, because that applies this cliff across a whole keyspace |

## Others in Redis

- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis Key Name Validator](https://www.cloudopstoolkit.com/redis-key-name-validator.md): Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
