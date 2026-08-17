// Harness for github-actions.ts.
//
// The two critical findings are remote code execution, so both are asserted in
// BOTH directions and with near-misses: a `pull_request` workflow that checks
// out the head is FINE and must not fire, and a `pull_request_target` workflow
// that does not check out the head is also fine. Only the combination is the
// hole, and a checker that fires on either half alone would be ignored inside a
// week.
//
// The billing side is arithmetic, so it is pinned to numbers worked by hand:
// GitHub rounds UP per job, and the macOS multiplier is 10, so 600 runs of 3
// jobs at 4 minutes is 7,200 wall minutes and 72,000 charged.

import {
  lintWorkflow, estimateActionsCost, parseWorkflow, expressions, isPinnedToSha,
  RUNNERS, PLANS, findRunner, findPlan, UNTRUSTED_CONTEXT, GHA_PRICING_CHECKED,
} from "./github-actions";
import { load } from "js-yaml";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// A clean workflow, so every case below changes exactly one thing.
const GOOD = `
name: CI
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: npm test
`;

ok("empty input is not an error", lintWorkflow("").findings.length === 0);
ok("bad YAML is reported", lintWorkflow("a: [").verdict.title === "Could not parse the YAML");
ok("a workflow with no jobs is reported", lintWorkflow("name: x\non: push").verdict.title === "No jobs found");

// `on` is the YAML 1.1 boolean true, so it parses as the key `true` rather than
// the string "on". Reading only doc.on finds nothing and every trigger rule
// silently stops working on a perfectly valid workflow.
{
  const wf = parseWorkflow(load(GOOD));
  ok("triggers are found despite on parsing as a boolean key", wf.triggers.includes("push") && wf.triggers.includes("pull_request"));
  ok("jobs are found", wf.jobs.length === 1 && wf.jobs[0].id === "build");
  ok("timeout is read", wf.jobs[0].timeoutMinutes === 15);
  ok("steps are read", wf.jobs[0].steps.length === 2);
}

ok("expressions are extracted", JSON.stringify(expressions("a ${{ github.ref }} b")) === '["github.ref"]');
ok("a 40 character SHA counts as pinned", isPinnedToSha("owner/act@" + "a".repeat(40)));
ok("a tag does not", !isPinnedToSha("owner/act@v4"));
ok("a short SHA does not", !isPinnedToSha("owner/act@abc1234"));

// The clean workflow must be clean.
{
  const r = lintWorkflow(GOOD);
  ok("a correct workflow raises nothing critical", !r.findings.some((x) => x.severity === "critical"));
  silent("a correct workflow", r, "GHA-NO-PERMISSIONS");
  silent("a correct workflow", r, "GHA-NO-CONCURRENCY");
  silent("a correct workflow", r, "GHA-NO-TIMEOUT");
  silent("a correct workflow", r, "GHA-PERSIST-CREDENTIALS");
  silent("a correct workflow", r, "GHA-DOUBLE-RUN");
  silent("a correct workflow", r, "GHA-SCRIPT-INJECTION");
  silent("a correct workflow", r, "GHA-PR-TARGET-CHECKOUT");
}

// --- 1. pull_request_target with a checkout of the head ----------------------
{
  const bad = GOOD
    .replace("  pull_request:", "  pull_request_target:")
    .replace("        with:\n          persist-credentials: false", "        with:\n          ref: ${{ github.event.pull_request.head.sha }}");
  fires("pull_request_target checking out the head", lintWorkflow(bad), "GHA-PR-TARGET-CHECKOUT");
}
// The same checkout under `pull_request` is ordinary and correct.
{
  const fine = GOOD.replace(
    "        with:\n          persist-credentials: false",
    "        with:\n          ref: ${{ github.event.pull_request.head.sha }}",
  );
  silent("pull_request checking out the head", lintWorkflow(fine), "GHA-PR-TARGET-CHECKOUT");
}
// pull_request_target WITHOUT checking out the head is the safe pattern.
{
  const fine = GOOD.replace("  pull_request:", "  pull_request_target:");
  silent("pull_request_target with a default checkout", lintWorkflow(fine), "GHA-PR-TARGET-CHECKOUT");
}

// --- 2. script injection -----------------------------------------------------
{
  const bad = GOOD.replace("      - run: npm test", "      - run: echo \"${{ github.event.pull_request.title }}\"");
  fires("a pull request title in a run block", lintWorkflow(bad), "GHA-SCRIPT-INJECTION");
}
{
  const bad = GOOD.replace("      - run: npm test", "      - run: git checkout ${{ github.head_ref }}");
  fires("a branch name in a run block", lintWorkflow(bad), "GHA-SCRIPT-INJECTION");
}
// Trusted context must NOT fire. github.sha and github.ref are not attacker text.
{
  const fine = GOOD.replace("      - run: npm test", "      - run: echo ${{ github.sha }} ${{ github.ref }} ${{ github.run_id }}");
  silent("trusted context in a run block", lintWorkflow(fine), "GHA-SCRIPT-INJECTION");
}
// The safe pattern: through the environment, so the shell never re-parses it.
{
  const fine = GOOD.replace(
    "      - run: npm test",
    "      - env:\n          TITLE: ${{ github.event.pull_request.title }}\n        run: echo \"$TITLE\"",
  );
  silent("untrusted data passed through env", lintWorkflow(fine), "GHA-SCRIPT-INJECTION");
}
ok("the untrusted list names the pull request title", UNTRUSTED_CONTEXT.includes("github.event.pull_request.title"));
ok("and does not sweep in a numeric field", !UNTRUSTED_CONTEXT.includes("github.event.pull_request.number"));

// --- 3. unpinned third-party actions ----------------------------------------
{
  const bad = GOOD.replace("      - run: npm test", "      - uses: some-vendor/deploy-action@v2");
  fires("a third-party action on a tag", lintWorkflow(bad), "GHA-UNPINNED-ACTION");
}
{
  const worse = GOOD.replace("      - run: npm test", "      - uses: some-vendor/deploy-action@main");
  fires("a third-party action on a branch", lintWorkflow(worse), "GHA-ACTION-ON-BRANCH");
}
// First-party actions on a tag are the documented pattern and must not fire.
silent("actions/checkout on a tag", lintWorkflow(GOOD), "GHA-UNPINNED-ACTION");
{
  const pinned = GOOD.replace("      - run: npm test", `      - uses: some-vendor/deploy-action@${"b".repeat(40)}`);
  silent("a pinned third-party action", lintWorkflow(pinned), "GHA-UNPINNED-ACTION");
}
// A local action is not a supply-chain risk of this kind.
{
  const local = GOOD.replace("      - run: npm test", "      - uses: ./.github/actions/build");
  silent("a local action", lintWorkflow(local), "GHA-UNPINNED-ACTION");
}

// --- 4. persist-credentials --------------------------------------------------
{
  const bad = GOOD.replace("        with:\n          persist-credentials: false", "");
  fires("checkout with no persist-credentials", lintWorkflow(bad), "GHA-PERSIST-CREDENTIALS");
  silent("checkout with it set to false", lintWorkflow(GOOD), "GHA-PERSIST-CREDENTIALS");
}

// --- 5. structural findings --------------------------------------------------
fires("no timeout", lintWorkflow(GOOD.replace("    timeout-minutes: 15\n", "")), "GHA-NO-TIMEOUT");
fires("no permissions", lintWorkflow(GOOD.replace("permissions:\n  contents: read\n", "")), "GHA-NO-PERMISSIONS");
// Job-level permissions satisfy it too.
{
  const jobLevel = GOOD
    .replace("permissions:\n  contents: read\n", "")
    .replace("    runs-on: ubuntu-latest", "    permissions:\n      contents: read\n    runs-on: ubuntu-latest");
  silent("job-level permissions", lintWorkflow(jobLevel), "GHA-NO-PERMISSIONS");
}
fires("no concurrency", lintWorkflow(GOOD.replace(/concurrency:\n  group:[^\n]*\n  cancel-in-progress: true\n/, "")), "GHA-NO-CONCURRENCY");
fires("push with no branch filter", lintWorkflow(GOOD.replace("  push:\n    branches: [main]", "  push:")), "GHA-DOUBLE-RUN");
silent("push filtered to main", lintWorkflow(GOOD), "GHA-DOUBLE-RUN");
{
  const secretEnv = GOOD.replace("permissions:", "env:\n  TOKEN: ${{ secrets.DEPLOY_TOKEN }}\npermissions:");
  fires("a secret in workflow-level env", lintWorkflow(secretEnv), "GHA-WORKFLOW-LEVEL-SECRETS");
  silent("no workflow env", lintWorkflow(GOOD), "GHA-WORKFLOW-LEVEL-SECRETS");
}
{
  const matrix = GOOD.replace("    runs-on: ubuntu-latest", "    strategy:\n      matrix:\n        node: [18, 20]\n    runs-on: ubuntu-latest");
  fires("a matrix with no fail-fast", lintWorkflow(matrix), "GHA-MATRIX-FAIL-FAST");
  const explicit = matrix.replace("      matrix:", "      fail-fast: false\n      matrix:");
  silent("a matrix with fail-fast set", lintWorkflow(explicit), "GHA-MATRIX-FAIL-FAST");
}

// --- the panel ---------------------------------------------------------------
{
  const panel = lintWorkflow(GOOD).formatted ?? "";
  ok("the panel names the workflow", panel.includes("Workflow   CI"));
  ok("the panel lists the triggers", panel.includes("push, pull_request"));
  ok("the panel shows the timeout", panel.includes("15 min"));
  ok("the panel marks a job with no timeout", (lintWorkflow(GOOD.replace("    timeout-minutes: 15\n", "")).formatted ?? "").includes("none, so 360 min"));
}

// --- billing: hand-worked arithmetic ----------------------------------------
//
// 600 runs x 3 jobs x 4 minutes = 7,200 wall minutes.
// On Linux at 1x that is 7,200 charged. On macOS at 10x it is 72,000.
const cost = (o: Record<string, string | number>): AnalysisResult =>
  estimateActionsCost(Object.entries(o).map(([k, v]) => `${k}: ${v}`).join("\n"));

ok("empty input is not an error", estimateActionsCost("").findings.length === 0);

{
  const r = cost({ plan: "team", "runs-per-month": 600, "jobs-per-run": 3, "minutes-per-job": 4, runner: "linux" });
  ok("Linux wall minutes are 7,200", (r.formatted ?? "").includes("Wall minutes      7,200"));
  ok("and charged minutes are the same at 1x", (r.formatted ?? "").includes("Charged minutes   7,200"));
  fires("a workload inside the allowance", r, "GHA-OVER-ALLOWANCE");
  silent("Linux", r, "GHA-MULTIPLIER");
}
{
  const r = cost({ plan: "team", "runs-per-month": 600, "jobs-per-run": 3, "minutes-per-job": 4, runner: "macos" });
  ok("macOS charges 72,000 for the same work", (r.formatted ?? "").includes("Charged minutes   72,000"));
  fires("macOS", r, "GHA-MULTIPLIER");
  fires("macOS over the allowance", r, "GHA-OVER-ALLOWANCE");
}
{
  const r = cost({ plan: "team", "runs-per-month": 100, "jobs-per-run": 1, "minutes-per-job": 2, runner: "linux" });
  fires("a small workload", r, "GHA-WITHIN-ALLOWANCE");
  silent("a small workload", r, "GHA-OVER-ALLOWANCE");
  ok("and the verdict says it is inside", r.verdict.title.startsWith("Inside the allowance"));
}
// Rounding is per JOB. 10 jobs of 0.5 minutes bill as 10, not as 5.
{
  const r = cost({ plan: "team", "runs-per-month": 100, "jobs-per-run": 10, "minutes-per-job": 0.5, runner: "linux" });
  fires("sub-minute jobs", r, "GHA-ROUNDING");
  ok("and each is billed as a whole minute", (r.formatted ?? "").includes("billed as 1"));
  ok("so 100 x 10 x 1 = 1,000 wall minutes", (r.formatted ?? "").includes("Wall minutes      1,000"));
}
{
  const r = cost({ plan: "public", "runs-per-month": 10000, "jobs-per-run": 5, "minutes-per-job": 10, runner: "macos" });
  fires("a public repository", r, "GHA-PUBLIC-FREE");
  ok("and there is no overage", (r.formatted ?? "").includes("Overage           0"));
  ok("and the verdict says free", r.verdict.title.includes("free on a public repository"));
}
{
  const r = cost({ plan: "team", "runs-per-month": 600, "jobs-per-run": 3, "minutes-per-job": 4, runner: "linux", "rate-override": 0.02 });
  ok("a rate override is used", (r.formatted ?? "").includes("$0.02 per minute"));
}
ok("every run is dated", ids(cost({ plan: "free" })).includes("GHA-RATES-DATED"));
ok("the date is present in the fix text", GHA_PRICING_CHECKED.length === 10);

// The multipliers are the load-bearing facts.
ok("Linux is 1x", findRunner("linux").multiplier === 1);
ok("Windows is 2x", findRunner("windows").multiplier === 2);
ok("macOS is 10x", findRunner("macos").multiplier === 10);
ok("Windows costs twice Linux per minute", findRunner("windows").perMinute === findRunner("linux").perMinute * 2);
ok("macOS costs ten times Linux per minute", Math.abs(findRunner("macos").perMinute - findRunner("linux").perMinute * 10) < 1e-9);
ok("an unknown runner falls back", findRunner("nope").id === RUNNERS[0].id);
ok("an unknown plan falls back", findPlan("nope").id === PLANS[0].id);
ok("public has unlimited minutes", findPlan("public").included === Infinity);

{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [lintWorkflow(GOOD), cost({ plan: "team" })];
  ok("no em or en dashes anywhere in the output", !dashes.test(rs.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n")));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} github-actions checks pass`);
