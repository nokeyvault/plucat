// Harness for docker-capacity.ts.
//
// All three are arithmetic, so every expected value is worked out by hand.
// What is pinned hardest:
//
//   1. The anonymous Hub limit is per SOURCE IP, so a runner pool shares it.
//      Saying it is per person would make the whole page useless.
//   2. Registry layers are SHARED by digest, so N tags is base + N x delta and
//      NOT N x (base + delta). Getting that wrong overstates storage hugely.
//   3. Deleting a tag frees nothing until garbage collection runs.

import {
  calculateHubRateLimit,
  calculateRegistryStorage,
  analyzeBuildContext,
  parseBinarySize,
  HUB_LIMITS_CHECKED,
} from "./docker-capacity";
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
const out = (r: AnalysisResult) => r.formatted ?? "";

// ===========================================================================
// 0. Byte parsing, binary
// ===========================================================================

ok("120MB is 120 MiB", parseBinarySize("120MB") === 120 * 1024 ** 2);
ok("1GB is 1 GiB", parseBinarySize("1GB") === 1024 ** 3);
ok("a bare number is bytes", parseBinarySize("1024") === 1024);
ok("Mi works too", parseBinarySize("512Mi") === 512 * 1024 ** 2);
ok("case does not matter", parseBinarySize("2g") === 2 * 1024 ** 3);
ok("junk is refused", parseBinarySize("lots") === undefined);

// ===========================================================================
// 1. Hub rate limits
// ===========================================================================

ok("empty is not ok", !calculateHubRateLimit("").verdict.ok);
ok("empty has no findings", calculateHubRateLimit("").findings.length === 0);
ok(
  "no pull count is reported",
  calculateHubRateLimit("tier: free").verdict.title === "No pull count given",
);

// 100 per 6 hours anonymous, so 400 in 6 hours is 300 over. Worked out by hand.
const over = calculateHubRateLimit("pulls: 400\ntier: anonymous");
fires("400 anonymous pulls", over, "DOCKER_HUB_OVER_LIMIT");
ok("it is critical", find(over, "DOCKER_HUB_OVER_LIMIT")?.severity === "critical");
ok("it is not ok", !over.verdict.ok);
ok("the excess is right", over.verdict.title === "About 300 pulls over");
ok(
  "it says a 429 looks intermittent",
  find(over, "DOCKER_HUB_OVER_LIMIT")?.detail.includes("intermittent") === true,
);
ok(
  "the fix for anonymous is to authenticate",
  find(over, "DOCKER_HUB_OVER_LIMIT")?.fix.includes("Authenticate") === true,
);

// 200 per 6 hours on free, so 150 fits with 50 to spare.
const fits = calculateHubRateLimit("pulls: 150\ntier: free");
silent("150 free pulls", fits, "DOCKER_HUB_OVER_LIMIT");
ok("the headroom is right", fits.verdict.title === "50 pulls of headroom");
ok("it is ok", fits.verdict.ok);
silent("free tier", fits, "DOCKER_HUB_ANONYMOUS_IS_PER_IP");

// A longer window scales the budget: 200 per 6h over 12h is 400.
const twelveHours = calculateHubRateLimit("pulls: 350\ntier: free\nhours: 12");
silent("350 pulls over twelve hours", twelveHours, "DOCKER_HUB_OVER_LIMIT");
ok("the scaled budget is shown", out(twelveHours).includes("400 pulls available"));

// --- the per-IP point ------------------------------------------------------

const anon = calculateHubRateLimit("pulls: 50\ntier: anonymous");
fires("anonymous", anon, "DOCKER_HUB_ANONYMOUS_IS_PER_IP");
ok("it is critical", find(anon, "DOCKER_HUB_ANONYMOUS_IS_PER_IP")?.severity === "critical");
ok(
  "it names the source IP",
  find(anon, "DOCKER_HUB_ANONYMOUS_IS_PER_IP")?.title.includes("source IP address") === true,
);
const pooled = calculateHubRateLimit("pulls: 50\ntier: anonymous\nrunners: 20");
ok(
  "with runners it divides the budget",
  find(pooled, "DOCKER_HUB_ANONYMOUS_IS_PER_IP")?.detail.includes("about 5 before") === true,
);
ok(
  "and names the NAT gateway",
  find(pooled, "DOCKER_HUB_ANONYMOUS_IS_PER_IP")?.detail.includes("NAT gateway") === true,
);

// --- always present -------------------------------------------------------

fires("any answer", fits, "DOCKER_HUB_MANIFEST_REQUESTS_COUNT");
ok(
  "it says a cached image still counts",
  find(fits, "DOCKER_HUB_MANIFEST_REQUESTS_COUNT")?.title.includes("cached image still costs one") === true,
);
ok(
  "it says multi-platform costs more",
  find(fits, "DOCKER_HUB_MANIFEST_REQUESTS_COUNT")?.detail.includes("more than one") === true,
);
ok(
  "the fix names imagePullPolicy",
  find(fits, "DOCKER_HUB_MANIFEST_REQUESTS_COUNT")?.fix.includes("IfNotPresent") === true,
);
fires("any answer", fits, "DOCKER_HUB_MIRROR_IS_THE_REAL_FIX");
ok(
  "it says a mirror only covers Hub",
  find(fits, "DOCKER_HUB_MIRROR_IS_THE_REAL_FIX")?.fix.includes("not other registries") === true,
);
fires("any answer", fits, "DOCKER_HUB_FIGURES_ARE_DATED");
ok("the date is stated", find(fits, "DOCKER_HUB_FIGURES_ARE_DATED")?.title.includes(HUB_LIMITS_CHECKED) === true);
ok("and it is in the verdict too", fits.verdict.detail.includes(HUB_LIMITS_CHECKED));

// A paid tier is a different budget: 5000 per 24 hours.
const paid = calculateHubRateLimit("pulls: 4000\ntier: business\nhours: 24");
silent("4000 on a paid tier over a day", paid, "DOCKER_HUB_OVER_LIMIT");
ok("the paid budget is used", out(paid).includes("5000 pulls per 24 hours"));

// ===========================================================================
// 2. Registry storage
// ===========================================================================

ok("empty is not ok", !calculateRegistryStorage("").verdict.ok);
ok(
  "no sizes is reported",
  calculateRegistryStorage("tags: 50").verdict.title === "No sizes given",
);

// base 100 MiB shared once, app 10 MiB per tag, 50 tags.
// naive  = (100 + 10) * 50 = 5500 MiB
// actual = 100 + 10 * 50   = 600 MiB
const storage = calculateRegistryStorage("base: 100MB\napp: 10MB\ntags: 50");
ok("the shared total is right", storage.verdict.title.includes("600.0 MiB"));
ok("the naive total is shown", out(storage).includes("5.37 GiB"));
ok("the difference is shown", out(storage).includes("difference"));
fires("any answer", storage, "DOCKER_STORAGE_LAYERS_ARE_SHARED");
ok(
  "the finding names both numbers",
  find(storage, "DOCKER_STORAGE_LAYERS_ARE_SHARED")?.title.includes("600.0 MiB, not 5.37 GiB") === true,
);
ok(
  "the fix is about Dockerfile ordering",
  find(storage, "DOCKER_STORAGE_LAYERS_ARE_SHARED")?.fix.includes("change least come first") === true,
);

// Multiple images multiply the base too: base 100 x 2 + 10 x 5 x 2 = 300 MiB.
const multi = calculateRegistryStorage("base: 100MB\napp: 10MB\ntags: 5\nimages: 2");
ok("images multiply the base", multi.verdict.title.includes("300.0 MiB"));
ok("the image count is shown", out(multi).includes("5 x 2 images"));

const dominated = calculateRegistryStorage("base: 500MB\napp: 5MB\ntags: 10");
fires("a base far larger than the delta", dominated, "DOCKER_STORAGE_BASE_DOMINATES");
ok(
  "the ratio is computed",
  find(dominated, "DOCKER_STORAGE_BASE_DOMINATES")?.title.includes("100 times") === true,
);
silent("a balanced pair", calculateRegistryStorage("base: 20MB\napp: 10MB\ntags: 5"), "DOCKER_STORAGE_BASE_DOMINATES");

fires("any answer", storage, "DOCKER_STORAGE_DELETE_DOES_NOT_FREE");
ok("it is critical", find(storage, "DOCKER_STORAGE_DELETE_DOES_NOT_FREE")?.severity === "critical");
ok(
  "it says GC needs read-only mode",
  find(storage, "DOCKER_STORAGE_DELETE_DOES_NOT_FREE")?.detail.includes("read-only mode") === true,
);
ok(
  "it describes the graph",
  find(storage, "DOCKER_STORAGE_DELETE_DOES_NOT_FREE")?.detail.includes("tag count falls") === true,
);
fires("any answer", storage, "DOCKER_STORAGE_COMPRESSED_NOT_EXTRACTED");
fires("any answer", storage, "DOCKER_STORAGE_MULTI_ARCH_MULTIPLIES");
ok(
  "it says an arm64 layer is a different digest",
  find(storage, "DOCKER_STORAGE_MULTI_ARCH_MULTIPLIES")?.detail.includes("different digest") === true,
);

// ===========================================================================
// 3. Build context
// ===========================================================================

ok("empty is not ok", !analyzeBuildContext("").verdict.ok);
ok(
  "unsized lines are reported",
  analyzeBuildContext("./src/index.ts\n./package.json").verdict.title === "No sized entries found",
);

const context = analyzeBuildContext(`200M	./.git
50M	./node_modules
5M	./src
1M	./package.json
`);
ok("the total is summed", context.verdict.title.includes("256.0 MiB"));
ok("the file count is right", context.verdict.title.includes("4 files"));
ok("entries are sorted largest first", out(context).split("\n")[0]!.includes(".git"));
ok("percentages are shown", out(context).includes("%"));

fires("a large .git", context, "DOCKER_CONTEXT_GIT_DIRECTORY");
ok("it is critical", find(context, "DOCKER_CONTEXT_GIT_DIRECTORY")?.severity === "critical");
ok("it is not ok", !context.verdict.ok);
ok(
  "the share is computed",
  find(context, "DOCKER_CONTEXT_GIT_DIRECTORY")?.title.includes("78%") === true,
);
ok(
  "the fix calls it the highest-value line",
  find(context, "DOCKER_CONTEXT_GIT_DIRECTORY")?.fix.includes("highest-value line") === true,
);
fires("a large node_modules", context, "DOCKER_CONTEXT_NODE_MODULES");
ok(
  "it names the architecture failure",
  find(context, "DOCKER_CONTEXT_NODE_MODULES")?.detail.includes("different platform") === true,
);

// A clean context has neither.
const clean = analyzeBuildContext(`4M	./src/app.js
1M	./src/vendor.js
1M	./package.json
`);
silent("no .git", clean, "DOCKER_CONTEXT_GIT_DIRECTORY");
silent("no node_modules", clean, "DOCKER_CONTEXT_NODE_MODULES");
// src is 83% of it and IS a directory. package.json is a file at the top level
// and must not be suggested for a .dockerignore entry.
fires("a dominant directory", clean, "DOCKER_CONTEXT_LARGE_DIRECTORY");
ok(
  "it names the usual culprits",
  find(clean, "DOCKER_CONTEXT_LARGE_DIRECTORY")?.detail.includes("Test fixtures") === true,
);
ok(
  "a top-level FILE is not called a directory",
  find(clean, "DOCKER_CONTEXT_LARGE_DIRECTORY")?.resource === "src",
);

fires("any context", clean, "DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS");
ok("it is high", find(clean, "DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS")?.severity === "high");
ok(
  "it explains the sending build context pause",
  find(clean, "DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS")?.detail.includes("sending build context") === true,
);
ok(
  "it says BuildKit caches after the first",
  find(clean, "DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS")?.detail.includes("first build pays") === true,
);
fires("any context", clean, "DOCKER_CONTEXT_DOCKERIGNORE_IS_THE_LEVER");
ok(
  "it says excluded files never leave the machine",
  find(clean, "DOCKER_CONTEXT_DOCKERIGNORE_IS_THE_LEVER")?.detail.includes("never leave your machine") === true,
);

// The find -printf shape, bytes with no suffix, works too.
const bytesForm = analyzeBuildContext("1048576 ./a/big.bin\n1024 ./b/small.txt\n");
ok("byte counts are read", bytesForm.verdict.title.includes("1.0 MiB"));
ok("and grouped by top-level directory", out(bytesForm).includes("  a"));

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker capacity checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
