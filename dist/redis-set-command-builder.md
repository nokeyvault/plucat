# Redis SET Command Builder

> A plain SET clears the TTL. Build a Redis SET command with EX, NX, XX, KEEPTTL and GET, and see which combinations need Redis 7 and which silently drop an expiry.

- Canonical page: https://www.cloudopstoolkit.com/redis-set-command-builder/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### The default that clears a TTL

No expiry and no KEEPTTL, so an existing expiry is discarded

```
key: session:abc
value: hello
expiry: 
ttl-seconds: 
```

Produces: `REDIS-SET-TTL-LOST`

### A lock

SET NX with an expiry, and why releasing it needs more than DEL

```
key: lock:orders
value: token-123
mode: only-if-new
expiry: seconds
ttl-seconds: 30
```

Produces: `REDIS-SET-NX-LOCK`

## Common mistakes

### Rewriting a key with a plain SET and expecting the TTL to survive

**Why it goes wrong.** It does not. The expiry is discarded and the key becomes permanent.

**Instead.** Pass KEEPTTL, or set the expiry again.

### Releasing a SET NX lock with DEL

**Why it goes wrong.** If your lock already expired, DEL removes whoever holds it now.

**Instead.** Use a Lua compare-and-delete against your token.

### Using SETEX and a separate SETNX for a lock

**Why it goes wrong.** Two commands are not atomic, so the process can die between them and leave a key with no expiry.

**Instead.** One SET with NX and EX together.

### Assuming NX with GET works everywhere

**Why it goes wrong.** It is a syntax error before Redis 7.0.

**Instead.** Check the server version, or use a script.

## Others in Redis

- [Redis Command to RESP](https://www.cloudopstoolkit.com/redis-command-to-resp.md): Turn a redis-cli command into the RESP bytes a client actually sends, with the byte count.
- [redis.conf to CONFIG SET](https://www.cloudopstoolkit.com/redis-conf-to-config-set.md): Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.
- [Redis ZRANGE Query Builder](https://www.cloudopstoolkit.com/redis-zrange-builder.md): Build a Redis ZRANGE query by index, score or lex, with REV and LIMIT, and avoid the reversed bounds that silently return nothing.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
