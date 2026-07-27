// Kubernetes resource quantities: what a value actually means, and which of
// them the API server will refuse.
//
// This one page covers what would otherwise be three thin ones (a millicore
// converter, a Mi/MB converter and a quantity validator), because they are the
// same arithmetic asked three ways and splitting them would put the same
// answer behind three different searches.
//
// The failure mode worth the page is `memory: 500m`. It is valid, the API
// server accepts it, and it means half a byte, because `m` is milli in
// Kubernetes and mega in almost every other tool a person has used that week.
// The pod is OOMKilled instantly and the manifest looks fine in review.
//
// All arithmetic here is exact. Quantities go up to Ei (2^60), which is past
// the range where a double stays an integer, and a converter that is 1 byte
// out on a Pi value is a converter nobody should trust. Values are carried as
// a sign, a bigint of digits and a decimal scale, and every conversion is a
// multiply by a power of two or ten, both of which that representation does
// without loss.

import type { AnalysisResult, Finding, Severity } from "./findings";

// --- exact decimal ---------------------------------------------------------

/** value = (neg ? -1 : 1) * digits / 10^scale. A negative scale multiplies. */
interface Dec {
  neg: boolean;
  digits: bigint;
  scale: number;
}

const decZero = (): Dec => ({ neg: false, digits: 0n, scale: 0 });

/** Multiply by 10^n. Free: it is only a change of scale. */
const mulPow10 = (d: Dec, n: number): Dec => ({ ...d, scale: d.scale - n });

/** Multiply by 2^n. Exact, because bigint multiplication is exact. */
const mulPow2 = (d: Dec, n: number): Dec => ({
  ...d,
  digits: d.digits * 2n ** BigInt(n),
});

/** Divide by 2^n. Also exact: x/2^n === x*5^n/10^n. */
const divPow2 = (d: Dec, n: number): Dec => ({
  ...d,
  digits: d.digits * 5n ** BigInt(n),
  scale: d.scale + n,
});

const divPow10 = (d: Dec, n: number): Dec => ({ ...d, scale: d.scale + n });

const isZero = (d: Dec): boolean => d.digits === 0n;

/** Strip trailing zeros so 1.500 and 1.5 render the same. */
const normalize = (d: Dec): Dec => {
  let { digits, scale } = d;
  while (scale > 0 && digits !== 0n && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }
  return { neg: d.neg, digits, scale };
};

/** Whole number of the given magnitude, or null. Used for "is this exact". */
const asInteger = (d: Dec): bigint | null => {
  const n = normalize(d);
  if (n.scale > 0) return null;
  const v = n.digits * 10n ** BigInt(-n.scale);
  return n.neg ? -v : v;
};

/** Full exact decimal expansion. Can be long; callers round for display. */
const decToString = (input: Dec): string => {
  const d = normalize(input);
  const sign = d.neg && d.digits !== 0n ? "-" : "";

  if (d.scale <= 0) {
    return sign + (d.digits * 10n ** BigInt(-d.scale)).toString();
  }

  let digits = d.digits.toString();
  if (digits.length <= d.scale) {
    digits = "0".repeat(d.scale - digits.length + 1) + digits;
  }
  const int = digits.slice(0, digits.length - d.scale);
  const frac = digits.slice(digits.length - d.scale).replace(/0+$/, "");
  return sign + int + (frac ? `.${frac}` : "");
};

/**
 * Rounded for display, with `~` when rounding actually lost something. The
 * marker matters: 1 byte expressed in Gi is a 30-digit decimal, and printing
 * a clean-looking 0 for it would be a lie of exactly the kind this tool is
 * meant to catch elsewhere.
 */
const decDisplay = (d: Dec, maxFrac = 6): string => {
  const exact = decToString(d);
  const dot = exact.indexOf(".");
  if (dot === -1) return exact;

  const frac = exact.length - dot - 1;
  if (frac <= maxFrac) return exact;

  // Round half up on the string, so no double ever enters the pipeline.
  const n = normalize(d);
  const drop = n.scale - maxFrac;
  const pow = 10n ** BigInt(drop);
  const q = n.digits / pow;
  const r = n.digits % pow;
  const rounded = r * 2n >= pow ? q + 1n : q;
  const back = decToString({ neg: n.neg, digits: rounded, scale: maxFrac });
  return `~${back}`;
};

// --- parsing ---------------------------------------------------------------

/**
 * The suffixes apimachinery accepts. `k` is lowercase and `K` is not a
 * suffix at all, which is the second most common rejection after MB.
 */
const DECIMAL_SUFFIX: Record<string, number> = {
  n: -9,
  u: -6,
  m: -3,
  "": 0,
  k: 3,
  M: 6,
  G: 9,
  T: 12,
  P: 15,
  E: 18,
};

const BINARY_SUFFIX: Record<string, number> = {
  Ki: 10,
  Mi: 20,
  Gi: 30,
  Ti: 40,
  Pi: 50,
  Ei: 60,
};

export type QuantityKind = "cpu" | "memory" | "unknown";

export interface ParsedQuantity {
  /** As written. */
  source: string;
  /** The numeric part before any suffix. */
  mantissa: string;
  /** "Mi", "m", "" or "e3". */
  suffix: string;
  /** Exact value in the quantity's own base unit (bytes for memory, cores for CPU). */
  value: Dec;
  /** decimal SI, binary SI, or a scientific exponent. */
  family: "decimal" | "binary" | "exponent";
}

export interface QuantityError {
  source: string;
  reason: string;
  /** What to write instead, when there is an obvious intended value. */
  suggestion?: string;
}

/**
 * Parse a Kubernetes quantity the way apimachinery does, and say why when it
 * fails. The error strings are the product here: "invalid quantity" is what
 * kubectl already told them.
 */
export const parseQuantity = (
  raw: string,
): { ok: true; quantity: ParsedQuantity } | { ok: false; error: QuantityError } => {
  const source = raw.trim();

  if (source === "") {
    return { ok: false, error: { source: raw, reason: "Empty value." } };
  }

  const fail = (reason: string, suggestion?: string) =>
    ({ ok: false as const, error: { source, reason, suggestion } });

  if (/\s/.test(source)) {
    return fail(
      "A quantity cannot contain whitespace. `512 Mi` is two tokens, not one.",
      source.replace(/\s+/g, ""),
    );
  }

  const m = /^([+-]?)((?:[0-9]+)?(?:\.[0-9]*)?)(.*)$/.exec(source);
  if (!m) return fail("Not a number followed by a suffix.");

  const [, sign, mantissa, rest] = m;

  if (mantissa === "" || mantissa === ".") {
    return fail("There is no number here, only a suffix.");
  }
  if ((mantissa.match(/\./g) ?? []).length > 1) {
    return fail("More than one decimal point.");
  }

  // Digits and scale, straight off the written form. No parseFloat anywhere.
  const dot = mantissa.indexOf(".");
  const digitsText = mantissa.replace(".", "");
  const scale = dot === -1 ? 0 : mantissa.length - dot - 1;
  const base: Dec = {
    neg: sign === "-",
    digits: BigInt(digitsText === "" ? "0" : digitsText),
    scale,
  };

  // Scientific exponent. `E` alone is the exa suffix, `E5` is an exponent, and
  // apimachinery tells them apart exactly this way: by what follows.
  const exp = /^[eE]([+-]?[0-9]+)$/.exec(rest);
  if (exp) {
    const power = Number(exp[1]);
    if (!Number.isFinite(power) || Math.abs(power) > 4096) {
      return fail("The exponent is out of range.");
    }
    return {
      ok: true,
      quantity: {
        source,
        mantissa,
        suffix: rest,
        value: mulPow10(base, power),
        family: "exponent",
      },
    };
  }

  if (rest in BINARY_SUFFIX) {
    return {
      ok: true,
      quantity: {
        source,
        mantissa,
        suffix: rest,
        value: mulPow2(base, BINARY_SUFFIX[rest]),
        family: "binary",
      },
    };
  }

  if (rest in DECIMAL_SUFFIX) {
    return {
      ok: true,
      quantity: {
        source,
        mantissa,
        suffix: rest,
        value: mulPow10(base, DECIMAL_SUFFIX[rest]),
        family: "decimal",
      },
    };
  }

  // Named mistakes. Each of these is something a person writes because it is
  // what every other tool on their machine accepts.
  const lower = rest.toLowerCase();
  if (lower === "mb" || lower === "gb" || lower === "kb" || lower === "tb") {
    const swap: Record<string, string> = { kb: "Ki", mb: "Mi", gb: "Gi", tb: "Ti" };
    return fail(
      `\`${rest}\` is not a Kubernetes suffix. The API server rejects the manifest; it does not round down to \`${rest[0].toUpperCase()}\`.`,
      `${mantissa}${swap[lower]}`,
    );
  }
  if (lower === "b") {
    return fail(
      "Bytes have no suffix at all. `B` is not one, so `512B` is rejected where plain `512` is accepted.",
      mantissa,
    );
  }
  if (rest === "K") {
    return fail(
      "The kilo suffix is lowercase `k`. Uppercase `K` is not a suffix, and it is the only one in the set that is lowercase, which is why this is easy to get wrong.",
      `${mantissa}k`,
    );
  }
  if (/^[kmgtpe]i$/.test(rest) && rest !== rest[0].toUpperCase() + "i") {
    return fail(
      `Binary suffixes are capitalised: \`${rest[0].toUpperCase()}i\`, not \`${rest}\`.`,
      `${mantissa}${rest[0].toUpperCase()}i`,
    );
  }
  if (/^[a-zA-Z]+$/.test(rest)) {
    return fail(
      `\`${rest}\` is not one of the accepted suffixes. Valid ones are n, u, m, k, M, G, T, P, E and Ki, Mi, Gi, Ti, Pi, Ei.`,
    );
  }

  return fail(`Cannot read \`${rest}\` as a suffix.`);
};

// --- rendering one quantity ------------------------------------------------

const BINARY_STEPS: Array<[string, number]> = [
  ["Ei", 60],
  ["Pi", 50],
  ["Ti", 40],
  ["Gi", 30],
  ["Mi", 20],
  ["Ki", 10],
];

const DECIMAL_STEPS: Array<[string, number]> = [
  ["E", 18],
  ["P", 15],
  ["T", 12],
  ["G", 9],
  ["M", 6],
  ["k", 3],
];

/** Bytes in every binary unit that gives a value at or above 1. */
const binaryViews = (bytes: Dec): string[] =>
  BINARY_STEPS.filter(([, p]) => {
    const v = divPow2(bytes, p);
    return !isZero(v) && Number(decToString(v).replace("-", "").split(".")[0] || "0") >= 1;
  }).map(([label, p]) => `${decDisplay(divPow2(bytes, p), 4)}${label}`);

const decimalViews = (bytes: Dec): string[] =>
  DECIMAL_STEPS.filter(([, p]) => {
    const v = divPow10(bytes, p);
    return !isZero(v) && Number(decToString(v).replace("-", "").split(".")[0] || "0") >= 1;
  }).map(([label, p]) => `${decDisplay(divPow10(bytes, p), 4)}${label}`);

const pad = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - text.length));

export interface QuantityLine {
  /** The `cpu:` / `memory:` key, when the line carried one. */
  key?: string;
  raw: string;
  /** 1-based line in the pasted input. */
  line: number;
}

/**
 * Split a pasted block into quantities. Accepts a bare list, and also accepts
 * the `key: value` form so a resources block can be pasted straight out of a
 * manifest without editing it first.
 */
export const readQuantityLines = (src: string): QuantityLine[] => {
  const out: QuantityLine[] = [];

  src.split("\n").forEach((text, index) => {
    const stripped = text.replace(/#.*$/, "").trim();
    if (stripped === "") return;
    // Structural lines from a pasted manifest carry no value of their own.
    if (/^(resources|requests|limits|-)\s*:?$/.test(stripped)) return;

    const kv = /^-?\s*([A-Za-z0-9._/-]+)\s*:\s*(.+)$/.exec(stripped);
    if (kv) {
      out.push({ key: kv[1], raw: kv[2].trim().replace(/^["']|["']$/g, ""), line: index + 1 });
      return;
    }
    out.push({ raw: stripped.replace(/^["']|["']$/g, ""), line: index + 1 });
  });

  return out;
};

/** What resource is this, judged from the key it was written under. */
export const kindOf = (key?: string): QuantityKind => {
  if (!key) return "unknown";
  const k = key.toLowerCase();
  if (k.endsWith("cpu")) return "cpu";
  if (k.endsWith("memory") || k.includes("storage") || k.endsWith("ephemeral-storage")) {
    return "memory";
  }
  return "unknown";
};

// --- analysis --------------------------------------------------------------

const MILLI_MEMORY_HINT =
  "In Kubernetes `m` is milli, so this is a fraction of one byte. Docker's `-m 512m` means 512 megabytes and Kubernetes' `memory: 512m` means 0.512 bytes, which is why this is nearly always a translation error rather than a typo.";

export const analyzeQuantities = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste one quantity per line, or paste a resources block straight out of a manifest.",
      },
      findings: [],
    };
  }

  const lines = readQuantityLines(src);

  if (lines.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Every line was blank, a comment, or a bare key with no value.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let invalid = 0;

  for (const item of lines) {
    const kind = kindOf(item.key);
    const label = item.key ? `${item.key}: ${item.raw}` : item.raw;
    const result = parseQuantity(item.raw);

    if (!result.ok) {
      invalid += 1;
      findings.push({
        id: "K8S_QTY_INVALID",
        severity: "critical",
        lens: "validity",
        title: `\`${item.raw}\` is not a valid quantity`,
        resource: item.key ?? item.raw,
        line: item.line,
        detail: `${result.error.reason} The API server rejects the whole manifest, so nothing in the file is applied.`,
        fix: result.error.suggestion
          ? `Write \`${result.error.suggestion}\`.`
          : "Use a number with one of the accepted suffixes.",
      });
      rows.push(`${pad(label, 24)}  invalid: ${result.error.reason}`);
      continue;
    }

    const q = result.quantity;
    const value = q.value;

    if (kind === "cpu") {
      const milli = mulPow10(value, 3);
      const milliInt = asInteger(milli);
      rows.push(
        `${pad(label, 24)}  ${decDisplay(value, 6)} cores  =  ${decDisplay(milli, 4)}m`,
      );

      // CPU is stored with milli precision. Anything finer is refused outright
      // rather than rounded, which surprises people who write 0.0005.
      if (milliInt === null && !isZero(value)) {
        findings.push({
          id: "K8S_QTY_CPU_PRECISION",
          severity: "high",
          lens: "validity",
          title: `\`${q.source}\` is finer than CPU's smallest unit`,
          resource: item.key ?? q.source,
          line: item.line,
          detail:
            "CPU is quantised to 1m, one thousandth of a core. A value with more precision than that is rejected by the API server, not rounded to the nearest millicore.",
          fix: `Use ${decDisplay(milli, 0)}m or coarser.`,
        });
      }

      if (q.family === "binary") {
        findings.push({
          id: "K8S_QTY_CPU_BINARY",
          severity: "medium",
          lens: "validity",
          title: `\`${q.source}\` uses a binary suffix for CPU`,
          resource: item.key ?? q.source,
          line: item.line,
          detail:
            "It parses, because a quantity does not know what field it is in, but CPU is a count of cores and there is nothing for a power of two to be a power of two of. This is almost always a memory value that ended up on the wrong line.",
          fix: `If cores were meant, write ${decDisplay(value, 3)}. If this is a memory value, move it to the memory key.`,
        });
      }

      const asNumber = Number(decToString(value));
      if (asNumber > 0 && asNumber < 0.01) {
        findings.push({
          id: "K8S_QTY_CPU_TINY",
          severity: "medium",
          lens: "reliability",
          title: `\`${q.source}\` is ${decDisplay(milli, 2)}m of a core`,
          resource: item.key ?? q.source,
          line: item.line,
          detail:
            "That is a real request and the scheduler will honour it, but under CFS a share this small means the container is descheduled constantly. Startup in particular takes far longer than the same image does on a laptop.",
          fix: "10m is a realistic floor for anything that has to start up. Raise the request, or leave it unset and let the container be BestEffort deliberately.",
        });
      }
      continue;
    }

    // Memory, ephemeral storage, or a bare number. All of these are byte
    // counts, so the same table applies.
    const bytes = value;
    const exact = asInteger(bytes);
    const bin = binaryViews(bytes);
    const dec = decimalViews(bytes);
    const views = [...bin.slice(0, 2), ...dec.slice(0, 2)];
    rows.push(
      `${pad(label, 24)}  ${exact === null ? decDisplay(bytes, 6) : exact.toString()} bytes${
        views.length ? `  =  ${views.join("  =  ")}` : ""
      }`,
    );

    if (q.suffix === "m" || q.suffix === "u" || q.suffix === "n") {
      findings.push({
        id: "K8S_QTY_MEMORY_MILLI",
        severity: "critical",
        lens: "reliability",
        title: `\`${q.source}\` is ${decDisplay(bytes, 6)} bytes, not ${q.mantissa} megabytes`,
        resource: item.key ?? q.source,
        line: item.line,
        detail: `${MILLI_MEMORY_HINT} The manifest is accepted, the pod is admitted, and it is OOMKilled on the first allocation.`,
        fix: `Write \`${q.mantissa}Mi\` for ${q.mantissa} mebibytes, or \`${q.mantissa}M\` for ${q.mantissa} megabytes.`,
        evidence: `${item.key ?? "memory"}: ${q.source}`,
      });
    }

    if (exact === null && q.suffix !== "m" && q.suffix !== "u" && q.suffix !== "n") {
      findings.push({
        id: "K8S_QTY_FRACTIONAL_BYTES",
        severity: "low",
        lens: "validity",
        title: `\`${q.source}\` is not a whole number of bytes`,
        resource: item.key ?? q.source,
        line: item.line,
        detail:
          "Memory is a byte count, and a fractional one cannot be allocated. Kubernetes rounds a fractional byte quantity up to the next whole byte when it serialises the object, so what comes back out of the API is not what was written.",
        fix: "Round it yourself, so the stored value is the one you chose.",
      });
    }

    // The Mi-versus-M gap. Small at k, 7.4% at G, 12.6% at T, and it is
    // always in the direction of less memory than intended.
    if (q.family === "decimal" && q.suffix !== "" && q.suffix in DECIMAL_SUFFIX) {
      const power = DECIMAL_SUFFIX[q.suffix];
      if (power >= 3) {
        const binaryEquivalent = BINARY_STEPS.find(
          ([label]) => label[0].toLowerCase() === q.suffix.toLowerCase(),
        );
        if (binaryEquivalent) {
          const gap = ((1 - 10 ** power / 2 ** binaryEquivalent[1]) * 100).toFixed(1);
          findings.push({
            id: "K8S_QTY_DECIMAL_SUFFIX",
            severity: "low",
            lens: "reliability",
            title: `\`${q.source}\` is ${gap}% less than \`${q.mantissa}${binaryEquivalent[0]}\``,
            resource: item.key ?? q.source,
            line: item.line,
            detail: `\`${q.suffix}\` is the decimal suffix: a power of ten. \`${binaryEquivalent[0]}\` is the binary one, a power of two, and it is what every tool that reports memory usage on a node means. Mixing them is not an error, but a limit set in ${q.suffix} is smaller than the number in the JVM or Go flag next to it that was set in ${binaryEquivalent[0]}.`,
            fix: `Use \`${binaryEquivalent[0]}\` throughout unless you specifically meant powers of ten.`,
          });
        }
      }
    }

    if (kind === "unknown" && !item.key) {
      // Silence here rather than guess. A bare number is shown both ways in
      // the table and that is the whole answer.
    }
  }

  const valid = lines.length - invalid;

  return {
    verdict: {
      ok: invalid === 0,
      title:
        invalid === 0
          ? `${valid} quantit${valid === 1 ? "y" : "ies"} parsed`
          : `${invalid} of ${lines.length} would be rejected`,
      detail:
        invalid === 0
          ? "Every value is one the API server accepts. The conversions below are exact, not floating point."
          : "An invalid quantity fails the whole apply, not just the one field. The reason for each is in the findings.",
    },
    findings,
    formatted: `${rows.join("\n")}\n`,
    formattedLabel: "Every value, converted",
    formattedApply: false,
    formattedNote:
      "Binary units (Ki, Mi, Gi) are powers of two, decimal units (k, M, G) are powers of ten. A leading ~ means the exact value has more decimal places than are shown. CPU is reported in cores and millicores; everything else is a byte count.",
  };
};
