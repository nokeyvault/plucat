# Redis RESP Protocol Decoder

> Read what the server actually sent. Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.

- Canonical page: https://www.cloudopstoolkit.com/resp-protocol-decoder/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A SET command

What a client puts on the socket: an array of bulk strings, length prefixed

```
*3\r\n$3\r\nSET\r\n$5\r\nmykey\r\n$7\r\nmyvalue\r\n
```

Produces: `undefined`

### A WRONGTYPE error

An error reply decoded and explained, rather than merely displayed

```
-WRONGTYPE Operation against a key holding the wrong kind of value\r\n
```

Produces: `REDIS-REPLY-WRONGTYPE`

### A truncated capture

A bulk string whose length prefix disagrees with the bytes that follow, located to the byte

```
*2\r\n$3\r\nfoo\r\n$10\r\nshort\r\n
```

Produces: `RESP-PARSE`

## Common mistakes

### Treating the bulk length as a character count

**Why it goes wrong.** It counts BYTES. A value holding `é` is `$2` and one holding an emoji is `$4`. A decoder using string length works until the first non-ASCII value, then desynchronises the whole stream.

**Instead.** Encode to UTF-8 first and count the bytes.

### Accepting a bare LF as a terminator

**Why it goes wrong.** RESP terminates every part with CRLF. A capture that lost its CR will decode in a lenient parser and be rejected by a real client, so the lenient parser hides the actual bug.

**Instead.** Treat a bare LF as an error and report where it is, which is what this tool does.

### Escaping data inside a bulk string

**Why it goes wrong.** There is nothing to escape. Bulk strings are length prefixed, so any byte is legal inside them including CR, LF and NUL.

**Instead.** Send the bytes as they are and set the length correctly.

## Related, and why

| Tool | Why |
|---|---|
| [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md) | if the question is what a library upgrade changed, because that shows the same reply side by side on both protocol versions |

## Others in Redis

- [Redis Command to RESP](https://www.cloudopstoolkit.com/redis-command-to-resp.md): Turn a redis-cli command into the RESP bytes a client actually sends, with the byte count.
- [Redis Connection URL Parser](https://www.cloudopstoolkit.com/redis-url-parser.md): Break a redis:// or rediss:// URL into its parts and flag what is wrong with it.
- [Redis Stream ID Parser](https://www.cloudopstoolkit.com/redis-stream-id-parser.md): Parse stream IDs into a timestamp and a sequence, and explain the special forms.
- [Redis ACL Rule Decoder](https://www.cloudopstoolkit.com/redis-acl-decoder.md): Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
