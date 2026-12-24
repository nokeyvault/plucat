# The scale plan: how this becomes the largest cloud, DevOps and AI tools site

> **Superseded for sequencing by [`THE-214.md`](THE-214.md).** The owner cut the
> 633 proposed here down to 214 on 2026-08-20 and sequenced them into 16 batches.
> That file is the plan of record for what gets built next, and it carries the
> collision audit against the live registry. This file keeps its value as the
> analysis: the measured whitespace, the throughput reasoning and the content
> plan, none of which THE-214 repeats.

Written 2026-08-20, against a tree measured the same day. This is the *growth*
document. `WHY.md` settles what the site is for, `EXPANSION-PLAN.md` sequences
the categories that already have roadmaps, and this file answers the question
those two do not: what "largest" means here, why the whitespace is real, and
what has to change about throughput for the number to move by a factor rather
than by a batch.

---

## 1. What "largest" has to mean, and the trap in the word

Two reference sites were named. Neither is the model, and understanding why is
the whole strategy.

**devtoollab.com** is a generic developer utility site: CSS gradient
generators, a BMI calculator, a cat age calculator, a birthstone calculator,
Braille translation, area and currency conversion. It is very large, and it is
large by *genre spread* rather than by depth. Copying it means competing on
"aspect ratio calculator" against fifty identical pages, which is exactly the
commodity tool the roadmap already declines, and it would put a dice roller
next to a page that takes a Kubernetes Secret. That damages the one asset this
site has, which is that pasting a Kafka credential into it feels safe.

**tools.prodevopsguytech.com** is a different species again: a directory of
DevOps *software*, with install and setup guidance per tool. It catalogues
Docker and Jenkins. It does not do a job in the browser.

So there is no direct competitor at scale, and that is the finding. This site
is a third thing: **in-browser analyzers, validators and generators for real
cloud, DevOps and AI configuration**. In that category, 362 tools is very
probably already the largest in the world. The job is not to become largest by
adding genres. It is to become **unambiguously and permanently largest in this
category**, deep enough that nobody attempts it, and then to say so.

The honest tension, stated once so it does not have to be argued again: volume
and the quality bar in `src/lib/tools/README.md` pull against each other. This
plan resolves it by attacking **throughput and shared foundations**, never the
bar. A tool that ships without a harness, a worked example and a stated limit is
not a tool this site counts.

---

## 2. Where we actually stand, measured

**362 live tools, 415 built pages, 212 engine modules, 111 harnesses, 24 blog
posts, 21 categories.**

The distribution is severely lopsided:

| Category | Tools | Read |
|---|---:|---|
| Kafka | 73 | Effectively complete |
| Kubernetes | 55 | Effectively complete |
| Redis | 53 | 53 of 82 planned |
| Docker | 36 | 33 of 84 planned |
| Terraform | 35 | 34 of 74 planned |
| AI infrastructure | 22 | Fastest growing query space, thin |
| AWS | 20 | The largest cloud, twenty tools |
| MCP | 13 | Protocol holes named in NEXT-SESSION.md |
| Azure, Google Cloud | 9 each | Against twenty for AWS |
| Encode and decode | 9 | Near its honest ceiling |
| Data formats, Email and DNS, Cryptography, Networking | 4 each | Thin |
| Observability | 3 | Prometheus only, and only relabeling |
| CI and automation | 2 | Two tools for the entire CI surface |
| Postgres, Web security, Cost and compliance, Cloud | 2 each | Thin |
| Identifiers, Secrets | 1 each | |

**Three platforms hold 45% of the site.** Kafka, Kubernetes and Redis are 181 of
362. Meanwhile CI and automation, which is where every engineer spends every
day, has two tools.

### The whitespace, measured rather than assumed

Forty-four platform names were grepped against the registry on 2026-08-20.
**Forty of them have zero tools:**

nginx, Envoy, Istio, Ansible, OPA and Rego, Vault, Consul, Nomad, Traefik,
HAProxy, systemd, iptables, SSH, WireGuard, OpenAPI, AsyncAPI, GraphQL, gRPC,
MySQL, MongoDB, Elasticsearch and OpenSearch, RabbitMQ, NATS, GitLab CI,
Jenkins, CircleCI, Pulumi, Packer, Kyverno, cosign, SBOM, seccomp, Cloudflare,
Bedrock, SageMaker, Vertex AI, Grafana, Alertmanager, Loki, CloudFormation.

Only Helm and OpenTelemetry returned anything, and OpenTelemetry returned two.

That is the case for this plan in one paragraph. The site is deep in four
platforms and absent from forty. **Breadth is worth more per tool than depth
right now**, because Redis tool number 54 competes against Redis tools 1 to 53
on this same domain, while nginx tool number 1 competes against nothing here at
all.

---

## 3. The five levers, in the order they matter

1. **Shared foundation batching.** Already proven: Kafka reached 73 because one
   scraped ConfigDef dataset served dozens of views. Every wave below is
   organised around a parser or a dataset, never around a category.
2. **Throughput.** 12 to 17 tools per focused session is the measured rate. At
   that rate the ambition below is 40 to 55 sessions. A scaffolding step and a
   cheaper foundation choice are what move it, and section 7 is specific.
3. **Breadth into the forty empty platforms**, sequenced by how cheap the
   foundation is rather than by how famous the platform is.
4. **Content that matches how people search**, which on this site is error
   strings and not topics. Section 6.
5. **Measurement.** There is still no analytics and the domain is not pointed.
   Every ordering in this document is judgement, and it stays judgement until
   Search Console has a month of data. This is the cheapest lever and it is
   unpulled.

---

## 4. Wave 0: unblock, one session

Nothing in waves 1 to 4 is worth as much as this, and none of it is tool work.

- **Point the domain, and set up Search Console and analytics.** `WHY.md` has
  called this the first real gap since it was written. Until it is done, "which
  tools earn traffic" is unanswerable and every roadmap is a guess.
- **A scaffolding command, `node scripts/new-tool.mjs <slug>`.** It should emit
  the page from `TOOL-PAGE-PATTERN.md`, the registry entry, the engine stub, the
  `__check-*.ts` skeleton, and the `tool-mistakes` and `tool-examples` keys, then
  run the checks. All five are written by hand today, and the pattern is already
  documented well enough to generate. This is the single highest-leverage
  engineering change in this document.
- **The eight missing worked examples**, named in NEXT-SESSION.md. Data entry,
  and `drive-examples.mjs` already proves each one once written.
- **Reinstate the per-page `.md` variant properly**, with
  `<link rel="alternate" type="text/markdown">` on every page and a
  `Link: rel=canonical` header in `.htaccess`. It was removed on 2026-08-18 for
  the right reason, undiscoverable, and the fix is about twenty lines. Answer
  engines are a growing share of how these pages get found, and one of them
  parses 56 kB of chrome to reach 9 kB of substance today.

---

## 5. Waves 1 to 4: the tools

Counts are targets, not quotas. `EXPANSION-PLAN.md` is right that padding a
category to a round number is how a tools site becomes the thing it exists to
replace. Every batch below names a foundation, because a batch without one is
half the throughput.

### Wave 1: the cheap breadth, where an existing parser already covers it

This is the recommended first wave, and the reason is throughput. Each of these
platforms configures itself in YAML or in an INI-like format, so `js-yaml` plus
a short hand-written line parser is the whole foundation. No new parsing
research, and 12 to 18 tools per batch.

| Batch | Foundation | Tools | Examples |
|---|---|---:|---|
| GitLab CI | YAML, existing | 14 | Pipeline linter, `rules` and `only/except` evaluator, `needs` DAG checker, `extends` merge resolver, include resolver, cache and artifact key tester, variable precedence, runner tag matcher, child pipeline tracer, minutes cost |
| Jenkins and other CI | Groovy-lite and YAML | 12 | Declarative pipeline linter, `when` evaluator, agent label matcher, CircleCI config linter, Azure DevOps YAML linter, Bitbucket and Buildkite linters, matrix expansion |
| GitHub Actions deepening | YAML, existing, two tools today | 14 | Reusable workflow input checker, `permissions` analyzer, OIDC trust condition builder, concurrency and cancel tracer, path filter tester, matrix expansion, artifact retention cost, composite action linter, `GITHUB_TOKEN` scope explainer |
| Ansible | YAML, existing | 13 | Playbook linter, variable precedence resolver (the 22-level order, which nobody remembers), inventory pattern tester, Jinja2 expression tester, `when` evaluator, loop expansion, handler and notify tracer, vault-encrypted detector, role dependency graph |
| Policy as code | JSON plus a Rego subset | 16 | Rego policy linter, OPA input and data path checker, Kyverno policy validator, Gatekeeper constraint template checker, CEL expression tester, admission webhook matcher, policy conflict detector, Conftest bundle analyzer |
| systemd and Linux host | INI, cheap | 16 | Unit file validator, dependency and ordering tracer (`After` is not `Requires`, the highest-frequency misunderstanding in the topic), timer calendar tester, resource limit calculator, sysctl analyzer, cgroup v2 limit reader, ulimit calculator, capability decoder, seccomp profile analyzer |
| Proxies and web servers | Cheap block parsers | 18 | nginx config linter, `location` match order tester (the longest-prefix versus regex order that is wrong in most published answers), `try_files` tracer, proxy header checker, rate limit zone calculator, Apache VirtualHost generator, Caddyfile generator, HAProxy config linter, Traefik dynamic config validator |
| API contracts | JSON and YAML, existing | 15 | OpenAPI validator, OpenAPI diff and breaking change detector, AsyncAPI validator, JSON Schema instance validator (already written inside the MCP work, extract it), GraphQL schema linter, GraphQL query cost calculator, protobuf and gRPC descriptor tools |

**Wave 1 total: about 118 tools, and eight new platform presences.**

### Wave 2: rebalance the clouds

AWS at 20 against Kafka at 73 is the most obviously wrong number on the site,
and it is also the closest fit to what Nuvozy sells, which makes the closing
section on each page a real argument rather than a formality.

| Batch | Tools | Examples |
|---|---:|---|
| AWS IAM and identity | 14 | Condition key evaluator, SCP simulator, permission boundary evaluator, cross-account chain tracer, IRSA trust builder, session policy evaluator, wildcard expansion, `NotAction` explainer |
| AWS networking and compute | 16 | VPC route table tracer, subnet planner for a real VPC, transit gateway route analyzer, ALB and NLB target and health config, endpoint policy analyzer, EC2 instance type decoder, ASG scaling policy tracer, EBS throughput calculator |
| AWS data and serverless | 14 | RDS parameter group analyzer, Aurora capacity, DynamoDB index and key designer, Step Functions ASL validator, API Gateway mapping tester, Lambda layer and concurrency analyzer, Kinesis shard calculator |
| CloudFormation and CDK | 12 | Template validator, intrinsic function tester, change set reader, `DependsOn` and implicit dependency graph, drift-prone resource detector, SAM template linter |
| Azure | 24 | Policy definition analyzer, Key Vault access model checker, Functions config analyzer, ARM and Bicep template validators, Managed Identity trust checker, App Service config analyzer, AKS config analyzer, Front Door and Application Gateway rule tracers, cost and reservation tools |
| Google Cloud | 24 | Cloud SQL config analyzer, BigQuery cost estimator, GKE config analyzer, Workload Identity binding checker, Org Policy analyzer, VPC Service Controls perimeter checker, Cloud Armor rule tracer, Load Balancer config analyzer, IAM Conditions tester |
| Cloudflare and edge | 10 | Workers config, cache rule tracer, page rule order, WAF rule tester, DNS proxy behaviour, Zero Trust policy checker |

**Wave 2 total: about 114 tools.** AWS reaches 76, Azure 33, Google Cloud 33.

### Wave 3: the platforms with real depth and no presence

| Batch | Tools | Examples |
|---|---:|---|
| Observability | 26 | Alertmanager route tracer and inhibition checker, recording rule linter, Grafana dashboard JSON validator and variable resolver, LogQL linter, OTel collector pipeline tracer (three tools today, all Prometheus relabeling), scrape budget and cardinality calculators, histogram bucket planner, SLO and error budget calculator |
| Databases beyond Redis | 34 | Postgres deepening (index advice from a plan, vacuum and bloat calculator, lock conflict matrix), MySQL config analyzer and `EXPLAIN` reader, MongoDB index and aggregation analyzers, Elasticsearch and OpenSearch mapping and shard sizing |
| Messaging beyond Kafka | 22 | RabbitMQ exchange and binding tracer, queue and shovel config, NATS subject and stream config, SQS and SNS policy and redrive analyzers, dead letter path tracer |
| Service mesh | 16 | Istio VirtualService and DestinationRule tracers, Envoy config dump reader, listener and route match order, sidecar resource calculator, mTLS mode checker, Gateway API tools beyond the one that exists |
| IaC beyond Terraform | 20 | Pulumi stack config, Packer template validator, Crossplane composition tracer, Helm deepening beyond the two that exist, Kustomize deepening, Bicep validator |
| Secrets and identity | 20 | Vault policy evaluator, path and capability matcher, auth method config, OIDC and OAuth flow tracer, JWKS checker, SAML assertion reader, token exchange builder, sealed secret and SOPS structure readers |
| Supply chain | 18 | SBOM validators and diffs for SPDX and CycloneDX, cosign and SLSA provenance readers, lockfile analyzers, image signature policy checkers, Dependabot and Renovate config testers |
| Networking and TLS | 20 | Certificate chain builder and validator, CSR decoder, cipher suite analyzer, SSH config and known-hosts tools, WireGuard config generator, BGP path attribute reader, HTTP header and `Cache-Control` analyzers |
| Cost and FinOps | 16 | Rightsizing from a real utilization paste, commitment coverage calculator, per-service unit cost models where the visitor supplies the rate (the no-bundled-price-list rule holds), tag and allocation coverage, egress cost tracer |

**Wave 3 total: about 192 tools.**

### Wave 4: AI and LLM, which is where the growth is

This is the category to be largest in, because it is the only one where the
whole field is younger than the site and nobody has depth yet. It is also where
the no-runtime-fetching rule is a feature rather than a limit: everyone else's
LLM tools call an API.

| Batch | Tools | Examples |
|---|---:|---|
| MCP holes | 12 | Named already in NEXT-SESSION.md: pagination cursors, progress tokens, resumability and `Last-Event-ID`, `resourceLink`, plus validators for `prompts`, `sampling`, `roots`, `elicitation` and `completion`, which today are only rows in a table |
| Provider wire formats | 16 | Request and response shape converters between Anthropic, OpenAI, Gemini, Bedrock and Vertex, streaming event decoders per provider, tool and function call shape converters, refusal and stop reason explainers, multimodal content block validators |
| Agents and evaluation | 16 | Agent loop trace analyzer, context window budget tracer across a real transcript, tool schema token cost, retry and timeout policy modeller, eval set and rubric validators, judge prompt contract checker, guardrail policy tester |
| RAG and vector | 14 | Chunking strategy comparison on a pasted document, embedding dimension and index sizing (partly exists), recall and cost tradeoff modeller, hybrid search weight tester, reranker budget, metadata filter tester |
| Serving and training | 16 | Triton, KServe, TGI and SGLang config generators to sit beside the vLLM and Ollama ones, tensor and pipeline parallel planners, LoRA and QLoRA memory calculators, batch and throughput planners, speculative decoding modeller |
| Observability for LLMs | 10 | OTel GenAI span validator, trace cost attributer, token accounting reconciler, prompt version diff |

**Wave 4 total: about 84 tools.**

### The arithmetic

362 today, plus 118, 114, 192 and 84, plus the 125 already-triaged Docker,
Terraform, Redis, Kafka and Kubernetes remainders, is **about 995 tools** across
roughly fifty named platform families. That is a defensible claim to being
largest in the category by a wide margin, and every tool in it passes the
existing bar.

The 125 triaged remainders are deliberately last. They are the cheapest tools to
build and the least valuable, for the reason in section 2, so they are the right
work for a session with no appetite for a new foundation rather than the right
work for the next one.

---

## 6. The content plan, which is not more blog posts

24 posts is not the constraint. **How people search in this space is the
finding: they paste an error string.** `CrashLoopBackOff`, `exit code 137`,
`connection refused`, `ImagePullBackOff`, `403 SignatureDoesNotMatch`,
`OOMKilled`, `context deadline exceeded`, `no space left on device`,
`certificate signed by unknown authority`. Each of those is a high-volume query
with a specific, checkable answer, and this site already holds the answer inside
a tool's `mistakes` data.

**Proposal: an error explainer content type.** One page per error string. Each
one states what emits it, the three or four real causes ranked by frequency, the
command that distinguishes them, and a link to the tool on this site that
catches it. Two rules keep it from becoming the eleven reference pages this repo
deleted:

1. **Every page must link to a tool that does something about the error.** If no
   tool catches it, the page does not ship until one does. That is what makes it
   an entry point rather than a lookup table.
2. **Same provenance discipline as `llm-models.ts`.** Each cause cites where it
   came from. Nothing written from memory.

Sized at 200 to 300 pages across the platform families above, this is a larger
traffic surface than the tools themselves, and it feeds them rather than
competing with them.

Alongside it, unchanged because it is working:

- **Four posts per batch, each tied to a tool that exists.** This has now found
  four real engine bugs that no harness caught, which is a reason to keep doing
  it independent of traffic.
- **A category page per new platform**, with the `intro` written to name real
  settings, which is what the 2026-08-17 audit fixed and it should not regress.
- **No glossary, and no "what is X" pages except deliberately.** The declined
  `what is MCP` post is the honest precedent: the gap is real, and the answer is
  one good entry point per family written on purpose, not fifty generated.

---

## 7. Throughput, and what has to change

At the measured 12 to 17 per session, 630 new tools is 40 to 55 sessions plus
the content. Three changes move the rate, in order of size:

1. **The scaffolding command in Wave 0.** Five files by hand per tool, all five
   following a documented pattern, is the largest fixed cost per tool.
2. **Foundation-cheapness as a sequencing rule.** Wave 1 is ordered by it: eight
   platforms whose config is YAML or INI, so the parser is free and the work is
   all rules. A wave led by Rego or Groovy parsing would ship half as much.
3. **Batch the harness sweep, not the tool.** The mutation sweep has earned its
   place repeatedly and must not be dropped. It is cheaper per tool when twelve
   tools share one module.

What must not be traded for rate: the harness, the mutation sweep, the worked
example with a verified claim, the stated limits, and the client-side rule.
Those are the reason the count means anything.

---

## 8. The guardrails, restated because a growth plan is where they get bent

- **Nothing calls our own server.** Every tool in every wave above is
  client-side. Build-time data gathering is the answer where data is needed, per
  the existing precedent.
- **No account, no email, no gate, nothing to buy.**
- **No bundled price lists.** The FinOps batch takes the visitor's own rates.
- **No lookup tables and no reference pages.** Eleven were deleted; the error
  explainer type in section 6 has two rules specifically to stay on the right
  side of that line.
- **No licensed content.** The CIS Benchmark cut is the precedent, and it
  generalises to compliance framework text, so a SOC 2 or PCI mapping page is a
  no unless the control text is genuinely open.
- **Categorise by platform.** Fifty families is a navigation problem, and it is
  solved with a family index and the existing search, not by regrouping into
  verbs.
- **Every page says what it cannot see.**

---

## 9. What to do next, concretely

1. **Wave 0, one session.** Domain, analytics, the scaffolding command, the eight
   examples, the `.md` variant done properly.
2. **Then Wave 1, batch 1: GitLab CI, 14 tools.** It is YAML, so there is no new
   foundation; CI and automation is the site's thinnest important category at two
   tools; and `rules` evaluation and variable precedence are genuinely
   misunderstood, which is the test in `WHY.md`.
3. **Then Wave 1, batch 2: systemd and Linux host, 16 tools.** Cheapest
   foundation on the list, and `After` versus `Requires` is the highest-value
   single explanation in the whole plan.
4. **Re-order everything after that against Search Console** as soon as there is
   a month of data. The ordering in this document is judgement, and it says so.

---

## 10. Open decisions for the owner

- **Breadth first or depth first.** This plan recommends breadth, on the measured
  finding that 40 of 44 platforms have zero tools. Depth means the 125 triaged
  Docker, Terraform and Redis tools instead, which are cheaper to build and
  compete with this site's own existing pages.
- **Whether to claim the size.** "The largest collection of browser-based cloud
  and DevOps config tools" is close to true today and will be unambiguous after
  Wave 1. It is also the kind of claim that has to be exactly right, and nothing
  on the site counts itself in public today.
- **Whether the error explainer type ships at all.** It is the largest traffic
  opportunity in this document, and it is also the closest thing here to the
  reference pages the site deleted. The two rules in section 6 are the proposed
  answer; if they are not enough, the honest move is not to build it.
- **Fifty families needs navigation work.** The current nav dropdown and 21
  category pages do not survive fifty categories. That is a design task and it
  should land during Wave 1, not after Wave 3.
