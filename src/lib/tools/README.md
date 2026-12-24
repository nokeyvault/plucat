# Tool engine

> Split out of the Nuvozy marketing site on 2026-07-27 into its own project.
> Tools now live at the root of this site (`/terraform-scanner/`), not under a
> `/tools/` prefix. See the [project README](../../../README.md) for the site
> as a whole.

Client-side developer tools. Every one runs
**entirely in the visitor's browser**: no fetch, no upload, no storage, nothing
to delete afterwards. That is not only a privacy stance, it is what makes the
tools safe to publish at all, because what they take (a Terraform file, an IAM
policy, a manifest containing a `Secret`) is exactly what nobody should paste
into a stranger's backend.

## The one rule

**These are validators first.** The verdict, with an exact line and column and
a plain-language cause, is the product. Security and cost analysis is a second
act that the visitor can filter away by severity.

This was got wrong once. The first version shipped as security scanners, and
the ask was "like a JSON validator: is this valid, what is malformed". If you
add a tool here, lead with validity.

## The invariant: after deploy, every tool is static and client side

**There is no backend, and nothing may ever call one.** This is the invariant the
whole site rests on, and it must hold for every tool added from here.

**The hard rule, no exceptions: a tool must never make a request to our own
server.** No API route, no data endpoint, no serverless function, no form post,
no "just fetch this JSON from our origin". The only thing the host is ever asked
for is the static assets the page already references: its HTML, its hashed
`/_astro/` chunks, the fonts and the sitemap. The server serves files and holds
nothing. Anything a tool needs must be **bundled into it at build time**, which
is what `src/data/` is for.

That rule is about ownership, not just privacy. A backend is a thing that can be
breached, subpoenaed, misconfigured, rate-limited or billed for, and the reason
these tools are safe to publish is that none of that exists. Adding one endpoint
retires the promise.

Also required, in anything that ships to a page:

- **No storage of anything you put in.** No `localStorage`, no
  `sessionStorage`, no `indexedDB`, no cookies for anything a visitor types,
  pastes, uploads or generates. Nothing to leak later and nothing to have to
  delete.

  There is exactly **one** exception, added on 2026-07-30 with the theme
  toggle: the key `cot-theme`, holding the string `light` or `dark`. It is a UI
  preference, it is not derived from anything anyone pasted, and it never
  leaves the browser. It is written in one place, the toggle's script in
  `Nav.astro`, and read in one place, the inline replay script in `Base.astro`.

  The reason to write the rule this way rather than keeping it absolute: the
  promise that has value is that *your input is never stored*, and that one is
  still whole. "We store nothing at all" was a simpler sentence and it was
  costing a setting people reasonably expect. If a second key is ever proposed,
  the question to ask is whether it could be reconstructed from tool input. If
  it could, the answer is no.

  `npm run check` enforces this: it scans the built `dist/` for every storage
  API in both the chunks **and** the inlined HTML, and fails on any key other
  than `cot-theme`.
- **No third-party subresource.** No CDN script, no external stylesheet, no
  remote font, no analytics, no embedded iframe. Fonts are self-hosted and
  bundled. A third party that *loads on the page* sees the visitor's IP and the
  URL whether or not it is asked to, which is different from a request the
  visitor chose to make.
- **No form that can submit.** Every form has no `action`, every `<button>` in
  one is `type="button"`, and all three mounts (`workbench.ts`,
  `generator.ts`, `value-generator.ts`) call `preventDefault` on `submit`. This
  is not cosmetic: a form with no action submits a GET to the current URL, which
  writes the field values into the query string, the browser history and the
  host's access log.

### A tool may talk to a third party directly from the browser

This is **allowed** where a tool genuinely needs live data, because the request
goes from the visitor's browser to that third party and our server is not in the
path. A JWKS fetched from an issuer to verify a signature, or a registry queried
for a tag list, would be legitimate this way and impossible any other way.

It is a deliberate exception, not a default, and it comes with conditions:

1. **Never to our origin.** The moment it needs a proxy, a CORS shim or an API
   key kept server-side, it is a backend and the answer is no. If a third party
   cannot be called directly from a browser, the tool does not ship.
2. **Never send what the visitor pasted**, unless sending it *is* the tool's
   entire purpose and the page says so before they click. A validator that
   quietly posts the manifest somewhere is the thing this site exists to be an
   alternative to.
3. **The visitor starts it.** A distinct action, not on page load and not on
   every keystroke. Nothing fires while somebody is typing.
4. **Say so on the page, in the tool, before the request.** Name the host being
   contacted and what is sent. "Runs entirely in your browser" stops being true
   for that tool and the copy has to stop saying it.
5. **Work without it.** The request enriches an answer; it must not be the only
   path to one. It can fail, be blocked by CORS, or be offline, and the tool
   still has to return a verdict.

Every tool as of 2026-07-28 needs none of this, and the checks below are all
clean. A tool that takes the exception must say so in its row here.

**Build time is not the same thing and is not a loophole.**
`scripts/scrape-kafka-configdef.mjs` fetches kafka.apache.org, on the
developer's machine, before deploy. Its output is JSON compiled into a static
chunk, and the visitor's browser makes no request for it. Gathering a dataset
that way is the preferred answer whenever the data is not genuinely live: it
costs the visitor nothing and it cannot fail in production.

Two things this does **not** claim, because overclaiming is worse than the gap:

- The host keeps ordinary HTTP access logs, which record that a page was
  requested and from which IP. That is inherent to web hosting and covers URLs,
  never pasted content. It is the reason the form rule above matters.
- There are no outbound links to a parent product any more: the Nuvozy references were removed on 2026-07-29 and the closing band on every tool page is now a support ask. The only outbound link on the site is the payment link on the support page, and it is a plain `<a href>` for the reason below.
- A payment widget would be the one piece of third-party code here, and there is now none: the Stripe support feature was removed on 2026-07-29 because Stripe India is invite-only and business-only. If contributions are ever revisited, a HOSTED link is the only shape that keeps this guarantee whole. An embedded checkout puts a script from another origin and an outbound request into a shipped chunk, which is exactly what checks 1b and 3 exist to catch.
- The old note said the outbound link omitted `noreferrer`, so a visitor who
  clicks it sends the referring page URL. That is a user-initiated navigation
  and a deliberate decision recorded in HANDOFF.md, not a background call.

Verify it rather than trusting it. This is the whole check, and it should be run
against `dist/` before a deploy:

```bash
# 1. no storage API except the theme key.
#
# NOTE the HTML. The original version of this check looked only at
# dist/_astro/*.js and would have missed the theme toggle entirely, because
# Astro INLINES a small component script into the page rather than emitting a
# chunk for it. A sweep that greps only the chunks is not a sweep of the site.
# `npm run check` now does this automatically; this is the manual form.
grep -rhoE "(localStorage|sessionStorage)\.[a-zA-Z]+\([\"'][^\"']*" dist/ \
  --include=*.js --include=*.html | sort -u
# Expect exactly two lines, both naming cot-theme. Anything else is a failure.

grep -rlE "indexedDB|document\.cookie" dist/_astro/*.js dist/**/*.html

# 1b. any network API at all. Today this is empty. If it is ever not, every hit
# must be a tool that took the third-party exception above and documented it,
# and none of them may target our own origin: a relative URL, a leading slash,
# or cloudopstoolkit.com in a fetch is the failure this check exists to catch.
grep -rlE "fetch\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource" dist/_astro/*.js
grep -rhoE "fetch\(\s*[\"'\`][^\"'\`]*" dist/_astro/*.js   # inspect every target by hand

# 2. every script is same-origin. Expect only /_astro/ paths.
grep -rhoE '<script[^>]*src="[^"]*"' dist/ --include=*.html | grep -v '"/_astro/' 

# 3. no off-origin subresource and no preconnect. Expect no output.
grep -rhoE '<(script|link|img|iframe|source|video|audio|embed|object)[^>]*(src|href)="https?://[^"]*"' dist/ --include=*.html \
  | grep -v 'rel="canonical"'

# 4. no form can submit. Expect no output.
grep -rnoE '<form[^>]*>' dist/ --include=*.html | grep -E 'action=|method='
```

Checks 1 through 4 were all clean on 2026-07-28. `schema.org` and
`tailwindcss.com` do appear in the built output and are inert: the first is a
JSON-LD `@context` identifier, which is never requested, and the second is a
license comment in the CSS. Do not "fix" them.

## Layout

| File | Job |
|---|---|
| `findings.ts` | `Finding` / `Verdict` / `AnalysisResult` types, severity ordering, the card and verdict renderers, `buildExcerpt()`, markdown export |
| `workbench.ts` | Behaviour for the paste-and-check tools. Wired to `components/ToolWorkbench.astro` through `data-tool-*` attributes. `analyze` may be async |
| `generator.ts` | `mountFormGenerator`, shared by both generators, plus their per-tool wiring |
| `value-generator.ts` | `mountValueGenerator`, for tools that produce values from options rather than reading an input. Wired to `components/ValueGenerator.astro` |
| `diagram.ts` | `Diagram` types and `renderDiagram`: to-scale proportional bars for the tools whose output is really a shape. Flex boxes with percentage widths, no charting library |
| `yaml-lint.ts` | YAML parse verdict + line-based style rules + whitespace-only fixer |
| `json-lint.ts` | Hand-written strict JSON parser with positions and named mistakes |
| `hcl-lint.ts` | HCL delimiter/heredoc/string checking + a `terraform fmt` implementation |
| `hcl.ts` | Forgiving HCL2 parser producing blocks and literal attribute values |
| `kubernetes.ts` | Kubernetes object rules (deprecated APIs, pod security, RBAC, requests/limits) |
| `rbac.ts` | Resolves bindings to subjects and reports effective permissions plus the escalation paths. Different question from `kubernetes.ts`, which checks one Role in isolation |
| `netpol.ts` | NetworkPolicy resolution: policyTypes inference, the DNS trap, empty-versus-absent selectors, metadata-endpoint egress |
| `k8s-diff.ts` | Semantic diff of two manifest sets: matches objects by kind/namespace/name, lists by name, and ignores cluster-written and server-defaulted fields |
| `manifest-diff.ts` | `mountManifestDiff`, the two-pane shell for any comparison of two documents. Takes the comparison as a parameter, defaulting to `diffManifests`, so the Kafka config diff reuses it. Wired to `components/ManifestDiff.astro`, whose labels and button are props |
| `k8s-resources.ts` | Requests and limits summed across replicas, QoS classification, node fit, and the reserved-versus-burstable gap |
| `terraform.ts` | AWS / `azurerm` / `google` security and cost rules |
| `iam.ts` | IAM policy rules, shared by the IAM tool, the S3 analyzer, and Terraform heredoc policies. Exports the glob helpers the evaluator reuses |
| `iam-evaluate.ts` | Local evaluation of an authorisation decision: AWS's precedence order, condition operators, cross-account rules. Pure, and where the logic is tested |
| `policy-evaluator.ts` | `mountPolicyEvaluator`, the rendering half. Wired to `components/PolicyEvaluator.astro` |
| `s3-policy.ts` | S3 exposure assessment (read / write / list / control) and bucket-policy generation |
| `azure.ts` | Azure RBAC role definitions, resource IDs and storage SAS tokens. The claim carrying all three is that **NotActions is a subtraction, not a deny**: it removes permissions from one role definition, so a principal holding any other assignment still has the action. The wildcard matcher crosses segment boundaries, as Azure's does, because a matcher that stopped at the slash would miss every escalation check |
| `gcp.ts` | GCP IAM allow policies and service account keys. Two facts carry it: inheritance is additive down the resource hierarchy and a child cannot revoke it, so a resource's own policy cannot answer who can reach it; and `allAuthenticatedUsers` is any Google account in existence rather than an organisation. The key analyzer NEVER echoes private key material, because a tool that prints back what you pasted ends up in a screenshot |
| `github-actions.ts` | GitHub Actions workflows: the security holes and the bill, over one parser. The two findings that matter are remote code execution rather than untidiness, `pull_request_target` checking out the fork's code and untrusted event data interpolated into `run:`. Note that `on` parses as the YAML 1.1 boolean `true`, so reading `doc.on` alone finds no triggers at all. The rate table is dated and overridable, as `llm-budget.ts` is |
| `postgres.ts` | Connection pool sizing and reading an EXPLAIN plan. Both rest on one arithmetic fact each: `work_mem` is charged per SORT NODE rather than per connection, so the worst case is connections times work_mem times nodes; and a plan node's time is PER LOOP, so a node showing under a millisecond across two thousand loops is where the query went |
| `jq.ts` | A jq interpreter over a documented subset: tokenizer, parser and evaluator, with results modelled as a STREAM because that is what makes `.[]`, `select()` and `empty` behave correctly. Anything outside the subset is a reported error naming what was not understood, never a silent fallback, because a playground that skips a construct returns an answer that looks like jq's and is not |
| `otel-collector.ts` | OpenTelemetry Collector wiring. The claim carrying it is that a component you DECLARE does nothing until a pipeline references it, which is the Collector's largest silent failure: an unreferenced exporter validates, starts, logs nothing and drops everything. Connectors count as both an exporter and a receiver, which is what a naive per-kind check gets wrong |
| `email-auth.ts` | SPF, DKIM and DMARC records, against RFC 7208, RFC 6376 and RFC 7489. Three load-bearing rules: SPF's ten DNS lookup cap, where exceeding it is a permerror and a permerror means the record is IGNORED, so it stops authorising your own senders too; a DKIM `p=` that is empty, which RFC 6376 defines as a REVOCATION rather than a missing value; and DMARC `p=none`, which enforces nothing. The DKIM key size comes out of the DER via `parseSpki` in `x509.ts` rather than a second DER reader written to get one number. No DNS is resolved anywhere, so the lookup count is a documented FLOOR |
| `dns-records.ts` | A zone file or a dig answer section, read for the mistakes that are legal syntax. One parser serves both, because dig prints the master file format, and the difference that matters, whether a name is relative, falls out of whether it ends in a dot. The three subtleties are all in the PARSER rather than the rules: a line starting with whitespace inherits the previous owner, TTL and class arrive in either order and both are optional, and a name without a trailing dot gets the origin appended, which is the single most common zone file mistake and produces no error at any stage |
| `cors.ts` | Whether a browser will let a page read a cross-origin response, decided from the request shape and the response headers. The rule that matters is that `Allow-Origin: *` is rejected outright on a credentialed request, and that a preflight is triggered by the method, a header OR the content type, with `application/json` the usual cause |
| `rag-chunking.ts` | RAG chunk planning. The insight is that the STRIDE, size minus overlap, divides the corpus, so overlap multiplies the chunk count rather than adding to it: 512 with 128 of overlap costs a third more, not a quarter. Ships a dimension table, which is architecture and does not rot, and no price table, which would |
| `promql.ts` | PromQL: a real tokenizer and recursive-descent parser, then lint rules over the syntax tree. A parser rather than regexes because point 4 of the bar is never invent a finding, and a regex checker cannot tell `sum(rate(x[5m]))` from `rate(sum(x)[5m:])`, nor `rate(` in a string from a call |
| `prometheus-relabel.ts` | Prometheus relabel_config, traced rule by rule. The load-bearing detail is that Prometheus ANCHORS every regex as `^(?:...)# Tool engine

> Split out of the Nuvozy marketing site on 2026-07-27 into its own project.
> Tools now live at the root of this site (`/terraform-scanner/`), not under a
> `/tools/` prefix. See the [project README](../../../README.md) for the site
> as a whole.

Client-side developer tools. Every one runs
**entirely in the visitor's browser**: no fetch, no upload, no storage, nothing
to delete afterwards. That is not only a privacy stance, it is what makes the
tools safe to publish at all, because what they take (a Terraform file, an IAM
policy, a manifest containing a `Secret`) is exactly what nobody should paste
into a stranger's backend.

## The one rule

**These are validators first.** The verdict, with an exact line and column and
a plain-language cause, is the product. Security and cost analysis is a second
act that the visitor can filter away by severity.

This was got wrong once. The first version shipped as security scanners, and
the ask was "like a JSON validator: is this valid, what is malformed". If you
add a tool here, lead with validity.

## The invariant: after deploy, every tool is static and client side

**There is no backend, and nothing may ever call one.** This is the invariant the
whole site rests on, and it must hold for every tool added from here.

**The hard rule, no exceptions: a tool must never make a request to our own
server.** No API route, no data endpoint, no serverless function, no form post,
no "just fetch this JSON from our origin". The only thing the host is ever asked
for is the static assets the page already references: its HTML, its hashed
`/_astro/` chunks, the fonts and the sitemap. The server serves files and holds
nothing. Anything a tool needs must be **bundled into it at build time**, which
is what `src/data/` is for.

That rule is about ownership, not just privacy. A backend is a thing that can be
breached, subpoenaed, misconfigured, rate-limited or billed for, and the reason
these tools are safe to publish is that none of that exists. Adding one endpoint
retires the promise.

Also required, in anything that ships to a page:

- **No storage of anything you put in.** No `localStorage`, no
  `sessionStorage`, no `indexedDB`, no cookies for anything a visitor types,
  pastes, uploads or generates. Nothing to leak later and nothing to have to
  delete.

  There is exactly **one** exception, added on 2026-07-30 with the theme
  toggle: the key `cot-theme`, holding the string `light` or `dark`. It is a UI
  preference, it is not derived from anything anyone pasted, and it never
  leaves the browser. It is written in one place, the toggle's script in
  `Nav.astro`, and read in one place, the inline replay script in `Base.astro`.

  The reason to write the rule this way rather than keeping it absolute: the
  promise that has value is that *your input is never stored*, and that one is
  still whole. "We store nothing at all" was a simpler sentence and it was
  costing a setting people reasonably expect. If a second key is ever proposed,
  the question to ask is whether it could be reconstructed from tool input. If
  it could, the answer is no.

  `npm run check` enforces this: it scans the built `dist/` for every storage
  API in both the chunks **and** the inlined HTML, and fails on any key other
  than `cot-theme`.
- **No third-party subresource.** No CDN script, no external stylesheet, no
  remote font, no analytics, no embedded iframe. Fonts are self-hosted and
  bundled. A third party that *loads on the page* sees the visitor's IP and the
  URL whether or not it is asked to, which is different from a request the
  visitor chose to make.
- **No form that can submit.** Every form has no `action`, every `<button>` in
  one is `type="button"`, and all three mounts (`workbench.ts`,
  `generator.ts`, `value-generator.ts`) call `preventDefault` on `submit`. This
  is not cosmetic: a form with no action submits a GET to the current URL, which
  writes the field values into the query string, the browser history and the
  host's access log.

### A tool may talk to a third party directly from the browser

This is **allowed** where a tool genuinely needs live data, because the request
goes from the visitor's browser to that third party and our server is not in the
path. A JWKS fetched from an issuer to verify a signature, or a registry queried
for a tag list, would be legitimate this way and impossible any other way.

It is a deliberate exception, not a default, and it comes with conditions:

1. **Never to our origin.** The moment it needs a proxy, a CORS shim or an API
   key kept server-side, it is a backend and the answer is no. If a third party
   cannot be called directly from a browser, the tool does not ship.
2. **Never send what the visitor pasted**, unless sending it *is* the tool's
   entire purpose and the page says so before they click. A validator that
   quietly posts the manifest somewhere is the thing this site exists to be an
   alternative to.
3. **The visitor starts it.** A distinct action, not on page load and not on
   every keystroke. Nothing fires while somebody is typing.
4. **Say so on the page, in the tool, before the request.** Name the host being
   contacted and what is sent. "Runs entirely in your browser" stops being true
   for that tool and the copy has to stop saying it.
5. **Work without it.** The request enriches an answer; it must not be the only
   path to one. It can fail, be blocked by CORS, or be offline, and the tool
   still has to return a verdict.

Every tool as of 2026-07-28 needs none of this, and the checks below are all
clean. A tool that takes the exception must say so in its row here.

**Build time is not the same thing and is not a loophole.**
`scripts/scrape-kafka-configdef.mjs` fetches kafka.apache.org, on the
developer's machine, before deploy. Its output is JSON compiled into a static
chunk, and the visitor's browser makes no request for it. Gathering a dataset
that way is the preferred answer whenever the data is not genuinely live: it
costs the visitor nothing and it cannot fail in production.

Two things this does **not** claim, because overclaiming is worse than the gap:

- The host keeps ordinary HTTP access logs, which record that a page was
  requested and from which IP. That is inherent to web hosting and covers URLs,
  never pasted content. It is the reason the form rule above matters.
- There are no outbound links to a parent product any more: the Nuvozy references were removed on 2026-07-29 and the closing band on every tool page is now a support ask. The only outbound link on the site is the payment link on the support page, and it is a plain `<a href>` for the reason below.
- A payment widget would be the one piece of third-party code here, and there is now none: the Stripe support feature was removed on 2026-07-29 because Stripe India is invite-only and business-only. If contributions are ever revisited, a HOSTED link is the only shape that keeps this guarantee whole. An embedded checkout puts a script from another origin and an outbound request into a shipped chunk, which is exactly what checks 1b and 3 exist to catch.
- The old note said the outbound link omitted `noreferrer`, so a visitor who
  clicks it sends the referring page URL. That is a user-initiated navigation
  and a deliberate decision recorded in HANDOFF.md, not a background call.

Verify it rather than trusting it. This is the whole check, and it should be run
against `dist/` before a deploy:

```bash
# 1. no storage API except the theme key.
#
# NOTE the HTML. The original version of this check looked only at
# dist/_astro/*.js and would have missed the theme toggle entirely, because
# Astro INLINES a small component script into the page rather than emitting a
# chunk for it. A sweep that greps only the chunks is not a sweep of the site.
# `npm run check` now does this automatically; this is the manual form.
grep -rhoE "(localStorage|sessionStorage)\.[a-zA-Z]+\([\"'][^\"']*" dist/ \
  --include=*.js --include=*.html | sort -u
# Expect exactly two lines, both naming cot-theme. Anything else is a failure.

grep -rlE "indexedDB|document\.cookie" dist/_astro/*.js dist/**/*.html

# 1b. any network API at all. Today this is empty. If it is ever not, every hit
# must be a tool that took the third-party exception above and documented it,
# and none of them may target our own origin: a relative URL, a leading slash,
# or cloudopstoolkit.com in a fetch is the failure this check exists to catch.
grep -rlE "fetch\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource" dist/_astro/*.js
grep -rhoE "fetch\(\s*[\"'\`][^\"'\`]*" dist/_astro/*.js   # inspect every target by hand

# 2. every script is same-origin. Expect only /_astro/ paths.
grep -rhoE '<script[^>]*src="[^"]*"' dist/ --include=*.html | grep -v '"/_astro/' 

# 3. no off-origin subresource and no preconnect. Expect no output.
grep -rhoE '<(script|link|img|iframe|source|video|audio|embed|object)[^>]*(src|href)="https?://[^"]*"' dist/ --include=*.html \
  | grep -v 'rel="canonical"'

# 4. no form can submit. Expect no output.
grep -rnoE '<form[^>]*>' dist/ --include=*.html | grep -E 'action=|method='
```

Checks 1 through 4 were all clean on 2026-07-28. `schema.org` and
`tailwindcss.com` do appear in the built output and are inert: the first is a
JSON-LD `@context` identifier, which is never requested, and the second is a
license comment in the CSS. Do not "fix" them.

## Layout

| File | Job |
|---|---|
| `findings.ts` | `Finding` / `Verdict` / `AnalysisResult` types, severity ordering, the card and verdict renderers, `buildExcerpt()`, markdown export |
| `workbench.ts` | Behaviour for the paste-and-check tools. Wired to `components/ToolWorkbench.astro` through `data-tool-*` attributes. `analyze` may be async |
| `generator.ts` | `mountFormGenerator`, shared by both generators, plus their per-tool wiring |
| `value-generator.ts` | `mountValueGenerator`, for tools that produce values from options rather than reading an input. Wired to `components/ValueGenerator.astro` |
| `diagram.ts` | `Diagram` types and `renderDiagram`: to-scale proportional bars for the tools whose output is really a shape. Flex boxes with percentage widths, no charting library |
| `yaml-lint.ts` | YAML parse verdict + line-based style rules + whitespace-only fixer |
| `json-lint.ts` | Hand-written strict JSON parser with positions and named mistakes |
| `hcl-lint.ts` | HCL delimiter/heredoc/string checking + a `terraform fmt` implementation |
| `hcl.ts` | Forgiving HCL2 parser producing blocks and literal attribute values |
| `kubernetes.ts` | Kubernetes object rules (deprecated APIs, pod security, RBAC, requests/limits) |
| `rbac.ts` | Resolves bindings to subjects and reports effective permissions plus the escalation paths. Different question from `kubernetes.ts`, which checks one Role in isolation |
| `netpol.ts` | NetworkPolicy resolution: policyTypes inference, the DNS trap, empty-versus-absent selectors, metadata-endpoint egress |
| `k8s-diff.ts` | Semantic diff of two manifest sets: matches objects by kind/namespace/name, lists by name, and ignores cluster-written and server-defaulted fields |
| `manifest-diff.ts` | `mountManifestDiff`, the two-pane shell for any comparison of two documents. Takes the comparison as a parameter, defaulting to `diffManifests`, so the Kafka config diff reuses it. Wired to `components/ManifestDiff.astro`, whose labels and button are props |
| `k8s-resources.ts` | Requests and limits summed across replicas, QoS classification, node fit, and the reserved-versus-burstable gap |
| `terraform.ts` | AWS / `azurerm` / `google` security and cost rules |
| `iam.ts` | IAM policy rules, shared by the IAM tool, the S3 analyzer, and Terraform heredoc policies. Exports the glob helpers the evaluator reuses |
| `iam-evaluate.ts` | Local evaluation of an authorisation decision: AWS's precedence order, condition operators, cross-account rules. Pure, and where the logic is tested |
| `policy-evaluator.ts` | `mountPolicyEvaluator`, the rendering half. Wired to `components/PolicyEvaluator.astro` |
| `s3-policy.ts` | S3 exposure assessment (read / write / list / control) and bucket-policy generation |
, which is why a rule written as a substring search silently drops every target. Implements all eleven actions, FNV-1a 64 for hashmod, and the `__` discard that happens after relabeling finishes |
| `llm-tokens.ts` | Exact token counting with a real BPE vocabulary, loaded as a DYNAMIC import so it is fetched on the Count press and never on page load. This reverses the 2026-07-30 decision against a token counter: the size objection was correct and the answer was delivery, not arithmetic. Measured, cl100k_base is 352 kB brotli and o200k_base is 866 kB, against 1,624 kB for the WASM build usually recommended |
| `llm-vram.ts` | VRAM for local LLM inference: weights at a real bits-per-weight figure, plus the KV cache sized from KV heads rather than attention heads. Carries an architecture table, which is safe to bundle where a price table is not, because a shipped model's layer count never changes |
| `llm-hardware.ts` | Local inference across four pages: what fits on a device, and how fast it runs. Supersedes nothing, and shares its datasets with `llm-vram.ts` rather than restating them. The KV cache is a LIST of layer classes rather than one formula, because a 2026 model mixes kinds of layer: Qwen3-Next runs standard attention on one layer in four and linear attention on the rest, Nemotron 3 states a Mamba and attention pattern per layer, and Gemma 4 gives its global layers a different head count from its sliding ones, so a single `2 x layers x kv_heads x head_dim` is wrong by a different factor for each. Latent-attention models are named as out of scope rather than estimated, because the standard formula reads DeepSeek V3 several times too large. All three datasets are generated by scripts and cite the URL each row was read from |
| `arn.ts` | ARN parsing, field validation and plain-language explanation |
| `k8s-generate.ts` | Spec → manifest YAML, plus the caveat notes shown beside it |
| `k8s-secret.ts` | Secret decoding, with recognition of what a decoded value appears to be |
| `k8s-quantity.ts` | Kubernetes quantity parsing and conversion. Exact: a sign, a bigint of digits and a decimal scale, so `1Ei` is the real byte count rather than the nearest double |
| `k8s-split.ts` | Splits a multi-document bundle textually, so comments and anchors survive, then reports duplicate objects and apply order |
| `env-configmap.ts` | dotenv parsing, credential separation, and the ConfigMap/Secret emission. Every value is quoted because both are `map[string]string` |
| `docker-run.ts` | Shell tokeniser, `docker run` flag table, and the translation to a Deployment plus Service. Names the flags with no equivalent |
| `k8s-deprecations.ts` | The API removal table through 1.32, plus the field, annotation and node-label changes that an `apiVersion` bump does not fix |
| `x509.ts` | A deliberately small ASN.1 DER reader: validity period, subject and issuer CN, subject O. No signature verification, no chain, no revocation |
| `kubeconfig.ts` | Contexts, clusters and users, with certificate expiry and RBAC groups read out of the certificates themselves |
| `spec-form.ts` | Form schema types plus the FormData and YAML helpers every generator was otherwise reimplementing. Rendered by `components/SpecForm.astro` |
| `k8s-cronjob.ts` | CronJob spec, generation and notes. The starting-deadline cliff, the UTC default and the 52 character name limit |
| `k8s-netpol-generate.ts` | NetworkPolicy generation. DNS on by default, metadata endpoint excluded, and an explicit AND/OR choice |
| `k8s-rbac-generate.ts` | Role and binding generation, checked by `rbac.ts` so an escalating verb reports its own escalation path |
| `k8s-pdb.ts` | PodDisruptionBudget generation plus `requiredAvailable`, which decides whether the budget can ever be satisfied |
| `cidr.ts` | IPv4 CIDR maths, cloud address-range rules, and overlap detection |
| `cron.ts` | Cron parsing, plain-English description and next-run calculation in UTC |
| `dockerfile.ts` | Dockerfile parsing, build stages, and the rules about what the built image does |
| `csp.ts` | Content-Security-Policy parsing and evaluation, including which directives fall back to `default-src` |
| `jwt.ts` | JWT decoding, claim inspection and the time-claim checks. Never verifies a signature |
| `hash.ts` | MD5 (bundled) plus the WebCrypto SHA family, and what each is safe for |
| `uuid.ts` | UUID v4 and v7 generation, formats, and the v7 timestamp readback |
| `compose.ts` | Compose to Kubernetes. `depends_on` does not order pod startup, a bind mount has no equivalent, and Compose `command` maps to Kubernetes `args` |
| `gateway-api.ts` | Ingress to Gateway API, and the annotation table. The value is naming the annotations that silently stop working after the migration |
| `k8s-topology.ts` | The object graph across a bundle, and the references that lead nowhere. Severity ranks by how long the failure takes to notice |
| `k8s-patch.ts` | The three `kubectl patch` algorithms plus the merge-key table, which only covers built-in kinds. An off-table path is reported, never guessed |
| `jsonpath.ts` | kubectl's JSONPath dialect, a port of `k8s.io/client-go/util/jsonpath` rather than a JSONPath engine. The bracket-key rule, the filter grammar and the Go printer are where it differs from every generic implementation |
| `kafka-properties.ts` | Java `.properties` parsing, which is what every Kafka config is. Multi-line continuations, `:` and whitespace separators, escapes, duplicate keys and the BOM. Seven Kafka tools read through this rather than each splitting on `=` |
| `kafka-configdef.ts` | Reads the versioned ConfigDef dataset in `src/data/kafka-configdef/`: what a setting's type, default and valid values are **in a given version**, when they changed, and when the setting arrived or stopped existing. Holds no data itself, so a page imports only the kind it needs |
| `kafka-connect-generate.ts` | Kafka Connect connector configs, SMT chains and MirrorMaker 2. Connector configs are JSON posted to the REST API rather than properties files, which is why they are separate from the client generators |
| `kafka-ops.ts` | Operational artefacts that are neither a client properties file nor a connector JSON: reassignment JSON, Strimzi custom resources, the mTLS keytool workflow, Schema Registry, and the exactly-once config set |
| `kafka-calc.ts` | The four calculators `kafka-sizing.ts` does not answer: producer batching against buffer.memory, segment and index rolling, rebalance duration, and cost at the visitor's own rates. Deliberately **not** throughput or replication traffic, which `computeCluster` already computes |
| `kafka-configdef-explore.ts` | Two reference views over the versioned ConfigDef dataset: one setting in one release with its whole change history, and every default in one release with the ones that moved marked |
| `kafka-inspect.ts` | Four inspections: OAUTHBEARER token claims and refresh arithmetic, record headers and their wire cost, topic regex subscription against Java's semantics, and ACL bindings as a matrix |
| `kafka-validate.ts` | A Connect connector config against the framework keys only, since plugin settings need the plugin, and a consumer group id against Java's `String.hashCode` to find its coordinator partition |
| `kafka-assign.ts` | Partition replicas and leadership across brokers from a reassignment JSON or a `--describe` paste, and Kafka's three built-in consumer assignors implemented rather than approximated |
| `kafka-migrate.ts` | Taking a `server.properties` somewhere else: to KRaft, to Strimzi resources, and a KRaft Docker Compose file. All three name what has no equivalent instead of dropping it |
| `kafka-convert.ts` | Five small exact Kafka conversions: duration and size units with the unit each setting actually takes, record timestamps, `.properties` to YAML, and the Streams internal topic name formula |
| `kafka-config-generate.ts` | Nine Kafka config generators, over one shared security block. Emits a config provider reference and never a credential, and each generator runs its own output through the matching linter on this site |
| `kafka-sizing.ts` | Disk, partition count, broker count and consumer lag arithmetic, with the four spec schemas and reports over it. One module and four pages where the roadmap had eight, because most of the eight were the same three multiplications asked from different directions |
| `kafka-crc.ts` | CRC32C and CRC32, plus recognising a record batch header. Pure arithmetic with no dependency on the findings types, which is what lets the harness check it against RFC 3720 vectors and a bitwise oracle |
| `kafka-crc-analyze.ts` | The workbench half of the CRC tool. Verifies a batch's stored checksum rather than only recalculating one, and when it disagrees, names which of the three mistakes produced the number somebody already has |
| `kafka-jaas.ts` | `sasl.jaas.config` parsed, checked and explained without printing the password. Hand-written parser because an option value is quoted and a real password contains spaces, `=`, quotes and semicolons |
| `kafka-config-upgrade.ts` | What breaks when a Kafka config moves between versions. The value is not finding the differences, it is being right about the consequence: a client ignores an unknown config, a broker ignores it too except for ZooKeeper mode, and a topic config is rejected outright |
| `kafka-config-diff.ts` | Two Kafka configs compared as configuration, not as text. `acks=-1` equals `all`, and a removed line is a fallback to a default that moved in 3.0 |
| `confluent-wire.ts` | The five bytes in front of a Schema Registry payload: magic byte, big-endian schema id, and the protobuf message-index array that moves the payload offset |
| `kafka-partitioner.ts` | murmur2 with seed `0x9747b28c` over the UTF-8 key bytes, masked and taken modulo the partition count, exactly as the Java client does. librdkafka does not, which is the finding |
| `kafka-topic-name.ts` | Topic and group name rules. The limit is 249 rather than 255, and `.` against `_` collides in metric names |
| `kafka-replication.ts` | `replication.factor`, `min.insync.replicas` and `acks` read together, which is the only way any of the three means anything |
| `kafka-producer-lint.ts` | Producer config rules. What stops the client starting, and what silently reorders or loses a record |
| `kafka-consumer-lint.ts` | Consumer config rules. The rebalance budget, and the auto-commit that gives at-most-once by accident |
| `base64.ts` | Base64 both directions, with the direction detected. UTF-8 handled properly, which is what `btoa` and `atob` get wrong |
| `timestamp.ts` | Unix timestamp conversion. The real problem is units: a bare number could be seconds, milliseconds, microseconds or nanoseconds |
| `json-tools.ts` | Generic JSON validation and formatting, over `json-lint.ts`. That parser was written for the IAM tool and is reused unchanged |
| `yaml-tools.ts` | Generic YAML validation and YAML/JSON conversion. The Kubernetes validator is this plus the Kubernetes rules |
| `cidr-plan.ts` | A VPC CIDR turned into a subnet plan. `cidr.ts` answers what is in a block; this answers what comes next |
| `cron-generate.ts` | Building a cron expression from a form. Separate from the explainer because the two are used at different moments |
| `image-ref.ts` | Image reference parsing and Docker normalisation. `myhost/app` is a Hub namespace, `myhost.com/app` is a host |
| `tls-decode.ts` | A certificate, a chain, or a whole `kubernetes.io/tls` Secret, decoded without sending any of it anywhere |
| `sa-token.ts` | ServiceAccount token decoding. A generic JWT decoder prints the claims but not the part that decides what the token can do |
| `k8s-names.ts` | The per-kind naming rules, five rules wearing one costume, plus the lower limits controllers impose |
| `k8s-qos.ts` | Which QoS class the kubelet will assign, derived from every container's requests and limits |
| `k8s-capacity.ts` | Node capacity and how many pods actually fit. Two pages, one library, both arithmetic |
| `k8s-scheduling.ts` | Selector matching and taint/toleration evaluation: the two "why did nothing happen" questions |
| `k8s-service.ts` | Does this Service reach any pods? A selector matching nothing is accepted and has no endpoints |
| `k8s-timing.ts` | Probe, rollout and shutdown timing, which is arithmetic across five fields and mixed units |
| `tool-search.ts` | Find a tool by typing. Currently unreachable: see the open decision in HANDOFF.md |
| `k8s-workload-generate.ts` | Deployment and StatefulSet generators. One file because they share the pod template |
| `k8s-service-generate.ts` | Service generator. Six lines that decide whether traffic arrives at all |
| `k8s-ingress-generate.ts` | Ingress generator. Most of the behaviour lives outside the spec, in the IngressClass and the controller |
| `k8s-hpa.ts` | HPA generator. A dozen lines, most of them a percentage of something the object never names |
| `k8s-probe.ts` | Probe generator. Five numbers per probe, three probes per container, and the units differ per field |
| `k8s-pvc.ts` | PVC generator. Almost everything that decides whether it works lives on the StorageClass |
| `k8s-quota.ts` | ResourceQuota *and* LimitRange generator, because shipping one without the other is the failure it prevents |
| `k8s-security-context.ts` | securityContext generation, which is two different objects that look like one |
| `image-pull-secret.ts` | imagePullSecret generator. Small, and every part of it fails silently when wrong |
| `argocd-app.ts` | Argo CD Application generator. Four of its defaults are the opposite of what people assume |
| `flux-helmrelease.ts` | Flux HelmRelease generator. Emits two objects, because a HelmRelease without a source does nothing |
| `helm-chart.ts` | Helm chart scaffold generator. A chart is a directory, so it emits one document with a header per file |
| `cert-manager.ts` | cert-manager Certificate generator. Fifteen lines, and none of the ways it fails are visible in them |
| `avro-schema.ts` | The Avro schema model: parsing with a path to every fault, name and namespace resolution, default validation, the parsing canonical form and the CRC-64-AVRO fingerprint, plus the lint rules for what Avro accepts and still breaks. Hand-written rather than `avsc`, for the reasons in the file header |
| `avro-binary.ts` | The Avro binary encoding and the Avro JSON encoding, both directions. Built around the fact that Avro binary carries no type information, so the wrong schema decodes rather than failing and the leftover byte count is the only signal there is |
| `avro-compat.ts` | Avro's reader and writer resolution, Confluent's compatibility levels over it, and the structural diff. Two jobs in one module because both are "these two schemas, compared", and the tools that use them cross-link |
| `avro-analyze.ts` | The workbench half of the Avro tools: the schema validator, the compatibility checker, the diff, the binary decoder and the JSON converter. Same split as `kafka-crc.ts` and `kafka-crc-analyze.ts` |
| `avro-generate.ts` | The three Avro tools that produce rather than judge: a schema inferred from samples, a schema converted from JSON Schema, and sample data from a schema. Every guess is reported with its path, because JSON carries none of what a schema needs |
| `kafka-cli-build.ts` | One command builder for kcat, `kafka-topics.sh`, `kafka-consumer-groups.sh` and `kafka-configs.sh`. The point of it is that kcat is a librdkafka client, so there is no `sasl.jaas.config` and no truststore, and half a working `client.properties` transfers while half is silently ignored |
| `protobuf-wire.ts` | The protobuf wire format. Built around the fact that protobuf is *partially* self-describing: the tag carries a field number and a wire type, so a payload decodes with no schema, while wire type 2 is shared by string, bytes, embedded message and packed repeated, so every reading is returned rather than one being guessed |
| `protobuf-schema.ts` | The `.proto` model: tokenizer, parser, protoc's `LookupSymbol` name resolution, and the rules protoc refuses to compile. Hand-written rather than `protobufjs`, for the reasons in the file header, and its accept-or-reject decisions are checked against the real compiler in the harness |
| `protobuf-json.ts` | The canonical proto3 JSON mapping and the schema-guided wire decode under it. This is the module that decided `protobufjs` was not worth installing: it has no canonical mapping at all, and the mapping is the whole product |
| `protobuf-to-avro.ts` | `.proto` to an Avro schema, and an honest account of what does not survive: `uint64` has no Avro type, Avro enums have no numbers so a sparse enum renumbers, and proto3 has no presence to map onto a nullable union. Checks its own output with `parseAvroSchema` |
| `protobuf-analyze.ts` | The workbench half of the protobuf tools: the binary decoder, the JSON converter and the Avro converter. Same split as `avro-analyze.ts` over `avro-schema.ts` |
| `diagram-graph.ts` | The layered left-to-right graph layout, in house rather than `elkjs`. Sugiyama's method properly: break cycles, assign layers by longest path, insert virtual nodes on long edges, reduce crossings by median sweeps. Deterministic throughout, which is what lets the harness pin orderings |
| `kafka-streams-topology.ts` | The `Topology#describe()` format, parsed and drawn. Built around the fact that the sub-topology count is the number of round trips through the broker, and the description states it only as a heading |
| `kafka-connect-pipeline.ts` | A connector config as the pipeline it actually is. A source runs transforms before the converter and a sink runs them after, so an SMT chain does not transplant between the two, and the chain order is the `transforms` list rather than the order of the blocks in the file |
| `kafka-visualize.ts` | The workbench half of the two graph tools. Same split as `avro-analyze.ts` over `avro-schema.ts` |
| `ksqldb-query.ts` | The ksqlDB statement builder. A builder rather than a linter because nearly every ksqlDB mistake is a rule with no SQL equivalent, so producing a statement that already obeys them beats checking one that does not |
| `kafka-smt-predicate.ts` | Connect SMT predicates evaluated against a described record. Exists because `negate` inverts the gate rather than the predicate, which reads backwards in English, and because `TopicNameMatches` is a Java full match |
| `go-template.ts` | Go `text/template` plus about forty Sprig functions, for Helm templates. A SUBSET, and anything unimplemented is named at the line it appeared rather than dropped, because an engine that silently skips a construct produces output that looks complete and is wrong |
| `kustomize.ts` | `kustomize build` for the overlay features feasible without a filesystem. Transformer ordering is the point: patches, then names, then labels, then images. Anything needing a path or a network is named and skipped |
| `helm-validate.ts` | A chart's Chart.yaml, values and values.schema.json checked against each other. Deliberately does not render templates, and says so in a finding |
| `k8s-overlay.ts` | The workbench half of the four overlay and templating tools. Same split as `avro-analyze.ts` over `avro-schema.ts` |
| `k8s-cluster.ts` | Five small Kubernetes tools sharing a file the way `kafka-convert.ts` does: node affinity, cluster CIDR planning, cost at the visitor's own rates, Secret encoding and the apiVersion checker |
| `kafka-compression.ts` | Codec ratios measured on the visitor's own bytes, because ratio depends almost entirely on the data. Measures a batch rather than a record, since that is what Kafka compresses. Reports zstd as unmeasurable rather than estimating it |
| `redis-slot.ts` | Redis Cluster hash slots: CRC16/XMODEM masked to 16,384, plus the hash tag rules. Transcribed from keyHashSlot, including the three ways a tag silently does nothing. Differentially tested against `cluster-key-slot`, which disagrees on one case (`{}` followed by a later `}`) where it, not this, is wrong |
| `resp.ts` | RESP2 and RESP3, decode and encode. Strict about a bare LF and about a bulk length that disagrees with the data, because those are what a real capture gets wrong and what a real client rejects. Works on bytes throughout, since a bulk length counts bytes |
| `redis-glob.ts` | A direct port of Redis's `stringmatchlen`, not a regex translation and not minimatch. Carries the `skipLongerMatches` memo from the C, without which a pattern like `a*a*a*b` is exponential and hangs the page |
| `redis-units.ts` | redis.conf memory suffixes, where `k` is 1000 and `kb` is 1024, plus TTL conversion and the -1 and -2 sentinels that are replies rather than durations |
| `redis-connection.ts` | Redis connection URLs, where the path is a database index rather than a path, and stream IDs, where the first half is a millisecond timestamp |
| `redis-analyze.ts` | The seam between those five and the workbench for the ten Redis pages. Holds the judgement about what counts as a finding: an inert hash tag is one, a key with no braces is not |
| `redis-conf.ts` | redis.conf parsing plus the directive metadata around it. Handles the three things a whitespace split gets wrong: quoted values, directives that accumulate rather than replace, and a duplicated scalar where only the last one counts. Also carries the notify-keyspace-events flags, where `A` selects no channel and excludes `n` and `m` |
| `redis-acl.ts` | ACL rules, applied strictly left to right the way Redis does, so `-@dangerous +@all` is correctly reported as granting everything. Audits for the mistakes that widen a rule set silently: order, nopass, cleartext passwords, and commands granted with no key pattern |
| `redis-info.ts` | INFO, SLOWLOG and the derived numbers INFO does not print: hit ratio, memory against maxmemory, and whether the fragmentation ratio is below 1, which means swapping. The SLOWLOG parser reads by value type rather than indentation, because redis-cli nests the command array and puts two markers on one physical line |
| `redis-cluster.ts` | CLUSTER NODES parsing and slot coverage. `myself` is a flag rather than a role, and bracketed slots are migrating rather than owned, so counting them as coverage would hide a stuck resharding behind a healthy result |
| `redis-ops-analyze.ts` | The seam between those four and the workbench for the second batch of ten Redis pages |
| `redis-memory.ts` | The Redis memory model: jemalloc size classes, sds headers, and which encoding a collection lands in for a given version and set of thresholds. Every output is a RANGE, because the exact figure depends on allocator behaviour and on data no estimate can see |
| `redis-capacity.ts` | The thirteen capacity calculators, all reading through that model. Uniform `key: value` input, and every one carries the caveat that the answer is an estimate and MEMORY USAGE on a real key is the ground truth |
| `redis-generate.ts` | The ten Redis config generators. One emitter, because the alternative is ten copies of the same quoting logic drifting apart. No generator ever writes a credential into its output |
| `redis-inspect.ts` | Five analyzers over redis-cli output: MEMORY STATS, --bigkeys, CLIENT LIST, LATENCY and a keyspace prefix breakdown. The shared job is saying which number matters, because it is rarely the biggest one: a fragmentation ratio BELOW 1.0 means swapping |
| `redis-command-build.ts` | Five builders and checkers for commands whose options fail silently: SET clearing a TTL, ZRANGE REV swapping its own argument order, SCAN's COUNT being a hint, key naming, and cluster slot rules |
| `mcp-config.ts` | The MCP server config generator and validator. Everything checked is a property of the config text: a relative command resolved against a working directory that is not the config's folder, `npx` waiting on a prompt with no terminal, `docker` without `-i`, and the wrong servers key producing an empty list rather than an error. A credential pasted in is never written into the generated output |
| `mcp-protocol.ts` | The wire protocol: one JSON-RPC message, a whole stdio session, and the initialize handshake. Carries the three rules where MCP is stricter than base JSON-RPC (a null id is forbidden, batching was removed in 2025-06-18, ids are unique for the session rather than among open requests) and the method direction table, since `sampling/createMessage` and `roots/list` travel server to client |
| `mcp-schema.ts` | Tool `inputSchema` validation, tool definition linting, and RFC 6570 resource URI templates. The expander implements levels 1 to 4 and is checked against the specification's own example table, including the four rows where an empty value behaves differently from a missing one |
| `mcp-poison.ts` | Tool poisoning, which is OWASP MCP03: a server writing instructions into its own metadata, where the model reads them as instructions and the client shows the tool name only. Walks EVERY model-visible field rather than the description, because a payload in a parameter default is invisible in every client interface there is. Reads the tool list through `readToolList` exported from `mcp-schema.ts`, so the linter and the scanner cannot disagree about what a tool list is, and fingerprints each definition with `fnv1a64` imported from `prometheus-relabel.ts` rather than a second hash. Separator normalisation is length preserving on purpose: tool names are snake_case, so matching prose patterns against the raw text missed `delete_user` entirely, and collapsing runs would move every offset after them and quote the wrong window as evidence |
| `mcp-result.ts` | Tool results, and the contract that only one side is obliged to keep: a declared `outputSchema` is a MUST for the server and a SHOULD for the client, so a server drifting from its own schema produces no error anywhere. Carries a JSON Schema instance validator, because nothing else here had one, deliberately a SUBSET and it says which keywords rather than implying completeness: a schema using a combinator gets an explicit "not checked" finding instead of a quiet pass. Also holds the two rules that fail silently, the compatibility text block that must carry the SAME data rather than prose, and `isError` against a JSON-RPC error, which decides whether the model ever learns why a call failed |
| `json-schema.ts` | A JSON Schema instance validator, alone, with no imports. Extracted from `mcp-result.ts` on 2026-08-20 for the same reason `fnv.ts` was extracted from `prometheus-relabel.ts`: three planned batches need it and none of them is about MCP. Deliberately a SUBSET that NAMES what it skips, so a schema using a combinator gets an explicit "not checked" finding instead of a quiet pass, because no violations from a validator that ignored half the schema is the wrong kind of reassurance. `mcp-result.ts` re-exports every name, so they still resolve where a reader of that module looks for them |
| `fnv.ts` | FNV-1a 64-bit, alone, with no imports. It lived in `prometheus-relabel.ts` until 2026-08-18, which made every module that wanted a hash import a YAML parser behind it. Production hid that, because the bundler shakes the unused half out and the chunk stays small; the dev server does not bundle, so the tool poisoning scanner pulled js-yaml through the dependency optimizer on first load and, while that resolution was pending, the page's whole module graph failed and every button on it was inert with nothing logged. A shared helper inside a heavyweight module is a dependency edge that only exists at runtime, and only in dev |
| `mcp-http.ts` | MCP over HTTP, both halves of it. The OAuth side is RFC 8707 audience binding: without `resource` the token is bound to nothing and every server it is presented to accepts it, which is the one thing the specification calls out as forbidden. The transport side exists because "MCP over HTTP" names two different protocols, and a client on one with a server on the other fails as a 404 or a hang rather than a version error |
| `mcp-scaffold.ts` | Generates a first MCP server in TypeScript or Python. Everything it does is one of the four ways a server that starts correctly still does nothing: stdout used as anything but the transport, an empty capabilities object producing an empty tool list, a description written as a summary rather than an interface, and an HTTP server on 0.0.0.0 with no Origin check. It is a skeleton and not a project: no manifest, no build config, no pinned SDK version, and the import paths move between major versions |
| `llm-wire.ts` | SSE stream decoding, tool definition conversion between the Anthropic, OpenAI and MCP shapes, and the strict-mode JSON Schema check. The SSE decoder's real job is reassembling tool arguments from `input_json_delta` fragments, which are meaningless individually |
| `chat-template.ts` | Renders messages into the string the model actually sees, for ChatML, Llama 3, Llama 2, Mistral and Gemma. All three rules it enforces are silent failures: a doubled BOS when the template emits one and the tokenizer adds another, a system message in a format that has no system role, and Gemma naming the model's turns `model` rather than `assistant`. Counts characters rather than tokens on purpose, because the token count belongs to the tokenizer you are about to use |
| `llm-rate-limit-headers.ts` | Decodes Anthropic and OpenAI rate limit headers. The two facts it exists for are that any bucket reaching zero rejects the request, so the request count is almost never the binding one, and that the reset field is a different TYPE per provider: an absolute RFC 3339 timestamp against a relative duration such as `1m30s`. Neither wrong parse throws, so one path waits forever and the other retries straight into another 429 |
| `llm-budget.ts` | Context window, prompt cache break-even, cost and rate limits. Holds the only price table on the site; it carries the date it was checked, and every calculator takes your own rates as an override. The cache minimum is deliberately stored per model because it is NOT monotonic by generation: 512 tokens on the newest and 4096 on some older ones |
| `vector-db.ts` | Vector collection sizing. The link accounting follows hnswlib's own element layout rather than a rule of thumb: `2M*4+4` bytes at layer zero, `M*4+4` per upper layer, and the expected upper layer count is `1/(M-1)` because the level distribution is geometric with parameter `1/ln(M)`. That matters because the graph does NOT shrink with the vectors, so quantisation saves far less than its headline ratio, and binary keeps the float32 copies for rescoring on top |
| `agent-loop.ts` | What a tool-calling agent costs, which is quadratic in the turn count: `T*fixed + increment*T*(T-1)/2`. Caching does not change the shape, it divides the dominant coefficient by ten. The TTL case is modelled honestly rather than optimistically: when the gap between turns exceeds the cache lifetime, every request writes its whole prefix at the premium and reads none of it back, so the tool reports a HIGHER price than not caching rather than quoting the cached one alongside a warning that it never hits |
| `fine-tuning.ts` | A fine-tune priced against the thing it replaces, which is a few-shot prompt that CACHES. That single choice flips the answer on most realistic inputs, so it is an input rather than an assumption. Fine-tuning inference rates are deliberately not bundled: they move faster than base rates and a wrong one here would be a wrong recommendation rather than a wrong total, so a blank defaults to twice base and the output says so |
| `llm-serving.ts` | Three generators for running models: a LiteLLM proxy config, a `vllm serve` command and an Ollama Modelfile. Each exists for one misconception. LiteLLM routes on the PROVIDER PREFIX, so a missing `anthropic/` sends the request to OpenAI, which 404s on a model that genuinely exists. vLLM's `--max-model-len` is a KV cache promise rather than a limit, and the fit check imports `kvCacheBytes` and `effectiveKvHeads` from `llm-vram.ts` rather than restating them, so a correction to grouped-query attention lands in both. Ollama's `num_ctx` defaults far below what any model supports and truncates from the FRONT, and `OLLAMA_NUM_PARALLEL` then divides it. No credential typed into a field ever reaches the output, the same rule `mcp-config.ts` follows |
| `azure-network.ts` | Azure NSG rules, evaluated the way Azure does: first match wins, lowest number first. Carries the six default rules at 65000 and above because they are already in effect and cannot be deleted, and `AllowVnetInBound` is why an NSG with no rules is open to the whole VNet rather than closed. Reads all three shapes people paste, the ARM resource, the flattened `az` output and the plural-field REST form, because refusing an obvious NSG rule over a property name is not a validation |
| `gcp-network.ts` | GCP VPC firewall rules. Two things differ from Azure and both are load-bearing: an equal priority is resolved in favour of the DENY, and an empty ports list means every port rather than none. Carries the two implied rules at 65535, so "we have no firewall rules" reads as unrestricted egress. Knows the Google source ranges: 35.235.240.0/20 is Identity-Aware Proxy and an SSH rule restricted to it is the recommended shape, so reporting it would be the false positive most likely to get the tool dismissed |
| `gcp-storage.ts` | Cloud Storage buckets and signed URLs. The bucket half is about the access system the console does not show: without uniform bucket-level access, per-object ACLs apply alongside IAM, so an audit of the bindings sees nothing wrong about a public object. The signed URL half reads V4 and V2, which disagree about whether the expiry is a duration or an absolute time, and it verifies NOTHING: checking a signature would need the signer's private key, which is exactly the thing that must never be pasted into a web page |
| `azure-naming.ts` | Azure resource names, per resource PROVIDER, because there is no one set of rules. The table is written against what the provider enforces rather than what a convention document recommends, and the entries that matter are the ones where two types disagree: a storage account rejects the hyphen a key vault requires and an ACR rejects both. Carries two facts a length check would miss: which types are globally unique because they are DNS labels, and that a Windows VM stops at 15 characters where a Linux VM allows 64 |
| `azure-storage.ts` | Blob lifecycle policies and storage account security. The lifecycle half turns on the minimum storage duration per tier, 30 days for cool, 90 for cold, 180 for archive, billed whether the blob stays or not, and an intermediate tier's stay is measured against the NEXT TRANSITION rather than against the delete. The account half turns on `allowSharedKeyAccess`: while the key works, every other control describes a path it does not take. Every default here is AZURE's rather than a safe one, because an account predating a property has it absent and absent means the old permissive behaviour |
| `gcp-resource.ts` | GCP resource names in all four forms, plus the two that follow no pattern at all: a `gs://` bucket URI with no project in it, and BigQuery's `project:dataset.table`. The self link is the one a naive parser gets wrong, because `/compute/v1/` in front of the resource path reads as a collection and id pair and shifts every later pair. Carries the project ID against project NUMBER distinction, including that the default Compute service account is built from the number and the App Engine one from the ID |
| `gcp-serverless.ts` | Cloud Run services and Pub/Sub subscriptions. The Cloud Run half turns on one annotation whose name is inverted: `cpu-THROTTLING: "false"` means CPU is always allocated, so reading it as an allocation flag reports the safe answer on the unsafe default. The Pub/Sub half is about the two things outside the subscription that decide whether it works: the IAM grants a dead letter policy needs, and the client library's maxExtension, which is the limit the ack deadline actually has |
| `azure-sizing.ts` | VM size names and Cosmos DB throughput. A size name is a grammar: tier, family, vCPU count, an optional constrained count, feature letters, version. Two letters change what the machine HAS rather than how fast it is, and both are reported on ABSENCE: no `d` means no temporary disk at all from version 4 on, and no `s` means premium storage cannot be attached. The Cosmos half exists for one fact, that provisioned throughput is divided EVENLY across physical partitions regardless of where the traffic goes, and that storage forces a split independently of throughput |
| `gcp-compute.ts` | GCP machine type names. A trailing `a` on the series is ARM and a trailing `d` is AMD, so `t2a` and `t2d` sit next to each other in every list and run different binaries. The shared-core names carry no vCPU count at all, which is the shape that breaks a parser expecting three tokens. Custom types have a memory band, and above it the same memory costs more than it would on a size with more vCPUs |
| `cloud-cost.ts` | Cloud waste and AWS tag policies. No bundled price list on purpose: a category given a count and no rate is excluded from the total rather than estimated. The tag validator exists for one fact, that keys are case-sensitive and cost allocation history is never restated |
| `text-format.ts` | Pretty-printing for the workbench Format button. Split out of `workbench.ts` so it can be asserted, after the inline version shipped a bug no check could catch: it guarded on `source.trim()` and then parsed the UNTRIMMED source, so a byte order mark reported "not valid" on JSON that was correct |
| `crypto-inspect.ts` | Reads a cryptographic string and says what it is. Pure and synchronous on purpose: no Web Crypto, no digest computed, so the whole module is harness-testable in node. Carries the fact the category exists to teach, that a hash cannot be reversed and a "hash decoder" is a lookup table of common inputs |
| `hcl-expr.ts` | A real HCL expression evaluator: tokenizer, Pratt parser and interpreter, plus the template renderer with `%{ if }` and `%{ for }`. About 60 pure built-in functions. Everything that reads the world or the clock is in `REFUSED` and refused BY NAME with a reason, never approximated, because a plausible wrong answer from a calculator is worse than an error. `regex` is the one inexact case: Terraform uses RE2, a browser does not, and patterns where they differ are flagged |
| `terraform-expr.ts` | Five pages over the evaluator, sharing one input model: `name = expression` lines build a scope in order, exactly like a `locals` block, and the last bare line is the target. The value here is not the evaluation, which `hcl-expr.ts` does, but turning its errors into the explanation the error itself withholds: `+` is not concatenation, a template's scope is only its map, `for_each` rejects a list |
| `terraform-blocks.ts` | Five block-level tools: `dynamic`, `check`/`precondition`, `variables.tf`, an unused-declaration linter, and `atlantis.yaml`. Three of the five exist for a single misconception each: the `dynamic` iterator is named after the BLOCK rather than `each`; a failed `check` is a WARNING and the apply succeeds; and Atlantis `when_modified` is relative to `dir`, so shared modules trigger nothing |
| `terraform-refactor.ts` | Four tools about MOVING things that already exist: `count` to `for_each`, `moved` blocks, `state mv`, and `-target`. They share one problem, which is that the configuration change is trivial and the state consequence is not. `convertCountToForEach` deliberately REFUSES the `count = cond ? 1 : 0` idiom, where `for_each` is worse, and every conversion emits the `moved` blocks alongside the rewrite, because a rewrite without them destroys every instance |
| `terraform-generate.ts` | Four tools that write Terraform or check what you wrote: `outputs.tf`, `terraform_remote_state`, provider blocks, and `.gitignore`. The provider source table exists because omitting `source` means `hashicorp/NAME`, and docker, kubectl, mysql and several others are not HashiCorp providers. The `.gitignore` checker exists for one pattern: `.terraform*` swallows `.terraform.lock.hcl` |
| `terraform-migrate.ts` | The OpenTofu path and `.tfvars` to JSON. Contains the only HCL LITERAL parser in the repo (`parseLiteral`): strings with escapes, numbers, booleans, null, lists and objects, and nothing else. It refuses rather than guesses, because a JSON tfvars file with a wrong value is worse than one with a missing value, since the missing one fails loudly |
| `terraform-refs.ts` | Four reference-level tools: version constraints, resource addresses, the `cidr*` functions and import blocks. `satisfiesConstraint` is exported from here and reused by the lock file viewer, so the two cannot disagree about what `~>` allows. The cidr arithmetic is IPv4 only and says so rather than printing an IPv6 number it has not computed |
| `terraform-files.ts` (naming) | Its deprecation analyzer is `checkTerraformDeprecations`, NOT `checkDeprecations`, because `k8s-deprecations.ts` already exports that name. `__check-examples.ts` imports every analyzer into one scope, so a duplicate export name is silently shadowed by whichever import comes last, and the tool then runs the wrong analyzer while still returning a valid-looking result. The example harness catches it; nothing else does. Prefix a platform onto any analyzer name that is not obviously unique |
| `terraform-files.ts` | Four whole-file tools: the lock file, variables against tfvars, tfvars to `TF_VAR_`, and deprecated syntax. Contains the small top-level attribute reader that `hcl.ts` deliberately does not provide, because `hcl.ts` returns nothing for a file of bare `name = value` lines, which is exactly what `.tfvars` is. `readTfvars` excludes block bodies so a pasted `variables.tf` is not read as values |
| `terraform-json.ts` | State and `terraform show -json`. Both documents hold plaintext credentials, so the secret finders here return PATHS and never values, and there is no code path by which an attribute value reaches a finding. The plan tool exists mainly to make one point: the readable plan redacts and the JSON does not |
| `scenario-loader.ts` | Loads a worked scenario into the IAM policy evaluator. Exists because the example loader in `workbench.ts` fills ONE textarea, so no page built from fields rather than a pasted document could ever carry examples. It clears all four policy fields before filling any, since a leftover SCP from the previous scenario silently changes the answer |
| `aws-ecs.ts` | ECS task definitions. Two claims carry it: the EXECUTION role belongs to the ECS agent and the TASK role to the application, which is the commonest confusion in ECS, and Fargate accepts only certain CPU and memory PAIRINGS, rejecting everything else with an error that names the memory rather than the combination |
| `aws-s3-tools.ts` | Lifecycle configurations and presigned URLs. The claim that carries the lifecycle tool is the MINIMUM BILLABLE DURATION, which is separate from the transition day and is charged whether or not the object survives it. Bucket policies are NOT here: that slug was already taken by a tool built on `iam.ts` |
| `aws-serverless.ts` | Lambda configuration, SQS visibility timeouts, and a real EventBridge pattern MATCHER, not a checklist. Every documented content filter is implemented; cidr is declined by name rather than approximated. A dead letter queue keeps the message's ORIGINAL enqueue time, which is why matching retentions catch nothing |
| `aws-misc.ts` | DynamoDB capacity, resource naming rules and AWS CLI profiles. Capacity is in UNITS with no prices anywhere, per the roadmap's decline of pricing calculators. The naming tool's headline is the one rule that is not a rejection: a dot in a bucket name is legal and breaks TLS |
| `aws-identity.ts` | Trust policies, access key ids, STS assume-role and KMS key policies. Two claims carry it and both are widely misread: an account-root principal in a trust policy delegates to the WHOLE account rather than to the root user, and a KMS key policy is the ROOT of authority for its key, so with no IAM delegation and no administrator the key is permanently unmanageable |
| `aws-network.ts` | Security groups and network ACLs, which are opposites in every respect that matters. Groups are STATEFUL and cannot deny; ACLs are STATELESS and stop at the first matching rule in number order, so a deny does NOT automatically win and return traffic needs its own rule on the ephemeral range |
| `docker-config-gen.ts` | Logging, non-root users and OCI labels. The logging table is the load-bearing part: `json-file` does NOT rotate and `local` DOES, and inverting that pair would tell people to leave the dangerous default alone. The USER generator emits the NUMERIC form because Kubernetes cannot enforce `runAsNonRoot` against a name |
| `docker-capacity.ts` | Pull quota, registry storage and build context size. The Hub figures are a DATED table with `HUB_LIMITS_CHECKED`, because a browser cannot ask Hub what your limit is and pretending to know would be worse than saying when it was checked. Registry maths counts shared layers ONCE, which is the difference between a right answer and one an order of magnitude too high |
| `docker-convert.ts` | Compose to `docker run`, the version-key migration, network reachability, and a flag explainer. The conversion MUST emit a `docker network create`, because Compose supplies DNS by service name and `docker run` on the default bridge supplies none |
| `docker-build.ts` | Cache mounts, secret mounts, and a `.dockerignore` pattern matcher. The cache generator emits the two lines Debian bases need BEFORE the mount, because without them the mount catches nothing and the build looks correct. `compilePattern` implements Go's `filepath.Match` plus `**` and `!`, where a single star never crosses a slash and braces are NOT expanded |
| `docker-registry.ts` | The JSON a registry hands back: manifests, image configs and bearer tokens. Paste-only by necessity, since registry endpoints send no CORS headers. Two facts carry it: `unknown/unknown` manifest entries are ATTESTATIONS rather than faults, and `diff_ids` never match manifest layer digests because one side is uncompressed |
| `docker-ops.ts` | HEALTHCHECK, network address pools, `docker history` and run-to-compose. The healthcheck page exists mainly to say that plain Docker takes NO action on an unhealthy container, and the network page to say the defaults run out at 31 networks and collide with 172.17/16 |
| `docker-runtime.ts` | Five tools about what a container DOES at runtime rather than what its Dockerfile says. Four exist because a Docker default is reasonable and its consequence is not: shell form makes PID 1 a shell that never forwards SIGTERM, `-p` writes into the DOCKER iptables chain which is consulted BEFORE the host firewall, `-v` silently creates a missing host path as a root-owned directory, and the restart backoff resets after ten seconds of uptime so a slow crash loop never backs off |
| `docker-limits.ts` | CPU and memory, which is where Docker's units and defaults are least like what people assume. `--cpus` is exactly a quota over a period, and the per-window enforcement is why bursty work is throttled at an average well under its limit. `--memory-swap` is the TOTAL of memory and swap and defaults to TWICE `--memory`, so `-m 512m` permits a gigabyte |
| `compose-vars.ts` | Where a Compose value comes from: interpolation, environment precedence, and `-f` override merging. The merge rules are the interesting part, because some sequences are APPENDED and some are REPLACED with nothing in the syntax to distinguish them, which is why an override can add a port and can never remove one |
| `docker-inspect.ts` | Two STRUCTURAL views over the EXISTING `dockerfile.ts` parser, which now exports `parseDockerfile` and `toStages` for the purpose. The stage graph exists because Docker reports a misspelled `--from` as a registry failure, and the `.dockerignore` checker exists because that file differs from `.gitignore` in exactly one rule. `dockerfile-linter` keeps the per-rule findings |
| `terraform-inspect.ts` | Four views over the EXISTING `hcl.ts` parser: HCL to JSON, module source pinning, backend configuration, and naming. No new parser was written, because `hcl.ts` already handled nested blocks, heredocs, comments and interpolation. Each tool answers a question `terraform validate` does not, because none of these are syntax errors |
| `codec.ts` | Six encoders and decoders over one set of byte primitives. Every one has a variant that is almost the same and silently wrong: encodeURI against encodeURIComponent, RFC 4648 against Crockford base32, HTML escaping outside element content. Byte work uses TextEncoder, not charCodeAt, because a JavaScript string is UTF-16 and half these tools are about what the bytes actually are |
| `form-report.ts` | Adapter between an analyzer and `mountFormGenerator`. Six tools here are a FORM rather than a textarea, because their input is a fixed set of choices; the form serialises to the same `key: value` text the analyzer already parses, so there is one engine and not two |
| `tool-examples.ts` | Loads a worked example into the tool above it. Reads the sample out of the rendered `<pre>` rather than a data attribute, so the text on screen is the single source of truth and the page still teaches with JavaScript off |

`data/tools.ts` is the registry. It feeds the hub page, the nav dropdown, the
sitemap and the related-tools strip, so **adding a tool is one registry entry
plus one page file**.

Tools are grouped **by platform** (Kubernetes / Terraform / AWS / Networking &
scheduling / Cost & compliance), not by what they do. Grouping by verb was tried and reverted: it
put the Kubernetes validator and the Kubernetes generator in different sections
of the menu, and someone holding a Kubernetes problem expects to find both in
one place. Pick the category by what the visitor is holding, not by what the
tool does to it.

## No Questions section, on any page

**Tool pages have no FAQ accordion, and `Tool.astro` has no `faq` prop.** Removed
everywhere on 2026-07-28 and not coming back: do not add one to a new tool, and do
not reintroduce the prop.

Ten pages had one and seventy-six never did, which is most of the argument. A
`<details>` list of questions is a place to put things that should have been said
in the copy, and it hides them behind a click while doing it. Everything a
Questions block was carrying has a better home:

- **"Does my data leave the browser?"** belongs in the intro line and in the
  client-side invariant above, not answered once per page in collapsed text.
- **How the thing actually works** belongs in `ToolExplainer`, which is the
  section built for it, is open by default, and reads as prose rather than as a
  support page.
- **What the tool cannot see** belongs in the explainer's last section, which is
  where every tool already puts it, and in an `info` finding on the result where
  it affects the answer.

Removing it also drops the `FAQPage` JSON-LD those ten pages emitted. That is a
deliberate trade and worth knowing rather than discovering: the structured data
was real, and a rich result built out of questions nobody asked is not worth a
section that exists to feed it.

## The pipeline: analyse, implement, review

**This is the required process for every tool from 2026-07-28 onward.** It exists
because the first Kafka wave shipped pages before their assertions and the
documentation drifted seventeen tools behind, and because every single tool built
under this process has had a real bug caught by stage three rather than by a
visitor.

### 1. Analyse, before writing anything

- **What question does somebody arrive with?** If it is not a question, it is not
  a tool. Write the verdict sentence first: that is the product.
- **What is the failure mode?** Anyone can print a checksum. The page earns its
  existence by knowing that Kafka has two of them, that the coverage moved, and
  that a truncated paste is more likely than corruption. Find the thing that
  bites people, in the primary source, and make it the centre of the tool.
- **Does it already exist here?** Check the registry and the roadmap. A thin
  second page splitting one answer is the fragmentation this site exists to be an
  alternative to. Fold it into the sibling instead, and record the fold.
- **Is there a shared foundation?** If two or more planned tools read the same
  format or do the same arithmetic, **build the foundation first, by hand, and
  write its harness before any page**. `kafka-properties.ts` was written this way
  and seven tools read one parser instead of growing seven; the ConfigDef dataset
  the same, for six. This is the highest-leverage decision available and it is
  made at analyse time or not at all.
- **Write the expectations down now**, from the specification, the KIP or the RFC,
  **before the implementation exists**. This is not optional and it is what makes
  stage three work: expectations derived from the code under test agree with it
  while both are wrong.

### 2. Implement

- Pure analysis module, no DOM. `analyze(input) => AnalysisResult`, returning a
  failing verdict rather than throwing. Datasets are passed in as parameters, not
  imported, so a page loads only what it uses.
- Registry entry and page file in the same pass: `Tool.astro` throws
  `Unknown tool slug` until the entry exists.
- Fix the analyzer first and write the page copy second. Copy written against a
  broken analyzer under-claims what the tool does and has to be rewritten.
- Every non-obvious decision gets a comment saying what was rejected and why.

### 3. Review, and this is the stage that finds things

- **Run the harness. A first all-green run is not evidence.**
- **Mutation test it.** Apply one breaking edit at a time and confirm the harness
  fails. Anything that survives is either a missing assertion or an equivalent
  mutant, and the difference has to be established rather than assumed: label the
  equivalent ones in the mutation list so the count is not mistaken for a gap.
  Every tool built under this process has had at least one assertion turn out
  unable to fail, and two rules turn out unable to fire.
- **A mutation that never applied is not a survivor, and the runner must say so.**
  Files here are a mix of LF and CRLF (everything under `kafka-*` is LF, `netpol.ts`
  and other older modules are CRLF), so a multi-line pattern written with `\n`
  silently matches nothing in a CRLF file. Six of fourteen netpol mutations failed
  to apply this way, and an unapplied mutation is indistinguishable at a glance
  from one the harness missed, which is the worst failure mode this tool has.
  Normalise the pattern to the file's line endings, and print `PATTERN NOT FOUND`
  distinctly rather than folding it into the survivor list.
- **Run `npx tsc --noEmit`, and read past the known noise.** It catches a class
  nothing else does: an excess property on an object literal. `kafka-config-diff.ts`
  set `formattedCanReplaceInput: false` where the field is `formattedApply`, so the
  "Use this" button stayed visible and offered to replace a two-sided input with a
  one-sided diff report. The harness asserted the same wrong name, and because the
  module really did set that property the assertion really did pass. Assert against
  the name the *consumer* reads, and find the consumer to be sure of it.
  Known pre-existing noise, not worth chasing: `__check-x509.ts` needs
  `@types/node`, `src/data/*.ts` import `.astro` components that `tsc` cannot
  resolve, and `astro.config.mjs` has a vite version skew.
- **Chase every disagreement to a source.** When an expectation and the
  implementation differ, one of them is wrong and which one is not obvious. Three
  ConfigDef expectations were stale knowledge and the data was right; one was a
  real bug. Do not edit either side until you know which.
- **Re-derive every count** that goes into the docs, from the filesystem and the
  registry. Never do arithmetic on the previous number.
- **Run the four client-side checks** in the invariant section above against
  `dist/`, plus the em dash and ` ,` sweeps.
- **Check that the sweeps could actually read every file.** A single raw control
  character makes a file binary to grep, and grep prints `Binary file ... matches`
  instead of the match, or nothing at all for `-l` style sweeps. Eight harness
  files each held one raw NUL as a hostile-input case, so every repo-wide sweep had
  been silently skipping them. Write those characters as `\uXXXX` escapes: the test
  is identical and the file stays text. To confirm nothing is hiding:
  `for f in src/lib/tools/*.ts; do case "$(file -b "$f")" in *data*) echo "$f";; esac; done`
- **Write dash and escape patterns with the Grep tool or a script file, not a
  shell string.** The bash here does not expand `\u` inside `$'...'`, so a pattern
  written as a bracketed pair of `–` and `—` collapses into a character
  class of the literal characters `u`, `2`, `0`, `1`, `3` and `4`. That matches
  nearly every line of every file and reads as a clean pass over a huge diff.
  Backslashes fare no better: an escaped `u0000` inside `node -e "..."` reached
  node as a real NUL, which turned a rewrite into a NUL-for-NUL no-op that reported
  success on all eight files. Use the Grep tool with the literal characters, or put
  the script in a file and build the escape from `String.fromCharCode`.
- **A file in `src/pages/` whose name starts with `_` is not a route.** Astro
  excludes it, silently and by design. A throwaway page named `__spike-avsc.astro`
  therefore built nothing at all, and the build reported its usual page count with no
  hint that the new file had been skipped. For a scratch page that has to actually
  build, give it an ordinary name and delete it afterwards.
- **Update the docs in the same pass**: the Layout and harness tables here, the
  counts in `README.md` and `HANDOFF.md`, and `node scripts/roadmap-status.mjs`.
  `npm run check` now fails on a count that drifted, in words as well as digits, so
  this is enforced rather than remembered.

## The bar for a new tool

Every tool here is written the way a senior engineer would write it for their
own use: assume the visitor knows their job, and earn their trust by being
right about the details they already know are hard. Concretely, before a tool
ships:

1. **Answer the question they arrived with, first and in one line.** The verdict
   is the product. Analysis is the second act.
2. **Solve the failure mode, not the happy path.** Anyone can print a base64
   string. The tool is worth a page because it handles UTF-8, because it names
   the trailing newline that makes two hashes disagree, because it knows a JWT
   from a plain blob. Find the thing that bites people and handle it explicitly.
3. **Say what the tool cannot see.** No signature verification without a JWKS,
   no account state from a config file, no schema validation without the
   cluster version. State the limit in the output rather than letting a green
   verdict imply more than was checked.
4. **Never invent a finding.** If a value is behind a variable, an interpolation
   or a module input, stay silent. A false positive on a public tool costs more
   trust than ten true ones earn.
5. **Point at the better tool when there is one.** "Use kubeconform for full
   schema validation" builds more credibility than pretending to cover it.
6. **Get the cryptography and the arithmetic actually right.** Rejection
   sampling, not modulo. `crypto.getRandomValues`, not `Math.random`. Verify
   against published test vectors, and against the boundary cases: empty
   input, block boundaries, the value one past the end.
7. **Verify before claiming.** Write the scratch harness, assert the edge cases,
   read the numbers. "Should work" is not a result. If a check fails, find out
   whether the code or the test is wrong before changing either.
8. **Explain the why in the code.** Every non-obvious decision gets a comment
   saying what was rejected and what it cost. The reader six months from now is
   the user of this codebase.
9. **Match the house style.** Same contracts, same file layout, same voice in
   the copy: plain, specific, no marketing adjectives, no exclamation marks.
10. **No em dashes, anywhere.** Not in page copy, not in code comments, not in
    the docs. Use a comma before a conjunction or a relative clause, and a
    colon before an appositive or an elaboration. Two spaced hyphens are not a
    substitute either. This applies to `&mdash;` as well as the character.

    If you ever bulk-remove them again, match the dash and the word after it
    and nothing more. A previous attempt used a sentence-level regex to avoid
    double colons, which had no idea what was code and rewrote
    `(path: string): boolean` into `(path: string), boolean` across 45 files.
    Recovering needed `git checkout`.

## Contracts worth knowing

**`analyze(input) => AnalysisResult`.** Every paste-and-check tool exposes one
function of this shape and `mountWorkbench()` does the rest. It must **return**
a failing verdict rather than throw: a thrown error is treated as a bug on our
side and says so. `AnalysisResult` carries `verdict`, `findings`, and an
optional `formatted` source that renders as a copyable panel with a "Use this"
button.

**`allowEmpty` on `mountWorkbench`, for a tool whose textarea is a filter.** Off
by default, and that default is right for every paste-and-check tool: an empty box
is nothing to do, so the mount focuses it instead of running. The reference pages
are the exception, because their textarea is a *filter* and empty means
"everything", with the actual question in the selectors above it. Added on
2026-07-28 for the default config reference and the topic regex tester, where the
pattern lives in its own input. Reach for it only when empty is a real question,
not to avoid handling an empty input.

**Rules only fire on literal values.** In Terraform, anything behind a
variable, local, module input or interpolation is reported by the parser as
unknown and the rule stays silent. A public tool that invents findings about
infrastructure it cannot see is worse than one that says less.

**Resource policies skip the scope rules.** `sts:AssumeRole` with no `Resource`
is simply what a trust policy looks like, so the "unscoped Resource" family is
suppressed when a statement carries a `Principal`. Getting this wrong produced
four confident false positives on a perfectly ordinary trust policy.

**Never `innerHTML` anything user-derived.** The input is attacker-controlled by
definition. Everything goes through `textContent` / `createElement`.

**Tailwind classes in `.ts` files are scanned.** Tailwind v4 automatic content
detection picks up the class strings in `findings.ts` and `workbench.ts`, so
severity colours work. Verified in the built CSS; if you add a colour, check it
lands rather than assuming.

## Why some wheels are reinvented

- **`json-lint.ts` instead of `JSON.parse`.** Its messages are not a stable
  interface: Node 22 dropped the character offset from several of them, V8
  words the same fault differently across versions, and none of them ever say
  "trailing comma". For a tool whose whole job is naming the broken line, that
  is not good enough.
- **Line-based YAML lint instead of dumping the parse tree.** The style rules
  run *independently of parsing*, so a file that fails to parse still reports
  the tab on line 12, which is exactly when you want to hear it. The fixer is
  whitespace-only for the same reason a round-trip through `dump()` was
  rejected: it would silently delete every comment.
- **Hand-rolled `terraform fmt`.** Indentation and `=` alignment within runs of
  consecutive arguments *at the same depth*. Verified idempotent, and verified
  to leave already-formatted files untouched.

## Generators check themselves

Both generators run their output back through the matching analyzer on every
form change, and report the result in a strip under the output. `generator.ts`
holds the shared plumbing (`mountFormGenerator`); each generator supplies only
`readSpec`, `generate`, `notes`, `validate` and `filename`.

This is deliberate and worth keeping. It turns "our defaults are good" into a
claim checked in front of the visitor, and it means a generator and its
analyzer cannot drift: a new rule the generator trips shows up on our own page
first. Choose public-read in the S3 generator and it reports the bucket as
public, immediately, on our own page.

### Kubernetes

Its defaults are the ones the validator would otherwise flag. Two details stop
it emitting something correct-but-broken:

- a read-only root filesystem gets an `emptyDir` at `/tmp`, or the container
  dies on its first temp file;
- `spec.replicas` is omitted whenever an HPA is generated, because setting both
  makes them fight on every apply.

Secret-backed env vars emit a `secretKeyRef` and **no Secret object**.
Generating one would write the value into a manifest, which is the exact thing
`K8S_SECRET_IN_MANIFEST` exists to flag.

### S3 bucket policies

`s3-policy.ts` holds both halves. The analyzer answers **"is this bucket
public"** before anything else, assessing read, write, list and policy-control
separately, because public read and public list are a different problem
together than either is alone. The general IAM rules run underneath, so a
bucket policy also gets wildcard grading and ARN-shape checks for free.

Two judgement calls encoded there:

- `NARROWING_KEYS` decides which conditions actually constrain a wildcard
  principal. `aws:SourceIp` is **not** in it: an IP condition does not apply
  when a request arrives over a VPC endpoint, so it is not a boundary.
- The CloudFront service principal without an `aws:SourceArn` condition is a
  finding, not a normal pattern. Without it, any distribution in any AWS
  account can read the bucket, and the policy looks entirely reasonable in
  review. The generator warns about the same case rather than quietly emitting
  the weaker policy.

## Judgement calls worth not re-litigating

- **A threshold in a harness comes from measuring, not from taste, and a rule that
  fails shipped working content is usually the rule's fault.** `__check-reference.ts`
  first capped command-block lines at 76 characters and failed three Kubernetes
  reference pages that had been live since the split. The panel is
  `overflow-x-auto`, so a wide line scrolls rather than truncating: width there is a
  readability preference and not a defect, which makes a tight rule an argument with
  working pages rather than a check. Measured across all six datasets: crashloop and
  exit-codes peak at 94, pod-status at 90, and the three Kafka sets at 67 or below
  because they use backslash continuations. The threshold is 100, which catches a
  genuinely runaway line and agrees with everything already shipped.

  The same reasoning applies to the entry-count floors in that harness. They are the
  current sizes, measured, not targets: a dataset may grow, and what the floor catches
  is an accidental deletion, which on a page that is nothing but data would otherwise
  be invisible.
- **A reference dataset gets a structural harness and never a factual one.**
  `__check-reference.ts` checks duplicate codes, empty groups, missing fields, prose
  rules and command width. It cannot check whether an error code number or a Java
  version requirement is correct, and it carries an assertion saying so, because a
  passing harness over content it cannot validate is worse than no harness once that
  limit is forgotten. Every logic tool here is checked against an external source;
  the three Kafka reference pages are the only shipped content that is not.
- **CIDR nesting is `info`, not a warning.** A subnet inside its VPC is the
  normal case, and the most common thing anyone pastes is exactly that. A
  *partial* overlap stays high, because it is never intentional and can never
  be fixed without rebuilding a network.
- **Cron works in UTC.** That is what a Kubernetes CronJob does without
  `spec.timeZone`, and it is the single most common reason a job runs at the
  wrong hour. Local time is shown next to it so the difference is visible
  rather than assumed.
- **The Secret decoder does not encode.** Encoding a value to paste into a
  manifest is the workflow worth breaking rather than smoothing. Same reason
  the Kubernetes generator emits a `secretKeyRef` and no `Secret`.
- **The CIDR calculator is IPv4 only** and says so. IPv6 subnetting in the
  cloud asks different questions (fixed /56 and /64 allocations, no scarcity,
  no NAT), so half-supporting it would be worse than not supporting it.
- **The JWT decoder never verifies a signature.** Doing it properly needs the
  issuer's JWKS over the network, which this site does not do. Verifying
  against a key the visitor pastes in is possible and was rejected: it would
  print "signature valid" for a question nobody asked, and the reassurance is
  worse than the gap. Every successful decode carries an `info` finding saying
  the signature was not checked.
- **The hash tool does not trim its input.** A trailing newline changes every
  digest and is the single most common reason a hash here disagrees with
  `sha256sum`. Trimming would hide exactly the thing the visitor needs to see,
  so the input is hashed as pasted and the note says which case they are in.
- **Not every tool gets an explainer, on purpose.** `ToolExplainer` answers
  "what is this thing" for a visitor who arrived from that search. Seventy-six of
  the seventy-nine live tools have one. Three deliberately do not: the cron
  generator, the S3 policy generator and the YAML/JSON converter, each of which
  would restate its sibling analyzer's explainer. Restating an explanation on a second page is padding,
  it splits the ranking between two pages that answer the same query, and it is
  the kind of filler this site exists to be an alternative to. The sibling tool
  is already linked from the related-tools strip.
- **The workbench has two layouts, chosen per tool.** `ToolWorkbench` takes
  `layout="stacked"` (default) or `layout="split"`. Stacked gives the editor the
  full width, which is right when the input is a file. Split puts the input and
  the results side by side, for tools whose input is a few short lines: the
  CIDR calculator uses it, and the cron explainer, ARN decoder and timestamp
  converter are the other candidates. Split also suppresses the scroll-to-results,
  since they are already next to the input, and shows a placeholder panel so the
  second column is not empty before the first run.
- **Two CIDR blocks can never partly overlap.** Both are aligned to a power of
  two, so any two are either disjoint or one sits wholly inside the other. This
  means `CIDR_OVERLAP` in `cidr.ts` is unreachable and only `CIDR_NESTED` ever
  fires: verified by probing 4,232 prefix and offset combinations. The
  calculator's diagram says so outright rather than implying it checks for
  something that cannot happen. The dead branch has been left in place; removing
  it is a separate call.
- **Quantities are exact, and that needed a decimal type.** `1Ei` is 2^60,
  which is past the point where a double holds integers exactly, so a
  converter built on `Number` is wrong at the top of the range and looks right
  everywhere anyone would test it. `k8s-quantity.ts` carries a sign, a bigint
  of digits and a decimal scale; every conversion is a multiply or divide by a
  power of two or ten, and both are lossless in that representation
  (`x / 2^n === x * 5^n / 10^n`). Rounded display values are prefixed with `~`
  so a shortened value is never mistaken for an exact one.
- **The splitter splits text, not parse trees.** Load-and-dump is one line and
  destroys every comment, expands every anchor and rewrites the quoting. The
  split is textual and the parser runs only to read each object's identity and
  to cross-check the document count. When the two disagree the disagreement is
  reported rather than resolved, because "unambiguous in valid YAML" stops
  being a guarantee the moment the input is not valid.
- **The .env converter emits `stringData`, not base64 `data`.** This sits next
  to the decision that the Secret decoder does not encode, and it is the same
  reasoning applied to a tool that has to emit something: base64 would read as
  protection while being none, so the output is plainly what it is. The
  accompanying finding says the file is as sensitive as the `.env` that went
  in and names Sealed Secrets, ESO and SOPS.
- **Every ConfigMap and Secret value is quoted, with no exceptions.** Both are
  `map[string]string`, so an unquoted `8080` or `true` is rejected by the API
  server with a Go unmarshalling error that never names the key. Deciding
  case by case which values "look like strings already" is how that error gets
  shipped; quoting all of them removes the class.
- **The docker run converter lives under Docker, not Kubernetes.** The rule is
  to categorise by what the visitor is holding, and they are holding a docker
  run command. It also gives the thin Docker category a second tool.
- **Trailing words on a `docker run` are `args`, never `command`.** They
  replace the image's CMD and are still passed to its ENTRYPOINT, so `args` is
  the faithful mapping. `command` overrides ENTRYPOINT and discarding it is
  how a working image starts exiting immediately. Most converters for this get
  it backwards.
- **`-m 512m` is converted, not copied.** Docker's `m` is mebibytes and
  Kubernetes' `m` is milli. This is the one translation error that is accepted
  at every layer and only surfaces as an OOMKill, so it is a critical finding
  as well as a conversion.
- **`x509.ts` returns null rather than a best guess.** A wrong expiry date is
  worse than no expiry date, so a malformed certificate is refused outright:
  indefinite-length BER encoding, a truncated buffer, a length header needing
  more than four bytes. Two details are where naive parsers go wrong, and both
  are asserted in the harness. UTCTime carries a two-digit year and RFC 5280
  pins 50 and above to 19xx, so a 2049 expiry read the other way lands in
  1949. And a certificate valid past 2049 is encoded as GeneralizedTime
  instead, which a UTCTime-only parser reads as garbage or as a date 100 years
  out. The harness generates certificates with OpenSSL and compares against
  Node's own `X509Certificate`, rather than against dates written by hand.
- **A kubeconfig stores base64 of the PEM *file*, not of the DER.** Decoding
  `certificate-authority-data` once gives back PEM text. `pemToDer` detects
  that and unwraps once; without it every real kubeconfig certificate reports
  as unreadable, which is what the first harness run did.
- **The deprecation checker separates "broken now" from "breaks later".** A
  removed API on the target version is a failed deploy today and is critical;
  the same object against an earlier target is planned work and is high. Same
  finding, different severity, because merging them buries the urgent one.
  The table also carries the *field* changes, since an `apiVersion` bump that
  leaves an Ingress without `pathType` produces a manifest that is rejected
  after the migration rather than before it.
- **No standalone Secret encoder, decided rather than deferred.** It
  contradicts the decoder's stance, `kubectl create secret --dry-run=client`
  already does it honestly, and the reasoning is written up in HANDOFF.md
  under "Decisions taken" so it is not reopened by someone noticing the gap.
- **`generate()` takes a string, so it must never emit unparseable YAML.**
  Several generators interpolated a `<select>`-derived value straight into the
  output on the reasoning that a select can only submit one of its own
  options. That is true in a browser and it is not the contract: `generate()`
  is a pure function whose spec fields are typed `string`, and a fuzz over
  every field in every schema found five places where a value containing `: `
  or a leading `*` produced YAML that `js-yaml` refused. None were reachable
  by a visitor, so none were live bugs; all five are now through
  `yamlScalar()`, which is what that helper exists for. The lesson worth
  keeping is the test, not the fix: **drive each generator from its own
  exported schema and fuzz every field**, because that also catches a schema
  and a `readSpec` that have drifted apart.
- **A tool gets a diagram when its answer is a *shape*, and not otherwise.**
  This is the rule `diagram.ts` was written to, now stated as a rule because
  it kept being rediscovered. The test is whether the visitor would otherwise
  have to do arithmetic to see the answer: the subnet planner (is the space
  contiguous, how much is free), the CIDR calculator (does this overlap), the
  PDB generator (how much of the workload is pinned), the Deployment
  generator (where the capacity floor sits during a rollout). All four are
  spatial facts that a table states and a bar shows.

  It is **not** a decoration to add everywhere. A Service, a StatefulSet, an
  RBAC role and a NetworkPolicy have no proportion in their output, and a bar
  drawn for them would be chart-junk competing with the YAML for attention.
  Both generator surfaces now carry a `[data-generator-diagram]` host and
  `renderDiagram` hides it when the generator returns `null`, so opting out is
  the default and costs nothing.

  Two things to keep right when adding one. Filter zero-size segments out, or
  the bar renders empty labelled blocks. And clamp against the total: a PDB
  budget larger than the replica count would otherwise produce a negative
  segment, which is asserted in the harness.
- **Generator forms are a schema, not markup, from the fifth one onward.**
  `ToolGenerator.astro` is 296 lines of hand-written form and the cron and S3
  forms are the same file with different fields. That is tolerable for four
  and wrong for twenty: it is ~250 lines of near-identical HTML per tool, and
  every accessibility or styling fix has to land in each copy. `SpecForm.astro`
  renders a `SpecSection[]` and emits exactly the contract `mountFormGenerator`
  already expects (`[data-generator-form]`, named inputs, `[data-field]`
  wrappers, and the output panel hooks), so **the engine did not change at
  all**. The four hand-written forms are deliberately left alone: rewriting
  four working pages to prove a point is risk with no return.
- **A dedicated generator has to earn its page.** The combined YAML generator
  already emits Deployments, Services, Ingresses, PVCs, HPAs and PDBs, so a
  separate page is only worth it when there is kind-specific knowledge that
  would bloat the shared form. CronJob earns it on the starting-deadline cliff
  and the 52 character name limit; PDB earns it on being able to tell you the
  budget is unsatisfiable; RBAC and NetworkPolicy earn it by self-checking
  against analyzers that already exist. A generator that is only the shared
  form with fields hidden is a thin page, not a tool.
- **The three self-checking generators are the point of the rule.** RBAC runs
  its output through `rbac.ts`, NetworkPolicy through `netpol.ts`, CronJob
  through `analyzeKubernetes` plus `analyzeCron` for the schedule. Pick
  `escalate` in the RBAC form and the escalation path is reported on our own
  page. That is "generators check themselves" doing real work rather than
  being a slogan.
- **The PDB generator counts a deadlock as a finding** even though the object
  is perfectly valid. `minAvailable` equal to the replica count parses,
  applies and passes every validator, and makes `kubectl drain` retry forever.
  The validation strip would otherwise show a green tick on the exact failure
  the page exists to catch, so `requiredAvailable()` feeds the count directly.
- **Value generators do not check themselves** the way the form generators do.
  There is nothing to check: a UUID is well-formed by construction. What they
  show instead is the maths, which for the UUID generator is the decoded
  timestamp inside a v7. This applied to the password generator too, and that
  tool was removed after shipping: TOOLS-ROADMAP.md records why.
- **One removed setting, three different consequences, and they must not be
  merged.** This is the whole product of the upgrade checker, and getting it
  backwards would make the tool confidently wrong about whether an upgrade is
  safe, which is the only thing anyone opens it for.

  A **client** logs `The configuration 'x' was supplied but isn't a known
  config.` at WARN and starts normally, so a removed producer setting is not a
  crash, it is tuning silently reverting to a default. That is harder to
  diagnose than a failure, not easier, and it is `high` rather than `critical`
  because nothing stops. A **broker** behaves the same way, with one exception. A
  **topic config is validated and rejected**: `kafka-topics.sh --config` and
  `AlterConfigs` refuse a key they do not know, so the identical fact is a failed
  command and is `critical`.

  The broker exception is **ZooKeeper mode**, which 4.0 removed outright. That is
  not a setting that stopped being read, it is a mode that is gone, so the broker
  does not start: the one genuine `critical` on a broker, and a migration rather
  than a config edit. 3.9 is the last release that runs either mode.

  Two smaller calls in the same tool. **A default change is only reported for a
  setting the config does not set**, because an explicit value is unaffected by a
  default moving under it, and reporting it anyway is noise on a config that
  already did the right thing. And **importance is taken as the higher of the two
  versions, not the target's**: Kafka relabelled `acks` from high to low in 3.0
  on the reasoning that idempotence now covers it, and trusting that would rank
  the 1-to-`all` default change as medium.
- **The Kafka config generators have no password field, and that is the feature.**
  Eleven roadmap rows are config generators and the roadmap had already decided
  this for two of them; it applies to all of them. The output references a mounted
  secret through Kafka's own `FileConfigProvider` and the notes carry the commands
  to create it. A `.properties` file holding a password is as sensitive as the
  password, and it ends up in an image layer, a ConfigMap, a Helm values file and
  a git history. Same reasoning as the Kubernetes generator emitting a
  `secretKeyRef` and no `Secret`.

  Two details that make it real rather than decorative. `config.providers` and
  `config.providers.file.class` are **always emitted together with the
  reference**, because without them the reference silently resolves to the literal
  string `${file:...}` and authentication fails with bad credentials against a
  config that looks correct. And the generated config produces a `The
  configuration 'config.providers' was supplied but isn't a known config` warning
  at startup, which is expected: providers are resolved by `AbstractConfig` before
  `ProducerConfig` sees the properties, so they work while not being in that
  `ConfigDef`. That is in the notes so nobody chases it.
- **Durability is one decision, not four settings.** `acks`,
  `enable.idempotence`, `retries` and `max.in.flight.requests.per.connection` are
  offered as a single choice, because exposing them separately is how incoherent
  configs get generated: `acks=0` with idempotence on does not start, and
  `acks=all` without idempotence still duplicates on a retry. The harness asserts
  that no combination the form can produce is contradictory.
- **The self check reports serious findings, not a raw count.** The linters emit
  informational findings on a perfectly healthy config, so the total barely moves
  between a good choice and a harmful one. The first version of these assertions
  compared totals and two of them could not fail. `SelfCheck.serious` counts only
  critical and high, which is what the validation strip should react to and what
  an assertion can be written against.

  **This is where "generators check themselves" earned its place.** Running the
  producer generator's own output through `kafka-producer-lint.ts` reported two
  criticals on the recommended config: it emitted no `key.serializer` or
  `value.serializer`, which are required, have no default, and would have stopped
  the client from starting. The consumer linter then reported that
  `CooperativeStickyAssignor` alone cannot be adopted in a single rolling restart,
  which is why the output now lists `RangeAssignor` behind it as step one of two.
  Neither was found by reading the code.
- **Eight sizing calculators became four pages over one module.** The roadmap
  carried partition count, disk and retention, cluster sizing, consumer lag,
  throughput and bandwidth, replication traffic, batching and segment sizing as
  separate items, and said so on the throughput row: most of them are the same
  three multiplications asked from different directions. Throughput and
  replication traffic fold into the cluster page, segment sizing folds into the
  disk page, and batching stays on the list because it is a latency question
  rather than a capacity one. Four thin pages splitting one answer is the
  fragmentation this site exists to be an alternative to.

  Three pieces of arithmetic in there are worth not re-deriving, because each is
  a thing a naive calculator gets wrong in the expensive direction. **Headroom
  divides, it does not add**: 30% headroom on 700 GiB is 1000 GiB, not 910, and
  multiplying under-provisions by exactly the margin you meant to reserve.
  **Rounding is always up**: mutation testing found two places where the test
  numbers divided evenly, so `floor` and `ceil` were indistinguishable, and
  rounding down there provisions a cluster that cannot hold the data. **A lag
  backlog drains from the surplus**, not the consume rate, so a group that keeps
  up exactly never clears its backlog and the answer is `never` rather than a
  large number.
- **A loop must terminate on its own, not because a guard somewhere else makes it
  possible.** The partition reassignment assigner filled a replica list with
  `while (replicas.length < rf)`, which terminates only because `rf` is capped at
  the broker count a few lines above. Mutation testing removed the cap and the
  loop ran forever: every broker was already a replica, so nothing was ever
  pushed and the condition never became false. The mutation run itself hung
  rather than reporting a survivor, which is how it was found.

  Two things came out of it. The loop is now bounded by the broker count
  independently of `rf`, so it terminates whatever the cap does, and the harness
  asserts that an unsatisfiable replication factor completes. The mutation runner
  now passes a timeout to every child, because a mutation that hangs is a result
  and should be reported as one.
- **A field pulled off parsed YAML is `unknown`, however obviously typed the CRD
  says it is.** `records()` returns `Record<string, any>`, so every access below it
  is unchecked, and `netpol.ts` had three sites reaching straight into a policy.
  All three were live, and they failed in two different ways:

  Two crashed the page. `ipBlock.except?.some(...)` threw on `except: "10.0.0.0/8"`
  (a bare string has no `.some`) and `.startsWith` threw on `except: [7]`. The
  cross-cutting DNS check reached for `rule.ports` and threw on `ports: 7` and on a
  bare `- ` under `egress:`, which is worse because that check runs on every policy
  set rather than on one peer.

  The third was quieter and worse. `!except?.length` is *falsy* only for a real
  empty list: `except: "10.0.0.0/8"` has length 15 and `except: [7]` has length 1,
  so a policy opening `0.0.0.0/0` with a junk except list silently lost its
  high-severity finding. Kubernetes rejects all of those shapes, which is exactly
  why they arrive here: someone pastes a policy into this tool *because* it is
  wrong. A crash is at least visible; a suppressed security finding on a malformed
  policy is the tool being confidently silent about the case it exists for.

  All three now go through the existing `records()` and `strList()` helpers, which
  were already in the file for this purpose and already used correctly on the
  rendering path. Truthiness on `.length` of an `unknown` is not a list check.
- **Redaction defaults to hiding, not to recognising.** The JAAS decoder learned
  this the hard way twice. A denylist of credential-shaped option names leaks:
  `extra="hunter2"` is not a name that looks like a secret, and a JAAS entry is a
  credential in its entirety, so any rule that works by recognising secrets
  prints the one it did not recognise. `kafka-jaas.ts` therefore prints a value
  **only** when its name is on a short allowlist of things that are definitely
  not credentials (`username`, `principal`, `keyTab`, the Kerberos flags), and
  hides everything else including options it has never heard of. An unrecognised
  option on a login module is more likely to be a token than to be interesting.

  Two distinct fields fall out of that and both are needed: `sensitive` (do not
  print, default true) and `credential` (this specifically is a password, so
  suggest a config provider). Merging them either leaks values or suggests
  FileConfigProvider for every vendor flag.
- **A checksum that covers its own field can only exist if the field was zeroed.**
  The CRC tool reports which mistake produced a mismatching checksum, and one
  candidate was "it covers the whole buffer". That candidate could never fire:
  every range starting before the CRC field contains the CRC field, so the value
  would have to be an input to computing itself. A real implementation with that
  bug zeroes the field first, which is what CRC formats covering their own
  checksum universally do, and that is the value worth comparing against. The
  general form is worth remembering: a rule about a self-referential field is
  unreachable unless it accounts for the zeroing.
- **No finding ever echoes a configured value.** Not in a title, a detail or a
  fix. An earlier version redacted by key name, and that is not good enough on
  its own: a password pasted into the wrong key has an innocent name. Those three
  strings are what a summary and the markdown export carry off the page, so the
  invariant is absolute there and testable in one line. The **excerpt** is the
  single place input is echoed, and it is suppressed entirely for a
  credential-shaped key. Do not add a "redacted value" helper back: it was
  deleted because it was both unreachable and the weaker design.
- **The ConfigDef dataset is scraped from Kafka's own generated docs, not
  transcribed.** `kafka.apache.org/<version>/generated/<kind>_config.html` is
  emitted by `ConfigDef` itself at release time, so it is the primary source.
  Five decisions in it are worth not re-deriving:

  **Kafka annotates duration and size defaults, and that annotation has to come
  off.** From 2.6 the Default column reads `10000 (10 seconds)` rather than
  `10000`. Left in place it did two kinds of damage: 110 settings appeared to
  change their default in 2.6 when only the documentation changed, and every
  "is this line the default" comparison failed, because a config saying `30000`
  does not equal the string `30000 (30 seconds)`. The number and the reading are
  stored as separate fields. The split is anchored on a leading bare number,
  which is safe rather than lucky: all 197 annotated values across the dataset
  match that shape, and no default anywhere contains a parenthesis in any other
  form.

  **A change point means the value changed, and nothing else.** An earlier
  version also emitted one wherever a setting resumed after an absence. That
  protected nothing, because `presentIn` already refuses every version inside a
  gap, and it manufactured false claims: `remote.storage.enable` came out
  carrying `type: boolean` at 3.0 and again at 3.6, which a page rendering a
  history states as the type having changed. Found by mutation testing, not by
  reading.

  **`gaps` exists because five settings really do vanish and come back.** The
  tiered storage settings shipped in 3.0, were withdrawn for 3.1 through 3.5,
  and returned in 3.6. A since/until pair cannot describe that, and flattening
  it tells someone on 3.3 that a setting they cannot configure is available.

  **Entities are decoded after tags are stripped, and the semicolon is
  optional.** The other order turns `&lt;user&gt;` into a literal `<user>` and
  the tag stripper then eats the placeholder the sentence is about. And Kafka's
  own docs ship `&lt;random-UUID&gt` without the semicolon, which browsers
  render and a strict decoder does not, so `<application.id>-<random-UUID>`
  arrives truncated. Nine occurrences, all in defaults and descriptions people
  would notice.

  **Facts and descriptions are separate files, per kind.** Astro splits per
  page, so a producer linter imports 17 kB instead of the 500 kB a single
  combined file would put on every page that touches any part of it. The
  descriptions are kept as blocks rather than a flat string because
  `partitioner.class` carries its meaning in a nested list that flattens into an
  unreadable run-on sentence, and they are the wording from the newest version
  the setting exists in rather than a per-version series, because Kafka rewords
  them constantly and storing every revision multiplied the file by four.

- **Avro is hand-written, and `avsc` was not installed.** It was approved on
  2026-07-27 and spiked on 2026-07-28: it does run in a browser, at 50 kB
  gzipped once `buffer` and `util` are shimmed, against under 1 kB for a typical
  chunk here. Weight alone would have been arguable. Two things settled it.

  **The most valuable tool in the group needed hand-written rules anyway.**
  `avsc` does not implement Confluent's reader and writer resolution, default
  handling or union widening at all, so the compatibility checker had to be
  written from the specification whatever else was imported, and it needs a
  schema model to work over. Importing one as well would have meant two models
  of the same thing.

  **A validator's product is its error message.** `avsc` throws
  `Error: invalid type: ...`; `avro-schema.ts` says which path in the document,
  what the specification requires there, and what was found instead. That is the
  same reasoning that produced `json-lint.ts` instead of `JSON.parse`.

  The cost is about 1,600 lines across three modules, all of it specification
  work that is vector-testable, and the eight Avro pages ship a chunk each
  rather than 50 kB each. The protobuf group is still open and `protobufjs` is
  still approved: nothing here decides that one, because protobuf's wire format
  and its `.proto` grammar are a much larger job than Avro's.
- **Avro's compatibility check compares short names, and that is reproduced
  rather than corrected.** `SchemaCompatibility` in Avro Java compares
  `getName()`, which has no namespace, and then the reader's aliases. So moving
  a record from `com.acme.v1` to `com.acme.v2` passes the registry while
  breaking every generated class, every fingerprint and every consumer that
  pins a fullname. A tool that disagreed with the thing it predicts would be
  worse than one that reports the surprise, so the verdict follows Avro and the
  namespace move is a finding beside it.
- **A cycle guard keyed on the path is not a cycle guard.** Both the resolution
  walk and the schema diff keyed their visited set on `path` plus the two types,
  and a recursive schema produces a fresh path at every level, so the guard
  never fired and the walk ran until the stack gave out. It was the first thing
  the harness found. The compatibility one is stack-scoped, added on the way in
  and removed on the way out, because that is what makes "assume this pair
  resolves while proving it" correct rather than merely terminating, and it is
  what lets a union branch trial share the same set.
- **A generated sample being the same twice is not determinism.** Mutation
  testing changed how the seed was built, and the assertion that two calls agree
  passed exactly as before. One golden record now pins the actual values.
  Brittle on purpose: the page claims the output moves only when the schema
  does, and an assertion that cannot fail is worse than none.
- **A mask that is never reached is not defensive, it is a missing check.**
  `varLong` masked its zig-zag result into 64 bits, and mutation testing removed
  the mask with no effect: for any negative value `(v << 1) ^ -1` is already
  positive, so the mask was dead for every value in range. What it was covering
  for was a value *outside* the range, and masking one of those is not a correct
  answer either. `encodeInto` now refuses a long outside the signed 64-bit
  range, which is what the mask was pretending to do.

## Testing

There is no test runner in this package. The way these were verified, and the
way to verify a change:

```bash
# write a harness importing the analyzers, then:
npx esbuild src/lib/tools/__check.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile="$TEMP/check.mjs" && node "$TEMP/check.mjs"
```

**This is a Windows project, so the output goes to `$TEMP`, not `/tmp`.** This
command said `/tmp` for a long time and simply did not run here. Under
PowerShell the same variable is `$env:TEMP`.

`esm` and the `--define` are both required. Importing any *value* from
`findings.ts`: `buildExcerpt`, for instance: pulls in `src/consts.ts`, which
reads `import.meta.env`. Under `cjs` that is empty and the harness throws at
import time, before any check runs. A harness that only imports *types* from
`findings.ts` gets away with `cjs`, which is why this is easy to trip over
after several tools have worked fine.

What to assert, because each of these caught a real bug:

1. **A hardened / already-clean input produces zero findings and no offer to
   reformat.** This is the false-positive gate.
2. **The formatter is idempotent**: running it on its own output changes
   nothing.
3. **Every generator option combination produces valid, parse-clean YAML.**
4. **Error paths report a line and column**, not a bare message.

Delete the harness afterwards; it is not part of the build.

**That rule is under review, and five `__check-*.ts` files are committed against
it.** It is recorded as an open decision in HANDOFF.md and has deliberately not
been rewritten, because changing a written rule is the owner's call. The reason
it is being questioned is in this file: the x509 coverage described above went
missing because somebody followed this instruction, and the parser it covered
was correct at the time, so nothing failed and nobody noticed for weeks.

What exists today, and none of these are scratch:

| Harness | Covers |
|---|---|
| `__check.ts` | The original four assertions, plus selectors and taints |
| `__check-names.ts` | Per-kind name rules, derived controller limits, `generateName` |
| `__check-capacity.ts` | Both capacity calculators, driven from their own schemas |
| `__check-contract.ts` | Every analyzer returns a verdict rather than throwing |
| `__check-x509.ts` | The certificate century traps, against OpenSSL and Node |
| `__check-compose.ts` | The command/args inversion, the `512m` unit trap, and that no credential reaches the YAML |
| `__check-gateway-api.ts` | pathType mapping, the annotations with no equivalent, and one Gateway per IngressClass |
| `__check-topology.ts` | The edges of a healthy bundle, and each dangling reference under its own id |
| `__check-patch.ts` | The strategic-versus-merge contrast on one patch, JSON Pointer escaping, atomic refusals |
| `__check-jsonpath.ts` | The kubernetes.io worked examples, the dialect traps, and every malformed expression returning a verdict |
| `__check-kafka-properties.ts` | The continuation, separator, escape, duplicate and BOM cases a `split("=")` gets wrong |
| `__check-kafka-config-diff.ts` | The equivalences a text diff reports as changes, and the removal it cannot see |
| `__check-confluent-wire.ts` | Big-endian versus little-endian, the message-index offsets, and refusing a non-zero magic byte |
| `__check-partitioner.ts` | Kafka's own murmur2 vectors, plus a BigInt oracle for the tail lengths those vectors never reach |
| `__check-kafka-topic-name.ts` | Both sides of the 249 boundary, the collision pair, and no invented corrections |
| `__check-kafka-replication.ts` | The exact tolerance number for every acks and ISR combination |
| `__check-kafka-producer-lint.ts` | The startup failures, the ambiguous absent `acks`, and no credential in the output |
| `__check-kafka-consumer-lint.ts` | The heartbeat ratio boundary, the poll budget, and the cooperative-sticky upgrade |
| `__check-kafka-configdef.ts` | The 3.0 and 4.0 default changes and removals, written from the KIPs before the dataset was read, plus a structural pass over all 930 settings |
| `__check-kafka-config-upgrade.ts` | That the three consequences of a removed setting keep three different severities, that a value is never echoed into a finding, and that a default change is suppressed for a setting the config sets explicitly |
| `__check-kafka-crc.ts` | The RFC 3720 vectors and the catalogue check values, a bitwise oracle at every length 0 to 64 and over 2,000 fuzzed buffers, and a constructed record batch verified, corrupted, truncated and mis-checksummed each way |
| `__check-kafka-jaas.ts` | The missing semicolon, the module and mechanism mismatch, and a password searched for across the whole serialised result rather than in the fields it was expected in |
| `__check-kafka-connect-generate.ts` | That tasks.max is reported as a ceiling rather than a count, that a source has no dead letter queue, and that an SMT chain runs in the order of the transforms list |
| `__check-kafka-ops.ts` | Leadership spread in a reassignment rather than only replica balance, the Strimzi cluster label, the mTLS principal, and the exactly-once pieces that are code rather than configuration |
| `__check-kafka-convert.ts` | The unit each Kafka duration setting takes, written from the documentation, the wrong-unit detections that are the product, and the Streams topic name formula against the 249 character limit on the derived name |
| `__check-kafka-config-generate.ts` | That no password option in any generated config is ever a literal rather than a provider reference, across every durability, protocol and mechanism combination, and that the output passes our own producer and consumer linters |
| `__check-kafka-sizing.ts` | Hand-computed round numbers for all four calculators, every rounding boundary on a non-divisible input, and each schema driven from its own field list so a renamed field cannot silently fall back to its default |
| `__check-netpol.ts` | That a malformed `ipBlock.except` neither crashes the page nor suppresses the `0.0.0.0/0` finding, with the genuine-except negative control beside it, and that the missing-DNS check fires as well as clears |
| `__check-kafka-calc.ts` | Hand-computed figures for all four calculators, the rounding boundaries on non-divisible inputs, that `linger.ms=0` still batches, and that a non-finite input never reaches the report as `NaN` or `Infinity` |
| `__check-kafka-configdef-explore.ts` | `acks` from both sides of the 3.0 boundary, that unknown, not-yet and removed stay three answers, and that no changed-default row invents a previous value for a setting that did not exist |
| `__check-kafka-inspect.ts` | That the OAuth signature segment never reaches the output, the refresh floor of `min.period` plus `buffer`, header wire bytes including the varints, that the topic regex is anchored both ends, and DENY precedence in the ACL matrix |
| `__check-kafka-validate.ts` | Java's `String.hashCode` against published values including the Aa/BB collision, `Integer.MIN_VALUE` through Kafka's mask rather than `Math.abs`, a Filter with no predicate, and that a credential name is printed while its value never is |
| `__check-kafka-assign.ts` | Kafka's three assignors written out by hand from the algorithms, range's remainder going to the first members, and a leadership skew reported while replicas are perfectly even |
| `__check-kafka-migrate.ts` | That the ZooKeeper authorizer is swapped and a custom one is not, that nothing without a KRaft equivalent is dropped silently, and that the Compose listeners do not share a port |
| `__check-avro-schema.ts` | Name resolution against the specification's own rules, the union default belonging to the first branch, the canonical form written out by hand from the six transformations, and CRC-64-AVRO against the specification's EMPTY constant plus a bit-at-a-time oracle. States that no published fingerprint vector was available, so the limit is read rather than assumed |
| `__check-avro-binary.ts` | The specification's zig-zag table and its worked example (`{"a": 27, "b": "foo"}` to `36 06 66 6f 6f`), little-endian floats, 64-bit longs decoded exactly and refused past the range, and the wrong-schema signals: leftover bytes, an impossible union index, a length past the buffer |
| `__check-avro-compat.ts` | That BACKWARD makes the new schema the reader, that promotion widens in one direction only, that an enum default has to be in the reader's own schema, and that a chain of individually safe versions can still fail transitively. Cross-checks the diff's stated impact against the resolution rules, so a drift in either shows up here |
| `__check-avro-tools.ts` | The verdict layer: that leftover bytes are the headline rather than a footnote, that every generated schema parses, that optionality needs two samples, that an illegal field name is critical, and one golden sample record so determinism is pinned to a value rather than to self-consistency |
| `__check-kafka-cli-build.ts` | The CLI builder and the JAAS generator together, because both turn on the same invariant: that no credential reaches the output. Also that no kcat command ever carries a Java property name, and that a reset always carries `--dry-run` or `--execute` |
| `__check-protobuf-wire.ts` | The encoding documentation's four worked examples, the varint ladder at every base-128 boundary, the ten-byte sign extension that catches every hand-written decoder, and that a length-delimited field returns EVERY reading rather than one |
| `__check-protobuf-schema.ts` | **A differential against the real protobuf compiler.** Every accept-or-reject row came from running that source through `buf` 1.72.0. It found seven real bugs that 110 passing hand-written assertions had not, and the one deliberate divergence is asserted as such |
| `__check-protobuf-json.ts` | **An end-to-end differential against the conformance-compliant implementation.** 28 golden vectors: the same bytes in, the same canonical JSON out as `@bufbuild/protobuf`. Pins the six rules that would have been written wrong from memory, FieldMask camel-casing among them |
| `__check-protobuf-to-avro.ts` | That every schema the converter produces parses with this site's own Avro parser, which is what caught a union nested inside a union. Plus the enum ordinal problem and the two types with no Avro equivalent |
| `__check-diagram-graph.ts` | A layout has no external oracle, so this asserts the invariants instead: every forward edge advances a layer, layering is longest-path not shortest, cycles terminate and are marked, crossing reduction genuinely reduces crossings against declaration order, and the whole thing is deterministic |
| `__check-kafka-visualize.ts` | The `Topology#describe()` format exactly as Java prints it, the sub-topology count that is the repartition count, and that a Connect source and sink draw their stages in mirrored order |
| `__check-ksqldb-smt.ts` | That `TopicNameMatches` is a FULL match so `orders` does not match `orders-eu`, that `negate` inverts the gate, that a tombstone is a null value and an empty value is not, and that every generated ksqlDB statement passes the tool's own check |
| `__check-go-template.ts` | Go truthiness, where an empty map and an empty list are FALSE and JavaScript disagrees, `indent` against `nindent`, pipeline argument order, and that every unimplemented construct is REPORTED rather than silently skipped |
| `__check-k8s-overlay.ts` | Kustomize transformer ORDER, that anything needing a filesystem is reported rather than dropped, commonLabels reaching the immutable selector, Helm SemVer rules, and that a preferred node-affinity rule excludes nothing |
| `__check-kafka-compression.ts` | Everything around the codecs rather than the codecs themselves: that a batch is built before measuring, the ratio arithmetic at both boundaries, and that zstd is reported as unmeasurable rather than estimated |
| `__check-redis.ts` | That the hash slot is exactly Redis's, that RESP rejects what a real client rejects, that glob matching is `stringmatchlen` rather than shell glob, and that `k` and `kb` differ. 214 assertions, 33 of 34 mutations caught |
| `__check-redis-ops.ts` | ACL rule ordering, config quoting and accumulation, slot coverage arithmetic to the single slot, and that migrating slots are not counted as owned. 170 assertions |
| `__check-examples.ts` | That every worked example still demonstrates what its label claims: each `expectFinding` is run through the real analyzer and must fire. Also that no example is orphaned by a rename, and that at least one per tool shows a problem |
| `__check-redis-capacity.ts` | That jemalloc rounding is applied and never loses bytes, that the encoding cliff is found at the right element count, that units are binary where Redis says binary, and that no calculator renders NaN or Infinity. 100 assertions, 23 of 23 mutations caught |
| `__check-redis-generate.ts` | 97 checks. Asserts no generator emits a supplied credential, that every generated redis.conf parses back through the real parser, and that the advice is safe as well as the config |
| `__check-redis-inspect.ts` | 104 checks over both modules. Asserts the parsers survive redis-cli decoration including NESTED `1) 1)` markers, and that the counter-intuitive readings are the right way round: fragmentation below 1.0 is swapping, and ZRANGE REV takes its bounds in the opposite order |
| `__check-text-format.ts` | 41 checks over the Format button. Asserts a BOM does not make correct input invalid in either language, that broken input is rejected WITHOUT rewriting it, and that a multi-document YAML file keeps its separators. 5 of 5 mutations caught, one of which found dead code hiding a real data-loss bug: a comment-only file parses to [null] and dumping it would replace the comments with the literal text `null` |
| `__check-crypto-inspect.ts` | 68 checks. Published digests of the empty string as fixtures, and the central assertion that a length names the WHOLE candidate set rather than one guess: SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes. Found three real bugs, including a weak-algorithm warning that required EVERY candidate of a length to be broken, so the SHA-1 warning never fired because RIPEMD-160 shares its length |
| `__check-hcl-expr.ts` | 374 checks, 48 of 48 mutations killed. Every expected value is worked out BY HAND from Terraform's documented behaviour, never against a second call of the same function. The checks that earn their keep are the ones where Terraform differs from JavaScript: `+` is arithmetic only, map iteration and `keys()` are SORTED, a set is deduplicated, `substr` errors rather than truncating, and `trimsuffix` with an empty suffix strips nothing |
| `__check-terraform-expr.ts` | 129 checks, 37 of 37 mutations killed. Pins the statement reader, since splitting a multi-line list wrongly would silently drop half of somebody's input, and pins that `calculateExpansion` counts INSTANCES rather than blocks |
| `__check-terraform-blocks.ts` | 132 checks, 38 of 38 mutations killed. The generated `dynamic` block is asserted to emit `ingress.value` and NEVER `each.value`, because a generator that emits code which does not work is worse than one that emits nothing. The `check`-is-a-warning finding is asserted on every input |
| `__check-terraform-refactor.ts` | 128 checks, 29 of 29 mutations killed. The load-bearing pair: a conditional `count` must NOT be offered for conversion, and a real one must ALWAYS emit `moved` blocks. Also pins that a `moved` type change and a cycle are rejected while a chain is legal, three outcomes that look alike |
| `__check-terraform-generate.ts` | 128 checks, 28 of 28 mutations killed. Asserts the provider source table in both directions (`docker` flagged, `kubernetes` not), and that `.terraform*` is critical while `.terraform/` is silent, because inverting that pair would tell people to break their own repository |
| `__check-terraform-migrate.ts` | 102 checks, 27 of 27 mutations killed. The fork point is tested from either side of 1.6, and `parseLiteral` is asserted to LEAVE OUT anything it cannot parse rather than emit a plausible value. String escapes and trailing content each have their own check |
| `__check-terraform-refs.ts` | 152 checks, 24 of 24 mutations killed. Pins that `~> 1.2` and `~> 1.2.0` allow different ranges, and that a `--from`-style false positive cannot happen for import ids either. The cidr arithmetic is checked against hand-worked values, never against a second call of the same function |
| `__check-terraform-files.ts` | 144 checks, 25 of 25 mutations killed. `zh` versus `h1` is asserted in both directions, since inverting it would give confidently wrong advice. Also pins that block bodies are excluded from tfvars parsing, and that a credential value is never echoed |
| `__check-terraform-json.ts` | 107 checks, 23 mutations killed. `after_unknown` and `*_sensitive` are boolean trees of identical shape and opposite meaning, so both have negative controls. The leak check asserts a six-character FRAGMENT as well as the whole secret, because an evidence field built from a slice of the input leaks the front of it and passes a whole-string check |
| `__check-scenarios.ts` | 70 checks over 6 scenarios. `expectOutcome` is to a scenario what `expectFinding` is to an example: every one is run through the real `evaluate()`, so a card labelled "an explicit Deny wins" that evaluates to allowed fails the build. It also asserts the `data-eval-*` markup contract the loader writes into, which no unit test would catch |
| `__check-aws-ecs.ts` | 108 checks, 58 of 58 mutations killed. The Fargate table is asserted at every tier's floor, ceiling and step, in BOTH directions, because 512 MiB is legal at 256 CPU units and not at 512 |
| `__check-aws-s3-tools.ts` | 94 checks, 47 of 47 mutations killed. The minimum-duration arithmetic is pinned at the boundary in both directions, since firing one day late would tell people to keep data longer for nothing |
| `__check-azure.ts` | 76 checks. The NotActions finding is asserted in both directions, and the wildcard matcher against Azure's own semantics: `Microsoft.Compute/*` covers `Microsoft.Compute/virtualMachines/read`. One real bug found here: the SAS protocol check used `protocol.includes("http,")`, which is FALSE for `https,http` because the only `http,` in that string is the front of `https,`, so the substring test missed the one value it most needed to catch. One test was wrong too, expecting silence from a wildcard role with only one escalation family subtracted |
| `__check-gcp.ts` | 61 checks. `allAuthenticatedUsers` has to fire on exactly that member and nothing else, because it is the finding most likely to be dismissed by someone who reads it as "everyone in my org". Workload identity federation is the recommendation and must NOT be reported as a permanent credential. The key analyzer is asserted to never echo the PEM body while still printing the key id, which is what you revoke |
| `__check-github-actions.ts` | 78 checks. Both critical findings are asserted with near-misses: a `pull_request` workflow checking out the head is FINE, and a `pull_request_target` workflow that does not check out the head is fine. Only the combination is the hole. Trusted context such as `github.sha` must not trip the injection rule, and the safe env-variable pattern must not either. Billing is pinned to hand-worked figures: 600 runs of 3 jobs at 4 minutes is 7,200 wall minutes and 72,000 charged on macOS |
| `__check-postgres.ts` | 44 checks. The work_mem multiplier is proved rather than asserted: at 12 GB, 400 connections and 8 MB, one sort node fits and four do not, so the sort count alone decides it. The loops arithmetic is pinned to 1.598 ms times 2,000 loops equals 3,196 ms. One real bug was found here: the `Execution Time` regex was written `(?:Execution|Total runtime)[ T]ime:`, which matches NEITHER, so the finding built on it could never fire and the negative assertion beside it passed for the same wrong reason |
| `__check-jq.ts` | 119 checks, and **every expectation was verified against real jq**. node-jq was installed in a scratch directory and a differential sweep of 82 filters over one document reached 82/82 agreement; these values come from that run rather than from this implementation. The sweep earned its keep immediately by finding `.items[-1]`, a negative index, which failed to parse because the tokenizer emits `-` as punctuation and the parser had no negative-literal case. node-jq is NOT a dependency |
| `__check-otel-collector.ts` | 46 checks, 4 of 4 mutations killed. The unused-component rule is asserted in both directions, because a false positive on a wired component would train people to ignore the tool. A connector referenced as an exporter in one pipeline and a receiver in another must NOT be reported unused, which is the case a per-kind check gets wrong. One test string was itself wrong first: inserting a receiver between a key and its own children is a YAML nesting error, so the config never parsed and the check reported a missing finding |
| `__check-email-auth.ts` | 121 checks. Lookup counts are worked BY HAND rather than recorded from the parser: include, a, mx, ptr, exists and redirect each cost one, and ip4, ip6 and all cost nothing. `redirect=` is a modifier using `=` rather than a mechanism using `:`, and parsing it wrongly hides a lookup. An unrelated TXT record pasted alongside must not count as a second SPF record. The DKIM half asserts key SIZE against RSA keys generated once and checked in as literals, because a DER walk that reads the wrong INTEGER still produces a number. Two mutations survived here and both were acted on: one proved a base64 character-class guard was dead code in front of `atob` and it was deleted, and the other showed the quoted-string join was untestable until a fixture split a chunk mid-token, which is where 255 bytes actually falls |
| `__check-dns-records.ts` | 84 checks, 9 of 9 mutations caught. Weighted towards the PARSER, because it decides what every rule then sees: the assertions are on resolved names and resolved TTLs rather than on a record count, since a count is exactly what a wrong parse still gets right. Both directions on every rule that could produce a false positive, including that RRSIG beside a CNAME is legal, that a day-long TTL on an NS is ordinary, and that two SPF records at different names are fine |
| `__check-llm-planning.ts` | 119 checks, 17 of 17 mutations caught, over `vector-db.ts`, `agent-loop.ts` and `fine-tuning.ts`. Every total is checked against a value derived BY HAND in the comment above it, because a plausible wrong answer from a calculator is indistinguishable from a right one. The three that carry the most weight: 144.53 bytes of HNSW graph per vector at M=16, asserted at M=4 as well where the upper-layer term is 13% rather than 3%; 566,000 input tokens over 20 turns, where a linear model gives 110,000; and the same fine-tune priced against a cached and an uncached prompt, which is the input that flips the recommendation |
| `__check-cors.ts` | 70 checks, covering `cors.ts` and `rag-chunking.ts`. Every CORS rule is asserted in BOTH directions, because a checker that only ever answers "blocked, here is why" passes a one-directional suite and is useless. The chunking arithmetic is pinned to a hand-worked count: 2000 tokens at 512 with 64 overlap is 5 chunks, not 4, and a test recording the function's own output would never notice |
| `__check-promql.ts` | 113 checks, 6 of 6 mutations killed. Every rule has a NEGATIVE assertion beside its positive one, plus near-misses built to trip a regex implementation: `rate(` inside a string literal, and a correct `sum(rate(...))` that a naive nesting check flags. Two parser bugs were found this way, both real PromQL that failed to parse: a leading colon swallowed the `:5m` of a subquery, and a subquery over an EXPRESSION rather than a selector. A surviving mutation also exposed two unreachable guards in the anchored-regex rule, which were dead code dressed as caution |
| `__check-prometheus-relabel.ts` | 78 checks, 5 of 5 mutations killed. Anchoring is asserted in BOTH directions, because a one-directional check passes against an implementation that never anchors. hashmod is pinned to PUBLISHED FNV-1a 64 vectors rather than to this code's own output: a wrong hash still produces a number and still distributes targets, it just disagrees with Prometheus, so every shard would scrape the wrong set with nothing looking broken. Three assertions here were wrong before the code was: two used a regex with no capture group against the default `$1` replacement, which correctly deletes the label |
| `__check-llm-tokens.ts` | 46 checks, 3 of 3 mutations killed. Counts are PUBLISHED VECTORS rather than values recorded from a run: hello world is [15339, 1917] in cl100k_base and [24912, 2375] in o200k_base, which are facts about the vocabularies and not about this code. Asserts the special-literal path in both directions, because the encoder THROWS on `<|endoftext|>` by default and a visitor pasting a real prompt would otherwise get a stack trace instead of a count. Also checks the page's claim that o200k is cheaper on Japanese, rather than repeating it |
| `__check-llm-vram.ts` | 80 checks, 3 of 3 mutations killed. The strongest assertion RECOMPUTES each architecture row's parameter count from its dimensions and compares it against the published total, which the dimensions never feed into. A wrong layer count, hidden size or vocab moves the computed total by billions, so a row that reproduces its own advertised size is almost certainly right. The KV arithmetic is pinned to a hand-worked figure: 70B at 8k fp16 is exactly 2,684,354,560 bytes |
| `__check-llm-hardware.ts` | 132 checks, 17 of 18 mutations killed, the survivor proved EQUIVALENT and recorded in the file rather than chased. Half of it tests the generated DATA rather than the code, because three scripts fetch these datasets and a half-successful fetch leaves a row that is structurally perfect and numerically absurd. A KV class may not claim more layers than its model has, a quant median must lie inside its own measured range, and every derived bandwidth must recompute from the arithmetic its own note states, which is what stops an AMD card shipping at exactly double on a GDDR6X multiplier. The sweep earned its place immediately: returning the failing bound of the bisection in `maxContextThatFits` survived the first version, because every case tested fit the model's whole context and returned early without reaching the search |
| `__check-s3-policy.ts` | 34 checks, 3 of 3 mutations killed. Added 2026-08-17 because `generateS3Policy` had NO harness, which is how three guardrails shipped in a form that does not guard. All three were the absent-key rule: a Deny built on a plain `StringNotEquals` does not match when the key is missing, so the SSE-KMS statement permitted every header-less upload and the VPC endpoint and organization statements permitted the internet. Each assertion names the operator rather than grepping for a keyword, because "the policy mentions Null" passes on a Null in the wrong statement |
| `__check-aws-serverless.ts` | 161 checks, 86 of 86 mutations killed. The EventBridge matcher is an implementation, so every operator is asserted in BOTH directions, and prefix and suffix are pinned against a mid-string value that a substring match would accept |
| `__check-aws-misc.ts` | 124 checks, 71 of 71 mutations killed. The capacity assertions sit ON the 4 KB and 1 KB rounding boundaries rather than in the middle of a unit |
| `__check-aws-identity.ts` | 116 checks, 31 of 31 mutations killed. AKIA versus ASIA is asserted on the TITLE as well as the severity, since inverting the pair would tell people to relax about the permanent one. The KMS delegation check is pinned against a root principal with a NARROW action, which must still count as no delegation |
| `__check-aws-network.ts` | 67 checks, 22 of 22 mutations killed. Both the IPv4 and IPv6 forms of "open to the world" are asserted, and the ACL ordering rule is tested with a deny before an allow AND an allow before a deny |
| `__check-docker-config-gen.ts` | 99 checks, 23 of 23 mutations killed. The `json-file` and `local` rotation claims are asserted on the TITLE as well as the detail, since a mutation to one and not the other would otherwise survive. The Alpine branch has its own USER and `--chown` assertions, because a string replace in the module only hits the first of two code paths |
| `__check-docker-capacity.ts` | 83 checks, 22 of 22 mutations killed. Every figure is worked out by hand: 100 anonymous pulls per 6 hours, and 50 tags of a 100 MiB base plus a 10 MiB layer costing 600 MiB rather than 5.37 GiB |
| `__check-docker-convert.ts` | 100 checks, 23 of 23 mutations killed. Pins both halves of the reachability claim, since people believe the opposite of each at different times: services on a shared network reach each other on any port, and `expose` restricts nothing |
| `__check-docker-build.ts` | 99 checks, 26 of 26 mutations killed. `compilePattern` is tested DIRECTLY rather than only through findings, because the star-does-not-cross-a-slash rule is the whole point and a finding could pass while the matcher was wrong. One check asserts the credential line is redacted rather than excerpted |
| `__check-docker-registry.ts` | 102 checks, 23 of 23 mutations killed. `decodeRegistryToken` takes an explicit `now`, so nothing depends on when the harness runs. Pins that an arm64-only image is not told it lacks arm64, and that a JWT needs a JSON header rather than merely three dot-separated parts |
| `__check-docker-ops.ts` | 121 checks, 31 of 31 mutations killed. Time-to-unhealthy and the 31-network capacity are both worked out by hand. The history analyzer's rendered table is asserted to redact a credential, since that is the one place a tool about leaks could leak |
| `__check-docker-runtime.ts` | 132 checks, 35 of 35 mutations killed. Each claim is pinned from BOTH directions, since inverting any of them would give confidently wrong advice: shell form versus exec form for PID 1, `0.0.0.0` versus an explicit bind for the firewall finding, and exit 137 naming BOTH the OOM killer and the stop timeout, because naming one sends half its readers the wrong way |
| `__check-docker-limits.ts` | 90 checks, 27 of 27 mutations killed. Pure arithmetic, so every expected value is worked out by hand: `--cpus=1.5` is quota 150000 over period 100000, and `512m` is 536,870,912 bytes because the suffixes are binary |
| `__check-compose-vars.ts` | 89 checks, 28 of 28 mutations killed. The `${VAR:-x}` and `${VAR-x}` pair is separated by an empty-but-set variable, which is the only input that tells them apart, and the merge rules are asserted for an appended key and a replaced key in the same test file |
| `__check-docker-inspect.ts` | 95 checks, 10 of 10 mutations killed. The two rules a reader would guess backwards are pinned with negative controls: a `--from` target with a slash or colon is an IMAGE and must stay silent, and in `.dockerignore` the LAST matching pattern wins so ordering assertions are load-bearing. One check asserts the credential value is never echoed |
| `__check-terraform-inspect.ts` | 69 checks. Pins the rule that `version` works only for registry sources, which is the commonest module mistake and looks correct in review, and asserts backend interpolation is caught in BOTH the `${var.x}` and bare `var.x` forms. Every finding has a negative control |
| `__check-codec.ts` | 82 checks. RFC 4648 section 10 test vectors for base32 in both directions, round trips through emoji and CJK, and the near-identical variants asserted against each other rather than against themselves. Found two real bugs: base32 guessed its own direction and got the RFC's own vectors backwards, and a control-byte character class had made the source file BINARY to grep. 7 of 7 applied mutations caught |
| `__check-mcp.ts` | 176 checks over all three MCP modules. The strongest part is RFC 6570 expansion asserted row by row against the specification's own example table, which is the one oracle here that was not written while looking at the implementation. Also pins the MCP-versus-JSON-RPC differences, and that a pasted credential never reaches a finding or the generated config. 11 of 11 mutations caught, including one that only died after a test was fixed: `String(2.0)` is `"2"` in JavaScript, so the numeric-jsonrpc case passed for the wrong reason until an array holding `"2.0"` was added |
| `__check-mcp-http.ts` | 139 checks, 8 of 8 mutations caught, over `mcp-http.ts`, `mcp-scaffold.ts`, `chat-template.ts` and `llm-rate-limit-headers.ts`. The rendered templates are asserted as exact strings rather than by substring, because a template that emits the right tokens in the wrong order is the failure mode. Two real bugs found here: both header parsers read the request line's URL as a header because it contains a colon, and the chat renderer lost every message after the first, since `parseParams` is line-based and a conversation is not |
| `__check-mcp-poison.ts` | 99 checks, 22 of 22 mutations killed. Every signal is asserted in BOTH directions, and the negative half is the one that decides whether the tool is usable: a webhook tool that really does post to a URL, a description that links to its documentation, and a real regex `pattern` all have to come back clean, because a scanner that flags them gets switched off and then protects nothing. The sweep found three gaps: nothing checked that the separator normalisation preserves LENGTH, nothing checked that a destination without a verb stays quiet, and the fingerprint reorder test shuffled top-level keys, which the fixed field order normalises anyway, so the sort it existed to exercise was never reached |
| `__check-mcp-result.ts` | 100 checks, 25 of 25 mutations killed. Half of it tests an implementation rather than a rule set, so integer against number is asserted in both directions, every bound is tested AT the boundary and one step either side, and a nested violation must report its own path rather than the root. The sweep found three things: a text block containing prose rather than the serialized JSON left the compatibility rule unmet and reported nothing, a type mismatch on a string could not detect a runaway descent because a string skips the object branch anyway, and testing `minimum` only well below and exactly equal left the off-by-one untested |
| `__check-llm-serving.ts` | 116 checks, 15 of 15 mutations caught. The generated text is asserted on exact substrings, because `anthropic/claude-sonnet-5` and `claude-sonnet-5` differ by nine characters and route to different companies. The vLLM memory figures are derived BY HAND in the comments: 131,072 bytes of KV cache per token per sequence for Llama 3.1 8B, which is 2 x 32 layers x 8 KV heads x 128 head dim x 2 bytes, and would be four times that if kvHeads were read as heads. Also asserts, on all three generators, that a credential pasted into a field never reaches the output |
| `__check-cloud-network.ts` | 105 checks, 17 of 17 mutations caught, over `azure-network.ts` and `gcp-network.ts`. Weighted towards where the two clouds DISAGREE, since that is where a rule carried across is silently wrong. Every rule that could produce a false positive is asserted in both directions, and one of those found a real bug: the deciding-rule lookup ignored the source, so a deny scoped to a private range suppressed an internet exposure finding, and a GCP rule allowing SSH from the IAP range suppressed one allowing it from 0.0.0.0/0. A worked example caught it, not a check |
| `__check-azure-ops.ts` | 96 checks, 14 of 14 mutations caught. The naming half asserts the DISAGREEMENTS rather than one type's rules, because a rule table is easy to get subtly wrong in a way that passes any check written against a single type. The storage half asserts the early deletion penalty at the boundary in both directions: exactly the minimum is free, one day short is not, and a false positive there would fire on every correct archive policy there is. One mutation was retired as an EQUIVALENT MUTANT rather than chased: `>=` and `>` return the same 0 at the boundary because `minimum - minimum` is 0 |
| `__check-gcp-ops.ts` | 149 checks, 16 of 16 mutations caught. The name parser is asserted on RESOLVED fields, because all four forms produce a plausible object from a wrong parse. The heaviest single assertion is that `cpu-throttling: "false"` means always allocated, in both directions, since the inverted reading is the reassuring one and would report the default configuration as safe. Two real gaps were found by mutations that survived the first run: the API version segments in a self link were not asserted away, only asserted not to shift the project, and an empty-string push endpoint was untested |
| `__check-cloud-sizing.ts` | 133 checks, 12 of 12 mutations caught, over `azure-sizing.ts` and `gcp-compute.ts`. Both decoders produce a confident plausible answer from a wrong parse, so the assertions are on PARSED FIELDS rather than on whether a finding appeared. The Cosmos partition arithmetic is derived by hand in the comments, including the case a throughput-only calculation gets wrong: 5,000 RU/s over 500 GB is ten partitions at 500 RU/s each. One surviving mutation proved a `family !== "B"` guard unreachable, because every burstable SKU that ships carries an `s`, and it was deleted |
| `__check-llm.ts` | 119 checks over the four budget calculators, the three wire tools and both cost tools. Reads the cache break-even out of the library's own output rather than recomputing the formula in the harness, which is the difference between an assertion and a call compared to itself; the first version did the latter and a mutation survived. Also pins the non-monotonic cache minimum, the hand-computed cost totals, and that a tool-argument stream is concatenated rather than overwritten. 12 of 12 mutations caught |

> **Verifying a loader, not a function.** `__check-scenarios.ts` proves the evaluator's logic and the `data-eval-*` markup contract, and it cannot prove that clicking "Load this" fills the right field. That needs a DOM. The way it was checked on 2026-07-30: the checks live in `scripts/browser/`. jsdom is installed in a SCRATCH directory, never as a dependency, and found via `JSDOM_DIR`. They load a real file out of `dist/`, bundle each shipped `_astro` chunk to an IIFE with the repo's own esbuild, eval it in the window, then click every button and read the result back. 69 assertions for the scenario loader and 29 for the theme toggle, including that the rendered verdict agrees with the badge on the card. Re-run after any change to `scenario-loader.ts`, `PolicyEvaluator.astro`, `Nav.astro` or the theme CSS.

A scratch harness written to chase one bug should still be deleted. The
distinction being drawn, if the decision goes that way, is between a harness
that answered a question and one that pins an answer somebody could break.

## Deliberately absent

- **No sample or demo inputs.** An earlier revision had a row of them, then a
  grouped dropdown. Both were cut: a tool whose whole promise is "paste your
  file" should not open with a menu of somebody else's files.
- **No email gate, no account, no gated export.** Top of funnel, not a form.
- **No full Kubernetes OpenAPI validation.** It would mean shipping megabytes
  of schema and being wrong about which cluster version the visitor runs.
  `kubeconform` is the right tool for that and the FAQ says so.
- **No `terraform validate` equivalent.** That needs provider schemas and an
  initialised working directory. The FAQ is explicit that these are different
  questions and you want both.
