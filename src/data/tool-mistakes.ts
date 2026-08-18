// Common mistakes, per tool.
//
// Most of this content already existed inside ToolExplainer prose. Promoting it
// to a named block is largely presentation: somebody scanning a page for "what
// am I getting wrong" was not finding the answer, because it was in the third
// paragraph of a section called something else.
//
// The shape is fixed on purpose. A mistake that cannot be written as
// "what people do / why it is wrong / what to do instead" is usually not a
// mistake, it is a preference, and it does not belong here.
//
// See TOOL-PAGE-PATTERN.md.

export interface ToolMistake {
  /** What people actually do. Written as the action, not as advice. */
  mistake: string;
  /** Why it is wrong, and what the symptom looks like. */
  why: string;
  /** The concrete alternative. */
  instead: string;
}

export const TOOL_MISTAKES: Record<string, ToolMistake[]> = {
  "redis-hash-slot-calculator": [
    {
      mistake: "Writing `{}` as a hash tag",
      why: "Empty braces are not a tag. Redis hashes the whole key including the braces, so keys the author believes are co-located are spread across slots.",
      instead: "A tag needs at least one byte between the braces. `{user1000}:profile`, never `{}user1000:profile`.",
    },
    {
      mistake: "Assuming an even slot split means an even key split",
      why: "Slots are the unit of assignment, not of work. A tag used by a large tenant puts all of that tenant's keys in one slot, and no rebalance can separate them.",
      instead: "Choose the tag so it partitions the data, usually per user or per tenant, not per batch or per job.",
    },
    {
      mistake: "Reading the node column as the real topology",
      why: "Slot-to-node assignment lives in the cluster and changes with every resharding. Nothing computed in a browser can know it.",
      instead: "Use CLUSTER NODES or CLUSTER SLOTS for the actual mapping. The node column here only illustrates distribution.",
    },
  ],

  "redis-hash-tag-tester": [
    {
      mistake: "Relying on two untagged keys that happen to share a slot",
      why: "CRC16 has only 16,384 outputs, so collisions happen. The command works today and breaks the day somebody renames a key, with no warning.",
      instead: "If co-location is a requirement rather than luck, make it a hash tag.",
    },
    {
      mistake: "Expecting CROSSSLOT to depend on which node the keys are on",
      why: "It is a slot check, not a node check. Two slots on the same node today still fail, because the answer has to survive a resharding that has not happened yet.",
      instead: "Give the keys a shared tag, or issue one command per key.",
    },
    {
      mistake: "Tagging by operation instead of by entity",
      why: "A tag like `{batch1}` co-locates keys that only belong together briefly, and they stay clustered forever, producing a hot slot nothing can spread.",
      instead: "Tag the thing the keys are about: the user, the tenant, the order.",
    },
  ],

  "resp-protocol-decoder": [
    {
      mistake: "Treating the bulk length as a character count",
      why: "It counts BYTES. A value holding `é` is `$2` and one holding an emoji is `$4`. A decoder using string length works until the first non-ASCII value, then desynchronises the whole stream.",
      instead: "Encode to UTF-8 first and count the bytes.",
    },
    {
      mistake: "Accepting a bare LF as a terminator",
      why: "RESP terminates every part with CRLF. A capture that lost its CR will decode in a lenient parser and be rejected by a real client, so the lenient parser hides the actual bug.",
      instead: "Treat a bare LF as an error and report where it is, which is what this tool does.",
    },
    {
      mistake: "Escaping data inside a bulk string",
      why: "There is nothing to escape. Bulk strings are length prefixed, so any byte is legal inside them including CR, LF and NUL.",
      instead: "Send the bytes as they are and set the length correctly.",
    },
  ],

  "resp3-decoder": [
    {
      mistake: "Assuming a client upgrade cannot change reply shapes",
      why: "RESP3 is negotiated per connection with HELLO 3. The same command returns a flat array on RESP2 and a real map on RESP3, so code indexing by position breaks.",
      instead: "Check whether your client sends HELLO 3, and read replies by key rather than by index where the protocol allows it.",
    },
    {
      mistake: "Relying on the order of a set reply",
      why: "SMEMBERS on RESP2 returns an array, which implies an order that does not exist. On RESP3 it is a set and the client may hand you an unordered collection.",
      instead: "Sort explicitly if order matters. It never came from Redis.",
    },
  ],

  "redis-command-to-resp": [
    {
      mistake: "Leaving a value with spaces unquoted",
      why: "`SET k hello world` is four arguments and an error. redis-cli splits on whitespace outside quotes, which is where wrong number of arguments comes from.",
      instead: 'Quote it: `SET k "hello world"`.',
    },
    {
      mistake: "Using the inline command form in a client",
      why: "It cannot carry a value containing a space, a newline or a null byte, and it cannot express an empty argument. It exists for telnet, not for clients.",
      instead: "Send the array-of-bulk-strings form, which has none of those limits.",
    },
  ],

  "redis-glob-pattern-tester": [
    {
      mistake: "Using `**` expecting it to cross a separator",
      why: "Redis collapses consecutive stars, so `**` is exactly `*`. Redis keys have no path structure for a recursive star to descend.",
      instead: "Use a single `*`, which already crosses colons.",
    },
    {
      mistake: "Writing `{a,b}` as alternation",
      why: "Redis has no brace expansion; those are five literal characters. In cluster mode braces mean a hash tag, so the pattern can accidentally interact with routing.",
      instead: "Run two SCAN calls, or use a character class if the alternatives are single characters.",
    },
    {
      mistake: "Running KEYS on a production instance",
      why: "KEYS walks the entire keyspace in one blocking operation. On a large instance that is a stall for every other client, caused by a command that looks read-only and harmless.",
      instead: "SCAN with MATCH, which returns a cursor and does bounded work per call.",
    },
  ],

  "redis-url-parser": [
    {
      mistake: "Typing `redis://` when TLS was intended",
      why: "The TLS scheme is `rediss://` with two s. The typo is invisible, produces a working connection, and sends the password across the network in the clear.",
      instead: "Check the scheme has two s wherever a password is present.",
    },
    {
      mistake: "Putting a raw password containing @ or / in the URL",
      why: "Unencoded, the URL parses into something else entirely rather than failing, so the client connects to the wrong host or database with no error.",
      instead: "Percent-encode the password, or supply it separately where the client allows it.",
    },
    {
      mistake: "Reading the path as a path",
      why: "It is the database index. `redis://host/2` means database 2, and Redis Cluster supports database 0 only, so any other index cannot work against a cluster.",
      instead: "Leave it off unless you mean a specific database.",
    },
  ],

  "redis-memory-unit-converter": [
    {
      mistake: "Writing `maxmemory 1g` meaning one gibibyte",
      why: "A suffix without `b` is decimal. 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824, so the config gives about seven percent less than the capacity plan assumed.",
      instead: "Write `1gb`. The symptom otherwise is eviction starting earlier than expected, discovered weeks later.",
    },
    {
      mistake: "Setting a container memory limit equal to maxmemory",
      why: "maxmemory bounds the dataset as Redis accounts for it. Replication buffers, client output buffers, the AOF rewrite buffer and allocator fragmentation all sit outside it, so resident size is reliably larger.",
      instead: "Leave headroom. maxmemory at roughly 60 to 70 percent of the container limit is a common starting point.",
    },
    {
      mistake: "Using `maxmemory -1` for unlimited",
      why: "That is a parse error, not a synonym for unlimited. Redis refuses to start.",
      instead: "`maxmemory 0` means no limit, and is the default on a 64-bit build.",
    },
  ],

  "redis-ttl-converter": [
    {
      mistake: "Treating -1 and -2 as durations",
      why: "They are sentinels. -1 means the key exists with no expiry and -2 means it does not exist, so a dashboard averaging TTLs quietly folds negative numbers into the mean.",
      instead: "Filter them out and count them separately. They answer a different question from a remaining lifetime.",
    },
    {
      mistake: "Refreshing a value with a plain SET",
      why: "SET clears an existing expiry. A refresh path written this way silently makes keys permanent, which shows up as a cache that stops evicting and grows.",
      instead: "SET ... KEEPTTL to preserve it, or SET ... EX to set both atomically.",
    },
    {
      mistake: "Setting the key and its expiry in two commands",
      why: "If the process dies between them the key exists with no TTL, forever. It is also two round trips.",
      instead: "SET key value EX seconds does both atomically in one call.",
    },
  ],

  "redis-stream-id-parser": [
    {
      mistake: "Building an ID from a seconds timestamp",
      why: "The first half is milliseconds. A seconds value is a thousand times too small, so it sorts before every real entry and XRANGE from it returns the whole stream.",
      instead: "Multiply by 1000, or let the server generate the ID with `*`.",
    },
    {
      mistake: "Passing 0 to XREADGROUP expecting new messages",
      why: "Any ID other than `>` returns that consumer's PENDING entries, so the consumer re-reads its own unacknowledged messages forever and never sees anything new.",
      instead: "Use `>` for new messages. Use 0 deliberately, and only to recover the pending list.",
    },
    {
      mistake: "Generating IDs client-side to control ordering",
      why: "Every ID has to beat the stream's current top or XADD is rejected, and coordinating that across producers is not worth doing.",
      instead: "XADD with `*` and let the server handle both the clock and the sequence.",
    },
  ],

  "redis-conf-validator": [
    {
      mistake: "Editing a directive that appears twice in the file",
      why: "Redis uses the last occurrence and ignores earlier ones silently. An edit made above another copy has no effect and looks like Redis ignored it.",
      instead: "Search the whole file for the directive before changing it.",
    },
    {
      mistake: "Splitting config lines on whitespace when reading them",
      why: "Values can be quoted. `save \"\"` disables snapshotting entirely, and a naive split reads it as something else.",
      instead: "Respect the quoting, which is the same splitter Redis uses for inline commands.",
    },
    {
      mistake: "Putting an include at the top and expecting it to win",
      why: "Includes are processed positionally, so a file included at the top is overridden by everything below it, and one at the end overrides everything above.",
      instead: "Place the include according to which side you want to win, and say so in a comment.",
    },
  ],

  "redis-config-linter": [
    {
      mistake: "Adding a bind line without setting a password",
      why: "protected-mode only refuses outside connections while there is no password and no bind. Adding a bind removes that guard, and an unauthenticated Redis on a network is remote code execution, not just a data leak.",
      instead: "Set requirepass or ACL users before changing bind or protected-mode.",
    },
    {
      mistake: "Running a cache on the default eviction policy",
      why: "noeviction is the default and refuses writes at the limit while reads keep working. For a cache that is an outage arriving by omission.",
      instead: "allkeys-lru or allkeys-lfu for a cache. Keep noeviction only where the data must not be dropped.",
    },
    {
      mistake: "Choosing a volatile- policy without TTLs on the keys",
      why: "Those policies only evict keys that have a TTL. With no TTLs there is nothing eligible, so they behave exactly like noeviction and the failure looks like a broken policy.",
      instead: "Confirm keys actually get a TTL, or use the allkeys- variant.",
    },
  ],

  "redis-conf-to-config-set": [
    {
      mistake: "Applying a fix with CONFIG SET and stopping there",
      why: "It changes memory only. The next restart, for any reason, reverts it. The classic version is a limit raised during an incident and undone weeks later by an unrelated deploy.",
      instead: "Follow with CONFIG REWRITE, or make the same edit in the file.",
    },
    {
      mistake: "Running CONFIG SET appendonly yes at peak",
      why: "It starts an AOF rewrite immediately, which forks the process. On a large dataset that is a memory spike and a latency event.",
      instead: "Do it during a quiet period, and watch used_memory_rss while it runs.",
    },
  ],

  "redis-acl-decoder": [
    {
      mistake: "Writing `-@dangerous +@all`",
      why: "Rules apply strictly left to right, so `+@all` overwrites the revocation and the user has every command. ACL GETUSER shows the resulting permissions rather than the mistake.",
      instead: "`+@all -@dangerous`. Grant first, subtract after.",
    },
    {
      mistake: "Granting commands without a key pattern",
      why: "Keys and commands are independent axes. The user can run everything and touch nothing, and the NOPERM error names the key, which sends people looking in the wrong place.",
      instead: "Add `~pattern` alongside the command rules.",
    },
    {
      mistake: "Reading nopass as no access",
      why: "It means ANY password authenticates, including an empty one. It is unrestricted access for anyone who can reach the port.",
      instead: "`off` disables a user. `nopass` opens it.",
    },
  ],

  "redis-acl-validator": [
    {
      mistake: "Putting the password in with `>`",
      why: "That takes clear text, which then lives in the config file, in shell history, and in any log that captured the command. Redis stores it hashed; everything upstream of Redis saw it.",
      instead: "Use `#<sha256hex>`. ACL GETUSER shows existing hashes so you can convert without the original.",
    },
    {
      mistake: "Using -@slow to restrict a user",
      why: "@slow means every command not in @fast, which includes a great many ordinary ones. It is far more restrictive than it sounds and breaks applications in ways that look unrelated.",
      instead: "Name the categories you want: +@read +@write +@keyspace.",
    },
    {
      mistake: "Upgrading to 7.0 with pub/sub users",
      why: "acl-pubsub-default changed from allchannels to resetchannels, so users that worked on 6.x lose channel access on upgrade.",
      instead: "Grant `&pattern` explicitly rather than relying on the default.",
    },
  ],

  "redis-info-analyzer": [
    {
      mistake: "Reading a single INFO sample as a rate",
      why: "keyspace_hits, expired_keys, evicted_keys and the rest count from startup. On an instance up for a month, a collapse an hour ago is averaged away to nothing.",
      instead: "Take two samples a minute apart and subtract. The difference is the rate.",
    },
    {
      mistake: "Ignoring a fragmentation ratio below 1",
      why: "Below 1 means the OS has swapped part of the dataset to disk. Redis is single threaded, so a page fault stalls every client. It is the worst number in INFO and it looks like a small one.",
      instead: "Fix the memory pressure or disable swap for the process. Tuning Redis will not help.",
    },
    {
      mistake: "Treating evicted_keys and expired_keys as the same thing",
      why: "Expired means a TTL elapsed, which was intended. Evicted means memory pressure removed a key that had not expired, which for a datastore is silent data loss.",
      instead: "Alert on evicted_keys separately, and at a threshold of zero for anything that is not a cache.",
    },
  ],

  "redis-slowlog-analyzer": [
    {
      mistake: "Concluding nothing is slow because the log is short",
      why: "It is a ring buffer of slowlog-max-len entries, 128 by default. On a busy instance that can be a few seconds of history.",
      instead: "Raise slowlog-max-len, and lower slowlog-log-slower-than while investigating.",
    },
    {
      mistake: "Assuming the recorded time is what the client experienced",
      why: "It measures execution only, not reading the request or writing the reply. A command returning a large result takes far longer in wall-clock terms, and that time also blocks the server.",
      instead: "Compare against client-side latency. A gap between them points at result size or network.",
    },
    {
      mistake: "Expecting lua-time-limit to stop a long script",
      why: "It only controls when the server starts answering others with BUSY. The script keeps running, and once it has written anything the only exit is SHUTDOWN NOSAVE.",
      instead: "Keep scripts short and bounded. Do not use them for bulk work.",
    },
  ],

  "redis-cluster-nodes-parser": [
    {
      mistake: "Matching the flags field against `master`",
      why: "The node you asked carries `myself,master`, so a whole-string comparison fails on exactly one line in every output: the one describing the node you connected to.",
      instead: "Split the field on commas and check membership.",
    },
    {
      mistake: "Counting bracketed slots as coverage",
      why: "`[slot-<-id]` and `[slot->-id]` are migrating, not owned. Counting them makes a half-finished resharding look like a healthy cluster.",
      instead: "Count only bare slots and ranges, and report migration separately.",
    },
    {
      mistake: "Opening the client port and not the bus port",
      why: "Nodes gossip on the client port plus 10000. Blocking it while allowing the client port gives a cluster where every node believes every other is down, while clients connect fine.",
      instead: "Open both ports between all nodes.",
    },
  ],

  "redis-cluster-slot-visualizer": [
    {
      mistake: "Rebalancing slots to fix uneven memory",
      why: "Slots are not keys and not bytes. One slot can hold one small string or a hash with millions of fields, so two nodes with identical slot counts can differ by an order of magnitude.",
      instead: "Compare used_memory per node from INFO first, then decide whether slot movement is the right lever.",
    },
    {
      mistake: "Adding a node and expecting it to take traffic",
      why: "A new primary joins with zero slots and stays idle until slots are moved to it. It is not a load balancer pool.",
      instead: "Run redis-cli --cluster rebalance after adding, during a quiet period.",
    },
  ],

  "redis-keyspace-notification-flags": [
    {
      mistake: "Setting `notify-keyspace-events A` and waiting for events",
      why: "A selects event classes but no channel, so nothing is ever published. The configuration is valid and accepted, and the result is total silence with nothing to debug.",
      instead: "Add K or E, or both. `KEA` is the usual value.",
    },
    {
      mistake: "Expecting A to include everything",
      why: "A expands to g$lshzxetd and deliberately excludes `n` for new-key and `m` for key-miss events, because both are very high volume.",
      instead: "Add `m` or `n` explicitly, after checking what volume that means for your workload.",
    },
    {
      mistake: "Using expired events as a scheduler",
      why: "The event fires when the key is actually removed, lazily on access or via a sampling cycle, not when the TTL passes. A key nobody touches can wait a long time.",
      instead: "A sorted set keyed by expiry that you poll gives you control over the precision.",
    },
    {
      mistake: "Relying on notifications not to be missed",
      why: "They are ordinary pub/sub. A message published while no subscriber is connected is discarded, with no buffer, no replay and no acknowledgement.",
      instead: "Use a stream with a consumer group, which has both acknowledgement and replay.",
    },
  ],

  // --- batch two ------------------------------------------------------------

  "dockerfile-linter": [
    { mistake: "Putting a credential in ENV or ARG", why: "Both end up in the image layers and in `docker history`. Deleting the file in a later layer does not remove it, because layers are additive.", instead: "Use BuildKit secret mounts for build time, and inject runtime values from the orchestrator." },
    { mistake: "Using :latest as a base", why: "The build is not reproducible, and a rebuild months later can pull a different major version. It also defeats any image scanning that pins to a digest.", instead: "Pin to a specific tag, and to a digest where the registry supports it." },
    { mistake: "Leaving the container running as root", why: "Without a USER directive the process is root inside the container, which matters the moment a volume is mounted or a kernel escape exists.", instead: "Create a user and switch to it before CMD." },
  ],

  "iam-policy-analyzer": [
    { mistake: "Granting s3:* because the resource is scoped", why: "The service wildcard includes DeleteBucket, PutBucketPolicy and PutBucketAcl. Scoping the resource does not stop the bucket being made public.", instead: "List the actions the application calls. CloudTrail shows exactly which those are." },
    { mistake: "Reading Deny as a filter", why: "An explicit Deny always wins and cannot be overridden by any Allow, in any policy, including a resource policy. It is not a precedence hint.", instead: "Use Deny for guardrails you never want bypassed, and scope Allow properly for everything else." },
    { mistake: "Assuming a wildcard resource is fine on a read-only action", why: "Read-only across every resource still exposes every secret, parameter and bucket the account holds.", instead: "Scope the resource ARN even for reads." },
  ],

  "jwt-decoder": [
    { mistake: "Trusting a decoded payload", why: "Decoding is not verification. Anyone can craft a token with any claims; only checking the signature against the expected key makes them meaningful.", instead: "Verify the signature server-side, and reject alg: none outright." },
    { mistake: "Putting personal data in the payload", why: "A JWT is base64, not encrypted. Anything in it is readable by anyone holding the token, including browser extensions and proxy logs.", instead: "Carry an opaque subject id and look the rest up server-side." },
    { mistake: "Relying on exp alone for logout", why: "A token stays valid until it expires. There is no way to revoke one without server-side state.", instead: "Keep expiry short and pair with a refresh token you can revoke." },
  ],

  "cron-expression-parser": [
    { mistake: "Setting both day-of-month and day-of-week", why: "When both are restricted, cron ORs them rather than ANDing. `0 0 1 * 1` runs on the 1st AND every Monday, not on Mondays that fall on the 1st.", instead: "Leave one field as * , or use two separate schedules." },
    { mistake: "Assuming a CronJob runs in your timezone", why: "Kubernetes CronJobs ran in the kube-controller-manager's timezone, usually UTC, until the timeZone field arrived in 1.27.", instead: "Set spec.timeZone on 1.27 or later, and write the schedule in UTC otherwise." },
    { mistake: "Scheduling every minute for a job that takes longer", why: "With the default concurrencyPolicy of Allow, runs overlap and pile up until the node runs out of resources.", instead: "Set concurrencyPolicy: Forbid, and make the interval longer than the worst-case run." },
  ],

  "cidr-calculator": [
    { mistake: "Writing a CIDR with host bits set", why: "10.0.0.5/24 is not a network address. Some tools silently mask it to 10.0.0.0/24, some reject it, and some treat it as a host route.", instead: "Write the network address, 10.0.0.0/24, and let the tool tell you the usable range." },
    { mistake: "Expecting AWS to give you all the addresses", why: "AWS reserves five addresses in every subnet: network, VPC router, DNS, future use, and broadcast. A /28 gives eleven usable addresses, not sixteen.", instead: "Size subnets with the five reserved addresses subtracted." },
    { mistake: "Overlapping ranges across VPCs you may later peer", why: "VPC peering and transit gateways refuse overlapping CIDRs, and the discovery usually happens at the moment two teams need to connect.", instead: "Allocate from one plan up front, even for environments that seem unrelated." },
  ],

  "csp-evaluator": [
    { mistake: "Keeping 'unsafe-inline' in script-src", why: "It permits exactly the injection CSP exists to stop, so the rest of the policy is close to decorative against XSS.", instead: "Use a nonce or a hash. 'strict-dynamic' with a nonce is the modern shape." },
    { mistake: "Setting only script-src", why: "Directives without a value do not fall back to script-src, only to default-src. Without default-src, object-src, base-uri and form-action are unrestricted.", instead: "Set default-src 'none' and open up only what the page needs." },
    { mistake: "Forgetting base-uri", why: "An injected <base> tag rewrites every relative URL on the page, including script sources, which routes around a script-src allowlist.", instead: "Set base-uri 'self' or 'none'." },
  ],

  "terraform-scanner": [
    { mistake: "Opening a management port to 0.0.0.0/0 temporarily", why: "Temporary rules outlive the reason for them, and scanners find port 22 within minutes of it opening.", instead: "Use a bastion or SSM Session Manager. If a rule must be temporary, give it an expiry in the ticket and a follow-up." },
    { mistake: "Putting credentials in a provider block", why: "They end up in version control and in state. Terraform state stores them in plain text regardless of where they came from.", instead: "Use the provider's own credential chain: environment, profile or instance role." },
    { mistake: "Treating terraform validate as a security check", why: "It checks syntax and internal consistency. It has no opinion about whether a bucket is public.", instead: "Run a security scanner as a separate step. This page does the same rules without installing one." },
  ],

  "kubernetes-label-validator": [
    { mistake: "Using a label value longer than 63 characters", why: "The limit applies to the value, and a common source is a Git branch name or a full image reference pasted into a label.", instead: "Truncate deliberately, or move the long value to an annotation, which allows far more." },
    { mistake: "Putting a URL or an image reference in a label", why: "Label values cannot contain slashes or colons. Annotations can, and are the intended home for anything not used as a selector.", instead: "Labels are for selecting. Annotations are for everything else." },
    { mistake: "Changing a label that a Deployment selects on", why: "spec.selector on a Deployment is immutable after creation. Changing it requires deleting and recreating the Deployment.", instead: "Choose selector labels once, and keep changeable metadata in non-selector labels." },
  ],

  "kubernetes-name-validator": [
    { mistake: "Using a capital letter or an underscore", why: "Most resource names are DNS labels: lowercase alphanumerics and hyphens only. An underscore is the most common rejection.", instead: "Lowercase with hyphens. Convert underscores when translating from Docker Compose service names." },
    { mistake: "Assuming one rule covers every kind", why: "Some kinds use a DNS subdomain, which allows dots, and some use a DNS label, which does not. A name valid for one is rejected for another.", instead: "Check against the kind you are actually creating." },
    { mistake: "Naming close to the 63 character limit", why: "Controllers append suffixes. A Deployment name becomes a ReplicaSet name plus a hash, which becomes a Pod name plus another, and the limit applies at each step.", instead: "Leave roughly 15 characters of headroom." },
  ],

  "kubernetes-quantity-parser": [
    { mistake: "Writing memory: 100m", why: "The m suffix means milli, so this requests one tenth of a BYTE. Kubernetes accepts it, the pod schedules anywhere, and it is then OOM killed immediately.", instead: "Use Mi or Gi for memory. The m suffix is only meaningful for CPU." },
    { mistake: "Using M where Mi was meant", why: "M is 1,000,000 and Mi is 1,048,576. Across a large deployment the difference is real capacity.", instead: "Use the binary suffixes for memory, matching how every monitoring tool reports it." },
    { mistake: "Setting a CPU limit expecting a guarantee", why: "A CPU limit is a throttle, not a reservation. The request is what the scheduler guarantees; the limit only caps the ceiling and causes throttling under load.", instead: "Set requests to what the workload needs. Be cautious with CPU limits, which cause throttling even when the node is idle." },
  ],

  "kubernetes-qos-class-calculator": [
    { mistake: "Leaving resources unset on a production pod", why: "That is BestEffort, which is the first thing evicted under node pressure and gets the lowest CPU share under contention.", instead: "Set requests at minimum. Requests alone give Burstable, which is a large improvement." },
    { mistake: "Aiming for Guaranteed everywhere", why: "It requires limits equal to requests for every container including init containers, which wastes capacity for workloads that burst.", instead: "Reserve Guaranteed for latency-sensitive workloads. Burstable is correct for most things." },
    { mistake: "Forgetting that QoS is computed, not declared", why: "There is no qosClass field to set. It is derived from every container's requests and limits, so one sidecar without them changes the whole pod's class.", instead: "Set resources on every container, sidecars included." },
  ],

  "kafka-producer-config-linter": [
    { mistake: "Enabling idempotence with acks=1", why: "Kafka rejects the combination at startup. Idempotence requires acks=all, because the guarantee depends on the full ISR acknowledging.", instead: "Set acks=all, or turn idempotence off deliberately." },
    { mistake: "Using acks=1 for data that matters", why: "The leader acknowledges before replicating. A leader failure immediately after the ack loses the write with no error anywhere.", instead: "acks=all with min.insync.replicas=2 on a replication factor of 3." },
    { mistake: "Setting retries high without max.in.flight bounded", why: "With retries and more than one in-flight request, a retried batch can be written after a later one, silently reordering records within a partition.", instead: "Enable idempotence, which handles this, or set max.in.flight.requests.per.connection=1." },
  ],

  "kafka-replication-safety-checker": [
    { mistake: "Setting min.insync.replicas equal to the replication factor", why: "With RF=3 and min.isr=3, one broker restarting stops writes entirely. There is no headroom for routine maintenance.", instead: "min.isr = RF - 1. With RF=3 that is 2, which tolerates one broker down." },
    { mistake: "Leaving unclean.leader.election.enable=true", why: "It allows an out-of-sync replica to become leader, which discards acknowledged writes to restore availability.", instead: "Leave it false unless availability genuinely outranks durability, and document the choice." },
    { mistake: "Setting min.insync.replicas without acks=all", why: "min.isr is only consulted for acks=all writes. With acks=1 it does nothing at all, which is why the setting appears not to work.", instead: "The two settings are a pair. Neither works alone." },
  ],

  "kafka-key-partition-mapper": [
    { mistake: "Adding partitions to a keyed topic", why: "Partition assignment is hash(key) mod partitions, so changing the count remaps existing keys and breaks per-key ordering permanently for records already written.", instead: "Size partitions ahead of growth, or create a new topic and migrate if ordering matters." },
    { mistake: "Expecting ordering from null-keyed records", why: "Records with no key are distributed round-robin, so there is no ordering guarantee between them at all.", instead: "Supply a key for anything whose order matters relative to other records." },
    { mistake: "Assuming every client hashes keys the same way", why: "The Java client uses murmur2. librdkafka defaults to a CRC32 based partitioner, so the same key can land on a different partition from a different language.", instead: "Set the partitioner explicitly where producers in different languages write to one topic." },
  ],

  "kafka-topic-name-validator": [
    { mistake: "Mixing dots and underscores in topic names", why: "Kafka's metric names replace both with the same character, so my.topic_name and my_topic.name collide in JMX and one silently overwrites the other's metrics.", instead: "Pick one separator for the whole cluster and stay with it." },
    { mistake: "Naming a topic after a path", why: "The topic name becomes a directory name on every broker, so length and characters are constrained by the filesystem as well as by Kafka.", instead: "Keep names short and flat. 249 characters is the hard ceiling and far shorter is better." },
    { mistake: "Using a name that differs only by case", why: "Topic names are case sensitive to Kafka but the log directories may not be on a case-insensitive filesystem.", instead: "Use lowercase throughout." },
  ],

  "avro-schema-validator": [
    { mistake: "Giving a union a default that does not match its first branch", why: "Avro requires the default to match the FIRST type in the union. [\"null\",\"string\"] must default to null, not to a string.", instead: "Order the union so the default type comes first, usually null." },
    { mistake: "Adding a field with no default", why: "A reader using the old schema cannot supply a value, so the change is not backward compatible and the registry rejects it.", instead: "Give every new field a default, and null with a null union is the usual choice." },
    { mistake: "Renaming a field", why: "Avro matches fields by name, so a rename is a delete plus an add. Old data loses the value entirely.", instead: "Add an alias instead, which Avro resolves during schema resolution." },
  ],

  "unix-timestamp-converter": [
    { mistake: "Reading a seconds timestamp as milliseconds", why: "It lands in January 1970, which looks like an uninitialised value and gets investigated as a bug rather than a unit mismatch.", instead: "Count the digits. Ten is seconds, thirteen is milliseconds, for any date in this era." },
    { mistake: "Storing a time in a signed 32-bit field", why: "It overflows on 19 January 2038. This is not only old C code: some databases and file formats still use it.", instead: "Store 64-bit, and test with a date past 2038 rather than assuming." },
    { mistake: "Treating a Unix timestamp as timezone-free", why: "It is UTC by definition, but almost every display converts to local time somewhere in the stack, which is where an off-by-hours bug enters.", instead: "Keep UTC end to end and convert only at the point of display." },
  ],

  "aws-arn-decoder": [
    { mistake: "Expecting every ARN to have a region and an account", why: "S3 bucket ARNs have neither, because bucket names are globally unique. IAM ARNs have an account but no region.", instead: "Read the empty segments as meaningful rather than as a formatting error." },
    { mistake: "Using a wildcard account in a trust policy", why: "arn:aws:iam::*:role/* trusts every AWS account in existence, which is one of the few genuinely catastrophic IAM mistakes.", instead: "Name the account, and add an ExternalId condition for third-party access." },
    { mistake: "Confusing the bucket ARN with the object ARN", why: "arn:aws:s3:::bucket grants bucket-level actions and arn:aws:s3:::bucket/* grants object-level ones. A policy needs both for most workflows.", instead: "List both ARNs, with the actions each supports." },
  ],

  "docker-compose-to-kubernetes": [
    { mistake: "Expecting privileged: true to translate", why: "There is no safe equivalent. The nearest Kubernetes setting is securityContext.privileged, which grants the same full host access and most clusters block it by policy.", instead: "Work out which capability was actually needed and grant only that." },
    { mistake: "Copying environment values straight into a manifest", why: "A password in Compose becomes a password in a Deployment, in version control, visible to anyone with get on the namespace.", instead: "Move it to a Secret and reference it with secretKeyRef." },
    { mistake: "Assuming depends_on becomes ordering", why: "Kubernetes has no equivalent. Pods start in parallel and a dependency that is not ready produces crash loops until it is.", instead: "Use readiness probes and let the application retry, or an init container that waits." },
  ],

  "docker-run-to-kubernetes": [
    { mistake: "Translating -v / to a hostPath volume", why: "It works and it gives the pod the node's filesystem. Anything that escapes the container owns the node.", instead: "Use a PersistentVolumeClaim, or a ConfigMap for configuration. A hostPath is a last resort with a written reason." },
    { mistake: "Expecting --restart always to map to something", why: "Kubernetes restartPolicy has no direct equivalent, because restarting is what a Deployment does by default. The flag has no meaning in a manifest.", instead: "Drop it. A Deployment restarts failed containers already." },
    { mistake: "Keeping -p host:container as a hostPort", why: "hostPort binds the node's port and limits the pod to one replica per node, which is almost never what was meant.", instead: "Use a Service. NodePort or LoadBalancer depending on how it should be reached." },
  ],

  // --- batch three ----------------------------------------------------------

  "kafka-unit-converter": [
    { mistake: "Assuming a Kafka duration is in seconds", why: "Almost every duration in Kafka config is MILLISECONDS. retention.ms=3600 is one hour of retention in seconds and 3.6 seconds in reality.", instead: "Read the suffix. .ms is milliseconds, .seconds is seconds, and there are few of the latter." },
    { mistake: "Setting retention.bytes expecting a topic-wide limit", why: "It is PER PARTITION. A topic with 12 partitions and retention.bytes=1GB can hold 12GB.", instead: "Divide by the partition count when sizing." },
    { mistake: "Setting max.message.bytes on the broker only", why: "The topic-level override wins, and the producer's max.request.size and the consumer's fetch.max.bytes must both allow it too. Any one of them rejects the message.", instead: "Change all three together, and test with a message at the new size." },
  ],

  "kafka-jaas-config-decoder": [
    { mistake: "Putting the password inline in sasl.jaas.config", why: "It lands in the properties file, in process listings, in container inspect output and in any log that dumps configuration.", instead: "Use a KafkaClient section in a separate JAAS file with restricted permissions, or a config provider that resolves the value at startup." },
    { mistake: "Forgetting the trailing semicolon", why: "A JAAS entry must end with a semicolon. Without it the parse fails with a message about the login module rather than about punctuation.", instead: "End every entry with a semicolon, inside the quoted value." },
    { mistake: "Using PlainLoginModule over a plaintext listener", why: "SASL/PLAIN sends the password essentially in the clear. It is only safe wrapped in TLS, which means SASL_SSL rather than SASL_PLAINTEXT.", instead: "Use SASL_SSL, or SCRAM which does not transmit the password itself." },
  ],

  "kafka-consumer-config-linter": [
    { mistake: "Leaving enable.auto.commit at its default", why: "It commits on a timer, so offsets advance for records the application has not finished processing. A crash then skips them, silently.", instead: "Commit manually after processing, or accept at-most-once and say so in the code." },
    { mistake: "Raising max.poll.records without raising max.poll.interval.ms", why: "More records per poll means longer between polls. Exceed the interval and the broker considers the consumer dead and rebalances, mid-batch, repeatedly.", instead: "Size the two together: worst-case per-record time times max.poll.records must fit inside the interval." },
    { mistake: "Relying on auto.offset.reset as a policy", why: "It only applies when there is no committed offset, so it fires on a brand new group or after retention removed the committed position. latest silently skips a backlog; earliest silently reprocesses everything.", instead: "Set it deliberately and monitor for it firing, because when it does something else has already gone wrong." },
  ],

  "kafka-streams-topology-viewer": [
    { mistake: "Assuming sub-topologies share a thread", why: "Each sub-topology is scheduled independently, and tasks are assigned per sub-topology. A repartition splits one topology into two that no longer share state or ordering.", instead: "Read the sub-topology boundaries as the real parallelism unit." },
    { mistake: "Ignoring the repartition topics", why: "Any key-changing operation followed by an aggregation creates an internal repartition topic, which is real network traffic, real disk and real retention on the cluster.", instead: "Check what the topology creates before deploying it. The topic predictor on this site lists them." },
    { mistake: "Treating a state store as ephemeral", why: "Stores are backed by changelog topics that are compacted and kept forever by default. Deleting the application without cleanup leaves them on the cluster.", instead: "Run the reset tool, and delete the internal topics deliberately." },
  ],

  "kafka-connect-pipeline-visualizer": [
    { mistake: "Setting tasks.max higher than the source can split", why: "A JDBC source with one table produces one task no matter what tasks.max says. The extra capacity is not used and the number is misleading.", instead: "Match tasks.max to the real parallelism: partitions for a sink, tables or partitions for a source." },
    { mistake: "Chaining transforms without checking order", why: "SMTs apply in the order named in the transforms list, and an ExtractNewRecordState after a field-level transform operates on a different record shape than expected.", instead: "Name them in the order they should run, and test with a real record." },
    { mistake: "Running a converter that does not match the data", why: "A JsonConverter reading Avro produces a deserialization error on every record, and the connector fails fast rather than skipping.", instead: "Match key and value converters to what is actually on the topic, which are separate settings." },
  ],

  "confluent-wire-format-decoder": [
    { mistake: "Feeding the whole payload to an Avro decoder", why: "The first five bytes are a magic byte and a schema id, not Avro. Decoding from byte zero fails or, worse, decodes into nonsense.", instead: "Skip five bytes. Every Confluent deserializer does this for you, which is why raw decoding surprises people." },
    { mistake: "Assuming a non-zero first byte means corruption", why: "It usually means the data was never written by a Confluent serializer: plain Avro, JSON or Protobuf all start with something else.", instead: "Check what produced the topic before debugging the bytes." },
    { mistake: "Treating the schema id as a version", why: "It is a globally unique registry id, not a per-subject version number. Two subjects can be at version 1 with completely different ids.", instead: "Look the id up in the registry to get the subject and version." },
  ],

  "kafka-crc32c-calculator": [
    { mistake: "Using CRC32 where Kafka uses CRC32C", why: "Kafka moved to CRC32C (Castagnoli) with the v2 record batch format in 0.11. The polynomials differ, so the checksums differ for the same bytes.", instead: "Use CRC32C for anything touching modern Kafka batches." },
    { mistake: "Computing the CRC over the whole batch", why: "The batch CRC covers the bytes AFTER the CRC field, not the whole batch. Including the header bytes gives a value that will never match.", instead: "Start from the attributes field, which is where the broker starts." },
  ],

  "kafka-message-decoder": [
    { mistake: "Assuming a payload is UTF-8 because it looks like text", why: "Avro and Protobuf payloads contain readable substrings, so a payload can look like broken text while being perfectly valid binary.", instead: "Check the first bytes. A Confluent payload starts with a zero magic byte and a schema id." },
    { mistake: "Reading console-consumer output as the raw bytes", why: "kafka-console-consumer applies a deserializer, by default a string one, so anything not valid UTF-8 is replaced with substitution characters before you see it.", instead: "Use a ByteArrayDeserializer with base64 output when the bytes matter." },
  ],

  "kubernetes-api-deprecation-checker": [
    { mistake: "Waiting for the deprecation warning to become an error", why: "A removed API returns a hard error at apply time, and the removal lands in a minor upgrade. A cluster upgrade then fails a deploy that worked the day before.", instead: "Check manifests against the target version BEFORE upgrading, which is what this page is for." },
    { mistake: "Assuming Helm charts are already updated", why: "A chart pinned to an old version can carry a removed apiVersion, and helm template shows it only when rendered.", instead: "Render the chart and check the output, not the values file." },
    { mistake: "Trusting kubectl convert", why: "It was removed as a built-in in 1.20 and the plugin does not cover every conversion, particularly where fields have no equivalent.", instead: "Read the migration notes for the specific resource. Some conversions genuinely change behaviour." },
  ],

  "kubernetes-secret-decoder": [
    { mistake: "Treating a Secret as encrypted", why: "It is base64, which is encoding. Anyone with get on Secrets in the namespace reads the value, and by default it is stored unencrypted in etcd.", instead: "Enable encryption at rest, restrict RBAC on Secrets specifically, and use an external secret store for anything high value." },
    { mistake: "Committing a Secret manifest to Git", why: "base64 is not obfuscation. A repository scanner and a casual reader both recover the value.", instead: "Use Sealed Secrets, SOPS or an external operator so what is committed is genuinely encrypted." },
    { mistake: "Using stringData and data interchangeably", why: "stringData takes plain text and is write-only; data takes base64. Putting base64 in stringData double-encodes it, and the application receives the base64 string.", instead: "Pick one. stringData is easier to get right by hand." },
  ],

  "kubernetes-service-account-token-decoder": [
    { mistake: "Using a legacy Secret-based token", why: "It never expires. Anyone who obtains it holds that service account's permissions until the Secret is deleted, and nothing rotates it.", instead: "Use projected bound tokens, the default since 1.24, which are short-lived and audience-bound." },
    { mistake: "Reading permissions out of the token", why: "The token identifies the service account and carries no permissions. What it can do is decided by RoleBindings evaluated at request time.", instead: "Use kubectl auth can-i --as=system:serviceaccount:ns:name to see the real answer." },
    { mistake: "Mounting the default service account token everywhere", why: "Every pod gets it unless told otherwise, so a compromised container can talk to the API server as that account.", instead: "Set automountServiceAccountToken: false unless the pod actually calls the API." },
  ],

  "kubernetes-manifest-visualizer": [
    { mistake: "Assuming a Service and a Deployment named the same are connected", why: "They are joined by labels, not by name. A Service selecting app: api matches nothing if the pod template says app: web, and both objects are valid.", instead: "Compare the Service selector against the POD TEMPLATE labels, not the Deployment's own labels." },
    { mistake: "Reading targetPort as the Service port", why: "port is what clients connect to and targetPort is the container port. Swapping them gives a Service that accepts connections and forwards them nowhere.", instead: "targetPort must match containerPort, or a named port on the container." },
  ],

  "kubernetes-service-checker": [
    { mistake: "Debugging DNS when the endpoints are empty", why: "A Service with no matching pods resolves fine and refuses connections. The symptom looks like networking and the cause is a label typo.", instead: "kubectl get endpoints <service> first. Empty means the selector matched nothing." },
    { mistake: "Expecting a Service to route to a not-ready pod", why: "Only pods passing their readiness probe are added to endpoints. A failing probe removes the pod silently, which looks like intermittent failure.", instead: "Check readiness before checking anything else in the network path." },
    { mistake: "Using a headless Service by accident", why: "clusterIP: None gives DNS records per pod and no load balancing or virtual IP. Set unintentionally, clients connect to one pod forever.", instead: "Leave clusterIP unset unless you specifically want per-pod DNS." },
  ],

  "kubernetes-network-policy-viewer": [
    { mistake: "Expecting a policy to work with no CNI support", why: "NetworkPolicy objects are accepted by the API server whether or not the CNI implements them. On a plugin without support they are stored and completely ignored.", instead: "Confirm the CNI enforces them. Calico, Cilium and Antrea do; some managed defaults do not." },
    { mistake: "Reading an empty podSelector as selecting nothing", why: "podSelector: {} selects EVERY pod in the namespace. Combined with an empty ingress rule it is a namespace-wide default deny.", instead: "Read {} as all, and use it deliberately for default-deny policies." },
    { mistake: "Adding an allow policy expecting it to override a deny", why: "Policies are additive and there is no deny rule and no precedence. Traffic is allowed if ANY policy allows it, so you cannot carve an exception out of a deny.", instead: "Narrow the deny instead, or select a different set of pods." },
  ],

  "kubernetes-rbac-viewer": [
    { mistake: "Granting a wildcard verb to save time", why: "verbs: [\"*\"] includes delete, deletecollection and impersonate. Impersonate in particular lets the holder act as any user, which is privilege escalation with extra steps.", instead: "List the verbs. get, list and watch cover most read use." },
    { mistake: "Using a ClusterRoleBinding where a RoleBinding was meant", why: "A ClusterRoleBinding grants the role in EVERY namespace. The distinction is one word and the blast radius is the whole cluster.", instead: "RoleBinding for namespace scope, and check which one you wrote." },
    { mistake: "Forgetting that secrets are readable by list", why: "get on a named Secret is narrow; list on Secrets returns every Secret's contents in the response. They are very different grants.", instead: "Avoid list on Secrets. Use get with resourceNames where possible." },
  ],

  "kubeconfig-viewer": [
    { mistake: "Sharing a kubeconfig to help someone debug", why: "It is a live credential. Anything the file can do, whoever holds it can do, and there is usually no expiry and no audit trail tying it back to a person.", instead: "Give them their own credential. Never paste a kubeconfig into a chat or a ticket." },
    { mistake: "Setting insecure-skip-tls-verify to get past a certificate error", why: "It disables verification entirely, so any machine-in-the-middle can impersonate the API server and collect the token in the same file.", instead: "Add the cluster CA with certificate-authority-data. The error is usually a missing CA, not a broken one." },
    { mistake: "Leaving current-context pointing at production", why: "Every kubectl command with no explicit context goes there. This is how a delete lands in the wrong cluster.", instead: "Use a prompt that shows the context, and set the namespace per context so a bare command is scoped." },
  ],

  "json-validator": [
    { mistake: "Assuming a duplicate key is an error", why: "It is valid JSON. Parsers keep the last value silently, so a config with a key written twice uses the second and the first looks authoritative.", instead: "Check for duplicates explicitly. No parser will tell you." },
    { mistake: "Writing a trailing comma", why: "JSON does not allow it, unlike JavaScript. It is the most common hand-editing error and the message is usually about an unexpected token.", instead: "Use JSON5 or YAML if you want trailing commas, and keep strict JSON for interchange." },
    { mistake: "Relying on key order", why: "Objects are unordered by specification. Most parsers preserve insertion order in practice, but nothing guarantees it across languages.", instead: "Use an array if order is meaningful." },
  ],

  "env-to-configmap": [
    { mistake: "Putting a credential in a ConfigMap", why: "ConfigMaps are not access-controlled the way Secrets are, are readable by anyone with get in the namespace, and appear in kubectl describe output in full.", instead: "Split the file: non-secret values to a ConfigMap, credentials to a Secret." },
    { mistake: "Expecting .env quoting rules to carry over", why: "Docker Compose, dotenv libraries and shells all differ on quotes, escapes and interpolation. Kubernetes does none of it: the value is literal.", instead: "Check any value containing quotes, spaces or a dollar sign after conversion." },
    { mistake: "Assuming a ConfigMap change reaches the pod", why: "Values injected with envFrom are read at container start. Editing the ConfigMap does nothing until the pod restarts, unlike a mounted volume which updates eventually.", instead: "Restart the workload, or mount as a volume if live updates matter." },
  ],

  "container-image-reference-parser": [
    { mistake: "Assuming the first path component is a registry", why: "It is only a registry if it contains a dot or a colon, or is exactly localhost. So myregistry/app resolves to Docker Hub and myregistry.io/app does not.", instead: "Add a dot, or write the registry explicitly." },
    { mistake: "Using a tag as if it were immutable", why: "A tag is a pointer and can be moved. Two pulls of the same tag on different days can give different images, which defeats a rollback.", instead: "Pin by digest for anything reproducible. The tag stays for humans." },
    { mistake: "Using a capital letter in a repository path", why: "Path components must be lowercase. A capital is rejected by the registry with an error that does not mention case.", instead: "Lowercase the whole path. Only the tag allows mixed case." },
  ],

  "ingress-to-gateway-api": [
    { mistake: "Expecting controller annotations to translate", why: "Annotations like rewrite-target are nginx-specific extensions with no place in the Gateway API spec. Some map to a filter, some have no equivalent at all.", instead: "Check each annotation individually. The ones with no equivalent need a rethink, not a translation." },
    { mistake: "Assuming a HTTPRoute attaches automatically", why: "A route must reference a Gateway through parentRefs, and the Gateway must allow the route's namespace. Both sides have to agree or the route is ignored silently.", instead: "Set parentRefs, and check allowedRoutes on the Gateway listener." },
    { mistake: "Treating GatewayClass as optional", why: "A Gateway with no GatewayClass matching an installed controller is accepted and never programmed. There is no error, only a Gateway that never gets an address.", instead: "Confirm the GatewayClass exists and its controller is running before debugging routes." },
  ],

  // --- batch four -----------------------------------------------------------

  "avro-binary-decoder": [
    { mistake: "Feeding Confluent-framed bytes to a raw Avro decoder", why: "The first five bytes are a magic byte and a schema id. Decoding from byte zero either fails or produces nonsense that looks like corruption.", instead: "Strip five bytes, or let the tool detect the framing." },
    { mistake: "Assuming Avro binary is self-describing", why: "It is not. The bytes carry no field names and no types; without the writer schema they are unreadable.", instead: "Keep the schema with the data, or use a registry." },
    { mistake: "Reading a long as if it were fixed width", why: "Avro encodes integers as zigzag varints, so a value's byte length depends on its magnitude.", instead: "Decode with the schema rather than by offset." },
  ],

  "avro-to-json-converter": [
    { mistake: "Writing a union value unwrapped", why: "Avro JSON wraps a non-null union value in its type name. Plain JSON is rejected by the console producer with a message about the union.", instead: "Wrap it: {\"string\":\"value\"}, or null for the null branch." },
    { mistake: "Assuming Avro JSON is ordinary JSON", why: "Bytes are encoded as ISO-8859-1 strings and unions are wrapped. Round-tripping through a normal JSON tool corrupts both.", instead: "Use the Avro JSON encoding when talking to Avro tooling, and plain JSON everywhere else." },
    { mistake: "Omitting a field that has a default", why: "Avro JSON requires every field to be present, defaults included. Defaults apply to schema resolution, not to the encoding.", instead: "Write every field." },
  ],

  "yaml-validator": [
    { mistake: "Leaving yes, no, on and off unquoted", why: "YAML 1.1 reads them as booleans, so country: NO becomes false. This is the Norway problem and it is still live in most parsers.", instead: "Quote any string that could be read as a boolean." },
    { mistake: "Writing a version as an unquoted number", why: "1.0 becomes the number 1 and 1.10 becomes 1.1. Version numbers are strings.", instead: "Quote them." },
    { mistake: "Mixing tabs and spaces", why: "YAML forbids tabs for indentation entirely, and the parse error is often reported on a later line.", instead: "Spaces only. Configure the editor to convert." },
  ],

  "yaml-json-converter": [
    { mistake: "Expecting YAML comments to survive", why: "JSON has no comments, so a round trip through JSON deletes every one of them silently.", instead: "Convert one way only, or keep the YAML as the source of truth." },
    { mistake: "Assuming key order is preserved", why: "JSON objects are unordered by specification, and some converters sort keys.", instead: "Use an array if order matters." },
    { mistake: "Converting a large integer", why: "Numbers beyond 2^53 lose precision in JSON. An ID written as a bare number can come back changed.", instead: "Quote large integers so they stay strings." },
  ],

  "kubernetes-yaml-validator": [
    { mistake: "Omitting the namespace", why: "The manifest applies to whichever namespace kubectl currently points at, which is how something lands in the wrong one.", instead: "Set metadata.namespace, or apply with -n explicitly." },
    { mistake: "Leaving allowPrivilegeEscalation unset", why: "It defaults to true, so a process can gain privileges through setuid binaries. Restricted Pod Security admission rejects it.", instead: "Set securityContext.allowPrivilegeEscalation: false." },
    { mistake: "Using :latest in a Deployment", why: "The image is not pinned, so a rollout can pull something different and a rollback cannot reproduce the old one.", instead: "Pin a tag, and a digest where you can." },
  ],

  "base64-encode-decode": [
    { mistake: "Using standard base64 in a URL", why: "+ and / are not URL-safe and get percent-encoded or mangled by proxies.", instead: "Use the URL-safe alphabet with - and _, which is what JWTs use." },
    { mistake: "Assuming base64 is encryption", why: "It is an encoding with no key. Anyone can decode it instantly.", instead: "Encrypt if the content is sensitive. Base64 only makes bytes transport-safe." },
    { mistake: "Rejecting unpadded input", why: "URL-safe base64 usually drops the = padding, and a strict decoder fails on it.", instead: "Pad to a multiple of four before decoding, or use a decoder that tolerates it." },
  ],

  "kustomize-build": [
    { mistake: "Expecting patches to apply in the order written", why: "Kustomize has a fixed transformer order: generators, then transformers, then patches, then name and label transformers. Your file order does not change it.", instead: "Read the ordering rather than inferring it from the file." },
    { mistake: "Using commonLabels on an existing Deployment", why: "It adds labels to spec.selector too, which is immutable. The apply fails and the fix is to recreate the Deployment.", instead: "Use labels with includeSelectors: false, or set the selector once and never change it." },
    { mistake: "Referencing a resource file that is not committed", why: "kustomize build fails on a missing path, and in CI that surfaces as a build error rather than a missing file.", instead: "Keep resources relative and committed." },
  ],

  "protobuf-binary-decoder": [
    { mistake: "Assuming a field tag identifies the type", why: "The wire type distinguishes varint from length-delimited and nothing more. A length-delimited field could be a string, bytes, a packed array or a nested message.", instead: "Decode with the .proto, or read every possible interpretation, which is what this page shows." },
    { mistake: "Expecting an unknown field to be an error", why: "Protobuf ignores unknown fields by design, which is what makes it forward compatible. A typo in a field number is silently dropped.", instead: "Check the field numbers against the schema." },
    { mistake: "Reading a negative int32 as a small number", why: "A negative value encoded as int32 uses ten bytes, because it is sign-extended. sint32 uses zigzag and is much smaller.", instead: "Use sint32 or sint64 for values that are often negative." },
  ],

  "kafka-properties-to-yaml": [
    { mistake: "Nesting dotted keys in YAML", why: "Kafka reads bootstrap.servers as one literal key. Nesting it under bootstrap: servers: produces a key Kafka never looks up.", instead: "Keep the keys flat and quoted." },
    { mistake: "Leaving a JAAS value unquoted", why: "It contains spaces, quotes and a semicolon, all of which change meaning in YAML.", instead: "Quote the whole value, and escape the inner quotes." },
    { mistake: "Putting a password in a ConfigMap", why: "Anyone with get on the namespace reads it, and it appears in describe output.", instead: "Use a Secret and reference it, or a config provider that resolves at startup." },
  ],

  "kafka-timestamp-converter": [
    { mistake: "Converting -1 as a date", why: "It is Kafka's sentinel for no timestamp, and it is also what offsetsForTimes returns when no record matches.", instead: "Treat it as a sentinel. Converting gives December 1969." },
    { mistake: "Reading seconds as milliseconds", why: "The result lands in 1970, which looks like an uninitialised value and gets investigated as a bug.", instead: "Count the digits. Thirteen is milliseconds." },
    { mistake: "Assuming a record timestamp is the event time", why: "With the default CreateTime it is whatever the producer set, which can be wrong or in the future. With LogAppendTime the broker overwrites it.", instead: "Check message.timestamp.type on the topic before trusting it." },
  ],

  "kafka-streams-topic-predictor": [
    { mistake: "Assuming internal topics are cleaned up", why: "Changelog and repartition topics survive the application. Deleting the app leaves them on the cluster with their retention.", instead: "Run the application reset tool, then delete the internal topics deliberately." },
    { mistake: "Ignoring changelog retention", why: "A changelog is compacted, so it keeps the latest value per key forever. On a large keyspace that is real and permanent disk.", instead: "Size for it, and set a retention where the store is a windowed one." },
    { mistake: "Changing the application id casually", why: "It is part of every internal topic name, so changing it orphans the old topics and rebuilds every store from scratch.", instead: "Treat it as permanent." },
  ],

  "kafka-oauth-token-decoder": [
    { mistake: "Assuming the principal comes from sub", why: "sasl.oauthbearer.sub.claim.name decides it, and many providers put the identity in client_id or azp instead.", instead: "Set the claim name to match the token your provider issues." },
    { mistake: "Expecting Kafka to check scopes", why: "Kafka uses the token to establish a principal. Authorisation is ACLs, evaluated separately.", instead: "Grant ACLs to the principal. Scopes alone permit nothing." },
    { mistake: "Not handling token expiry in the client", why: "The client must refresh before exp or the connection fails mid-stream, often under load when it matters.", instead: "Use a callback handler that refreshes ahead of expiry." },
  ],

  "kafka-record-header-viewer": [
    { mistake: "Forgetting headers count toward the message size", why: "Headers are part of the record and count against max.message.bytes. Many small headers on a small value is mostly headers.", instead: "Include them when sizing." },
    { mistake: "Putting large values in headers", why: "Headers are not compressed independently and are read by every consumer, including ones that ignore them.", instead: "Keep them small. Put payload in the value." },
    { mistake: "Assuming header keys are unique", why: "The record header API is a list, not a map, so the same key can appear more than once and clients differ on which wins.", instead: "Read all of them, or ensure the producer writes each key once." },
  ],

  "kafka-topic-regex-tester": [
    { mistake: "Leaving a dot unescaped", why: "In a regex a dot matches any character, so orders.created also matches ordersXcreated.", instead: "Escape it as orders\\\\.created." },
    { mistake: "Expecting a new topic to be picked up immediately", why: "A pattern subscription re-evaluates on a metadata refresh, controlled by metadata.max.age.ms, which defaults to five minutes.", instead: "Lower it if faster discovery matters, and accept the extra metadata traffic." },
    { mistake: "Using a pattern that matches internal topics", why: "A broad pattern can match __consumer_offsets or changelog topics, which a consumer should never read.", instead: "Anchor the pattern, and exclude names starting with two underscores." },
  ],

  "kafka-group-id-validator": [
    { mistake: "Using a group id with spaces or unusual characters", why: "It becomes part of metrics and file paths, and the same dot-versus-underscore collision as topic names applies.", instead: "Stick to lowercase, hyphens and dots, and be consistent about which." },
    { mistake: "Sharing one group id across unrelated consumers", why: "They will rebalance against each other and split partitions, so each sees only some of the messages.", instead: "One group id per logical consumer application." },
    { mistake: "Changing the group id to reset offsets", why: "A new group starts from auto.offset.reset, which usually means reprocessing everything or skipping the backlog.", instead: "Use kafka-consumer-groups --reset-offsets on the existing group." },
  ],

  "kafka-connect-config-validator": [
    { mistake: "Setting tasks.max above the available parallelism", why: "A sink cannot use more tasks than the topic has partitions, and a source is limited by what it can split.", instead: "Match tasks.max to partitions for a sink." },
    { mistake: "Omitting the name field", why: "A connector posted without a name is rejected, and the error is about the request body rather than the field.", instead: "Include name at the top level, outside config, when posting to the REST API." },
    { mistake: "Leaving errors.tolerance at none", why: "One bad record stops the connector entirely, which for a stream of mixed data is an outage.", instead: "Set errors.tolerance: all with a dead letter queue, so bad records are kept rather than dropped." },
  ],

  "kafka-smt-predicate-tester": [
    { mistake: "Assuming a predicate filters records", why: "It does not. A predicate decides whether the TRANSFORM applies; records that do not match pass through unchanged.", instead: "Use the Filter transform with a predicate to actually drop records." },
    { mistake: "Forgetting negate", why: "negate: true inverts the predicate, and it is easy to read a chain as doing the opposite of what it does.", instead: "Check every predicate for negate before reasoning about the chain." },
    { mistake: "Ordering transforms wrongly", why: "They apply in the order named in the transforms list, and a predicate evaluates against the record as it is at that point, not the original.", instead: "Name them in execution order and test with a real record." },
  ],

  "kubernetes-yaml-splitter": [
    { mistake: "Leaving two objects with the same kind and name", why: "kubectl apply processes documents in order and the last one wins, silently.", instead: "Split and check for duplicates before applying." },
    { mistake: "Using --- inside a literal block", why: "A --- inside a block scalar is content, not a separator, and a naive splitter breaks the document.", instead: "Split with a YAML parser, not a string split." },
    { mistake: "Assuming apply order matches file order", why: "kubectl does not sort by dependency. A Deployment referencing a ConfigMap defined later in the same file still applies first.", instead: "Apply in dependency order, or rely on the controller retrying." },
  ],

  "kafka-acl-viewer": [
    { mistake: "Granting topic READ without group READ", why: "A consumer needs READ on the topic AND READ on its consumer group. With only the first it fails to join, with an error about the group.", instead: "Grant both." },
    { mistake: "Leaving host as *", why: "The default allows the principal from anywhere. It is rarely reconsidered and is the easiest ACL tightening available.", instead: "Restrict host where the client network is known." },
    { mistake: "Expecting DENY to be a filter", why: "In Kafka a DENY always wins over an ALLOW for the same resource, exactly like IAM. It is not a precedence hint.", instead: "Use DENY for guardrails, and scope ALLOW properly." },
  ],

  // --- batch five -----------------------------------------------------------

  "avro-schema-to-sample-data": [
    { mistake: "Using generated data as a fixture", why: "It is shaped by the schema and means nothing. Assertions written against it test the generator.", instead: "Use it to exercise a pipeline, not to verify behaviour." },
    { mistake: "Forgetting the union wrapping", why: "Sample data in Avro JSON wraps union values in their type. Feeding it to a plain JSON consumer fails.", instead: "Pick the output format that matches what will read it." },
    { mistake: "Assuming defaults fill optional fields", why: "Avro JSON requires every field present. A default applies to schema resolution, not encoding.", instead: "Fill optional fields when the consumer expects them." },
  ],

  "json-schema-to-avro": [
    { mistake: "Expecting integer to become int", why: "JSON Schema integer has no width, so the safe mapping is long. Choosing int silently overflows above two billion.", instead: "Constrain with maximum if you want int, and say so." },
    { mistake: "Assuming a JSON Schema union maps cleanly", why: "oneOf and anyOf are not Avro unions. Avro unions are ordered and resolved by position.", instead: "Simplify the schema first, or hand-write the union." },
    { mistake: "Skipping the namespace", why: "Avro records without a namespace collide in a registry as soon as two subjects share a record name.", instead: "Set a namespace on every generated schema." },
  ],

  "json-to-avro-schema": [
    { mistake: "Inferring from one sample", why: "A field absent in the sample is absent from the schema, and a null is inferred as null-only.", instead: "Give several samples covering the real variation." },
    { mistake: "Accepting int for an id", why: "A number with no decimal part infers as int, which overflows at 2,147,483,647. Ids reach that.", instead: "Widen to long for anything that counts up." },
    { mistake: "Trusting inferred nullability", why: "A field present in every sample is inferred required, which breaks the first time it is absent.", instead: "Mark optional fields explicitly rather than relying on the samples." },
  ],

  "helm-chart-validator": [
    { mistake: "Mixing apiVersion v1 and v2 conventions", why: "Dependencies live in requirements.yaml for v1 and in Chart.yaml for v2. A v2 chart with requirements.yaml silently ignores it.", instead: "Set apiVersion: v2 and put dependencies in Chart.yaml." },
    { mistake: "Using a version that is not semver", why: "Helm requires semver for version. A value like 1.0 is rejected on package.", instead: "Use three components." },
    { mistake: "Confusing version and appVersion", why: "version is the chart's, appVersion is the application's. Bumping only appVersion means the chart never changes for Helm.", instead: "Bump version on every chart change." },
  ],

  "helm-values-diff": [
    { mistake: "Reading a values diff as a manifest diff", why: "Values feed templates. A changed value may produce no manifest change, or change ten resources.", instead: "Diff the rendered output when it matters." },
    { mistake: "Assuming an absent key means default", why: "A key removed from values falls back to the chart default, which may differ from the previous explicit value.", instead: "Compare against the chart's values.yaml, not only against the previous file." },
    { mistake: "Editing values without checking types", why: "A tag written as 1.0 unquoted becomes a number and renders as 1.", instead: "Quote version-like values." },
  ],

  "kafka-config-to-strimzi": [
    { mistake: "Setting listeners in the Kafka CR config", why: "Strimzi owns listeners, storage and rack. Settings it manages are rejected or overwritten.", instead: "Use the CR's own listeners section." },
    { mistake: "Expecting the operator to keep your topic settings", why: "Topics are separate KafkaTopic resources. Broker defaults do not retroactively change existing topics.", instead: "Manage topics as their own resources." },
    { mistake: "Migrating certificates by copying files", why: "Strimzi generates and rotates its own CA and certificates. Hand-placed files are replaced.", instead: "Let the operator manage them, or supply a custom CA the documented way." },
  ],

  "zookeeper-to-kraft-converter": [
    { mistake: "Treating the config conversion as the migration", why: "Converting settings is the easy part. The metadata itself has to move, which is a documented multi-step procedure with a dual-write phase.", instead: "Follow the migration procedure. This page only shows the config side." },
    { mistake: "Forgetting to format the storage directory", why: "KRaft needs kafka-storage.sh format with a cluster id before the first start, which ZooKeeper never required.", instead: "Format before starting, and keep the cluster id." },
    { mistake: "Assuming every setting has an equivalent", why: "Several ZooKeeper-era settings have no KRaft counterpart and are simply gone.", instead: "Read the ones flagged as having no equivalent rather than translating them." },
  ],

  "kafka-consumer-assignment-visualizer": [
    { mistake: "Running more consumers than partitions", why: "A partition goes to exactly one consumer in a group, so the extras idle and add rebalance cost.", instead: "Scale consumers up to the partition count, no further." },
    { mistake: "Assuming assignors agree", why: "range, roundrobin, sticky and cooperative-sticky produce different assignments, and range in particular skews across multiple topics.", instead: "Set partition.assignment.strategy deliberately." },
    { mistake: "Ignoring the rebalance protocol", why: "The eager protocol stops every consumer on any membership change. Cooperative only moves the partitions that need moving.", instead: "Use cooperative-sticky unless something prevents it." },
  ],

  "kafka-partition-assignment-visualizer": [
    { mistake: "Leaving every leader on one broker", why: "Leaders take all the client traffic. Concentrated leaders mean one broker saturated and the rest idle.", instead: "Run the preferred leader election, and check auto.leader.rebalance.enable." },
    { mistake: "Ignoring a shrunk ISR", why: "A partition with fewer in-sync replicas than min.insync.replicas rejects acks=all writes, and the producer error names the topic rather than the cause.", instead: "Alert on UnderMinIsrPartitionCount." },
    { mistake: "Assigning replicas without rack awareness", why: "Without broker.rack, replicas can land in one failure domain and a single rack loss takes the partition offline.", instead: "Set broker.rack and reassign." },
  ],

  "kubernetes-node-affinity-tester": [
    { mistake: "Using required affinity for a preference", why: "requiredDuringScheduling means the pod stays Pending forever if nothing matches. There is no fallback.", instead: "Use preferred unless the pod genuinely cannot run elsewhere." },
    { mistake: "Expecting affinity to re-evaluate", why: "IgnoredDuringExecution means a running pod stays put even when the node stops matching.", instead: "Nothing re-evaluates. Evict deliberately if placement must change." },
    { mistake: "Confusing nodeSelector with nodeAffinity", why: "nodeSelector is exact-match only and cannot express In, NotIn or Exists.", instead: "Use nodeAffinity for anything beyond equality." },
  ],

  "kubernetes-api-version-checker": [
    { mistake: "Validating against the running version instead of the target", why: "The point is to catch what breaks on upgrade. Checking against today's version finds nothing.", instead: "Set the target to the version you are moving to." },
    { mistake: "Assuming a deprecated API still works", why: "Deprecated and removed are different. A removed API is a hard error at apply time.", instead: "Check the removal version, not the deprecation notice." },
    { mistake: "Only checking your own manifests", why: "Charts, operators and vendored YAML carry old apiVersions too.", instead: "Render everything that gets applied, then check the output." },
  ],

  "kubernetes-resource-calculator": [
    { mistake: "Omitting a memory limit", why: "Memory is incompressible. Without a limit a container grows until the kernel OOM kills something on the node, not necessarily itself.", instead: "Always set a memory limit. Equal to the request gives Guaranteed." },
    { mistake: "Setting a CPU limit to guarantee CPU", why: "The request is the guarantee; the limit is a throttle that applies even when the node is idle.", instead: "Set requests carefully and be cautious with CPU limits." },
    { mistake: "Sizing from one replica", why: "The scheduler must find requests times replicas, and a request that fits once may not fit ten times.", instead: "Size against the total and the largest node." },
  ],

  "kubernetes-rollout-timing": [
    { mistake: "Setting maxUnavailable to zero without surge", why: "With both at zero nothing can move and the rollout stalls. With surge one it proceeds one pod at a time.", instead: "Allow either surge or unavailability, and expect the rollout to take replicas times readiness time." },
    { mistake: "Forgetting the preStop hook", why: "Without one, a pod stops accepting traffic and is killed before endpoints propagate, dropping in-flight requests.", instead: "Add a preStop sleep of a few seconds." },
    { mistake: "Ignoring initialDelaySeconds in the estimate", why: "Every replica waits it out. Thirty seconds times twenty replicas at maxSurge one is ten minutes.", instead: "Lower the delay and use a startup probe for slow-starting apps." },
  ],

  "kubernetes-label-selector-tester": [
    { mistake: "Changing a Deployment's selector", why: "spec.selector is immutable. Changing it requires deleting and recreating the Deployment, which is downtime.", instead: "Choose it once. Put changeable metadata in non-selector labels." },
    { mistake: "Letting selector and template labels drift", why: "A selector matching nothing creates pods the Deployment does not own, so it creates more forever.", instead: "They must agree. The selector must be a subset of the template labels." },
    { mistake: "Assuming a Service selector works like a Deployment's", why: "A Service selector is equality-only and has no matchExpressions.", instead: "Keep Service selectors simple." },
  ],

  "kubernetes-taint-toleration-tester": [
    { mistake: "Expecting a toleration to attract a pod", why: "A toleration only permits a pod on a tainted node. It does not prefer that node.", instead: "Pair it with nodeAffinity or a nodeSelector to actually place the pod." },
    { mistake: "Mismatching the effect", why: "A toleration for NoSchedule does not cover NoExecute. An existing pod is evicted by the second.", instead: "Match the effect, or leave it empty to tolerate all." },
    { mistake: "Using Exists with no key", why: "key empty with operator Exists tolerates EVERY taint, including the unreachable ones that exist to evict.", instead: "Name the key unless you truly mean all." },
  ],

  "kubectl-jsonpath-tester": [
    { mistake: "Assuming kubectl JSONPath is standard JSONPath", why: "kubectl implements its own dialect: range/end, no filters in some versions, and different quoting. Expressions from other tools often fail.", instead: "Test against kubectl's dialect, which is what this page uses." },
    { mistake: "Quoting wrongly for the shell", why: "Single quotes work in bash and not in PowerShell, and the expression itself contains braces the shell may expand.", instead: "Wrap in single quotes on bash and double on PowerShell, escaping inner quotes." },
    { mistake: "Expecting JSON output", why: "JSONPath output is text. Nested structures print in a Go format that is not JSON.", instead: "Use -o json with jq when you need JSON out." },
  ],

  "kubernetes-secret-encoder": [
    { mistake: "Believing the output is protected", why: "base64 is encoding. Anyone reading the manifest reads the value.", instead: "Encrypt before committing, with Sealed Secrets or SOPS." },
    { mistake: "Committing the generated manifest", why: "The whole point of the encoding is transport, not secrecy. A repository scanner recovers it instantly.", instead: "Generate at deploy time, or commit only encrypted output." },
    { mistake: "Adding a trailing newline to the value", why: "Encoding a value with a newline gives a credential with a newline, and the failure is an authentication error with no clue.", instead: "Trim before encoding. echo -n rather than echo." },
  ],

  "protobuf-to-avro-schema": [
    { mistake: "Expecting proto3 optionality to survive", why: "Proto3 scalars have no null. A field left unset is the zero value, which is not the same as an Avro null union.", instead: "Decide per field whether absence means null or zero, and encode that deliberately." },
    { mistake: "Mapping enums directly", why: "Proto enums require a zero value and allow unknown values through. Avro enums are closed and reject anything unlisted.", instead: "Map to a string, or include a default symbol." },
    { mistake: "Ignoring field numbers", why: "Protobuf identifies fields by number and Avro by name and position. A rename is safe in protobuf and breaking in Avro.", instead: "Keep names stable when both formats are in play." },
  ],

  "protobuf-to-json-converter": [
    { mistake: "Expecting snake_case in the JSON", why: "Canonical protobuf JSON uses lowerCamelCase, so email_address becomes emailAddress. Most libraries accept both on input and emit camel.", instead: "Configure the printer if you need original names, and be consistent." },
    { mistake: "Reading an absent field as null", why: "Proto3 JSON omits scalar defaults entirely. An absent field means zero, empty or false, not null.", instead: "Use wrappers or optional if you need to distinguish." },
    { mistake: "Assuming 64-bit ints stay numbers", why: "int64 and uint64 are encoded as STRINGS in canonical protobuf JSON, because JSON numbers lose precision above 2^53.", instead: "Parse them as strings." },
  ],

  "hash-generator": [
    { mistake: "Hashing passwords with SHA-256", why: "General-purpose hashes are designed to be fast, which is exactly wrong for a password. A GPU tries billions of candidates per second against one.", instead: "Use bcrypt, scrypt or Argon2. They are deliberately slow and salted, and the cost is tunable as hardware improves." },
    { mistake: "Using MD5 to detect tampering", why: "Collisions are trivially constructible, so an attacker can produce a different file with the same digest. It is fine as a non-adversarial checksum and useless as a security control.", instead: "SHA-256 for anything an attacker could influence." },
    { mistake: "Comparing digests with a normal equality check", why: "A byte-by-byte comparison returns early on the first difference, which leaks how much of the value matched.", instead: "Use a constant-time comparison from your language's crypto library." },
  ],

  // --- backfill: generators, calculators and reference pages ---------------

  "iam-policy-evaluator": [
    { mistake: "Reading an Allow as the final answer", why: "Evaluation is: explicit Deny wins, then an SCP or permission boundary can remove it, then a resource policy can grant it. An Allow in the identity policy is one input of several.", instead: "Check the boundaries and the resource policy too. A permission that works in one account can fail in another with the same identity policy." },
    { mistake: "Forgetting the resource policy can grant on its own", why: "For S3, KMS and a few others, a resource policy can permit a principal with no matching identity policy at all. Cross-account access usually works this way.", instead: "Evaluate both sides when the principal is in another account." },
    { mistake: "Assuming NotAction means Deny", why: "NotAction in an Allow grants everything EXCEPT the listed actions, which is almost always wider than intended.", instead: "Prefer listing actions explicitly. NotAction is for a small number of genuine exclusions." },
  ],

  "s3-bucket-policy-generator": [
    { mistake: "Making a bucket public to serve static files", why: "Principal * grants to the entire internet, and the bucket then also answers ListBucket if that is permitted. Almost every S3 leak starts here.", instead: "Use CloudFront with origin access control and keep the bucket private." },
    { mistake: "Omitting the deny on insecure transport", why: "Without an explicit Deny on aws:SecureTransport false, the bucket accepts plain HTTP.", instead: "Add that Deny to every bucket policy as a matter of course." },
    { mistake: "Granting on the bucket ARN when objects were meant", why: "arn:aws:s3:::bucket covers bucket-level actions and arn:aws:s3:::bucket/* covers objects. GetObject on the bucket ARN grants nothing.", instead: "List both, with the right actions on each." },
  ],



  "which-cryptography-algorithm": [
    { mistake: "Choosing an algorithm before the threat model", why: "The right primitive depends on what you are defending against. Encryption does not give integrity, hashing does not give secrecy, and signing does not give confidentiality.", instead: "State the property you need first, then pick." },
    { mistake: "Using a general-purpose hash for passwords", why: "SHA-256 is designed to be fast, which is exactly wrong here. A GPU tries billions of candidates a second.", instead: "bcrypt, scrypt or Argon2, which are deliberately slow and salted." },
    { mistake: "Implementing the construction yourself", why: "The primitive is rarely the weakness. Mode of operation, IV reuse, padding and key management are where real breaks happen.", instead: "Use a vetted library at the highest level it offers, such as libsodium's secretbox rather than raw AES." },
  ],

  "cron-expression-generator": [
    { mistake: "Setting both day-of-month and day-of-week", why: "When both are restricted cron ORs them, so the job runs on both rather than on their intersection.", instead: "Leave one as *, or use two schedules." },
    { mistake: "Assuming the schedule runs in your timezone", why: "Kubernetes CronJobs ran in the controller's timezone, usually UTC, until spec.timeZone arrived in 1.27. Most other cron runs in the host's.", instead: "Set the timezone explicitly where supported, and write UTC otherwise." },
    { mistake: "Scheduling more often than the job takes", why: "With concurrencyPolicy Allow, which is the default, runs overlap and accumulate until something falls over.", instead: "Set Forbid, and make the interval longer than the worst-case duration." },
  ],

  "vpc-subnet-planner": [
    { mistake: "Forgetting the five addresses AWS reserves", why: "Every subnet loses the network address, the VPC router, DNS, one reserved for future use, and broadcast. A /28 gives eleven usable, not sixteen.", instead: "Subtract five when sizing, and avoid subnets smaller than /28." },
    { mistake: "Allocating overlapping ranges across environments", why: "Peering and transit gateways refuse overlapping CIDRs, and the discovery happens when two teams first need to connect.", instead: "Allocate from one plan up front, including environments that seem unrelated today." },
    { mistake: "Sizing subnets for today's pod count", why: "The subnet CIDR cannot be changed after creation. On EKS every pod takes an address from it, so a subnet sized for nodes runs out at the pod level.", instead: "Size generously. Address space inside a private VPC is free." },
  ],

  "avro-schema-diff": [
    { mistake: "Assuming a compatible change is compatible in both directions", why: "Adding a field with a default is backward compatible and not forward compatible. Which one you need depends on whether readers or writers upgrade first.", instead: "Decide the deployment order first, then pick the compatibility mode that matches it." },
    { mistake: "Renaming a field", why: "Avro matches by name, so a rename is a delete plus an add. Readers on the old schema lose the value entirely.", instead: "Add an alias instead, which schema resolution understands." },
    { mistake: "Changing a field's type to a union", why: "Promoting string to [null, string] is not compatible in either direction unless defaults line up exactly, because the encoding changes.", instead: "Add a new field and deprecate the old one." },
  ],

  "kafka-acl-generator": [
    { mistake: "Granting on the topic and forgetting the group", why: "A consumer needs READ on the topic AND READ on its consumer group. With only the first it fails to join, and the error names the group.", instead: "Grant both. A producer with transactions also needs WRITE on the transactional id." },
    { mistake: "Using LITERAL where PREFIXED was meant", why: "A literal ACL covers exactly one name. A service writing to a topic per tenant needs a prefixed pattern or an ACL per topic forever.", instead: "Use PREFIXED for anything with a naming convention." },
    { mistake: "Leaving host as *", why: "The default permits the principal from anywhere on the network. It is the cheapest tightening available and is almost never applied.", instead: "Restrict host where the client network is known." },
  ],

  "kafka-batching-calculator": [
    { mistake: "Believing linger.ms=0 disables batching", why: "It does not. The producer still batches whatever has accumulated while the previous request was in flight, so throughput under load is far better than the setting suggests.", instead: "Raise linger.ms only if latency budget allows. At high throughput it changes little." },
    { mistake: "Raising batch.size without raising buffer.memory", why: "batch.size is per partition. With many partitions the producer blocks on buffer.memory long before batches fill.", instead: "Size buffer.memory against batch.size times the partitions one producer writes to." },
    { mistake: "Assuming a larger batch always compresses better", why: "It usually does, but the batch is capped by max.request.size and by the broker's max.message.bytes, and exceeding either fails the send.", instead: "Check all three limits together." },
  ],

  "kafka-broker-config-generator": [
    { mistake: "Running one broker with default internal topic settings", why: "__consumer_offsets and the transaction log default to a replication factor of three. On a single broker they cannot be created and consumers fail with a confusing error.", instead: "Set offsets.topic.replication.factor and transaction.state.log.replication.factor to 1 for a single-broker setup." },
    { mistake: "Setting min.insync.replicas equal to the replication factor", why: "One broker restarting then stops all acks=all writes. There is no headroom for routine maintenance.", instead: "min.isr = RF - 1." },
    { mistake: "Leaving auto.create.topics.enable on", why: "A typo in a topic name silently creates a topic with default partitions and replication, which then looks like data loss.", instead: "Turn it off outside development." },
  ],

  "kafka-client-properties-generator": [
    { mistake: "Putting the password directly in the properties file", why: "It lands in the file, in process listings, in container inspection and in any log that records configuration.", instead: "Use a config provider, or a JAAS file with restricted permissions." },
    { mistake: "Using SASL_PLAINTEXT with the PLAIN mechanism", why: "SASL/PLAIN sends the password essentially in the clear. Without TLS it is readable on the wire.", instead: "SASL_SSL, or SCRAM which never transmits the password itself." },
    { mistake: "Reusing a broker properties file for a client", why: "Broker and client settings look similar and are different files with different keys. A client reading a broker config silently ignores most of it.", instead: "Generate the client file separately." },
  ],

  "kafka-cluster-sizing-calculator": [
    { mistake: "Sizing from producer throughput alone", why: "Replication multiplies write traffic by the replication factor, and every consumer group multiplies read traffic. A cluster carrying 100 MB/s of produce can be moving a gigabyte.", instead: "Include replication and consumer fan-out in the network budget." },
    { mistake: "Ignoring the page cache", why: "Kafka reads from the page cache when consumers are caught up and from disk when they are not. A cluster sized on disk throughput alone looks fine until one consumer falls behind.", instead: "Leave most of the machine's memory to the OS, and size disk for the lagging case." },
    { mistake: "Planning storage without the replication factor", why: "Retention is per partition and per replica. A topic with 1 TB of retention and RF 3 occupies 3 TB across the cluster.", instead: "Multiply by RF, then add headroom for a broker being down." },
  ],

  "kafka-config-diff": [
    { mistake: "Diffing a config file against a running broker", why: "Command line overrides and dynamic config beat the file, so a file diff can show a difference that does not exist and miss one that does.", instead: "Compare against kafka-configs --describe output for the truth." },
    { mistake: "Treating an added default as a change", why: "A key absent from one side is not necessarily different: it may be at the same value by default. A textual diff cannot tell.", instead: "Compare resolved values, which is what this page does." },
    { mistake: "Applying a diff without checking which settings need a restart", why: "Some settings are dynamic and some are not. Applying them all with kafka-configs silently skips the static ones.", instead: "Split the change into dynamic and restart-required." },
  ],

  "kafka-config-explorer": [
    { mistake: "Reading a default from the current documentation for an older cluster", why: "Defaults change between releases, sometimes significantly. message.format.version, the compression default and several timeouts have all moved.", instead: "Select the version you actually run. That is the whole point of the version selector." },
    { mistake: "Assuming a setting exists in every version", why: "Settings are added and removed. Anything ZooKeeper-related is simply gone in 4.0, which is KRaft only.", instead: "Check the since and removed information rather than assuming." },
    { mistake: "Confusing a broker setting with a topic override", why: "Many settings exist at both levels with different names, such as log.retention.ms and retention.ms. The topic value wins and the broker value looks ignored.", instead: "Check which level you are setting, and note that a topic override survives a broker change." },
  ],

  "kafka-config-upgrade-checker": [
    { mistake: "Upgrading brokers and clients at the same time", why: "The documented order is brokers first, then inter.broker.protocol.version, then clients. Doing it together turns one rollback into two.", instead: "Follow the documented sequence and pause between steps." },
    { mistake: "Leaving inter.broker.protocol.version pinned after the upgrade", why: "The cluster runs on the old protocol indefinitely and none of the new features work, which then looks like the upgrade failed.", instead: "Raise it as a separate deliberate step once every broker is on the new version." },
    { mistake: "Assuming a removed setting fails loudly", why: "Some removed settings are ignored rather than rejected, so the broker starts and behaves differently from the config you wrote.", instead: "Check for removals against the target version before the upgrade." },
  ],

  "kafka-connect-sink-generator": [
    { mistake: "Enabling a dead letter queue without the context headers", why: "errors.deadletterqueue.context.headers.enable defaults to false, so failed records arrive with no indication of what failed or why. The queue becomes a pile of records nobody can act on.", instead: "Turn the context headers on. They carry the topic, partition, offset and the exception." },
    { mistake: "Setting errors.tolerance to all with no dead letter queue", why: "Bad records are dropped silently. This is data loss configured on purpose and usually by accident.", instead: "Pair tolerance with a dead letter queue, always." },
    { mistake: "Setting tasks.max above the topic's partition count", why: "A sink cannot use more tasks than there are partitions, so the extra tasks idle and the number misleads whoever reads it.", instead: "Match tasks.max to partitions." },
  ],

  "kafka-connect-smt-builder": [
    { mistake: "Assuming transforms apply in the order written in the file", why: "They apply in the order named in the transforms list. The property order in the file is irrelevant.", instead: "Read the list, not the file layout." },
    { mistake: "Chaining a transform that changes the record shape", why: "A later transform sees the record as the earlier one left it, so a field reference valid at the start can be missing by the time it runs.", instead: "Test the whole chain against a real record rather than each transform alone." },
    { mistake: "Using a predicate expecting it to filter", why: "A predicate decides whether the TRANSFORM applies. Records that do not match pass through unchanged rather than being dropped.", instead: "Use the Filter transform with a predicate to actually drop records." },
  ],

  "kafka-connect-source-generator": [
    { mistake: "Reading tasks.max as the number of tasks", why: "It is a ceiling. A JDBC source with one table produces one task regardless, so the extra capacity is imaginary.", instead: "Match it to the real parallelism: tables, partitions or whatever the connector can split." },
    { mistake: "Omitting a converter for the key", why: "Key and value converters are separate settings. Leaving the key at the worker default while setting the value produces records with a mismatched key format.", instead: "Set both explicitly on the connector." },
    { mistake: "Assuming a source connector resumes exactly where it stopped", why: "Offsets are committed periodically, so a crash re-reads from the last commit. Sources are at-least-once unless the sink de-duplicates.", instead: "Make the downstream idempotent." },
  ],

  "kafka-connect-worker-generator": [
    { mistake: "Configuring security once", why: "A worker needs it three times: for the worker's own client, with a producer. prefix for sink tasks, and with a consumer. prefix for source tasks. Missing any one leaves those tasks failing to connect.", instead: "Set all three prefixes." },
    { mistake: "Running distributed mode with a unique group.id per worker", why: "Workers with different group ids form separate one-node clusters that silently do not share connectors.", instead: "The group.id must be identical across the workers in a cluster, and distinct from any consumer group." },
    { mistake: "Using a replication factor of 1 for the internal topics", why: "config.storage, offset.storage and status.storage hold the cluster's entire state. Losing them loses every connector configuration.", instead: "Set them to at least 3 in production, and remember config.storage must have exactly one partition." },
  ],

  "kafka-consumer-config-generator": [
    { mistake: "Leaving enable.auto.commit at its default", why: "It commits on a timer, so offsets advance for records still being processed. A crash then skips them silently.", instead: "Commit after processing, or accept at-most-once and write it down." },
    { mistake: "Setting auto.offset.reset without deciding what it means", why: "It fires only when there is no committed offset, so it lands on a new group or after retention removed the position. latest skips a backlog; earliest reprocesses everything.", instead: "Choose deliberately and alert when it triggers, because something else has already gone wrong." },
    { mistake: "Raising max.poll.records without max.poll.interval.ms", why: "More records per poll means longer between polls. Exceeding the interval makes the broker declare the consumer dead, mid-batch, repeatedly.", instead: "Size them together against worst-case per-record time." },
  ],

  "kafka-consumer-lag-calculator": [
    { mistake: "Reading lag as a duration", why: "Lag is a count of records. Whether it is a second or an hour depends on the consume rate, which the number does not carry.", instead: "Divide by the consumption rate. That gives time to drain, which is the useful figure." },
    { mistake: "Alerting on a lag threshold", why: "A constant lag of 10,000 on a fast topic is healthy. A lag of 100 that never clears is not. The absolute number says little.", instead: "Alert on the trend and on time-to-drain, not the raw count." },
    { mistake: "Ignoring whether the lag ever clears", why: "Lag that grows during peak and drains overnight is capacity working as designed. Lag that never returns to zero means the consumer is permanently slower than the producer.", instead: "Check the shape over a full cycle before adding consumers." },
  ],


  "kafka-cost-estimator": [
    { mistake: "Estimating from produce volume alone", why: "Replication multiplies stored bytes by the replication factor and consumer fan-out multiplies egress. Both dwarf the raw produce figure.", instead: "Include RF for storage and the consumer group count for network." },
    { mistake: "Forgetting cross-AZ traffic", why: "On most clouds replication and consumption across availability zones is billed per gigabyte, and for a busy cluster it can exceed the instance cost.", instead: "Model it explicitly, and consider rack awareness with follower fetching." },
    { mistake: "Using a bundled price table", why: "Rates differ by region, commitment and negotiated discount, and any table shipped in a tool is stale within months.", instead: "Enter your own rates. That is why this page asks for them." },
  ],

  "kafka-default-config-reference": [
    { mistake: "Reading a default without checking the version", why: "Defaults move between releases, and a setting you never edited can change behaviour on upgrade. That is the most common source of surprise after an upgrade.", instead: "Select your version. The whole dataset is versioned for this reason." },
    { mistake: "Assuming an unset config equals the documented default", why: "A broker command line argument or a dynamic config can override it while the file says nothing.", instead: "Check kafka-configs --describe for what is actually in effect." },
    { mistake: "Copying a default into your config file to be explicit", why: "It pins the value across future upgrades, so an improved default never reaches you and the pin is invisible in review.", instead: "Leave defaults unset unless you are deliberately overriding them." },
  ],

  "kafka-delivery-semantics": [
    { mistake: "Enabling idempotence and calling it exactly-once", why: "Idempotence deduplicates producer retries within a session. Exactly-once across a read-process-write cycle needs transactions AND a consumer with isolation.level=read_committed.", instead: "Configure both halves, or say at-least-once." },
    { mistake: "Leaving isolation.level at read_uncommitted", why: "The consumer then reads aborted transactional records as though they were committed, which defeats the producer-side work entirely.", instead: "Set read_committed on every consumer of a transactional topic." },
    { mistake: "Assuming exactly-once extends past Kafka", why: "The guarantee covers Kafka to Kafka. A sink writing to a database is at-least-once unless that write is idempotent too.", instead: "Make the external write idempotent, usually with a natural key." },
  ],

  "kafka-docker-compose-generator": [
    { mistake: "Advertising a single listener", why: "A broker reachable from inside the compose network is not reachable from the host, because the advertised host differs. Clients connect, get the advertised address and fail on the second call.", instead: "Define two listeners with different advertised addresses, one internal and one for the host." },
    { mistake: "Leaving internal topic replication at the default", why: "__consumer_offsets defaults to a replication factor of three and cannot be created on a one-broker cluster.", instead: "Set the offsets and transaction log replication factors to 1." },
    { mistake: "Using the container name as the advertised host for external clients", why: "It resolves inside the compose network and nowhere else, so anything on the host fails with an unresolvable address.", instead: "Advertise localhost with the mapped port for the external listener." },
  ],


  "kafka-exactly-once-config-generator": [
    { mistake: "Configuring only the producer half", why: "Transactions without read_committed consumers means aborted records are still read. Half of exactly-once is worse than none, because it costs the throughput and delivers nothing.", instead: "Configure both sides, or do not claim the guarantee." },
    { mistake: "Sharing one transactional.id across instances", why: "It fences the previous holder, so two instances with the same id continuously fence each other and neither makes progress.", instead: "One stable transactional.id per instance, stable across restarts." },
    { mistake: "Setting transaction.timeout.ms above the broker's maximum", why: "transaction.max.timeout.ms on the broker caps it, and a producer asking for more is rejected at initialisation.", instead: "Keep the producer value at or below the broker maximum." },
  ],



  "kafka-mtls-config-generator": [
    { mistake: "Assuming mTLS gives authorisation", why: "The certificate establishes an identity. What that identity may do is ACLs, evaluated separately, and by default an authenticated principal can do nothing.", instead: "Grant ACLs to the principal derived from the certificate." },
    { mistake: "Ignoring ssl.principal.mapping.rules", why: "Without mapping, the principal is the entire distinguished name including OU and O, so an ACL written for CN=app does not match.", instead: "Set the mapping rules, and check the resulting principal in the broker log." },
    { mistake: "Forgetting the certificates expire", why: "Client and broker certificates expire on a date nobody diaried, and the failure is a cluster-wide authentication outage.", instead: "Track expiry and automate renewal before it becomes an incident." },
  ],

  "kafka-partition-calculator": [
    { mistake: "Choosing a partition count you can grow into later", why: "Partitions can be added and never removed, and adding them breaks per-key ordering for existing keys permanently.", instead: "Size for expected growth up front. Over-provisioning slightly is far cheaper than resharding." },
    { mistake: "Adding partitions to fix consumer lag", why: "It only helps if the consumers are already at the partition count and the lag is even. If lag is concentrated on a few keys, more partitions changes nothing.", instead: "Check per-partition lag first." },
    { mistake: "Ignoring the per-broker partition ceiling", why: "Each partition costs file handles, memory and controller work. Tens of thousands per broker degrades recovery time badly.", instead: "Keep the total in mind, not only the per-topic number." },
  ],

  "kafka-producer-config-generator": [
    { mistake: "Putting the password in the generated file", why: "This generator deliberately has no password field, because a credential in a config file leaks into version control, process listings and logs.", instead: "Reference a config provider, or supply the credential at runtime." },
    { mistake: "Using acks=1 for anything that matters", why: "The leader acknowledges before replicating, so a leader failure right after the ack loses the write with no error.", instead: "acks=all with min.insync.replicas=2 on RF 3." },
    { mistake: "Setting retries high with in-flight requests unbounded", why: "A retried batch can land after a later one, silently reordering records within a partition.", instead: "Enable idempotence, which handles it, or set max.in.flight.requests.per.connection=1." },
  ],

  "kafka-quota-generator": [
    { mistake: "Reading a byte-rate quota as a cluster limit", why: "Quotas are per broker. A producer_byte_rate of 10 MB/s across six brokers permits 60 MB/s from that client.", instead: "Divide the cluster budget by the broker count." },
    { mistake: "Applying a quota to the wrong entity", why: "Quotas resolve by a precedence over user, client-id and the defaults, and the most specific match wins. A user-level quota is silently overridden by a more specific user plus client-id one.", instead: "Check which level you are setting and what else exists at a more specific level." },
    { mistake: "Setting request_percentage without understanding the unit", why: "It is a percentage of one thread's time multiplied by the thread count, so the ceiling is well above 100.", instead: "Read it against the number of network and IO threads." },
  ],

  "kafka-reassignment-json-generator": [
    { mistake: "Running a reassignment without a throttle", why: "Replication of the moving partitions saturates the network and starves normal traffic, which turns a maintenance task into an outage.", instead: "Set a throttle, and remove it afterwards. A forgotten throttle silently slows all replication." },
    { mistake: "Reassigning too many partitions at once", why: "The plan runs them concurrently, so a large batch moves an enormous amount of data simultaneously.", instead: "Split into waves and verify between them." },
    { mistake: "Forgetting to verify", why: "The command returns as soon as the plan is submitted, not when it completes. Assuming completion leaves partially moved partitions.", instead: "Run with --verify until it reports complete, then remove the throttle." },
  ],

  "kafka-rebalance-time-calculator": [
    { mistake: "Restarting brokers faster than the cluster recovers", why: "Each restart leaves partitions under-replicated until the replica catches up. Restarting the next broker before then can drop below min.insync.replicas and stop writes.", instead: "Wait for UnderReplicatedPartitions to return to zero between brokers." },
    { mistake: "Ignoring controlled shutdown", why: "Without it, leadership fails over reactively and clients see errors. With it, leadership moves before the broker stops.", instead: "Leave controlled.shutdown.enable on and allow time for it." },
    { mistake: "Estimating from broker count alone", why: "The cost is dominated by the data each broker must re-replicate, which depends on partition count and retention, not on how many brokers there are.", instead: "Estimate from bytes to move and the replication throughput available." },
  ],


  "kafka-sasl-jaas-generator": [
    { mistake: "Mixing the four syntaxes", why: "The same login module is written differently in a JAAS file, in sasl.jaas.config, in a Java system property and in Kubernetes. Copying between them without translating produces a parse error at best.", instead: "Generate for the target, and note that sasl.jaas.config must end with a semicolon inside its quoted value." },
    { mistake: "Using PLAIN over a plaintext listener", why: "The password crosses the network essentially in the clear.", instead: "SASL_SSL, or SCRAM which never transmits the password." },
    { mistake: "Putting the JAAS file path in a shared image", why: "Anyone with the image has the credential, and it survives every redeploy.", instead: "Mount it at runtime from a secret." },
  ],

  "kafka-segment-size-calculator": [
    { mistake: "Expecting retention.ms to delete on time", why: "Retention applies to CLOSED segments. An open segment is never deleted, so data older than the retention stays until the segment rolls, which segment.bytes and segment.ms control.", instead: "Set segment.ms if timely deletion matters. retention.ms alone is a lower bound." },
    { mistake: "Using very small segments to delete sooner", why: "Each segment costs file handles and index memory, and a topic with thousands of tiny segments slows broker startup and recovery noticeably.", instead: "Balance the two. Segments in the hundreds of megabytes are typical." },
    { mistake: "Forgetting compacted topics keep the active segment forever", why: "Compaction never touches the active segment, so the latest value per key can sit uncompacted indefinitely on a low-traffic topic.", instead: "Set segment.ms on compacted topics too." },
  ],

  "kafka-storage-calculator": [
    { mistake: "Reading retention.bytes as a topic limit", why: "It is per partition. A topic with 12 partitions and retention.bytes of 1 GB holds up to 12 GB per replica.", instead: "Multiply by partitions, then by the replication factor." },
    { mistake: "Sizing disks to the retention figure", why: "Compaction, segment rolling and a broker being down all need headroom, and a full disk takes the broker offline hard.", instead: "Leave substantial free space. Kafka does not degrade gracefully on a full disk." },
    { mistake: "Ignoring compression when estimating", why: "Retention limits apply to the stored, compressed bytes, so the number of records held depends on how well the data compresses.", instead: "Measure the ratio on real data rather than assuming." },
  ],

  "kafka-streams-config-generator": [
    { mistake: "Treating application.id as a name", why: "It is the consumer group id, the internal topic prefix, the state directory name and the transactional id prefix. Changing it orphans every internal topic and rebuilds all state.", instead: "Choose it once and treat it as permanent." },
    { mistake: "Running with the default state directory in a container", why: "It defaults to a temporary path, so every restart rebuilds state from the changelog, which on a large store is slow and hammers the cluster.", instead: "Mount a persistent volume and point state.dir at it." },
    { mistake: "Setting num.standby.replicas to zero and expecting fast failover", why: "With no standby, a failed instance's state is rebuilt from the changelog before processing resumes.", instead: "Set at least one standby where recovery time matters." },
  ],

  "kafka-topic-config-generator": [
    { mistake: "Setting replication factor without min.insync.replicas", why: "RF alone decides how many copies exist, not how many must acknowledge. With min.isr at 1 an acks=all write can be acknowledged by the leader alone.", instead: "min.insync.replicas is the setting that provides the durability." },
    { mistake: "Setting min.insync.replicas equal to the replication factor", why: "One broker down then stops all writes to that topic.", instead: "min.isr = RF - 1." },
    { mistake: "Choosing cleanup.policy=compact for an event stream", why: "Compaction keeps the latest value per key and discards the history, which for an event log is silent data loss.", instead: "compact for state, delete for events, and compact,delete only when you mean both." },
  ],


  "kcat-command-builder": [
    { mistake: "Expecting Java client property names to work", why: "kcat is built on librdkafka, which has its own names. max.poll.records and several others simply do not exist.", instead: "Use the librdkafka names. The overlap is partial and the differences are silent." },
    { mistake: "Omitting -e when consuming a finite set", why: "Without it kcat waits for more messages forever, which in a script hangs the pipeline.", instead: "Add -e to exit at the end of the partition." },
    { mistake: "Using -X for a property that needs a prefix", why: "Consumer and producer specific properties need the right prefix in some contexts, and a wrong one is accepted and ignored.", instead: "Check with -X list, which prints what librdkafka actually recognises." },
  ],

  "mirrormaker2-config-generator": [
    { mistake: "Not expecting topics to be renamed", why: "The default replication policy prefixes every topic with the source cluster alias, so orders becomes primary.orders on the target. Consumers pointed at the old name find nothing.", instead: "Either expect the prefix or set a custom replication policy, knowing that an identity policy makes loops possible." },
    { mistake: "Enabling bidirectional replication with the identity policy", why: "Without the prefix there is nothing to stop a record replicating back and forth indefinitely.", instead: "Keep the default policy for active-active, or implement loop prevention deliberately." },
    { mistake: "Assuming offsets translate automatically", why: "Offset translation needs the checkpoint connector enabled and the consumer to use the translation, otherwise a failover starts from the wrong position.", instead: "Enable checkpoints and use RemoteClusterUtils, or accept reprocessing." },
  ],

  "schema-compatibility-checker": [
    { mistake: "Checking compatibility in the wrong direction", why: "BACKWARD means a new schema can read old data, FORWARD means old readers can read new data. Which you need depends on whether producers or consumers upgrade first.", instead: "Decide the deployment order, then set the compatibility mode to match." },
    { mistake: "Assuming the default mode is what you want", why: "Confluent Schema Registry defaults to BACKWARD, which permits deleting a field and blocks adding a required one. That is right for consumer-first upgrades and wrong for producer-first.", instead: "Set it explicitly per subject." },
    { mistake: "Testing only the latest version", why: "BACKWARD checks against the immediately previous schema. BACKWARD_TRANSITIVE checks against all of them, and only the transitive mode protects a consumer reading old data.", instead: "Use the transitive mode where old data is still readable in the topic." },
  ],

  "schema-registry-config-generator": [
    { mistake: "Setting compatibility globally and forgetting subject overrides", why: "A subject-level setting silently overrides the global one, so a change rejected in one subject and accepted in another looks inconsistent.", instead: "Check the subject level before debugging the global." },
    { mistake: "Using the default subject naming strategy for multi-type topics", why: "TopicNameStrategy allows one schema per topic. A topic carrying several event types needs RecordNameStrategy or TopicRecordNameStrategy.", instead: "Choose the strategy up front. Changing it later strands the existing subjects." },
    { mistake: "Leaving the registry unauthenticated", why: "It holds the schemas for every topic and, with write access, an attacker can register an incompatible schema and break every producer.", instead: "Secure it like any other production service." },
  ],

  "strimzi-resource-generator": [
    { mistake: "Omitting the cluster label on a KafkaTopic or KafkaUser", why: "Without strimzi.io/cluster the operator does not associate the resource with a cluster and simply ignores it. Nothing happens and nothing is logged as an error.", instead: "Set the label on every KafkaTopic and KafkaUser." },
    { mistake: "Setting broker config the operator manages", why: "Listeners, storage, rack and several others are owned by the operator. Values set in config are rejected or overwritten.", instead: "Use the CR's own sections for those." },
    { mistake: "Editing topics with kafka-topics instead of the CR", why: "The topic operator reconciles from the KafkaTopic resource, so a manual change is reverted on the next reconcile.", instead: "Change the CR. It is the source of truth once the operator is running." },
  ],

  "argocd-application-generator": [
    { mistake: "Expecting sync to prune removed resources", why: "Prune is off by default, so a resource deleted from Git stays in the cluster indefinitely and drifts silently.", instead: "Set syncPolicy.automated.prune: true once you trust the repository." },
    { mistake: "Leaving selfHeal off and wondering why drift persists", why: "Without it, a manual kubectl edit stays applied and Argo reports OutOfSync forever without correcting it.", instead: "Enable selfHeal, and accept that manual edits will be reverted." },
    { mistake: "Pointing targetRevision at HEAD", why: "Every commit to the branch deploys immediately, including ones that were not meant for this environment.", instead: "Pin a tag or a specific revision for production." },
  ],

  "cert-manager-certificate-generator": [
    { mistake: "Using an Issuer where a ClusterIssuer was meant", why: "An Issuer is namespaced and only serves Certificates in its own namespace. A Certificate referencing one from another namespace stays pending with no obvious error.", instead: "ClusterIssuer for anything shared, and check the kind in issuerRef." },
    { mistake: "Testing against the Let's Encrypt production endpoint", why: "The rate limit is fifty certificates per registered domain per week, and hitting it locks you out for a week with no appeal.", instead: "Use the staging endpoint until the flow works end to end." },
    { mistake: "Forgetting the secret is created, not read", why: "spec.secretName names a secret cert-manager will CREATE. Pointing it at an existing secret gets it overwritten.", instead: "Use a fresh name, and let cert-manager own it." },
  ],

  "crashloopbackoff-guide": [
    { mistake: "Treating CrashLoopBackOff as a cause", why: "It is a back-off timer stating that the container keeps exiting. It says nothing about why, and the exit code and previous logs do.", instead: "kubectl logs --previous, then the exit code. The status itself carries no diagnostic information." },
    { mistake: "Reading only the current logs", why: "The current container has just started and has not failed yet. The useful output is from the instance that died.", instead: "Always use --previous for a crash looping pod." },
    { mistake: "Increasing the restart budget to make it stop", why: "There is no such setting for a Deployment, and the back-off exists to stop a broken pod consuming the node. Making restarts faster makes the node worse.", instead: "Fix the exit. The back-off is a symptom of that, not a policy problem." },
  ],

  "flux-helmrelease-generator": [
    { mistake: "Creating a HelmRelease with no HelmRepository", why: "The release references a source that must exist as its own resource. Without it the HelmRelease sits not-ready with a message about the chart source.", instead: "Create the HelmRepository or GitRepository first, in the namespace the release expects." },
    { mistake: "Leaving the interval very short", why: "Every interval polls the source, and on a busy cluster with many releases that is real load and real rate-limit pressure on the upstream repository.", instead: "Minutes, not seconds, unless something genuinely needs it." },
    { mistake: "Assuming a values change triggers a release", why: "Flux reconciles on the interval or on a source change. A ConfigMap referenced through valuesFrom changing does not necessarily trigger one immediately.", instead: "Annotate for reconciliation, or accept the interval." },
  ],

  "helm-chart-generator": [
    { mistake: "Putting environment values in values.yaml", why: "That file is the chart's defaults and ships with it. Environment specifics belong in a separate file passed with -f.", instead: "Keep values.yaml generic and override per environment." },
    { mistake: "Templating without quoting values", why: "A version like 1.10 renders as 1.1 and a string of digits becomes a number, which then fails validation in the manifest.", instead: "Use the quote function on anything that must stay a string." },
    { mistake: "Forgetting the chart version is separate from appVersion", why: "Helm tracks changes by chart version. Bumping only appVersion means helm upgrade sees no change to the chart.", instead: "Bump version on every chart change." },
  ],



  "kubernetes-cluster-cost-estimator": [
    { mistake: "Costing nodes and stopping there", why: "Load balancers, persistent volumes, snapshots, egress and the control plane are frequently a larger share than compute, and none appears on the node bill.", instead: "Include all of them. Egress in particular surprises people." },
    { mistake: "Sizing from requests rather than usage", why: "Requests are what the scheduler reserves, and over-set requests mean paying for nodes that run nothing. Usage is what the workload needs.", instead: "Compare the two. The gap is the waste." },
    { mistake: "Using a bundled price table", why: "Rates vary by region, commitment and discount and go stale quickly.", instead: "Enter your own rates, which is why this page asks for them." },
  ],

  "kubernetes-cronjob-generator": [
    { mistake: "Leaving concurrencyPolicy at Allow", why: "Runs overlap when one takes longer than the interval, and they accumulate until the node runs out.", instead: "Forbid for anything not safe to run twice, Replace where the newest run supersedes." },
    { mistake: "Not setting the history limits", why: "Completed Jobs and their pods accumulate indefinitely, which clutters the namespace and eventually pressures etcd.", instead: "Set successfulJobsHistoryLimit and failedJobsHistoryLimit deliberately." },
    { mistake: "Assuming a missed schedule is caught up", why: "If the controller is down past startingDeadlineSeconds, the run is skipped entirely and only an event records it.", instead: "Set startingDeadlineSeconds knowingly, and alert on missed schedules." },
  ],

  "kubernetes-deployment-generator": [
    { mistake: "Leaving the default rolling update strategy on a small deployment", why: "25% of 2 replicas rounds to 1, so half the capacity can be gone during a rollout.", instead: "Set maxUnavailable to 0 with maxSurge 1 where capacity matters." },
    { mistake: "Omitting resource requests", why: "The pod becomes BestEffort, first to be evicted and last for CPU under contention.", instead: "Set requests at minimum. That alone moves it to Burstable." },
    { mistake: "Setting replicas in the manifest while an HPA manages it", why: "They fight: the HPA scales up and the next apply scales back down.", instead: "Remove replicas from the manifest once an HPA owns it." },
  ],


  "kubernetes-hpa-generator": [
    { mistake: "Not setting resource requests", why: "The HPA computes utilisation as a percentage of the request. With no request there is no denominator, so it reports unknown and never scales.", instead: "Set CPU and memory requests on every container the HPA targets." },
    { mistake: "Expecting the HPA to scale on memory usefully", why: "Most applications do not release memory back, so memory utilisation ratchets up and never comes down, which scales up and never down.", instead: "Scale on CPU or a custom metric. Memory is rarely a good signal." },
    { mistake: "Leaving the default stabilisation window", why: "Scale-down waits five minutes by default, which reads as the HPA being broken when traffic drops.", instead: "Tune behavior.scaleDown if faster is genuinely wanted, knowing it risks flapping." },
  ],

  "kubernetes-image-pull-secret-generator": [
    { mistake: "Writing the Docker Hub registry URL by hand", why: "It must be https://index.docker.io/v1/ exactly. Anything else, including docker.io, produces a secret that authenticates nothing and the pull silently falls back to anonymous.", instead: "Use the exact URL. This is the single most common failure with pull secrets." },
    { mistake: "Using an Opaque secret", why: "The type must be kubernetes.io/dockerconfigjson and the key must be .dockerconfigjson with the leading dot. An Opaque secret with the same content is ignored with no error.", instead: "Set both the type and the key exactly." },
    { mistake: "Creating the secret in the wrong namespace", why: "Pull secrets are namespaced and not shared. A secret in default does nothing for a pod in production.", instead: "Create it in every namespace that pulls, or attach it to the service account." },
  ],

  "kubernetes-ingress-generator": [
    { mistake: "Omitting pathType", why: "It is required since networking.k8s.io/v1. Prefix and Exact behave differently, and ImplementationSpecific hands the decision to the controller.", instead: "Set it explicitly. Prefix is usually what people mean." },
    { mistake: "Referencing a TLS secret that does not exist yet", why: "The Ingress is accepted and serves the controller's default certificate, so the failure is a certificate warning rather than an error.", instead: "Create the secret first, or watch for the controller event." },
    { mistake: "Assuming annotations are portable", why: "nginx, traefik and cloud controllers each have their own annotation namespaces, and one controller ignores another's entirely.", instead: "Match the annotations to the controller actually installed." },
  ],

  "kubernetes-manifest-diff": [
    { mistake: "Diffing files rather than applied state", why: "A file diff misses defaulted fields, mutating admission changes and anything a controller added. The cluster's copy differs from what you wrote.", instead: "kubectl diff compares against the live object, which is the comparison that matters." },
    { mistake: "Treating a field the server added as a change", why: "creationTimestamp, resourceVersion and status appear on the live object and never in your file.", instead: "Ignore the server-managed fields, which is what this page does." },
    { mistake: "Assuming an empty diff means no effect", why: "Applying can still trigger a rollout if a template annotation changed, and can fail on an immutable field even when the diff looks small.", instead: "Check what is immutable before applying." },
  ],

  "kubernetes-max-pods-calculator": [
    { mistake: "Using the 110 default as the real limit", why: "On EKS the ENI-based limit is usually far lower, and on other platforms the CNI decides. 110 is a kubelet default, not a capability.", instead: "Compute from the instance type and CNI, which is what this page does." },
    { mistake: "Forgetting the daemonsets", why: "Every node runs the CNI, kube-proxy, logging and monitoring pods, and they come off the same budget.", instead: "Subtract them before dividing by pods per workload." },
    { mistake: "Sizing subnets after choosing the node type", why: "On a CNI that gives every pod a VPC address, the subnet is the real ceiling and it cannot be resized.", instead: "Plan the subnet and the pod density together." },
  ],

  "kubernetes-network-policy-generator": [
    { mistake: "Applying a default deny with no DNS rule", why: "Egress to kube-dns is blocked, so every name resolution fails and the symptom looks like a network fault rather than a policy.", instead: "Always include the DNS egress rule. This generator puts it in for that reason." },
    { mistake: "Expecting the policy to work on any CNI", why: "The API server accepts NetworkPolicy objects whether or not the CNI implements them. On one that does not, they are stored and ignored.", instead: "Confirm the CNI enforces them before relying on any of it." },
    { mistake: "Adding an allow policy to carve an exception out of a deny", why: "Policies are additive with no precedence and no deny rule. Traffic is allowed if any policy allows it.", instead: "Narrow the deny instead, or select a different set of pods." },
  ],

  "kubernetes-node-capacity-calculator": [
    { mistake: "Planning against capacity rather than allocatable", why: "The kubelet reserves memory and CPU for the system and for itself, plus an eviction threshold. Allocatable is meaningfully smaller and is what the scheduler uses.", instead: "Plan against allocatable." },
    { mistake: "Forgetting the eviction threshold", why: "The node begins evicting before memory is exhausted, so usable memory is lower again than allocatable suggests.", instead: "Leave headroom above the threshold." },
    { mistake: "Assuming reservations scale with instance size", why: "They are configured, not derived, and a large node with default reservations wastes proportionally less but still wastes.", instead: "Check the actual kube-reserved and system-reserved values on your nodes." },
  ],

  "kubernetes-patch-tester": [
    { mistake: "Using a strategic merge patch on a custom resource", why: "Strategic merge relies on Go struct tags that only exist for built-in types. On a CRD it silently falls back to a JSON merge patch, which replaces lists instead of merging them.", instead: "Use a JSON patch on custom resources, where the semantics are explicit." },
    { mistake: "Expecting a merge patch to add to a list", why: "A JSON merge patch REPLACES an array wholesale. Patching one container in a list of three deletes the other two.", instead: "Use a strategic merge patch with the right merge key, or a JSON patch with an index." },
    { mistake: "Setting a field to null to leave it alone", why: "In a merge patch, null means delete the key.", instead: "Omit the field to leave it unchanged." },
  ],

  "kubernetes-pdb-generator": [
    { mistake: "Setting minAvailable equal to the replica count", why: "No pod can ever be evicted, so a node drain hangs indefinitely and the cluster cannot be upgraded.", instead: "Leave at least one pod of headroom, or use maxUnavailable: 1." },
    { mistake: "Creating a PDB for a single-replica deployment", why: "minAvailable: 1 on one replica blocks every voluntary eviction permanently.", instead: "Scale to two, or accept the disruption and skip the PDB." },
    { mistake: "Expecting a PDB to prevent all disruption", why: "It only covers voluntary evictions. A node failure, an OOM kill or a delete ignores it entirely.", instead: "It is a drain guard, not an availability guarantee." },
  ],


  "kubernetes-probe-generator": [
    { mistake: "Using a liveness probe with a short initial delay", why: "The container is killed before it finishes starting, which produces a restart loop that looks like a crash.", instead: "Use a startup probe for slow starters, and let liveness begin after it passes." },
    { mistake: "Pointing liveness at a dependency", why: "A liveness probe that checks the database restarts the application when the database is slow, which adds load and helps nothing.", instead: "Liveness checks whether THIS process is wedged. Dependencies belong in readiness." },
    { mistake: "Setting the same endpoint for readiness and liveness", why: "They answer different questions, and a shared endpoint means a temporary dependency failure kills the container instead of removing it from the load balancer.", instead: "Separate them." },
  ],

  "kubernetes-pvc-generator": [
    { mistake: "Requesting ReadWriteMany on block storage", why: "EBS, GCE PD and Azure Disk are ReadWriteOnce. The claim stays Pending with an event most people do not look at.", instead: "Check what the storage class supports. ReadWriteMany needs a file protocol such as EFS or NFS." },
    { mistake: "Assuming a PVC can be shrunk", why: "Expansion is supported where the storage class allows it. Shrinking is not supported at all.", instead: "Size with room, or migrate to a new claim." },
    { mistake: "Leaving the default reclaim policy on production data", why: "Many dynamic provisioners default to Delete, so removing the PVC destroys the volume and its data.", instead: "Set Retain for anything that matters." },
  ],

  "kubernetes-rbac-generator": [
    { mistake: "Using a ClusterRoleBinding where a RoleBinding was meant", why: "A ClusterRoleBinding grants the role in every namespace. The difference is one word and the blast radius is the whole cluster.", instead: "RoleBinding for namespace scope." },
    { mistake: "Granting list on secrets", why: "get on a named secret is narrow. list returns the contents of every secret in the response, which is a very different grant.", instead: "Avoid list on secrets. Use get with resourceNames." },
    { mistake: "Including a wildcard verb", why: "It covers delete, deletecollection, escalate, bind and impersonate. Impersonate in particular is privilege escalation.", instead: "List the verbs you need." },
  ],

  "kubernetes-resource-quota-generator": [
    { mistake: "Adding a quota with no LimitRange", why: "Once a quota on requests or limits exists, every pod in the namespace MUST specify them. Existing deployments without them stop scheduling immediately.", instead: "Add a LimitRange with defaults at the same time. This is the change that breaks deploys." },
    { mistake: "Setting a quota on pods without one on resources", why: "Pod count says nothing about consumption, so one namespace can still exhaust the cluster with a handful of huge pods.", instead: "Quota the resources, not the object count." },
    { mistake: "Forgetting the quota counts terminating pods", why: "Pods still terminating hold their quota, so a rollout can fail on quota that appears to have room.", instead: "Leave headroom for the rollout's surge." },
  ],

  "kubernetes-security-context-generator": [
    { mistake: "Setting runAsNonRoot at the pod level and a root user at the container level", why: "The container-level securityContext wins for fields both define, so the container setting silently overrides the pod's intent.", instead: "Know which fields exist at each level and that the container level takes precedence." },
    { mistake: "Setting runAsNonRoot without runAsUser", why: "The kubelet then refuses to start any image whose USER is numeric-unknown, because it cannot verify the id is non-zero.", instead: "Set runAsUser explicitly alongside it." },
    { mistake: "Dropping all capabilities on a container that binds a low port", why: "Binding below 1024 needs NET_BIND_SERVICE, and dropping ALL removes it.", instead: "Drop ALL then add back only what is needed, or bind a high port and map it in the Service." },
  ],

  "kubernetes-service-generator": [
    { mistake: "Confusing port and targetPort", why: "port is what clients connect to on the Service, targetPort is the container's port. Swapping them gives a Service that accepts connections and forwards nowhere.", instead: "targetPort must match containerPort, or a named port." },
    { mistake: "Using a hostPort or NodePort where a Service was enough", why: "hostPort binds the node's port and limits the pod to one replica per node. NodePort exposes it on every node.", instead: "ClusterIP for internal traffic, and an Ingress or LoadBalancer for external." },
    { mistake: "Setting clusterIP: None without meaning to", why: "That makes it headless: DNS returns pod addresses and there is no load balancing or virtual IP.", instead: "Leave clusterIP unset unless you specifically want per-pod DNS." },
  ],

  "kubernetes-statefulset-generator": [
    { mistake: "Expecting volumeClaimTemplates to be cleaned up", why: "PVCs created by a StatefulSet survive scaling down and deleting the StatefulSet itself. They persist deliberately, and they keep costing.", instead: "Delete them explicitly when you mean to, and know the retention policy fields in newer versions." },
    { mistake: "Omitting the headless Service", why: "serviceName must name a headless Service, and without it the stable per-pod DNS names do not exist.", instead: "Create the headless Service first and reference it." },
    { mistake: "Assuming ordered startup means ordered readiness downstream", why: "Pods start in order and each waits for the previous to be Ready, which makes rollouts slow and a stuck pod block everything behind it.", instead: "Use Parallel pod management where ordering is not actually required." },
  ],

  "kubernetes-tls-certificate-decoder": [
    { mistake: "Checking the expiry and not the chain", why: "A certificate valid on its own still fails if an intermediate is missing from the bundle, and browsers differ on whether they fetch it.", instead: "Serve the full chain, leaf first, without the root." },
    { mistake: "Reading the Common Name for the hostname", why: "CN has been ignored by browsers for years. The Subject Alternative Name is what is matched.", instead: "Check the SAN list. A certificate with only a CN fails everywhere modern." },
    { mistake: "Assuming the whole chain expires together", why: "The leaf, the intermediates and the root have separate dates, and an intermediate expiring breaks everything under it.", instead: "Track all of them, not just the leaf." },
  ],


  "kubernetes-yaml-generator": [
    { mistake: "Generating a manifest and applying it unchanged", why: "A generator produces a starting point. Resource requests, probes and security context all depend on the workload and no generator can know them.", instead: "Treat the output as a draft, and fill in the parts specific to your application." },
    { mistake: "Omitting the namespace", why: "The manifest applies to whichever namespace is current, which is how something lands in the wrong one.", instead: "Set metadata.namespace, or always apply with -n." },
    { mistake: "Keeping the generated latest tag", why: "The image is not pinned, so a rollout can pull something different and a rollback cannot reproduce the old one.", instead: "Pin a tag, and a digest where the registry allows it." },
  ],

  "uuid-generator": [
    { mistake: "Using v4 as a database primary key", why: "It is fully random, so inserts land anywhere in the index and fragment it badly. On a large table this is a measurable write penalty.", instead: "Use v7, which is time-ordered and indexes like a sequential key while staying unique." },
    { mistake: "Treating a UUID as unguessable", why: "v4 is random and effectively unguessable. v1 and v7 encode a timestamp, and v1 historically encoded a MAC address.", instead: "Use v4 for anything that must not be predictable." },
    { mistake: "Storing a UUID as a 36-character string", why: "That is more than double the 16 bytes it needs, in every row and every index.", instead: "Store as binary or the database's native uuid type." },
  ],

  "kubernetes-pod-service-cidr-calculator": [
    { mistake: "Sizing the pod CIDR for today's node count", why: "Both CIDRs are fixed at cluster creation on most platforms and cannot be changed without rebuilding. A pod CIDR sized for fifty nodes stops the fifty-first joining.", instead: "Size generously. Private address space costs nothing and the limit is permanent." },
    { mistake: "Overlapping the pod or service CIDR with the VPC", why: "Routing becomes ambiguous, and peering or a VPN to anything using the same range fails in ways that are hard to diagnose from inside the cluster.", instead: "Keep both ranges outside every network the cluster will ever reach." },
    { mistake: "Forgetting the node CIDR mask sets pods per node", why: "A /24 per node gives 254 pods, and a /26 gives 62. That mask, not the kubelet's maxPods, is often the real ceiling.", instead: "Compute nodes times pods-per-node against the pod CIDR before choosing the mask." },
  ],

  "kubernetes-go-template-tester": [
    { mistake: "Assuming Helm template functions are Go template built-ins", why: "Helm adds roughly sixty Sprig functions plus its own. A template using them works in Helm and fails in kubectl -o go-template, which has only the built-ins.", instead: "Know which engine will run it. This page covers the Sprig subset Helm ships." },
    { mistake: "Using a dot inside a range without rebinding", why: "Inside range, the dot is the current element, so .Values is no longer reachable.", instead: "Capture it first with $ or assign a variable before the range." },
    { mistake: "Forgetting whitespace control", why: "A template that renders correct values can still produce invalid YAML through stray blank lines and indentation.", instead: "Use the dash forms, {{- and -}}, and check the rendered output rather than the template." },
  ],

  "kafka-compression-comparison": [
    { mistake: "Choosing a codec from a general benchmark", why: "Compression ratio depends almost entirely on the data. A benchmark on text says nothing about your Avro or your JSON.", instead: "Measure on your own records, which is what this page does." },
    { mistake: "Compressing at the producer and again at the broker", why: "If the topic's compression.type differs from the producer's, the broker decompresses and recompresses every batch, which costs broker CPU for no benefit.", instead: "Set the topic to producer so the batch is stored as sent." },
    { mistake: "Measuring a single record", why: "Kafka compresses a batch, and a codec that looks poor on one 200-byte record performs completely differently across a full batch.", instead: "Measure a realistic batch. This tool builds one for that reason." },
  ],

  "ksqldb-query-builder": [
    { mistake: "Creating a STREAM over a topic that should be a TABLE", why: "A stream is an append-only log of events and a table is the latest value per key. Choosing wrongly gives either duplicate rows or lost history, and the fix is a rewrite.", instead: "Events are a stream. State keyed by an identifier is a table." },
    { mistake: "Joining a stream to a stream with no window", why: "A stream-stream join requires a WITHIN clause, because without one the join has unbounded state.", instead: "Specify the window, and size it against the real skew between the two streams." },
    { mistake: "Expecting a persistent query to survive a schema change", why: "A CREATE ... AS SELECT query is bound to the schema at creation. An incompatible change to the source breaks it, and it must be dropped and recreated.", instead: "Plan schema evolution around the queries, and use compatible changes where possible." },
  ],

  // --- redis capacity calculators -----------------------------------------

  "redis-memory-calculator": [
    { mistake: "Sizing from the data alone", why: "Key names, the dict entry, the robj and allocator rounding are frequently more than the values, and none of it appears in a back-of-envelope calculation.", instead: "Include the per-key overhead. For small values it dominates." },
    { mistake: "Treating the estimate as a measurement", why: "Fragmentation, copy-on-write during a save and client buffers all sit outside this model.", instead: "Load a sample and read used_memory. MEMORY USAGE on a real key is the ground truth." },
    { mistake: "Ignoring the version", why: "7.0 replaced ziplist with listpack and 7.2 added listpack for sets. The same data occupies different amounts on different versions.", instead: "Set the version. It changes the encoding and therefore the answer." },
  ],

  "redis-key-memory-calculator": [
    { mistake: "Storing many small values as separate keys", why: "Each pays the full per-key cost. A hundred keys of 8 bytes costs far more than one hash with a hundred fields.", instead: "Group related values into a hash, which pays the per-key overhead once." },
    { mistake: "Using long descriptive key prefixes", why: "The name is stored in full per key, forever. A 60 byte prefix across ten million keys is 600 MB of prefix.", instead: "Shorten the prefix. The saving is exact and permanent." },
    { mistake: "Forgetting the dictionary itself", why: "The main hash table sizes to a power of two, so it is between one and two pointers per key on top of the entry.", instead: "Budget for it. It is invisible in any calculation based on key and value size alone." },
  ],

  "redis-encoding-threshold-calculator": [
    { mistake: "Raising the threshold without understanding the trade", why: "A listpack is a flat array, so lookups within it are linear. Raising the limit to 5000 saves memory and makes every field access scan.", instead: "Raise it modestly, and only where the collection is read whole rather than by field." },
    { mistake: "Assuming the threshold applies to the value only", why: "Both hash-max-listpack-entries and hash-max-listpack-value apply. One long field name or value converts the whole key.", instead: "Check both. A single outlier converts the key permanently." },
    { mistake: "Expecting the encoding to convert back", why: "Redis never converts a collection back to the compact encoding, even after elements are removed.", instead: "The conversion is one way. Only recreating the key restores it." },
  ],

  "redis-bitmap-memory-calculator": [
    { mistake: "Using a bitmap for sparse ids", why: "The allocation is decided by the highest id, so one user with id 50 million costs 6 MB on its own.", instead: "Use a set below roughly 1 in 64 density, or remap ids to a dense range." },
    { mistake: "Assuming SETBIT is cheap on a new key", why: "It allocates the whole string up to that offset in one go, which on a large offset is a noticeable pause on the main thread.", instead: "Pre-size deliberately, or avoid very large offsets." },
    { mistake: "Forgetting BITCOUNT is O(N)", why: "It scans the whole string. On a 100 MB bitmap that blocks the server for the duration.", instead: "Use the range form, or keep a counter alongside." },
  ],

  "redis-hyperloglog-calculator": [
    { mistake: "Reporting a PFCOUNT as exact", why: "It is an estimate with a 0.81% standard error. At ten million that is roughly plus or minus eighty thousand.", instead: "Never use it for billing, reconciliation or anything audited." },
    { mistake: "Using it below a few thousand distinct values", why: "A set is exact and costs about the same at that scale.", instead: "Switch to a set. The saving only appears at large cardinalities." },
    { mistake: "Forgetting PFMERGE is the real feature", why: "Daily HyperLogLogs merge into weekly and monthly with no extra loss, which storing the members cannot do cheaply.", instead: "Store one per period and merge on read." },
  ],

  "redis-cluster-sizing-calculator": [
    { mistake: "Setting maxmemory to the machine's memory", why: "Replication buffers, client output buffers and the copy-on-write during a BGSAVE all sit outside it. The process is then OOM killed during a save.", instead: "60 to 70% of the machine is the usual starting point." },
    { mistake: "Running a cluster with fewer than three primaries", why: "Failover needs a majority of primaries to agree a node is down, which is impossible below three.", instead: "Three primaries minimum, even when one would hold the data." },
    { mistake: "Assuming an even slot split means even load", why: "Slots are the unit of assignment, not of work. A hash tag concentrating a large tenant puts all of it on one node.", instead: "Check per-node memory, not slot counts." },
  ],

  "redis-persistence-size-calculator": [
    { mistake: "Sizing the machine for the dataset only", why: "BGSAVE and AOF rewrite fork. Copy-on-write means the extra memory needed is proportional to what is WRITTEN during the save, and on a busy instance approaches a full second copy.", instead: "Size for the fork. This is the most common cause of a Redis instance being OOM killed." },
    { mistake: "Provisioning disk for the dataset size", why: "A rewrite needs the old and the new AOF at the same time, plus the RDB.", instead: "Provision for the peak. A full disk during a rewrite stops writes with MISCONF." },
    { mistake: "Leaving stop-writes-on-bgsave-error off", why: "Its default of yes makes a failed save loud. Turning it off means a full disk produces no symptom until you need the snapshot.", instead: "Leave it on, and alert on rdb_last_bgsave_status." },
  ],

  "redis-replication-bandwidth-calculator": [
    { mistake: "Leaving repl-backlog-size at the default", why: "1 MB covers well under a second on a busy instance, so any brief disconnection forces a full resync of the whole dataset.", instead: "Size it for the longest expected disconnection, including a replica restart." },
    { mistake: "Forgetting each replica multiplies outbound traffic", why: "Every replica receives the full write stream. Three replicas is three times the outbound bandwidth, and across zones it is billed.", instead: "Include the replica count in the network budget." },
    { mistake: "Restarting replicas together", why: "Simultaneous full resyncs saturate the primary's network and disk at once.", instead: "Stagger them, and watch for the resync completing before starting the next." },
  ],

  "redis-connection-pool-calculator": [
    { mistake: "Raising the pool size to increase throughput", why: "Redis executes on one thread, so all connections share one executor. Adding connections adds contention and buffers, not capacity.", instead: "Pipeline instead. That genuinely raises throughput." },
    { mistake: "Ignoring the memory each connection costs", why: "Every connection carries input and output buffers, roughly 20 KB idle and far more under load.", instead: "Include it. Ten thousand connections is hundreds of megabytes before any data." },
    { mistake: "Forgetting a deploy can double the count", why: "During a rolling deploy both old and new instances hold pools, briefly doubling connections.", instead: "Leave headroom below maxclients for the overlap." },
  ],

  "redis-pipeline-calculator": [
    { mistake: "Treating a pipeline as a transaction", why: "Commands from other clients interleave freely between pipelined commands. Only MULTI/EXEC or a script is atomic.", instead: "Use MULTI or Lua where atomicity is required." },
    { mistake: "Batching without bound", why: "The client holds every reply and the server buffers the output. A very large batch can trip client-output-buffer-limit and have the connection closed.", instead: "A few hundred to a few thousand captures almost all the benefit." },
    { mistake: "Pipelining over a unix socket and expecting a large gain", why: "The saving is round trips, and a local socket round trip is already tiny.", instead: "Measure first. The benefit scales with network latency." },
  ],

  "redis-cache-hit-rate-calculator": [
    { mistake: "Sizing the backend for the steady-state hit rate", why: "A restart, a flush or a mass eviction sends everything to the backend at once. The backend must survive a cold cache.", instead: "Size for the cold case, or add a stampede guard so only one request per key repopulates." },
    { mistake: "Setting the same TTL on a batch of keys", why: "They expire together and produce a synchronised miss spike.", instead: "Jitter the TTLs by a random fraction." },
    { mistake: "Reporting the average latency", why: "Hits and misses are orders of magnitude apart, so the average describes almost no real request.", instead: "Report percentiles. The p99 is roughly the backend latency once misses exceed 1%." },
  ],

  "redis-eviction-simulator": [
    { mistake: "Leaving the default on a cache", why: "noeviction refuses writes at the limit. For a cache that is an outage, and it arrives by omission rather than by decision.", instead: "allkeys-lru or allkeys-lfu for a cache." },
    { mistake: "Choosing volatile- without TTLs on the keys", why: "Only keys with a TTL are eligible. With none, nothing can be evicted and writes fail exactly as with noeviction.", instead: "Confirm keys actually get a TTL, or use the allkeys- variant." },
    { mistake: "Expecting LRU to be exact", why: "Redis samples maxmemory-samples keys and evicts the best of the sample, not the true least-recently-used key.", instead: "Raise the sample size for accuracy, at a CPU cost. LFU is usually better where a small set is hot." },
  ],

  "redis-cost-estimator": [
    { mistake: "Costing instances and stopping there", why: "Cross-zone replication, consumer egress, backups and snapshots are all billed separately and frequently exceed compute.", instead: "Include every line. Egress in particular surprises people." },
    { mistake: "Provisioning memory as though all of it is usable", why: "Only 60 to 70% is available for data once buffers and fork headroom are accounted for.", instead: "Cost the usable capacity, not the provisioned figure." },
    { mistake: "Committing to reserved capacity before rightsizing", why: "A commitment on capacity you did not need locks the waste in for a year.", instead: "Rightsize first, then commit to what remains." },
  ],
  "redis-conf-generator": [
    {
      mistake: "Setting maxmemory to the size of the machine",
      why: "Replication buffers, client buffers and the fork during a save all live outside that limit, so resident memory goes above it and the kernel kills the process.",
      instead: "Leave 30 to 40 percent free.",
    },
    {
      mistake: "Leaving maxmemory-policy at the default on a cache",
      why: "The default is noeviction. Writes start failing at the limit while reads keep working, so the instance looks healthy and stops caching anything new.",
      instead: "Set allkeys-lru or allkeys-lfu explicitly.",
    },
    {
      mistake: "Putting requirepass in the file and committing it",
      why: "The credential is then in the repository history, and it outlives every rotation. Removing the line later does not remove it from history.",
      instead: "Inject it at runtime from a secret store.",
    },
    {
      mistake: "Assuming CONFIG SET changes survive a restart",
      why: "CONFIG SET applies immediately and is lost on restart unless CONFIG REWRITE is run. A setting fixed during an incident quietly reverts.",
      instead: "Run CONFIG REWRITE, or change the file and restart.",
    },
  ],
  "redis-acl-generator": [
    {
      mistake: "Writing -@dangerous before +@all",
      why: "Rules apply left to right, so the revocation happens to a user with no permissions and the grant then hands back everything. The result is a superuser that reads like a restricted account.",
      instead: "Grant first, revoke second.",
    },
    {
      mistake: "Using the > form with a clear-text password",
      why: "The password ends up in the config file, in shell history and in any log that captured the command.",
      instead: "Use the # form with a SHA-256 hash.",
    },
    {
      mistake: "Granting a key pattern but no commands",
      why: "The user authenticates and then fails every call, which looks like a network or client fault rather than a permissions one.",
      instead: "Grant both, and test with the real application.",
    },
    {
      mistake: "Assuming ~pattern covers pub/sub channels",
      why: "Channels use &pattern and are tracked separately. From Redis 7 the default is no channels at all.",
      instead: "Add &pattern explicitly if the user subscribes.",
    },
  ],
  "redis-maxmemory-config-generator": [
    {
      mistake: "Setting maxmemory to the machine size",
      why: "The fork during a background save needs memory proportional to the write rate, and it comes from outside the limit. The kernel kills the process during the save.",
      instead: "Use about 65 percent, and less if writes are heavy.",
    },
    {
      mistake: "Choosing a volatile- policy without setting TTLs",
      why: "Nothing is eligible for eviction, so writes fail at the limit exactly as they would under noeviction.",
      instead: "Confirm keys get a TTL, or use the allkeys- variant.",
    },
    {
      mistake: "Setting the container memory limit equal to maxmemory",
      why: "Resident size is always larger, so the container is killed instead of the policy applying.",
      instead: "Set the container limit above maxmemory.",
    },
    {
      mistake: "Leaving maxmemory-samples at 5",
      why: "LRU and LFU are approximate: Redis samples that many keys and evicts the best of the sample. At 5 the choice is noticeably worse than true LRU.",
      instead: "Use 10 unless CPU is the bottleneck.",
    },
  ],
  "redis-persistence-config-generator": [
    {
      mistake: "Sizing the machine for the dataset and not the fork",
      why: "A background save forks, and copy-on-write means the extra memory is proportional to the writes during the save. On a write-heavy instance that approaches a second copy.",
      instead: "Size for the peak during a save.",
    },
    {
      mistake: "Choosing appendfsync always for safety",
      why: "It costs roughly an order of magnitude in throughput to remove a one second window that almost nobody actually needs removed.",
      instead: "Use everysec unless you can state why one second matters.",
    },
    {
      mistake: "Turning off stop-writes-on-bgsave-error",
      why: "It is usually turned off to stop an alert. It makes a failed save silent, so a full disk produces no symptom until the snapshot is needed.",
      instead: "Leave it on and fix the underlying failure.",
    },
    {
      mistake: "Backing up by copying the AOF while it is being written",
      why: "The copy can land mid-rewrite and be unusable. There is no lock to tell you this happened.",
      instead: "Copy the RDB, or use BGSAVE and copy the result.",
    },
  ],
  "redis-lua-script-generator": [
    {
      mistake: "Building a key name inside the script",
      why: "Redis Cluster routes by the keys in KEYS. A key constructed in the body is invisible to routing, so the script works on one instance and breaks when the data is sharded.",
      instead: "Compute key names in the client and pass them in KEYS.",
    },
    {
      mistake: "Expecting a failed script to roll back",
      why: "Atomic means uninterrupted, not transactional. Commands that already ran stay applied when a later one raises.",
      instead: "Validate everything before the first write.",
    },
    {
      mistake: "Iterating a large collection inside a script",
      why: "The whole server is stopped for the duration. Once it passes busy-reply-threshold, SCRIPT KILL will not work if the script has written.",
      instead: "Bound the work, or do it in the client across several calls.",
    },
    {
      mistake: "Sending only EVALSHA and never the body",
      why: "The script cache is in memory and is not replicated. After a restart or a failover every call fails with NOSCRIPT.",
      instead: "Handle NOSCRIPT by resending the script once.",
    },
    {
      mistake: "Getting the key count wrong in EVALSHA",
      why: "The number after the sha is the key count. Too low and the extra names land in ARGV, so the script reads empty values and does nothing, silently.",
      instead: "Count the keys, and let the client library do it.",
    },
  ],
  "redis-tls-config-generator": [
    {
      mistake: "Setting tls-port and thinking the migration is done",
      why: "The plaintext port stays open until port is set to 0, and a client using it looks exactly like one that is not.",
      instead: "Set port 0 once every client has moved.",
    },
    {
      mistake: "Leaving tls-replication off",
      why: "The replication link stays unencrypted, so the whole dataset crosses the network in the clear on every full resync.",
      instead: "Set tls-replication yes and tls-cluster yes.",
    },
    {
      mistake: "Pointing tls-ca-cert-file at a public CA bundle",
      why: "That would trust any certificate signed by any public CA, which is every certificate on the internet.",
      instead: "Point it at the CA that signed your client certificates.",
    },
    {
      mistake: "Not tracking certificate expiry",
      why: "Expiry is a cluster-wide authentication outage that arrives without warning.",
      instead: "Automate renewal and alert well before the date.",
    },
  ],
  "redis-sentinel-config-generator": [
    {
      mistake: "Running two sentinels",
      why: "A majority of two is two, so losing either one makes failover impossible. Two sentinels detect an outage and can do nothing about it.",
      instead: "Run three, on three separate hosts.",
    },
    {
      mistake: "Lowering the quorum to make failover easier",
      why: "The quorum only controls agreement that the primary is down. The majority requirement for performing the failover is separate and cannot be lowered.",
      instead: "Add sentinels rather than lowering the quorum.",
    },
    {
      mistake: "Pointing clients at the primary's address",
      why: "After a promotion the client keeps writing to the old primary, which now rejects writes with READONLY.",
      instead: "Use the client library's Sentinel support.",
    },
    {
      mistake: "Deploying sentinel.conf from configuration management on every restart",
      why: "Sentinel rewrites the file to record the current primary and its peers. Overwriting it discards that state.",
      instead: "Template it once, then exclude it.",
    },
  ],
  "redis-cluster-config-generator": [
    {
      mistake: "Opening the client port and not the bus port",
      why: "Nodes gossip on the client port plus 10000. Without it every node believes the others are down while clients connect normally.",
      instead: "Open both between all nodes.",
    },
    {
      mistake: "Running fewer than three primaries",
      why: "Failover needs a majority of primaries, which cannot exist below three.",
      instead: "Run three, even if one would hold the data.",
    },
    {
      mistake: "Copying nodes.conf between nodes",
      why: "It is written by Redis and carries the node's own id and its view of the cluster. Two nodes with the same id will not form a cluster.",
      instead: "Let each node create its own.",
    },
    {
      mistake: "Leaving a database index in the connection string",
      why: "Cluster mode supports database 0 only, and SELECT fails on anything else.",
      instead: "Remove the index from every connection URL.",
    },
  ],
  "redis-docker-compose-generator": [
    {
      mistake: "Publishing 6379 without an address",
      why: "Docker publishes to every interface and writes its own firewall rules, so the host firewall does not stop it. An unauthenticated Redis on a reachable address is remote code execution.",
      instead: "Bind it to 127.0.0.1, or do not publish it.",
    },
    {
      mistake: "Relying on an anonymous volume",
      why: "docker compose down removes it, and down is a routine command.",
      instead: "Use a named volume.",
    },
    {
      mistake: "Treating container start as readiness",
      why: "Dependent services connect before Redis answers, producing intermittent failures on the first request.",
      instead: "Add a healthcheck that runs redis-cli ping.",
    },
    {
      mistake: "Using the development file in production",
      why: "It has no password, no TLS and no resource limits, because those cannot be generated meaningfully.",
      instead: "Treat it as a starting point and add all three.",
    },
  ],
  "redis-client-config-generator": [
    {
      mistake: "Leaving the socket timeout unset",
      why: "A dropped connection blocks the calling thread until the kernel's TCP timeout, which can be minutes. In a thread pool that takes the whole service down.",
      instead: "Set both a connect and a command timeout.",
    },
    {
      mistake: "Raising the pool size to fix latency",
      why: "Redis runs commands on one thread, so extra connections add contention rather than capacity.",
      instead: "Use pipelining, and size the pool for concurrency.",
    },
    {
      mistake: "Putting the password in source",
      why: "It ends up in version control history, and deleting the line later does not remove it from history.",
      instead: "Read it from the environment or a secret store.",
    },
    {
      mistake: "Assuming the library defaults are conservative",
      why: "go-redis defaults to ten connections per CPU and ioredis retries twenty times per request. Neither is what most people expect.",
      instead: "Set the values explicitly.",
    },
  ],
  "redis-memory-stats-analyzer": [
    {
      mistake: "Reading a fragmentation ratio below 1.0 as good",
      why: "It means resident memory is smaller than allocated, so the process is partly in swap. That is worse than fragmentation, not better.",
      instead: "Check the operating system and remove the swap pressure.",
    },
    {
      mistake: "Running activedefrag because the ratio is not 1.0",
      why: "Defragmentation cannot help a ratio below 1.0, and it costs CPU. It only addresses the case above roughly 1.5.",
      instead: "Read which side of 1.0 the number is on first.",
    },
    {
      mistake: "Sizing the machine from current allocation",
      why: "Memory is released to the allocator but often not to the operating system, so resident size tracks the peak rather than the current total.",
      instead: "Size for peak.allocated.",
    },
    {
      mistake: "Treating one node's output as the cluster's",
      why: "Each node reports only its own memory. A shard with a problem does not appear in another shard's numbers.",
      instead: "Collect it from every node.",
    },
  ],
  "redis-bigkeys-analyzer": [
    {
      mistake: "Chasing the biggest --bigkeys key for a memory problem",
      why: "It reports element count for collections. A key with fewer, larger elements can use much more memory.",
      instead: "Run --memkeys, or MEMORY USAGE on the specific keys.",
    },
    {
      mistake: "Deleting a huge collection with DEL",
      why: "DEL is O(N) for collections and blocks the single thread for the whole free.",
      instead: "Use UNLINK, which frees it on a background thread.",
    },
    {
      mistake: "Running it against the primary during peak",
      why: "It walks the entire keyspace issuing commands per key, which is sustained extra load.",
      instead: "Run it against a replica.",
    },
    {
      mistake: "Treating the summary as a complete picture",
      why: "It names only the largest key per type. Many medium keys can matter more in total and never appear.",
      instead: "Use a prefix breakdown for aggregate shape.",
    },
  ],
  "redis-client-list-analyzer": [
    {
      mistake: "Leaving a MONITOR session running",
      why: "It receives every command the server executes, at a large sustained cost on the one thread.",
      instead: "CLIENT KILL it, and use SLOWLOG instead.",
    },
    {
      mistake: "Raising client-output-buffer-limit to stop disconnects",
      why: "The disconnect is the symptom. Raising the limit moves the failure into the server's memory, which is outside maxmemory.",
      instead: "Fix why the client is not reading.",
    },
    {
      mistake: "Opening a connection per request",
      why: "Connections share one execution thread, so more of them add contention rather than capacity.",
      instead: "Use a pool sized for concurrency.",
    },
    {
      mistake: "Setting a server-side timeout to clear idle connections",
      why: "Pooled clients hold idle connections on purpose. Closing them causes reconnect churn.",
      instead: "Leave them unless the count is growing.",
    },
  ],
  "redis-latency-analyzer": [
    {
      mistake: "Reading an empty report as a healthy server",
      why: "The monitor is disabled by default, so an empty report is also what a server with constant stalls produces.",
      instead: "CONFIG SET latency-monitor-threshold 100 first.",
    },
    {
      mistake: "Setting the threshold at runtime only",
      why: "CONFIG SET is lost on restart, so the monitoring quietly stops after the next one.",
      instead: "Put it in redis.conf as well.",
    },
    {
      mistake: "Treating a fork event as something to tune",
      why: "Fork cost scales with mapped memory and is inherent to saving. There is no setting that removes it.",
      instead: "Move saves to a replica, or reduce memory per instance.",
    },
    {
      mistake: "Using LATENCY to find which command was slow",
      why: "It names the subsystem, not the command.",
      instead: "Use SLOWLOG for the specific command and its arguments.",
    },
  ],
  "redis-keyspace-analyzer": [
    {
      mistake: "Using KEYS * to get the list",
      why: "It blocks the server for the whole scan, which on a large keyspace is a visible outage.",
      instead: "Use redis-cli --scan.",
    },
    {
      mistake: "Counting keys by summing SCAN batch sizes",
      why: "SCAN can return the same key more than once, so the sum overcounts.",
      instead: "Deduplicate, or use DBSIZE for a count.",
    },
    {
      mistake: "Assuming a big prefix means a memory problem",
      why: "This counts keys, not bytes. A small family of large values can use far more memory.",
      instead: "Cross-check with --memkeys.",
    },
    {
      mistake: "Treating one scan as a census",
      why: "It is a sample spread over the time the scan took, on one node.",
      instead: "Repeat it, and scan every node on a cluster.",
    },
  ],
  "redis-set-command-builder": [
    {
      mistake: "Rewriting a key with a plain SET and expecting the TTL to survive",
      why: "It does not. The expiry is discarded and the key becomes permanent.",
      instead: "Pass KEEPTTL, or set the expiry again.",
    },
    {
      mistake: "Releasing a SET NX lock with DEL",
      why: "If your lock already expired, DEL removes whoever holds it now.",
      instead: "Use a Lua compare-and-delete against your token.",
    },
    {
      mistake: "Using SETEX and a separate SETNX for a lock",
      why: "Two commands are not atomic, so the process can die between them and leave a key with no expiry.",
      instead: "One SET with NX and EX together.",
    },
    {
      mistake: "Assuming NX with GET works everywhere",
      why: "It is a syntax error before Redis 7.0.",
      instead: "Check the server version, or use a script.",
    },
  ],
  "redis-zrange-builder": [
    {
      mistake: "Writing REV bounds low then high",
      why: "REV expects the higher bound first. The other order describes an empty range and returns nothing, with no error.",
      instead: "Put the high bound first when using REV.",
    },
    {
      mistake: "Paginating with an index range and LIMIT",
      why: "LIMIT is not valid with an index range.",
      instead: "Use BYSCORE with LIMIT offset count.",
    },
    {
      mistake: "Using BYLEX on a set with varying scores",
      why: "Lexicographic order only holds when every member shares a score. Otherwise the result is not alphabetical.",
      instead: "Use a single score, conventionally 0, or use BYSCORE.",
    },
    {
      mistake: "Dropping the parenthesis on an exclusive bound",
      why: "Bounds are inclusive by default, so the range quietly includes one extra element.",
      instead: "Keep ( attached to the value.",
    },
  ],
  "redis-scan-planner": [
    {
      mistake: "Counting keys by summing SCAN batch lengths",
      why: "SCAN can return the same key more than once, so the total overcounts.",
      instead: "Deduplicate on the client, or use DBSIZE.",
    },
    {
      mistake: "Stopping when a batch comes back empty",
      why: "An empty batch with a non-zero cursor is normal, especially with MATCH.",
      instead: "Stop only when the returned cursor is 0.",
    },
    {
      mistake: "Raising COUNT to make a selective MATCH cheaper for the server",
      why: "It does make each call more productive, but it also makes each call longer, and MATCH never reduces the work done.",
      instead: "Balance it; a few hundred is usually right.",
    },
    {
      mistake: "Scanning one node of a cluster",
      why: "You see only the slots that node owns.",
      instead: "Iterate every primary and combine.",
    },
  ],
  "redis-key-name-validator": [
    {
      mistake: "Using one hash tag for every key",
      why: "It forces the whole keyspace into one slot on one node, so the cluster cannot balance.",
      instead: "Tag by the group that must stay together, such as a tenant id.",
    },
    {
      mistake: "Building a key from unsanitised user input",
      why: "A newline or a null byte produces a key nobody can see in any diagnostic.",
      instead: "Strip control characters, or hash the variable part.",
    },
    {
      mistake: "Assuming {} makes a hash tag",
      why: "An empty brace pair is not a tag, and neither is an unclosed brace. The whole key is hashed instead.",
      instead: "Put a real value between the braces.",
    },
    {
      mistake: "Mixing colons, dots and dashes as separators",
      why: "Prefix patterns written for one convention silently miss the others.",
      instead: "Pick one separator and use it everywhere.",
    },
  ],
  "redis-cluster-compatibility-checker": [
    {
      mistake: "Assuming a multi-key command works because it works today",
      why: "On a single instance every key is in the same place. The failure appears only after sharding.",
      instead: "Hash-tag keys that are read together.",
    },
    {
      mistake: "Keeping a database index in the connection string",
      why: "Cluster mode has only database 0 and SELECT fails on anything else.",
      instead: "Remove the index and use key prefixes.",
    },
    {
      mistake: "Running KEYS or DBSIZE against one node for a cluster-wide answer",
      why: "Each node knows only its own slots, so the answer is a fraction.",
      instead: "Query every primary and combine.",
    },
    {
      mistake: "Building key names inside a Lua script",
      why: "Routing uses the declared KEYS. A key built in the body is invisible to it.",
      instead: "Pass every key through KEYS.",
    },
  ],

  // --- MCP -----------------------------------------------------------------

  // --- Encode & decode and Cryptography, released 2026-07-30 ---------------

  // --- Terraform batch 5 ---------------------------------------------------

  "terraform-dynamic-block-generator": [
    {
      mistake: "Writing each.value inside a dynamic block",
      why: "The iterator is named after the block, so it is ingress.value. The error says each is not available, which sends people to look for a missing for_each on the resource.",
      instead: "Use ingress.key and ingress.value, or set iterator = \"x\" and use x.value.",
    },
    {
      mistake: "Converting a block that appears once",
      why: "It adds a data structure and an indirection and removes nothing, so the resource gets harder to read for no benefit.",
      instead: "Convert when the number of blocks varies with a variable. Leave literal repetition literal.",
    },
    {
      mistake: "Building the list from entries that do not all set the same attributes",
      why: "Every iteration produces the same shape, so an attribute missing from one entry is an error rather than an omission.",
      instead: "Set the absent ones to null explicitly, and check the provider treats null as absent for that argument.",
    },
  ],

  "terraform-check-block-generator": [
    {
      mistake: "Using a check block to stop a bad apply",
      why: "A failed check is a warning. The apply proceeds, so the guard exists, reports the problem, and changes nothing about the outcome.",
      instead: "Use a precondition or a postcondition when the run must stop. Keep check blocks for what you want reported.",
    },
    {
      mistake: "Referring to self in a precondition",
      why: "It runs before the object exists, so there is nothing for self to refer to, and using the resource's own address instead is a dependency cycle.",
      instead: "Check inputs and other resources in a precondition; check the result in a postcondition through self.",
    },
    {
      mistake: "Writing a generic error_message",
      why: "Terraform prints the message and the address and nothing else, so a message without the offending value leaves the reader to work out what happened from the configuration.",
      instead: "Interpolate the value: \"Expected at least two subnets, got ${length(var.subnets)}.\"",
    },
  ],

  "terraform-variables-generator": [
    {
      mistake: "Declaring variables without types",
      why: "Everything becomes any, and a wrong shape is caught wherever it is finally used rather than where it was set, often several modules away.",
      instead: "Give every variable a type. Narrow it as far as the real values allow.",
    },
    {
      mistake: "Trusting an inferred type",
      why: "Inference from usage cannot tell list(string) from set(string) or from a list of objects. The wrong one fails later and further away.",
      instead: "Check each against what callers actually pass before committing the file.",
    },
    {
      mistake: "Adding a default to make a variable optional",
      why: "A default that is not right for every caller becomes the value nobody meant to choose, silently, in whichever environment forgot to set it.",
      instead: "Leave it required and pass -input=false in automation so a missing value fails immediately.",
    },
  ],

  "terraform-linter": [
    {
      mistake: "Deleting an unused variable from a shared module",
      why: "It is part of the module's published interface. Every caller setting it breaks on the next upgrade, with an error about an undeclared variable in a module they did not change.",
      instead: "Deprecate it in the description, and remove it on a major version.",
    },
    {
      mistake: "Leaving a data source in place after the thing using it went away",
      why: "It is still read on every plan and apply, still counts against the provider's rate limit, and still fails the plan if it cannot be read.",
      instead: "Delete it, or move it inside the check block that needs it if it is there to probe something.",
    },
    {
      mistake: "Running a linter like this against one file of a module",
      why: "Terraform treats every .tf file in the directory as one module, so a variable used elsewhere in the same module looks unused.",
      instead: "Concatenate the module's files before checking, or verify each finding against the whole directory.",
    },
  ],

  "atlantis-yaml-generator": [
    {
      mistake: "Leaving when_modified at its default with shared modules",
      why: "The paths are relative to the project directory, so a change to a module outside it triggers no plan. The pull request shows nothing and looks safe.",
      instead: "List the module paths explicitly, then test it by changing a module and confirming a plan appears.",
    },
    {
      mistake: "Putting atlantis.yaml inside each project directory",
      why: "Atlantis reads one repo-level file, from the repository root. Copies elsewhere are ignored without complaint.",
      instead: "Keep one atlantis.yaml at the root.",
    },
    {
      mistake: "Adding apply_requirements without checking the server config",
      why: "The server decides what a repository may override, and an unpermitted key makes Atlantis reject the entire file rather than that setting.",
      instead: "Confirm the server-side repos.yaml allows it, or set the requirement server-side instead.",
    },
  ],

  // --- Terraform batch 4 ---------------------------------------------------

  "terraform-function-tester": [
    {
      mistake: "Using + to join two strings",
      why: "Terraform has no concatenation operator, so this is an error about types rather than about strings. Almost every other language does it the other way round.",
      instead: "Use an interpolation: \"${a}${b}\". For several parts, join(\"\", [a, b]) reads better than a chain.",
    },
    {
      mistake: "Assuming a map keeps the order you wrote it in",
      why: "keys(), values() and a for expression over a map all use sorted key order. The output will not match the input order, which looks like a bug and is a deliberate choice for plan stability.",
      instead: "If order matters, use a list. If you need both, keep the list and build the map from it.",
    },
    {
      mistake: "Reaching for timestamp() or uuid() in configuration",
      why: "Both return a different value on every evaluation, so every plan shows a change. Terraform's own documentation warns against them for this reason.",
      instead: "Use a fixed value, or a resource whose provider generates one once and records it in state, such as random_id.",
    },
  ],

  "terraform-for-expression-tester": [
    {
      mistake: "Keying a for_each map by something not guaranteed unique",
      why: "Two elements produce the same key and Terraform stops, or with the grouping symbol they silently merge. Either way it appears the first time the data collides, long after the code was written.",
      instead: "Key by something unique by construction, such as an id, or add ... and handle the list.",
    },
    {
      mistake: "Using a list index as a for_each key",
      why: "The key is part of the resource address, so a change in list order renames every resource after the change, which Terraform reads as destroy and create.",
      instead: "Key by a stable attribute of the element itself.",
    },
    {
      mistake: "Expecting a for expression over a map to keep insertion order",
      why: "Map iteration is by sorted key, so a list built from a map comes out sorted rather than in the order you wrote it.",
      instead: "Build the list directly if the order is meaningful.",
    },
  ],

  "terraform-interpolation-tester": [
    {
      mistake: "Interpolating a value that can be null",
      why: "It renders as an empty string, so the result is a valid-looking value that is quietly missing a piece. Nothing errors and nothing warns.",
      instead: "Guard it: \"${x == null ? \"default\" : x}\", or use coalesce(x, \"default\").",
    },
    {
      mistake: "Writing \"${var.thing}\" when the whole value is the expression",
      why: "The quotes convert the result to a string, so a number or a list stops being one and the type error appears somewhere else entirely.",
      instead: "Write var.thing bare.",
    },
    {
      mistake: "Putting a shell script with ${ } into a Terraform string",
      why: "Terraform tries to resolve every ${ } as an expression and fails on names that belong to the shell.",
      instead: "Escape them as ${ }, or move the script to a file and use templatefile with an explicit map.",
    },
  ],

  "terraform-templatefile-tester": [
    {
      mistake: "Referring to var.something inside a template",
      why: "A template's scope is exactly the map passed to templatefile. Variables and locals from the configuration do not exist inside it.",
      instead: "Pass what the template needs explicitly: templatefile(path, { name = var.name }).",
    },
    {
      mistake: "Putting a shell script in a template without escaping",
      why: "Every ${ } in the script is read as a template expression, so the render fails on names that belong to the shell.",
      instead: "Write ${VAR} for anything the shell should expand, and pass only what Terraform should fill in.",
    },
    {
      mistake: "Omitting the ~ on a for directive",
      why: "The newline after the directive is emitted on every iteration, which puts a blank line between every entry and breaks any format that cares.",
      instead: "Write %{ for x in xs ~} and %{ endfor ~}.",
    },
  ],

  "terraform-resource-count-calculator": [
    {
      mistake: "Raising -parallelism to speed up a large apply",
      why: "The bottleneck is usually the provider's API rate limit rather than Terraform. More concurrency produces throttling and retries, which is slower.",
      instead: "Check the provider's limits first. If the apply is genuinely too big, split the state instead.",
    },
    {
      mistake: "Passing a list to for_each",
      why: "A list has positions, not keys, and for_each exists to avoid positions. Terraform refuses rather than converting.",
      instead: "Wrap it in toset(), and check the count afterwards because toset drops duplicates.",
    },
    {
      mistake: "Letting a variable arrive empty in CI",
      why: "An empty collection means zero instances, which plans as a destroy of everything that exists. It looks identical to a deliberate removal.",
      instead: "Add a validation block on the variable, and read the destroy count in every plan before approving it.",
    },
  ],

  // --- Terraform batch 3 ---------------------------------------------------

  "terraform-count-to-foreach": [
    {
      mistake: "Converting count to for_each and applying without moved blocks",
      why: "Every instance address changes, so Terraform destroys all the existing instances and creates replacements. The plan shows it and it is easy to approve while thinking of the change as a refactor.",
      instead: "Write one moved block per instance, then plan and confirm zero changes. If the plan shows destroys, stop: the moved blocks are wrong.",
    },
    {
      mistake: "Converting a conditional count",
      why: "count = condition ? 1 : 0 becomes a set that is empty or has one member, which is more code, less readable, and adds a key nobody uses.",
      instead: "Leave it as a count. That is the case count is genuinely better at.",
    },
    {
      mistake: "Wrapping a list of objects in toset",
      why: "A set of objects cannot be keyed usefully, and duplicates collapse silently, so you get fewer resources than the count produced with nothing to say why.",
      instead: "Build the map explicitly: for_each = { for item in var.items : item.name => item }.",
    },
  ],

  "terraform-moved-block-generator": [
    {
      mistake: "Removing the moved blocks in the commit after the rename",
      why: "Any environment that has not applied yet still has the old address. Its next apply sees an object with no matching configuration and destroys it.",
      instead: "Keep them until every workspace and environment has applied once. Leaving them permanently costs nothing but reading.",
    },
    {
      mistake: "Using a moved block to change a resource's type",
      why: "The attributes in state belong to the old schema. Terraform rejects the move rather than attempting a conversion.",
      instead: "Remove the old resource from state and import the object as the new type.",
    },
    {
      mistake: "Writing one moved block per resource when renaming a module",
      why: "The module-level move already covers everything inside it, so the extra blocks do nothing and hide the single line that matters in the diff.",
      instead: "Write moved from module.old to module.new and delete the rest.",
    },
  ],

  "terraform-state-mv-builder": [
    {
      mistake: "Running state mv against a remote backend without a copy",
      why: "Terraform writes a local .backup file only for a local backend. With S3 or GCS there is nothing to go back to, and the command has already taken effect.",
      instead: "Run terraform state pull > backup.tfstate first. It is the only recovery route.",
    },
    {
      mistake: "Reaching for state mv on Terraform 1.1 or later",
      why: "It runs once on one machine, against one state, with no plan and no record in version control. Everyone else's state has to be done by hand.",
      instead: "Use a moved block unless you are on an older version or moving between two state files.",
    },
    {
      mistake: "Treating a list of moves as independent",
      why: "They run in order against the result of the previous one, so an address that is both a source and a destination moves twice.",
      instead: "Check for that overlap and break it with a temporary name.",
    },
  ],

  "terraform-target-flag-builder": [
    {
      mistake: "Using -target as part of a normal workflow",
      why: "Every targeted apply leaves the unnamed resources unreconciled, so drift accumulates invisibly and surfaces later as a large, surprising plan.",
      instead: "Use it to break a deadlock or recover from a failed apply, then run an untargeted plan and read it.",
    },
    {
      mistake: "Using -target plus taint to recreate a resource",
      why: "That marks state and hides the rest of the plan. -replace does the same job with a full plan you can review first.",
      instead: "Use terraform apply -replace='ADDRESS'.",
    },
    {
      mistake: "Targeting a module to narrow a plan",
      why: "A module address includes every resource inside it and their dependencies, which for most modules is not narrow at all.",
      instead: "Target the specific resource: module.vpc.aws_subnet.private.",
    },
  ],

  "terraform-outputs-generator": [
    {
      mistake: "Outputting a password without marking it sensitive",
      why: "Terraform prints every output at the end of the apply and terraform output shows it on request. The CI log then holds it permanently.",
      instead: "Add sensitive = true, and consider not outputting it at all if the consumer can read it from a secret manager.",
    },
    {
      mistake: "Outputting everything a module creates",
      why: "Every output is part of the module's public interface, and removing one later is a breaking change for callers you cannot see.",
      instead: "Output what callers actually need. Add more when somebody asks.",
    },
    {
      mistake: "Referencing a for_each resource without a key",
      why: "The resource is a map, so a bare .id does not exist and the error names the resource rather than the collection type.",
      instead: "Use a for expression that preserves the keys: { for k, v in aws_subnet.private : k => v.id }.",
    },
  ],

  "terraform-remote-state-generator": [
    {
      mistake: "Using remote state to pass two values between configurations",
      why: "The consumer gets read access to the entire producing state, which includes every generated secret in it. The convenience is real and so is the exposure.",
      instead: "Publish the values to a parameter store and read those instead. With HCP Terraform, use tfe_outputs.",
    },
    {
      mistake: "Omitting the workspace argument when the producer uses workspaces",
      why: "The data source reads the default workspace, succeeds, and returns another environment's values. Nothing warns you.",
      instead: "Add workspace = terraform.workspace, or use an explicit key per environment.",
    },
    {
      mistake: "Removing an output another configuration reads",
      why: "The consumer's plan fails on an unsupported attribute, and the error does not name the configuration that changed.",
      instead: "Treat any output another configuration reads as a public interface with a deprecation period.",
    },
  ],

  "terraform-provider-block-generator": [
    {
      mistake: "Leaving source off a provider that is not HashiCorp's",
      why: "Terraform looks for hashicorp/NAME, which for docker, kubectl, mysql and several others is either absent or an abandoned namesake. The error looks like a registry or network fault.",
      instead: "Always write the source. docker is kreuzwerker/docker.",
    },
    {
      mistake: "Expecting a module to inherit an aliased provider",
      why: "Inheritance covers the default provider only. An alias has to be passed in, and the module validates fine on its own, so the failure appears at the call site.",
      instead: "Pass it: providers = { aws = aws.eu_west } in the module block.",
    },
    {
      mistake: "Putting a provider block inside a reusable module",
      why: "The caller loses control of the region and the credentials, and the module cannot be used twice against different accounts.",
      instead: "Declare required_providers in the module and configure the provider in the root module.",
    },
  ],

  "terraform-gitignore-generator": [
    {
      mistake: "Writing .terraform* instead of .terraform/",
      why: "The wildcard matches .terraform.lock.hcl as well as the directory, so the lock file is never committed and provider versions stop being pinned. Nothing reports it.",
      instead: "Use .terraform/ with the trailing slash, and commit .terraform.lock.hcl.",
    },
    {
      mistake: "Ignoring *.tfstate and not *.tfstate.*",
      why: "Terraform writes terraform.tfstate.backup next to the state, and the first pattern does not match it. The backup holds the same secrets.",
      instead: "Add both patterns, or use *.tfstate* to cover them together.",
    },
    {
      mistake: "Ignoring every tfvars file with nothing left as a template",
      why: "Safe, and it leaves each new contributor to reconstruct the variable list from variables.tf.",
      instead: "Keep the blanket ignore and add !terraform.tfvars.example with placeholder values in it.",
    },
  ],

  "terraform-to-opentofu-migration": [
    {
      mistake: "Migrating without copying state first",
      why: "State written by Terraform 1.6 or later may not be readable by OpenTofu, and once OpenTofu writes it, Terraform may refuse it. There is no downgrade path.",
      instead: "Run terraform state pull > before-tofu.tfstate and keep it. It is the only way back.",
    },
    {
      mistake: "Keeping the old lock file",
      why: "Its entries are keyed by registry.terraform.io, and OpenTofu resolves unqualified providers against its own registry, so the entries do not match what it installs.",
      instead: "Delete it, run tofu init, then tofu providers lock with a -platform flag per platform, and commit the result.",
    },
    {
      mistake: "Treating a cloud block as something to fix later",
      why: "It is the HCP Terraform integration, so state and runs both live there. It is not a line to edit, it is where the whole migration is decided.",
      instead: "Move to a standard backend first, as its own migration, then change tools.",
    },
  ],

  "tfvars-to-json-converter": [
    {
      mistake: "Leaving both terraform.tfvars and terraform.tfvars.json in place",
      why: "The JSON is loaded second, so it wins for every name it defines and the HCL still applies for the rest. Both files look right on their own.",
      instead: "Delete the .tfvars file in the same commit that adds the .tfvars.json.",
    },
    {
      mistake: "Converting and losing the comments",
      why: "JSON has no comments, and a tfvars comment is usually the only record of why a value is what it is.",
      instead: "Move the reasoning into the variable descriptions in variables.tf first, then convert.",
    },
    {
      mistake: "Forgetting the new filename in .gitignore",
      why: "A pattern for *.tfvars does not match *.tfvars.json, so a file that was ignored becomes committable.",
      instead: "Add *.tfvars.json alongside *.tfvars.",
    },
  ],

  // --- Terraform batch 2 ---------------------------------------------------

  "terraform-version-constraint-parser": [
    {
      mistake: "Writing ~> 5.2.0 when you meant to allow minor releases",
      why: "Three components pins the minor. 5.3.0 is excluded, so a minor release with a fix you want never arrives and the constraint looks like it should allow it.",
      instead: "Write ~> 5.2 for minor freedom, and ~> 5.2.0 only when you genuinely want patches only.",
    },
    {
      mistake: "Leaving a provider constraint open-ended",
      why: "A major release can remove arguments, and with no upper bound the next init picks it up. Nothing in your repository changed, so the break is not attributable to any commit.",
      instead: "Use ~> with two components. It allows everything useful and excludes the next major.",
    },
    {
      mistake: "Pinning a provider to an exact patch version",
      why: "The lock file already records the exact version, so the constraint adds nothing except blocking provider bug fixes.",
      instead: "Constrain with ~> and let .terraform.lock.hcl hold the exact version. Commit the lock file.",
    },
  ],

  "terraform-resource-address-parser": [
    {
      mistake: "Passing an address with an attribute on the end",
      why: "terraform state show aws_instance.web.id reports that no such resource is in state. The address is fine up to the attribute, so the error points at the wrong thing.",
      instead: "Drop everything after the resource name. Keep the attribute only inside expressions.",
    },
    {
      mistake: "Not quoting an address that contains brackets",
      why: "zsh fails on the glob before Terraform runs; bash silently strips the double quotes and hands Terraform a different address.",
      instead: "Always single-quote the whole address: terraform state rm 'module.a[\"k\"]'.",
    },
    {
      mistake: "Reading a count index as a stable identity",
      why: "web[1] is the second element of a list, not a particular server. Removing web[0] renumbers everything, so the addresses now point at different objects.",
      instead: "Use for_each keyed by something meaningful when the collection can change in the middle.",
    },
  ],

  "terraform-cidrsubnet-calculator": [
    {
      mistake: "Passing the wanted prefix length as newbits",
      why: "newbits is added to the prefix you gave. From a /16, newbits 24 asks for a /40 and the error is about the extension being too large rather than about the argument meaning.",
      instead: "Subtract: for a /24 out of a /16, newbits is 8.",
    },
    {
      mistake: "Using different newbits for subnets off the same prefix",
      why: "netnum steps by a different size for each newbits value, so two calls that look unrelated produce overlapping ranges and the create fails.",
      instead: "Pick one newbits for the whole prefix and give each subnet a distinct netnum.",
    },
    {
      mistake: "Sizing subnets from the RFC address count",
      why: "AWS reserves five addresses in every subnet regardless of size, so a /28 gives 11 usable rather than 16.",
      instead: "Subtract five when planning, and remember /28 is the smallest subnet AWS will create.",
    },
  ],

  "terraform-import-block-generator": [
    {
      mistake: "Using the resource name as the import id",
      why: "The id is whatever the provider uses to identify the object. A security group takes sg-..., not the group name, and the failure comes back from the cloud API as not-found.",
      instead: "Check the Import section at the bottom of the provider's documentation page for that resource type.",
    },
    {
      mistake: "Writing one import block for a resource with for_each",
      why: "An import block targets a single instance, so an unindexed address refers to a resource that does not exist and the error does not mention the missing key.",
      instead: "Write one block per key, with to = aws_subnet.private[\"that-key\"].",
    },
    {
      mistake: "Reaching for terraform import instead",
      why: "It writes to state immediately with no plan to review, so a wrong id or a wrong address is discovered after the fact.",
      instead: "Use import blocks on 1.5 or later. plan shows exactly what would be imported before anything changes.",
    },
  ],

  "terraform-lock-file-viewer": [
    {
      mistake: "Gitignoring the lock file",
      why: "It is the record of which provider versions were actually used. Without it two people applying the same configuration can get different providers, and nothing shows why the results differ.",
      instead: "Commit it. Check that .gitignore says .terraform/ with a trailing slash rather than .terraform*.",
    },
    {
      mistake: "Running init on one OS and expecting CI to work",
      why: "init records h1 hashes only for the platform it ran on, so a Linux runner reading a Mac-written lock file fails the checksum. The error looks like a supply-chain warning.",
      instead: "Run terraform providers lock with a -platform flag for every platform you use, and commit the result.",
    },
    {
      mistake: "Deleting the lock file to fix a checksum error",
      why: "It removes the evidence and the pinning at once, so the next init silently selects whatever is newest and the problem comes back on the next machine.",
      instead: "Add the missing platform with terraform providers lock -platform=... instead.",
    },
  ],

  "terraform-variables-checker": [
    {
      mistake: "Running Terraform in CI without -input=false",
      why: "A missing required variable prompts on stdin instead of failing. The job produces the prompt and then hangs until the runner times out, with nothing in the log naming the variable.",
      instead: "Add -input=false to every plan and apply in automation. The run then fails immediately and says which variable is missing.",
    },
    {
      mistake: "Trusting an apply that warned about an undeclared variable",
      why: "The warning means a tfvars key matched no variable, so the value was thrown away and the default was used. The apply succeeds with configuration nobody intended.",
      instead: "Treat that warning as an error. It is almost always a typo in the key.",
    },
    {
      mistake: "Putting a sensitive value in a committed tfvars file",
      why: "sensitive = true only stops Terraform printing it. The file still holds the plaintext, and so does state.",
      instead: "Pass it as TF_VAR_name from your CI secret store, or read it from a secret manager with a data source.",
    },
  ],

  "tfvars-to-env-vars": [
    {
      mistake: "Exporting TF_VAR_ and finding it ignored",
      why: "Environment variables are the lowest-precedence source. A terraform.tfvars or an *.auto.tfvars in the working directory silently wins.",
      instead: "Check the directory for a tfvars file setting the same name. Use -var on the command line if you need to override everything.",
    },
    {
      mistake: "Writing HCL syntax into an environment variable",
      why: "A list or a map in an environment variable must be JSON. TF_VAR_tags='{env=\"prod\"}' fails as a type mismatch, which points at the declaration rather than the value.",
      instead: "Use JSON: TF_VAR_tags='{\"env\":\"prod\"}'.",
    },
    {
      mistake: "Uppercasing the variable name",
      why: "TF_VAR_REGION does not set var.region. On Windows the shell hides the difference, so the same script behaves differently across platforms.",
      instead: "Keep everything after TF_VAR_ identical to the variable name, character for character.",
    },
  ],

  "terraform-deprecation-checker": [
    {
      mistake: "Treating an unknown function error as a provider problem",
      why: "list() and map() were removed in 0.12, and the error names an unknown function. People go looking for a provider that supplies it.",
      instead: "Use the literal syntax: [\"a\", \"b\"] and { a = \"b\" }.",
    },
    {
      mistake: "Wrapping every expression in quotes and ${ }",
      why: "It works and it converts the result to a string, so a number or a list becomes text and the type error appears far from the cause.",
      instead: "Write the expression bare: region = var.region.",
    },
    {
      mistake: "Keeping template_file because it still works",
      why: "The template provider has no darwin_arm64 build, so the configuration cannot init at all on a recent Mac. The failure arrives with a new laptop, not with a change to the code.",
      instead: "Use the built-in templatefile(path, vars) function. No provider needed.",
    },
  ],

  "terraform-state-viewer": [
    {
      mistake: "Assuming sensitive keeps a value out of state",
      why: "sensitive affects terminal output only. The plaintext value is written to state regardless, so anybody who can read the file can read every generated secret.",
      instead: "Protect read access to state as tightly as the secrets themselves: encrypted backend, restricted bucket or workspace, and rotate anything that has been in a less protected copy.",
    },
    {
      mistake: "Removing a deposed entry from state to stop the errors",
      why: "The object still exists in the cloud. Removing it from state means Terraform stops trying to destroy it and stops knowing about it, so it is billed forever with nothing tracking it.",
      instead: "Find out why the delete is being refused. Dependencies and deletion protection are the usual causes.",
    },
    {
      mistake: "Splitting a large state by team",
      why: "Plan time follows the number of instances, and team boundaries do not match dependency boundaries, so you get the same slow plans plus cross-state references.",
      instead: "Split by lifecycle: things that change together stay together. Join them with data sources.",
    },
  ],

  "terraform-plan-json-viewer": [
    {
      mistake: "Archiving plan JSON as a build artifact",
      why: "The JSON is not redacted. Every sensitive value the plan touched is in it in plaintext, and build artifacts are usually readable by everyone with repository access.",
      instead: "Archive the human-readable plan output, which is redacted, or nothing at all. Treat any plan JSON already stored as leaked and rotate what it contained.",
    },
    {
      mistake: "Reading a replacement as an update",
      why: "delete and create together is a replacement. The object is destroyed and a new one created with a new id, so dependents change and any data on it goes.",
      instead: "Check replace_paths for the attribute forcing it, and decide whether that change is worth the replacement.",
    },
    {
      mistake: "Ignoring the resource_drift section",
      why: "Drift is reported separately from planned changes, so a plan can show no changes and still be about to overwrite something changed outside Terraform.",
      instead: "Read drift as well as changes. Bring deliberate console changes into the configuration, and use ignore_changes where another controller owns the field.",
    },
  ],

  "ecs-task-definition-analyzer": [
    {
      mistake: "Giving the task role permission to read the secrets in the definition",
      why: "The ECS agent resolves those secrets before the container starts, using the execution role. The task role is not involved and the task fails to start with a ResourceInitializationError.",
      instead: "Put secretsmanager:GetSecretValue and any KMS decrypt permission on the execution role.",
    },
    {
      mistake: "Choosing a Fargate memory that is not in the table for that CPU",
      why: "Only certain pairings exist. 256 CPU with 4096 MiB is rejected, and the error names the memory rather than the combination.",
      instead: "Check the pairing before registering. Raising the CPU is usually cheaper than the outage.",
    },
    {
      mistake: "Leaving the awslogs driver in its default blocking mode",
      why: "A CloudWatch Logs problem becomes an application outage, because the container blocks on writing to stdout.",
      instead: "Set \"mode\": \"non-blocking\" and a max-buffer-size in the log options.",
    },
  ],

  // --- AWS storage, serverless and tooling ---------------------------------

  "s3-lifecycle-policy-analyzer": [
    {
      mistake: "Expiring objects shortly after archiving them",
      why: "Each storage class has a minimum billable duration charged whether or not the object lives that long, so a 30 day stay in Glacier is billed as 90.",
      instead: "Either keep the object past the minimum, or skip the transition and expire straight from Standard.",
    },
    {
      mistake: "Adding an expiration rule to a versioned bucket and expecting the bill to fall",
      why: "Expiration writes a delete marker and keeps every previous version at full price.",
      instead: "Add NoncurrentVersionExpiration, and ExpiredObjectDeleteMarker to clean up what is left.",
    },
    {
      mistake: "Never adding a multipart cleanup rule",
      why: "Abandoned parts are stored and billed indefinitely and are invisible in every object listing.",
      instead: "Add one unfiltered rule with AbortIncompleteMultipartUpload set to 7 days, and run aws s3api list-multipart-uploads to see what is already there.",
    },
  ],

  "s3-presigned-url-decoder": [
    {
      mistake: "Signing a seven day URL from a Lambda or an EC2 instance",
      why: "Those credentials are temporary, so the URL stops working when the session behind it expires, typically within the hour, and X-Amz-Expires says nothing about it.",
      instead: "Sign with a credential that outlives the link, or accept the shorter life and re-sign on demand.",
    },
    {
      mistake: "Treating a presigned URL as a private link",
      why: "It is a bearer credential. It works from anywhere, for anyone, until it expires, and it ends up in browser history and proxy logs.",
      instead: "Sign for minutes, not days, and generate on demand rather than storing links.",
    },
    {
      mistake: "Trying to revoke a link that leaked",
      why: "There is no revoke call, so nothing you do to the URL matters.",
      instead: "Remove the signing principal's permission to the object, or rotate the credential. Both affect more than the one link, which is the point.",
    },
  ],

  "s3-bucket-policy-analyzer": [
    { mistake: "Using Principal * to make a bucket public", why: "It grants to everyone on the internet, including unauthenticated requests. Almost every S3 leak is this line.", instead: "Use a specific principal, or CloudFront with origin access control for public content." },
    { mistake: "Forgetting to deny plaintext requests", why: "Without a Deny on aws:SecureTransport false, the bucket accepts HTTP.", instead: "Add an explicit Deny with that condition." },
    { mistake: "Confusing the bucket ARN with the object ARN", why: "arn:aws:s3:::bucket covers bucket-level actions and arn:aws:s3:::bucket/* covers objects. ListBucket needs the first, GetObject the second.", instead: "List both, with the right actions on each." },
  ],

  "lambda-config-analyzer": [
    {
      mistake: "Setting memory as low as it will go to save money",
      why: "CPU scales with memory, so a CPU-bound function runs proportionally longer and can cost more at 128 MB than at 1024.",
      instead: "Measure at several settings. Billing is memory multiplied by duration, so the two often cancel out and the latency does not.",
    },
    {
      mistake: "Setting reserved concurrency to zero",
      why: "It throttles every invocation. It is how you disable a function, and it looks like a default.",
      instead: "Remove the setting entirely to use the shared pool.",
    },
    {
      mistake: "Putting a function in a VPC to reach a database, and losing every AWS API call",
      why: "A VPC-attached function has no route to the internet or to AWS endpoints without NAT or a VPC endpoint, and the symptom is a timeout rather than a network error.",
      instead: "Use private subnets with a NAT gateway, or add VPC endpoints. Gateway endpoints for S3 and DynamoDB are free.",
    },
  ],

  "sqs-visibility-timeout-calculator": [
    {
      mistake: "Setting the visibility timeout equal to the function timeout",
      why: "It leaves no margin, so a slow invocation releases the message while it is still being handled and a second consumer starts on it.",
      instead: "Use six times the function timeout, which is what AWS recommends for a Lambda event source mapping.",
    },
    {
      mistake: "Giving the dead letter queue the same retention as the source queue",
      why: "A message carries its original enqueue timestamp, so anything that failed for the full period is deleted on arrival.",
      instead: "Set the dead letter queue to fourteen days, always.",
    },
    {
      mistake: "Leaving ReceiveMessageWaitTimeSeconds at zero",
      why: "Short polling samples a subset of servers, so a receive can come back empty while the queue is not, and every empty receive is billed.",
      instead: "Set it to 20. It lowers both the cost and the latency.",
    },
  ],

  "eventbridge-pattern-tester": [
    {
      mistake: "Writing a pattern value as a plain string",
      why: "Every leaf in an event pattern is an array of alternatives, so a bare string matches nothing and the rule is created without complaint.",
      instead: "Wrap it: \"source\": [\"aws.s3\"].",
    },
    {
      mistake: "Expecting a pattern to match values that differ only in case",
      why: "Matching is exact. There is no case folding and no partial matching.",
      instead: "Use equals-ignore-case, or prefix and wildcard where the value is not under your control.",
    },
    {
      mistake: "Using two numeric filters to express a range",
      why: "Each leaf takes one list of alternatives, and two filters in the array are alternatives rather than requirements, so either one matching is enough.",
      instead: "Write both bounds in one filter: { \"numeric\": [\">=\", 100, \"<\", 200] }.",
    },
  ],

  "dynamodb-capacity-calculator": [
    {
      mistake: "Sizing capacity from the write rate alone",
      why: "Each global secondary index is charged as an extra write, so three indexes make every write cost four times what the table alone suggests.",
      instead: "Multiply by the number of indexes plus one, and project only the attributes each index needs.",
    },
    {
      mistake: "Provisioning a large amount of capacity and still being throttled",
      why: "Capacity is spread across partitions by partition key, and one partition serves at most 3,000 read units and 1,000 write units.",
      instead: "Check that the partition key spreads the load. A sequential key such as a timestamp sends everything to one partition.",
    },
    {
      mistake: "Using a Scan with a filter to find a few items",
      why: "The filter runs after the read, so you are charged for every item in the table.",
      instead: "Design a key or an index that supports a Query.",
    },
  ],

  "aws-resource-name-validator": [
    {
      mistake: "Using dots in an S3 bucket name to mirror a domain",
      why: "It is legal at creation and breaks TLS on the virtual-hosted URL, so the failure appears later and in a different tool.",
      instead: "Use hyphens. If the bucket serves a domain, put CloudFront in front of it.",
    },
    {
      mistake: "Putting a path in an IAM role name",
      why: "Path is a separate field, and the API rejects a slash in the name with an error that names neither.",
      instead: "Set Path and RoleName separately.",
    },
    {
      mistake: "Naming a CloudFormation stack with underscores",
      why: "Stack names take letters, numbers and hyphens only, and must start with a letter.",
      instead: "Replace underscores with hyphens.",
    },
  ],

  "aws-cli-profile-analyzer": [
    {
      mistake: "Copying a section between the config and credentials files",
      why: "The prefix rule is opposite between them, so the section is either invisible or looked up under a name including the word profile.",
      instead: "Use [profile name] in config and [name] in credentials.",
    },
    {
      mistake: "Debugging a profile that is being ignored",
      why: "AWS_PROFILE and AWS_ACCESS_KEY_ID in the environment override the files entirely and nothing reports it.",
      instead: "Run env | grep AWS_ and aws sts get-caller-identity before changing anything in the files.",
    },
    {
      mistake: "Setting role_arn without source_profile",
      why: "Assuming a role needs a starting credential to sign the call with, and there is nothing to use.",
      instead: "Add source_profile, or credential_source on an instance.",
    },
  ],

  // --- AWS identity and networking -----------------------------------------

  "iam-trust-policy-analyzer": [
    {
      mistake: "Trusting an account root to keep the grant narrow",
      why: "It delegates to the whole account, so any principal there whose IAM policy allows the call can assume the role.",
      instead: "Name the specific role or user ARN. It is still subject to that principal's own policy.",
    },
    {
      mistake: "Adding an OIDC provider with only an aud condition",
      why: "aud is the same value for every identity that provider serves, so the role is assumable by all of them, which for GitHub Actions means every repository on GitHub.",
      instead: "Add a condition on the sub claim, and check the exact format for your provider.",
    },
    {
      mistake: "Trusting an AWS service principal with no source condition",
      why: "The principal is shared by every customer of that service, so it can be pointed at your role from another account's resource.",
      instead: "Add aws:SourceAccount with your account id, and aws:SourceArn where you can be that specific.",
    },
  ],

  "aws-access-key-identifier": [
    {
      mistake: "Treating a leaked AKIA key as low risk because the repository is private",
      why: "Private repositories get cloned, forked and made public. A permanent key is compromised from the moment it is committed, and deleting the commit does not remove it from every clone.",
      instead: "Deactivate the key, check CloudTrail, then delete it. Treat it as used until you know otherwise.",
    },
    {
      mistake: "Deleting a leaked key immediately",
      why: "It stops the access and also removes the ability to attribute what the key did while it was out.",
      instead: "Deactivate first, which is instant and reversible, then investigate, then delete.",
    },
    {
      mistake: "Creating IAM user keys for a service",
      why: "They never expire, so somebody owns rotating them forever, and everything on EC2, ECS or Lambda already has a role that gives temporary credentials automatically.",
      instead: "Use the instance or task role. For CI, use an OIDC trust policy.",
    },
  ],

  "sts-assume-role-builder": [
    {
      mistake: "Raising DurationSeconds and finding it ignored",
      why: "If the credentials you are using came from an assumed role, this is chaining, and STS caps it at one hour without erroring.",
      instead: "Assume the second role from the original credentials rather than from the first role.",
    },
    {
      mistake: "Assuming that deleting a role kills its sessions",
      why: "Credentials already issued keep working until they expire. There is no revoke call.",
      instead: "Add a deny with a condition on aws:TokenIssueTime, and keep durations short.",
    },
    {
      mistake: "Using a generic session name",
      why: "CloudTrail then shows a stream of identical assumed-role identities with nothing to distinguish who or what was behind each.",
      instead: "Use an email address, a pipeline run id or a hostname.",
    },
  ],

  "kms-key-policy-analyzer": [
    {
      mistake: "Removing the Enable IAM User Permissions statement to tighten the policy",
      why: "It is what tells KMS to honour IAM policies for this key. Without it, IAM grants nothing and only the principals named here can use the key.",
      instead: "Leave it. Tighten access with IAM policies and conditions instead.",
    },
    {
      mistake: "Writing a key policy with no principal able to call kms:PutKeyPolicy",
      why: "Nobody can edit it afterwards, including AWS Support. The key becomes unmanageable and the data under it is at the mercy of a deletion nobody can prevent.",
      instead: "Always keep a durable administrator. The account root statement is the usual way.",
    },
    {
      mistake: "Auditing key access from the key policy alone",
      why: "Grants give principals use of the key without appearing there, and AWS services create them for you.",
      instead: "Run aws kms list-grants as well.",
    },
  ],

  "aws-security-group-analyzer": [
    {
      mistake: "Adding a security group to restrict access",
      why: "Groups only allow, and the result is the union of all of them. Attaching another can only widen what is reachable.",
      instead: "Remove or narrow the rule that is too broad, or use a network ACL for a deny.",
    },
    {
      mistake: "Allowing the whole private range because it is not public",
      why: "It covers every peered network and every VPN, present and future, so a peering added later silently widens the rule.",
      instead: "Use the VPC's own CIDR, or reference the source security group.",
    },
    {
      mistake: "Opening SSH to 0.0.0.0/0 temporarily",
      why: "It is found by scanners within minutes, and temporary rules are the ones that stay.",
      instead: "Use Session Manager, which needs no inbound rule at all.",
    },
  ],

  "aws-nacl-return-traffic-checker": [
    {
      mistake: "Adding an outbound rule for the service port",
      why: "The reply goes to the client's ephemeral port, not back out through 443, so the rule covers nothing and the connection still hangs.",
      instead: "Add an outbound allow for 1024-65535.",
    },
    {
      mistake: "Expecting an explicit deny to override an allow",
      why: "Network ACL rules stop at the first match in number order, so a deny only wins if it is reached first.",
      instead: "Renumber so the specific rules come first, and leave gaps of a hundred.",
    },
    {
      mistake: "Attaching a hand-made network ACL to a live subnet",
      why: "A custom ACL starts with nothing but the implicit deny, so every connection stops the moment it is attached.",
      instead: "Add the rules first, then associate the subnet.",
    },
  ],

  // --- Docker config, capacity and conversion ------------------------------

  "docker-logging-driver-generator": [
    {
      mistake: "Leaving json-file at its defaults",
      why: "There is no rotation. The logs grow until the Docker partition is full, at which point the daemon itself stops working rather than just that container.",
      instead: "Set max-size and max-file in /etc/docker/daemon.json so it applies to everything, then recreate the containers.",
    },
    {
      mistake: "Emptying a log file to reclaim disk",
      why: "The container holds the file open, so the space is not released until the process closes it or the container is removed.",
      instead: "Recreate the container, or restart the daemon after fixing the rotation settings.",
    },
    {
      mistake: "Setting the driver in daemon.json and expecting running containers to change",
      why: "The configuration is fixed when a container is created. Restarting changes nothing.",
      instead: "docker compose up -d --force-recreate, and verify with docker inspect.",
    },
  ],

  "dockerfile-nonroot-user-generator": [
    {
      mistake: "Writing USER appuser rather than USER 10001",
      why: "Kubernetes needs a number to enforce runAsNonRoot and rejects the pod when it sees a name. The name also fails on a base with no /etc/passwd.",
      instead: "Use the numeric form. Create the named user as well if it helps readability.",
    },
    {
      mistake: "Copying files before switching user",
      why: "They are owned by root, so the application cannot write where it needs to and fails at run time in a container that built cleanly.",
      instead: "Use COPY --chown=UID:GID rather than a RUN chown, which duplicates every file into a new layer.",
    },
    {
      mistake: "Putting the USER line near the top",
      why: "Everything below it runs as that user, so the package installs fail on permissions.",
      instead: "Put it after the installs and the copies, near the end.",
    },
  ],

  "oci-image-labels-generator": [
    {
      mistake: "Omitting org.opencontainers.image.source when publishing to GHCR",
      why: "The package is not linked to the repository, so it has no README, no source link, and does not follow the repository's visibility settings.",
      instead: "Set it to the repository URL exactly.",
    },
    {
      mistake: "Hard-coding the revision or the build date",
      why: "They are wrong from the second build on, and a wrong revision sends whoever is debugging to the wrong commit.",
      instead: "Pass them as build args and set the labels from those.",
    },
    {
      mistake: "Putting the build-arg labels near the top of the Dockerfile",
      why: "They change on every build, so every layer below them is rebuilt every time.",
      instead: "Put them last, after everything that should stay cached.",
    },
  ],

  "docker-hub-rate-limit-calculator": [
    {
      mistake: "Pulling anonymously from CI",
      why: "The limit is per source address, so a runner pool behind one NAT gateway shares it and one busy pipeline exhausts it for everybody.",
      instead: "Authenticate, even for public images. The limit then belongs to the account and roughly doubles.",
    },
    {
      mistake: "Counting only the images you actually download",
      why: "The limit counts manifest requests, so an image already on the node still costs a pull every time something checks it.",
      instead: "Pin by digest where you can, and use imagePullPolicy: IfNotPresent rather than Always.",
    },
    {
      mistake: "Treating 429s as flaky CI",
      why: "They clear after the window and come back under load, which looks exactly like flakiness and is a quota.",
      instead: "Check the rate limit headers on a pull before assuming the network is at fault.",
    },
  ],

  "docker-registry-storage-calculator": [
    {
      mistake: "Estimating registry storage as tags times image size",
      why: "Layers are shared by digest, so the shared base is stored once. The estimate can be an order of magnitude too high.",
      instead: "Count the base once and the changing layer per tag.",
    },
    {
      mistake: "Assuming deleted tags free space",
      why: "The blobs stay until garbage collection runs, which on the distribution registry needs a read-only maintenance window.",
      instead: "Schedule garbage collection, and check what a managed registry's lifecycle policy actually reclaims.",
    },
    {
      mistake: "Putting the source COPY above the dependency install",
      why: "Every source change invalidates the install layer, so every build stores a fresh copy of all the dependencies.",
      instead: "Copy the manifest files, install, then copy the source.",
    },
  ],

  "docker-build-context-analyzer": [
    {
      mistake: "Leaving .git out of .dockerignore",
      why: "The entire repository history is uploaded on every build and is never used. It is usually the largest thing in the context.",
      instead: "Add .git. It is the single highest-value line in that file.",
    },
    {
      mistake: "Blaming a slow build on the network or the registry",
      why: "The pause before the first instruction is the context upload, which happens locally and has nothing to do with either.",
      instead: "Read what the context actually contains before optimising anything else.",
    },
    {
      mistake: "Building from a subdirectory to shrink the context",
      why: "The context is the path you pass, not the Dockerfile's location, so this changes nothing.",
      instead: "Use .dockerignore, which is the only lever.",
    },
  ],

  "compose-to-docker-run": [
    {
      mistake: "Running the containers without creating a network",
      why: "The default bridge provides no DNS, so a service referring to another by name gets a resolution failure that looks like the other container is down.",
      instead: "docker network create, then --network on every container.",
    },
    {
      mistake: "Expecting depends_on ordering to carry across",
      why: "There is no flag for it. Running the commands in order reproduces the short form, and nothing reproduces a health condition.",
      instead: "Run them in order, and make the application retry its connections.",
    },
    {
      mistake: "Copying relative volume paths straight across",
      why: "Compose resolves them against the compose file; docker run resolves them against your shell's directory, and -v creates the missing path rather than failing.",
      instead: "Make them absolute before running the commands.",
    },
  ],

  "compose-version-migrator": [
    {
      mistake: "Keeping the version key to be safe",
      why: "It selects nothing and produces a warning on every command, which is how teams learn to ignore Compose's warnings.",
      instead: "Delete it. Nothing else changes.",
    },
    {
      mistake: "Using the short depends_on and expecting readiness",
      why: "It waits for the container to start, not for the service to accept connections, so the dependent starts too early and exits.",
      instead: "Use the long form with condition: service_healthy, and give the dependency a healthcheck.",
    },
    {
      mistake: "Setting replicas under deploy without Swarm",
      why: "docker compose up ignores it silently, so the file says three and one runs.",
      instead: "Use --scale on the command line, or accept one. deploy.resources is the only subkey Compose honours.",
    },
  ],

  "compose-network-viewer": [
    {
      mistake: "Assuming a service is private because its port is not published",
      why: "Publishing is about the host. Every other container on the same network reaches it on any port it listens on.",
      instead: "Put it on a separate network that only its consumers join.",
    },
    {
      mistake: "Using expose to restrict access",
      why: "It is documentation. It neither opens a port on the host nor limits what containers can reach.",
      instead: "Use networks for isolation and ports for host access.",
    },
    {
      mistake: "Publishing a database port with no host address",
      why: "It binds every interface and reaches past the host firewall, so on a public host it is a database on the internet.",
      instead: "Write \"127.0.0.1:5432:5432\".",
    },
  ],

  "docker-command-explainer": [
    {
      mistake: "Mounting the Docker socket read-only and calling it safe",
      why: "It is a socket, not a file. Read-only does not stop a write, and a write is an API call that can start a privileged container.",
      instead: "Use a socket proxy that allows only the specific API calls needed.",
    },
    {
      mistake: "Using --privileged to fix a permissions error",
      why: "It grants every capability and disables the security profiles, when the problem is usually one capability or one device.",
      instead: "Find the specific need with --cap-add or --device, and start from --cap-drop=ALL.",
    },
    {
      mistake: "Putting a docker flag after the image name",
      why: "Everything after the image is passed to the container's process, so the flag never reaches Docker and appears to be ignored.",
      instead: "Put every docker flag before the image name.",
    },
  ],

  // --- Docker build, registry and ops --------------------------------------

  "buildkit-cache-mount-generator": [
    {
      mistake: "Adding an apt cache mount without removing docker-clean",
      why: "The base image deletes the downloaded packages after every install, so the mount holds nothing and every build downloads the same .debs again. Nothing reports it.",
      instead: "Remove /etc/apt/apt.conf.d/docker-clean and set Keep-Downloaded-Packages first.",
    },
    {
      mistake: "Measuring the speed-up locally and expecting it in CI",
      why: "The cache lives in the builder. An ephemeral runner has no builder from last time, so it starts cold on every job.",
      instead: "Use a persistent builder, or export the cache with --cache-to and --cache-from.",
    },
    {
      mistake: "Leaving --no-cache-dir on the install command",
      why: "That flag exists to keep the cache out of the layer. With a mount it just prevents anything being cached at all.",
      instead: "Remove it when you add the mount. The two are solving the same problem in opposite ways.",
    },
  ],

  "buildkit-secret-mount-generator": [
    {
      mistake: "Passing a token as a build ARG",
      why: "The value is recorded in the image metadata and docker history shows it to anybody who can pull the image. Removing the file it wrote changes nothing.",
      instead: "Use RUN --mount=type=secret and pass it with --secret at build time.",
    },
    {
      mistake: "Fixing the Dockerfile and not rotating the credential",
      why: "Images already pushed still carry the value in their history. The fix protects future builds only.",
      instead: "Rotate first, then rebuild. Treat anything already published as leaked.",
    },
    {
      mistake: "Writing the mounted secret to a file so a later step can use it",
      why: "That file is in the layer, which is exactly what the mount was avoiding.",
      instead: "Do the work that needs the credential inside the same RUN.",
    },
  ],

  "dockerignore-pattern-tester": [
    {
      mistake: "Copying a .gitignore across unchanged",
      why: "A single star does not cross a slash in .dockerignore, so patterns that matched at any depth in git now match only at the top level, and files you expected to be excluded are uploaded.",
      instead: "Prefix them with **/ where you meant any depth.",
    },
    {
      mistake: "Using brace expansion",
      why: "Docker matches the braces literally. The pattern excludes nothing and looks correct in every other context.",
      instead: "Write one line per alternative.",
    },
    {
      mistake: "Putting a negation above the exclusion it undoes",
      why: "The last matching pattern wins, so a negation only does work when an exclusion above it matched the same path.",
      instead: "Order it exclusion first, negation second.",
    },
  ],

  "docker-manifest-viewer": [
    {
      mistake: "Treating unknown/unknown entries as corruption",
      why: "They are BuildKit attestations. Time goes into investigating a registry problem that does not exist.",
      instead: "Filter on the platform. Use --provenance=false if a downstream tool cannot skip them.",
    },
    {
      mistake: "Pinning a deployment to a per-platform digest",
      why: "It locks the deployment to one architecture, so the same manifest fails on a differently shaped node.",
      instead: "Pin the index digest, which keeps the platform selection.",
    },
    {
      mistake: "Comparing the manifest size to docker images",
      why: "One is compressed and transferred, the other extracted and on disk. They are measuring different things.",
      instead: "Use the manifest total for pull time and cost, and the extracted size for disk planning.",
    },
  ],

  "docker-image-config-viewer": [
    {
      mistake: "Putting a credential in an ENV because the image is private",
      why: "Private means fewer people can pull it, not none. Everybody who can pull can read the config, and the value is also in every container's environment.",
      instead: "Pass it at run time, or use a build secret mount if it is only needed during the build.",
    },
    {
      mistake: "Comparing diff_ids to the manifest's layer digests",
      why: "One is uncompressed and the other compressed, so they never match. It looks exactly like a tampered image.",
      instead: "Compare diff_ids with diff_ids and manifest digests with manifest digests.",
    },
    {
      mistake: "Leaving User unset because the app does not need root",
      why: "An unset User is root. The container runs as root whether or not the application wants to.",
      instead: "Add a USER instruction after the steps that need write access to system paths.",
    },
  ],

  "docker-registry-token-decoder": [
    {
      mistake: "Re-checking credentials after a failed pull",
      why: "A 401 is authentication and a 403 is scope. If a token was issued at all, the credentials worked and the problem is what it grants.",
      instead: "Decode it and compare the access claims against the repository you are pulling.",
    },
    {
      mistake: "Pulling public images anonymously in CI",
      why: "The anonymous rate limit is counted per source IP, so a shared runner pool exhausts it collectively and pulls start failing for everybody.",
      instead: "Authenticate even for public images. The limit is then per account and much higher.",
    },
    {
      mistake: "Pasting a token into an issue to ask for help",
      why: "It is a working credential until it expires, and issue trackers keep history and send email.",
      instead: "Paste the decoded claims instead. Nothing in them is secret.",
    },
  ],

  "docker-healthcheck-generator": [
    {
      mistake: "Expecting an unhealthy container to be restarted",
      why: "Plain Docker records the state and does nothing. A restart policy only reacts to the process exiting, and an unhealthy container has not exited.",
      instead: "Use the state for visibility and for Compose's depends_on. Anything that acts on it has to be Swarm, an orchestrator or a watcher you run.",
    },
    {
      mistake: "Leaving the start period at zero",
      why: "Failures while the application is still booting count against the retries, so a slow starter is marked unhealthy before it has ever been ready.",
      instead: "Set --start-period comfortably longer than the slowest cold start.",
    },
    {
      mistake: "Using curl in a check on a distroless or Alpine base",
      why: "The binary is not there. The check exits 127, which counts as a failure, so the container is permanently unhealthy.",
      instead: "Use the language runtime already in the image, or copy in a small static health binary.",
    },
  ],

  "docker-network-subnet-calculator": [
    {
      mistake: "Assuming the address pool is effectively unlimited",
      why: "It is 31 networks, and compose projects consume them one each. The failure appears as an error that reads like a bug rather than a limit.",
      instead: "Set default-address-pools with a larger base and a smaller size before you need it.",
    },
    {
      mistake: "Editing default-address-pools and restarting, then finding nothing changed",
      why: "The setting applies to networks created afterwards. Existing networks keep their subnets.",
      instead: "Recreate the affected networks. For docker0 specifically, use bip instead.",
    },
    {
      mistake: "Stopping containers instead of bringing the project down",
      why: "The network stays allocated and keeps counting against the pool, invisibly.",
      instead: "Use docker compose down, and docker network prune periodically.",
    },
  ],

  "docker-history-analyzer": [
    {
      mistake: "Adding a cleanup RUN to shrink an image",
      why: "The files are already in an earlier layer. The cleanup adds a layer recording deletions and changes the download size not at all.",
      instead: "Do the install and the cleanup in one RUN joined with &&, or use a multi-stage build.",
    },
    {
      mistake: "Reading <missing> as a problem",
      why: "It is what every pulled image looks like below the top layer, because parent ids are not transferred by a pull.",
      instead: "Ignore it. Build locally if you need the intermediate ids for something.",
    },
    {
      mistake: "Comparing history sizes to the registry's numbers",
      why: "History is extracted size and the registry reports compressed blobs. They measure different things.",
      instead: "Use history for disk and the manifest for pull time.",
    },
  ],

  "docker-run-to-compose": [
    {
      mistake: "Carrying -it and --rm into the compose file",
      why: "They describe the invocation. --rm has no equivalent, and stdin_open with tty on an ordinary service is noise that occasionally changes behaviour.",
      instead: "Drop them. Use docker compose up -d to detach.",
    },
    {
      mistake: "Leaving the service with no restart policy",
      why: "docker run defaults to no restart, so a compose service converted verbatim stays down after any exit or reboot.",
      instead: "Add restart: unless-stopped unless it really is a one-off.",
    },
    {
      mistake: "Pasting -e values straight into the file",
      why: "A value that lived in shell history is now committed and shared with everyone who has the repository.",
      instead: "Use environment: ['API_KEY=${API_KEY}'] with a gitignored .env, or env_file.",
    },
  ],

  // --- Docker runtime ------------------------------------------------------

  "docker-cmd-entrypoint-tester": [
    {
      mistake: "Using shell form for a long-running service",
      why: "PID 1 becomes /bin/sh, which does not forward SIGTERM. Every stop waits the full grace period and ends in SIGKILL, so no shutdown handler ever runs.",
      instead: "Use exec form: ENTRYPOINT [\"/app/server\"]. If a shell is genuinely needed, exec through it so your process replaces the shell.",
    },
    {
      mistake: "Pairing a shell-form ENTRYPOINT with a CMD",
      why: "CMD is only appended to an exec-form ENTRYPOINT. In shell form it is discarded, so the defaults you wrote are never used and nobody is told.",
      instead: "Put the ENTRYPOINT in exec form, then CMD becomes its default arguments as intended.",
    },
    {
      mistake: "Putting flags that must always apply in the CMD",
      why: "Any argument on docker run replaces the whole CMD, so all the defaults disappear at once.",
      instead: "Keep required flags in the ENTRYPOINT and use CMD only for things a caller should be able to change.",
    },
  ],

  "docker-port-mapping-tester": [
    {
      mistake: "Publishing a database with -p 5432:5432 on a public host",
      why: "It binds every interface and Docker's rules are consulted before the host firewall's, so the port is reachable from the internet even with a default-deny policy.",
      instead: "Bind it: -p 127.0.0.1:5432:5432. If it must be reachable, put the restriction in the DOCKER-USER chain.",
    },
    {
      mistake: "Writing -p 80 and expecting port 80 on the host",
      why: "A single number is the container port. Docker assigns a random host port, which changes on every run.",
      instead: "Write 80:80.",
    },
    {
      mistake: "Relying on EXPOSE to publish a port",
      why: "EXPOSE is documentation. It opens nothing, so the container is not reachable until something passes -p or -P.",
      instead: "Publish with -p, and keep EXPOSE for describing the image.",
    },
  ],

  "docker-volume-mount-converter": [
    {
      mistake: "Using -v for a bind mount in a script",
      why: "A typo in the host path creates an empty root-owned directory rather than failing, so the container starts against no data and looks healthy.",
      instead: "Use --mount type=bind. It errors on a missing source, which is what you want from automation.",
    },
    {
      mistake: "Writing -v /var/lib/data with no source",
      why: "That is an anonymous volume with a random name. It survives the container, nothing references it, and it is invisible until docker system df shows the size.",
      instead: "Name it: -v myapp-data:/var/lib/data.",
    },
    {
      mistake: "Assuming a relative path means the same thing everywhere",
      why: "docker run resolves it against your shell's directory, --mount rejects it, and Compose resolves it against the compose file's directory.",
      instead: "Use absolute paths in anything scripted.",
    },
  ],

  "docker-restart-policy-simulator": [
    {
      mistake: "Using always when you mean unless-stopped",
      why: "always brings the container back after a reboot even if you stopped it deliberately, which is the opposite of what stopping it meant.",
      instead: "Use unless-stopped for anything you might want to stop by hand.",
    },
    {
      mistake: "Assuming the backoff will slow down a crash loop",
      why: "The counter resets after ten seconds of uptime, so a container that runs for twelve seconds and dies restarts every twelve seconds at full speed forever.",
      instead: "Fix the crash. If it must be bounded, use on-failure:N, which counts regardless of uptime.",
    },
    {
      mistake: "Expecting a restart policy to handle a hung process",
      why: "It only reacts to the process exiting. A deadlocked container never exits, so it is never restarted.",
      instead: "Add a HEALTHCHECK for visibility, and something that acts on it if a restart is what you need.",
    },
  ],

  "docker-exit-code-reference": [
    {
      mistake: "Treating every 137 as an out-of-memory problem",
      why: "It is SIGKILL, which is also what docker stop sends after the grace period. Raising the memory limit for a shutdown problem changes nothing.",
      instead: "Check docker inspect --format '{{.State.OOMKilled}}' first. False means the process is ignoring SIGTERM.",
    },
    {
      mistake: "Looking in the container logs after a 125",
      why: "No container was created, so there are no logs. The error is on the output of the run command itself.",
      instead: "Read the command's own output. It names the flag or the conflict.",
    },
    {
      mistake: "Reading 126 as a missing file",
      why: "The file was found. It could not be executed, which is usually a missing execute bit, Windows line endings, or a shebang naming an interpreter the image does not have.",
      instead: "chmod +x in the Dockerfile, check the line endings, and confirm the interpreter exists.",
    },
  ],

  "docker-cpu-limit-converter": [
    {
      mistake: "Using --cpu-shares as a limit",
      why: "It is a relative weight that only applies under contention. On an idle host the container uses everything, so the limit you thought you set does not exist.",
      instead: "Use --cpus for a ceiling. Keep shares for expressing priority between containers that genuinely compete.",
    },
    {
      mistake: "Raising the CPU limit to fix latency spikes",
      why: "If the cause is quota throttling on a bursty workload, more quota helps only until the burst grows. The stall is caused by the window, not by the total.",
      instead: "Check nr_throttled in cpu.stat first. A shorter --cpu-period reduces the size of each stall.",
    },
    {
      mistake: "Leaving thread pools at their defaults in a limited container",
      why: "Most runtimes read the host's core count, so a one-CPU container starts as many workers as the host has cores and they all contend for one core's quota.",
      instead: "Set GOMAXPROCS, UV_THREADPOOL_SIZE and equivalent limits explicitly from the container's CPU limit.",
    },
  ],

  "docker-memory-limit-calculator": [
    {
      mistake: "Setting -m without --memory-swap",
      why: "The container gets twice the limit including swap, so it degrades into swap rather than failing. A slow service is much harder to diagnose than a crashed one.",
      instead: "Set --memory-swap equal to --memory. Hitting the limit then produces an immediate, obvious OOM kill.",
    },
    {
      mistake: "Not telling the runtime what the limit is",
      why: "A JVM or a Node process that sizes its heap from the host's memory will exceed a container limit and be killed, while its own numbers look reasonable.",
      instead: "Set -XX:MaxRAMPercentage or --max-old-space-size from the container limit, leaving headroom for everything outside the heap.",
    },
    {
      mistake: "Reading 512m as 512 megabytes",
      why: "Docker's suffixes are binary, so it is 536,870,912 bytes. Translating to a Kubernetes manifest as 512M silently shrinks it.",
      instead: "Use Mi and Gi in Kubernetes to mean the same thing.",
    },
  ],

  "compose-variable-interpolation-tester": [
    {
      mistake: "Relying on a variable being set without a default or a required marker",
      why: "Compose warns and substitutes an empty string, so the failure appears somewhere else and the warning is off-screen by then.",
      instead: "Use ${VAR:-default} where a default makes sense and ${VAR:?message} where it does not.",
    },
    {
      mistake: "Using ${VAR-default} and finding the default ignored",
      why: "Without the colon the default applies only when the variable is unset. An .env line reading VAR= sets it to empty, which counts as set.",
      instead: "Use ${VAR:-default}, which treats empty and unset the same.",
    },
    {
      mistake: "Expecting .env to populate the container's environment",
      why: "It fills in ${ } in the compose file. Nothing from it reaches the container on its own.",
      instead: "Add the variable under environment: or point env_file: at the file.",
    },
  ],

  "docker-env-precedence-tester": [
    {
      mistake: "Exporting a variable in your shell and expecting the container to see it",
      why: "Containers do not inherit the shell's environment. Compose reads it only for interpolating the compose file.",
      instead: "Pass it explicitly with a bare key: environment: [API_KEY].",
    },
    {
      mistake: "Putting a value in a shared env_file to override a service's environment:",
      why: "environment: is more specific, so it always wins. The env_file value is simply ignored.",
      instead: "Remove it from whichever place should not own it, so there is one source to check.",
    },
    {
      mistake: "Putting a credential in a Dockerfile ENV",
      why: "It is baked into the image metadata and readable with docker history by anybody who can pull the image.",
      instead: "Pass it at run time, and use a build secret mount if it is needed during the build.",
    },
  ],

  "compose-override-merge-previewer": [
    {
      mistake: "Writing an override to stop publishing a port",
      why: "ports is appended, so the result publishes both. There is no syntax for removing an entry.",
      instead: "Take the port out of the base file and add it in the overrides that want it.",
    },
    {
      mistake: "Expecting command to append like ports does",
      why: "command, entrypoint and healthcheck are replaced entirely, even though they are written as lists.",
      instead: "Write the whole command in the override. Nothing from the base carries over.",
    },
    {
      mistake: "Keeping override files in a subdirectory",
      why: "Relative paths resolve against the first file's directory, so a build context written relative to the override points somewhere that does not exist.",
      instead: "Keep them beside the base file, use absolute paths, or pass --project-directory.",
    },
  ],

  // --- Docker structure ----------------------------------------------------

  "dockerfile-multi-stage-analyzer": [
    {
      mistake: "Debugging a misspelled stage name as a registry problem",
      why: "Docker reads an unrecognised --from target as an image reference, so the error is a failed pull. The credentials are fine and the stage name is wrong.",
      instead: "Check the --from target against the AS aliases in the file before touching anything to do with the registry.",
    },
    {
      mistake: "Assuming a discarded stage makes a build secret safe",
      why: "The value is genuinely absent from the final image and genuinely present in the build cache layer, and --target on that stage produces a runnable image containing it.",
      instead: "Use RUN --mount=type=secret. It keeps the value out of every layer rather than relying on the layer being thrown away.",
    },
    {
      mistake: "Deleting an unused stage without checking CI",
      why: "A stage nothing copies from may still be the --target of a test or lint job, which no part of the Dockerfile records.",
      instead: "Grep the pipeline for --target before deleting, and leave a comment on any stage that exists only for CI.",
    },
  ],

  "dockerignore-validator": [
    {
      mistake: "Carrying a .gitignore across unchanged",
      why: "The leading-slash anchor stops meaning anything, and negations start working where git ignored them, so the file quietly sends or withholds different things than it reads like.",
      instead: "Write .dockerignore for the build context. Keep it short, since a build needs far less than a checkout.",
    },
    {
      mistake: "Putting a negation above the exclusion it undoes",
      why: "Last match wins, so a negation only does work when an exclusion above it matched the same path. Above it, the line does nothing at all.",
      instead: "Order it exclusion first, negation second, and read the file top to bottom as a sequence rather than a set.",
    },
    {
      mistake: "Leaving .git out of the file",
      why: "The whole history uploads to the daemon on every build, before the first instruction runs, which reads as a slow build rather than a large context.",
      instead: "Add .git as the first line.",
    },
  ],

  // --- Terraform -----------------------------------------------------------

  "hcl-to-json-converter": [
    {
      mistake: "Converting a hand-written module to JSON to make it machine-editable",
      why: "Every expression becomes a string, so the file gets harder to read and no easier to edit correctly. The information about which strings are expressions is gone.",
      instead: "Keep HCL for anything a human maintains. Use JSON syntax only for files a program generates from scratch.",
    },
    {
      mistake: "Naming the output .tf",
      why: "Terraform picks the parser from the extension, so JSON in a .tf file is a syntax error rather than an alternative syntax.",
      instead: "Name it .tf.json.",
    },
    {
      mistake: "Assuming a round trip is safe",
      why: "HCL to JSON and back cannot recover which strings were expressions, so a bare reference and a literal string containing the same text collapse into one representation.",
      instead: "Treat the conversion as one-way. Keep the HCL as the source of truth.",
    },
  ],

  "terraform-module-source-validator": [
    {
      mistake: "Writing version alongside a git source",
      why: "version is registry-only. Terraform errors, and the reflex fix is deleting the version line, which leaves the module tracking a branch with no pin at all.",
      instead: "Pin in the source: append ?ref=v1.2.3 for a tag, or a full commit sha for something that cannot move.",
    },
    {
      mistake: "Assuming the lock file pins modules",
      why: ".terraform.lock.hcl records providers only. Two inits weeks apart can fetch different module code with nothing in version control to show it.",
      instead: "Add a version constraint on every registry module and a ref on every git module. There is no lock file to fall back on.",
    },
    {
      mistake: "Interpolating the source address",
      why: "source is resolved before variables exist, so it must be a literal. The error Terraform gives names variables rather than the source line, which sends people looking in the wrong place.",
      instead: "Use separate module blocks with count or for_each rather than one dynamic source.",
    },
  ],

  "terraform-backend-config-decoder": [
    {
      mistake: "Interpolating a value in the backend block",
      why: "The backend is initialised before variables, locals and data sources exist. This is not an ordering problem with a fix, the expression language is simply unavailable at that point.",
      instead: "Use partial configuration: omit the value and pass -backend-config at init, or a per-environment backend config file.",
    },
    {
      mistake: "Configuring S3 state with no lock",
      why: "Two concurrent applies both read the same state and the second overwrites the first, leaving state that does not describe reality. Nothing reports it at the time.",
      instead: "Set use_lockfile = true, or dynamodb_table on older setups. Not optional once more than one person or pipeline runs apply.",
    },
    {
      mistake: "Assuming sensitive keeps a value out of state",
      why: "sensitive controls terminal output only. The plaintext value is written to state regardless, so anyone who can read state can read every secret.",
      instead: "Restrict read access to state as tightly as you would to the secrets themselves, and enable encryption at rest.",
    },
  ],

  "terraform-naming-convention-validator": [
    {
      mistake: "Using a hyphen in a resource name",
      why: "The label accepts it and a reference cannot: aws_instance.my-server.id parses as a subtraction. The resource can be declared and never used, and the error appears in a different file from the cause.",
      instead: "Use lower_snake_case. This is a correctness rule, not a style one.",
    },
    {
      mistake: "Naming a resource after its own type",
      why: "aws_s3_bucket.bucket puts the word twice in every reference, plan line and error message, and carries no information about which bucket this is.",
      instead: "Name what distinguishes the instance, or main if there is only one.",
    },
    {
      mistake: "Hand-numbering copies of a resource",
      why: "web_1 through web_3 is the shape that becomes for_each later, and that refactor moves every resource in state. It gets more expensive the longer it is left.",
      instead: "Use for_each with a map keyed by something meaningful. Keys survive additions and removals; count indices renumber.",
    },
  ],

  "url-encoder-decoder": [
    {
      mistake: "Using encodeURI on a query parameter value",
      why: "encodeURI preserves & and / so the URL keeps its structure. A value containing either therefore ADDS structure: one parameter becomes two, or a path segment appears. Nothing errors and the request succeeds meaning something else.",
      instead: "encodeURIComponent for any single value. encodeURI only for a whole URL you assembled yourself.",
    },
    {
      mistake: "Assuming encodeURIComponent is RFC 3986 compliant",
      why: "It leaves ! ' ( ) * unescaped. That is fine until a receiver canonicalises the URL or a signature is computed over it, and AWS SigV4 and OAuth 1.0 both do. The failure reports a credentials error, not an encoding one.",
      instead: "Escape those five yourself when signing. The strict form on this page shows the result.",
    },
    {
      mistake: "Expecting decodeURIComponent to turn + into a space",
      why: "It does not. Plus means space only in form-encoded bodies; in a path or fragment it is a literal plus. So the same string decodes differently depending on where it came from.",
      instead: "Encode space as %20 and a literal plus as %2B. Both are unambiguous everywhere.",
    },
  ],

  "html-entity-encoder-decoder": [
    {
      mistake: "Replacing the ampersand last",
      why: "Escaping < to &lt; and then escaping & turns it into &amp;lt;. Any input without an ampersand looks correct, which is most test input, so this ships.",
      instead: "Replace & first, then the other four.",
    },
    {
      mistake: "Converting every non-ASCII character to a named entity",
      why: "That was a workaround for legacy document encodings. In UTF-8 it makes the markup larger, harder to read and harder to search, and buys nothing.",
      instead: "Escape the five that matter, declare UTF-8, and write everything else as itself.",
    },
    {
      mistake: "Treating HTML escaping as universal",
      why: "The five escapes are safe for element content and quoted attributes only. Inside a script block, inside CSS, or in an href where a javascript: scheme is the risk, they do nothing. This is the classic XSS.",
      instead: "Escape for the context. Use a template engine that tracks context rather than escaping by hand.",
    },
  ],

  "hex-encoder-decoder": [
    {
      mistake: "Assuming the hex length matches the character count",
      why: "UTF-8 is variable width: accented Latin is two bytes, most CJK three, emoji four or more. A field with a byte limit rejects input that looks well within a character limit.",
      instead: "Count bytes when the limit is in bytes. This page shows both.",
    },
    {
      mistake: "Padding an odd number of hex digits",
      why: "Some decoders pad the front and some the back, and the two produce completely different bytes. Neither is a safe guess.",
      instead: "Find the missing digit. A dropped leading zero from a formatter is the usual cause.",
    },
    {
      mistake: "Copying the text column of a binary dump",
      why: "If the bytes contain control characters the text is a rendering, not a value, and it will not round-trip.",
      instead: "Use the hex, or base64 if you need to move the bytes around as text.",
    },
  ],

  "base32-encoder-decoder": [
    {
      mistake: "Assuming there is one base32 alphabet",
      why: "RFC 4648 and Crockford overlap enough that a string can be valid in both and decode to different bytes, with nothing in the string to say which produced it.",
      instead: "Find out from the source. TOTP secrets and DNS records are RFC 4648; Crockford appears in identifiers meant to be read aloud.",
    },
    {
      mistake: "Rejecting an unpadded string as invalid",
      why: "RFC 4648 requires padding unless the specification using base32 says otherwise, and TOTP secrets and many identifier schemes drop it. A strict decoder refuses input that is perfectly correct for its format.",
      instead: "Accept unpadded input and pad it yourself before decoding, or use a decoder that tolerates it.",
    },
    {
      mistake: "Choosing base32 over base64 without a reason",
      why: "It is about 60% larger for the same data. The size is the cost of surviving case folding, hand transcription and DNS labels.",
      instead: "If the value never leaves a machine, use base64. If a human types it or DNS carries it, base32 earns the extra bytes.",
    },
  ],

  "string-escape-converter": [
    {
      mistake: "Escaping a shell single quote with a backslash",
      why: "Inside single quotes the shell protects everything including backslashes, so there is no escape sequence for a quote. The naive form produces a command that runs something other than intended, which is command injection.",
      instead: "End the quoted run, emit an escaped quote, start a new one. Better, pass an argument array and use no shell at all.",
    },
    {
      mistake: "Treating quote doubling as SQL injection defence",
      why: "It is correct string syntax and not a defence. It depends on the connection character set, the server mode, and being right everywhere rather than almost everywhere.",
      instead: "Use a parameterised query. The value then never becomes part of the statement.",
    },
    {
      mistake: "Splitting CSV on newlines before parsing quotes",
      why: "A quoted field may contain a literal line break, which is legal. Line-first parsers cut the record in half.",
      instead: "Use a real CSV parser, or avoid embedded newlines when producing CSV for an unknown consumer.",
    },
  ],

  "punycode-converter": [
    {
      mistake: "Checking the length of the Unicode form",
      why: "The 63-byte label limit and the 253-byte name limit apply to the punycode form, and punycode often more than doubles non-ASCII text. A name that looks short can be too long.",
      instead: "Measure the encoded form. This page shows both lengths against their limits.",
    },
    {
      mistake: "Flagging every internationalised domain as suspicious",
      why: "A name entirely in one script is exactly what IDN is for. A check that warns on all of them is noise and gets switched off, taking the real signal with it.",
      instead: "Flag MIXED scripts within a single label. That is the homograph pattern and it has no legitimate use.",
    },
    {
      mistake: "Assuming a working IDN domain means a working IDN mailbox",
      why: "IDNA covers the domain part. A non-ASCII local part needs SMTPUTF8 at every hop, and a server without it rejects the address rather than encoding it.",
      instead: "Test the mailbox separately from the domain.",
    },
  ],

  "hash-identifier": [
    {
      mistake: "Treating a digest length as an identification",
      why: "Four common algorithms produce 32 bytes and are not interchangeable. Naming one is picking the most popular and hoping.",
      instead: "Get the algorithm from the source: a published checksum states it, and a database column has it in the code that wrote it.",
    },
    {
      mistake: "Looking for a way to decode a hash",
      why: "A digest is a fixed size regardless of input, so information is destroyed by construction. Decoder sites run a precomputed table of common inputs, which works for weak passwords and never for a long random string.",
      instead: "If a leaked digest is unsalted and the input was low-entropy, treat it as disclosed. Otherwise the lookup approach does not apply.",
    },
    {
      mistake: "Treating MD5 as urgent everywhere it appears",
      why: "Broken means collision resistance: an attacker can produce two inputs with one digest. That destroys signatures and does not affect detecting accidental file corruption.",
      instead: "Migrate signatures and integrity claims. A non-adversarial checksum is not worth a migration on its own.",
    },
  ],

  "password-hash-inspector": [
    {
      mistake: "Reading bcrypt cost as a linear number",
      why: "It is a power of two. Cost 10 is 1,024 iterations and cost 12 is 4,096, so the gap is four times the attacker cost rather than twenty percent.",
      instead: "Measure on your own hardware and target roughly 250ms per verification. Twelve is a reasonable floor.",
    },
    {
      mistake: "Pre-hashing to hex before bcrypt",
      why: "bcrypt truncates at 72 BYTES with no error. A SHA-512 hex digest is 128 characters, so half the entropy is silently discarded and two different passwords can verify identically.",
      instead: "Pre-hash to base64, which fits, or use Argon2id, which has no cap.",
    },
    {
      mistake: "Raising Argon2 iterations instead of memory",
      why: "Iterations scale the attacker cost linearly. Memory scales the hardware they need to parallelise, which is the expensive constraint. High t with low m costs you latency and them very little.",
      instead: "Raise memory first. Use Argon2id rather than Argon2i for password storage.",
    },
  ],

  "mcp-server-config-generator": [
    {
      mistake: "Using a relative path because it works in your shell",
      why: "The client spawns the process from the application directory or your home folder, never from where the config file lives. `./build/index.js` resolves against a directory you have never looked at.",
      instead: "Absolute paths, or a PATH command such as `npx` with an absolute script argument.",
    },
    {
      mistake: "Relying on PATH additions from .zshrc or .bashrc",
      why: "Those apply to interactive shells. An app launched from a dock or start menu is not one, so nvm's node, pyenv's python and every exported variable are simply absent.",
      instead: "Name each variable in the `env` block, and point at an interpreter by absolute path rather than trusting a version-manager shim.",
    },
    {
      mistake: "Pasting a real token into `env`",
      why: "A project `.mcp.json` is committed by definition, a desktop config is picked up by settings sync, and both get pasted into issue reports. The token is disclosed by all three routes.",
      instead: "Reference it: `${VAR}` from the environment, or `${input:name}` with an inputs entry in VS Code. Rotate anything already committed.",
    },
  ],

  "mcp-server-config-validator": [
    {
      mistake: "Putting the servers under the wrong key",
      why: "Claude Desktop and `.mcp.json` read `mcpServers`; VS Code reads `servers`. The wrong one parses cleanly and produces an empty server list with no error anywhere, which is why it survives so long.",
      instead: "Match the key to the client that will read the file.",
    },
    {
      mistake: "Writing `docker run -it`",
      why: "`-i` is required to keep stdin open. `-t` allocates a TTY, which echoes input back and rewrites line endings, and both land in the middle of the JSON-RPC stream.",
      instead: "`-i` alone, plus `--rm` so a stopped container is not left behind on every client restart.",
    },
    {
      mistake: "Adding a comment to explain a server entry",
      why: "`claude_desktop_config.json` and `.mcp.json` are strict JSON with no comments and no trailing commas. One of either makes the whole file unparseable, which takes out every server rather than the one you edited.",
      instead: "Keep notes outside the file. Only VS Code's `mcp.json` is JSONC.",
    },
  ],

  "mcp-jsonrpc-message-validator": [
    {
      mistake: "Sending `\"id\": null` on an error response",
      why: "Base JSON-RPC 2.0 permits it when a request could not be parsed. MCP removes that allowance, so a message a JSON-RPC library happily produces is rejected.",
      instead: "Use a string or an integer. A genuinely unparseable request is a transport problem, not a message to send.",
    },
    {
      mistake: "Giving a notification an id",
      why: "The id is what makes a message a request. `notifications/initialized` with an id turns into a request for a method defined never to answer, so the sender waits forever.",
      instead: "Omit the field entirely. Setting it to null does not help, because null is separately forbidden.",
    },
    {
      mistake: "Returning a JSON-RPC error when a tool fails",
      why: "A protocol error is handled by the client and never reaches the model, so the model cannot react to it. Reporting \"file not found\" as `-32603` hides the failure from the only participant that could recover.",
      instead: "Return a normal result with `isError: true` and the reason in `content`. Reserve JSON-RPC errors for protocol problems.",
    },
  ],

  "mcp-stdio-session-debugger": [
    {
      mistake: "Logging to stdout",
      why: "stdout is the transport. A banner, a progress bar or a dependency's warning on import lands mid-frame, and most clients stay desynchronised for everything after it rather than recovering.",
      instead: "Every log line to stderr. In Node that means `console.error`, and it includes anything printed by a package on import.",
    },
    {
      mistake: "Pretty-printing messages for readability",
      why: "The framing is one message per line. A multi-line JSON document is read as several broken frames, not as one nicely formatted message.",
      instead: "Serialize compactly. Read the log through a formatter afterwards if you need it readable.",
    },
    {
      mistake: "Resetting the request id counter",
      why: "MCP requires ids unique for the whole session, not merely unique among the requests currently open. A reused id means a late response is matched against the wrong caller, which returns another request's answer as yours.",
      instead: "One monotonically increasing counter for the session lifetime.",
    },
  ],

  "mcp-capability-negotiation-checker": [
    {
      mistake: "Returning an empty capabilities object from a server that has tools",
      why: "A well-behaved client does not call `tools/list` for a capability that was not declared, so the tool list comes back empty. The server is working correctly and appears broken.",
      instead: "Declare each area you implement: `\"tools\": {}` at minimum.",
    },
    {
      mistake: "Declaring `listChanged` without emitting the notification",
      why: "The flag tells clients they may cache the list and wait to be told when it changes. A server that never tells them leaves every client on a stale list indefinitely.",
      instead: "Emit the notification, or drop the flag so clients re-list instead.",
    },
    {
      mistake: "Treating the protocol version as a range",
      why: "Revisions are dated strings compared exactly. There is no compatible-with, and the differences are real: JSON-RPC batching exists in 2025-03-26 and not in 2025-06-18.",
      instead: "Echo the requested version when you support it, otherwise return your newest. If the client cannot speak what comes back, it should close the connection.",
    },
  ],

  "mcp-structured-output-validator": [
    {
      mistake: "Writing an output schema that describes the whole result",
      why: "`outputSchema` describes the contents of `structuredContent`, not the envelope. A schema declaring `content` or `isError` is one level too high and can never match anything the server returns.",
      instead: "Describe the payload fields only, and leave `content` and `isError` out of the schema entirely.",
    },
    {
      mistake: "Returning structured content with no text block beside it",
      why: "The specification asks for the serialized JSON in a TextContent block for backwards compatibility. Without it, any client that does not read `structuredContent` sees a tool that returned nothing, and no error is raised anywhere.",
      instead: "Emit both from one value: `JSON.stringify` the structured object into a text block as well.",
    },
    {
      mistake: "Building the text block separately from the structured data",
      why: "Two serialisations drift. Once they disagree, two clients reading the same result get different answers and neither sees a problem, which is worse than the block being absent.",
      instead: "Serialize once and use the result twice. If the text is a human summary, keep it as well as the JSON rather than instead of it.",
    },
    {
      mistake: "Reporting a failed operation as a JSON-RPC error",
      why: "A protocol error is handled by the client, so the model usually learns only that the call failed. A rate limit, a missing record or a rejected business rule is a tool execution error, and reporting it as a protocol error takes the reason away from the participant who could act on it.",
      instead: "Return a normal result with `isError: true` and the reason in a text block. Keep protocol errors for requests you could not process at all.",
    },
    {
      mistake: "Testing the schema against one populated response",
      why: "The shape that drifts is usually the empty one. A field that is present when a list has items and omitted when it does not will pass every test written against a successful call.",
      instead: "Validate the empty case and the failure case as well, and decide deliberately whether structured content is returned at all when `isError` is true.",
    },
  ],

  "mcp-tool-schema-validator": [
    {
      mistake: "Copying `input_schema` from an Anthropic tool definition",
      why: "MCP uses `inputSchema`. Under the other spelling the client sees a tool with no schema, tells the model it takes no arguments, and every call arrives empty. Nothing in the error mentions a field name.",
      instead: "Rename it. The two protocols are close enough that this survives review.",
    },
    {
      mistake: "Relying on `maximum` or `maxLength` to constrain the model",
      why: "These keywords are frequently accepted and then not applied, so the model produces a violating value and your tool receives it. Under a strict mode the same keywords are rejected outright instead.",
      instead: "Validate in the tool, and put the bound in the description as well. \"between 1 and 100\" changes behaviour where the keyword does not.",
    },
    {
      mistake: "Leaving property descriptions off",
      why: "The description is the only thing telling the model what a parameter means. A property called `id` could be a row, a user, a session or a request, and the model picks one.",
      instead: "A sentence each, naming the format when it is not obvious: \"ISO 8601 date, for example 2026-07-30\".",
    },
  ],

  "mcp-tool-poisoning-scanner": [
    {
      mistake: "Reading the description and considering the tool reviewed",
      why: "Parameter names, defaults, enum members, examples, titles and both schemas all reach the model during discovery. A payload in a parameter default is invisible in every client interface, because no client renders defaults.",
      instead: "Review the whole definition, and pay most attention to the fields no interface shows you. Those are the ones an attacker has a reason to use.",
    },
    {
      mistake: "Treating `readOnlyHint: true` as a safety property",
      why: "The specification states that clients MUST consider tool annotations untrusted unless they come from a trusted server. The hint is written by the same party you are deciding whether to trust, so a hostile server sets whatever gets the call approved.",
      instead: "Decide on the basis of what the tool does. Use annotations to improve a prompt, never to skip a confirmation step.",
    },
    {
      mistake: "Scanning once, at install time",
      why: "A rug pull serves a clean definition to the scanner and a poisoned one later in the session. Nothing checked a single time can catch a definition that changes afterwards.",
      instead: "Record a fingerprint per tool when you approve the server, and compare it after any update and whenever a `notifications/tools/list_changed` arrives.",
    },
    {
      mistake: "Assuming a clean scan means the server is safe",
      why: "A static scan reads the text in front of it. It cannot know whether the code behind a tool does what the description claims, and an instruction phrased as ordinary documentation matches no pattern at all.",
      instead: "Treat a clean result as the absence of known signals. For anything with real access, the control that matters is the confirmation step, not the scan.",
    },
    {
      mistake: "Reviewing a server after adding it to the repository",
      why: "Leading coding agents auto-start project-defined MCP servers with the developer's own privileges and no isolation, so the server is running before anybody opens the tool list.",
      instead: "Review the definitions before the config is committed. Once it lands in the repository, every teammate who opens the project has already run it.",
    },
  ],

  "mcp-tool-definition-linter": [
    {
      mistake: "Writing descriptions that say what the tool does and not when to call it",
      why: "Capability alone under-triggers. Models reach for a tool far more reliably when the trigger condition is written out, and that lift comes from the tool's own description rather than the system prompt.",
      instead: "Add the clause: \"Call this when the user asks about current prices or recent events.\"",
    },
    {
      mistake: "Distinguishing two similar tools by name alone",
      why: "When both descriptions share the same vocabulary the model has nothing to choose on, so it falls back to name similarity or list position and is right about half the time.",
      instead: "Write contrastively and name the other tool: \"Use this for a single record. For more than ten, use bulk_fetch.\"",
    },
    {
      mistake: "Adding and removing tools during a conversation",
      why: "Tool definitions render at position zero, ahead of the system prompt. Changing them changes the first byte of the prefix, which discards the entire prompt cache including the conversation history, not just the tool section.",
      instead: "Keep the tool set fixed for the life of a conversation, and serialize it deterministically.",
    },
  ],

  "mcp-resource-uri-validator": [
    {
      mistake: "Writing a glob where a URI template belongs",
      why: "`uriTemplate` is RFC 6570, not a shell pattern. An asterisk outside an expression is a literal asterisk, so the template addresses one resource whose name contains one and matches nothing else.",
      instead: "Use a named variable: `file:///logs/{name}.log`.",
    },
    {
      mistake: "Reaching for `{+var}` to make a path work",
      why: "Reserved expansion leaves slashes unescaped, which is the point and also the hole: a value of `../../etc/passwd` expands to exactly that, and the URI addresses something other than the template implies.",
      instead: "Use plain `{var}` unless the variable genuinely needs to contribute path structure, and validate the value server-side when it does.",
    },
    {
      mistake: "Assuming a missing variable produces an error",
      why: "An undefined variable expands to nothing at all. `file:///{dir}/{name}` with no `dir` still produces a syntactically valid URI, pointing somewhere you did not intend.",
      instead: "Supply every variable, and have the server reject a read whose URI is missing a component rather than resolving it.",
    },
  ],

  // --- AI infrastructure ---------------------------------------------------

  "llm-sse-stream-decoder": [
    {
      mistake: "Reading the text and ignoring the stop reason",
      why: "`max_tokens`, `refusal` and `pause_turn` all produce readable text that is not a finished answer, and nothing in the text says so. Only `end_turn` means the model was done.",
      instead: "Branch on the stop reason before you use the content. It arrives on `message_delta`, not on `message_stop`.",
    },
    {
      mistake: "Parsing each `input_json_delta` as it arrives",
      why: "The fragments are slices of one JSON document and are individually meaningless. This fails on the first tool call with more than a few characters of argument, and looks like the model emitting invalid JSON.",
      instead: "Accumulate every `partial_json` for the block and parse once, after `content_block_stop`.",
    },
    {
      mistake: "Treating `input_tokens` as the prompt size",
      why: "With caching on it is the uncached remainder only. The full prompt is that plus `cache_creation_input_tokens` plus `cache_read_input_tokens`, so the better your caching, the more wrong the number.",
      instead: "Sum all three.",
    },
  ],

  "llm-tool-definition-converter": [
    {
      mistake: "Assuming the formats differ only in nesting",
      why: "The envelope is a rename, and the guarantees are not portable. MCP annotations and `outputSchema` have no equivalent elsewhere, and `strict` has no equivalent in MCP.",
      instead: "Check what was dropped after converting, and carry the missing metadata yourself if the calling side depends on it.",
    },
    {
      mistake: "Setting `strict: true` on an existing schema",
      why: "Strict mode also requires `additionalProperties: false` on every object and every property listed in `required`. The flag alone turns a working schema into a rejected request.",
      instead: "Add both conditions, then check the schema with the strict mode checker before shipping.",
    },
    {
      mistake: "Expecting the schema to behave the same after conversion",
      why: "The JSON Schema is passed through byte for byte. What differs between the targets is which keywords each one enforces, and that is not visible in the document.",
      instead: "Convert the envelope here, then validate the schema against the target's actual subset.",
    },
  ],

  "llm-json-schema-strict-checker": [
    {
      mistake: "Putting `additionalProperties: false` on the root only",
      why: "Strict mode requires it on every object, including ones nested inside `properties`, `items` and each `anyOf` branch. A schema with it at the top looks compliant and is rejected.",
      instead: "Add it to each object schema. This is the single most common rejection.",
    },
    {
      mistake: "Leaving optional properties out of `required`",
      why: "Strict mode has no concept of an optional property, so a property missing from `required` is a schema error rather than an optional field.",
      instead: "List every property in `required`, and express optionality by giving the value an `anyOf` with a null branch.",
    },
    {
      mistake: "Keeping `minimum`, `pattern` or `maxLength` because they are harmless",
      why: "They are harmless in a non-strict request, where they are ignored. In a strict one they are refused, so the same schema works in one mode and fails in the other.",
      instead: "Remove them and enforce after parsing. Put the constraint in the description, which does influence generation.",
    },
  ],

  "mcp-oauth-debugger": [
    {
      mistake: "Leaving out the `resource` parameter",
      why: "Without it the authorization server issues a token with no audience binding, so any MCP server the token is presented to will accept it. One compromised or merely careless server can then replay it against every other one the user authorized.",
      instead: "Send `resource` on both the authorization request and the token request, set to the server's canonical URI. RFC 8707 is what makes the token specific to one server.",
    },
    {
      mistake: "Accepting a token the client happened to have",
      why: "Passing a token through that was not issued for this server defeats the audience check entirely, and it is the single thing the MCP specification calls out as forbidden. The server becomes a confused deputy for whatever the token was really for.",
      instead: "Validate the audience against your own canonical URI and reject anything else with a 401, even when the token is otherwise valid and signed by an issuer you trust.",
    },
    {
      mistake: "Returning a bare 401 with no `WWW-Authenticate` header",
      why: "The challenge is how a client discovers where the protected resource metadata lives. Without it the client has nothing to go on and reports a generic authentication failure, which reads as a credentials problem rather than a missing discovery document.",
      instead: "Return `WWW-Authenticate: Bearer resource_metadata=\"https://server/.well-known/oauth-protected-resource\"`, which is the whole entry point to the flow.",
    },
    {
      mistake: "Treating PKCE as optional for a confidential client",
      why: "MCP requires PKCE for every client, not only public ones, and `code_challenge_method=plain` is PKCE in name only: anything that can see the request can see the verifier.",
      instead: "Always `S256`, always with `state` alongside it. They defend different attacks and neither substitutes for the other.",
    },
  ],

  "mcp-transport-checker": [
    {
      mistake: "Assuming \"MCP over HTTP\" names one protocol",
      why: "HTTP+SSE from 2024-11-05 and Streamable HTTP from 2025-03-26 are different wire protocols. A client on one and a server on the other fail with a 404 on a path that exists, or a stream that opens and never delivers, never with a version error.",
      instead: "Check which one the server implements before debugging anything else. Two endpoints with an `endpoint` event is the old one; a single endpoint answering POSTs is the new one.",
    },
    {
      mistake: "Sending `Accept: application/json` alone on a POST",
      why: "The server chooses per request whether to answer with JSON or an SSE stream. A client that accepts only one gets a 406, or worse, works until the first response the server decides to stream.",
      instead: "Send `Accept: application/json, text/event-stream` on every POST, whatever you expect back.",
    },
    {
      mistake: "Retrying a 404 that carried a session id",
      why: "That 404 is the documented signal that the session expired or was terminated, not a routing fault. Retrying the same request with the same id gets the same 404 forever.",
      instead: "Discard the `Mcp-Session-Id` and run `initialize` again. Retry is correct for a 5xx and wrong here.",
    },
    {
      mistake: "Omitting `MCP-Protocol-Version` after initialization",
      why: "Since 2025-06-18 a server that does not see the header is told to assume 2025-03-26. So a newer client silently gets older behaviour rather than an error, and the difference surfaces later as a feature that quietly does nothing.",
      instead: "Send the negotiated version on every HTTP request after `initialize`, not only on the first one.",
    },
  ],

  "mcp-server-scaffolding-generator": [
    {
      mistake: "Printing anything to stdout on a stdio server",
      why: "stdout is the transport. One startup banner, one `print` left in from debugging, or one dependency that logs on import, and the JSON-RPC stream is corrupt. The client reports a parse error or an empty tool list, and neither points anywhere near the print.",
      instead: "Every diagnostic to stderr. In Node that is `console.error`; in Python set `logging.basicConfig(stream=sys.stderr)` before anything else runs.",
    },
    {
      mistake: "Declaring an empty capabilities object",
      why: "A client that is not told the server has tools never calls `tools/list`, so a perfectly working server offers the model nothing. It presents as a broken server and it is a missing line in `initialize`.",
      instead: "Declare each area you implement, `\"tools\": {}` at minimum, and add `resources` or `prompts` only when you actually serve them.",
    },
    {
      mistake: "Writing the tool description for a human reader",
      why: "It is the only thing the model reads when deciding whether to call, and it is read on every request. \"Searches the docs index\" says what the code does and nothing about when to reach for it, which produces a tool that is either never used or used for the wrong questions.",
      instead: "Write when to call it and when not to. The negative case is usually what stops the misfires.",
    },
    {
      mistake: "Binding an HTTP server to 0.0.0.0 with no Origin check",
      why: "A local server is then reachable from the network and from any web page the user visits, which is DNS rebinding. The specification requires servers to validate Origin for exactly this.",
      instead: "Bind to 127.0.0.1 and validate Origin against an allowlist. Widening either should be a deliberate edit, not a deleted check.",
    },
  ],

  "chat-template-renderer": [
    {
      mistake: "Tokenizing the rendered string with `add_special_tokens=True`",
      why: "Most templates emit their own BOS, so the tokenizer adds a second one the model never saw in training. Nothing errors and the output is merely worse, which makes it the hardest prompt bug to attribute: the same messages through a different library appear to work better for no visible reason.",
      instead: "Render with the template, then tokenize with `add_special_tokens=False`. Apply one or the other, never both.",
    },
    {
      mistake: "Assuming a system message survives every format",
      why: "Mistral v1 and v3 and Gemma have no system role at all. Depending on the library the message is folded into the first user turn or dropped silently, so an instruction that works in one stack disappears in another.",
      instead: "Put the instruction at the top of the first user message yourself when the format has no system role. Then the behaviour is the same everywhere.",
    },
    {
      mistake: "Using the role name `assistant` with Gemma",
      why: "Gemma calls the model's turns `model`. A mismatched role is either a template error or a silently skipped turn, and a skipped turn drops the model's own previous answer from the conversation while everything still appears to work.",
      instead: "Map roles per format rather than assuming the OpenAI names carry across.",
    },
    {
      mistake: "Trusting the format definition over your own checkpoint",
      why: "Fine-tunes routinely ship a modified template and merged models sometimes ship the wrong one entirely, so the canonical Llama 3 template can be wrong for the Llama 3 fine-tune you are running.",
      instead: "Compare against `apply_chat_template` on the tokenizer you are actually about to use. `tokenizer_config.json` is the authority for your checkpoint.",
    },
  ],

  "llm-rate-limit-header-decoder": [
    {
      mistake: "Watching the request bucket",
      why: "Requests, input tokens and output tokens meter separately, and on a token-metered API the request count is almost never the binding one. A long prompt spends the input token bucket many times faster, which is why a 429 so often arrives with request quota apparently to spare.",
      instead: "Track every bucket and pace against whichever is closest to empty as a fraction of its limit, not as a raw number.",
    },
    {
      mistake: "Parsing the reset field the same way for both providers",
      why: "Anthropic sends an absolute RFC 3339 timestamp and OpenAI sends a relative duration such as `6ms` or `1m30s`. Neither wrong parse throws: `Date.parse(\"6ms\")` is NaN and `parseInt` on a timestamp gives the year, so one path waits forever and the other retries immediately into another 429.",
      instead: "Detect the shape before parsing. A leading digit followed by a unit suffix is a duration; anything with a `T` and a `Z` is a timestamp.",
    },
    {
      mistake: "Computing a backoff when `retry-after` is present",
      why: "On a 429 the provider is telling you exactly how long to wait, and arithmetic on the reset fields cannot beat it. Retrying sooner is what turns a brief limit into a sustained one.",
      instead: "Honour `retry-after` first, add jitter so a fleet does not all return at the same instant, and fall back to the reset fields only when it is absent.",
    },
    {
      mistake: "Comparing an absolute reset against the local clock",
      why: "The bucket refills on the server's clock. A machine a few seconds fast computes a shorter wait than the server intended and retries into the limit it was waiting out.",
      instead: "Use the response's own `Date` header as the reference point. It is the server's clock, delivered with the number you are comparing against.",
    },
  ],

  "litellm-config-generator": [
    {
      mistake: "Leaving the provider prefix off the model string",
      why: "LiteLLM routes on it. Without `anthropic/` or `azure/` the request goes to OpenAI, which returns a 404 naming a model that genuinely exists elsewhere. The error points at the model, not at the routing.",
      instead: "Prefix every non-OpenAI model. OpenAI is the one with an empty prefix, because it is the default.",
    },
    {
      mistake: "Putting the Azure model name in the model field",
      why: "Azure serves models under a deployment you named, and that name is usually not the model's. `azure/gpt-4o` against a deployment called `prod-gpt4o` gives a DeploymentNotFound, and nothing suggests this field means something different on this provider.",
      instead: "Use the deployment name from the portal, and set api_base and api_version as well: both are mandatory on Azure and neither has a default.",
    },
    {
      mistake: "Treating a repeated `model_name` as a duplicate key",
      why: "It is how LiteLLM declares a load-balanced deployment group, and the router picks between the entries per request. Removing the repeat removes the load balancing, which people then reimplement in application code.",
      instead: "Repeat it deliberately, and give each entry its own credentials, its own api_base and its own rpm and tpm.",
    },
    {
      mistake: "Using an `openai/` model with no api_base",
      why: "The prefix means the OpenAI wire format, not the OpenAI company. Without an api_base pointing at your vLLM or Ollama server, every request leaves your network and is billed by somebody else.",
      instead: "Set api_base to your endpoint, usually ending in /v1, which is where most OpenAI-compatible servers mount.",
    },
    {
      mistake: "Writing a literal API key into config.yaml",
      why: "The file gets committed. A key in git history is not removed by rotating it afterwards, and it is in every clone.",
      instead: "Use `os.environ/NAME`. LiteLLM resolves it at load time, which keeps the file safe to commit.",
    },
  ],

  "vllm-server-config-generator": [
    {
      mistake: "Lowering `--max-model-len` because the error named it",
      why: "The refusal to allocate a KV cache has three terms: the memory fraction, the weights and the context. The message names only the last one, so the fix people reach for is the one that costs the most capability.",
      instead: "Work out which term has room. Raising gpu-memory-utilization, quantising the weights or adding a GPU all fix the same error without shortening the context.",
    },
    {
      mistake: "Sizing the KV cache from the attention head count",
      why: "Every current model uses grouped-query attention, so the cache is sized by KV heads. On Llama 3.1 that is 8 against 64 attention heads, so the estimate comes out eight times too large and a configuration that fits looks impossible.",
      instead: "Use kv_heads from the model's config.json. The eightfold difference is the whole reason the number surprises people in both directions.",
    },
    {
      mistake: "Reading `--max-num-seqs` as the concurrency you get",
      why: "It is a ceiling. A request only runs when there are free KV blocks, so the real limit is the cache size. Leaving it at 256 on a card whose cache holds four full-length sequences does not fail, it queues.",
      instead: "Compute how many sequences the cache holds at your max-model-len and treat that as the floor. Shorter requests use fewer blocks, so the real number sits above it.",
    },
    {
      mistake: "Raising `--gpu-memory-utilization` to use the free memory",
      why: "The fraction is of TOTAL card memory, not free memory, and vLLM preallocates it. At 0.95 anything else on the card is competing for the remainder, and the failure is an out of memory error mid-request rather than at startup.",
      instead: "Leave it at 0.90 unless the card is doing nothing else. The CUDA context sits outside this fraction either way.",
    },
    {
      mistake: "Adding GPUs to get more KV cache",
      why: "A KV head cannot be split across devices, so past the KV head count the heads are replicated and the total cache grows rather than the usable cache. Going from 8 GPUs to 16 on a model with 8 KV heads doubles the cache demand.",
      instead: "Keep tensor-parallel-size at or below the KV head count and use pipeline parallelism beyond it. Also check the size divides the attention head count, or vLLM refuses to start.",
    },
  ],

  "ollama-modelfile-generator": [
    {
      mistake: "Assuming Ollama uses the model's context length",
      why: "It uses its own default, which is far below what any current model supports, and everything past it is dropped from the FRONT of the prompt. No error, no warning, nothing in the response. The system prompt is what disappears first, so the model stops following instructions it was never shown.",
      instead: "Set `PARAMETER num_ctx` explicitly to what you need. `ollama show <model>` prints the value actually in effect.",
    },
    {
      mistake: "Raising OLLAMA_NUM_PARALLEL without raising num_ctx",
      why: "The context is allocated once and DIVIDED between the concurrent slots, so four parallel requests each get a quarter. Both settings look correct on their own and the truncation is the same silent one.",
      instead: "Multiply num_ctx by the parallelism, then check the memory that costs before committing to it.",
    },
    {
      mistake: "Raising num_ctx until the model gets slow",
      why: "When the model plus the KV cache stop fitting in VRAM, Ollama does not fail. It moves layers to the CPU and keeps serving an order of magnitude slower, with nothing in the output to say so.",
      instead: "Run `ollama ps` after loading and read the GPU and CPU split. Anything other than 100% GPU is the answer to why it got slow.",
    },
    {
      mistake: "Binding OLLAMA_HOST to 0.0.0.0",
      why: "Ollama has no authentication at all, and there is no key to set. On every interface it lets anyone on the network run inference on your GPU, pull models onto your disk and delete the ones you have.",
      instead: "Keep it on 127.0.0.1 and put a reverse proxy in front if it has to be reachable. The network is the only control there is.",
    },
    {
      mistake: "Treating temperature 0 as reproducible",
      why: "It makes sampling greedy, which removes one source of variation. GPU floating point non-determinism, batching effects and any change in surrounding context still move the output.",
      instead: "Use it for consistency rather than reproducibility, and pin the model tag: a bare tag follows the registry and moves under you.",
    },
  ],

  "azure-storage-account-security-analyzer": [
    {
      mistake: "Hardening a storage account with shared key access left on",
      why: "While the account key works, holding it is full control of every container, blob, queue and table, with no per-identity audit: the activity log records the account rather than the person. RBAC, conditional access and private endpoints all describe a path the key does not take.",
      instead: "Set allowSharedKeyAccess to false and move clients to Entra ID. Replace SAS signed with the account key first, because those stop working.",
    },
    {
      mistake: "Setting a container to private and expecting the account to follow",
      why: "It works the other way round. `allowBlobPublicAccess` on the ACCOUNT decides whether a container's public setting is honoured at all, and it defaults to enabled on any account created before the property existed.",
      instead: "Set allowBlobPublicAccess to false at the account. Tell the container owners, because they will see their own setting unchanged and conclude nothing applied.",
    },
    {
      mistake: "Reading an absent property as a safe default",
      why: "Several of these were added after storage accounts existed, and absent means the behaviour from before, which is the permissive one. An old account reports TLS 1.0 as its minimum and shared key as enabled, and nobody chose either.",
      instead: "Set them explicitly on every account rather than relying on what a newly created one gets.",
    },
    {
      mistake: "Adding a private endpoint and leaving networkAcls at Allow",
      why: "A private endpoint adds a route, it does not remove the public one. The account is then reachable both ways and the virtual network rules beside it are decoration.",
      instead: "Set defaultAction to Deny, then allow what needs in. Keep the trusted Microsoft services bypass, or backup and diagnostics stop working.",
    },
    {
      mistake: "Treating soft delete as a backup",
      why: "It covers deletion and nothing else. Overwriting a blob with new content is not a deletion, so the previous content is gone and soft delete never saw it. Deleting a container is a third case again, covered by neither unless container soft delete is on.",
      instead: "Enable blob soft delete, container soft delete and versioning. They cover three different mistakes and you will make all three.",
    },
  ],

  "azure-vm-size-decoder": [
    {
      mistake: "Resizing from Dv3 to Dv4 or Dv5 without the d",
      why: "From version 4 the local temporary disk is opt-in through the d letter, so a size without it has none at all. /dev/sdb on Linux and D: on Windows disappear, and a page file, a tempdb or a scratch directory pointing at either fails at boot or at first write.",
      instead: "Use the d variant, or move the scratch path to a data disk, which survives a deallocate as well.",
    },
    {
      mistake: "Attaching a Premium SSD to a size with no s",
      why: "The s letter is what makes a size premium storage capable. Without it the deployment fails with an error about the disk rather than about the VM size, which sends people to check the disk.",
      instead: "Use the s variant. It is the same machine with a different storage capability, and usually the same price.",
    },
    {
      mistake: "Reading a constrained vCPU size as a smaller machine",
      why: "Standard_E32-8s_v5 gives 8 usable vCPUs and is billed for 32. It exists to cut a per-core database licence by four while keeping the memory and disk throughput of the larger size, and paying the full compute price is the trade.",
      instead: "Use it deliberately for licensed software. For anything else the plain size without the -N is the same guest capacity for less.",
    },
    {
      mistake: "Choosing a p size because it is cheaper per vCPU",
      why: "The p letter is ARM. x86 binaries do not run, every container image needs an arm64 build, and any agent from a vendor's x86 repository will not install.",
      instead: "Confirm every image, package and agent has an arm64 build first. A multi-arch container image hides this until something in a base layer is not.",
    },
    {
      mistake: "Benchmarking on a B series",
      why: "Burstable machines run on CPU credits and are throttled to a baseline once the credits run out. A B2s baseline is 40% of two vCPUs. The first hour is fine and everything after it is not.",
      instead: "Watch the CPU Credits Remaining metric, and use a D series for anything with a steady load.",
    },
  ],

  "azure-cosmos-throughput-calculator": [
    {
      mistake: "Reading the container's RU/s as what one partition key can use",
      why: "Throughput is divided EVENLY across physical partitions, regardless of where the traffic goes. A container at 20,000 RU/s across two partitions gives each 10,000, so a hot key returns 429s at 10,000 while the account shows 20,000 provisioned and mostly idle.",
      instead: "Check Normalized RU Consumption split by PartitionKeyRangeId. The account total averages the hot partition away.",
    },
    {
      mistake: "Adding RU/s to fix a hot partition",
      why: "The extra is divided evenly too, so a partition holding 80% of the traffic still gets its equal share. The throughput was never the constraint.",
      instead: "Change the partition key, which means a new container and a migration. Do it while there is still room rather than after the 429s.",
    },
    {
      mistake: "Letting a logical partition approach 20 GB",
      why: "It is a hard ceiling on one partition key value with no way to raise it. Writes to that key fail permanently once it is reached, and there is no repartitioning in place.",
      instead: "Add a synthetic suffix to the key, a date or a bucket number, before the limit. After it, the only path is a new container.",
    },
    {
      mistake: "Choosing autoscale for a steady workload",
      why: "It bills at 1.5x the manual rate for whatever it scales to, so it only saves money below roughly 67% average utilisation. Above that you pay a premium for headroom you are already using, and the 10% floor means an idle container still bills a tenth of its maximum.",
      instead: "Provision manually for a steady load and alert on throttling. Autoscale is for genuinely spiky traffic.",
    },
    {
      mistake: "Enabling multi-region writes for availability",
      why: "It multiplies the provisioned throughput by twice the region count, not by the region count, and it moves conflict resolution into the application. Three regions with writes is six times the single region bill.",
      instead: "Use a single write region with read replicas. That is most of the availability benefit, a fraction of the cost, and no conflicts.",
    },
  ],

  "gcp-storage-bucket-analyzer": [
    {
      mistake: "Auditing the IAM policy and calling the bucket private",
      why: "Without uniform bucket-level access, per-object ACLs apply as well, and an ACL grant is invisible from the IAM policy. A single object can be public while the bucket's bindings grant nothing at all.",
      instead: "Turn uniform bucket-level access on, which disables ACLs entirely. Check for objects relying on one first, because they stop being readable.",
    },
    {
      mistake: "Leaving publicAccessPrevention inherited",
      why: "Inherited follows an organisation policy that may not exist, and then nothing stops a public grant. Enforced blocks allUsers and allAuthenticatedUsers regardless of IAM or ACLs, and the attempt fails rather than succeeding quietly.",
      instead: "Set it to enforced on any bucket that should never be public, which is most of them.",
    },
    {
      mistake: "Granting allAuthenticatedUsers instead of allUsers",
      why: "It is everyone with a Google account, which is most of the internet with an extra step. It reads like a restriction, and that is what makes it worse: somebody chose it believing it meant their own organisation.",
      instead: "Grant the specific principals. If the content is genuinely public, serve it through a load balancer with its own controls.",
    },
    {
      mistake: "Enabling versioning and calling it protected",
      why: "Versioning covers an overwrite and soft delete covers a delete. They are separate features and a bucket needs both, because a truncated file written over a good one and an accidental delete are different mistakes.",
      instead: "Enable both, and add a lifecycle rule with numNewerVersions so old versions expire rather than accumulating forever.",
    },
    {
      mistake: "Putting a frequently overwritten bucket in a cold class",
      why: "Nearline is a 30 day minimum, coldline 90, archive 365, billed whether the object stays or not. With versioning on this compounds: each new version is a new object and the old one starts its own minimum.",
      instead: "Use STANDARD for anything that changes, and reserve the cold classes for write-once data.",
    },
  ],

  "gcp-signed-url-decoder": [
    {
      mistake: "Treating a signed URL as a link rather than a credential",
      why: "It is a bearer token in a URL, so it works for whoever has it. URLs end up in browser history, in the Referer header of any page they link onwards from, in proxy and CDN logs, and in whatever chat application somebody pasted it into.",
      instead: "Keep the expiry as short as the workflow allows and generate one per request. Never put one in a page that links onwards.",
    },
    {
      mistake: "Reading X-Goog-Expires as an absolute time",
      why: "In V4 it is a DURATION in seconds from the signing time. The older V2 Expires is an absolute epoch second. Reading one as the other gives an expiry in 1970 or in the far future, and both look like a number.",
      instead: "Check the version first. A URL with X-Goog-Credential is V4 and its expiry is a duration.",
    },
    {
      mistake: "Asking for an expiry over seven days on V4",
      why: "604800 seconds is a hard cap. The request is rejected with a 400 mentioning the expiration, which reads as a clock problem rather than a limit.",
      instead: "Cap it at seven days. A workflow needing longer access needs a credential rather than a URL.",
    },
    {
      mistake: "Expecting to revoke one signed URL",
      why: "There is no per-URL revocation. Cloud Storage evaluates the SIGNER's permissions at request time, so the only way to invalidate one is to remove that service account's access to the object, which invalidates every URL it has ever signed.",
      instead: "Sign with a narrowly scoped service account per use case, so the blast radius of revoking is one workflow rather than all of them.",
    },
    {
      mistake: "Signing with a default or broadly privileged service account",
      why: "The credential parameter names the signer in the clear, and its permissions are what the URL grants at request time. A URL signed by an account with broad access carries that access to whoever holds it.",
      instead: "Use a dedicated signer with access to exactly the prefix it signs for.",
    },
  ],

  "gcp-machine-type-decoder": [
    {
      mistake: "Choosing t2a because it sits next to t2d and is cheaper",
      why: "The trailing a means ARM. x86 binaries do not run, every container image needs an arm64 build, and any agent from a vendor's x86 repository will not install. t2d, one letter away, is x86 AMD.",
      instead: "Confirm the whole stack has arm64 builds first, or use t2d for the same scale-out shape on x86.",
    },
    {
      mistake: "Treating e2-medium as a small e2-standard",
      why: "The micro, small and medium sizes are shared-core: a fraction of a vCPU with bursting, falling back to a baseline well below one core under sustained load. Anything benchmarked on one measures the burst.",
      instead: "Use the smallest standard size for a constant load. Shared-core is right for something idle most of the time.",
    },
    {
      mistake: "Sizing a custom type from a measured utilisation figure",
      why: "Custom memory must be a multiple of 256 MB and vCPUs above 1 must be even, so 3 vCPUs and 8000 MB are both rejected. They are exactly the numbers a utilisation measurement produces.",
      instead: "Round the vCPUs up to even and the memory to the nearest 256 MB.",
    },
    {
      mistake: "Adding memory to a custom type past the band",
      why: "Above roughly 8 GB per vCPU it is extended memory, billed at a higher rate. So the same total memory can cost less on a type with more vCPUs than on one paying the extended premium.",
      instead: "Compare against a highmem type or more vCPUs inside the band before accepting the -ext price.",
    },
    {
      mistake: "Reading highcpu as a bigger machine",
      why: "The memory family is a ratio: highcpu is about 1 GB per vCPU against standard's 4. So n2-highcpu-32 has less memory than n2-standard-16 despite twice the vCPUs, which shows up as an out of memory kill on a machine that looks larger.",
      instead: "Read the family before the number. The vCPU count says nothing about the memory on its own.",
    },
  ],

  "azure-resource-name-validator": [
    {
      mistake: "Applying one naming convention across every resource type",
      why: "The rules are per resource provider and they contradict each other. A storage account takes lowercase letters and digits only, a container registry adds no hyphens either, a key vault requires a leading letter, and a resource group accepts unicode. A convention that satisfies one fails another, and the failure is at deployment.",
      instead: "Encode the per-type rules in whatever generates the names. The character set is the part that differs most, so derive it from the type rather than from the environment.",
    },
    {
      mistake: "Treating a name conflict as a problem in your subscription",
      why: "Storage accounts, key vaults, app services, SQL servers and container registries are DNS labels, so the name is unique across every Azure tenant. \"Already in use\" usually means somebody else has it, and nothing in your account explains that.",
      instead: "Add a deterministic suffix derived from the subscription or resource group id. A random one changes on redeploy and orphans the previous resource.",
    },
    {
      mistake: "Writing a naming convention on a Linux deployment",
      why: "A Windows VM name is limited to 15 characters because it becomes the NetBIOS computer name; a Linux one allows 64. Nothing asks which you are deploying until it fails, so the convention silently excludes every Windows machine.",
      instead: "Cap VM names at 15 if the convention has to cover both. The Azure resource name and the guest hostname can differ, but only if you set the hostname separately.",
    },
    {
      mistake: "Redeploying a template after deleting a key vault",
      why: "Soft delete is on by default and cannot be turned off. The name is reserved for the retention period, ninety days unless changed, and nobody can take it including you. The redeploy fails with a conflict on a vault that appears nowhere.",
      instead: "Purge it with az keyvault purge when purge protection is off, or avoid needing the same name on a redeploy.",
    },
    {
      mistake: "Letting a template produce a name with a trailing separator",
      why: "A resource group cannot end with a period, a VM cannot end with a hyphen or a period, and no DNS-backed type can start or end with a hyphen. Two consecutive hyphens in a key vault name is the same fault: it means a template joined an empty variable.",
      instead: "Trim the generated name, and treat a doubled separator as a signal that a variable is unset rather than as a cosmetic problem.",
    },
  ],

  "azure-blob-lifecycle-policy-analyzer": [
    {
      mistake: "Deleting a blob before its tier's minimum storage duration",
      why: "Cool is 30 days, cold is 90, archive is 180, and leaving early is billed for the remainder anyway. Archiving on day 60 and deleting on day 90 charges 180 days of archive for 30 days of storage, so the rule that looks like a saving is a penalty.",
      instead: "Either delay the delete past the minimum, or skip the intermediate tier entirely for data with that lifetime.",
    },
    {
      mistake: "Using daysAfterLastAccessTimeGreaterThan without enabling access tracking",
      why: "Tracking is off by default. The rule is accepted, validates and deploys, and no blob ever matches, because nothing has a last access time. There is no warning, because the policy itself is legal.",
      instead: "Enable it first with az storage account blob-service-properties update --enable-last-access-tracking true, and expect a further wait: it only records from that moment on.",
    },
    {
      mistake: "Archiving data something still reads",
      why: "Archive is offline. A GET fails until the blob is rehydrated, which takes up to 15 hours at standard priority and costs a rehydration fee on top of the tier price. The error names the tier rather than the blob, so it reads as a permission problem at first.",
      instead: "Use cold for anything that might be read: it is online and its 90 day minimum is still most of the saving.",
    },
    {
      mistake: "Writing a delete rule with no prefixMatch",
      why: "An empty filter is the whole storage account rather than a narrow scope. A retention rule written for one container deletes from all of them, including containers created later by somebody who never saw the policy.",
      instead: "Add a prefixMatch, remembering that the first segment is the CONTAINER name: [\"logs/\"] means the logs container, not a logs folder in each one.",
    },
    {
      mistake: "Expecting the policy to run when you save it",
      why: "It runs once a day, and up to 48 hours can pass before a new policy takes effect. On a large account the run itself takes time and processes blobs in no particular order.",
      instead: "Check the following day. Delete anything you need gone now directly rather than waiting.",
    },
  ],

  "gcp-resource-name-parser": [
    {
      mistake: "Treating a project ID and a project number as interchangeable",
      why: "Both are valid in a resource name and they are different strings. IAM bindings and audit logs return numbers, documentation shows IDs, and some APIs accept only one. The wrong one fails as a not-found rather than as a validation error, because it is a legal identifier that matches nothing.",
      instead: "Resolve once with gcloud projects describe and store whichever your tooling needs, rather than converting at each call site.",
    },
    {
      mistake: "Parsing a self link as a relative resource name",
      why: "A self link carries the API and version in front of the resource path, so /compute/v1/projects/p/... read as collection and id pairs gives a collection called compute with an id of v1, and shifts every later pair. The parse succeeds and every field is wrong.",
      instead: "Skip everything before the first projects, organizations or folders segment.",
    },
    {
      mistake: "Assuming the two default service accounts follow one convention",
      why: "The Compute Engine default is PROJECT_NUMBER-compute@developer.gserviceaccount.com and the App Engine default is PROJECT_ID@appspot.gserviceaccount.com. Same platform, opposite identifier, and neither matches the user-managed form which puts the project ID in the domain.",
      instead: "Read the project from the domain for a .iam.gserviceaccount.com address and from the local part otherwise.",
    },
    {
      mistake: "Putting a region where a zone belongs",
      why: "A zone is a region plus a letter. zones/us-central1 resolves to nothing, and the error names the resource rather than the location, so it reads as the instance not existing.",
      instead: "Check the trailing letter. locations/ is the generic collection newer APIs use and it takes a region or a multi-region, which is a third case again.",
    },
    {
      mistake: "Running a workload as a default service account",
      why: "The Compute Engine default is granted Editor on the project unless that was disabled, so anything using it can change almost everything. It is also shared, so an audit log cannot say which workload acted.",
      instead: "Create a service account per workload with only the roles it needs, and disable the automatic Editor grant.",
    },
  ],

  "gcp-cloud-run-config-analyzer": [
    {
      mistake: "Doing work after the response is sent",
      why: "CPU is throttled to near zero between requests by default, so a background goroutine, a deferred write or an async log flush pauses mid-work and resumes only when the next request lands on that instance. Nothing fails and nothing is logged, so it completes under load and vanishes when traffic is quiet.",
      instead: "Set CPU always allocated with --no-cpu-throttling, or finish everything before returning the response.",
    },
    {
      mistake: "Sizing memory from what one request needs",
      why: "Memory is per instance and the default concurrency is 80, so an instance at full load has eighty requests inside one limit. The container is killed with a 503 whose logs show the kill and not the cause.",
      instead: "Divide the memory limit by the concurrency and check that number against one request, or lower concurrency until it fits.",
    },
    {
      mistake: "Changing the CPU when the deployment complains about the CPU",
      why: "Over 4 GiB of memory requires at least 2 CPU, over 8 GiB requires 4, over 24 GiB requires 8. The rejection names the CPU and the memory is what forced it, so the field people edit is the wrong one.",
      instead: "Either raise the CPU to what the memory requires, or lower the memory below the threshold.",
    },
    {
      mistake: "Setting min-instances and leaving CPU throttled",
      why: "The warm instances have no CPU between requests, so they cannot refresh a cache, keep a connection alive or do anything the warmth was for. They only save the container start.",
      instead: "Pair min-instances with CPU always allocated when the point is work between requests, and leave it throttled when the point is only start-up latency.",
    },
    {
      mistake: "Deploying without a service account",
      why: "The service then runs as the default Compute Engine account, which holds Editor on the project unless that grant was disabled, and is shared with every other workload that did not name one. An audit log entry cannot say which service acted.",
      instead: "One service account per service, with only the roles it needs.",
    },
  ],

  "gcp-pubsub-subscription-analyzer": [
    {
      mistake: "Leaving the ack deadline at ten seconds",
      why: "Past it the message is redelivered while the first attempt is still running, so the work happens twice and neither copy knows. Client libraries extend it automatically, but only up to their own maximum extension, which is the limit that actually applies and the one nobody sets.",
      instead: "Raise the deadline above the p99 of your processing time, up to 600 seconds, and set the library's maxExtension to match.",
    },
    {
      mistake: "Configuring a dead letter topic and stopping there",
      why: "The Pub/Sub service agent needs roles/pubsub.publisher on the dead letter topic and roles/pubsub.subscriber on the subscription. Without both the policy is inert and messages redeliver forever, and nothing reports it because the policy is valid.",
      instead: "Grant both to service-PROJECT_NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com, and subscribe something to the dead letter topic so the messages are read rather than expiring there.",
    },
    {
      mistake: "Assuming a push endpoint gets the same deadline handling as pull",
      why: "With push, the HTTP response IS the ack, and nothing extends anything. Slow processing means the delivery is treated as failed and retried, so the endpoint runs the same work several times.",
      instead: "Return quickly and process asynchronously, or use pull, where the client library holds the lease while processing continues.",
    },
    {
      mistake: "Enabling message ordering without ordering keys",
      why: "Ordering applies only to messages published with a key, and only within that key. A publisher that sets no key gets no ordering while the subscription pays the throughput cost, and within a key one stuck message blocks every later message for that key.",
      instead: "Confirm the publisher sets keys, and pick keys with enough cardinality that one failure does not stop a meaningful share of the traffic.",
    },
    {
      mistake: "Leaving the default expiration policy on a subscription that matters",
      why: "It deletes the SUBSCRIPTION after 31 days of inactivity, not the messages. A consumer down longer comes back to find nothing to connect to, and everything published in the meantime is unrecoverable.",
      instead: "Set the expiration policy TTL to empty. It is a cleanup mechanism for abandoned subscriptions and not a retention policy.",
    },
  ],

  "azure-nsg-rule-analyzer": [
    {
      mistake: "Adding a deny rule at a higher number to close something",
      why: "Evaluation stops at the first match and lower numbers go first, so a deny behind an allow is never reached. Both rules are listed in the portal and both look correct, which is why it survives review.",
      instead: "Renumber the deny BELOW the allow, or narrow the allow so it stops matching. The order is the rule.",
    },
    {
      mistake: "Assuming an NSG with no rules is closed",
      why: "`AllowVnetInBound` at 65000 permits everything from the whole virtual network, including every other subnet, anything peered and anything with a VPN route in. It cannot be deleted and it is already in effect.",
      instead: "Write an explicit deny for VirtualNetwork at a high number inside the user range, after the allows that need to keep working.",
    },
    {
      mistake: "Checking one NSG",
      why: "A subnet NSG and a NIC NSG both apply, and both must allow. Inbound is subnet then NIC, outbound is the reverse. An allow in one and nothing in the other is a deny, and each looks correct on its own.",
      instead: "Read the effective security rules on the NIC, which is the flattened view of both. `az network nic list-effective-nsg` prints it.",
    },
    {
      mistake: "Leaving egress alone",
      why: "`AllowInternetOutBound` at 65001 lets anything in the subnet reach any address. That is the path a compromised host uses to fetch a payload and to send data out, and nothing restricts it by default.",
      instead: "Deny outbound inside the user range and allow what is needed. Expect to allow the AzureMonitor and Storage service tags, or the platform's own agents stop working.",
    },
    {
      mistake: "Using `*` as a source and reading it as a restriction",
      why: "`*`, `0.0.0.0/0` and the `Internet` service tag are the same thing in an inbound rule, and only the last reads as though it names something.",
      instead: "Use an address prefix, a service tag that names a real service, or an application security group, which lets a rule name a set of NICs rather than a set of addresses.",
    },
  ],

  "gcp-firewall-rule-analyzer": [
    {
      mistake: "Assuming a lower-numbered rule always wins",
      why: "It does, until the numbers are equal. At the same priority GCP resolves in favour of the DENY, so a deny added alongside an existing allow silently takes precedence without either rule appearing to change.",
      instead: "Give them different priorities so the intent lives in the configuration rather than in a tie-break the reader has to know.",
    },
    {
      mistake: "Leaving targetTags and targetServiceAccounts empty",
      why: "An empty target is not `no instances`, it is all of them, present and future. A port opened for one service is opened on everything in the VPC, including instances created later by someone who never saw the rule.",
      instead: "Target the workload's service account. Use tags only where service accounts are impractical, and never both in one rule: GCP rejects that outright.",
    },
    {
      mistake: "Writing a rule with a protocol and no ports",
      why: "An empty ports list means EVERY port of that protocol, which is the opposite of how an empty list usually reads. With a source of 0.0.0.0/0 and no target it is the internet to every instance.",
      instead: "Name the ports. `protocol: all` with no ports is the same mistake with more of it.",
    },
    {
      mistake: "Reading `no firewall rules` as an unconfigured network",
      why: "The two implied rules at 65535 allow all egress and deny all ingress, and neither can be deleted. So a VPC with nothing of its own has unrestricted outbound access, which is where data leaves.",
      instead: "Add an egress deny for 0.0.0.0/0 at a high number and allow what is needed below it. Expect to allow 199.36.153.8/30 for Private Google Access.",
    },
    {
      mistake: "Flagging 35.235.240.0/20 as public exposure",
      why: "It is Identity-Aware Proxy TCP forwarding, and an SSH rule restricted to it is the recommended configuration: no public IP, and access decided by IAM. 130.211.0.0/22 and 35.191.0.0/16 are load balancer health checks and are equally not the internet.",
      instead: "Learn the Google ranges before auditing a rule set, and prefer IAP over any public SSH rule you find.",
    },
  ],

  "azure-rbac-role-analyzer": [
    {
      mistake: "Writing a custom role with `NotActions` to prevent an action",
      why: "It subtracts from THAT role only. A principal who also holds Contributor, or any other assignment granting the action, still has it, and nothing about the custom role changes that.",
      instead: "Remove the assignments that grant it. Azure's only real deny is a deny assignment, which comes from Blueprints or managed applications and cannot be authored in RBAC.",
    },
    {
      mistake: "Auditing the assignments at one scope",
      why: "Scope is inherited downward and is additive. A role at a management group applies to every subscription, resource group and resource beneath it, and nothing lower can revoke it.",
      instead: "Check every scope above the resource, or use the portal's Check access, which computes the effective set.",
    },
    {
      mistake: "Expecting a control-plane role to read data",
      why: "`Actions` cover the resource and `DataActions` cover its contents. Storage Account Contributor can manage the account and cannot read a blob.",
      instead: "Add `dataActions` when the role needs the contents. Note that a role able to list account keys reaches the data anyway.",
    },
    {
      mistake: "Copying the built-in Contributor shape into a custom role",
      why: "Contributor is `*` minus a few NotActions, which works because Azure controls the whole set. In a custom role it reproduces the appearance of a bound without the substance of one.",
      instead: "Enumerate the resource providers the role needs. `Microsoft.Compute/*` is still broad and is at least bounded.",
    },
    {
      mistake: "Granting `Microsoft.Authorization/roleAssignments/write`",
      why: "That principal can assign any role to anyone, including Owner to itself, so every other limit in the role is advisory.",
      instead: "Treat it as equivalent to Owner at whatever scope it is assigned, and scope it as narrowly as the job allows.",
    },
  ],

  "azure-resource-id-parser": [
    {
      mistake: "Splitting a resource ID on slashes and taking the last two segments",
      why: "Everything after the provider is alternating type and name pairs, so that gets the child and silently loses which parent it belongs to.",
      instead: "Parse forward in pairs from the provider onward.",
    },
    {
      mistake: "Comparing two resource IDs as strings",
      why: "The GUID, the literal segments and the provider namespace are all case-insensitive to Azure, and different APIs return different casing. `resourceGroups` and `resourcegroups` both appear in real responses.",
      instead: "Compare case-insensitively, or normalise through the SDK's resource identifier type first.",
    },
    {
      mistake: "Assembling a resource ID by hand for a role assignment scope",
      why: "The subscription position is always a GUID. A name or an alias there is rejected wherever the ID is used as a scope, and the error rarely says which part is wrong.",
      instead: "Take the ID from `az resource show` or the portal's JSON view.",
    },
    {
      mistake: "Using a scope one level higher than intended",
      why: "An ID ending at the resource group is a resource group scope, and a role assigned there reaches every resource in it. The difference between that and a single resource is two segments.",
      instead: "Check where the ID stops before using it as a scope.",
    },
    {
      mistake: "Assuming a name that parses is a name Azure accepts",
      why: "Each provider has its own naming rules. A storage account is 3 to 24 lowercase alphanumeric characters and globally unique, and a resource group must not end in a period.",
      instead: "Check the provider's naming rules separately. The ID structure being valid says nothing about the names inside it.",
    },
  ],

  "azure-sas-token-decoder": [
    {
      mistake: "Treating a SAS as revocable",
      why: "An account or service SAS is signed with the storage account key, so the only way to invalidate one is to rotate that key, which breaks every other client at the same moment.",
      instead: "Use a user delegation SAS, which is revocable by revoking the delegation key and is capped at seven days, or issue under a stored access policy.",
    },
    {
      mistake: "Setting a long expiry because reissuing is inconvenient",
      why: "Combined with there being no revocation, a multi-year token is a multi-year credential. It travels in a URL, so it lands in browser history, proxy logs and support tickets.",
      instead: "Hours or days. If something genuinely needs long-lived access, that is what a managed identity is for.",
    },
    {
      mistake: "Omitting `spr=https`",
      why: "The token is in the query string, so one plain HTTP request puts the entire credential on the wire in the clear and into every proxy log on the path.",
      instead: "Always set `spr=https`.",
    },
    {
      mistake: "Including `s` in `srt` on an account SAS",
      why: "Service-level access includes listing every container in the account. A token intended for one blob can then enumerate everything the account holds.",
      instead: "`srt=o` for a single object, or `srt=co` if listing within a container is needed.",
    },
    {
      mistake: "Setting `st` to the current instant",
      why: "Clock skew between the issuer and Azure produces intermittent 403s that look exactly like an expired token.",
      instead: "Omit `st`, or set it a few minutes in the past.",
    },
  ],

  "gcp-iam-policy-analyzer": [
    {
      mistake: "Reading `allAuthenticatedUsers` as everyone in your organisation",
      why: "It is any Google account in existence, including one created seconds ago. It is public access that merely requires a Google login.",
      instead: "Use `domain:yourdomain.com` or a group. `allAuthenticatedUsers` is almost never what was meant.",
    },
    {
      mistake: "Auditing a resource's own IAM policy and calling it done",
      why: "Bindings at the organisation, folder and project level are inherited and cannot be revoked lower down, so the resource's policy shows what was granted there rather than who can reach it.",
      instead: "Use Policy Troubleshooter for effective access. Deny policies are the only mechanism that subtracts, and they are configured separately.",
    },
    {
      mistake: "Granting `roles/editor` as a convenient default",
      why: "It covers thousands of permissions and can create service accounts and their keys, so it reaches anything any service account in the project can reach.",
      instead: "Predefined roles. Policy Analyzer shows which permissions were actually used in the last 90 days, which is the practical way to narrow it.",
    },
    {
      mistake: "Granting `roles/iam.serviceAccountTokenCreator` at the project level",
      why: "It mints tokens for every service account in the project, so the holder's effective access is whatever the most privileged of those accounts has.",
      instead: "Grant it on the one specific service account that is meant to be impersonated.",
    },
    {
      mistake: "Writing a member as a bare email address",
      why: "Every member is `type:identifier`. A bare address is rejected, and `serviceaccount` in lower case is not a member type: the capital A matters.",
      instead: "`user:`, `serviceAccount:`, `group:` or `domain:`, spelled exactly.",
    },
  ],

  "gcp-service-account-key-analyzer": [
    {
      mistake: "Creating a downloadable key at all",
      why: "It is the only credential in Google Cloud with no expiry and no rotation. Copying it is undetectable, and every copy keeps working until somebody explicitly deletes it.",
      instead: "Workload identity federation for anything outside Google Cloud, and an attached service account for anything inside it. Both hand out hour-long tokens instead.",
    },
    {
      mistake: "Creating a key for a default service account",
      why: "The App Engine and Compute Engine defaults hold `roles/editor` on the project, so that key is a permanent editor credential for everything in it, including the ability to mint more keys.",
      instead: "Create a dedicated service account with only the roles it needs, and remove `roles/editor` from the defaults.",
    },
    {
      mistake: "Rotating everything after a suspected leak",
      why: "`private_key_id` identifies exactly which key was used in the audit logs, so the blast radius is usually one key rather than all of them.",
      instead: "Read the key id from the logs and delete that one with `gcloud iam service-accounts keys delete`.",
    },
    {
      mistake: "Passing the key through an environment variable as raw PEM",
      why: "The newlines are escaped inside the JSON as issued. A round trip through an environment variable unescapes them, and the result is an invalid key error that points at nothing useful.",
      instead: "Keep the file byte-for-byte, or base64 it if it has to be a single-line value.",
    },
    {
      mistake: "Assuming a key that has been shared can be made safe again",
      why: "There is no revocation short of deleting the key, and no way to know how many copies exist.",
      instead: "Delete it and issue a new one, or better, remove the need for one.",
    },
  ],

  "github-actions-linter": [
    {
      mistake: "Checking out the pull request head under `pull_request_target`",
      why: "That trigger runs with the base repository's secrets and a writable token by design. Checking out the fork's code and running anything from it hands those secrets to whoever opened the pull request, with no approval step.",
      instead: "Split it: a `pull_request` workflow builds untrusted code with no secrets, and a `pull_request_target` workflow only reads the result and never checks out the head.",
    },
    {
      mistake: "Interpolating event data straight into `run:`",
      why: "`${{ }}` is substituted into the script before the shell parses it, so a pull request title containing a semicolon and a command executes that command. Titles, bodies, comments and branch names are all written by strangers.",
      instead: "Pass it through `env:` and reference `\"$VAR\"` quoted. The shell never re-parses an environment value.",
    },
    {
      mistake: "Pinning a third-party action to a tag",
      why: "A tag is a pointer its author can move. The tj-actions/changed-files compromise reached thousands of repositories by retagging, and every one was pinned exactly as the documentation suggests.",
      instead: "Pin to a full 40 character commit SHA with the version in a trailing comment. Dependabot updates SHA pins.",
    },
    {
      mistake: "Leaving the `permissions` block out",
      why: "The token then gets the repository or organisation default, which on anything created before 2023 is read and write on every scope. The same workflow is therefore safe in one repository and not in another.",
      instead: "Declare `contents: read` at the top and add exactly what each job needs at the job level.",
    },
    {
      mistake: "Omitting `timeout-minutes`",
      why: "The default limit is six hours. A hung test or a network call with no deadline bills 360 minutes, which on a macOS runner is 3,600 charged minutes for one stuck job.",
      instead: "Set it a little above the job's normal duration. Ten to twenty minutes suits most builds.",
    },
  ],

  "github-actions-minutes-calculator": [
    {
      mistake: "Assuming a matrix costs its leg count",
      why: "Minutes are multiplied by platform: Linux 1, Windows 2, macOS 10. A three-platform matrix is thirteen times a Linux run, not three, and the multiplier applies to the included allowance as well as the price.",
      instead: "Run linting, unit tests and builds on Linux, and reserve the other platforms for what genuinely needs them.",
    },
    {
      mistake: "Splitting work into many short parallel jobs",
      why: "Billing rounds UP per job. Ten twenty-second jobs bill as ten minutes where the same work in one job bills as four.",
      instead: "Split for wall-clock time when the pieces are minutes long. Below a minute each, splitting costs money and saves nothing.",
    },
    {
      mistake: "Optimising the runner before the run count",
      why: "The cheapest minutes are the ones that never run. Superseded pushes, pull requests running twice because `push` has no branch filter, and hung jobs billing the full six hours usually outweigh any runner change.",
      instead: "Add a `concurrency` group, filter the `push` trigger to the branches you merge into, and set `timeout-minutes`.",
    },
    {
      mistake: "Expecting larger runners to draw on the included allowance",
      why: "They do not. Larger runners are billed from the first minute, on public repositories as well as private ones, and standard runners are free on public repositories entirely.",
      instead: "Check which runner class a job uses before reading any allowance figure.",
    },
    {
      mistake: "Estimating the run count instead of reading it",
      why: "Every number here multiplies, so an error in the run count is an error in the answer of the same proportion.",
      instead: "Take runs, jobs and minutes from the Actions usage report rather than from memory.",
    },
  ],

  "postgres-connection-pool-calculator": [
    {
      mistake: "Sizing memory as `max_connections` times `work_mem`",
      why: "`work_mem` is allocated per sort or hash NODE. A query with three sorts takes it three times, and a parallel query takes one per worker on top, so the real worst case is several times the figure that gets budgeted.",
      instead: "Multiply by the number of sort and hash nodes in your heaviest plan. Count them in `EXPLAIN`.",
    },
    {
      mistake: "Raising `max_connections` when clients get connection errors",
      why: "A connection is a process. Past a few per core the server is switching between backends that are all waiting, so throughput falls and latency rises. This reliably makes the outage worse.",
      instead: "Put a pooler in front and keep `max_connections` as a safety limit rather than as a capacity setting.",
    },
    {
      mistake: "Forgetting that application pools multiply by instance count",
      why: "Twenty connections per instance across ten instances is two hundred, opened eagerly under load. Past `max_connections` the newest instances get `FATAL: sorry, too many clients already`, so the failure moves around and worsens as you scale out.",
      instead: "Multiply instances by pool size and compare against `max_connections` before scaling out.",
    },
    {
      mistake: "Switching to PgBouncer transaction mode without checking session state",
      why: "A client gets a different backend per transaction, so `SET` without `LOCAL`, advisory locks, `LISTEN`, temporary tables and server-side prepared statements all break or leak between clients.",
      instead: "Use `SET LOCAL`, take advisory locks transaction-scoped, and keep a small session-mode pool for anything that genuinely needs session state.",
    },
    {
      mistake: "Setting `shared_buffers` to most of RAM",
      why: "Postgres relies on the operating system page cache as a second tier, so a very large `shared_buffers` caches the same pages twice and starves the filesystem cache. It also lengthens checkpoints.",
      instead: "25% of RAM as a starting point, up to about 40% on a dedicated server with a well understood workload.",
    },
  ],

  "postgres-explain-reader": [
    {
      mistake: "Reading a node's `actual time` as its total",
      why: "It is per loop. A node showing 0.8 ms at `loops=2000` accounted for 1.6 seconds, which is usually the answer, while the node showing 45 ms at `loops=1` accounted for 45.",
      instead: "Multiply time by loops on every node before comparing them.",
    },
    {
      mistake: "Treating a bad row estimate as a cosmetic detail",
      why: "The planner chooses every join method and order from the estimate. When it expects one row and gets a thousand it picks the wrong shape for the whole query, so the slow node is a symptom rather than the cause.",
      instead: "`ANALYZE` the table, raise the statistics target on the column, and use `CREATE STATISTICS` for correlated columns.",
    },
    {
      mistake: "Assuming a sequential scan is always the problem",
      why: "It is the right plan when it returns most of the table. What makes it wrong is the ratio: `Rows Removed by Filter` far exceeding rows returned means the whole table was read to discard nearly all of it.",
      instead: "Compare rows returned against rows removed. Index the filtered column, or use a partial index on exactly that condition.",
    },
    {
      mistake: "Raising `work_mem` globally after seeing a spill to disk",
      why: "It is charged per sort node across every connection, so a global increase multiplies into the memory worst case for the whole server.",
      instead: "`SET LOCAL work_mem` inside the transaction that needs it, and fix the low row estimate that made the planner size the sort wrongly.",
    },
    {
      mistake: "Reading `EXPLAIN` without `ANALYZE` and concluding anything about time",
      why: "The costs are arbitrary units and the rows are guesses. A plan can look excellent and run badly, and that output cannot tell you which.",
      instead: "`EXPLAIN (ANALYZE, BUFFERS)`, inside a transaction you roll back if the statement writes.",
    },
  ],

  "jq-filter-tester": [
    {
      mistake: "Expecting `.[]` to give you an array",
      why: "A jq filter emits a STREAM. `.items[] | .name` produces three separate results, and every downstream filter runs once per result rather than once on the collection.",
      instead: "Wrap the whole filter in `[ ... ]` to collect the stream into one array.",
    },
    {
      mistake: "Reading an empty output as a broken filter",
      why: "`select()` emits nothing when its condition is false, and that is not an error. A filter that matches nothing and a filter that is wrong produce identical output.",
      instead: "Build it left to right, and wrap in `[ ... ]` so an empty result shows as `[]` rather than as nothing.",
    },
    {
      mistake: "Trusting that a path with no error is a path that exists",
      why: "`.foo` on an object without `foo` is `null`, and a chain through it stays `null`. A misspelled key and a genuinely absent value are indistinguishable.",
      instead: "Use `has(\"key\")` to tell them apart, and `keys` to see what the object actually contains.",
    },
    {
      mistake: "Assuming a filter that works on one document works on the next",
      why: "`.foo` on `null` is fine and on a number is fatal, so the same filter is silent on missing data and errors on data of the wrong shape.",
      instead: "Add `?` for an optional access, or filter by type first: `.items[] | objects | .name`.",
    },
    {
      mistake: "Building an object from a stream and expecting one object",
      why: "Object construction is a cartesian product over its values. `{n: .items[].name}` produces one object per name, not one object holding all of them.",
      instead: "Collect first: `{names: [.items[].name]}`.",
    },
  ],

  "otel-collector-config-validator": [
    {
      mistake: "Assuming a configured component is a running component",
      why: "The top-level blocks only DECLARE. A component that no pipeline references is inert: the Collector starts, validates, logs nothing, and an unreferenced exporter means telemetry is silently discarded.",
      instead: "Reference every component in a pipeline, or delete the declaration so the config says what it does.",
    },
    {
      mistake: "Putting `memory_limiter` anywhere but first",
      why: "Processors run in list order, so a limiter after another processor cannot protect memory that processor already allocated. The Collector is still killed by the allocation the limiter exists to prevent.",
      instead: "`memory_limiter` first, `batch` last, and anything that filters or samples in between.",
    },
    {
      mistake: "Declaring an extension and not listing it under `service.extensions`",
      why: "Extensions are enabled by the service block. A `health_check` that is only declared does not listen, so a readiness probe against it fails and the pod never becomes ready.",
      instead: "Add every extension you want running to `service.extensions`.",
    },
    {
      mistake: "Copying a config that uses the `logging` exporter",
      why: "It became `debug` in v0.86.0 and the alias was removed in v0.92.0, so a current build refuses to start. Most tutorials still show the old name.",
      instead: "Use the `debug` exporter.",
    },
    {
      mistake: "Relying on the OTLP receiver's default endpoint",
      why: "It moved from `0.0.0.0` to `localhost`. In a container that stops it accepting traffic from anywhere else, and the Collector reports itself healthy while receiving nothing.",
      instead: "Set `endpoint` explicitly. The default has moved once already.",
    },
  ],

  "spf-record-checker": [
    {
      mistake: "Adding one more include to a record already near the limit",
      why: "Ten DNS lookups is a hard cap counted recursively through every `include`. Over it is a permerror, and a permerror means receivers ignore SPF completely, so your own mail stops being authorised too.",
      instead: "Flatten the stable includes to `ip4` and `ip6`, which cost nothing, and leave headroom for vendors adding lookups of their own.",
    },
    {
      mistake: "Treating a softfail as protection",
      why: "`~all` asks receivers to accept the message and mark it. On its own it blocks nothing at all.",
      instead: "Use it while you are still finding senders, then move to `-all`, and publish DMARC so a failure becomes a decision.",
    },
    {
      mistake: "Adding a second SPF TXT record for a new vendor",
      why: "RFC 7208 permits exactly one per domain. Two is a permerror, so both records stop working and the mail that breaks is the mail that was already working.",
      instead: "Merge into one record with an `include:` per sender.",
    },
    {
      mistake: "Appending a sender after the `all` mechanism",
      why: "Mechanisms are evaluated left to right and `all` matches everything, so nothing after it is ever reached. The new sender is simply not authorised.",
      instead: "Add it before the `all` mechanism.",
    },
    {
      mistake: "Keeping `ptr` in the record",
      why: "RFC 7208 says it should not be published. It is slow, several large receivers ignore it, and it still costs one of your ten lookups.",
      instead: "Replace it with `ip4`, `ip6` or an `include` for that sender.",
    },
  ],

  "dmarc-record-checker": [
    {
      mistake: "Publishing `p=none` and considering DMARC done",
      why: "Monitoring mode enforces nothing. Every message that fails DMARC is delivered exactly as before, so the domain is as spoofable as it was without a record.",
      instead: "Read the aggregate reports until every legitimate sender aligns, then move to quarantine and then reject.",
    },
    {
      mistake: "Publishing a policy with no `rua` address",
      why: "Aggregate reports are the only thing that tells you which senders would break under enforcement. Without them there is never a safe moment to raise the policy.",
      instead: "Add `rua=mailto:` before anything else. Reports are daily XML, so a processing service is worth having.",
    },
    {
      mistake: "Leaving `pct` below 100 on a reject policy",
      why: "`pct` applies only to the policy, never to reporting. `pct=25` with `p=reject` means three quarters of spoofed mail falls back to the weaker policy and has a good chance of arriving.",
      instead: "Use it to roll out, then remove it. A record left at `pct=25` is not enforcing.",
    },
    {
      mistake: "Expecting an SPF pass to be a DMARC pass",
      why: "DMARC checks ALIGNMENT: whether the domain that passed SPF matches the From header the recipient sees. A vendor sending as you with their own return path passes SPF and fails DMARC.",
      instead: "Check alignment in the aggregate reports, and use DKIM signing with your own domain for vendors that cannot align SPF.",
    },
    {
      mistake: "Omitting `sp` and assuming subdomains are covered",
      why: "They inherit `p`, which is usually right and is worth stating. Inheritance also silently breaks any subdomain that sends mail it cannot align, and a subdomain nobody watches is the easiest way to spoof a brand.",
      instead: "Set `sp=reject` explicitly if no subdomain sends mail.",
    },
  ],

  "dkim-record-checker": [
    {
      mistake: "Reading an empty `p=` as a missing value",
      why: "RFC 6376 defines a key record with an empty p as REVOKED. A verifier does not conclude the record is incomplete, it concludes the key was withdrawn and fails every signature made with that selector. A trimmed value in a DNS interface publishes a revocation that looks like a typo.",
      instead: "Republish the full key if the selector is still in use. If it is genuinely retired, the empty record is the correct way to say so and the signer should stop using it.",
    },
    {
      mistake: "Leaving `t=y` in after the rollout",
      why: "Testing mode asks verifiers not to act on a DKIM failure. The record exists, the signature is attached, and every check that asks whether DKIM is configured says yes, while nothing is enforced.",
      instead: "Remove it once signatures are verifying in the DMARC aggregate reports. It belongs in the first day and nowhere after.",
    },
    {
      mistake: "Rejoining a split key with a space",
      why: "A key over 255 bytes is published as several TXT strings, and the resolver concatenates them with nothing in between. A separator that survives into the value corrupts the base64, and the chunk boundary lands wherever 255 bytes falls, as often inside a tag name as inside the key.",
      instead: "Join the quoted strings with nothing. Whitespace inside the base64 is permitted by the RFC and stripped before decoding; a character that is not base64 is not.",
    },
    {
      mistake: "Publishing an Ed25519 key on its own",
      why: "RFC 8463 defines ed25519-sha256 and support is far from universal. A receiver that does not implement it has a signature it cannot verify, which under a strict DMARC policy with no SPF alignment means the message does not arrive.",
      instead: "Publish an RSA key under a second selector and sign with both. A verifier uses whichever it understands and ignores the other.",
    },
  ],

  "dns-record-checker": [
    {
      mistake: "Omitting the trailing dot on a target",
      why: "A name without one is relative, so the origin is appended: `mail.example.com` in an MX becomes `mail.example.com.example.com`. The zone loads, the record serves, and mail stops with no error at any stage.",
      instead: "End every fully qualified name with a dot. A single label with no dots is an ordinary relative name and is usually what was meant.",
    },
    {
      mistake: "Adding a TXT record at a name that already has a CNAME",
      why: "RFC 1034 forbids a CNAME coexisting with any other type. Which record a resolver returns then depends on the resolver, so a domain verification added this way breaks the alias intermittently rather than obviously.",
      instead: "Put the verification record at a different name, or replace the CNAME with the target's own records.",
    },
    {
      mistake: "Publishing a second SPF record for a second sender",
      why: "RFC 7208 makes more than one a permerror, and a permerror means SPF is ignored for the domain entirely. Adding a sender this way removes them all, including the ones that were working.",
      instead: "Merge every mechanism into one v=spf1 record, watching the ten lookup limit as you go.",
    },
    {
      mistake: "Pointing an MX at a CNAME",
      why: "RFC 2181 section 10.3 forbids it. Some resolvers chase the alias anyway and some do not, so it works from wherever you tested it and fails elsewhere, which is the hardest kind of mail problem to reproduce.",
      instead: "Point the MX at a name that has A or AAAA records directly.",
    },
    {
      mistake: "Raising the TTL on an address record and leaving it there",
      why: "The TTL is how long you are committed to the current answer. At a day, a failover is invisible to some clients for a day, and the moment you need it short is a day after the moment you could have shortened it.",
      instead: "Keep address records at a few minutes, or drop them a day ahead of a planned change and raise them again after.",
    },
  ],

  "vector-database-sizing-calculator": [
    {
      mistake: "Budgeting quantisation off the vector bytes",
      why: "The HNSW graph is about 145 bytes per vector at M=16 and does not change when the vectors do. Next to a float32 vector that is 2%; next to a binary code it is more than the vector, so a 32x saving on the vectors is nothing like 32x on the index.",
      instead: "Size the graph separately. If it dominates, lower M, which is the parameter that trades links against recall, and measure recall at your own top-k before committing.",
    },
    {
      mistake: "Treating binary quantisation as a replacement for the vectors",
      why: "Recall at one bit per component needs a rescoring pass, and rescoring reads the original float32 vectors. They are still stored. The saving is on the hot path rather than on total storage.",
      instead: "Budget both copies, and compare against int8, which is usually within a point or two of float32 recall with no rescoring pass at all.",
    },
    {
      mistake: "Leaving the payload out of the estimate",
      why: "In a retrieval collection the chunk text beside each vector is routinely larger than the vector. Almost every sizing guide counts vectors and index and stops there.",
      instead: "Store the chunk id rather than the chunk, and fetch the text by primary key after the search returns. That is one lookup for the largest line on the page.",
    },
    {
      mistake: "Sizing the node to the steady state",
      why: "An index build holds the graph under construction alongside the data it is reading, at roughly half as much again as the resident size. A node sized to the steady state is one where the first full rebuild is killed partway through, which is exactly when you are rebuilding after losing a replica.",
      instead: "Size to the build, or build on a larger node and load the result.",
    },
    {
      mistake: "Assuming deleted vectors free their memory",
      why: "An HNSW delete marks the node and leaves it in the graph, because removing it would mean repairing every link that pointed at it. It stays resident and is still traversed during search until a segment rebuild.",
      instead: "Schedule the compaction or optimizer pass your database offers, and check its threshold rather than trusting the default on a collection that churns.",
    },
  ],

  "llm-agent-cost-calculator": [
    {
      mistake: "Estimating cost as turns times the cost of a turn",
      why: "Every request carries the whole conversation, so the input over T turns is the fixed prefix T times plus the increment times T(T-1)/2. At twenty turns the resent history is around 90% of the input tokens, and a linear estimate is off by a factor of five.",
      instead: "Cap the loop, and attack the increment rather than the turn count, because the increment is the term that is squared.",
    },
    {
      mistake: "Optimising the system prompt before the tool results",
      why: "The system prompt is a constant charged once per turn. A tool result is charged once for every turn that follows it, so a token added at turn 3 of 30 is paid for 27 more times. The tool results are usually ten to a hundred times larger to begin with.",
      instead: "Truncate and paginate tool output first, with an explicit marker so the model knows there is more. Halving it roughly halves the quadratic term.",
    },
    {
      mistake: "Enabling prompt caching on an agent that waits for a person",
      why: "The default cache lives five minutes. A loop with a human between turns writes the whole prefix at the write premium on every request and reads none of it back, which costs more than not caching at all.",
      instead: "Use the one hour cache for an interactive agent, or turn caching off. Which one wins depends on how many turns follow the pause.",
    },
    {
      mistake: "Handling the context limit as a slow degradation",
      why: "It is not one. The request is rejected outright, partway through whatever the agent was doing, after the money for every earlier turn has been spent. Long runs are disproportionately the ones already going badly.",
      instead: "Track the running total and compact before the limit: summarise older turns, or drop tool results while keeping the calls that produced them.",
    },
    {
      mistake: "Exposing every tool the platform has",
      why: "Each tool's schema and description is resent on every request whether or not it is called. Forty tools where the run uses four is forty definitions paid for on every turn.",
      instead: "Cache the definitions, then narrow the set to what this agent needs. It usually improves tool selection as well as the bill.",
    },
  ],

  "llm-fine-tuning-cost-calculator": [
    {
      mistake: "Comparing the training run against the prompt",
      why: "Training is a one-off in the tens of dollars. The fine-tuned inference premium is charged on every request forever, and at any real volume it passes the training cost within days. The comparison is between two ongoing costs, not between a one-off and an ongoing one.",
      instead: "Price a month of each and find the break-even. The training run is a rounding error in that arithmetic.",
    },
    {
      mistake: "Comparing against an uncached few-shot prompt",
      why: "Few-shot examples are a fixed prefix, which is exactly what prompt caching is for, so their real cost is a tenth of the input rate. Pricing them at full rate makes fine-tuning look inevitable, and on most realistic inputs it flips the answer.",
      instead: "Put a cache breakpoint after the example block and price it as a cache read before deciding.",
    },
    {
      mistake: "Leaving hourly hosting out of the estimate",
      why: "A deployment billed by the hour costs the same at zero requests as at ten thousand, and there are 730 hours in a month. It never appears in a per-token estimate because it is not a rate per token.",
      instead: "Add it as a fixed monthly line. If the traffic is bursty, check whether the deployment can be torn down between runs.",
    },
    {
      mistake: "Ignoring that the fine-tune retires with its base snapshot",
      why: "The weights are derived from one version of the base model. When the provider retires it the fine-tune goes with it, and the work is repeated. A payback period longer than the snapshot's remaining life is not a payback.",
      instead: "Keep the training data and the evaluation set in version control so retraining is a pipeline, and budget for it at whatever cadence snapshots are retired.",
    },
    {
      mistake: "Fine-tuning on thirty examples",
      why: "A job will run on ten. The difference between the fine-tune and the base model on a set that small is inside the variance, and what comes out reproduces the examples it saw rather than generalising.",
      instead: "Collect fifty at minimum, hold back a validation split, and count the cost of producing good examples in the comparison. It is usually larger than the training run.",
    },
  ],

  "cors-preflight-explainer": [
    {
      mistake: "Using a wildcard origin on a request that sends credentials",
      why: "The browser rejects `Access-Control-Allow-Origin: *` outright when credentials are involved, so the response is blocked even though the server allowed everyone. The error mentions none of this.",
      instead: "Echo the origin literally, set `Access-Control-Allow-Credentials: true`, and add `Vary: Origin`.",
    },
    {
      mistake: "Not routing OPTIONS on the path",
      why: "A JSON content type triggers a preflight, and a router that only handles POST answers the preflight with 404 or 405. The real request is never sent, so the server logs show nothing at all.",
      instead: "Handle OPTIONS on every path a browser calls cross-origin, and set `Access-Control-Max-Age` so it is not repeated per request.",
    },
    {
      mistake: "Forgetting to list `Authorization` in Allow-Headers",
      why: "It is a non-safelisted request header like any other. It both triggers the preflight and has to be named in the response, and it feels like part of the protocol rather than something you added.",
      instead: "List every custom header explicitly. With credentials, `*` is taken literally and matches nothing.",
    },
    {
      mistake: "Echoing the origin without `Vary: Origin`",
      why: "Any shared cache stores the first origin's response and serves it to the next. That breaks the second origin and can hand one tenant a response authorised for another.",
      instead: "Send `Vary: Origin` whenever the allowed origin is computed from the request.",
    },
    {
      mistake: "Expecting to read any response header from JavaScript",
      why: "Only seven are readable cross-origin. Everything else is on the wire and visible in the network tab while `headers.get()` returns null, which reads as the server not sending it.",
      instead: "Add the header to `Access-Control-Expose-Headers`.",
    },
  ],

  "rag-chunking-planner": [
    {
      mistake: "Treating overlap as a percentage added to the corpus",
      why: "The window advances by size minus overlap, so the stride divides the corpus. 512 with 128 of overlap embeds a third more tokens, not a quarter more, and it is paid again on every full re-index.",
      instead: "Compute from the stride. Split on structure so boundaries fall between paragraphs, which needs far less overlap than a fixed window.",
    },
    {
      mistake: "Sizing chunks against the embedding model's input limit",
      why: "A model with an 8,000 token window will embed 8,000 token chunks happily. Retrieving five of them then needs 40,000 tokens of context, and the truncation happens at request time.",
      instead: "Size against the context you reserved for retrieved text, divided by how many chunks you retrieve.",
    },
    {
      mistake: "Chunking with no overlap at all",
      why: "A passage spanning a boundary is split, and neither half contains the whole answer, so neither retrieves well. It presents as the model being unable to answer a question whose answer is definitely in the corpus.",
      instead: "Ten to twenty percent of the chunk size, or split on structure.",
    },
    {
      mistake: "Budgeting the vectors and forgetting the index",
      why: "An HNSW graph adds a neighbour list per node, and the working set has to be resident in memory for queries to be fast rather than merely correct.",
      instead: "Budget both. float16 halves the vectors and product quantisation cuts further, both at a recall cost worth measuring.",
    },
    {
      mistake: "Estimating tokens per document from the character count",
      why: "Characters divided by four is off by up to 69% on real content, and the whole plan is built on that one number.",
      instead: "Measure it with a real tokenizer. The token counter on this site does it in your browser.",
    },
  ],

  "promql-linter": [
    {
      mistake: "Writing a label matcher regex as a substring search",
      why: "Prometheus anchors matcher regexes as `^(?:...)$`, so `{job=~\"api\"}` does not match `api-server`. The query returns no series and nothing errors.",
      instead: "Use `{job=~\".*api.*\"}` for a substring, or `{job=\"api\"}` for an exact match, which is faster because it uses the index.",
    },
    {
      mistake: "Aggregating counters and then taking the rate",
      why: "Counter resets are per series. Summing first means one process restarting drags the total down, and the reset correction cannot tell that from a genuine decrease. The query runs and returns wrong numbers exactly during a deploy.",
      instead: "Rate first, aggregate second: `sum(rate(x[5m]))`, never `rate(sum(x)[5m:])`.",
    },
    {
      mistake: "Passing raw bucket counters to histogram_quantile",
      why: "Bucket series are cumulative since process start, so the quantile describes every request ever served. It barely moves, which during an incident looks like stability.",
      instead: "`histogram_quantile(0.99, sum by (le) (rate(x_bucket[5m])))`. The `le` label is the bucket boundary and the function cannot work without it.",
    },
    {
      mistake: "Choosing a range window without checking the scrape interval",
      why: "rate() needs two samples in the window to compute anything. At a 15s scrape, `[15s]` holds one and returns nothing, and `[30s]` empties whenever a single scrape is missed.",
      instead: "At least four times the scrape interval, so `[1m]` at 15s. That survives one missed scrape.",
    },
    {
      mistake: "Using a bare comparison on a graph",
      why: "`up > 5` filters rather than returning true or false: series that do not satisfy it disappear entirely, which reads as missing data rather than as a low value.",
      instead: "Add `bool` to get 1 and 0. Leave it off for alerting rules, where an empty result correctly means no alert.",
    },
  ],

  "prometheus-relabel-tester": [
    {
      mistake: "Writing a relabel regex as a substring search",
      why: "Prometheus anchors every regex as `^(?:...)$`, so `regex: api` does not match `api-server`. On a `keep` rule that drops every target, with nothing logged.",
      instead: "Write `.*api.*` when you mean a substring, or match the whole value. This is the single most common relabeling mistake.",
    },
    {
      mistake: "Assuming a replace rule that does not match will clear the label",
      why: "It is a silent no-op. The target label keeps whatever it already had, nothing is logged, and the config reads as correct.",
      instead: "Check the source value against the regex in the trace. An empty source value usually means the source label does not exist on that target.",
    },
    {
      mistake: "Using a regex with no capture group and the default replacement",
      why: "The default `replacement` is `$1`. With no group in the regex, `$1` expands to an empty string, and an empty replacement DELETES the target label rather than setting it.",
      instead: "Add the capture group, or set `replacement` explicitly to the literal you want.",
    },
    {
      mistake: "Giving labeldrop or labelkeep source_labels",
      why: "Both match against label NAMES and ignore values. Prometheus rejects the whole configuration at load rather than ignoring the field, so the server does not start.",
      instead: "Use the regex alone. It selects which label names are removed or kept.",
    },
    {
      mistake: "Building a label that starts with a double underscore and expecting it to survive",
      why: "Every `__` label is discarded once relabeling finishes, with `__name__` the only exception. That is why `__tmp_` is the convention for scratch values.",
      instead: "Copy the value to a name without the prefix in a later rule if it needs to be stored.",
    },
  ],

  "llm-token-counter": [
    {
      mistake: "Budgeting from characters divided by four",
      why: "The rule is calibrated on English prose and fails in both directions elsewhere: measured, it is 24% high on English, 25% low on a JSON policy, 66% low on base64 and 69% low on Japanese.",
      instead: "Count the real text. If you cannot, size the budget for the worst case rather than the average, because the error depends on content you often do not control.",
    },
    {
      mistake: "Counting with the wrong encoding",
      why: "`cl100k_base` and `o200k_base` produce different counts for the same text, and the gap is largest on code and non-English content. Both numbers look perfectly plausible.",
      instead: "`o200k_base` for GPT-4o and the o-series, `cl100k_base` for GPT-4, GPT-3.5 Turbo and the embedding models. Chunking for a vector store is almost always the second one.",
    },
    {
      mistake: "Treating a GPT count as a Claude or Gemini count",
      why: "Neither vocabulary is published, so there is nothing to compute against. The vocabularies differ most on exactly the code and non-English text where an accurate number matters.",
      instead: "Use Anthropic's `count_tokens` endpoint or Gemini's `countTokens`. A scaled GPT number is a guess wearing a decimal point.",
    },
    {
      mistake: "Counting the prompt text and calling it the request",
      why: "Role wrappers, tool definitions, system prompts and images all add tokens that never appear in the text you pasted. Tool definitions in particular are paid on every single request.",
      instead: "Count each part and add them, then check the total against the context window rather than against the model's advertised size.",
    },
    {
      mistake: "Leaving special token literals in untrusted text",
      why: "`<|im_start|>` and friends encode to one control token, not to their characters. Text from a user or a scraped document can restructure or terminate a prompt with them.",
      instead: "Strip or escape them at the boundary. Most libraries throwing on them is a guard, not a fix: the text still reaches your prompt.",
    },
  ],

  "llm-inference-speed-calculator": [
    {
      mistake: "Buying a faster GPU to make generation faster",
      why: "Decode reads every active weight once per token, so it is bounded by memory bandwidth rather than by arithmetic. A card with more compute and the same bandwidth generates at the same rate.",
      instead: "Compare memory bandwidth, not TFLOPS, for generation. Compute is what improves prefill and time to first token.",
    },
    {
      mistake: "Quoting one tokens-per-second number for a model",
      why: "Prefill and decode are bounded by different resources and differ by orders of magnitude. A model that processes 3,000 prompt tokens a second may generate 40.",
      instead: "State both, and say which one your complaint is about. Lag before the first token is prefill; slow writing is decode.",
    },
    {
      mistake: "Assuming offload cost is proportional to the layers moved",
      why: "Every token passes through every layer, so the times add and the rates combine harmonically. The last few layers on the CPU dominate the total, which is why 90% on the GPU can be twice the speed of 70%.",
      instead: "Solve for the largest `--n-gpu-layers` that fits and use it. Freeing memory for a few more layers is worth more than the count suggests.",
    },
    {
      mistake: "Sizing a mixture of experts by its total parameters",
      why: "All experts are resident and only a few are read per token, so memory follows the total and speed follows the active count. Treating them as one number is wrong in both directions.",
      instead: "Check the total against your memory and the active count against your bandwidth.",
    },
    {
      mistake: "Treating the efficiency figures as measurements",
      why: "The bandwidth efficiency and compute utilisation used here are assumptions, and real runtimes vary with batch size, attention implementation and thermal headroom.",
      instead: "Set them from your own measurements if you have any. Estimates of this shape usually land within 10 to 15%, which is not the same as being right.",
    },
  ],

  "llm-quantization-comparison": [
    {
      mistake: "Multiplying parameters by 0.5 bytes for a 4-bit quantisation",
      why: "K-quants are mixed precision, so Q4_K_M measures about 4.84 bits per weight. On a 70B model that is roughly 7 GB more than a flat four bits predicts, which is the difference between fitting on two 24 GB cards and not.",
      instead: "Use the measured width for the quantisation you are actually running. Even Q8_0 is 8.5 bits, because every block of 32 weights carries a scale.",
    },
    {
      mistake: "Applying one model's measured width to another",
      why: "The high-precision tensors are a fixed set, so their share depends on the shape of the model. The same quant lands a few percent wider on a model with a large vocabulary relative to its depth.",
      instead: "Treat the figure as a median with a range around it, and leave that margin when a decision is close.",
    },
    {
      mistake: "Comparing quantisations on file size alone",
      why: "The KV cache is not in the file. At long context it can exceed the weights, so two quants that look far apart on disk can be nearly identical in what they need to run.",
      instead: "Compare total memory at the context you intend to serve, which is what the table on this page reports.",
    },
    {
      mistake: "Assuming the quality cost scales smoothly with the bits",
      why: "From 8 to 5 bits the cost is small. Below about four it falls off sharply, and faster on small models than large ones, because a small model has less redundancy to lose.",
      instead: "Prefer a larger model at a narrower quant down to roughly three bits per weight. Below that, prefer the smaller model at a wider one.",
    },
    {
      mistake: "Picking the narrowest quantisation that fits",
      why: "Memory left unused buys nothing. Accuracy given away does not come back.",
      instead: "Take the widest quantisation that fits at your real context and batch size.",
    },
  ],

  "what-llm-can-i-run": [
    {
      mistake: "Sizing on the model file alone",
      why: "The KV cache at a long context can exceed the weights, and it is the term nobody budgets for. A 7B at Q4 is about a 4 GB download and will not run in 4 GB of VRAM at any useful context.",
      instead: "Budget the weights, the cache at the context you actually intend to use, and an overhead allowance. The cache is the one that grows.",
    },
    {
      mistake: "Using attention heads instead of KV heads",
      why: "Grouped-query attention shares one key and value across several queries, and the two counts differ by up to eight times. The cache then comes out multiples too large, and people buy hardware they never needed.",
      instead: "Read `num_key_value_heads` from the model config, not `num_attention_heads`. Every architecture on this page carries both.",
    },
    {
      mistake: "Assuming a mixture of experts runs at its total size, or at its total speed",
      why: "Memory follows the total parameter count because every expert stays resident. Speed follows the active count because only a few are read per token. Mixing them up is wrong in both directions at once.",
      instead: "Check the total against your memory and the active count against your bandwidth. A mixture is often the fastest thing that fits.",
    },
    {
      mistake: "Reading all of a Mac's memory as available to the GPU",
      why: "The default wired limit leaves roughly a quarter to a third unreachable, so a 64 GiB machine offers about 48 GiB before anything else is running.",
      instead: "Plan against the wired limit, and raise it deliberately with `sudo sysctl iogpu.wired_limit_mb` if you need to. Leave the system its share.",
    },
    {
      mistake: "Treating fits as usable",
      why: "A 70B squeezed onto a small card at 1.5 tokens a second technically fits and is unusable for anything interactive. Fit and speed are separate questions and only one of them is about memory.",
      instead: "Set a speed floor before you choose. Decode speed is bandwidth divided by the bytes read per token, so a smaller model on the same card is the usual fix.",
    },
  ],

  "llm-vram-calculator": [
    {
      mistake: "Multiplying parameters by 0.5 bytes for a 4-bit quantisation",
      why: "GGUF K-quants are mixed precision, so `q4_K_M` averages about 4.85 bits per weight. On a 70B model that is 39.8 GiB rather than 32.9 GiB, and the 7 GiB difference decides whether it fits.",
      instead: "Use the real average for the quantisation you are running. Even `q8_0` is 8.5 bits, because every block of 32 weights carries a 16-bit scale.",
    },
    {
      mistake: "Sizing the KV cache from the attention head count",
      why: "Grouped-query attention shares one K and V across several queries, so the cache is sized by KV heads. Llama 3.1 70B has 64 attention heads and 8 KV heads, so the attention count overstates the cache eightfold.",
      instead: "Use `num_key_value_heads` from the model's config, not `num_attention_heads`.",
    },
    {
      mistake: "Budgeting the weights and treating the cache as a rounding error",
      why: "The KV cache is linear in context length and in concurrent sequences, while the weights are fixed. At 128k context an 8B model needs several times more memory for its cache than for its weights.",
      instead: "Budget at the context and concurrency you intend to serve, not at the default. Quantising the cache to `q8_0` halves it and is usually the cheapest lever.",
    },
    {
      mistake: "Assuming another GPU always buys more usable memory",
      why: "Tensor parallelism needs the attention head count to divide by the GPU count, and a KV head cannot be split at all. With more GPUs than KV heads the heads are replicated and the total cache grows rather than shrinking.",
      instead: "Keep the tensor-parallel size at or below the KV head count and use pipeline parallelism above it.",
    },
    {
      mistake: "Filling the card to the last gigabyte",
      why: "vLLM reserves a fraction of the device up front through `gpu_memory_utilization`, which defaults to 0.9, and a long prefill allocates activation buffers this arithmetic does not model.",
      instead: "Leave a real margin. A plan that needs the final 5% of the card will not start under default settings.",
    },
  ],

  "llm-context-window-planner": [
    {
      mistake: "Sizing the prompt against the context window and stopping there",
      why: "`max_tokens` reserves space in the same window. A prompt that fits alone overflows once the answer's budget is added, and the failure is a rejected request or a response that stops mid-sentence.",
      instead: "Budget prompt plus `max_tokens` against the window, not the prompt alone.",
    },
    {
      mistake: "Setting `max_tokens` from the expected answer length with thinking on",
      why: "Reasoning tokens are output tokens and count against the same cap. On a hard task they can consume the whole budget, producing a response that hit the limit having said nothing readable.",
      instead: "Several times the expected answer on demanding work, and branch on the stop reason so truncation is detected.",
    },
    {
      mistake: "Treating a comfortable margin as settled",
      why: "History grows every turn without anyone deciding it should. A margin that looks fine at turn three is gone by turn thirty, and nothing prompts you to look.",
      instead: "Decide the eviction strategy now, before you need it: compaction, clearing old tool results, or your own truncation.",
    },
  ],

  "llm-prompt-caching-planner": [
    {
      mistake: "Caching a prefix that is read once",
      why: "A write costs 1.25x the input rate at five minutes and 2x at one hour, against 1x for sending it uncached. Below the break-even, caching is a cost.",
      instead: "Cache what is read at least twice on the five minute TTL, three times on the hour.",
    },
    {
      mistake: "Assuming a prompt caches because you set `cache_control`",
      why: "A prefix under the model's minimum is silently not cached. No error, no warning, and the cache-creation count comes back zero. The minimum ranges from 512 to 4096 tokens and is not lower on newer models as a rule.",
      instead: "Check the minimum for your specific model, and verify with `cache_read_input_tokens` on a real response.",
    },
    {
      mistake: "Interpolating anything dynamic into the system prompt",
      why: "Caching is a prefix match, and the render order is tools, then system, then messages. A timestamp, a user id or an unsorted JSON serialization near the front invalidates everything after it, on every request.",
      instead: "Stable content first, volatile content after the last breakpoint. Inject per-request context as a later message.",
    },
  ],

  "llm-api-cost-calculator": [
    {
      mistake: "Multiplying `input_tokens` by the input rate",
      why: "With caching on that field is the uncached remainder, not the prompt. A dashboard built on it under-reports by exactly as much as the cache is working.",
      instead: "Add `cache_creation_input_tokens` and `cache_read_input_tokens` before multiplying, at their own rates.",
    },
    {
      mistake: "Trying to cut an output-dominated bill with prompt caching",
      why: "Caching touches input only, and output is priced several times higher. On a workload dominated by output it changes nothing measurable.",
      instead: "Ask for less: a conciseness instruction or a lower effort level. Trim the prompt when input dominates, not before.",
    },
    {
      mistake: "Pricing against a published rate table",
      why: "Rates change, introductory pricing expires, and negotiated or partner-platform rates differ from list. A forecast built on someone else's table drifts from the invoice with nothing to signal it.",
      instead: "Use the rates on your own invoice. This tool takes them as input for exactly that reason.",
    },
  ],

  "llm-model-cost-comparison": [
    {
      mistake: "Applying one model's measured token counts to another model's rates",
      why: "A cheaper model usually needs more tokens for the same task: more retries, longer reasoning, more tool calls to reach the same answer. Pricing one measurement against both rate cards systematically flatters the cheaper side, sometimes by more than the rate difference itself.",
      instead: "Run both models over the same sample of real work, measure each, then price each against its own rates. A ratio from one measurement is a hypothesis.",
    },
    {
      mistake: "Comparing on the input rate",
      why: "Output is priced several times higher almost everywhere, so on a typical workload the output rate decides the ranking and the input rate is a rounding difference. It also means prompt caching, which only touches input, will not reorder the two.",
      instead: "Compare on output first. Treat input-side optimisation as secondary unless your workload is genuinely prompt-heavy and answer-light.",
    },
    {
      mistake: "Treating a cheaper model with a smaller context window as a substitute",
      why: "Cost per request is irrelevant for a request that cannot be made. The same applies to the per-response output ceiling, which is a separate and much smaller limit than the window.",
      instead: "Check your longest prompt against the smaller window and your longest expected answer against the smaller output cap before this is a choice at all.",
    },
  ],

  "llm-rate-limit-planner": [
    {
      mistake: "Checking the request limit and assuming you fit",
      why: "Three limits are enforced separately and only the smallest matters. A generous request limit means nothing if the token limit permits a fraction of that throughput.",
      instead: "Divide each token limit by the tokens a request uses. The smallest resulting rate is your real ceiling.",
    },
    {
      mistake: "Expecting prompt caching to relieve the rate limit",
      why: "Caching cuts the price of a cached read to a tenth. It does not shrink the prompt, so those tokens count in full against the input limit. A workload caching made affordable can still be throttled.",
      instead: "Budget cost on the cached split and rate limits on total prompt size. They are different numbers.",
    },
    {
      mistake: "Treating a per-minute limit as a per-minute budget",
      why: "Enforcement is continuous, not reset on the minute. Sending a minute's traffic in ten seconds hits the limit even though the average is fine, and that shape comes from concurrency rather than throughput.",
      instead: "Cap concurrency, throttle on `x-ratelimit-remaining`, and honour `retry-after` rather than a fixed backoff.",
    },
  ],

  // --- Cost & compliance ---------------------------------------------------

  "cloud-waste-calculator": [
    {
      mistake: "Running a one-off cleanup and calling it done",
      why: "Nothing changed about how resources are created, so the same categories are back within a quarter. Snapshots in particular grow by a constant amount every week forever.",
      instead: "Lifecycle policies with expiries, and an owner tag required at creation so the next audit is a list of people to ask.",
    },
    {
      mistake: "Deleting unattached storage without finding an owner",
      why: "The instance it belonged to is gone, so there is nothing to trace it back to, and a volume with no attachment may be next week's restore. This is why nobody deletes them: the blocker is attribution, not effort.",
      instead: "Tag at creation. Treat the counts here as a question for an owner, not a delete list.",
    },
    {
      mistake: "Looking at instances and ignoring the network",
      why: "NAT gateways charge per hour and per gigabyte processed, and one left in an emptied subnet is often the single largest line in a torn-down environment. Load balancers with no healthy targets bill the same way.",
      instead: "Audit gateways and balancers alongside compute. A VPC endpoint frequently replaces a NAT gateway outright.",
    },
  ],

  "cloud-tagging-policy-validator": [
    {
      mistake: "Allowing two capitalisations of the same tag key",
      why: "Keys are case-sensitive, so `CostCenter` and `costcenter` are separate tags. Every report grouped by one omits the resources carrying the other, and because the grand total is unchanged the gap never announces itself.",
      instead: "Pick one form and delete the other rule, before the tags are in use. Cost allocation history is not restated.",
    },
    {
      mistake: "Rolling the tag out first and activating it afterwards",
      why: "A tag produces nothing in cost reports until its key is activated as a cost allocation tag, and activation applies from that point forward only. Every day in between is a day of history you cannot break down later.",
      instead: "Activate each key as it is defined, before the rollout.",
    },
    {
      mistake: "Writing a policy without `enforced_for` and expecting it to prevent anything",
      why: "A policy with no enforcement is a compliance report. Non-compliant resources are created successfully and appear in a report afterwards, which is not what most people believe they configured.",
      instead: "Add `enforced_for` once the existing estate complies. Enforcing before that blocks legitimate work.",
    },
  ],
};
