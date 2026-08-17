# Kafka Record Header Viewer

> Headers are a list, not a map. Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.

- Canonical page: https://www.cloudopstoolkit.com/kafka-record-header-viewer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Tracing headers

W3C traceparent and content-type recognised, with their byte cost against the message limit

```
traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01
content-type: application/json
```

Produces: `KHDR_RECOGNISED`

### Many small headers

Header overhead adds up, and it counts against max.message.bytes like any other bytes

```
app: orders
version: 3
region: eu-west-1
retry-count: 0
source: api
```

Produces: `undefined`

## Common mistakes

### Forgetting headers count toward the message size

**Why it goes wrong.** Headers are part of the record and count against max.message.bytes. Many small headers on a small value is mostly headers.

**Instead.** Include them when sizing.

### Putting large values in headers

**Why it goes wrong.** Headers are not compressed independently and are read by every consumer, including ones that ignore them.

**Instead.** Keep them small. Put payload in the value.

### Assuming header keys are unique

**Why it goes wrong.** The record header API is a list, not a map, so the same key can appear more than once and clients differ on which wins.

**Instead.** Read all of them, or ensure the producer writes each key once.

## Others in Kafka

- [Kafka CRC32C Calculator](https://www.cloudopstoolkit.com/kafka-crc32c-calculator.md): Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified.
- [Kafka ACL Permission Matrix Viewer](https://www.cloudopstoolkit.com/kafka-acl-viewer.md): Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.
- [Kafka Streams Topology Viewer](https://www.cloudopstoolkit.com/kafka-streams-topology-viewer.md): Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.
- [Kafka Message Payload Decoder](https://www.cloudopstoolkit.com/kafka-message-decoder.md): Decode a Kafka record payload from base64 or hex and find out what it actually is.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
