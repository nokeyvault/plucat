# Next session

**Start here.** This is the entry point. It is rewritten whenever it drifts from
the tree rather than appended to, because a 500-line file of stacked status
notes is one nobody reads to the bottom of. Everything below was measured.

Last rewritten 2026-07-30, after the AWS batch, the theme toggle and a
round of doc corrections. Everything below was measured against the tree on
that date, not carried over.

---

## What this is

**CloudOps Toolkit**, at **https://www.cloudopstoolkit.com**. The canonical URL
form is **www with NO trailing slash**; five things have to agree on that and
`SEO-STANDARDS.md` rule 6 lists them. A static Astro site of free
browser-based tools for cloud config. 350 built pages, **312 live tools**.

Renamed from Plucat on 2026-07-29, before the domain was pointed. There is no
`plucat` string anywhere in the repo or the build. If one appears, something was
restored from an old copy.

**The hard rule, above everything else:** nothing ever calls our own server. No
API route, no data endpoint, no serverless function, no form post. A tool may
call a third party directly from the visitor's browser under the five conditions
in `src/lib/tools/README.md`. No tool does today.

---

## The other files, and when to read them

| File | Read it when |
|---|---|
| `src/lib/tools/README.md` | Writing an engine module. The quality bar, and every judgement call already taken |
| `TOOL-PAGE-PATTERN.md` | Adding a tool page. Section order, examples, mistakes, Astro traps |
| `SEO-STANDARDS.md` | Writing a title or description, or acting on any SEO audit |
| `KAFKA.md` `KUBERNETES.md` `REDIS.md` `DOCKER.md` `TERRAFORM.md` | Choosing what to build. GENERATED, see below |
| `CONTENT-MAINTENANCE.md` | Adding a page that restates somebody else's facts, or wondering which pages go stale on their own |
| `HANDOFF.md` | Looking for the harness table or module inventory |
| `WHY.md` | Questioning a product decision that already has an answer |
| `BLOG-QUEUE.md` | Writing prose rather than a tool |

**The roadmap files are generated. Never hand-edit them:**

```bash
node scripts/roadmap-status.mjs
```

The planned lists live inside that script. Status is MEASURED: a tool counts as
done only when `src/pages/<slug>.astro` exists AND the registry carries the slug
as `live`. Every hand-kept status list in this repo has been wrong at least once.

---

## Where the work stands

### Tools built

| Category | Live |
|---|---:|
| Kafka | 73 |
| Kubernetes | 55 |
| Redis | 53 |
| Docker | 36 |
| Terraform | 35 |
| AWS | 20 |
| Encode & decode | 9 |
| MCP | 8 |
| AI infrastructure | 8 |
| Cryptography | 4 |
| General | 4 |
| Data formats | 3 |
| Cost & compliance | 2 |
| Web security, Secrets | 1 each |

**312 live tools, 350 built pages, 177 engine modules, 87 harnesses.**

Against the roadmaps: **Redis 53 of 82**, **Docker 36 of 84**, **Terraform 35
of 74**. Kafka and Kubernetes are effectively complete against theirs.

The same table lives in README.md and is GENERATED there by
`node scripts/readme-categories.mjs`. This one is by hand, so if the two
disagree, README.md is right: `npm run check` verifies it against the registry
and does not verify this one.

**MCP, AI infrastructure and Cost & compliance were added on 2026-07-30** and
have no roadmap file, deliberately. The MCP protocol surface is small enough to
be nearly covered by eight tools; the AI ones are the deterministic developer
tooling only, which is the boundary the owner set. See the decisions below.

### Tool page pattern

- **Examples: 233 of the 241 tools that can take one.** The other 8
  structurally cannot; each reason is in `TOOL-PAGE-PATTERN.md` and
  `npm run check` names them every run.
- **Mistakes: 312 of 312. Complete.**
- **Scenarios: 1.** A second mechanism, added 2026-07-30 for tools whose input
  is a set of FIELDS rather than one pasted document. See the note below.
- **Unservable: 70.** Live tools that no example loader can serve, almost all
  generators driven by a form. `npm run check` now NAMES this number instead
  of dropping those tools from the denominator, which is what let the coverage
  line read 100% while the IAM policy evaluator had nothing.

A new tool ships with examples and mistakes at the point it is added.

### Blog

**Thirteen posts**, up from one. Twelve were written on 2026-07-30 across MCP,
AI infrastructure, Redis, Kubernetes, Kafka, Docker and AWS. Every one ties to a
tool that exists and links to it, so the internal linking is real rather than
decorative. They are globbed from `src/pages/blog/*.md` and need no registration
anywhere.

### SEO and metadata

Finished 2026-07-29. Descriptions over 160 characters went **189 to 0**, titles
missing their platform keyword **63 to 0**, empty `h2` **121 to 0**, and
`og:image` now exists on all 203 pages. The nav script dropped from 127 kB to
under 1 kB by loading the search index on focus.

Both metadata rules are HARD FAILURES in `npm run check`, so neither can
regress and a new tool cannot reintroduce them.

---

## Decisions taken on 2026-07-30

Recorded here so they are not reopened by the next person who notices the gap.

- **No token counter.** An exact one needs the real BPE vocabulary, which is
  roughly a megabyte gzipped against a current largest chunk of 108 kB. An
  approximate one, characters divided by four, fails the quality bar: it is
  wrong by a wide and unpredictable margin on code and on non-English text, and
  a confidently wrong token count is worse than none. Deferred until there is
  Search Console traffic to justify the weight. **Every AI tool therefore takes
  token counts as input and says on the page why it will not guess**, which is
  the honest version and is also load-bearing for the no-backend promise.
- **CIS Benchmark Explorer cut, not built.** It was one of the two `soon` cards.
  Two reasons: CIS control text is licensed by the Center for Internet Security
  with redistribution terms, and the page would have been a lookup table of
  exactly the kind removed the day before. The Cloud Tagging Policy Validator
  took its slot, which keeps Cost & compliance from being a one-tool category.
- **MCP and AI are two categories, not one.** "MCP config validator" is its own
  query set and should not land on a category page half about token costs. MCP
  is also arguably ops rather than AI: it is config files, JSON-RPC frames and
  transports, which is what the rest of this site is.
- **No bundled cloud price list.** The waste calculator takes the visitor's own
  rates and EXCLUDES any category given a count without one, rather than
  estimating. Per-hour rates differ by provider, region, family, commitment and
  negotiated discount, and a table on a static page rots with nothing to notice.
  The one price table that does exist, in `llm-budget.ts`, carries the date it
  was checked and is overridden by any rate the visitor enters.

### Later on 2026-07-30

- **The storage rule now has exactly one exception, and it is enforced.** The
  theme toggle needs to remember your choice across 350 full page loads, which
  is impossible without storage. The rule was narrowed from "no storage" to
  **no storage of anything derived from your input**, with one permitted key,
  `cot-theme`, holding `light` or `dark`. `npm run check` scans built HTML
  AND chunks and fails on any other key or on any use of cookies or indexedDB.
  `privacy.astro` was corrected: it had said "no local storage", which the
  toggle would have made false. If a second key is ever proposed, the test is
  whether it could be reconstructed from tool input; if it could, the answer is
  no.
- **Dark mode is done entirely in tokens, and `dark:` is banned.** Every
  Tailwind 4 colour utility compiles to `var(--color-*)`, including
  `bg-white`, so one block in `global.css` themes all 350 pages using CSS
  `light-dark()`. There is not one `dark:` variant in the repo and there
  should never be: if you reach for it, the TOKEN is wrong. Two things must not
  flip and have fixed tokens, `--color-code` and `--color-onfill`. The default
  follows the operating system in pure CSS, so it is right with JavaScript
  disabled.
- **Contrast is checked by the build now, not by a comment.** Lighthouse
  reported the accent colour against about forty elements. `text-brand-600`
  was 3.56:1 on white while a comment in `global.css` claimed 4.6:1. The light
  half moved to `#c54709` (4.91:1 on white, 4.70:1 on the tinted sections);
  the dark half was already 7.61:1 and did not move. `npm run check` now
  measures nine text/surface pairs in both themes and fails under 4.5:1.
  Separately, three of the four severity chips were at **1.3:1** on every tool
  page, light text on a pale tint, and were fixed to the `-900` shade.
- **The README category table is generated.** It had drifted to the point of
  being actively misleading: Terraform listed as 1 tool when there were 35, AWS
  as 5 when there were 20, and NO ROW AT ALL for Redis, MCP, AI infrastructure
  or Secrets. Three separate wrong conclusions about the SITE were drawn from
  that FILE. Run `node scripts/readme-categories.mjs`; `npm run check` fails
  if it drifts again.
- **A Format button now has to match what the tool accepts.** `/csp-evaluator`
  offered "Format JSON" on an input that is a `Content-Security-Policy`
  header, so clicking it ran `JSON.parse` on a CSP and flashed a parse error.
  Removed, and a check added across all 46 pages that carry a format button.

---

## Pick up here

### 0. START HERE: pick one of the four open items

Nothing is half-built. The tree is green, `dist/` is current and deployable,
and the Terraform batch that used to be section 0 is done: **Terraform went
from 0 to 35 tools**, then Docker to 36 and AWS to 20. Sections 1 and 2 below
are still accurate about what remains.

The four open items, none of which is started, all of which have the
investigation already done:

**a. Fourteen generators are on the wrong layout.** Audited 2026-07-30. Of 78
generator-style tools, 40 use a form and 33 use a paste-a-document workbench.
Nineteen of those 33 are right, because their input genuinely IS a document:
`terraform-variables-generator` scans your `.tf` for `var.` references, and
no form can express "here is my config". The other **14 take a plain list of
answers and should be forms**: 12 Redis (conf, ACL, maxmemory, persistence,
Lua, TLS, sentinel, cluster, compose, client config, SET builder, ZRANGE
builder), plus `sts-assume-role-builder` and `oci-image-labels-generator`.
The evidence is their own placeholders, e.g. `redis-conf-generator` asks you
to type `role: cache` / `maxmemory: 4gb` into a textarea. Converting needs
the option set for each decided, which is design work, not mechanical.

**b. Homepage discoverability.** The homepage links **69 of 312 tools**,
because it shows a fixed 6 per category regardless of size: Kafka's 73 are
represented by 6. Everything is 2 clicks away and all 312 are in the sitemap,
so nothing is unreachable, but there is no browse-everything page. Two
options: a `/tools` page listing all 312 grouped, linked from nav and footer;
or raise the per-category cap. NOTE before touching this: `Nav.astro` records
that per-category COUNTS were removed deliberately, so putting them back is a
reversal to make knowingly.

**c. The other 70 tools cannot have worked examples at all.** They are forms,
and the example loader only fills a textarea. `tool-scenarios.ts` is the
mechanism that fixed this for the IAM policy evaluator and could be extended,
one form-shaped tool at a time. This overlaps with (a): converting a tool to a
form makes it unservable by the example loader, so do (a) and (c) together or
neither.

**d. Redis and Docker roadmap remainders**, in sections 1 and 2 below.

### 1. Next tool batch, after Terraform

**Redis is 53 of 82.** Two batches shipped on 2026-07-29: ten config
generators (`redis-generate.ts`), then five analyzers and five command
builders (`redis-inspect.ts`, `redis-command-build.ts`).

```
redis-memory-stats-analyzer      redis-bigkeys-analyzer
redis-client-list-analyzer       redis-latency-analyzer
redis-keyspace-analyzer          redis-set-command-builder
redis-zrange-builder             redis-scan-planner
redis-key-name-validator         redis-cluster-compatibility-checker
```

**29 Redis items remain, and 13 of them are REFERENCE PAGES. Do not build
those without deciding first.** `CONTENT-MAINTENANCE.md` registers why:
reference pages restate facts this repository does not own, nothing checks
whether they are current, and the thirteen that already exist are under an
explicit keep-or-cut decision. Adding thirteen more Redis ones would double
a liability that is already open.

That leaves 16 real tools. Also deliberately skipped, and for the same
reason: `redis-command-version-checker` and `redis-deprecation-checker`,
which would need a command table pinned to release versions.

**Still pending from the generator batch:** `redis-rate-limiter-generator`
and `redis-distributed-lock-generator`. Both emit Lua, and the lock needs
the contested Redlock safety argument stated on the page rather than in a
footnote. A writing problem more than an engineering one.

**Two dependency-gated ones:** `redis-lua-script-tester` needs `fengari`
(approved 2026-07-27, run npm i first), and `redis-config-diff` reuses the
ManifestDiff component.

### 2. Reference pages: eleven removed, do not rebuild them

On 2026-07-29 eleven of the fourteen non-tool pages were deleted. The rule,
in the owner's words: **keep what solves something, not an information page**
about error codes, exceptions or API references.

Three remain, all arguments rather than lookup tables:
`crashloopbackoff-guide`, `kafka-delivery-semantics`,
`which-cryptography-algorithm`. `CONTENT-MAINTENANCE.md` has the full
reasoning and the rule for anything new.

**This is why the Redis roadmap's 13 reference pages must not be built.**
They are the same category that was just removed. `REDIS.md` still lists
them because the roadmap script's planned list is hand-maintained; the
status is measured, the plan is not.

### 2. Still open from the audit

- **Consolidation, five judgement calls.** Including
  `kubernetes-schema-validator`, where the slug promises a schema validator and
  the page says it is not one. That one is a bug, not a preference.
- **Performance.** Font preload, the 85 kB 404, and **95 pages over 120 kB** of
  HTML. That was 140 before the support CTA came off every tool page on
  2026-07-29, which is worth remembering: the largest single win so far came
  from deleting markup, not from optimising it.

All detailed in `SEO-STANDARDS.md`.

### 3. Blocked on the owner

- **Search Console is not set up.** It verifies by DNS record, ships no tracking
  script, and does not touch the privacy promise. Without it there is no way to
  measure whether a title change helped, which is why "test Free Online in
  titles" was not actioned.
- **The domain is bought but not pointed.** The build is already correct for it.
  Order matters: certificate FIRST, then DNS. The HTTPS redirect is live in
  `.htaccess`, and an HTTPS redirect without a certificate makes the site
  unreachable rather than insecure.

  **The rewrite rules have never run against a real server.** They are coherent
  and every `RewriteCond` binds to the rule it should, but LiteSpeed's
  implementation and Hostinger's base config decide the rest. Check these four
  before anything else:

  ```
  http://cloudopstoolkit.com/redis-memory-calculator       -> 301 to https://www..., no slash
  https://cloudopstoolkit.com/redis-memory-calculator      -> 301 to https://www...
  https://www.cloudopstoolkit.com/redis-memory-calculator/ -> 301, slash removed
  https://www.cloudopstoolkit.com/redis-memory-calculator  -> 200
  ```

  If the last one 404s, `DirectorySlash Off` is not taking effect and rule 4 in
  `.htaccess` needs adjusting.

---

## Verifying

```bash
npm run build          # 350 pages
npm run check          # expect 0 problems
node scripts/roadmap-status.mjs

# every harness, 87 of them (86 named __check-*.ts, plus __check.ts)
for f in src/lib/tools/__check*.ts; do
  n=$(basename "$f" .ts)
  npx esbuild "$f" --bundle --platform=node --format=esm \
    --define:import.meta.env='{}' --outfile="$TEMP/$n.mjs" --log-level=error \
    && node "$TEMP/$n.mjs"
done
```

Two things `npm run check` cannot do, so they are run by hand from the
repo, with jsdom resolved from a scratch directory (jsdom is installed THERE, never as a dependency):

```bash
# jsdom is NOT a dependency. Install it once in a scratch dir, then point at it:
mkdir -p /tmp/oracle && (cd /tmp/oracle && npm init -y >/dev/null && npm i jsdom)

JSDOM_DIR=/tmp/oracle node scripts/browser/drive-theme.mjs      # 29 checks
JSDOM_DIR=/tmp/oracle node scripts/browser/drive-scenarios.mjs  # 69 checks
```

Both load a real file out of `dist/`, run the shipped scripts against it and
click things. Re-run them after touching `scenario-loader.ts`,
`PolicyEvaluator.astro`, `Nav.astro` or the theme CSS. The method is written
up in `src/lib/tools/README.md`.

`npx tsc --noEmit` reports about 70 errors. All are pre-existing classes:
`process` and `Buffer` in node-run harnesses, `.astro` imports from data files,
and an Astro plugin typing mismatch. None are in shipped code. Do not "fix"
them by adding `@types/node` without reading why they are there.

---

## Traps, every one of which has already cost time here

**A green build is not evidence.** Astro silently dropped a `<script>` twice:
once from a component whose whole template is a single `{cond && (...)}`
expression, once from a layout placed after `</Base>`. Both builds reported
success while every button was inert.

**But do not grep only the chunks.** That trap has a second half, found
2026-07-30: Astro INLINES a small component script into the page instead of
emitting a chunk. Grepping `dist/_astro/*.js` for the theme toggle returned
nothing and looked exactly like the failure above, when in fact the script had
shipped fine, inside the HTML. Search both:

```bash
grep -rl "your-hook-name" dist/_astro/*.js dist/**/*.html
```

The same mistake was in the storage sweep documented in
`src/lib/tools/README.md`, which checked only the chunks and would have missed
the one storage call on the site. Both are fixed.

**Shell escaping eats replacements silently.** A `$` inside a double-quoted
`node -e`, a backslash in a regex, an escaped dot in a hostname: all have
produced scripts that exited 0 and changed nothing. One of them left `.htaccess`
with a `RewriteRule` whose `RewriteCond` was still commented, which redirects
every request. Write the script to a file, build escapes with
`String.fromCharCode`, and make it report NO CHANGE loudly.

**A first all-green harness run proves it runs, not that it discriminates.**
Mutation-test it. Every batch here has found real assertion gaps that way,
including a test that compared a call to itself and a units check that passed
under a decimal-versus-binary bug because it only matched a substring.

**Probe for real finding ids before writing examples.** Guessing costs a cycle,
and a wrong INPUT SHAPE is worse than a wrong id because it produces findings
that look correct. tsc caught one where a topics array should have been a `Map`,
and the example only "demonstrated" its finding because of the bug.

**Raw control bytes make a file binary to grep**, so every text sweep silently
skips it. `npm run check` catches this; build such bytes with
`String.fromCharCode`.

**A check that fails on 80 things trains everyone to ignore the file.** Use a
ratchet whose budget can only go down, and delete the ratchet when it reaches
zero.

**A count check anchored on a hardcoded word breaks silently when the number
grows.** `check-consistency.mjs` matched `**One hundred and ... live tools**`,
so passing 200 made the pattern stop matching entirely. It reported that it
could no longer verify rather than reporting a wrong number, which is the right
failure mode, but the anchor now covers the hundreds word too.

**An audit script goes stale as the pages improve.** `seo-audit.mjs` in the
scratchpad reported 212 of 213 pages with a broken JSON-LD url. Nothing was
broken: adding BreadcrumbList put a site-level `WebSite` entity first, and the
script was reading the first `url` it found. It also measured titles encoded,
so `&amp;` made a 58 character title read as 62. Both are fixed. Check the
script before believing a sudden mass failure.

**Re-measure an audit before scoping from it.** The last one under-reported: 188
long descriptions not 185, and 63 unqualified titles not 27. Two of its claims
were simply wrong.
