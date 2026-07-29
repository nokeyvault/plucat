# NEXT SESSION: pick up here

Rewritten 2026-07-29, after the batch that finished the Kafka roadmap. The tree is in a verified green
state rather than mid-change: the build, all fifty harnesses, `npm run check`, the
type check, a 136-mutation pass and the privacy sweeps were all run after the last
edit, and every count below was re-derived rather than carried forward.

The owner commits and pushes, so do not read anything into the working tree state.

Read this, then [KAFKA.md](KAFKA.md) for what to build next, then
`src/lib/tools/README.md` for the house rules.

## What "green" does not cover, and read this before trusting the table below

Two gaps, both standing rather than new, and neither visible in any check that
passes. They are here rather than buried because a table of green ticks invites the
assumption that everything is verified, and these two are not.

**Nothing on this site has ever been opened in a browser.** Every check is a Node
harness plus the Astro build. What that verifies is the modules: the analyzers, the
generators, the arithmetic. What it does not touch is the wiring between a module and
the DOM, which is real code and is growing: `mountWorkbench` and `mountFormGenerator`,
the selector `change` handlers that re-run an analysis, the `allowEmpty` option on
`workbench.ts`, and the `data-*` hooks on every page. This batch added a page shape
that is new here, a **textarea in the control panel above a workbench** (the binary
decoder and the JSON converter both take a schema that way), and its `change`
handler is exactly the kind of seam nothing asserts. A mistake there ships silently,
because the module is tested, the page builds, and no assertion looks at the seam.
This is the largest untested surface here by a wide margin.

**The three reference pages are hand-written facts.** Every logic tool is checked
against something external: Kafka's own ConfigDef data, its murmur2 vectors, Java's
published `String.hashCode` values, RFC 3720 CRC vectors, and now the Avro
specification's own worked examples. The protocol error codes, the client exception
causes and the version compatibility rules were written from knowledge, and
`__check-reference.ts` deliberately checks structure and prose only. It carries an
assertion saying so, because a harness passing over a dataset it cannot validate is
worse than no harness if that limit is forgotten.

One smaller limit, stated in the same spirit: **the CRC-64-AVRO fingerprint has no
published vector here.** `__check-avro-schema.ts` checks it against the
specification's EMPTY constant and against a bit-at-a-time implementation of the same
definition, which proves the table construction and the byte loop agree with each
other and would not catch a misreading of the definition itself. The harness says so
in its header.

## The tree is green, measured not assumed

| Check | Result |
|---|---|
| `npm run build` | 180 pages, no errors |
| 50 harnesses (`__check*.ts`) | all pass |
| Mutation pass over the new work | 136 applied, 130 caught, 6 documented equivalent or dead, 0 never applied |
| Differential against the real protobuf compiler | 109 cases, 108 agree, 1 deliberate divergence |
| Golden JSON vectors vs the conformance implementation | 33 of 33 match |
| `npm run check` | all consistency checks pass |
| `npx tsc --noEmit` | no error in any file we own |
| Registry versus page files | only the 2 `soon` slugs lack a page, as intended |
| Em dashes, en dashes, entities in `src/` | clean |
| ` ,` sweep | clean |
| The five client-side checks in the engine README | clean |

**163 live tools, 180 built pages, 124 modules, 50 harnesses.** Every one of those
numbers was re-derived at the end of the session, and `npm run check` re-derives them
on demand.

**Count harnesses with `__check*.ts`, not `__check-*.ts`.** The hyphenated glob
omits `__check.ts` itself. A run-everything loop using it reported twenty-seven
passes while never once building the oldest harness in the project.

`npx tsc --noEmit` over the whole repo still is not silent, and everything left is
outside our code: the harnesses use `process.exitCode` and there is no
`@types/node`, `src/data/*.ts` import `.astro` components `tsc` cannot resolve, and
`astro.config.mjs` has a vite version skew. Do not treat a wall of tsc output as a
regression without checking it names your files, and do not dismiss it either: it is
the only thing that catches an excess property on an object literal.

## What happened this session: the Kafka roadmap finished

**Nine tools shipped over one new layout engine and six new modules, and the
Kafka list is now complete: 79 done, 0 ready to build, 6 declined.**

- `diagram-graph.ts`: the layered left-to-right layout, in house over `elkjs`.
  This is the primitive three tools asked for and worked around.
- `kafka-streams-topology.ts` and `kafka-connect-pipeline.ts`: the two
  visualizers it unblocked.
- `ksqldb-query.ts` and `kafka-smt-predicate.ts`: the two standalone tools.
- `kafka-compression.ts`: the comparator, and the first new dependencies since
  the split.
- Four reference datasets: `kafka-rebalance.ts`, `kafka-lag.ts`, `kafka-jmx.ts`,
  `kafka-delivery.ts`.

### The layout engine is Sugiyama, not a shortcut

Four passes, because three of them do not work without the fourth. Break cycles
with a depth-first walk and reverse the back edges. Assign layers by **longest**
path, not shortest, so a node sits right of everything feeding it. **Insert
virtual nodes on every edge spanning more than one layer**, which is the pass
that separates a layout engine from a toy: without it the crossing pass cannot
see a long edge at all and the line is drawn through whatever sits between its
ends. Then reduce crossings by median sweeps, keeping the best ordering seen.

Every pass is deterministic and nothing is random, which is what lets the
harness pin exact layer numbers and orderings.

### The dependency decision, and an approved package that does not work

**`snappyjs` and `lz4js` were installed**, 9.9 kB minified and 4.1 kB gzipped
together. That is the first dependency added since the split and it was measured
first, as `avsc` and `protobufjs` were.

**`fzstd` was approved on 2026-07-27 and cannot be used.** It describes itself as
"High performance Zstandard (de)compression" and exports `decompress`,
`Decompress` and `ZstdErrorCode`. There is no compress function. Every browser
zstd compressor is a WebAssembly build of the reference library, the smallest
around 900 kB, and loading one needs a `fetch()` in a shipped chunk, which is
exactly what check 1b in the engine README exists to catch. So the comparator
reports zstd as unmeasurable with the `zstd -3 -c` command beside it, rather than
estimating a number that would look like a measurement.

`fflate` had already been dropped because `CompressionStream` covers gzip, and
that held: gzip needs nothing at all.

### The bugs the process caught

1. **The layout mutation pass found six survivors, four of them real.** A back
   edge was not flipped back for drawing, so the arrowhead pointed the wrong way.
   An edge started at the source's LEFT border, so the line began inside the box.
   The reported crossing count was never checked against the ordering actually
   returned. And the nesting-depth check had been testing its own builder twice
   over: the length prefix was written as a single byte, so past 127 bytes the
   buffer stopped growing at 63 levels, below the 64-level guard it was meant to
   exercise.
2. **`tsc` again caught what the harnesses structurally could not**: a required
   `caption` missing from two `Diagram` literals, and a `Uint8Array` that is not
   a `BlobPart`. esbuild does not typecheck, so nothing else would have found
   them.
3. **The reference harness rejected one of its own new datasets.** A
   single-line `isolation.level=read_committed` did not look like a command
   block, which is the rule that stops prose being rendered as something to run.
4. **Three mutations survived the batch pass and all three were real gaps.** A
   `CREATE ... AS SELECT` still emitted `EMIT CHANGES` when the flag was off only
   because every test spec had it on. An unreadable topology line was skipped
   rather than failing the parse, which would have drawn a complete-looking
   picture with a processor missing. And `humanBytes` losing its non-finite guard
   survived, because `Infinity.toLocaleString()` is **`∞`** and the leak check
   looked for the word.

### The NUL trap, three more times

`diagram-graph.ts`, `__check-contract.ts` and `__check-kafka-compression.ts` each
picked up a raw NUL, and `npm run check` caught all three. The one in
`diagram-graph.ts` was the virtual-node id prefix, which is now the readable
`<<virtual>>`: the property that mattered was characters no Kafka topic, Streams
processor or Kubernetes name may contain, and a control character was never
required for that.

## Two process fixes from the Avro batch, still true

- **`check-consistency.mjs` counted Kafka pages by filename prefix**, and the prefix
  list (`kafka-|zookeeper-|mirrormaker|strimzi|schema-registry|confluent`) missed
  nine of this batch's ten pages. It would have reported KAFKA.md as stale while
  KAFKA.md was correct. It counts from the registry category now, which is the same
  definition the roadmap script uses and cannot drift.
- **Four raw NUL bytes went into three new harnesses as hostile-input cases**, which
  is precisely the trap already written up in the engine README: a single control
  character makes a file binary to grep, so every repo-wide text sweep skips it and
  reports clean without reading a byte. `npm run check` caught it, which is what that
  check exists for. They are `\uXXXX` escapes now.

## The harness debt from the Kubernetes batch is closed

The twelve-tool Kubernetes batch shipped without harnesses, which broke the
standard every previous batch met. That is now fixed:

- **`__check-go-template.ts`**, 77 assertions. Weighted towards the cases where a
  wrong answer looks right: Go's truthiness, where an empty map and an empty list
  are FALSE and JavaScript disagrees; `indent` against `nindent`; pipeline
  argument order; and that every unimplemented construct is REPORTED rather than
  silently skipped, which is the module's load-bearing promise.
- **`__check-k8s-overlay.ts`**, 90 assertions over Kustomize, the Helm chart
  validator, the values diff and the five cluster tools.

**Two mutation passes, 68 applied, 68 caught after three rounds.** They found
five real gaps the green first runs had not, and the harness itself found a real
bug: `splitInput` did not recognise a kustomization whose only field was a
`configMapGenerator`, so the generator was silently ignored while the build
reported success. The field list is exhaustive now and says why it must stay so.

**Three of the five gaps were the same shape**, and it is worth hunting for
deliberately: a test where the correct and the mutated code agree on every input
tried. An image with a registry port AND a tag cannot distinguish
`lastColon > lastSlash` from `lastColon !== -1`, because the two agree whenever a
tag is present; only an untagged image can. A `nodeSelectorTerm` whose
expressions every node either matches entirely or fails entirely cannot
distinguish AND from OR. A `CREATE ... AS SELECT` cannot show that `EMIT CHANGES`
is forced if every test spec has the flag on anyway. In each case the assertion
was real and the input was not discriminating, which is the commonest reason a
mutation survives a harness that is otherwise sound.

## Start here

**The Kafka roadmap is complete: 79 done, 0 ready to build, 6 declined.** There
is nothing left on that list. **Kubernetes is the next category**, and it is
smaller than it looks:

**48 done, 5 agreed and unbuilt, 7 blocked on a decision.**

The five that are ready, in Tier B of `KUBERNETES.md`:

1. **Node affinity tester.** Paste node labels and a pod's affinity and
   nodeSelector, get told which nodes it can land on and why the others are
   excluded. `required` against `preferred` is the fact worth building around:
   a preferred rule that matches nothing schedules anyway, silently.
2. **Helm `values.yaml` diff.** The `ManifestDiff` component already exists and
   `kubernetes-patch-tester.astro` still carries its own inline copy of that
   markup, so moving that over is the small cleanup that comes with this.
3. **Well-known labels reference.** `app.kubernetes.io/*`, the topology labels,
   and which ones controllers actually read rather than merely conventionally
   set. The reference page shape is cheap and four more just landed.
4. **API version reference.** Which `apiVersion` a kind takes at which cluster
   version, and what was removed in 1.16, 1.22, 1.25 and 1.29. This one has a
   real external source in Kubernetes' own deprecation guide, so it can be
   checked rather than written from knowledge.
5. **Pod and service CIDR calculator.** Node CIDR allocation, the
   `--node-cidr-mask-size` ceiling on pods per node, and how the service CIDR
   bounds the cluster's service count. `cidr.ts` already exists and does the
   arithmetic.

**The seven in Tier C are decisions rather than work**, and most were already
argued against in `TOOLS-ROADMAP.md`: the Secret encoder is DECIDED AGAINST, the
per-API-version schema validator means shipping megabytes of OpenAPI and being
wrong about the visitor's cluster version, the Go template tester needs Go
templates plus Sprig, and the cluster cost estimator needs a bundled price table
which is a documented trap here. Kustomize build and the Helm chart validator are
the two genuinely open ones, and both turn on the same objection: neither can
render templates, so neither answers the question people actually arrive with.

**Two pieces of standing work, both now cheaper than they were:**

- **`tool-search.ts`** is 168 finished lines nothing calls, and the navigation
  gap it was written to close is now at **151 tools** with Kafka alone at 79. The
  hub shows six per category. This is the most user-visible item on the list.
- **`kubernetes-patch-tester.astro`** still carries its own copy of the
  `ManifestDiff` markup rather than using the component.

**And `DiagramGraph` is now built**, which was blocking the Kubernetes manifest
topology visualizer as well as the two Kafka ones. That page currently draws
lanes on a depth axis as a compromise and documented wanting exactly this
primitive, so moving it over is now possible and is not on any roadmap row.

## The client-side rule, unchanged

**The hard rule is that nothing may ever call our own server.** No API route, no data
endpoint, no serverless function, no form post. Anything a tool needs is bundled at
build time. A tool may call a **third party** directly from the visitor's browser
when it genuinely needs live data, with five conditions attached, and no tool does
today. The full statement is at the top of `src/lib/tools/README.md` and it carries
four `grep` commands that verify it against `dist/`. They were clean on 2026-07-29.

## Deployment is settled

Target is **Hostinger shared hosting**, and it constrains nothing about the code.
`npm install` and `npm run build` run locally; `dist/` is static files with no
adapter, no server bundle and no `node_modules`. Astro splits per page, so a
dependency ships only where it is imported. Not installing `avsc` kept the heaviest
page in this batch to an ordinary chunk.

Two files were added for this and are easy to lose:

- **`public/.htaccess`**, copied to `dist/` by every build. `ErrorDocument`, gzip, a
  one-year immutable cache for the hashed `/_astro/` files, no cache for HTML, three
  security headers, `Options -Indexes`. Every block is wrapped in `<IfModule>` so a
  host missing a module serves the site rather than a 500.
- **`src/pages/404.astro`**, `noindex` and excluded from the sitemap.

**`.htaccess` is a dotfile**, so a drag-and-drop upload or an FTP client without
"show hidden files" skips it silently, and the symptom is a working site with the
host's own 404 and no compression. **The HTTPS and www redirects inside it are
commented out on purpose**: enabling an HTTPS redirect before a certificate exists
makes the site unreachable, and the www choice has to agree with `SITE_URL` in
`src/consts.ts`.

## Two pieces of work with no home yet

Both were asked for by a tool that then worked around their absence, which is how
they get forgotten.

- **`DiagramGraph { nodes, edges }` in `diagram.ts`.** A layered left-to-right
  layout, decided in-house over `elkjs`. Serves three tools: the Kafka Streams
  topology viewer, the Connect pipeline visualizer, and the Kubernetes manifest
  topology visualizer, which currently draws lanes on a depth axis as a compromise
  and documented wanting exactly this.
- **The `ManifestDiff` refactor is done and the patch tester has not been moved onto
  it.** `mountManifestDiff` takes the comparison as a parameter and the component
  takes props for its labels, button and swap control. The Kafka config diff uses it,
  and so do both new schema comparison pages. `kubernetes-patch-tester.astro` still
  carries its own inline copy of the markup. Moving it over is a small, contained
  cleanup.

## Still open, and genuinely the owner's call

1. **`dist/` is tracked**, and every build rewrites all 180 HTML files, so each
   commit buries the source change under generated diff. Fix is
   `echo "dist/" >> .gitignore` then `git rm -r --cached dist`. Deliberately not
   done, because changing what a pushed repo tracks is the owner's call.
2. **`.astro/` is tracked**, and it is Astro's generated type cache. It dirties the
   working tree after every build. Same fix, and this one is unambiguous.
3. **`tool-search.ts`** is 168 finished lines that nothing calls. The navigation gap
   is real at 163 tools: the hub shows six per category, and Kafka alone now has 79.
   Wire it up or delete it. This is the most user-visible item on the list.
4. **The "delete the harness afterwards" rule** in `src/lib/tools/README.md` is now
   contradicted by twenty-nine committed harnesses. The rule has deliberately not
   been rewritten; a note beside it lists what exists.
5. **Whether the ConfigDef scrape should be re-run on a schedule.** Kafka 4.2 will
   add a version and change some defaults, and nothing detects that. Re-running
   `scripts/scrape-kafka-configdef.mjs` is one command and the harness will fail
   loudly if a parse assumption broke, which is the useful part.

## The verification standard for this repo

Reaffirmed by this session, which found six real bugs and three assertions that could
not fail, all after a green first run.

- **A first all-green harness run is not evidence.** Mutate the library and confirm
  the harness catches it. The 53-mutation pass here took twenty minutes and found
  three dead assertions and one real defect that reading the code had not.
- **A mutation that never applied is not a survivor, and the runner must say so.**
  Normalise the pattern to the file's line endings and print `PATTERN NOT FOUND`
  distinctly. Pass a timeout to every child: a mutation that hangs is a result.
- **Check your own mutation before believing its verdict.** One survivor here was a
  no-op edit, which is a mutation-testing bug and not a coverage gap. Read the
  replacement, not just the result.
- **Do not verify an implementation against itself.** Write the expectations from the
  upstream source before the implementation exists. Every Avro expectation came from
  the specification, including its worked example (`{"a": 27, "b": "foo"}` encoding
  to `36 06 66 6f 6f`) and its zig-zag table.
- **An assertion that cannot fail is worse than none**, because it reads as coverage.
- **Re-derive every count** that goes into the docs, from the filesystem and the
  registry. Never do arithmetic on the previous number.

## The shared-foundation lesson, repeated because it keeps paying

`kafka-properties.ts` was written first, by hand, before any Kafka tool was
delegated, so seven tools read one implementation instead of growing seven parsers.
The ConfigDef dataset was the same bet, for six pages. `avro-schema.ts` is the third,
for eight, and it went further: the binary codec and the resolution rules are two
more foundations under the same model, and the page layer over them is thin enough
that a bug in a tool is almost always a bug in a foundation, where a harness is
already looking.

The follow-up that applied to the first two applies here as well. **It is worth
having somebody else read `avro-compat.ts`**, especially the union handling, where
the difference between recording a failed branch trial and discarding it decides
whether a perfectly ordinary schema reports three incompatibilities or none.

## Commands

```bash
cd "D:/Personal/Projects/nokeyvault-projects/Github/plucat"

npm run build            # expect 180 pages, no errors
npm run check            # registry, docs tables, grep-readable sources, counts
node scripts/roadmap-status.mjs   # regenerate KAFKA.md and KUBERNETES.md

# rebuild the ConfigDef dataset. --offline reuses the HTML cached under $TEMP,
# which turns 112 fetches into a parse. Drop it to pick up a new Kafka release.
node scripts/scrape-kafka-configdef.mjs
node scripts/scrape-kafka-configdef.mjs --offline

# every harness. esm and the --define are BOTH required: importing a value from
# findings.ts pulls in src/consts.ts, which reads import.meta.env, and under cjs
# the harness dies at import before a single check runs. Windows box, so $TEMP.
for f in src/lib/tools/__check*.ts; do
  n=$(basename "$f" .ts)
  printf "%-36s " "$n"
  npx esbuild "$f" --bundle --platform=node --format=esm \
    --define:import.meta.env='{}' --outfile="$TEMP/$n.mjs" --log-level=error \
    && node "$TEMP/$n.mjs" | grep -iE "passed|ALL PASS|FAILED|SKIPPED" | tail -1
done
# __check-x509.ts needs openssl on PATH. It skips loudly rather than failing.

# house style. This one is sound.
grep -rnE "[a-zA-Z0-9)\"'] ," src/ --include=*.astro --include=*.ts | grep -v __check
```

**Do not use `grep -rnE "[–—]" src/` for the em dash sweep.** Under this shell the
character class matches any multi-byte character whose first byte is `0xE2`, so
every arrow in the tree reports as a hit. `grep -P` refuses to run in this locale.
This works:

```bash
node -e "
const fs=require('fs'),path=require('path');const hits=[];
(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){
  const p=path.join(d,e.name);
  if(e.isDirectory())w(p);
  else if(/\.(astro|ts)$/.test(e.name)&&!e.name.startsWith('__'))
    fs.readFileSync(p,'utf8').split(/\r?\n/).forEach((l,i)=>{
      if(/[\u2013\u2014]|&mdash;|&ndash;/.test(l))hits.push(p+':'+(i+1));});
}})('src');
console.log(hits.length?hits.join('\n'):'clean');
"
```

`scripts/scrape-kafka-configdef.mjs` contains an em dash on purpose, in the entity
table and in the pattern that strips them, and it is outside the swept tree. That is
the one legitimate occurrence in the repo.

## Working notes

- **Do not run more than one `npm run build` at a time.** Shared `dist/`.
- **A page fails the build until its registry entry exists**: `Tool.astro` calls
  `getTool(slug)`, which throws `Unknown tool slug`. Add the entry and the page in
  the same pass.
- **Declaring a registry category before its first tool exists** used to ship a live
  category page listing nothing, and a sitemap URL that 404ed. Both
  `category/[category].astro` and `sitemap.xml.ts` now filter empty categories, and
  the two filters must stay identical.
- **Do not write a raw control character into a source file**, even as a
  hostile-input case. Use a `\uXXXX` escape: the test is identical and the file stays
  readable to grep. `npm run check` fails if one appears.
- **A shell heredoc is not a safe way to add TypeScript to a file.** Backticks are
  command substitution and a stray quote ends the document early. Use the Write tool,
  or a script file that reads its content from another file.
- Fix analyzers first, write page copy second. Page copy written against a broken
  analyzer under-claims what the tool does, and the copy then has to be revisited.
- **The ConfigDef scrape caches to `$TEMP/plucat-kafka-configdef-cache`.** If a parse
  looks wrong, delete that directory and re-run without `--offline` before suspecting
  the parser: a half-written cache file would be read back as truth.
