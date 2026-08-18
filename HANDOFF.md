# HANDOFF: CloudOps Toolkit state (updated 2026-07-28)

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

- **Domain not bought yet.** The name is **CloudOps Toolkit** and the site is built for
  `cloudopstoolkit.com`: `astro.config.mjs` defaults to it and `SITE_URL` in
  `src/consts.ts` matches. Canonicals, the sitemap and JSON-LD all derive from
  those, so the registration and DNS are the blocking step, not a code change.
  `SITE` still overrides the origin for a preview or staging host.
- **Nothing links here yet.** The product site deliberately does not link to
  this one until `cloudopstoolkit.com` resolves, because a broken nav item is worse than
  no nav item. That link is a one-line change on that side, and it is documented
  there; nothing in this repo needs to change for it.
- **No analytics.** Nothing measures whether visitors run a tool. This is the
  first real gap and is called out in WHY.md.

## What is built

**Three hundred and sixty-two live tools**, at the **root** of the site rather than under
`/tools/`, because here the tools are the site. **415 built pages**: 362 tool
pages, the hub, about, contact, privacy, terms, the blog index, 24 blog posts,
21 category pages under `/category/<key>/`, and a 404 page. The sitemap carries
405 URLs: the 404 is
excluded on purpose, and is reached through the `ErrorDocument` line in
`public/.htaccess` rather than by being linked or indexed. `src/data/tools.ts` holds **362 entries, all `live`**, and `src/lib/tools/` holds **212 analysis modules** plus
**111 harnesses**, of which thirty-two are committed.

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
| Kubernetes | 55 | Validators, generators, calculators and testers, plus the Gateway API, topology, patch and JSONPath tools added 2026-07-27. Its reference pages were removed on 2026-07-29; see `CONTENT-MAINTENANCE.md` |
| AWS | 5 | Including the IAM Policy Evaluator, the strongest tool here |
| Networking & scheduling | 4 | CIDR calculator, subnet planner, cron explainer, cron generator |
| Docker | 4 | Dockerfile linter, docker run converter, image reference parser, Compose converter |
| Data formats | 3 |
| Encode & decode | 9 | Six added 2026-07-30 over one `codec.ts`, each because it has a trap worth naming rather than to reach a number |
| Cryptography | 4 | Hash identifier and password hash inspector added 2026-07-30. Both PURE and synchronous: they read a string and say what it is, and compute no digest | JSON validator, YAML validator, YAML/JSON converter |
| Encode & decode | 3 | Base64, timestamp converter, JWT decoder |
| Cryptography | 2 | Hash generator, algorithm chooser |
| Terraform | 1 | Validator and `terraform fmt` formatter |
| Web security | 1 | CSP evaluator |
| Identifiers | 1 | UUID generator |
| Kafka | 73 | Well over a third of the site and by far the largest category. Seven shipped 2026-07-27 over one shared `.properties` parser. Thirty more on 2026-07-28, and twenty-seven of those came from five shared foundations rather than thirty separate efforts: the versioned ConfigDef dataset behind `kafka-configdef.ts`, `kafka-sizing.ts` (four calculators), `kafka-config-generate.ts` (nine generators over one security block), `kafka-convert.ts` (five small exact tools), `kafka-connect-generate.ts` (four Connect and MirrorMaker tools) and `kafka-ops.ts` (five operational generators). Every generator emits a config provider reference rather than a credential, and every one checks its own output through an analyzer already on this site. Ten more later the same day over three modules: `kafka-calc.ts` (batching, segments, rebalance timing, cost at the visitor's own rates), `kafka-configdef-explore.ts` (the two reference views the ConfigDef dataset was built for) and `kafka-inspect.ts` (OAuth tokens, record headers, topic regex, ACL matrix). Ten more again: `kafka-validate.ts` (Connect config, group id coordinator placement), `kafka-assign.ts` (partition and consumer group assignment, with Kafka's three assignors implemented), `kafka-migrate.ts` (to KRaft, to Strimzi, to Docker Compose) and three reference datasets for protocol error codes, client exceptions and version compatibility |
| MCP | 8 | Added 2026-07-30 over three modules. Config generation and validation, the JSON-RPC message and stdio session tools, the handshake checker, and tool schema, tool linting and RFC 6570 resource URIs |
| AI infrastructure | 8 | Added 2026-07-30 over two modules. SSE decoding, tool format conversion, strict-schema checking, and the four budget calculators. No token counter: an exact one needs a tokenizer of roughly a megabyte, and that decision is recorded in NEXT-SESSION.md |
| Cost & compliance | 2 | Cloud Waste Calculator and Cloud Tagging Policy Validator, both shipped 2026-07-30. Neither bundles a price list |

**The full list of tool names lives in [README.md](README.md) and in the
registry, not here.** It used to be repeated in this file, and repeating
forty-eight names in a second place is how both copies ended up seventeen tools
short of the truth. A count per category rots visibly; a name list rots
invisibly.

There are no "In progress" entries left. The last two were resolved on
2026-07-30: the Cloud Waste Calculator shipped, and the CIS Benchmark Explorer
was cut rather than built. CIS control text is licensed by the Center for
Internet Security, and the page would have been a lookup table of the same kind
removed the day before; the Cloud Tagging Policy Validator took its slot.

`src/data/tools.ts` is the registry. It drives the nav dropdown, the hub, the
footer, the category pages and the sitemap, so adding a tool is one entry plus
one page file.

**The nav dropdown lists categories, not tools.** At twenty-five entries it had
become a wall rather than a menu; a flat list would be two hundred and thirty-one entries now,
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
that nobody re-derived. The site launched at fifty-five tools. A later session added
roughly 30 pages and 36 library modules and did not survive to update the
documentation, so `README.md`, this file, `TOOLS-ROADMAP.md` and the engine
README all sat on stale counts at once, exactly as the engine README's own
"known gaps" note predicted. Every count in this file was re-derived from
`src/data/tools.ts` and `src/pages/` on 2026-07-27 and cross-checked against
the HTML files in `dist/`. Re-derived twice more the same day: after the last
five Kubernetes tools landed, and again after the first seven Kafka ones. Current
measured state is 362 live, 415 HTML files, 212 modules, 111 harnesses, and
every number in this file came from that pass rather than from arithmetic on the
previous one.

The new work is not evenly finished. The pages and the modules are there and
the site builds; **assertion coverage did not keep up**. See "Verifying a
change" below.

## Theme

**Light and dark, since 2026-07-30.** White or near-black canvas, **orange**
accent, Inter headings, generous radii, soft tinted shadows. Monospace only in
code, output panels and small labels. Nuvozy is indigo on cool slate, so the
two read as separate properties.

### How dark mode works, and the one rule about it

**There is not a single `dark:` variant in the repo, and there must never be
one.** Every colour utility in Tailwind 4 compiles to `var(--color-*)`,
including `bg-white`, so the entire site themes from one `@theme` block in
`src/styles/global.css`. No page was edited for colour when this shipped, and
none should be. **If you find yourself reaching for `dark:`, the TOKEN is
wrong.**

The mechanism is CSS `light-dark()`: each token carries both values on one
line, so the two themes cannot drift apart the way two duplicated blocks would.
`color-scheme` selects between them, and is set three ways at the bottom of
that file: follow the operating system by default, or be pinned by a
`data-theme` attribute.

Consequences worth knowing before you change anything:

- **The neutral ramp INVERTS.** `bg-ink-900 text-white` is therefore correct in
  both themes without being touched: a near-black button with white text, then
  a near-white button with dark text. Most of the site works for this reason.
- **Two things must NOT flip and have their own fixed tokens.**
  `--color-code` and `--color-codefg` keep code blocks dark like an editor;
  `--color-onfill` is white text sitting on a saturated fill, such as the
  wordmark on the orange gradient or a label inside a diagram segment. Use
  those rather than inventing an exception.
- **The default needs no JavaScript.** `color-scheme: light dark` follows the
  operating system in pure CSS, so the common case is right before a byte of
  script runs and is still right with JavaScript disabled. An inline blocking
  script in `Base.astro` replays a stored override before first paint; it has
  to be inline, or dark readers get a white flash on every page.
- **The toggle stores one key, `cot-theme`.** That is the ONLY storage on the
  site and the one documented exception to the rule in
  `src/lib/tools/README.md`. `npm run check` fails on any other key.

Verify a theme change with `JSDOM_DIR=... node scripts/browser/drive-theme.mjs`
(29 checks against the built page) and `npm run check`, which measures nine text/surface pairs in
both themes.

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
- **Contrast is checked by the BUILD, not by this file.** `npm run check`
  measures nine text/surface pairs in both themes and fails under 4.5:1. Today:
  `ink-600` body on white 7.56:1, `ink-500` muted 4.83:1, accent
  `brand-600` 4.91:1 on white and 4.70:1 on the tinted sections.
  `brand-500` on white is ~2:1 and is a fill colour only.
- **This bullet used to claim the accent was 4.6:1. It was 3.56:1**, and
  Google Lighthouse reported it against roughly forty elements on the home
  page before anyone here noticed. That is the reason the check exists: a
  contrast claim written in prose is not a check, and this one was wrong for
  as long as it took an external audit to say so. The light half of
  `brand-600` moved from `#ea580c` to `#c54709`; the dark half was already
  7.61:1 and did not move.

## Worked examples: two mechanisms, not one

A tool page carries worked examples from ONE of two data files, never both.

**`tool-examples.ts`** is the common case: one `input` string, loaded into a
textarea. The loader lives inside `mountWorkbench`, which is the part that
catches people out: **a page that does not use `ToolWorkbench` cannot load
examples however much data it has.** That is why the IAM policy evaluator had
none for months, and why `npm run check` used to report 100% coverage while it
sat empty: the coverage line counted only workbench pages and silently dropped
the rest from the denominator. It now NAMES them, currently 70.

**`tool-scenarios.ts`** is for a tool whose input is a set of FIELDS. The IAM
policy evaluator takes an action, a resource, a principal, a same-account flag,
any number of context keys and four separate policy documents; no single string
could ever drive it. A scenario carries all of that, `ToolScenarios.astro`
renders it, and `scenario-loader.ts` fills the form.

`expectOutcome` is to a scenario what `expectFinding` is to an example: a claim
about behaviour that `__check-scenarios.ts` runs through the real `evaluate()`
on every check. A card labelled "an explicit Deny wins" that evaluates to
allowed fails the build rather than teaching the wrong rule.

Two things the loader does that are not obvious, and that a rewrite must keep:

- It CLEARS all four policy fields before filling any. Without that, loading a
  scenario with no SCP after one with an SCP leaves the previous SCP in place
  and silently changes the answer, which is exactly the class of bug the tool
  exists to explain.
- It creates context rows by clicking the component's own add button rather
  than cloning its template, so the row gets the component's wiring instead of
  a duplicate that looks right and does nothing.

Neither is provable without a DOM, so `scripts/browser/drive-scenarios.mjs` loads
the built page in jsdom and clicks every button. 69 checks.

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
of 2026-08-18 there are **111** `__check*.ts` harnesses in
`src/lib/tools/`, against 212 modules. The table below is the reason to keep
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
| `__check-kafka-migrate.ts` | The authorizer swap, that nothing without a KRaft equivalent is dropped silently, Strimzi's forbidden keys, and Compose listeners on distinct ports | 198 |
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
| `__check-redis.ts` | The hash slot against Redis's own keyHashSlot, RESP strictness, glob fidelity to stringmatchlen, and the k versus kb rule | 214 |
| `__check-redis-ops.ts` | ACL rule ordering, redis.conf quoting and accumulation, slot coverage to the single slot, and migrating slots not counted as owned | 170 |
| `__check-examples.ts` | That every worked example produces the finding its label claims, via the real analyzer | 340 |
| `__check-redis-capacity.ts` | jemalloc rounding, the encoding cliff position, binary units, and that no sizing page renders NaN | 101 |
| `__check-redis-generate.ts` | `redis-generate.ts` | 97 | Credentials never emitted, generated conf parses back, traps fire only on the shape that has them |
| `__check-redis-inspect.ts` | `redis-inspect.ts`, `redis-command-build.ts` | 104 | redis-cli decoration, the swap-versus-fragmentation boundary, REV argument order, cluster slot discrimination |
| `__check-text-format.ts` | The Format button: a BOM must not make correct input invalid, broken input is rejected without being rewritten, multi-document YAML keeps its separators | 41, 5 of 5 mutations caught |
| `__check-crypto-inspect.ts` | `crypto-inspect.ts`. Length names the whole candidate set, never one guess. Real bcrypt and Argon2 strings, and every cost threshold with a negative control | 68 |
| `__check-hcl-expr.ts` | `hcl-expr.ts`. Hand-worked values for ~60 functions, the places Terraform differs from JavaScript, every refused function refusing by name, the template directives and their `~` markers | 374 |
| `__check-terraform-expr.ts` | `terraform-expr.ts`. The statement reader, the explanations layered over evaluator errors, instances-not-blocks | 129 |
| `__check-terraform-blocks.ts` | `terraform-blocks.ts`. The `dynamic` iterator name, `check` warns vs `precondition` stops, type inference per rule, unused vs undeclared, Atlantis `when_modified` | 132 |
| `__check-terraform-refactor.ts` | `terraform-refactor.ts`. Conditional `count` refused, `moved` blocks always emitted, type changes and cycles rejected, every generated command quoted | 128 |
| `__check-terraform-generate.ts` | `terraform-generate.ts`. Provider source table both ways, outputs not sensitive by default, `.terraform*` vs `.terraform/` | 128 |
| `__check-terraform-migrate.ts` | `terraform-migrate.ts`. The 1.6 fork point from both sides, `parseLiteral` refusing rather than guessing | 102 |
| `__check-terraform-refs.ts` | `terraform-refs.ts`. `~>` window arithmetic, address parsing and shell quoting, cidr math against hand-worked values, import id table | 152 |
| `__check-terraform-files.ts` | `terraform-files.ts`. `zh` vs `h1` both ways, required-variable prompting, block bodies excluded from tfvars, no credential echoed | 144 |
| `__check-terraform-json.ts` | `terraform-json.ts`. Paths-not-values in both documents, `after_unknown` vs `*_sensitive`, fragment-level leak check | 107 |
| `__check-scenarios.ts` | `tool-scenarios.ts` against the real `evaluate()`, plus the loader's markup contract | 70 |
| `__check-aws-ecs.ts` | `aws-ecs.ts`. Execution versus task role, the Fargate sizing table, awsvpc constraints | 108 |
| `__check-aws-s3-tools.ts` | `aws-s3-tools.ts`. Minimum billable durations and presigned URL lifetimes | 94 |
| `__check-azure.ts` | `azure.ts`. NotActions as a subtraction, the wildcard matcher, resource ID pairs, and SAS revocability | 76 |
| `__check-gcp.ts` | `gcp.ts`. Public members, basic roles, impersonation, and that the key analyzer never echoes the private key | 61 |
| `__check-github-actions.ts` | `github-actions.ts`. Both RCE findings with near-misses, action pinning, and billing against hand-worked minute counts | 78 |
| `__check-postgres.ts` | `postgres.ts`. The work_mem sort-node multiplier, and EXPLAIN loop arithmetic | 44 |
| `__check-jq.ts` | `jq.ts`. Every expectation verified against real jq via a scratch-dir differential sweep, 82/82 agreement | 119 |
| `__check-otel-collector.ts` | `otel-collector.ts`. Declared-but-unwired components, referenced-but-undeclared, pipeline shape, processor order, and connectors in both roles | 46 |
| `__check-email-auth.ts` | `email-auth.ts`. SPF lookup counting against hand-worked records, the all qualifiers, ordering, every DMARC tag, and DKIM key sizes read out of real checked-in RSA keys | 121 |
| `__check-dns-records.ts` | `dns-records.ts`. Owner inheritance, TTL and class in either order, relative names, and both directions on every rule that could be a false positive | 84, 9 of 9 mutations caught |
| `__check-llm-planning.ts` | `vector-db.ts`, `agent-loop.ts`, `fine-tuning.ts`. Every total against a hand-derived value: HNSW bytes per vector, the quadratic turn sum, and the cached-versus-uncached fine-tune comparison | 119, 17 of 17 mutations caught |
| `__check-cors.ts` | `cors.ts` and `rag-chunking.ts`. Preflight triggers, the credentials conflict, readable headers, and chunk arithmetic against hand-worked counts | 70 |
| `__check-promql.ts` | `promql.ts`. Parser acceptance and rejection, tree shape, operator precedence and associativity, and every lint rule in both directions | 113 |
| `__check-prometheus-relabel.ts` | `prometheus-relabel.ts`. Regex anchoring in both directions, all eleven actions, FNV-1a 64 vectors, and the `__` discard | 78 |
| `__check-llm-tokens.ts` | `llm-tokens.ts`. Published vectors for both encodings, the special-token literal path, and the heuristic comparison in both directions | 46 |
| `__check-llm-vram.ts` | `llm-vram.ts`. Parameter-count reconstruction as an oracle, the GQA KV arithmetic, bits-per-weight, and tensor-parallel KV replication | 80 |
| `__check-llm-hardware.ts` | `llm-hardware.ts` and the three generated datasets. Hand-worked KV, sliding windows, offload, Apple wired limits, plus data integrity and bandwidth re-derivation | 132 |
| `__check-s3-policy.ts` | `s3-policy.ts`, the generator half. The absent-key rule on SSE-KMS, VPC endpoint and organization guardrails, and the generator's output through its own analyzer | 34 |
| `__check-aws-serverless.ts` | `aws-serverless.ts`. Lambda limits, SQS visibility arithmetic, the EventBridge matcher | 161 |
| `__check-aws-misc.ts` | `aws-misc.ts`. DynamoDB capacity units, per-service naming rules, CLI profile files | 124 |
| `__check-aws-identity.ts` | `aws-identity.ts`. Account-root delegation, OIDC subject conditions, chaining caps, KMS lockout | 116 |
| `__check-aws-network.ts` | `aws-network.ts`. Stateful vs stateless, ephemeral return traffic, first-match ACL ordering | 67 |
| `__check-docker-config-gen.ts` | `docker-config-gen.ts`. json-file vs local rotation, numeric USER, the OCI source label | 99 |
| `__check-docker-capacity.ts` | `docker-capacity.ts`. Hand-worked Hub quota and shared-layer storage maths, context grouping | 83 |
| `__check-docker-convert.ts` | `docker-convert.ts`. The network Compose supplies, the version key removal, reachability both ways, dangerous flags | 101 |
| `__check-docker-build.ts` | `docker-build.ts`. The apt prelude, ARG vs ENV leakage, and Go glob semantics tested directly | 99 |
| `__check-docker-registry.ts` | `docker-registry.ts`. Attestation entries, `diff_ids` vs layer digests, token scope, fixed clock | 102 |
| `__check-docker-ops.ts` | `docker-ops.ts`. Hand-worked healthcheck timing and pool capacity, history redaction | 121 |
| `__check-docker-runtime.ts` | `docker-runtime.ts`. PID 1 and signals, the DOCKER iptables chain, `-v` creating paths, the restart backoff reset, exit 137's two causes | 132 |
| `__check-docker-limits.ts` | `docker-limits.ts`. Hand-worked CPU quota arithmetic and binary memory units, `--memory-swap` as a total | 90 |
| `__check-compose-vars.ts` | `compose-vars.ts`. `:-` vs `-` on an empty value, the shell not reaching the container, appended vs replaced merge keys | 89 |
| `__check-docker-inspect.ts` | `docker-inspect.ts`. `--from` an image vs a typo, forward and self references, transitive reachability, `.dockerignore` negation ordering, value redaction | 95 |
| `__check-terraform-inspect.ts` | `terraform-inspect.ts`. version-is-registry-only, backend interpolation in both forms, hyphens breaking references, duplicate addresses | 69 |
| `__check-codec.ts` | `codec.ts`. RFC 4648 vectors both ways, UTF-8 round trips, and the almost-identical variants compared against each other | 82, 7 of 7 mutations caught |
| `__check-mcp.ts` | All three MCP modules. RFC 6570 expansion against the specification's own example table, the rules where MCP is stricter than JSON-RPC, and that no pasted credential reaches a finding | 176, 11 of 11 mutations caught |
| `__check-mcp-http.ts` | `mcp-http.ts`, `mcp-scaffold.ts`, `chat-template.ts`, `llm-rate-limit-headers.ts`. Audience binding, the two HTTP transports, the generated skeleton's stderr logging and Origin check, exact rendered templates, and both reset formats | 139, 8 of 8 mutations caught |
| `__check-mcp-poison.ts` | `mcp-poison.ts`. Every model-visible field, both directions on every signal, hidden characters by codepoint, fingerprint stability, and the annotation contradiction rule | 99 |
| `__check-mcp-result.ts` | `mcp-result.ts`. The JSON Schema subset in both directions, boundary values, nested violation paths, the envelope rules, and the specification's own worked example as the clean case | 100 |
| `__check-llm-serving.ts` | `llm-serving.ts`. Provider prefixes as exact strings, vLLM KV arithmetic against hand-derived bytes, Ollama's context division, and that no pasted credential reaches the output | 116, 15 of 15 mutations caught |
| `__check-cloud-network.ts` | `azure-network.ts`, `gcp-network.ts`. First-match-wins against deny-wins-ties, the default and implied rules, and both directions on every rule that could be a false positive | 105, 17 of 17 mutations caught |
| `__check-azure-ops.ts` | `azure-naming.ts`, `azure-storage.ts`. Where two resource types disagree about a character, and the early deletion penalty at the boundary in both directions | 96, 14 of 14 mutations caught |
| `__check-gcp-ops.ts` | `gcp-resource.ts`, `gcp-serverless.ts`. All four name forms on resolved fields, the inverted cpu-throttling annotation, and the Pub/Sub defaults | 149, 16 of 16 mutations caught |
| `__check-cloud-sizing.ts` | `azure-sizing.ts`, `gcp-compute.ts`. Size name grammars on parsed fields, the two letters whose absence is the finding, and the Cosmos partition split by hand | 133, 12 of 12 mutations caught |
| `__check-llm.ts` | `llm-wire.ts`, `llm-budget.ts`, `cloud-cost.ts`. Cache break-even read out of the library rather than recomputed, the non-monotonic cache minimum, hand-computed cost totals, and SSE tool-argument reassembly | 119, 12 of 12 mutations caught |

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

- **The module-to-DOM seam is checked now, and the browser gap is narrower than it was.**
  `npm run check` reads every page's script, collects every `data-*` attribute it
  queries, and asserts that attribute is present in that page's BUILT html: 152
  pages and 289 hooks, all passing. That is the failure a browser would have
  caught and nothing else here could, because the module is tested and the page
  builds either way. The owner has also opened a random selection of tools in a
  browser and found them working.
  
  What that still does not cover, stated so the tick above is not read as more
  than it is: whether a handler does the right thing once it fires, whether the
  layout holds, and whether anything throws at runtime. A hook that exists and is
  wired to the wrong function passes this check. The cheapest remaining fix is a
  headless smoke test that loads a few built pages, types into the textarea,
  clicks run and asserts the results panel appeared, which needs a browser
  automation dependency and is the owner's call.

  Worth keeping in proportion: this catches a number that moved, not a claim that
  was never true. The counts were wrong in four files at once before, because a
  session added roughly 30 pages and 36 modules and did not survive to update the
  documentation.
- The Layout table in `src/lib/tools/README.md` was 42 of 72 modules and now
  covers all 212, with all 111 harnesses. Something does enforce it now:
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

### Deploying

Upload the contents of `dist/` to the site root. There is no delta folder and
no upload manifest, by the owner's decision on 2026-07-30.

```bash
npm run deploy          # astro build, then the consistency check
                        # then upload the CONTENTS of dist/ to the site root
```

A `deploy/` folder holding only the changed files existed until 2026-07-30 and
was removed because it did not save anything. The reason is worth recording so
nobody rebuilds it expecting a different result: adding a single tool changes
the search index, whose content hash is baked into the `Nav` chunk's filename,
which every page references by that hashed name. So one new tool rewrites all
275 pages. On the last release the diff was 517 of 619 files, and the only
releases where it was ever small were pure content edits that touched no
module. Removing it costs nothing and stops the manifest from going stale.

If the delta ever becomes worth having again, the fix is upstream of the diff:
make `Nav` fetch the search index from a **stable** filename rather than
importing it by hashed name, so adding a tool stops invalidating every page.
The diff script is in git history at `e00fc01` if it is wanted back.

**The one thing a whole-`dist` upload does not do is delete.** A page removed
from the build keeps being served, and keeps being indexed, until it is removed
from the server by hand. That is not hypothetical here: eleven reference pages
were deleted on 2026-07-29. After any release that removes or renames a page,
delete the old path on the server yourself. Nothing in the build will remind
you.

Two traps worth keeping written down:

- **`.htaccess` is a dotfile.** A drag-and-drop upload, or an FTP client without
  "show hidden files", skips it silently. The symptom is a working site with the
  host's own 404 and no compression, which looks like nothing is wrong.
- **The HTTPS and www redirects in it are commented out deliberately.** An HTTPS
  redirect before a certificate exists makes the site unreachable, and the www
  choice has to agree with `SITE_URL` in `src/consts.ts` or the redirect and the
  canonical tag disagree. Uncomment both together once the domain resolves.
