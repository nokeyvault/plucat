// Worked scenarios, for tools whose input is a set of fields rather than one
// pasted document.
//
// The IAM policy evaluator takes an action, a resource, a principal, a same
// account flag, any number of context keys and up to four policies. A
// ToolExample carries a single `input` string and the loader in tool-examples.ts
// fills a single textarea, so neither could ever drive it. That is why the
// evaluator sat with no examples while `npm run check` reported full coverage:
// the coverage line counted only pages using mountWorkbench, and silently
// dropped the ones it could not serve. Both halves of that are fixed now.
//
// Every scenario carries a CLAIM that the build enforces: `expectOutcome` for
// the evaluator, `expectOutput` for a form generator. Both are to a scenario what
// `expectFinding` is to an example, and both run through the real engine in
// __check-scenarios.ts. A scenario whose label says "denied" and whose evaluation
// says otherwise fails the build rather than teaching the wrong rule.
//
// Since 2026-08-01 this file serves TWO tool shapes, discriminated by `kind`.
// See the note on the types below for why they are separate.

import type { Outcome, PolicyKind } from "../lib/tools/iam-evaluate";

// Two shapes, one registry.
//
// This file held exactly one shape until 2026-08-01: the IAM policy evaluator's,
// with `request` and `policies` fields baked into the type. It was described in
// NEXT-SESSION.md as "the mechanism" for form-shaped tools generally, and it was
// not one: it was the evaluator's own scenario format, and nothing else could
// use it without inventing an action and a resource it does not have.
//
// So `kind` discriminates. `policy` is the evaluator, unchanged. `form` serves
// any generator built on SpecForm, which is 57 tools and counting, by naming form
// FIELDS rather than a request.
//
// The two are not merged, and should not be. The evaluator's input genuinely is
// a request plus up to four policies, and flattening that into a bag of field
// names would lose the structure its whole explanation depends on.

interface ScenarioBase {
  /** Card heading. A few words. */
  label: string;
  /** One line: the rule this demonstrates. Not what it contains. */
  shows: string;
}

export interface PolicyScenario extends ScenarioBase {
  kind: "policy";
  /** The request being evaluated. */
  request: {
    action: string;
    resource: string;
    principal: string;
    /** False means the caller and the resource are in different accounts. */
    sameAccount: boolean;
    /** Condition keys the caller supplies. */
    context?: Record<string, string>;
  };
  /** The policies in play. Omitted kinds are left empty in the form. */
  policies: Partial<Record<PolicyKind, string>>;
  /** The outcome this MUST produce. Checked against the real evaluator. */
  expectOutcome: Outcome;
}

export interface FormScenario extends ScenarioBase {
  kind: "form";
  /**
   * Form field name to value, matching the `name` of a field in the page's
   * SpecForm sections. A boolean drives a checkbox.
   *
   * Every field the scenario cares about must be named. The loader RESETS the
   * form before applying these, so a field left out goes back to its default
   * rather than keeping whatever the previous scenario put there. That is the
   * same reasoning as the policy loader clearing all four policy boxes: a
   * leftover value silently changes the answer.
   */
  fields: Record<string, string | boolean>;
  /**
   * A finding id the generator MUST produce for these fields. The same claim a
   * ToolExample makes, carried across unchanged when a tool converted from a
   * textarea to a form, so no worked example lost its meaning in the move.
   */
  expectFinding?: string;
  /** Substrings the generated output MUST contain. */
  expectOutput?: string[];
  /** Substrings the output must NOT contain. For claims about what is omitted. */
  expectAbsent?: string[];
}

export type ToolScenario = PolicyScenario | FormScenario;

const ALLOW_S3 = `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "AllowS3", "Effect": "Allow", "Action": "s3:*", "Resource": "*" }
  ]
}`;

export const TOOL_SCENARIOS: Record<string, ToolScenario[]> = {
  // Migrated from tool-examples.ts when this tool went from a textarea to a form
  // on 2026-08-01. Each one carries the same `expectFinding` claim it made as an
  // example, so nothing it demonstrated was lost in the move.
  //
  // ONE example was deliberately dropped rather than migrated: "A policy that
  // does not exist", which typed `maxmemory-policy: allkeys-mru` and expected
  // REDIS-GEN-POLICY. A select holding the eight real policies makes that typo
  // unreachable, which is most of the point of converting this page. The engine
  // guard stays: it is still reachable from the harness and from anything that
  // calls generateRedisConf with hand-written text, and an engine that trusts its
  // caller because today's UI happens to be a dropdown is one UI change from
  // being wrong.
  "github-actions-minutes-calculator": [
    {
      kind: "form",
      label: "A macOS matrix leg",
      shows:
        "The same work as the Linux run, at ten times the charged minutes. The multiplier applies to the included allowance as well as the price, so it is not a rate that softens at volume.",
      fields: {
        plan: "team", "runs-per-month": "600", "jobs-per-run": "3",
        "minutes-per-job": "4", runner: "macos",
      },
      expectFinding: "GHA-MULTIPLIER",
    },
    {
      kind: "form",
      label: "Ten short jobs, ten billed minutes",
      shows:
        "Rounding is per job, so twenty second jobs each bill a full minute. The same work in one job would bill a fraction of this.",
      fields: {
        plan: "team", "runs-per-month": "500", "jobs-per-run": "10",
        "minutes-per-job": "0.4", runner: "linux",
      },
      expectFinding: "GHA-ROUNDING",
    },
    {
      kind: "form",
      label: "Comfortably inside the allowance",
      shows:
        "A modest Linux workload on Team. Adding one Windows leg would double these minutes and one macOS leg would multiply them by ten.",
      fields: {
        plan: "team", "runs-per-month": "100", "jobs-per-run": "2",
        "minutes-per-job": "3", runner: "linux",
      },
      expectFinding: "GHA-WITHIN-ALLOWANCE",
    },
    {
      kind: "form",
      label: "A public repository",
      shows:
        "Standard runners cost nothing on a public repository, whatever the platform. Larger runners are billed even there and draw on no allowance.",
      fields: {
        plan: "public", "runs-per-month": "5000", "jobs-per-run": "4",
        "minutes-per-job": "8", runner: "macos",
      },
      expectFinding: "GHA-PUBLIC-FREE",
    },
  ],

  "postgres-connection-pool-calculator": [
    {
      kind: "form",
      label: "The sort multiplier that causes the OOM",
      shows:
        "400 connections at 8 MB looks like 3.2 GB. With four sort nodes in the heaviest query it is 12.8 GB, and that is the number the server actually has to survive.",
      fields: {
        "ram-mb": "12288", cores: "8", "max-connections": "400",
        "work-mem-mb": "8", "sort-nodes": "4", "app-instances": "4",
        "pool-per-instance": "20", pgbouncer: false,
      },
      expectFinding: "PG-POOL-OOM",
    },
    {
      kind: "form",
      label: "More clients than the server has slots",
      shows:
        "Pools open their maximum under load, so the newest instances get FATAL: sorry, too many clients already. It gets worse as you scale out, which is the opposite of what scaling out is for.",
      fields: {
        "ram-mb": "32768", cores: "16", "max-connections": "100",
        "work-mem-mb": "2", "sort-nodes": "1", "app-instances": "10",
        "pool-per-instance": "20", pgbouncer: false,
      },
      expectFinding: "PG-POOL-DEMAND-EXCEEDS",
    },
    {
      kind: "form",
      label: "Far more connections than cores",
      shows:
        "A connection is a process. Past a few per core the server is switching between backends that are all waiting, so throughput falls while latency rises.",
      fields: {
        "ram-mb": "32768", cores: "4", "max-connections": "200",
        "work-mem-mb": "2", "sort-nodes": "1", "app-instances": "2",
        "pool-per-instance": "20", pgbouncer: false,
      },
      expectFinding: "PG-POOL-TOO-MANY",
    },
    {
      kind: "form",
      label: "Behind PgBouncer",
      shows:
        "Transaction mode decouples client count from backend count. The price is that session state does not survive, which has to be decided before the switch rather than during the incident that forced it.",
      fields: {
        "ram-mb": "32768", cores: "16", "max-connections": "100",
        "work-mem-mb": "4", "sort-nodes": "2", "app-instances": "10",
        "pool-per-instance": "20", pgbouncer: true,
      },
      expectFinding: "PG-PGBOUNCER-MODE",
    },
  ],

  "cors-preflight-explainer": [
    {
      kind: "form",
      label: "The wildcard that blocks a credentialed request",
      shows:
        "The commonest CORS failure. The server allowed every origin, and because the request carries cookies the browser rejects the wildcard outright. The error message says nothing about credentials.",
      fields: {
        origin: "https://app.example.com", method: "GET", credentials: true,
        "allow-origin": "*", "allow-credentials": true,
      },
      expectFinding: "CORS-WILDCARD-CREDENTIALS",
    },
    {
      kind: "form",
      label: "A JSON POST with no OPTIONS answer",
      shows:
        "application/json triggers a preflight where the same body as a form post would not. Without Allow-Methods the preflight fails and the real request is never sent, so the server logs show nothing at all.",
      fields: {
        origin: "https://app.example.com", method: "POST", "content-type": "application/json",
        "allow-origin": "*",
      },
      expectFinding: "CORS-NO-ALLOW-METHODS",
    },
    {
      kind: "form",
      label: "Authorization not listed in Allow-Headers",
      shows:
        "It feels like part of the protocol rather than a header you added, which is why it is the one people forget. It both triggers the preflight and has to be named in the response.",
      fields: {
        origin: "https://app.example.com", method: "POST", "content-type": "application/json",
        "request-headers": "authorization", "allow-origin": "*", "allow-methods": "POST",
        "max-age": "600",
      },
      expectFinding: "CORS-HEADER-NOT-ALLOWED",
    },
    {
      kind: "form",
      label: "An echoed origin with no Vary",
      shows:
        "A shared cache stores the first origin's response and serves it to the next, which breaks that origin and can hand one tenant a response authorised for another.",
      fields: {
        origin: "https://app.example.com", method: "GET",
        "allow-origin": "https://app.example.com",
      },
      expectFinding: "CORS-NO-VARY-ORIGIN",
    },
    {
      kind: "form",
      label: "A header the browser will not let you read",
      shows:
        "Only seven response headers are readable cross-origin. The rest are visible in the network tab and return null from headers.get(), which reads as the server not sending them.",
      fields: {
        origin: "https://app.example.com", method: "GET", "allow-origin": "*",
        "read-headers": "x-request-id",
      },
      expectFinding: "CORS-HEADER-NOT-EXPOSED",
    },
  ],

  "rag-chunking-planner": [
    {
      kind: "form",
      label: "Half the tokens are overlap",
      shows:
        "A 256 token overlap on a 512 token chunk halves the stride, so you embed roughly twice the corpus. The cost is paid on every chunk and again in full on every re-index.",
      fields: {
        documents: "10000", "tokens-per-document": "2000", "chunk-size": "512",
        overlap: "256", "top-k": "3", "context-budget": "8000",
        model: "text-embedding-3-small",
      },
      expectFinding: "RAG-OVERLAP-COST",
    },
    {
      kind: "form",
      label: "Chunks that will not fit the prompt",
      shows:
        "The embedding model accepts 8,000 tokens happily. Five 2,000 token chunks then need 10,000 tokens of context, and the truncation happens at request time rather than at ingestion.",
      fields: {
        documents: "5000", "tokens-per-document": "20000", "chunk-size": "2000",
        overlap: "200", "top-k": "5", "context-budget": "8000",
        model: "text-embedding-3-small",
      },
      expectFinding: "RAG-RETRIEVAL-OVER-BUDGET",
    },
    {
      kind: "form",
      label: "A chunk over the embedding model's limit",
      shows:
        "Cohere's embed-english-v3.0 takes 512 tokens. A larger chunk is rejected by the API rather than truncated, so the ingestion run fails partway and leaves the index half built.",
      fields: {
        documents: "1000", "tokens-per-document": "4000", "chunk-size": "1024",
        overlap: "128", "top-k": "3", "context-budget": "8000",
        model: "cohere-embed-v3",
      },
      expectFinding: "RAG-CHUNK-OVER-MODEL-LIMIT",
    },
    {
      kind: "form",
      label: "No overlap at all",
      shows:
        "A passage spanning a boundary is split, and neither half holds the whole answer. This presents as the model being unable to answer a question whose answer is definitely in the corpus.",
      fields: {
        documents: "10000", "tokens-per-document": "2000", "chunk-size": "512",
        overlap: "0", "top-k": "5", "context-budget": "8000",
        model: "text-embedding-3-small",
      },
      expectFinding: "RAG-NO-OVERLAP",
    },
  ],

  // Three of these are the silent failures: a doubled BOS, a system message the
  // format has no room for, and a role name that does not match. None of them
  // errors, all of them change what the model receives.
  "chat-template-renderer": [
    {
      kind: "form",
      label: "The doubled BOS token",
      shows:
        "Llama 3's template emits <|begin_of_text|> itself, and add_special_tokens defaults to True, so the model gets two of a token it never saw twice in training. Nothing errors; the output is merely worse.",
      fields: {
        template: "llama3", "generation-prompt": true, "tokenizer-adds-bos": true,
        messages: "system: You are terse.\nuser: Why does this matter?",
      },
      expectFinding: "CHAT-DOUBLE-BOS",
    },
    {
      kind: "form",
      label: "A system prompt with nowhere to go",
      shows:
        "Mistral's v1 and v3 templates have no system role. The instruction is folded into the first user turn or dropped, and which one happens is a property of the library rather than the model.",
      fields: {
        template: "mistral", "generation-prompt": true, "tokenizer-adds-bos": false,
        messages: "system: Answer in one sentence.\nuser: What is a chat template?",
      },
      expectFinding: "CHAT-NO-SYSTEM-ROLE",
    },
    {
      kind: "form",
      label: "Gemma does not have an assistant",
      shows:
        "Gemma calls the model's turns model. A message with role assistant is either a template error or a silently skipped turn, and a skipped turn loses the model's own previous answer.",
      fields: {
        template: "gemma", "generation-prompt": true, "tokenizer-adds-bos": false,
        messages: "user: Hi\nassistant: Hello\nuser: Still there?",
      },
      expectFinding: "CHAT-ROLE-NAME",
    },
    {
      kind: "form",
      label: "No generation prompt",
      shows:
        "The trailing header is what tells the model it is its turn. Without it generation continues the last message, which reads as the model impersonating the user.",
      fields: {
        template: "chatml", "generation-prompt": false, "tokenizer-adds-bos": false,
        messages: "user: Summarise this in one line.",
      },
      expectFinding: "CHAT-NO-GENERATION-PROMPT",
    },
  ],

  // The scaffolding generator's scenarios assert on the OUTPUT rather than on a
  // finding for the two that are about generated code: the point of the tool is
  // that the skeleton already contains the stderr logging and the Origin check,
  // so what needs enforcing is that they are still in the text it produces.
  "mcp-server-scaffolding-generator": [
    {
      kind: "form",
      label: "A stdio server logs on stderr",
      shows:
        "stdout is the transport. The generated Node server uses console.error throughout, because one console.log corrupts the JSON-RPC stream and the client reports a parse error nowhere near the print.",
      fields: {
        name: "docs-search", language: "typescript", transport: "stdio",
        "tool-name": "search_docs",
        "tool-when": "Call when the user asks about API behaviour documented in the handbook. Do not call for questions about their own code.",
      },
      expectOutput: ["console.error"],
      expectAbsent: ["console.log("],
    },
    {
      kind: "form",
      label: "An HTTP server validates Origin",
      shows:
        "A local server with no Origin check is reachable from any web page the user visits, which is DNS rebinding. The specification requires the check, so the skeleton ships with it.",
      fields: {
        name: "metrics-bridge", language: "typescript", transport: "http", port: "3000",
        "tool-name": "query_metrics",
        "tool-when": "Call to read a recorded metric series by name. Do not call to write or delete anything.",
      },
      expectOutput: ["origin", "127.0.0.1"],
    },
    {
      kind: "form",
      label: "A description that says nothing",
      shows:
        "The description is the only thing the model reads when deciding whether to call, and it is read on every request. A summary of what the code does produces a tool that is either never used or used for the wrong questions.",
      fields: {
        name: "docs-search", language: "python", transport: "stdio",
        "tool-name": "search_docs", "tool-when": "Searches docs",
      },
      expectFinding: "MCP-SCAFFOLD-THIN-DESCRIPTION",
    },
    {
      kind: "form",
      label: "A tool name the model has to guess at",
      shows:
        "Tool names are part of the interface too. camelCase and spaces are inconsistent with the convention every published server uses, and the model matches on the name before it reads the description.",
      fields: {
        name: "docs-search", language: "typescript", transport: "stdio",
        "tool-name": "SearchDocs",
        "tool-when": "Call when the user asks about API behaviour documented in the handbook. Do not call for questions about their own code.",
      },
      expectFinding: "MCP-SCAFFOLD-TOOL-NAME",
    },
  ],

  // Each of these demonstrates one of the four errors the tool exists for, and
  // each one is a configuration somebody actually types. The 128k case is the
  // important one: it is the only scenario where the KV cache is larger than
  // the weights, which is the claim every rule of thumb in circulation misses.
  "gpu-vram-calculator": [
    {
      kind: "form",
      label: "70B at q4 on one 24 GB card",
      shows:
        "The most-asked configuration, and it does not fit. The weights alone are 39.8 GiB against 24 GiB of card, so the answer is not close and no amount of KV quantisation reaches it.",
      fields: {
        model: "llama-3.1-70b", quant: "q4_K_M", "kv-quant": "fp16",
        context: "8192", batch: "1", "gpu-vram": "24", "gpu-count": "1",
      },
      expectFinding: "VRAM-OVERFLOW",
    },
    {
      kind: "form",
      label: "8B at 128k context, where the cache wins",
      shows:
        "A small model that is nonetheless memory-bound. At 128k tokens the KV cache is several times the size of the quantised weights, so sizing from the model card is sizing for the wrong number.",
      fields: {
        model: "llama-3.1-8b", quant: "q4_K_M", "kv-quant": "fp16",
        context: "131072", batch: "1", "gpu-vram": "24", "gpu-count": "1",
      },
      expectFinding: "VRAM-KV-EXCEEDS-WEIGHTS",
    },
    {
      kind: "form",
      label: "Sixteen GPUs, eight KV heads",
      shows:
        "Splitting further to gain memory and losing it instead. A KV head cannot be split across two devices, so past eight GPUs the heads are replicated and the cache grows with the GPU count.",
      fields: {
        model: "llama-3.1-70b", quant: "q4_K_M", "kv-quant": "fp16",
        context: "8192", batch: "1", "gpu-vram": "80", "gpu-count": "16",
      },
      expectFinding: "VRAM-TP-REPLICATES-KV",
    },
    {
      kind: "form",
      label: "Six GPUs, which vLLM will refuse",
      shows:
        "64 attention heads do not divide by 6. Tensor parallelism splits heads across devices, so this fails at startup with an arithmetic error rather than running slowly.",
      fields: {
        model: "llama-3.1-70b", quant: "q4_K_M", "kv-quant": "fp16",
        context: "8192", batch: "1", "gpu-vram": "48", "gpu-count": "6",
      },
      expectFinding: "VRAM-TP-INDIVISIBLE",
    },
  ],

  "redis-conf-generator": [
    {
      kind: "form",
      label: "Bound to every interface",
      shows:
        "The one that turns a data leak into remote code execution. CONFIG SET dir plus SAVE writes a file anywhere Redis can write, so an exposed port with no password is enough.",
      fields: { role: "cache", bind: "0.0.0.0", maxmemory: "4gb" },
      expectFinding: "REDIS-GEN-BIND",
    },
    {
      kind: "form",
      label: "A cache that refuses writes",
      shows:
        "noeviction on a cache, which is the Redis default and so arrives by omission rather than by choice. Reads keep working while every write fails with OOM.",
      fields: { role: "cache", "maxmemory-policy": "noeviction", maxmemory: "2gb" },
      expectFinding: "REDIS-GEN-NOEVICT",
    },
    {
      kind: "form",
      label: "A datastore with no AOF",
      shows:
        "Snapshots alone lose every write since the last one. That is correct for a cache and is data loss for anything else.",
      fields: { role: "datastore", appendonly: false, maxmemory: "8gb" },
      expectFinding: "REDIS-GEN-NOAOF",
    },
  ],
  "redis-acl-generator": [
    {
      kind: "form",
      label: "A read-only reporting user",
      shows:
        "Grants come before revocations, which is what makes it restrictive",
      fields: { username: "reporting", "key-pattern": "metrics:*", access: "read" },
      expectFinding: "REDIS-GEN-ACL-ORDER",
    },
    {
      kind: "form",
      label: "An admin that is not a superuser",
      shows:
        "+@all then -@dangerous, in that order and not the other",
      fields: { username: "ops", "key-pattern": "*", access: "admin" },
      expectFinding: "REDIS-GEN-ACL-HASH",
    },
  ],
  "redis-maxmemory-config-generator": [
    {
      kind: "form",
      label: "A policy that may evict nothing",
      shows:
        "volatile-lru with no TTLs behaves exactly like noeviction",
      fields: { "machine-memory": "16gb", "maxmemory-policy": "volatile-lru" },
      expectFinding: "REDIS-GEN-VOLATILE",
    },
    {
      kind: "form",
      label: "A small machine",
      shows:
        "The headroom matters more, not less, as the machine gets smaller",
      fields: { "machine-memory": "2gb", role: "cache" },
      expectFinding: "REDIS-GEN-HEADROOM",
    },
  ],
  "redis-persistence-config-generator": [
    {
      kind: "form",
      label: "Nothing written to disk",
      shows:
        "The right answer for a pure cache, and data loss for anything else",
      fields: { durability: "none" },
      expectFinding: "REDIS-GEN-NONE",
    },
    {
      kind: "form",
      label: "Every write waits for an fsync",
      shows:
        "The strongest durability, and roughly an order of magnitude slower",
      fields: { durability: "strict" },
      expectFinding: "REDIS-GEN-FSYNC-ALWAYS",
    },
  ],
  "redis-lua-script-generator": [
    {
      kind: "form",
      label: "A counter with a ceiling",
      shows:
        "The TTL is set on the first write only, so the window does not slide",
      fields: { operation: "atomic-counter" },
      expectFinding: "REDIS-GEN-LUA-TTL",
    },
    {
      kind: "form",
      label: "Delete only if unchanged",
      shows:
        "The comparison and the delete happen with nothing in between",
      fields: { operation: "compare-and-delete" },
      expectFinding: "REDIS-GEN-LUA-KEYS",
    },
  ],
  "redis-tls-config-generator": [
    {
      kind: "form",
      label: "Both ports open during a migration",
      shows:
        "Unmigrated clients keep using plaintext, silently",
      fields: { "tls-port": "6379", "allow-plaintext": true },
      expectFinding: "REDIS-GEN-TLS-BOTH",
    },
    {
      kind: "form",
      label: "TLS without client certificates",
      shows:
        "Encrypted, but the client is still not identified",
      fields: { "tls-port": "6379", "client-certificates": false },
      expectFinding: "REDIS-GEN-TLS-NOAUTH",
    },
  ],
  "redis-sentinel-config-generator": [
    {
      kind: "form",
      label: "Two sentinels",
      shows:
        "Losing one leaves no majority, so failover can never be authorised",
      fields: { "master-name": "mymaster", sentinels: "2" },
      expectFinding: "REDIS-GEN-SENTINEL-TOOFEW",
    },
    {
      kind: "form",
      label: "An even number",
      shows:
        "Four buys nothing over three and makes a split vote possible",
      fields: { "master-name": "mymaster", sentinels: "4" },
      expectFinding: "REDIS-GEN-SENTINEL-EVEN",
    },
  ],
  "redis-cluster-config-generator": [
    {
      kind: "form",
      label: "Two primaries",
      shows:
        "Below three, no majority exists, so failover cannot happen",
      fields: { primaries: "2", "replicas-per-primary": "1" },
      expectFinding: "REDIS-GEN-CLUSTER-MIN",
    },
    {
      kind: "form",
      label: "No replicas",
      shows:
        "Losing one primary stops the whole cluster under the default setting",
      fields: { primaries: "3", "replicas-per-primary": "0" },
      expectFinding: "REDIS-GEN-CLUSTER-NOREPLICA",
    },
  ],
  "redis-docker-compose-generator": [
    {
      kind: "form",
      label: "Cluster mode locally",
      shows:
        "Nodes advertise an address a client outside Compose cannot reach",
      fields: { topology: "cluster", version: "7.4" },
      expectFinding: "REDIS-GEN-COMPOSE-CLUSTER",
    },
    {
      kind: "form",
      label: "A standalone instance",
      shows:
        "Bound to localhost, with a named volume so down is not destructive",
      fields: { topology: "standalone", persistence: true },
      expectFinding: "REDIS-GEN-COMPOSE-EXPOSED",
    },
  ],
  "redis-client-config-generator": [
    {
      kind: "form",
      label: "Without TLS",
      shows:
        "The password crosses the network in the clear, because AUTH is an ordinary command",
      fields: { library: "redis-py", tls: false },
      expectFinding: "REDIS-GEN-CLIENT-PLAINTEXT",
    },
    {
      kind: "form",
      label: "A large pool",
      shows:
        "More connections share the same single-threaded executor",
      fields: { library: "go-redis", "pool-size": "200" },
      expectFinding: "REDIS-GEN-CLIENT-POOL",
    },
  ],
  "redis-set-command-builder": [
    {
      kind: "form",
      label: "The default that clears a TTL",
      shows:
        "No expiry and no KEEPTTL, so an existing expiry is discarded",
      fields: { key: "session:abc", value: "hello", expiry: "", "ttl-seconds": "" },
      expectFinding: "REDIS-SET-TTL-LOST",
    },
    {
      kind: "form",
      label: "A lock",
      shows:
        "SET NX with an expiry, and why releasing it needs more than DEL",
      fields: { key: "lock:orders", value: "token-123", mode: "only-if-new", expiry: "seconds", "ttl-seconds": "30" },
      expectFinding: "REDIS-SET-NX-LOCK",
    },
  ],
  "redis-zrange-builder": [
    {
      kind: "form",
      label: "A reversed range",
      shows:
        "The higher bound comes first, which is what REV requires",
      fields: { key: "leaderboard", by: "score", min: "100", max: "500", reverse: true },
      expectFinding: "REDIS-ZRANGE-REV",
    },
    {
      kind: "form",
      label: "LIMIT on an index range",
      shows:
        "A combination Redis rejects, because index ranges already take start and stop",
      fields: { key: "leaderboard", by: "index", min: "0", max: "-1", limit: "0 10" },
      expectFinding: "REDIS-ZRANGE-LIMIT",
    },
  ],
  "sts-assume-role-builder": [
    {
      kind: "form",
      label: "A twelve hour session",
      shows:
        "Needs the role's MaxSessionDuration raised, and is capped at an hour if chained",
      fields: { session: "alice@example.com", duration: "43200", role: "arn:aws:iam::111122223333:role/Deployer" },
      expectFinding: "AWS_STS_CHAINING_CAPS_AT_ONE_HOUR",
    },
    {
      kind: "form",
      label: "A third-party role",
      shows:
        "Almost always needs an external id, which their trust policy will require",
      fields: { role: "arn:aws:iam::999988887777:role/Vendor", "external-id": "" },
      expectFinding: "AWS_STS_EXTERNAL_ID_MISSING",
    },
  ],
  "oci-image-labels-generator": [
    {
      kind: "form",
      label: "No source given",
      shows:
        "The one label that changes behaviour, and it is missing",
      fields: { title: "myapp", description: "An app", source: "" },
      expectFinding: "DOCKER_OCI_NO_SOURCE",
    },
    {
      kind: "form",
      label: "A free-text licence",
      shows:
        "Silently ignored by every tool that reads the label",
      fields: { licenses: "Apache 2.0 with exceptions", source: "https://github.com/acme/widget" },
      expectFinding: "DOCKER_OCI_LICENSE_NOT_SPDX",
    },
  ],
  "iam-policy-evaluator": [
    {
      kind: "policy",
      label: "An explicit Deny wins",
      shows:
        "No Allow anywhere overrides it, however specific. This is the first rule of IAM evaluation and the answer to most access questions.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        resource: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideVpc",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": "arn:aws:s3:::my-bucket/*"
    }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      kind: "policy",
      label: "Cross-account needs both sides",
      shows:
        "The identity policy allows it and nothing on the resource does. Within one account either is enough; across accounts both are required.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::partner-bucket/feed.json",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: false,
      },
      policies: { identity: ALLOW_S3 },
      expectOutcome: "denied",
    },
    {
      kind: "policy",
      label: "A service control policy is a ceiling",
      shows:
        "The identity policy allows s3:*, and the SCP only allows ec2. An SCP grants nothing, so anything outside it is denied however permissive the identity policy is.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        scp: `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ComputeOnly", "Effect": "Allow", "Action": "ec2:*", "Resource": "*" }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      kind: "policy",
      label: "A permissions boundary is a ceiling too",
      shows:
        "Effective permissions are the intersection of the boundary and the identity policy. The identity policy allows the write and the boundary only allows reads.",
      request: {
        action: "s3:PutObject",
        resource: "arn:aws:s3:::my-bucket/uploads/new.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: ALLOW_S3,
        boundary: `{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ReadOnly", "Effect": "Allow", "Action": "s3:Get*", "Resource": "*" }
  ]
}`,
      },
      expectOutcome: "denied",
    },
    {
      kind: "policy",
      label: "A condition nobody supplied",
      shows:
        "The statement matches and its condition cannot be evaluated, so the answer is neither allowed nor denied. Treating an unknown condition as satisfied is how a tool tells you that you are safe when you are not.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::my-bucket/reports/q1.pdf",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: true,
      },
      policies: {
        identity: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "MfaOnly",
      "Effect": "Allow",
      "Action": "s3:*",
      "Resource": "*",
      "Condition": { "Bool": { "aws:MultiFactorAuthPresent": "true" } }
    }
  ]
}`,
      },
      expectOutcome: "conditional",
    },
    {
      kind: "policy",
      label: "The shape that works across accounts",
      shows:
        "The same cross-account call as above, with the bucket policy naming the calling role. Both sides allow it, so it is allowed.",
      request: {
        action: "s3:GetObject",
        resource: "arn:aws:s3:::partner-bucket/feed.json",
        principal: "arn:aws:iam::111122223333:role/App",
        sameAccount: false,
      },
      policies: {
        identity: ALLOW_S3,
        resource: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowPartner",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:role/App" },
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::partner-bucket/*"
    }
  ]
}`,
      },
      expectOutcome: "allowed",
    },
  ],
};
