# NEXT SESSION: pick up here

Rewritten 2026-07-28. The tree is committed and in a verified green state rather
than mid-change.

Read this, then [KAFKA.md](KAFKA.md) for what to build next, then
`src/lib/tools/README.md` for the house rules.

## The tree is green, measured not assumed

| Check | Result |
|---|---|
| `npm run build` | 108 pages, no errors |
| 24 harnesses | all pass |
| `npx tsc --noEmit` on the new files | clean |
| Registry versus page files | only the 2 `soon` slugs lack a page, as intended |
| Em dashes, en dashes, entities in `src/` | clean |
| ` ,` sweep | clean |
| The four client-side checks in the engine README | clean |

**91 live tools, 108 built pages, 92 modules, 24 harnesses.** Every one of those
numbers was re-derived at the end of the session, not carried forward.

`npx tsc --noEmit` over the whole repo is **not** green and never has been:
`astro.config.mjs`, the `.astro` imports in `src/data/*.ts`, and the bare
`process` reference at the end of most harnesses all report. Those are
pre-existing and unrelated. Do not treat a wall of tsc output as a regression
without checking it names your files.

## What happened this session

**The versioned ConfigDef dataset is built**, which was the highest-leverage item
on the list and the thing six planned pages were waiting for.

- `scripts/scrape-kafka-configdef.mjs` reads Kafka's own generated docs at
  `kafka.apache.org/<version>/generated/<kind>_config.html`, which `ConfigDef`
  emits at release time, so it is the primary source rather than a
  transcription of one.
- `src/data/kafka-configdef/` holds the result: **930 settings across seven
  kinds and sixteen versions, 2.5 to 4.1**, as facts and descriptions in
  separate files per kind.
- `src/lib/tools/kafka-configdef.ts` reads it and holds no data, so a page
  imports only the kind it needs.
- `src/lib/tools/__check-kafka-configdef.ts` is 268 assertions.

**It was mutation tested, and that is what made it correct.** The first run was
all green and three real bugs were still in it. 31 breaking edits were applied
one at a time to the library and the scraper; 30 were caught, and the survivor
is a documented equivalent mutant (dropping a length guard that is an
optimisation, not a behaviour). The three bugs the process found:

1. **Kafka annotates duration and size defaults from 2.6**, so the Default
   column reads `10000 (10 seconds)`. That made 110 settings look like they
   changed default in 2.6 when only the documentation did, and it broke every
   comparison against a configured value, because `30000` does not equal
   `30000 (30 seconds)`.
2. **A change point was being emitted wherever a setting resumed after an
   absence**, which protected nothing and manufactured false claims:
   `remote.storage.enable` carried `type: boolean` at 3.0 and again at 3.6,
   which any history view reads as the type having changed.
3. **Kafka's own docs ship semicolon-less entities** (`&lt;random-UUID&gt`).
   Browsers render them, a strict decoder does not, so
   `<application.id>-<random-UUID>` arrived truncated.

The reasoning behind all five design decisions is in the ConfigDef entry under
"Judgement calls worth not re-litigating" in `src/lib/tools/README.md` and must
not be re-derived.

**A deprecation flag was added to the dataset**, read out of the prose because
`ConfigDef` has none. It is deliberately narrow: a `/deprecat/i` scan flags
sixteen still-present settings and **fifteen of them are wrong**, because the
`sasl.oauthbearer.*` family describes a JAAS *option* as deprecated while being
the replacement itself. It also harvests the announced removal version, which
gave the best check in the whole harness: `removalAnnounced` comes from the prose
and `until` comes from which versions the setting appears in, and where the
announced version exists in the dataset the two must agree.
`auto.include.jmx.reporter` announced 4.0 and is last seen in 3.9.

**The config upgrade checker shipped**, the first page reading the dataset:
`kafka-config-upgrade.ts`, `kafka-config-upgrade-checker.astro`, and 215
assertions in `__check-kafka-config-upgrade.ts`. It was mutation tested too, 26
of 29 caught with all three survivors documented as equivalent mutants, and that
pass found three more real problems: a credential value reaching a finding title,
severity being ranked by the target version's importance alone (which rated the
`acks` 1-to-`all` change as medium, because 3.0 relabels `acks` as low
importance), and a downgrade not being named as one in the verdict.

**What that tool is actually about** is not finding the differences, it is being
right about the consequence, because Kafka has three and they are not
interchangeable: a client ignores an unknown config with one WARN line, a broker
does the same except for ZooKeeper mode, and a topic config is rejected outright.
The severity separation is the product, and it is what the mutation pass exists
to protect.

## The client-side rule is now written down

Asked for directly and recorded at the top of `src/lib/tools/README.md`, because
it governs every tool added from here.

**The hard rule is that nothing may ever call our own server.** No API route, no
data endpoint, no serverless function, no form post. The host is only asked for
the static assets a page already references, and anything a tool needs is bundled
at build time.

**A tool may call a third party directly from the visitor's browser** when it
genuinely needs live data, because our server is not in that path. That is an
allowed exception with five conditions attached (never our origin, never the
pasted input, visitor-initiated, disclosed in the tool before the request, and
the tool still returns a verdict without it). No tool needs it today. The rule
carries four `grep` commands that verify it against `dist/`, and they were clean
on 2026-07-28.

One real gap was closed while writing it: **`generator.ts` had no `submit`
handler**, unlike the other two mounts. Its forms were safe only by accident,
because HTML implicit submission needs exactly one single-line text field and all
24 of them have two or more. A single-field generator would have quietly started
GET-submitting field values into the URL, the browser history and the host's
access log. It now calls `preventDefault` like the others.

## Start here

**Kafka is at 19 done, 61 ready.** Twelve shipped on 2026-07-28, and nine of them
came from two shared foundations rather than from nine separate efforts:

- The config upgrade checker, the CRC32C calculator and batch verifier, and the
  JAAS config decoder.
- Four calculators over one `kafka-sizing.ts`, replacing eight roadmap rows
  because most of them were the same three multiplications.
- Five generators over one `kafka-config-generate.ts`, which holds the security
  block every remaining generator row needs: producer, consumer, topic,
  client.properties and ACL. Each one checks its own output
  through an analyzer already on this site.

**The pattern is the point.** The next batch of generator rows (broker and KRaft,
quota, Streams, MirrorMaker, Connect, exactly-once) are thin now: the
security block, the `.properties` emitter, the credential-free provider reference
and the self-check plumbing all exist. Add a spec, a schema, a `generate`, notes,
and a page.

**The Questions accordion is gone from every page**, and `Tool.astro` has no
`faq` prop any more. Ten pages had one and seventy-six never did. The reasoning,
and the fact that it drops the `FAQPage` JSON-LD those ten emitted, is under
"No Questions section" in `src/lib/tools/README.md`. Do not add one back.

**The analyse, implement, review pipeline is now written down** at the top of
`src/lib/tools/README.md` and is required for every tool from here. Stage three
is the one that finds things: it has caught a real bug in every tool built under
it, including two assertions that could not fail and two rules that could not
fire.

The dataset is wired up and the first page reading it has shipped, so the pattern
to copy exists. Three pieces of work are left of the six it unlocks:

1. **Broker config explorer.** 365 broker settings, searchable, with the version
   history per setting. `suggestName` already handles the typo case, and
   `changesFor` gives the history directly.
2. **Default config reference.** The same data as a browsable table per kind.
   Cheap once the explorer exists, and it targets a different search.
3. **Better rules in the three existing config linters** (producer, consumer,
   config diff). They currently carry hand-written defaults. Reading through
   `kafka-configdef.ts` instead means a version selector on each page and no
   more hand-maintained values. The accessor has now been exercised by a real
   page, which was the reason to wait.

Copy the wiring from `kafka-config-upgrade-checker.astro`. Two things it settles:

- **Import one kind by dynamic import, not the barrel.** `() => import(
  "../data/kafka-configdef/producer.json").then((m) => m.default)` then
  `asConfigDefSet`. Each kind becomes its own chunk, so the page loads only what
  it analyses: the upgrade checker's own chunk is 18 kB and the broker dataset is
  a separate 77 kB that a producer config never fetches. There is deliberately
  no module importing all seven.
- **`analyze` may be async**, which is what makes the above possible. The
  workbench already awaits it.

Read `src/lib/tools/kafka-configdef.ts` first: the exported functions are the
API those pages want, and `resolve`, `removedBetween`, `changedBetween` and
`defaultAt` cover most of it.

Two things to get right when wiring it up, both already decided:

- **Import one kind, not the barrel.** `import producer from
  "../data/kafka-configdef/producer.json"` then `asConfigDefSet(producer)`. There
  is deliberately no module that imports all seven: that would put 500 kB on
  every page.
- **The descriptions are the newest version's wording**, not per-version. A page
  showing the text should say which release it came from, which is why
  `SettingDescription` carries a `version`. Do not imply it is version-neutral.

### The other Kafka tools, unchanged from before

Still ready, still need no dependency, and read through the tested
`kafka-properties.ts`:

1. `.properties` to YAML converter, and the Strimzi CRD converter, which is the
   same transformation with a schema on the end.
2. The timestamp and retention unit converters. Small, and the retention one
   pairs with the storage calculator. **The retention one should read
   `defaultReading` from the new dataset**, which already carries Kafka's own
   "7 days" for 604800000.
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

The ConfigDef dataset does not change that. It is JSON compiled into a static
chunk, per kind, and the largest one gzips to 7 kB.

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

1. **`dist/` is tracked**, 218 files. Every build rewrites all 96 HTML files, so
   each commit buries the source change under generated diff. Fix is
   `echo "dist/" >> .gitignore` then `git rm -r --cached dist`. Deliberately not
   done, because changing what a pushed repo tracks is the owner's call.
2. **`.astro/` is tracked**, and it is Astro's generated type cache. It dirties
   the working tree after every build. Same fix, and this one is unambiguous.
3. **`tool-search.ts`** is 168 finished lines that nothing calls. The navigation
   gap is real at 79 tools: the hub shows six per category. Wire it up or delete
   it.
4. **The "delete the harness afterwards" rule** in `src/lib/tools/README.md` is
   now contradicted by nineteen committed harnesses. The rule has deliberately
   not been rewritten; a note beside it lists what exists.
5. **Whether the scrape should be re-run on a schedule.** Kafka 4.2 will add a
   version and change some defaults, and nothing detects that. Re-running
   `scripts/scrape-kafka-configdef.mjs` is one command and the harness will fail
   loudly if a parse assumption broke, which is the useful part. Adding a version
   means one line in `VERSIONS`.

## The verification standard for this repo

Established by the agent runs and reaffirmed by this session, which found three
real bugs after a green first run.

- **A first all-green harness run is not evidence.** Mutate the library and
  confirm the harness catches it. A scripted mutation pass is worth the twenty
  minutes: it found two bugs here that reading the code had not, and it proved
  which assertions were load-bearing rather than decorative.
- **Do not verify an implementation against itself.** Write the expectations from
  the upstream source or the spec before the implementation exists. The
  ConfigDef expectations came from the KIPs and Kafka's release history, and
  three of them disagreed with the dataset. Two were the dataset being right and
  the expectation being stale knowledge (`linger.ms` became 5 in 4.0;
  `bootstrap.servers` documents an empty default rather than being required);
  one was a real bug. **Chase every disagreement to a source before editing
  either side.**
- **An assertion that cannot fail is worse than none**, because it reads as
  coverage. Two here were exactly that until mutation testing exposed them: a
  "keeps its list structure" check that passed just as well when nested items
  were promoted, and a redundant-change-point check written to allow the one
  case that was producing them.

## The shared-foundation lesson, repeated because it keeps paying

`kafka-properties.ts` was written first, by hand, before any Kafka tool was
delegated, so seven tools read one implementation instead of growing seven
parsers. Four separate agents then audited that module and found four things
wrong with it, three of them in comments confident enough to have justified
false-positive rules downstream.

The ConfigDef dataset is the same bet made a second time, and deliberately so:
six pages will read one dataset rather than six copies of a defaults table. The
same follow-up applies. **It is worth having somebody else read it**, especially
`defaultAt`, where the difference between a null default, an empty default and a
documented `""` decides whether a linter reports a missing required setting as
fine.

## Commands

```bash
cd "D:/Personal/Projects/nokeyvault-projects/Github/plucat"

npm run build            # expect 96 pages, no errors
node scripts/roadmap-status.mjs   # regenerate KAFKA.md and KUBERNETES.md

# rebuild the ConfigDef dataset. --offline reuses the HTML cached under $TEMP,
# which turns 112 fetches into a parse. Drop it to pick up a new Kafka release.
node scripts/scrape-kafka-configdef.mjs
node scripts/scrape-kafka-configdef.mjs --offline

# every harness. esm and the --define are BOTH required: importing a value from
# findings.ts pulls in src/consts.ts, which reads import.meta.env, and under cjs
# the harness dies at import before a single check runs. Windows box, so $TEMP.
for h in check check-names check-capacity check-contract check-x509 \
         check-compose check-patch check-gateway-api check-topology check-jsonpath \
         check-kafka-properties check-kafka-config-diff check-confluent-wire \
         check-partitioner check-kafka-topic-name check-kafka-replication \
         check-kafka-producer-lint check-kafka-consumer-lint check-kafka-configdef \
         check-kafka-config-upgrade check-kafka-crc check-kafka-jaas check-kafka-sizing \
         check-kafka-config-generate; do
  printf "%-32s " "__$h"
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

`scripts/scrape-kafka-configdef.mjs` contains an em dash on purpose, in the
entity table and in the pattern that strips them, and it is outside the swept
tree. That is the one legitimate occurrence in the repo.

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
- **The ConfigDef scrape caches to `$TEMP/plucat-kafka-configdef-cache`.** If a
  parse looks wrong, delete that directory and re-run without `--offline` before
  suspecting the parser: a half-written cache file would be read back as truth.
