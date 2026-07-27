// Unix timestamp conversion, both directions.
//
// The interesting problem is units. A bare number could be seconds,
// milliseconds, microseconds or nanoseconds, and getting it wrong puts you in
// 1970 or the year 56000. Digit count identifies it reliably for any date in a
// plausible range, so this guesses and then *says what it guessed*, which is
// the part most converters skip.

import type { AnalysisResult, Finding } from "./findings";

type Unit = "seconds" | "milliseconds" | "microseconds" | "nanoseconds";

const UNIT_DIVISOR: Record<Unit, number> = {
  seconds: 1,
  milliseconds: 1_000,
  microseconds: 1_000_000,
  nanoseconds: 1_000_000_000,
};

/** Digit count is a reliable discriminator for anything from 2001 to 2286. */
const guessUnit = (digits: number): Unit => {
  if (digits <= 11) return "seconds";
  if (digits <= 14) return "milliseconds";
  if (digits <= 17) return "microseconds";
  return "nanoseconds";
};

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

const iso = (d: Date): string =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T` +
  `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.` +
  `${pad(d.getUTCMilliseconds(), 3)}Z`;

const relative = (ms: number): string => {
  const diff = ms - Date.now();
  const future = diff > 0;
  const abs = Math.abs(diff);

  const units: Array<[number, string]> = [
    [1000, "second"],
    [60_000, "minute"],
    [3_600_000, "hour"],
    [86_400_000, "day"],
    [604_800_000, "week"],
    [2_629_800_000, "month"],
    [31_557_600_000, "year"],
  ];

  let value = abs / 1000;
  let name = "second";
  for (const [size, label] of units) {
    if (abs >= size) {
      value = abs / size;
      name = label;
    }
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  const plural = rounded === 1 ? "" : "s";
  return future ? `in ${rounded} ${name}${plural}` : `${rounded} ${name}${plural} ago`;
};

const row = (label: string, value: string): string =>
  `  ${label.padEnd(22)}${value}`;

const render = (ms: number, unit: Unit | null): string => {
  const d = new Date(ms);
  const lines: string[] = [];

  if (unit) lines.push(row("read as", unit));
  lines.push(row("ISO 8601 (UTC)", iso(d)));
  lines.push(row("RFC 2822", d.toUTCString()));
  lines.push(
    row(
      "local time",
      d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" }),
    ),
  );
  lines.push(row("relative", relative(ms)));
  lines.push("");
  lines.push(row("seconds", String(Math.floor(ms / 1000))));
  lines.push(row("milliseconds", String(ms)));
  lines.push(row("microseconds", String(ms * 1000)));
  lines.push("");
  lines.push(row("day of week", d.toLocaleDateString(undefined, { weekday: "long" })));
  lines.push(
    row(
      "day of year",
      String(
        Math.floor(
          (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
            Date.UTC(d.getUTCFullYear(), 0, 0)) /
            86_400_000,
        ),
      ),
    ),
  );
  lines.push(row("ISO week", isoWeek(d)));

  return lines.join("\n");
};

const isoWeek = (d: Date): string => {
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${pad(week)}`;
};

export const analyzeTimestamp = (src: string): AnalysisResult => {
  const input = src.trim().split("\n")[0]?.trim() ?? "";

  if (input === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a Unix timestamp, or a date like 2026-07-27T10:30:00Z. Units are detected automatically.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // --- a bare number: a timestamp in some unit -----------------------------
  if (/^-?\d+(\.\d+)?$/.test(input)) {
    const negative = input.startsWith("-");
    const digits = input.replace(/^-/, "").split(".")[0]!.length;
    const unit = guessUnit(digits);
    const ms = (Number(input) / UNIT_DIVISOR[unit]) * 1000;

    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) {
      return {
        verdict: {
          ok: false,
          title: "Out of range",
          detail:
            "JavaScript dates cover roughly 271821 BC to 275760 AD. This value is outside that, so it is almost certainly in different units than it appears, or not a timestamp at all.",
        },
        findings: [],
      };
    }

    // The ambiguity warning is the whole point of the tool.
    if (digits === 10) {
      findings.push({
        id: "TS_UNIT_SECONDS",
        severity: "info",
        lens: "validity",
        title: "10 digits, so read as seconds",
        resource: "input",
        detail:
          "Ten digits is seconds for any date between 2001 and 2286. If this actually came from a system emitting milliseconds, the real date is 1970 and you would not notice from the output alone.",
        fix: "Check the producer. Java, JavaScript and Kafka emit milliseconds; Go, Python, Postgres and most Unix tooling emit seconds.",
      });
    } else if (digits === 13) {
      findings.push({
        id: "TS_UNIT_MILLIS",
        severity: "info",
        lens: "validity",
        title: "13 digits, so read as milliseconds",
        resource: "input",
        detail:
          "Thirteen digits is milliseconds for any modern date. Passing this to a function expecting seconds lands you in the year 56000, which at least fails loudly.",
        fix: "Divide by 1000 for anything expecting seconds, such as a JWT exp claim.",
      });
    } else if (digits === 11 || digits === 12) {
      findings.push({
        id: "TS_UNIT_AMBIGUOUS",
        severity: "medium",
        lens: "validity",
        title: `${digits} digits is genuinely ambiguous`,
        resource: "input",
        detail:
          digits === 11
            ? "Eleven digits as seconds is a date in 5138. As milliseconds it is 1970. Neither is likely, so the units are probably not what they appear."
            : "Twelve digits as seconds is far in the future; as milliseconds it is 2001. The reading below assumes milliseconds.",
        fix: "Confirm the unit with whatever produced the value rather than trusting the guess.",
      });
    }

    if (negative) {
      findings.push({
        id: "TS_NEGATIVE",
        severity: "medium",
        lens: "validity",
        title: "Negative timestamp, so a date before 1970",
        resource: "input",
        detail:
          "Valid, and poorly handled in practice. Plenty of libraries and databases reject negative epoch values or wrap them, so a birth date stored this way breaks in places you will not expect.",
        fix: "Store historical dates as an ISO string or a date type, not an epoch offset.",
      });
    }

    const seconds = ms / 1000;
    if (unit === "seconds" && seconds > 2_147_483_647) {
      findings.push({
        id: "TS_2038",
        severity: "high",
        lens: "validity",
        title: "Past the 32-bit signed limit (19 January 2038)",
        resource: "input",
        detail:
          "This is beyond what a signed 32-bit time_t can hold. Anything still using one wraps to 1901 here. It sounds like a distant problem and is not: a 20-year expiry or retention date set today already crosses it.",
        fix: "Make sure the whole path uses 64-bit time. Check embedded devices, older MySQL TIMESTAMP columns, and any C code with a bare time_t.",
      });
    }

    if (unit === "seconds" && seconds > 0 && seconds < 86_400) {
      findings.push({
        id: "TS_SUSPICIOUS_SMALL",
        severity: "medium",
        lens: "validity",
        title: "This is 1 January 1970, which usually means a bug",
        resource: "input",
        detail:
          "A value this small is almost always a duration that was mistaken for a timestamp, or a millisecond value divided by 1000 twice.",
        fix: "Check whether the producer meant a duration in seconds rather than a point in time.",
      });
    }

    return {
      verdict: {
        ok: true,
        title: iso(new Date(ms)),
        detail: `Read as ${unit}. ${relative(ms)}. Every other representation is below, including your local timezone.`,
      },
      findings,
      formatted: render(ms, unit),
      formattedLabel: "All representations",
      formattedNote:
        "UTC unless a line says otherwise. Local time uses this browser's timezone.",
      formattedApply: false,
    };
  }

  // --- a date string: convert to epoch -------------------------------------
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) {
    return {
      verdict: {
        ok: false,
        title: "Could not read that",
        detail:
          "It is neither a number nor a date this browser recognises. ISO 8601 (2026-07-27T10:30:00Z) always works; anything else depends on the browser, which is itself a good reason to use ISO everywhere.",
      },
      findings: [],
    };
  }

  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(input)) {
    findings.push({
      id: "TS_NO_TIMEZONE",
      severity: "medium",
      lens: "validity",
      title: "No timezone in the input, so this browser's zone was assumed",
      resource: "input",
      detail:
        "A date string without an offset is interpreted differently depending on the format and the runtime: date-only ISO strings are treated as UTC, while date-and-time strings without an offset are treated as local. That inconsistency is in the specification, not the browser.",
      fix: "Always include an offset or a trailing Z. It removes the ambiguity entirely.",
    });
  }

  return {
    verdict: {
      ok: true,
      title: String(Math.floor(parsed.getTime() / 1000)),
      detail: `Unix seconds for ${iso(parsed)}. ${relative(parsed.getTime())}. Milliseconds and the other formats are below.`,
    },
    findings,
    formatted: render(parsed.getTime(), null),
    formattedLabel: "All representations",
    formattedApply: false,
  };
};
