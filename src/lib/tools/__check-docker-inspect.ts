// Harness for docker-inspect.ts.
//
// The two things this file exists to pin, because both are rules that a reader
// would reasonably guess the other way round:
//
//   1. A --from target containing a slash or a colon is an IMAGE, not a typo.
//      `COPY --from=nginx:alpine` is legal and must not be reported. Getting
//      this wrong makes the tool cry wolf on the commonest legitimate use.
//   2. In .dockerignore the LAST matching pattern wins, so a negation after a
//      directory exclusion does re-include the file. In .gitignore it does not.
//      Every negation assertion below is really an assertion about that.
//
// Every finding has a negative control: an input that is the same shape and
// must NOT produce it. A rule that fires on everything passes a positive test.

import { analyzeMultiStage, analyzeDockerignore } from "./docker-inspect";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];

const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};

const ids = (r: AnalysisResult) => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string) => ids(r).includes(id);
const find = (r: AnalysisResult, id: string) =>
  r.findings.find((f) => f.id === id);

const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));

// ---------------------------------------------------------------------------
// Multi-stage: empty and degenerate input
// ---------------------------------------------------------------------------

ok("empty input is not ok", !analyzeMultiStage("").verdict.ok);
ok("empty input has no findings", analyzeMultiStage("").findings.length === 0);
ok(
  "comments only reports no instructions",
  analyzeMultiStage("# just a comment\n\n").verdict.title === "No instructions found",
);
ok(
  "instructions with no FROM is reported",
  analyzeMultiStage("RUN echo hi\n").verdict.title === "No FROM instruction",
);

const single = analyzeMultiStage(`FROM node:20-alpine
WORKDIR /app
COPY . .
CMD ["node", "index.js"]
`);
ok("single stage is ok", single.verdict.ok);
ok("single stage says so", single.verdict.title === "Single-stage build");
ok("single stage has no findings", single.findings.length === 0);

// ---------------------------------------------------------------------------
// Multi-stage: the healthy case, which must be quiet
// ---------------------------------------------------------------------------

const good = analyzeMultiStage(`FROM golang:1.22 AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN go build -o /out/app ./cmd/app

FROM gcr.io/distroless/static:nonroot
COPY --from=builder /out/app /app
USER nonroot
ENTRYPOINT ["/app"]
`);
ok("healthy two-stage build is ok", good.verdict.ok);
ok("healthy two-stage build has no findings", good.findings.length === 0);
ok(
  "healthy build counts both stages reached",
  good.verdict.title === "2 stages, 2 reach the final image",
);
ok(
  "healthy build names the chain in order",
  good.verdict.detail.includes("builder -> 1"),
);
ok("stage graph is rendered", (good.formatted ?? "").split("\n").length === 2);
ok(
  "the final stage is marked final",
  (good.formatted ?? "").includes("(final, from builder)"),
);
ok("the graph is not applyable", good.formattedApply === false);

// ---------------------------------------------------------------------------
// Multi-stage: --from that names an image, not a stage
// ---------------------------------------------------------------------------
//
// This is the negative control that matters most. All three forms below are
// legitimate and none may be reported as an unknown stage.

const fromImage = analyzeMultiStage(`FROM alpine AS base
RUN echo one

FROM alpine
COPY --from=nginx:alpine /etc/nginx/nginx.conf /nginx.conf
COPY --from=docker.io/library/busybox /bin/busybox /busybox
COPY --from=base /etc/os-release /os-release
`);
silent("--from an image", fromImage, "DOCKER_COPY_FROM_UNKNOWN");
ok(
  "a stage referenced only by --from is still reachable",
  !has(fromImage, "DOCKER_STAGE_UNREACHABLE"),
);

const scratch = analyzeMultiStage(`FROM alpine AS a
RUN true

FROM alpine
COPY --from=scratch / /empty
COPY --from=a /etc/hostname /h
`);
silent("--from=scratch", scratch, "DOCKER_COPY_FROM_UNKNOWN");

const typo = analyzeMultiStage(`FROM golang AS builder
RUN go build -o /app .

FROM alpine
COPY --from=bulider /app /app
`);
fires("misspelled stage", typo, "DOCKER_COPY_FROM_UNKNOWN");
ok(
  "the unknown-stage finding is critical",
  find(typo, "DOCKER_COPY_FROM_UNKNOWN")?.severity === "critical",
);
ok(
  "the unknown-stage finding names the real stages",
  find(typo, "DOCKER_COPY_FROM_UNKNOWN")?.fix.includes("builder") === true,
);
ok(
  "the unknown-stage finding explains the registry error",
  find(typo, "DOCKER_COPY_FROM_UNKNOWN")?.detail.includes("registry") === true,
);
ok("a typo makes the verdict not ok", !typo.verdict.ok);
ok(
  "the misspelled --from does not make the builder stage look used",
  has(typo, "DOCKER_STAGE_UNREACHABLE"),
);

// A numeric --from is legal and resolves by index.
const byIndex = analyzeMultiStage(`FROM alpine
RUN echo build > /f

FROM alpine
COPY --from=0 /f /f
`);
silent("--from=0", byIndex, "DOCKER_COPY_FROM_UNKNOWN");
silent("--from=0", byIndex, "DOCKER_STAGE_UNREACHABLE");

// ---------------------------------------------------------------------------
// Multi-stage: forward and self references
// ---------------------------------------------------------------------------

const forward = analyzeMultiStage(`FROM alpine AS first
COPY --from=second /x /x

FROM alpine AS second
RUN touch /x

FROM alpine
COPY --from=first /x /x
`);
fires("forward reference", forward, "DOCKER_COPY_FROM_FORWARD");
ok(
  "a forward reference is critical",
  find(forward, "DOCKER_COPY_FROM_FORWARD")?.severity === "critical",
);
ok(
  "a forward reference says ordering is file order",
  find(forward, "DOCKER_COPY_FROM_FORWARD")?.detail.includes("file order") === true,
);
silent("healthy build", good, "DOCKER_COPY_FROM_FORWARD");

const self = analyzeMultiStage(`FROM alpine AS only
COPY --from=only /a /b

FROM alpine
COPY --from=only /b /c
`);
fires("self reference", self, "DOCKER_COPY_FROM_FORWARD");
ok(
  "a self reference is titled as such",
  find(self, "DOCKER_COPY_FROM_FORWARD")?.title.includes("copies from itself") === true,
);

// ---------------------------------------------------------------------------
// Multi-stage: reachability
// ---------------------------------------------------------------------------

const dead = analyzeMultiStage(`FROM alpine AS used
RUN touch /a

FROM alpine AS orphan
RUN touch /b

FROM alpine
COPY --from=used /a /a
`);
fires("dead stage", dead, "DOCKER_STAGE_UNREACHABLE");
ok(
  "only the orphan is reported",
  dead.findings.filter((f) => f.id === "DOCKER_STAGE_UNREACHABLE").length === 1,
);
ok(
  "the orphan is named",
  find(dead, "DOCKER_STAGE_UNREACHABLE")?.title.includes("orphan") === true,
);
ok(
  "the dead-stage finding mentions --target",
  find(dead, "DOCKER_STAGE_UNREACHABLE")?.detail.includes("--target") === true,
);
ok(
  "the dead-stage verdict counts it",
  dead.verdict.detail.includes("1 stage is not reached"),
);
ok("a dead stage alone is still ok", dead.verdict.ok);
ok(
  "the graph marks the orphan unused",
  (dead.formatted ?? "").includes("orphan") &&
    (dead.formatted ?? "").split("\n").some((l) => l.includes("orphan") && l.includes("unused")),
);

// Transitive reachability: a -> b -> final must keep `a` alive.
const chain = analyzeMultiStage(`FROM alpine AS a
RUN touch /a

FROM alpine AS b
COPY --from=a /a /a

FROM alpine
COPY --from=b /a /a
`);
silent("transitive chain", chain, "DOCKER_STAGE_UNREACHABLE");
ok(
  "a transitive chain counts all three",
  chain.verdict.title === "3 stages, 3 reach the final image",
);

// Inheriting via FROM (rather than COPY --from) is also a dependency.
const inherit = analyzeMultiStage(`FROM alpine AS base
RUN apk add --no-cache ca-certificates

FROM base
CMD ["true"]
`);
silent("FROM base inheritance", inherit, "DOCKER_STAGE_UNREACHABLE");

// RUN --mount=type=bind,from=X is a dependency too.
const mount = analyzeMultiStage(`FROM alpine AS deps
RUN touch /deps

FROM alpine
RUN --mount=type=bind,from=deps,source=/deps,target=/deps true
`);
silent("RUN --mount from", mount, "DOCKER_STAGE_UNREACHABLE");

// ---------------------------------------------------------------------------
// Multi-stage: duplicate stage names
// ---------------------------------------------------------------------------

const dup = analyzeMultiStage(`FROM alpine AS build
RUN touch /a

FROM alpine AS build
RUN touch /b

FROM alpine
COPY --from=build /a /a
`);
fires("duplicate stage name", dup, "DOCKER_STAGE_NAME_REUSED");
ok(
  "a duplicate name is high, not critical",
  find(dup, "DOCKER_STAGE_NAME_REUSED")?.severity === "high",
);
silent("distinct names", chain, "DOCKER_STAGE_NAME_REUSED");

// ---------------------------------------------------------------------------
// Multi-stage: a secret in a discarded stage
// ---------------------------------------------------------------------------
//
// The finding must NOT claim the value ships in the image, because it does not.
// That wording is the whole point of the rule.

const builderSecret = analyzeMultiStage(`FROM alpine AS builder
ENV NPM_TOKEN=npm_abc123def456
RUN npm ci

FROM alpine
COPY --from=builder /app /app
`);
fires("secret in builder", builderSecret, "DOCKER_SECRET_IN_BUILDER");
ok(
  "it does not claim the value is shipped",
  find(builderSecret, "DOCKER_SECRET_IN_BUILDER")?.detail.includes("not shipped") === true,
);
ok(
  "it names the build cache",
  find(builderSecret, "DOCKER_SECRET_IN_BUILDER")?.detail.includes("build cache") === true,
);
ok(
  "it recommends a secret mount",
  find(builderSecret, "DOCKER_SECRET_IN_BUILDER")?.fix.includes("type=secret") === true,
);
ok(
  "only one per stage",
  builderSecret.findings.filter((f) => f.id === "DOCKER_SECRET_IN_BUILDER").length === 1,
);

// An ARG with no value is passed at build time. That is the correct shape.
const argNoValue = analyzeMultiStage(`FROM alpine AS builder
ARG NPM_TOKEN
RUN npm ci

FROM alpine
COPY --from=builder /app /app
`);
silent("ARG with no default", argNoValue, "DOCKER_SECRET_IN_BUILDER");

// The final stage is the linter's job, not this tool's.
const finalSecret = analyzeMultiStage(`FROM alpine AS builder
RUN true

FROM alpine
COPY --from=builder /a /a
ENV API_KEY=sk-live-000
`);
silent("secret in the final stage", finalSecret, "DOCKER_SECRET_IN_BUILDER");

// A non-secret ENV must not trip the name check.
const plainEnv = analyzeMultiStage(`FROM alpine AS builder
ENV NODE_ENV=production
RUN true

FROM alpine
COPY --from=builder /a /a
`);
silent("ordinary ENV", plainEnv, "DOCKER_SECRET_IN_BUILDER");

// ---------------------------------------------------------------------------
// .dockerignore: empty and degenerate input
// ---------------------------------------------------------------------------

ok("empty dockerignore is not ok", !analyzeDockerignore("").verdict.ok);
ok(
  "comments only is reported",
  analyzeDockerignore("# nothing here\n\n").verdict.title === "No patterns",
);
ok(
  "comments only has no findings",
  analyzeDockerignore("# nothing\n").findings.length === 0,
);

// ---------------------------------------------------------------------------
// .dockerignore: the healthy case
// ---------------------------------------------------------------------------

const cleanIgnore = analyzeDockerignore(`.git
node_modules
*.log
dist
`);
ok("a clean .dockerignore is ok", cleanIgnore.verdict.ok);
ok("a clean .dockerignore has no findings", cleanIgnore.findings.length === 0);
ok(
  "it counts the patterns",
  cleanIgnore.verdict.title === "4 patterns, 0 negations",
);
ok(
  "with no negations it says order does not matter",
  cleanIgnore.verdict.detail.includes("order does not matter"),
);
ok(
  "the pattern list is rendered",
  (cleanIgnore.formatted ?? "").split("\n").length === 4,
);
ok(
  "the pattern list labels exclusions",
  (cleanIgnore.formatted ?? "").includes("exclude  .git"),
);

// ---------------------------------------------------------------------------
// .dockerignore: negation ordering, the rule that differs from .gitignore
// ---------------------------------------------------------------------------

const goodNegation = analyzeDockerignore(`.git
node_modules
secrets/
!secrets/public.pem
`);
silent("negation under an exclusion", goodNegation, "DOCKERIGNORE_NEGATION_NO_MATCH");
ok(
  "the verdict counts the negation",
  goodNegation.verdict.title === "4 patterns, 1 negation",
);
ok(
  "the verdict states the gitignore difference",
  goodNegation.verdict.detail.includes(".gitignore"),
);
ok(
  "the negation is labelled include",
  (goodNegation.formatted ?? "").includes("include  secrets/public.pem"),
);

// A trailing slash on the exclusion must still shadow the child path.
ok(
  "a trailing slash does not defeat the shadow check",
  !has(goodNegation, "DOCKERIGNORE_NEGATION_NO_MATCH"),
);

const orphanNegation = analyzeDockerignore(`.git
node_modules
!build/keep.txt
`);
fires("negation with nothing above it", orphanNegation, "DOCKERIGNORE_NEGATION_NO_MATCH");
ok(
  "an orphan negation is low",
  find(orphanNegation, "DOCKERIGNORE_NEGATION_NO_MATCH")?.severity === "low",
);
ok(
  "an orphan negation explains last-match-wins",
  find(orphanNegation, "DOCKERIGNORE_NEGATION_NO_MATCH")?.detail.includes("last matching") === true,
);

// Order matters: the same two lines the wrong way round is an orphan.
const wrongOrder = analyzeDockerignore(`.git
node_modules
!secrets/public.pem
secrets/
`);
fires("negation above its exclusion", wrongOrder, "DOCKERIGNORE_NEGATION_NO_MATCH");

// A catch-all above a negation shadows everything.
const catchAll = analyzeDockerignore(`.git
*
!src
!package.json
`);
silent("negation under *", catchAll, "DOCKERIGNORE_NEGATION_NO_MATCH");
fires("catch-all", catchAll, "DOCKERIGNORE_EXCLUDES_DOCKERFILE");
ok(
  "a catch-all is high",
  find(catchAll, "DOCKERIGNORE_EXCLUDES_DOCKERFILE")?.severity === "high",
);
ok("a catch-all makes the verdict not ok", !catchAll.verdict.ok);
ok(
  "the catch-all fix mentions negations",
  find(catchAll, "DOCKERIGNORE_EXCLUDES_DOCKERFILE")?.fix.includes("negations") === true,
);

// ---------------------------------------------------------------------------
// .dockerignore: leading slash
// ---------------------------------------------------------------------------

const slashed = analyzeDockerignore(`.git
node_modules
/dist
`);
fires("leading slash", slashed, "DOCKERIGNORE_LEADING_SLASH");
ok(
  "the leading-slash fix strips it",
  find(slashed, "DOCKERIGNORE_LEADING_SLASH")?.fix === "Write dist.",
);
ok(
  "the leading-slash finding cites .gitignore",
  find(slashed, "DOCKERIGNORE_LEADING_SLASH")?.detail.includes(".gitignore") === true,
);
silent("no leading slash", cleanIgnore, "DOCKERIGNORE_LEADING_SLASH");

// ---------------------------------------------------------------------------
// .dockerignore: the two common misses
// ---------------------------------------------------------------------------

const noGit = analyzeDockerignore(`node_modules
dist
`);
fires("no .git", noGit, "DOCKERIGNORE_NO_GIT");
ok(
  "the .git finding is about upload cost",
  find(noGit, "DOCKERIGNORE_NO_GIT")?.lens === "cost",
);
silent("has .git", cleanIgnore, "DOCKERIGNORE_NO_GIT");

const globGit = analyzeDockerignore(`**/.git
**/node_modules
`);
silent("**/.git counts", globGit, "DOCKERIGNORE_NO_GIT");
silent("**/node_modules counts", globGit, "DOCKERIGNORE_NO_NODE_MODULES");

const noNode = analyzeDockerignore(`.git
dist
`);
fires("no node_modules", noNode, "DOCKERIGNORE_NO_NODE_MODULES");
ok(
  "the node_modules finding admits it may not apply",
  find(noNode, "DOCKERIGNORE_NO_NODE_MODULES")?.detail.includes("not a Node project") === true,
);
silent("has node_modules", cleanIgnore, "DOCKERIGNORE_NO_NODE_MODULES");

// ---------------------------------------------------------------------------
// .dockerignore: excluding the Dockerfile
// ---------------------------------------------------------------------------

const ignoresDockerfile = analyzeDockerignore(`.git
node_modules
Dockerfile
`);
fires("Dockerfile excluded", ignoresDockerfile, "DOCKERIGNORE_EXCLUDES_DOCKERFILE");
ok(
  "excluding the Dockerfile is medium, not high",
  find(ignoresDockerfile, "DOCKERIGNORE_EXCLUDES_DOCKERFILE")?.severity === "medium",
);
ok(
  "medium alone keeps the verdict ok",
  ignoresDockerfile.verdict.ok,
);
ok(
  "it explains the BuildKit difference",
  find(ignoresDockerfile, "DOCKERIGNORE_EXCLUDES_DOCKERFILE")?.detail.includes("BuildKit") === true,
);
silent("no Dockerfile line", cleanIgnore, "DOCKERIGNORE_EXCLUDES_DOCKERFILE");

// A negated Dockerfile must not trip it.
const reincluded = analyzeDockerignore(`.git
node_modules
!Dockerfile
`);
silent("!Dockerfile", reincluded, "DOCKERIGNORE_EXCLUDES_DOCKERFILE");

// ---------------------------------------------------------------------------
// Neither tool may ever echo a value it called a secret
// ---------------------------------------------------------------------------

const leakCheck = JSON.stringify(builderSecret);
ok("the token value is never echoed", !leakCheck.includes("npm_abc123def456"));

// ---------------------------------------------------------------------------

console.log(`${passed}/${passed + failures.length} docker inspect checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
