// Azure Blob Storage lifecycle management policies, read for what they cost.
//
// A lifecycle policy is a small JSON document that quietly decides a large part
// of a storage bill, and three of its rules are counterintuitive in the same
// direction, which is to say expensive:
//
//   **Every cool tier has a MINIMUM STORAGE DURATION, and leaving early is
//   billed anyway.** Cool is 30 days, cold is 90, archive is 180. Tier a blob
//   to archive on day 60 and delete it on day 90 and you are billed for 180
//   days of archive for 30 days of storage. The policy looks like a saving and
//   is a penalty, and nothing in the portal computes it for you.
//
//   **`lastAccessTimeGreaterThan` does nothing until access tracking is
//   enabled**, and access tracking is off by default. The rule is accepted, the
//   policy validates, and no blob ever matches. This is the one that gets
//   written, deployed and forgotten for a year.
//
//   **Archive is offline storage.** A blob in archive cannot be read at all
//   until it is rehydrated, which takes hours at standard priority and costs
//   both a rehydration fee and the higher tier's price. A rule that archives
//   data somebody still reads converts a fast read into a support ticket.
//
// And the timing: the policy runs once a day, and up to 48 hours can pass
// before a newly added policy takes effect. "It did not delete anything" on the
// first afternoon is the expected behaviour rather than a fault.
//
// Nothing here calls Azure, so it reads the policy rather than the account. It
// cannot see the tier a blob is in now, whether access tracking is on, or what
// the account already holds.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Minimum storage duration per tier, in days.
 *
 * Billed whether or not the blob stays. This is the table the whole tool exists
 * for: the numbers are small enough to look harmless and large enough that a
 * delete rule set anywhere near them costs more than it saves.
 */
export const MINIMUM_DAYS: Record<string, number> = {
  cool: 30,
  cold: 90,
  archive: 180,
};

/** Action names, mapped to the tier they move a blob into. */
export const TIER_ACTIONS: Record<string, string> = {
  tierToCool: "cool",
  tierToCold: "cold",
  tierToArchive: "archive",
};

/** Maximum rules in one policy, enforced by the service. */
export const MAX_RULES = 100;

export interface LifecycleAction {
  /** tierToCool, tierToArchive, delete, and so on. */
  name: string;
  /** Which blob set it applies to: baseBlob, snapshot or version. */
  target: string;
  /** The condition key that was used. */
  conditionKey: string;
  days: number;
}

export interface LifecycleRule {
  name: string;
  enabled: boolean;
  blobTypes: string[];
  prefixMatch: string[];
  actions: LifecycleAction[];
}

export interface PolicyParse {
  rules: LifecycleRule[];
  errors: string[];
}

const CONDITION_KEYS = new Set([
  "daysAfterModificationGreaterThan",
  "daysAfterCreationGreaterThan",
  "daysAfterLastAccessTimeGreaterThan",
  "daysAfterLastTierChangeGreaterThan",
]);

/**
 * One policy document into rules and actions.
 *
 * Accepts the shape the REST API returns, `{ policy: { rules: [...] } }`, the
 * bare `{ rules: [...] }` the portal's JSON editor shows, and a plain array,
 * because all three get pasted and refusing two of them over a wrapper would be
 * a validator failing at the only part it should be lenient about.
 */
export const parseLifecyclePolicy = (input: string): PolicyParse => {
  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return { rules: [], errors: [`Not valid JSON: ${(e as Error).message}`] };
  }

  let candidates: unknown[] = [];
  if (Array.isArray(doc)) candidates = doc;
  else if (isRecord(doc)) {
    const policy = isRecord(doc.policy) ? doc.policy : doc;
    const props = isRecord(policy.properties) ? policy.properties : policy;
    const inner = isRecord(props.policy) ? props.policy : props;
    if (Array.isArray(inner.rules)) candidates = inner.rules;
    else if (Array.isArray(props.rules)) candidates = props.rules;
    else candidates = [doc];
  }

  const rules: LifecycleRule[] = [];
  const errors: string[] = [];

  for (const [index, candidate] of candidates.entries()) {
    if (!isRecord(candidate)) { errors.push(`Rule ${index + 1} is not an object`); continue; }
    const definition = isRecord(candidate.definition) ? candidate.definition : candidate;
    const filters = isRecord(definition.filters) ? definition.filters : {};
    const actions = isRecord(definition.actions) ? definition.actions : {};

    const parsedActions: LifecycleAction[] = [];
    for (const [target, group] of Object.entries(actions)) {
      if (!isRecord(group)) continue;
      for (const [actionName, condition] of Object.entries(group)) {
        if (!isRecord(condition)) {
          // delete on a version can be written as an empty object, which is
          // legal and means "immediately". Worth keeping rather than dropping.
          parsedActions.push({ name: actionName, target, conditionKey: "", days: 0 });
          continue;
        }
        const key = Object.keys(condition).find((k) => CONDITION_KEYS.has(k));
        if (key === undefined) {
          const unknown = Object.keys(condition)[0];
          errors.push(`Rule ${index + 1}: ${target}.${actionName} uses "${unknown ?? "no condition"}", which is not a lifecycle condition`);
          continue;
        }
        parsedActions.push({
          name: actionName,
          target,
          conditionKey: key,
          days: Number(condition[key]),
        });
      }
    }

    rules.push({
      name: String(candidate.name ?? `rule ${index + 1}`),
      enabled: candidate.enabled !== false,
      blobTypes: Array.isArray(filters.blobTypes) ? filters.blobTypes.map((x) => String(x)) : [],
      prefixMatch: Array.isArray(filters.prefixMatch) ? filters.prefixMatch.map((x) => String(x)) : [],
      actions: parsedActions,
    });
  }

  return { rules, errors };
};

/**
 * What leaving a tier early costs, in days billed for storage you did not use.
 *
 * Returns 0 when the blob stays long enough. The arithmetic is the difference
 * between the tier's minimum and the time actually spent in it, and it is
 * charged at the tier's own rate, so an archive penalty is cheap per day and an
 * awkward number of days.
 */
export const earlyDeletionDays = (tier: string, daysInTier: number): number => {
  const minimum = MINIMUM_DAYS[tier];
  if (minimum === undefined) return 0;
  return daysInTier >= minimum ? 0 : minimum - daysInTier;
};

export function analyzeBlobLifecyclePolicy(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste a blob lifecycle management policy: the JSON with a rules array, from the portal or from az storage account management-policy show." },
      findings: [],
    };
  }

  const parsed = parseLifecyclePolicy(input);
  const findings: Finding[] = [];

  for (const e of parsed.errors) {
    findings.push(f("BLOB-LC-PARSE", "high", "validity", e, "policy",
      "A rule or an action that cannot be read is one nothing checked, and the timeline below is missing it.",
      "The condition keys are daysAfterModificationGreaterThan, daysAfterCreationGreaterThan, daysAfterLastAccessTimeGreaterThan and daysAfterLastTierChangeGreaterThan."));
  }

  if (parsed.rules.length === 0) {
    return {
      verdict: { ok: false, title: "No lifecycle rules found", detail: "Expected a rules array, each entry with a definition holding filters and actions." },
      findings,
    };
  }

  const rules = parsed.rules;
  const rows: string[] = [];

  for (const rule of rules) {
    const base = rule.actions.filter((a) => a.target === "baseBlob");
    const tierActions = base.filter((a) => TIER_ACTIONS[a.name] !== undefined)
      .sort((a, b) => a.days - b.days);
    const deleteAction = base.find((a) => a.name === "delete");

    // --- THE finding: leaving a tier before its minimum ---------------------------
    for (const [i, action] of tierActions.entries()) {
      const tier = TIER_ACTIONS[action.name];
      const next = tierActions[i + 1];
      const leavesAt = next !== undefined ? next.days : deleteAction?.days;
      if (leavesAt === undefined) continue;
      const stay = leavesAt - action.days;
      const penalty = earlyDeletionDays(tier, stay);
      if (penalty <= 0) continue;

      findings.push(f(
        "BLOB-LC-EARLY-DELETION", "high", "cost",
        `${rule.name} keeps a blob in ${tier} for ${stay} days and the minimum is ${MINIMUM_DAYS[tier]}`,
        rule.name,
        `Moving to ${tier} on day ${action.days} and ${next !== undefined ? `to ${TIER_ACTIONS[next.name]} ` : ""}${next !== undefined ? "" : "deleting "}on day ${leavesAt} leaves ${penalty} days of the minimum unused, and those days are billed anyway. The rule reads as a saving and is a charge: you pay for ${MINIMUM_DAYS[tier]} days of ${tier} and get ${stay}.`,
        `Either delay the ${next !== undefined ? "next transition" : "delete"} to day ${action.days + MINIMUM_DAYS[tier]} or later, or skip the ${tier} tier for data with this lifetime and go straight to the one it ends in.`,
        `${action.days} to ${leavesAt} is ${stay} days, minimum ${MINIMUM_DAYS[tier]}`,
      ));
    }

    // --- tier transitions that go backwards ---------------------------------------
    const order = ["cool", "cold", "archive"];
    for (let i = 1; i < tierActions.length; i += 1) {
      const previous = TIER_ACTIONS[tierActions[i - 1].name];
      const current = TIER_ACTIONS[tierActions[i].name];
      if (order.indexOf(current) <= order.indexOf(previous)) {
        findings.push(f(
          "BLOB-LC-TIER-ORDER", "critical", "validity",
          `${rule.name} moves to ${current} on day ${tierActions[i].days} after ${previous} on day ${tierActions[i - 1].days}`,
          rule.name,
          "Lifecycle transitions only go towards cooler tiers. A rule that tries to move back warms nothing: rehydrating from archive is an explicit operation with a cost and a delay, and it is not something a policy can do.",
          "Remove the backwards transition. If data needs to come out of archive, rehydrate it deliberately rather than expecting a policy to.",
        ));
      }
    }

    // --- archive is offline --------------------------------------------------------
    const archive = tierActions.find((a) => a.name === "tierToArchive");
    if (archive !== undefined) {
      findings.push(f(
        "BLOB-LC-ARCHIVE-OFFLINE", "medium", "reliability",
        `${rule.name} archives blobs on day ${archive.days}, after which they cannot be read at all`,
        rule.name,
        "Archive is offline. A GET against an archived blob fails until it has been rehydrated, which takes up to 15 hours at standard priority and under an hour at high priority, and costs a rehydration fee on top of the tier price. Any code that reads this data starts failing on day " + String(archive.days) + " with an error about the tier rather than about the blob.",
        "Confirm nothing reads this prefix after that point. If something might, use cold rather than archive: it is online, and its 90 day minimum is still most of the saving.",
      ));
    }

    // --- the condition key -----------------------------------------------------------
    for (const action of rule.actions) {
      if (action.conditionKey === "daysAfterLastAccessTimeGreaterThan") {
        findings.push(f(
          "BLOB-LC-ACCESS-TRACKING", "high", "reliability",
          `${rule.name} uses last access time, which does nothing until access tracking is enabled`,
          rule.name,
          "Access time tracking is off by default on a storage account. The policy is accepted and validates, and no blob ever matches this condition, so the rule sits there looking correct and moving nothing. There is no warning anywhere, because the policy itself is legal.",
          "Enable it: az storage account blob-service-properties update --enable-last-access-tracking true. It only starts recording from the moment it is on, so nothing has a last access time before that, and the rule will not fire until the threshold has passed since enabling.",
          `${action.target}.${action.name}`,
        ));
      }
      if (action.target === "baseBlob" && action.conditionKey === "daysAfterCreationGreaterThan") {
        findings.push(f(
          "BLOB-LC-WRONG-CONDITION", "critical", "validity",
          `${rule.name} uses daysAfterCreationGreaterThan on a base blob`,
          rule.name,
          "Base blobs are measured from LAST MODIFIED, and creation time applies to snapshots and versions. The service rejects the combination, so the policy does not apply at all rather than applying to the wrong thing, which is at least loud.",
          "Use daysAfterModificationGreaterThan for baseBlob, and daysAfterCreationGreaterThan for snapshot and version.",
          `${action.target}.${action.name}`,
        ));
      }
      if ((action.target === "snapshot" || action.target === "version")
        && action.conditionKey === "daysAfterModificationGreaterThan") {
        findings.push(f(
          "BLOB-LC-WRONG-CONDITION", "critical", "validity",
          `${rule.name} uses daysAfterModificationGreaterThan on a ${action.target}`,
          rule.name,
          "A snapshot and a version are immutable, so they have no modification time to measure from. The condition is creation time, and the service rejects the other one.",
          "Use daysAfterCreationGreaterThan here.",
          `${action.target}.${action.name}`,
        ));
      }
    }

    // --- what the rule actually covers -------------------------------------------------
    if (rule.blobTypes.length === 0) {
      findings.push(f(
        "BLOB-LC-NO-BLOB-TYPES", "critical", "validity",
        `${rule.name} declares no blobTypes`,
        rule.name,
        "blobTypes is required, and a rule without it does not deploy. It is also the field that decides whether the rule touches append blobs and page blobs, which support fewer tier transitions than block blobs do.",
        'Add "blobTypes": ["blockBlob"] unless you genuinely mean the others.',
      ));
    } else if (rule.blobTypes.includes("appendBlob") && tierActions.some((a) => a.name === "tierToArchive")) {
      findings.push(f(
        "BLOB-LC-APPEND-ARCHIVE", "high", "validity",
        `${rule.name} archives append blobs, which is not supported`,
        rule.name,
        "Append blobs support delete and nothing else in a lifecycle policy. A tier action against them is silently skipped rather than reported, so the rule works for the block blobs it matches and quietly does nothing for the rest.",
        "Split the rule: one for blockBlob with the tier actions, one for appendBlob with delete only.",
      ));
    }

    if (rule.prefixMatch.length === 0 && rule.actions.some((a) => a.name === "delete")) {
      findings.push(f(
        "BLOB-LC-DELETE-WHOLE-ACCOUNT", "critical", "reliability",
        `${rule.name} deletes and has no prefixMatch, so it applies to every container in the account`,
        rule.name,
        "An empty filter is not a narrow filter, it is the whole storage account. A retention rule written for one container deletes from all of them, including containers created later by somebody who never saw this policy.",
        'Add a prefixMatch. The first segment is the CONTAINER name, so it reads "container/path" rather than starting at the path: ["logs/"] means the logs container, not a logs folder in every container.',
      ));
    }

    if (!rule.enabled) {
      findings.push(f(
        "BLOB-LC-DISABLED", "info", "validity",
        `${rule.name} is disabled`,
        rule.name,
        "It is in the policy and it is not running. A disabled delete rule means data is accumulating that somebody intended to remove, and the bill has been growing since it was switched off.",
        "Enable it or remove it. A rule disabled long enough that nobody remembers why is a decision nobody has made.",
      ));
    }

    for (const action of [...tierActions, ...(deleteAction !== undefined ? [deleteAction] : [])]) {
      rows.push(`  ${rule.name.slice(0, 22).padEnd(22)} day ${String(action.days).padStart(5)}  ${action.target}.${action.name}${rule.enabled ? "" : "  (disabled)"}`);
    }
  }

  if (rules.length > MAX_RULES) {
    findings.push(f(
      "BLOB-LC-TOO-MANY-RULES", "critical", "validity",
      `${rules.length} rules, and a policy holds at most ${MAX_RULES}`,
      "policy",
      "The service rejects the whole document, so none of the rules apply rather than the first hundred.",
      "Merge rules that share a schedule and differ only in prefix: prefixMatch takes a list.",
    ));
  }

  findings.push(f(
    "BLOB-LC-TIMING", "info", "reliability",
    "The policy runs once a day, and a new one can take 48 hours to take effect",
    "policy",
    "Nothing happens immediately. After adding or editing a policy, up to 24 hours pass before it is applied and up to another 24 before the actions complete, so the first day of \"it did not delete anything\" is the expected behaviour rather than a fault. On a large account the run itself takes time too, and blobs are processed in no particular order.",
    "Check the following day. If you need something gone now, delete it directly rather than waiting for the policy.",
  ));

  const panel = [
    `${rules.length} rule${rules.length === 1 ? "" : "s"}, in the order actions apply`,
    "",
    ...rows,
    "",
    `  Minimum storage duration: cool ${MINIMUM_DAYS.cool} days, cold ${MINIMUM_DAYS.cold}, archive ${MINIMUM_DAYS.archive}.`,
    "  Leaving a tier before its minimum is billed for the remainder anyway.",
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  const penalties = findings.filter((x) => x.id === "BLOB-LC-EARLY-DELETION").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? " that stops" : "s that stop"} this policy working`
        : penalties > 0
          ? `${penalties} transition${penalties === 1 ? "" : "s"} that leave a tier before its minimum`
          : `${rules.length} rule${rules.length === 1 ? "" : "s"}, no early deletion penalties`,
      detail: "This reads the policy, not the account. It cannot see which tier a blob is in now, whether access tracking is enabled, or how much data each prefix holds, and all three change what the policy costs.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Timeline",
  };
}
