# Redis Stream ID Parser

> The first half is a millisecond timestamp. Parse stream IDs into a timestamp and a sequence, and explain the special forms.

- Canonical page: https://www.cloudopstoolkit.com/redis-stream-id-parser/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Seconds instead of milliseconds

An ID a thousand times too small, which sorts before every real entry

```
1700000000-0
```

Produces: `REDIS-STREAMID-SECONDS`

### The special forms

Why passing 0 to XREADGROUP re-reads the pending list forever

```
1700000000000-0
$
>
*
-
```

Produces: `REDIS-STREAMID-NEW`

## Common mistakes

### Building an ID from a seconds timestamp

**Why it goes wrong.** The first half is milliseconds. A seconds value is a thousand times too small, so it sorts before every real entry and XRANGE from it returns the whole stream.

**Instead.** Multiply by 1000, or let the server generate the ID with `*`.

### Passing 0 to XREADGROUP expecting new messages

**Why it goes wrong.** Any ID other than `>` returns that consumer's PENDING entries, so the consumer re-reads its own unacknowledged messages forever and never sees anything new.

**Instead.** Use `>` for new messages. Use 0 deliberately, and only to recover the pending list.

### Generating IDs client-side to control ordering

**Why it goes wrong.** Every ID has to beat the stream's current top or XADD is rejected, and coordinating that across producers is not worth doing.

**Instead.** XADD with `*` and let the server handle both the clock and the sequence.

## Others in Redis

- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis Connection URL Parser](https://www.cloudopstoolkit.com/redis-url-parser.md): Break a redis:// or rediss:// URL into its parts and flag what is wrong with it.
- [Redis CLUSTER NODES Parser](https://www.cloudopstoolkit.com/redis-cluster-nodes-parser.md): Parse CLUSTER NODES output into a readable topology and check slot coverage.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
