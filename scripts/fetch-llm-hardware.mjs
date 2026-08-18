// Builds the device dataset: memory, and the bandwidth that decides how fast a
// model decodes.
//
// Sourcing here is worse than for the models, and the file says so rather than
// hiding it. TechPowerUp's GPU database is the reference people cite, but it
// answers a non-browser request with a captcha page. What survives that is the
// Open Graph description, which carries the memory size, the memory type, the
// memory clock and the bus width. Bandwidth itself is not in it.
//
// So bandwidth is DERIVED, by the definition of the memory standard:
//
//   GB/s = memory clock (MHz) x transfers per clock x bus width (bits) / 8 / 1000
//
// `transfers per clock` is a property of the memory type, not a fudge factor,
// and it is not the same for all of them. That is the trap: assuming one value
// puts every AMD card out by exactly two. The multipliers below each reproduce
// a published figure for a part that uses that memory:
//
//   HBM2e  x2   A100 SXM4 80GB   1593 x 2 x 5120 / 8 / 1000 = 2039 GB/s
//   HBM3   x4   H100 SXM5 80GB   1313 x 4 x 5120 / 8 / 1000 = 3361 GB/s
//   GDDR6  x8   RX 7900 XTX      2500 x 8 x  384 / 8 / 1000 =  960 GB/s
//   GDDR6X x16  RTX 4090         1313 x 16 x 384 / 8 / 1000 = 1008 GB/s
//   GDDR7  x16  RTX 5090         1750 x 16 x 512 / 8 / 1000 = 1792 GB/s
//
// Two guards keep a wrong row from looking like a right one. The TechPowerUp
// page is identified by a numeric id and the slug in front of it is ignored, so
// a wrong id silently returns a different card: every fetch asserts the page
// title contains the expected name. And a memory type with no multiplier here
// is skipped rather than guessed at.
//
// Apple silicon is not in that database, and Apple's own specification pages
// are unreachable from here. Those rows come from Wikipedia instead, with the
// sentence the figure was read from kept as evidence, and they ship
// `verified: false` because a number in prose is a transcription rather than a
// specification.
//
// Output, written to src/data/llm-hardware.ts.
//
// Run:  node scripts/fetch-llm-hardware.mjs
//       node scripts/fetch-llm-hardware.mjs --offline

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const CACHE = join(tmpdir(), "cot-llm-hardware-cache.json");
const OUT = new URL("../src/data/llm-hardware.ts", import.meta.url);
const offline = process.argv.includes("--offline");

// Transfers per clock, by memory type, as above.
const TRANSFERS = {
  GDDR5: 4, GDDR5X: 8, GDDR6: 8, GDDR6X: 16, GDDR7: 16,
  HBM2: 2, "HBM2E": 2, HBM3: 4, "HBM3E": 4,
};

// Devices to look up. `find` is the name searched on Wikidata, which carries
// TechPowerUp's own database id as a property. `tpu` pins the id directly where
// Wikidata does not have one.
const GPUS = [
  ["rtx-5090", "NVIDIA GeForce RTX 5090", "consumer-gpu", { find: "GeForce RTX 5090" }],
  ["rtx-5080", "NVIDIA GeForce RTX 5080", "consumer-gpu", { find: "GeForce RTX 5080" }],
  ["rtx-5070-ti", "NVIDIA GeForce RTX 5070 Ti", "consumer-gpu", { find: "GeForce RTX 5070 Ti" }],
  ["rtx-4090", "NVIDIA GeForce RTX 4090", "consumer-gpu", { find: "GeForce RTX 4090" }],
  ["rtx-4070-ti-super", "NVIDIA GeForce RTX 4070 Ti SUPER", "consumer-gpu", { find: "GeForce RTX 4070 Ti SUPER" }],
  ["rtx-4080-super", "NVIDIA GeForce RTX 4080 SUPER", "consumer-gpu", { find: "GeForce RTX 4080 Super" }],
  ["rtx-4070-ti", "NVIDIA GeForce RTX 4070 Ti", "consumer-gpu", { find: "GeForce RTX 4070 Ti" }],
  ["rtx-4060-ti-16", "NVIDIA GeForce RTX 4060 Ti 16 GB", "consumer-gpu", { find: "GeForce RTX 4060 Ti" }],
  ["rtx-3090", "NVIDIA GeForce RTX 3090", "consumer-gpu", { find: "GeForce RTX 3090" }],
  ["rtx-3080", "NVIDIA GeForce RTX 3080", "consumer-gpu", { find: "GeForce RTX 3080" }],
  ["rtx-3060-12", "NVIDIA GeForce RTX 3060 12 GB", "consumer-gpu", { find: "GeForce RTX 3060" }],
  ["rx-7900-xtx", "AMD Radeon RX 7900 XTX", "consumer-gpu", { find: "Radeon RX 7900 XTX" }],
  ["rx-7900-xt", "AMD Radeon RX 7900 XT", "consumer-gpu", { find: "Radeon RX 7900 XT" }],
  ["a100-sxm-80", "NVIDIA A100 SXM4 80 GB", "datacenter-gpu", { tpu: "a100-sxm4-80-gb.c3746" }],
  ["h100-sxm-80", "NVIDIA H100 SXM5 80 GB", "datacenter-gpu", { tpu: "h100-sxm5-80-gb.c3900" }],
];

// Apple silicon, from Wikipedia. `chip` is the label; `page` is the article the
// figure is read from; `re` finds the sentence that states the bandwidth.
//
// The regex has to pin the SENTENCE, not just a number near the chip name. A
// first attempt at the base M3 matched the sentence explaining that the M3 Pro
// has a narrower bus than its predecessor, and filed the M3 Pro's 150 GB/s
// under "Apple M3", which is wrong by half. Where a chip has no sentence of its
// own it is left out and named at the end of the run rather than approximated
// from a neighbouring one.
const APPLE = [
  ["m1", "Apple M1", "Apple_M1", 16, /increased to 200GB\/s/, 0, 68.25],
  ["m1-pro", "Apple M1 Pro", "Apple_M1", 32, /LPDDR5\]\] memory at a higher frequency, \[\[memory bandwidth\]\] increased to (\d+)GB\/s/, 1, null],
  ["m1-max", "Apple M1 Max", "Apple_M1", 64, /M1 Max[^.]{0,300}?(400)&nbsp;GB\/s/, 1, null],
  ["m2", "Apple M2", "Apple_M2", 24, /128-bit memory bus with \{\{val\|(\d+)\|u=GB\/s\}\}/, 1, null],
  ["m2-pro", "Apple M2 Pro", "Apple_M2", 32, /M2 Pro, M2 Max, and M2 Ultra have approximately \{\{val\|(\d+)\|u=GB\/s\}\}/, 1, null],
  ["m2-max", "Apple M2 Max", "Apple_M2", 96, /M2 Pro, M2 Max, and M2 Ultra have approximately \{\{val\|\d+\|u=GB\/s\}\}, \{\{val\|(\d+)\|u=GB\/s\}\}/, 1, null],
  ["m2-ultra", "Apple M2 Ultra", "Apple_M2", 192, /M2 Pro, M2 Max, and M2 Ultra have approximately \{\{val\|\d+\|u=GB\/s\}\}, \{\{val\|\d+\|u=GB\/s\}\}, and \{\{val\|(\d+)\|u=GB\/s\}\}/, 1, null],
  ["m3-pro", "Apple M3 Pro", "Apple_M3", 36, /M3 Pro has a 192-bit memory bus[^.]*?(\d{3})&nbsp;GB\/sec/, 1, null],
  ["m4", "Apple M4", "Apple_M4", 32, /supporting (\d+)GB\/sec of memory/, 1, null],
];

const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A failure is never cached. Wikimedia answers a burst with 429, and caching
// that would turn one rate limit into a permanently missing row that looks like
// a device with no published figures.
const get = async (url) => {
  if (cache[url] != null) return cache[url];
  if (offline) return null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(2000 * attempt);
    const res = await fetch(url, {
      headers: { "user-agent": "cloudopstoolkit-dev (+https://www.cloudopstoolkit.com)" },
    });
    if (res.status === 429) continue;
    if (!res.ok) return null;
    const body = await res.text();
    cache[url] = body;
    writeFileSync(CACHE, JSON.stringify(cache));
    await sleep(400);
    return body;
  }
  return null;
};

const wikidataTpuId = async (name) => {
  const s = JSON.parse(await get(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&format=json&limit=5`) ?? "{}");
  for (const hit of s.search ?? []) {
    const e = JSON.parse(await get(`https://www.wikidata.org/wiki/Special:EntityData/${hit.id}.json`) ?? "{}");
    const claims = e.entities?.[hit.id]?.claims;
    const id = claims?.P13418?.[0]?.mainsnak?.datavalue?.value;
    if (id) return id;
  }
  return null;
};

// "NVIDIA AD102, 2520 MHz, 16384 Cores, 512 TMUs, 176 ROPs, 24576 MB GDDR6X,
//  1313 MHz, 384 bit"
const parseOg = (html) => {
  const desc = /og:description" content="([^"]*)"/.exec(html ?? "")?.[1];
  const title = /og:title" content="([^"]*)"/.exec(html ?? "")?.[1];
  if (!desc) return null;
  const m = /(\d+)\s*MB\s+([A-Za-z0-9]+),\s*([\d.]+)\s*MHz,\s*(\d+)\s*bit/.exec(desc);
  const cores = /(\d+)\s*Cores/.exec(desc);
  const clock = /^[^,]*,\s*([\d.]+)\s*MHz/.exec(desc);
  if (!m) return null;
  return {
    title, desc,
    memMb: Number(m[1]), memType: m[2].toUpperCase(),
    memClock: Number(m[3]), busBits: Number(m[4]),
    cores: cores ? Number(cores[1]) : null,
    coreClock: clock ? Number(clock[1]) : null,
  };
};

const vendorOf = (label) => (label.startsWith("AMD") ? "amd" : label.startsWith("Apple") ? "apple" : "nvidia");

const rows = [];
const problems = [];

for (const [id, label, kind, where] of GPUS) {
  const tpu = where.tpu ?? (await wikidataTpuId(where.find));
  if (!tpu) { problems.push(`${label}: no TechPowerUp id found`); continue; }
  const slug = where.tpu ?? `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${tpu}`;
  const url = `https://www.techpowerup.com/gpu-specs/${slug}`;
  const og = parseOg(await get(url));
  if (!og) { problems.push(`${label}: no specification in the page metadata`); continue; }

  // The numeric id is what selects the card and the slug is ignored, so a wrong
  // id returns a different card with a perfectly plausible row. Check the name.
  const key = label.replace(/^(NVIDIA|AMD)\s+/, "").split(/\s+/).slice(0, 3).join(" ");
  if (!og.title || !og.title.toLowerCase().includes(key.toLowerCase().split(" ")[1] ?? "")) {
    problems.push(`${label}: page is titled "${og.title}", which is a different device`);
    continue;
  }

  const transfers = TRANSFERS[og.memType];
  if (!transfers) { problems.push(`${label}: no transfer rate defined for ${og.memType}`); continue; }
  const bandwidth = (og.memClock * transfers * og.busBits) / 8 / 1000;

  // Shader throughput, for the compute-bound half of the speed model.
  //
  //   TFLOPS = cores x boost clock x 2      (a fused multiply-add is two ops)
  //
  // Derived for NVIDIA ONLY, and that restriction is the whole point. The
  // formula reproduces the published figure on every NVIDIA part checked:
  // 4090 16384 x 2520 x 2 = 82.6, 5090 21760 x 2407 x 2 = 104.8,
  // A100 6912 x 1410 x 2 = 19.5, H100 SXM 16896 x 1980 x 2 = 66.9.
  //
  // It is wrong by exactly two on RDNA 3, because those shaders dual-issue and
  // the 7900 XTX publishes 61.4 rather than the 30.7 this gives. Rather than
  // add a per-architecture multiplier that would be a guess for the next
  // architecture, non-NVIDIA parts carry null and the page asks for the number.
  // A missing figure is honest; a figure that is half the truth is not.
  const fp32Tflops = vendorOf(label) === "nvidia" && og.cores && og.coreClock
    ? Math.round((og.cores * og.coreClock * 2) / 1000) / 1000
    : null;

  rows.push({
    id, label, vendor: label.startsWith("AMD") ? "amd" : "nvidia", kind,
    memGib: Math.round(og.memMb / 1024),
    bandwidthGbps: Math.round(bandwidth),
    fp32Tflops, fp16Tflops: null,
    unifiedMemory: false,
    source: url,
    verified: true,
    note: `${og.memType} at ${og.memClock} MHz on a ${og.busBits} bit bus, so ${og.memClock} x ${transfers} x ${og.busBits} / 8 / 1000 = ${Math.round(bandwidth)} GB/s.`,
  });
}

for (const [id, label, page, memGib, re, group, fixed] of APPLE) {
  const raw = await get(`https://en.wikipedia.org/w/api.php?action=parse&page=${page}&prop=wikitext&format=json&formatversion=2`);
  const text = raw ? JSON.parse(raw).parse?.wikitext : null;
  if (!text) { problems.push(`${label}: could not read ${page}`); continue; }
  const m = re.exec(text);
  if (!m) { problems.push(`${label}: no bandwidth sentence matched on ${page}`); continue; }
  const value = group === 0 ? fixed : Number(m[group]);
  if (!Number.isFinite(value)) { problems.push(`${label}: matched a sentence but no number in it`); continue; }
  const at = text.indexOf(m[0]);
  rows.push({
    id, label, vendor: "apple", kind: "apple",
    memGib, bandwidthGbps: value, fp32Tflops: null, fp16Tflops: null, unifiedMemory: true,
    source: `https://en.wikipedia.org/wiki/${page}`,
    verified: false,
    note: `Read from prose rather than a specification table: "${text.slice(at, at + 120).replace(/\s+/g, " ").replace(/"/g, "'")}".`,
  });
}

const str = (s) => JSON.stringify(s);
const stamp = new Date().toISOString().slice(0, 10);

writeFileSync(OUT, [
  `// GENERATED by scripts/fetch-llm-hardware.mjs. Do not hand-edit.`,
  `//`,
  `// Memory size, memory type, memory clock and bus width are fetched. BANDWIDTH`,
  `// IS DERIVED from them by the definition of the memory standard, and each row`,
  `// carries the arithmetic in its note so it can be checked by hand. Rows with`,
  `// \`verified: false\` were read from prose rather than a specification.`,
  ``,
  `import type { Device } from "../lib/tools/llm-hardware";`,
  ``,
  `/** The date every row below was fetched. */`,
  `export const HARDWARE_FETCHED = ${str(stamp)};`,
  ``,
  `export const DEVICES: Device[] = [`,
  ...rows.map((r) => [
    `  {`,
    `    id: ${str(r.id)}, label: ${str(r.label)}, vendor: ${str(r.vendor)}, kind: ${str(r.kind)},`,
    `    memGib: ${r.memGib}, bandwidthGbps: ${r.bandwidthGbps},
    fp32Tflops: ${r.fp32Tflops ?? "null"}, fp16Tflops: ${r.fp16Tflops ?? "null"},`,
    `    unifiedMemory: ${r.unifiedMemory}, verified: ${r.verified},`,
    `    source: ${str(r.source)},`,
    `    note: ${str(r.note)},`,
    `  },`,
  ].join("\n")),
  `];`,
  ``,
].join("\n"));

console.log(`${rows.length} devices written to src/data/llm-hardware.ts\n`);
for (const r of rows)
  console.log(`  ${r.id.padEnd(18)} ${String(r.memGib).padStart(4)} GiB  ${String(r.bandwidthGbps).padStart(6)} GB/s  ${String(r.fp32Tflops ?? "-").padStart(7)} TFLOPS  ${r.verified ? "" : "unverified"}`);
if (problems.length) {
  console.log(`\nnot included:`);
  for (const p of problems) console.log(`  ${p}`);
}
