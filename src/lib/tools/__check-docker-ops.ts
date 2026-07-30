// Harness for docker-ops.ts.
//
// The four claims that carry these pages:
//
//   1. Plain Docker does NOTHING when a container becomes unhealthy. Saying it
//      restarts would be the most useful-sounding wrong answer on the site.
//   2. Time to unhealthy is start_period + retries x interval, worked out by
//      hand here rather than against a second call of the same function.
//   3. Docker's default pools give exactly 31 networks, and 172.17.0.0/16 is
//      the range that collides with corporate VPNs.
//   4. A layer that deletes what an earlier layer added saves nothing, and no
//      tool here ever echoes a credential value.

import {
  generateHealthcheck,
  calculateNetworkSubnets,
  analyzeDockerHistory,
  convertRunToCompose,
  parseDuration,
} from "./docker-ops";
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
// 0. Durations
// ===========================================================================

ok("30s", parseDuration("30s") === 30);
ok("1m", parseDuration("1m") === 60);
ok("1m30s", parseDuration("1m30s") === 90);
ok("500ms", parseDuration("500ms") === 0.5);
ok("2h", parseDuration("2h") === 7200);
ok("junk is refused", parseDuration("soon") === undefined);

// ===========================================================================
// 1. HEALTHCHECK
// ===========================================================================

ok("empty is not ok", !generateHealthcheck("").verdict.ok);
ok("empty has no findings", generateHealthcheck("").findings.length === 0);

const hc = generateHealthcheck("port: 8080\npath: /healthz\ninterval: 30s\nretries: 3");
// 0 + 3 x 30 = 90s, worked out by hand.
ok("time to unhealthy is start + retries x interval", hc.verdict.title === "Unhealthy after about 1m30s");
fires("any healthcheck", hc, "DOCKER_HC_TIME_TO_UNHEALTHY");
ok(
  "the arithmetic is shown",
  find(hc, "DOCKER_HC_TIME_TO_UNHEALTHY")?.detail.includes("3 x 30s") === true,
);
ok("the port is used", out(hc).includes("localhost:8080/healthz"));
ok("a compose form is offered", out(hc).includes("CMD-SHELL"));
ok("with the depends_on reason", out(hc).includes("service_healthy"));

// A start period changes the sum.
const withStart = generateHealthcheck("port: 80\ninterval: 10s\nretries: 5\nstart_period: 60s");
// 60 + 5 x 10 = 110s.
ok("a start period is added in", withStart.verdict.title === "Unhealthy after about 1m50s");
silent("an explicit start period", withStart, "DOCKER_HC_NO_START_PERIOD");
fires("no start period", hc, "DOCKER_HC_NO_START_PERIOD");
ok("it is high", find(hc, "DOCKER_HC_NO_START_PERIOD")?.severity === "high");
ok(
  "it explains the slow cold start",
  find(hc, "DOCKER_HC_NO_START_PERIOD")?.detail.includes("service_healthy") === true,
);
ok("the generated form still sets one", out(hc).includes("--start-period=30s"));

// --- the claim that matters most -----------------------------------------

fires("any healthcheck", hc, "DOCKER_HC_DOES_NOT_RESTART");
ok("it is critical", find(hc, "DOCKER_HC_DOES_NOT_RESTART")?.severity === "critical");
ok("no healthcheck output is marked ok", !hc.verdict.ok);
ok(
  "it says the container keeps receiving traffic",
  find(hc, "DOCKER_HC_DOES_NOT_RESTART")?.detail.includes("still receiving traffic") === true,
);
ok(
  "it says a restart policy does not cover it",
  find(hc, "DOCKER_HC_DOES_NOT_RESTART")?.detail.includes("has not exited") === true,
);
ok(
  "and names what would act on it",
  find(hc, "DOCKER_HC_DOES_NOT_RESTART")?.detail.includes("Swarm") === true,
);

// --- a base with no curl ---------------------------------------------------

const distroless = generateHealthcheck("FROM gcr.io/distroless/static:nonroot\nEXPOSE 8080");
fires("a distroless base", distroless, "DOCKER_HC_NO_CURL_IN_IMAGE");
ok("it is critical", find(distroless, "DOCKER_HC_NO_CURL_IN_IMAGE")?.severity === "critical");
ok(
  "it says a missing command exits 127",
  find(distroless, "DOCKER_HC_NO_CURL_IN_IMAGE")?.detail.includes("127") === true,
);
ok("the generated check does not use curl", !out(distroless).split("\n")[2]!.includes("curl"));
ok("the EXPOSE port is picked up", out(distroless).includes("8080"));
fires("an alpine base", generateHealthcheck("FROM alpine:3.20"), "DOCKER_HC_NO_CURL_IN_IMAGE");
silent("a debian base", generateHealthcheck("FROM debian:12\nEXPOSE 80"), "DOCKER_HC_NO_CURL_IN_IMAGE");

fires("any healthcheck", hc, "DOCKER_HC_EXIT_CODES");
ok(
  "it says 2 is reserved",
  find(hc, "DOCKER_HC_EXIT_CODES")?.detail.includes("reserves 2") === true,
);
fires("any healthcheck", hc, "DOCKER_HC_COSTS_RESOURCES");

// ===========================================================================
// 2. Network address pools
// ===========================================================================

ok("empty is not ok", !calculateNetworkSubnets("").verdict.ok);
ok(
  "nothing usable is reported",
  calculateNetworkSubnets("hello").verdict.title === "Nothing to work out",
);

const capacity = calculateNetworkSubnets("10 networks");
// 15 /16s plus 16 /20s = 31, worked out by hand from Docker's defaults.
ok("the total is 31", out(capacity).includes("total                                  31 networks"));
ok("the /16 range is named", out(capacity).includes("172.17.0.0/16 through 172.31.0.0/16"));
ok("the /20 pool is named", out(capacity).includes("192.168.0.0/16 carved into /20s"));
ok("ten fits", capacity.verdict.ok);
silent("ten networks", capacity, "DOCKER_NET_POOL_EXHAUSTED");

const tooMany = calculateNetworkSubnets("40 networks");
fires("more than 31", tooMany, "DOCKER_NET_POOL_EXHAUSTED");
ok("it is critical", find(tooMany, "DOCKER_NET_POOL_EXHAUSTED")?.severity === "critical");
ok("it is not ok", !tooMany.verdict.ok);
ok(
  "it quotes the real error",
  find(tooMany, "DOCKER_NET_POOL_EXHAUSTED")?.detail.includes("non-overlapping IPv4 address pool") === true,
);
ok(
  "the fix gives a concrete pool",
  find(tooMany, "DOCKER_NET_POOL_EXHAUSTED")?.fix.includes("10.100.0.0/16") === true,
);
// 31 exactly must fit.
silent("31 networks", calculateNetworkSubnets("31 networks"), "DOCKER_NET_POOL_EXHAUSTED");
fires("32 networks", calculateNetworkSubnets("32 networks"), "DOCKER_NET_POOL_EXHAUSTED");

// --- the overlap that breaks a VPN ---------------------------------------

const overlap = calculateNetworkSubnets("5 networks\n172.17.0.0/16\n");
fires("an overlapping range", overlap, "DOCKER_NET_OVERLAPS_ROUTED_RANGE");
ok("it is critical", find(overlap, "DOCKER_NET_OVERLAPS_ROUTED_RANGE")?.severity === "critical");
ok("the overlap is listed", out(overlap).includes("172.17.0.0/16 overlaps 172.17.0.0/16"));
ok(
  "it describes the symptom",
  find(overlap, "DOCKER_NET_OVERLAPS_ROUTED_RANGE")?.detail.includes("becomes unreachable") === true,
);
ok(
  "it names the default bridge",
  find(overlap, "DOCKER_NET_OVERLAPS_ROUTED_RANGE")?.detail.includes("default bridge") === true,
);
// A range outside every pool must not overlap.
const noOverlap = calculateNetworkSubnets("5 networks\n10.50.0.0/16\n");
silent("a 10.x range", noOverlap, "DOCKER_NET_OVERLAPS_ROUTED_RANGE");
ok("it says so", out(noOverlap).includes("No overlap with the 1 range given"));
ok("no overlap is ok", noOverlap.verdict.ok);
// 192.168.x is in the second pool, so it must overlap.
fires("a 192.168 range", calculateNetworkSubnets("5 networks\n192.168.10.0/24\n"), "DOCKER_NET_OVERLAPS_ROUTED_RANGE");

fires("any answer", capacity, "DOCKER_NET_COMPOSE_LEAKS_NETWORKS");
fires("any answer", capacity, "DOCKER_NET_POOLS_ARE_NOT_RETROACTIVE");
ok(
  "it says the setting is not retroactive",
  find(capacity, "DOCKER_NET_POOLS_ARE_NOT_RETROACTIVE")?.detail.includes("appears to do nothing") === true,
);
ok(
  "and names bip for the default bridge",
  find(capacity, "DOCKER_NET_POOLS_ARE_NOT_RETROACTIVE")?.fix.includes("bip") === true,
);

// ===========================================================================
// 3. docker history
// ===========================================================================

ok("empty is not ok", !analyzeDockerHistory("").verdict.ok);
ok(
  "unrelated text is reported",
  analyzeDockerHistory("hello there").verdict.title === "No layers found",
);

const history = analyzeDockerHistory(`IMAGE          CREATED        CREATED BY                                      SIZE
abc123         2 days ago     /bin/sh -c apt-get install -y build-essential    280MB
<missing>      2 days ago     /bin/sh -c rm -rf /var/lib/apt/lists/*          0B
<missing>      2 days ago     /bin/sh -c #(nop) COPY dir:abc in /app          12MB
`);
ok("the layers are counted", history.verdict.title.includes("3 layers"));
ok("the total is summed", history.verdict.title.includes("292.0 MB"));
fires("any history", history, "DOCKER_HISTORY_BIGGEST_LAYER");
ok(
  "the biggest is identified",
  find(history, "DOCKER_HISTORY_BIGGEST_LAYER")?.title.includes("280.0 MB") === true,
);
ok(
  "with its share",
  find(history, "DOCKER_HISTORY_BIGGEST_LAYER")?.title.includes("96%") === true,
);
ok("the table is sorted largest first", out(history).split("\n")[0]!.includes("280.0 MB"));

// --- the classic non-saving ----------------------------------------------

fires("a delete after an add", history, "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK");
ok("it is high", find(history, "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK")?.severity === "high");
ok("it is not ok", !history.verdict.ok);
ok(
  "it says the file is still downloaded",
  find(history, "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK")?.detail.includes("still downloaded on every pull") === true,
);
ok(
  "the fix names one RUN and multi-stage",
  find(history, "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK")?.fix.includes("multi-stage") === true,
);
// A delete BEFORE the add is not the pattern.
silent(
  "a delete before an add",
  analyzeDockerHistory("<missing> 1 day ago /bin/sh -c rm -rf /tmp/x 0B\n<missing> 1 day ago /bin/sh -c apk add curl 5MB\n"),
  "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK",
);

fires("<missing> ids", history, "DOCKER_HISTORY_MISSING_IS_NORMAL");
ok(
  "it says it is normal",
  find(history, "DOCKER_HISTORY_MISSING_IS_NORMAL")?.title.includes("which is normal") === true,
);
silent("no <missing>", analyzeDockerHistory("abc 1 day ago /bin/sh -c echo hi 0B\n"), "DOCKER_HISTORY_MISSING_IS_NORMAL");

const truncated = analyzeDockerHistory("<missing> 1 day ago /bin/sh -c apt-get install -y a b c d e f g h i…  100MB\n");
fires("truncated output", truncated, "DOCKER_HISTORY_TRUNCATED");
ok(
  "the fix names --no-trunc",
  find(truncated, "DOCKER_HISTORY_TRUNCATED")?.fix.includes("--no-trunc") === true,
);

const leaky = analyzeDockerHistory("<missing> 1 day ago |1 NPM_TOKEN=npm_never-echo /bin/sh -c npm ci  40MB\n");
fires("a credential", leaky, "DOCKER_HISTORY_SECRET");
ok("it is critical", find(leaky, "DOCKER_HISTORY_SECRET")?.severity === "critical");
ok("the value is never echoed", !JSON.stringify(leaky).includes("npm_never-echo"));
ok(
  "the evidence says so deliberately",
  find(leaky, "DOCKER_HISTORY_SECRET")?.evidence?.includes("deliberately not shown") === true,
);

// ===========================================================================
// 4. docker run to compose
// ===========================================================================

ok("empty is not ok", !convertRunToCompose("").verdict.ok);

const simple = convertRunToCompose(
  "docker run -d --name web -p 8080:80 -e NODE_ENV=production -v /srv/data:/data nginx:alpine",
);
ok("the service is named", out(simple).includes("  web:"));
ok("the image carries across", out(simple).includes("image: nginx:alpine"));
ok("ports carry across", out(simple).includes('"8080:80"'));
ok("environment carries across", out(simple).includes('"NODE_ENV=production"'));
ok("volumes carry across", out(simple).includes('"/srv/data:/data"'));
ok("the verdict names both", simple.verdict.title === "Service web from nginx:alpine");

fires("no restart flag", simple, "DOCKER_RUN2COMPOSE_RESTART_ADDED");
ok("unless-stopped is added", out(simple).includes("restart: unless-stopped"));
ok(
  "it explains why",
  find(simple, "DOCKER_RUN2COMPOSE_RESTART_ADDED")?.detail.includes("bring up and walk away") === true,
);
silent(
  "an explicit restart flag",
  convertRunToCompose("docker run --restart always nginx"),
  "DOCKER_RUN2COMPOSE_RESTART_ADDED",
);
ok(
  "and it is carried across",
  out(convertRunToCompose("docker run --restart always nginx")).includes("restart: always"),
);

fires("-d", simple, "DOCKER_RUN2COMPOSE_INVOCATION_FLAGS");
ok(
  "it says --rm has no equivalent",
  find(simple, "DOCKER_RUN2COMPOSE_INVOCATION_FLAGS")?.detail.includes("no equivalent at all") === true,
);
ok(
  "the fix names compose up -d",
  find(simple, "DOCKER_RUN2COMPOSE_INVOCATION_FLAGS")?.fix.includes("compose up -d") === true,
);
silent(
  "no invocation flags",
  convertRunToCompose("docker run --name x nginx"),
  "DOCKER_RUN2COMPOSE_INVOCATION_FLAGS",
);

const privileged = convertRunToCompose("docker run --privileged --name x alpine");
fires("--privileged", privileged, "DOCKER_RUN2COMPOSE_PRIVILEGED");
ok("it is critical", find(privileged, "DOCKER_RUN2COMPOSE_PRIVILEGED")?.severity === "critical");
ok("it still carries across", out(privileged).includes("privileged: true"));
ok(
  "it says what it actually disables",
  find(privileged, "DOCKER_RUN2COMPOSE_PRIVILEGED")?.detail.includes("seccomp") === true,
);

fires("--link", convertRunToCompose("docker run --link db:db --name web nginx"), "DOCKER_RUN2COMPOSE_LINK_DEPRECATED");
ok(
  "it says compose gives DNS by service name",
  find(convertRunToCompose("docker run --link db --name w nginx"), "DOCKER_RUN2COMPOSE_LINK_DEPRECATED")
    ?.fix.includes("service name") === true,
);

const netMode = convertRunToCompose("docker run --network mynet --name x nginx");
fires("--network", netMode, "DOCKER_RUN2COMPOSE_NETWORK_MODE");
ok(
  "it says network_mode conflicts with networks",
  find(netMode, "DOCKER_RUN2COMPOSE_NETWORK_MODE")?.detail.includes("incompatible") === true,
);
silent("--network host", convertRunToCompose("docker run --network host --name x nginx"), "DOCKER_RUN2COMPOSE_NETWORK_MODE");

const secretRun = convertRunToCompose("docker run -e API_KEY=abc-never-echo --name x nginx");
fires("a credential in -e", secretRun, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE");
ok("it is high", find(secretRun, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE")?.severity === "high");
ok("the NAME is reported", find(secretRun, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE")?.resource === "API_KEY");
ok(
  "the finding itself does not echo the value",
  !JSON.stringify(find(secretRun, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE")).includes("abc-never-echo"),
);
ok(
  "it says a transient exposure becomes permanent",
  find(secretRun, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE")?.detail.includes("permanent") === true,
);
silent("an ordinary env", simple, "DOCKER_RUN2COMPOSE_SECRET_IN_FILE");

// Limits and the rest.
const limits = convertRunToCompose("docker run --memory 512m --cpus 1.5 --user 1000 -w /app --name x alpine");
ok("memory carries across", out(limits).includes("mem_limit: 512m"));
ok("cpus carries across", out(limits).includes('cpus: "1.5"'));
ok("user carries across", out(limits).includes('user: "1000"'));
ok("workdir carries across", out(limits).includes('working_dir: "/app"'));

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker ops checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
