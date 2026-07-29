// Redis memory and TTL units.
//
// The memory half exists because of one genuinely surprising rule in
// redis.conf, stated in its own comment block and forgotten by almost everyone:
//
//     1k  => 1000 bytes          1kb => 1024 bytes
//     1m  => 1000000 bytes       1mb => 1024*1024 bytes
//     1g  => 1000000000 bytes    1gb => 1024*1024*1024 bytes
//
// The `b` is not decoration. `maxmemory 1g` and `maxmemory 1gb` differ by
// 73,741,824 bytes, and the one people mean is almost always `gb`. Writing `1g`
// where `1gb` was intended silently gives 7% less memory than planned, which
// surfaces much later as eviction that "started too early".
//
// Units are case insensitive, and a bare number is bytes.
//
// The TTL half is unit conversion plus the two sentinel values, which are the
// part that actually confuses people: TTL returns -1 for a key with no expiry
// and -2 for a key that does not exist. Those are not durations and converting
// them as though they were is how "-2 seconds" ends up in a dashboard.

export interface MemoryUnit {
  suffix: string;
  bytes: number;
  label: string;
}

/** Every suffix redis.conf accepts, longest first so `kb` wins over `k`. */
export const MEMORY_UNITS: MemoryUnit[] = [
  { suffix: "kb", bytes: 1024, label: "kibibytes (1024)" },
  { suffix: "mb", bytes: 1024 ** 2, label: "mebibytes (1024²)" },
  { suffix: "gb", bytes: 1024 ** 3, label: "gibibytes (1024³)" },
  { suffix: "k", bytes: 1000, label: "kilobytes (1000)" },
  { suffix: "m", bytes: 1000 ** 2, label: "megabytes (1000²)" },
  { suffix: "g", bytes: 1000 ** 3, label: "gigabytes (1000³)" },
  { suffix: "b", bytes: 1, label: "bytes" },
];

export interface MemoryParse {
  bytes: number | null;
  /** The suffix as written, so the report can echo it back. */
  suffix: string;
  unit?: MemoryUnit;
  error?: string;
  /**
   * Set when the value uses a decimal suffix where the binary one was almost
   * certainly meant, with the size of the mistake.
   */
  ambiguity?: { binary: number; differenceBytes: number; percent: number };
}

/**
 * Parse a redis.conf memory value.
 *
 * Redis itself parses this with `memtoull`, which accepts an optional decimal
 * point. A negative value is rejected here rather than clamped: `maxmemory -1`
 * is not "unlimited", it is a parse error in Redis too, and unlimited is
 * spelled `0`.
 */
export function parseMemory(input: string): MemoryParse {
  const text = input.trim().toLowerCase();
  if (text === "") return { bytes: null, suffix: "", error: "Enter a value." };

  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/.exec(text);
  if (match === null) {
    return {
      bytes: null,
      suffix: "",
      error: `"${input.trim()}" is not a number with an optional unit suffix.`,
    };
  }
  const [, numberText, suffix] = match;
  const value = Number(numberText);

  if (suffix === "") {
    return { bytes: Math.round(value), suffix: "", unit: MEMORY_UNITS[6] };
  }
  const unit = MEMORY_UNITS.find((u) => u.suffix === suffix);
  if (unit === undefined) {
    return {
      bytes: null,
      suffix,
      error: `"${suffix}" is not a unit Redis accepts. Use b, k, kb, m, mb, g or gb.`,
    };
  }

  const bytes = Math.round(value * unit.bytes);
  const result: MemoryParse = { bytes, suffix, unit };

  // The decimal-vs-binary trap, quantified rather than merely mentioned.
  if (suffix === "k" || suffix === "m" || suffix === "g") {
    const binaryUnit = MEMORY_UNITS.find((u) => u.suffix === `${suffix}b`);
    if (binaryUnit !== undefined) {
      const binary = Math.round(value * binaryUnit.bytes);
      result.ambiguity = {
        binary,
        differenceBytes: binary - bytes,
        percent: ((binary - bytes) / binary) * 100,
      };
    }
  }
  return result;
}

/** Render a byte count in every unit, so the comparison is the answer. */
export function formatBytes(bytes: number): Record<string, string> {
  const fmt = (n: number) =>
    n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(3);
  return {
    bytes: bytes.toLocaleString("en-US"),
    kb: `${fmt(bytes / 1024)} KiB`,
    mb: `${fmt(bytes / 1024 ** 2)} MiB`,
    gb: `${fmt(bytes / 1024 ** 3)} GiB`,
    k: `${fmt(bytes / 1000)} kB`,
    m: `${fmt(bytes / 1000 ** 2)} MB`,
    g: `${fmt(bytes / 1000 ** 3)} GB`,
  };
}

// --- TTL --------------------------------------------------------------------

/** What Redis returns for a key with no expiry. */
export const TTL_NO_EXPIRY = -1;
/** What Redis returns for a key that does not exist. */
export const TTL_NO_KEY = -2;

export type TtlUnit = "seconds" | "milliseconds";

export interface TtlParse {
  /** Milliseconds, or null when the input is a sentinel or unusable. */
  ms: number | null;
  sentinel?: "no-expiry" | "no-key";
  error?: string;
}

export function parseTtl(input: string, unit: TtlUnit): TtlParse {
  const text = input.trim();
  if (text === "") return { ms: null, error: "Enter a value." };

  // Sentinels first: these are replies, not durations, and converting them
  // produces a number that looks real and means nothing.
  if (text === "-1") return { ms: null, sentinel: "no-expiry" };
  if (text === "-2") return { ms: null, sentinel: "no-key" };

  // Accept a human duration as well as a bare number, since the round trip
  // people want is usually "how long is 604800" in one direction and "what do
  // I pass for 3 days" in the other.
  const human = parseDuration(text);
  if (human !== null) return { ms: human };

  if (!/^\d+(\.\d+)?$/.test(text)) {
    return { ms: null, error: `"${text}" is not a duration or a number of ${unit}.` };
  }
  const value = Number(text);
  return { ms: unit === "seconds" ? Math.round(value * 1000) : Math.round(value) };
}

const DURATION_UNITS: Array<[RegExp, number]> = [
  [/^(\d+(?:\.\d+)?)\s*ms$/, 1],
  [/^(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?$/, 1000],
  [/^(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?$/, 60_000],
  [/^(\d+(?:\.\d+)?)\s*h(?:ours?)?$/, 3_600_000],
  [/^(\d+(?:\.\d+)?)\s*d(?:ays?)?$/, 86_400_000],
  [/^(\d+(?:\.\d+)?)\s*w(?:eeks?)?$/, 604_800_000],
];

/** "3d", "12 hours", "90m" to milliseconds. Null when it is not a duration. */
export function parseDuration(text: string): number | null {
  const lower = text.trim().toLowerCase();
  for (const [pattern, scale] of DURATION_UNITS) {
    const m = pattern.exec(lower);
    if (m !== null) return Math.round(Number(m[1]) * scale);
  }
  return null;
}

/** A duration in words, largest unit first, for a report line. */
export function humanizeMs(ms: number): string {
  if (ms === 0) return "0";
  const parts: string[] = [];
  const units: Array<[string, number]> = [
    ["d", 86_400_000],
    ["h", 3_600_000],
    ["m", 60_000],
    ["s", 1000],
  ];
  let rest = ms;
  for (const [label, size] of units) {
    const n = Math.floor(rest / size);
    if (n > 0) {
      parts.push(`${n}${label}`);
      rest -= n * size;
    }
  }
  if (rest > 0) parts.push(`${rest}ms`);
  return parts.join(" ");
}

/** Which command takes this value, which is the question behind the question. */
export function ttlCommands(ms: number): Array<{ command: string; note: string }> {
  const seconds = ms / 1000;
  const whole = Number.isInteger(seconds);
  return [
    {
      command: `EXPIRE key ${whole ? seconds : Math.round(seconds)}`,
      note: whole
        ? "seconds"
        : `seconds, ROUNDED from ${seconds}. EXPIRE takes whole seconds, so sub-second precision is lost here`,
    },
    { command: `PEXPIRE key ${ms}`, note: "milliseconds, exact" },
    {
      command: `SET key value EX ${whole ? seconds : Math.round(seconds)}`,
      note: "set and expire in one round trip, which is also atomic",
    },
    { command: `SET key value PX ${ms}`, note: "the same, in milliseconds" },
  ];
}
