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

const NUMBER_WORDS = {
  24: "twenty-four", 25: "twenty-five", 26: "twenty-six", 27: "twenty-seven",
  28: "twenty-eight", 29: "twenty-nine", 30: "thirty", 31: "thirty-one",
  32: "thirty-two", 33: "thirty-three", 34: "thirty-four", 35: "thirty-five",
  36: "thirty-six", 37: "thirty-seven", 38: "thirty-eight", 39: "thirty-nine",
  40: "forty", 41: "forty-one", 42: "forty-two", 43: "forty-three",
  44: "forty-four", 45: "forty-five", 46: "forty-six", 47: "forty-seven",
  48: "forty-eight", 49: "forty-nine", 50: "fifty", 51: "fifty-one",
  52: "fifty-two", 53: "fifty-three", 54: "fifty-four", 55: "fifty-five",
  56: "fifty-six", 57: "fifty-seven", 58: "fifty-eight", 59: "fifty-nine",
  60: "sixty", 61: "sixty-one", 62: "sixty-two", 63: "sixty-three",
  64: "sixty-four", 65: "sixty-five", 66: "sixty-six", 67: "sixty-seven",
  68: "sixty-eight", 69: "sixty-nine", 70: "seventy", 71: "seventy-one",
  72: "seventy-two", 73: "seventy-three", 74: "seventy-four", 75: "seventy-five",
};
const word = (n) => NUMBER_WORDS[n] ?? String(n);

const htmlCount = built
  ? readdirSync(p("dist"), { recursive: true }).filter((f) => String(f).endsWith(".html")).length
  : null;

/** [file, pattern with one capture, the value that capture must equal]. */
const CLAIMS = [
  // The capture is only the part after "One hundred and", so the expectation is
  // the word for the remainder rather than for the whole number.
  ["HANDOFF.md", /\*\*One hundred and ([a-z-]+) live tools\*\*/, word(live.length - 100)],
  ["HANDOFF.md", /\*\*(\d+) entries: \d+ `live`/, String(slugs.length)],
  ["HANDOFF.md", /holds \*\*(\d+) analysis modules\*\*/, String(modules.length)],
  ["HANDOFF.md", /\*\*([a-z-]+) harnesses\*\*, of which/, word(harnesses.length)],
  ["HANDOFF.md", /measured state is (\d+) live/, String(live.length)],
  ["HANDOFF.md", /measured state is [^,]+, [^,]+, (\d+) modules/, String(modules.length)],
  ["HANDOFF.md", /there are \*\*([a-z-]+)\*\* `__check\*\.ts` harnesses/, word(harnesses.length)],
  ["HANDOFF.md", /against (\d+) modules\./, String(modules.length)],
  ["HANDOFF.md", /covers all (\d+), with all/, String(modules.length)],
  ["HANDOFF.md", /\| Kafka \| (\d+) \|/, String(kafkaPages)],
  ["NEXT-SESSION.md", /\| (\d+) harnesses \(`__check/, String(harnesses.length)],
  ["NEXT-SESSION.md", /\*\*(\d+) live tools,/, String(live.length)],
  ["NEXT-SESSION.md", /\*\*[^*]+, (\d+) modules, \d+ harnesses\.\*\*/, String(modules.length)],
  ["NEXT-SESSION.md", /\*\*[^*]+, \d+ modules, (\d+) harnesses\.\*\*/, String(harnesses.length)],
  ["README.md", /HTML pages: (\d+) tool pages/, String(live.length)],
  ["README.md", /entries, (\d+) `live`/, String(live.length)],
];
if (htmlCount !== null) {
  CLAIMS.push(
    ["HANDOFF.md", /\*\*(\d+) built pages\*\*/, String(htmlCount)],
    ["HANDOFF.md", /measured state is \d+ live, (\d+) HTML files/, String(htmlCount)],
    ["NEXT-SESSION.md", /`npm run build` \| (\d+) pages/, String(htmlCount)],
    ["NEXT-SESSION.md", /\*\*\d+ live tools, (\d+) built pages/, String(htmlCount)],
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

console.log(problems === 0 ? "\nall consistency checks pass" : `\n${problems} problem(s)`);
if (problems > 0) process.exitCode = 1;
