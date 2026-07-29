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

### 6. Sitemap: per-URL lastmod, honest changefreq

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

## Done

- **Renamed to CloudOps Toolkit on cloudopstoolkit.com**, 2026-07-29, before the
  domain was pointed. Small because `SITE_NAME` was abstracted: 18 files read
  it and none hardcoded it.
- **The .htaccess canonical block is enabled** and points at the apex, matching
  `SITE_URL`. It was broken briefly during the rename, which is worth reading
  the comment in that file about: a search and replace missed `cloudopstoolkit.com`
  because of the escaped dot, so one `RewriteCond` stayed commented while its
  `RewriteRule` went live. A rule without its condition redirects everything.
- **The grammar bug is fixed** across all 196 tool pages.

## Backlog, in the order worth doing it

### Tier 1, mechanical and sitewide

| Fix | Scope | Note |
|---|---|---|
| ~~`"This tool is free, and stay that way"`~~ | `SupportCta.astro` | **DONE.** Now "and will stay that way" on all 196 |
| Empty `h2` | `ToolWorkbench.astro` | `data-tool-count` is empty until a result renders. 121 pages |
| `og:image` + `apple-touch-icon` + manifest | `Base.astro` | One default image unblocks every share |
| ~~Uncomment the HTTPS and www redirect~~ | `.htaccess` | **DONE.** Enabled and pointed at cloudopstoolkit.com |
| `BreadcrumbList` schema | `Tool.astro` | The breadcrumb is already rendered |
| Sitemap: add legal pages, per-URL lastmod, honest changefreq | sitemap config | |

### Tier 2, the biggest CTR lever

63 titles and 188 descriptions. This is real writing, not a script: a truncated
description rewritten by regex is still bad, just shorter. Do it per category so
the phrasing stays consistent within a set.

Add a check that FAILS on a description over 160 characters or a title missing
its category keyword, so the fix cannot regress and new tools cannot reintroduce
it.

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
