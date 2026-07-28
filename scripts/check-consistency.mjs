// Structural checks the build cannot make, run from the repo root:
//
//   node scripts/check-consistency.mjs
//
// Four things nothing else enforces:
//
//   1. every live registry entry has a page and a built page, and no "soon" entry
//      is linked anywhere in the output
//   2. every module and harness has a row in the doc tables
//   3. no source file is invisible to grep, which would make every text sweep
//      report it clean without ever reading it
//   4. the harness glob is `__check*.ts`, not `__check-*.ts`; the hyphenated form
//      omits `__check.ts` itself, and a run-everything loop using it reported
//      twenty-seven passes while never building the oldest harness here
//
// Exits non-zero on any finding, so it can go in front of a commit.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...parts) => join(ROOT, ...parts);

let problems = 0;
const report = (label, list) => {
  if (list.length === 0) {
    console.log(`ok  ${label}: none`);
  } else {
    problems += list.length;
    console.log(`XX  ${label} (${list.length}): ${list.join(", ")}`);
  }
};

// --- 1. the registry against the pages and the build ------------------------

const registry = readFileSync(p("src/data/tools.ts"), "utf8");
const slugs = [...registry.matchAll(/slug:\s*"([^"]+)"/g)].map((m) => m[1]);

// The index, nav and footer all filter on `status === "live"`, so a "soon" entry
// is a listed-but-unlinked placeholder and is not expected to have a page.
const soon = [...registry.matchAll(/slug:\s*"([^"]+)"[\s\S]*?status:\s*"([a-z]+)"/g)]
  .filter((m) => m[2] !== "live")
  .map((m) => m[1]);
const live = slugs.filter((s) => !soon.includes(s));

const pages = readdirSync(p("src/pages"))
  .filter((f) => f.endsWith(".astro"))
  .map((f) => f.replace(/\.astro$/, ""));

/** Pages that are deliberately not tools. */
const NOT_TOOLS = new Set(["index", "about", "404", "blog", "sitemap"]);

const built = existsSync(p("dist"));
const html = (slug) => p("dist", slug, "index.html");

console.log(`registry: ${slugs.length} entries (${live.length} live, ${soon.length} soon)`);
console.log(`pages:    ${pages.length} files (${NOT_TOOLS.size} known non-tools)`);
console.log(built ? "dist:     present\n" : "dist:     absent, build checks skipped\n");

report("live entries with no page", live.filter((s) => !pages.includes(s)));
report("pages absent from the registry", pages.filter((f) => !NOT_TOOLS.has(f) && !slugs.includes(f)));
report("duplicate slugs", slugs.filter((s, i) => slugs.indexOf(s) !== i));

if (built) {
  report("live entries not in dist", live.filter((s) => !existsSync(html(s))));
  report("soon entries that built a page anyway", soon.filter((s) => existsSync(html(s))));

  // A "soon" slug appearing as an href means the status filter was bypassed
  // somewhere and the placeholder is a dead link.
  const pagesOnDisk = [p("dist/index.html")].concat(
    readdirSync(p("dist"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => html(d.name)),
  );
  report(
    "soon entries linked in the output",
    soon.filter((slug) =>
      pagesOnDisk.some((file) => existsSync(file) && readFileSync(file, "utf8").includes(`href="/${slug}/"`)),
    ),
  );
}

// --- 2. the doc tables against the filesystem -------------------------------

// `__check*`, not `__check-*`: see the note at the top of this file.
const sources = readdirSync(p("src/lib/tools")).filter((f) => f.endsWith(".ts"));
const harnesses = sources.filter((f) => f.startsWith("__check"));
const modules = sources.filter((f) => !f.startsWith("__check"));

const engineReadme = readFileSync(p("src/lib/tools/README.md"), "utf8");
const handoff = readFileSync(p("HANDOFF.md"), "utf8");

console.log(`\nmodules: ${modules.length}   harnesses: ${harnesses.length}\n`);

report("modules with no row in the engine README Layout table", modules.filter((m) => !engineReadme.includes(`\`${m}\``)));
report("harnesses missing from the engine README table", harnesses.filter((h) => !engineReadme.includes(`\`${h}\``)));
report("harnesses missing from the HANDOFF table", harnesses.filter((h) => !handoff.includes(`\`${h}\``)));

// --- 3. files a text sweep cannot read --------------------------------------

// One raw control character makes a file binary to grep, and grep then prints
// "Binary file ... matches" instead of the match, or nothing at all for -l style
// sweeps. Eight harness files each held a raw NUL as a hostile-input case, so
// every repo-wide sweep had been skipping them. Write those as \uXXXX escapes.
const unreadable = [];
for (const dir of ["src/lib/tools", "src/pages", "src/layouts", "src/components", "src/data"]) {
  if (!existsSync(p(dir))) continue;
  for (const file of readdirSync(p(dir))) {
    if (!/\.(ts|astro|md)$/.test(file)) continue;
    const bytes = readFileSync(p(dir, file));
    const raw = [...bytes].some((b) => b === 0 || (b < 9) || (b > 13 && b < 32));
    if (raw) unreadable.push(`${dir}/${file}`);
  }
}
report("source files a grep sweep cannot read", unreadable);

console.log(problems === 0 ? "\nall consistency checks pass" : `\n${problems} problem(s)`);
if (problems > 0) process.exitCode = 1;
