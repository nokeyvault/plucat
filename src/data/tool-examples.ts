// Worked examples for tool pages.
//
// These live here rather than in page frontmatter for one reason: a data file
// can be imported by a harness and page frontmatter cannot. That is what makes
// `expectFinding` enforceable, and `expectFinding` is the whole point.
//
// An example without it is a sample. An example with it is a claim that the
// tool still behaves a particular way, checked on every run. When a threshold
// moves or a rule id is renamed, the example stops demonstrating what its label
// says and `__check-examples.ts` fails instead of the page quietly lying.
//
// See TOOL-PAGE-PATTERN.md for the rules these follow. The short version:
// short, real, one thing each, and at least one per tool must show a PROBLEM.

export interface ToolExample {
  /** Button label. A few words. */
  label: string;
  /** One line: what this demonstrates. Not what it contains. */
  shows: string;
  /** The text loaded into the tool's input. */
  input: string;
  /**
   * A finding id this input MUST produce. Omit only for examples whose point is
   * that nothing is wrong, which should be the minority.
   */
  expectFinding?: string;
}

/** The most lines an example may have. See the pattern doc for why. */
export const MAX_EXAMPLE_LINES = 20;

export const TOOL_EXAMPLES: Record<string, ToolExample[]> = {
  // --- batch one -----------------------------------------------------------

  "redis-hash-slot-calculator": [
    {
      label: "A tag that works",
      shows: "Two keys sharing a hash tag land in the same slot, which is what makes a multi-key command over them legal",
      input: "{user1000}:profile\n{user1000}:sessions\n{user1000}:cart",
    },
    {
      label: "Braces that do nothing",
      shows: "Empty braces are not a tag, so the whole key is hashed and the co-location the author expected does not happen",
      input: "{}user:1000:profile\n{}user:1000:sessions",
      expectFinding: "REDIS-TAG-INERT",
    },
    {
      label: "Untagged siblings",
      shows: "Keys that look related are spread across slots, so MGET over them is rejected",
      input: "user:1000:profile\nuser:1000:sessions\nuser:1000:cart",
      expectFinding: "REDIS-CROSSSLOT",
    },
  ],

  "redis-hash-tag-tester": [
    {
      label: "CROSSSLOT",
      shows: "The command will be rejected, and what to change so it is not",
      input: "cart:1000\ncart:1000:items\ncart:1000:total",
      expectFinding: "REDIS-CROSSSLOT",
    },
    {
      label: "Co-located by design",
      shows: "A shared tag guarantees these stay together across any resharding",
      input: "{cart:1000}\n{cart:1000}:items\n{cart:1000}:total",
    },
  ],

  "resp-protocol-decoder": [
    {
      label: "A SET command",
      shows: "What a client puts on the socket: an array of bulk strings, length prefixed",
      input: "*3\\r\\n$3\\r\\nSET\\r\\n$5\\r\\nmykey\\r\\n$7\\r\\nmyvalue\\r\\n",
    },
    {
      label: "A WRONGTYPE error",
      shows: "An error reply decoded and explained, rather than merely displayed",
      input: "-WRONGTYPE Operation against a key holding the wrong kind of value\\r\\n",
      expectFinding: "REDIS-REPLY-WRONGTYPE",
    },
    {
      label: "A truncated capture",
      shows: "A bulk string whose length prefix disagrees with the bytes that follow, located to the byte",
      input: "*2\\r\\n$3\\r\\nfoo\\r\\n$10\\r\\nshort\\r\\n",
      expectFinding: "RESP-PARSE",
    },
  ],

  "resp3-decoder": [
    {
      label: "A RESP3 map",
      shows: "What a RESP2 client would have received instead: a flat array it has to pair up itself",
      input: "%2\\r\\n$6\\r\\nserver\\r\\n$5\\r\\nredis\\r\\n$7\\r\\nversion\\r\\n$5\\r\\n7.2.4\\r\\n",
      expectFinding: "REDIS-RESP3",
    },
    {
      label: "Identical on both",
      shows: "A reply using no RESP3 types, which decodes the same whether or not the client sent HELLO 3",
      input: "*2\\r\\n$3\\r\\nfoo\\r\\n:42\\r\\n",
    },
  ],

  "redis-command-to-resp": [
    {
      label: "Quoted argument",
      shows: "A value containing a space is one argument, and the byte count reflects it",
      input: 'SET greeting "hello world"',
    },
    {
      label: "Unclosed quote",
      shows: "The quoting mistake behind most wrong number of arguments errors",
      input: 'SET greeting "hello world',
      expectFinding: "REDIS-QUOTE",
    },
  ],

  "redis-glob-pattern-tester": [
    {
      label: "A prefix match",
      shows: "A single star crosses colons, because Redis keys have no path structure",
      input: "user:1000:profile\nuser:1000:session\nadmin:1:profile\ncache:user:1000",
    },
    {
      label: "KEYS * on production",
      shows: "The pattern that walks the entire keyspace and blocks the server while it does",
      input: "user:1000:profile\nsession:abc\ncache:xyz",
      expectFinding: "REDIS-GLOB-0",
    },
  ],

  "redis-url-parser": [
    {
      label: "One missing s",
      shows: "A plaintext scheme carrying a password, which is the typo that sends credentials in the clear",
      input: "redis://default:s3cret@redis.example.com:6380/2",
      expectFinding: "REDIS-URL-0",
    },
    {
      label: "TLS with a database",
      shows: "The path component is a database index, not a path",
      input: "rediss://cache.example.com:6380/3",
    },
  ],

  "redis-memory-unit-converter": [
    {
      label: "The g versus gb trap",
      shows: "A decimal suffix where the binary one was meant, quantified in bytes",
      input: "1g\n1gb",
      expectFinding: "REDIS-MEM-DECIMAL",
    },
    {
      label: "Common maxmemory values",
      shows: "What each redis.conf value actually resolves to",
      input: "512mb\n2gb\n100mb\n1073741824",
    },
  ],

  "redis-ttl-converter": [
    {
      label: "The two sentinels",
      shows: "-1 and -2 are replies, not durations, and mean very different things",
      input: "3600\n-1\n-2",
      expectFinding: "REDIS-TTL-NOKEY",
    },
    {
      label: "Human durations",
      shows: "A duration converted to the EXPIRE and PEXPIRE calls that set it",
      input: "3d\n90m\n12h",
    },
  ],

  "redis-stream-id-parser": [
    {
      label: "Seconds instead of milliseconds",
      shows: "An ID a thousand times too small, which sorts before every real entry",
      input: "1700000000-0",
      expectFinding: "REDIS-STREAMID-SECONDS",
    },
    {
      label: "The special forms",
      shows: "Why passing 0 to XREADGROUP re-reads the pending list forever",
      input: "1700000000000-0\n$\n>\n*\n-",
      expectFinding: "REDIS-STREAMID-NEW",
    },
  ],

  // --- batch two -----------------------------------------------------------

  "redis-conf-validator": [
    {
      label: "Set twice",
      shows: "Redis silently uses the last one, so the edit above it does nothing",
      input: "maxmemory 1gb\nappendonly yes\nmaxmemory 2gb",
      expectFinding: "CONF-DUPLICATE",
    },
    {
      label: "An invalid policy",
      shows: "A value that stops the server starting, named exactly",
      input: "maxmemory 1gb\nmaxmemory-policy allkeys-mru",
      expectFinding: "CONF-POLICY",
    },
  ],

  "redis-config-linter": [
    {
      label: "Exposed with no password",
      shows: "The configuration behind essentially every public Redis compromise",
      input: "bind 0.0.0.0\nprotected-mode no\nport 6379",
      expectFinding: "REDIS-BIND-ALL",
    },
    {
      label: "A cache that refuses writes",
      shows: "noeviction is the default, so this arrives by omission rather than by choice",
      input: "requirepass hunter2\nmaxmemory 2gb",
      expectFinding: "REDIS-NOEVICTION",
    },
    {
      label: "Persistence off",
      shows: "A restart loses everything, which is fine for a cache and not stated anywhere",
      input: 'requirepass hunter2\nmaxmemory 2gb\nmaxmemory-policy allkeys-lru\nappendonly no\nsave ""',
      expectFinding: "REDIS-NO-PERSISTENCE",
    },
  ],

  "redis-conf-to-config-set": [
    {
      label: "Live and restart-only",
      shows: "Which directives can be applied now, and which are commented out because they cannot",
      input: "maxmemory 2gb\nmaxmemory-policy allkeys-lru\nport 6380",
      expectFinding: "CONF-RESTART",
    },
  ],

  "redis-acl-decoder": [
    {
      label: "An application user",
      shows: "What each rule contributes, and what the user ends up able to do",
      input: "user app on >s3cret ~app:* +@read +@write",
    },
    {
      label: "Order reverses the meaning",
      shows: "A rule set that reads as restrictive and grants everything",
      input: "user ops on >s3cret ~* -@dangerous +@all",
      expectFinding: "ACL-ORDER",
    },
  ],

  "redis-acl-validator": [
    {
      label: "nopass",
      shows: "Any password authenticates, including an empty one",
      input: "user metrics on nopass ~metrics:* +@read",
      expectFinding: "ACL-NOPASS",
    },
    {
      label: "Commands but no keys",
      shows: "Every command and no key access, which fails with an error naming the key",
      input: "user worker on >pw +@all",
      expectFinding: "ACL-NOKEYS",
    },
  ],

  "redis-info-analyzer": [
    {
      label: "Swapping",
      shows: "A fragmentation ratio below 1, the worst signal in INFO",
      input:
        "# Memory\nused_memory:3221225472\nmaxmemory:4294967296\nmem_fragmentation_ratio:0.72\n# Stats\nkeyspace_hits:12000\nkeyspace_misses:48000\nevicted_keys:91043",
      expectFinding: "INFO-MEMORY-FRAGMENTATION-RATIO",
    },
    {
      label: "Writes refused",
      shows: "A failed background save, which makes Redis reject every write with MISCONF",
      input: "# Persistence\nrdb_last_bgsave_status:err\n# Memory\nused_memory:1000000\nmaxmemory:0",
      expectFinding: "INFO-LAST-BACKGROUND-SAVE",
    },
    {
      label: "A healthy instance",
      shows: "What normal looks like, so the concerning values above are recognisable",
      input:
        "# Server\nredis_version:7.2.4\n# Memory\nused_memory:1073741824\nmaxmemory:4294967296\nmem_fragmentation_ratio:1.08\n# Stats\nkeyspace_hits:98000\nkeyspace_misses:2000\nevicted_keys:0",
      expectFinding: "INFO-CUMULATIVE",
    },
  ],

  "redis-slowlog-analyzer": [
    {
      label: "KEYS in production",
      shows: "The command that blocks the whole server while it walks the keyspace",
      input:
        '1) 1) (integer) 14\n   2) (integer) 1700000000\n   3) (integer) 152000\n   4) 1) "KEYS"\n      2) "user:*"\n   5) "10.0.0.7:53892"',
      expectFinding: "SLOWLOG-KEYS",
    },
    {
      label: "A large collection",
      shows: "HGETALL against a hash big enough to matter, with the cheaper alternative",
      input:
        '1) 1) (integer) 22\n   2) (integer) 1700000100\n   3) (integer) 48000\n   4) 1) "HGETALL"\n      2) "session:index"',
      expectFinding: "SLOWLOG-HGETALL",
    },
  ],

  "redis-cluster-nodes-parser": [
    {
      label: "A healthy cluster",
      shows: "Three primaries covering all 16,384 slots, with the replica situation called out",
      input:
        "07c37df 10.0.0.4:6379@16379 slave e7d1eec 0 1426238317239 4 connected\n67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922\n292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10923-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460",
      expectFinding: "CLUSTER-NO-REPLICA",
    },
    {
      label: "A missing slot",
      shows: "One unassigned slot, which stops the whole cluster serving",
      input:
        "67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922\n292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10924-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460",
      expectFinding: "CLUSTER-GAPS",
    },
    {
      label: "A failed node",
      shows: "A node a quorum agreed is down, and what that costs if it held slots",
      input:
        "67ed2db 10.0.0.2:6379@16379 master,fail - 0 1426238316232 2 disconnected 8192-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191",
      expectFinding: "CLUSTER-FAIL",
    },
  ],

  "redis-cluster-slot-visualizer": [
    {
      label: "An uneven split",
      shows: "One primary holding most of the slots, and how far from even that is",
      input:
        "a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-15000\ne4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 15001-16383",
      expectFinding: "CLUSTER-SKEW",
    },
    {
      label: "An even split",
      shows: "What a rebalanced cluster looks like, which is still not proof of even load",
      input:
        "a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191\ne4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 8192-16383",
      expectFinding: "CLUSTER-NO-REPLICA",
    },
  ],

  "redis-keyspace-notification-flags": [
    {
      label: "Publishes nothing",
      shows: "Event classes selected with no channel to publish them on, which is silent",
      input: "A",
      expectFinding: "NOTIFY-NO-CHANNEL",
    },
    {
      label: "The usual value",
      shows: "What KEA actually covers, and the two event types it leaves out",
      input: 'notify-keyspace-events "KEA"',
      expectFinding: "NOTIFY-A-INCOMPLETE",
    },
    {
      label: "Expiry events only",
      shows: "A narrow selection, with the warning that expired events are not a timer",
      input: "Ex",
      expectFinding: "NOTIFY-EXPIRED-LATE",
    },
  ],

  // --- batch two: the highest-intent pages across the other categories -----

  "dockerfile-linter": [
    {
      label: "A secret baked into the image",
      shows: "ENV values are in the image layers forever, readable by anyone who can pull it",
      input: 'FROM alpine:3.19\nENV AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI\nCMD ["/bin/sh"]',
      expectFinding: "DOCKER_SECRET_IN_IMAGE",
    },
    {
      label: ":latest and root",
      shows: "An unpinned base and no USER, which is the default state of most first-draft Dockerfiles",
      input: "FROM node:latest\nRUN npm install\nCMD npm start",
      expectFinding: "DOCKER_UNPINNED_BASE",
    },
  ],

  "iam-policy-analyzer": [
    {
      label: "Action * on Resource *",
      shows: "Full administrative access, which is what a policy written to unblock a deploy usually becomes",
      input: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}',
      expectFinding: "IAM_ADMIN",
    },
    {
      label: "A service wildcard",
      shows: "s3:* looks scoped because the resource is, but it includes DeleteBucket and PutBucketPolicy",
      input: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:*","Resource":"arn:aws:s3:::my-bucket/*"}]}',
      expectFinding: "IAM_SERVICE_WILDCARD",
    },
  ],

  "jwt-decoder": [
    {
      label: "alg: none",
      shows: "A token asking to be trusted with no signature at all",
      input: "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.",
      expectFinding: "JWT_ALG_NONE",
    },
    {
      label: "An expired token",
      shows: "The exp claim read as a date, which is the check people do by eye and get wrong",
      input: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZXhwIjoxNTE2MjM5MDIyfQ.abc",
      expectFinding: "JWT_EXPIRED",
    },
  ],

  "cron-expression-parser": [
    {
      label: "Day-of-month AND day-of-week",
      shows: "Setting both fields means OR, not AND, so this runs far more often than intended",
      input: "0 0 1 * 1",
      expectFinding: "CRON_DOM_AND_DOW_OR",
    },
    {
      label: "Every minute",
      shows: "What * * * * * actually costs on a CronJob with a slow container",
      input: "* * * * *",
      expectFinding: "CRON_EVERY_MINUTE",
    },
  ],

  "cidr-calculator": [
    {
      label: "Host bits set",
      shows: "10.0.0.5/24 is not a network address, and tools disagree about what it means",
      input: "10.0.0.5/24",
      expectFinding: "CIDR_HOST_BITS_SET",
    },
    {
      label: "One range inside another",
      shows: "An overlap that a route table or security group will resolve by specificity, not by order",
      input: "10.0.0.0/16\n10.0.1.0/24",
      expectFinding: "CIDR_NESTED",
    },
  ],

  "csp-evaluator": [
    {
      label: "unsafe-inline",
      shows: "The directive that makes the rest of the policy close to decorative against XSS",
      input: "default-src 'self'; script-src 'self' 'unsafe-inline'",
      expectFinding: "CSP_UNSAFE_INLINE",
    },
    {
      label: "No default-src",
      shows: "Directives that do not fall back, so everything unlisted is unrestricted",
      input: "script-src 'self'",
      expectFinding: "CSP_NO_OBJECT_SRC",
    },
  ],

  "terraform-scanner": [
    {
      label: "SSH open to the world",
      shows: "0.0.0.0/0 on port 22, found before it reaches an apply",
      input: 'resource "aws_security_group_rule" "all" {\n  type = "ingress"\n  cidr_blocks = ["0.0.0.0/0"]\n  from_port = 22\n  to_port = 22\n}',
      expectFinding: "AWS_SG_SENSITIVE_PORT_OPEN",
    },
    {
      label: "Formatting drift",
      shows: "What terraform fmt would change, without running terraform",
      input: 'resource "aws_s3_bucket" "logs" {\n  bucket   = "my-logs"\n  acl = "private"\n}',
      expectFinding: "TF_FMT_ALIGN",
    },
  ],

  "kubernetes-label-validator": [
    {
      label: "Value over 63 characters",
      shows: "The limit that rejects an apply with an error naming the label, not the length",
      input: "app.kubernetes.io/name: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "K8S_LABEL_VALUE_TOO_LONG",
    },
    {
      label: "An invalid key prefix",
      shows: "The prefix before the slash must be a DNS subdomain, so capitals are rejected",
      input: "My-App/tier: frontend",
      expectFinding: "K8S_LABEL_KEY_PREFIX_INVALID",
    },
  ],

  "kubernetes-name-validator": [
    {
      label: "A capital letter",
      shows: "Resource names are DNS labels, so My-Service is rejected at apply time",
      input: "My-Service",
      expectFinding: "K8S_NAME_UPPERCASE",
    },
    {
      label: "Over 63 characters",
      shows: "The segment limit, which bites when a generated name adds a suffix",
      input: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "K8S_NAME_SEGMENT_OVER_63",
    },
  ],

  "kubernetes-quantity-parser": [
    {
      label: "The m suffix on memory",
      shows: "memory: 100m is 0.1 BYTES, not 100 megabytes, and Kubernetes accepts it",
      input: "memory: 100m",
      expectFinding: "K8S_QTY_MEMORY_MILLI",
    },
    {
      label: "M against Mi",
      shows: "512M is 512,000,000 bytes and 512Mi is 536,870,912",
      input: "512M\n512Mi",
      expectFinding: "K8S_QTY_DECIMAL_SUFFIX",
    },
  ],

  "kubernetes-qos-class-calculator": [
    {
      label: "BestEffort",
      shows: "No requests or limits anywhere, so this pod is evicted first under pressure",
      input: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: debug\nspec:\n  containers:\n    - name: shell\n      image: busybox:1.36",
      expectFinding: "QOS_BESTEFFORT",
    },
    {
      label: "Burstable",
      shows: "A limit above the request, and what that means for eviction order",
      input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: api:1\n          resources:\n            requests:\n              cpu: 100m\n              memory: 128Mi\n            limits:\n              memory: 256Mi",
      expectFinding: "QOS_MEM_HEADROOM",
    },
  ],

  "kafka-producer-config-linter": [
    {
      label: "Idempotence without acks=all",
      shows: "A combination Kafka rejects at startup, with the reason",
      input: "enable.idempotence=true\nacks=1",
      expectFinding: "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL",
    },
    {
      label: "acks=1",
      shows: "Acknowledged by the leader alone, so a leader failure loses the write",
      input: "acks=1\nretries=2147483647\nenable.idempotence=false",
      expectFinding: "KPROD_ACKS_LEADER",
    },
  ],

  "kafka-replication-safety-checker": [
    {
      label: "Unclean leader election",
      shows: "Availability chosen over durability, which silently discards acknowledged writes",
      input: "replication.factor=3\nmin.insync.replicas=2\nunclean.leader.election.enable=true",
      expectFinding: "KAFKA_REPL_UNCLEAN_ELECTION",
    },
    {
      label: "min.insync.replicas equal to the replication factor",
      shows: "Any single broker restart stops writes entirely",
      input: "replication.factor=3\nmin.insync.replicas=3\nacks=all",
      expectFinding: "KAFKA_REPL_MIN_ISR_EQUALS_RF",
    },
  ],

  "kafka-partitioner-calculator": [
    {
      label: "Adding partitions",
      shows: "Why increasing the partition count breaks per-key ordering for existing keys",
      input: "partitions: 6 -> 12\n\norder-1\norder-2\norder-3",
      expectFinding: "KAFKA_PARTITION_RESIZE_BREAKS_ORDER",
    },
    {
      label: "Null keys",
      shows: "Records with no key do not hash, they round-robin, so they have no ordering guarantee",
      input: "partitions: 6\n\nnull\nnull\norder-1",
      expectFinding: "KAFKA_PARTITION_NULL_KEY",
    },
  ],

  "kafka-topic-name-validator": [
    {
      label: "Dot and underscore collision",
      shows: "Kafka's metric names treat . and _ as the same character, so these two topics collide",
      input: "my.topic_name\nmy_topic.name",
      expectFinding: "KAFKA_TOPIC_COLLISION",
    },
    {
      label: "Over the length limit",
      shows: "The 249 character ceiling, which exists because the topic name becomes a directory",
      input: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "KAFKA_TOPIC_TOO_LONG",
    },
  ],

  "avro-schema-validator": [
    {
      label: "A default that does not match the union",
      shows: "A default must match the FIRST branch of a union, so this schema is invalid",
      input: '{"type":"record","name":"U","fields":[{"name":"x","type":["null","string"],"default":"a"}]}',
      expectFinding: "AVRO_BAD_DEFAULT",
    },
    {
      label: "A field with no default",
      shows: "What blocks a backward-compatible schema evolution later",
      input: '{"type":"record","name":"User","fields":[{"name":"id","type":"string"}]}',
      expectFinding: "AVRO_NO_DEFAULT",
    },
  ],

  "unix-timestamp-converter": [
    {
      label: "The 2038 problem",
      shows: "A timestamp past the signed 32-bit limit, and what still breaks on it",
      input: "2147483648",
      expectFinding: "TS_2038",
    },
    {
      label: "Seconds against milliseconds",
      shows: "The same instant in both units, and how the digit count tells them apart",
      input: "1700000000\n1700000000000",
      expectFinding: "TS_UNIT_SECONDS",
    },
  ],

  "aws-arn-decoder": [
    {
      label: "A malformed ARN",
      shows: "A missing colon, located rather than reported as generally invalid",
      input: "arn:aws:s3:my-bucket/key\narn:aws:iam::123456789012:role/AppRole",
      expectFinding: "ARN_NOT_AN_ARN",
    },
    {
      label: "Real ARNs broken down",
      shows: "Partition, service, region, account and resource, including why S3 has no region",
      input: "arn:aws:iam::123456789012:role/AppRole\narn:aws:s3:::my-bucket/*\narn:aws:lambda:eu-west-1:123456789012:function:processor",
    },
  ],

  "docker-compose-to-kubernetes": [
    {
      label: "privileged: true",
      shows: "A container with full host access, which has no safe Kubernetes equivalent",
      input: 'services:\n  web:\n    image: nginx:latest\n    privileged: true\n    ports:\n      - "80:80"',
      expectFinding: "COMPOSE_PRIVILEGED",
    },
    {
      label: "A password in environment",
      shows: "A value that must become a Secret rather than being copied into the manifest",
      input: "services:\n  db:\n    image: postgres\n    environment:\n      POSTGRES_PASSWORD: hunter2",
      expectFinding: "COMPOSE_ENV_SECRET",
    },
  ],

  "docker-run-to-kubernetes": [
    {
      label: "--privileged with a host mount",
      shows: "The flags that translate into a pod nobody should apply",
      input: "docker run -d --privileged -p 8080:80 -v /:/host nginx:latest",
      expectFinding: "DOCKER_PRIVILEGED",
    },
    {
      label: "A secret in -e",
      shows: "An environment value that belongs in a Secret, and the restart policy that has no direct equivalent",
      input: "docker run -e DB_PASSWORD=hunter2 --restart always myapp:1.2",
      expectFinding: "DOCKER_ENV_SECRET",
    },
  ],
};
