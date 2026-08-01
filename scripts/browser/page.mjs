// Load a real built page into jsdom and run the scripts it actually ships.
//
// Extracted on 2026-08-01, when a third driver was needed. drive-theme.mjs and
// drive-scenarios.mjs each carried their own copy of this bootstrap, and a third
// copy is where the copies start to differ: one of them would get a jsdom
// workaround the others lacked, and the difference would look like a real
// behavioural difference between pages.
//
// It runs the SHIPPED code. The chunks are real ES modules importing each other,
// so they cannot be eval'd directly; each entry's graph is bundled into one IIFE
// with the esbuild already in the repo, then evaluated with the page's globals.
// That means these drivers test the build output, not the TypeScript source, and
// a script Astro silently dropped shows up here as nothing happening.
//
// jsdom is deliberately NOT a dependency of the site. Install it in a scratch
// directory and point JSDOM_DIR at the directory holding its node_modules:
//
//   mkdir -p /tmp/oracle && cd /tmp/oracle && npm init -y && npm i jsdom
//   JSDOM_DIR=/tmp/oracle node scripts/browser/drive-form-scenarios.mjs
//
// See "Verification oracles" in src/lib/tools/README.md for why it lives outside.

import { readFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, ".browser-check-bundles");

// Resolution runs FROM the scratch directory, so the package entry is found the
// normal way rather than by guessing at a file path inside it.
const jsdomDir = process.env.JSDOM_DIR;
const resolveFrom = createRequire(
  jsdomDir ? pathToFileURL(jsdomDir + "/package.json").href : import.meta.url,
);
const { JSDOM } = await import(pathToFileURL(resolveFrom.resolve("jsdom")).href);

/**
 * Load `dist/<page>/index.html`, evaluate its module chunks, return the window.
 *
 * Throws rather than returning a half-built page: a chunk that throws leaves the
 * DOM in a state where every later assertion fails for the wrong reason, and the
 * first error is the only informative one.
 */
export function loadBuiltPage(pagePath) {
  mkdirSync(OUT, { recursive: true });
  const file = `${ROOT}/dist/${pagePath}`;
  const html = readFileSync(file, "utf8");

  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;

  // Not implemented in jsdom, and the loaders call it after filling a form.
  window.HTMLElement.prototype.scrollIntoView = function () {};

  const chunks = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map(
    (m) => m[1],
  );
  if (chunks.length === 0) {
    throw new Error(`${pagePath} ships no module scripts`);
  }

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
      throw new Error(`chunk ${src} threw: ${e.message}`);
    }
  }

  return { window, document: window.document, html };
}

/** Click something the way a reader does, so delegated handlers see it. */
export const click = (window, el) =>
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

/** The tally every driver keeps, so they all report in the same shape. */
export function tally() {
  let checks = 0;
  const failures = [];
  return {
    ok(label, condition) {
      checks += 1;
      if (!condition) failures.push(label);
    },
    done(what) {
      if (failures.length > 0) {
        console.error(`${failures.length} of ${checks} ${what} FAILED:`);
        for (const f of failures) console.error(`  - ${f}`);
        process.exit(1);
      }
      console.log(`${checks}/${checks} ${what} passed against the built page`);
    },
  };
}
