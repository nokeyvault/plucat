# Redis Command to RESP

> Exactly what your client puts on the socket. Turn a redis-cli command into the RESP bytes a client actually sends, with the byte count.

- Canonical page: https://www.cloudopstoolkit.com/redis-command-to-resp/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Quoted argument

A value containing a space is one argument, and the byte count reflects it

```
SET greeting "hello world"
```

Produces: `undefined`

### Unclosed quote

The quoting mistake behind most wrong number of arguments errors

```
SET greeting "hello world
```

Produces: `REDIS-QUOTE`

## Common mistakes

### Leaving a value with spaces unquoted

**Why it goes wrong.** `SET k hello world` is four arguments and an error. redis-cli splits on whitespace outside quotes, which is where wrong number of arguments comes from.

**Instead.** Quote it: `SET k "hello world"`.

### Using the inline command form in a client

**Why it goes wrong.** It cannot carry a value containing a space, a newline or a null byte, and it cannot express an empty argument. It exists for telnet, not for clients.

**Instead.** Send the array-of-bulk-strings form, which has none of those limits.

## Others in Redis

- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis SET Command Builder](https://www.cloudopstoolkit.com/redis-set-command-builder.md): Build a Redis SET command with EX, NX, XX, KEEPTTL and GET, and see which combinations need Redis 7 and which silently drop an expiry.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md): Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
