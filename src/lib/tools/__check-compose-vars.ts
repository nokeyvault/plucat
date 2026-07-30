// Harness for compose-vars.ts.
//
// Three claims carry these pages, each pinned from both directions:
//
//   1. `${VAR:-x}` uses the default when the variable is unset OR EMPTY;
//      `${VAR-x}` uses it only when UNSET. An empty-but-set variable is the
//      case that separates them, and it is the one people hit.
//   2. A variable in your SHELL does not reach the container. `.env` does not
//      either. Both look exactly like sources that would.
//   3. `ports` is APPENDED across `-f` files and `command` is REPLACED, in the
//      same merge, which is why an override can add a port and never remove one.

import {
  testComposeInterpolation,
  testEnvPrecedence,
  previewComposeMerge,
} from "./compose-vars";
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
// 1. Interpolation
// ===========================================================================

ok("empty is not ok", !testComposeInterpolation("").verdict.ok);
ok("empty has no findings", testComposeInterpolation("").findings.length === 0);
ok(
  "no interpolation is reported",
  testComposeInterpolation("TAG=1\n---\nimage: app").verdict.title === "No interpolation found",
);

const set = testComposeInterpolation("TAG=1.2.3\n---\nimage: app:${TAG}");
ok("a set variable resolves", out(set).includes("image: app:1.2.3"));
ok("the workings show it", out(set).includes("${TAG}"));
silent("a set variable", set, "COMPOSE_INTERP_UNSET_IS_EMPTY");
ok("a set variable is ok", set.verdict.ok);

// --- the unset case, which Compose only warns about ----------------------

const unset = testComposeInterpolation("---\nimage: app:${TAG}");
fires("an unset variable", unset, "COMPOSE_INTERP_UNSET_IS_EMPTY");
ok("it is critical", find(unset, "COMPOSE_INTERP_UNSET_IS_EMPTY")?.severity === "critical");
ok("it is not ok", !unset.verdict.ok);
ok("it resolves to nothing", out(unset).includes("image: app:"));
ok(
  "it says Compose carries on",
  find(unset, "COMPOSE_INTERP_UNSET_IS_EMPTY")?.detail.includes("carries on") === true,
);
ok(
  "it gives the concrete port example",
  find(unset, "COMPOSE_INTERP_UNSET_IS_EMPTY")?.detail.includes(":80") === true,
);
ok(
  "the fix offers both a default and a required marker",
  find(unset, "COMPOSE_INTERP_UNSET_IS_EMPTY")?.fix.includes(":?") === true,
);

// --- the pair that differ only on empty ----------------------------------

const colonDash = testComposeInterpolation("TAG=\n---\nimage: app:${TAG:-latest}");
ok("the colon form replaces an empty value", out(colonDash).includes("image: app:latest"));
silent("the colon form", colonDash, "COMPOSE_INTERP_DASH_VS_COLON_DASH");

const plainDash = testComposeInterpolation("TAG=\n---\nimage: app:${TAG-latest}");
ok("the plain form keeps the empty value", out(plainDash).includes("image: app:\n") || out(plainDash).endsWith("image: app:"));
fires("an empty value with the plain form", plainDash, "COMPOSE_INTERP_DASH_VS_COLON_DASH");
ok("it is high", find(plainDash, "COMPOSE_INTERP_DASH_VS_COLON_DASH")?.severity === "high");
ok(
  "it explains that NAME= counts as set",
  find(plainDash, "COMPOSE_INTERP_DASH_VS_COLON_DASH")?.detail.includes("NAME=") === true,
);
ok(
  "the fix shows the colon form",
  find(plainDash, "COMPOSE_INTERP_DASH_VS_COLON_DASH")?.fix.includes("${TAG:-latest}") === true,
);
// When the variable is genuinely UNSET, both forms behave the same.
ok(
  "the plain form does use its default when unset",
  out(testComposeInterpolation("---\nimage: app:${TAG-latest}")).includes("image: app:latest"),
);
// A form that states a default is handling the missing case, so the unset
// warning must not fire on it as well.
silent(
  "an unset variable with a dash default",
  testComposeInterpolation("---\nimage: app:${TAG-latest}"),
  "COMPOSE_INTERP_UNSET_IS_EMPTY",
);
silent(
  "an unset variable with a colon default",
  testComposeInterpolation("---\nimage: app:${TAG:-latest}"),
  "COMPOSE_INTERP_UNSET_IS_EMPTY",
);
silent(
  "an unset variable with a default",
  testComposeInterpolation("---\nimage: app:${TAG-latest}"),
  "COMPOSE_INTERP_DASH_VS_COLON_DASH",
);

// --- the required marker --------------------------------------------------

const required = testComposeInterpolation("---\nimage: app:${TAG:?TAG must be set}");
fires("a missing required variable", required, "COMPOSE_INTERP_REQUIRED_MISSING");
ok("it is not ok", !required.verdict.ok);
ok("the verdict says compose exits", required.verdict.title === "Compose would exit before starting anything");
ok(
  "the message is quoted back",
  find(required, "COMPOSE_INTERP_REQUIRED_MISSING")?.detail.includes("TAG must be set") === true,
);
silent(
  "a required variable that is set",
  testComposeInterpolation("TAG=1\n---\nimage: app:${TAG:?nope}"),
  "COMPOSE_INTERP_REQUIRED_MISSING",
);

// --- escaping and the .env note ------------------------------------------

fires(
  "a doubled dollar",
  testComposeInterpolation("A=1\n---\ncommand: echo $$HOME and ${A}"),
  "COMPOSE_INTERP_ESCAPED_DOLLAR",
);
silent("no doubled dollar", set, "COMPOSE_INTERP_ESCAPED_DOLLAR");
fires("any interpolation", set, "COMPOSE_INTERP_DOTENV_IS_NOT_CONTAINER_ENV");
ok(
  "it says nothing reaches the container",
  find(set, "COMPOSE_INTERP_DOTENV_IS_NOT_CONTAINER_ENV")?.detail.includes("Nothing in it reaches") === true,
);

// The bare $NAME form is read too.
ok(
  "a bare $NAME resolves",
  out(testComposeInterpolation("TAG=9\n---\nimage: app:$TAG")).includes("image: app:9"),
);

// ===========================================================================
// 2. Environment precedence
// ===========================================================================

ok("empty is not ok", !testEnvPrecedence("").verdict.ok);
ok(
  "unlabelled lines are reported",
  testEnvPrecedence("PORT=8080").verdict.title === "No sources found",
);

const layered = testEnvPrecedence(`dockerfile: ENV PORT=8080
env_file: PORT=9090
environment: PORT=3000
`);
ok("the winner is the highest source", out(layered).includes("= 3000"));
ok("the arrow marks it", out(layered).includes("-> environment: in the compose file"));
ok("the Dockerfile value is still shown", out(layered).includes("8080"));
fires("env_file and environment both set", layered, "COMPOSE_ENV_FILE_LOSES_TO_ENVIRONMENT");
ok(
  "it says a shared env_file cannot override",
  find(layered, "COMPOSE_ENV_FILE_LOSES_TO_ENVIRONMENT")?.detail.includes("cannot override") === true,
);
fires("a Dockerfile default", layered, "COMPOSE_ENV_DOCKERFILE_IS_THE_FLOOR");
ok(
  "it warns about docker history",
  find(layered, "COMPOSE_ENV_DOCKERFILE_IS_THE_FLOOR")?.detail.includes("docker history") === true,
);
ok("layered sources are ok", layered.verdict.ok);

// A run -e beats everything.
const runWins = testEnvPrecedence(`environment: PORT=3000
run: -e PORT=1234
`);
ok("run -e wins", out(runWins).includes("= 1234"));

// --- the shell, which reaches nothing ------------------------------------

const shell = testEnvPrecedence(`shell: API_KEY=fromshell
dockerfile: ENV API_KEY=default
`);
fires("a shell variable", shell, "COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH");
ok("it is critical", find(shell, "COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH")?.severity === "critical");
ok("it is not ok", !shell.verdict.ok);
ok("the shell is marked as not reaching the container", out(shell).includes("does not reach the container"));
ok("the Dockerfile value wins instead", out(shell).includes("= default"));
ok(
  "the fix shows the bare-key passthrough",
  find(shell, "COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH")?.fix.includes("environment: [API_KEY]") === true,
);
silent("no shell entry", layered, "COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH");

// With ONLY a shell entry, nothing reaches the container at all.
const shellOnly = testEnvPrecedence("shell: API_KEY=fromshell\n");
ok("nothing reaches the container", out(shellOnly).includes("(nothing reaches the container)"));

fires("any input", layered, "COMPOSE_ENV_DOTENV_IS_SEPARATE");
ok(
  "it says .env is not env_file",
  find(layered, "COMPOSE_ENV_DOTENV_IS_SEPARATE")?.detail.includes("is not env_file") === true,
);

// ===========================================================================
// 3. Override merge
// ===========================================================================

ok("empty is not ok", !previewComposeMerge("").verdict.ok);
ok(
  "no separator is reported",
  previewComposeMerge("services:\n  web:\n    image: a\n").verdict.title === "No separator",
);
ok(
  "bad YAML is reported",
  previewComposeMerge("services:\n\tweb:\n---\nservices: {}\n").verdict.title.includes("not valid YAML"),
);

// --- the rule that surprises: ports append -------------------------------

const appended = previewComposeMerge(`services:
  web:
    image: myapp
    ports:
      - "8080:80"
---
services:
  web:
    ports:
      - "9090:80"
`);
fires("two port lists", appended, "COMPOSE_MERGE_LISTS_ARE_APPENDED");
ok("it is critical", find(appended, "COMPOSE_MERGE_LISTS_ARE_APPENDED")?.severity === "critical");
ok("it is not ok", !appended.verdict.ok);
ok("both ports survive", out(appended).includes("8080:80") && out(appended).includes("9090:80"));
ok(
  "it says there is no removal syntax",
  find(appended, "COMPOSE_MERGE_LISTS_ARE_APPENDED")?.detail.includes("no syntax for removing") === true,
);
ok(
  "it names the development bind mount case",
  find(appended, "COMPOSE_MERGE_LISTS_ARE_APPENDED")?.detail.includes("development") === true,
);
ok("the base image is carried through", out(appended).includes("image: myapp"));

// --- the rule that surprises the other way: command replaces -------------

const replaced = previewComposeMerge(`services:
  web:
    image: myapp
    command: ["serve", "--port", "80"]
---
services:
  web:
    command: ["debug"]
`);
fires("two command lists", replaced, "COMPOSE_MERGE_COMMAND_IS_REPLACED");
ok("the base command is gone", !out(replaced).includes("serve"));
ok("the override command is used", out(replaced).includes("debug"));
silent("command is not appended", replaced, "COMPOSE_MERGE_LISTS_ARE_APPENDED");
ok(
  "it says this is the opposite of ports",
  find(replaced, "COMPOSE_MERGE_COMMAND_IS_REPLACED")?.detail.includes("opposite of how ports behaves") === true,
);

// --- environment merges by key -------------------------------------------

const envMerge = previewComposeMerge(`services:
  web:
    environment:
      - A=1
      - B=2
---
services:
  web:
    environment:
      - B=3
      - C=4
`);
ok("an untouched key survives", out(envMerge).includes("A: 1"));
ok("an overridden key takes the new value", out(envMerge).includes("B: 3"));
ok("a new key is added", out(envMerge).includes("C: 4"));
silent("environment is not appended", envMerge, "COMPOSE_MERGE_LISTS_ARE_APPENDED");

// --- a scalar is simply replaced -----------------------------------------

const scalar = previewComposeMerge(`services:
  web:
    image: myapp:1
    restart: "no"
---
services:
  web:
    image: myapp:2
`);
ok("the scalar is replaced", out(scalar).includes("image: myapp:2"));
ok("and untouched keys survive", out(scalar).includes("restart: no"));
ok("a plain replace is ok", scalar.verdict.ok);
silent("no appended lists", scalar, "COMPOSE_MERGE_LISTS_ARE_APPENDED");

// --- a service only in the override --------------------------------------

const newService = previewComposeMerge(`services:
  web:
    image: a
---
services:
  db:
    image: postgres
`);
ok("both services are present", newService.verdict.title === "2 services merged");
ok("the new one is included", out(newService).includes("postgres"));

// --- the duplicate host port that appending produces ---------------------

const dupePort = previewComposeMerge(`services:
  web:
    ports:
      - "8080:80"
---
services:
  web:
    ports:
      - "8080:3000"
`);
fires("a duplicated host port", dupePort, "COMPOSE_MERGE_DUPLICATE_PORT");
ok(
  "it says the error looks like something else holding the port",
  find(dupePort, "COMPOSE_MERGE_DUPLICATE_PORT")?.detail.includes("something else on the host") === true,
);
silent("distinct host ports", appended, "COMPOSE_MERGE_DUPLICATE_PORT");

// --- always present -------------------------------------------------------

fires("any merge", scalar, "COMPOSE_MERGE_RELATIVE_PATHS");
ok(
  "it says the FIRST file sets the project directory",
  find(scalar, "COMPOSE_MERGE_RELATIVE_PATHS")?.detail.includes("first -f") === true,
);
ok(
  "the fix names --project-directory",
  find(scalar, "COMPOSE_MERGE_RELATIVE_PATHS")?.fix.includes("--project-directory") === true,
);
fires("any merge", scalar, "COMPOSE_MERGE_ORDER_MATTERS");
ok(
  "it points at docker compose config",
  find(scalar, "COMPOSE_MERGE_ORDER_MATTERS")?.fix.includes("compose config") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} compose vars checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
