# Why this site exists

Read this before deciding what to build here. `README.md` covers *how* to run
the project; this is *what it is for*, and it is the document that should
settle arguments about scope.

---

## The one-line version

Free tools that developers reach for while doing cloud work, published on their
own domain, so people who have never heard of Nuvozy meet it while solving a
problem they already had.

---

## The problem it solves

Nuvozy sells read-only cloud cost, security and compliance scanning. It is a
considered purchase: somebody has to already believe they have a spend or
posture problem, trust us with a read-only role, and go through a demo.

That is a narrow top of funnel. The blog on nuvozy.com attracts people already
searching for "CSPM" or "cloud cost optimization", which means it only reaches
people at the end of the journey, and it is a small audience competing against
every vendor with a content team.

Meanwhile, the same engineers search for very different things every week:

- "is this yaml valid"
- "terraform fmt online"
- "aws arn format"
- "subnet calculator"
- "cron expression meaning"

Enormous volume, no vendor loyalty, and served today mostly by ad-covered
single-page sites that ask you to paste an IAM policy into a form that POSTs it
to a server. **That is the gap.** These are people doing exactly the work our
product is about, at the moment they are doing it.

---

## Why a separate site, not a section of nuvozy.com

The tools lived at `nuvozy.com/tools/*` for a day before being split out on
2026-07-27. The reasons for moving them:

1. **Different intent, different visitor.** Somebody pasting a broken YAML file
   is not evaluating a scanner. Putting a workbench inside a sales site makes
   the sales site feel unfocused and makes the tool feel like bait.
2. **The tools site can be louder about being free.** "No account, nothing
   uploaded, no email" is a strong claim that reads oddly next to pricing
   tiers, and reads perfectly on its own property.
3. **Two link-earning surfaces instead of one.** Tools attract links from
   forums, docs and cheat sheets in a way product pages never do. Those links
   land here, and this site links to Nuvozy.
4. **Failure is cheap.** If a tool flops, or the whole idea does, nothing on
   the product site has to be unpicked.

The Nuvozy blog **stayed on nuvozy.com** on purpose. Those posts are product
marketing that sells the scanner, and they already carry Search Console
history. Moving them would have meant redirects and lost authority for no gain.
The blog *here* is a different thing: explanations of the failures these tools
catch.

**A subdomain was considered and rejected.** `tools.nuvozy.com` looks like a
compromise but takes the cost of coupling without the benefit: subdomains do
not share ranking strength the way a subfolder does, and there is little
authority on a young marketing site to inherit anyway. Meanwhile it forfeits
the two reasons that matter most above: forums, wikis and answer sites link to
a neutral tool domain far more readily than to a vendor subdomain, and a dead
subdomain stays attached to the brand. If the tools ever should be coupled to
the product, the honest form is the subfolder they came from, not a subdomain.

---

## Name and domain

**CloudOps Toolkit, at `cloudopstoolkit.com`.** Deliberately not descriptive: a keyword domain
would date the moment the tool mix changes, and the tools have to be findable
by their own page titles regardless. It ends in `cat`, which quietly echoes the
Unix command on a site whose core action is pasting a file to read it: a nod
the audience catches without anyone explaining it, and which costs nothing if
missed. It also has no search competition, so it owns its own name immediately.

**That only holds as long as nothing here ever draws a cat.** As a nod it
flatters a technical audience; as a mascot it kills the joke and makes a tools
site read as twee. The mark stays the chevron in `public/favicon.svg`.

The domain is not registered yet, which is the one thing standing between this
and a launch. `SITE_NAME` and `SITE_URL` in `src/consts.ts` and `site` in
`astro.config.mjs` are the only places the brand is written down.

---

## What success looks like

In rough order of how soon they should move:

1. **Organic traffic to individual tools.** Each tool page targets a specific
   search intent. If a tool gets no impressions after a few months indexed, its
   page is wrong or the tool is not one people search for.
2. **Inbound links we did not ask for.** The point of a genuinely good free
   tool is that people link to it from Stack Overflow answers, internal wikis
   and newsletters. This is the compounding asset.
3. **Referrals to nuvozy.com.** Every tool page ends with the same honest
   distinction: this reads a file, a scan reads the account. That is a real
   argument, not a banner.
4. **Demo requests attributable to this site.** The last mile, and the slowest.
   Do not judge the project on this in the first six months.

**None of this is measured yet.** There is no analytics on this site at all.
That is the first real gap to close.

---

## What this site is not

- **Not a lead magnet.** No email gate, no "enter your work email to see your
  results", no account. If a tool is only useful after a form, it is not good
  enough. Gating would also kill the links in point 2, which is the entire
  compounding value.
- **Not a demo of the product.** The tools do not simulate a scan or show fake
  findings. They do a real job completely.
- **Not a place to be vague about limits.** Every tool says plainly what it
  cannot see. A tool that overstates itself gets found out on the first real
  file and costs more trust than it earns.
- **Not a dumping ground.** A tool belongs here if a cloud engineer would
  plausibly search for it. "Would somebody type this into Google at 4pm on a
  Tuesday" is the test.
- **Not asking for money.** There is no contribution link, no payment path and
  nothing to buy. See below.

---

## Why there is no payment path

A Stripe contribution feature was built and then removed on 2026-07-29: an
amount picker, four tier links, a pay-what-you-want fallback and a modal.

**Stripe India is invite-only and business-only.** The links were never going
to be filled in, so what shipped would have been five dead buttons and a check
that failed forever. Deleting it was cheaper than maintaining a feature waiting
on an invitation that may not come.

That was the trigger. The reason not to rush a replacement in is better:

**A site with nothing to sell has no reason to want your data**, and that is the
whole argument for pasting a Kubernetes Secret or a Kafka credential into it.
The privacy promise on every tool page is stronger when there is no commercial
relationship anywhere near it. Removing the payment path made the site's central
claim easier to believe, not harder.

If contributions are ever revisited, two things hold:

1. **A HOSTED link, never an embedded checkout.** A payment widget puts a
   third-party script and an outbound request into a shipped chunk, which is
   exactly what the client-side rule in `src/lib/tools/README.md` forbids. A
   hosted link is an `<a href>`: the visitor leaves and this site never sees a
   request.
2. **The framing is "support", never "donation".** Under Indian law a donation
   from abroad implicates FCRA, while a voluntary payment for a freely provided
   service is an export of services under FEMA. The word choice is not cosmetic.

`npm run check` fails if payment markers reappear in the tree. That guard is not
a judgement that this can never change; it is there so that if the site starts
asking for money again, it is a deliberate edit to that check rather than a
stray component nobody reviewed.

---

## The constraints that follow from all this

These are not style preferences. Each one falls out of the strategy above, and
each was re-decided at least once before being written down.

| Constraint | Why it follows |
|---|---|
| **Everything runs in the browser** | The tools take IAM policies, Kubernetes Secrets and network diagrams. "Nothing you paste is uploaded" is both true and the single most persuasive thing on the site, and it is only true if no tool ever adds a server round-trip. |
| **Validators first** | "Is this valid, and where exactly is it wrong" is the question people arrive with. Burying it under analysis loses them. |
| **No account, no email, no gate** | See "not a lead magnet". |
| **Generators check themselves** | Running generated output back through the matching validator turns "good defaults" into something demonstrated on the page. It is also what stops a generator and its validator drifting apart. |
| **Categorise by platform, not by verb** | People arrive holding a Kubernetes problem, not a validation problem. |
| **Say what the tool cannot see** | See "not a place to be vague about limits". It is also the honest bridge to the product. |

Engineering detail for all of it lives in
[`src/lib/tools/README.md`](src/lib/tools/README.md).

---

## Open questions

- **How hard to push Nuvozy.** Currently: one line in the nav, one footer
  credit, one honest closing section per tool page. That feels right. Turning
  it up would trade the trust the free tools buy for short-term clicks.
- **Whether the blog earns its keep.** One post so far. It exists to hold
  explanations too long for a tool page and to give each tool an inbound link
  from a topic somebody actually searches for. If posts do not do that, stop
  writing them rather than writing more.
- **Nothing measures any of this.** No analytics, no event when a tool runs.
