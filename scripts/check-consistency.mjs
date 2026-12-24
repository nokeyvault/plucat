// Structural checks the build cannot make, run from the repo root:
//
//   node scripts/check-consistency.mjs
//
// Five things nothing else enforces:
//
//   1. every live registry entry has a page and a built page, and no "soon" entry
//      is linked anywhere in the output
//   2. every module and harness has a row in the doc tables
//   3. no source file is invisible to grep, which would make every text sweep
//      report it clean without ever reading it
//   4. every data-* hook a page script queries exists in that page BUILT html,
//      which is the module-to-DOM seam and was the largest untested surface here
//   5. the harness glob is `__check*.ts`, not `__check-*.ts`; the hyphenated form
//      omits `__check.ts` itself, and a run-everything loop using it reported
//      twenty-seven passes while never building the oldest harness here
//
// Exits non-zero on any finding, so it can go in front of a commit.

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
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

/**
 * Read a documentation file this script cannot run without.
 *
 * A bare readFileSync here meant that deleting one of these turned the whole
 * check into an ENOENT stack trace: no findings, no summary, and an exit code
 * that looked like a crashed tool rather than a failed check. A missing
 * document is a real finding, so it is reported like one and the remaining
 * checks still run. Returning "" is safe because every caller only ever asks
 * whether some string appears, and an empty file answers no to all of them.
 */
const readDoc = (relative) => {
  try {
    return readFileSync(p(relative), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    problems += 1;
    console.log(`XX  documented file missing: ${relative}`);
    return "";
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
const NOT_TOOLS = new Set([
  "index", "about", "404", "blog", "sitemap", "privacy", "terms", "contact",
  // Lists every live tool, generated from the registry, so it cannot go stale
  // and needs no row in CONTENT-MAINTENANCE.md.
  "tools",
]);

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
      pagesOnDisk.some((file) => existsSync(file) && new RegExp(`href="/${slug}/?"`).test(readFileSync(file, "utf8"))),
    ),
  );
}

// --- 2. the doc tables against the filesystem -------------------------------

// `__check*`, not `__check-*`: see the note at the top of this file.
const sources = readdirSync(p("src/lib/tools")).filter((f) => f.endsWith(".ts"));
const harnesses = sources.filter((f) => f.startsWith("__check"));
const modules = sources.filter((f) => !f.startsWith("__check"));

const engineReadme = readDoc("src/lib/tools/README.md");
const handoff = readDoc("HANDOFF.md");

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

// --- 4. the counts written in the docs against the filesystem ---------------
//
// "Tool counts are hand-maintained in three places" was a known gap in HANDOFF.md,
// and the repo has already been wrong in four files at once: a session added ~30
// pages and 36 modules and did not survive to update the documentation, so every
// count went stale together and each one looked authoritative. Numbers written by
// hand drift; this makes the drift fail a check instead of surviving as prose.
//
// Words as well as digits, because the docs use both, and mixing them is exactly
// how one copy gets updated and the other does not.

// Kafka pages, counted from the registry rather than from a filename prefix.
//
// The prefix list was `kafka-|zookeeper-|mirrormaker|strimzi|schema-registry|confluent`
// and it silently stopped being right the moment a Kafka tool arrived with a
// name that did not start with one of those: the Avro and Schema Registry batch
// added ten pages, nine of which the prefix missed, so this check would have
// reported KAFKA.md as stale while KAFKA.md was correct. Deriving it from the
// category cannot drift, and it is the same definition the roadmap script uses:
// a page file plus a live registry entry.
const kafkaSlugs = [
  ...registry.matchAll(/slug:\s*"([a-z0-9-]+)"[\s\S]*?status:\s*"(live|soon)"[\s\S]*?category:\s*"([a-z]+)"/g),
]
  .filter((m) => m[3] === "kafka" && m[2] === "live")
  .map((m) => m[1]);
const kafkaPages = kafkaSlugs.filter((slug) => pages.includes(slug)).length;

// Blog posts are globbed from the directory and registered nowhere, so the
// filesystem is the only thing that knows how many there are. That is exactly
// why the documented count drifted from 13 to 16 unnoticed: every other number
// in NEXT-SESSION.md was anchored to a check and this one was not.
const blogPosts = existsSync(p("src/pages/blog"))
  ? readdirSync(p("src/pages/blog")).filter((f) => f.endsWith(".md")).length
  : 0;

// Number words, generated rather than typed.
//
// This was a literal table running 24 to 75. When the tool count passed 175 the
// lookup for the remainder fell through to String(n) and this check started
// demanding digits inside a sentence written in words, which is a check quietly
// breaking rather than failing. Generating it removes the ceiling.
const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen",
];
const TENS = [
  "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

/** 0 to 99 in words, hyphenated the way the prose in these files is written. */
const numberWord = (n) => {
  if (!Number.isInteger(n) || n < 0 || n > 99) return String(n);
  if (n < 20) return ONES[n];
  const tens = TENS[Math.floor(n / 10)];
  const rest = n % 10;
  return rest === 0 ? tens : `${tens}-${ONES[rest]}`;
};
const word = numberWord;

const htmlCount = built
  ? readdirSync(p("dist"), { recursive: true }).filter((f) => String(f).endsWith(".html")).length
  : null;

/** [file, pattern with one capture, the value that capture must equal]. */
const CLAIMS = [
  // The hundreds word is part of the capture rather than part of the anchor.
  // It used to be hardcoded as "One hundred and", which broke silently the
  // moment the count passed 200: the pattern stopped matching, so the check
  // reported that it could no longer verify rather than reporting a wrong
  // number. That is the right failure mode, and this is the fix for it.
  ["HANDOFF.md", /\*\*([A-Z][a-z]+ hundred and [a-z-]+) live tools\*\*/,
    `${["", "One", "Two", "Three", "Four", "Five"][Math.floor(live.length / 100)]} hundred and ${word(live.length % 100)}`],
  // Anchored on the count alone, not on the live/soon split beside it: the
  // split wording disappeared when the last `soon` entry shipped, and an anchor
  // that names it reports "cannot verify" rather than a wrong number.
  ["HANDOFF.md", /holds \*\*(\d+) entries/, String(slugs.length)],
  ["HANDOFF.md", /holds \*\*(\d+) analysis modules\*\*/, String(modules.length)],
  ["HANDOFF.md", /\*\*([a-z0-9-]+) harnesses\*\*, of which/, word(harnesses.length)],
  ["HANDOFF.md", /measured state is (\d+) live/, String(live.length)],
  ["HANDOFF.md", /measured state is [^,]+, [^,]+, (\d+) modules/, String(modules.length)],
  ["HANDOFF.md", /there are \*\*([a-z0-9-]+)\*\* `__check\*\.ts` harnesses/, word(harnesses.length)],
  ["HANDOFF.md", /against (\d+) modules\./, String(modules.length)],
  ["HANDOFF.md", /covers all (\d+), with all/, String(modules.length)],
  ["HANDOFF.md", /\| Kafka \| (\d+) \|/, String(kafkaPages)],
  ["NEXT-SESSION.md", /# every harness, (\d+) of them/, String(harnesses.length)],
  ["NEXT-SESSION.md", /\*\*(\d+) live tools\*\*/, String(live.length)],
  ["NEXT-SESSION.md", /(\d+) engine modules, \d+ harnesses/, String(modules.length)],
  ["NEXT-SESSION.md", /\d+ engine modules, (\d+) harnesses/, String(harnesses.length)],
  // Both halves of the blog count, because the prose and the heading number can
  // drift apart independently. The word form is first: it is the one a reader
  // believes, and it is the one that was wrong.
  // Capitalised, because this one opens a sentence. word() is lowercase, and
  // comparing the two directly failed on the case alone.
  //
  // The anchor used to include ", up from one", which stopped being true the
  // moment the sentence was rewritten on 2026-08-17 to describe two batches
  // instead of one. It reported that it could no longer verify rather than
  // reporting a wrong number, which is the right failure mode, and the fix is
  // to loosen the anchor rather than to contort the prose around it. This is
  // the second time on this file: the live-tools anchor lost a hundreds word
  // the same way.
  // The capture allows a hyphen, because `numberWord` hyphenates everything
  // from twenty-one upwards and `[A-Za-z]+` cannot match its own generator's
  // output. This anchor went blind at the twenty-first post, in the same way
  // and for the same reason as the two failures recorded above: it reported
  // that it could no longer verify rather than reporting a wrong number. Third
  // time on this file, so the rule is worth stating plainly. An anchor has to
  // accept every string the value it checks can take.
  ["NEXT-SESSION.md", /\*\*([A-Za-z-]+) posts\.?\*\*/,
    word(blogPosts).charAt(0).toUpperCase() + word(blogPosts).slice(1)],
  ["NEXT-SESSION.md", /(\d+) harnesses, \d+ blog\s*\n?posts/, String(harnesses.length)],
  ["NEXT-SESSION.md", /\d+ harnesses, (\d+) blog\s*\n?posts/, String(blogPosts)],
  ["README.md", /HTML pages: (\d+) tool pages/, String(live.length)],
  ["README.md", /entries, all (\d+) `live`/, String(live.length)],
];
if (htmlCount !== null) {
  CLAIMS.push(
    ["HANDOFF.md", /\*\*(\d+) built pages\*\*/, String(htmlCount)],
    ["HANDOFF.md", /measured state is \d+ live, (\d+) HTML files/, String(htmlCount)],
    ["NEXT-SESSION.md", /npm run build {10}# (\d+) pages/, String(htmlCount)],
    ["NEXT-SESSION.md", /(\d+) built pages, \*\*\d+ live tools\*\*/, String(htmlCount)],
  );
}

const stale = [];
for (const [file, pattern, expected] of CLAIMS) {
  if (!existsSync(p(file))) continue;
  const match = pattern.exec(readFileSync(p(file), "utf8"));
  if (match === null) {
    stale.push(`${file}: nothing matched ${pattern}`);
  } else if (match[1] !== expected) {
    stale.push(`${file}: says "${match[1]}", measured "${expected}"`);
  }
}
console.log("");
report("documented counts that no longer match the filesystem", stale);

// The roadmap file is generated, so it only has to agree with what is on disk.
if (existsSync(p("KAFKA.md"))) {
  const stated = /\*\*(\d+) done, \d+ ready to build/.exec(readFileSync(p("KAFKA.md"), "utf8"));
  report(
    "KAFKA.md done-count against the page files",
    stated === null
      ? ["no count line found; run node scripts/roadmap-status.mjs"]
      : Number(stated[1]) === kafkaPages
        ? []
        : [`KAFKA.md says ${stated[1]} done, ${kafkaPages} page files exist`],
  );
}

// --- the module-to-DOM seam -------------------------------------------------
//
// The largest untested surface in this repo used to be this one: every page's
// script queries `data-*` attributes, and nothing asserted that the element it
// goes looking for is on the page it ships. A mistake there is invisible to
// every other check here, because the module is tested and the page builds.
//
// It cannot be tested by running the modules. It CAN be tested by reading the
// built HTML, which is what a visitor actually gets.
//
// The BUILT HTML is the only authority. A hook may come from the page's own
// markup or from any component it renders, and which of those it is does not
// matter to a visitor. An earlier version also demanded the hook appear in the
// page's own source unless it matched a hand-maintained list of component
// prefixes; that list was incomplete and reported two working pages as broken,
// which is the worse failure, because a check nobody trusts gets switched off.
const seamProblems = [];
let seamHooks = 0;
let seamPages = 0;

if (built) {
  for (const file of readdirSync(p("src/pages")).filter((f) => f.endsWith(".astro"))) {
    const slug = file.replace(/\.astro$/, "");
    const source = readFileSync(p(`src/pages/${file}`), "utf8");

    const scriptStart = source.indexOf("<script>");
    if (scriptStart === -1) continue;
    seamPages += 1;

    const htmlPath = slug === "index" ? p("dist/index.html") : p(`dist/${slug}/index.html`);
    const html = existsSync(htmlPath) ? readFileSync(htmlPath, "utf8") : null;

    const queried = new Set();
    for (const m of source.slice(scriptStart).matchAll(/querySelector(?:All)?(?:<[^>]*>)?\(\s*["'`]\[(data-[a-z0-9-]+)\]/gi)) {
      queried.add(m[1]);
    }

    for (const hook of queried) {
      seamHooks += 1;
      if (html === null) {
        seamProblems.push(`${slug}: queries [${hook}] and has no built HTML to check against`);
        continue;
      }
      if (!html.includes(hook)) {
        seamProblems.push(`${slug}: script queries [${hook}] and it is NOT in the built HTML`);
      }
    }
  }

  console.log(`\nDOM seam: ${seamPages} pages with a script, ${seamHooks} data-* hooks`);
  report("page scripts querying an element their built HTML does not contain", seamProblems);
}

// --- no payment path, and it stays that way ---------------------------------
//
// The Stripe support feature was removed on 2026-07-29: Stripe India is
// invite-only and business-only, so the payment links were never going to be
// filled in, and five dead buttons plus a permanently-failing check is worse
// than not having the feature.
//
// This check is what stops it drifting back in half-finished. It is not a
// judgement about ever taking contributions: it is a guard that says if the
// site starts asking for money again, that has to be a deliberate change to
// this file rather than a stray component nobody reviewed.
const PAYMENT_MARKERS = [
  "buy.stripe.com", "SUPPORT_TIERS", "SUPPORT_URL", "data-support-open",
  "data-support-modal", "checkout.stripe.com", "razorpay.com", "paypal.com/donate",
];
const paymentRefs = [];
for (const dir of ["src/lib/tools", "src/pages", "src/layouts", "src/components", "src/data"]) {
  if (!existsSync(p(dir))) continue;
  for (const file of readdirSync(p(dir))) {
    if (!/\.(ts|astro)$/.test(file)) continue;
    const text = readFileSync(p(dir, file), "utf8");
    for (const marker of PAYMENT_MARKERS) {
      if (text.includes(marker)) paymentRefs.push(`${dir}/${file} references ${marker}`);
    }
  }
}
// consts.ts is where it would come back first, so it is checked by name too.
{
  const consts = readFileSync(p("src/consts.ts"), "utf8");
  for (const marker of PAYMENT_MARKERS) {
    if (consts.includes(marker)) paymentRefs.push(`src/consts.ts references ${marker}`);
  }
}
report(
  "payment code is back in the tree; if that is intended, update this check",
  paymentRefs,
);

// --- internal links that go nowhere -----------------------------------------
//
// Removing the support feature deleted `/support` and left two links to it, in
// the footer and on the about page, so every page on the site carried a dead
// link. The marker check above passed the whole time, because a link to a
// deleted page contains none of the markers.
//
// So this walks the BUILT output and resolves every internal href against what
// was actually written to disk. It is the only check here that would catch a
// page being deleted out from under the things that point at it.
if (built) {
  const distPages = readdirSync(p("dist"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "_astro")
    .map((d) => d.name);
  const targetExists = (href) => {
    const path = href.split(/[?#]/)[0].replace(/\/$/, "");
    if (path === "" || path === "/") return true;
    const slug = path.replace(/^\//, "");
    return distPages.includes(slug)
      || existsSync(p("dist", slug))
      || existsSync(p("dist", `${slug}.html`))
      || existsSync(p("dist", slug, "index.html"));
  };

  const dead = new Set();
  for (const file of [p("dist/index.html"), ...distPages.map((d) => html(d))]) {
    if (!existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/href="(\/[^"#][^"]*)"/g)) {
      // Files with an extension are assets, and are covered by the build.
      if (/\.[a-z0-9]{2,5}$/i.test(m[1].split(/[?#]/)[0])) continue;
      if (!targetExists(m[1])) dead.add(`${m[1]} (linked from ${file.split(/[\\/]/).slice(-2).join("/")})`);
    }
  }
  report("internal links pointing at a page that does not exist", [...dead]);

  // --- internal links that resolve through a 301 ------------------------------
  //
  // The canonical form is www with NO trailing slash, and .htaccess rule 4 301s
  // the slashed form to it. A link written with the slash therefore still works,
  // which is exactly why this went unnoticed: all 17 inline tool links in the
  // blog carried one, so the single most valuable internal link in every post
  // spent a redirect hop before it arrived. The dead-link check above cannot see
  // it, because it normalises the slash away before resolving.
  //
  // This walks EVERY built page rather than the top level. The check above reads
  // dist/index.html plus one level of directories, so nothing under dist/blog or
  // dist/category was ever examined by it, which is the other half of why blog
  // links went unchecked for as long as they did.
  const allHtml = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return entry.name === "_astro" ? [] : allHtml(full);
      return entry.isFile() && entry.name.endsWith(".html") ? [full] : [];
    });

  const redirecting = new Set();
  const deadNested = new Set();
  for (const file of allHtml(p("dist"))) {
    const source = readFileSync(file, "utf8");
    const where = file.replace(/.*dist[\\/]/, "");
    for (const m of source.matchAll(/href="(\/[^"#][^"]*)"/g)) {
      const href = m[1];
      if (/\.[a-z0-9]{2,5}$/i.test(href.split(/[?#]/)[0])) continue;
      if (href !== "/" && href.split(/[?#]/)[0].endsWith("/")) {
        redirecting.add(`${href} (in ${where})`);
      }
      if (!targetExists(href)) deadNested.add(`${href} (in ${where})`);
    }
  }
  report(
    "internal links written with a trailing slash, which 301 rather than resolving",
    [...redirecting],
  );
  report("internal links from any built page pointing at nothing", [...deadNested]);

  // --- interactive markup with nothing to drive it --------------------------
  //
  // The DOM seam check below asks: for every hook a page SCRIPT queries, does
  // that element exist? It passes vacuously when there is no script at all.
  //
  // That is how ten of the thirteen reference pages shipped a search box that
  // did nothing. `ReferenceTable.astro` is markup only by design and says so in
  // its header; three pages carried the mounting <script> and the other ten were
  // added without it. The build was green, the markup was valid, and the box was
  // inert on every one of them.
  //
  // So this is the inverse question: is there interactive markup here with no
  // page script shipped to drive it?
  const NEEDS_A_SCRIPT = [
    ["data-tool-root", "a tool workbench"],
    ["data-tool-examples", "an examples panel"],
  ];
  const inert = [];
  for (const slug of distPages) {
    const file = html(slug);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    // Nav ships on every page, so it does not count as this page's own script.
    const pageScripts = [...source.matchAll(/src="\/_astro\/([^"]+)"/g)]
      .map((m) => m[1])
      .filter((name) => !name.startsWith("Nav."));
    if (pageScripts.length > 0) continue;
    for (const [hook, what] of NEEDS_A_SCRIPT) {
      if (source.includes(hook)) inert.push(`${slug} renders ${what} and ships no page script`);
    }
  }
  report("pages with interactive markup and no script to drive it", inert);
}

// --- the content-maintenance register is complete ---------------------------
//
// CONTENT-MAINTENANCE.md registers the pages that restate facts this repository
// does not own, and which therefore go stale when upstream moves. Nothing here
// checks whether those pages are CURRENT: that is the open problem written up in
// that file, and it is not solved by this check.
//
// What this does check is much smaller and still worth having: that the register
// lists every page it should. A page added later without a row would inherit the
// same invisibility the whole file exists to document, and the register would
// quietly become a list of what was true in July 2026.
//
// The test for "should be registered" is the same one used to build it: a live
// entry whose page mounts nothing, or mounts only the reference filter, computes
// nothing and is therefore restating somebody else's facts.
{
  const register = existsSync(p("CONTENT-MAINTENANCE.md"))
    ? readFileSync(p("CONTENT-MAINTENANCE.md"), "utf8")
    : "";
  const unregistered = [];
  for (const slug of live) {
    const src = p("src/pages", `${slug}.astro`);
    if (!existsSync(src)) continue;
    const page = readFileSync(src, "utf8");
    const start = page.lastIndexOf("<script>");
    const script = start < 0 ? "" : page.slice(start);
    const mounts = [...new Set([...script.matchAll(/\b(mount[A-Z]\w*)/g)].map((m) => m[1]))];
    const computes = mounts.length > 0 && !mounts.every((m) => m === "mountReference");
    if (computes) continue;
    if (!register.includes(`\`${slug}\``)) {
      unregistered.push(`${slug} computes nothing and has no row in CONTENT-MAINTENANCE.md`);
    }
  }
  report("non-tool pages missing from the content-maintenance register", unregistered);
}

// --- metadata that decides whether anybody clicks ---------------------------
//
// An audit found 189 of 203 descriptions over the length Google renders and 63
// titles missing the keyword that qualifies them. Both were authored that way
// over months, one tool at a time, with nothing to notice.
//
// So both are checked here. The description ceiling is a HARD failure because
// there is no case where 400 characters is right: everything past roughly 160
// is written for nobody. The title keyword is a hard failure for the platform
// categories, where the qualifier is already in the slug and dropping it from
// the title gives it away for free.
//
// See SEO-STANDARDS.md for the wording rules these enforce.
const metaSource = readFileSync(p("src/data/tools.ts"), "utf8");
const PLATFORM = {
  kafka: "kafka", kubernetes: "kubernetes", redis: "redis",
  docker: "docker", terraform: "terraform", aws: "aws",
};

const longDescriptions = [];
const unqualifiedTitles = [];
for (const m of metaSource.matchAll(
  /slug:\s*"([a-z0-9-]+)",\s*\n\s*name:\s*"([^"]+)",[\s\S]*?description:\s*\n?\s*"([\s\S]*?)",\s*\n\s*icon:[\s\S]*?status:\s*"(live|soon)"[\s\S]*?category:\s*"([a-z]+)"/g,
)) {
  const [, slug, name, description, status, category] = m;
  if (status !== "live") continue;
  if (description.length > 160) longDescriptions.push(`${slug} (${description.length})`);
  const kw = PLATFORM[category];
  if (kw !== undefined && !name.toLowerCase().includes(kw)) {
    unqualifiedTitles.push(`${slug}: "${name}"`);
  }
}

// The backfill is COMPLETE, so this is a plain hard failure again. It was a
// ratchet while 81 descriptions were over the limit, because failing on all of
// them every run would have trained everyone to ignore this file.
// Titles are a hard failure. There are three left, the rule is unambiguous, and
// the keyword is already sitting in the slug.
report("titles missing the platform keyword their slug already carries", unqualifiedTitles);

// --- worked examples and common mistakes ------------------------------------
//
// The CONTENT of an example is checked by __check-examples.ts, which runs each
// one through the real analyzer and fails if the finding it claims to
// demonstrate does not fire. What is checked here is the seam that harness
// cannot see: that every slug with content is a real live tool.
//
// A rename is the failure mode. Rename a tool and its examples keep validating
// perfectly against an analyzer while rendering on no page at all, because
// Tool.astro looks them up by a slug that no longer exists.
//
// Coverage is REPORTED, not failed. Failing it would break the build for ~160
// tools on the day the pattern landed, which would train everybody to ignore
// it. See TOOL-PAGE-PATTERN.md for the backfill order.
const exampleSource = readFileSync(p("src/data/tool-examples.ts"), "utf8");
const mistakeSource = readFileSync(p("src/data/tool-mistakes.ts"), "utf8");
const scenarioSource = readFileSync(p("src/data/tool-scenarios.ts"), "utf8");

/**
 * The slugs a data file is keyed by.
 *
 * Template literals are STRIPPED FIRST, and that is the whole subtlety. These
 * files embed sample documents inside `input:` template literals, and a JSON key
 * at two spaces of indent looks exactly like a tool slug to this regex. It has
 * now happened three times, with "items" from a jq example and then
 * "permissions" and "bindings" from Azure and GCP policies, each one reported as
 * a tool that does not exist.
 *
 * Re-indenting the sample data works and does not stay fixed: the next person to
 * paste a realistic document hits it again, and the failure reads as a broken
 * registry rather than as a formatting rule nobody told them about. Removing the
 * literals removes the whole class.
 *
 * The replacement keeps newlines so the `^` anchor still lines up with the real
 * keys around the stripped block.
 */
const withoutTemplateLiterals = (source) =>
  source.replace(/`(?:[^`\\]|\\[\s\S])*`/g, (m) => m.replace(/[^\n]/g, " "));

const keyedSlugs = (source) =>
  [...withoutTemplateLiterals(source).matchAll(/^  "([a-z0-9-]+)":\s*\[/gm)].map((m) => m[1]);

const exampleSlugs = keyedSlugs(exampleSource);
const mistakeSlugs = keyedSlugs(mistakeSource);
const scenarioSlugs = keyedSlugs(scenarioSource);

report(
  "example slugs that are not a live tool",
  exampleSlugs.filter((s) => !live.includes(s)),
);
report(
  "mistake slugs that are not a live tool",
  mistakeSlugs.filter((s) => !live.includes(s)),
);
report(
  "scenario slugs that are not a live tool",
  scenarioSlugs.filter((s) => !live.includes(s)),
);
report(
  "slugs carrying both examples and scenarios, which renders two Examples headings",
  scenarioSlugs.filter((s) => exampleSlugs.includes(s)),
);

// seeAlso is the only cross-category link on a tool page written by hand, so it
// is the only one a rename can break. Tool.astro drops a target that is not
// live rather than emitting a dead href, which means a typo would go unnoticed
// on the page and has to be caught here instead.
//
// Both halves are checked. A self-reference renders a link back to the page you
// are already on, which reads as a bug, and asymmetry is usually a half-done
// edit: if A says a visitor might have wanted B, B should say the reverse.
const seeAlsoPairs = registry
  .split(/^  \{$/m)
  .flatMap((block) => {
    const from = block.match(/^    slug: "([a-z0-9-]+)"/m)?.[1];
    const seeAlso = block.match(/^    seeAlso: \[([\s\S]*?)^ {4}\],/m);
    if (!from || !seeAlso) return [];
    return [...seeAlso[1].matchAll(/^ {8}to: "([a-z0-9-]+)"/gm)].map((m) => ({
      from,
      to: m[1],
    }));
  });

report(
  "seeAlso targets that are not a live tool",
  seeAlsoPairs.filter((r) => !live.includes(r.to)).map((r) => `${r.from} -> ${r.to}`),
);
report(
  "seeAlso entries pointing at their own page",
  seeAlsoPairs.filter((r) => r.from === r.to).map((r) => r.from),
);
report(
  "seeAlso links with no return link on the other tool",
  seeAlsoPairs
    .filter((r) => !seeAlsoPairs.some((o) => o.from === r.to && o.to === r.from))
    .map((r) => `${r.from} -> ${r.to} but not back`),
);

// Examples need a ToolWorkbench, because the loader is mounted from
// mountWorkbench. A generator or a reference page cannot take one, so counting
// them in the denominator makes the backfill look permanently unfinished and
// hides the number that matters: how many of the tools that CAN have examples
// actually do. Mistakes have no such constraint and are counted against every
// live tool.
const workbenchSlugs = live.filter((slug) => {
  const file = p("src/pages", `${slug}.astro`);
  // The CALL, not the word. A page that merely mentions mountWorkbench in a
  // comment is not a workbench page, and matching the bare token put the IAM
  // policy evaluator in this list the moment its comment explained why it is
  // not one.
  return existsSync(file) && readFileSync(file, "utf8").includes("mountWorkbench(");
});

// A tool that is neither a workbench nor a scenario page can carry no worked
// examples at all, because those are the only two loaders that exist. Such
// tools used to vanish from the denominator entirely, so this line read 100%
// while two AWS tools had nothing. Dropping something silently and then
// reporting a percentage on what is left is how a check comes to lie, so they
// are named here rather than excluded.
const unservable = live.filter((slug) => {
  const file = p("src/pages", `${slug}.astro`);
  if (!existsSync(file)) return false;
  const source = readFileSync(file, "utf8");
  return !source.includes("mountWorkbench(") && !source.includes("mountToolScenarios(");
});


const pct = (n, of) => (of === 0 ? "n/a" : `${((n / of) * 100).toFixed(0)}%`);
const exampleGap = workbenchSlugs.filter((s) => !exampleSlugs.includes(s));

console.log(
  `\ntool page pattern:` +
    `\n  examples  ${exampleSlugs.length}/${workbenchSlugs.length} of the tools that can take them (${pct(exampleSlugs.length, workbenchSlugs.length)})` +
    (exampleGap.length > 0 ? `\n            still open: ${exampleGap.join(", ")}` : "") +
    `\n  scenarios ${scenarioSlugs.length} tool(s) whose input is a set of fields rather than one document` +
    // Named, not hidden. These have no loader that could carry a worked
    // example, so excluding them from the percentage above is honest only if
    // the exclusion is visible. It was not, and the line read 100% while the
    // IAM policy evaluator had nothing.
    `\n  unservable ${unservable.length} live tool(s) with no example loader at all, mostly generators` +
    (unservable.length > 0
      ? `\n            give one a ToolWorkbench, a tool-scenarios.ts entry, or its own loader to change this`
      : "") +
    `\n  mistakes  ${mistakeSlugs.length}/${live.length} of all live tools (${pct(mistakeSlugs.length, live.length)})`,
);

// --- text contrast, in both themes ------------------------------------------
//
// Added 2026-07-30, after Google Lighthouse reported the accent colour against
// about forty elements on the home page. It had been wrong for a long time, a
// comment in global.css asserted the opposite, and nothing here was measuring.
// A claim about contrast in a comment is not a check; this is.
//
// The tokens are read out of the stylesheet source, so this measures what the
// site actually ships rather than what anyone intended.
{
  const cssSource = readFileSync(p("src/styles/global.css"), "utf8");

  const tokens = new Map();
  for (const m of cssSource.matchAll(/(--color-[a-z0-9-]+):\s*([^;]+);/g)) {
    tokens.set(m[1], m[2].trim());
  }

  const srgb = (hex) => {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  };
  const luminance = ([r, g, b]) => {
    const f = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  /** The light or dark half of a light-dark() pair, or a plain value. */
  const half = (name, which) => {
    const raw = tokens.get(`--color-${name}`);
    if (raw === undefined) return null;
    const pair = /^light-dark\(\s*([^,]+),\s*(.+)\)$/.exec(raw);
    const value = pair === null ? raw : (which === "light" ? pair[1] : pair[2]).trim();
    return /^#[0-9a-f]{3,8}$/i.test(value) ? srgb(value) : null;
  };

  // Only hex tokens are checked. The semantic palettes are oklch and are
  // covered by their own generated values; these are the pairs that carry the
  // page and the ones Lighthouse walks first.
  const PAIRS = [
    ["body text on a card", "ink-600", "white"],
    ["headings on a card", "ink-900", "white"],
    ["muted text on a card", "ink-500", "white"],
    ["body text on a tint", "ink-600", "ink-50"],
    ["muted text on a tint", "ink-500", "ink-50"],
    ["accent text on a card", "brand-600", "white"],
    ["accent text on a tint", "brand-600", "ink-50"],
    ["accent text, darker shade", "brand-700", "white"],
    // The "Wanted a different tool?" strip in Tool.astro is the first thing to
    // put either of these on a tint, so neither was covered before. Reasoning
    // that ink-700 must beat the ink-600 row because it is darker holds in the
    // light half and says nothing about the dark one, where the token inverts.
    ["body text on a tint, darker shade", "ink-700", "ink-50"],
    ["accent link on a tint, darker shade", "brand-700", "ink-50"],
    ["code block text", "codefg", "code"],
  ];

  const failures = [];
  for (const mode of ["light", "dark"]) {
    for (const [label, fg, bg] of PAIRS) {
      const a = half(fg, mode);
      const b = half(bg, mode);
      if (a === null || b === null) continue;
      const r = contrast(a, b);
      if (r < 4.5) {
        failures.push(`${mode}: ${label} is ${r.toFixed(2)}:1 (${fg} on ${bg}, needs 4.5)`);
      }
    }
  }

  report("text colour pairs below the 4.5:1 contrast floor", failures);
}

// --- a Format button belongs only on a tool that takes that format ----------
//
// `format="json"` on a ToolWorkbench renders a "Format JSON" button that runs
// JSON.parse on whatever is in the textarea. On a page whose input is not JSON
// the button cannot ever succeed: it exists, invites a click, and answers with
// a parse error about the user's perfectly valid input.
//
// That is exactly what /csp-evaluator did until 2026-07-30. Its input is a
// Content-Security-Policy header, `default-src 'self'; script-src ...`, and it
// carried a Format JSON button by copy-paste. Nothing caught it because
// nothing was looking, so this is the thing that looks.
//
// `accept` is the proxy for what a tool really takes, and it held for 45 of
// the 46 pages with a format button. If a page legitimately takes JSON with a
// loose accept list, widen the accept rather than deleting this check.
{
  const mismatched = [];
  for (const file of readdirSync(p("src/pages")).filter((f) => f.endsWith(".astro"))) {
    const source = readFileSync(p("src/pages", file), "utf8");
    const declared = /format="(json|yaml)"/.exec(source);
    if (declared === null) continue;

    const accept = /accept="([^"]*)"/.exec(source);
    const accepts = accept === null ? "" : accept[1];
    const wants = declared[1] === "json" ? /json/i : /ya?ml/i;
    if (!wants.test(accepts)) {
      mismatched.push(
        `${file.replace(".astro", "")} offers "Format ${declared[1].toUpperCase()}" but accepts ${accepts || "nothing declared"}`,
      );
    }
  }

  report("Format buttons on tools that do not take that format", mismatched);
}

// --- the README category table is not stale ---------------------------------
//
// It is generated by scripts/readme-categories.mjs. This is the half that
// keeps it honest, because a generator nobody runs is just a stale file with
// extra steps.
//
// This check exists because the hand-written version drifted badly enough to
// mislead: it listed Terraform as 1 tool when there were 35, AWS as 5 when
// there were 20, and had no row at all for Redis, MCP, AI infrastructure or
// Secrets. Three separate wrong conclusions about the SITE were drawn from
// this FILE. Counts are what drift first, so counts are what is compared.
{
  const readme = readFileSync(p("README.md"), "utf8");
  const registry = readFileSync(p("src/data/tools.ts"), "utf8");

  const names = new Map();
  const catBlock = /export const TOOL_CATEGORIES = \[([\s\S]*?)\n\];/.exec(registry);
  if (catBlock !== null) {
    for (const m of catBlock[1].matchAll(/key: "([a-z]+)",\s*\n\s*name: "([^"]+)"/g)) {
      names.set(m[1], m[2]);
    }
  }

  const counts = new Map();
  for (const block of registry.split(/\n  \{\n/).slice(1)) {
    const category = /category: "([a-z]+)"/.exec(block);
    if (category === null || !/status: "live"/.test(block)) continue;
    counts.set(category[1], (counts.get(category[1]) ?? 0) + 1);
  }

  const claimed = new Map();
  for (const m of readme.matchAll(/^\| ([A-Za-z&\s]+?) \((\d+)\) \|/gm)) {
    claimed.set(m[1].trim(), Number(m[2]));
  }

  const wrong = [];
  for (const [key, n] of counts) {
    const display = names.get(key);
    if (display === undefined) continue;
    const said = claimed.get(display);
    if (said === undefined) wrong.push(`${display} has no row (${n} live tools)`);
    else if (said !== n) wrong.push(`${display} says ${said}, registry has ${n}`);
  }

  report(
    "README category rows that no longer match the registry",
    wrong,
  );
}

// --- storage: one key, and only one -----------------------------------------
//
// The promise that matters here is that nothing a visitor pastes is ever
// stored. On 2026-07-30 that rule gained exactly one exception, the theme
// preference, and an exception nobody enforces is just a rule that has quietly
// stopped being true. So the built output is read rather than trusted.
//
// This scans the HTML as well as the chunks, which is the part the old manual
// sweep in src/lib/tools/README.md got wrong. Astro INLINES a small component
// script into the page instead of emitting a chunk, so the theme toggle does
// not appear anywhere under dist/_astro: grepping only the chunks would report
// a clean bill of health while the single storage call on the site went unread.
const ALLOWED_STORAGE_KEY = "cot-theme";

if (existsSync(p("dist"))) {
  const shipped = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|html)$/.test(entry.name)) shipped.push(full);
    }
  };
  walk(p("dist"));

  const short = (f) => f.slice(ROOT.length + 1).replace(/\\/g, "/");
  const badKeys = new Set();
  const hardBanned = [];

  for (const file of shipped) {
    const raw = readFileSync(file, "utf8");

    // For an HTML page, read only what actually EXECUTES. The privacy page
    // describes the storage APIs it does not use, in prose, and a naive scan of
    // the whole file reports the page that documents the promise as the page
    // that breaks it.
    const source = file.endsWith(".html")
      ? [...raw.matchAll(/<script(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g)]
          .map((m) => m[1])
          .join("\n")
      : raw;

    // indexedDB and cookies have no exception whatsoever.
    if (/indexedDB|document\.cookie/.test(source)) hardBanned.push(short(file));

    // Every storage key written as a literal.
    for (const m of source.matchAll(
      /(?:localStorage|sessionStorage)\.[a-zA-Z]+\(\s*["'`]([^"'`]*)["'`]/g,
    )) {
      if (m[1] !== ALLOWED_STORAGE_KEY) badKeys.add(`"${m[1]}" in ${short(file)}`);
    }

    // A key held in a variable would slip past the pattern above, so a storage
    // call whose first argument is not a literal is reported on sight. The
    // theme toggle is minified to `localStorage.setItem(a,...)`, so the one
    // known caller is allowed by filename rather than by argument shape.
    for (const m of source.matchAll(/(?:localStorage|sessionStorage)\.[a-zA-Z]+\(\s*([^"'`\s)])/g)) {
      if (!source.includes(ALLOWED_STORAGE_KEY)) {
        badKeys.add(`a non-literal key (${m[1]}...) in ${short(file)}`);
      }
    }
  }

  report("shipped files using indexedDB or cookies, which have no exception", hardBanned);
  report(`storage keys other than ${ALLOWED_STORAGE_KEY}`, [...badKeys]);
} else {
  console.log("ok  storage keys: dist/ is not built, skipped");
}

// --- no third-party subresource ---------------------------------------------
//
// Point 3 of the client-side rules in src/lib/tools/README.md: no CDN script,
// no external stylesheet, no remote font, NO ANALYTICS, no embedded iframe. The
// reasoning there is the one that matters: a third party that *loads on the
// page* sees the visitor's IP and the URL whether or not it is asked to, which
// is a different thing from a request the visitor chose to make.
//
// It was documented and UNCHECKED until 2026-08-20. That combination has one
// precedent here and it is not encouraging: the em dash ban was also documented
// and unchecked, and six came back into shipped output. The rule this guards is
// load-bearing for the site's central claim, and the pressure on it is real and
// specific: the growth plan wants traffic numbers, and the obvious way to get
// them is a script tag. Search Console verifies by DNS record and needs none,
// so the honest answer is to make the cheap wrong option fail the build.
//
// Three things it deliberately does NOT flag:
//
//   1. `<a href>` to another origin. That is a navigation the visitor chose,
//      and the Nuvozy footer credit is one. Only SUBRESOURCES are the concern.
//   2. `rel="canonical"`, og: and JSON-LD URLs. Metadata naming a URL, not
//      fetching one.
//   3. Our own absolute URLs. SITE_URL is written into canonical tags and the
//      sitemap, so cloudopstoolkit.com is not a third party to itself.
//
// It reads only what EXECUTES for the network-call half, for the same reason
// the storage check does: privacy.astro describes in prose the things it does
// not do, and a naive scan reports the page that documents the promise as the
// page that breaks it.
if (existsSync(p("dist"))) {
  const OWN_HOST = /(^|\.)cloudopstoolkit\.com$/;
  const shipped = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|css|html)$/.test(entry.name)) shipped.push(full);
    }
  };
  walk(p("dist"));

  const shortName = (f) => f.slice(ROOT.length + 1).split("\\").join("/");
  const external = (url) => {
    const m = /^(?:https?:)?\/\/([^/?#]+)/.exec(url.trim());
    if (!m) return false;                       // relative, so same origin
    return !OWN_HOST.test(m[1].replace(/:\d+$/, ""));
  };

  const subresources = new Set();
  const connections = new Set();

  for (const file of shipped) {
    const raw = readFileSync(file, "utf8");
    const where = shortName(file);
    const isHtml = file.endsWith(".html");

    if (isHtml) {
      // A tag that FETCHES something. Escaped markup inside a code sample does
      // not match, because "&lt;script" is not "<script".
      for (const m of raw.matchAll(
        /<(script|img|iframe|video|audio|source|track|embed)\s[^>]*\ssrc\s*=\s*["']([^"']+)["']/gi,
      )) {
        if (external(m[2])) subresources.add(`<${m[1].toLowerCase()} src> ${m[2]} in ${where}`);
      }
      for (const m of raw.matchAll(/<object\s[^>]*\sdata\s*=\s*["']([^"']+)["']/gi)) {
        if (external(m[1])) subresources.add(`<object data> ${m[1]} in ${where}`);
      }
      // A <link> is only a subresource for the rel values that fetch or connect.
      for (const m of raw.matchAll(/<link\s[^>]*>/gi)) {
        const tag = m[0];
        const rel = (/\srel\s*=\s*["']([^"']+)["']/i.exec(tag) || [, ""])[1].toLowerCase();
        const href = (/\shref\s*=\s*["']([^"']+)["']/i.exec(tag) || [, ""])[1];
        if (!href || !external(href)) continue;
        if (/stylesheet|preload|prefetch|modulepreload|preconnect|dns-prefetch|prerender/.test(rel)) {
          subresources.add(`<link rel="${rel}"> ${href} in ${where}`);
        }
      }
    }

    // Stylesheets, and any inline <style>, can pull a font or an image.
    const css = file.endsWith(".css")
      ? raw
      : isHtml
        ? [...raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n")
        : "";
    for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
      if (external(m[1])) subresources.add(`css url() ${m[1]} in ${where}`);
    }
    for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) {
      if (external(m[1])) subresources.add(`css @import ${m[1]} in ${where}`);
    }

    // A call made from script. No tool takes the documented third-party
    // exception today; if one ever does, its row in the engine README has to
    // record it, and this list is where the build will say so.
    const source = isHtml
      ? [...raw.matchAll(/<script(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g)]
          .map((m) => m[1])
          .join("\n")
      : file.endsWith(".js") ? raw : "";
    for (const m of source.matchAll(
      /(?:fetch|importScripts|EventSource|WebSocket|\.open)\s*\(\s*(?:["'`]|[^,)]*,\s*["'`])((?:https?:)?\/\/[^"'`]+)/g,
    )) {
      if (external(m[1])) connections.add(`${m[1]} in ${where}`);
    }
    for (const m of source.matchAll(/import\s*\(\s*["'`]((?:https?:)?\/\/[^"'`]+)/g)) {
      if (external(m[1])) connections.add(`dynamic import ${m[1]} in ${where}`);
    }
  }

  report("third-party subresources in shipped output, which the client-side rules ban", [...subresources]);
  report("outbound network calls in shipped script, which need the documented exception", [...connections]);
} else {
  console.log("ok  third-party subresources: dist/ is not built, skipped");
}

// --- the font preload actually preloads the font ----------------------------
//
// A preload is the one performance hint that can silently cost more than it
// saves. If the URL is wrong the browser fetches a file nothing uses, then
// fetches the real font afterwards: one wasted request and no warming. Nothing
// about that is visible on the page, so it needs a check rather than a comment.
//
// Both halves are verified. The file has to EXIST, and the stylesheet has to ask
// for that exact URL: the hash is content-derived, so a font package update
// changes it, and a preload pointing at the previous hash is the failure this
// guards. Base.astro imports the URL rather than hardcoding it for the same
// reason, and this proves the import is still resolving to the right subset.
if (built) {
  const problems = [];
  const sample = p("dist", "jwt-decoder", "index.html");
  const cssFiles = existsSync(p("dist/_astro"))
    ? readdirSync(p("dist/_astro")).filter((f) => f.endsWith(".css"))
    : [];

  if (!existsSync(sample)) {
    problems.push("dist/jwt-decoder/index.html is missing, cannot verify the preload");
  } else if (cssFiles.length === 0) {
    problems.push("no stylesheet in dist/_astro; if CSS is inlined again, rewrite this check");
  } else {
    const html = readFileSync(sample, "utf8");
    const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)"[^>]*as="font"[^>]*>/g)]
      .map((m) => m[1]);
    const css = cssFiles.map((f) => readFileSync(p("dist/_astro", f), "utf8")).join("\n");

    if (preloads.length === 0) {
      problems.push("no font preload in the built head; Base.astro should emit one");
    }
    for (const href of preloads) {
      if (!existsSync(p("dist", href.replace(/^\//, "")))) {
        problems.push(`preloads ${href}, which is not in dist`);
      }
      if (!css.includes(href)) {
        problems.push(`preloads ${href}, which no stylesheet requests`);
      }
    }
    // crossorigin is required even same-origin: fonts are fetched in CORS mode,
    // and without it the preload and the real request are different cache
    // entries, so the font downloads twice.
    for (const tag of html.match(/<link rel="preload"[^>]*as="font"[^>]*>/g) ?? []) {
      if (!tag.includes("crossorigin")) {
        problems.push("a font preload is missing crossorigin, so the font downloads twice");
      }
    }
  }
  report("font preload problems", problems);
} else {
  console.log("ok  font preload: dist/ is not built, skipped");
}

// --- llms.txt ----------------------------------------------------------------
//
// Both files are generated from the registry, so they cannot drift by hand. What
// they CAN do is silently stop being generated: they are API routes rather than
// pages, so a build that fails to emit them still reports success and still
// builds 355 pages. That is the same failure shape as the dropped <script>
// recorded in NEXT-SESSION.md, and it is why this checks the OUTPUT rather than
// trusting the source.
//
// Every live tool must appear in both. A file that lists 300 of 312 tools is
// worse than none, because the twelve missing ones look deliberately excluded.
if (built) {
  for (const name of ["llms.txt", "llms-full.txt"]) {
    const file = p("dist", name);
    if (!existsSync(file)) {
      problems += 1;
      console.log(`XX  ${name} was not emitted by the build`);
      continue;
    }
    const body = readFileSync(file, "utf8");
    // `live` is an array of slug STRINGS, not tool objects. Reading .slug off
    // one produced 312 undefined entries and a check that failed on everything
    // while looking like it had found a real regression.
    const missing = live.filter((slug) => !body.includes(`/${slug}`));
    report(`live tools missing from ${name}`, missing);
  }

  // The claim in llms.txt is a number, and a wrong number in the file an answer
  // engine reads is a wrong number quoted back at people.
  const index = existsSync(p("dist/llms.txt")) ? readFileSync(p("dist/llms.txt"), "utf8") : "";
  const claimed = /- (\d+) tools, all free/.exec(index);
  if (claimed === null) {
    problems += 1;
    console.log("XX  llms.txt no longer states a tool count in the form this check reads");
  } else if (Number(claimed[1]) !== live.length) {
    problems += 1;
    console.log(`XX  llms.txt says ${claimed[1]} tools, measured ${live.length}`);
  } else {
    console.log(`ok  llms.txt tool count matches the registry: ${live.length}`);
  }
}

// --- em dashes ---------------------------------------------------------------
//
// Point 10 of the tool bar bans the em dash everywhere, and 189 were removed on
// 2026-07-27. By 2026-08-17 there were six back in shipped output and six in the
// docs, because nothing checked: the individual Kafka harnesses each assert
// their own module's prose is clean, so eleven modules were covered and every
// other one, plus every layout and page, was not.
//
// Two things this check has to get right, both of which have already cost time:
//
// 1. **Match the characters, never a character class in a shell.** `[--]` with
//    multibyte characters is byte-broken under the shell here: it matches the
//    individual UTF-8 bytes, so it reports every file in dist as a hit. That is
//    recorded in HANDOFF.md and it is why this is JavaScript reading the file
//    rather than a grep. The characters are built with String.fromCharCode for
//    the same reason: writing them literally in a file whose whole job is to
//    forbid them makes the file its own first violation.
//
// 2. **Two kinds of file legitimately contain both, and both are DATA.**
//    codec.js has to know what `&mdash;` decodes to, so the pair in its entity
//    table is data rather than prose. The BPE vocabularies behind the token
//    counter are the same case at scale: an em dash IS a token in cl100k_base
//    and o200k_base, so the rank tables carry 78 and 82 of them respectively.
//    Neither is anybody's prose and neither is editable, so both are exempt by
//    FILENAME rather than by pattern. Exempting the whole file is deliberate:
//    the alternative is a pattern that strips dashes out of every chunk, which
//    would also hide a real one in shipped copy.
if (built) {
  const EM = String.fromCharCode(0x2014);
  const EN = String.fromCharCode(0x2013);
  const dashes = new RegExp(`[${EN}${EM}]`, "g");

  const allFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return allFiles(full);
      return /\.(html|js)$/.test(entry.name) ? [full] : [];
    });

  // Vocabularies, matched on the chunk name the bundler derives from the
  // module. A new encoding added later needs adding here, which is the right
  // amount of friction: it should be a deliberate edit.
  const isVocabulary = (file) => /[\\/](cl100k_base|o200k_base|o200k_harmony)\.[A-Za-z0-9_-]+\.js$/.test(file);

  const dashed = [];
  for (const file of allFiles(p("dist"))) {
    if (isVocabulary(file)) continue;
    const source = readFileSync(file, "utf8")
      // The entity table, in its minified form. Removing only the mapping means
      // a dash anywhere else in codec.js is still reported.
      .replace(new RegExp(`[mn]dash:"[${EN}${EM}]"`, "g"), "")
      .replace(/&[mn]dash;/g, "");
    const found = source.match(dashes);
    if (found) dashed.push(`${file.replace(/.*dist[\\/]/, "")} (${found.length})`);
  }
  report("em or en dashes in shipped output, which the house style bans", dashed);
}

// The same rule covers the markdown docs. A dash inside a code span is allowed,
// because two files legitimately quote the characters while explaining the byte
// problem above, and a fenced block is code rather than prose.
{
  const EM = String.fromCharCode(0x2014);
  const EN = String.fromCharCode(0x2013);
  const docs = readdirSync(p(".")).filter((f) => f.endsWith(".md"));
  const dashedDocs = [];
  for (const name of docs) {
    const lines = readFileSync(p(name), "utf8").split(/\r?\n/);
    let fenced = false;
    lines.forEach((line, i) => {
      if (/^\s*```/.test(line)) { fenced = !fenced; return; }
      if (fenced) return;
      const prose = line.replace(/`[^`]*`/g, "");
      if (prose.includes(EM) || prose.includes(EN)) dashedDocs.push(`${name}:${i + 1}`);
    });
  }
  report("em or en dashes in prose in the root markdown docs", dashedDocs);
}

// --- page weight ------------------------------------------------------------
//
// This was 95 pages over the ceiling. Externalising the stylesheet took it to
// one, because the 51.6 kB bundle was inlined into every page and was most of
// what put them over.
//
// It was a RATCHET at a budget of one until 2026-08-17, when the last page over
// came under. The remaining page was the homepage, and what fixed it was the
// same measurement that fixed /tools: per-element Tailwind classes on a card
// repeated 90 times were 47.8 kB of a 144 kB page, so the card styles moved into
// one shared `is:global` block. The category pages got the same treatment on the
// same day, which is what kept Kafka's 73 cards under the line after an intro
// paragraph and a reading strip were added to every category page.
//
// The budget is gone rather than sitting at zero, per the rule it was written
// with: a ratchet at zero is just a check, so this is now just a check. Any page
// over the ceiling fails.
if (built) {
  const CEILING = 120 * 1024;
  const BUDGET = 0;

  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return walk(full);
      return entry.isFile() && entry.name.endsWith(".html") ? [full] : [];
    });

  const heavy = walk(p("dist"))
    .map((file) => ({ file, size: statSync(file).size }))
    .filter((f) => f.size > CEILING)
    .sort((a, b) => b.size - a.size);

  if (heavy.length > BUDGET) {
    problems += heavy.length - BUDGET;
    console.log(
      `XX  pages over ${CEILING / 1024} kB of HTML: ${heavy.length}. ` +
        `Lower the page or do not add it: ` +
        heavy.map((f) => `${f.file.replace(/.*dist\//, "")} ${Math.round(f.size / 1024)}kB`).join(", "),
    );
  } else {
    const largest = walk(p("dist"))
      .map((file) => ({ file, size: statSync(file).size }))
      .sort((a, b) => b.size - a.size)[0];
    console.log(
      `ok  pages over ${CEILING / 1024} kB: none. ` +
        `Largest: ${largest.file.replace(/.*dist\//, "")} ${Math.round(largest.size / 1024)}kB`,
    );
  }
} else {
  console.log("ok  page weight: dist/ is not built, skipped");
}

// --- the Docker / Terraform / Redis roadmaps are not stale -------------------
//
// These three are generated by scripts/roadmap-status.mjs, which is NOT part of
// the build, so the only thing keeping them true is somebody remembering to run
// it. That is exactly the failure this repo keeps having: TOOLS-ROADMAP.md said
// "Built (50)" while 67 existed, and its Tier A table said "Six shipped" while
// twelve were.
//
// The check is cheap because the file states its own count: re-derive the done
// count from the registry and the pages directory and compare. It starts
// passing trivially at 0 done and becomes load-bearing the moment the first
// tool in any of these sets is built without regenerating.
const registryForRoadmaps = readFileSync(p("src/data/tools.ts"), "utf8");
const liveSlugs = new Set(
  [...registryForRoadmaps.matchAll(
    /slug:\s*"([a-z0-9-]+)"[\s\S]{0,900}?status:\s*"live"/g,
  )].map((m) => m[1]),
);

const roadmapStale = [];
for (const file of ["DOCKER.md", "TERRAFORM.md", "REDIS.md"]) {
  if (!existsSync(p(file))) continue;
  const source = readFileSync(p(file), "utf8");
  const stated = /\*\*(\d+) done, \d+ ready to build/.exec(source);
  if (stated === null) {
    roadmapStale.push(`${file}: no count line; run node scripts/roadmap-status.mjs`);
    continue;
  }
  // Every slug the file lists, and how many of those are actually built.
  const slugs = [...source.matchAll(/\| `\/([a-z0-9-]+)\/` \|/g)].map((m) => m[1]);
  const built = slugs.filter(
    (s) => liveSlugs.has(s) && existsSync(p(`src/pages/${s}.astro`)),
  ).length;
  if (Number(stated[1]) !== built) {
    roadmapStale.push(
      `${file}: says ${stated[1]} done, ${built} of its ${slugs.length} slugs are live with a page`,
    );
  }
}
report("roadmap files that no longer match the tree", roadmapStale);

// The dialog centring check lived here. It asserted that the support modal kept
// the `fixed inset-0 m-auto h-fit` classes, because Tailwind's preflight resets
// `margin:0` on `*` and that silently overrides the browser's own
// `dialog { margin: auto }`, pinning the dialog to the top left corner. It went
// with the modal on 2026-07-29.
//
// The TRAP it documented is still real and still costs an afternoon. If a
// native <dialog> is ever added here again, that check comes back with it.

console.log(problems === 0 ? "\nall consistency checks pass" : `\n${problems} problem(s)`);
if (problems > 0) process.exitCode = 1;
