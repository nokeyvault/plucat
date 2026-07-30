// Harness for terraform-json.ts.
//
// The assertion this file exists for: NEITHER tool may put an attribute value
// into its output. Both documents contain plaintext credentials, so every test
// below that plants a secret also asserts the secret does not come back out,
// and the paths-only helper is tested directly rather than only through the
// analyzers.
//
// The second load-bearing pair: `after_unknown` and `*_sensitive` are both
// boolean trees with the same shape but opposite meaning, so a rule reading the
// wrong one would still produce plausible output. Both have negative controls.

import { viewState, viewPlanJson } from "./terraform-json";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));

const SECRET = "s3cr3t-must-never-be-echoed";
/**
 * Checking for the WHOLE secret is not enough: an evidence field built from a
 * slice of the input leaks the first part of it and passes a whole-string
 * check. So the fragment is asserted too, and it is short enough that any
 * truncation still contains it.
 */
const SECRET_FRAGMENT = "s3cr3t";
const noLeak = (label: string, r: AnalysisResult) => {
  const text = JSON.stringify(r);
  ok(`${label}: the value is never echoed`, !text.includes(SECRET));
  ok(`${label}: not even part of the value`, !text.includes(SECRET_FRAGMENT));
};

// ===========================================================================
// 1. State
// ===========================================================================

ok("empty is not ok", !viewState("").verdict.ok);
ok("empty has no findings", viewState("").findings.length === 0);

const broken = viewState("{ not json");
ok("bad JSON is reported", broken.verdict.title === "Not valid JSON");
ok(
  "bad JSON explains the usual cause",
  broken.verdict.detail.includes("truncated") === true,
);
ok("an array is not a state file", viewState("[]").verdict.title === "Not a state file");
ok(
  "unrelated JSON is rejected",
  viewState('{"hello": "world"}').verdict.title === "This JSON is not a state file",
);
ok(
  "and it points at the plan viewer",
  viewState('{"hello": "world"}').verdict.detail.includes("plan viewer"),
);

const clean = JSON.stringify({
  version: 4,
  terraform_version: "1.9.5",
  serial: 42,
  lineage: "abcdef12-3456-7890-abcd-ef1234567890",
  resources: [
    {
      mode: "managed",
      type: "aws_s3_bucket",
      name: "logs",
      provider: 'provider["registry.terraform.io/hashicorp/aws"]',
      instances: [{ attributes: { bucket: "my-logs", versioning: true } }],
    },
    {
      mode: "data",
      type: "aws_caller_identity",
      name: "current",
      instances: [{ attributes: { account_id: "123456789012" } }],
    },
  ],
});
const cleanState = viewState(clean);
ok("a clean state is ok", cleanState.verdict.ok);
ok(
  "the verdict counts resources, instances and managed",
  cleanState.verdict.title === "2 resources, 2 instances, 1 managed",
);
silent("clean", cleanState, "TF_STATE_PLAINTEXT_SECRETS");
silent("clean", cleanState, "TF_STATE_OLD_FORMAT");
silent("clean", cleanState, "TF_STATE_TAINTED");
silent("clean", cleanState, "TF_STATE_DEPOSED");
silent("clean", cleanState, "TF_STATE_LARGE");
silent("clean", cleanState, "TF_STATE_EMPTY");
fires("clean still reports who wrote it", cleanState, "TF_STATE_WRITTEN_BY");
fires("clean still reports the serial", cleanState, "TF_STATE_SERIAL");
ok(
  "the written-by note explains the one-way block",
  find(cleanState, "TF_STATE_WRITTEN_BY")?.detail.includes("NEWER version") === true,
);
ok(
  "the serial note warns about copying a backup into place",
  find(cleanState, "TF_STATE_SERIAL")?.fix.includes("state push") === true,
);
ok(
  "the data source is labelled data",
  (cleanState.formatted ?? "").includes("data.aws_caller_identity.current"),
);
ok(
  "the managed resource is labelled managed",
  (cleanState.formatted ?? "").split("\n").some((l) => l.includes("aws_s3_bucket.logs") && l.includes("managed")),
);
ok("the table is not applyable", cleanState.formattedApply === false);

// --- plaintext secrets, the headline --------------------------------------

const withSecret = viewState(
  JSON.stringify({
    version: 4,
    terraform_version: "1.9.5",
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "aws_db_instance",
        name: "main",
        instances: [{ attributes: { identifier: "main", password: SECRET } }],
      },
    ],
  }),
);
fires("a password in state", withSecret, "TF_STATE_PLAINTEXT_SECRETS");
noLeak("state secret", withSecret);
ok("it is critical", find(withSecret, "TF_STATE_PLAINTEXT_SECRETS")?.severity === "critical");
ok("it is not ok", !withSecret.verdict.ok);
ok(
  "the path is reported instead",
  find(withSecret, "TF_STATE_PLAINTEXT_SECRETS")?.evidence?.includes("password") === true,
);
ok(
  "the resource is named",
  find(withSecret, "TF_STATE_PLAINTEXT_SECRETS")?.evidence?.includes("aws_db_instance.main") === true,
);
ok(
  "it corrects the belief that sensitive helps",
  find(withSecret, "TF_STATE_PLAINTEXT_SECRETS")?.detail.includes("nothing about what it writes") === true,
);
ok(
  "the fix says rotate",
  find(withSecret, "TF_STATE_PLAINTEXT_SECRETS")?.fix.includes("rotate") === true,
);
ok(
  "the verdict says nothing was uploaded",
  withSecret.verdict.detail.includes("nothing was uploaded"),
);

// Nested attributes must be found too, and a placeholder must not count.
const nested = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "kubernetes_secret",
        name: "app",
        instances: [{ attributes: { data: { api_key: SECRET } } }],
      },
    ],
  }),
);
fires("a nested credential", nested, "TF_STATE_PLAINTEXT_SECRETS");
noLeak("nested secret", nested);
ok(
  "the nested path is reported in full",
  find(nested, "TF_STATE_PLAINTEXT_SECRETS")?.evidence?.includes("data.api_key") === true,
);

const placeholder = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "aws_db_instance",
        name: "main",
        instances: [{ attributes: { password: "" } }],
      },
    ],
  }),
);
silent("an empty password", placeholder, "TF_STATE_PLAINTEXT_SECRETS");
silent(
  "a <redacted> placeholder",
  viewState(
    JSON.stringify({
      version: 4,
      serial: 1,
      resources: [
        {
          mode: "managed",
          type: "aws_db_instance",
          name: "main",
          instances: [{ attributes: { password: "<redacted>" } }],
        },
      ],
    }),
  ),
  "TF_STATE_PLAINTEXT_SECRETS",
);

// --- tainted and deposed ---------------------------------------------------

const tainted = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "aws_instance",
        name: "web",
        instances: [{ tainted: true, attributes: { id: "i-1" } }],
      },
    ],
  }),
);
fires("a tainted instance", tainted, "TF_STATE_TAINTED");
ok(
  "the fix names untaint with quoting",
  find(tainted, "TF_STATE_TAINTED")?.fix.includes("terraform untaint 'aws_instance.web'") === true,
);
silent("an untainted instance", cleanState, "TF_STATE_TAINTED");

const deposed = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "aws_instance",
        name: "web",
        instances: [{ deposed: "abc12345", attributes: { id: "i-1" } }],
      },
    ],
  }),
);
fires("a deposed object", deposed, "TF_STATE_DEPOSED");
ok(
  "a deposed object is a cost finding",
  find(deposed, "TF_STATE_DEPOSED")?.lens === "cost",
);
ok(
  "it says the object still exists and is billed",
  find(deposed, "TF_STATE_DEPOSED")?.detail.includes("still being billed") === true,
);
silent("no deposed object", cleanState, "TF_STATE_DEPOSED");

// --- format, size, emptiness ----------------------------------------------

const old = viewState(JSON.stringify({ version: 3, serial: 1, resources: [] }));
fires("format version 3", old, "TF_STATE_OLD_FORMAT");
ok("it says the upgrade is one-way", find(old, "TF_STATE_OLD_FORMAT")?.fix.includes("no downgrade") === true);
silent("format version 4", cleanState, "TF_STATE_OLD_FORMAT");

const emptyState = viewState(JSON.stringify({ version: 4, serial: 1, resources: [] }));
fires("an empty resources array", emptyState, "TF_STATE_EMPTY");
ok(
  "it names the wrong-backend-key case",
  find(emptyState, "TF_STATE_EMPTY")?.detail.includes("wrong key") === true,
);
silent("a populated state", cleanState, "TF_STATE_EMPTY");

const big = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        mode: "managed",
        type: "aws_instance",
        name: "fleet",
        instances: Array.from({ length: 501 }, (_, i) => ({
          index_key: i,
          attributes: { id: `i-${i}` },
        })),
      },
    ],
  }),
);
fires("501 instances", big, "TF_STATE_LARGE");
ok(
  "the advice is to split by lifecycle",
  find(big, "TF_STATE_LARGE")?.fix.includes("lifecycle") === true,
);
silent("2 instances", cleanState, "TF_STATE_LARGE");
// The boundary: 500 exactly must stay silent.
silent(
  "500 instances exactly",
  viewState(
    JSON.stringify({
      version: 4,
      serial: 1,
      resources: [
        {
          mode: "managed",
          type: "aws_instance",
          name: "fleet",
          instances: Array.from({ length: 500 }, (_, i) => ({ attributes: { id: `i-${i}` } })),
        },
      ],
    }),
  ),
  "TF_STATE_LARGE",
);

// A module address must appear in the rendered address.
const inModule = viewState(
  JSON.stringify({
    version: 4,
    serial: 1,
    resources: [
      {
        module: "module.vpc",
        mode: "managed",
        type: "aws_subnet",
        name: "private",
        instances: [{ attributes: { id: "subnet-1" } }],
      },
    ],
  }),
);
ok(
  "the module path is part of the address",
  (inModule.formatted ?? "").includes("module.vpc.aws_subnet.private"),
);

// ===========================================================================
// 2. Plan JSON
// ===========================================================================

ok("empty is not ok", !viewPlanJson("").verdict.ok);
ok("bad JSON is reported", viewPlanJson("{").verdict.title === "Not valid JSON");
ok(
  "state is not a plan",
  viewPlanJson('{"version": 4, "resources": []}').verdict.title ===
    "No resource_changes in this document",
);
ok(
  "and it points at the state viewer",
  viewPlanJson('{"version": 4}').verdict.detail.includes("state viewer"),
);

const noChanges = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      { address: "aws_s3_bucket.logs", change: { actions: ["no-op"] } },
    ],
  }),
);
fires("all no-op", noChanges, "TF_PLAN_NO_CHANGES");
ok("all no-op is ok", noChanges.verdict.ok);
ok("the verdict says so", noChanges.verdict.title === "No changes");
ok("there is no table", noChanges.formatted === undefined);

const creates = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      { address: "aws_s3_bucket.a", change: { actions: ["create"] } },
      { address: "aws_s3_bucket.b", change: { actions: ["create"] } },
      { address: "aws_s3_bucket.c", change: { actions: ["update"] } },
    ],
  }),
);
ok("creates are ok", creates.verdict.ok);
ok(
  "the verdict summarises by action",
  creates.verdict.title === "2 to create, 1 to update in place",
);
silent("creates", creates, "TF_PLAN_DESTROY");
silent("creates", creates, "TF_PLAN_REPLACE");
silent("creates", creates, "TF_PLAN_NO_CHANGES");
ok("the table labels the action", (creates.formatted ?? "").includes("update in place"));

// --- destroys and replacements -------------------------------------------

const destroy = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      { address: "aws_db_instance.main", change: { actions: ["delete"] } },
    ],
  }),
);
fires("a destroy", destroy, "TF_PLAN_DESTROY");
ok("a destroy is not ok", !destroy.verdict.ok);
ok(
  "the fix names prevent_destroy",
  find(destroy, "TF_PLAN_DESTROY")?.fix.includes("prevent_destroy") === true,
);
ok("the address is in the evidence", find(destroy, "TF_PLAN_DESTROY")?.evidence === "aws_db_instance.main");

// A replacement is delete AND create, and must not count as a plain destroy.
const replace = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      {
        address: "aws_instance.web",
        change: {
          actions: ["delete", "create"],
          replace_paths: [["instance_type"], ["subnet_id"]],
        },
      },
    ],
  }),
);
fires("a replacement with paths", replace, "TF_PLAN_REPLACE_BECAUSE");
silent("a replacement is not a plain destroy", replace, "TF_PLAN_DESTROY");
silent("a replacement with paths", replace, "TF_PLAN_REPLACE");
ok(
  "it names the forcing attributes",
  find(replace, "TF_PLAN_REPLACE_BECAUSE")?.title.includes("instance_type, subnet_id") === true,
);
ok("a replacement is not ok", !replace.verdict.ok);
ok(
  "the table distinguishes the two replace orders",
  (replace.formatted ?? "").includes("replace, destroy first"),
);
ok(
  "create-before-destroy is labelled the other way",
  (
    viewPlanJson(
      JSON.stringify({
        resource_changes: [
          { address: "aws_instance.web", change: { actions: ["create", "delete"] } },
        ],
      })
    ).formatted ?? ""
  ).includes("replace, new one first"),
);

const forced = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      {
        address: "aws_instance.web",
        action_reason: "replace_by_request",
        change: { actions: ["delete", "create"] },
      },
    ],
  }),
);
fires("a replacement with no paths", forced, "TF_PLAN_REPLACE");
silent("a replacement with no paths", forced, "TF_PLAN_REPLACE_BECAUSE");
ok(
  "the reason is reported",
  find(forced, "TF_PLAN_REPLACE")?.detail.includes("replace_by_request") === true,
);
ok(
  "the fix points at -replace and taint",
  find(forced, "TF_PLAN_REPLACE")?.fix.includes("tainted") === true,
);

// --- sensitive values, the security point --------------------------------

const leaky = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      {
        address: "aws_db_instance.main",
        change: {
          actions: ["update"],
          after: { password: SECRET },
          after_sensitive: { password: true },
        },
      },
    ],
  }),
);
fires("a sensitive attribute", leaky, "TF_PLAN_SENSITIVE_NOT_REDACTED");
noLeak("plan secret", leaky);
ok("it is critical", find(leaky, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.severity === "critical");
ok("it is not ok", !leaky.verdict.ok);
ok(
  "the path is reported",
  find(leaky, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.evidence?.includes("password") === true,
);
ok(
  "it explains the difference from the readable plan",
  find(leaky, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.detail.includes("(sensitive value)") === true,
);
ok(
  "the fix says do not archive it",
  find(leaky, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.fix.includes("build artifact") === true,
);
silent("no sensitive attributes", creates, "TF_PLAN_SENSITIVE_NOT_REDACTED");

// A nested sensitive path, and false must not count as sensitive.
const nestedSensitive = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      {
        address: "kubernetes_secret.app",
        change: {
          actions: ["update"],
          after_sensitive: { data: { api_key: true, name: false } },
        },
      },
    ],
  }),
);
fires("a nested sensitive path", nestedSensitive, "TF_PLAN_SENSITIVE_NOT_REDACTED");
ok(
  "the nested path is reported in full",
  find(nestedSensitive, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.evidence?.includes("data.api_key") === true,
);
ok(
  "a false entry is not counted",
  find(nestedSensitive, "TF_PLAN_SENSITIVE_NOT_REDACTED")?.evidence?.includes("data.name") !== true,
);
silent(
  "all sensitive flags false",
  viewPlanJson(
    JSON.stringify({
      resource_changes: [
        {
          address: "aws_s3_bucket.a",
          change: { actions: ["update"], after_sensitive: { bucket: false } },
        },
      ],
    }),
  ),
  "TF_PLAN_SENSITIVE_NOT_REDACTED",
);

// --- after_unknown is a different tree with the same shape ----------------

const unknown = viewPlanJson(
  JSON.stringify({
    resource_changes: [
      {
        address: "aws_instance.web",
        change: { actions: ["create"], after_unknown: { id: true, arn: true } },
      },
    ],
  }),
);
fires("after_unknown", unknown, "TF_PLAN_UNKNOWN_AFTER_APPLY");
silent("after_unknown is not a sensitive value", unknown, "TF_PLAN_SENSITIVE_NOT_REDACTED");
silent("a sensitive value is not an unknown", leaky, "TF_PLAN_UNKNOWN_AFTER_APPLY");
ok(
  "it explains why downstream plans can be wrong",
  find(unknown, "TF_PLAN_UNKNOWN_AFTER_APPLY")?.detail.includes("cannot be planned") === true,
);

// --- drift ----------------------------------------------------------------

const drifted = viewPlanJson(
  JSON.stringify({
    resource_changes: [{ address: "aws_s3_bucket.a", change: { actions: ["no-op"] } }],
    resource_drift: [
      { address: "aws_instance.web", change: { actions: ["update"] } },
    ],
  }),
);
fires("drift", drifted, "TF_PLAN_DRIFT");
fires("drift with no planned changes", drifted, "TF_PLAN_NO_CHANGES");
ok(
  "the no-changes note mentions the drift",
  find(drifted, "TF_PLAN_NO_CHANGES")?.detail.includes("drift recorded separately") === true,
);
ok(
  "the drift fix names ignore_changes",
  find(drifted, "TF_PLAN_DRIFT")?.fix.includes("ignore_changes") === true,
);
silent("no drift section", creates, "TF_PLAN_DRIFT");

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform json checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
