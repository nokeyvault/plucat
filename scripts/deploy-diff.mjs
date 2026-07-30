// Build `deploy/`: only the files that changed since the last confirmed upload.
//
// `dist/` is 583 files and about 10 MB. A typical change touches a handful of
// them, and re-uploading the lot over FTP to shared hosting is slow enough that
// people start skipping deploys. This writes a second folder holding only what
// actually differs, with the same directory structure, so it can be dragged
// onto the server root as-is.
//
//   node scripts/deploy-diff.mjs            build the diff into deploy/
//   node scripts/deploy-diff.mjs --confirm  record that it went out
//
// **The manifest only advances on --confirm.** That is the whole safety
// property: a build you never uploaded must not be treated as deployed, or the
// next diff silently omits those files and the server keeps serving the old
// ones with nothing to indicate it.
//
// Comparison is by SHA-256 of the bytes, not by mtime. Every build rewrites
// every HTML file whether or not its content changed, so mtime would report all
// 260 pages as changed on every run and the folder would be no smaller than
// dist/.

import { createHash } from "node:crypto";
import {
  readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync,
  existsSync, copyFileSync, statSync,
} from "node:fs";
import { join, dirname, relative, sep } from "node:path";

const ROOT = join(dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1"), "..");
const DIST = join(ROOT, "dist");
const DEPLOY = join(ROOT, "deploy");
const MANIFEST = join(ROOT, ".deploy-manifest.json");

const confirm = process.argv.includes("--confirm");

// --- read the tree ----------------------------------------------------------

/** Every file under `dir`, as paths relative to it, with forward slashes. */
const walk = (dir, base = dir) => {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out;
};

const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

if (!existsSync(DIST)) {
  console.error("dist/ does not exist. Run `npm run build` first.");
  process.exit(1);
}

const files = walk(DIST).sort();
const current = {};
for (const f of files) current[f] = hash(join(DIST, f));

const previous = existsSync(MANIFEST)
  ? JSON.parse(readFileSync(MANIFEST, "utf8")).files ?? {}
  : {};

const firstRun = Object.keys(previous).length === 0;

// --- what moved -------------------------------------------------------------

const added = files.filter((f) => previous[f] === undefined);
const changed = files.filter((f) => previous[f] !== undefined && previous[f] !== current[f]);
const removed = Object.keys(previous).filter((f) => current[f] === undefined).sort();
const upload = [...added, ...changed].sort();

// --- confirm mode -----------------------------------------------------------

if (confirm) {
  writeFileSync(
    MANIFEST,
    JSON.stringify({ confirmedAt: new Date().toISOString(), files: current }, null, 0) + "\n",
  );
  console.log(`Recorded ${files.length} files as deployed.`);
  console.log("The next `npm run deploy` compares against this state.");
  process.exit(0);
}

// --- write deploy/ ----------------------------------------------------------

rmSync(DEPLOY, { recursive: true, force: true });
mkdirSync(DEPLOY, { recursive: true });

for (const f of upload) {
  const target = join(DEPLOY, f);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(DIST, f), target);
}

const bytes = upload.reduce((n, f) => n + statSync(join(DIST, f)).size, 0);
const distBytes = files.reduce((n, f) => n + statSync(join(DIST, f)).size, 0);
const kb = (n) => `${(n / 1024).toFixed(0)} kB`;

// --- the notes that stop a partial deploy going wrong -----------------------

const notes = [];

// Deletions cannot be expressed by copying a file, and they are not cosmetic:
// a page removed from the site keeps being served, and keeps being indexed,
// until someone removes it from the server by hand.
if (removed.length > 0) {
  notes.push(
    "",
    "DELETE THESE ON THE SERVER",
    "They are gone from the build and will keep being served until removed.",
    "",
    ...removed.map((f) => `  ${f}`),
  );
}

// The dotfile trap, recorded in HANDOFF.md: a drag-and-drop upload or an FTP
// client without "show hidden files" skips it silently, and the symptom is a
// working site with the host's own 404 and no compression.
if (upload.includes(".htaccess")) {
  notes.push(
    "",
    "!! .htaccess IS IN THIS UPLOAD",
    "It is a dotfile. A drag-and-drop upload, or an FTP client without",
    "\"show hidden files\" enabled, skips it silently and the site keeps",
    "working with the host's 404 and no compression. Verify it landed.",
  );
}

// Hashed chunks are content-addressed, so a changed one arrives under a new
// name and the old one is orphaned rather than overwritten.
const orphanedChunks = removed.filter((f) => f.startsWith("_astro/"));
if (orphanedChunks.length > 0) {
  notes.push(
    "",
    `${orphanedChunks.length} orphaned /_astro/ chunk${orphanedChunks.length === 1 ? "" : "s"} are in the delete list above.`,
    "They are safe to leave: the names are content hashes, so nothing points at",
    "them any more. They are also safe to delete, and they accumulate.",
  );
}

const summary = [
  `Deploy diff, generated ${new Date().toISOString()}`,
  "",
  firstRun
    ? "FIRST RUN: no previous manifest, so every file counts as new."
    : `Against the last confirmed deploy.`,
  "",
  `  ${String(added.length).padStart(4)} added`,
  `  ${String(changed.length).padStart(4)} changed`,
  `  ${String(removed.length).padStart(4)} removed  (delete by hand, see below)`,
  "",
  `Upload ${upload.length} of ${files.length} files, ${kb(bytes)} of ${kb(distBytes)}.`,
  "",
  "Copy the CONTENTS of deploy/ into the site root, keeping the structure.",
  "Then run `npm run deploy:confirm` so the next diff starts from here.",
  ...notes,
  "",
  "FILES IN THIS UPLOAD",
  "",
  ...upload.map((f) => `  ${f}`),
  "",
].join("\n");

writeFileSync(join(DEPLOY, "DEPLOY-NOTES.txt"), summary);

// --- report -----------------------------------------------------------------

console.log("");
if (firstRun) {
  console.log("  First run: no manifest yet, so this is the whole build.");
  console.log("  After the next deploy it will only be what changed.");
  console.log("");
}
console.log(`  added    ${added.length}`);
console.log(`  changed  ${changed.length}`);
console.log(`  removed  ${removed.length}${removed.length > 0 ? "  <-- delete these on the server" : ""}`);
console.log("");
console.log(`  Upload ${upload.length} of ${files.length} files (${kb(bytes)} of ${kb(distBytes)}).`);

if (upload.includes(".htaccess")) {
  console.log("");
  console.log("  !! .htaccess is in this upload and is a DOTFILE.");
  console.log("     Drag-and-drop and FTP clients without hidden files skip it silently.");
}

if (upload.length === 0 && removed.length === 0) {
  console.log("");
  console.log("  Nothing changed. No deploy needed.");
} else {
  console.log("");
  console.log("  deploy/DEPLOY-NOTES.txt has the file list and the deletions.");
  console.log("  After uploading:  npm run deploy:confirm");
}
console.log("");
