# NEXT SESSION: pick up here

Rewritten 2026-07-28. Everything below is uncommitted, and the tree is in a
verified green state rather than mid-change.

Read this, then [KAFKA.md](KAFKA.md) for what to build next, then
`src/lib/tools/README.md` for the house rules.

## The tree is green, measured not assumed

| Check | Result |
|---|---|
| `npm run build` | 96 pages, no errors |
| 18 harnesses | all pass |
| Registry versus page files | only the 2 `soon` slugs lack a page, as intended |
| Sitemap | 95 URLs, 95 resolve, 404 correctly excluded |
| Em dashes, en dashes, entities in `src/` | clean |
| ` ,` sweep | clean |

**79 live tools, 96 built pages, 85 modules, 18 harnesses.** Every one of those
numbers was re-derived at the end of the session, not carried forward.

## What happened this session

Two waves of work, both finished and verified.

**Five Kubernetes tools completed Tier A** (all seventeen now shipped): the
Compose converter, Ingress to Gateway API, the manifest topology visualizer, the
patch tester and the JSONPath tester. 733 assertions between them.

**A new Kafka category, seven tools:** the Confluent wire format decoder, the
murmur2 partitioner calculator, the topic name validator, the replication safety
checker, the producer and consumer config linters, and the config diff. 999
assertions over eight modules.

Both waves ran as parallel agents. **From here the owner has asked for solo
work**, one tool at a time, which is the right call for anything that needs one
consistent judgement rather than breadth. The reasoning is in "Agents versus
solo" below, because it is a real trade and worth not re-deriving.

## Start here

`KAFKA.md` is generated from the filesystem and is the authoritative list:
**7 done, 73 ready to build, 0 blocked, 4 declined.** Regenerate it rather than
editing a row:

```bash
node scripts/roadmap-status.mjs
```

**Nothing is blocked on a decision any more.** All nineteen items that were have
been resolved; the reasoning is in the Kafka decisions section of
TOOLS-ROADMAP.md and must not be re-litigated.

### The highest-leverage thing left

**Build the versioned `ConfigDef` dataset.** One piece of work drives six pages:
the broker config explorer, the deprecated-config checker, the default config
reference, and better rules in all three config linters. Scrape Kafka's own
`*ConfigDef` documentation once into a versioned JSON file keyed by setting and
version. Nothing else on the list comes close to that ratio.

### Recommended order after that

These are ready, need no dependency, and read through the tested
`kafka-properties.ts`:

1. `.properties` to YAML converter, and the Strimzi CRD converter, which is the
   same transformation with a schema on the end.
2. The timestamp and retention unit converters. Small, and the retention one
   pairs with the storage calculator.
3. CRC32C checksum calculator. Exact algorithm, small, verifiable against known
   vectors the way murmur2 was.
4. Streams internal topic name predictor. Deterministic
   (`{application.id}-{store}-changelog|repartition`), and genuinely useful for
   pre-provisioning topics with ACLs. Cross-link it to the topic name validator,
   which already models the derived length limit.
5. The single CLI command builder, covering `kcat`, `kafka-topics.sh`,
   `kafka-consumer-groups.sh` and `kafka-configs.sh` behind a tool selector.

### Before building the Avro or protobuf tools

```bash
npm i avsc protobufjs          # approved 2026-07-27
npm i snappyjs lz4js fzstd     # for the compression comparator only
```

Do **not** install `fflate` (native `CompressionStream` covers gzip and deflate)
or `elkjs` (superseded by the in-house `DiagramGraph` decision).

**The most valuable Kafka tool is not unlocked by `avsc`.** The schema
compatibility checker needs Confluent's reader and writer resolution rules,
default handling and union widening written by hand, because `avsc` does not
implement them. Worth doing properly and worth doing early.

## Deployment is settled

Target is **Hostinger shared hosting**, and it constrains nothing about the code.
`npm install` and `npm run build` run locally; `dist/` is static files with no
adapter, no server bundle and no `node_modules`. A dependency becomes a static
chunk at build time, and Astro splits per page, so it ships only where imported.
The worst page today is 65 kB of JavaScript and the hub ships zero.

Two files were added for this and are easy to lose:

- **`public/.htaccess`**, copied to `dist/` by every build. `ErrorDocument`,
  gzip, a one-year immutable cache for the hashed `/_astro/` files, no cache for
  HTML, three security headers, `Options -Indexes`. Every block is wrapped in
  `<IfModule>` so a host missing a module serves the site rather than a 500.
- **`src/pages/404.astro`**, `noindex` and excluded from the sitemap.

**`.htaccess` is a dotfile**, so a drag-and-drop upload or an FTP client without
"show hidden files" skips it silently, and the symptom is a working site with the
host's own 404 and no compression. **The HTTPS and www redirects inside it are
commented out on purpose**: enabling an HTTPS redirect before a certificate
exists makes the site unreachable, and the www choice has to agree with
`SITE_URL` in `src/consts.ts`.

## Two pieces of work with no home yet

Both were asked for by a tool that then worked around their absence, which is how
they get forgotten.

- **`DiagramGraph { nodes, edges }` in `diagram.ts`.** A layered left-to-right
  layout, decided in-house over `elkjs`. Serves three tools: the Kafka Streams
  topology viewer, the Connect pipeline visualizer, and the Kubernetes manifest
  topology visualizer, which currently draws lanes on a depth axis as a
  compromise and documented wanting exactly this. It is a real layout engine:
  treat it as its own task, not part of a tool page.
- **The `ManifestDiff` refactor is done**, and the patch tester has not been moved
  onto it. `mountManifestDiff` now takes the comparison as a parameter and the
  component takes props for its labels, button and swap control. The Kafka config
  diff uses it. `kubernetes-patch-tester.astro` still carries its own inline copy
  of the markup, written before the props existed. Moving it over is a small,
  contained cleanup.

## Still open, and genuinely the owner's call

1. **Nothing is committed.** The repo is at `6a6d67c Added k8s tools`, and every
   tool from this session is uncommitted. A crash loses it, and that has already
   happened once here.
2. **`dist/` is tracked**, 199 files. Every build rewrites all 96 HTML files, so
   each commit buries the source change under generated diff. Fix is
   `echo "dist/" >> .gitignore` then `git rm -r --cached dist`.
3. **`.astro/` is tracked**, and it is Astro's generated type cache. It dirties
   the working tree after every build. Same fix, and this one is unambiguous.
4. **`tool-search.ts`** is 168 finished lines that nothing calls. The navigation
   gap is real at 79 tools: the hub shows six per category. Wire it up or delete
   it.
5. **The "delete the harness afterwards" rule** in `src/lib/tools/README.md` is
   now contradicted by eighteen committed harnesses. The rule has deliberately
   not been rewritten; a note beside it lists what exists.

## Agents versus solo, since it came up

Measured, not guessed. The five-agent Kubernetes wave cost ~1.04M tokens and 30
minutes of wall clock for 5 tools and 733 assertions. A focused solo module
(`kafka-properties.ts` plus its harness) cost roughly 20k tokens and 2 minutes
for 61 assertions.

The gap is mostly that **each agent starts from zero** and re-reads the same
house rules, `findings.ts` and pattern files. Five agents, five copies of the
same reading. Wall clock is the slowest agent, not the average.

What agents actually buy is **context, not speed**: five tools' worth of domain
detail does not fit one window at quality. What they cost is consistency.

**The owner has asked for solo work from here.** The one thing worth keeping from
the agent runs is the discipline they applied unprompted, which is now the
standard for this repo:

- **A first all-green harness run is not evidence.** Mutate the library and
  confirm the harness catches it. Three separate agents found real bugs this way
  after their first green run.
- **Do not verify an implementation against itself.** The partitioner agent
  fetched Kafka's own `UtilsTest.testMurmur2` vectors, built an independent BigInt
  oracle, then noticed none of the six published vectors has a length of 0 or 1
  mod 4, so the tail branches were untested, and fuzzed 6,000 arrays to cover
  them. The JSONPath agent wrote its expectations from the kubernetes.io worked
  examples before the evaluator existed, and that is how it found a real bug.
- **An assertion that cannot fail is worse than none**, because it reads as
  coverage. One no-drift check was written, found to pass whatever was fed to it,
  and removed with a comment saying so.

## The shared-foundation lesson, worth repeating

`kafka-properties.ts` was written first, by hand, before any Kafka tool was
delegated, so seven tools read one implementation instead of growing seven
parsers. That was the right call and it paid off twice.

It also produced the most useful result of the session: **four separate agents
audited that module and found four things wrong with it**, three of which were in
comments confident enough to have justified false-positive rules downstream.

- `booleanOf` claimed a non-boolean is "silently false" per
  `Boolean.parseBoolean`. Kafka's `ConfigDef` throws, so
  `unclean.leader.election.enable=yes` is a broker that will not start.
- The header claimed a trailing space breaks `bootstrap.servers`. It does not:
  `ConfigDef.parseType` trims before parsing. **That error had already been copied
  into the config diff.**
- `numberOf` accepts `3.0`, which `Integer.parseInt` refuses, so
  `replication.factor=3.0` read as a valid 3. `intOf` was added.
- No BOM handling, so every tool silently lost its first setting. Fixed centrally
  with a `hadBom` flag.

The general form: a shared module is worth writing yourself, and worth having
somebody else read.

## Commands

```bash
cd "D:/Personal/Projects/nokeyvault-projects/Github/plucat"

npm run build            # expect 96 pages, no errors
node scripts/roadmap-status.mjs   # regenerate KAFKA.md and KUBERNETES.md

# every harness. esm and the --define are BOTH required: importing a value from
# findings.ts pulls in src/consts.ts, which reads import.meta.env, and under cjs
# the harness dies at import before a single check runs. Windows box, so $TEMP.
for h in check check-names check-capacity check-contract check-x509 \
         check-compose check-patch check-gateway-api check-topology check-jsonpath \
         check-kafka-properties check-kafka-config-diff check-confluent-wire \
         check-partitioner check-kafka-topic-name check-kafka-replication \
         check-kafka-producer-lint check-kafka-consumer-lint; do
  printf "%-30s " "__$h"
  npx esbuild "src/lib/tools/__$h.ts" --bundle --platform=node --format=esm \
    --define:import.meta.env='{}' --outfile="$TEMP/$h.mjs" --log-level=error \
    && node "$TEMP/$h.mjs" | grep -iE "passed|ALL PASS|FAILED|SKIPPED" | tail -1
done
# __check-x509.ts needs openssl on PATH. It skips loudly rather than failing.

# registry versus pages. Expect exactly the two `soon` slugs.
grep -oE 'slug: "[a-z0-9-]+"' src/data/tools.ts | sed 's/slug: "//;s/"//' | sort \
  | while read s; do [ -f "src/pages/$s.astro" ] || echo "no page: $s"; done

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

## Working notes

- **Do not run more than one `npm run build` at a time.** Shared `dist/`.
- **A page fails the build until its registry entry exists**: `Tool.astro` calls
  `getTool(slug)`, which throws `Unknown tool slug`. Add the entry and the page
  in the same pass.
- **Declaring a registry category before its first tool exists** used to ship a
  live category page listing nothing, and a sitemap URL that 404ed. Both
  `category/[category].astro` and `sitemap.xml.ts` now filter empty categories,
  and the two filters must stay identical.
- Fix analyzers first, write page copy second. Page copy written against a broken
  analyzer under-claims what the tool does, and the copy then has to be revisited.
