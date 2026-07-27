# HANDOFF — Plucat state (updated 2026-07-27)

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

Twenty-seven tools, at the **root** of the site rather than under `/tools/`,
because here the tools are the site. 41 pages total, including one page per
category under `/category/<key>/`, including the hub,
blog, about and sitemap.

| Category | Tools |
|---|---|
| Kubernetes | YAML validator, YAML generator, Secret decoder, RBAC viewer, resource calculator, manifest diff, **network policy viewer** |
| Terraform | Validator and `terraform fmt` formatter |
| Docker | Dockerfile linter |
| Web security | CSP evaluator |
| AWS | IAM policy validator, **IAM policy evaluator**, S3 bucket policy analyzer, S3 bucket policy generator, ARN decoder |
| Data formats | JSON validator, YAML validator, YAML/JSON converter |
| Encode & decode | Base64, Unix timestamp converter, JWT decoder, hash generator |
| Identifiers | UUID generator |
| Networking & scheduling | VPC/CIDR calculator, VPC subnet planner, cron explainer, cron generator |

Two more are listed as "In progress" in the nav and on the hub, rendered
unlinked so they set expectation without producing a 404: **Cloud Waste
Calculator** and **CIS Benchmark Explorer**.

`src/data/tools.ts` is the registry. It drives the nav dropdown, the hub, the
footer, the category pages and the sitemap, so adding a tool is one entry plus
one page file.

**The nav dropdown lists categories, not tools.** At twenty-five entries it had
become a wall rather than a menu. Each category links to `/category/<key>/`,
which is generated from the registry and also targets the "kubernetes tools"
kind of search that the hub, covering everything, was never going to answer.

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
# write a scratch harness that imports them, then:
npx esbuild src/lib/tools/__check.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile=/tmp/check.mjs && node /tmp/check.mjs
```

**Use `esm` and the `--define`, not `cjs`.** Anything importing a value from
`findings.ts` pulls in `src/consts.ts`, which reads `import.meta.env`. That is
undefined outside Vite and empty under `cjs`, so the harness dies at import
with a confusing `Cannot read properties of undefined` before a single check
runs.

The four assertions worth keeping, each of which caught a real bug during the
original build, are listed in `src/lib/tools/README.md`. Delete the harness
afterwards.

## Known gaps

- No analytics, so no signal on whether any of this works.
- No OG image; social shares render as plain text cards.
- No RSS feed for the blog.
- The blog has one post.
- Tool counts are hand-maintained in three places — the table in `README.md`,
  the one here, and the built list in `TOOLS-ROADMAP.md`. Adding a tool means
  updating all three; nothing derives them from `src/data/tools.ts`.
