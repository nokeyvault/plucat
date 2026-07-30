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

## Still open

### Tier 3, consolidation

Each needs a judgement, not a rule:

- **`kubernetes-schema-validator`** — slug says schema validator, page says it is
  not one. Fix the slug or fix the page. This is a bug either way.
- **`kafka-partition-calculator` vs `kafka-partitioner-calculator`** — two
  letters apart, genuinely different tools. Rename the second to something like
  Key to Partition Mapper.
- **`redis-memory-calculator` vs `redis-key-memory-calculator`** — close enough
  to merge, and both are mine. The second is a mode of the first.
- **`resp-protocol-decoder` vs `resp3-decoder`** — arguable. The RESP2
  comparison is a feature rather than a tool, and merging costs a landing page
  targeting "resp3" specifically. Decide deliberately.
- **The three JWT decoders** — defensible as intent-specific pages, but they need
  distinct framing and cross-links or they split the signal.

Any merge needs a 301 from the retired slug. A dropped URL on an indexed site is
worse than the duplication.

### Tier 4, performance

- Lazy-load the search index on focus, so the nav script is a few KB on first
  paint.
- `<link rel="preload" as="font">` for the Inter woff2, currently discovered
  late through an inline `@font-face`.
- Slim `404.html`, which carries a full homepage-sized payload at 85 KB.
- The largest reference pages are 140 to 160 KB of HTML. Defer the below-fold
  tables rather than splitting the pages, which would hurt their usefulness.
