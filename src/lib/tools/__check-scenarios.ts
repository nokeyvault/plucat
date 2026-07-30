// Every scenario in tool-scenarios.ts, run through the real evaluator.
//
// This is the scenario half of __check-examples.ts, and it exists for the same
// reason: a worked example is only worth having if something enforces that it
// still demonstrates what its label claims. A scenario labelled "an explicit
// Deny wins" that evaluates to allowed is worse than no scenario at all,
// because a reader will believe it.
//
// The evaluator is a pure function over (policies, request), so this needs no
// DOM. What it cannot check is that the loader puts the values into the right
// fields; that is what the data-eval attribute assertions below are for, read
// straight out of the component's markup.

import { readFileSync } from "node:fs";
import { evaluate, type PolicyInput, type PolicyKind } from "./iam-evaluate";
import { TOOL_SCENARIOS } from "../../data/tool-scenarios";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

let scenarioCount = 0;

for (const [slug, scenarios] of Object.entries(TOOL_SCENARIOS)) {
  ok(`${slug} has at least one scenario`, scenarios.length > 0);

  for (const s of scenarios) {
    scenarioCount += 1;
    const where = `${slug} / "${s.label}"`;

    const policies: PolicyInput[] = (
      Object.entries(s.policies) as [PolicyKind, string][]
    ).map(([kind, text]) => ({ kind, text }));

    ok(`${where} supplies at least one policy`, policies.length > 0);

    const result = evaluate(policies, {
      action: s.request.action,
      resource: s.request.resource,
      principal: s.request.principal,
      sameAccount: s.request.sameAccount,
      context: s.request.context ?? {},
    });

    // The claim. This is the whole point of the file.
    ok(
      `${where} evaluates to ${s.expectOutcome}, not ${result.outcome}`,
      result.outcome === s.expectOutcome,
    );

    // A scenario whose policies do not parse would still produce an outcome,
    // and it would be the wrong one for the wrong reason.
    ok(`${where} has no policy parse errors: ${result.errors.join("; ")}`, result.errors.length === 0);

    // Every policy supplied should have produced at least one trace, or the
    // scenario is showing a policy that had no bearing on the answer.
    for (const p of policies) {
      ok(
        `${where} traces its ${p.kind} policy`,
        result.traces.some((t) => t.kind === p.kind),
      );
    }

    ok(`${where} has a label`, s.label.trim() !== "");
    ok(`${where} says what it shows`, s.shows.trim().length > 20);
  }
}

ok("there are scenarios to check at all", scenarioCount > 0);

// --- the loader's markup contract -------------------------------------------
//
// The loader writes into data-eval-* fields it does not own. If the component
// is renamed or restructured, every scenario button silently stops working and
// no unit test would notice, so the contract is asserted against the real file.

const component = readFileSync("src/components/PolicyEvaluator.astro", "utf8");
for (const attr of [
  "data-eval-action",
  "data-eval-resource",
  "data-eval-principal",
  "data-eval-same-account",
  "data-eval-add-context",
  "data-eval-context-rows",
  "data-eval-context-key",
  "data-eval-context-value",
]) {
  ok(`PolicyEvaluator.astro still has ${attr}`, component.includes(attr));
}
for (const kind of ["identity", "resource", "scp", "boundary"]) {
  ok(
    `PolicyEvaluator.astro still has a ${kind} policy field`,
    component.includes(`data-eval-policy="${kind}"`),
  );
}

// And the scenario markup the loader reads back out of the page.
const scenarioComponent = readFileSync("src/components/ToolScenarios.astro", "utf8");
for (const attr of [
  "data-tool-scenarios",
  "data-scenario",
  "data-scenario-load",
  "data-scenario-field",
  "data-scenario-policy",
  "data-scenario-context",
]) {
  ok(`ToolScenarios.astro still has ${attr}`, scenarioComponent.includes(attr));
}

// Every policy kind a scenario uses must be a kind the form can hold.
const KINDS = new Set(["identity", "resource", "scp", "boundary"]);
for (const [slug, scenarios] of Object.entries(TOOL_SCENARIOS)) {
  for (const s of scenarios) {
    for (const kind of Object.keys(s.policies)) {
      ok(`${slug} / "${s.label}" uses a real policy kind: ${kind}`, KINDS.has(kind));
    }
  }
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} scenario checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${scenarioCount} scenarios, ${checks}/${checks} scenario checks passed`);
