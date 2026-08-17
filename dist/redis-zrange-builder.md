# Redis ZRANGE Query Builder

> REV reverses the argument order. Build a Redis ZRANGE query by index, score or lex, with REV and LIMIT, and avoid the reversed bounds that silently return nothing.

- Canonical page: https://www.cloudopstoolkit.com/redis-zrange-builder/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A reversed range

The higher bound comes first, which is what REV requires

```
key: leaderboard
by: score
min: 100
max: 500
reverse: true
```

Produces: `REDIS-ZRANGE-REV`

### LIMIT on an index range

A combination Redis rejects, because index ranges already take start and stop

```
key: leaderboard
by: index
min: 0
max: -1
limit: 0 10
```

Produces: `REDIS-ZRANGE-LIMIT`

## Common mistakes

### Writing REV bounds low then high

**Why it goes wrong.** REV expects the higher bound first. The other order describes an empty range and returns nothing, with no error.

**Instead.** Put the high bound first when using REV.

### Paginating with an index range and LIMIT

**Why it goes wrong.** LIMIT is not valid with an index range.

**Instead.** Use BYSCORE with LIMIT offset count.

### Using BYLEX on a set with varying scores

**Why it goes wrong.** Lexicographic order only holds when every member shares a score. Otherwise the result is not alphabetical.

**Instead.** Use a single score, conventionally 0, or use BYSCORE.

### Dropping the parenthesis on an exclusive bound

**Why it goes wrong.** Bounds are inclusive by default, so the range quietly includes one extra element.

**Instead.** Keep ( attached to the value.

## Others in Redis

- [Redis SET Command Builder](https://www.cloudopstoolkit.com/redis-set-command-builder.md): Build a Redis SET command with EX, NX, XX, KEEPTTL and GET, and see which combinations need Redis 7 and which silently drop an expiry.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md): Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
