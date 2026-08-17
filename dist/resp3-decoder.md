# Redis RESP2 vs RESP3 Reply Decoder

> What the same reply looks like on each protocol. Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.

- Canonical page: https://www.cloudopstoolkit.com/resp3-decoder/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A RESP3 map

What a RESP2 client would have received instead: a flat array it has to pair up itself

```
%2\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n7.2.4\r\n
```

Produces: `REDIS-RESP3`

### Identical on both

A reply using no RESP3 types, which decodes the same whether or not the client sent HELLO 3

```
*2\r\n$3\r\nfoo\r\n:42\r\n
```

Produces: `undefined`

## Common mistakes

### Assuming a client upgrade cannot change reply shapes

**Why it goes wrong.** RESP3 is negotiated per connection with HELLO 3. The same command returns a flat array on RESP2 and a real map on RESP3, so code indexing by position breaks.

**Instead.** Check whether your client sends HELLO 3, and read replies by key rather than by index where the protocol allows it.

### Relying on the order of a set reply

**Why it goes wrong.** SMEMBERS on RESP2 returns an array, which implies an order that does not exist. On RESP3 it is a set and the client may hand you an unordered collection.

**Instead.** Sort explicitly if order matters. It never came from Redis.

## Related, and why

| Tool | Why |
|---|---|
| [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md) | if you only need to read one reply, because that decodes either protocol without the version comparison |

## Others in Redis

- [Redis ACL Rule Decoder](https://www.cloudopstoolkit.com/redis-acl-decoder.md): Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.
- [Redis Keyspace Notification Flags](https://www.cloudopstoolkit.com/redis-keyspace-notification-flags.md): Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
