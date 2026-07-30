// Cost and compliance: what idle resources are costing, and whether your tags
// will actually let you find out.
//
// Both tools take the visitor's own numbers. There is deliberately no bundled
// price list: a table of per-hour rates for four providers in twenty regions
// goes stale the week after it is written, nothing on a static site can notice,
// and a calculator that is confidently wrong is worse than one that asks.
// See CONTENT-MAINTENANCE.md for the rule this follows.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";
import { readText } from "./spec-form";
import { toParams } from "./form-report";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to calculate", what),
  findings: [],
});

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = p.get(key);
  if (raw === undefined) return fallback;
  const cleaned = raw.replace(/[_,\s$]/g, "");
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : fallback;
};

// Cents are kept up to five figures. Rounding a $260.02 monthly total to $260
// is defensible on a dashboard and wrong here, because the whole point is to
// reconcile against a bill.
const usd = (n: number): string =>
  n < 100_000
    ? `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `$${Math.round(n).toLocaleString("en-US")}`;

// --- 1. Cloud waste calculator ----------------------------------------------

/**
 * Each category of waste, with the thing that makes it waste rather than cost.
 *
 * The distinction the tool exists to make: an idle instance is obvious and
 * someone owns it. An unattached volume has no owner, appears on no dashboard,
 * and bills forever. The second kind is smaller per item and much larger in
 * aggregate, because nothing ever prompts anyone to look at it.
 */
const CATEGORIES = [
  {
    key: "idle-instances",
    label: "Idle compute instances",
    unit: "instances",
    rateKey: "instance-monthly-rate",
    note: "Running and doing nothing. Someone owns these, so they are the easiest to find and the hardest to delete.",
  },
  {
    key: "unattached-disks",
    label: "Unattached block volumes",
    unit: "volumes",
    rateKey: "disk-gb-monthly-rate",
    perGb: true,
    sizeKey: "unattached-disk-gb",
    note: "Left behind when an instance is terminated without deleting its volumes. Charged at the full provisioned rate whether or not anything reads them.",
  },
  {
    key: "old-snapshots",
    label: "Stale snapshots",
    unit: "snapshots",
    rateKey: "snapshot-gb-monthly-rate",
    perGb: true,
    sizeKey: "snapshot-gb",
    note: "Snapshots grow by accretion: each backup job adds one and almost no job removes any. The bill grows linearly forever and nobody is watching the line.",
  },
  {
    key: "orphaned-ips",
    label: "Orphaned static IPs",
    unit: "addresses",
    rateKey: "ip-monthly-rate",
    note: "Reserved and unattached. Individually trivial, and the charge exists specifically to discourage hoarding them.",
  },
  {
    key: "idle-load-balancers",
    label: "Idle load balancers",
    unit: "balancers",
    rateKey: "lb-monthly-rate",
    note: "A load balancer with no healthy targets still bills its hourly charge. Usually the remains of an environment that was torn down from the top.",
  },
  {
    key: "unused-nat-gateways",
    label: "Unused NAT gateways",
    unit: "gateways",
    rateKey: "nat-monthly-rate",
    note: "One of the most expensive things to leave running, because it charges per hour AND per gigabyte processed. A gateway in an empty subnet is pure hourly cost.",
  },
] as const;

export function calculateCloudWaste(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Enter the counts you found and the rates from your own bill. Nothing is assumed; every rate is one you supply.");

  const p = parseParams(input);
  const findings: Finding[] = [];
  const rows: Array<{ label: string; count: number; monthly: number }> = [];

  let total = 0;
  let missingRates = 0;

  for (const cat of CATEGORIES) {
    const count = num(p, cat.key, 0);
    if (count <= 0) continue;

    const rate = num(p, cat.rateKey, 0);
    const perGb = "perGb" in cat && cat.perGb === true;
    const gb = perGb ? num(p, (cat as { sizeKey: string }).sizeKey, 0) : 0;

    if (rate === 0) {
      missingRates++;
      findings.push(f(
        "CLOUD-WASTE-NO-RATE", "high", "cost",
        `${cat.label}: ${count} found, but no rate given`,
        cat.rateKey,
        "This category is excluded from the total because there is no number to multiply by. Nothing is assumed on your behalf, so the total below is an undercount rather than a guess.",
        `Add a ${cat.rateKey} line with the figure from your own bill${perGb ? ", and a size in GB" : ""}.`,
      ));
      continue;
    }

    const monthly = perGb ? gb * rate : count * rate;
    if (perGb && gb === 0) {
      findings.push(f(
        "CLOUD-WASTE-NO-SIZE", "high", "cost",
        `${cat.label}: priced per GB, and no size given`,
        (cat as { sizeKey: string }).sizeKey,
        "Storage is billed by provisioned size, not by object count, so the count alone cannot be priced.",
        `Add a ${(cat as { sizeKey: string }).sizeKey} line with the total gigabytes.`,
      ));
      missingRates++;
      continue;
    }

    total += monthly;
    rows.push({ label: cat.label, count, monthly });

    findings.push(f(
      `CLOUD-WASTE-${cat.key.toUpperCase()}`,
      monthly > total * 0.4 && rows.length > 1 ? "high" : "medium",
      "cost",
      `${cat.label}: ${usd(monthly)} a month`,
      `${count} ${cat.unit}`,
      cat.note,
      cat.key === "unused-nat-gateways"
        ? "Check whether anything in the subnet still needs outbound access. A VPC endpoint often replaces one entirely and removes the per-gigabyte charge as well."
        : cat.key === "old-snapshots"
          ? "Set a lifecycle policy with an expiry rather than deleting by hand once. A one-off cleanup is undone within a quarter."
          : "Confirm each is genuinely unused, then delete. Tag anything you keep with an owner and a reason, so the next audit does not rediscover it.",
    ));
  }

  if (rows.length === 0) {
    // Findings are carried through rather than dropped: "you gave me counts and
    // no rates" is the answer, and it names which categories are affected.
    return {
      verdict: bad(
        missingRates > 0 ? "Nothing can be priced yet" : "Nothing to price",
        missingRates > 0
          ? `Counts were given for ${missingRates} categor${missingRates === 1 ? "y" : "ies"} and no rates, so there is nothing to multiply by. Add the figures from your own bill.`
          : "Every count is zero. Enter what you actually found.",
      ),
      findings,
    };
  }

  const annual = total * 12;

  findings.push(f(
    "CLOUD-WASTE-TAG-FIRST", "info", "cost",
    "The recurring version of this is a tagging problem, not a cleanup problem",
    "process",
    "A one-off sweep recovers the money once. Six months later the same categories are back, because nothing changed about how resources are created. The reason nobody deletes an unattached volume is that nobody knows whose it is.",
    "Require an owner tag at creation time and enforce it, so the next audit is a list of people to ask rather than a list of resources to guess about. The tagging policy validator on this site checks the policy side of that.",
  ));

  const width = Math.max(...rows.map((r) => r.label.length), 12);
  const table = [
    ...rows.map((r) => `${r.label.padEnd(width)}  ${String(r.count).padStart(6)}  ${usd(r.monthly).padStart(12)}`),
    `${"-".repeat(width)}  ${"-".repeat(6)}  ${"-".repeat(12)}`,
    `${"Monthly".padEnd(width)}  ${" ".repeat(6)}  ${usd(total).padStart(12)}`,
    `${"Annualised".padEnd(width)}  ${" ".repeat(6)}  ${usd(annual).padStart(12)}`,
    "",
    "Rates are the ones you entered. This page has no price list and looks nothing up.",
    ...(missingRates > 0
      ? ["", `${missingRates} categor${missingRates === 1 ? "y was" : "ies were"} excluded for want of a rate, so the real figure is higher.`]
      : []),
  ].join("\n");

  return {
    verdict: ok(
      `${usd(total)} a month, ${usd(annual)} a year`,
      `Across ${rows.length} categor${rows.length === 1 ? "y" : "ies"}${missingRates > 0 ? `, with ${missingRates} excluded for want of a rate` : ""}.`,
    ),
    findings,
    formatted: table + "\n",
    formattedLabel: "Waste",
    formattedApply: false,
  };
}

// --- Form schema for the waste calculator -----------------------------------
//
// Counts and rates side by side, deliberately: the pairing is the point. A
// count with no rate beside it is EXCLUDED from the total rather than
// estimated, and putting the two fields next to each other is what makes that
// visible rather than surprising.

export const WASTE_SECTIONS: SpecSection[] = [
  {
    legend: "Compute",
    fields: [
      { name: "idle-instances", label: "Idle instances", type: "number", min: 0, value: 6 },
      {
        name: "instance-monthly-rate", label: "$ per instance per month", type: "number", min: 0, step: 0.01, value: 62,
        hint: "From your own bill. There is no price list here, because one on a static page rots with nothing to notice.",
      },
      { name: "idle-load-balancers", label: "Idle load balancers", type: "number", min: 0, value: 0 },
      {
        name: "lb-monthly-rate", label: "$ per balancer per month", type: "number", min: 0, step: 0.01,
        hint: "A balancer with no healthy targets still bills its hourly charge.",
      },
    ],
  },
  {
    legend: "Storage",
    hint: "Priced by provisioned size, not by object count, so both the count and the total gigabytes are needed.",
    fields: [
      { name: "unattached-disks", label: "Unattached volumes", type: "number", min: 0, value: 24 },
      { name: "unattached-disk-gb", label: "Total GB", type: "number", min: 0, value: 3400 },
      { name: "disk-gb-monthly-rate", label: "$ per GB per month", type: "number", min: 0, step: 0.001, value: 0.08 },
      { name: "old-snapshots", label: "Stale snapshots", type: "number", min: 0, value: 410 },
      { name: "snapshot-gb", label: "Total GB", type: "number", min: 0, value: 9200 },
      {
        name: "snapshot-gb-monthly-rate", label: "$ per GB per month", type: "number", min: 0, step: 0.001, value: 0.05,
        hint: "Snapshots grow by accretion: every backup job adds one and almost none removes any.",
      },
    ],
  },
  {
    legend: "Network",
    fields: [
      { name: "orphaned-ips", label: "Orphaned static IPs", type: "number", min: 0, value: 18 },
      { name: "ip-monthly-rate", label: "$ per address per month", type: "number", min: 0, step: 0.01, value: 3.6 },
      { name: "unused-nat-gateways", label: "Unused NAT gateways", type: "number", min: 0, value: 2 },
      {
        name: "nat-monthly-rate", label: "$ per gateway per month", type: "number", min: 0, step: 0.01, value: 33,
        hint: "Often the largest single line in a torn-down environment, because it charges per hour AND per gigabyte.",
      },
    ],
  },
];

export const readWasteSpec = (data: FormData): string =>
  toParams([
    ["idle-instances", readText(data, "idle-instances", "0")],
    ["instance-monthly-rate", readText(data, "instance-monthly-rate", "0")],
    ["idle-load-balancers", readText(data, "idle-load-balancers", "0")],
    ["lb-monthly-rate", readText(data, "lb-monthly-rate", "0")],
    ["unattached-disks", readText(data, "unattached-disks", "0")],
    ["unattached-disk-gb", readText(data, "unattached-disk-gb", "0")],
    ["disk-gb-monthly-rate", readText(data, "disk-gb-monthly-rate", "0")],
    ["old-snapshots", readText(data, "old-snapshots", "0")],
    ["snapshot-gb", readText(data, "snapshot-gb", "0")],
    ["snapshot-gb-monthly-rate", readText(data, "snapshot-gb-monthly-rate", "0")],
    ["orphaned-ips", readText(data, "orphaned-ips", "0")],
    ["ip-monthly-rate", readText(data, "ip-monthly-rate", "0")],
    ["unused-nat-gateways", readText(data, "unused-nat-gateways", "0")],
    ["nat-monthly-rate", readText(data, "nat-monthly-rate", "0")],
  ]);

// --- 2. Tagging policy validator --------------------------------------------

/** Characters AWS permits in a tag key or value. */
const TAG_CHAR = /^[\p{L}\p{N}\p{Z}+\-=._:/@]+$/u;
const MAX_KEY = 128;
const MAX_VALUE = 256;
const MAX_TAGS_PER_RESOURCE = 50;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function validateTaggingPolicy(input: string): AnalysisResult {
  const text = input.trim();
  if (text === "")
    return empty("Paste an AWS Organizations tag policy, or a plain list of Key=Value tags one per line.");

  const findings: Finding[] = [];

  // Two accepted shapes: a tag policy document, or a flat tag list.
  let policy: Json | null = null;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (isObject(parsed)) policy = parsed;
    } catch (err) {
      return {
        verdict: bad(
          "Not valid JSON",
          `${err instanceof Error ? err.message : String(err)}. A tag policy that does not parse is rejected on attach, so nothing is enforced.`,
        ),
        findings: [],
      };
    }
  }

  if (policy !== null) return validatePolicyDocument(policy, findings);
  return validateTagList(text, findings);
}

function validatePolicyDocument(policy: Json, findings: Finding[]): AnalysisResult {
  const tags = isObject(policy.tags) ? policy.tags : null;

  if (tags === null) {
    return {
      verdict: bad(
        "No tags key at the top level",
        "A tag policy is { \"tags\": { … } }. Without that key the document is syntactically JSON and semantically not a tag policy, and it is rejected on attach.",
      ),
      findings: [
        f("CLOUD-TAG-NO-TAGS-KEY", "critical", "validity",
          "The document has no tags object",
          Object.keys(policy).slice(0, 4).join(", ") || "(empty)",
          "Tag policies nest every rule under a single tags key, keyed by an arbitrary label you choose for the rule.",
          "Wrap the rules: { \"tags\": { \"costcenter\": { \"tag_key\": { \"@@assign\": \"CostCenter\" } } } }.",
        ),
      ],
    };
  }

  const entries = Object.entries(tags);
  if (entries.length === 0) {
    return { verdict: ok("Valid, and empty", "The tags object has no rules, so nothing is enforced."), findings };
  }

  const declaredKeys: string[] = [];
  let enforcedCount = 0;

  for (const [label, rule] of entries) {
    if (!isObject(rule)) {
      findings.push(f(
        "CLOUD-TAG-RULE-SHAPE", "high", "validity",
        `Rule "${label}" is not an object`,
        label,
        "Each entry under tags is an object holding tag_key and optionally tag_value and enforced_for.",
        "Give it an object.",
      ));
      continue;
    }

    const keyRule = isObject(rule.tag_key) ? rule.tag_key : null;
    if (keyRule === null || typeof keyRule["@@assign"] !== "string") {
      findings.push(f(
        "CLOUD-TAG-NO-KEY", "critical", "validity",
        `Rule "${label}" has no tag_key with an @@assign`,
        label,
        "tag_key is what names the tag and, crucially, fixes its capitalisation. A rule without it enforces nothing.",
        "Add \"tag_key\": { \"@@assign\": \"CostCenter\" }.",
      ));
      continue;
    }

    const key = keyRule["@@assign"];
    declaredKeys.push(key);

    if (key.length > MAX_KEY) {
      findings.push(f(
        "CLOUD-TAG-KEY-LENGTH", "high", "validity",
        `Tag key is ${key.length} characters, over the ${MAX_KEY} limit`,
        key.slice(0, 40),
        "Resources cannot carry a key this long, so the policy describes a tag that can never be applied.",
        `Shorten it to ${MAX_KEY} characters or fewer.`,
      ));
    }
    if (!TAG_CHAR.test(key)) {
      findings.push(f(
        "CLOUD-TAG-KEY-CHARS", "high", "validity",
        "Tag key contains a character that is not permitted",
        key,
        "Permitted: letters, numbers, spaces, and + - = . _ : / @. Anything else is rejected when the tag is applied, not when the policy is written.",
        "Remove the offending character. A hash, a comma or a bracket are the usual ones.",
      ));
    }
    if (/^aws:/i.test(key)) {
      findings.push(f(
        "CLOUD-TAG-RESERVED-PREFIX", "critical", "validity",
        "The aws: prefix is reserved",
        key,
        "Keys beginning aws: are set by the service and cannot be created or modified by you. A policy governing one enforces nothing and cannot be satisfied.",
        "Choose a different prefix. Many organisations use their own, such as org: or company:.",
      ));
    }

    // The trap the whole tool is for.
    if (key !== key.trim()) {
      findings.push(f(
        "CLOUD-TAG-KEY-WHITESPACE", "high", "validity",
        "The tag key has leading or trailing whitespace",
        JSON.stringify(key),
        "Whitespace is significant in a tag key, so \"CostCenter \" and \"CostCenter\" are two different tags that look identical in every console and every export.",
        "Trim it.",
      ));
    }

    const valueRule = isObject(rule.tag_value) ? rule.tag_value : null;
    if (valueRule !== null) {
      const allowed = valueRule["@@assign"];
      if (Array.isArray(allowed)) {
        for (const v of allowed) {
          if (typeof v !== "string") continue;
          if (v.length > MAX_VALUE) {
            findings.push(f(
              "CLOUD-TAG-VALUE-LENGTH", "medium", "validity",
              `A permitted value is ${v.length} characters, over the ${MAX_VALUE} limit`,
              key,
              "The value can never be applied, so anything required to match it can never comply.",
              `Shorten it to ${MAX_VALUE} characters or fewer.`,
            ));
          }
        }
        // Case variants inside one allowed list, which defeats the list.
        const lowered = allowed.filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase());
        if (new Set(lowered).size !== lowered.length) {
          findings.push(f(
            "CLOUD-TAG-VALUE-CASE-VARIANTS", "medium", "cost",
            "The allowed values include the same word in two capitalisations",
            key,
            "Tag values are case-sensitive, and permitting both prod and Prod means cost reports split that dimension into two rows for the rest of time. Allowing both defeats the point of an allow-list.",
            "Pick one form and require it. Fixing this later means retagging every existing resource, because reports are not retroactive.",
            allowed.join(", "),
          ));
        }
      } else if (allowed !== undefined) {
        findings.push(f(
          "CLOUD-TAG-VALUE-NOT-ARRAY", "high", "validity",
          "tag_value @@assign must be an array",
          key,
          "Even a single permitted value is written as a one-element array.",
          "Wrap it: \"@@assign\": [\"production\"].",
        ));
      }
    }

    const enforced = isObject(rule.enforced_for) ? rule.enforced_for : null;
    if (enforced !== null && Array.isArray(enforced["@@assign"]) && enforced["@@assign"].length > 0) {
      enforcedCount++;
      if (valueRule === null) {
        findings.push(f(
          "CLOUD-TAG-ENFORCED-NO-VALUES", "high", "validity",
          `"${key}" is enforced but has no permitted values`,
          key,
          "enforced_for prevents non-compliant tag VALUES on the listed resource types. With no tag_value list there is nothing to be non-compliant with, so enforcement has no effect.",
          "Add a tag_value @@assign list, or drop enforced_for.",
        ));
      }
    } else {
      findings.push(f(
        "CLOUD-TAG-NOT-ENFORCED", "medium", "cost",
        `"${key}" is defined but not enforced for any resource type`,
        key,
        "Without enforced_for, a tag policy is a compliance report rather than a control: non-compliant resources are created successfully and show up in a report afterwards. That is a reasonable first step and it is not what most people think they configured.",
        "Add \"enforced_for\": { \"@@assign\": [\"ec2:instance\", \"s3:bucket\"] } once you know the existing estate complies. Enforcing before that blocks legitimate work.",
      ));
    }
  }

  // Cross-rule case collisions: the single most expensive tagging mistake.
  const lowered = declaredKeys.map((k) => k.toLowerCase());
  const dupes = lowered.filter((k, i) => lowered.indexOf(k) !== i);
  if (dupes.length > 0) {
    const groups = [...new Set(dupes)].map((low) =>
      declaredKeys.filter((k) => k.toLowerCase() === low).join(" / "));
    findings.push(f(
      "CLOUD-TAG-CASE-COLLISION", "critical", "cost",
      "Two rules declare the same tag key in different capitalisations",
      groups.join("; "),
      "Tag keys are case-sensitive. CostCenter and costcenter are two separate tags, both valid, both applied, and both appearing as separate columns in cost allocation. Every report that groups by one silently omits the resources carrying the other, and the omission is invisible because the total still looks plausible.",
      "Pick one capitalisation and delete the other rule. This is worth doing before the tags are in use: cost allocation data is not restated retroactively, so a split that runs for six months stays split in the history forever.",
    ));
  }

  if (declaredKeys.length > MAX_TAGS_PER_RESOURCE) {
    findings.push(f(
      "CLOUD-TAG-TOO-MANY", "medium", "validity",
      `${declaredKeys.length} tag keys declared, and a resource can carry ${MAX_TAGS_PER_RESOURCE}`,
      "tags",
      "The policy can define more keys than any single resource can hold. That is legal, and it means the policy cannot be fully satisfied by one resource.",
      "Check that no single resource type is expected to carry all of them.",
    ));
  }

  findings.push(f(
    "CLOUD-TAG-ACTIVATION", "high", "cost",
    "A tag does not appear in cost reports until it is activated for cost allocation",
    "billing",
    "Defining a tag, enforcing it and applying it to every resource still produces nothing in Cost Explorer until the key is activated as a cost allocation tag in the billing console. Activation is a separate action in a separate place, and it applies from that point forward: costs already incurred are not restated.",
    "Activate each key as soon as it is defined, before the tag is rolled out. Every day between rollout and activation is a day of history you cannot break down later.",
  ));

  const blocking = findings.filter((x) => x.severity === "critical").length;

  return {
    verdict: blocking === 0
      ? ok(
        `${declaredKeys.length} tag key${declaredKeys.length === 1 ? "" : "s"}, ${enforcedCount} enforced`,
        declaredKeys.join(", "),
      )
      : bad(
        `${blocking} problem${blocking === 1 ? "" : "s"} that will cost you data`,
        `${declaredKeys.length} tag key${declaredKeys.length === 1 ? "" : "s"} declared.`,
      ),
    findings,
  };
}

function validateTagList(text: string, findings: Finding[]): AnalysisResult {
  const pairs: Array<{ key: string; value: string; line: number }> = [];

  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const at = line.search(/[=:]/);
    if (at === -1) {
      pairs.push({ key: line, value: "", line: i + 1 });
      return;
    }
    pairs.push({ key: line.slice(0, at).trim(), value: line.slice(at + 1).trim(), line: i + 1 });
  });

  if (pairs.length === 0) return empty("No tags found. One Key=Value per line.");

  const keys = pairs.map((p) => p.key);
  const lowered = keys.map((k) => k.toLowerCase());
  const collisions = [...new Set(lowered.filter((k, i) => lowered.indexOf(k) !== i))];

  if (collisions.length > 0) {
    findings.push(f(
      "CLOUD-TAG-LIST-CASE-COLLISION", "critical", "cost",
      "The same tag key appears in two capitalisations",
      collisions.map((low) => keys.filter((k) => k.toLowerCase() === low).join(" / ")).join("; "),
      "These are separate tags. A cost report grouped by one of them excludes every resource carrying the other, and because the total across all resources is unchanged the gap does not announce itself.",
      "Standardise on one form and retag. Cost allocation history is not restated, so the split period stays split.",
    ));
  }

  for (const p of pairs) {
    if (p.key === "") continue;
    if (p.key.length > MAX_KEY) {
      findings.push(f("CLOUD-TAG-LIST-KEY-LENGTH", "high", "validity",
        `Key is ${p.key.length} characters, over ${MAX_KEY}`, `line ${p.line}`,
        "The tag cannot be applied.", `Shorten it to ${MAX_KEY} characters.`, p.key.slice(0, 50)));
    }
    if (p.value.length > MAX_VALUE) {
      findings.push(f("CLOUD-TAG-LIST-VALUE-LENGTH", "high", "validity",
        `Value is ${p.value.length} characters, over ${MAX_VALUE}`, `line ${p.line}`,
        "The tag cannot be applied.", `Shorten it to ${MAX_VALUE} characters.`, p.key));
    }
    if (!TAG_CHAR.test(p.key)) {
      findings.push(f("CLOUD-TAG-LIST-KEY-CHARS", "high", "validity",
        "Key contains a character that is not permitted", `line ${p.line}`,
        "Permitted: letters, numbers, spaces, and + - = . _ : / @.", "Remove it.", p.key));
    }
    if (/^aws:/i.test(p.key)) {
      findings.push(f("CLOUD-TAG-LIST-RESERVED", "high", "validity",
        "The aws: prefix is reserved and cannot be set by you", `line ${p.line}`,
        "These keys are managed by the service.", "Use your own prefix.", p.key));
    }
    // Whitespace is deliberately NOT checked on this path. Lines pasted into a
    // textarea are trimmed on the way in, because a trailing space in a paste
    // is far more often an artefact of copying than a real tag. The check lives
    // on the policy-document path instead, where JSON quoting makes the
    // whitespace explicit and therefore meaningful.
    if (p.value === "") {
      findings.push(f("CLOUD-TAG-LIST-EMPTY-VALUE", "medium", "cost",
        `"${p.key}" has an empty value`, `line ${p.line}`,
        "An empty value is legal and satisfies a policy that only requires the key to exist. It carries no information, so it passes the audit and answers nothing.",
        "Require a non-empty value in the policy, and give this one a real one."));
    }
  }

  const values = pairs.map((p) => p.value.toLowerCase()).filter((v) => v !== "");
  const valueCollisions = pairs
    .filter((p) => p.value !== "")
    .filter((p, i, arr) => arr.some((q, k) => k !== i && q.value !== p.value && q.value.toLowerCase() === p.value.toLowerCase()));
  if (valueCollisions.length > 0) {
    findings.push(f("CLOUD-TAG-LIST-VALUE-CASE", "high", "cost",
      "The same value appears in more than one capitalisation",
      [...new Set(valueCollisions.map((p) => p.value))].join(", "),
      "Values are case-sensitive too. Production and production split one dimension into two, exactly as a key collision does.",
      "Standardise. Lowercase everywhere is the usual choice because it is the only one nobody argues about."));
  }

  findings.push(f(
    "CLOUD-TAG-LIST-ACTIVATION", "info", "cost",
    "Applying a tag is not the same as activating it for cost allocation",
    "billing",
    "A perfectly tagged estate produces nothing in cost reports until each key is activated as a cost allocation tag, and activation is not retroactive.",
    "Activate every key you intend to report on, and do it before the rollout rather than after.",
  ));

  const blocking = findings.filter((x) => x.severity === "critical").length;

  return {
    verdict: blocking === 0
      ? ok(`${pairs.length} tag${pairs.length === 1 ? "" : "s"} checked`, keys.join(", "))
      : bad(`${blocking} problem${blocking === 1 ? "" : "s"} that will split your cost reports`, `${pairs.length} tag${pairs.length === 1 ? "" : "s"} checked.`),
    findings,
  };
}
