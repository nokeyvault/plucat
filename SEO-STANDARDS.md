# Page standards

Rules every page follows, and the audit backlog that produced them. A new tool
meets these at the point it is added, not in a later cleanup.

`npm run check` enforces the mechanical ones. See TOOL-PAGE-PATTERN.md for the
content structure; this file is about metadata, markup and delivery.

---

## The rules

### 1. Description: 150 characters, keyword first

Google truncates the snippet around 155 to 165 characters. Anything past that is
written for nobody.

- **Hard ceiling 160.** Target 150.
- **The qualifying keyword goes in the first clause**, not the second sentence.
- Write the value, not the feature list. The explainer carries the detail.

Bad, 428 characters, the first 155 say almost nothing specific:

> Validate an Avro schema and understand what it will do to your data, including
> the union ordering rules, the default value rules, the naming constraints, and
> the compatibility implications of every field you declare, plus what the
> Schema Registry will say about it before you register anything at all...

Good, 148:

> Validate an Avro schema and catch the union default rule that breaks
> registration. Runs in your browser; nothing you paste is uploaded.

### 2. Title: the platform keyword is mandatory

A tool in a platform category must name that platform in its `name`. "Connection
Pool Calculator" is not a query anybody types; "Redis Connection Pool
Calculator" is.

The slug already carries the keyword on every one of these. Dropping it from the
title throws away the qualifier for free.

### 3. Title and slug must describe the same thing

If the slug says `schema-validator`, the page validates schemas. A page whose
own copy says "this is not a schema validator" under that slug fails both
queries and misleads the visitor who arrived.

### 4. Every page ships an og:image

`twitter:card: summary_large_image` is a promise. Without an image the share
renders as a blank card, which is worse than declaring `summary`.

### 5. No empty headings

An `h2` filled in later by JavaScript is empty to a crawler and to a screen
reader. Render a sensible default in the HTML and let the script replace it.

### 6. The canonical URL form: www, and NO trailing slash

```
https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester
```

Neither choice is a ranking factor. What matters is that FIVE things agree, and
if you change one you change all five:

1. `SITE_URL` in `src/consts.ts`
2. `site` in `astro.config.mjs`, with `trailingSlash: "never"`
3. the canonical tag, `og:url` and the JSON-LD `url`, all derived from those
4. `src/pages/sitemap.xml.ts` and `public/robots.txt`
5. the rewrite rules in `public/.htaccess`

Two traps, both hit while making this change:

- **`build.format: "file"` is the obvious way to serve an unslashed URL and it
  is wrong.** It emits `foo.html`, so `Astro.url.pathname` ends in `.html` and
  every canonical carries it. Keep directory output and strip the slash in
  Apache instead.
- **`RewriteCond %{REQUEST_FILENAME} !-d` looks like the right guard for the
  slash-stripping rule and inverts its own purpose.** For a request to `/foo/`
  the filename IS the directory, so the condition fails, the slash is never
  stripped, and with `DirectorySlash Off` the request 403s. Guard on
  `%{DOCUMENT_ROOT}/$1/index.html -f` instead.

### 7. Sitemap: per-URL lastmod, honest changefreq

One `lastmod` for 213 URLs tells a crawler nothing about what changed. A
`changefreq: weekly` on a blog with one old post is a claim the content
contradicts.

---

## Deliberately NOT doing

Recorded so the same recommendations do not arrive twice.

### FAQPage schema

**Declined.** Two reasons, either sufficient:

1. Google restricted FAQ rich results in August 2023 to authoritative government
   and health sites. A developer tools site will not get one, so the "free rich
   result" this is usually recommended for does not exist.
2. The Questions accordion was removed from every tool page on 2026-07-28, with
   the reasoning in the engine README. Marking up prose as a Q&A that is not
   presented as a Q&A is structured data that does not match the visible page,
   which is the actual penalty risk.

`BreadcrumbList` IS worth adding: the breadcrumb is already rendered, so the
markup matches what a visitor sees.

### aggregateRating on SoftwareApplication

**Declined.** There are no ratings. Inventing them to win a rich result is
exactly the kind of thing this site's copy promises it does not do, and it is
against Google's own guidelines.

---

## Two audit claims that were wrong

Recorded because both sound plausible and both would waste effort.

**"Nav.js is 124 KB and is shipped 200 times over."** It is one file with a
content hash, byte-identical across every page, so it is fetched once and served
from cache thereafter. The correct statement is that it is 127 KB on FIRST load,
deferred, blocking nothing. Lazy-loading the index on focus is still worth doing
and it is a first-visit improvement, not a 200x one.

**"185 descriptions and 27 titles."** Measured: 188 descriptions over 160
characters, and 63 titles missing their category keyword, not 27. Always
re-measure an audit before scoping from it.

---

## Done, 2026-07-29

All of Tier 1 and Tier 2, plus the nav from Tier 4. Measured before and after.

| | Before | After |
|---|---:|---:|
| Descriptions over 160 characters | 189 | **0** |
| Titles missing the platform keyword | 63 | **0** |
| Titles over 60 characters | 4 | **0** |
| Pages with an empty `h2` | 121 | **0** |
| Pages with no `og:image` | 203 | **0** |
| Nav JavaScript on first load | 127 kB | **under 1 kB** |
| Sitemap URLs with a `lastmod` | 2 of 213 | **217 of 217** |
| Canonical host and URL form | apex, trailing slash | **www, no slash** |
| `BreadcrumbList` schema | none | all 196 tool pages |

Notes worth keeping:

- **The 81 hardest descriptions were written, not trimmed.** The other 107 took
  their own first sentence, which the author had written as the lede, and only
  where that landed between 70 and 160 characters. A description cut mid-clause
  is worse than a long one.
- **`og.png` is generated**, 1200x630, by a minimal PNG encoder using Node's
  zlib. Pointing `og:image` at a file that does not exist breaks the card
  rather than letting it fall back. There is no font rasteriser available, so it
  carries the mark and not the wordmark. Replace `public/og.png` to improve it.
- **The nav loads the search index on focus**, via dynamic import. The listener
  replays the input event afterwards, because otherwise a fast typist loses
  their first keystrokes into a box that is not listening yet.
- **The description check was briefly a ratchet** while 81 were outstanding, and
  became a hard failure again the moment the count hit zero. A budget of zero is
  just a check.
- **The rename cost nine characters of title budget** on every page, because
  "| CloudOps Toolkit" is 18 characters against "| Plucat" at 9. Four titles had
  to be shortened.

## Settled

### Tier 3, consolidation — CLOSED 2026-08-01

All five were judged. **Nothing was merged**, and two slugs were renamed. The
timing mattered: the domain was still unpointed, so no URL was indexed and a
rename cost nothing. That window is now shut, and the next rename will not be
free.

- **`kubernetes-schema-validator` → `kubernetes-api-version-checker`.** The
  registry name was ALREADY "Kubernetes API Version Checker" and the page led
  with a section titled "Why this is not a field-level schema check". Only the
  slug ever lied, so renaming it was the whole fix. Checked before assuming it
  duplicated `kubernetes-api-deprecation-checker`, and it does not: different
  engines, `k8s-cluster.checkApiVersions` against
  `k8s-deprecations.checkDeprecations`.
- **`kafka-partitioner-calculator` → `kafka-key-partition-mapper`**, name now
  "Kafka Key to Partition Mapper". "kafka partitioner calculator" stays in the
  `keyword` field, so the search intent survives the rename.
- **The redis memory pair stays two tools.** They take different inputs and
  answer different questions: `redis-memory-calculator` needs the SHAPE of a
  collection because the encoding moves the answer two to threefold,
  `redis-key-memory-calculator` needs only a count and an average size. Folding
  the second in as a mode would put a per-key-overhead question behind a form
  asking for hash field counts.
- **The RESP pair stays two tools.** One answers "what did the server send", the
  other "what changes if my client negotiates RESP3". That is an upgrade
  question, not a parsing one.
- **The token decoders stay separate, and there are FOUR, not three.** The audit
  missed `docker-registry-token-decoder`. They are wired hub-and-spoke with
  `jwt-decoder` as the hub.

The three "keep both" calls all needed cross-links, and the strip under every
tool page is category-only, so it can never connect four decoders sitting in
four categories. Hence **`seeAlso` in the registry**: a target plus the REASON a
visitor might be on the wrong page, because a bare link disambiguates nothing.
Three checks guard it, all mutation-tested — dead target, self-reference, and a
link with no return link.

Two traps this hit, both now written into the code:

- The field key is `to`, not a second `slug`. Several scripts derive the
  registry's slug list by matching every slug assignment in the file, so a
  nested one adds phantom entries to everything counted from it.
- Writing that matched pattern out literally **inside the comment explaining
  this rule** added exactly such a phantom entry, which the checker then
  reported as a live tool with no page.

Any future merge still needs a 301 from the retired slug. Both renames above
have one, as rule 0 in `.htaccess`, placed first so an old slug takes one hop
from any scheme or host rather than being handed to the HTTPS rule and
redirected twice.

### Tier 4, performance — CLOSED 2026-08-01

The item that mattered was not on the list. **The stylesheet was inlined into
every page**, `inlineStylesheets: "always"` in `astro.config.mjs`, with no
recorded reason. It was 51.6 kB and BYTE-IDENTICAL on all 350 pages, so the site
shipped roughly 18 MB of duplicated CSS that no browser could cache between two
page views, and it was most of what put 95 pages over the 120 kB ceiling.

Setting it to `"auto"` did more than the three page-weight items combined:

| | Before | After |
|---|---:|---:|
| Pages over 120 kB | 95 | **1** |
| `404.html` | 91.7 kB | **40.2 kB** |
| Homepage | 189 kB | 135 kB |
| Largest tool page | ~120 kB | 92 kB |
| Reference pages | "140 to 160 kB" | 64 to 87 kB |

Inlining buys a first paint with no extra round trip, and only for a visitor who
views exactly one page. Everybody who clicks a second link pays 51.6 kB again. On
a 351-page site whose shape is "arrive from search on one tool, then look for the
next", that is the wrong side of the trade.

That closes three of the four items at once:

- ~~Slim `404.html`~~. 40.2 kB, and its own body was never the problem: 51.6 kB
  of the 91.7 was the shared stylesheet and another ~31 kB is the nav and footer
  every page carries.
- ~~The largest reference pages are 140 to 160 kB~~. They are 64 to 87 kB, and no
  below-fold table needed deferring. Note this claim was ALSO stale for a second
  reason: eleven of the fourteen reference pages had already been deleted on
  2026-07-29.
- ~~Lazy-load the search index~~. Already done on 2026-07-29; the nav script went
  127 kB to under 1 kB. It was left on this list after it shipped.
- **Font preload is done**, and is now more important than it was: with the CSS
  external, the `@font-face` is discovered one round trip later than before.
  `Base.astro` imports the woff2 URL rather than hardcoding it, so the
  content hash comes from the build and a font package update cannot leave the
  preload pointing at a 404. Only the latin subset, because `unicode-range`
  means a browser fetches only what it renders.

**A page-weight ratchet now holds the gain**, budget 1, in
`check-consistency.mjs`. It can only go down, and it is to be DELETED rather than
left at zero. The one page over is the homepage, a card grid, not the below-fold
table problem this list originally described.

The font preload has its own check, mutation-tested against a stale hash, a
missing `crossorigin` and a deleted tag. `crossorigin` is required even
same-origin: fonts are fetched in CORS mode, and without it the preload and the
real request are separate cache entries, so the font downloads twice and the
preload is worse than useless.

**One casualty worth recording.** Externalising the CSS broke 9 of the 29 checks
in `scripts/browser/drive-theme.mjs`, which read theme rules out of the inline
`<style>` block only. The theme was fine — every rule was present in the chunk,
byte for byte. That script is the mirror image of the trap in
`src/lib/tools/README.md`: that one warns "do not grep only the chunks, Astro
inlines small scripts", this one was "do not grep only the inline block, Astro
externalises big stylesheets". It reads both now, and fails loudly if it finds no
CSS at all rather than passing nine assertions vacuously against an empty string.

## Still open

Nothing in tiers 3 or 4. The remaining performance headroom is the homepage at
135 kB, which is fifteen categories times six cards with a description on each,
and is a card-grid problem rather than a payload one.
