// Drive the theme toggle on the real built page in jsdom.
//
// jsdom does not resolve light-dark(), so this cannot assert final pixel
// colours. What it CAN prove is everything else, and everything else is where
// the bugs would be: that the inline replay script reads storage before paint,
// that the button flips the attribute, that the choice is written under exactly
// one key, that the icon rules select correctly in all four combinations, and
// that a storage failure does not break the click.

import { readFileSync, existsSync } from "node:fs";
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
const html = readFileSync(`${ROOT}/dist/index.html`, "utf8");

let checks = 0;
const failures = [];
const ok = (label, cond) => {
  checks += 1;
  if (!cond) failures.push(label);
};

/** Build a page with a given stored value and a given OS preference. */
const page = ({ stored = null, osDark = false, storageThrows = false } = {}) => {
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;

  const store = new Map();
  if (stored !== null) store.set("cot-theme", stored);
  const keysWritten = [];
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => {
        if (storageThrows) throw new Error("blocked");
        return store.has(k) ? store.get(k) : null;
      },
      setItem: (k, v) => {
        if (storageThrows) throw new Error("blocked");
        keysWritten.push(k);
        store.set(k, v);
      },
      removeItem: (k) => store.delete(k),
    },
  });

  window.matchMedia = (q) => ({
    matches: /prefers-color-scheme:\s*dark/.test(q) ? osDark : false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });

  // Run every script the page carries, in document order, the way a browser
  // would: the inline replay first, then the module scripts.
  const scripts = [...window.document.querySelectorAll("script")];
  for (const s of scripts) {
    if (s.src) continue;
    if (s.type && s.type !== "module") continue;
    try {
      window.eval(s.textContent);
    } catch (e) {
      if (!/is not defined|Cannot read/.test(e.message)) throw e;
    }
  }

  return { window, doc: window.document, store, keysWritten };
};

// --- the replay script, which decides what you see before first paint --------

{
  const { doc } = page({ stored: null, osDark: false });
  ok(
    "no stored choice leaves the attribute off, so CSS follows the system",
    !doc.documentElement.hasAttribute("data-theme"),
  );
}
{
  const { doc } = page({ stored: null, osDark: true });
  ok(
    "a dark system still leaves the attribute off, because CSS handles it",
    !doc.documentElement.hasAttribute("data-theme"),
  );
}
{
  const { doc } = page({ stored: "dark", osDark: false });
  ok("a stored dark choice is replayed", doc.documentElement.getAttribute("data-theme") === "dark");
}
{
  const { doc } = page({ stored: "light", osDark: true });
  ok(
    "a stored light choice overrides a dark system",
    doc.documentElement.getAttribute("data-theme") === "light",
  );
}
{
  const { doc } = page({ stored: "purple", osDark: false });
  ok(
    "a junk stored value is ignored rather than written to the attribute",
    !doc.documentElement.hasAttribute("data-theme"),
  );
}
{
  const { doc } = page({ storageThrows: true });
  ok(
    "storage throwing does not stop the page rendering",
    doc.querySelector("[data-theme-toggle]") !== null,
  );
}

// --- the button --------------------------------------------------------------

const click = (ctx) => {
  const b = ctx.doc.querySelector("[data-theme-toggle]");
  b.dispatchEvent(new ctx.window.MouseEvent("click", { bubbles: true }));
  return b;
};

{
  const ctx = page({ stored: null, osDark: false });
  ok("the toggle exists in the header", ctx.doc.querySelector("[data-theme-toggle]") !== null);
  const b = click(ctx);
  ok("clicking from a light system gives dark", ctx.doc.documentElement.getAttribute("data-theme") === "dark");
  ok("and stores it", ctx.store.get("cot-theme") === "dark");
  ok("under exactly one key", [...ctx.store.keys()].join() === "cot-theme");
  ok("and the label names the destination", /light/i.test(b.getAttribute("aria-label")));
}
{
  const ctx = page({ stored: null, osDark: true });
  click(ctx);
  ok(
    "clicking from a dark system gives light",
    ctx.doc.documentElement.getAttribute("data-theme") === "light",
  );
  ok("and stores that", ctx.store.get("cot-theme") === "light");
}
{
  const ctx = page({ stored: "dark", osDark: false });
  click(ctx);
  ok("clicking a stored dark returns to light", ctx.doc.documentElement.getAttribute("data-theme") === "light");
  click(ctx);
  ok("and back to dark", ctx.doc.documentElement.getAttribute("data-theme") === "dark");
  ok("still only one key", [...ctx.store.keys()].join() === "cot-theme");
}
{
  const ctx = page({ storageThrows: true });
  const b = click(ctx);
  ok(
    "a click still applies the theme when storage is blocked",
    ctx.doc.documentElement.getAttribute("data-theme") === "dark",
  );
  ok("and the label still updates", /light/i.test(b.getAttribute("aria-label")));
}

// --- the label before any click ---------------------------------------------

{
  const ctx = page({ stored: null, osDark: true });
  const b = ctx.doc.querySelector("[data-theme-toggle]");
  ok(
    "on a dark system the untouched button offers light",
    /light/i.test(b.getAttribute("aria-label")),
  );
}
{
  const ctx = page({ stored: null, osDark: false });
  const b = ctx.doc.querySelector("[data-theme-toggle]");
  ok(
    "on a light system the untouched button offers dark",
    /dark/i.test(b.getAttribute("aria-label")),
  );
}

// --- the icon rules, in all four combinations -------------------------------
//
// jsdom does not evaluate media queries in getComputedStyle, so the CSS text is
// checked directly. All four cases must be covered or one of them shows the
// wrong icon, which is the sort of thing nobody notices until it ships.

{
  // Both sources, inline AND linked, and that is the whole point of this block.
  //
  // It read only inline <style> until 2026-08-01, which was correct exactly as
  // long as `inlineStylesheets: "always"` was set in astro.config.mjs. When the
  // stylesheet was externalised, all nine assertions below failed at once and
  // named the theme as broken. It was not: every rule was present in the chunk,
  // byte for byte.
  //
  // This is the trap in src/lib/tools/README.md read backwards. That one is
  // "do not grep only the chunks, because Astro inlines small scripts". This is
  // "do not grep only the inline block, because Astro externalises big
  // stylesheets". The rule underneath both is the same: a shipped asset can live
  // in either place, and which one is a build setting, not a fact. Read both.
  //
  // A mass failure here is far more likely to mean this script went stale than
  // that nine CSS rules disappeared together. Check the chunk before believing it.
  const linked = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)]
    .map((m) => m[1])
    .concat(
      [...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*rel="stylesheet"/g)].map((m) => m[1]),
    );

  const external = [...new Set(linked)].map((href) => {
    const file = `${ROOT}/dist${href}`;
    if (!existsSync(file)) {
      ok(`linked stylesheet ${href} exists in dist`, false);
      return "";
    }
    return readFileSync(file, "utf8");
  });

  const inline = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const css = [...inline, ...external].join("\n");

  // If neither source yielded anything the nine checks below would all "pass"
  // as vacuous failures against an empty string, which is the confusing outcome
  // this block just spent a session diagnosing. Fail loudly instead.
  ok("found some CSS to check, inline or linked", css.trim().length > 0);

  ok("base rule: moon shows", /\.theme-icon-moon\{display:block\}/.test(css));
  ok("base rule: sun hides", /\.theme-icon-sun\{display:none\}/.test(css));
  ok(
    "dark system, not overridden: sun shows",
    /html:not\(\[data-theme=light\]\) \.theme-icon-sun\{display:block\}/.test(css),
  );
  ok(
    "dark system, not overridden: moon hides",
    /html:not\(\[data-theme=light\]\) \.theme-icon-moon\{display:none\}/.test(css),
  );
  ok(
    "explicit dark: sun shows",
    /html\[data-theme=dark\] \.theme-icon-sun\{display:block\}/.test(css),
  );
  ok(
    "explicit dark: moon hides",
    /html\[data-theme=dark\] \.theme-icon-moon\{display:none\}/.test(css),
  );
  ok("color-scheme default follows the system", /html\{[^}]*color-scheme:light dark/.test(css));
  ok("explicit light pins it", /html\[data-theme=light\]\{color-scheme:light\}/.test(css));
  ok("explicit dark pins it", /html\[data-theme=dark\]\{color-scheme:dark\}/.test(css));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} theme checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} theme checks passed against the built page`);
