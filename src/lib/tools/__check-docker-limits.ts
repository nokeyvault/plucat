// Harness for docker-limits.ts.
//
// Both tools are arithmetic, so every expected value below is worked out by
// hand rather than against a second call of the same function. The two claims
// that carry the pages:
//
//   1. `--cpus=N` is EXACTLY `--cpu-quota=N*period --cpu-period=100000`.
//   2. `--memory-swap` is the TOTAL of memory and swap and defaults to TWICE
//      the memory limit. Getting that backwards, or reading it as swap alone,
//      would halve or double every answer the page gives.

import { convertCpuLimits, calculateMemoryLimit, parseSize } from "./docker-limits";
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
// 0. Size parsing, in binary units
// ===========================================================================

ok("512m is 512 MiB", parseSize("512m") === 512 * 1024 * 1024);
ok("1g is 1 GiB", parseSize("1g") === 1024 * 1024 * 1024);
ok("1024k is 1 MiB", parseSize("1024k") === 1024 * 1024);
ok("a bare number is bytes", parseSize("1048576") === 1048576);
ok("an explicit b is bytes", parseSize("512b") === 512);
ok("case does not matter", parseSize("1G") === 1024 ** 3);
ok("a decimal works", parseSize("1.5g") === 1.5 * 1024 ** 3);
ok("junk is refused", parseSize("512mb") === undefined);
// A single letter that is not a Docker suffix must be refused, not treated as
// bytes: 512t silently meaning 512 bytes would be a factor of a trillion out.
ok("an unknown single-letter suffix is refused", parseSize("512t") === undefined);
ok("and so is a decimal-looking one", parseSize("512G B") === undefined);
ok("an empty string is refused", parseSize("") === undefined);

// ===========================================================================
// 1. CPU
// ===========================================================================

ok("empty is not ok", !convertCpuLimits("").verdict.ok);
ok("empty has no findings", convertCpuLimits("").findings.length === 0);
ok(
  "no CPU flag is reported",
  convertCpuLimits("--memory 512m").verdict.title === "No CPU flag found",
);

// --- the arithmetic, worked out by hand ----------------------------------

const oneAndAHalf = convertCpuLimits("--cpus=1.5");
ok("the verdict names the cores", oneAndAHalf.verdict.title === "1.5 CPUs");
ok(
  "1.5 CPUs is quota 150000 over period 100000",
  out(oneAndAHalf).includes("--cpu-period=100000 --cpu-quota=150000"),
);
ok("the Kubernetes form is millicores", out(oneAndAHalf).includes('resources.limits.cpu: "1.5"'));
ok("and the millicore number", out(oneAndAHalf).includes("1500m"));
ok(
  "half a CPU is quota 50000",
  out(convertCpuLimits("--cpus=0.5")).includes("--cpu-quota=50000"),
);
ok(
  "four CPUs is quota 400000",
  out(convertCpuLimits("--cpus=4")).includes("--cpu-quota=400000"),
);
// A non-default period changes the quota proportionally.
ok(
  "a 50ms period halves the quota for the same cores",
  out(convertCpuLimits("--cpus=1 --cpu-period=50000")).includes("--cpu-quota=50000"),
);

fires("a quota limit", oneAndAHalf, "DOCKER_CPU_QUOTA_IS_A_WINDOW");
ok("it is high", find(oneAndAHalf, "DOCKER_CPU_QUOTA_IS_A_WINDOW")?.severity === "high");
ok(
  "it explains the latency spike with normal average usage",
  find(oneAndAHalf, "DOCKER_CPU_QUOTA_IS_A_WINDOW")?.detail.includes("look fine") === true,
);
ok(
  "it names the evidence",
  find(oneAndAHalf, "DOCKER_CPU_QUOTA_IS_A_WINDOW")?.detail.includes("nr_throttled") === true,
);

// --- the reverse direction ------------------------------------------------

const fromQuota = convertCpuLimits("--cpu-quota=200000");
ok("a quota converts back to cores", out(fromQuota).includes("--cpus=2"));
fires("a quota with no period", fromQuota, "DOCKER_CPU_PERIOD_ASSUMED");
ok(
  "it warns about the factor of ten",
  find(fromQuota, "DOCKER_CPU_PERIOD_ASSUMED")?.detail.includes("ten times") === true,
);
silent(
  "a quota with an explicit period",
  convertCpuLimits("--cpu-quota=200000 --cpu-period=100000"),
  "DOCKER_CPU_PERIOD_ASSUMED",
);

// --- shares, which limit nothing -----------------------------------------

const shares = convertCpuLimits("--cpu-shares=512");
fires("shares", shares, "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION");
ok("it is critical", find(shares, "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION")?.severity === "critical");
ok("shares alone is not ok", !shares.verdict.ok);
ok("the verdict says it is a weight", shares.verdict.title === "A weight, not a limit");
ok(
  "it says an idle host is unconstrained",
  find(shares, "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION")?.title.includes("idle host") === true,
);
ok(
  "it says it is hard to test",
  find(shares, "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION")?.detail.includes("hardest kind of limit to test") === true,
);
ok("shares map to a Kubernetes request", out(shares).includes("resources.requests.cpu"));
fires("shares with no ceiling", shares, "DOCKER_CPU_NO_CEILING");
ok(
  "it warns the host becomes unreachable",
  find(shares, "DOCKER_CPU_NO_CEILING")?.detail.includes("unreachable") === true,
);
// Shares alongside a real ceiling is fine.
silent(
  "shares with --cpus",
  convertCpuLimits("--cpus=2 --cpu-shares=512"),
  "DOCKER_CPU_NO_CEILING",
);
silent("a plain --cpus", oneAndAHalf, "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION");

// --- cpuset ---------------------------------------------------------------

const cpuset = convertCpuLimits("--cpuset-cpus=0-3");
fires("a cpuset", cpuset, "DOCKER_CPU_CPUSET_IS_PINNING");
ok("a range is counted", out(cpuset).includes("pins the container to 4 specific cores"));
ok(
  "a list is counted",
  out(convertCpuLimits("--cpuset-cpus=0,2,4")).includes("3 specific cores"),
);
ok(
  "a single core is singular",
  out(convertCpuLimits("--cpuset-cpus=2")).includes("1 specific core"),
);
ok(
  "it says a cpuset is not portable",
  find(cpuset, "DOCKER_CPU_CPUSET_IS_PINNING")?.detail.includes("fails to start") === true,
);

// --- always present -------------------------------------------------------

fires("any CPU limit", oneAndAHalf, "DOCKER_CPU_RUNTIME_SEES_THE_HOST");
ok(
  "it names GOMAXPROCS",
  find(oneAndAHalf, "DOCKER_CPU_RUNTIME_SEES_THE_HOST")?.fix.includes("GOMAXPROCS") === true,
);
ok(
  "it explains the 64 workers on one core",
  find(oneAndAHalf, "DOCKER_CPU_RUNTIME_SEES_THE_HOST")?.detail.includes("64 workers") === true,
);

fires("a bad value", convertCpuLimits("--cpus=abc"), "DOCKER_CPU_BAD_VALUE");
// Compose spelling is read too.
ok("compose cpus is read", convertCpuLimits('cpus: "1.5"').verdict.title === "1.5 CPUs");

// ===========================================================================
// 2. Memory
// ===========================================================================

ok("empty is not ok", !calculateMemoryLimit("").verdict.ok);
ok(
  "no memory flag is reported",
  calculateMemoryLimit("--cpus 2").verdict.title === "No memory limit found",
);

// --- the default that surprises everybody --------------------------------

const plain = calculateMemoryLimit("-m 512m");
fires("no --memory-swap", plain, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE");
ok("it is critical", find(plain, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE")?.severity === "critical");
ok("it is not ok", !plain.verdict.ok);
ok("the total is doubled", plain.verdict.title === "512 MiB of RAM, 1.00 GiB including swap");
ok(
  "it says memory-swap is the TOTAL",
  find(plain, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE")?.detail.includes("TOTAL of memory and swap") === true,
);
ok(
  "it explains the slow degradation",
  find(plain, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE")?.detail.includes("extraordinarily slow") === true,
);
ok(
  "the fix is to set them equal",
  find(plain, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE")?.fix.includes("--memory-swap") === true,
);
ok("the workings show the default", out(plain).includes("defaults to TWICE"));

// --- swap disabled, the good case ----------------------------------------

const noSwap = calculateMemoryLimit("-m 512m --memory-swap 512m");
silent("swap disabled", noSwap, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE");
fires("swap disabled", noSwap, "DOCKER_MEM_SWAP_DISABLED");
ok("it is only informational", find(noSwap, "DOCKER_MEM_SWAP_DISABLED")?.severity === "info");
ok("the total equals the memory", noSwap.verdict.title === "512 MiB of RAM, 512 MiB including swap");
ok(
  "it says loud beats slow",
  find(noSwap, "DOCKER_MEM_SWAP_DISABLED")?.detail.includes("Loud beats slow") === true,
);

// --- a real swap allowance ------------------------------------------------

const withSwap = calculateMemoryLimit("-m 512m --memory-swap 1g");
ok("the swap is the difference", out(withSwap).includes("512 MiB of swap"));
ok("the total is the flag", withSwap.verdict.title === "512 MiB of RAM, 1.00 GiB including swap");
silent("an explicit total", withSwap, "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE");
silent("an explicit total", withSwap, "DOCKER_MEM_SWAP_DISABLED");

const unlimited = calculateMemoryLimit("-m 512m --memory-swap -1");
fires("unlimited swap", unlimited, "DOCKER_MEM_SWAP_UNLIMITED");
ok("the verdict says unlimited", unlimited.verdict.title === "512 MiB of RAM, unlimited including swap");
ok(
  "it warns the host goes with it",
  find(unlimited, "DOCKER_MEM_SWAP_UNLIMITED")?.detail.includes("taking the rest of the machine") === true,
);

const backwards = calculateMemoryLimit("-m 1g --memory-swap 512m");
fires("swap below memory", backwards, "DOCKER_MEM_SWAP_LESS_THAN_MEMORY");
ok(
  "it says Docker rejects it",
  find(backwards, "DOCKER_MEM_SWAP_LESS_THAN_MEMORY")?.title.includes("Docker rejects") === true,
);

// --- reservation, minimum, and the always-present findings ---------------

const reserved = calculateMemoryLimit("-m 1g --memory-reservation 512m");
fires("a reservation", reserved, "DOCKER_MEM_RESERVATION_IS_SOFT");
ok("it is labelled soft in the table", out(reserved).includes("(soft)"));
ok(
  "it says it cannot be tested alone",
  find(reserved, "DOCKER_MEM_RESERVATION_IS_SOFT")?.detail.includes("running the container on its own") === true,
);
silent("no reservation", plain, "DOCKER_MEM_RESERVATION_IS_SOFT");

fires("below the minimum", calculateMemoryLimit("-m 4m"), "DOCKER_MEM_BELOW_MINIMUM");
silent("6 MiB exactly", calculateMemoryLimit("-m 6m"), "DOCKER_MEM_BELOW_MINIMUM");

fires("any limit", plain, "DOCKER_MEM_OOM_IS_137");
ok(
  "it says no handler runs",
  find(plain, "DOCKER_MEM_OOM_IS_137")?.detail.includes("No signal handler runs") === true,
);
ok(
  "it says the logs stop mid-sentence",
  find(plain, "DOCKER_MEM_OOM_IS_137")?.detail.includes("mid-sentence") === true,
);
fires("any limit", plain, "DOCKER_MEM_RUNTIME_HEAP_SIZING");
ok(
  "it names MaxRAMPercentage",
  find(plain, "DOCKER_MEM_RUNTIME_HEAP_SIZING")?.fix.includes("MaxRAMPercentage") === true,
);
fires("any limit", plain, "DOCKER_MEM_BINARY_UNITS");
ok(
  "it gives the byte count",
  find(plain, "DOCKER_MEM_BINARY_UNITS")?.detail.includes("536,870,912") === true,
);
ok(
  "and names the Kubernetes spelling",
  find(plain, "DOCKER_MEM_BINARY_UNITS")?.detail.includes("512Mi") === true,
);

// A bare size with no flag still answers.
ok("a bare size works", calculateMemoryLimit("512m").verdict.title.startsWith("512 MiB"));
// Compose spelling is read too.
ok("compose mem_limit is read", calculateMemoryLimit("mem_limit: 512m").verdict.title.startsWith("512 MiB"));

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker limits checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
