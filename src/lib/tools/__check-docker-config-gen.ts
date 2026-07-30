// Harness for docker-config-gen.ts.
//
// What is pinned:
//
//   1. json-file does NOT rotate by default and the failure takes the host
//      down. `local` DOES rotate. Getting those two the wrong way round would
//      tell people to leave the dangerous one alone.
//   2. A USER must be NUMERIC, because Kubernetes cannot enforce runAsNonRoot
//      against a name, and distroless already has 65532.
//   3. org.opencontainers.image.source is the only label that changes
//      behaviour, and the per-build labels must be generated LAST.

import {
  generateLoggingConfig,
  generateNonRootUser,
  generateOciLabels,
} from "./docker-config-gen";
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
// 1. Logging
// ===========================================================================

ok("empty is not ok", !generateLoggingConfig("").verdict.ok);
ok("empty has no findings", generateLoggingConfig("").findings.length === 0);

// --- json-file: the dangerous default ------------------------------------

const jsonFile = generateLoggingConfig("json-file");
fires("json-file", jsonFile, "DOCKER_LOG_DRIVER_JSON_FILE");
ok("it is critical", find(jsonFile, "DOCKER_LOG_DRIVER_JSON_FILE")?.severity === "critical");
ok("it is not ok", !jsonFile.verdict.ok);
ok(
  "the title says it does not rotate",
  find(jsonFile, "DOCKER_LOG_DRIVER_JSON_FILE")?.title.includes("does not rotate unless you tell it to") === true,
);
fires("json-file with no max-size", jsonFile, "DOCKER_LOG_NO_ROTATION");
ok(
  "it says the daemon itself stops",
  find(jsonFile, "DOCKER_LOG_NO_ROTATION")?.detail.includes("daemon cannot write its own state") === true,
);
ok(
  "it says truncating does not help",
  find(jsonFile, "DOCKER_LOG_NO_ROTATION")?.detail.includes("does not free the space") === true,
);
ok("defaults are emitted anyway", out(jsonFile).includes('"max-size": "10m"'));

// With rotation set, the no-rotation finding must go.
const rotated = generateLoggingConfig("json-file\nmax-size: 50m\nmax-file: 5");
silent("json-file with max-size", rotated, "DOCKER_LOG_NO_ROTATION");
ok("the given sizes are used", out(rotated).includes('"max-size": "50m"'));
ok("and the file count", out(rotated).includes('"max-file": "5"'));
fires("any rotating driver", rotated, "DOCKER_LOG_CAP_IS_PER_CONTAINER");
ok(
  "the per-container maths is spelled out",
  find(rotated, "DOCKER_LOG_CAP_IS_PER_CONTAINER")?.detail.includes("fifty containers") === true,
);
ok("the verdict shows the cap", rotated.verdict.title === "json-file, capped at 50m x 5");

// --- local: the one that DOES rotate -------------------------------------

const local = generateLoggingConfig("local");
fires("local", local, "DOCKER_LOG_DRIVER_LOCAL");
ok("it is only informational", find(local, "DOCKER_LOG_DRIVER_LOCAL")?.severity === "info");
ok(
  "it says it rotates by default",
  find(local, "DOCKER_LOG_DRIVER_LOCAL")?.detail.includes("rotates by default") === true,
);
ok(
  "the title says it has sane defaults",
  find(local, "DOCKER_LOG_DRIVER_LOCAL")?.title.includes("sane defaults") === true,
);
silent("local", local, "DOCKER_LOG_NO_ROTATION");
ok("local is ok", local.verdict.ok);

// --- the drivers that block or discard -----------------------------------

const fluentd = generateLoggingConfig("fluentd");
fires("fluentd", fluentd, "DOCKER_LOG_DRIVER_FLUENTD");
ok("it is critical", find(fluentd, "DOCKER_LOG_DRIVER_FLUENTD")?.severity === "critical");
ok(
  "it says the application stops",
  find(fluentd, "DOCKER_LOG_DRIVER_FLUENTD")?.detail.includes("application stops") === true,
);
ok("the async option is emitted", out(fluentd).includes("fluentd-async"));

const none = generateLoggingConfig("none");
fires("none", none, "DOCKER_LOG_DRIVER_NONE");
ok("it is high", find(none, "DOCKER_LOG_DRIVER_NONE")?.severity === "high");
silent("none does not rotate anything", none, "DOCKER_LOG_CAP_IS_PER_CONTAINER");

const syslog = generateLoggingConfig("syslog");
ok(
  "syslog says docker logs stops working",
  find(syslog, "DOCKER_LOG_DRIVER_SYSLOG")?.detail.includes("docker logs stops working") === true,
);
const journald = generateLoggingConfig("journald");
ok(
  "journald warns about rate limiting",
  find(journald, "DOCKER_LOG_DRIVER_JOURNALD")?.detail.includes("rate limiting") === true,
);

// --- always present -------------------------------------------------------

fires("any driver", local, "DOCKER_LOG_DAEMON_IS_NOT_RETROACTIVE");
ok(
  "it says containers keep their creation-time config",
  find(local, "DOCKER_LOG_DAEMON_IS_NOT_RETROACTIVE")?.detail.includes("fixed when a container is created") === true,
);
ok(
  "the fix names force-recreate",
  find(local, "DOCKER_LOG_DAEMON_IS_NOT_RETROACTIVE")?.fix.includes("--force-recreate") === true,
);
fires("any driver", local, "DOCKER_LOG_STDOUT_ONLY");
ok(
  "it names the nginx symlink trick",
  find(local, "DOCKER_LOG_STDOUT_ONLY")?.fix.includes("/dev/stdout") === true,
);
ok("a compose form is offered", out(local).includes("driver: local"));

// ===========================================================================
// 2. Non-root user
// ===========================================================================

ok("empty is not ok", !generateNonRootUser("").verdict.ok);

const debian = generateNonRootUser("FROM debian:12\nWORKDIR /srv/app");
ok("a group and user are created", out(debian).includes("groupadd --gid 10001"));
ok("useradd is used on debian", out(debian).includes("useradd"));
ok("the workdir is picked up", out(debian).includes("WORKDIR /srv/app"));
ok("the USER is numeric", out(debian).includes("USER 10001:10001"));
ok("and never the name alone", !out(debian).includes("USER appuser"));
ok("the copy sets ownership", out(debian).includes("COPY --chown=10001:10001"));
ok("the verdict names the uid", debian.verdict.title === "Runs as 10001");

fires("any base", debian, "DOCKER_USER_NUMERIC_UID");
ok("it is high", find(debian, "DOCKER_USER_NUMERIC_UID")?.severity === "high");
ok(
  "it explains the Kubernetes rejection",
  find(debian, "DOCKER_USER_NUMERIC_UID")?.detail.includes("runAsNonRoot") === true,
);
ok(
  "and that a name fails on scratch",
  find(debian, "DOCKER_USER_NUMERIC_UID")?.detail.includes("distroless base") === true,
);
fires("any base", debian, "DOCKER_USER_OWNERSHIP");
ok(
  "it prefers --chown over a RUN chown",
  find(debian, "DOCKER_USER_OWNERSHIP")?.fix.includes("duplicates every copied file") === true,
);
fires("any base", debian, "DOCKER_USER_PORTS_BELOW_1024");
ok(
  "it says publishing still works",
  find(debian, "DOCKER_USER_PORTS_BELOW_1024")?.detail.includes("-p 80:8080") === true,
);
fires("any base", debian, "DOCKER_USER_UID_ON_VOLUMES");
ok(
  "it distinguishes a named volume from a bind mount",
  find(debian, "DOCKER_USER_UID_ON_VOLUMES")?.detail.includes("named volume is different") === true,
);
silent("no existing USER", debian, "DOCKER_USER_ALREADY_PRESENT");

// --- alpine uses different tools -----------------------------------------

const alpine = generateNonRootUser("FROM node:20-alpine");
ok("alpine uses adduser", out(alpine).includes("adduser -u 10001"));
ok("and addgroup", out(alpine).includes("addgroup -g 10001"));
ok("not useradd", !out(alpine).includes("useradd"));
// The alpine branch is a separate code path, so it needs its own assertions:
// a string replace in the module would otherwise only hit one of the two.
ok("alpine also uses a numeric USER", out(alpine).includes("USER 10001:10001"));
ok("and sets ownership on COPY", out(alpine).includes("COPY --chown=10001:10001"));
silent("alpine is not distroless", alpine, "DOCKER_USER_DISTROLESS_NONROOT");

// --- distroless already has one -------------------------------------------

const distroless = generateNonRootUser("FROM gcr.io/distroless/static");
fires("a distroless base", distroless, "DOCKER_USER_DISTROLESS_NONROOT");
ok("the UID is 65532", out(distroless).includes("USER 65532:65532"));
ok("the verdict says so", distroless.verdict.title === "Runs as 65532");
ok("no user is created", !out(distroless).includes("adduser") && !out(distroless).includes("useradd"));
ok(
  "it says there is no shell to do it with",
  find(distroless, "DOCKER_USER_DISTROLESS_NONROOT")?.detail.includes("no shell") === true,
);

const withUser = generateNonRootUser("FROM debian:12\nUSER app\nRUN apt-get install -y curl");
fires("an existing USER", withUser, "DOCKER_USER_ALREADY_PRESENT");
ok(
  "it warns about placement",
  find(withUser, "DOCKER_USER_ALREADY_PRESENT")?.detail.includes("failing on permissions") === true,
);

// A custom uid is honoured.
ok("a given uid is used", out(generateNonRootUser("FROM debian:12\nuid: 2000")).includes("USER 2000:2000"));

// ===========================================================================
// 3. OCI labels
// ===========================================================================

ok("empty is not ok", !generateOciLabels("").verdict.ok);

const noSource = generateOciLabels("title: myapp");
fires("no source", noSource, "DOCKER_OCI_NO_SOURCE");
ok("it is critical", find(noSource, "DOCKER_OCI_NO_SOURCE")?.severity === "critical");
ok("it is not ok", !noSource.verdict.ok);
ok(
  "it says it is the only label that does something",
  find(noSource, "DOCKER_OCI_NO_SOURCE")?.title.includes("the one label that does something") === true,
);
ok(
  "it names the GHCR behaviour",
  find(noSource, "DOCKER_OCI_NO_SOURCE")?.detail.includes("GitHub Container Registry") === true,
);
ok("a placeholder is still emitted", out(noSource).includes("https://github.com/ORG/REPO"));

const withSource = generateOciLabels("https://github.com/acme/widget\ndescription: A widget\nlicenses: Apache-2.0");
silent("a source URL", withSource, "DOCKER_OCI_NO_SOURCE");
ok("it is ok", withSource.verdict.ok);
ok("the source is used", out(withSource).includes('source="https://github.com/acme/widget"'));
ok("the title is derived from it", out(withSource).includes('title="widget"'));
ok("the description carries across", out(withSource).includes('description="A widget"'));
ok("the licence carries across", out(withSource).includes('licenses="Apache-2.0"'));
silent("a valid SPDX id", withSource, "DOCKER_OCI_LICENSE_NOT_SPDX");

fires("any labels", withSource, "DOCKER_OCI_BUILD_TIME_LABELS");
ok("it is high", find(withSource, "DOCKER_OCI_BUILD_TIME_LABELS")?.severity === "high");
ok(
  "it says a wrong revision is worse than none",
  find(withSource, "DOCKER_OCI_BUILD_TIME_LABELS")?.detail.includes("wrong commit") === true,
);
ok("build args are emitted", out(withSource).includes("ARG VCS_REF"));
ok("and the build command", out(withSource).includes("git rev-parse HEAD"));
// The per-build labels must come after the static ones.
ok(
  "the static labels come first",
  out(withSource).indexOf("image.title") < out(withSource).indexOf("image.revision"),
);

fires("any labels", withSource, "DOCKER_OCI_LABELS_ARE_IN_THE_CONFIG");
ok(
  "it warns about internal URLs",
  find(withSource, "DOCKER_OCI_LABELS_ARE_IN_THE_CONFIG")?.detail.includes("internal ticket URL") === true,
);
fires("any labels", withSource, "DOCKER_OCI_ONE_LABEL_INSTRUCTION");
ok(
  "it says labels add no layer",
  find(withSource, "DOCKER_OCI_ONE_LABEL_INSTRUCTION")?.detail.includes("no layer") === true,
);
ok("one LABEL is used for the static set", out(withSource).split("LABEL ").length === 3);

const badLicence = generateOciLabels("https://github.com/a/b\nlicenses: Apache 2.0 with exceptions");
fires("free-text licence", badLicence, "DOCKER_OCI_LICENSE_NOT_SPDX");
ok(
  "it says scanners ignore it",
  find(badLicence, "DOCKER_OCI_LICENSE_NOT_SPDX")?.detail.includes("silently ignored") === true,
);
silent("MIT", generateOciLabels("https://github.com/a/b\nlicenses: MIT"), "DOCKER_OCI_LICENSE_NOT_SPDX");
silent(
  "a compound expression",
  generateOciLabels("https://github.com/a/b\nlicenses: MIT OR Apache-2.0"),
  "DOCKER_OCI_LICENSE_NOT_SPDX",
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker config gen checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
