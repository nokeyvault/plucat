// FNV-1a 64-bit, on its own, with no dependencies.
//
// It lived in `prometheus-relabel.ts`, which is the right home for the rule
// that uses it and the wrong home for anything else to import. That module's
// first line is `import { load } from "js-yaml"`, so a second tool reaching in
// for a fifteen-line hash pulled a YAML parser behind it.
//
// Production hid the mistake: the bundler tree-shakes the unused half away and
// the shipped chunk is small. The dev server does not bundle, so the page
// imported js-yaml through the optimizer on first load, and while that
// resolution was pending or stale the page's whole module graph failed. Nothing
// threw a visible error. The tool simply did not respond to any button, because
// the script that wires them up never ran.
//
// The lesson is worth keeping: a shared helper living inside a heavyweight
// module is a dependency edge that only appears at runtime, and only in dev.
// Small, dependency-free things belong in small, dependency-free files.

/**
 * FNV-1a 64-bit, which is what Prometheus `hashmod` uses.
 *
 * BigInt rather than a pair of 32-bit halves. The 64-bit multiply overflows a
 * double at the first step, so a Number implementation returns plausible
 * garbage: it produces a number, distributes targets, and does not match what
 * Prometheus computes, which is the worst possible failure for a shard key.
 *
 * Checked against published vectors in `__check-prometheus-relabel.ts`.
 */
export const fnv1a64 = (input: string): bigint => {
  const PRIME = 1099511628211n;
  const MASK = (1n << 64n) - 1n;
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte);
    hash = (hash * PRIME) & MASK;
  }
  return hash;
};
