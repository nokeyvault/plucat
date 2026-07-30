// Harness for docker-build.ts.
//
// The three claims that carry these pages:
//
//   1. A cache mount over /var/cache/apt does NOTHING on a Debian base until
//      docker-clean is removed. Emitting the mount without that prelude would
//      be a generator producing something that silently has no effect.
//   2. A secret mount keeps the value out of every layer; ARG and ENV do not.
//      Both directions are asserted, and the value itself is never echoed.
//   3. `*` does not cross a slash and `{a,b}` is not expanded. Both are places
//      where the same pattern means something else in a shell or in .gitignore,
//      so `compilePattern` is tested directly rather than only through findings.

import {
  generateCacheMounts,
  generateSecretMounts,
  testDockerignorePattern,
  compilePattern,
} from "./docker-build";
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
// 1. Cache mounts
// ===========================================================================

ok("empty is not ok", !generateCacheMounts("").verdict.ok);
ok("empty has no findings", generateCacheMounts("").findings.length === 0);
ok(
  "nothing cacheable is reported",
  generateCacheMounts("RUN echo hello").verdict.title === "No package manager commands found",
);

// --- apt, which needs the prelude to work at all -------------------------

const apt = generateCacheMounts("RUN apt-get update && apt-get install -y curl");
fires("an apt install", apt, "DOCKER_CACHE_APT_CLEAN");
ok("it is critical", find(apt, "DOCKER_CACHE_APT_CLEAN")?.severity === "critical");
ok("it is not ok", !apt.verdict.ok);
ok("the prelude is emitted", out(apt).includes("rm -f /etc/apt/apt.conf.d/docker-clean"));
ok("and the keep-cache setting", out(apt).includes("Keep-Downloaded-Packages"));
ok("the mount targets the apt cache", out(apt).includes("target=/var/cache/apt"));
ok(
  "it says the mount does nothing without the prelude",
  find(apt, "DOCKER_CACHE_APT_CLEAN")?.detail.includes("does nothing at all") === true,
);

// --- the flags that are the opposite of a cache mount --------------------

const apk = generateCacheMounts("RUN apk add --no-cache curl");
fires("apk with --no-cache", apk, "DOCKER_CACHE_FLAG_CONFLICT");
ok(
  "it says the flag wins",
  find(apk, "DOCKER_CACHE_FLAG_CONFLICT")?.detail.includes("--no-cache wins") === true,
);
fires("pip with --no-cache-dir", generateCacheMounts("RUN pip install --no-cache-dir -r req.txt"), "DOCKER_CACHE_FLAG_CONFLICT");
// npm has no such flag, so it must stay silent.
const npm = generateCacheMounts("RUN npm ci");
silent("npm", npm, "DOCKER_CACHE_FLAG_CONFLICT");
silent("npm", npm, "DOCKER_CACHE_APT_CLEAN");
ok("npm targets the npm cache", out(npm).includes("target=/root/.npm"));
ok("npm is ok", npm.verdict.ok);

// --- the recipe table -----------------------------------------------------

ok("go targets the build cache", out(generateCacheMounts("RUN go build ./...")).includes("/root/.cache/go-build"));
ok("cargo targets the registry", out(generateCacheMounts("RUN cargo build")).includes("/usr/local/cargo/registry"));
ok("maven targets .m2", out(generateCacheMounts("RUN mvn package")).includes("/root/.m2"));

// --- always present -------------------------------------------------------

fires("any cache mount", npm, "DOCKER_CACHE_NOT_IN_IMAGE");
ok("it is high", find(npm, "DOCKER_CACHE_NOT_IN_IMAGE")?.severity === "high");
ok(
  "it says CI starts cold",
  find(npm, "DOCKER_CACHE_NOT_IN_IMAGE")?.detail.includes("starts cold") === true,
);
ok(
  "the fix names cache-to and cache-from",
  find(npm, "DOCKER_CACHE_NOT_IN_IMAGE")?.fix.includes("--cache-to") === true,
);
fires("any cache mount", npm, "DOCKER_CACHE_SHARING_MODE");
ok("the mount uses sharing=locked", out(npm).includes("sharing=locked"));
ok(
  "it explains corrupt partial downloads",
  find(npm, "DOCKER_CACHE_SHARING_MODE")?.detail.includes("corrupt partial") === true,
);
fires("any cache mount", npm, "DOCKER_CACHE_ID_SCOPING");
ok("the mount carries an id", out(npm).includes("id=npm"));
fires("any cache mount", npm, "DOCKER_CACHE_NEEDS_BUILDKIT");
ok(
  "it says the flag is a syntax error without BuildKit",
  find(npm, "DOCKER_CACHE_NEEDS_BUILDKIT")?.detail.includes("syntax error") === true,
);

// ===========================================================================
// 2. Secret mounts
// ===========================================================================

ok("empty is not ok", !generateSecretMounts("").verdict.ok);

const noSecrets = generateSecretMounts("RUN npm ci");
ok("nothing secret-shaped is ok", noSecrets.verdict.ok);
ok("the general shape is still shown", out(noSecrets).includes("--mount=type=secret,id=mytoken"));
ok("with both build forms", out(noSecrets).includes("env=TOKEN"));

const argSecret = generateSecretMounts("ARG NPM_TOKEN\nRUN npm ci");
fires("an ARG credential", argSecret, "DOCKER_SECRET_ARG_IN_HISTORY");
ok("it is critical", find(argSecret, "DOCKER_SECRET_ARG_IN_HISTORY")?.severity === "critical");
ok("it is not ok", !argSecret.verdict.ok);
ok(
  "it says docker history shows it",
  find(argSecret, "DOCKER_SECRET_ARG_IN_HISTORY")?.detail.includes("docker history") === true,
);
ok(
  "it says a later delete does not help",
  find(argSecret, "DOCKER_SECRET_ARG_IN_HISTORY")?.detail.includes("changes nothing") === true,
);
ok("a mount is generated for it", out(argSecret).includes("id=npm_token"));
ok("it reads from /run/secrets", out(argSecret).includes("/run/secrets/npm_token"));
ok("both build invocations are shown", out(argSecret).includes("--secret id=npm_token,env=NPM_TOKEN"));

const envSecret = generateSecretMounts("ENV API_KEY=abc123-never-echo\nRUN ./setup");
fires("an ENV credential", envSecret, "DOCKER_SECRET_ENV_IN_IMAGE");
silent("an ENV is not an ARG", envSecret, "DOCKER_SECRET_ARG_IN_HISTORY");
ok(
  "it says every container gets it",
  find(envSecret, "DOCKER_SECRET_ENV_IN_IMAGE")?.detail.includes("every container") === true,
);
// The value must never be echoed anywhere in the output.
ok("the value is never echoed", !JSON.stringify(envSecret).includes("abc123-never-echo"));

// A non-secret ARG must not be flagged.
const plainArg = generateSecretMounts("ARG NODE_VERSION=20\nRUN echo $NODE_VERSION");
silent("an ordinary ARG", plainArg, "DOCKER_SECRET_ARG_IN_HISTORY");
ok("an ordinary ARG is ok", plainArg.verdict.ok);

fires("any credential", argSecret, "DOCKER_SECRET_MOUNT_PATH");
ok(
  "it warns against writing it to a file",
  find(argSecret, "DOCKER_SECRET_MOUNT_PATH")?.fix.includes("Never cat it") === true,
);
fires("any credential", argSecret, "DOCKER_SECRET_ROTATE_ANYWAY");
ok(
  "it says rotation comes first",
  find(argSecret, "DOCKER_SECRET_ROTATE_ANYWAY")?.fix.includes("second step") === true,
);
fires("any credential", argSecret, "DOCKER_SECRET_NEEDS_BUILDKIT");

// ===========================================================================
// 3. .dockerignore pattern matching
// ===========================================================================

// --- compilePattern, tested directly -------------------------------------

const m = (pattern: string, path: string): boolean => compilePattern(pattern)?.test(path) === true;

ok("a literal matches itself", m("node_modules", "node_modules"));
ok("a literal matches its children", m("node_modules", "node_modules/lodash/index.js"));
ok("a literal does not match a prefix", !m("node", "node_modules"));

// A single star never crosses a slash. This is the divergence from .gitignore.
ok("*.log matches at the top level", m("*.log", "app.log"));
ok("*.log does NOT match in a subdirectory", !m("*.log", "logs/app.log"));
ok("**/*.log does match in a subdirectory", m("**/*.log", "logs/app.log"));
ok("**/*.log still matches at the top level", m("**/*.log", "app.log"));
ok("a trailing ** matches everything below", m("src/**", "src/a/b/c.ts"));

ok("? matches exactly one character", m("a?c", "abc"));
ok("? does not match two", !m("a?c", "abcd"));
ok("? does not cross a slash", !m("a?c", "a/c"));

ok("a character class works", m("[ab]c", "ac"));
ok("and excludes what it does not list", !m("[ab]c", "cc"));
ok("an unterminated class is rejected", compilePattern("[abc") === undefined);

ok("a leading slash is stripped", m("/dist", "dist"));
ok("a trailing slash is stripped", m("dist/", "dist/app.js"));
ok("a dot in a pattern is literal", !m("a.c", "abc"));

// --- the tool itself ------------------------------------------------------

ok("empty is not ok", !testDockerignorePattern("").verdict.ok);
ok(
  "no separator is reported",
  testDockerignorePattern("*.log\napp.log").verdict.title === "No separator",
);
ok(
  "no paths is reported",
  testDockerignorePattern("*.log\n---\n").verdict.title === "No paths to test",
);

const basic = testDockerignorePattern(`node_modules
*.log
---
app.js
app.log
node_modules/lodash/index.js
logs/app.log
`);
ok("the count is right", basic.verdict.title === "2 of 4 paths would be sent to the daemon");
ok("a plain file is sent", out(basic).includes("sent      app.js"));
ok("a matched file is excluded", out(basic).includes("EXCLUDED  app.log"));
ok("a directory's children are excluded", out(basic).includes("EXCLUDED  node_modules/lodash/index.js"));
// The one that surprises: *.log does not reach into a subdirectory.
ok("a nested log is SENT, because * does not cross a slash", out(basic).includes("sent      logs/app.log"));
ok("the deciding pattern is named", out(basic).includes("*.log"));
fires("a star with no slash", basic, "DOCKERIGNORE_STAR_DOES_NOT_RECURSE");
ok(
  "the fix shows the ** form",
  find(basic, "DOCKERIGNORE_STAR_DOES_NOT_RECURSE")?.fix.includes("**/*.log") === true,
);
ok(
  "it names the .gitignore difference",
  find(basic, "DOCKERIGNORE_STAR_DOES_NOT_RECURSE")?.detail.includes(".gitignore") === true,
);
silent("a ** pattern", testDockerignorePattern("**/*.log\n---\napp.log\n"), "DOCKERIGNORE_STAR_DOES_NOT_RECURSE");

// --- last match wins, including re-inclusion -----------------------------

const negated = testDockerignorePattern(`secrets/
!secrets/public.pem
---
secrets/private.key
secrets/public.pem
`);
ok("the excluded one stays excluded", out(negated).includes("EXCLUDED  secrets/private.key"));
ok("the negated one is re-included", out(negated).includes("sent      secrets/public.pem"));
ok("the negation is credited", out(negated).includes("!secrets/public.pem"));
// The same two lines in the other order behave differently.
const reversed = testDockerignorePattern(`!secrets/public.pem
secrets/
---
secrets/public.pem
`);
ok("order reverses the result", out(reversed).includes("EXCLUDED  secrets/public.pem"));
fires("any test", negated, "DOCKERIGNORE_LAST_MATCH_WINS");
ok(
  "it names the .gitignore difference",
  find(negated, "DOCKERIGNORE_LAST_MATCH_WINS")?.detail.includes("skipping the contents") === true,
);

// --- brace expansion, which does not exist here --------------------------

const braces = testDockerignorePattern("*.{log,tmp}\n---\napp.log\n");
fires("brace expansion", braces, "DOCKERIGNORE_NO_BRACE_EXPANSION");
ok("it is high", find(braces, "DOCKERIGNORE_NO_BRACE_EXPANSION")?.severity === "high");
ok("the file is NOT excluded", out(braces).includes("sent      app.log"));
ok(
  "it says the shell would expand it",
  find(braces, "DOCKERIGNORE_NO_BRACE_EXPANSION")?.detail.includes("Your shell expands") === true,
);
ok(
  "the fix is one line per alternative",
  find(braces, "DOCKERIGNORE_NO_BRACE_EXPANSION")?.fix.includes("one line per alternative") === true,
);
silent("no braces", basic, "DOCKERIGNORE_NO_BRACE_EXPANSION");

fires("an unterminated class", testDockerignorePattern("[abc\n---\nx\n"), "DOCKERIGNORE_PATTERN_INVALID");
fires("any test", basic, "DOCKERIGNORE_GO_DIALECT");
ok(
  "it admits it is not the authority",
  find(basic, "DOCKERIGNORE_GO_DIALECT")?.fix.includes("rather than as the authority") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker build checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
