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
const NOT_TOOLS = new Set(["index", "about", "404", "blog", "sitemap", "support", "privacy", "terms", "contact"]);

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

// --- the support link is configured ----------------------------------------
//
// The support button and the contribute section render unconditionally, so a
// placeholder URL would ship as a dead link on every page of the site.
//
// The earlier design hid the feature instead, and that was the wrong shape: it
// turned a missing config value into a silent downgrade, so the site was ready
// to launch saying "contributions are not open yet" and nothing anywhere said
// that was a two-minute gap rather than a decision. Failing loudly here is the
// version that cannot be missed, and it matches how every other check in this
// file behaves.
// Every preset amount needs its OWN link, because a hosted payment link cannot
// be handed an amount in the URL. A placeholder among them is worse than a dead
// link: the $5 button would open a page charging something else, so this checks
// all of them and checks they are distinct.
const constsSource = readFileSync(p("src/consts.ts"), "utf8");

const isPlaceholder = (url) =>
  url === "" || url.includes("REPLACE") || url.includes("example.com");

const supportMatch = /SUPPORT_URL\s*=\s*"([^"]*)"/.exec(constsSource);
const supportUrl = supportMatch === null ? "" : supportMatch[1];

const tierBlock = /SUPPORT_TIERS\s*=\s*\[([\s\S]*?)\]/.exec(constsSource);
const tiers = [...(tierBlock === null ? "" : tierBlock[1]).matchAll(
  /\{\s*amount:\s*([\d.]+)\s*,\s*url:\s*"([^"]*)"\s*\}/g,
)].map((m) => ({ amount: m[1], url: m[2] }));

const unset = [];
if (isPlaceholder(supportUrl)) {
  unset.push(
    "SUPPORT_URL holds " + (supportUrl || "(empty)") +
      "; this is the pay-what-you-want link and the no-JavaScript fallback",
  );
}
for (const tier of tiers) {
  if (isPlaceholder(tier.url)) {
    unset.push(`the $${tier.amount} tier holds ${tier.url || "(empty)"}`);
  }
}
if (tiers.length === 0) unset.push("SUPPORT_TIERS is empty or could not be parsed");

report(
  "support links are still placeholders, so support buttons are dead links",
  unset,
);

// Two tiers sharing a URL would charge the same amount from different buttons,
// which is the exact bug the one-link-per-amount design exists to avoid. Only
// meaningful once real links are in, so placeholders are excluded.
const realUrls = tiers.filter((t) => !isPlaceholder(t.url)).map((t) => t.url);
const dupes = realUrls.filter((u, i) => realUrls.indexOf(u) !== i);
report(
  "two support tiers point at the same link, so a button charges the wrong amount",
  [...new Set(dupes)].map(
    (u) => u + " is used by more than one amount in SUPPORT_TIERS",
  ),
);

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

// A RATCHET, not a hard failure. 81 descriptions are still over the limit and
// failing on all of them every run would train everyone to ignore this file,
// which is exactly what the example-coverage check was careful not to do.
//
// Lower DESCRIPTION_BUDGET as the backfill proceeds. It must never go up: a new
// tool written to the standard cannot raise it, and a rewritten batch lowers it.
// When it reaches 0, delete the budget and make this a plain report() call.
const DESCRIPTION_BUDGET = 81;

if (longDescriptions.length > DESCRIPTION_BUDGET) {
  report(
    `descriptions over 160 characters: ${longDescriptions.length}, above the budget of ${DESCRIPTION_BUDGET}`,
    longDescriptions.slice(0, 5),
  );
} else {
  console.log(
    `ok  descriptions over 160 characters: ${longDescriptions.length} of ${DESCRIPTION_BUDGET} budgeted` +
      (longDescriptions.length < DESCRIPTION_BUDGET
        ? `  <- lower DESCRIPTION_BUDGET to ${longDescriptions.length}`
        : ""),
  );
}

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

const keyedSlugs = (source) =>
  [...source.matchAll(/^  "([a-z0-9-]+)":\s*\[/gm)].map((m) => m[1]);

const exampleSlugs = keyedSlugs(exampleSource);
const mistakeSlugs = keyedSlugs(mistakeSource);

report(
  "example slugs that are not a live tool",
  exampleSlugs.filter((s) => !live.includes(s)),
);
report(
  "mistake slugs that are not a live tool",
  mistakeSlugs.filter((s) => !live.includes(s)),
);

// Examples need a ToolWorkbench, because the loader is mounted from
// mountWorkbench. A generator or a reference page cannot take one, so counting
// them in the denominator makes the backfill look permanently unfinished and
// hides the number that matters: how many of the tools that CAN have examples
// actually do. Mistakes have no such constraint and are counted against every
// live tool.
const workbenchSlugs = live.filter((slug) => {
  const file = p("src/pages", `${slug}.astro`);
  return existsSync(file) && readFileSync(file, "utf8").includes("mountWorkbench");
});

const pct = (n, of) => (of === 0 ? "n/a" : `${((n / of) * 100).toFixed(0)}%`);
const exampleGap = workbenchSlugs.filter((s) => !exampleSlugs.includes(s));

console.log(
  `\ntool page pattern:` +
    `\n  examples  ${exampleSlugs.length}/${workbenchSlugs.length} of the tools that can take them (${pct(exampleSlugs.length, workbenchSlugs.length)})` +
    (exampleGap.length > 0 ? `\n            still open: ${exampleGap.join(", ")}` : "") +
    `\n  mistakes  ${mistakeSlugs.length}/${live.length} of all live tools (${pct(mistakeSlugs.length, live.length)})`,
);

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

// --- the support dialog is still centred ------------------------------------
//
// A native <dialog> is centred by the browser's own `dialog { margin: auto }`,
// and Tailwind's preflight resets `margin:0` on `*`, which silently overrides
// it and pins the dialog to the top left corner. That is a real regression this
// site shipped once, and no other check here would catch it: the markup is
// valid, the seam check passes, and every harness is green while the modal sits
// in the wrong corner.
//
// So the centring classes are asserted in the BUILT HTML. If someone rewrites
// the class list and drops them, this fails instead of the layout quietly
// breaking again.
const modalTag = /<dialog[^>]*data-support-modal[^>]*>/.exec(
  readFileSync(p("dist/index.html"), "utf8"),
);
const REQUIRED_CENTRING = ["fixed", "inset-0", "m-auto", "h-fit"];
report(
  "the support dialog lost the classes that centre it, so it pins to a corner",
  modalTag === null
    ? ["no [data-support-modal] element in dist/index.html"]
    : REQUIRED_CENTRING.filter((c) => !new RegExp(`(^|["' ])${c}(["' ]|$)`).test(modalTag[0])).map(
        (c) =>
          `"${c}" is missing; the browser centres a modal with margin:auto and Tailwind preflight resets it to 0`,
      ),
);

console.log(problems === 0 ? "\nall consistency checks pass" : `\n${problems} problem(s)`);
if (problems > 0) process.exitCode = 1;
