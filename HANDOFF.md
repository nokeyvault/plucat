# HANDOFF: Plucat state (updated 2026-07-28)

Point-in-time snapshot so this can be picked up cold. Purpose and strategy are
in [WHY.md](WHY.md); how to run it is in [README.md](README.md); the rule
engine is documented in
[`src/lib/tools/README.md`](src/lib/tools/README.md).

## Where it came from

The tools were first built inside the Nuvozy product site and split out here on
2026-07-27, a day later, so the product site could stay a product site and
these could have their own domain and SEO surface. Every analyzer and generator
moved across unchanged; the chrome and theme are new.

**This repo is self-contained and deploys on its own.** It shares no code, no
build and no dependencies with the product site. The only link between them is
an outbound href to nuvozy.com, configured in `src/consts.ts`.

## Not launched

- **Domain not bought yet.** The name is **Plucat** and the site is built for
  `plucat.com`: `astro.config.mjs` defaults to it and `SITE_URL` in
  `src/consts.ts` matches. Canonicals, the sitemap and JSON-LD all derive from
  those, so the registration and DNS are the blocking step, not a code change.
  `SITE` still overrides the origin for a preview or staging host.
- **Nothing links here yet.** The product site deliberately does not link to
  this one until `plucat.com` resolves, because a broken nav item is worse than
  no nav item. That link is a one-line change on that side, and it is documented
  there; nothing in this repo needs to change for it.
- **No analytics.** Nothing measures whether visitors run a tool. This is the
  first real gap and is called out in WHY.md.

## What is built

**One hundred and sixty-three live tools**, at the **root** of the site rather than under
`/tools/`, because here the tools are the site. **180 built pages**: 163 tool
pages, the hub, about, the blog index, one blog post, 12 category pages under
`/category/<key>/`, and a 404 page. The sitemap carries 125 URLs: the 404 is
excluded on purpose, and is reached through the `ErrorDocument` line in
`public/.htaccess` rather than by being linked or indexed. `src/data/tools.ts` holds **165 entries: 163 `live` and
2 `soon`**, and `src/lib/tools/` holds **124 analysis modules** plus
**fifty harnesses**, of which twenty-nine are committed.

Count them with `ls src/lib/tools/__check*.ts`, not `__check-*.ts`. The hyphenated
glob silently omits `__check.ts` itself, which is how a run-everything loop came to
report twenty-seven passes while never building the oldest harness in the project.

`src/data/kafka-configdef/` holds the versioned Kafka ConfigDef dataset added on
2026-07-28: **930 settings across seven kinds and sixteen versions, 2.5 to
4.1**, in fourteen JSON files. It is not a page and adds nothing to any count
above; it is the shared foundation six planned Kafka pages read through, in the
same way `kafka-properties.ts` is for the seven that shipped. The config upgrade
checker is the first page reading it, and loads one kind at a time by dynamic
import so no page carries all seven.

Live tools per category, which is what a reader picking this up cold needs
before the names:

| Category | Live | Notes |
|---|---|---|
| Kubernetes | 60 | Two thirds of the site. Validators, generators, calculators, testers, three reference pages, and the Gateway API, topology, patch and JSONPath tools added 2026-07-27 |
| AWS | 5 | Including the IAM Policy Evaluator, the strongest tool here |
| Networking & scheduling | 4 | CIDR calculator, subnet planner, cron explainer, cron generator |
| Docker | 4 | Dockerfile linter, docker run converter, image reference parser, Compose converter |
| Data formats | 3 | JSON validator, YAML validator, YAML/JSON converter |
| Encode & decode | 3 | Base64, timestamp converter, JWT decoder |
| Cryptography | 2 | Hash generator, algorithm chooser |
| Terraform | 1 | Validator and `terraform fmt` formatter |
| Web security | 1 | CSP evaluator |
| Identifiers | 1 | UUID generator |
| Kafka | 79 | Well over a third of the site and by far the largest category. Seven shipped 2026-07-27 over one shared `.properties` parser. Thirty more on 2026-07-28, and twenty-seven of those came from five shared foundations rather than thirty separate efforts: the versioned ConfigDef dataset behind `kafka-configdef.ts`, `kafka-sizing.ts` (four calculators), `kafka-config-generate.ts` (nine generators over one security block), `kafka-convert.ts` (five small exact tools), `kafka-connect-generate.ts` (four Connect and MirrorMaker tools) and `kafka-ops.ts` (five operational generators). Every generator emits a config provider reference rather than a credential, and every one checks its own output through an analyzer already on this site. Ten more later the same day over three modules: `kafka-calc.ts` (batching, segments, rebalance timing, cost at the visitor's own rates), `kafka-configdef-explore.ts` (the two reference views the ConfigDef dataset was built for) and `kafka-inspect.ts` (OAuth tokens, record headers, topic regex, ACL matrix). Ten more again: `kafka-validate.ts` (Connect config, group id coordinator placement), `kafka-assign.ts` (partition and consumer group assignment, with Kafka's three assignors implemented), `kafka-migrate.ts` (to KRaft, to Strimzi, to Docker Compose) and three reference datasets for protocol error codes, client exceptions and version compatibility |
| Cost & compliance | 0 | Both entries are `soon` |

**The full list of tool names lives in [README.md](README.md) and in the
registry, not here.** It used to be repeated in this file, and repeating
forty-eight names in a second place is how both copies ended up seventeen tools
short of the truth. A count per category rots visibly; a name list rots
invisibly.

Two entries are listed as "In progress" in the nav and on the hub, rendered
unlinked so they set expectation without producing a 404: **Cloud Waste
Calculator** and **CIS Benchmark Explorer**.

`src/data/tools.ts` is the registry. It drives the nav dropdown, the hub, the
footer, the category pages and the sitemap, so adding a tool is one entry plus
one page file.

**The nav dropdown lists categories, not tools.** At twenty-five entries it had
become a wall rather than a menu; a flat list would be one hundred and sixty-three entries now,
so the decision has only got more right. Each category links to
`/category/<key>/`, which is generated from the registry and also targets the
"kubernetes tools" kind of search that the hub, covering everything, was never
going to answer.

**The hub does not have a search box.** This file said it did, and it does not:
`tool-search.ts` is written and finished and **nothing calls it**. None of the
seven `data-search-*` attributes it queries exist in any component or page, and
the built `dist/index.html` contains none of them, so it tree-shakes out and
ships zero bytes.

The design it implements is still the right one, which is why it is an open
decision below rather than a deletion. The hub shows six tools per category and
defers the rest to the category pages, which is right for browsing and wrong for
someone who arrived knowing what they want. No index and no library: a linear
scan over one hundred and thirty-one pre-normalised strings is microseconds. It needs wiring up
or removing, and until one of those happens this paragraph is the honest version.

### What happened after the split

Worth knowing, because it is the reason to distrust any number in these docs
that nobody re-derived. The site launched at fifty tools. A later session added
roughly 30 pages and 36 library modules and did not survive to update the
documentation, so `README.md`, this file, `TOOLS-ROADMAP.md` and the engine
README all sat on stale counts at once, exactly as the engine README's own
"known gaps" note predicted. Every count in this file was re-derived from
`src/data/tools.ts` and `src/pages/` on 2026-07-27 and cross-checked against
the HTML files in `dist/`. Re-derived twice more the same day: after the last
five Kubernetes tools landed, and again after the first seven Kafka ones. Current
measured state is 163 live, 180 HTML files, 124 modules, fifty harnesses, and
every number in this file came from that pass rather than from arithmetic on the
previous one.

The new work is not evenly finished. The pages and the modules are there and
the site builds; **assertion coverage did not keep up**. See "Verifying a
change" below.

## Theme

**Light**, white canvas, **orange** accent, near-black primary buttons, Inter
headings, generous radii, soft tinted shadows. Monospace only in code, output
panels and small labels. Nuvozy is indigo on cool slate, so the two read as
separate properties.

It went through three passes in one day, and the rejected ones are the useful
record:

1. **Dark zinc + amber.** Rejected: hard to read at night.
2. **Light warm stone + amber-700.** Rejected: read as old school. The causes
   were monospace headings, a graph-paper hero background, and `amber-700`
   text, which is brown.
3. **Current:** white + orange, sans headings, one warm radial wash behind the
   hero, cards that lift 2px on hover.

Notes for anyone re-theming again:

- Every tool component refers to `brand-*`, and the neutral scale is a custom
  `ink-*`, so both are one block in `src/styles/global.css`.
- **Watch for prefix collisions.** A mapping that rewrites `text-zinc-50`
  before `text-zinc-500` corrupts the longer class into `text-stone-9000`.
  This happened. Order rules longest-first and grep the built HTML afterwards.
- **Also watch for collapsed hover states.** Mapping both `text-brand-700` and
  `hover:text-brand-700` down to `600` leaves links with no hover feedback.
  This also happened; grep for a base colour equal to its own hover.
- **Contrast is checked, not assumed.** `ink-600` body on white is 7.5:1,
  nothing muted goes below `ink-500` (5.0:1), text accent is `brand-600`
  (4.6:1). `brand-500` on white is ~2:1 and is a fill colour only.

## Performance

No measurement taken yet, but the shape is right: static HTML, CSS inlined by
Astro, self-hosted fonts, no framework, and the only JavaScript on a tool page
is its own analyzer. The hero wash is a CSS gradient rather than an image, and
the card hover is transform-only so it cannot affect CLS.

Worth knowing: **text contrast is an accessibility score, not a performance
score.** They are separate Lighthouse categories, and dull text costs nothing
in the performance number.

## Outbound links

Links to Nuvozy open in a new tab with `rel="noopener"` and deliberately
**not** `noreferrer`: stripping the referrer would hide the referral traffic
this site exists to send.

## Verifying a change

There is no test runner. The analyzers are pure functions, so:

```bash
# write a harness that imports them, then:
npx esbuild src/lib/tools/__check.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile="$TEMP/check.mjs" && node "$TEMP/check.mjs"
```

**This is a Windows project**, so the output goes to `$TEMP` rather than `/tmp`.
Every harness in the tree writes there. Under PowerShell the same variable is
`$env:TEMP`.

**Use `esm` and the `--define`, not `cjs`.** Anything importing a value from
`findings.ts` pulls in `src/consts.ts`, which reads `import.meta.env`. That is
undefined outside Vite and empty under `cjs`, so the harness dies at import
with a confusing `Cannot read properties of undefined` before a single check
runs.

The four assertions worth keeping, each of which caught a real bug during the
original build, are listed in `src/lib/tools/README.md`.

**Coverage is the open engineering gap**, and it is much narrower than it was. As
of 2026-07-29 there are **fifty** `__check*.ts` harnesses in
`src/lib/tools/`, against 124 modules. The table below is the reason to keep
widening it: `netpol.ts` had shipped with three live defects, two of them page
crashes, and it got them because it was one of the modules with no harness.

| Harness | Covers | Checks |
|---|---|---|
| `__check.ts` | The original four assertions, selectors, taints | all pass |
| `__check-names.ts` | Per-kind name rules, derived limits, `generateName` | all pass |
| `__check-capacity.ts` | Both capacity calculators, from their own schemas | 23,777 |
| `__check-contract.ts` | Every analyzer returns a verdict, never throws | 28 |
| `__check-x509.ts` | The certificate century traps, vs OpenSSL and Node | 27 |
| `__check-compose.ts` | command/args inversion, the `512m` trap, no leaked credential | 147 |
| `__check-gateway-api.ts` | pathType mapping, annotations with no equivalent | 143 |
| `__check-topology.ts` | A healthy bundle's edges, each dangling ref by id | 102 |
| `__check-patch.ts` | strategic versus merge on one patch, Pointer escaping | 101 |
| `__check-jsonpath.ts` | The kubernetes.io worked examples, the dialect traps | 240 |
| `__check-kafka-properties.ts` | The shared `.properties` parser, and the BOM | 77 |
| `__check-kafka-config-diff.ts` | acks=-1 equals all, and a removal is a fallback | 48 |
| `__check-confluent-wire.ts` | Big-endian schema id, the protobuf message-index array | 141 |
| `__check-partitioner.ts` | murmur2 against Kafka's own vectors plus a BigInt oracle | 213 |
| `__check-kafka-topic-name.ts` | The 249 boundary, and the `.` against `_` collision | 152 |
| `__check-kafka-replication.ts` | Exact failure tolerances for every acks and ISR pair | 233 |
| `__check-kafka-producer-lint.ts` | The 3.0 default changes, and silent reordering | 135 |
| `__check-kafka-consumer-lint.ts` | The rebalance budget, and auto-commit at-most-once | 159 |
| `__check-kafka-configdef.ts` | The 3.0 and 4.0 default changes and removals, and a structural pass over all 930 settings | 268 |
| `__check-kafka-config-upgrade.ts` | Three severities for one removed setting, and no value echoed into a finding | 215 |
| `__check-kafka-crc.ts` | RFC 3720 vectors, a bitwise oracle, and record batch verification | 157 |
| `__check-kafka-jaas.ts` | The missing semicolon, the mechanism mismatch, and no password in the output | 122 |
| `__check-kafka-sizing.ts` | Disk, partition, cluster and lag arithmetic against hand-computed round numbers, plus every rounding boundary | 293 |
| `__check-kafka-connect-generate.ts` | That tasks.max is reported as a ceiling, that a source has no dead letter queue, and that the SMT chain order is the transforms list | 233 |
| `__check-kafka-ops.ts` | Leadership spread in a reassignment, the Strimzi cluster label, the mTLS principal, and the exactly-once pieces that cannot be configured | 266 |
| `__check-kafka-config-generate.ts` | That no generated config carries a literal credential, that the output passes our own producer, consumer, replication and JAAS analyzers, and that every ACL grant an activity needs reaches the script | 769 |
| `__check-kafka-convert.ts` | The unit each Kafka duration setting takes, the wrong-unit detections, and the Streams internal topic name formula against the 249 character limit | 218 |
| `__check-netpol.ts` | That a malformed `ipBlock.except` neither crashes nor suppresses the `0.0.0.0/0` finding, with the genuine-except negative control, and that the missing-DNS check fires as well as clears | 57 |
| `__check-kafka-calc.ts` | Hand-computed figures for batching, segments, rebalance and cost, every rounding boundary on a non-divisible input, and that no non-finite input reaches the report as NaN or Infinity | 342 |
| `__check-kafka-configdef-explore.ts` | `acks` from both sides of 3.0, unknown against not-yet against removed, and that a setting new in a release is not counted as a changed default | 203 |
| `__check-kafka-inspect.ts` | That the OAuth signature never reaches the output, the refresh floor arithmetic, header wire bytes with the varints, whole-name regex matching, and DENY precedence | 245 |
| `__check-kafka-validate.ts` | Java's String.hashCode against published values, Integer.MIN_VALUE through Kafka's mask rather than Math.abs, the Connect misconfigurations that raise no error, and that no credential value is printed | 160 |
| `__check-kafka-assign.ts` | The three assignors hand-derived from Kafka's algorithms, and a leadership skew found while replica counts are perfectly even | 116 |
| `__check-kafka-migrate.ts` | The authorizer swap, that nothing without a KRaft equivalent is dropped silently, Strimzi's forbidden keys, and Compose listeners on distinct ports | 175 |
| `__check-reference.ts` | All six reference datasets, structurally: duplicate codes, empty groups, missing fields, prose rules and command-block width. Checks no facts, by design | 109 |
| `__check-avro-schema.ts` | Name and namespace resolution, the union default belonging to the first branch, the parsing canonical form written out from the specification's six transformations, and CRC-64-AVRO against its EMPTY constant plus a bit-at-a-time oracle | 114 |
| `__check-avro-binary.ts` | The specification's zig-zag table and its worked example, little-endian floats, 64-bit longs exact and refused past the range, and the wrong-schema signals a decoder can actually produce | 87 |
| `__check-avro-compat.ts` | Reader and writer resolution in both directions, one-way promotion, enum defaults, transitive versus latest-only, and a cross-check that the diff's stated impact agrees with the resolution rules | 83 |
| `__check-avro-tools.ts` | The eight Avro page analyzers: that leftover bytes are the headline, that every generated schema parses, that optionality needs two samples, and one golden sample record | 118 |
| `__check-kafka-cli-build.ts` | The CLI builder and the JAAS generator, both turning on the same invariant: no credential in the output, and no Java property name in a kcat command | 86 |
| `__check-protobuf-wire.ts` | The encoding doc's four worked examples, the varint ladder at every boundary, the ten-byte sign extension, and that a length-delimited field returns every reading rather than one | 119 |
| `__check-protobuf-schema.ts` | A differential against the real compiler, `buf` 1.72.0: every accept-or-reject verdict came from running that source through protobuf itself | 133 |
| `__check-protobuf-json.ts` | 28 golden vectors from the conformance-compliant implementation: same bytes in, same canonical JSON out | 56 |
| `__check-protobuf-to-avro.ts` | That every converted schema parses with this site's own Avro parser, plus the enum ordinal problem and the two types with no Avro equivalent | 62 |
| `__check-diagram-graph.ts` | The layout invariants, since a layout has no oracle: forward edges advance a layer, layering is longest-path, cycles terminate and are marked, crossing reduction beats declaration order, and it is deterministic | 79 |
| `__check-kafka-visualize.ts` | The describe() format as Java prints it, sub-topologies as the repartition count, and Connect source and sink drawing their stages in mirrored order | 71 |
| `__check-ksqldb-smt.ts` | TopicNameMatches as a full match, negate inverting the gate, a tombstone being a null value, and every generated statement passing the tool's own check | 58 |
| `__check-go-template.ts` | Go truthiness, indent against nindent, pipeline argument order, and that every unimplemented construct is reported rather than skipped | 77 |
| `__check-k8s-overlay.ts` | Kustomize transformer order, filesystem references reported not dropped, commonLabels reaching the selector, Helm SemVer, and preferred affinity excluding nothing | 90 |
| `__check-kafka-compression.ts` | The batching before measurement, the ratio arithmetic at both boundaries, and that zstd is reported unmeasurable rather than estimated | 52 |

**Every module added on 2026-07-27 shipped with its own harness**, which is the
first time that has been true here. The five new ones total 733 assertions, and
each was checked for failability rather than accepted on a first green run: the
compose, patch and topology harnesses were verified by injecting one-line
mutations into their libraries (5, 2 and 13 mutations respectively, each caught),
and the JSONPath expectations were written from the kubernetes.io worked examples
before the evaluator existed, which is how a real bug in it was found. `__check-x509.ts` restores the coverage the engine README
had been describing in the present tense for weeks while the file did not exist:
following the "delete the harness afterwards" rule is what removed it, and
because the parser was correct at the time, nothing failed and nobody noticed.
Whether harnesses become permanent files is recorded below as an open decision,
not settled here.

**One caveat on the house-style check.** The em dash sweep,
`grep -rnE "[–—]" src/`, is byte-broken under this shell: the character class
matches any multi-byte character whose first byte is `0xE2`, so every `↗` and `→`
in the tree reports as a hit. It is a false positive, not damage. A correct check
needs a UTF-8-aware pass; the ` ,` sweep beside it is sound and is the one that
actually catches em dash removal damage.

## Open decisions waiting on the owner

Recorded 2026-07-27 so they are not silently dropped.

- **`dist/` is committed.** 199 files and 10 MB as of 2026-07-27, and
  `.gitignore` still holds only `node_modules/` and `.env`. Every build rewrites
  all 87 HTML files, so each commit carries thousands of lines of generated diff
  that bury the source change. This has got worse in exact proportion to the
  site: it was 97 files, 4.1 MB and 45 HTML files when the decision was first
  recorded. Fix: `echo "dist/" >> .gitignore` then `git rm -r --cached dist`.
  Deliberately not done, because changing what a pushed repo tracks is the
  owner's call.
- **`tool-search.ts`: wire it up, or delete it.** 168 lines of finished,
  unreachable code, described above. The navigation gap it was written to close
  is real and got worse as the site grew: the hub shows six tools per category
  out of seventy-two, so someone who arrived knowing they want the CronJob
  generator has to guess a category first. Wiring it up is a component plus a
  JSON script tag of the registry. Deleting it is one file. What is not tenable
  is leaving it, because it reads as a built feature to anyone scanning the
  directory, which is how this file came to claim the search box exists.
- **Whether harnesses are permanent files.** `src/lib/tools/README.md` says
  "Delete the harness afterwards; it is not part of the build". **Five
  `__check-*.ts` files are committed today against 72 modules, so practice has
  moved further away from the written rule.** The x509 harness is the argument:
  the same README described it in the present tense for weeks after somebody
  followed the delete rule and removed it, and because the parser it covered was
  correct the whole time, nothing failed. It has now been rebuilt as
  `__check-x509.ts`. Two readings are still defensible: scratch harnesses keep
  the repo honest about having no test runner, and permanent ones keep the
  assertions that caught real bugs from being lost. **The rule has still not been
  changed**, and a note beside it in the engine README now lists what exists and
  points here. Deciding it also settles whether `__check-*.ts` belongs in
  `.gitignore` or in the build.
- **Kustomize Build and Helm Chart Validator.** The last two Kubernetes items
  on the original roadmap. Both were argued against: only simple Kustomize
  overlays are feasible, and Helm linting cannot render templates, so neither
  answers the question people actually have. No decision taken. Note that the
  Helm Chart **Scaffold** Generator shipping does not resolve this: scaffolding
  writes a chart, validating reads one, and the objection was about rendering.
- **Tier C of the candidate list** in TOOLS-ROADMAP.md. Four of the seven items
  are still open: the per-API-version schema validator, the Go template tester,
  the cluster cost estimator and the kubectl cheat sheet. The Secret Encoder was
  decided against and is under "Decisions taken" below. The imagePullSecret
  Generator and the Helm Chart Scaffold Generator have both since been **built**,
  which resolves them by action rather than by argument, and the roadmap now says
  so on both rows.
- **Sub-category pages** (`/kubernetes/calculators/` and similar). Proposed and
  recorded in the roadmap. The registry `type` field and the
  `/category/<key>/` to `/<key>/` move are both cheap now and expensive after
  launch. **The stated timing objection has expired**: the roadmap deferred this
  because Kubernetes had nine tools and the slices would have been one to four
  tools each, and Kubernetes now has forty-eight. The threshold it named has been
  passed, so this is now a decision about whether, not when.


## Decisions taken

Recorded 2026-07-27 so they are not reopened by the next person reading the
candidate list and seeing them missing.

- **No standalone Kubernetes Secret encoder.** It was on the candidate list and
  it is not being built. It contradicts the documented choice that the Secret
  decoder does not encode, `kubectl create secret generic --dry-run=client -o
  yaml` already does the job honestly, and a page that smooths writing
  credentials into a manifest works against the one promise this site makes.
  The legitimate half of that search is the imagePullSecret case, which is a
  different tool with a different set of things to get right, and it stays on
  the list.
- **One quantity page, not three.** The candidate list had a CPU millicore
  converter and a memory unit converter as separate pages. They are the same
  arithmetic asked twice, and three thin pages splitting one answer is what
  this site exists to be an alternative to. `/kubernetes-quantity-parser/`
  covers both and targets both searches.
- **The footer lists categories, not tools.** It has been all three ways now,
  and this is the settled one. Grouped-by-category headings with every tool
  under them became eleven unreadable fragments; a flat alphabetical index of
  every tool became a sixty-entry wall on every page of the site, pushing the
  real content out of view on a phone and repeating the hub rather than adding
  to it. Categories link to `/category/<key>/`, which already lists its tools
  and is the better landing page for a "kubernetes tools" search. One link to
  the hub covers the complete index.

  A category whose tools are all still unbuilt is filtered out, so Cost &
  compliance does not appear. A footer link to a page of nothing but "in
  progress" cards is a promise the link does not keep.

## Known gaps

- **Nothing here has ever been opened in a browser.** Every check is a Node harness
  plus the Astro build, which verifies the modules and not the wiring between a
  module and the DOM: `mountWorkbench`, `mountFormGenerator`, the selector `change`
  handlers that re-run an analysis, the `allowEmpty` flag on `workbench.ts`, and the
  `data-*` hooks on 129 pages. A mistake in that seam ships silently, because the
  module is tested, the page builds, and nothing asserts on the join. This is the
  largest untested surface in the repo and it grows with every page. The cheapest
  useful fix is a headless smoke test that loads a handful of built pages, types into
  the textarea, clicks run and asserts the results panel appeared; that would need a
  browser automation dependency, which is a decision for the owner rather than an
  obvious yes.
- **The three Kafka reference pages are hand-written facts.** Protocol error codes,
  client exception causes and version compatibility rules were written from
  knowledge, unlike every logic tool here, which is checked against an external
  source. `__check-reference.ts` covers structure and prose only and says so in an
  assertion. Treat the version compatibility page as the one worth spot-checking,
  since an upgrade plan could rest on it.
- No analytics, so no signal on whether any of this works.
- No OG image; social shares render as plain text cards.
- No RSS feed for the blog.
- The blog has one post.
- Tool counts are still hand-written in `README.md`, in this file and in
  `NEXT-SESSION.md`, and nothing derives them from `src/data/tools.ts` at build
  time. They no longer drift silently, which was the actual problem:
  `npm run check` now measures the live tools, entries, modules, harnesses, built
  pages and Kafka pages and compares them against every place each one is stated,
  in words as well as digits. A stale number fails the check instead of surviving
  as authoritative-looking prose. `TOOLS-ROADMAP.md` and `KAFKA.md` are generated
  by `node scripts/roadmap-status.mjs`, and the checker also compares KAFKA.md's
  done-count against the page files on disk.

  Worth keeping in proportion: this catches a number that moved, not a claim that
  was never true. The counts were wrong in four files at once before, because a
  session added roughly 30 pages and 36 modules and did not survive to update the
  documentation.
- The Layout table in `src/lib/tools/README.md` was 42 of 72 modules and now
  covers all 124, with all fifty harnesses. Something does enforce it now:
  `node scripts/check-consistency.mjs` compares the table rows against
  `ls src/lib/tools/*.ts` and reports anything with no row. That is how the
  discrepancy between twenty-seven and twenty-eight surfaced. The same script
  checks the registry against the pages and the build, and refuses any source file
  a grep sweep cannot read.

## Deployment

Settled 2026-07-27: the target is **Hostinger shared hosting**, which runs
LiteSpeed and reads `.htaccess`.

**Nothing about that constrains the code.** `npm install` and `npm run build` run
locally; `dist/` is HTML, JS, fonts, one XML and one SVG, with no adapter, no
server bundle and no `node_modules`. The host serves files and nothing else. In
particular, **a runtime dependency is not a hosting problem**: it is compiled into
a static chunk at build time and uploaded as a plain `.js` file. Whether to take
one is a bundle-size question, and per-page splitting means it only ships on the
pages that import it. Current worst page is 65 kB of JavaScript; the hub ships
zero.

Two things were missing and now exist:

- **`public/.htaccess`**, copied to `dist/` by every build. `ErrorDocument`,
  gzip, a one-year immutable cache for the hashed `/_astro/` files, no cache for
  HTML, `Options -Indexes`, and three security headers. Every block is wrapped in
  `<IfModule>` so a host missing a module serves the site rather than a 500.
- **`src/pages/404.astro`**, `noindex` and excluded from the sitemap.

Two traps worth keeping written down:

- **`.htaccess` is a dotfile.** A drag-and-drop upload, or an FTP client without
  "show hidden files", skips it silently. The symptom is a working site with the
  host's own 404 and no compression, which looks like nothing is wrong.
- **The HTTPS and www redirects in it are commented out deliberately.** An HTTPS
  redirect before a certificate exists makes the site unreachable, and the www
  choice has to agree with `SITE_URL` in `src/consts.ts` or the redirect and the
  canonical tag disagree. Uncomment both together once the domain resolves.
