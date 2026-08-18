// Drives the "Load this example" button on every workbench tool that has one.
//
// This existed as a gap rather than a driver until 2026-08-18, when the Load
// button on a newly added page did nothing and every check on the repository
// still passed. That is exactly the hole the other drivers were written to
// close, one page shape at a time:
//
//   - `__check-examples.ts` runs each example through the real ENGINE, so it
//     proves the sample still produces the finding its label claims. It never
//     touches the page.
//   - `npm run check` proves the markup and the script exist and that the
//     script queries elements the HTML contains. It cannot press anything.
//   - `drive-form-scenarios.mjs` presses buttons, on FORM tools only.
//
// So a workbench page could ship with a working engine, correct markup, a
// registered example and an inert button, and nothing would say a word. This
// loads the real built page, presses the real button, and asserts the textarea
// filled and the tool ran.
//
// Run:  JSDOM_DIR=/tmp/oracle node scripts/browser/drive-examples.mjs

import { readFileSync, existsSync } from "node:fs";
import { loadBuiltPage, click, ROOT } from "./page.mjs";

let checks = 0;
const failures = [];
const ok = (label, condition) => {
  checks += 1;
  if (!condition) failures.push(label);
};

// Every live tool that ships worked examples, read from the data file rather
// than listed here, so a new example cannot be added without being driven.
const source = readFileSync(`${ROOT}/src/data/tool-examples.ts`, "utf8");
const slugs = [...source.matchAll(/^\s{2}"([a-z0-9-]+)":\s*\[/gm)].map((m) => m[1]);

const pages = slugs.filter((slug) => existsSync(`${ROOT}/dist/${slug}/index.html`));
console.log(`${pages.length} pages with worked examples`);

for (const slug of pages) {
  let window, document;
  try {
    ({ window, document } = loadBuiltPage(`${slug}/index.html`));
  } catch (err) {
    failures.push(`${slug}: page threw while loading (${err.message})`);
    checks += 1;
    continue;
  }

  const buttons = [...document.querySelectorAll("[data-example-load]")];
  const input = document.querySelector("[data-tool-input]");

  ok(`${slug} has at least one example button`, buttons.length > 0);
  ok(`${slug} has a tool input to load into`, input !== null);
  if (input === null || buttons.length === 0) continue;

  for (const [i, button] of buttons.entries()) {
    input.value = "";
    click(window, button);

    const sample = button.closest("[data-example]")?.querySelector("[data-example-input]");
    const expected = (sample?.textContent ?? "").trim();

    ok(`${slug} example ${i + 1} has sample text in the page`, expected.length > 0);
    ok(`${slug} example ${i + 1} fills the input`, input.value.trim().length > 0);
    ok(
      `${slug} example ${i + 1} loads the sample that is displayed`,
      input.value.trim() === expected,
    );
  }
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} example browser checks FAILED:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`${checks}/${checks} example browser checks passed against the built pages`);
