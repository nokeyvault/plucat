# Plucat

Free browser-side developer tools for cloud config, plus a blog. A standalone
static site, built by the team behind [Nuvozy](https://www.nuvozy.com) and
deployed independently of it.

> **Name and domain: Plucat, at `plucat.com`.** Everything user-facing reads
> from `SITE_NAME` in `src/consts.ts` and every absolute URL from `SITE_URL`
> there or the `site` in `astro.config.mjs`, which takes `SITE` from the
> environment for preview and staging hosts. The domain purchase and DNS are
> not done yet, so nothing is live at it.

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # -> dist/, upload as static files
```

## What is here

Twenty-seven tools, at the root of the site rather than under a `/tools/`
prefix, because on a tools site the tools *are* the site:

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

### The docs

| File | What it covers |
|---|---|
| [WHY.md](WHY.md) | What this site is for and why it exists separately. Read before deciding what to build. |
| [TOOLS-ROADMAP.md](TOOLS-ROADMAP.md) | The full candidate list, triaged into buildable / other people's services / existing CLIs, with sequencing. |
| [HANDOFF.md](HANDOFF.md) | Current state: what is launched, what is not, theme history, known gaps. |
| [`src/lib/tools/README.md`](src/lib/tools/README.md) | Engineering: the contracts, why three parsers are hand-written, how to test a change. Read before touching any rule. |

## The rules that are not negotiable

1. **Everything runs in the browser.** No fetch, no upload, no storage. This
   is not decoration: these tools take IAM policies, Kubernetes Secrets and
   network diagrams, and none of that should be posted to a server. Adding a
   round-trip to any tool breaks the promise the whole site is built on.
2. **Validators first.** The verdict (valid or not, exact line and column,
   plain-language cause) is the product. Analysis is a filterable second act.
3. **No account, no email gate, no gated export.** Top of funnel, not a form.
4. **Generators check themselves** by feeding output back through the matching
   validator on this site.
5. **Categorise by platform**, not by verb. Someone holding a Kubernetes
   problem expects the validator and the generator in one place.

## How it relates to Nuvozy

The rules come from the same detector library the Nuvozy scanner runs against
live cloud accounts, narrowed to what a file can honestly say without seeing
the account. Every tool page ends with that distinction and links back:
config describes what you meant to build, a scan describes what is running.

**Nuvozy does not link here yet, deliberately**: `plucat.com` is not live and
this site has not launched, so a nav item there would ship broken. Adding it is
a one-line change on that side and needs nothing from this repo.

This project is **standalone**. It shares no code, build or dependencies with
the product site, and deploys on its own as static files. The only connection
is the outbound link configured by `PARENT_URL` in `src/consts.ts`.

## Layout

```
src/
  components/     Nav, Footer, and the tool UI (workbench + 4 generator forms)
  data/tools.ts   Registry: drives nav, homepage, footer and sitemap
  layouts/        Base, Tool, BlogPost
  lib/tools/      All the analysis and generation logic (see its README)
  pages/
    index.astro   The tools hub, which is the homepage
    <slug>.astro  One per tool
    blog/         Markdown posts, frontmatter drives the index and sitemap
  styles/         global.css: brand (orange) + ink (neutral) theme tokens
```

## Theme

Light, white canvas with an **orange** accent (`brand-*`), near-black primary
buttons, Inter headings with tight tracking, generous radii and soft tinted
shadows. Monospace is confined to code, output panels and small labels.

Distinct from Nuvozy, which is indigo on cool slate. Two earlier passes were
rejected and the reasons are worth keeping:

- **Dark zinc + amber** - looked fine, but hard to read at night for the person
  who has to use it.
- **Light warm stone + amber-700** - read as old school. The culprits were
  monospace headings, a graph-paper hero, and `amber-700` text, which is
  effectively brown. Orange at `600`+ is warm without being muddy.

`src/styles/global.css` holds the tokens. Every tool component refers to
`brand-*`, so the accent scale re-themes all of them at once. The neutral scale
is a custom `ink-*` rather than Tailwind's `gray`, so a global change is one
block.

**Contrast is checked, not assumed.** Body text is `ink-600` on white (7.5:1),
muted text never goes below `ink-500` (5.0:1), and the accent used for text is
`brand-600` (4.6:1). The lighter oranges are fills only: `brand-500` on white
is about 2:1 and unusable for text.

## Still to build

The full candidate list, triaged by whether a browser can actually do the job,
is in **[TOOLS-ROADMAP.md](TOOLS-ROADMAP.md)**. Short version:

- **Next**: an algorithm explainer, then the X.509 Certificate Decoder. The
  Kubernetes tier is complete.
- **Done, and it was the prize**: the IAM Policy Evaluator answers "is this
  allowed" locally, which AWS's own simulator cannot do without an account.
- **Deliberately not building** commodity tools — the regex tester was dropped
  and the password generator was removed after shipping. The test is whether
  there is a specific thing we get right that the existing options get wrong;
  if not, the page dilutes the site rather than adding to it. The roadmap has
  the full reasoning.
- **In progress on the site**: Cloud Waste Calculator, CIS Benchmark Explorer.
- **Not buildable here**: SSL Labs, VirusTotal, Shodan, Trivy and the vendor
  pricing calculators are hosted services, not tools. The roadmap says why.
- **No analytics yet.** Nothing tracks whether visitors run a tool, so the
  sequencing above is judgement rather than evidence.
