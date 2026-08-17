# Redis Keyspace Notification Flags

> Why your events never arrive. Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.

- Canonical page: https://www.cloudopstoolkit.com/redis-keyspace-notification-flags/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Publishes nothing

Event classes selected with no channel to publish them on, which is silent

```
A
```

Produces: `NOTIFY-NO-CHANNEL`

### The usual value

What KEA actually covers, and the two event types it leaves out

```
notify-keyspace-events "KEA"
```

Produces: `NOTIFY-A-INCOMPLETE`

### Expiry events only

A narrow selection, with the warning that expired events are not a timer

```
Ex
```

Produces: `NOTIFY-EXPIRED-LATE`

## Common mistakes

### Setting `notify-keyspace-events A` and waiting for events

**Why it goes wrong.** A selects event classes but no channel, so nothing is ever published. The configuration is valid and accepted, and the result is total silence with nothing to debug.

**Instead.** Add K or E, or both. `KEA` is the usual value.

### Expecting A to include everything

**Why it goes wrong.** A expands to g$lshzxetd and deliberately excludes `n` for new-key and `m` for key-miss events, because both are very high volume.

**Instead.** Add `m` or `n` explicitly, after checking what volume that means for your workload.

### Using expired events as a scheduler

**Why it goes wrong.** The event fires when the key is actually removed, lazily on access or via a sampling cycle, not when the TTL passes. A key nobody touches can wait a long time.

**Instead.** A sorted set keyed by expiry that you poll gives you control over the precision.

### Relying on notifications not to be missed

**Why it goes wrong.** They are ordinary pub/sub. A message published while no subscriber is connected is discarded, with no buffer, no replay and no acknowledgement.

**Instead.** Use a stream with a consumer group, which has both acknowledgement and replay.

## Others in Redis

- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Keyspace Prefix Analyzer](https://www.cloudopstoolkit.com/redis-keyspace-analyzer.md): Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md): Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.
- [Redis ACL Rule Decoder](https://www.cloudopstoolkit.com/redis-acl-decoder.md): Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
