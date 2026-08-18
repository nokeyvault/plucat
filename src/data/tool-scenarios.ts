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

  // The first two are the same collection at two precisions, deliberately, so
  // the point the tool exists for is visible by comparing two cards: the graph
  // is identical in both and goes from 2% of the index to over 40%.
  "vector-database-sizing-calculator": [
    {
      kind: "form",
      label: "A million vectors at float32",
      shows:
        "The baseline. 1,536 dimensions at four bytes is 5.72 GiB of vectors against 138 MiB of HNSW links, so the graph is 2% and beneath notice.",
      fields: {
        vectors: "1000000", model: "text-embedding-3-small", "payload-bytes": "0",
        index: "hnsw", m: "16", precision: "float32", replicas: "2", "deleted-percent": "0",
      },
      expectOutput: ["Vectors (float32)", "HNSW graph (M=16)"],
    },
    {
      kind: "form",
      label: "The same collection at binary",
      shows:
        "The vectors drop 32x to 183 MiB and the graph does not move, so it is now the larger share of the two. The full-precision copies are still there for rescoring, which is why the total barely falls.",
      fields: {
        vectors: "1000000", model: "text-embedding-3-small", "payload-bytes": "0",
        index: "hnsw", m: "16", precision: "binary", replicas: "2", "deleted-percent": "0",
      },
      expectFinding: "VDB-GRAPH-DOMINATES",
    },
    {
      kind: "form",
      label: "Chunk text stored beside the vectors",
      shows:
        "Two kilobytes of payload per point against a 384 dimension vector, which is the ordinary shape of a RAG collection and the line every sizing guide leaves out.",
      fields: {
        vectors: "2000000", model: "all-minilm-l6", "payload-bytes": "2048",
        index: "hnsw", m: "16", precision: "float32", replicas: "2",
      },
      expectFinding: "VDB-PAYLOAD-DOMINATES",
    },
    {
      kind: "form",
      label: "A node sized to the steady state",
      shows:
        "It fits at rest and the index build needs half as much again, so the first full rebuild is killed partway through. That rebuild is what you do after losing a replica.",
      fields: {
        vectors: "1000000", model: "custom", dimensions: "768", "payload-bytes": "0",
        index: "hnsw", m: "16", precision: "float32", replicas: "1", "ram-gib": "4",
      },
      expectFinding: "VDB-BUILD-PEAK",
    },
  ],

  // The first two cards are the same run with caching off and on, because the
  // saving is the point and a single card cannot show a comparison.
  "llm-agent-cost-calculator": [
    {
      kind: "form",
      label: "Twenty turns, no caching",
      shows:
        "566,000 input tokens to produce 8,000 of output, because turn 20 carries turns 1 to 19 with it. A cost-per-turn estimate says 110,000.",
      fields: {
        model: "claude-sonnet-5", turns: "20", "runs-per-day": "100",
        "system-tokens": "2000", "tool-definition-tokens": "3000", "user-tokens": "500",
        "output-tokens": "400", "tool-result-tokens": "2000",
        cache: "none", "seconds-between-turns": "5",
      },
      expectFinding: "AGENT-NO-CACHE",
    },
    {
      kind: "form",
      label: "The same run with caching on",
      shows:
        "The resent prefix is charged at a tenth and only the increment is written, which takes the same run to under a quarter of the price. The token counts do not change at all.",
      fields: {
        model: "claude-sonnet-5", turns: "20", "runs-per-day": "100",
        "system-tokens": "2000", "tool-definition-tokens": "3000", "user-tokens": "500",
        "output-tokens": "400", "tool-result-tokens": "2000",
        cache: "5m", "seconds-between-turns": "5",
      },
      expectOutput: ["Cache reads", "Cache writes"],
    },
    {
      kind: "form",
      label: "An agent with a person in the loop",
      shows:
        "Ten minutes between turns is longer than the five minute cache lives, so every request writes its whole prefix at the premium and reads none of it back. Caching here costs more than not caching.",
      fields: {
        model: "claude-sonnet-5", turns: "20", "runs-per-day": "100",
        "system-tokens": "2000", "tool-definition-tokens": "3000", "user-tokens": "500",
        "output-tokens": "400", "tool-result-tokens": "2000",
        cache: "5m", "seconds-between-turns": "600",
      },
      expectFinding: "AGENT-CACHE-EXPIRED",
    },
    {
      kind: "form",
      label: "A run that outgrows the window",
      shows:
        "Two hundred turns against a 200,000 token window. The loop does not slow down as it approaches the limit, it is rejected at about turn 82 with every turn before it already paid for.",
      fields: {
        model: "claude-haiku-4-5", turns: "200", "runs-per-day": "10",
        "system-tokens": "2000", "tool-definition-tokens": "3000", "user-tokens": "500",
        "output-tokens": "400", "tool-result-tokens": "2000",
        cache: "5m", "seconds-between-turns": "5",
      },
      expectFinding: "AGENT-CONTEXT-OVERFLOW",
    },
  ],

  // Two cards, one input difference. Whether the few-shot block is cached is the
  // whole decision on these numbers, and showing it as a pair is the only way to
  // make that visible without asking the reader to run it twice.
  "llm-fine-tuning-cost-calculator": [
    {
      kind: "form",
      label: "Against a cached prompt",
      shows:
        "The honest comparison. Few-shot examples are a fixed prefix, so they cost a tenth, and the fine-tune's inference premium never earns the training run back.",
      fields: {
        model: "gpt-4o-mini", examples: "500", "tokens-per-example": "800", epochs: "3",
        "prompt-tokens": "400", "few-shot-tokens": "3000", "output-tokens": "200",
        "cache-few-shot": true, "requests-per-month": "100000", "hosting-per-hour": "0",
      },
      expectFinding: "FT-NEVER-PAYS-BACK",
    },
    {
      kind: "form",
      label: "Against an uncached prompt",
      shows:
        "The same numbers with caching off. The prompting option nearly triples, the fine-tune now saves money, and nothing about the fine-tune changed.",
      fields: {
        model: "gpt-4o-mini", examples: "500", "tokens-per-example": "800", epochs: "3",
        "prompt-tokens": "400", "few-shot-tokens": "3000", "output-tokens": "200",
        "cache-few-shot": false, "requests-per-month": "100000", "hosting-per-hour": "0",
      },
      expectFinding: "FT-COMPARE-AGAINST-CACHING",
    },
    {
      kind: "form",
      label: "A deployment billed by the hour",
      shows:
        "At $1.70 an hour the hosting is over $1,200 a month whether or not anything calls it, which is more than the token cost by a wide margin and appears in no per-token estimate.",
      fields: {
        model: "gpt-4o-mini", examples: "500", "tokens-per-example": "800", epochs: "3",
        "prompt-tokens": "400", "few-shot-tokens": "3000", "output-tokens": "200",
        "cache-few-shot": true, "requests-per-month": "100000", "hosting-per-hour": "1.70",
      },
      expectFinding: "FT-HOSTING-DOMINATES",
    },
    {
      kind: "form",
      label: "Twenty examples, eight epochs",
      shows:
        "A job will run on this. The difference from the base model is inside the variance, and eight passes over twenty examples memorises them rather than generalising.",
      fields: {
        model: "gpt-4o-mini", examples: "20", "tokens-per-example": "800", epochs: "8",
        "prompt-tokens": "400", "few-shot-tokens": "3000", "output-tokens": "200",
        "cache-few-shot": true, "requests-per-month": "100000", "hosting-per-hour": "0",
      },
      expectFinding: "FT-TOO-FEW-EXAMPLES",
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

  // The first two are the same container at two sizes, because the point is
  // that storage forces a split independently of throughput and the larger of
  // the two decides.
  "azure-cosmos-throughput-calculator": [
    {
      kind: "form",
      label: "Throughput decides the split",
      shows:
        "20,000 RU/s is two partitions at 10,000 each. A partition key carrying more than half the traffic gets 429s at 10,000 while the account shows 20,000 provisioned.",
      fields: {
        mode: "manual", ru: "20000", "average-utilisation": "70",
        "storage-gb": "100", "largest-logical-partition-gb": "1",
        regions: "1", "multi-region-writes": false,
      },
      expectFinding: "COSMOS-PARTITION-SPLIT",
    },
    {
      kind: "form",
      label: "Storage decides the split",
      shows:
        "5,000 RU/s is one partition and 500 GB is ten, so the container has ten and each gets 500 RU/s. A throughput-only estimate misses this entirely.",
      fields: {
        mode: "manual", ru: "5000", "average-utilisation": "70",
        "storage-gb": "500", "largest-logical-partition-gb": "1",
        regions: "1", "multi-region-writes": false,
      },
      expectOutput: ["10  (1 for RU/s, 10 for storage)", "500"],
    },
    {
      kind: "form",
      label: "A partition key on a schedule",
      shows:
        "12 GB against a hard 20 GB ceiling. Writes to that key fail permanently when it arrives, and the fix is a new container with a different key.",
      fields: {
        mode: "manual", ru: "10000", "average-utilisation": "60",
        "storage-gb": "40", "largest-logical-partition-gb": "12",
        regions: "1", "multi-region-writes": false,
      },
      expectFinding: "COSMOS-LOGICAL-PARTITION-GROWING",
    },
    {
      kind: "form",
      label: "Autoscale on a steady workload",
      shows:
        "At 80% average utilisation autoscale bills 1.5x for headroom already in use. The break-even is around 67%, and below it autoscale wins.",
      fields: {
        mode: "autoscale", ru: "20000", "average-utilisation": "80",
        "storage-gb": "40", "largest-logical-partition-gb": "1",
        regions: "1", "multi-region-writes": false,
      },
      expectFinding: "COSMOS-AUTOSCALE-NOT-WORTH-IT",
    },
  ],

  // Four routing shapes, and the first two are the same entry with and without
  // the prefix, because nine characters is the whole difference between calling
  // Anthropic and getting a 404 from OpenAI.
  "litellm-config-generator": [
    {
      kind: "form",
      label: "Anthropic behind an alias",
      shows:
        "The alias is named after the role, so swapping the model behind it is a config edit rather than a deploy. The prefix is what routes the request.",
      fields: {
        alias: "smart", provider: "anthropic", model: "claude-sonnet-5",
        "key-var": "ANTHROPIC_API_KEY", deployments: "1",
        "routing-strategy": "simple-shuffle", "num-retries": "2",
        "fallback-alias": "fast", "drop-params": false,
      },
      expectOutput: ["model_name: smart", "model: anthropic/claude-sonnet-5", "os.environ/ANTHROPIC_API_KEY"],
      expectAbsent: ["api_version"],
    },
    {
      kind: "form",
      label: "Azure, which is awkward twice",
      shows:
        "The model field is a deployment name you chose rather than the model, and api_base and api_version are both mandatory with no defaults.",
      fields: {
        alias: "smart", provider: "azure", model: "prod-gpt4o",
        "api-base": "https://my-resource.openai.azure.com", "api-version": "2024-10-21",
        "key-var": "AZURE_API_KEY", deployments: "1",
        "routing-strategy": "simple-shuffle", "num-retries": "2", "fallback-alias": "fast",
      },
      expectFinding: "LITELLM-AZURE-DEPLOYMENT",
    },
    {
      kind: "form",
      label: "A local server, and the way to send it to OpenAI by mistake",
      shows:
        "The openai/ prefix is the wire format, not the company. With no api_base every request leaves your network and is billed by somebody else.",
      fields: {
        alias: "local", provider: "openai_compatible", model: "Llama-3.1-8B-Instruct",
        "key-var": "LOCAL_API_KEY", deployments: "1",
        "routing-strategy": "simple-shuffle", "num-retries": "2", "fallback-alias": "smart",
      },
      expectFinding: "LITELLM-NO-API-BASE",
    },
    {
      kind: "form",
      label: "Three deployments under one alias",
      shows:
        "A repeated model_name is a load-balanced group rather than a duplicate key. Each entry gets its own numbered credential, because they are different endpoints.",
      fields: {
        alias: "smart", provider: "anthropic", model: "claude-sonnet-5",
        "key-var": "ANTHROPIC_API_KEY", deployments: "3",
        "routing-strategy": "usage-based-routing-v2", rpm: "1000", tpm: "200000",
        "num-retries": "2", "fallback-alias": "fast",
      },
      expectOutput: ["ANTHROPIC_API_KEY_1", "ANTHROPIC_API_KEY_3", "rpm: 1000"],
    },
  ],

  // The vLLM cards are three points on one curve, so reading them in order shows
  // the same model going from comfortable to impossible as one setting moves.
  "vllm-server-config-generator": [
    {
      kind: "form",
      label: "8B on one H100",
      shows:
        "The comfortable case. 15 GiB of weights against a 72 GiB budget leaves 57 GiB of KV cache, which is 57 sequences at 8k or one at 467k.",
      fields: {
        model: "llama-3.1-8b-instruct", "gpu-count": "1", "gpu-vram": "80",
        "max-model-len": "8192", "max-num-seqs": "256",
        "gpu-memory-utilization": "0.9", quant: "fp16", "kv-dtype": "auto",
        "prefix-caching": true, host: "127.0.0.1", port: "8000",
      },
      expectFinding: "VLLM-CONCURRENCY-CAPPED",
    },
    {
      kind: "form",
      label: "70B on one card, which cannot work",
      shows:
        "131 GiB of weights against a 72 GiB budget. There is no KV cache to allocate because the model does not fit, and lowering max-model-len cannot help.",
      fields: {
        model: "llama-3.1-70b-instruct", "gpu-count": "1", "gpu-vram": "80",
        "max-model-len": "8192", "max-num-seqs": "256",
        "gpu-memory-utilization": "0.9", quant: "fp16", "kv-dtype": "auto",
        "prefix-caching": true, host: "127.0.0.1", port: "8000",
      },
      expectFinding: "VLLM-WEIGHTS-DO-NOT-FIT",
    },
    {
      kind: "form",
      label: "A tensor-parallel size that will not start",
      shows:
        "Three GPUs does not divide Llama 3.1's 32 attention heads. vLLM refuses, and the constraint is a property of the model rather than of the hardware.",
      fields: {
        model: "llama-3.1-8b-instruct", "gpu-count": "3", "gpu-vram": "24",
        "max-model-len": "8192", "max-num-seqs": "64",
        "gpu-memory-utilization": "0.9", quant: "fp16", "kv-dtype": "auto",
        "prefix-caching": true, host: "127.0.0.1", port: "8000",
      },
      expectFinding: "VLLM-TP-NOT-DIVISOR",
    },
    {
      kind: "form",
      label: "More GPUs, less usable cache",
      shows:
        "Sixteen GPUs against eight KV heads means the heads are replicated, so the total KV cache doubles. Adding a card can leave less context per card than before.",
      fields: {
        model: "llama-3.1-8b-instruct", "gpu-count": "16", "gpu-vram": "24",
        "max-model-len": "8192", "max-num-seqs": "64",
        "gpu-memory-utilization": "0.9", quant: "fp16", "kv-dtype": "auto",
        "prefix-caching": true, host: "127.0.0.1", port: "8000",
      },
      expectFinding: "VLLM-KV-HEAD-REPLICATION",
    },
  ],

  "ollama-modelfile-generator": [
    {
      kind: "form",
      label: "The default, on a 128k model",
      shows:
        "The model card says 131,072 and Ollama gives you 4,096. Everything past it is dropped from the front of the prompt, which is where the system prompt lives.",
      fields: {
        base: "llama3.1:8b", "model-context-limit": "131072", "num-ctx": "4096",
        "num-predict": "-1", temperature: "0.7", "top-p": "0.9", "repeat-penalty": "1.1",
        "num-parallel": "1", "keep-alive": "5m", host: "127.0.0.1",
      },
      expectFinding: "OLLAMA-DEFAULT-CTX",
    },
    {
      kind: "form",
      label: "Fixed the context, then broke it again",
      shows:
        "16k of context and four parallel requests is 4k each. The context is allocated once and divided between the slots, and both settings look correct on their own.",
      fields: {
        base: "llama3.1:8b", "model-context-limit": "131072", "num-ctx": "16384",
        "num-predict": "-1", temperature: "0.7", "top-p": "0.9", "repeat-penalty": "1.1",
        "num-parallel": "4", "keep-alive": "5m", host: "127.0.0.1",
      },
      expectFinding: "OLLAMA-PARALLEL-DIVIDES-CTX",
    },
    {
      kind: "form",
      label: "An unauthenticated API on every interface",
      shows:
        "Ollama has no authentication and no key to set. Bound to 0.0.0.0 anyone on the network can run inference, pull models onto your disk, and delete the ones you have.",
      fields: {
        base: "llama3.1:8b", "model-context-limit": "131072", "num-ctx": "8192",
        "num-predict": "-1", temperature: "0.7", "top-p": "0.9", "repeat-penalty": "1.1",
        "num-parallel": "1", "keep-alive": "5m", host: "0.0.0.0",
      },
      expectFinding: "OLLAMA-EXPOSED",
    },
    {
      kind: "form",
      label: "A context large enough to fall off the GPU",
      shows:
        "The KV cache is allocated up front. When the model plus the cache stop fitting, Ollama moves layers to the CPU and keeps serving an order of magnitude slower with nothing in the output to say so.",
      fields: {
        base: "llama3.1:70b", "model-context-limit": "131072", "num-ctx": "65536",
        "num-predict": "-1", temperature: "0.7", "top-p": "0.9", "repeat-penalty": "1.1",
        "num-parallel": "1", "keep-alive": "5m", host: "127.0.0.1",
      },
      expectFinding: "OLLAMA-CTX-MEMORY",
    },
  ],

  // Three hardware profiles that give three different shapes of answer. The
  // Apple one is the important one: it is the only scenario where the memory
  // the machine was sold with is not the memory a model may use.
  // Three shapes of answer: it fits and is fast, it fits and is not, and it does
  // not fit so the layer split decides everything.
  "llm-inference-speed-calculator": [
    {
      kind: "form",
      label: "An 8B on a 4090, which is the comfortable case",
      shows:
        "Decode is bandwidth divided by bytes read per token. The model fits, and the number that decides the speed is the memory bus rather than the shader count.",
      fields: {
        model: "llama-3.1-8b-instruct", quant: "Q4_K_M", context: "8192", prompt: "2000",
        device: "rtx-4090", memory: "24", bandwidth: "1008", tflops: "0",
        "cpu-bandwidth": "89", efficiency: "0.8", mfu: "0.3", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-SPEED-DECODE",
    },
    {
      kind: "form",
      label: "A 70B on one 24 GB card, where the layer split decides",
      shows:
        "It does not fit, so llama.cpp keeps some layers on the GPU. Every token passes through every layer, so the rates combine harmonically and the curve is steep near the top.",
      fields: {
        model: "llama-3.3-70b-instruct", quant: "Q4_K_M", context: "4096", prompt: "2000",
        device: "rtx-4090", memory: "24", bandwidth: "1008", tflops: "0",
        "cpu-bandwidth": "89", efficiency: "0.8", mfu: "0.3", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-SPEED-OFFLOAD",
    },
    {
      kind: "form",
      label: "An AMD card, where prefill is not estimated",
      shows:
        "The shader formula reproduces every NVIDIA figure and is wrong by exactly two on RDNA 3, so those devices carry no compute number and the page says so rather than printing half the truth.",
      fields: {
        model: "qwen3-14b", quant: "Q4_K_M", context: "8192", prompt: "2000",
        device: "rx-7900-xtx", memory: "24", bandwidth: "960", tflops: "0",
        "cpu-bandwidth": "89", efficiency: "0.8", mfu: "0.3", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-SPEED-NO-COMPUTE",
    },
  ],

  "llm-quantization-comparison": [
    {
      kind: "form",
      label: "A 32B on a 24 GB card",
      shows:
        "Several quantisations fit and the widest of them is the one to take. Memory left unused buys nothing, and accuracy given away does not come back.",
      fields: {
        model: "qwen3-32b", device: "rtx-4090", memory: "24", bandwidth: "1008",
        context: "8192", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-QUANT-WIDEST",
    },
    {
      kind: "form",
      label: "A 70B at 32k on the same card, where none of them fit",
      shows:
        "The cache is what runs it out. At 32k tokens no quantisation of a 70B fits in 24 GiB, and squeezing below three bits is worse than choosing a smaller model.",
      fields: {
        model: "llama-3.3-70b-instruct", device: "rtx-4090", memory: "24", bandwidth: "1008",
        context: "32768", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-QUANT-NONE",
    },
    {
      kind: "form",
      label: "A small model, where only the narrow rows are left",
      shows:
        "Below about four bits per weight the trade stops being smooth, and it degrades faster on a small model than on a large one.",
      fields: {
        model: "qwen3-8b", device: "custom", memory: "6", bandwidth: "360",
        context: "8192", "kv-quant": "fp16", overhead: "1",
      },
      expectFinding: "LLM-QUANT-LOW-BITS",
    },
  ],

  "what-llm-can-i-run": [
    {
      kind: "form",
      label: "A 24 GB card at a normal context",
      shows:
        "The most common starting point. Plenty runs, and the ranking puts a mixture of experts near the top because it is resident in full and read in part, which is the answer people miss.",
      fields: {
        device: "rtx-4090", memory: "24", bandwidth: "1008", count: "1",
        context: "8192", "kv-quant": "fp16", "min-tps": "10", overhead: "1",
      },
      expectFinding: "LLM-RUN-BEST",
    },
    {
      kind: "form",
      label: "A 192 GB Mac, where a quarter is not yours",
      shows:
        "macOS caps what the GPU may wire down, so a machine sold with 192 GiB offers about 144 GiB to a model. Reading the sticker figure as usable memory is the usual way a Mac plan fails.",
      fields: {
        device: "m2-ultra", memory: "192", bandwidth: "800", count: "1",
        context: "32768", "kv-quant": "q8_0", "min-tps": "10", overhead: "1",
      },
      expectFinding: "LLM-APPLE-WIRED",
    },
    {
      kind: "form",
      label: "4 GB asked for a 128k context, where nothing is left",
      shows:
        "The cache is what runs this out, not the weights. Even a 1B model caches several gigabytes at 128k tokens, so the answer names the cheapest lever rather than just reporting failure. At 8 GiB the same request succeeds, which is the shape of the problem.",
      fields: {
        device: "custom", memory: "4", bandwidth: "360", count: "1",
        context: "131072", "kv-quant": "fp16", "min-tps": "10", overhead: "1",
      },
      expectFinding: "LLM-RUN-NONE",
    },
  ],

  // Each of these demonstrates one of the four errors the tool exists for, and
  // each one is a configuration somebody actually types. The 128k case is the
  // important one: it is the only scenario where the KV cache is larger than
  // the weights, which is the claim every rule of thumb in circulation misses.
  "llm-vram-calculator": [
    {
      kind: "form",
      label: "70B at q4 on one 24 GB card",
      shows:
        "The most-asked configuration, and it does not fit. The weights alone are 39.8 GiB against 24 GiB of card, so the answer is not close and no amount of KV quantisation reaches it.",
      fields: {
        model: "llama-3.1-70b-instruct", quant: "q4_K_M", "kv-quant": "fp16",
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
        model: "llama-3.1-8b-instruct", quant: "q4_K_M", "kv-quant": "fp16",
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
        model: "llama-3.1-70b-instruct", quant: "q4_K_M", "kv-quant": "fp16",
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
        model: "llama-3.1-70b-instruct", quant: "q4_K_M", "kv-quant": "fp16",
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
