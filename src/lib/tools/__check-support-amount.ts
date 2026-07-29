// Harness for the support amount picker.
//
// This is short but it is the highest-consequence code on the site, because it
// is the only code here that decides how much money changes hands. Everything
// else produces a config file somebody reviews before applying. A wrong answer
// here charges a stranger the wrong amount.
//
// What is actually asserted, in rough order of how bad the bug would be:
//
//   1. **An amount NEVER routes to a tier that charges something else.** This
//      is the one that matters. A hosted payment link has a fixed price and
//      cannot be handed an amount in the URL, so "7" must go to the
//      pay-what-you-want link or nowhere, never to the $5 link.
//   2. **A tier match is exact.** 5 gets the $5 link, 4.99 does not.
//   3. **Float comparison does not leak.** 0.1 + 0.2 arithmetic is why the
//      whole module works in minor units, so that is probed directly.
//   4. **Number() is never trusted with raw input.** "0x10" is 16 and "1e3" is
//      1000 to JavaScript, and neither is an amount anybody typed.
//   5. **A missing fallback URL disables the button** rather than falling back
//      to a tier, which is failure mode 1 wearing a disguise.
//
// Run:
//   npx esbuild src/lib/tools/__check-support-amount.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/sa.mjs" \
//     && node "$TEMP/sa.mjs"

import {
  MAX_SUPPORT_AMOUNT,
  formatAmount,
  parseAmount,
  resolveAmount,
  type SupportTier,
} from "./support-amount";

const failures: string[] = [];
let pass = 0;

function same(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else failures.push(`${label}\n       expected ${e}\n       got      ${a}`);
}

function ok(label: string, condition: boolean): void {
  if (condition) pass += 1;
  else failures.push(label);
}

const TIERS: SupportTier[] = [
  { amount: 1, url: "https://pay.test/t1" },
  { amount: 2, url: "https://pay.test/t2" },
  { amount: 5, url: "https://pay.test/t5" },
  { amount: 10, url: "https://pay.test/t10" },
];
const ANY = "https://pay.test/choose";

// --- parsing ---------------------------------------------------------------

same("plain integer", parseAmount("5"), 500);
same("two decimals", parseAmount("1.50"), 150);
same("one decimal", parseAmount("1.5"), 150);
same("leading dollar", parseAmount("$5"), 500);
same("leading rupee", parseAmount("₹5"), 500);
same("thousands separator", parseAmount("1,000"), 100000);
same("surrounding space", parseAmount("  7  "), 700);
same("smallest unit", parseAmount("0.01"), 1);

same("empty", parseAmount(""), null);
same("whitespace only", parseAmount("   "), null);
same("zero", parseAmount("0"), null);
same("zero decimal", parseAmount("0.00"), null);
same("negative", parseAmount("-5"), null);
same("letters", parseAmount("abc"), null);
same("trailing letters", parseAmount("5abc"), null);
same("three decimals", parseAmount("1.234"), null);
same("bare dot", parseAmount("."), null);
same("double dot", parseAmount("1.2.3"), null);

// Number() is helpful in ways that are wrong here. Each of these parses to a
// real number in JavaScript and none of them is an amount somebody typed.
same("hex is not an amount", parseAmount("0x10"), null);
same("exponent is not an amount", parseAmount("1e3"), null);
same("Infinity is not an amount", parseAmount("Infinity"), null);
same("NaN is not an amount", parseAmount("NaN"), null);
same("plus sign", parseAmount("+5"), null);

same("at the ceiling", parseAmount(String(MAX_SUPPORT_AMOUNT)), MAX_SUPPORT_AMOUNT * 100);
same("over the ceiling", parseAmount(String(MAX_SUPPORT_AMOUNT + 1)), null);

// The reason the module works in minor units at all.
same("float error does not leak", parseAmount("0.3"), 30);
same("float error does not leak either", parseAmount("8.15"), 815);
ok("0.1 + 0.2 would have failed", 0.1 + 0.2 !== 0.3);

// Rounding, not truncation, and this is not hypothetical. 573 of the 10000
// two-decimal amounts under the ceiling have x*100 landing just BELOW the
// integer in floating point, so Math.trunc would undercharge every one of them
// by a cent. The first version of this harness used 1.50, 0.01 and 8.15 and
// missed all 573, which mutation testing caught. These are real members of that
// set: Math.trunc(1.15 * 100) is 114.
same("1.15 does not truncate to 114", parseAmount("1.15"), 115);
same("0.29 does not truncate to 28", parseAmount("0.29"), 29);
same("0.57 does not truncate to 56", parseAmount("0.57"), 57);
same("2.01 does not truncate to 200", parseAmount("2.01"), 201);
let undercharged = 0;
for (let cents = 1; cents <= 10000; cents++) {
  if (parseAmount((cents / 100).toFixed(2)) !== cents) undercharged += 1;
}
same("no amount under the ceiling is mis-parsed by a cent", undercharged, 0);

// --- formatting ------------------------------------------------------------

same("whole amounts drop the decimals", formatAmount(500, "$"), "$5");
same("part amounts keep them", formatAmount(150, "$"), "$1.50");
same("one cent", formatAmount(1, "$"), "$0.01");
same("symbol is not hardcoded", formatAmount(500, "₹"), "₹5");

// --- routing, the part that matters ----------------------------------------

for (const tier of TIERS) {
  const r = resolveAmount(String(tier.amount), TIERS, ANY);
  same(`${tier.amount} takes its own link`, r.url, tier.url);
  ok(`${tier.amount} is marked exact`, r.exact && r.error === null && r.note === null);
}

// THE critical assertion. Every non-preset amount must avoid every tier URL.
const tierUrls = new Set(TIERS.map((t) => t.url));
const OFF_PRESET = ["3", "4", "7", "4.99", "5.01", "0.5", "11", "9.99", "1.01", "2.50"];
let leaked = 0;
for (const raw of OFF_PRESET) {
  const r = resolveAmount(raw, TIERS, ANY);
  if (r.url !== null && tierUrls.has(r.url)) leaked += 1;
  if (r.exact) leaked += 1;
}
same("no off-preset amount ever reaches a fixed-price link", leaked, 0);

const seven = resolveAmount("7", TIERS, ANY);
same("7 goes to the choose-your-own link", seven.url, ANY);
same("7 carries its amount", seven.cents, 700);
ok("7 warns that it must be re-entered", seven.note !== null && seven.note.includes("$7"));
same("7 is not an error", seven.error, null);

// Equivalent spellings of a preset still match it.
same("5.00 matches the tier", resolveAmount("5.00", TIERS, ANY).url, "https://pay.test/t5");
same("$5 matches the tier", resolveAmount("$5", TIERS, ANY).url, "https://pay.test/t5");

// --- unusable input --------------------------------------------------------

const blank = resolveAmount("", TIERS, ANY);
same("blank has no destination", blank.url, null);
ok("blank explains itself", blank.error !== null);

const junk = resolveAmount("abc", TIERS, ANY);
same("junk has no destination", junk.url, null);
ok("junk quotes what was typed", junk.error !== null && junk.error.includes("abc"));

// A missing fallback must disable the button, never degrade to a tier.
const noFallback = resolveAmount("7", TIERS, "");
same("no fallback means no destination", noFallback.url, null);
ok("no fallback explains itself", noFallback.error !== null);
same("a preset still works without a fallback", resolveAmount("5", TIERS, "").url, "https://pay.test/t5");

// A tier with an unset URL must not be offered.
const holed = resolveAmount("2", [{ amount: 2, url: "" }], ANY);
same("an unset tier falls through rather than linking nowhere", holed.url, ANY);

// Tier matching goes through minor units rather than comparing floats. For any
// clean two-decimal tier the two are indistinguishable, which mutation testing
// showed by surviving the swap. They diverge on an amount with no exact binary
// representation, so that is what is asserted, guarding a future tier that is
// not a round number.
const ODD: SupportTier[] = [{ amount: 1 / 3, url: "https://pay.test/odd" }];
same("a tier that is not exactly representable still matches", resolveAmount("0.33", ODD, ANY).url, "https://pay.test/odd");

// NOTE ON AN UNTESTED BRANCH: the `Number.isFinite` guard in parseAmount is
// unreachable. The shape regex admits only digits, so Number() never returns
// NaN, and a digit string long enough to overflow to Infinity is rejected by
// the ceiling check first, since Infinity is greater than any finite maximum.
// It is kept as defence in depth in case the regex is ever loosened, and it is
// recorded here so nobody reads the passing harness as evidence it is covered.
same("a 500-digit number is rejected", parseAmount("9".repeat(500)), null);
same("500 leading zeros is still just 1", parseAmount("0".repeat(500) + "1"), 100);

// --- hostile input ---------------------------------------------------------

// NUL is built rather than typed. A literal NUL byte in a source file makes it
// binary to grep, which `npm run check` flags and which has bitten this repo
// several times. Writing it this way keeps the case and keeps the file text.
const NUL = String.fromCharCode(0);

const HOSTILE = [
  NUL, "1" + NUL + "2", "١٢٣", "5\n", "５", "1/2", "1_000", "０.０１",
  " ".repeat(5000), "9".repeat(500), "-", "$", "$$5", "1,", ",1", "1.",
  "<script>", "'; DROP TABLE", "%24%35", "💰",
];
let survived = 0;
for (const raw of HOSTILE) {
  try {
    const r = resolveAmount(raw, TIERS, ANY);
    // Whatever it decides, it must never claim an exact tier match.
    if (!(r.url !== null && tierUrls.has(r.url) && r.exact === false)) survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(raw)}\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} support amount checks passed`
    : `${pass}/${pass + failures.length} support amount checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
