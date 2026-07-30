// Drive the real built page in jsdom and click every scenario button.
//
// The harness in the repo proves the evaluator's logic and the markup contract.
// It cannot prove that clicking "Load this" puts the right text in the right
// field, and that is the only thing the reader actually experiences. So this
// loads dist/iam-policy-evaluator/index.html, runs the shipped bundle against
// it, clicks each button and reads the form back.
//
// jsdom lives in a scratch directory and is not a dependency of the site.

import { readFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
// jsdom is deliberately NOT a dependency of this site. Install it in a scratch
// directory and point JSDOM_PATH at it:
//
//   mkdir -p /tmp/oracle && cd /tmp/oracle && npm init -y && npm i jsdom
//   JSDOM_DIR=/tmp/oracle node scripts/browser/drive-theme.mjs
//
// See "Verification oracles" in src/lib/tools/README.md for why it lives outside.
// JSDOM_DIR is the scratch directory that has jsdom installed, i.e. the one
// holding node_modules. Node resolution runs FROM there, so the package entry
// is found the normal way rather than by guessing a file inside it.
const jsdomDir = process.env.JSDOM_DIR;
const resolveFrom = createRequire(
  jsdomDir ? pathToFileURL(jsdomDir + "/package.json").href : import.meta.url,
);
const { JSDOM } = await import(pathToFileURL(resolveFrom.resolve("jsdom")).href);

import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, ".browser-check-bundles");
mkdirSync(OUT, { recursive: true });
const html = readFileSync(`${ROOT}/dist/iam-policy-evaluator/index.html`, "utf8");

const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
const { document } = window;

// scrollIntoView is not implemented in jsdom and the loader calls it.
window.HTMLElement.prototype.scrollIntoView = function () {};

// Load the page's own module chunks in order. They are ES modules, so pull the
// bodies in and evaluate them with the page's globals bound.
const chunks = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map(
  (m) => m[1],
);
if (chunks.length === 0) {
  console.error("FAIL: the page ships no module scripts");
  process.exit(1);
}

// window.window, window.document and window.self already exist inside jsdom.
// Nothing needs binding; the chunks run with the window as their global.

// The chunks are real ES modules importing each other, so they cannot simply be
// eval'd. Bundle each entry's graph into one IIFE first, using the esbuild the
// repo already has. This runs the SHIPPED code, not the TypeScript source.
for (const src of chunks) {
  const out = `${OUT}/bundle-${src.split("/").pop()}`;
  execFileSync(
    process.execPath,
    [
      `${ROOT}/node_modules/esbuild/bin/esbuild`,
      `${ROOT}/dist${src}`,
      "--bundle",
      "--format=iife",
      `--outfile=${out}`,
      "--log-level=error",
    ],
    { cwd: ROOT, stdio: "pipe" },
  );
  try {
    window.eval(readFileSync(out, "utf8"));
  } catch (e) {
    console.error(`FAIL: chunk ${src} threw: ${e.message}`);
    process.exit(1);
  }
}

let checks = 0;
const failures = [];
const ok = (label, cond) => {
  checks += 1;
  if (!cond) failures.push(label);
};

const q = (sel) => document.querySelector(sel);
const cards = [...document.querySelectorAll("[data-scenario]")];
ok("the page renders scenario cards", cards.length === 6);

const KINDS = ["identity", "resource", "scp", "boundary"];

for (const [i, card] of cards.entries()) {
  const label = card.querySelector("h3")?.textContent?.trim() ?? `card ${i + 1}`;
  const button = card.querySelector("[data-scenario-load]");
  ok(`${label} has a load button`, button !== null);
  if (button === null) continue;

  button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  const want = (name) =>
    card.querySelector(`[data-scenario-field="${name}"]`)?.textContent?.trim() ?? "";

  ok(`${label}: action loaded`, q("[data-eval-action]").value === want("action"));
  ok(`${label}: resource loaded`, q("[data-eval-resource]").value === want("resource"));
  ok(`${label}: principal loaded`, q("[data-eval-principal]").value === want("principal"));

  const sameWanted =
    card.querySelector('[data-scenario-field="same-account"]')?.getAttribute("data-value") !==
    "false";
  ok(`${label}: same-account loaded`, q("[data-eval-same-account]").checked === sameWanted);

  for (const kind of KINDS) {
    const sample = card.querySelector(`[data-scenario-policy="${kind}"]`);
    const area = q(`[data-eval-policy="${kind}"]`);
    const expected = sample?.textContent ?? "";
    ok(
      `${label}: ${kind} policy ${sample === null ? "cleared" : "loaded"}`,
      area.value === expected,
    );
  }

  // The verdict the page actually rendered, which is the thing a reader sees.
  const verdict = q("[data-eval-verdict]")?.textContent ?? "";
  ok(`${label}: a verdict was rendered`, verdict.trim().length > 0);

  const expectedOutcome = card.querySelector("span.rounded-lg")?.textContent?.trim() ?? "";
  const headline = verdict.trim().split("\n")[0] ?? "";
  const agrees =
    (expectedOutcome === "Denied" && /denied/i.test(verdict)) ||
    (expectedOutcome === "Allowed" && /^allowed/i.test(headline.trim())) ||
    (expectedOutcome === "Conditional" && /only if the condition/i.test(verdict));
  ok(
    `${label}: rendered verdict agrees with the card's "${expectedOutcome}" badge (got: ${headline.trim().slice(0, 60)})`,
    agrees,
  );
}

// A scenario with no SCP, loaded after one with an SCP, must clear it. That is
// the bug the loader's clear-all pass exists to prevent, so drive it directly.
{
  const withScp = cards.find((c) => c.querySelector('[data-scenario-policy="scp"]'));
  const withoutScp = cards.find((c) => !c.querySelector('[data-scenario-policy="scp"]'));
  withScp.querySelector("[data-scenario-load]").dispatchEvent(
    new window.MouseEvent("click", { bubbles: true }),
  );
  ok("an SCP scenario fills the SCP field", q('[data-eval-policy="scp"]').value.length > 0);
  withoutScp.querySelector("[data-scenario-load]").dispatchEvent(
    new window.MouseEvent("click", { bubbles: true }),
  );
  ok(
    "a scenario without an SCP clears the previous one",
    q('[data-eval-policy="scp"]').value === "",
  );
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} browser checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} browser checks passed against the built page`);
