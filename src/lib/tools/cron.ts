// Cron expression parsing, explanation and next-run calculation.
//
// Everything here works in **UTC**, because that is what a Kubernetes CronJob
// does unless spec.timeZone is set, and "it ran at the wrong time" is almost
// always that. Local times are shown alongside so the difference is visible
// rather than assumed.
//
// The gotcha this exists for: when both day-of-month and day-of-week are
// restricted, cron ORs them rather than ANDing them. `0 0 13 * 5` is not
// "Friday the 13th", it is "the 13th, and also every Friday". That has caused
// more surprise production runs than any other cron mistake.

import type { AnalysisResult, Finding, Severity } from "./findings";
import type { Diagram } from "./diagram";

interface Field {
  name: string;
  min: number;
  max: number;
  /** Names accepted in place of numbers, lowercase, index-aligned to `min`. */
  names?: string[];
}

const FIELDS: Field[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  {
    name: "month",
    min: 1,
    max: 12,
    names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
  },
  {
    name: "day of week",
    min: 0,
    max: 7,
    names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
  },
];

const MACROS: Record<string, { expression: string; label: string }> = {
  "@yearly": { expression: "0 0 1 1 *", label: "once a year, at midnight on 1 January" },
  "@annually": { expression: "0 0 1 1 *", label: "once a year, at midnight on 1 January" },
  "@monthly": { expression: "0 0 1 * *", label: "once a month, at midnight on the 1st" },
  "@weekly": { expression: "0 0 * * 0", label: "once a week, at midnight on Sunday" },
  "@daily": { expression: "0 0 * * *", label: "once a day, at midnight" },
  "@midnight": { expression: "0 0 * * *", label: "once a day, at midnight" },
  "@hourly": { expression: "0 * * * *", label: "once an hour, on the hour" },
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// --- field parsing ---------------------------------------------------------

interface ParsedField {
  /** Every value this field matches. */
  values: Set<number>;
  /** Unrestricted, i.e. written as * or a full range. */
  wildcard: boolean;
  raw: string;
}

const parseField = (raw: string, field: Field): ParsedField | string => {
  const values = new Set<number>();
  const text = raw.trim().toLowerCase();
  if (text === "") return `The ${field.name} field is empty.`;

  const resolve = (token: string): number | null => {
    if (field.names) {
      const index = field.names.indexOf(token);
      if (index !== -1) return field.min === 1 ? index + 1 : index;
    }
    if (!/^\d+$/.test(token)) return null;
    return Number(token);
  };

  for (const part of text.split(",")) {
    if (part === "") return `The ${field.name} field has an empty item between commas.`;

    // step: <range>/<n>
    const [rangeText = "", stepText, ...rest] = part.split("/");
    if (rest.length > 0) return `"${part}" has more than one / in the ${field.name} field.`;

    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
        return `"${stepText}" is not a valid step in the ${field.name} field. A step is a positive whole number after the slash.`;
      }
      step = Number(stepText);
    }

    let start: number;
    let end: number;

    if (rangeText === "*") {
      start = field.min;
      end = field.max;
    } else if (rangeText.includes("-")) {
      const [fromText = "", toText = ""] = rangeText.split("-");
      const from = resolve(fromText);
      const to = resolve(toText);
      if (from === null) return `"${fromText}" is not a valid ${field.name}.`;
      if (to === null) return `"${toText}" is not a valid ${field.name}.`;
      start = from;
      end = to;
    } else {
      const value = resolve(rangeText);
      if (value === null) {
        return field.names
          ? `"${rangeText}" is not a valid ${field.name}. Use a number ${field.min} to ${field.max}, or a name like ${field.names[0]}.`
          : `"${rangeText}" is not a valid ${field.name}. Use a number ${field.min} to ${field.max}.`;
      }
      start = value;
      // A bare value with a step means "from here to the end", e.g. 5/10.
      end = stepText === undefined ? value : field.max;
    }

    if (start < field.min || start > field.max) {
      return `${start} is out of range for ${field.name}: it must be ${field.min} to ${field.max}.`;
    }
    if (end < field.min || end > field.max) {
      return `${end} is out of range for ${field.name}: it must be ${field.min} to ${field.max}.`;
    }
    if (end < start) {
      return `The range ${start}-${end} in the ${field.name} field runs backwards. Wrapping ranges are not supported: write it as two items separated by a comma.`;
    }

    for (let value = start; value <= end; value += step) values.add(value);
  }

  // Sunday is both 0 and 7 in the day-of-week field.
  if (field.name === "day of week" && values.has(7)) {
    values.delete(7);
    values.add(0);
  }

  const spans = field.max - field.min + 1;
  return {
    values,
    wildcard: text === "*" || values.size >= (field.name === "day of week" ? 7 : spans),
    raw: raw.trim(),
  };
};

// --- description -----------------------------------------------------------

const list = (items: string[]): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const describeField = (parsed: ParsedField, field: Field): string => {
  if (parsed.wildcard) return "every";
  const values = [...parsed.values].sort((a, b) => a - b);

  // Detect an even step, so "*/15" reads as "every 15 minutes".
  if (values.length > 2) {
    const step = values[1]! - values[0]!;
    const even = values.every((v, i) => i === 0 || v - values[i - 1]! === step);
    if (even && step > 1 && values[0] === field.min) {
      return `every ${step}`;
    }
  }

  if (field.name === "month") return list(values.map((v) => MONTH_NAMES[v - 1] ?? String(v)));
  if (field.name === "day of week") return list(values.map((v) => DAY_NAMES[v] ?? String(v)));
  return list(values.map(String));
};

const pad = (value: number) => String(value).padStart(2, "0");

const describe = (fields: ParsedField[]): string => {
  const [minute, hour, dom, month, dow] = fields as [
    ParsedField, ParsedField, ParsedField, ParsedField, ParsedField,
  ];

  // Time of day.
  let time: string;
  if (minute.wildcard && hour.wildcard) {
    time = "Every minute";
  } else if (hour.wildcard) {
    const desc = describeField(minute, FIELDS[0]!);
    time = desc.startsWith("every")
      ? `${desc.charAt(0).toUpperCase()}${desc.slice(1)} minutes`
      : `At minute ${desc} of every hour`;
  } else if (minute.wildcard) {
    time = `Every minute of ${describeField(hour, FIELDS[1]!) === "every" ? "every hour" : `hour ${describeField(hour, FIELDS[1]!)}`}`;
  } else {
    const times: string[] = [];
    const hours = [...hour.values].sort((a, b) => a - b);
    const minutes = [...minute.values].sort((a, b) => a - b);
    if (hours.length * minutes.length <= 6) {
      for (const h of hours) for (const m of minutes) times.push(`${pad(h)}:${pad(m)}`);
      time = `At ${list(times)}`;
    } else {
      time = `At minute ${describeField(minute, FIELDS[0]!)} past hour ${describeField(hour, FIELDS[1]!)}`;
    }
  }

  // Which days.
  const parts: string[] = [];
  if (!dom.wildcard && !dow.wildcard) {
    parts.push(
      `on day ${describeField(dom, FIELDS[2]!)} of the month **or** on ${describeField(dow, FIELDS[4]!)}, whichever comes first`,
    );
  } else if (!dom.wildcard) {
    const desc = describeField(dom, FIELDS[2]!);
    parts.push(desc.startsWith("every") ? `${desc} days` : `on day ${desc} of the month`);
  } else if (!dow.wildcard) {
    parts.push(`on ${describeField(dow, FIELDS[4]!)}`);
  } else {
    parts.push("every day");
  }

  if (!month.wildcard) parts.push(`in ${describeField(month, FIELDS[3]!)}`);

  return `${time}, ${parts.join(", ")}.`;
};

// --- next runs -------------------------------------------------------------

const matchesDay = (date: Date, fields: ParsedField[]): boolean => {
  const [, , dom, month, dow] = fields as [
    ParsedField, ParsedField, ParsedField, ParsedField, ParsedField,
  ];

  if (!month.values.has(date.getUTCMonth() + 1)) return false;

  // The OR rule: when both day fields are restricted, either one matching is
  // enough. When only one is restricted, only that one applies.
  const domMatch = dom.values.has(date.getUTCDate());
  const dowMatch = dow.values.has(date.getUTCDay());

  if (!dom.wildcard && !dow.wildcard) return domMatch || dowMatch;
  if (!dom.wildcard) return domMatch;
  if (!dow.wildcard) return dowMatch;
  return true;
};

/** The next `count` fire times at or after `from`, in UTC. */
const nextRuns = (fields: ParsedField[], from: Date, count: number): Date[] => {
  const [minute, hour] = fields as [ParsedField, ParsedField];
  const runs: Date[] = [];

  const day = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()),
  );
  const minutes = [...minute.values].sort((a, b) => a - b);
  const hours = [...hour.values].sort((a, b) => a - b);

  // Five years of days is a cheap upper bound and covers every real schedule,
  // including @yearly on 29 February.
  for (let dayIndex = 0; dayIndex < 366 * 5 && runs.length < count; dayIndex++) {
    if (matchesDay(day, fields)) {
      for (const h of hours) {
        for (const m of minutes) {
          const when = new Date(
            Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m),
          );
          if (when.getTime() > from.getTime()) {
            runs.push(when);
            if (runs.length >= count) break;
          }
        }
        if (runs.length >= count) break;
      }
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }

  return runs;
};

const formatUtc = (date: Date): string =>
  `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
  `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC` +
  `  (${DAY_NAMES[date.getUTCDay()]})`;

// --- entry point -----------------------------------------------------------

/** "45 minutes", "3 hours", "1.5 days" — for describing a gap between runs. */
const humanGap = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;

  const hours = minutes / 60;
  if (hours < 24) {
    return Number.isInteger(hours)
      ? `${hours} hour${hours === 1 ? "" : "s"}`
      : `${hours.toFixed(1)} hours`;
  }

  const days = hours / 24;
  return Number.isInteger(days)
    ? `${days} day${days === 1 ? "" : "s"}`
    : `${days.toFixed(1)} days`;
};

/**
 * The next runs plotted on a time axis.
 *
 * Six timestamps in a list all look equally spaced whatever the schedule
 * actually does. Drawn on an axis, a burst of runs inside office hours followed
 * by a sixteen-hour gap is obvious, and so is the day-of-month / day-of-week OR
 * rule firing twice as often as intended. That unevenness is the single most
 * common cron surprise, and the list format hides it.
 */
const buildCronDiagram = (runs: Date[], from: Date): Diagram | undefined => {
  if (runs.length < 2) return undefined;

  const origin = from.getTime();
  const last = runs[runs.length - 1]!.getTime();
  const span = last - origin;
  if (span <= 0) return undefined;

  const gaps: number[] = [];
  for (let i = 1; i < runs.length; i++) {
    gaps.push(runs[i]!.getTime() - runs[i - 1]!.getTime());
  }
  const shortest = Math.min(...gaps);
  const longest = Math.max(...gaps);

  // A minute of slack absorbs month-length and DST wobble in an otherwise
  // regular schedule, so "monthly" is not reported as uneven.
  const even = longest - shortest <= Math.max(shortest * 0.05, 60_000);

  return {
    start: "now",
    end: `${humanGap(span)} from now`,
    segments: [],
    tracks: {
      axisStart: 0,
      axisSize: span,
      rows: [
        {
          label: "next 6 runs",
          spans: runs.map((run) => ({
            start: run.getTime() - origin,
            // A tick rather than a duration: a cron run is an instant, and
            // drawing it as a wide block would imply it occupies time.
            size: span * 0.004,
            tone: "brand" as const,
            title: `${formatUtc(run)} UTC`,
          })),
        },
      ],
    },
    legend: [{ label: "Scheduled run", tone: "brand" }],
    caption: even
      ? `Evenly spaced, one run every ${humanGap(shortest).replace(/^1 /, "")}. The whole window above is ${humanGap(span)}.`
      : `Not evenly spaced: the shortest gap is ${humanGap(shortest)} and the longest is ${humanGap(longest)}. A schedule can look regular in cron notation and still bunch up like this, which is what the ticks above show.`,
  };
};

export const analyzeCron = (src: string): AnalysisResult => {
  const input = src.trim();

  if (input === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to explain",
        detail: 'Paste a cron expression, for example "0 3 * * 1-5".',
      },
      findings: [],
    };
  }

  // Only the first non-comment line is read: a cron expression is one line.
  const line =
    input
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "" && !l.startsWith("#")) ?? "";

  const findings: Finding[] = [];
  const add = (
    id: string,
    severity: Severity,
    title: string,
    detail: string,
    fix: string,
  ) => {
    findings.push({
      id,
      severity,
      lens: id.startsWith("CRON_K8S") ? "reliability" : "validity",
      title,
      resource: line,
      detail,
      fix,
    });
  };

  // Macros.
  let expression = line;
  let macroLabel = "";
  const macro = MACROS[line.toLowerCase()];
  if (macro) {
    expression = macro.expression;
    macroLabel = line.toLowerCase();
    add(
      "CRON_K8S_MACRO",
      "medium",
      `${macroLabel} is not accepted by every scheduler`,
      `Kubernetes CronJob does support the macros, and many other schedulers do not, including some CI systems and cloud schedulers. ${macroLabel} means ${macro.label}, which is "${macro.expression}" written out.`,
      `Write it as "${macro.expression}" if this has to run anywhere other than Kubernetes.`,
    );
  } else if (line.toLowerCase() === "@reboot") {
    return {
      verdict: {
        ok: false,
        title: "@reboot has no schedule",
        detail:
          "@reboot runs once when the cron daemon starts, so there are no fire times to calculate. Kubernetes CronJob does not support it at all: there is no reboot for a controller.",
      },
      findings: [],
    };
  }

  const parts = expression.split(/\s+/).filter(Boolean);

  // Six fields means a seconds column, which Kubernetes does not have.
  if (parts.length === 6) {
    add(
      "CRON_SIX_FIELDS",
      "high",
      "This has six fields, so it includes seconds",
      "Quartz, Spring and some Go libraries take a leading seconds field. Standard cron and Kubernetes CronJob take five, and will reject this or misread every field by one position.",
      "Drop the leading seconds field for Kubernetes. The finest granularity a CronJob supports is one minute.",
    );
    parts.shift();
  }

  if (parts.length !== 5) {
    return {
      verdict: {
        ok: false,
        title: `Expected 5 fields, found ${parts.length}`,
        detail:
          "A cron expression is minute, hour, day-of-month, month, day-of-week, separated by spaces. Quoting the whole expression in YAML is worth doing, since an unquoted one with a * can confuse some parsers.",
      },
      findings,
    };
  }

  // Parse each field, reporting the first error per field.
  const parsed: ParsedField[] = [];
  for (let i = 0; i < 5; i++) {
    const field = FIELDS[i]!;
    const result = parseField(parts[i]!, field);
    if (typeof result === "string") {
      return {
        verdict: {
          ok: false,
          title: `Invalid ${field.name} field`,
          detail: result,
        },
        findings,
      };
    }
    parsed.push(result);
  }

  const [minute, hour, dom, month, dow] = parsed as [
    ParsedField, ParsedField, ParsedField, ParsedField, ParsedField,
  ];

  // --- the gotchas ---------------------------------------------------------

  if (!dom.wildcard && !dow.wildcard) {
    add(
      "CRON_DOM_AND_DOW_OR",
      "high",
      "Day-of-month and day-of-week are both set, and cron ORs them",
      'With both restricted, cron fires when *either* matches, not both. So "0 0 13 * 5" is not Friday the 13th: it is the 13th of every month, and also every Friday. This is the most common cron surprise there is.',
      "Leave one of the two as *, and do the second condition as a guard inside the job itself.",
    );
  }

  if (dom.values.has(31) && !dom.wildcard) {
    add(
      "CRON_DAY_31",
      "medium",
      "Day 31 does not exist in every month",
      "This will not run in February, April, June, September or November. If the intent was the last day of the month, cron cannot express that.",
      'Run it daily and exit early unless it is the last day, or schedule "0 0 1 * *" and treat it as the previous month.',
    );
  }

  if (dom.values.has(30) && month.values.has(2) && !month.wildcard) {
    add(
      "CRON_FEB_30",
      "critical",
      "This schedule can never fire",
      "It asks for a day in February that does not exist, so the job will never run and nothing will report that.",
      "Pick a day between 1 and 28.",
    );
  }

  if (minute.wildcard && hour.wildcard) {
    add(
      "CRON_EVERY_MINUTE",
      "medium",
      "This runs every minute, 1,440 times a day",
      "For a Kubernetes CronJob that is 1,440 pods a day per schedule, each with image pull, scheduling and teardown. It is also enough to hit the API server's rate limits on a busy cluster.",
      "Consider a long-running Deployment with an internal timer instead, which avoids the per-run overhead entirely.",
    );
  }

  if (!minute.wildcard && minute.values.size === 1 && minute.values.has(0)) {
    add(
      "CRON_ON_THE_HOUR",
      "info",
      "Scheduled exactly on the hour",
      "Everyone schedules on the hour, so shared infrastructure sees a spike at :00 and the jobs contend with each other. Cloud provider APIs throttle hardest at these moments too.",
      "Move it to an arbitrary minute, e.g. 7 or 23. It costs nothing and spreads the load.",
    );
  }

  add(
    "CRON_K8S_TIMEZONE",
    "info",
    "Kubernetes CronJob runs this in UTC unless you say otherwise",
    "A CronJob schedule is interpreted in UTC by default. Since Kubernetes 1.27 you can set spec.timeZone to an IANA name, and without it a schedule written for local office hours drifts by an hour twice a year, or is simply wrong all year.",
    'Set spec.timeZone: "Europe/London" (or your zone) if the time of day matters to a human.',
  );

  // --- description and next runs ------------------------------------------

  const from = new Date();
  const runs = nextRuns(parsed, from, 6);

  if (runs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "This schedule never fires",
        detail:
          "No matching time exists in the next five years, which means the combination of fields is impossible. A day-of-month that never occurs in the chosen month is the usual cause.",
      },
      findings,
    };
  }

  const explanation = describe(parsed).replace(/\*\*/g, "");

  const output = [
    explanation,
    "",
    "  field          value      meaning",
    ...FIELDS.map((field, i) => {
      const value = parsed[i]!;
      return `  ${field.name.padEnd(14)} ${value.raw.padEnd(10)} ${
        value.wildcard ? `every ${field.name}` : describeField(value, field)
      }`;
    }),
    "",
    "  next runs:",
    ...runs.map((run) => {
      const local = run.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
      return `    ${formatUtc(run)}\n      = ${local} in your browser's timezone`;
    }),
  ].join("\n");

  return {
    diagram: buildCronDiagram(runs, from),
    verdict: {
      ok: true,
      title: explanation,
      detail: macroLabel
        ? `${macroLabel} expands to "${expression}". The next six runs are below, in UTC, because that is what Kubernetes uses.`
        : "Valid cron expression. The next six runs are below, in UTC, because that is what a Kubernetes CronJob uses unless spec.timeZone says otherwise.",
    },
    findings,
    formatted: output,
    formattedLabel: "Breakdown and next runs",
    formattedNote:
      "Times are computed in UTC and shown again in your browser's timezone, so any difference between the two is visible rather than assumed.",
    formattedApply: false,
  };
};
