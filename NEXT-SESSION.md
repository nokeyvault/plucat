# NEXT SESSION: pick up here

Rewritten 2026-07-27. The previous version of this file described four agents
that were interrupted mid-write when the laptop battery died. **That work has
been finished or verified and this file no longer carries it.** Everything below
is still uncommitted.

Read this first, then `src/lib/tools/README.md` (the house rules), then
`HANDOFF.md`.

## The tree is in a known state

Measured, not assumed. All of this was re-run after the last change:

| Check | Result |
|---|---|
| `npm run build` | 82 pages, no errors |
| `__check.ts` | all pass |
| `__check-names.ts` | all pass |
| `__check-capacity.ts` | 23,777/23,777 |
| `__check-contract.ts` | 28/28 |
| `__check-x509.ts` | 27/27 |
| Registry vs page files | only the 2 `soon` slugs have no page, as intended |
| ` ,` sweep for em dash damage | clean |
| Em dashes, en dashes, entities in `src/` | clean |

## What the interrupted agents left, and what happened to it

The useful part of the audit was that its list was **over-reported**. A static
sweep had flagged 17 throw-on-null sites; probing each one with a real null-in-a-
list input found 7 that actually threw. `iam.ts` and `s3-policy.ts` were already
filtering their statement lists and never needed a change.

| Agent | Outcome |
|---|---|
| throw-on-null | **Finished.** `netpol.ts`, `k8s-resources.ts`, `k8s-timing.ts`, `k8s-service.ts` had landed. `rbac.ts` and `iam-evaluate.ts` had received *only prose edits*, so their real bugs were untouched, and are now fixed |
| certificate harnesses | **Done differently.** Nothing had been written. `__check-x509.ts` now exists |
| 3 correctness gaps | Gaps 1 and 2 **verified working** and now covered by assertions. Gap 3 (NUL byte) still not started, and still not reachable from a browser |
| docs and counts | **Finished.** See below |

### The rbac bug the first probe missed, which is worth knowing

A probe that pastes a `Role` with `rules: [- ]` passes, and the bug is still
there. RBAC escalation paths are tested against **resolved grants**, not against
roles, so an unbound Role never reaches `covers()`. Every rbac case has to pair
the Role with a RoleBinding or it measures nothing. Four real throws were hiding
behind that: a null rule, a null entry in `verbs` or `resources`, a scalar
`verbs: get` instead of a list, and a null subject.

### Where a null entry is dropped, and the one place it is not

Dropping a null list entry is right almost everywhere: it names nothing, so it
grants nothing and reserves nothing, and the totals are identical without it.
`__check-contract.ts` asserts that identity rather than trusting it.

`iam-evaluate.ts` is the exception and is deliberately different. An unreadable
statement **might have been the Deny that decides the answer**, so it is reported
through the `errors` channel instead of skipped in silence. The whole claim that
page makes is that a denial is reliable. There is an assertion pinning this, so
nobody tidies it into a quiet filter.

## Also fixed this session

- **Three more em dash removal casualties**, all introduced by the same pass that
  fixed the first six, two of them visitor-facing: `rbac.ts` had "attach an
  existing role, including cluster-admin: to anyone" and "the role lives
  elsewhere: a built-in like cluster-admin or edit, for instance, or the
  reference is broken". `k8s-resources.ts` had "has reserved, and is charged for:
  ten times what it needs".
- **`generateName` derived limits verified and covered.** The library fix had
  landed. The page copy had not: `kubernetes-name-validator.astro` still listed
  as a limitation that "the lower limits a CronJob or a Job carries are not
  applied to a base", which the fix had made false. Both the coverage card and
  the explainer now describe what the tool does, with the real numbers, and
  seven assertions in `__check-names.ts` pin the pairing between the
  `metadata.name` and `generateName` paths so they cannot drift apart again.
- **A wrong number in `k8s-capacity.ts`'s header comment.** It claimed the
  capacity-to-allocatable gap is "15% to 20% on a small node". There is no single
  percentage: on EKS the reservation is flat (255MiB plus 11MiB per pod slot), so
  its share of the node *shrinks* as the node grows, and the old figure was wrong
  at both ends. Measured: 36% of a 4Gi node, 18% of 8Gi, 9% of 16Gi. Five
  assertions in `__check-capacity.ts` now pin the figures the comment quotes.
- **Docs.** `TOOLS-ROADMAP.md`'s Built table said 50 and was 17 tools short; it
  is regenerated at 67 and carries the command that regenerates it. The engine
  README's Layout table covered 42 of 72 modules and now covers all 72. Its
  harness command said `/tmp`, which does not work on this Windows box. Two
  bullets described a password generator that was removed after shipping, one of
  them claiming "Seventeen of the twenty-one tools" have an explainer; it is 64
  of 67, and the three exceptions are the ones it already named.

## Pending work, highest value first

### 1. Test coverage is still the real gap

Four modules had assertions when this started and nine do now, against 72. The
tier 1 list from the audit, minus what is now covered: `k8s-quantity`,
`tls-decode`, `k8s-qos`, `sa-token`, `k8s-deprecations`, `image-ref`,
`k8s-probe`, `kubeconfig`. An audit spot-probed the highest-risk of these and
found them **uncovered, not wrong**, which is the same position `x509` was in
right before its coverage was found to have vanished.

`image-ref` is the one to do first: Docker normalisation means `myhost/app` is a
Hub namespace and `myhost.com/app` is a registry host, which is exactly the kind
of rule that looks arbitrary and gets "simplified".

### 2. Confirmed, not urgent, all unreachable through the UI

- **A NUL byte in a spec value produces unparseable YAML.** Gap 3, never
  started. 11 fuzz failures, one cause: values reach a `# comment` line
  un-escaped, bypassing `yamlScalar()` at `spec-form.ts:169`. Sites:
  `image-pull-secret.ts:356, 359, 367, 369, 380-389` via `inComment()` at `:301`
  (strips `[\r\n]+` but not other control characters); `k8s-pvc.ts:395-406`;
  `k8s-quota.ts:361`; `flux-helmrelease.ts:546, 572`. **Not reachable through a
  browser form**, so not a live bug.
- **`generateMaxPodsReport` can print a negative CIDR prefix.**
  `32 - Math.ceil(Math.log2(demand))` goes below zero past 2^32 addresses.
  Needs two fields at their extremes at once. `__check-capacity.ts` prints it as
  a NOTE rather than asserting it.
- **`validate` on both capacity pages string-matches marker lines** in the
  generated report to detect feasibility. Both alternatives were rejected for
  reasons recorded in comments, and `__check-capacity.ts` pins the coupling.
  Worth a second look, not urgent.

## Three decisions waiting on the owner

Unchanged from the last session except where noted.

1. **`dist/` is tracked, and nothing is committed.** The repo has one commit
   (`00f33c6 Initial commit`) and all of the above is uncommitted, so a crash
   loses it, which is what already happened once. Committing now carries
   thousands of lines of regenerated HTML that bury the source changes. The fix
   is `echo "dist/" >> .gitignore` then `git rm -r --cached dist`. **This is the
   most urgent of the three**, and it is more urgent than it was, because there
   is now more uncommitted work to lose.

2. **`tool-search.ts` is 168 lines of finished, unreachable code.**
   `mountToolSearch` is never called and none of the seven DOM attributes it
   reads (`tool-search.ts:33-38`) exist in any component or page. It tree-shakes
   out and ships zero bytes. Its own header argues for a hub search box so
   "cronjob" finds the CronJob generator, and with 67 tools that navigation gap
   is real. **Wire it up, or delete it.** Note that `HANDOFF.md` describes the
   hub search box as though it works, which is the same class of drift as the
   x509 harness: a document in the present tense about something absent.

3. **The rule "delete the harness afterwards"** (`src/lib/tools/README.md`).
   Five permanent `__check-*.ts` files now contradict it, up from three. The rule
   was again deliberately not rewritten, but a note beside it now lists what
   exists and points at this decision. **Should permanent harnesses become the
   norm?**

## Commands

```bash
cd "D:/Personal/Projects/nokeyvault-projects/Github/plucat"

# build. Expect: 82 page(s) built, no errors
npm run build

# all five harnesses. esm and the --define are both REQUIRED: importing a value
# from findings.ts pulls in src/consts.ts, which reads import.meta.env, and under
# cjs the harness dies at import before a single check runs.
for h in check check-names check-capacity check-contract check-x509; do
  printf "%-18s " "__$h"
  npx esbuild "src/lib/tools/__$h.ts" --bundle --platform=node --format=esm \
    --define:import.meta.env='{}' --outfile="$TEMP/$h.mjs" --log-level=error \
    && node "$TEMP/$h.mjs" | grep -iE "passed|ALL PASS|FAILED|SKIPPED" | tail -1
done
# __check-x509.ts needs openssl on PATH. It skips loudly rather than failing.

# registry versus pages, catches a live slug with no page file
grep -oE 'slug: "[a-z0-9-]+"' src/data/tools.ts | sed 's/slug: "//;s/"//' | sort \
  | while read s; do [ -f "src/pages/$s.astro" ] || echo "no page: $s"; done
# expect exactly: cis-benchmark-explorer, cloud-waste-calculator

# house style. This one is sound and is what catches em dash removal damage.
grep -rnE "[a-zA-Z0-9)\"'] ," src/ --include=*.astro --include=*.ts | grep -v __check
```

**Do not use `grep -rnE "[–—]" src/` for the em dash sweep.** Under this shell
the character class matches any multi-byte character whose first byte is `0xE2`,
so every `↗` and `→` in the tree reports as a hit and the real signal is buried.
`grep -P` refuses to run in this locale. This works:

```bash
node -e "
const fs=require('fs'),path=require('path');const hits=[];
(function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){
  const p=path.join(d,e.name);
  if(e.isDirectory())walk(p);
  else if(/\.(astro|ts)$/.test(e.name)&&!e.name.startsWith('__'))
    fs.readFileSync(p,'utf8').split(/\r?\n/).forEach((l,i)=>{
      if(/[\u2013\u2014]|&mdash;|&ndash;/.test(l))hits.push(p+':'+(i+1)+': '+l.trim());});
}})('src');
console.log(hits.length?hits.join('\n'):'clean');
"
```

## Working notes

- Do not run more than one `npm run build` at a time. It writes to a shared
  `dist/`, so parallel agents must not build. Run one build at the end.
- Rule 7 earned its place again. A static list of 17 throw sites was 7 real ones,
  and the first probe of the rbac cases passed while every bug was still present.
  **Probe the analyzer the way the page calls it, or the test measures nothing.**
- An assertion that cannot fail is worse than no assertion, because it reads as
  coverage. One no-drift check was written for `k8s-service`, found to pass no
  matter what was fed to it, and removed with a comment saying so.
- Agents that hit a broken analyzer correctly refused to promise output they
  could not observe, which left two pages under-claiming until the fix landed.
  If you fan out again, **fix analyzers first, write page copy second.**
