// Harness for docker-runtime.ts.
//
// The claims that would be actively harmful to get wrong, each pinned from both
// directions:
//
//   1. Shell form makes PID 1 a shell; exec form does not. Inverting this would
//      tell people to break signal handling.
//   2. A shell-form ENTRYPOINT DISCARDS the CMD. Exec form appends it.
//   3. `-p 8080:80` binds 0.0.0.0 and reaches past the host firewall; a mapping
//      with an explicit host address does not.
//   4. `-v` creates a missing host path, `--mount` errors. That one behavioural
//      difference is the reason the converter exists.
//   5. Exit 137 is SIGKILL, which is EITHER the OOM killer OR a stop timeout.
//      Naming only one of the two would send half of its readers the wrong way.

import {
  testCmdEntrypoint,
  testPortMapping,
  convertVolumeMounts,
  simulateRestartPolicy,
  explainExitCode,
} from "./docker-runtime";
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
// 1. CMD and ENTRYPOINT
// ===========================================================================

ok("empty is not ok", !testCmdEntrypoint("").verdict.ok);
ok("empty has no findings", testCmdEntrypoint("").findings.length === 0);
ok(
  "neither instruction is reported",
  testCmdEntrypoint("FROM alpine").verdict.title === "No ENTRYPOINT or CMD found",
);

// --- exec form: signals reach the process --------------------------------

const execForm = testCmdEntrypoint('ENTRYPOINT ["/app/server"]\nCMD ["--port", "8080"]');
ok("exec form is ok", execForm.verdict.ok);
ok("PID 1 is the program", execForm.verdict.title === "PID 1 is /app/server");
silent("exec form", execForm, "DOCKER_SHELL_FORM_PID1");
silent("exec form", execForm, "DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD");
fires("exec form with a CMD", execForm, "DOCKER_CMD_IS_DEFAULT_ARGS");
ok("the CMD is appended", out(execForm).includes("runs        /app/server --port 8080"));
ok("both forms are labelled", out(execForm).includes("exec form"));

// --- shell form: the signal problem --------------------------------------

const shellForm = testCmdEntrypoint("CMD /app/server --port 8080");
fires("shell form", shellForm, "DOCKER_SHELL_FORM_PID1");
ok("it is critical", find(shellForm, "DOCKER_SHELL_FORM_PID1")?.severity === "critical");
ok("it is not ok", !shellForm.verdict.ok);
ok("PID 1 is the shell", shellForm.verdict.title === "PID 1 is a shell");
ok(
  "it explains the ten second stop",
  find(shellForm, "DOCKER_SHELL_FORM_PID1")?.detail.includes("ten seconds by default") === true,
);
ok(
  "it says in-flight requests are dropped",
  find(shellForm, "DOCKER_SHELL_FORM_PID1")?.detail.includes("in-flight") === true,
);
ok(
  "the fix offers both exec form and exec-in-shell",
  find(shellForm, "DOCKER_SHELL_FORM_PID1")?.fix.includes('"exec /app/server"') === true,
);
ok("the shell wrapping is shown", out(shellForm).includes("/bin/sh -c"));

// --- the combination that throws CMD away --------------------------------

const shellEntrypoint = testCmdEntrypoint('ENTRYPOINT /app/server\nCMD ["--port", "8080"]');
fires("a shell ENTRYPOINT with a CMD", shellEntrypoint, "DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD");
ok(
  "it is high",
  find(shellEntrypoint, "DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD")?.severity === "high",
);
ok(
  "it says the CMD is never used",
  find(shellEntrypoint, "DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD")?.detail.includes("never used") === true,
);
ok("and the CMD does not appear in what runs", !out(shellEntrypoint).includes("--port 8080\n"));
silent("a shell ENTRYPOINT discards CMD, so it is not default args", shellEntrypoint, "DOCKER_CMD_IS_DEFAULT_ARGS");

// --- run arguments -------------------------------------------------------

const withArgs = testCmdEntrypoint(
  'ENTRYPOINT ["/app/server"]\nCMD ["--port", "8080"]\ndocker run -d myimage --port 9090',
);
fires("run arguments", withArgs, "DOCKER_RUN_ARGS_REPLACE_CMD");
ok("they replace the CMD", out(withArgs).includes("runs        /app/server --port 9090"));
// The CMD row still shows 8080, because that is what the CMD says. What must
// not contain it is the line saying what actually runs.
ok(
  "and the CMD default is gone from what runs",
  out(withArgs)
    .split("\n")
    .find((l) => l.startsWith("runs"))
    ?.includes("8080") === false,
);
ok(
  "it warns that defaults are lost wholesale",
  find(withArgs, "DOCKER_RUN_ARGS_REPLACE_CMD")?.detail.includes("loses all three") === true,
);

// bash counts as a shell for PID 1 purposes, exactly as sh does.
const bashPid1 = testCmdEntrypoint(`ENTRYPOINT ["/bin/bash", "-c", "exec /app/server"]`);
fires("bash as PID 1", bashPid1, "DOCKER_SHELL_FORM_PID1");

// A shell-form ENTRYPOINT does not append the CMD, so the CMD text must not
// appear in what runs.
ok(
  "a shell entrypoint runs only itself",
  (shellEntrypoint.formatted ?? "")
    .split("\n")
    .find((l) => l.startsWith("runs"))
    ?.trim() === "runs        /bin/sh -c /app/server",
);

const cmdOnly = testCmdEntrypoint('CMD ["/app/server"]');
fires("no ENTRYPOINT", cmdOnly, "DOCKER_NO_ENTRYPOINT");
ok("the CMD is the whole command", cmdOnly.verdict.title === "PID 1 is /app/server");

// ===========================================================================
// 2. Port publishing
// ===========================================================================

ok("empty is not ok", !testPortMapping("").verdict.ok);

const publicPort = testPortMapping("8080:80\n");
fires("a mapping with no host address", publicPort, "DOCKER_PORT_BYPASSES_FIREWALL");
ok("it is critical", find(publicPort, "DOCKER_PORT_BYPASSES_FIREWALL")?.severity === "critical");
ok("it is not ok", !publicPort.verdict.ok);
ok(
  "it names the DOCKER chain",
  find(publicPort, "DOCKER_PORT_BYPASSES_FIREWALL")?.detail.includes("DOCKER chain") === true,
);
ok(
  "it says the firewall status does not show it",
  find(publicPort, "DOCKER_PORT_BYPASSES_FIREWALL")?.detail.includes("does not show") === true,
);
ok(
  "the fix names DOCKER-USER",
  find(publicPort, "DOCKER_PORT_BYPASSES_FIREWALL")?.fix.includes("DOCKER-USER") === true,
);
ok("the binding is resolved", out(publicPort).includes("0.0.0.0:8080 -> container 80/tcp"));
fires("any mapping", publicPort, "DOCKER_PORT_EXPOSE_IS_DOCUMENTATION");
ok(
  "EXPOSE is explained as documentation",
  find(publicPort, "DOCKER_PORT_EXPOSE_IS_DOCUMENTATION")?.detail.includes("opens nothing") === true,
);

// A bound mapping must NOT produce the firewall finding.
const boundPort = testPortMapping("127.0.0.1:5432:5432\n");
silent("a loopback-bound mapping", boundPort, "DOCKER_PORT_BYPASSES_FIREWALL");
ok("a bound mapping is ok", boundPort.verdict.ok);
ok("the address is kept", out(boundPort).includes("127.0.0.1:5432 -> container 5432/tcp"));

const single = testPortMapping("80\n");
fires("a single number", single, "DOCKER_PORT_RANDOM_HOST");
ok(
  "it says the host port is random",
  find(single, "DOCKER_PORT_RANDOM_HOST")?.title.includes("RANDOM host port") === true,
);
ok("the fix shows the doubled form", find(single, "DOCKER_PORT_RANDOM_HOST")?.fix.includes("80:80") === true);
silent("a two-part mapping", publicPort, "DOCKER_PORT_RANDOM_HOST");

const udp = testPortMapping("53:53/udp\n");
ok("a protocol is kept", out(udp).includes("container 53/udp"));
silent("udp is valid", udp, "DOCKER_PORT_BAD_PROTOCOL");
fires("a bogus protocol", testPortMapping("80:80/http\n"), "DOCKER_PORT_BAD_PROTOCOL");

fires("localhost by name", testPortMapping("localhost:8080:80\n"), "DOCKER_PORT_LOCALHOST_LITERAL");
ok(
  "it explains the IPv6 resolution",
  find(testPortMapping("localhost:8080:80\n"), "DOCKER_PORT_LOCALHOST_LITERAL")?.detail.includes("::1") === true,
);
silent("a numeric address", boundPort, "DOCKER_PORT_LOCALHOST_LITERAL");

fires("too many colons", testPortMapping("a:b:c:d\n"), "DOCKER_PORT_UNREADABLE");
fires("a port above 65535", testPortMapping("8080:70000\n"), "DOCKER_PORT_OUT_OF_RANGE");
ok("a -p prefix is tolerated", out(testPortMapping("-p 8080:80\n")).includes("container 80/tcp"));

// ===========================================================================
// 3. -v to --mount
// ===========================================================================

ok("empty is not ok", !convertVolumeMounts("").verdict.ok);

const bind = convertVolumeMounts("/srv/data:/var/lib/data\n");
ok("a bind converts", out(bind) === "--mount type=bind,src=/srv/data,dst=/var/lib/data");
fires("a bind mount", bind, "DOCKER_MOUNT_BIND_CREATES_PATH");
ok("it is high", find(bind, "DOCKER_MOUNT_BIND_CREATES_PATH")?.severity === "high");
ok(
  "it says a typo gives you an empty root-owned directory",
  find(bind, "DOCKER_MOUNT_BIND_CREATES_PATH")?.detail.includes("owned by root") === true,
);
ok(
  "it names the consequence",
  find(bind, "DOCKER_MOUNT_BIND_CREATES_PATH")?.detail.includes("initialises an empty database") === true,
);
silent("an absolute bind", bind, "DOCKER_MOUNT_RELATIVE_PATH");

const named = convertVolumeMounts("pgdata:/var/lib/postgresql/data\n");
ok("a named volume converts", out(named).includes("type=volume,src=pgdata"));
silent("a named volume is not a bind", named, "DOCKER_MOUNT_BIND_CREATES_PATH");
silent("a named volume is not anonymous", named, "DOCKER_MOUNT_ANONYMOUS");

const anon = convertVolumeMounts("/var/lib/data\n");
fires("a single path", anon, "DOCKER_MOUNT_ANONYMOUS");
ok("it is a cost finding", find(anon, "DOCKER_MOUNT_ANONYMOUS")?.lens === "cost");
ok(
  "it explains the accumulation",
  find(anon, "DOCKER_MOUNT_ANONYMOUS")?.detail.includes("system df") === true,
);
ok("it converts to a volume with only a destination", out(anon) === "--mount type=volume,dst=/var/lib/data");

const ro = convertVolumeMounts("/srv/conf:/etc/app:ro\n");
ok("readonly is carried across", out(ro).includes(",readonly"));

const relative = convertVolumeMounts("./data:/var/lib/data\n");
fires("a relative path", relative, "DOCKER_MOUNT_RELATIVE_PATH");
ok(
  "it names the compose difference",
  find(relative, "DOCKER_MOUNT_RELATIVE_PATH")?.detail.includes("compose file's directory") === true,
);

fires("an unknown option", convertVolumeMounts("/a:/b:nope\n"), "DOCKER_MOUNT_UNKNOWN_OPTION");
silent("a known option", ro, "DOCKER_MOUNT_UNKNOWN_OPTION");
silent("the SELinux label", convertVolumeMounts("/a:/b:z\n"), "DOCKER_MOUNT_UNKNOWN_OPTION");

// ===========================================================================
// 4. Restart policy
// ===========================================================================

ok("empty is not ok", !simulateRestartPolicy("").verdict.ok);
ok(
  "junk is reported",
  simulateRestartPolicy("sometimes").verdict.title === "Not a restart policy",
);

const none = simulateRestartPolicy("no");
fires("the no policy", none, "DOCKER_RESTART_NONE");
ok("no timeline is drawn", none.formatted === undefined);
ok("the verdict says so", none.verdict.title === "No restarts");
silent("the no policy", none, "DOCKER_RESTART_NEEDS_A_HEALTHCHECK");

const always = simulateRestartPolicy("always");
fires("always", always, "DOCKER_RESTART_ALWAYS_IGNORES_STOP");
ok("always is not ok", !always.verdict.ok);
ok(
  "it says a manual stop is undone by a reboot",
  find(always, "DOCKER_RESTART_ALWAYS_IGNORES_STOP")?.detail.includes("comes back") === true,
);
ok(
  "the fix points at unless-stopped",
  find(always, "DOCKER_RESTART_ALWAYS_IGNORES_STOP")?.fix.includes("unless-stopped") === true,
);
silent("unless-stopped", simulateRestartPolicy("unless-stopped"), "DOCKER_RESTART_ALWAYS_IGNORES_STOP");
ok("unless-stopped is ok", simulateRestartPolicy("unless-stopped").verdict.ok);

const unbounded = simulateRestartPolicy("on-failure");
fires("on-failure with no maximum", unbounded, "DOCKER_RESTART_ON_FAILURE_UNBOUNDED");
silent("on-failure:5", simulateRestartPolicy("on-failure:5"), "DOCKER_RESTART_ON_FAILURE_UNBOUNDED");
ok("the maximum is in the verdict", simulateRestartPolicy("on-failure:5").verdict.title === "on-failure, up to 5 times");
ok("five attempts are drawn", out(simulateRestartPolicy("on-failure:5")).split("\n").length === 5);

// The backoff itself: 100ms doubling.
const backoff = simulateRestartPolicy("on-failure:4");
ok("the first wait is 100ms", out(backoff).includes("waits 100ms"));
ok("the second doubles", out(backoff).includes("waits 200ms"));
ok("the third doubles again", out(backoff).includes("waits 400ms"));

// The counter reset, which is the finding that matters.
const resets = simulateRestartPolicy("always\n12s\n");
fires("surviving ten seconds", resets, "DOCKER_RESTART_COUNTER_RESET");
ok(
  "it says the backoff never engages",
  find(resets, "DOCKER_RESTART_COUNTER_RESET")?.detail.includes("without the backoff ever engaging") === true,
);
ok("every wait stays at 100ms", !out(resets).includes("waits 200ms"));
silent("a container that dies immediately", always, "DOCKER_RESTART_COUNTER_RESET");
// Nine seconds is below the reset threshold.
silent("surviving nine seconds", simulateRestartPolicy("always\n9s\n"), "DOCKER_RESTART_COUNTER_RESET");

fires("any restarting policy", always, "DOCKER_RESTART_NEEDS_A_HEALTHCHECK");
ok(
  "it says a wedged process is never restarted",
  find(always, "DOCKER_RESTART_NEEDS_A_HEALTHCHECK")?.detail.includes("deadlocked") === true,
);
ok(
  "and that a HEALTHCHECK alone does not restart",
  find(always, "DOCKER_RESTART_NEEDS_A_HEALTHCHECK")?.detail.includes("no action attached to health") === true,
);

// ===========================================================================
// 5. Exit codes
// ===========================================================================

ok("empty is not ok", !explainExitCode("").verdict.ok);
ok(
  "no number is reported",
  explainExitCode("something went wrong").verdict.title === "No exit code found",
);

const oom = explainExitCode("137");
fires("137", oom, "DOCKER_EXIT_137");
ok("it is critical", find(oom, "DOCKER_EXIT_137")?.severity === "critical");
ok("it is not ok", !oom.verdict.ok);
// BOTH causes must be named, since naming one sends half the readers astray.
ok(
  "it names the OOM killer",
  find(oom, "DOCKER_EXIT_137")?.detail.includes("OOM killer") === true,
);
ok(
  "and the stop timeout",
  find(oom, "DOCKER_EXIT_137")?.detail.includes("timed out") === true,
);
ok(
  "and it says how to tell them apart",
  find(oom, "DOCKER_EXIT_137")?.detail.includes("State.OOMKilled") === true,
);
ok(
  "the fix names the JVM heap sizing trap",
  find(oom, "DOCKER_EXIT_137")?.fix.includes("sizes its heap from the host") === true,
);

const clean = explainExitCode("143");
fires("143", clean, "DOCKER_EXIT_143");
ok("143 is ok", clean.verdict.ok);
ok("it is only informational", find(clean, "DOCKER_EXIT_143")?.severity === "info");
ok("zero is ok", explainExitCode("0").verdict.ok);

fires("125", explainExitCode("125"), "DOCKER_EXIT_125");
ok(
  "125 says the container never started",
  find(explainExitCode("125"), "DOCKER_EXIT_125")?.detail.includes("never started") === true,
);
fires("126", explainExitCode("126"), "DOCKER_EXIT_126");
ok(
  "126 names CRLF line endings",
  find(explainExitCode("126"), "DOCKER_EXIT_126")?.detail.includes("CRLF") === true,
);
fires("127", explainExitCode("127"), "DOCKER_EXIT_127");
ok(
  "127 names distroless",
  find(explainExitCode("127"), "DOCKER_EXIT_127")?.detail.includes("distroless") === true,
);
fires("139", explainExitCode("139"), "DOCKER_EXIT_139");
ok(
  "139 names the architecture mismatch",
  find(explainExitCode("139"), "DOCKER_EXIT_139")?.detail.includes("arm64") === true,
);

// An unlisted signal code is decomposed rather than guessed at.
const sighup = explainExitCode("129");
fires("129", sighup, "DOCKER_EXIT_SIGNAL");
ok("it names the signal", find(sighup, "DOCKER_EXIT_SIGNAL")?.title.includes("SIGHUP") === true);
ok("it shows the arithmetic", find(sighup, "DOCKER_EXIT_SIGNAL")?.detail.includes("128 + 1") === true);

const appCode = explainExitCode("42");
fires("42", appCode, "DOCKER_EXIT_APPLICATION");
ok(
  "it says Docker does not own it",
  find(appCode, "DOCKER_EXIT_APPLICATION")?.detail.includes("Docker reserves") === true,
);

const several = explainExitCode("137\n143\n");
ok("several codes are read", several.verdict.title === "2 exit codes");
ok("both are listed", out(several).split("\n").length === 2);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker runtime checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
