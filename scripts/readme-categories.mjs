// Regenerate the category table in README.md from src/data/tools.ts.
//
// Why this exists.
//
// The table was hand-maintained, and on 2026-07-30 it had drifted so far that
// it was the source of three separate wrong conclusions about the site:
// Terraform was listed as 1 tool when there were 35, AWS as 5 when there were
// 20, Redis, MCP, AI infrastructure and Secrets had no row at all, and Cost &
// compliance still described two `soon` cards when the registry had contained
// no `soon` tool for some time. Anybody reading the README, human or machine,
// would conclude the nav was missing categories and the catalogue was thin.
// Both were false of the site and true of the file describing it.
//
// So the table is generated now, and scripts/check-consistency.mjs fails if it
// stops matching the registry. Run this after adding tools:
//
//   node scripts/readme-categories.mjs
//
// It is not part of the build, for the same reason roadmap-status.mjs is not:
// a generator that rewrites tracked files during a build makes every build a
// diff. The check is what keeps it honest.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...parts) => join(ROOT, ...parts);

const source = readFileSync(p("src/data/tools.ts"), "utf8");

/** Category key to display name, read from TOOL_CATEGORIES so it cannot drift. */
const categoryNames = new Map();
// `\r?\n` throughout, not `\n`. On a Windows checkout git hands you CRLF, and a
// regex written with a bare `\n` then matches nothing: the split below produced
// a single chunk, so this script cheerfully rewrote the README table with ZERO
// categories and zero tools rather than failing. A generator that silently
// empties its own output is worse than one that crashes, and npm run check
// caught it only because the emptied table no longer matched the registry.
const catBlock = /export const TOOL_CATEGORIES = \[([\s\S]*?)\r?\n\];/.exec(source);
if (catBlock === null) {
  console.error("could not find TOOL_CATEGORIES in src/data/tools.ts");
  process.exit(1);
}
for (const m of catBlock[1].matchAll(/key: "([a-z]+)",\s*\n\s*name: "([^"]+)"/g)) {
  categoryNames.set(m[1], m[2]);
}

/** Every live tool, in registry order, with its short name and category. */
const byCategory = new Map();
for (const block of source.split(/\r?\n  \{\r?\n/).slice(1)) {
  const slug = /slug: "([^"]+)"/.exec(block);
  const short = /short: "([^"]+)"/.exec(block);
  const name = /name: "([^"]+)"/.exec(block);
  const category = /category: "([a-z]+)"/.exec(block);
  if (slug === null || category === null) continue;
  if (!/status: "live"/.test(block)) continue;
  const label = short !== null ? short[1] : name !== null ? name[1] : slug[1];
  if (!byCategory.has(category[1])) byCategory.set(category[1], []);
  byCategory.get(category[1]).push(label);
}

// Registry order for the rows, so the table matches the nav and the hub rather
// than sorting itself into a different order than the site uses.
const rows = [];
for (const [key, display] of categoryNames) {
  const tools = byCategory.get(key);
  if (tools === undefined || tools.length === 0) continue;
  rows.push(`| ${display} (${tools.length}) | ${tools.join(", ")} |`);
}

const unknown = [...byCategory.keys()].filter((k) => !categoryNames.has(k));
if (unknown.length > 0) {
  console.error(`categories in use with no TOOL_CATEGORIES entry: ${unknown.join(", ")}`);
  process.exit(1);
}

const total = [...byCategory.values()].reduce((n, list) => n + list.length, 0);
const table = ["| Category | Tools |", "|---|---|", ...rows].join("\n");

const readmePath = p("README.md");
const readme = readFileSync(readmePath, "utf8");

// Replace from the header row to the last consecutive table row.
const start = readme.indexOf("| Category | Tools |");
if (start === -1) {
  console.error("could not find the category table in README.md");
  process.exit(1);
}
let end = start;
const lines = readme.slice(start).split("\n");
let consumed = 0;
for (const line of lines) {
  if (!line.startsWith("|")) break;
  consumed += line.length + 1;
}
end = start + consumed - 1;

const updated = readme.slice(0, start) + table + readme.slice(end);
writeFileSync(readmePath, updated);

console.log(`rewrote the README category table: ${rows.length} categories, ${total} live tools`);
