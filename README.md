# CloudOps Toolkit

Free browser-side developer tools for cloud config, plus a blog. A standalone
static site, built by the team behind [Nuvozy](https://www.nuvozy.com) and
deployed independently of it.

**Want to try the tools without hosting anything?** Use them free at
**<https://www.cloudopstoolkit.com/>**. There is nothing to install or deploy.

> **Name and domain: CloudOps Toolkit, at `cloudopstoolkit.com`.** Everything user-facing reads
> from `SITE_NAME` in `src/consts.ts` and every absolute URL from `SITE_URL`
> there or the `site` in `astro.config.mjs`, which takes `SITE` from the
> environment for preview and staging hosts. The site is live at
> <https://www.cloudopstoolkit.com/>.

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # -> dist/, upload as static files
```

## Deploying to shared hosting

**The host never runs npm, Node or a build.** `npm install` and `npm run build`
happen on your machine; the output in `dist/` is HTML, JavaScript, fonts, one XML
and one SVG, with no server bundle and no `node_modules`. Upload the *contents*
of `dist/` to `public_html` and the site works. There is no adapter and no
`output` mode set, so Astro emits a fully static site by default.

This matters for one recurring question: **a third-party library is not a hosting
constraint here.** Anything added as a dependency is compiled into a static
JavaScript chunk at build time and uploaded as a plain `.js` file. Whether to add
one is a bundle-size and philosophy question, answered in
[`src/lib/tools/README.md`](src/lib/tools/README.md), not a deployment one.

Two files exist specifically for this and are easy to lose in a manual upload:

| File | Why |
|---|---|
| `public/.htaccess` | Copied to `dist/.htaccess` by every build. Carries `ErrorDocument 404 /404.html`, gzip for text assets, a one-year immutable cache for the content-hashed files under `/_astro/`, no cache for HTML, and `Options -Indexes`. Every block is wrapped in `<IfModule>`, so a host missing a module serves the site rather than a 500. Hostinger runs LiteSpeed, which reads it as Apache does. |
| `dist/404.html` | Built from `src/pages/404.astro`. **It is only reached through the `ErrorDocument` line above**; without the `.htaccess` the host serves its own 404 and this page never appears. It is `noindex` and deliberately absent from the sitemap. |

`.htaccess` starts with a dot, so a drag-and-drop upload or an FTP client with
"show hidden files" off will silently skip it. The symptom is a working site with
the host's own 404 page and no compression.

**The HTTPS and www redirects in `.htaccess` are commented out on purpose.**
Enabling an HTTPS redirect before a certificate exists makes the site
unreachable, and the www choice has to agree with `SITE_URL` in `src/consts.ts`
or the redirect and the canonical tag disagree. Uncomment both together once
`cloudopstoolkit.com` resolves.

## What is here

Three hundred and sixty-two tools, at the root of the site rather than under a
`/tools/` prefix, because on a tools site the tools *are* the site. The build
emits 408 HTML pages: 362 tool pages, 21 category pages, 20 blog posts and the
blog index, the hub, about, contact, privacy, terms, and a 404 that is
deliberately not in the sitemap.

`src/data/tools.ts` is the source of truth, not this table. It holds 362
entries, all 362 `live`. The per-category counts below are here so a
table that has drifted out of date says so instead of looking plausible:

| Category | Tools |
|---|---|
| Kubernetes (55) | YAML generator, YAML validator, Rollout timing, Service checker, Network policy viewer, Manifest diff, Resource calculator, RBAC viewer, Deployment generator, Service generator, StatefulSet generator, QoS calculator, Node capacity, Max pods, Selector tester, Taint tester, Name validator, Label validator, CrashLoopBackOff, TLS decoder, SA token decoder, imagePullSecret, cert-manager generator, Flux generator, Helm scaffold, Argo CD generator, Ingress generator, HPA generator, SecurityContext generator, Probe generator, PVC generator, ResourceQuota generator, CronJob generator, NetworkPolicy generator, RBAC generator, PDB generator, Deprecation checker, Kubeconfig viewer, Quantity parser, YAML splitter, .env converter, Secret decoder, Ingress to Gateway API, Manifest visualizer, Patch tester, JSONPath tester, Node affinity, Values diff, Cluster CIDRs, Secret encoder, Version checker, Go templates, Cluster cost, Kustomize, Chart validator |
| Observability (3) | Collector validator, PromQL linter, Relabel tester |
| Kafka (73) | Wire format decoder, Key to partition, Topic name validator, Replication safety, Producer config linter, Message decoder, Connect source generator, Connect sink generator, SMT builder, MirrorMaker 2, Reassignment generator, Strimzi resources, mTLS generator, Schema Registry, Exactly-once generator, Broker config generator, Quota generator, Streams config generator, Connect worker generator, Unit converter, Timestamp converter, .properties to YAML, Streams topic predictor, ACL generator, Topic config generator, client.properties generator, Producer config generator, Consumer config generator, Disk and retention, Partition count, Cluster sizing, Consumer lag, Batching, Segments, Rebalance time, Cost, Config explorer, Defaults, OAuth token, Record headers, Topic regex, ACL matrix, Connect validator, Group id, Partition layout, Group assignment, ZK to KRaft, To Strimzi, Docker Compose, JAAS config decoder, CRC32C calculator, Config upgrade checker, Config diff, Consumer config linter, Avro validator, Schema compatibility, Schema diff, Compression, Delivery semantics, ksqlDB builder, SMT predicates, Streams topology, Connect pipeline, Protobuf decoder, Protobuf JSON, Protobuf to Avro, Avro decoder, Avro JSON, Sample data, Infer a schema, JSON Schema to Avro, JAAS generator, CLI builder |
| Terraform (35) | Terraform validator, dynamic blocks, check blocks, variables generator, Unused declarations, atlantis.yaml, Function tester, for expression tester, Interpolation tester, templatefile tester, Expansion calculator, count to for_each, moved blocks, state mv builder, target flags, outputs generator, remote state, provider blocks, gitignore checker, OpenTofu migration, tfvars to JSON, Version constraints, Address parser, cidrsubnet calculator, Import blocks, Lock file viewer, Variables checker, tfvars to TF_VAR_, Deprecation checker, State viewer, Plan JSON viewer, HCL to JSON, Module source validator, Backend decoder, Naming validator |
| CI and automation (2) | Actions linter, Actions minutes |
| Postgres (2) | PG pool sizing, EXPLAIN reader |
| Docker (36) | Image parser, Dockerfile linter, docker run converter, Compose converter, Logging driver, Non-root user, OCI labels, Hub rate limits, Registry storage, Build context, compose to run, Version migrator, Compose networks, Command explainer, Cache mounts, Secret mounts, Pattern tester, Manifest viewer, Image config, Registry token, HEALTHCHECK, Network subnets, History analyzer, run to compose, CMD vs ENTRYPOINT, Port mapping, -v to --mount, Restart policy, Exit codes, CPU limits, Memory limits, Compose interpolation, Env precedence, Override merge, Multi-stage analyzer, Dockerignore validator |
| Redis (53) | Hash slot, Hash tags, RESP decoder, RESP3, Command to RESP, Glob tester, URL parser, Memory units, TTL converter, Stream IDs, conf validator, config linter, conf to CONFIG SET, ACL decoder, ACL validator, INFO analyzer, SLOWLOG, CLUSTER NODES, Slot distribution, Notification flags, Memory, Key memory, Encoding cliff, Bitmap, HyperLogLog, Cluster sizing, Persistence size, Replication, Pool sizing, Pipelining, Hit rate, Eviction, Cost, conf generator, ACL generator, maxmemory config, persistence config, Lua generator, TLS config, Sentinel config, cluster config, Compose generator, client config, MEMORY STATS, bigkeys, CLIENT LIST, LATENCY, keyspace, SET builder, ZRANGE builder, SCAN planner, key names, cluster check |
| MCP (13) | MCP config generator, MCP config validator, Structured output validator, MCP schema validator, Tool poisoning scanner, MCP tool linter, MCP message validator, MCP stdio debugger, MCP handshake checker, MCP URI validator, MCP OAuth, MCP transport, MCP scaffold |
| AI infrastructure (22) | SSE stream decoder, Tool format converter, Strict schema checker, Chat template, Rate limit headers, LiteLLM config, vLLM config, Ollama Modelfile, Vector sizing, Agent loop cost, Fine-tuning cost, RAG chunk planner, Token counter, Inference speed, Quantisation comparison, What LLM can I run, VRAM calculator, Context window planner, Prompt caching planner, API cost calculator, Model cost comparison, Rate limit planner |
| Email and DNS (4) | SPF checker, DMARC checker, DKIM checker, DNS records |
| Web security (2) | CSP evaluator, CORS explainer |
| AWS (20) | IAM validator, IAM evaluator, S3 policy analyzer, S3 policy generator, ARN decoder, ECS task definitions, S3 lifecycle, Presigned URLs, Lambda config, SQS visibility, EventBridge patterns, DynamoDB capacity, Resource names, CLI profiles, Trust policy, Access key ids, Assume role, KMS key policy, Security groups, NACL return traffic |
| Azure (9) | Storage account, VM sizes, Cosmos RU/s, Azure names, Blob lifecycle, Azure NSG, Azure RBAC, Azure resource ID, SAS decoder |
| Google Cloud (9) | GCS buckets, Signed URLs, Machine types, GCP names, Cloud Run, Pub/Sub, GCP firewall, GCP IAM, GCP SA key |
| Data formats (4) | JSON validator, YAML validator, YAML/JSON converter, jq tester |
| Encode & decode (9) | Base64, Timestamp, JWT decoder, URL encoder, HTML entities, Hex converter, Base32 converter, String escaper, Punycode converter |
| Cryptography (4) | Hash generator, Algorithm chooser, Hash identifier, Password hash inspector |
| Identifiers (1) | UUID generator |
| Networking & scheduling (4) | CIDR calculator, Cron explainer, Subnet planner, Cron generator |
| Cost & compliance (2) | Waste calculator, Tag policy validator |

This table is GENERATED. Run `node scripts/readme-categories.mjs` after adding
tools, and `npm run check` fails if it has drifted from the registry.

It used to be hand-maintained, and by 2026-07-30 it listed Terraform as 1 tool
when there were 35 and AWS as 5 when there were 20, and had no row at all for
Redis, MCP, AI infrastructure or Secrets. A reader of this file would have
concluded the site was missing whole categories and that its catalogue was
thin. Neither was true of the site. Both were true of this table, which is the
reason it is no longer written by hand.

The rows above are generated from `src/data/tools.ts`, not typed. This table had
drifted seventeen tools short once already, and a name list rots invisibly
because nothing about a stale row looks stale. `TOOLS-ROADMAP.md` carries the
command that regenerates its equivalent; the same approach applies here.

### The docs

| File | What it covers |
|---|---|
| [WHY.md](WHY.md) | What this site is for and why it exists separately. Read before deciding what to build. |
| [TOOLS-ROADMAP.md](TOOLS-ROADMAP.md) | The full candidate list, triaged into buildable / other people's services / existing CLIs, with sequencing. |
| [HANDOFF.md](HANDOFF.md) | Current state: what is launched, what is not, theme history, known gaps. |
| [`src/lib/tools/README.md`](src/lib/tools/README.md) | Engineering: the contracts, why three parsers are hand-written, how to test a change. Read before touching any rule. |

## The rules that are not negotiable

1. **Everything runs in the browser, and there is no backend.** No storage, no
   analytics, no third-party subresource, and above all **no request to our own
   server**: no API route, no data endpoint, no serverless function, no form
   post. The host is only ever asked for the static assets a page already
   references. Anything a tool needs is bundled at build time, which is what
   `src/data/` is for.

   This is not decoration: these tools take IAM policies, Kubernetes Secrets,
   Kafka configs with SASL credentials in them, and network diagrams. A backend
   is a thing that can be breached, subpoenaed, misconfigured or billed for, and
   the reason this is safe to publish is that none of it exists. One endpoint
   retires the promise.

   **A tool may call a third party directly from the visitor's browser** where it
   genuinely needs live data, since our server is not in that path. It is a
   deliberate exception with conditions (never our origin, never the pasted
   input, visitor-initiated, disclosed on the page, and the tool still works
   without it), all written out in
   [`src/lib/tools/README.md`](src/lib/tools/README.md) along with the four
   commands that verify the whole rule against `dist/`. No tool needs it today.
2. **Validators first.** The verdict (valid or not, exact line and column,
   plain-language cause) is the product. Analysis is a filterable second act.
3. **No account, no email gate, no gated export.** Top of funnel, not a form.
4. **Generators check themselves** by feeding output back through the matching
   validator on this site.
5. **Categorise by platform**, not by verb. Someone holding a Kubernetes
   problem expects the validator and the generator in one place.

## How it relates to Nuvozy

The rules come from the same detector library the Nuvozy scanner runs against
live cloud accounts, narrowed to what a file can honestly say without seeing
the account. Every tool page ends with that distinction and links back:
config describes what you meant to build, a scan describes what is running.

**Nuvozy did not link here before launch, deliberately**: a nav item there would
have shipped broken. `cloudopstoolkit.com` is now live, so adding the link is a
one-line change on that side and needs nothing from this repo.

This project is **standalone**. It shares no code, build or dependencies with
the product site, and deploys on its own as static files. The only connection
is the outbound link configured by `PARENT_URL` in `src/consts.ts`.

## Layout

```
src/
  components/     Nav, Footer, and the tool UI (13 components, see below)
  data/tools.ts   Registry: drives nav, homepage, footer and sitemap
  layouts/        Base, Tool, BlogPost
  lib/tools/      All the analysis and generation logic (85 modules, see its README)
  pages/
    index.astro   The tools hub, which is the homepage
    <slug>.astro  One per tool
    category/     [category].astro, one page per registry category
    blog/         Markdown posts, frontmatter drives the index and sitemap
  styles/         global.css: brand (orange) + ink (neutral) theme tokens
```

**Four input shells carry most of the site.** `ToolWorkbench.astro` is the
paste-and-check surface and backs 46 pages. `SpecForm.astro` backs 20: it
renders a `SpecSection[]` schema declared in the tool's own library module, so a
generator is a schema rather than a form, and it emits exactly the contract
`mountFormGenerator` already expected, which is why adding it changed no engine
code. `ReferenceTable.astro` is a filter box over a static table, for the three
pages whose content is a lookup rather than an analysis. `ToolExplainer.astro`
is the "what is this thing" block, on 106 of the 109 tool pages.

The four hand-written generator forms that predate `SpecForm` are
`ToolGenerator.astro`, `CronGenerator.astro`, `S3PolicyGenerator.astro` and
`SubnetPlanner.astro`, one page each, and they are deliberately not being
migrated: rewriting four working pages to prove a point is risk with no return.
`ValueGenerator.astro`, `PolicyEvaluator.astro` and `ManifestDiff.astro` are the
remaining one-off shells, for a tool that produces values from options, one that
answers a request rather than reading a document, and one that takes two inputs.
The reasoning behind the schema switch is in
[`src/lib/tools/README.md`](src/lib/tools/README.md).

## Theme

Light, white canvas with an **orange** accent (`brand-*`), near-black primary
buttons, Inter headings with tight tracking, generous radii and soft tinted
shadows. Monospace is confined to code, output panels and small labels.

Distinct from Nuvozy, which is indigo on cool slate. Two earlier passes were
rejected and the reasons are worth keeping:

- **Dark zinc + amber** - looked fine, but hard to read at night for the person
  who has to use it.
- **Light warm stone + amber-700** - read as old school. The culprits were
  monospace headings, a graph-paper hero, and `amber-700` text, which is
  effectively brown. Orange at `600`+ is warm without being muddy.

`src/styles/global.css` holds the tokens. Every tool component refers to
`brand-*`, so the accent scale re-themes all of them at once. The neutral scale
is a custom `ink-*` rather than Tailwind's `gray`, so a global change is one
block.

**Contrast is checked, not assumed.** Body text is `ink-600` on white (7.5:1),
muted text never goes below `ink-500` (5.0:1), and the accent used for text is
`brand-600` (4.6:1). The lighter oranges are fills only: `brand-500` on white
is about 2:1 and unusable for text.

## Still to build

The full candidate list, triaged by whether a browser can actually do the job,
is in **[TOOLS-ROADMAP.md](TOOLS-ROADMAP.md)**. Short version:

- **Next**: the five Tier A items still open. Twelve of the seventeen have
  shipped, including the three reference pages (exit codes, CrashLoopBackOff,
  pod status), the node capacity planner and the TLS certificate decoder, which
  is the X.509 decoder wearing the name people search for. What is left needs
  real work rather than an afternoon: Docker Compose to Kubernetes, Ingress to
  Gateway API, the manifest topology visualizer, the JSONPath tester and the
  patch tester.
- **Done, and it was the prize**: the IAM Policy Evaluator answers "is this
  allowed" locally, which AWS's own simulator cannot do without an account.
- **Deliberately not building** commodity tools: the regex tester was dropped
  and the password generator was removed after shipping. The test is whether
  there is a specific thing we get right that the existing options get wrong;
  if not, the page dilutes the site rather than adding to it. The roadmap has
  the full reasoning.
- **Nothing is in progress on the site.** Every entry in the registry is live
  and has a page; there has been no `soon` card since 2026-07-30. The Cloud
  Waste Calculator shipped, and the CIS Benchmark Explorer was CUT rather than
  built, because CIS control text is licensed by the Center for Internet
  Security with redistribution terms and the page would have been a lookup
  table of the kind removed the day before. The Cloud Tagging Policy Validator
  took its slot. HANDOFF.md has the same account.
- **Not buildable here**: SSL Labs, VirusTotal, Shodan, Trivy and the vendor
  pricing calculators are hosted services, not tools. The roadmap says why.
- **No analytics yet.** Nothing tracks whether visitors run a tool, so the
  sequencing above is judgement rather than evidence.
