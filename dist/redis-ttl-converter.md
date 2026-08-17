# Redis TTL Converter

> -1 and -2 are not durations. Convert TTL values between seconds, milliseconds and human durations, and get the EXPIRE or PEXPIRE command to set them.

- Canonical page: https://www.cloudopstoolkit.com/redis-ttl-converter/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The two sentinels

-1 and -2 are replies, not durations, and mean very different things

```
3600
-1
-2
```

Produces: `REDIS-TTL-NOKEY`

### Human durations

A duration converted to the EXPIRE and PEXPIRE calls that set it

```
3d
90m
12h
```

Produces: `undefined`

## Common mistakes

### Treating -1 and -2 as durations

**Why it goes wrong.** They are sentinels. -1 means the key exists with no expiry and -2 means it does not exist, so a dashboard averaging TTLs quietly folds negative numbers into the mean.

**Instead.** Filter them out and count them separately. They answer a different question from a remaining lifetime.

### Refreshing a value with a plain SET

**Why it goes wrong.** SET clears an existing expiry. A refresh path written this way silently makes keys permanent, which shows up as a cache that stops evicting and grows.

**Instead.** SET ... KEEPTTL to preserve it, or SET ... EX to set both atomically.

### Setting the key and its expiry in two commands

**Why it goes wrong.** If the process dies between them the key exists with no TTL, forever. It is also two round trips.

**Instead.** SET key value EX seconds does both atomically in one call.

## Others in Redis

- [Redis Memory Unit Converter](https://www.cloudopstoolkit.com/redis-memory-unit-converter.md): Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md): Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
