// Harness for prometheus-relabel.ts.
//
// The anchoring rule is the whole reason this tool exists, so it is asserted in
// BOTH directions and at the boundary: `api` must not match `api-server`, and
// `.*api.*` must. A one-directional check would pass against an implementation
// that never anchors anything.
//
// hashmod is pinned to PUBLISHED FNV-1a 64 test vectors rather than to whatever
// this implementation returns. That matters more here than almost anywhere else
// on the site: a wrong hash still produces a number, still distributes targets
// across shards, and simply does not agree with Prometheus, so every shard would
// scrape the wrong set and nothing would look broken.

import {
  traceRelabel, applyRelabel, anchor, fnv1a64, expand, afterDiscard, ACTIONS,
} from "./prometheus-relabel";
import type { Labels, RelabelRule } from "./prometheus-relabel";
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

const run = (labels: Labels, rules: RelabelRule[]) => applyRelabel(labels, rules);

// --- FNV-1a 64, against published vectors ------------------------------------
//
// These are facts about the algorithm, not about this code.
ok("fnv1a64 of the empty string is the offset basis", fnv1a64("") === 0xcbf29ce484222325n);
ok('fnv1a64("a") matches the published vector', fnv1a64("a") === 0xaf63dc4c8601ec8cn);
ok('fnv1a64("foobar") matches the published vector', fnv1a64("foobar") === 0x85944171f73967e8n);
// A Number implementation loses precision at the first multiply and would give
// a plausible wrong answer, so assert the value exceeds what a double holds.
ok("the hash exceeds Number.MAX_SAFE_INTEGER, so BigInt is load-bearing",
  fnv1a64("foobar") > BigInt(Number.MAX_SAFE_INTEGER));

// --- anchoring, in both directions -------------------------------------------

ok("anchor wraps as a non-capturing group", anchor("a|b").source === "^(?:a|b)$");
ok("an alternation is fully anchored", anchor("a|b").test("b") && !anchor("a|b").test("xb"));
ok("a substring pattern does NOT match", !anchor("api").test("api-server"));
ok("a wrapped pattern DOES match", anchor(".*api.*").test("api-server"));
ok("an exact pattern matches", anchor("api-server").test("api-server"));
ok("the default regex matches anything", anchor("(.*)").test("whatever"));

// --- expand ------------------------------------------------------------------
{
  const m = "a-b".match(anchor("(.*)-(.*)"))!;
  ok("$1 expands", expand("$1", m) === "a");
  ok("${2} expands", expand("${2}", m) === "b");
  ok("both forms in one string", expand("$1/${2}", m) === "a/b");
  // Go expands a missing group to empty rather than leaving the literal.
  ok("a missing group expands to empty", expand("$9", m) === "");
  ok("literal text survives", expand("x$1y", m) === "xay");
}

// --- keep and drop -----------------------------------------------------------
{
  const labels = { __meta_kubernetes_pod_name: "api-server", job: "k8s" };

  const kept = run(labels, [{ source_labels: ["__meta_kubernetes_pod_name"], regex: ".*api.*", action: "keep" }]);
  ok("keep with a matching regex keeps the target", !kept.dropped);

  // THE trap: unanchored thinking drops everything.
  const dropped = run(labels, [{ source_labels: ["__meta_kubernetes_pod_name"], regex: "api", action: "keep" }]);
  ok("keep with an unanchored substring regex DROPS the target", dropped.dropped);

  const d = run(labels, [{ source_labels: ["job"], regex: "k8s", action: "drop" }]);
  ok("drop with a matching regex drops", d.dropped);
  const nd = run(labels, [{ source_labels: ["job"], regex: "other", action: "drop" }]);
  ok("drop with a non-matching regex keeps", !nd.dropped);

  // Rules after a drop must not run.
  const stopped = run(labels, [
    { source_labels: ["job"], regex: "k8s", action: "drop" },
    { target_label: "should_not_exist", replacement: "x", action: "replace" },
  ]);
  ok("rules after a drop do not run", stopped.steps.length === 1);
  ok("and the later rule left no trace", !("should_not_exist" in stopped.final));
}

// --- replace -----------------------------------------------------------------
{
  const labels = { __address__: "10.0.0.1:9100", job: "node" };

  const r = run(labels, [{
    source_labels: ["__address__"], regex: "([^:]+):.*", target_label: "instance_ip", replacement: "$1",
  }]);
  ok("replace sets the target from a capture", r.final.instance_ip === "10.0.0.1");

  // Defaults: no regex is (.*), no replacement is $1, so it copies.
  const copied = run(labels, [{ source_labels: ["job"], target_label: "job_copy" }]);
  ok("replace with defaults copies the source value", copied.final.job_copy === "node");

  // The silent no-op.
  const noop = run({ ...labels, existing: "keepme" }, [{
    source_labels: ["job"], regex: "nomatch", target_label: "existing", replacement: "changed",
  }]);
  ok("a non-matching replace leaves the target untouched", noop.final.existing === "keepme");
  ok("and the trace records that it did not match", noop.steps[0].matched === false);

  // An empty replacement DELETES the label.
  const removed = run({ ...labels, doomed: "value" }, [{
    source_labels: ["job"], regex: "(.*)", target_label: "doomed", replacement: "",
  }]);
  ok("an empty replacement removes the target label", !("doomed" in removed.final));

  // A replacement referencing a group that does not exist expands to empty and
  // therefore also removes the label. Same mechanism, different cause.
  const viaMissingGroup = run({ ...labels, doomed: "value" }, [{
    source_labels: ["job"], regex: "(.*)", target_label: "doomed", replacement: "$7",
  }]);
  ok("a missing capture group also removes the label", !("doomed" in viaMissingGroup.final));

  // An invalid target label name is an error rather than a silent write.
  const bad = run(labels, [{ source_labels: ["job"], target_label: "not-a-valid-name", replacement: "x" }]);
  ok("an invalid target label name is reported", bad.errors.length === 1);
  ok("and nothing is written", !("not-a-valid-name" in bad.final));
}

// --- multiple source labels and the separator --------------------------------
{
  const labels = { a: "one", b: "two" };
  // The capture group is required, and its absence is itself worth an
  // assertion. The default replacement is `$1`, so a regex with no group
  // expands to empty and DELETES the target. The first version of this check
  // omitted the group and read as a join bug when the join was fine.
  const joined = run(labels, [{ source_labels: ["a", "b"], regex: "(one;two)", target_label: "t" }]);
  ok("two source labels join with a semicolon", joined.final.t === "one;two");
  ok("and the trace shows the joined value", joined.steps[0].sourceValue === "one;two");

  const noGroup = run(labels, [{ source_labels: ["a", "b"], regex: "one;two", target_label: "t" }]);
  ok("a matching regex with no capture group deletes the target, because $1 is empty",
    noGroup.steps[0].matched && !("t" in noGroup.final));

  // A regex written for one value never matches two joined ones.
  const missed = run(labels, [{ source_labels: ["a", "b"], regex: "one", target_label: "t" }]);
  ok("a one-value regex does not match a two-label join", missed.steps[0].matched === false);

  const custom = run(labels, [{ source_labels: ["a", "b"], separator: "-", regex: "(one-two)", target_label: "t" }]);
  ok("a custom separator is used", custom.final.t === "one-two");

  // A missing label contributes an empty string rather than failing.
  const partial = run({ a: "one" }, [{ source_labels: ["a", "missing"], regex: "(.*)", target_label: "t" }]);
  ok("a missing source label contributes an empty string", partial.steps[0].sourceValue === "one;");
}

// --- label actions -----------------------------------------------------------
{
  const labels = {
    __meta_kubernetes_pod_label_app: "web",
    __meta_kubernetes_pod_label_tier: "front",
    job: "k8s",
  };

  const mapped = run(labels, [{
    action: "labelmap", regex: "__meta_kubernetes_pod_label_(.+)", replacement: "$1",
  }]);
  ok("labelmap copies by label NAME", mapped.final.app === "web" && mapped.final.tier === "front");
  ok("and leaves the originals in place", "__meta_kubernetes_pod_label_app" in mapped.final);

  const droppedLabels = run(labels, [{ action: "labeldrop", regex: "__meta_.*" }]);
  ok("labeldrop removes matching names", !("__meta_kubernetes_pod_label_app" in droppedLabels.final));
  ok("and keeps the rest", droppedLabels.final.job === "k8s");

  const keptLabels = run(labels, [{ action: "labelkeep", regex: "job" }]);
  ok("labelkeep removes everything else", Object.keys(keptLabels.final).length === 1);
  ok("and keeps the named one", keptLabels.final.job === "k8s");

  // Prometheus refuses a config that gives these source_labels.
  const withSource = run(labels, [{ action: "labeldrop", regex: "job", source_labels: ["job"] }]);
  ok("labeldrop with source_labels is an error", withSource.errors.length === 1);
}

// --- keepequal and dropequal -------------------------------------------------
{
  const labels = { a: "same", b: "same", c: "different" };
  ok("keepequal keeps when equal", !run(labels, [{ action: "keepequal", source_labels: ["a"], target_label: "b" }]).dropped);
  ok("keepequal drops when not equal", run(labels, [{ action: "keepequal", source_labels: ["a"], target_label: "c" }]).dropped);
  ok("dropequal drops when equal", run(labels, [{ action: "dropequal", source_labels: ["a"], target_label: "b" }]).dropped);
  ok("dropequal keeps when not equal", !run(labels, [{ action: "dropequal", source_labels: ["a"], target_label: "c" }]).dropped);
}

// --- hashmod, lowercase, uppercase -------------------------------------------
{
  const labels = { __address__: "Host-A:9100" };
  const h = run(labels, [{ action: "hashmod", source_labels: ["__address__"], target_label: "shard", modulus: 4 }]);
  const expected = String(fnv1a64("Host-A:9100") % 4n);
  ok("hashmod writes hash mod modulus", h.final.shard === expected);
  ok("and the value is inside the modulus", Number(h.final.shard) >= 0 && Number(h.final.shard) < 4);

  ok("hashmod without a modulus is an error",
    run(labels, [{ action: "hashmod", source_labels: ["__address__"], target_label: "shard" }]).errors.length === 1);

  const lower = run(labels, [{ action: "lowercase", source_labels: ["__address__"], target_label: "lc" }]);
  ok("lowercase lowercases the source value", lower.final.lc === "host-a:9100");
  const upper = run(labels, [{ action: "uppercase", source_labels: ["__address__"], target_label: "uc" }]);
  ok("uppercase uppercases the source value", upper.final.uc === "HOST-A:9100");
}

// --- the __ discard rule -----------------------------------------------------
{
  const survived = afterDiscard({ __name__: "up", __tmp_x: "scratch", job: "node", __address__: "a:1" });
  ok("__name__ survives", survived.__name__ === "up");
  ok("an ordinary label survives", survived.job === "node");
  ok("__tmp_ is discarded", !("__tmp_x" in survived));
  ok("__address__ is discarded", !("__address__" in survived));
}

// --- unknown action ----------------------------------------------------------
ok("an unknown action is reported",
  run({ a: "1" }, [{ action: "nonsense" as never }]).errors.length === 1);
// Every documented action runs without an error when given what it needs.
// labeldrop and labelkeep are excluded from the source_labels form deliberately:
// they take none, and Prometheus refuses a config that sets them, so including
// them here would have asserted the opposite of the rule two checks above.
ok("every value-based action is accepted",
  ACTIONS.filter((a) => a !== "labeldrop" && a !== "labelkeep")
    .every((a) => run({ a: "1", b: "1" }, [{ action: a, source_labels: ["a"], target_label: "b", modulus: 2 }]).errors.length === 0));
ok("and the two name-based actions are accepted without source_labels",
  (["labeldrop", "labelkeep"] as const)
    .every((a) => run({ a: "1", b: "1" }, [{ action: a, regex: "a" }]).errors.length === 0));

// --- the text layer ----------------------------------------------------------

const yaml = (labels: string, rules: string) => `labels:\n${labels}\nrelabel_configs:\n${rules}`;

ok("empty input is not an error", traceRelabel("").findings.length === 0);
ok("bad YAML is reported", traceRelabel("labels:\n  a: [").verdict.title === "Could not parse the YAML");
ok("a missing labels block is explained", traceRelabel("relabel_configs: []").verdict.title === "Nothing to trace");
ok("a missing rules block is explained", traceRelabel("labels:\n  a: b").verdict.title === "Nothing to trace");

{
  // The anchoring finding must fire on exactly the case it describes.
  const r = traceRelabel(yaml(
    "  __meta_kubernetes_pod_name: api-server",
    "  - source_labels: [__meta_kubernetes_pod_name]\n    regex: api\n    action: keep",
  ));
  fires("an unanchored keep regex", r, "RELABEL-ANCHORED");
  ok("and the verdict says the target is dropped", r.verdict.title === "The target is dropped");

  // And must NOT fire when the regex genuinely does not match at all, because
  // then anchoring is not the explanation and saying so would mislead.
  const unrelated = traceRelabel(yaml(
    "  __meta_kubernetes_pod_name: api-server",
    "  - source_labels: [__meta_kubernetes_pod_name]\n    regex: database\n    action: keep",
  ));
  silent("a regex that matches nothing at all", unrelated, "RELABEL-ANCHORED");

  // Nor when the anchored regex matched.
  const fine = traceRelabel(yaml(
    "  __meta_kubernetes_pod_name: api-server",
    "  - source_labels: [__meta_kubernetes_pod_name]\n    regex: .*api.*\n    action: keep",
  ));
  silent("a correctly wrapped regex", fine, "RELABEL-ANCHORED");
}

{
  const r = traceRelabel(yaml(
    "  job: node\n  existing: keepme",
    "  - source_labels: [job]\n    regex: nomatch\n    target_label: existing\n    replacement: changed",
  ));
  fires("a replace that did nothing", r, "RELABEL-REPLACE-NOOP");
}

{
  const r = traceRelabel(yaml(
    "  job: node",
    "  - source_labels: [does_not_exist]\n    regex: (.*)\n    target_label: t",
  ));
  fires("a source label that does not exist", r, "RELABEL-MISSING-SOURCE");
}

{
  const r = traceRelabel(yaml(
    "  job: node",
    "  - source_labels: [job]\n    regex: (.*)\n    target_label: __tmp_scratch\n    replacement: $1",
  ));
  fires("a __ label that will be discarded", r, "RELABEL-UNDERSCORE-DISCARDED");
  silent("a label that survives", traceRelabel(yaml(
    "  job: node",
    "  - source_labels: [job]\n    regex: (.*)\n    target_label: kept\n    replacement: $1",
  )), "RELABEL-UNDERSCORE-DISCARDED");
}

{
  const r = traceRelabel(yaml("  job: node", "  - action: labeldrop\n    regex: job\n    source_labels: [job]"));
  fires("labeldrop given source_labels", r, "RELABEL-LABELDROP-SOURCE");
}

{
  // The trace itself is the product, so assert its shape.
  const r = traceRelabel(yaml(
    "  __address__: 10.0.0.1:9100",
    "  - source_labels: [__address__]\n    regex: '([^:]+):.*'\n    target_label: ip\n    replacement: $1",
  ));
  const panel = r.formatted ?? "";
  ok("the trace shows the input labels", panel.includes("Input labels"));
  ok("the trace shows the source value", panel.includes('"10.0.0.1:9100"'));
  ok("the trace says whether the regex matched", panel.includes("MATCHED"));
  ok("the trace shows the result", panel.includes("ip = 10.0.0.1"));
  ok("the trace shows what is stored after the __ discard", panel.includes("After the __ labels are discarded"));
  ok("and __address__ is gone from that section", panel.split("After the __ labels are discarded")[1].includes("__address__") === false);

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  ok("no em or en dashes anywhere in the output", !dashes.test(
    [panel, r.verdict.title, r.verdict.detail, ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""])].join("\n"),
  ));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} prometheus-relabel checks pass`);
