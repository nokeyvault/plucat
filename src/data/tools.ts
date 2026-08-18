// Registry for the free tools section (/tools/*).
//
// Single source of truth: the index page, the sitemap, the nav and the
// "related tools" strip on each tool page all read from here, so adding a
// tool is one entry plus its page file.
//
// Every tool runs entirely in the visitor's browser. Nothing they paste is
// uploaded, which is both true and the reason these are safe to publish: we
// never hold a customer's IAM policy or Terraform state.

/**
 * Categories group the tools in the nav dropdown and on the hub. Order here is
 * the order they appear everywhere.
 *
 * Grouped by **platform**, not by what the tool does. People arrive holding a
 * Kubernetes problem or a Terraform problem, so everything Kubernetes sits
 * together regardless of whether it validates or generates. Grouping by verb
 * was tried first and split the two Kubernetes tools across the menu, which is
 * precisely where someone would expect to find them side by side.
 *
 * **`blurb` and `intro` are two different things and neither substitutes for
 * the other.** The blurb is one line, used as the subhead and folded into the
 * meta description, so it is written to the 160 character ceiling in
 * SEO-STANDARDS.md. The intro is body copy for the category page itself.
 *
 * The intro exists because a category page with a heading, a one-line subhead
 * and a grid of cards is a menu, not a page: there is nothing on it that an
 * answer engine can quote and nothing that tells a visitor what the category
 * covers before they start reading tool names. Each one names the real
 * entities (the setting, the format, the specification) because that is what
 * both an answer engine and a reader match on. Keep them specific, and do not
 * pad one to match the length of another.
 */
export const TOOL_CATEGORIES = [
  {
    key: "kubernetes",
    name: "Kubernetes",
    blurb: "Validate the manifests you have, or generate the one you need.",
    intro:
      "Most Kubernetes failures are decided before anything reaches the cluster: an apiVersion removed two releases ago, a selector that matches no pods, a memory limit below the request, a probe that restarts a container while it is still starting. These tools read the YAML you already have and name the exact line, and the generators produce manifests with probes, limits and security context filled in rather than left out.",
  },
  {
    key: "observability",
    name: "Observability",
    blurb: "Why the target is not scraped, and why the query returns nothing.",
    intro:
      "Prometheus fails quietly. A relabel regex is anchored at both ends, so a rule written as a substring search drops every target with nothing logged. A replace whose regex does not match changes nothing and reports nothing. A label beginning with a double underscore is discarded when relabeling finishes, so a value that was built correctly is simply absent. These tools trace what the configuration actually does, rule by rule, against the labels a target really arrives with.",
  },
  {
    key: "kafka",
    name: "Kafka",
    blurb: "The config that decides whether a message survives, and the bytes on the wire.",
    intro:
      "Kafka's durability is a property of three settings agreeing, not one: acks on the producer, min.insync.replicas on the topic, and the replication factor it is checked against. Get the combination wrong and you lose messages on a broker failure with nothing in the logs to say so. These tools check producer, broker, topic and Connect config against Kafka's own generated ConfigDef data for versions 2.5 through 4.1, decode what is actually on the wire, and size partitions, segments and rebalance timing.",
  },
  {
    key: "terraform",
    name: "Terraform",
    blurb: "Check it parses, and format it the way terraform fmt would.",
    intro:
      "Terraform tells you about a syntax error at plan time and about everything else much later. These tools parse HCL in your browser to catch what a plan will not: a dynamic block iterating the wrong collection, a moved block that will not match, a variable with no validation, a provider constraint that lets a major version through. Rules fire only on literal values, so anything behind a variable or a module input is reported as unknown rather than guessed at.",
  },
  {
    key: "ci",
    name: "CI and automation",
    blurb: "The workflow file that runs with your secrets, and the bill it generates.",
    intro:
      "A GitHub Actions workflow is a program that runs with a token and your secrets, triggered by events that people outside your repository control. Two configurations turn that into remote code execution and both look like ordinary CI: pull_request_target checking out the fork's code, and untrusted event data interpolated into a shell script. The bill has its own surprises, because minutes are multiplied by platform and rounded up per job, so a macOS matrix leg costs ten times a Linux one.",
  },
  {
    key: "postgres",
    name: "Postgres",
    blurb: "Where the memory goes, and where the query time went.",
    intro:
      "Two questions, both answerable with arithmetic that almost nobody does. work_mem is allocated per sort or hash node rather than per connection, so a query with three sorts takes it three times and a server sized on connections alone has a margin that does not exist. And in an EXPLAIN plan the time printed on a node is per loop, so a node showing under a millisecond across two thousand loops is where the query actually went.",
  },
  {
    key: "docker",
    name: "Docker",
    blurb: "What the image will actually do once it is built and running.",
    intro:
      "A Dockerfile that builds is not a Dockerfile that is right. The layer order that invalidates your cache on every commit, the shell form of CMD that swallows SIGTERM, the implicit :latest tag, and depends_on meaning something different in Compose than anything in Kubernetes are all silent at build time. These tools read Dockerfiles, Compose files and image references, and convert between docker run, Compose and Kubernetes manifests.",
  },
  {
    key: "redis",
    name: "Redis",
    blurb: "Which slot a key lands in, and what the bytes on the wire actually say.",
    intro:
      "Redis memory is not the sum of your values. Encoding decides it, and crossing a threshold like hash-max-listpack-entries can multiply the footprint of the same data several times over. In a cluster, which of the 16384 slots a key hashes to decides whether a multi-key command runs at all. These tools calculate slots and memory, decode RESP2 and RESP3, read INFO, SLOWLOG and MEMORY output, and generate redis.conf, ACL and sentinel config from a form rather than a blank file.",
  },
  {
    key: "mcp",
    name: "MCP",
    blurb: "Why the server will not start, and what the client actually sees.",
    intro:
      "Model Context Protocol servers fail in ways that produce no error: a stray print statement corrupts the stdio transport because stdout is the transport, an empty capabilities object means the client lists no tools, and a null id that base JSON-RPC 2.0 allows is forbidden in MCP. These tools validate MCP client config, check the initialize handshake, lint tool definitions, and decode the JSON-RPC frames on both sides of the connection.",
  },
  {
    key: "ai",
    name: "AI infrastructure",
    blurb: "The bytes on the wire, the schema the API accepts, and what it costs.",
    intro:
      "The deterministic half of running a model in production: the SSE frames a streaming endpoint sends, the JSON Schema subset a strict tool call accepts, the difference between max_tokens and the context window, and what a cache write costs against a cache read. These tools take token counts as input rather than estimating them, because an approximate token count is wrong by an unpredictable margin on code and a confidently wrong number is worse than none.",
  },
  {
    key: "email",
    name: "Email and DNS",
    blurb: "The records that decide whether your mail arrives, and whether anything resolves.",
    intro:
      "SPF, DKIM and DMARC are single TXT records, and all three fail in ways that look like success. SPF has a hard limit of ten DNS lookups counted recursively through every include, and exceeding it is a permerror, which means receivers ignore the record entirely: it stops authorising your own mail as well as blocking anyone else's. A DKIM record with an empty p is not incomplete, it is a revocation. DMARC at p=none reports and enforces nothing, which is the correct place to start and where most domains stop. Underneath all three is the zone itself, where a target missing its trailing dot silently becomes a name that does not exist. These tools read the record and name what it actually does.",
  },
  {
    key: "web",
    name: "Web security",
    blurb: "The headers that decide what a browser will let your page do.",
    intro:
      "A Content-Security-Policy that parses is not a policy that protects anything. unsafe-inline in script-src defeats the header's main purpose, a missing default-src leaves every undeclared directive open, and object-src or base-uri left unset are the two most commonly forgotten. These tools read the header you are actually sending and say which directives are doing work and which are decorative.",
  },
  {
    key: "aws",
    name: "AWS",
    blurb: "Policies and buckets: who can actually reach what.",
    intro:
      "IAM is an evaluation order, not a list of permissions: an explicit Deny anywhere wins, a Condition that never matches makes an Allow dead, and a wildcard in a Principal on a resource policy opens it to every account in AWS. These tools evaluate a request against real policy documents rather than scoring them, decode ARNs and presigned URLs, and generate S3 bucket policies whose output is fed back through the analyzer on this site.",
  },
  {
    key: "azure",
    name: "Azure",
    blurb: "What the role actually grants, and what the token actually opens.",
    intro:
      "Azure RBAC has one rule that is read backwards more often than any other: NotActions is a SUBTRACTION from a single role definition, not a deny. A custom role written to withhold an action withholds it only from that role, so a principal who also holds Contributor still has it, and the only real deny in Azure is a deny assignment, which RBAC cannot create. Storage SAS tokens have the matching property: once issued, an account or service SAS cannot be revoked without rotating the account key.",
  },
  {
    key: "gcp",
    name: "Google Cloud",
    blurb: "Who can actually reach it, and which credential never expires.",
    intro:
      "GCP IAM is additive down the resource hierarchy and a child cannot revoke what was granted above it, so a resource's own policy tells you what was granted there rather than who can reach it. allAuthenticatedUsers is not your organisation: it is any Google account in existence. And a downloaded service account key is the one credential in Google Cloud with no expiry and no rotation, which is why every alternative Google offers hands you an hour-long token instead.",
  },
  {
    key: "data",
    name: "Data formats",
    blurb: "Is it valid, where exactly is it wrong, and what does it become.",
    intro:
      "The answer that matters is which line and column is wrong and why, in words. These tools parse JSON, YAML, Avro and protobuf with their own linters rather than reporting whatever the runtime happened to say, because a JSON error message that changes between Node versions and never mentions a trailing comma is not good enough for a tool whose whole job is naming the broken line.",
  },
  {
    key: "encoding",
    name: "Encode & decode",
    blurb: "Read what an encoded string actually says, and what it cost to get there.",
    intro:
      "Every encoder here handles the case that breaks the naive one: UTF-8 rather than Latin-1 in base64, the difference between encodeURIComponent and a form-encoded space, base64url against standard base64 in a JWT, and the Unicode that punycode turns into a lookalike domain. Each tool says what the string decodes to and what it cannot tell you, so a clean decode never implies the contents were verified.",
  },
  {
    key: "cryptography",
    name: "Cryptography",
    blurb: "Which algorithm for which job, and what each digest is safe for.",
    intro:
      "Hashing a password with SHA-256 is fast, which is exactly what makes it the wrong choice. These tools identify a hash or a password hash from its shape alone, compute digests with the Web Crypto API in your browser, and say which algorithm belongs to which job: bcrypt, scrypt or Argon2 for passwords, SHA-256 for integrity, HMAC for authentication, and why MD5 and SHA-1 survive in checksums but not in signatures.",
  },
  {
    key: "secrets",
    name: "Identifiers",
    blurb: "Generate a value that has to be unique, and understand what it encodes.",
    intro:
      "A UUID carries its version in one nibble and, in v1 and v7, a timestamp you can read back out. Which version you pick decides whether your values sort by creation time and how badly they fragment a database index. Generation here uses crypto.getRandomValues with rejection sampling rather than Math.random and a modulo, because a modulo over a random byte quietly makes the low values more likely.",
  },
  {
    key: "general",
    name: "Networking & scheduling",
    blurb: "The things you end up looking up on some ad-filled site instead.",
    intro:
      "Two things nobody does in their head correctly: what a CIDR block actually contains, and when a cron expression will next fire. A /26 gives you 59 usable addresses in a VPC rather than 62, because AWS reserves five per subnet. A cron expression with both day-of-month and day-of-week set runs on either, not both, which is the single most misread rule in crontab. These tools show the answer against a real address space and a real timeline.",
  },
  {
    key: "cloud",
    name: "Cost & compliance",
    blurb: "Where the money goes, and how far along your controls already are.",
    intro:
      "Cloud waste is mostly a small number of resource types left running: unattached volumes, idle load balancers, old snapshots, and instances sized for a launch that never came. The calculator here takes your own rates and excludes any category you give a count for without one, rather than estimating from a bundled price list that would rot with nothing to notice. The tagging validator checks a policy against the key rules that actually bite, starting with tag keys being case sensitive on every major provider.",
  },
] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES)[number]["key"];

export interface Tool {
  slug: string;
  name: string;
  /** Short label for nav/related strips. */
  short: string;
  tagline: string;
  /** Meta description and index-card body. */
  description: string;
  /** SVG path `d`, 24x24, stroked. */
  icon: string;
  /** Live tools have a page; "soon" ones render as a disabled card. */
  status: "live" | "soon";
  category: ToolCategory;
  /** Primary search intent this page targets, used in the H1 subhead. */
  keyword: string;
  /**
   * Tools a visitor could have wanted instead of this one, each with the reason
   * they might be on the wrong page.
   *
   * This exists because the category strip below every tool cannot do the job.
   * It lists siblings, so it can never connect the three token decoders, which
   * sit in three different categories, and it says nothing about WHY you would
   * switch. A bare link does not disambiguate: the 2026-07-30 audit asked for
   * "distinct framing and cross-links or they split the signal", and the
   * framing is the half that has to be written by hand.
   *
   * Use it only for pairs that are genuinely mistakable. It is not a related
   * tools field; the category strip already does that, for free.
   *
   * The target key is `to`, and NOT a second slug key, which is load-bearing.
   * Several scripts derive the registry's slug list by matching every slug
   * assignment across this whole file, so a nested one would silently add
   * phantom entries to that list and to anything counted from it.
   *
   * Do not write the matched pattern out literally anywhere in this file, not
   * even inside a comment. Doing exactly that while explaining this rule added
   * a phantom entry the checker then reported as a live tool with no page.
   */
  seeAlso?: { to: string; why: string }[];
}

export const TOOLS: Tool[] = [
  {
    slug: "terraform-scanner",
    name: "Terraform Validator & Formatter",
    short: "Terraform validator",
    tagline: "Does it parse, and is it formatted?",
    description:
      "Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs.",
    icon: "M12 2 2 7l10 5 10-5-10-5Z M2 17l10 5 10-5 M2 12l10 5 10-5",
    status: "live",
    category: "terraform",
    keyword: "terraform validator formatter",
  },
  {
    slug: "kubernetes-yaml-generator",
    name: "Kubernetes YAML Generator",
    short: "YAML generator",
    tagline: "Answer a few questions, get a manifest",
    description:
      "Generate Kubernetes manifests from a short form: Deployment, Service, Ingress, PVC and HPA, with probes and resource limits filled in sensibly.",
    icon: "M5 3h8l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M13 3v5h5 M9 14h6 M12 11v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes yaml generator",
  },
  {
    slug: "kubernetes-yaml-validator",
    name: "Kubernetes YAML Validator",
    short: "YAML validator",
    tagline: "Is this YAML valid, and where is it wrong?",
    description:
      "Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language.",
    icon: "M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes yaml validator",
  },
  {
    slug: "iam-policy-analyzer",
    name: "AWS IAM Policy Validator & Analyzer",
    short: "IAM validator",
    tagline: "Valid JSON? And what does it grant?",
    description:
      "Validate an AWS IAM policy and see what it actually grants: wildcards, escalation paths, and the exact line and column of any JSON error.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.75 11.5h4.5v3.5h-4.5z M10.75 11.5v-1.25a1.25 1.25 0 0 1 2.5 0v1.25",
    status: "live",
    category: "aws",
    keyword: "aws iam policy validator",
  },
  {
    slug: "kubernetes-rollout-timing",
    name: "Kubernetes Rollout & Probe Timing",
    short: "Rollout timing",
    tagline: "Restart loops, capacity dips and stuck drains",
    description:
      "Work out how long a Kubernetes rollout really takes, and how long a container gets to start before the liveness probe kills it.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7v5l3.5 2 M3.5 8.5 6 10",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes liveness probe restart maxunavailable",
  },
  {
    slug: "kubernetes-service-checker",
    name: "Kubernetes Service Checker",
    short: "Service checker",
    tagline: "Will this Service have any endpoints?",
    description:
      "Find out why a Kubernetes Service has no endpoints. Compares the selector against the pod template labels and names the key that is wrong.",
    icon: "M5 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M7 7h5a2 2 0 0 1 2 2v6a2 2 0 0 0 2 2h1 M14 7h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service no endpoints selector",
  },
  {
    slug: "kubernetes-network-policy-viewer",
    name: "Kubernetes Network Policy Viewer",
    short: "Network policy viewer",
    tagline: "What can reach what, and what just broke",
    description:
      "Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny.",
    icon: "M12 2v6 M12 16v6 M5 12H2 M22 12h-3 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6.5 6.5 9 9 M17.5 17.5 15 15",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes network policy visualizer",
  },
  {
    slug: "kubernetes-manifest-diff",
    name: "Kubernetes Manifest Diff",
    short: "Manifest diff",
    tagline: "What actually changed",
    description:
      "Compare two sets of Kubernetes manifests by meaning, not by text. Key order and fields the cluster wrote itself are ignored.",
    icon: "M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4 M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4 M12 8v8 M9.5 12h5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes manifest diff yaml",
  },
  {
    slug: "kubernetes-resource-calculator",
    name: "Kubernetes Resource Calculator",
    short: "Resource calculator",
    tagline: "What these manifests actually reserve",
    description:
      "Add up Kubernetes CPU and memory requests across every container and replica, with the QoS class per workload and the nodes it needs.",
    icon: "M4 20V10 M10 20V4 M16 20v-7 M22 20H2",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes resource requests limits calculator",
  },
  {
    slug: "kubernetes-rbac-viewer",
    name: "Kubernetes RBAC Viewer",
    short: "RBAC viewer",
    tagline: "Who can actually do what",
    description:
      "See who can actually do what from Kubernetes Roles and bindings, with the routes to cluster-admin named: impersonate, escalate and bind.",
    icon: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M3 20a6 6 0 0 1 12 0 M17 11l2 2 4-4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes rbac permissions viewer",
  },
  {
    slug: "kubernetes-deployment-generator",
    name: "Kubernetes Deployment Generator",
    short: "Deployment generator",
    tagline: "See the capacity dip before you deploy",
    description:
      "Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale.",
    icon: "M4 6h16v5H4z M4 13h16v5H4z M8 8.5h.01 M8 15.5h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes deployment yaml generator",
  },
  {
    slug: "kubernetes-service-generator",
    name: "Kubernetes Service Generator",
    short: "Service generator",
    tagline: "port, targetPort, and which one you meant",
    description:
      "Generate a Kubernetes Service with the port fields explained: targetPort defaults to port, not to your container's, which breaks quietly.",
    icon: "M5 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M7 7h5a2 2 0 0 1 2 2v6a2 2 0 0 0 2 2h1 M14 7h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service yaml generator",
  },
  {
    slug: "kubernetes-statefulset-generator",
    name: "Kubernetes StatefulSet Generator",
    short: "StatefulSet generator",
    tagline: "Stable names, and volumes that outlive you",
    description:
      "Generate a StatefulSet with its volume claim template and the headless Service it requires.",
    icon: "M4 6h16v4H4z M4 14h16v4H4z M7 8h.01 M7 16h.01 M12 10v4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes statefulset generator",
  },
  {
    slug: "kubernetes-qos-class-calculator",
    name: "Kubernetes QoS Class Calculator",
    short: "QoS calculator",
    tagline: "And where you sit in the eviction order",
    description:
      "Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it.",
    icon: "M4 20V9 M10 20V4 M16 20v-8 M22 20H2 M7 6l3-3 3 3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes qos class guaranteed burstable besteffort",
  },
  {
    slug: "kubernetes-node-capacity-calculator",
    name: "Kubernetes Node Capacity Planner",
    short: "Node capacity",
    tagline: "Allocatable is not capacity",
    description:
      "Work out what a Kubernetes node can really schedule once kube-reserved, system-reserved and the eviction threshold are taken out.",
    icon: "M4 5h16v6H4z M4 13h16v6H4z M7 8h.01 M7 16h.01 M11 8h6 M11 16h6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes node allocatable capacity calculator",
  },
  {
    slug: "kubernetes-max-pods-calculator",
    name: "Kubernetes Max Pods per Node Calculator",
    short: "Max pods",
    tagline: "The ENI limit, not the 110 default",
    description:
      "Find the real pod ceiling for a Kubernetes node. On EKS the VPC CNI caps it by ENIs per instance type, not by the 110 default.",
    icon: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 6l2.5 2.5 M18 18l-2.5-2.5",
    status: "live",
    category: "kubernetes",
    keyword: "eks max pods per node eni calculator",
  },
  {
    slug: "kubernetes-label-selector-tester",
    name: "Kubernetes Label Selector Tester",
    short: "Selector tester",
    tagline: "Which key failed, not just that one did",
    description:
      "Test a label selector against a set of objects and see exactly which key failed and why.",
    icon: "M4 7h16 M4 12h10 M4 17h7 M15 15l3 3 4-5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes label selector matchexpressions tester",
  },
  {
    slug: "kubernetes-taint-toleration-tester",
    name: "Kubernetes Taint & Toleration Tester",
    short: "Taint tester",
    tagline: "Tolerations permit, they do not attract",
    description:
      "Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 11h6 M12 8v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes taint toleration tester nodeselector",
  },
  {
    slug: "kubernetes-name-validator",
    name: "Kubernetes Resource Name Validator",
    short: "Name validator",
    tagline: "RFC 1123 subdomain, label, or 1035",
    description:
      "Check Kubernetes object names against the rule that actually applies to them.",
    icon: "M4 7h16v10H4z M8 11h8 M8 14h4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes name validator dns-1123",
  },
  {
    slug: "kubernetes-label-validator",
    name: "Kubernetes Label & Annotation Validator",
    short: "Label validator",
    tagline: "Why your image tag is not a legal label",
    description:
      "Validate label keys, label values and annotations against their real limits.",
    icon: "M20 12 12 4H5a1 1 0 0 0-1 1v7l8 8Z M8.5 8.5h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes label annotation validator",
  },
  {
    slug: "container-image-reference-parser",
    name: "Docker Container Image Reference Parser",
    short: "Image parser",
    tagline: "Is that a registry or a Docker Hub user?",
    description:
      "Break an image reference into registry, namespace, repository, tag and digest, fully qualified.",
    icon: "M4 8.5 12 4l8 4.5v7L12 20l-8-4.5Z M12 12v8 M4 8.5 12 13l8-4.5",
    status: "live",
    category: "docker",
    keyword: "docker image reference parser tag digest",
  },
  {
    slug: "crashloopbackoff-guide",
    name: "Kubernetes CrashLoopBackOff Guide",
    short: "CrashLoopBackOff",
    tagline: "The status is a timer, not a cause",
    description:
      "Where to actually look when a pod is in CrashLoopBackOff, in the order that finds it fastest.",
    icon: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 8v4.5 M12 16h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes crashloopbackoff how to fix",
  },
  {
    slug: "kubernetes-tls-certificate-decoder",
    name: "Kubernetes TLS Certificate Decoder",
    short: "TLS decoder",
    tagline: "When it expires, and what it covers",
    description:
      "Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order.",
    icon: "M12 2 4 5v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V5l-8-3Z M8.5 11.5h7 M8.5 14.5h4",
    status: "live",
    category: "kubernetes",
    keyword: "tls certificate decoder kubernetes secret",
  },
  {
    slug: "kubernetes-service-account-token-decoder",
    name: "Kubernetes ServiceAccount Token Decoder",
    short: "SA token decoder",
    tagline: "Bound or legacy, and when it dies",
    description:
      "Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires.",
    icon: "M4 6h16v4H4z M4 14h9v4H4z M17 14h3v4h-3z M7 8h.01 M7 16h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service account token decoder",
    seeAlso: [
      {
        to: "jwt-decoder",
        why: "if the token did not come from a cluster, because that reads any JWT without expecting the Kubernetes claims",
      },
    ],
  },
  {
    slug: "kubernetes-image-pull-secret-generator",
    name: "Kubernetes imagePullSecret Generator",
    short: "imagePullSecret",
    tagline: "The registry URL nobody gets right",
    description:
      "Build a Kubernetes imagePullSecret that works. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, or the pull is anonymous.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M9 6h4v4H9z M3 15h11a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z M17 11a3 3 0 1 1 4 2.8V17h-4Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes imagepullsecret dockerconfigjson generator",
  },
  {
    slug: "cert-manager-certificate-generator",
    name: "Kubernetes cert-manager Certificates",
    short: "cert-manager generator",
    tagline: "Issuer scope, and the rate limit that costs a week",
    description:
      "Generate a Kubernetes cert-manager Certificate and Issuer. issuerRef never crosses namespaces, and the Let's Encrypt rate limit costs a week.",
    icon: "M12 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M9 14.5V21l3-2 3 2v-6.5",
    status: "live",
    category: "kubernetes",
    keyword: "cert-manager certificate generator",
  },
  {
    slug: "flux-helmrelease-generator",
    name: "Kubernetes Flux HelmRelease Generator",
    short: "Flux generator",
    tagline: "With the source it cannot work without",
    description:
      "Generate a Flux HelmRelease together with its HelmRepository or GitRepository source.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 12 19 5 M12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M5.5 18.5 9 15",
    status: "live",
    category: "kubernetes",
    keyword: "flux helmrelease generator",
  },
  {
    slug: "helm-chart-generator",
    name: "Kubernetes Helm Chart Generator",
    short: "Helm scaffold",
    tagline: "Chart.yaml, values, and working templates",
    description:
      "Scaffold a Kubernetes Helm chart with templates that indent correctly, and the difference between version and appVersion explained.",
    icon: "M12 3 4 7v10l8 4 8-4V7l-8-4Z M12 12l8-4 M12 12v9 M12 12 4 8",
    status: "live",
    category: "kubernetes",
    keyword: "helm chart generator scaffold",
  },
  {
    slug: "argocd-application-generator",
    name: "Kubernetes Argo CD Application Generator",
    short: "Argo CD generator",
    tagline: "The defaults that are off, turned on",
    description:
      "Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 3v9l6.5 6.5 M12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M17 3l4 2-2 4",
    status: "live",
    category: "kubernetes",
    keyword: "argocd application yaml generator",
  },
  {
    slug: "kubernetes-ingress-generator",
    name: "Kubernetes Ingress Generator",
    short: "Ingress generator",
    tagline: "pathType, and the TLS secret that fails quietly",
    description:
      "Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly.",
    icon: "M12 3v5 M5 21v-6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v6 M9 8h6 M3 21h18",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes ingress yaml generator",
  },
  {
    slug: "kubernetes-hpa-generator",
    name: "Kubernetes HPA Generator",
    short: "HPA generator",
    tagline: "Why it says unknown and never scales",
    description:
      "Generate a Kubernetes HPA on autoscaling/v2. CPU targets are a percentage of the request, so a pod without one reports unknown and never scales.",
    icon: "M4 20V8 M10 20v-6 M16 20V4 M22 20H2 M13 7l3-3 3 3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes hpa autoscaler generator",
  },
  {
    slug: "kubernetes-security-context-generator",
    name: "Kubernetes SecurityContext Generator",
    short: "SecurityContext generator",
    tagline: "Pod level, container level, and which wins",
    description:
      "Generate a hardened Kubernetes securityContext, with which fields exist at pod level, which at container level, and which one wins.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.5 12.5l1.8 1.8 3.7-3.8",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes securitycontext generator hardening",
  },
  {
    slug: "kubernetes-probe-generator",
    name: "Kubernetes Probe Generator",
    short: "Probe generator",
    tagline: "How long it gets to start before liveness kills it",
    description:
      "Generate liveness, readiness and startup probes, with the startup budget worked out and drawn to scale.",
    icon: "M3 12h4l2-7 4 14 2-7h6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes liveness readiness probe generator",
  },
  {
    slug: "kubernetes-pvc-generator",
    name: "Kubernetes PVC Generator",
    short: "PVC generator",
    tagline: "Access modes your storage can actually do",
    description:
      "Generate a PersistentVolumeClaim, with the access mode checked against what real storage backends support.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3Z M4 7c0 1.7 3.6 3 8 3s8-1.3 8-3 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes pvc generator persistentvolumeclaim",
  },
  {
    slug: "kubernetes-resource-quota-generator",
    name: "Kubernetes ResourceQuota Generator",
    short: "ResourceQuota generator",
    tagline: "And the LimitRange that stops it breaking deploys",
    description:
      "Generate a ResourceQuota with the matching LimitRange, because the two are only safe together.",
    icon: "M4 5h16v14H4z M4 10h16 M9 10v9 M12 5v5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes resourcequota limitrange generator",
  },
  {
    slug: "kubernetes-cronjob-generator",
    name: "Kubernetes CronJob Generator",
    short: "CronJob generator",
    tagline: "The fields that decide whether it runs",
    description:
      "Generate a CronJob with a timezone, a starting deadline and a hard timeout.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5V12l3 1.8 M17 3.5l2.5 2 M7 3.5 4.5 5.5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes cronjob generator yaml",
  },
  {
    slug: "kubernetes-network-policy-generator",
    name: "Kubernetes NetworkPolicy Generator",
    short: "NetworkPolicy generator",
    tagline: "With the DNS rule already in it",
    description:
      "Generate a Kubernetes NetworkPolicy that does not break DNS, with the cloud metadata endpoint excluded from broad CIDR rules.",
    icon: "M12 2v6 M12 16v6 M5 12H2 M22 12h-3 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6.5 6.5 9 9 M17.5 17.5 15 15 M6.5 17.5 9 15",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes network policy generator",
  },
  {
    slug: "kubernetes-rbac-generator",
    name: "Kubernetes RBAC Generator",
    short: "RBAC generator",
    tagline: "And what it actually grants",
    description:
      "Generate a Role or ClusterRole with its binding, checked by our own RBAC analyzer.",
    icon: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M3 20a6 6 0 0 1 12 0 M17 11l2 2 4-4 M18 17h5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes rbac role generator",
  },
  {
    slug: "kubernetes-pdb-generator",
    name: "Kubernetes PodDisruptionBudget Generator",
    short: "PDB generator",
    tagline: "Can this budget ever be satisfied?",
    description:
      "Generate a PodDisruptionBudget and find out how many pods it actually leaves evictable.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 12h6 M12 9v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes poddisruptionbudget generator",
  },
  {
    slug: "kubernetes-api-deprecation-checker",
    name: "Kubernetes API Deprecation Checker",
    short: "Deprecation checker",
    tagline: "What breaks on the next upgrade",
    description:
      "Paste your manifests, pick a target version, and see which objects stop applying and which break later.",
    icon: "M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes deprecated api checker",
  },
  {
    slug: "kubeconfig-viewer",
    name: "Kubernetes Kubeconfig Viewer",
    short: "Kubeconfig viewer",
    tagline: "Read it without handing it to anyone",
    description:
      "See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M14.5 9.5a2 2 0 1 0-2.8 1.8L9 14v1.5h1.5L11 15h1v-1h1l.8-.8a2 2 0 0 0 .7-3.7Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubeconfig viewer decoder",
  },
  {
    slug: "kubernetes-quantity-parser",
    name: "Kubernetes Quantity Parser",
    short: "Quantity parser",
    tagline: "What 512Mi, 100m and 1e3 actually mean",
    description:
      "Convert and validate Kubernetes resource quantities: millicores to cores, Mi to MB, and every suffix the API server accepts.",
    icon: "M4 7h16 M4 12h10 M4 17h13 M18 15l3 2-3 2",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes cpu millicore memory unit converter",
  },
  {
    slug: "kubernetes-yaml-splitter",
    name: "Kubernetes Multi-Document YAML Splitter",
    short: "YAML splitter",
    tagline: "One file per object, in apply order",
    description:
      "Split a multi-document manifest into one file per object, with the original text preserved comment for comment.",
    icon: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
    status: "live",
    category: "kubernetes",
    keyword: "split multi document kubernetes yaml",
  },
  {
    slug: "env-to-configmap",
    name: "Kubernetes .env to ConfigMap & Secret",
    short: ".env converter",
    tagline: "Split the credentials out on the way",
    description:
      "Turn a .env file into a Kubernetes ConfigMap and Secret, with credentials split out automatically and the keys envFrom silently drops named.",
    icon: "M5 3h9l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M14 3v5h5 M8 13h8 M8 16.5h5",
    status: "live",
    category: "kubernetes",
    keyword: "env file to kubernetes configmap",
  },
  {
    slug: "kubernetes-secret-decoder",
    name: "Kubernetes Secret Decoder",
    short: "Secret decoder",
    tagline: "See what is actually in there",
    description:
      "Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M8.5 12h7 M8.5 15h4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes secret decoder base64",
  },
  {
    slug: "cidr-calculator",
    name: "VPC Subnet & CIDR Calculator",
    short: "CIDR calculator",
    tagline: "How many hosts, and does it overlap?",
    description:
      "Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one.",
    icon: "M3 12h18 M12 3v18 M5.6 5.6l12.8 12.8 M18.4 5.6 5.6 18.4",
    status: "live",
    category: "general",
    keyword: "vpc subnet cidr calculator",
  },
  {
    slug: "cron-expression-parser",
    name: "Cron Expression Explainer",
    short: "Cron explainer",
    tagline: "What it means, and when it next runs",
    description:
      "Turn a cron expression into a sentence with its next six run times, and catch the trap: day-of-month and day-of-week are ORed, not ANDed.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7v5l3.5 2",
    status: "live",
    category: "general",
    keyword: "cron expression parser explainer",
  },
  {
    slug: "vpc-subnet-planner",
    name: "VPC Subnet Planner",
    short: "Subnet planner",
    tagline: "Lay out the whole VPC at once",
    description:
      "Lay out every subnet in an AWS VPC at once, with the five addresses AWS reserves per subnet already taken off the usable count.",
    icon: "M4 5h16v5H4z M4 14h7v5H4z M13 14h7v5h-7z",
    status: "live",
    category: "general",
    keyword: "vpc subnet planner terraform",
  },
  {
    slug: "cron-expression-generator",
    name: "Cron Expression Generator",
    short: "Cron generator",
    tagline: "Pick a schedule, get the expression",
    description:
      "Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5v4.5l3 1.8 M9.5 12h5",
    status: "live",
    category: "general",
    keyword: "cron expression generator",
  },
  {
    slug: "json-validator",
    name: "JSON Validator & Formatter",
    short: "JSON validator",
    tagline: "Valid? And where exactly is it wrong?",
    description:
      "Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment.",
    icon: "M8 4H6a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h2 M16 4h2a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "data",
    keyword: "json validator formatter",
  },
  {
    slug: "yaml-validator",
    name: "YAML Validator",
    short: "YAML validator",
    tagline: "The line, the column, and the reason",
    description:
      "Validate any YAML and get the exact position of a syntax error in plain language.",
    icon: "M4 6h16 M4 12h10 M4 18h13 M18 9l3 3-3 3",
    status: "live",
    category: "data",
    keyword: "yaml validator online",
  },
  {
    slug: "yaml-json-converter",
    name: "YAML to JSON Converter",
    short: "YAML/JSON converter",
    tagline: "Either direction, and what it costs",
    description:
      "Convert YAML to JSON or back, with the direction detected automatically and key order preserved.",
    icon: "M4 8h13l-3-3 M20 16H7l3 3",
    status: "live",
    category: "data",
    keyword: "yaml to json converter",
  },
  {
    slug: "base64-encode-decode",
    name: "Base64 Encoder & Decoder",
    short: "Base64",
    tagline: "Both directions, UTF-8 done right",
    description:
      "Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.",
    icon: "M4 7h6v10H4z M14 7h6v4h-6z M14 13h6v4h-6z",
    status: "live",
    category: "encoding",
    keyword: "base64 encode decode",
  },
  {
    slug: "unix-timestamp-converter",
    name: "Unix Timestamp Converter",
    short: "Timestamp",
    tagline: "Seconds or milliseconds? It says which",
    description:
      "Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5V12l3.5 2",
    status: "live",
    category: "encoding",
    keyword: "unix timestamp converter",
  },
  {
    slug: "dockerfile-linter",
    name: "Dockerfile Linter",
    short: "Dockerfile linter",
    tagline: "What this image will do to you later",
    description:
      "Check a Dockerfile for what costs you later: unpinned base images, containers running as root, and credentials baked into a layer forever.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M14 11h4v4h-4z M9 6h4v4H9z M3 15h18a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z",
    status: "live",
    category: "docker",
    keyword: "dockerfile linter best practices",
  },
  {
    slug: "docker-run-to-kubernetes",
    name: "docker run to Kubernetes YAML",
    short: "docker run converter",
    tagline: "And the flags that have no equivalent",
    description:
      "Turn a docker run command into a Kubernetes Deployment and Service, with the flags that have no equivalent named rather than dropped.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M9 6h4v4H9z M3 15h11a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z M17 4l4 4-4 4 M21 8h-6",
    status: "live",
    category: "docker",
    keyword: "docker run to kubernetes yaml converter",
  },
  {
    slug: "csp-evaluator",
    name: "CSP Evaluator",
    short: "CSP evaluator",
    tagline: "Does this policy actually stop anything?",
    description:
      "Paste a Content-Security-Policy header and find out what it really enforces.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.5 12.5l1.8 1.8 3.7-3.8",
    status: "live",
    category: "web",
    keyword: "content security policy checker",
  },
  {
    slug: "jwt-decoder",
    name: "JWT Decoder & Inspector",
    short: "JWT decoder",
    tagline: "Read the claims, and what is wrong with them",
    description:
      "Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.",
    icon: "M4 6h16v4H4z M4 14h9v4H4z M17 14h3v4h-3z",
    status: "live",
    category: "encoding",
    keyword: "jwt decoder online",
    // The hub of the four token decoders. This one reads any JWT and judges it
    // as a JWT; the other three know what a specific system does with the
    // claims, which is the part a generic decoder cannot tell you.
    seeAlso: [
      {
        to: "kafka-oauth-token-decoder",
        why: "if the token is a Kafka SASL/OAUTHBEARER one, because that also checks which claim supplies the principal for ACLs",
      },
      {
        to: "kubernetes-service-account-token-decoder",
        why: "if it came out of a Kubernetes pod, because that also tells you whether it is a bound or a legacy token",
      },
      {
        to: "docker-registry-token-decoder",
        why: "if it came from a registry login, because that decodes the repository and action scopes it grants",
      },
    ],
  },
  {
    slug: "hash-generator",
    name: "Hash Generator",
    short: "Hash generator",
    tagline: "MD5 through SHA-512, and which to trust",
    description:
      "Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser.",
    icon: "M9 3 7 21 M17 3l-2 18 M4 8.5h17 M3 15.5h17",
    status: "live",
    category: "cryptography",
    keyword: "sha256 md5 hash generator",
  },
  {
    slug: "which-cryptography-algorithm",
    name: "Which Algorithm Should I Use?",
    short: "Algorithm chooser",
    tagline: "The right one, and the wrong ones",
    description:
      "Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness.",
    icon: "M12 3 4 7v6c0 5 3.4 8.9 8 10 4.6-1.1 8-5 8-10V7l-8-4Z M12 8v5 M12 16h.01",
    status: "live",
    category: "cryptography",
    keyword: "which hashing algorithm should i use",
  },
  {
    slug: "uuid-generator",
    name: "UUID Generator",
    short: "UUID generator",
    tagline: "v4 for random, v7 for sortable",
    description:
      "Generate UUIDs in bulk, version 4 or the newer time-ordered version 7, in any format you need.",
    icon: "M4 7h16v10H4z M8 11h.01 M12 11h.01 M16 11h.01 M8 14h8",
    status: "live",
    category: "secrets",
    keyword: "uuid generator v4 v7",
  },
  {
    slug: "iam-policy-evaluator",
    name: "AWS IAM Policy Evaluator",
    short: "IAM evaluator",
    tagline: "Is this actually allowed?",
    description:
      "Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 12.5l2 2 4.5-4.5",
    status: "live",
    category: "aws",
    keyword: "iam policy simulator evaluator",
  },
  {
    slug: "cloud-waste-calculator",
    name: "Cloud Waste Calculator",
    short: "Waste calculator",
    tagline: "Estimate what you are burning",
    description:
      "Estimate what idle instances, unattached disks, stale snapshots and orphaned IPs cost you, priced at rates you enter rather than a table that goes stale.",
    icon: "M12 1v22 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "live",
    category: "cloud",
    keyword: "cloud waste calculator",
  },
  {
    slug: "s3-bucket-policy-analyzer",
    name: "AWS S3 Bucket Policy Analyzer",
    short: "S3 policy analyzer",
    tagline: "Is this bucket actually public?",
    description:
      "Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing.",
    icon: "M4 7h16l-1.4 12.3a2 2 0 0 1-2 1.7H7.4a2 2 0 0 1-2-1.7Z M4 7c0-1.6 3.6-2.9 8-2.9s8 1.3 8 2.9-3.6 2.9-8 2.9S4 8.6 4 7Z",
    status: "live",
    category: "aws",
    keyword: "s3 bucket policy analyzer",
    seeAlso: [
      {
        to: "gcp-storage-bucket-analyzer",
        why: "for the same question on Cloud Storage, where per-object ACLs are a second access system a policy audit does not see",
      },
    ],
  },
  {
    slug: "s3-bucket-policy-generator",
    name: "AWS S3 Bucket Policy Generator",
    short: "S3 policy generator",
    tagline: "Pick a pattern, get a safe policy",
    description:
      "Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails.",
    icon: "M4 7h16l-1.4 12.3a2 2 0 0 1-2 1.7H7.4a2 2 0 0 1-2-1.7Z M4 7c0-1.6 3.6-2.9 8-2.9s8 1.3 8 2.9-3.6 2.9-8 2.9S4 8.6 4 7Z M12 11v6 M9 14h6",
    status: "live",
    category: "aws",
    keyword: "s3 bucket policy generator",
  },
  {
    slug: "aws-arn-decoder",
    name: "AWS ARN Decoder",
    short: "ARN decoder",
    tagline: "Split it up, and check it is right",
    description:
      "Break an AWS ARN into its fields and catch what makes one silently match nothing: wrong partition, missing region, or bucket versus object.",
    icon: "M4 8h16 M4 16h16 M9 4 7 20 M17 4l-2 16",
    status: "live",
    category: "aws",
    keyword: "aws arn decoder parser",
    seeAlso: [
      {
        to: "gcp-resource-name-parser",
        why: "for the same job on GCP, where one ARN is replaced by four different name forms",
      },
    ],
  },
  {
    slug: "cloud-tagging-policy-validator",
    name: "Cloud Tagging Policy Validator",
    short: "Tag policy validator",
    tagline: "The tags your cost report will be missing",
    description:
      "Check an AWS Organizations tag policy or a tag list against your naming rules, and find the resources that will fall out of cost allocation.",
    icon: "M9 4.5h6v2.5H9z M9 5.75H7a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6.75a1 1 0 0 0-1-1h-2 M9.5 13l2 2 3.5-3.5",
    status: "live",
    category: "cloud",
    keyword: "aws tag policy validator",
  },
  {
    slug: "docker-compose-to-kubernetes",
    name: "Docker Compose to Kubernetes",
    short: "Compose converter",
    tagline: "And why depends_on has no equivalent",
    description:
      "Turn a docker-compose.yml into Kubernetes Deployments, Services and PVCs, with the parts that do not translate named rather than dropped.",
    icon: "M2 4h6v4H2z M2 10h6v4H2z M2 16h6v4H2z M10 12h3.5 M12.5 10l2 2-2 2 M19 8l3.5 2v4l-3.5 2-3.5-2v-4Z",
    status: "live",
    // Docker, not Kubernetes. The rule is to categorise by what the visitor is
    // holding, and they are holding a Compose file. Same call as the docker run
    // converter, which is recorded in the engine README.
    category: "docker",
    keyword: "docker compose to kubernetes converter",
  },
  {
    slug: "ingress-to-gateway-api",
    name: "Kubernetes Ingress to Gateway API",
    short: "Ingress to Gateway API",
    tagline: "Which annotations silently stop working",
    description:
      "Convert a Kubernetes Ingress to Gateway API, with every controller annotation classified: direct equivalent, filter, or no equivalent at all.",
    icon: "M5 3v18 M19 3v18 M9 12h6.5 M13 9.5 15.5 12 13 14.5",
    status: "live",
    category: "kubernetes",
    keyword: "ingress to gateway api converter",
  },
  {
    slug: "kubernetes-manifest-visualizer",
    name: "Kubernetes Manifest Visualizer",
    short: "Manifest visualizer",
    tagline: "What points at what, and what points at nothing",
    description:
      "See the object graph in a bundle of Kubernetes manifests: what points at what, and every reference that points at nothing.",
    icon: "M12 6.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M5 21.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M12 6.5v4 M12 10.5H5V16 M12 10.5h7V16 M17 18l4 4 M21 18l-4 4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes manifest reference graph missing configmap",
  },
  {
    slug: "kubernetes-patch-tester",
    name: "Kubernetes Patch Tester",
    short: "Patch tester",
    tagline: "Which --type, and what it deletes",
    description:
      "Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.",
    icon: "M3 5h11v11H3z M6 9h5 M6 12h3 M14 13h7v7h-7z M17.5 15v3 M16 16.5h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubectl patch strategic merge json",
  },
  {
    slug: "kubectl-jsonpath-tester",
    name: "Kubernetes kubectl JSONPath Tester",
    short: "JSONPath tester",
    tagline: "kubectl's dialect, not generic JSONPath",
    description:
      "Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print.",
    icon: "M9 4H7a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h2 M9.5 12h.01 M13 12h.01 M16.5 12h.01 M19 9.5 21.5 12 19 14.5",
    status: "live",
    category: "kubernetes",
    keyword: "kubectl jsonpath tester expression",
  },
  {
    slug: "confluent-wire-format-decoder",
    name: "Kafka Confluent Wire Format Decoder",
    short: "Wire format decoder",
    tagline: "The five junk bytes in front of your payload",
    description:
      "Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.",
    icon: "M3 7h3v10H3z M8 7h8v10H8z M10 7v10 M12 7v10 M14 7v10 M18 7h3v10h-3z",
    status: "live",
    category: "kafka",
    keyword: "confluent wire format schema id",
  },
  {
    slug: "kafka-key-partition-mapper",
    name: "Kafka Key to Partition Mapper",
    short: "Key to partition",
    tagline: "Which partition does this key land on?",
    description:
      "Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.",
    icon: "M4 3v18 M7 7h13 M7 12h7 M7 17h10",
    status: "live",
    category: "kafka",
    keyword: "kafka partitioner calculator murmur2 which partition does a key go to",
  },
  {
    slug: "kafka-topic-name-validator",
    name: "Kafka Topic Name Validator",
    short: "Topic name validator",
    tagline: "Legal, risky, or 249 characters too long?",
    description:
      "Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.",
    icon: "M3 5h18v8H3z M7 9h3.5 M13.5 9h3.5 M9.5 16.5 12 14 14.5 16.5 M6 20h12",
    status: "live",
    category: "kafka",
    keyword: "kafka topic name validator rules",
  },
  {
    slug: "kafka-replication-safety-checker",
    name: "Kafka Replication Safety Checker",
    short: "Replication safety",
    tagline: "How many brokers can you lose",
    description:
      "Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.",
    icon: "M3 3h18v5H3z M3 9.5h18v5H3z M3 16h18v5H3z M7 5.5h.01 M7 12h.01 M7 18.5h.01",
    status: "live",
    category: "kafka",
    keyword: "kafka min.insync.replicas acks replication factor",
  },
  {
    slug: "kafka-producer-config-linter",
    name: "Kafka Producer Config Linter",
    short: "Producer config linter",
    tagline: "Will it start, and will it lose a record?",
    description:
      "Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.",
    icon: "M3 5h14 M3 10h9 M3 15h14 M14 19.5l2.5 2.5L22 16",
    status: "live",
    category: "kafka",
    keyword: "kafka producer acks idempotence config",
  },
  {
    slug: "kafka-message-decoder",
    name: "Kafka Message Payload Decoder",
    short: "Message decoder",
    tagline: "The first five bytes are usually not data",
    description:
      "Decode a Kafka record payload from base64 or hex and find out what it actually is.",
    icon: "M4 7h16v10H4z M8 7v10 M12 10h6 M12 13h4",
    status: "live",
    category: "kafka",
    keyword: "kafka message payload decoder base64 hex confluent magic byte",
  },
  {
    slug: "kafka-connect-source-generator",
    name: "Kafka Connect Source Connector Generator",
    short: "Connect source generator",
    tagline: "tasks.max is a ceiling, not a count",
    description:
      "Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.",
    icon: "M4 6h6v12H4z M14 9l6 3-6 3z M10 12h4",
    status: "live",
    category: "kafka",
    keyword: "kafka connect source connector generator jdbc debezium",
  },
  {
    slug: "kafka-connect-sink-generator",
    name: "Kafka Connect Sink Connector Generator",
    short: "Connect sink generator",
    tagline: "A dead letter queue with no context headers is a pile of records",
    description:
      "Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.",
    icon: "M14 6h6v12h-6z M4 9l6 3-6 3z M10 12h4",
    status: "live",
    category: "kafka",
    keyword: "kafka connect sink connector generator dead letter queue",
  },
  {
    slug: "kafka-connect-smt-builder",
    name: "Kafka Connect SMT Chain Builder",
    short: "SMT builder",
    tagline: "The order is the transforms list",
    description:
      "Build a single message transform chain and see what each transform does to a record that does not match its expectations.",
    icon: "M4 8h4l3 8h4l3-8h2 M4 16h4",
    status: "live",
    category: "kafka",
    keyword: "kafka connect smt transforms single message transform builder",
  },
  {
    slug: "mirrormaker2-config-generator",
    name: "Kafka MirrorMaker 2 Config Generator",
    short: "MirrorMaker 2",
    tagline: "It renames every topic by default",
    description:
      "Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.",
    icon: "M7 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M17 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M10 10h4 M14 12h-4",
    status: "live",
    category: "kafka",
    keyword: "kafka mirrormaker 2 config generator replication cross cluster",
  },
  {
    slug: "kafka-reassignment-json-generator",
    name: "Kafka Partition Reassignment Generator",
    short: "Reassignment generator",
    tagline: "The throttle is not optional",
    description:
      "Generate the reassignment JSON and the three commands that go with it, including the throttle.",
    icon: "M4 7h10l-3-3 M20 17H10l3 3 M4 7v4 M20 17v-4",
    status: "live",
    category: "kafka",
    keyword: "kafka partition reassignment json generator throttle rebalance",
  },
  {
    slug: "strimzi-resource-generator",
    name: "Strimzi Kafka Resource Generator",
    short: "Strimzi resources",
    tagline: "Without the cluster label, nothing happens",
    description:
      "Generate Strimzi Kafka, KafkaTopic and KafkaUser resources. Without the strimzi.io/cluster label the operator ignores them silently.",
    icon: "M12 3l8 4v10l-8 4-8-4V7z M12 12l8-4 M12 12v8 M12 12L4 8",
    status: "live",
    category: "kafka",
    keyword: "strimzi kafkatopic kafkauser generator kubernetes operator",
  },
  {
    slug: "kafka-mtls-config-generator",
    name: "Kafka mTLS Config Generator",
    short: "mTLS generator",
    tagline: "The certificate is the identity",
    description:
      "Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.",
    icon: "M12 3l7 4v5c0 4-3 7-7 8-4-1-7-4-7-8V7z M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M12 14v3",
    status: "live",
    category: "kafka",
    keyword: "kafka mtls keystore truststore generator keytool principal mapping",
  },
  {
    slug: "schema-registry-config-generator",
    name: "Kafka Schema Registry Config Generator",
    short: "Schema Registry",
    tagline: "The compatibility direction is your deployment order",
    description:
      "Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.",
    icon: "M6 4h9l3 3v13H6z M9 9h6 M9 12h6 M9 15h4",
    status: "live",
    category: "kafka",
    keyword: "confluent schema registry config generator compatibility backward forward",
  },
  {
    slug: "kafka-exactly-once-config-generator",
    name: "Kafka Exactly-Once Config Generator",
    short: "Exactly-once generator",
    tagline: "Half of it is worse than none",
    description:
      "Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.",
    icon: "M4 12l5 5L20 6 M4 7l5 5",
    status: "live",
    category: "kafka",
    keyword: "kafka exactly once config generator transactions eos idempotence",
  },
  {
    slug: "kafka-broker-config-generator",
    name: "Kafka Broker and KRaft Config Generator",
    short: "Broker config generator",
    tagline: "The internal topics that break a one-broker cluster",
    description:
      "Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.",
    icon: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z M10 7h4 M7 10v4",
    status: "live",
    category: "kafka",
    keyword: "kafka broker kraft server properties generator controller quorum",
  },
  {
    slug: "kafka-quota-generator",
    name: "Kafka Quota Generator",
    short: "Quota generator",
    tagline: "Byte rates are per broker, not per cluster",
    description:
      "Generate Kafka client quotas. Byte rates are per broker, not per cluster, so a 10 MB/s quota on six brokers permits 60 MB/s.",
    icon: "M4 18h4V8H4z M10 18h4V4h-4z M16 18h4v-7h-4z",
    status: "live",
    category: "kafka",
    keyword: "kafka quota generator throttling byte rate request percentage",
  },
  {
    slug: "kafka-streams-config-generator",
    name: "Kafka Streams Config Generator",
    short: "Streams config generator",
    tagline: "application.id is four things at once",
    description:
      "Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.",
    icon: "M4 7h5l3 5 3-5h5 M4 17h5l3-5 3 5h5",
    status: "live",
    category: "kafka",
    keyword: "kafka streams config generator application id exactly once",
  },
  {
    slug: "kafka-connect-worker-generator",
    name: "Kafka Connect Worker Config Generator",
    short: "Connect worker generator",
    tagline: "Security three times, or the tasks fail",
    description:
      "Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.",
    icon: "M6 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M18 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M9 11h6",
    status: "live",
    category: "kafka",
    keyword: "kafka connect worker config generator distributed converter",
  },
  {
    slug: "kafka-unit-converter",
    name: "Kafka Retention and Unit Converter",
    short: "Unit converter",
    tagline: "log.retention.hours does not take milliseconds",
    description:
      "Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.",
    icon: "M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h2 M19 12h2",
    status: "live",
    category: "kafka",
    keyword: "kafka retention converter units milliseconds hours bytes",
  },
  {
    slug: "kafka-timestamp-converter",
    name: "Kafka Timestamp Converter",
    short: "Timestamp converter",
    tagline: "Two sentinels and two meanings",
    description:
      "Convert Kafka record timestamps, which are milliseconds since the epoch, from whichever unit you have.",
    icon: "M12 8v4l3 2 M5 5l14 14 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
    status: "live",
    category: "kafka",
    keyword: "kafka timestamp converter epoch milliseconds createtime logappendtime",
  },
  {
    slug: "kafka-properties-to-yaml",
    name: "Kafka .properties to YAML Converter",
    short: ".properties to YAML",
    tagline: "Dotted keys stay flat",
    description:
      "Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.",
    icon: "M8 4H5v16h3 M16 4h3v16h-3 M10 9h4 M10 12h4 M10 15h4",
    status: "live",
    category: "kafka",
    keyword: "kafka properties to yaml configmap strimzi converter",
  },
  {
    slug: "kafka-streams-topic-predictor",
    name: "Kafka Streams Internal Topic Predictor",
    short: "Streams topic predictor",
    tagline: "Create them before Streams does",
    description:
      "Predict the changelog and repartition topics a Kafka Streams application will create, from its application.",
    icon: "M4 6h7 M4 12h16 M4 18h7 M15 3l4 3-4 3 M15 15l4 3-4 3",
    status: "live",
    category: "kafka",
    keyword: "kafka streams internal topics changelog repartition predictor",
  },
  {
    slug: "kafka-acl-generator",
    name: "Kafka ACL Generator",
    short: "ACL generator",
    tagline: "The grant you forgot is on another resource type",
    description:
      "Generate Kafka ACLs, including the grant people forget: a consumer needs READ on the group as well as on the topic, or it cannot join.",
    icon: "M12 3l8 4v6c0 4-3.4 7.3-8 8-4.6-.7-8-4-8-8V7z M9 12l2 2 4-4",
    status: "live",
    category: "kafka",
    keyword: "kafka acl generator kafka-acls authorization permissions",
  },
  {
    slug: "kafka-topic-config-generator",
    name: "Kafka Topic Config Generator",
    short: "Topic config generator",
    tagline: "min.insync.replicas is the one that matters",
    description:
      "Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.",
    icon: "M4 5h16v4H4z M4 13h16v6H4z M8 5v4 M12 5v4 M16 5v4",
    status: "live",
    category: "kafka",
    keyword: "kafka topic config generator retention min insync replicas",
  },
  {
    slug: "kafka-client-properties-generator",
    name: "Kafka client.properties Generator",
    short: "client.properties generator",
    tagline: "The file every CLI tool asks for",
    description:
      "Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.",
    icon: "M9 3h6v4H9z M5 7h14v14H5z M9 12h6 M9 16h6",
    status: "live",
    category: "kafka",
    keyword: "kafka client properties command-config sasl ssl cli",
  },
  {
    slug: "kafka-producer-config-generator",
    name: "Kafka Producer Config Generator",
    short: "Producer config generator",
    tagline: "No password field, on purpose",
    description:
      "Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.",
    icon: "M4 6h10 M4 12h16 M4 18h7 M17 4l3 3-3 3",
    status: "live",
    category: "kafka",
    keyword: "kafka producer config generator properties sasl",
  },
  {
    slug: "kafka-consumer-config-generator",
    name: "Kafka Consumer Config Generator",
    short: "Consumer config generator",
    tagline: "The commit mode decides the semantics",
    description:
      "Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.",
    icon: "M20 6H10 M20 12H4 M20 18h-7 M7 4L4 7l3 3",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer config generator properties group",
  },
  {
    slug: "kafka-storage-calculator",
    name: "Kafka Disk and Retention Calculator",
    short: "Disk and retention",
    tagline: "retention.bytes is per partition",
    description:
      "Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3z M4 7c0 1.7 3.6 3 8 3s8-1.3 8-3 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "kafka",
    keyword: "kafka disk retention sizing storage calculator",
  },
  {
    slug: "kafka-partition-calculator",
    name: "Kafka Partition Count Calculator",
    short: "Partition count",
    tagline: "The number you can never reduce",
    description:
      "Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds.",
    icon: "M4 6h16 M4 12h16 M4 18h16 M9 3v18 M15 3v18",
    status: "live",
    category: "kafka",
    keyword: "kafka partition count calculator throughput parallelism",
  },
  {
    slug: "kafka-cluster-sizing-calculator",
    name: "Kafka Cluster Sizing Calculator",
    short: "Cluster sizing",
    tagline: "The traffic no client metric shows",
    description:
      "Size a Kafka cluster on network, disk and the replication floor at once, and see which binds.",
    icon: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M8 8l-2-2 M16 8l2-2 M8 16l-2 2 M16 16l2 2 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    status: "live",
    category: "kafka",
    keyword: "kafka cluster sizing brokers replication traffic bandwidth",
  },
  {
    slug: "kafka-consumer-lag-calculator",
    name: "Kafka Consumer Lag Catch-Up Calculator",
    short: "Consumer lag",
    tagline: "Whether it ever clears, not just when",
    description:
      "Work out how long a Kafka consumer backlog takes to clear, and whether it clears at all.",
    icon: "M3 17l6-6 4 4 8-8 M17 7h4v4 M3 21h18",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer lag catch up calculator backlog",
  },
  {
    slug: "kafka-batching-calculator",
    name: "Kafka Producer Batching Calculator",
    short: "Batching",
    tagline: "linger.ms=0 still batches",
    description:
      "Work out how large your producer batches actually get, and which of batch.",
    icon: "M3 6h18 M3 12h12 M3 18h6 M19 14v6 M16 17h6",
    status: "live",
    category: "kafka",
    keyword: "kafka batch.size linger.ms producer batching buffer.memory calculator",
  },
  {
    slug: "kafka-segment-size-calculator",
    name: "Kafka Segment and Index Sizing",
    short: "Segments",
    tagline: "Why retention.ms is a lower bound",
    description:
      "Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.",
    icon: "M4 4h16v5H4z M4 11h16v5H4z M7 18h10 M9 6.5h6 M9 13.5h6",
    status: "live",
    category: "kafka",
    keyword: "kafka segment.bytes segment.ms index.interval.bytes retention segments open files",
  },
  {
    slug: "kafka-rebalance-time-calculator",
    name: "Kafka Rebalance Duration Estimator",
    short: "Rebalance time",
    tagline: "What a rolling restart really costs",
    description:
      "How long a consumer group rebalance takes, split into detecting the departure, waiting for the slowest member to poll, and assigning.",
    icon: "M4 12a8 8 0 0 1 8-8 8 8 0 0 1 7 4 M20 12a8 8 0 0 1-8 8 8 8 0 0 1-7-4 M19 4v4h-4 M5 20v-4h4",
    status: "live",
    category: "kafka",
    keyword: "kafka rebalance time session.timeout.ms static membership cooperative sticky rolling restart",
  },
  {
    slug: "kafka-cost-estimator",
    name: "Kafka Cost Estimator",
    short: "Cost",
    tagline: "Your rates, so nothing goes stale",
    description:
      "What a Kafka cluster costs a month at rates you supply, split into storage, cross-zone replication and consumer egress.",
    icon: "M12 2v20 M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "live",
    category: "kafka",
    keyword: "kafka cost estimator cross-zone replication egress storage pricing",
  },
  {
    slug: "kafka-config-explorer",
    name: "Kafka Config Explorer by Version",
    short: "Config explorer",
    tagline: "The answer depends on the release",
    description:
      "Look up a Kafka setting in a specific release: type, default, valid values and update mode, because defaults move between versions.",
    icon: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M16.5 16.5 21 21 M11 8v3 M11 14h.01",
    status: "live",
    category: "kafka",
    keyword: "kafka config explorer setting default by version configdef history",
  },
  {
    slug: "kafka-default-config-reference",
    name: "Kafka Default Config Reference",
    short: "Defaults",
    tagline: "What moved under a config you never edited",
    description:
      "Every Kafka default for a release you choose, filterable by name and importance, or narrowed to just the defaults that changed from the previous release.",
    icon: "M4 5h16 M4 10h16 M4 15h10 M4 20h6 M18 17l2 2 3-4",
    status: "live",
    category: "kafka",
    keyword: "kafka default config reference by version changed defaults table",
  },
  {
    slug: "kafka-oauth-token-decoder",
    name: "Kafka OAuth Bearer Token Decoder",
    short: "OAuth token",
    tagline: "Will Kafka accept it, and can it refresh",
    description:
      "Decode a Kafka SASL/OAUTHBEARER token and check the claims Kafka reads, including which one supplies the principal for ACLs.",
    icon: "M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0z M12 2a10 10 0 1 0 0 20 M12 5v2 M12 17v2 M19 12h2",
    status: "live",
    category: "kafka",
    keyword: "kafka oauthbearer token decoder sasl oauth jwt refresh expiry",
    seeAlso: [
      {
        to: "jwt-decoder",
        why: "if the token has nothing to do with Kafka, because that reads any JWT without looking for the claims a broker needs",
      },
    ],
  },
  {
    slug: "kafka-record-header-viewer",
    name: "Kafka Record Header Viewer",
    short: "Record headers",
    tagline: "Headers are a list, not a map",
    description:
      "Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.",
    icon: "M4 6h16 M4 11h16 M4 16h9 M17 14v6 M14 17h6",
    status: "live",
    category: "kafka",
    keyword: "kafka record headers viewer decoder duplicate keys connect dlq traceparent",
  },
  {
    slug: "kafka-topic-regex-tester",
    name: "Kafka Topic Regex Subscription Tester",
    short: "Topic regex",
    tagline: "Kafka matches the whole name",
    description:
      "Test a Kafka pattern subscription against real topic names. Kafka calls Matcher.matches(), so the pattern must match the whole name.",
    icon: "M4 7h4l2 10h4l2-10h4 M7 17h.01 M17 7h.01",
    status: "live",
    category: "kafka",
    keyword: "kafka topic regex subscription pattern tester java regex matches",
  },
  {
    slug: "kafka-acl-viewer",
    name: "Kafka ACL Permission Matrix Viewer",
    short: "ACL matrix",
    tagline: "DENY beats every ALLOW",
    description:
      "Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.",
    icon: "M4 5h16v14H4z M4 10h16 M9 10v9 M12 7h.01 M15 7h.01",
    status: "live",
    category: "kafka",
    keyword: "kafka acl viewer permission matrix deny allow group authorization",
  },
  {
    slug: "kafka-connect-config-validator",
    name: "Kafka Connect Config Validator",
    short: "Connect validator",
    tagline: "The mistakes that raise no error",
    description:
      "Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.",
    icon: "M9 11l3 3 8-8 M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
    status: "live",
    category: "kafka",
    keyword: "kafka connect config validator connector transforms filter dead letter queue",
  },
  {
    slug: "kafka-group-id-validator",
    name: "Kafka Consumer Group Id Validator",
    short: "Group id",
    tagline: "Which broker coordinates the group",
    description:
      "Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.",
    icon: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer group id validator coordinator __consumer_offsets partition hash",
  },
  {
    slug: "kafka-partition-assignment-visualizer",
    name: "Kafka Partition Assignment Visualizer",
    short: "Partition layout",
    tagline: "Leadership is the load, not replicas",
    description:
      "See how partition replicas and leadership sit across your brokers, from a reassignment JSON or kafka-topics --describe output.",
    icon: "M3 3h7v7H3z M14 3h7v4h-7z M14 10h7v4h-7z M3 14h7v7H3z M14 17h7v4h-7z",
    status: "live",
    category: "kafka",
    keyword: "kafka partition assignment visualizer replica leadership skew rack",
  },
  {
    slug: "kafka-consumer-assignment-visualizer",
    name: "Kafka Consumer Assignment Visualizer",
    short: "Group assignment",
    tagline: "The three assignors disagree",
    description:
      "Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.",
    icon: "M4 6h16 M4 12h10 M4 18h6 M18 10v8 M15 13h6",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer group assignment visualizer range roundrobin cooperative sticky assignor",
  },
  {
    slug: "zookeeper-to-kraft-converter",
    name: "Kafka ZooKeeper to KRaft Config Converter",
    short: "ZK to KRaft",
    tagline: "The authorizer class nobody changes",
    description:
      "Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.",
    icon: "M4 4h6v6H4z M14 14h6v6h-6z M7 10v4h10v-4 M12 12h.01",
    status: "live",
    category: "kafka",
    keyword: "zookeeper to kraft converter server.properties migration controller quorum authorizer",
  },
  {
    slug: "kafka-config-to-strimzi",
    name: "Kafka Config to Strimzi",
    short: "To Strimzi",
    tagline: "Half of it belongs elsewhere",
    description:
      "Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.",
    icon: "M12 2 3 7v10l9 5 9-5V7z M12 12 3 7 M12 12v10 M12 12l9-5",
    status: "live",
    category: "kafka",
    keyword: "kafka config to strimzi crd converter node pool spec.kafka.config forbidden",
  },
  {
    slug: "kafka-docker-compose-generator",
    name: "Kafka Docker Compose Generator (KRaft)",
    short: "Docker Compose",
    tagline: "Reachable from inside and outside",
    description:
      "A Kafka KRaft Docker Compose file with the dual-listener setup that makes brokers reachable from inside the network and from your host.",
    icon: "M4 12h4v4H4z M9 12h4v4H9z M14 12h4v4h-4z M9 7h4v4H9z M2 17c2 2 6 2 8 0 3 2 8 1 10-2",
    status: "live",
    category: "kafka",
    keyword: "kafka docker compose generator kraft advertised listeners localhost",
  },
  {
    slug: "kafka-jaas-config-decoder",
    name: "Kafka JAAS Config Decoder",
    short: "JAAS config decoder",
    tagline: "The line that stops SASL working",
    description:
      "Decode a Kafka sasl.jaas.config value without printing the password back, and find the missing semicolon that stops SASL working.",
    icon: "M8 11V7a4 4 0 0 1 8 0v4 M6 11h12v9H6z M12 15v2",
    status: "live",
    category: "kafka",
    keyword: "kafka sasl jaas config plain scram kerberos",
  },
  {
    slug: "kafka-crc32c-calculator",
    name: "Kafka CRC32C Calculator",
    short: "CRC32C calculator",
    tagline: "Which CRC, over which bytes",
    description:
      "Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 3v9l6 3 M4.5 7.5 3 6",
    status: "live",
    category: "kafka",
    keyword: "kafka crc32c checksum record batch castagnoli",
  },
  {
    slug: "kafka-config-upgrade-checker",
    name: "Kafka Config Upgrade Checker",
    short: "Config upgrade checker",
    tagline: "What breaks when you upgrade Kafka",
    description:
      "Pick the Kafka version you run and the one you are moving to, and see which settings are removed, renamed or change their default.",
    icon: "M12 3v12 M7.5 10.5 12 15l4.5-4.5 M4 19h16",
    status: "live",
    category: "kafka",
    keyword: "kafka upgrade deprecated config removed 4.0 kraft",
  },
  {
    slug: "kafka-config-diff",
    name: "Kafka Config Diff",
    short: "Config diff",
    tagline: "Which change actually changed something",
    description:
      "Compare two Kafka configs by what they mean rather than by their text.",
    icon: "M4 4h7v16H4z M13 4h7v16h-7z M6.5 9h2 M15.5 9h2 M6.5 13h2 M15.5 13h2 M15.5 16.5h2",
    status: "live",
    category: "kafka",
    keyword: "kafka config diff compare properties",
  },
  {
    slug: "kafka-consumer-config-linter",
    name: "Kafka Consumer Config Linter",
    short: "Consumer config linter",
    tagline: "Why the group rebalances, and where the records went",
    description:
      "Check a Kafka consumer config for the rebalance and offset problems: auto-commit losing records, and max.poll.interval.ms timing out.",
    icon: "M3 5h11 M3 10h11 M3 15h11 M18 6v9 M15 12l3 3 3-3",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer config linter",
  },
  {
    slug: "avro-schema-validator",
    name: "Kafka Avro Schema Validator",
    short: "Avro validator",
    tagline: "The defaults Avro accepts and rejects",
    description:
      "Check an Avro schema and get the exact path to what is wrong, not a bare message.",
    icon: "M12 3l9 16H3z M12 9v5 M12 17h.01",
    status: "live",
    category: "kafka",
    keyword: "avro schema validator default union logical type namespace fingerprint",
  },
  {
    slug: "schema-compatibility-checker",
    name: "Kafka Schema Compatibility Checker",
    short: "Schema compatibility",
    tagline: "What the registry will say, before you ask it",
    description:
      "Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.",
    icon: "M7 8l-4 4 4 4 M17 8l4 4-4 4 M14 4l-4 16",
    status: "live",
    category: "kafka",
    keyword: "avro schema compatibility checker backward forward transitive registry",
  },
  {
    slug: "avro-schema-diff",
    name: "Kafka Avro Schema Diff",
    short: "Schema diff",
    tagline: "Which direction each change breaks",
    description:
      "Two Avro schemas compared as schemas rather than as text, with the direction each change breaks worked out from Avro's resolution rules.",
    icon: "M9 3H5a2 2 0 0 0-2 2v4 M15 3h4a2 2 0 0 1 2 2v4 M9 21H5a2 2 0 0 1-2-2v-4 M15 21h4a2 2 0 0 0 2-2v-4 M8 12h8",
    status: "live",
    category: "kafka",
    keyword: "avro schema diff compare versions breaking change fingerprint",
  },
  {
    slug: "kubernetes-node-affinity-tester",
    name: "Kubernetes Node Affinity Tester",
    short: "Node affinity",
    tagline: "Required excludes, preferred only scores",
    description:
      "Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.",
    icon: "M12 2 2 7l10 5 10-5-10-5Z M2 17l10 5 10-5 M2 12l10 5 10-5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes node affinity nodeselector scheduling required preferred topology zone",
  },
  {
    slug: "helm-values-diff",
    name: "Kubernetes Helm Values Diff",
    short: "Values diff",
    tagline: "A missing key is a third value",
    description:
      "Compare two Kubernetes Helm values.yaml files by leaf path rather than by line, so a key moved in the file is not reported as a change.",
    icon: "M8 3v4a1 1 0 0 1-1 1H3 M16 21v-4a1 1 0 0 1 1-1h4 M21 8h-4a1 1 0 0 1-1-1V3 M3 16h4a1 1 0 0 1 1 1v4",
    status: "live",
    category: "kubernetes",
    keyword: "helm values diff compare override chart defaults merge list replace",
  },
  {
    slug: "kubernetes-pod-service-cidr-calculator",
    name: "Kubernetes Pod and Service CIDR",
    short: "Cluster CIDRs",
    tagline: "Fixed at cluster creation",
    description:
      "Pod and service CIDR sizing, the per-node mask and the node ceiling that falls out of them.",
    icon: "M9 3H5a2 2 0 0 0-2 2v4 M15 3h4a2 2 0 0 1 2 2v4 M9 21H5a2 2 0 0 1-2-2v-4 M15 21h4a2 2 0 0 0 2-2v-4 M9 9h6v6H9z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes pod cidr service cidr nodecidrmasksize maxpods cluster sizing overlap",
  },
  {
    slug: "kubernetes-secret-encoder",
    name: "Kubernetes Secret Encoder",
    short: "Secret encoder",
    tagline: "base64 is not encryption",
    description:
      "base64-encode values into a Secret manifest, in your browser and nowhere else.",
    icon: "M2 18v3h3l8.4-8.4a5 5 0 1 0-3-3L2 18Z M16.5 7.5h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes secret encode base64 stringdata sealed secrets external secrets encryption",
  },
  {
    slug: "kubernetes-api-version-checker",
    name: "Kubernetes API Version Checker",
    short: "Version checker",
    tagline: "Will this apply on that cluster",
    description:
      "Check every apiVersion in a manifest against a target cluster version.",
    icon: "M9 12l2 2 4-4 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes apiversion validator deprecated removed target cluster version upgrade",
  },
  {
    slug: "kubernetes-go-template-tester",
    name: "Kubernetes Go Template Tester",
    short: "Go templates",
    tagline: "Go truthiness is not JavaScript's",
    description:
      "Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.",
    icon: "M8 3H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2 M16 3h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "kubernetes",
    keyword: "helm go template sprig render values nindent indent toyaml lookup tpl",
  },
  {
    slug: "kubernetes-cluster-cost-estimator",
    name: "Kubernetes Cluster Cost Estimator",
    short: "Cluster cost",
    tagline: "At your rates, not a price table",
    description:
      "What a Kubernetes cluster costs a month at rates you supply. No bundled price table, because any price list in a tool is stale.",
    icon: "M12 2v20 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes cluster cost estimator nodes utilisation requests egress storage rates",
  },
  {
    slug: "kustomize-build",
    name: "Kubernetes Kustomize Build",
    short: "Kustomize",
    tagline: "Transformers run in kustomize's order",
    description:
      "Build a Kubernetes kustomization and see the result. Transformers run in kustomize's fixed order, not the order you wrote them.",
    icon: "M12 3 4 7v10l8 4 8-4V7l-8-4Z M4 7l8 4 8-4 M12 11v10",
    status: "live",
    category: "kubernetes",
    keyword: "kustomize build overlay patches nameprefix commonlabels images replicas generator",
  },
  {
    slug: "helm-chart-validator",
    name: "Kubernetes Helm Chart Validator",
    short: "Chart validator",
    tagline: "version is SemVer, appVersion is not",
    description:
      "Check a Kubernetes Helm chart's Chart.yaml, values.yaml and schema against each other. version must be SemVer; appVersion need not be.",
    icon: "M11 3 4 7v10l7 4 7-4V7l-7-4Z M9 12l2 2 4-4",
    status: "live",
    category: "kubernetes",
    keyword: "helm chart validator chart.yaml semver appversion kubeversion values schema dependencies",
  },
  {
    slug: "kafka-compression-comparison",
    name: "Kafka Compression Comparison",
    short: "Compression",
    tagline: "Measured on your bytes",
    description:
      "Measure real gzip, snappy and lz4 ratios on your own Kafka records, because compression ratio depends almost entirely on the data.",
    icon: "M4 8V6a2 2 0 0 1 2-2h2 M16 4h2a2 2 0 0 1 2 2v2 M20 16v2a2 2 0 0 1-2 2h-2 M8 20H6a2 2 0 0 1-2-2v-2 M9 12h6",
    status: "live",
    category: "kafka",
    keyword: "kafka compression gzip snappy lz4 zstd ratio batch size linger recompression",
  },
  {
    slug: "kafka-delivery-semantics",
    name: "Kafka Delivery Semantics",
    short: "Delivery semantics",
    tagline: "Exactly-once has a consumer half",
    description:
      "At-most-once, at-least-once and exactly-once, with the settings that actually produce each.",
    icon: "M20 6 9 17l-5-5 M14 4h6v6",
    status: "live",
    category: "kafka",
    keyword: "kafka delivery semantics exactly once idempotence transactions acks isolation level",
  },
  {
    slug: "ksqldb-query-builder",
    name: "Kafka ksqlDB Query Builder",
    short: "ksqlDB builder",
    tagline: "It looks like SQL and the rules are not",
    description:
      "Build a ksqlDB statement with the rules attached to the choices that trigger them.",
    icon: "M4 6h16 M4 12h16 M4 18h10 M14 16l3 3 4-5",
    status: "live",
    category: "kafka",
    keyword: "ksqldb query builder push pull emit changes window join co-partition key format",
  },
  {
    slug: "kafka-smt-predicate-tester",
    name: "Kafka Connect SMT Predicate Tester",
    short: "SMT predicates",
    tagline: "negate reads backwards",
    description:
      "Describe a record, paste your predicate config, and get told which transforms actually run.",
    icon: "M9 12l2 2 4-4 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
    status: "live",
    category: "kafka",
    keyword: "kafka connect smt predicate negate filter tombstone topicnamematches hasheaderkey",
  },
  {
    slug: "kafka-streams-topology-viewer",
    name: "Kafka Streams Topology Viewer",
    short: "Streams topology",
    tagline: "Count the repartitions",
    description:
      "Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.",
    icon: "M6 3v12 M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9",
    status: "live",
    category: "kafka",
    keyword: "kafka streams topology describe sub-topology repartition state store diagram",
  },
  {
    slug: "kafka-connect-pipeline-visualizer",
    name: "Kafka Connect Pipeline Visualizer",
    short: "Connect pipeline",
    tagline: "The order things really run in",
    description:
      "See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.",
    icon: "M3 12h4 M17 12h4 M9 8h6v8H9z M7 12a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z M21 12a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z",
    status: "live",
    category: "kafka",
    keyword: "kafka connect pipeline smt transforms predicates converter dead letter queue order",
  },
  {
    slug: "protobuf-binary-decoder",
    name: "Kafka Protobuf Binary Decoder",
    short: "Protobuf decoder",
    tagline: "Works without the .proto",
    description:
      "Decode a protobuf payload with or without the .proto. The wire format carries a field number and a type, so every reading is shown.",
    icon: "M4 7h16 M4 12h16 M4 17h10 M18 15l3 2-3 2",
    status: "live",
    category: "kafka",
    keyword: "protobuf binary decoder wire format hex base64 confluent message index",
  },
  {
    slug: "protobuf-to-json-converter",
    name: "Kafka Protobuf JSON Converter",
    short: "Protobuf JSON",
    tagline: "Why your JSON does not round-trip",
    description:
      "Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.",
    icon: "M8 3H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2 M16 3h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "kafka",
    keyword: "protobuf json mapping canonical proto3 jsonformat camelcase int64 string",
  },
  {
    slug: "protobuf-to-avro-schema",
    name: "Kafka Protobuf to Avro Schema",
    short: "Protobuf to Avro",
    tagline: "What does not survive the conversion",
    description:
      "Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.",
    icon: "M12 3v18 M5 8l7-5 7 5 M5 16l7 5 7-5",
    status: "live",
    category: "kafka",
    keyword: "protobuf avro schema converter registry uint64 enum ordinal presence",
  },
  {
    slug: "avro-binary-decoder",
    name: "Kafka Avro Binary Decoder",
    short: "Avro decoder",
    tagline: "Wrong schema, no error",
    description:
      "Decode an Avro payload against its schema, byte by byte with an offset per field.",
    icon: "M4 7h16 M4 12h16 M4 17h10 M18 15l3 2-3 2",
    status: "live",
    category: "kafka",
    keyword: "avro binary decoder hex base64 confluent wire format schema id",
  },
  {
    slug: "avro-to-json-converter",
    name: "Kafka Avro JSON Converter",
    short: "Avro JSON",
    tagline: "Why the console producer rejects your line",
    description:
      "Convert between the Avro JSON encoding and plain JSON, in either direction, against a schema.",
    icon: "M8 3H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2 M16 3h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "kafka",
    keyword: "avro json encoding converter union wrapping console producer",
  },
  {
    slug: "avro-schema-to-sample-data",
    name: "Kafka Avro Sample Data Generator",
    short: "Sample data",
    tagline: "Records that actually serialize",
    description:
      "Generate sample records from an Avro schema, one JSON document per line, in either the plain form or the Avro JSON encoding a producer takes.",
    icon: "M4 4h16v4H4z M4 12h16v4H4z M7 6h.01 M7 14h.01",
    status: "live",
    category: "kafka",
    keyword: "avro sample data generator test records console producer jsonl",
  },
  {
    slug: "json-to-avro-schema",
    name: "Kafka JSON to Avro Schema",
    short: "Infer a schema",
    tagline: "What JSON cannot tell you",
    description:
      "Infer an Avro schema from sample JSON, with what JSON cannot tell you named: int versus long, and which fields are really optional.",
    icon: "M12 3v6 M12 15v6 M8 9h8v6H8z M5 12H2 M22 12h-3",
    status: "live",
    category: "kafka",
    keyword: "json to avro schema inferrer sample records optional nullable",
  },
  {
    slug: "json-schema-to-avro",
    name: "Kafka JSON Schema to Avro",
    short: "JSON Schema to Avro",
    tagline: "What does not survive the conversion",
    description:
      "Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.",
    icon: "M4 7V5a2 2 0 0 1 2-2h2 M20 7V5a2 2 0 0 0-2-2h-2 M4 17v2a2 2 0 0 0 2 2h2 M20 17v2a2 2 0 0 1-2 2h-2 M8 12h8",
    status: "live",
    category: "kafka",
    keyword: "json schema to avro converter draft-07 required optional enum",
  },
  {
    slug: "kafka-sasl-jaas-generator",
    name: "Kafka SASL JAAS Generator",
    short: "JAAS generator",
    tagline: "One login module, four syntaxes",
    description:
      "The same Kafka SASL login module written four ways: client properties, a JAAS file, a broker KafkaServer stanza and Kubernetes.",
    icon: "M12 2l8 4v6c0 5-3.4 8.7-8 10-4.6-1.3-8-5-8-10V6z M9 12l2 2 4-4",
    status: "live",
    category: "kafka",
    keyword: "kafka sasl jaas generator scram plain gssapi login module config provider",
  },
  {
    slug: "kcat-command-builder",
    name: "Kafka CLI Command Builder",
    short: "CLI builder",
    tagline: "kcat is librdkafka, not Kafka",
    description:
      "Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.",
    icon: "M4 17l6-6-6-6 M12 19h8",
    status: "live",
    category: "kafka",
    keyword: "kcat kafkacat command builder kafka-topics consumer-groups configs cli",
  },
  {
    slug: "redis-hash-slot-calculator",
    name: "Redis Hash Slot Calculator",
    short: "Hash slot",
    tagline: "Which of the 16,384 slots does this key land in?",
    description:
      "CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.",
    icon: "M12 3v18 M3 12h18 M5.6 5.6l12.8 12.8 M18.4 5.6 5.6 18.4",
    status: "live",
    category: "redis",
    keyword: "redis cluster hash slot crc16 calculator",
  },
  {
    slug: "redis-hash-tag-tester",
    name: "Redis Hash Tag Tester",
    short: "Hash tags",
    tagline: "Will these keys survive a multi-key command?",
    description:
      "Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.",
    icon: "M9 6h6a3 3 0 0 1 0 6H9a3 3 0 0 1 0-6Z M9 12h6a3 3 0 0 1 0 6H9a3 3 0 0 1 0-6Z",
    status: "live",
    category: "redis",
    keyword: "redis cluster crossslot hash tag co-location",
  },
  {
    slug: "resp-protocol-decoder",
    name: "Redis RESP Protocol Decoder",
    short: "RESP decoder",
    tagline: "Read what the server actually sent",
    description:
      "Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.",
    icon: "M4 6h16 M4 12h10 M4 18h13 M18 10l3 2-3 2",
    status: "live",
    category: "redis",
    keyword: "redis resp protocol decoder parser",
    // Kept separate from resp3-decoder deliberately. This one answers "what
    // did the server send"; that one answers "what changes if my client
    // negotiates RESP3", which is an upgrade question, not a parsing one.
    seeAlso: [
      {
        to: "resp3-decoder",
        why: "if the question is what a library upgrade changed, because that shows the same reply side by side on both protocol versions",
      },
    ],
  },
  {
    slug: "resp3-decoder",
    name: "Redis RESP2 vs RESP3 Reply Decoder",
    short: "RESP3",
    tagline: "What the same reply looks like on each protocol",
    description:
      "Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.",
    icon: "M7 8h10 M7 12h10 M7 16h6 M4 4v16",
    status: "live",
    category: "redis",
    keyword: "redis resp3 hello 3 protocol difference",
    seeAlso: [
      {
        to: "resp-protocol-decoder",
        why: "if you only need to read one reply, because that decodes either protocol without the version comparison",
      },
    ],
  },
  {
    slug: "redis-command-to-resp",
    name: "Redis Command to RESP",
    short: "Command to RESP",
    tagline: "Exactly what your client puts on the socket",
    description:
      "Turn a redis-cli command into the RESP bytes a client actually sends, with the byte count.",
    icon: "M4 17l6-6-6-6 M12 19h8",
    status: "live",
    category: "redis",
    keyword: "redis command to resp bytes encoder",
  },
  {
    slug: "redis-glob-pattern-tester",
    name: "Redis Glob Pattern Tester",
    short: "Glob tester",
    tagline: "Redis globs are not shell globs",
    description:
      "Test a KEYS or SCAN MATCH pattern against real key names, using Redis's own matcher.",
    icon: "M4 12h4l3-8 4 16 3-8h2",
    status: "live",
    category: "redis",
    keyword: "redis keys scan match glob pattern tester",
  },
  {
    slug: "redis-url-parser",
    name: "Redis Connection URL Parser",
    short: "URL parser",
    tagline: "The path is the database number",
    description:
      "Break a redis:// or rediss:// URL into its parts and flag what is wrong with it.",
    icon: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
    status: "live",
    category: "redis",
    keyword: "redis connection url parser rediss tls",
  },
  {
    slug: "redis-memory-unit-converter",
    name: "Redis Memory Unit Converter",
    short: "Memory units",
    tagline: "1g and 1gb are not the same number",
    description:
      "Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.",
    icon: "M4 7h16v10H4z M8 7v10 M12 7v10 M16 7v10",
    status: "live",
    category: "redis",
    keyword: "redis maxmemory unit converter gb vs g",
  },
  {
    slug: "redis-ttl-converter",
    name: "Redis TTL Converter",
    short: "TTL converter",
    tagline: "-1 and -2 are not durations",
    description:
      "Convert TTL values between seconds, milliseconds and human durations, and get the EXPIRE or PEXPIRE command to set them.",
    icon: "M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
    status: "live",
    category: "redis",
    keyword: "redis ttl expire pexpire converter seconds",
  },
  {
    slug: "redis-stream-id-parser",
    name: "Redis Stream ID Parser",
    short: "Stream IDs",
    tagline: "The first half is a millisecond timestamp",
    description:
      "Parse stream IDs into a timestamp and a sequence, and explain the special forms.",
    icon: "M4 6h16 M4 12h16 M4 18h16 M8 4v4 M14 10v4 M11 16v4",
    status: "live",
    category: "redis",
    keyword: "redis stream id xadd xrange parser",
  },
  {
    slug: "redis-conf-validator",
    name: "redis.conf Validator",
    short: "conf validator",
    tagline: "Will Redis start with this file?",
    description:
      "Parse a redis.conf and find what stops Redis starting or silently does nothing, like a directive set twice where only the last counts.",
    icon: "M9 12l2 2 4-4 M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7Z",
    status: "live",
    category: "redis",
    keyword: "redis.conf validator syntax check",
  },
  {
    slug: "redis-config-linter",
    name: "Redis Production Config Linter",
    short: "config linter",
    tagline: "The settings that cause incidents",
    description:
      "Check a redis.conf against the failures that actually happen: no password on an exposed bind, no maxmemory, and noeviction on a cache.",
    icon: "M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    status: "live",
    category: "redis",
    keyword: "redis production config security linter",
  },
  {
    slug: "redis-conf-to-config-set",
    name: "redis.conf to CONFIG SET",
    short: "conf to CONFIG SET",
    tagline: "Which of these can you change without a restart?",
    description:
      "Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.",
    icon: "M4 17l6-6-6-6 M12 19h8",
    status: "live",
    category: "redis",
    keyword: "redis config set from redis.conf runtime",
  },
  {
    slug: "redis-acl-decoder",
    name: "Redis ACL Rule Decoder",
    short: "ACL decoder",
    tagline: "What does this user actually get?",
    description:
      "Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.",
    icon: "M15 7a4 4 0 1 0-8 0 M5 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2 M18 8v6 M15 11h6",
    status: "live",
    category: "redis",
    keyword: "redis acl rule decoder explain setuser",
  },
  {
    slug: "redis-acl-validator",
    name: "Redis ACL Validator",
    short: "ACL validator",
    tagline: "Find the rule that does nothing",
    description:
      "Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.",
    icon: "M12 3l8 4v5c0 4.5-3.2 8.6-8 10-4.8-1.4-8-5.5-8-10V7Z M9 12l2 2 4-4",
    status: "live",
    category: "redis",
    keyword: "redis acl validator audit security",
  },
  {
    slug: "redis-info-analyzer",
    name: "Redis INFO Analyzer",
    short: "INFO analyzer",
    tagline: "The numbers INFO does not print",
    description:
      "Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.",
    icon: "M3 3v18h18 M7 15l4-4 3 3 5-6",
    status: "live",
    category: "redis",
    keyword: "redis info output analyzer health report",
  },
  {
    slug: "redis-slowlog-analyzer",
    name: "Redis SLOWLOG Analyzer",
    short: "SLOWLOG",
    tagline: "What blocked everyone else",
    description:
      "Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.",
    icon: "M12 7v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 3l3 3",
    status: "live",
    category: "redis",
    keyword: "redis slowlog analyzer slow commands",
  },
  {
    slug: "redis-cluster-nodes-parser",
    name: "Redis CLUSTER NODES Parser",
    short: "CLUSTER NODES",
    tagline: "Read the topology, and find the gap",
    description:
      "Parse CLUSTER NODES output into a readable topology and check slot coverage.",
    icon: "M12 3v6 M12 15v6 M5.6 7.8l4.2 2.4 M14.2 13.8l4.2 2.4 M18.4 7.8l-4.2 2.4 M9.8 13.8l-4.2 2.4",
    status: "live",
    category: "redis",
    keyword: "redis cluster nodes parser slot coverage",
  },
  {
    slug: "redis-cluster-slot-visualizer",
    name: "Redis Cluster Slot Distribution",
    short: "Slot distribution",
    tagline: "Who owns how much, and what is missing",
    description:
      "Show how the 16,384 slots are shared across primaries, how far each is from an even split, and exactly which ranges nobody owns.",
    icon: "M4 6h16 M4 12h10 M4 18h6 M20 12v6",
    status: "live",
    category: "redis",
    keyword: "redis cluster slot distribution rebalance visualizer",
  },
  {
    slug: "redis-keyspace-notification-flags",
    name: "Redis Keyspace Notification Flags",
    short: "Notification flags",
    tagline: "Why your events never arrive",
    description:
      "Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.",
    icon: "M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.9 1.9 0 0 0 3.4 0",
    status: "live",
    category: "redis",
    keyword: "redis notify-keyspace-events flags decoder",
  },
  {
    slug: "redis-memory-calculator",
    name: "Redis Memory Calculator",
    short: "Memory",
    tagline: "The encoding decides, not the data",
    description:
      "Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.",
    icon: "M4 7h16v10H4z M8 7v10 M12 7v10 M16 7v10",
    status: "live",
    category: "redis",
    keyword: "redis memory calculator estimate keyspace",
    // Not merged with redis-key-memory-calculator, though the 2026-07-30 audit
    // floated it. They take different inputs and answer different questions:
    // this one needs to know the SHAPE of a collection, because the encoding it
    // lands in moves the answer two to threefold. The other needs only a count
    // and an average size. Folding the second in as a mode would put a question
    // about per-key overhead behind a form asking for hash field counts.
    seeAlso: [
      {
        to: "redis-key-memory-calculator",
        why: "if all you have is a key count and an average size, because that reports how much of the total is per-key overhead rather than data",
      },
      {
        to: "redis-encoding-threshold-calculator",
        why: "if you want the exact threshold where an encoding flips, because that is the cliff this calculator's range is wide because of",
      },
    ],
  },
  {
    slug: "redis-key-memory-calculator",
    name: "Redis Key Count to Memory",
    short: "Key memory",
    tagline: "The fixed cost per key",
    description:
      "How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.",
    icon: "M15 7a4 4 0 1 0-8 0 M9 11h6l3 3-3 3H9Z",
    status: "live",
    category: "redis",
    keyword: "redis key count memory per key overhead",
    seeAlso: [
      {
        to: "redis-memory-calculator",
        why: "if the keys hold hashes, sets or lists rather than plain strings, because then the encoding decides the answer and a per-key figure will understate it",
      },
    ],
  },
  {
    slug: "redis-encoding-threshold-calculator",
    name: "Redis Encoding Threshold Calculator",
    short: "Encoding cliff",
    tagline: "One field more, several times the memory",
    description:
      "Find the exact point where a hash, set or sorted set stops using the compact encoding. Crossing it costs 1.5 to 3.4 times the memory, and nothing warns you.",
    icon: "M3 17l6-6 4 4 8-8 M17 7h4v4",
    status: "live",
    category: "redis",
    keyword: "redis listpack ziplist encoding threshold hash-max-listpack-entries",
    seeAlso: [
      {
        to: "redis-memory-calculator",
        why: "if you want the memory total rather than the threshold itself, because that applies this cliff across a whole keyspace",
      },
    ],
  },
  {
    slug: "redis-bitmap-memory-calculator",
    name: "Redis Bitmap Memory Calculator",
    short: "Bitmap",
    tagline: "Sized by the highest bit, not the set ones",
    description:
      "A Redis bitmap is a plain string, so SETBIT at offset one million allocates 125 KB immediately even with one bit set.",
    icon: "M4 6h4v4H4z M10 6h4v4h-4z M16 6h4v4h-4z M4 14h4v4H4z M16 14h4v4h-4z",
    status: "live",
    category: "redis",
    keyword: "redis bitmap memory setbit sparse dense",
  },
  {
    slug: "redis-hyperloglog-calculator",
    name: "Redis HyperLogLog Calculator",
    short: "HyperLogLog",
    tagline: "12 KB whether you count a thousand or a billion",
    description:
      "Compare a HyperLogLog against an exact set for counting distinct values. The size is capped at 12 KB and the error is fixed at 0.81%, whatever the cardinality.",
    icon: "M3 12h4l3-7 4 14 3-7h4",
    status: "live",
    category: "redis",
    keyword: "redis hyperloglog pfcount memory cardinality",
  },
  {
    slug: "redis-cluster-sizing-calculator",
    name: "Redis Cluster Sizing",
    short: "Cluster sizing",
    tagline: "Only 60% of each node is usable",
    description:
      "Work out how many primaries and replicas a dataset needs. The usable fraction of each node is the assumption most cluster plans get wrong.",
    icon: "M12 3v6 M12 15v6 M5.6 7.8l4.2 2.4 M14.2 13.8l4.2 2.4 M18.4 7.8l-4.2 2.4 M9.8 13.8l-4.2 2.4",
    status: "live",
    category: "redis",
    keyword: "redis cluster sizing nodes primaries replicas",
  },
  {
    slug: "redis-persistence-size-calculator",
    name: "Redis RDB and AOF Size Calculator",
    short: "Persistence size",
    tagline: "The fork needs memory, not disk",
    description:
      "Estimate RDB and AOF disk needs, including the peak during a rewrite when both copies exist.",
    icon: "M4 6h16v12H4z M8 10h8 M8 14h5",
    status: "live",
    category: "redis",
    keyword: "redis rdb aof disk size persistence sizing",
  },
  {
    slug: "redis-replication-bandwidth-calculator",
    name: "Redis Replication Bandwidth Calculator",
    short: "Replication",
    tagline: "How long the backlog actually covers",
    description:
      "Work out replication traffic per replica and how many seconds of disconnection the backlog covers before a full resync of the whole dataset is forced.",
    icon: "M4 8h12l-3-3 M20 16H8l3 3",
    status: "live",
    category: "redis",
    keyword: "redis replication bandwidth repl-backlog-size full resync",
  },
  {
    slug: "redis-connection-pool-calculator",
    name: "Redis Connection Pool Calculator",
    short: "Pool sizing",
    tagline: "More connections is not more throughput",
    description:
      "Size a client connection pool against maxclients and against what a single-threaded server can actually do.",
    icon: "M6 3v12a3 3 0 0 0 3 3h6 M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    status: "live",
    category: "redis",
    keyword: "redis connection pool size maxclients",
  },
  {
    slug: "redis-pipeline-calculator",
    name: "Redis Pipeline Calculator",
    short: "Pipelining",
    tagline: "It removes round trips, not work",
    description:
      "Compare sequential Redis commands against pipelined batches. The saving is network round trips, not server work.",
    icon: "M4 12h6 M14 12h6 M10 8l4 4-4 4",
    status: "live",
    category: "redis",
    keyword: "redis pipeline batching round trip latency",
  },
  {
    slug: "redis-cache-hit-rate-calculator",
    name: "Redis Cache Hit Rate Calculator",
    short: "Hit rate",
    tagline: "99% to 90% is ten times the backend load",
    description:
      "Translate a cache hit rate into backend request rate and average latency.",
    icon: "M3 3v18h18 M7 15l4-4 3 3 5-6",
    status: "live",
    category: "redis",
    keyword: "redis cache hit rate backend load stampede",
  },
  {
    slug: "redis-eviction-simulator",
    name: "Redis Eviction Policy Simulator",
    short: "Eviction",
    tagline: "volatile- with no TTLs is noeviction",
    description:
      "Work out what happens at maxmemory under each policy. The trap is volatile-lru with keys that have no TTL, which silently behaves exactly like refusing writes.",
    icon: "M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14 M10 11v5 M14 11v5",
    status: "live",
    category: "redis",
    keyword: "redis eviction policy maxmemory volatile allkeys lru",
  },
  {
    slug: "redis-cost-estimator",
    name: "Redis Cost Estimator",
    short: "Cost",
    tagline: "Your rates, so nothing goes stale",
    description:
      "Estimate the monthly cost of a Redis deployment from rates you supply. No price table is bundled, because any table shipped in a tool is wrong within months.",
    icon: "M12 2v20 M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "live",
    category: "redis",
    keyword: "redis cost estimator monthly cloud",
  },
  {
    slug: "redis-conf-generator",
    name: "Redis Config File Generator",
    short: "conf generator",
    tagline: "A redis.conf with the reasons in it",
    description:
      "Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.",
    icon: "M4 4h16v16H4z M8 9h8 M8 13h5",
    status: "live",
    category: "redis",
    keyword: "redis.conf generator config file",
  },
  {
    slug: "redis-acl-generator",
    name: "Redis ACL Generator",
    short: "ACL generator",
    tagline: "A user that can do exactly one job",
    description:
      "Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.",
    icon: "M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7Z M9 12l2 2 4-4",
    status: "live",
    category: "redis",
    keyword: "redis acl generator setuser rules",
  },
  {
    slug: "redis-maxmemory-config-generator",
    name: "Redis Maxmemory Config Generator",
    short: "maxmemory config",
    tagline: "The limit, and the headroom it needs",
    description:
      "Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.",
    icon: "M4 7h16 M4 12h16 M4 17h10",
    status: "live",
    category: "redis",
    keyword: "redis maxmemory config generator eviction",
  },
  {
    slug: "redis-persistence-config-generator",
    name: "Redis Persistence Config Generator",
    short: "persistence config",
    tagline: "How much you can afford to lose",
    description:
      "Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3Z M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "redis",
    keyword: "redis persistence config generator aof rdb",
  },
  {
    slug: "redis-lua-script-generator",
    name: "Redis Lua Script Generator",
    short: "Lua generator",
    tagline: "Atomic, and short enough to stay that way",
    description:
      "Generate a Redis Lua script for a common atomic operation, with every key passed through KEYS so it still routes correctly on a cluster.",
    icon: "M8 16l-4-4 4-4 M16 8l4 4-4 4",
    status: "live",
    category: "redis",
    keyword: "redis lua script generator eval evalsha",
  },
  {
    slug: "redis-tls-config-generator",
    name: "Redis TLS Config Generator",
    short: "TLS config",
    tagline: "Encrypted, and the old port actually closed",
    description:
      "Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.",
    icon: "M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7Z M12 11v3",
    status: "live",
    category: "redis",
    keyword: "redis tls config generator ssl certificates",
  },
  {
    slug: "redis-sentinel-config-generator",
    name: "Redis Sentinel Config Generator",
    short: "Sentinel config",
    tagline: "Failover that can actually be authorised",
    description:
      "Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.",
    icon: "M12 3l7 4v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V7Z M9 12h6",
    status: "live",
    category: "redis",
    keyword: "redis sentinel config generator failover quorum",
  },
  {
    slug: "redis-cluster-config-generator",
    name: "Redis Cluster Config Generator",
    short: "cluster config",
    tagline: "Three primaries, and the bus port open",
    description:
      "Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.",
    icon: "M12 3v6 M12 15v6 M4.9 7.5l5.2 3 M13.9 13.5l5.2 3",
    status: "live",
    category: "redis",
    keyword: "redis cluster config generator slots nodes",
  },
  {
    slug: "redis-docker-compose-generator",
    name: "Redis Docker Compose Generator",
    short: "Compose generator",
    tagline: "Local Redis that is not on the internet",
    description:
      "Generate a Docker Compose file for Redis with a named volume and a port bound to localhost rather than to every interface on the host.",
    icon: "M4 9h16v8H4z M8 9V5h8v4",
    status: "live",
    category: "redis",
    keyword: "redis docker compose generator container",
  },
  {
    slug: "redis-client-config-generator",
    name: "Redis Client Config Generator",
    short: "client config",
    tagline: "Timeouts on both sides, and a sane pool",
    description:
      "Generate Redis client settings for redis-py, ioredis, Lettuce or go-redis, with the timeouts that stop a partition hanging a thread forever.",
    icon: "M4 7h16v10H4z M8 21h8 M12 17v4",
    status: "live",
    category: "redis",
    keyword: "redis client config generator connection pool",
  },
  {
    slug: "redis-memory-stats-analyzer",
    name: "Redis MEMORY STATS Analyzer",
    short: "MEMORY STATS",
    tagline: "Which number actually matters",
    description:
      "Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.",
    icon: "M4 7h16 M4 12h16 M4 17h10",
    status: "live",
    category: "redis",
    keyword: "redis memory stats analyzer fragmentation",
  },
  {
    slug: "redis-bigkeys-analyzer",
    name: "Redis Bigkeys Output Analyzer",
    short: "bigkeys",
    tagline: "Elements are not bytes",
    description:
      "Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.",
    icon: "M4 6h16v4H4z M4 14h10v4H4z",
    status: "live",
    category: "redis",
    keyword: "redis bigkeys memkeys analyzer large keys",
  },
  {
    slug: "redis-client-list-analyzer",
    name: "Redis CLIENT LIST Analyzer",
    short: "CLIENT LIST",
    tagline: "Find the connection hurting you",
    description:
      "Read Redis CLIENT LIST output to find MONITOR sessions, slow consumers with large output buffers, and connection leaks.",
    icon: "M4 7h16v10H4z M8 21h8 M12 17v4",
    status: "live",
    category: "redis",
    keyword: "redis client list analyzer connections omem",
  },
  {
    slug: "redis-latency-analyzer",
    name: "Redis LATENCY Report Analyzer",
    short: "LATENCY",
    tagline: "An empty report may mean nothing was recorded",
    description:
      "Read Redis LATENCY LATEST output and see what caused each spike, including why an empty report usually means the monitor was never enabled.",
    icon: "M3 12h4l3-8 4 16 3-8h4",
    status: "live",
    category: "redis",
    keyword: "redis latency analyzer latency-monitor spikes",
  },
  {
    slug: "redis-keyspace-analyzer",
    name: "Redis Keyspace Prefix Analyzer",
    short: "keyspace",
    tagline: "Which key family is growing",
    description:
      "Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.",
    icon: "M4 6h16 M4 12h10 M4 18h6",
    status: "live",
    category: "redis",
    keyword: "redis keyspace analyzer key prefix breakdown",
  },
  {
    slug: "redis-set-command-builder",
    name: "Redis SET Command Builder",
    short: "SET builder",
    tagline: "A plain SET clears the TTL",
    description:
      "Build a Redis SET command with EX, NX, XX, KEEPTTL and GET, and see which combinations need Redis 7 and which silently drop an expiry.",
    icon: "M4 7h16v10H4z M9 12h6",
    status: "live",
    category: "redis",
    keyword: "redis set command builder keepttl nx ex",
  },
  {
    slug: "redis-zrange-builder",
    name: "Redis ZRANGE Query Builder",
    short: "ZRANGE builder",
    tagline: "REV reverses the argument order",
    description:
      "Build a Redis ZRANGE query by index, score or lex, with REV and LIMIT, and avoid the reversed bounds that silently return nothing.",
    icon: "M4 18V6 M4 18h16 M8 15l4-6 4 3",
    status: "live",
    category: "redis",
    keyword: "redis zrange builder byscore bylex rev",
  },
  {
    slug: "redis-scan-planner",
    name: "Redis SCAN Iteration Planner",
    short: "SCAN planner",
    tagline: "COUNT is a hint, not a page size",
    description:
      "Plan a Redis SCAN iteration with COUNT, MATCH and TYPE, and understand the duplicate guarantee that breaks naive key counting.",
    icon: "M11 4a7 7 0 100 14 7 7 0 000-14 M20 20l-3.5-3.5",
    status: "live",
    category: "redis",
    keyword: "redis scan planner cursor count match",
  },
  {
    slug: "redis-key-name-validator",
    name: "Redis Key Name Validator",
    short: "key names",
    tagline: "Legal is not the same as workable",
    description:
      "Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.",
    icon: "M4 8h16 M4 16h16 M9 4l-2 16 M17 4l-2 16",
    status: "live",
    category: "redis",
    keyword: "redis key name validator naming convention hash tag",
  },
  {
    slug: "redis-cluster-compatibility-checker",
    name: "Redis Cluster Compatibility Checker",
    short: "cluster check",
    tagline: "Works now, breaks when you shard",
    description:
      "Check Redis commands for cluster mode problems: cross-slot multi-key operations, SELECT, and per-node commands read as cluster-wide.",
    icon: "M12 3v6 M12 15v6 M4.9 7.5l5.2 3 M13.9 13.5l5.2 3",
    status: "live",
    category: "redis",
    keyword: "redis cluster compatibility checker crossslot",
  },

  {
    slug: "ecs-task-definition-analyzer",
    name: "AWS ECS Task Definition Analyzer",
    short: "ECS task definitions",
    tagline: "Two roles, and they are not the same",
    description:
      "Check an AWS ECS task definition for the execution role, the legal Fargate CPU and memory pairings, secrets in the environment and blocking log writes.",
    icon: "M3 6h8v6H3z M13 6h8v6h-8z M8 14h8v6H8z",
    status: "live",
    category: "aws",
    keyword: "ecs task definition analyzer",
  },

  // --- AWS storage, serverless and tooling, released 2026-07-30 ------------
  {
    slug: "s3-lifecycle-policy-analyzer",
    name: "AWS S3 Lifecycle Policy Analyzer",
    short: "S3 lifecycle",
    tagline: "Minimum durations you still pay",
    description:
      "Check an AWS S3 lifecycle configuration for minimum billable durations, abandoned multipart uploads and rules that expire nothing on a versioned bucket.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7",
    status: "live",
    category: "aws",
    keyword: "s3 lifecycle policy analyzer",
    seeAlso: [
      {
        to: "azure-blob-lifecycle-policy-analyzer",
        why: "for the same question on Azure Blob Storage, where the minimum storage durations are longer and the penalty is larger",
      },
    ],
  },
  {
    slug: "s3-presigned-url-decoder",
    name: "AWS S3 Presigned URL Decoder",
    short: "Presigned URLs",
    tagline: "It dies with the session",
    description:
      "Decode an AWS S3 presigned URL: who signed it, when it expires, and why a temporary credential makes X-Amz-Expires a number that does not apply.",
    icon: "M9 15l6-6 M10.5 7.5 12 6a4.2 4.2 0 0 1 6 6l-1.5 1.5 M13.5 16.5 12 18a4.2 4.2 0 0 1-6-6l1.5-1.5",
    status: "live",
    category: "aws",
    keyword: "s3 presigned url decoder",
    seeAlso: [
      {
        to: "gcp-signed-url-decoder",
        why: "for the same job on Cloud Storage, where V4 caps the expiry at seven days and V2 caps it at nothing",
      },
    ],
  },
  {
    slug: "lambda-config-analyzer",
    name: "AWS Lambda Configuration Analyzer",
    short: "Lambda config",
    tagline: "Memory is the CPU dial",
    description:
      "Check an AWS Lambda function's configuration for deprecated runtimes, a reserved concurrency of zero, secrets in environment variables and the VPC trap.",
    icon: "M12 3 3 18h6l3-5 3 5h6L12 3Z",
    status: "live",
    category: "aws",
    keyword: "lambda config analyzer",
    seeAlso: [
      {
        to: "gcp-cloud-run-config-analyzer",
        why: "for the same question on Cloud Run, where concurrency is per instance and CPU is throttled between requests",
      },
    ],
  },
  {
    slug: "sqs-visibility-timeout-calculator",
    name: "AWS SQS Visibility Timeout Calculator",
    short: "SQS visibility",
    tagline: "Six times the function timeout",
    description:
      "Work out an AWS SQS visibility timeout from the consumer's timeout, and see why a dead letter queue with the same retention catches nothing.",
    icon: "M4 8h16 M4 12h16 M4 16h10 M18 15l3 3-3 3",
    status: "live",
    category: "aws",
    keyword: "sqs visibility timeout calculator",
    seeAlso: [
      {
        to: "gcp-pubsub-subscription-analyzer",
        why: "for the same question on Pub/Sub, where the client library extends the deadline for you up to a limit you probably have not set",
      },
    ],
  },
  {
    slug: "eventbridge-pattern-tester",
    name: "AWS EventBridge Pattern Tester",
    short: "EventBridge patterns",
    tagline: "Every leaf value is an array",
    description:
      "Test an AWS EventBridge event pattern against an event in your browser, with prefix, suffix, numeric, anything-but, exists, wildcard and $or all evaluated.",
    icon: "M13 2 4 14h6l-1 8 9-12h-6l1-8Z",
    status: "live",
    category: "aws",
    keyword: "eventbridge pattern tester",
  },
  {
    slug: "dynamodb-capacity-calculator",
    name: "AWS DynamoDB Capacity Calculator",
    short: "DynamoDB capacity",
    tagline: "Every index costs a write",
    description:
      "Work out AWS DynamoDB read and write capacity units from item size and rate, including the index multiplier and the per-partition ceiling.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "aws",
    keyword: "dynamodb capacity calculator",
    seeAlso: [
      {
        to: "azure-cosmos-throughput-calculator",
        why: "for the same question on Cosmos DB, where throughput is divided evenly across partitions rather than adaptively",
      },
    ],
  },
  {
    slug: "aws-resource-name-validator",
    name: "AWS Resource Name Validator",
    short: "Resource names",
    tagline: "A dot in a bucket breaks TLS",
    description:
      "Check AWS resource names against the per-service rules for S3, Lambda, DynamoDB, IAM, ECR, SQS and CloudFormation before something rejects them.",
    icon: "M4 7h16 M4 12h16 M4 17h16 M9 4v16",
    status: "live",
    category: "aws",
    keyword: "aws resource name validator",
  },
  {
    slug: "aws-cli-profile-analyzer",
    name: "AWS CLI Profile Analyzer",
    short: "CLI profiles",
    tagline: "The prefix rule is opposite",
    description:
      "Check an AWS CLI config or credentials file for the profile prefix rule, broken role chains, missing regions and permanent keys held on disk.",
    icon: "M4 6h16v12H4z M4 10h16 M8 14h4",
    status: "live",
    category: "aws",
    keyword: "aws cli profile analyzer",
  },

  // --- AWS identity and networking, released 2026-07-30 --------------------
  {
    slug: "iam-trust-policy-analyzer",
    name: "AWS IAM Trust Policy Analyzer",
    short: "Trust policy",
    tagline: "Account root means the whole account",
    description:
      "Check an AWS IAM role's trust policy: who can actually assume the role, and whether the OIDC subject and confused deputy conditions are there.",
    icon: "M12 3 4 6v6c0 5 3.4 8.6 8 9 4.6-.4 8-4 8-9V6l-8-3Z M9 12l2 2 4-4",
    status: "live",
    category: "aws",
    keyword: "iam trust policy analyzer",
  },
  {
    slug: "aws-access-key-identifier",
    name: "AWS Access Key ID Identifier",
    short: "Access key ids",
    tagline: "AKIA never expires, ASIA does",
    description:
      "Identify what an AWS access key ID actually is from its prefix: a permanent credential, a temporary session, or an id that is not a credential at all.",
    icon: "M15 7a5 5 0 1 1-4.5 7H7v3H4v-3l3.5-3.5A5 5 0 0 1 15 7Z M16 10h.01",
    status: "live",
    category: "aws",
    keyword: "aws access key identifier",
  },
  {
    slug: "sts-assume-role-builder",
    name: "AWS STS Assume Role Command Builder",
    short: "Assume role",
    tagline: "Chaining caps at one hour",
    description:
      "Build an aws sts assume-role command or a config profile, with the session duration rules that are not documented where you look for them.",
    icon: "M4 17l6-5-6-5 M12 19h8",
    status: "live",
    category: "aws",
    keyword: "sts assume role builder",
  },
  {
    slug: "kms-key-policy-analyzer",
    name: "AWS KMS Key Policy Analyzer",
    short: "KMS key policy",
    tagline: "The one AWS mistake with no undo",
    description:
      "Check an AWS KMS key policy for the two mistakes that lock a key permanently: no IAM delegation, and no principal able to change the policy.",
    icon: "M21 2 12.5 10.5 M15.5 7.5 18 10 M11 13a4 4 0 1 1-5.7 5.7A4 4 0 0 1 11 13Z",
    status: "live",
    category: "aws",
    keyword: "kms key policy analyzer",
  },
  {
    slug: "aws-security-group-analyzer",
    name: "AWS Security Group Analyzer",
    short: "Security groups",
    tagline: "They cannot deny anything",
    description:
      "Check AWS security group rules for ports open to the internet, and see why a security group needs no return-traffic rule and cannot block anything.",
    icon: "M12 3 4 6v6c0 5 3.4 8.6 8 9 4.6-.4 8-4 8-9V6l-8-3Z",
    status: "live",
    category: "aws",
    keyword: "aws security group analyzer",
  },
  {
    slug: "aws-nacl-return-traffic-checker",
    name: "AWS Network ACL Return Traffic Checker",
    short: "NACL return traffic",
    tagline: "Stateless, so replies need a rule",
    description:
      "Check AWS network ACL rules for the missing ephemeral port range that drops return traffic while the security group looks perfectly correct.",
    icon: "M7 8l-4 4 4 4 M17 8l4 4-4 4 M14 4l-4 16",
    status: "live",
    category: "aws",
    keyword: "aws nacl return traffic checker",
  },

  // --- Docker config, capacity and conversion, released 2026-07-30 ---------
  {
    slug: "docker-logging-driver-generator",
    name: "Docker Logging Driver Generator",
    short: "Logging driver",
    tagline: "json-file never rotates",
    description:
      "Generate Docker logging configuration with rotation, because the default json-file driver grows until the disk is full and takes the daemon with it.",
    icon: "M4 4h16v4H4z M4 10h16v4H4z M4 16h16v4H4z",
    status: "live",
    category: "docker",
    keyword: "docker logging driver generator",
  },
  {
    slug: "dockerfile-nonroot-user-generator",
    name: "Dockerfile Non-Root USER Generator",
    short: "Non-root user",
    tagline: "Numeric, or Kubernetes rejects it",
    description:
      "Generate the USER, group and ownership lines a Dockerfile needs to run as a non-root user, for Debian, Alpine or distroless bases.",
    icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 11h-6",
    status: "live",
    category: "docker",
    keyword: "dockerfile nonroot user generator",
  },
  {
    slug: "oci-image-labels-generator",
    name: "Docker OCI Image Labels Generator",
    short: "OCI labels",
    tagline: "One of them actually does something",
    description:
      "Generate org.opencontainers.image.* labels for a Dockerfile, including the source label that links a GHCR package to its repository.",
    icon: "M20.6 13.4 12 22l-9-9V4a1 1 0 0 1 1-1h9l7.6 7.6a2 2 0 0 1 0 2.8Z M7 7h.01",
    status: "live",
    category: "docker",
    keyword: "oci image labels generator",
  },
  {
    slug: "docker-hub-rate-limit-calculator",
    name: "Docker Hub Pull Rate Limit Calculator",
    short: "Hub rate limits",
    tagline: "Counted per IP, not per person",
    description:
      "Work out whether your pull volume fits Docker Hub's rate limits, and why a cached image still costs a pull.",
    icon: "M12 2v6 M12 16v6 M4.9 4.9l4.2 4.2 M14.9 14.9l4.2 4.2 M2 12h6 M16 12h6",
    status: "live",
    category: "docker",
    keyword: "docker hub rate limit calculator",
  },
  {
    slug: "docker-registry-storage-calculator",
    name: "Docker Registry Storage Calculator",
    short: "Registry storage",
    tagline: "Deleting a tag frees nothing",
    description:
      "Work out what a registry actually stores. Layers are shared by digest, so fifty tags of one app cost far less than fifty images.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "docker",
    keyword: "docker registry storage calculator",
  },
  {
    slug: "docker-build-context-analyzer",
    name: "Docker Build Context Analyzer",
    short: "Build context",
    tagline: "All of it uploads before anything runs",
    description:
      "Find what is making a Docker build context large. Everything in it is sent to the daemon before the first instruction, whether or not it is copied.",
    icon: "M3 7h6l2 2h10v10H3z M12 12v5 M9.5 14.5 12 12l2.5 2.5",
    status: "live",
    category: "docker",
    keyword: "docker build context analyzer",
  },
  {
    slug: "compose-to-docker-run",
    name: "Docker Compose to docker run Converter",
    short: "compose to run",
    tagline: "Names stop resolving",
    description:
      "Convert a Compose file into docker run commands, including the network you have to create yourself for service names to resolve.",
    icon: "M4 7h16 M4 17h16 M7 7v10 M17 7v10",
    status: "live",
    category: "docker",
    keyword: "compose to docker run",
  },
  {
    slug: "compose-version-migrator",
    name: "Docker Compose Version Migrator",
    short: "Version migrator",
    tagline: "version: is obsolete now",
    description:
      "Migrate a Compose file to the Compose Specification: drop the obsolete version key, and fix links, container_name and short-form depends_on.",
    icon: "M12 3v12 M8 11l4 4 4-4 M4 21h16",
    status: "live",
    category: "docker",
    keyword: "compose version migrator",
  },
  {
    slug: "compose-network-viewer",
    name: "Docker Compose Network and Port Viewer",
    short: "Compose networks",
    tagline: "Everything reaches everything",
    description:
      "See which Compose services can reach each other and which ports are published to the host, including the ones bound to every interface.",
    icon: "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M5 21a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M19 21a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M10 10 7 14 M14 10l3 4",
    status: "live",
    category: "docker",
    keyword: "compose network viewer",
  },
  {
    slug: "docker-command-explainer",
    name: "Docker Command Explainer",
    short: "Command explainer",
    tagline: "Which flags hand over the host",
    description:
      "Paste a docker run command and get every flag explained, with the ones that give a container control of the host called out.",
    icon: "M9 18h6 M10 22h4 M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2Z",
    status: "live",
    category: "docker",
    keyword: "docker command explainer",
  },

  // --- Docker build, registry and ops, released 2026-07-30 -----------------
  {
    slug: "buildkit-cache-mount-generator",
    name: "Docker BuildKit Cache Mount Generator",
    short: "Cache mounts",
    tagline: "apt deletes the cache you just mounted",
    description:
      "Add BuildKit cache mounts to a Dockerfile's install steps, including the two lines Debian images need before an apt cache mount does anything.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
    status: "live",
    category: "docker",
    keyword: "buildkit cache mount generator",
  },
  {
    slug: "buildkit-secret-mount-generator",
    name: "Docker BuildKit Secret Mount Generator",
    short: "Secret mounts",
    tagline: "ARG is in docker history forever",
    description:
      "Replace build-time ARG and ENV credentials with BuildKit secret mounts, so the value never enters a layer or the image metadata.",
    icon: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4 M12 15v2",
    status: "live",
    category: "docker",
    keyword: "buildkit secret mount generator",
  },
  {
    slug: "dockerignore-pattern-tester",
    name: "Docker .dockerignore Pattern Tester",
    short: "Pattern tester",
    tagline: "*.log does not match logs/app.log",
    description:
      "Test .dockerignore patterns against real paths. Docker uses Go's glob dialect, where a single star never crosses a slash and braces are not expanded.",
    icon: "M10 3H4v6 M14 21h6v-6 M21 3l-7 7 M3 21l7-7",
    status: "live",
    category: "docker",
    keyword: "dockerignore pattern tester",
  },
  {
    slug: "docker-manifest-viewer",
    name: "Docker Image Manifest Viewer",
    short: "Manifest viewer",
    tagline: "unknown/unknown is not broken",
    description:
      "Read a Docker or OCI image manifest: which platforms it covers, and why the unknown/unknown entries are attestations rather than faults.",
    icon: "M21 16V8l-9-5-9 5v8l9 5 9-5Z M3.3 7 12 12l8.7-5 M12 22V12",
    status: "live",
    category: "docker",
    keyword: "docker manifest viewer",
  },
  {
    slug: "docker-image-config-viewer",
    name: "Docker Image Config Viewer",
    short: "Image config",
    tagline: "Anyone who can pull can read your Env",
    description:
      "Read an image config: the user it runs as, its environment, and why diff_ids never match the manifest's layer digests.",
    icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z",
    status: "live",
    category: "docker",
    keyword: "docker image config viewer",
  },
  {
    slug: "docker-registry-token-decoder",
    name: "Docker Registry Token Decoder",
    short: "Registry token",
    tagline: "Check the scope before the credentials",
    description:
      "Decode a Docker registry bearer token and see exactly which repositories and actions it grants, without sending it anywhere.",
    icon: "M15 7a5 5 0 1 1-4.5 7H7v3H4v-3l3.5-3.5A5 5 0 0 1 15 7Z M16 10h.01",
    status: "live",
    category: "docker",
    keyword: "docker registry token decoder",
    seeAlso: [
      {
        to: "jwt-decoder",
        why: "if the token is not a registry one, because that reads any JWT and does not try to interpret scopes",
      },
    ],
  },
  {
    slug: "docker-healthcheck-generator",
    name: "Docker HEALTHCHECK Generator",
    short: "HEALTHCHECK",
    tagline: "Docker does nothing when it fails",
    description:
      "Generate a Docker HEALTHCHECK with the time-to-unhealthy worked out, and see why plain Docker never restarts an unhealthy container.",
    icon: "M3 12h4l3 8 4-16 3 8h4",
    status: "live",
    category: "docker",
    keyword: "docker healthcheck generator",
  },
  {
    slug: "docker-network-subnet-calculator",
    name: "Docker Network Subnet Calculator",
    short: "Network subnets",
    tagline: "31 networks, then it stops",
    description:
      "Work out how many Docker networks the default address pools allow, and whether they collide with a VPN or corporate range.",
    icon: "M12 3v6 M12 15v6 M5 12h14 M8 6l4-3 4 3 M8 18l4 3 4-3",
    status: "live",
    category: "docker",
    keyword: "docker network subnet calculator",
  },
  {
    slug: "docker-history-analyzer",
    name: "Docker History Analyzer",
    short: "History analyzer",
    tagline: "The rm did not save anything",
    description:
      "Read docker history output to find which layer added the size, and why deleting the files in a later layer made no difference.",
    icon: "M3 12a9 9 0 1 0 9-9 M3 3v6h6 M12 7v5l3 3",
    status: "live",
    category: "docker",
    keyword: "docker history analyzer",
  },
  {
    slug: "docker-run-to-compose",
    name: "Docker Run to Compose Converter",
    short: "run to compose",
    tagline: "Some flags have no equivalent",
    description:
      "Convert a docker run command into a Compose service, with the flags that describe the invocation rather than the service called out.",
    icon: "M4 7h16 M4 12h16 M4 17h9 M17 15l3 2-3 2",
    status: "live",
    category: "docker",
    keyword: "docker run to compose",
  },

  // --- Docker runtime, released 2026-07-30 ---------------------------------
  // What a container DOES, as opposed to what its Dockerfile says. Every one
  // of these exists because a Docker default is reasonable and its consequence
  // is not.
  {
    slug: "docker-cmd-entrypoint-tester",
    name: "Docker CMD and ENTRYPOINT Tester",
    short: "CMD vs ENTRYPOINT",
    tagline: "Why docker stop takes ten seconds",
    description:
      "See what a Dockerfile's ENTRYPOINT and CMD actually run, and whether PID 1 is your process or a shell that ignores SIGTERM.",
    icon: "M4 17l6-5-6-5 M12 19h8",
    status: "live",
    category: "docker",
    keyword: "docker cmd entrypoint tester",
  },
  {
    slug: "docker-port-mapping-tester",
    name: "Docker Port Mapping Tester",
    short: "Port mapping",
    tagline: "-p reaches past your firewall",
    description:
      "Resolve Docker -p port mappings, and find the ones published on every interface that bypass ufw and firewalld entirely.",
    icon: "M4 12h4 M16 12h4 M9 8h6v8H9z",
    status: "live",
    category: "docker",
    keyword: "docker port mapping tester",
  },
  {
    slug: "docker-volume-mount-converter",
    name: "Docker -v to --mount Converter",
    short: "-v to --mount",
    tagline: "-v invents missing directories",
    description:
      "Convert Docker -v mounts to --mount syntax. The difference that matters: -v creates a missing host path, --mount refuses to start.",
    icon: "M3 7h6l2 2h10v10H3z",
    status: "live",
    category: "docker",
    keyword: "docker volume mount converter",
  },
  {
    slug: "docker-restart-policy-simulator",
    name: "Docker Restart Policy Simulator",
    short: "Restart policy",
    tagline: "The backoff resets after ten seconds",
    description:
      "See when Docker will restart a container, how the backoff grows, and why a container that survives ten seconds never backs off at all.",
    icon: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5",
    status: "live",
    category: "docker",
    keyword: "docker restart policy simulator",
  },
  {
    slug: "docker-exit-code-reference",
    name: "Docker Exit Code Explainer",
    short: "Exit codes",
    tagline: "137 is two different problems",
    description:
      "Look up a Docker container exit code. 137 is either the OOM killer or a stop timeout, and docker inspect is the only thing that tells them apart.",
    icon: "M9 12h6 M12 9v6 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
    status: "live",
    category: "docker",
    keyword: "docker exit code reference",
  },
  {
    slug: "docker-cpu-limit-converter",
    name: "Docker CPU Limit Converter",
    short: "CPU limits",
    tagline: "--cpu-shares limits nothing",
    description:
      "Convert between Docker --cpus, --cpu-quota and --cpu-shares, and see why a quota throttles bursty work that looks well under its limit.",
    icon: "M9 3v2 M15 3v2 M9 19v2 M15 19v2 M3 9h2 M3 15h2 M19 9h2 M19 15h2 M5 5h14v14H5z",
    status: "live",
    category: "docker",
    keyword: "docker cpu limit converter",
  },
  {
    slug: "docker-memory-limit-calculator",
    name: "Docker Memory Limit Calculator",
    short: "Memory limits",
    tagline: "-m 512m allows a gigabyte",
    description:
      "Work out what a Docker memory limit actually allows. Without --memory-swap the container gets twice the limit before anything is killed.",
    icon: "M6 4h12v16H6z M9 8h6 M9 12h6 M9 16h3",
    status: "live",
    category: "docker",
    keyword: "docker memory limit calculator",
  },
  {
    slug: "compose-variable-interpolation-tester",
    name: "Docker Compose Interpolation Tester",
    short: "Compose interpolation",
    tagline: "An unset variable is an empty string",
    description:
      "Test Docker Compose ${VAR} interpolation with real .env values, including the difference between :- and - that only shows on empty values.",
    icon: "M8 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2 M16 3h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-2 M12 8v8",
    status: "live",
    category: "docker",
    keyword: "compose variable interpolation tester",
  },
  {
    slug: "docker-env-precedence-tester",
    name: "Docker Environment Variable Precedence Tester",
    short: "Env precedence",
    tagline: "Your shell does not reach the container",
    description:
      "Work out which environment variable wins between Dockerfile ENV, env_file, environment and -e, and why your shell is not on the list.",
    icon: "M4 6h16 M4 12h10 M4 18h6 M18 14l3 3-3 3",
    status: "live",
    category: "docker",
    keyword: "docker env precedence tester",
  },
  {
    slug: "compose-override-merge-previewer",
    name: "Docker Compose Override Merge Previewer",
    short: "Override merge",
    tagline: "An override can add a port, never remove one",
    description:
      "See what docker compose -f a.yml -f b.yml produces. Some lists are appended and some are replaced, in the same merge.",
    icon: "M8 4h8v6H8z M4 14h8v6H4z M12 14h8v6h-8z",
    status: "live",
    category: "docker",
    keyword: "compose override merge previewer",
  },

  // --- Docker structure, released 2026-07-30 -------------------------------
  // Both read the EXISTING dockerfile.ts parser. These answer structural
  // questions; dockerfile-linter answers per-rule ones.
  {
    slug: "dockerfile-multi-stage-analyzer",
    name: "Dockerfile Multi-Stage Build Analyzer",
    short: "Multi-stage analyzer",
    tagline: "Which stages reach the image",
    description:
      "Graph the stages in a multi-stage Dockerfile: what reaches the final image, what is dead, and which COPY --from targets do not resolve.",
    icon: "M4 4h6v6H4z M14 14h6v6h-6z M10 7h4a2 2 0 0 1 2 2v5",
    status: "live",
    category: "docker",
    keyword: "dockerfile multi stage analyzer",
  },
  {
    slug: "dockerignore-validator",
    name: "Dockerignore Validator",
    short: "Dockerignore validator",
    tagline: "It is not .gitignore",
    description:
      "Check a .dockerignore file: negation ordering, the leading slash that does nothing, and the entries that keep your build context small.",
    icon: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M9 15l6-6 M9 9l6 6",
    status: "live",
    category: "docker",
    keyword: "dockerignore validator",
  },

  // --- Terraform batch 5, released 2026-07-30 ------------------------------
  // Block-level generators and an unused-declaration linter. All on hcl.ts.
  {
    slug: "terraform-dynamic-block-generator",
    name: "Terraform dynamic Block Generator",
    short: "dynamic blocks",
    tagline: "It is ingress.value, not each.value",
    description:
      "Convert repeated nested Terraform blocks into a dynamic block, with the iterator named correctly and the meta-argument blocks that cannot be dynamic flagged.",
    icon: "M4 6h16 M4 12h16 M4 18h16 M9 3v18",
    status: "live",
    category: "terraform",
    keyword: "terraform dynamic block generator",
  },
  {
    slug: "terraform-check-block-generator",
    name: "Terraform check and precondition Generator",
    short: "check blocks",
    tagline: "A failed check does not stop the apply",
    description:
      "Generate Terraform precondition, postcondition and check blocks, and see which of them actually stops a run and which only warns.",
    icon: "M9 12l2 2 4-4 M12 3l7 4v6c0 4-3 7-7 8-4-1-7-4-7-8V7l7-4Z",
    status: "live",
    category: "terraform",
    keyword: "terraform check block generator",
  },
  {
    slug: "terraform-variables-generator",
    name: "Terraform variables.tf Generator",
    short: "variables generator",
    tagline: "From the var. references you already wrote",
    description:
      "Generate variables.tf from the var. references in a Terraform file, with the type inferred from usage and labelled as the guess it is.",
    icon: "M4 7V5h16v2 M12 5v14 M9 19h6",
    status: "live",
    category: "terraform",
    keyword: "terraform variables generator",
  },
  {
    slug: "terraform-linter",
    name: "Terraform Unused Declaration Linter",
    short: "Unused declarations",
    tagline: "Dead variables, locals and data sources",
    description:
      "Find Terraform variables, locals and data sources that are declared and never used, plus references with no declaration behind them.",
    icon: "M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14 M10 11v5 M14 11v5",
    status: "live",
    category: "terraform",
    keyword: "terraform linter",
  },
  {
    slug: "atlantis-yaml-generator",
    name: "Terraform Atlantis YAML Generator",
    short: "atlantis.yaml",
    tagline: "when_modified misses your modules",
    description:
      "Generate an atlantis.yaml for Terraform projects, with the when_modified paths that shared modules need or a module change plans nothing.",
    icon: "M12 2 2 7l10 5 10-5-10-5Z M2 17l10 5 10-5 M2 12l10 5 10-5",
    status: "live",
    category: "terraform",
    keyword: "atlantis yaml generator",
  },

  // --- Terraform batch 4, released 2026-07-30 ------------------------------
  // Five pages over hcl-expr.ts, a real HCL expression evaluator. No browser
  // has had one, which is why terraform console needs a working directory.
  {
    slug: "terraform-function-tester",
    name: "Terraform Function Tester and HCL Console",
    short: "Function tester",
    tagline: "terraform console, in a tab",
    description:
      "Evaluate Terraform expressions and built-in functions in your browser. No init, no state, no provider, and nothing leaves the page.",
    icon: "M4 17l6-5-6-5 M12 19h8",
    status: "live",
    category: "terraform",
    keyword: "terraform function tester",
  },
  {
    slug: "terraform-for-expression-tester",
    name: "Terraform for Expression Tester",
    short: "for expression tester",
    tagline: "Where do the keys collide?",
    description:
      "Test a Terraform for expression against real data and find the duplicate keys that silently drop elements when it feeds a for_each.",
    icon: "M3 12h4l3-8 4 16 3-8h4",
    status: "live",
    category: "terraform",
    keyword: "terraform for expression tester",
  },
  {
    slug: "terraform-interpolation-tester",
    name: "Terraform Interpolation Tester",
    short: "Interpolation tester",
    tagline: "null becomes an empty string",
    description:
      "Test Terraform string interpolation and see what each part converts to, including the null that silently renders as nothing.",
    icon: "M7 8h10 M7 12h6 M4 4h16v16H4z",
    status: "live",
    category: "terraform",
    keyword: "terraform interpolation tester",
  },
  {
    slug: "terraform-templatefile-tester",
    name: "Terraform templatefile Tester",
    short: "templatefile tester",
    tagline: "Render it before you apply it",
    description:
      "Render a Terraform template with its variables, including the if and for directives, and find the shell syntax that collides with interpolation.",
    icon: "M4 6h16 M4 10h16 M4 14h10 M4 18h7",
    status: "live",
    category: "terraform",
    keyword: "terraform templatefile tester",
  },
  {
    slug: "terraform-resource-count-calculator",
    name: "Terraform Resource Count Calculator",
    short: "Expansion calculator",
    tagline: "How many objects, not how many blocks",
    description:
      "Work out how many instances Terraform count and for_each expressions actually create, and catch the ones that expand to zero.",
    icon: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
    status: "live",
    category: "terraform",
    keyword: "terraform resource count calculator",
  },

  // --- Terraform batch 3, released 2026-07-30 ------------------------------
  // Refactoring and state moves, generators, and the OpenTofu path. Three new
  // modules, no new dependencies.
  {
    slug: "terraform-count-to-foreach",
    name: "Terraform count to for_each Converter",
    short: "count to for_each",
    tagline: "With the moved blocks it needs",
    description:
      "Convert Terraform count to for_each and get the moved blocks the change needs, so the refactor does not destroy every existing instance.",
    icon: "M4 6h16 M4 12h10 M4 18h6 M18 14l3 3-3 3",
    status: "live",
    category: "terraform",
    keyword: "terraform count to foreach",
  },
  {
    slug: "terraform-moved-block-generator",
    name: "Terraform moved Block Generator",
    short: "moved blocks",
    tagline: "Rename without destroying",
    description:
      "Generate Terraform moved blocks from old and new addresses, with the cycles, type changes and redundant module moves that Terraform rejects flagged first.",
    icon: "M5 12h14 M13 6l6 6-6 6",
    status: "live",
    category: "terraform",
    keyword: "terraform moved block generator",
  },
  {
    slug: "terraform-state-mv-builder",
    name: "Terraform state mv Command Builder",
    short: "state mv builder",
    tagline: "No plan, no undo",
    description:
      "Build terraform state mv commands with correct shell quoting, plus the backup command to run first, because state mv takes effect immediately.",
    icon: "M4 7h16 M4 12h16 M4 17h9 M17 15l3 2-3 2",
    status: "live",
    category: "terraform",
    keyword: "terraform state mv builder",
  },
  {
    slug: "terraform-target-flag-builder",
    name: "Terraform target Flag Builder",
    short: "target flags",
    tagline: "And why to stop using it",
    description:
      "Build quoted terraform -target and -replace flags from a list of addresses, with the reason Terraform calls targeting an escape hatch.",
    icon: "M12 2v4 M12 18v4 M2 12h4 M18 12h4 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
    status: "live",
    category: "terraform",
    keyword: "terraform target flag builder",
  },
  {
    slug: "terraform-outputs-generator",
    name: "Terraform outputs.tf Generator",
    short: "outputs generator",
    tagline: "Outputs are not sensitive by default",
    description:
      "Generate outputs.tf from Terraform resource blocks, with the resources whose outputs need sensitive = true called out first.",
    icon: "M12 21V9 M8 13l4-4 4 4 M4 3h16",
    status: "live",
    category: "terraform",
    keyword: "terraform outputs generator",
  },
  {
    slug: "terraform-remote-state-generator",
    name: "Terraform Remote State Data Source Generator",
    short: "remote state",
    tagline: "It grants read of the whole state",
    description:
      "Generate a terraform_remote_state data source from a backend block, and see why passing values through a parameter store is usually better.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v6c0 1.7 3.6 3 8 3 M20 6v6 M14 18h7 M18 15l3 3-3 3",
    status: "live",
    category: "terraform",
    keyword: "terraform remote state generator",
  },
  {
    slug: "terraform-provider-block-generator",
    name: "Terraform Provider Block Generator",
    short: "provider blocks",
    tagline: "docker is not hashicorp/docker",
    description:
      "Generate required_providers and provider blocks from the resource types in your Terraform, with the providers that are not published by HashiCorp named.",
    icon: "M21 16V8l-9-5-9 5v8l9 5 9-5Z M3.3 7 12 12l8.7-5 M12 22V12",
    status: "live",
    category: "terraform",
    keyword: "terraform provider block generator",
  },
  {
    slug: "terraform-gitignore-generator",
    name: "Terraform .gitignore Generator and Checker",
    short: "gitignore checker",
    tagline: ".terraform* eats the lock file",
    description:
      "Check a Terraform .gitignore for the pattern that excludes .terraform.lock.hcl, plus the state, plan and tfvars files that must not be committed.",
    icon: "M3 3h18v18H3z M8 8l8 8 M16 8l-8 8",
    status: "live",
    category: "terraform",
    keyword: "terraform gitignore generator",
  },
  {
    slug: "terraform-to-opentofu-migration",
    name: "Terraform to OpenTofu Migration Checker",
    short: "OpenTofu migration",
    tagline: "The state is the part to watch",
    description:
      "Check what a Terraform configuration needs before moving to OpenTofu: the state format at the 1.5 fork point, the lock file, and the cloud block.",
    icon: "M8 3v4 M16 3v4 M4 11h16 M6 7h12v13H6z M10 15l4 2-4 2",
    status: "live",
    category: "terraform",
    keyword: "terraform to opentofu migration",
  },
  {
    slug: "tfvars-to-json-converter",
    name: "Terraform tfvars to JSON Converter",
    short: "tfvars to JSON",
    tagline: "The JSON file wins",
    description:
      "Convert a .tfvars file to terraform.tfvars.json. The JSON form is loaded after the HCL form, so leaving both in place changes which values apply.",
    icon: "M8 3H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2 M16 3h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "terraform",
    keyword: "tfvars to json converter",
  },

  // --- Terraform batch 2, released 2026-07-30 ------------------------------
  // Ten tools over three new modules, all built on the EXISTING hcl.ts parser
  // or on plain JSON. Nothing new was installed for any of them.
  {
    slug: "terraform-version-constraint-parser",
    name: "Terraform Version Constraint Parser",
    short: "Version constraints",
    tagline: "What ~> actually allows",
    description:
      "Spell out what a Terraform version constraint allows. ~> 1.2 and ~> 1.2.0 permit different things, and this shows the range for each.",
    icon: "M4 12h4l3-8 3 16 3-8h4",
    status: "live",
    category: "terraform",
    keyword: "terraform version constraint parser",
  },
  {
    slug: "terraform-resource-address-parser",
    name: "Terraform Resource Address Parser",
    short: "Address parser",
    tagline: "Quote it before the shell eats it",
    description:
      "Break a Terraform resource address into its parts, and find the two things that break CLI commands: an attribute on the end and unquoted brackets.",
    icon: "M3 12h6m6 0h6 M9 8v8 M15 8v8",
    status: "live",
    category: "terraform",
    keyword: "terraform resource address parser",
  },
  {
    slug: "terraform-cidrsubnet-calculator",
    name: "Terraform cidrsubnet Calculator",
    short: "cidrsubnet calculator",
    tagline: "newbits is added, not the target",
    description:
      "Resolve cidrsubnet, cidrhost and cidrnetmask exactly, and catch the mistake that breaks every plan: newbits is added to the prefix, not the prefix you want.",
    icon: "M3 5h18 M3 12h18 M3 19h18 M8 5v14 M16 5v14",
    status: "live",
    category: "terraform",
    keyword: "terraform cidrsubnet calculator",
  },
  {
    slug: "terraform-import-block-generator",
    name: "Terraform Import Block Generator",
    short: "Import blocks",
    tagline: "The id is not the name",
    description:
      "Turn resource blocks into Terraform import blocks, with the id format named for each type. An SQS queue imports by URL, an IAM role by name.",
    icon: "M12 3v12 M8 11l4 4 4-4 M4 21h16",
    status: "live",
    category: "terraform",
    keyword: "terraform import block generator",
  },
  {
    slug: "terraform-lock-file-viewer",
    name: "Terraform Lock File Viewer",
    short: "Lock file viewer",
    tagline: "Why CI fails and your laptop does not",
    description:
      "Read .terraform.lock.hcl and find the missing platform hashes that make init fail on Linux after working on a Mac.",
    icon: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4",
    status: "live",
    category: "terraform",
    keyword: "terraform lock file viewer",
  },
  {
    slug: "terraform-variables-checker",
    name: "Terraform Variables Checker",
    short: "Variables checker",
    tagline: "A missing value hangs CI",
    description:
      "Compare variables.tf against your tfvars: find the required variable that will make Terraform prompt, and the typo'd key Terraform only warns about.",
    icon: "M9 7h6 M9 12h6 M9 17h3 M5 3h14v18H5z",
    status: "live",
    category: "terraform",
    keyword: "terraform variables checker",
  },
  {
    slug: "tfvars-to-env-vars",
    name: "Terraform tfvars to Env Vars Converter",
    short: "tfvars to TF_VAR_",
    tagline: "Lists and maps have to be JSON",
    description:
      "Convert a .tfvars file to TF_VAR_ exports. Lists and maps must be JSON, and env vars lose to any tfvars file in the directory.",
    icon: "M4 17l6-5-6-5 M12 19h8",
    status: "live",
    category: "terraform",
    keyword: "tfvars to env vars",
  },
  {
    slug: "terraform-deprecation-checker",
    name: "Terraform Deprecated Syntax Checker",
    short: "Deprecation checker",
    tagline: "What a current Terraform rejects",
    description:
      "Find Terraform syntax that a current version rejects or warns on: quoted types, list() and map(), template_file, and interpolation-only strings.",
    icon: "M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    status: "live",
    category: "terraform",
    keyword: "terraform deprecation checker",
  },
  {
    slug: "terraform-state-viewer",
    name: "Terraform State File Viewer",
    short: "State viewer",
    tagline: "Read it without uploading it",
    description:
      "Read a terraform.tfstate in your browser: resources, tainted and deposed instances, and which attributes hold credentials in plaintext.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6",
    status: "live",
    category: "terraform",
    keyword: "terraform state viewer",
  },
  {
    slug: "terraform-plan-json-viewer",
    name: "Terraform Plan JSON Viewer",
    short: "Plan JSON viewer",
    tagline: "It is not redacted",
    description:
      "Read terraform show -json output: what is destroyed, which attribute forces each replacement, and the sensitive values the JSON does not redact.",
    icon: "M9 11l3 3 8-8 M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
    status: "live",
    category: "terraform",
    keyword: "terraform plan json viewer",
  },

  // --- Terraform, released 2026-07-30 --------------------------------------
  // Four views over the EXISTING hcl.ts parser. No new parser was needed.
  {
    slug: "hcl-to-json-converter",
    name: "Terraform HCL to JSON Converter",
    short: "HCL to JSON",
    tagline: "And what the conversion loses",
    description:
      "Convert Terraform HCL to its JSON syntax, with the expressions that become strings named rather than silently changed.",
    icon: "M4 8h13l-3-3 M20 16H7l3 3",
    status: "live",
    category: "terraform",
    keyword: "hcl to json converter",
  },
  {
    slug: "terraform-module-source-validator",
    name: "Terraform Module Source Validator",
    short: "Module source validator",
    tagline: "version only works for the registry",
    description:
      "Check Terraform module sources for the pinning mistakes that let a module change under you: version on a git source, a branch ref, or no constraint at all.",
    icon: "M12 2 2 7l10 5 10-5-10-5Z M2 17l10 5 10-5 M2 12l10 5 10-5",
    status: "live",
    category: "terraform",
    keyword: "terraform module source validator",
  },
  {
    slug: "terraform-backend-config-decoder",
    name: "Terraform Backend Config Decoder",
    short: "Backend decoder",
    tagline: "Is state actually locked?",
    description:
      "Read a Terraform backend block and find the missing state lock, the absent encryption, and the interpolation that can never work.",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "terraform",
    keyword: "terraform backend config decoder",
  },
  {
    slug: "terraform-naming-convention-validator",
    name: "Terraform Naming Convention Validator",
    short: "Naming validator",
    tagline: "A hyphen makes a resource unreferenceable",
    description:
      "Check Terraform resource, variable and output names for the hyphen that breaks every reference, duplicates across files, and names that repeat their own type.",
    icon: "M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2 M9 20h6 M12 4v16",
    status: "live",
    category: "terraform",
    keyword: "terraform naming convention validator",
  },

  // --- Encode & decode -----------------------------------------------------
  // Six tools over one `codec.ts`. Each one exists because it has a trap worth
  // naming, which is the test in TOOL-PAGE-PATTERN.md section 2c.
  {
    slug: "url-encoder-decoder",
    name: "URL Encoder and Decoder",
    short: "URL encoder",
    tagline: "Which of the two functions you actually want",
    description:
      "Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.",
    icon: "M9.5 14.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2 M14.5 9.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2",
    status: "live",
    category: "encoding",
    keyword: "url encoder decoder",
  },
  {
    slug: "html-entity-encoder-decoder",
    name: "HTML Entity Encoder and Decoder",
    short: "HTML entities",
    tagline: "Five characters, not four hundred",
    description:
      "Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.",
    icon: "M8 6 3 12l5 6 M16 6l5 6-5 6 M13 4l-2 16",
    status: "live",
    category: "encoding",
    keyword: "html entity encoder decoder",
  },
  {
    slug: "hex-encoder-decoder",
    name: "Hex Encoder and Decoder",
    short: "Hex converter",
    tagline: "Bytes, with a hex dump",
    description:
      "Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.",
    icon: "M4 6h16 M4 12h16 M4 18h10 M7 3v18 M14 3v18",
    status: "live",
    category: "encoding",
    keyword: "hex to text converter",
  },
  {
    slug: "base32-encoder-decoder",
    name: "Base32 Encoder and Decoder",
    short: "Base32 converter",
    tagline: "Two alphabets that decode differently",
    description:
      "Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7 M9 12h6",
    status: "live",
    category: "encoding",
    keyword: "base32 encoder decoder",
  },
  {
    slug: "string-escape-converter",
    name: "String Escape Converter",
    short: "String escaper",
    tagline: "Six targets, one of them injection",
    description:
      "Escape a string for JSON, JavaScript, shell, SQL, regex and CSV at once, including the shell quote that is command injection when written the obvious way.",
    icon: "M10 4 7 20 M17 4l-3 16 M4 9h16 M3 15h16",
    status: "live",
    category: "encoding",
    keyword: "string escape converter",
  },
  {
    slug: "punycode-converter",
    name: "Punycode and IDN Converter",
    short: "Punycode converter",
    tagline: "The domain that is not what it looks like",
    description:
      "Convert a domain between Unicode and punycode, and detect the mixed scripts that make one name render identically to another.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3c2.5 2.4 4 5.6 4 9s-1.5 6.6-4 9 M12 3c-2.5 2.4-4 5.6-4 9s1.5 6.6 4 9",
    status: "live",
    category: "encoding",
    keyword: "punycode converter idn",
  },

  // --- Cryptography --------------------------------------------------------
  {
    slug: "hash-identifier",
    name: "Hash Identifier",
    short: "Hash identifier",
    tagline: "Length narrows it. Nothing identifies it",
    description:
      "Identify a hash from its length, with every algorithm that shares it, because SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes.",
    icon: "M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h4",
    status: "live",
    category: "cryptography",
    keyword: "hash identifier",
  },
  {
    slug: "password-hash-inspector",
    name: "Password Hash Inspector",
    short: "Password hash inspector",
    tagline: "Is the cost actually adequate?",
    description:
      "Read a bcrypt, Argon2, PBKDF2 or shadow hash and get its real cost parameters, plus the bcrypt limit that silently truncates at 72 bytes.",
    icon: "M12 2 4 6v6c0 5 3.4 9.1 8 10 4.6-.9 8-5 8-10V6l-8-4Z M9 12h6 M12 12v4",
    status: "live",
    category: "cryptography",
    keyword: "bcrypt argon2 hash inspector",
  },

  // --- MCP -----------------------------------------------------------------
  // Model Context Protocol. Config files, JSON-RPC frames and tool schemas:
  // all static, all checkable in the browser, and all failing silently today.
  {
    slug: "mcp-server-config-generator",
    name: "MCP Server Config Generator",
    short: "MCP config generator",
    tagline: "The config, and why yours does not start",
    description:
      "Generate an MCP server config for Claude Desktop, VS Code or .mcp.json, with the absolute-path and env-inheritance traps that stop a server starting.",
    icon: "M5 3h8l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M13 3v5h5 M8 13h8 M8 17h5",
    status: "live",
    category: "mcp",
    keyword: "mcp server config generator",
  },
  {
    slug: "mcp-server-config-validator",
    name: "MCP Server Config Validator",
    short: "MCP config validator",
    tagline: "Why the server never came up",
    description:
      "Validate an MCP server config and find why the server never starts: a relative command path, npx without -y, or env the process never inherits.",
    icon: "M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z M9 12l2 2 4-4",
    status: "live",
    category: "mcp",
    keyword: "mcp server config validator",
    seeAlso: [
      {
        to: "mcp-tool-poisoning-scanner",
        why: "after the server starts, because a config that works says nothing about what the tool descriptions tell the model to do",
      },
    ],
  },
  {
    slug: "mcp-structured-output-validator",
    name: "MCP Structured Output Validator",
    short: "Structured output validator",
    tagline: "The contract only the server has to keep",
    description:
      "Check an MCP tools/call result against the tool's declared outputSchema, plus the text block rule and the difference between isError and a protocol error.",
    icon: "M4 5h16v14H4z M8 9h8 M8 13h5 M15 16l2 2 4-4",
    status: "live",
    category: "mcp",
    keyword: "mcp outputschema structuredcontent",
    seeAlso: [
      {
        to: "mcp-tool-schema-validator",
        why: "for the input side, because a schema can be perfectly valid and still constrain nothing once a client hands it to a model",
      },
      {
        to: "mcp-jsonrpc-message-validator",
        why: "if the result is not the problem and the envelope around it is, since a protocol error and a tool failure are different shapes",
      },
    ],
  },
  {
    slug: "mcp-tool-schema-validator",
    name: "MCP Tool Schema Validator",
    short: "MCP schema validator",
    tagline: "The keywords the client ignores",
    description:
      "Validate an MCP tool inputSchema against the JSON Schema subset clients actually support, and catch the keywords that are silently ignored.",
    icon: "M4 6h16 M4 12h10 M4 18h7 M17 15l2 2 3-3",
    status: "live",
    category: "mcp",
    keyword: "mcp tool inputschema validator",
    seeAlso: [
      {
        to: "mcp-structured-output-validator",
        why: "for the output side, where a declared schema is a MUST for the server and only a SHOULD for the client to check",
      },
    ],
  },
  {
    slug: "mcp-tool-poisoning-scanner",
    name: "MCP Tool Poisoning Scanner",
    short: "Tool poisoning scanner",
    tagline: "The instruction you never see",
    description:
      "Scan an MCP tools/list response for hidden instructions: model-directed imperatives, key paths, zero-width characters and payloads buried in parameter defaults.",
    icon: "M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3z M12 8v4 M12 15h.01",
    status: "live",
    category: "mcp",
    keyword: "mcp tool poisoning",
    seeAlso: [
      {
        to: "mcp-tool-definition-linter",
        why: "once you trust the server, because the same definitions are also a cost you pay on every single request",
      },
      {
        to: "mcp-server-config-validator",
        why: "for the config that starts the server, since a server you have not read the tool list of is already running by then",
      },
    ],
  },
  {
    slug: "mcp-tool-definition-linter",
    name: "MCP Tool Definition Linter",
    short: "MCP tool linter",
    tagline: "What your tool list costs every request",
    description:
      "Lint an MCP tools/list response for naming collisions, missing parameter descriptions and the token cost your tool definitions add to every request.",
    icon: "M14.7 6.3a4 4 0 0 1-5 5L5 16v3h3l4.7-4.7a4 4 0 0 1 5-5l1.6-1.6-3-3Z",
    status: "live",
    category: "mcp",
    keyword: "mcp tool definition linter",
    seeAlso: [
      {
        to: "mcp-tool-poisoning-scanner",
        why: "before you trust the definitions at all, because this page reads them as documentation and that one reads them as instructions to the model",
      },
    ],
  },
  {
    slug: "mcp-jsonrpc-message-validator",
    name: "MCP JSON-RPC Message Validator",
    short: "MCP message validator",
    tagline: "Request, response or notification",
    description:
      "Validate an MCP JSON-RPC message: the id rules that separate a request from a notification, and the method names the protocol actually defines.",
    icon: "M4 5h16v10H7l-3 3V5Z M8 9h8 M8 12h5",
    status: "live",
    category: "mcp",
    keyword: "mcp json-rpc message validator",
    seeAlso: [
      {
        to: "mcp-structured-output-validator",
        why: "when the envelope is valid and the payload inside it is the question, since a schema the server declared is one only the server has to keep",
      },
    ],
  },
  {
    slug: "mcp-stdio-session-debugger",
    name: "MCP stdio Session Debugger",
    short: "MCP stdio debugger",
    tagline: "The print statement that broke the stream",
    description:
      "Debug an MCP stdio session log and find the stdout writes that corrupt the JSON-RPC stream, the framing errors, and an out-of-order handshake.",
    icon: "M4 4h16v14H4z M7 8h4 M7 11h7 M7 14h3 M16 12l2 2 3-3",
    status: "live",
    category: "mcp",
    keyword: "mcp stdio transport debugger",
  },
  {
    slug: "mcp-capability-negotiation-checker",
    name: "MCP Capability Negotiation Checker",
    short: "MCP handshake checker",
    tagline: "What the two sides actually agreed",
    description:
      "Check an MCP initialize handshake: protocol version mismatch, and the capabilities a client declares but never honours.",
    icon: "M8 7 4 12l4 5 M16 7l4 5-4 5 M13 5l-2 14",
    status: "live",
    category: "mcp",
    keyword: "mcp initialize handshake checker",
  },
  {
    slug: "mcp-resource-uri-validator",
    name: "MCP Resource URI Validator",
    short: "MCP URI validator",
    tagline: "Expand the template, see the result",
    description:
      "Validate an MCP resource URI or RFC 6570 template, expand it against variables, and catch the scheme and encoding mistakes that return nothing.",
    icon: "M9.5 14.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2 M14.5 9.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2",
    status: "live",
    category: "mcp",
    keyword: "mcp resource uri template validator",
  },

  // --- AI infrastructure ---------------------------------------------------
  // Developer tooling for the LLM APIs, in the same shape as everything else
  // here: paste a thing, get a verdict. Nothing calls a model.
  {
    slug: "llm-sse-stream-decoder",
    name: "LLM SSE Stream Decoder",
    short: "SSE stream decoder",
    tagline: "Reassemble the message from the wire",
    description:
      "Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.",
    icon: "M3 12h4l2-6 3 12 3-9 2 3h4",
    status: "live",
    category: "ai",
    keyword: "llm sse stream decoder",
  },
  {
    slug: "llm-tool-definition-converter",
    name: "LLM Tool Definition Converter",
    short: "Tool format converter",
    tagline: "Anthropic, OpenAI and MCP, both ways",
    description:
      "Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.",
    icon: "M4 8h13l-3-3 M20 16H7l3 3",
    status: "live",
    category: "ai",
    keyword: "llm tool definition converter",
  },
  {
    slug: "llm-json-schema-strict-checker",
    name: "LLM JSON Schema Strict Mode Checker",
    short: "Strict schema checker",
    tagline: "What structured output will refuse",
    description:
      "Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.",
    icon: "M6 3h9l4 4v14H6z M15 3v4h4 M9 13h6 M9 16h4",
    status: "live",
    category: "ai",
    keyword: "llm structured output schema checker",
  },
  {
    slug: "mcp-oauth-debugger",
    name: "MCP OAuth Flow Debugger",
    short: "MCP OAuth",
    tagline: "The token that works everywhere",
    description:
      "Check an MCP authorization flow: the resource parameter that binds a token to one server, PKCE, and the 401 challenge a client needs to discover anything.",
    icon: "M12 2a5 5 0 0 0-5 5v3H5v12h14V10h-2V7a5 5 0 0 0-5-5z M12 14v3",
    status: "live",
    category: "mcp",
    keyword: "mcp oauth resource indicator",
    seeAlso: [
      {
        to: "mcp-transport-checker",
        why: "if the connection fails before authorization matters, because the two HTTP transports fail with a 404 rather than a version error",
      },
    ],
  },
  {
    slug: "mcp-transport-checker",
    name: "MCP Transport Checker",
    short: "MCP transport",
    tagline: "Two protocols, one name",
    description:
      "Work out which MCP transport an exchange uses and why it failed. Streamable HTTP and the older HTTP+SSE mismatch as a 404 or a hang, never a version error.",
    icon: "M4 8h16 M4 16h16 M8 4v4 M16 16v4",
    status: "live",
    category: "mcp",
    keyword: "mcp streamable http vs sse",
    seeAlso: [
      {
        to: "mcp-oauth-debugger",
        why: "if the transport is right and the server still returns 401, because that is the authorization flow rather than the protocol",
      },
    ],
  },
  {
    slug: "mcp-server-scaffolding-generator",
    name: "MCP Server Scaffolding Generator",
    short: "MCP scaffold",
    tagline: "Starts correctly the first time",
    description:
      "Generate an MCP server skeleton with capabilities declared, logging on stderr where stdio needs it, and a tool description written as an interface.",
    icon: "M12 3l9 5v8l-9 5-9-5V8z M12 12l9-5 M12 12v9 M12 12L3 7",
    status: "live",
    category: "mcp",
    keyword: "mcp server template",
  },
  {
    slug: "chat-template-renderer",
    name: "LLM Chat Template Renderer",
    short: "Chat template",
    tagline: "What the model actually sees",
    description:
      "Render messages into the exact prompt string for ChatML, Llama 3, Mistral or Gemma, and catch the doubled BOS token that quietly degrades output.",
    icon: "M4 5h16v11H8l-4 4z M8 9h8 M8 12h5",
    status: "live",
    category: "ai",
    keyword: "chat template chatml llama mistral",
    seeAlso: [
      {
        to: "llm-token-counter",
        why: "to count the rendered string, because the template adds control tokens that a count of the message text alone misses",
      },
    ],
  },
  {
    slug: "llm-rate-limit-header-decoder",
    name: "LLM Rate Limit Header Decoder",
    short: "Rate limit headers",
    tagline: "Which bucket actually 429s",
    description:
      "Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.",
    icon: "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0 M12 7v5l3 2",
    status: "live",
    category: "ai",
    keyword: "anthropic ratelimit headers",
    seeAlso: [
      {
        to: "llm-rate-limit-planner",
        why: "to work out the throughput those limits allow, rather than reading a single response's remaining counts",
      },
    ],
  },
  {
    slug: "litellm-config-generator",
    name: "LiteLLM Proxy Config Generator",
    short: "LiteLLM config",
    tagline: "The prefix decides where it goes",
    description:
      "Generate a LiteLLM config.yaml with the provider prefix that routes the request, keys as environment variable names, and a load-balanced deployment group.",
    icon: "M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 15v6",
    status: "live",
    category: "ai",
    keyword: "litellm config yaml",
    seeAlso: [
      {
        to: "vllm-server-config-generator",
        why: "if the endpoint behind the proxy is your own, because an openai/ model without an api_base goes to OpenAI instead",
      },
      {
        to: "llm-api-cost-calculator",
        why: "to price what routes through it, since a proxy makes changing model a config edit and the bill follows",
      },
    ],
  },
  {
    slug: "vllm-server-config-generator",
    name: "vLLM Server Config Generator",
    short: "vLLM config",
    tagline: "Whether it will actually start",
    description:
      "Build a vllm serve command and check the KV cache arithmetic: whether max-model-len fits, how many sequences really run, and where tensor parallelism breaks.",
    icon: "M3 5h18v6H3z M3 13h18v6H3z M7 8h.01 M7 16h.01 M11 8h6 M11 16h6",
    status: "live",
    category: "ai",
    keyword: "vllm max-model-len kv cache",
    seeAlso: [
      {
        to: "llm-vram-calculator",
        why: "for the same arithmetic without the command, including quantisation options vLLM does not serve",
      },
      {
        to: "what-llm-can-i-run",
        why: "to pick the model first, because this page assumes you already know which one you are serving",
      },
      {
        to: "litellm-config-generator",
        why: "to put a proxy in front of it, which is what gives clients one endpoint and an alias instead of a repository path",
      },
    ],
  },
  {
    slug: "ollama-modelfile-generator",
    name: "Ollama Modelfile Generator",
    short: "Ollama Modelfile",
    tagline: "num_ctx is not the model's context",
    description:
      "Generate an Ollama Modelfile with num_ctx set deliberately, plus the server variables that decide the rest, including the one that divides context between requests.",
    icon: "M12 3a4 4 0 0 1 4 4v1a4 4 0 0 1 0 8v2a3 3 0 0 1-8 0v-2a4 4 0 0 1 0-8V7a4 4 0 0 1 4-4z",
    status: "live",
    category: "ai",
    keyword: "ollama num_ctx modelfile",
    seeAlso: [
      {
        to: "llm-vram-calculator",
        why: "before raising num_ctx, because when the model and the cache stop fitting Ollama moves layers to the CPU rather than failing",
      },
    ],
  },
  {
    slug: "azure-storage-account-security-analyzer",
    name: "Azure Storage Account Security Analyzer",
    short: "Storage account",
    tagline: "The key makes the rest advisory",
    description:
      "Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7 M15 12l2 2 3-3",
    status: "live",
    category: "azure",
    keyword: "azure storage account security",
    seeAlso: [
      {
        to: "azure-sas-token-decoder",
        why: "because a SAS signed with the account key outlives every setting on this page, until the key is rotated",
      },
      {
        to: "gcp-storage-bucket-analyzer",
        why: "for the same question on Cloud Storage, where the invisible half is per-object ACLs rather than a shared key",
      },
    ],
  },
  {
    slug: "azure-vm-size-decoder",
    name: "Azure VM Size Decoder",
    short: "VM sizes",
    tagline: "No d means no temp disk",
    description:
      "Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.",
    icon: "M3 6h18v12H3z M7 10h2 M7 14h6 M17 10v4",
    status: "live",
    category: "azure",
    keyword: "azure vm size naming",
    seeAlso: [
      {
        to: "gcp-machine-type-decoder",
        why: "for the same job on GCP, where the architecture is a trailing letter on the series rather than a feature letter",
      },
    ],
  },
  {
    slug: "azure-cosmos-throughput-calculator",
    name: "Azure Cosmos DB Throughput Calculator",
    short: "Cosmos RU/s",
    tagline: "Divided evenly, not by demand",
    description:
      "Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 3v9l7 4 M4 8l8 4",
    status: "live",
    category: "azure",
    keyword: "cosmos db ru per partition",
    seeAlso: [
      {
        to: "dynamodb-capacity-calculator",
        why: "for the same question on DynamoDB, where a partition also caps at a share of the table's capacity",
      },
    ],
  },
  {
    slug: "gcp-storage-bucket-analyzer",
    name: "GCP Storage Bucket Analyzer",
    short: "GCS buckets",
    tagline: "Two access systems, one visible",
    description:
      "Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7 M9 13l2 2 4-4",
    status: "live",
    category: "gcp",
    keyword: "gcs uniform bucket level access",
    seeAlso: [
      {
        to: "gcp-signed-url-decoder",
        why: "because a signed URL reaches into the bucket regardless of what its IAM policy says about the holder",
      },
      {
        to: "s3-bucket-policy-analyzer",
        why: "for the same question on S3, where the equivalent of an object ACL is a bucket policy statement",
      },
      {
        to: "azure-storage-account-security-analyzer",
        why: "for the same question on Azure, where the invisible half is a shared key rather than per-object ACLs",
      },
    ],
  },
  {
    slug: "gcp-signed-url-decoder",
    name: "GCP Signed URL Decoder",
    short: "Signed URLs",
    tagline: "A bearer token in a URL",
    description:
      "Read a Cloud Storage signed URL: V4 or V2, how long it lives against the seven day cap, which service account signed it, and what it points at.",
    icon: "M9 13a5 5 0 0 1 7-7l3 3a5 5 0 0 1-7 7 M15 11a5 5 0 0 1-7 7l-3-3a5 5 0 0 1 7-7",
    status: "live",
    category: "gcp",
    keyword: "gcs signed url expires",
    seeAlso: [
      {
        to: "s3-presigned-url-decoder",
        why: "for the same job on S3, where the expiry is a duration too and the maximum differs by signing method",
      },
      {
        to: "gcp-storage-bucket-analyzer",
        why: "for the bucket the URL reaches into, whose IAM policy says nothing about whoever holds the URL",
      },
    ],
  },
  {
    slug: "gcp-machine-type-decoder",
    name: "GCP Machine Type Decoder",
    short: "Machine types",
    tagline: "The trailing letter is the architecture",
    description:
      "Read a GCP machine type: the series and its processor, the memory family's ratio, and the custom memory band that decides rejected from billed as extended.",
    icon: "M4 4h16v16H4z M9 9h6v6H9z M9 2v2 M15 2v2 M9 20v2 M15 20v2 M2 9h2 M2 15h2 M20 9h2 M20 15h2",
    status: "live",
    category: "gcp",
    keyword: "gcp machine type naming",
    seeAlso: [
      {
        to: "azure-vm-size-decoder",
        why: "for the same job on Azure, where the architecture is a feature letter rather than part of the series",
      },
    ],
  },
  {
    slug: "azure-resource-name-validator",
    name: "Azure Resource Name Validator",
    short: "Azure names",
    tagline: "One set of rules per provider",
    description:
      "Check Azure resource names against their own provider's rules: length, character set, and which types are globally unique because they become DNS labels.",
    icon: "M4 6h16 M4 12h10 M4 18h13 M18 10l3 3-3 3",
    status: "live",
    category: "azure",
    keyword: "azure naming rules validator",
    seeAlso: [
      {
        to: "azure-resource-id-parser",
        why: "to read a resource id you already have, which carries the subscription and resource group the name sits inside",
      },
    ],
  },
  {
    slug: "azure-blob-lifecycle-policy-analyzer",
    name: "Azure Blob Lifecycle Policy Analyzer",
    short: "Blob lifecycle",
    tagline: "The tier you leave early is billed anyway",
    description:
      "Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7 M9 14l2 2 4-4",
    status: "live",
    category: "azure",
    keyword: "azure blob lifecycle policy",
    seeAlso: [
      {
        to: "s3-lifecycle-policy-analyzer",
        why: "for the same question on S3, where the minimum storage durations differ and the transition rules do too",
      },
    ],
  },
  {
    slug: "gcp-resource-name-parser",
    name: "GCP Resource Name Parser",
    short: "GCP names",
    tagline: "Project ID is not project number",
    description:
      "Read a GCP resource name in any form: relative, full, self link or service account email. Names the project, the location, and whether it is an ID or a number.",
    icon: "M3 12h4l3-7 4 14 3-7h4",
    status: "live",
    category: "gcp",
    keyword: "gcp resource name project number",
    seeAlso: [
      {
        to: "gcp-iam-policy-analyzer",
        why: "because IAM bindings return project numbers and service account emails, which is where most of these names come from",
      },
      {
        to: "aws-arn-decoder",
        why: "for the same job on AWS, where one ARN format replaces four Google forms",
      },
      {
        to: "gcp-cloud-run-config-analyzer",
        why: "if the name is a Cloud Run service, because the service account it runs as is the part of its configuration that matters most",
      },
    ],
  },
  {
    slug: "gcp-cloud-run-config-analyzer",
    name: "GCP Cloud Run Config Analyzer",
    short: "Cloud Run",
    tagline: "No CPU between requests",
    description:
      "Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.",
    icon: "M5 12a7 7 0 0 1 7-7 M19 12a7 7 0 0 1-7 7 M12 5l3 3-3 3 M12 19l-3-3 3-3",
    status: "live",
    category: "gcp",
    keyword: "cloud run cpu throttling concurrency",
    seeAlso: [
      {
        to: "lambda-config-analyzer",
        why: "for the same question on Lambda, where concurrency is one request per instance and the trade-offs invert",
      },
      {
        to: "gcp-resource-name-parser",
        why: "to read the service account name it runs as, and tell a default one from a dedicated one",
      },
      {
        to: "gcp-pubsub-subscription-analyzer",
        why: "if the service is a Pub/Sub push endpoint, because there the HTTP response is the ack and the deadline is the subscription's",
      },
    ],
  },
  {
    slug: "gcp-pubsub-subscription-analyzer",
    name: "GCP Pub/Sub Subscription Analyzer",
    short: "Pub/Sub",
    tagline: "Duplicates are the ack deadline",
    description:
      "Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.",
    icon: "M4 6h16v10H9l-5 4z M8 10h8 M8 13h5",
    status: "live",
    category: "gcp",
    keyword: "pubsub ack deadline dead letter",
    seeAlso: [
      {
        to: "sqs-visibility-timeout-calculator",
        why: "for the same question on SQS, where the visibility timeout is the ack deadline and nothing extends it for you",
      },
      {
        to: "gcp-cloud-run-config-analyzer",
        why: "if the subscriber is a Cloud Run push endpoint, because there the HTTP response is the ack and CPU throttling stops anything after it",
      },
    ],
  },
  {
    slug: "azure-nsg-rule-analyzer",
    name: "Azure NSG Rule Analyzer",
    short: "Azure NSG",
    tagline: "First match wins, lowest number first",
    description:
      "Read an Azure NSG in evaluation order: which rule decides each port, which are never reached, and what the default rules at 65000 already allow.",
    icon: "M12 2l8 4v6c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z M8 11h8 M8 14h5",
    status: "live",
    category: "azure",
    keyword: "azure nsg rule priority order",
    seeAlso: [
      {
        to: "azure-rbac-role-analyzer",
        why: "for the other half of Azure access: the network says which packets arrive, RBAC says what the caller may then do",
      },
      {
        to: "gcp-firewall-rule-analyzer",
        why: "if you run both, because GCP breaks a priority tie in favour of the deny and Azure forbids the tie entirely",
      },
    ],
  },
  {
    slug: "gcp-firewall-rule-analyzer",
    name: "GCP Firewall Rule Analyzer",
    short: "GCP firewall",
    tagline: "On a tie, the deny wins",
    description:
      "Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.",
    icon: "M12 2l8 4v6c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z M9 12l2 2 4-4",
    status: "live",
    category: "gcp",
    keyword: "gcp firewall rule priority",
    seeAlso: [
      {
        to: "gcp-iam-policy-analyzer",
        why: "for the other half of GCP access: the firewall says which packets arrive, IAM says what the caller may then do",
      },
      {
        to: "azure-nsg-rule-analyzer",
        why: "if you run both, because Azure stops at the first match and GCP resolves an equal priority in favour of the deny",
      },
    ],
  },
  {
    slug: "azure-rbac-role-analyzer",
    name: "Azure RBAC Role Definition Analyzer",
    short: "Azure RBAC",
    tagline: "NotActions denies nothing",
    description:
      "Read an Azure custom role and see what it grants. NotActions subtracts from that role alone, so a role written to withhold an action usually withholds it from nobody.",
    icon: "M12 2l9 5v10l-9 5-9-5V7z M12 12l9-5 M12 12v10 M12 12L3 7",
    status: "live",
    category: "azure",
    keyword: "azure rbac notactions deny",
    seeAlso: [
      {
        to: "azure-resource-id-parser",
        why: "to check the assignableScopes, because a scope one level higher than intended reaches every resource beneath it",
      },
      {
        to: "azure-nsg-rule-analyzer",
        why: "for the network half: RBAC decides what a caller may do, the NSG decides whether the packet arrives at all",
      },
    ],
  },
  {
    slug: "azure-resource-id-parser",
    name: "Azure Resource ID Parser",
    short: "Azure resource ID",
    tagline: "Type and name pairs, not a path",
    description:
      "Break an Azure resource ID into subscription, resource group, provider and the type and name pairs after it, keeping the parents of a nested resource.",
    icon: "M3 12h4l3-8 4 16 3-8h4",
    status: "live",
    category: "azure",
    keyword: "azure resource id parser",
    seeAlso: [
      {
        to: "azure-rbac-role-analyzer",
        why: "because a resource ID is what a role assignment scope is, and the scope decides how far down the grant reaches",
      },
      {
        to: "azure-resource-name-validator",
        why: "before creating one, because the rules differ per provider and a globally unique type competes with every other tenant",
      },
    ],
  },
  {
    slug: "azure-sas-token-decoder",
    name: "Azure Storage SAS Token Decoder",
    short: "SAS decoder",
    tagline: "It cannot be revoked",
    description:
      "Decode an Azure Storage SAS token: what it grants, when it expires in UTC, and whether it can be revoked at all without rotating the account key.",
    icon: "M12 2a5 5 0 0 0-5 5v3H5v12h14V10h-2V7a5 5 0 0 0-5-5z M12 14v3",
    status: "live",
    category: "azure",
    keyword: "azure sas token decoder",
    seeAlso: [
      {
        to: "azure-storage-account-security-analyzer",
        why: "for the account behind the token, where shared key access is what makes a SAS possible at all",
      },
    ],
  },
  {
    slug: "gcp-iam-policy-analyzer",
    name: "GCP IAM Policy Analyzer",
    short: "GCP IAM",
    tagline: "allAuthenticatedUsers is public",
    description:
      "Read a Google Cloud IAM allow policy: the public bindings, the enormous basic roles, and the roles that grant impersonation and reach further than they look.",
    icon: "M12 3l8 4v6c0 5-3.5 7.5-8 8-4.5-.5-8-3-8-8V7z M9 12l2 2 4-4",
    status: "live",
    category: "gcp",
    keyword: "gcp iam policy analyzer allusers",
    seeAlso: [
      {
        to: "gcp-service-account-key-analyzer",
        why: "because roles/editor can create service account keys, which turns a role binding into a permanent credential",
      },
      {
        to: "gcp-firewall-rule-analyzer",
        why: "for the network half: IAM decides what a caller may do, the firewall decides whether the packet arrives at all",
      },
      {
        to: "gcp-resource-name-parser",
        why: "to read the members and resources a binding names, including which of them is a project number rather than an ID",
      },
    ],
  },
  {
    slug: "gcp-service-account-key-analyzer",
    name: "GCP Service Account Key Analyzer",
    short: "GCP SA key",
    tagline: "The credential that never expires",
    description:
      "Read a Google Cloud service account key: which account it belongs to, the key id needed to revoke it, and why it is the one GCP credential with no lifetime.",
    icon: "M15 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M11 11H3 M6 11v3 M9 11v2",
    status: "live",
    category: "gcp",
    keyword: "gcp service account key security",
    seeAlso: [
      {
        to: "gcp-iam-policy-analyzer",
        why: "because the key itself says nothing about what the account can do, and the roles bound to it are where that lives",
      },
    ],
  },
  {
    slug: "github-actions-linter",
    name: "GitHub Actions Workflow Linter",
    short: "Actions linter",
    tagline: "Who else can run code with your secrets",
    description:
      "Check a GitHub Actions workflow for script injection, pull_request_target running fork code with your secrets, and actions pinned to a movable ref.",
    icon: "M12 3v6 M12 15v6 M5 7l4 4 M15 13l4 4 M3 12h6 M15 12h6",
    status: "live",
    category: "ci",
    keyword: "github actions workflow security linter",
    seeAlso: [
      {
        to: "github-actions-minutes-calculator",
        why: "if the question is the bill rather than the security, because a timeout and a concurrency group are what that costs",
      },
    ],
  },
  {
    slug: "github-actions-minutes-calculator",
    name: "GitHub Actions Minutes and Cost Calculator",
    short: "Actions minutes",
    tagline: "macOS is ten Linux minutes",
    description:
      "Work out GitHub Actions minutes and cost, with the platform multiplier and the per-job rounding that bills a twenty second job as a full minute.",
    icon: "M12 8v4l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18",
    status: "live",
    category: "ci",
    keyword: "github actions minutes cost calculator",
    seeAlso: [
      {
        to: "github-actions-linter",
        why: "because the cheapest minutes are the ones you do not run, and a missing timeout or concurrency group is where they go",
      },
    ],
  },
  {
    slug: "postgres-connection-pool-calculator",
    name: "Postgres Connection Pool Calculator",
    short: "PG pool sizing",
    tagline: "work_mem is per sort, not per connection",
    description:
      "Size a Postgres connection pool against real memory. work_mem is charged per sort node rather than per connection, which is the term that causes OOM.",
    icon: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0 M4 6v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0",
    status: "live",
    category: "postgres",
    keyword: "postgres max_connections calculator",
    seeAlso: [
      {
        to: "postgres-explain-reader",
        why: "to count the sort nodes in your heaviest query, which is the input that moves this calculation most",
      },
    ],
  },
  {
    slug: "postgres-explain-reader",
    name: "Postgres EXPLAIN Plan Reader",
    short: "EXPLAIN reader",
    tagline: "Node times are per loop",
    description:
      "Read a Postgres EXPLAIN plan and find where the time went. Node times are per loop, so this multiplies them out and names the bad estimates.",
    icon: "M4 18h16 M7 18V9 M12 18V5 M17 18v-7",
    status: "live",
    category: "postgres",
    keyword: "postgres explain analyze reader",
    seeAlso: [
      {
        to: "postgres-connection-pool-calculator",
        why: "once you know how many sorts your plan has, because that count multiplies work_mem across every connection",
      },
    ],
  },
  {
    slug: "jq-filter-tester",
    name: "jq Filter Tester",
    short: "jq tester",
    tagline: "A filter is a stream, not a value",
    description:
      "Run a jq filter against JSON in your browser. Verified against real jq, with anything outside the supported subset reported rather than ignored.",
    icon: "M8 4h8 M12 4v10 M8 14a4 4 0 0 0 8 0 M6 20h12",
    status: "live",
    category: "data",
    keyword: "jq filter tester online",
  },
  {
    slug: "otel-collector-config-validator",
    name: "OpenTelemetry Collector Config Validator",
    short: "Collector validator",
    tagline: "The exporter no pipeline references",
    description:
      "Check how an OpenTelemetry Collector config is wired: which declared components are inert because no pipeline uses them, and whether processor order works.",
    icon: "M4 6h4v4H4z M16 6h4v4h-4z M10 14h4v4h-4z M8 8h8 M12 10v4",
    status: "live",
    category: "observability",
    keyword: "otel collector config validator",
  },
  {
    slug: "spf-record-checker",
    name: "SPF Record Checker",
    short: "SPF checker",
    tagline: "Ten lookups and it stops working",
    description:
      "Check an SPF record against RFC 7208: the ten DNS lookup limit that silently disables it, mechanisms after all, and the qualifiers that authorise everyone.",
    icon: "M3 7h18v10H3z M3 7l9 6 9-6",
    status: "live",
    category: "email",
    keyword: "spf record checker lookup limit",
    seeAlso: [
      {
        to: "dmarc-record-checker",
        why: "because SPF on its own enforces nothing, and DMARC is what turns an SPF failure into a decision",
      },
      {
        to: "dkim-record-checker",
        why: "because SPF and DKIM are the two signals DMARC aligns against, and a domain usually needs both",
      },
      {
        to: "dns-record-checker",
        why: "if the record is not being read at all, because two SPF TXT records at one name is a permerror and this finds it",
      },
    ],
  },
  {
    slug: "dmarc-record-checker",
    name: "DMARC Record Checker",
    short: "DMARC checker",
    tagline: "p=none protects nothing",
    description:
      "Check a DMARC record against RFC 7489: whether the policy enforces anything, whether reports go anywhere, and whether pct is letting spoofed mail through.",
    icon: "M4 5h16v14H4z M8 9h8 M8 13h5 M17 17l3-3-3-3",
    status: "live",
    category: "email",
    keyword: "dmarc record checker",
    seeAlso: [
      {
        to: "spf-record-checker",
        why: "because DMARC checks SPF alignment, and an SPF record over the lookup limit fails it for every sender",
      },
      {
        to: "dkim-record-checker",
        why: "to check the key the DKIM half of this policy depends on, including whether it has been revoked by an empty p",
      },
    ],
  },
  {
    slug: "dkim-record-checker",
    name: "DKIM Record Checker",
    short: "DKIM checker",
    tagline: "An empty p is a revocation",
    description:
      "Check a DKIM key record: the RSA key size read out of the key itself, the empty p that revokes it, and the t=y that asks verifiers to ignore failures.",
    icon: "M12 2l8 4v6c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z M9 12l2 2 4-4",
    status: "live",
    category: "email",
    keyword: "dkim record checker",
    seeAlso: [
      {
        to: "dmarc-record-checker",
        why: "because DKIM alone enforces nothing: DMARC is what turns a failed signature into a delivery decision",
      },
      {
        to: "dns-record-checker",
        why: "if the record is not resolving at all, since a long key is several TXT strings and rejoining them wrongly is the usual cause",
      },
      {
        to: "spf-record-checker",
        why: "because SPF and DKIM are the two signals DMARC aligns against, and the ten lookup limit is where SPF stops working",
      },
    ],
  },
  {
    slug: "dns-record-checker",
    name: "DNS Record Checker",
    short: "DNS records",
    tagline: "Legal syntax, wrong answer",
    description:
      "Check a zone file or dig output for the mistakes that parse: a missing trailing dot, a CNAME sharing a name, an MX pointing at an alias, two SPF records.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c2.5 2.4 4 5.6 4 9s-1.5 6.6-4 9c-2.5-2.4-4-5.6-4-9s1.5-6.6 4-9z",
    status: "live",
    category: "email",
    keyword: "dns zone file checker",
    seeAlso: [
      {
        to: "spf-record-checker",
        why: "to count the lookups inside an SPF record, because ten is a hard limit and exceeding it makes the record ignored",
      },
      {
        to: "dkim-record-checker",
        why: "to read the key inside a _domainkey TXT record, which this page checks the shape of but not the contents",
      },
    ],
  },
  {
    slug: "vector-database-sizing-calculator",
    name: "Vector Database Sizing Calculator",
    short: "Vector sizing",
    tagline: "The graph does not shrink",
    description:
      "Size a vector collection: raw vectors, the HNSW or IVF index, payload, replicas and the build peak. Quantisation shrinks the vectors and not the graph.",
    icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9z M12 12l8-4.5 M12 12v9 M12 12L4 7.5",
    status: "live",
    category: "ai",
    keyword: "vector database memory calculator",
    seeAlso: [
      {
        to: "rag-chunking-planner",
        why: "to get the vector count in the first place, because it is the chunk count and that is decided by the stride rather than the chunk size",
      },
    ],
  },
  {
    slug: "llm-agent-cost-calculator",
    name: "LLM Agent Loop Cost Calculator",
    short: "Agent loop cost",
    tagline: "Turn 20 pays for turns 1 to 19",
    description:
      "Cost a tool-calling agent run. Input tokens grow with the square of the turn count, which is what a cost-per-turn estimate misses, and caching divides it.",
    icon: "M4 12a8 8 0 0 1 8-8 M20 12a8 8 0 0 1-8 8 M12 4l3 3-3 3 M12 20l-3-3 3-3 M9 12h6",
    status: "live",
    category: "ai",
    keyword: "llm agent cost calculator",
    seeAlso: [
      {
        to: "llm-prompt-caching-planner",
        why: "to work out where the breakpoints go, since caching is what turns the quadratic term from expensive into affordable",
      },
      {
        to: "llm-token-counter",
        why: "to count the system prompt and tool definitions exactly, because the fixed part is multiplied by every turn",
      },
    ],
  },
  {
    slug: "llm-fine-tuning-cost-calculator",
    name: "LLM Fine-Tuning Cost Calculator",
    short: "Fine-tuning cost",
    tagline: "Training is the cheap part",
    description:
      "Price a fine-tune against a cached few-shot prompt: training, the per-request inference premium, hourly hosting, and the break-even between them.",
    icon: "M4 19V5 M4 15l5-5 4 4 7-7 M20 7h-4 M20 7v4",
    status: "live",
    category: "ai",
    keyword: "fine tuning cost calculator",
    seeAlso: [
      {
        to: "llm-prompt-caching-planner",
        why: "because the alternative to a fine-tune is a cached prompt, and how well it caches is what decides between them",
      },
      {
        to: "llm-api-cost-calculator",
        why: "to price the base model on its own, without the comparison",
      },
    ],
  },
  {
    slug: "cors-preflight-explainer",
    name: "CORS Preflight Explainer",
    short: "CORS explainer",
    tagline: "Why the browser blocked it",
    description:
      "Work out whether a browser will let your JavaScript read a cross-origin response, whether it preflights first, and which header is the reason if not.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
    status: "live",
    category: "web",
    keyword: "cors preflight checker",
  },
  {
    slug: "rag-chunking-planner",
    name: "RAG Chunking and Embedding Planner",
    short: "RAG chunk planner",
    tagline: "Overlap costs more than it looks",
    description:
      "Plan RAG chunking: how many chunks a corpus becomes, how much overlap adds to the tokens embedded, and whether the retrieved passages fit your context budget.",
    icon: "M4 5h16v4H4z M4 11h16v4H4z M4 17h10v3H4z",
    status: "live",
    category: "ai",
    keyword: "rag chunk size calculator",
    seeAlso: [
      {
        to: "llm-token-counter",
        why: "to measure the tokens per document exactly, because characters divided by four is off by up to 69% on real content",
      },
      {
        to: "vector-database-sizing-calculator",
        why: "to turn that chunk count into the memory the index needs, where the graph does not shrink when the vectors do",
      },
    ],
  },
  {
    slug: "promql-linter",
    name: "PromQL Linter and Explainer",
    short: "PromQL linter",
    tagline: "The queries that return the wrong number",
    description:
      "Parse a PromQL query and catch what still returns a number: anchored matchers, rate outside its aggregation, and a histogram quantile over raw counters.",
    icon: "M4 18h16 M4 18V6 M8 14l4-5 3 3 4-6",
    status: "live",
    category: "observability",
    keyword: "promql query checker",
    seeAlso: [
      {
        to: "prometheus-relabel-tester",
        why: "if no series come back at all, because a relabel rule can drop the target before a query ever sees it, and its regex is anchored the same way",
      },
    ],
  },
  {
    slug: "prometheus-relabel-tester",
    name: "Prometheus Relabel Config Tester",
    short: "Relabel tester",
    tagline: "Which rule dropped the target",
    description:
      "Trace a Prometheus relabel_configs block rule by rule against real labels. The regex is anchored, which is why most rules do not match what you expect.",
    icon: "M4 19h16 M4 19V5 M8 15l3-4 3 3 5-7",
    status: "live",
    category: "observability",
    keyword: "prometheus relabel_config tester",
    seeAlso: [
      {
        to: "promql-linter",
        why: "if the target is scraped and the query still returns nothing, because a label matcher regex is anchored exactly as these rules are",
      },
    ],
  },
  {
    slug: "llm-token-counter",
    name: "LLM Token Counter",
    short: "Token counter",
    tagline: "Exact, in your browser, or not at all",
    description:
      "Count tokens exactly with a real BPE vocabulary running in your browser. Nothing is uploaded, and characters divided by four is off by up to 69%.",
    icon: "M4 7h16 M4 12h10 M4 17h13 M18 15l2 2-2 2",
    status: "live",
    category: "ai",
    keyword: "token counter",
    seeAlso: [
      {
        to: "chat-template-renderer",
        why: "to see the rendered prompt with its control tokens, which is what actually gets counted",
      },
      {
        to: "llm-context-window-planner",
        why: "once you have the count, because that is where it goes: prompt plus max_tokens against the window",
      },
      {
        to: "rag-chunking-planner",
        why: "if you are counting a corpus rather than a prompt, because that turns a token count into a chunk count and an embedding cost",
      },
      {
        to: "llm-agent-cost-calculator",
        why: "if those tokens are an agent's system prompt, because the fixed part is resent on every turn of the loop",
      },
    ],
  },
  {
    slug: "llm-inference-speed-calculator",
    name: "LLM Inference Speed Calculator",
    short: "Inference speed",
    tagline: "Two bounds, and only one is the GPU",
    description:
      "Estimate local LLM tokens per second: decode bounded by memory bandwidth, prefill bounded by compute, plus time to first token and the layer split when it does not fit.",
    icon: "M13 3l-8 10h6l-2 8 8-10h-6l2-8z",
    status: "live",
    category: "ai",
    keyword: "llm tokens per second calculator",
    seeAlso: [
      {
        to: "what-llm-can-i-run",
        why: "to pick the model first, because this page assumes you already know which one you are running",
      },
      {
        to: "llm-quantization-comparison",
        why: "because reading fewer bytes per token is the main lever on decode speed, and that page prices every option",
      },
    ],
  },
  {
    slug: "llm-quantization-comparison",
    name: "LLM Quantization Comparison",
    short: "Quantisation comparison",
    tagline: "Q4_K_M is not four bits",
    description:
      "Compare every GGUF quantisation of a model: measured bits per weight, memory needed at your context, what fits, and what each one decodes at.",
    icon: "M4 19h4V9H4v10z M10 19h4V5h-4v14z M16 19h4v-7h-4v7z",
    status: "live",
    category: "ai",
    keyword: "q4_k_m bits per weight",
    seeAlso: [
      {
        to: "llm-vram-calculator",
        why: "to break one chosen quantisation down into weights, cache and overhead instead of comparing many",
      },
      {
        to: "llm-inference-speed-calculator",
        why: "because a narrower quantisation is fewer bytes read per token, which is what decode speed is bounded by",
      },
    ],
  },
  {
    slug: "what-llm-can-i-run",
    name: "What LLM Can I Run on My GPU",
    short: "What LLM can I run",
    tagline: "Fitting is not the same as usable",
    description:
      "Pick your GPU or Mac and see which local LLMs actually run on it, ranked, with estimated tokens per second and the quantisation that fits.",
    icon: "M4 5h16v10H4z M9 19h6 M12 15v4 M7 9h4 M7 12h7",
    status: "live",
    category: "ai",
    keyword: "what llm can i run",
    seeAlso: [
      {
        to: "llm-inference-speed-calculator",
        why: "once a model is chosen, because fitting and being fast enough to use are separate questions",
      },
      {
        to: "llm-vram-calculator",
        why: "once you have picked a model, because that page breaks one configuration down into weights, cache and overhead instead of ranking many",
      },
      {
        to: "llm-context-window-planner",
        why: "if the question turned out to be whether your prompt fits the model's window rather than whether the model fits your card",
      },
      {
        to: "vllm-server-config-generator",
        why: "to turn the chosen model into a command, with the flags that decide whether vLLM starts at all",
      },
    ],
  },
  {
    slug: "llm-vram-calculator",
    name: "GPU VRAM Calculator for LLM Inference",
    short: "VRAM calculator",
    tagline: "Weights, KV cache and what actually fits",
    description:
      "Work out the VRAM a local LLM needs: weights at any quantisation plus the KV cache at your context and batch size, from the real architecture.",
    icon: "M4 6h16v12H4z M8 10h8v4H8z M7 3v3 M12 3v3 M17 3v3 M7 18v3 M12 18v3 M17 18v3",
    status: "live",
    category: "ai",
    keyword: "how much vram for a 70b model",
    seeAlso: [
      {
        to: "llm-quantization-comparison",
        why: "to compare every quantisation at once rather than costing the one you already picked",
      },
      {
        to: "what-llm-can-i-run",
        why: "if you have the hardware but not the model yet, because that page ranks everything that fits rather than costing one choice",
      },
      {
        to: "llm-context-window-planner",
        why: "if the question is whether a prompt fits the model's context window rather than whether the model fits your card",
      },
      {
        to: "vllm-server-config-generator",
        why: "to turn the same arithmetic into a command, with the flags that decide whether vLLM starts at all",
      },
      {
        to: "ollama-modelfile-generator",
        why: "if you run it through Ollama, because raising num_ctx is what pushes a model off the GPU and it keeps serving from the CPU rather than failing",
      },
    ],
  },
  {
    slug: "llm-context-window-planner",
    name: "LLM Context Window Planner",
    short: "Context window planner",
    tagline: "Where the budget runs out",
    description:
      "Plan an LLM context window budget across system prompt, tools, history and output, and find where max_tokens truncates the answer instead of the input.",
    icon: "M3 6h18v12H3z M8 6v12 M8 10h13",
    status: "live",
    category: "ai",
    keyword: "llm context window calculator",
    seeAlso: [
      {
        to: "llm-vram-calculator",
        why: "if you are running the model yourself, because the limit there is the card's memory rather than the model's window",
      },
      {
        to: "what-llm-can-i-run",
        why: "if you have not chosen a model yet, because that page starts from the hardware and ranks what fits on it",
      },
      {
        to: "llm-token-counter",
        why: "if you do not have the token counts yet, because this page takes them as input and will not guess at them",
      },
    ],
  },
  {
    slug: "llm-prompt-caching-planner",
    name: "LLM Prompt Caching Planner",
    short: "Prompt caching planner",
    tagline: "Where to put the breakpoint",
    description:
      "Plan LLM prompt caching breakpoints and get the break-even read count: cache writes cost 1.25x at five minutes and 2x at one hour, reads cost 0.1x.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "ai",
    keyword: "llm prompt caching calculator",
    seeAlso: [
      {
        to: "llm-agent-cost-calculator",
        why: "if the prompt being cached is an agent's conversation, because that grows with the square of the turn count",
      },
      {
        to: "llm-fine-tuning-cost-calculator",
        why: "if the alternative on the table is a fine-tune, because how well the prompt caches is what decides between them",
      },
    ],
  },
  {
    slug: "llm-api-cost-calculator",
    name: "LLM API Cost Calculator",
    short: "API cost calculator",
    tagline: "The number that matches the invoice",
    description:
      "Calculate LLM API cost from your own token volumes and rates, including cache reads and writes, so the number matches the invoice rather than a guess.",
    icon: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M8 7h8 M8 11h2 M12 11h2 M16 11h.01 M8 15h2 M12 15h2 M16 15h.01",
    status: "live",
    category: "ai",
    keyword: "llm api cost calculator",
    seeAlso: [
      {
        to: "llm-fine-tuning-cost-calculator",
        why: "to compare that base model cost against a fine-tune, where the inference premium matters more than the training run",
      },
      {
        to: "litellm-config-generator",
        why: "if the calls go through a proxy, because that is where the model behind an alias is chosen",
      },
    ],
  },
  {
    slug: "llm-model-cost-comparison",
    name: "LLM Model Cost Comparison",
    short: "Model cost comparison",
    tagline: "Two models, one workload, your rates",
    description:
      "Compare LLM model cost side by side across Anthropic, OpenAI, Google and more, with your own rates overriding the table on either side.",
    icon: "M9 3H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h4V3Z M15 3h4a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-4V3Z M12 8v8",
    status: "live",
    category: "ai",
    keyword: "llm model cost comparison",
  },
  {
    slug: "llm-rate-limit-planner",
    name: "LLM API Rate Limit Planner",
    short: "Rate limit planner",
    tagline: "Which limit you hit first",
    description:
      "Plan around LLM API rate limits: what your request shape costs in tokens per minute, and which of RPM, input TPM or output TPM you hit first.",
    icon: "M12 21a9 9 0 1 1 9-9 M12 7v5l3 2 M18 18l4 4 M22 18l-4 4",
    status: "live",
    category: "ai",
    keyword: "llm api rate limit calculator",
    seeAlso: [
      {
        to: "llm-rate-limit-header-decoder",
        why: "to read the limits off a real response, because the headers say what your account actually has rather than what the docs list",
      },
    ],
  },
];

export const LIVE_TOOLS = TOOLS.filter((t) => t.status === "live");

export const getTool = (slug: string): Tool => {
  const tool = TOOLS.find((t) => t.slug === slug);
  if (!tool) throw new Error(`Unknown tool slug: ${slug}`);
  return tool;
};

/** Live tools grouped by category, in category order. Empty groups are dropped. */
export const TOOLS_BY_CATEGORY = TOOL_CATEGORIES.map((category) => ({
  ...category,
  tools: TOOLS.filter((t) => t.category === category.key),
})).filter((group) => group.tools.length > 0);
