// Builds the bits-per-weight table by MEASURING real GGUF files rather than
// quoting a nominal figure.
//
// Effective bits per weight is the whole point of this table. A name like
// `Q4_K_M` does not mean four bits: the K-quants are mixed precision by design
// and keep the embedding and output tensors at higher accuracy, so the file is
// always larger than the name suggests. The usual way to get this number is to
// copy someone else's table. This divides the published size of the actual
// `.gguf` file by the parameter count of the model it was quantised from, which
// is the same arithmetic a user does when they look at the download and their
// free disk space.
//
// It also shows why one number per quant is not quite honest. The mixture puts
// a fixed set of tensors at higher precision, so a model with a large
// vocabulary relative to its depth carries a bigger high-precision share, and
// the same quant lands at a different effective width. Measuring across several
// models of different shapes gives the spread, and the spread is reported.
//
// Output, written to src/data/llm-quants.ts.
//
// Run:  node scripts/fetch-llm-quants.mjs
//       node scripts/fetch-llm-quants.mjs --offline

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const CACHE = join(tmpdir(), "cot-llm-quants-cache.json");
const OUT = new URL("../src/data/llm-quants.ts", import.meta.url);
const offline = process.argv.includes("--offline");

// GGUF repository, and the repository whose parameter count is the denominator.
// Chosen to differ in shape rather than to agree: 0.6B to 70B, and vocabularies
// from 32k to 262k, because the vocabulary is what moves the effective width.
const PAIRS = [
  ["unsloth/Qwen3-0.6B-GGUF", "Qwen/Qwen3-0.6B"],
  ["unsloth/Qwen3-8B-GGUF", "Qwen/Qwen3-8B"],
  ["unsloth/Qwen3-32B-GGUF", "Qwen/Qwen3-32B"],
  ["unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF", "mistralai/Mistral-Small-3.2-24B-Instruct-2506"],
  ["unsloth/Llama-3.2-3B-Instruct-GGUF", "unsloth/Llama-3.2-3B-Instruct"],
  ["unsloth/Llama-3.3-70B-Instruct-GGUF", "unsloth/Llama-3.3-70B-Instruct"],
  ["unsloth/gemma-3-12b-it-GGUF", "unsloth/gemma-3-12b-it"],
  ["unsloth/phi-4-GGUF", "microsoft/phi-4"],
];

// The quants worth a row, in the order they appear on the page. `UD-` files are
// Unsloth's own dynamic mixture rather than a llama.cpp quant type, so they are
// excluded: they would put a vendor's tuning into a table labelled as the
// format's.
const WANTED = [
  "F32", "F16", "BF16", "Q8_0", "Q6_K", "Q5_K_M", "Q5_K_S",
  "Q4_K_M", "Q4_K_S", "Q4_0", "Q4_1", "IQ4_XS", "IQ4_NL",
  "Q3_K_M", "Q3_K_S", "IQ3_XXS", "Q2_K", "IQ2_XXS", "IQ1_S",
];

const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};

const api = async (path) => {
  if (cache[path]) return cache[path];
  if (offline) return null;
  const res = await fetch(`https://huggingface.co/api/models/${path}`, {
    headers: { "user-agent": "cloudopstoolkit-dev" },
  });
  const body = res.ok ? await res.json() : null;
  cache[path] = body;
  writeFileSync(CACHE, JSON.stringify(cache));
  return body;
};

// A GGUF filename ends in the quant name, sometimes with a shard suffix. Shards
// are summed, because a 70B Q8_0 arrives as several files and any one of them
// alone would read as a much smaller quant.
const quantOf = (name) => {
  const m = /-(F32|F16|BF16|Q\d[_A-Z0-9]*|IQ\d[_A-Z0-9]*?)(?:-\d{5}-of-\d{5})?\.gguf$/i.exec(name);
  return m ? m[1].toUpperCase() : null;
};

const measured = new Map(); // quant -> [{ bpw, model }]
const failed = [];
const rejected = [];

for (const [ggufRepo, baseRepo] of PAIRS) {
  const [gguf, base] = await Promise.all([api(`${ggufRepo}?blobs=true`), api(baseRepo)]);
  const params = base?.safetensors?.total;
  if (!gguf || !params) { failed.push(ggufRepo); continue; }

  // A large quant arrives as shards, and a repository can carry more than one
  // complete set of them. Summing every file whose name contains the quant adds
  // two copies of the same weights: Llama 3.3 70B at Q6_K came to 13.1 bits per
  // weight that way, which is wider than the fp16 it was quantised from. Files
  // are grouped by the directory they sit in, and a sharded group counts only
  // when it holds exactly the number of shards its own filenames declare.
  const groups = new Map();
  for (const s of gguf.siblings ?? []) {
    if (!s.size || !/\.gguf$/i.test(s.rfilename)) continue;
    if (/UD-|-imat|mmproj/i.test(s.rfilename)) continue;
    const q = quantOf(s.rfilename);
    if (!q || !WANTED.includes(q)) continue;
    const cut = s.rfilename.lastIndexOf("/");
    const dir = cut === -1 ? "" : s.rfilename.slice(0, cut);
    const key = `${q}|${dir}`;
    const shard = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(s.rfilename);
    if (!groups.has(key)) groups.set(key, { q, bytes: 0, shards: new Set(), declared: null });
    const g = groups.get(key);
    if (shard) {
      if (g.shards.has(shard[1])) continue;
      g.shards.add(shard[1]);
      g.declared = Number(shard[2]);
    }
    g.bytes += s.size;
  }

  const bySize = new Map();
  for (const g of groups.values()) {
    if (g.declared != null && g.shards.size !== g.declared) continue;
    // Keep the smallest complete group when a repository publishes more than
    // one, rather than adding them together.
    const prev = bySize.get(g.q);
    if (prev == null || g.bytes < prev) bySize.set(g.q, g.bytes);
  }

  // Calibrate the denominator before trusting anything measured against it.
  // An unquantised file is 16 bits per weight by definition, so if it does not
  // measure 16 then the parameter count is describing something the file does
  // not contain, and every other quant for that model is wrong by that same
  // factor. Qwen3 0.6B is one case here: its safetensors index counts the tied
  // embedding twice, giving 0.75B against the 0.596B the file holds, so every
  // quant read a fifth narrow. Gemma 3 12B is the other, because its total
  // includes a vision tower the text-only GGUF leaves out.
  const anchorBytes = bySize.get("F16") ?? bySize.get("BF16");
  if (!anchorBytes) {
    rejected.push(`${baseRepo}: no unquantised file to calibrate the parameter count against`);
    continue;
  }
  const anchor = (anchorBytes * 8) / params;
  if (Math.abs(anchor - 16) / 16 > 0.02) {
    rejected.push(`${baseRepo}: its unquantised file measures ${anchor.toFixed(2)} bits per weight rather than 16, so the parameter count does not describe the file`);
    continue;
  }

  for (const [q, bytes] of bySize) {
    if (!measured.has(q)) measured.set(q, []);
    measured.get(q).push({ bpw: (bytes * 8) / params, model: baseRepo });
  }
}

const rows = WANTED
  .filter((q) => measured.has(q))
  .map((q) => {
    const xs = measured.get(q).map((m) => m.bpw).sort((a, b) => a - b);
    const mid = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2;
    return {
      id: q, bpw: Math.round(mid * 1000) / 1000,
      low: Math.round(xs[0] * 1000) / 1000,
      high: Math.round(xs[xs.length - 1] * 1000) / 1000,
      samples: xs.length,
    };
  });

const stamp = new Date().toISOString().slice(0, 10);
const str = (s) => JSON.stringify(s);

const out = [
  `// GENERATED by scripts/fetch-llm-quants.mjs. Do not hand-edit.`,
  `//`,
  `// \`bpw\` is the MEDIAN effective bits per weight measured across ${PAIRS.length} models of`,
  `// different shapes, and \`low\` and \`high\` are the extremes seen. Each figure is`,
  `// the published size of a real .gguf file divided by the parameter count of the`,
  `// model it was quantised from, so it includes the mixed-precision tensors that`,
  `// make every K-quant wider than its name.`,
  ``,
  `import type { Quant } from "../lib/tools/llm-hardware";`,
  ``,
  `/** The date the file sizes below were read. */`,
  `export const QUANTS_MEASURED = ${str(stamp)};`,
  ``,
  `/** The models the measurement ran over, named so the spread can be reproduced. */`,
  `export const QUANT_SAMPLE_REPOS: string[] = [${PAIRS.map(([, b]) => str(b)).join(", ")}];`,
  ``,
  `export const QUANTS: Quant[] = [`,
  ...rows.map((r) => `  { id: ${str(r.id)}, bpw: ${r.bpw}, low: ${r.low}, high: ${r.high}, samples: ${r.samples} },`),
  `];`,
  ``,
].join("\n");

writeFileSync(OUT, out);

console.log(`${rows.length} quants written to src/data/llm-quants.ts\n`);
for (const r of rows)
  console.log(`  ${r.id.padEnd(8)} ${r.bpw.toFixed(3).padStart(7)} bpw   range ${r.low.toFixed(3)} to ${r.high.toFixed(3)}   from ${r.samples} model(s)`);
if (failed.length) console.log(`\ncould not read: ${failed.join(", ")}`);
if (rejected.length) {
  console.log(`\nexcluded, because the parameter count does not describe the file:`);
  for (const r of rejected) console.log(`  ${r}`);
}
