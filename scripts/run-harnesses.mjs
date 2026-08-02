// Run every src/lib/tools/__check*.ts harness and gate the build on them.
//
// The harnesses were always runnable one at a time, and each one carried a
// three-line esbuild incantation in its header saying how. Nothing ran them
// together, so a harness could rot without anyone noticing: at the time this
// script was written, fifty of the eighty-seven crashed before their first
// assertion because src/consts.ts read `import.meta.env` at module load and
// that is undefined outside Vite. One fix in consts.ts and one runner here
// turns eighty-seven files of existing test culture into an actual gate.
//
// Two ways a harness fails, and both are checked. Most set process.exitCode
// when an assertion fails, but a couple only print, so a FAIL line in the
// output counts as a failure even when the exit code is clean. Checking only
// the exit code would let those two report green forever.
//
// Run: npm run harness

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const toolsDir = join(root, "src", "lib", "tools");

// __check*.ts, not __check-*.ts: the second pattern silently skips __check.ts.
const harnesses = readdirSync(toolsDir)
  .filter((file) => file.startsWith("__check") && file.endsWith(".ts"))
  .sort();

if (harnesses.length === 0) {
  console.error("XX  no harnesses found in src/lib/tools");
  process.exit(1);
}

const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");

/** Run one harness and resolve with what happened. Never rejects. */
const run = (file) =>
  new Promise((done) => {
    const started = Date.now();
    const child = spawn(process.execPath, [tsx, join(toolsDir, file)], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));

    child.on("error", (error) => {
      done({ file, ok: false, ms: Date.now() - started, output: String(error) });
    });

    child.on("close", (code) => {
      const printedFail = /\bFAIL\b/.test(output);
      done({
        file,
        ok: code === 0 && !printedFail,
        ms: Date.now() - started,
        output,
      });
    });
  });

// A tsx start costs most of a harness's wall clock, so run a poolful at once.
// Sequential, this takes minutes; nobody runs a gate that takes minutes.
const limit = Math.max(1, Math.min(8, cpus().length - 2));
const queue = [...harnesses];
const results = [];

await Promise.all(
  Array.from({ length: limit }, async () => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      results.push(await run(file));
    }
  }),
);

results.sort((a, b) => a.file.localeCompare(b.file));

const failed = results.filter((r) => !r.ok);

for (const result of failed) {
  console.log(`\nXX  ${result.file}`);
  console.log(
    result.output
      .trimEnd()
      .split("\n")
      .map((line) => `      ${line}`)
      .join("\n"),
  );
}

const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3);
const total = (results.reduce((sum, r) => sum + r.ms, 0) / 1000).toFixed(1);

console.log("");
if (failed.length === 0) {
  console.log(`all ${results.length} harnesses pass  (${total}s of CPU time)`);
  console.log(`slowest: ${slowest.map((r) => `${r.file} ${(r.ms / 1000).toFixed(1)}s`).join(", ")}`);
} else {
  console.log(`${failed.length} of ${results.length} harnesses FAILED: ${failed.map((r) => r.file).join(", ")}`);
  process.exit(1);
}
