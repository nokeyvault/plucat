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
 */
export const TOOL_CATEGORIES = [
  {
    key: "kubernetes",
    name: "Kubernetes",
    blurb: "Validate the manifests you have, or generate the one you need.",
  },
  {
    key: "terraform",
    name: "Terraform",
    blurb: "Check it parses, and format it the way terraform fmt would.",
  },
  {
    key: "docker",
    name: "Docker",
    blurb: "What the image will actually do once it is built and running.",
  },
  {
    key: "web",
    name: "Web security",
    blurb: "The headers that decide what a browser will let your page do.",
  },
  {
    key: "aws",
    name: "AWS",
    blurb: "Policies and buckets: who can actually reach what.",
  },
  {
    key: "data",
    name: "Data formats",
    blurb: "Is it valid, where exactly is it wrong, and what does it become.",
  },
  {
    key: "encoding",
    name: "Encode & decode",
    blurb: "Read what an encoded string actually says, and what it cost to get there.",
  },
  {
    key: "secrets",
    name: "Identifiers",
    blurb: "Generate a value that has to be unique, and understand what it encodes.",
  },
  {
    key: "general",
    name: "Networking & scheduling",
    blurb: "The things you end up looking up on some ad-filled site instead.",
  },
  {
    key: "cloud",
    name: "Cost & compliance",
    blurb: "Where the money goes, and how far along your controls already are.",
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
}

export const TOOLS: Tool[] = [
  {
    slug: "terraform-scanner",
    name: "Terraform Validator & Formatter",
    short: "Terraform validator",
    tagline: "Does it parse, and is it formatted?",
    description:
      "Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs. Then see how terraform fmt would format it, with the corrected file ready to copy. Runs in your browser.",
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
      "Generate a Kubernetes manifest from a short form: Deployment, Service, Ingress, PVC, HPA and PodDisruptionBudget, with resource limits, probes and a hardened security context filled in by default. Every manifest is checked by our own validator before you see it.",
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
      "Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language. Catches tabs, indentation mistakes, the values YAML quietly turns into booleans and octals, and removed API versions. Runs in your browser.",
    icon: "M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes yaml validator",
  },
  {
    slug: "iam-policy-analyzer",
    name: "IAM Policy Validator & Analyzer",
    short: "IAM validator",
    tagline: "Valid JSON? And what does it grant?",
    description:
      "Validate an AWS IAM policy as JSON with the exact line and column of any error, then see how much it actually grants: wildcards, escalation paths and risky trust relationships. Runs in your browser.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.75 11.5h4.5v3.5h-4.5z M10.75 11.5v-1.25a1.25 1.25 0 0 1 2.5 0v1.25",
    status: "live",
    category: "aws",
    keyword: "aws iam policy validator",
  },
  {
    slug: "kubernetes-network-policy-viewer",
    name: "Kubernetes Network Policy Viewer",
    short: "Network policy viewer",
    tagline: "What can reach what, and what just broke",
    description:
      "Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny. Flags the missing DNS rule that silently breaks every outbound connection, and egress to the cloud metadata endpoint.",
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
      "Compare two sets of manifests by meaning rather than by text. Key order, reordered containers, and everything the cluster wrote itself are ignored, so what is left is your change. Runs in your browser.",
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
      "Add up CPU and memory requests and limits across every container and replica, see the QoS class per workload, how many nodes it needs, and the gap between reserved and burstable capacity. Runs in your browser.",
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
      "Paste Roles, ClusterRoles and their bindings and see the effective permissions per subject, with the routes to cluster-admin named: impersonate, escalate, pod creation, token minting and reading Secrets. Runs in your browser.",
    icon: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M3 20a6 6 0 0 1 12 0 M17 11l2 2 4-4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes rbac permissions viewer",
  },
  {
    slug: "kubernetes-secret-decoder",
    name: "Kubernetes Secret Decoder",
    short: "Secret decoder",
    tagline: "See what is actually in there",
    description:
      "Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out. Runs entirely in your browser, which is the only sane place to paste a Secret.",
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
      "Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one. Paste several and it checks them for overlaps.",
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
      "Turn a cron expression into a sentence, see its next six run times in UTC and your own timezone, and catch the traps: the day-of-month and day-of-week OR rule, impossible dates, and the CronJob timezone default.",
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
      "Give it a VPC CIDR, a number of availability zones and your tiers, and get every subnet range allocated, with the AWS usable-host count, deliberate headroom for growth, and an optional Terraform locals block.",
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
      "Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults. It refuses the combinations that look right and silently skip runs.",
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
      "Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment. Also catches large integers that silently lose precision.",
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
      "Validate any YAML and get the exact position of a syntax error in plain language. Catches tabs, indentation that does not line up, and the unquoted values YAML quietly turns into booleans and octals.",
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
      "Convert YAML to JSON or back, with the direction detected automatically and key order preserved. Tells you what the conversion loses: comments, anchors, the document separator.",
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
      "Encode or decode base64 with the direction detected automatically. Non-ASCII text survives the round trip, both alphabets are handled, and binary output is a hex dump rather than replacement characters.",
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
      "Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone. Units are detected from the digit count and named, and the 2038 limit is flagged.",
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
      "Check a Dockerfile in your browser for the mistakes that cost you later: unpinned base images, containers running as root, credentials baked into a layer, shell-form CMD that never receives SIGTERM, and the layer ordering that makes every build slow.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M14 11h4v4h-4z M9 6h4v4H9z M3 15h18a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z",
    status: "live",
    category: "docker",
    keyword: "dockerfile linter best practices",
  },
  {
    slug: "csp-evaluator",
    name: "CSP Evaluator",
    short: "CSP evaluator",
    tagline: "Does this policy actually stop anything?",
    description:
      "Paste a Content-Security-Policy header and find out what it really enforces. Flags unsafe-inline, wildcards and data: script sources, and the directives like base-uri and frame-ancestors that do not fall back to default-src.",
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
      "Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired. Flags alg: none, missing expiry, long lifetimes and secrets sitting in the payload.",
    icon: "M4 6h16v4H4z M4 14h9v4H4z M17 14h3v4h-3z",
    status: "live",
    category: "encoding",
    keyword: "jwt decoder online",
  },
  {
    slug: "hash-generator",
    name: "Hash Generator",
    short: "Hash generator",
    tagline: "MD5 through SHA-512, and which to trust",
    description:
      "Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser. Says which algorithms are broken and why, and explains the trailing-newline difference that makes this disagree with sha256sum.",
    icon: "M9 3 7 21 M17 3l-2 18 M4 8.5h17 M3 15.5h17",
    status: "live",
    category: "encoding",
    keyword: "sha256 md5 hash generator",
  },
  {
    slug: "uuid-generator",
    name: "UUID Generator",
    short: "UUID generator",
    tagline: "v4 for random, v7 for sortable",
    description:
      "Generate UUIDs in bulk, version 4 or the newer time-ordered version 7, in any format you need. Explains why a random UUID makes a poor primary key and shows the timestamp embedded in every v7 value.",
    icon: "M4 7h16v10H4z M8 11h.01 M12 11h.01 M16 11h.01 M8 14h8",
    status: "live",
    category: "secrets",
    keyword: "uuid generator v4 v7",
  },
  {
    slug: "iam-policy-evaluator",
    name: "IAM Policy Evaluator",
    short: "IAM evaluator",
    tagline: "Is this actually allowed?",
    description:
      "Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it. Evaluates AWS's real precedence locally: explicit deny wins, NotAction, wildcards, SCPs and permissions boundaries.",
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
      "Estimate how much of your cloud bill is going to idle instances, unattached disks, forgotten snapshots and orphaned IPs, based on your spend and workload profile.",
    icon: "M12 1v22 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "soon",
    category: "cloud",
    keyword: "cloud waste calculator",
  },
  {
    slug: "s3-bucket-policy-analyzer",
    name: "S3 Bucket Policy Analyzer",
    short: "S3 policy analyzer",
    tagline: "Is this bucket actually public?",
    description:
      "Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing. Runs in your browser.",
    icon: "M4 7h16l-1.4 12.3a2 2 0 0 1-2 1.7H7.4a2 2 0 0 1-2-1.7Z M4 7c0-1.6 3.6-2.9 8-2.9s8 1.3 8 2.9-3.6 2.9-8 2.9S4 8.6 4 7Z",
    status: "live",
    category: "aws",
    keyword: "s3 bucket policy analyzer",
  },
  {
    slug: "s3-bucket-policy-generator",
    name: "S3 Bucket Policy Generator",
    short: "S3 policy generator",
    tagline: "Pick a pattern, get a safe policy",
    description:
      "Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails. Checked by our own analyzer before you see it.",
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
      "Paste one ARN or a hundred and see every field broken out and explained, with the mistakes that make an ARN silently match nothing: wrong partition for the region, a region on a global service, a short account id.",
    icon: "M4 8h16 M4 16h16 M9 4 7 20 M17 4l-2 16",
    status: "live",
    category: "aws",
    keyword: "aws arn decoder parser",
  },
  {
    slug: "cis-benchmark-explorer",
    name: "CIS Benchmark Explorer",
    short: "CIS explorer",
    tagline: "Work the controls, track the gaps",
    description:
      "Browse the CIS Foundations Benchmark controls for AWS, Azure and GCP, tick off what you have covered, and export a gap report for your auditor.",
    icon: "M9 4.5h6v2.5H9z M9 5.75H7a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6.75a1 1 0 0 0-1-1h-2 M9.5 13l2 2 3.5-3.5",
    status: "soon",
    category: "cloud",
    keyword: "cis benchmark checklist",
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
