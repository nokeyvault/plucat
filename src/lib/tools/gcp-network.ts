// GCP VPC firewall rules, read the way the VPC evaluates them.
//
// Google's model looks like Azure's and behaves differently in the two places
// that decide outcomes:
//
//   **Priority ties are broken by DENY, not by order.** Two rules at the same
//   priority matching the same packet, one allow and one deny, and the deny
//   wins. Azure forbids the tie; AWS has no denies at all. So the safe habit
//   from either of those is wrong here, and a deny added at the same number as
//   an existing allow silently takes precedence.
//
//   **There are two implied rules at 65535 that cannot be deleted:** allow all
//   egress, deny all ingress. So a VPC with no rules of its own already lets
//   everything out and nothing in, and "we have no firewall rules" means
//   unrestricted egress rather than an unconfigured network.
//
// And the targeting model is its own trap: a rule with NO target tags and no
// target service accounts applies to every instance in the network, which is
// almost never what someone writing their first rule intends. Source tags apply
// only to ingress, and mixing tags and service accounts in one rule is not
// allowed at all.
//
// Nothing here calls GCP. What is pasted is the rule set; what comes back is
// what those rules do.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// --- the model -------------------------------------------------------------------

export type FirewallDirection = "INGRESS" | "EGRESS";

export interface PortRule {
  protocol: string;
  ports: string[];
}

export interface FirewallRule {
  name: string;
  priority: number;
  direction: FirewallDirection;
  /** Exactly one of these is set on a real rule. */
  allowed: PortRule[];
  denied: PortRule[];
  sourceRanges: string[];
  sourceTags: string[];
  sourceServiceAccounts: string[];
  destinationRanges: string[];
  targetTags: string[];
  targetServiceAccounts: string[];
  disabled: boolean;
  logging: boolean;
  isImplied: boolean;
}

/** The default priority when a rule does not name one. */
export const DEFAULT_PRIORITY = 1000;
export const MIN_PRIORITY = 0;
export const MAX_PRIORITY = 65535;

/**
 * The two rules every VPC network has and nobody can remove.
 *
 * They sit at the lowest possible precedence, so any rule you write is reached
 * first. Their importance is what they say about a network with no rules of its
 * own: egress is open, ingress is closed.
 */
export const IMPLIED_RULES: FirewallRule[] = [
  {
    name: "default-allow-egress", priority: MAX_PRIORITY, direction: "EGRESS",
    allowed: [{ protocol: "all", ports: [] }], denied: [],
    sourceRanges: [], sourceTags: [], sourceServiceAccounts: [],
    destinationRanges: ["0.0.0.0/0"], targetTags: [], targetServiceAccounts: [],
    disabled: false, logging: false, isImplied: true,
  },
  {
    name: "default-deny-ingress", priority: MAX_PRIORITY, direction: "INGRESS",
    allowed: [], denied: [{ protocol: "all", ports: [] }],
    sourceRanges: ["0.0.0.0/0"], sourceTags: [], sourceServiceAccounts: [],
    destinationRanges: [], targetTags: [], targetServiceAccounts: [],
    disabled: false, logging: false, isImplied: true,
  },
];

/** Ports where exposure to 0.0.0.0/0 is worth naming, and why. */
export const SENSITIVE_PORTS: Record<number, string> = {
  22: "SSH",
  23: "Telnet, which is unencrypted",
  445: "SMB",
  1433: "SQL Server",
  3306: "MySQL",
  3389: "RDP",
  5432: "PostgreSQL",
  6379: "Redis, which has no authentication by default",
  8080: "an HTTP service, often an admin console",
  9200: "Elasticsearch",
  27017: "MongoDB",
};

/**
 * Google's own source ranges, which are not the public internet.
 *
 * 35.235.240.0/20 is Identity-Aware Proxy TCP forwarding, and an SSH rule
 * restricted to it is the RECOMMENDED shape rather than a finding. Reporting it
 * as public exposure would be the false positive most likely to get this tool
 * dismissed by someone who did the right thing.
 */
export const GOOGLE_SOURCE_RANGES: Record<string, string> = {
  "35.235.240.0/20": "Identity-Aware Proxy TCP forwarding",
  "130.211.0.0/22": "Google load balancer health checks",
  "35.191.0.0/16": "Google load balancer health checks",
  "35.199.192.0/19": "Cloud DNS outbound forwarding",
};

// --- parsing -----------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((x) => String(x)) : [];

const portRules = (value: unknown): PortRule[] => {
  if (!Array.isArray(value)) return [];
  const out: PortRule[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const protocol = String(entry.IPProtocol ?? entry.ipProtocol ?? entry.protocol ?? "").toLowerCase();
    if (protocol === "") continue;
    out.push({ protocol, ports: strings(entry.ports) });
  }
  return out;
};

/**
 * One rule out of `gcloud compute firewall-rules list --format=json`, the REST
 * shape, or a Terraform `google_compute_firewall` state entry.
 *
 * `IPProtocol` is the awkward field: the API spells it with two capitals, the
 * Terraform provider spells it `protocol`, and a reader that knows only one of
 * them silently produces a rule with no protocol and no ports, which then
 * matches nothing and reports nothing.
 */
export const parseFirewallRule = (raw: unknown): FirewallRule | null => {
  if (!isRecord(raw)) return null;
  const allowed = portRules(raw.allowed ?? raw.allow);
  const denied = portRules(raw.denied ?? raw.deny);
  if (allowed.length === 0 && denied.length === 0) return null;

  const priorityRaw = raw.priority;
  const priority = priorityRaw === undefined || priorityRaw === null
    ? DEFAULT_PRIORITY
    : Number(priorityRaw);

  return {
    name: String(raw.name ?? "unnamed"),
    priority: Number.isFinite(priority) ? priority : DEFAULT_PRIORITY,
    direction: String(raw.direction ?? "INGRESS").toUpperCase() === "EGRESS" ? "EGRESS" : "INGRESS",
    allowed,
    denied,
    sourceRanges: strings(raw.sourceRanges ?? raw.source_ranges),
    sourceTags: strings(raw.sourceTags ?? raw.source_tags),
    sourceServiceAccounts: strings(raw.sourceServiceAccounts ?? raw.source_service_accounts),
    destinationRanges: strings(raw.destinationRanges ?? raw.destination_ranges),
    targetTags: strings(raw.targetTags ?? raw.target_tags),
    targetServiceAccounts: strings(raw.targetServiceAccounts ?? raw.target_service_accounts),
    disabled: raw.disabled === true,
    logging: isRecord(raw.logConfig) ? raw.logConfig.enable === true : raw.log_config !== undefined,
    isImplied: false,
  };
};

export interface FirewallParse {
  rules: FirewallRule[];
  errors: string[];
}

export const parseFirewall = (input: string): FirewallParse => {
  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return { rules: [], errors: [`Not valid JSON: ${(e as Error).message}`] };
  }

  let candidates: unknown[] = [];
  if (Array.isArray(doc)) candidates = doc;
  else if (isRecord(doc) && Array.isArray(doc.items)) candidates = doc.items;
  else if (isRecord(doc) && Array.isArray(doc.resources)) candidates = doc.resources;
  else candidates = [doc];

  const rules: FirewallRule[] = [];
  const errors: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const rule = parseFirewallRule(candidate);
    if (rule === null) errors.push(`Entry ${index + 1} has no allowed or denied block, so it is not a firewall rule`);
    else rules.push(rule);
  }
  return { rules, errors };
};

// --- evaluation ---------------------------------------------------------------------

export const portMatches = (ports: string[], port: number): boolean => {
  // An empty ports list on a protocol means every port of that protocol, which
  // is the opposite of what an empty list usually means and is easy to read as
  // "no ports".
  if (ports.length === 0) return true;
  for (const range of ports) {
    const value = range.trim();
    if (value.includes("-")) {
      const [lo, hi] = value.split("-").map((x) => Number(x.trim()));
      if (Number.isFinite(lo) && Number.isFinite(hi) && port >= lo && port <= hi) return true;
      continue;
    }
    if (Number(value) === port) return true;
  }
  return false;
};

export const isPublicSource = (ranges: string[]): boolean =>
  ranges.some((r) => r.trim() === "0.0.0.0/0" || r.trim() === "::/0");

/**
 * The rule that decides a packet, with GCP's tie-break.
 *
 * Lowest priority number first, and on a tie the DENY wins. That second half is
 * the difference from every other cloud's firewall and is why this is a
 * function rather than a sort followed by `find`.
 *
 * `matchesSource` narrows the rules considered to those whose source could
 * carry the traffic being asked about, and omitting it was a real bug: without
 * it, a rule allowing port 22 from the IAP range counted as the decider for
 * port 22 FROM THE INTERNET, so a second rule opening 22 to 0.0.0.0/0 was
 * reported as already handled. Two rules can both match a port and cover
 * different sources, and only the ones covering the source in question decide
 * anything about it.
 */
export const decidingRule = (
  rules: FirewallRule[], direction: FirewallDirection, protocol: string, port: number,
  matchesSource: (rule: FirewallRule) => boolean = () => true,
): FirewallRule | undefined => {
  const matching = rules
    .filter((r) => !r.disabled && r.direction === direction && matchesSource(r))
    .filter((r) => {
      const blocks = r.allowed.length > 0 ? r.allowed : r.denied;
      return blocks.some((b) =>
        (b.protocol === "all" || b.protocol === protocol) && portMatches(b.ports, port));
    })
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      // Deny before allow at the same priority, which IS the evaluation rule.
      const aDeny = a.denied.length > 0 ? 0 : 1;
      const bDeny = b.denied.length > 0 ? 0 : 1;
      return aDeny - bDeny;
    });
  return matching[0];
};

// --- the analyzer ----------------------------------------------------------------------

export function analyzeFirewallRules(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste the output of gcloud compute firewall-rules list --format=json, or a single rule." },
      findings: [],
    };
  }

  const parsed = parseFirewall(input);
  const findings: Finding[] = [];

  for (const e of parsed.errors) {
    findings.push(f("GCPFW-PARSE", "high", "validity", e, "input",
      "A rule that cannot be read is a rule nothing checked, and the evaluation order below is missing it.",
      "Every firewall rule has an allowed or a denied block. Paste the JSON gcloud prints rather than a summary table."));
  }

  if (parsed.rules.length === 0) {
    return {
      verdict: { ok: false, title: "No firewall rules found", detail: "Expected objects with an allowed or denied block. gcloud compute firewall-rules list --format=json produces exactly that." },
      findings,
    };
  }

  const rules = parsed.rules;
  const ingress = [...rules].filter((r) => r.direction === "INGRESS").sort((a, b) => a.priority - b.priority);
  const egress = [...rules].filter((r) => r.direction === "EGRESS").sort((a, b) => a.priority - b.priority);

  // --- validity -------------------------------------------------------------------------
  for (const r of rules) {
    if (r.priority < MIN_PRIORITY || r.priority > MAX_PRIORITY) {
      findings.push(f(
        "GCPFW-PRIORITY-RANGE", "critical", "validity",
        `${r.name} has priority ${r.priority}, outside 0 to ${MAX_PRIORITY}`,
        r.name,
        "The API rejects it, so this rule does not exist as written.",
        `Use a number between ${MIN_PRIORITY} and ${MAX_PRIORITY}. ${DEFAULT_PRIORITY} is the default when none is given.`,
      ));
    }
    if (r.allowed.length > 0 && r.denied.length > 0) {
      findings.push(f(
        "GCPFW-ALLOW-AND-DENY", "critical", "validity",
        `${r.name} has both an allowed and a denied block`,
        r.name,
        "A rule is one or the other. The API rejects this, and a document containing it describes something that cannot be created.",
        "Split it into two rules, and remember that at equal priority the deny takes precedence.",
      ));
    }
    if (r.targetTags.length > 0 && r.targetServiceAccounts.length > 0) {
      findings.push(f(
        "GCPFW-TAGS-AND-SA", "critical", "validity",
        `${r.name} targets both tags and service accounts`,
        r.name,
        "GCP does not allow a rule to mix the two targeting models, because an instance could match one and not the other and there is no defined answer for that. The API rejects it.",
        "Pick one. Service accounts are the stronger choice: a tag can be added by anyone who can edit the instance, and changing an instance's service account requires stopping it.",
      ));
    }
    if (r.direction === "EGRESS" && (r.sourceRanges.length > 0 || r.sourceTags.length > 0)) {
      findings.push(f(
        "GCPFW-EGRESS-SOURCE", "high", "validity",
        `${r.name} is an egress rule with a source`,
        r.name,
        "Egress rules filter on destinationRanges. A source on an egress rule is either rejected or ignored depending on how it was created, and if it is ignored the rule is far broader than it reads.",
        "Use destinationRanges for egress. The source is the instance the rule targets, which is what targetTags or targetServiceAccounts selects.",
      ));
    }
    if (r.direction === "INGRESS" && r.sourceTags.length > 0 && r.sourceRanges.length === 0
      && r.sourceServiceAccounts.length === 0) {
      // Not a fault: source tags are a legitimate and common way to express
      // instance-to-instance rules. Worth naming because of what they do NOT do.
      findings.push(f(
        "GCPFW-SOURCE-TAGS", "low", "security",
        `${r.name} matches on source tags, which any instance editor can add`,
        r.name,
        "A network tag is a label on an instance, and anyone with permission to edit an instance can add one. So the rule's boundary is whoever can edit instances in the project rather than whoever owns the workload. Source tags also work only for ingress, and only from instances in the same network.",
        "Use sourceServiceAccounts where the distinction matters. Changing an instance's service account requires stopping it, which makes it a much harder boundary to move.",
      ));
    }
    if (r.disabled) {
      findings.push(f(
        "GCPFW-DISABLED", "info", "validity",
        `${r.name} is disabled`,
        r.name,
        "It is in the configuration and it is not in effect. A disabled deny is the shape worth checking twice, because the traffic it was written to stop is flowing now.",
        "Delete it or enable it. A rule that has been disabled for a long time is a decision nobody has made.",
      ));
    }
  }

  // --- THE finding: public exposure ------------------------------------------------------
  for (const r of ingress) {
    if (r.allowed.length === 0 || r.disabled || !isPublicSource(r.sourceRanges)) continue;

    const openAll = r.allowed.some((b) => b.protocol === "all" || b.ports.length === 0);
    const exposed: string[] = [];
    for (const [portRaw, what] of Object.entries(SENSITIVE_PORTS)) {
      const port = Number(portRaw);
      const matches = r.allowed.some((b) =>
        (b.protocol === "all" || b.protocol === "tcp") && portMatches(b.ports, port));
      if (!matches) continue;
      // Only when this rule is the one that decides. A lower-priority deny, or
      // a deny at the same priority, means the port is not reachable.
      // Only rules that admit the internet can decide what the internet reaches.
      // A deny scoped to a private range is not an answer to this question.
      const decider = decidingRule(rules, "INGRESS", "tcp", port, (o) => isPublicSource(o.sourceRanges));
      if (decider !== undefined && decider !== r) continue;
      exposed.push(`${port} (${what})`);
    }

    if (openAll) {
      findings.push(f(
        "GCPFW-PUBLIC-ALL", "critical", "security",
        `${r.name} allows every port from 0.0.0.0/0`,
        r.name,
        `A protocol of all, or an empty ports list, means every port. At priority ${r.priority} this is reached before anything numbered higher, and the implied deny at ${MAX_PRIORITY} never gets a chance.`,
        "Name the protocol and the ports. If the service is genuinely public, put it behind a load balancer and allow only the health check ranges plus the load balancer, rather than the whole internet to the instance.",
        `priority ${r.priority}, targets ${r.targetTags.length + r.targetServiceAccounts.length === 0 ? "EVERY instance in the network" : [...r.targetTags, ...r.targetServiceAccounts].join(", ")}`,
      ));
    } else if (exposed.length > 0) {
      findings.push(f(
        "GCPFW-PUBLIC-SENSITIVE-PORT", "critical", "security",
        `${r.name} exposes ${exposed.join(", ")} to 0.0.0.0/0`,
        r.name,
        "These are management and database ports. Open to the internet they are found by scanners within minutes, and after that the credential is the only control left.",
        "For SSH use Identity-Aware Proxy and restrict the source to 35.235.240.0/20, which needs no public IP at all. For databases use a private IP and Private Service Connect.",
        `priority ${r.priority}, source ${r.sourceRanges.join(", ")}`,
      ));
    }
  }

  // --- targeting -------------------------------------------------------------------------
  for (const r of rules) {
    if (r.disabled) continue;
    if (r.targetTags.length > 0 || r.targetServiceAccounts.length > 0) continue;
    findings.push(f(
      "GCPFW-NO-TARGET", "high", "security",
      `${r.name} has no target, so it applies to every instance in the network`,
      r.name,
      "An empty target is not 'no instances', it is all of them, present and future. A rule written for one service therefore also opens the same port on everything else in the VPC, including instances created later by someone who never saw this rule.",
      "Set targetServiceAccounts to the workload's service account, or targetTags if service accounts are not practical. Leave it empty only when the rule is genuinely network-wide, such as a deny.",
      `priority ${r.priority}, ${r.direction}`,
    ));
  }

  // --- the tie-break ---------------------------------------------------------------------
  const byPriority = new Map<string, FirewallRule[]>();
  for (const r of rules) {
    const key = `${r.direction}:${r.priority}`;
    byPriority.set(key, [...(byPriority.get(key) ?? []), r]);
  }
  for (const [key, group] of byPriority) {
    if (group.length < 2) continue;
    const hasDeny = group.some((r) => r.denied.length > 0);
    const hasAllow = group.some((r) => r.allowed.length > 0);
    if (!hasDeny || !hasAllow) continue;
    findings.push(f(
      "GCPFW-PRIORITY-TIE", "high", "validity",
      `An allow and a deny share priority ${key.split(":")[1]}, and the deny wins`,
      group.map((r) => r.name).join(", "),
      "GCP breaks a priority tie in favour of the deny. That is the opposite of a first-match-wins model and the opposite of an ordering guess, so a deny added at the same number as an existing allow silently takes precedence over it without either rule looking changed.",
      "Give them different priorities so the intent is in the configuration rather than in a tie-break rule the reader has to know.",
    ));
  }

  // --- egress and the implied rules --------------------------------------------------------
  if (egress.length === 0) {
    findings.push(f(
      "GCPFW-NO-EGRESS-RULES", "medium", "security",
      `No egress rules, so the implied allow at ${MAX_PRIORITY} lets everything out`,
      "default-allow-egress",
      "A VPC with no egress rules is not an unconfigured network, it is an open one. Every instance can reach any address on the internet, which is the path a compromised host uses to fetch a payload and to send data out. Nothing in the pasted rules restricts it.",
      "Add a deny for 0.0.0.0/0 egress at a high priority number, then allow what is needed at lower numbers. Expect to allow 199.36.153.8/30 for Private Google Access, or the platform's own agents stop working.",
    ));
  }

  const loggingOff = rules.filter((r) => !r.logging && !r.disabled);
  if (loggingOff.length === rules.length && rules.length > 0) {
    findings.push(f(
      "GCPFW-NO-LOGGING", "low", "reliability",
      "No rule has firewall logging enabled",
      "logConfig",
      "Without it there is no record of which rule allowed or denied a connection, so debugging a blocked connection is a matter of reading the rules and guessing, and an incident afterwards has nothing to reconstruct from.",
      "Enable logging on the rules that matter, particularly the denies. It is billed as log volume, so turning it on everywhere at once is worth costing first.",
    ));
  }

  // --- panel ---------------------------------------------------------------------------------
  const all = [...rules, ...IMPLIED_RULES];
  const width = Math.max(...all.map((r) => r.name.length), 4);
  const describe = (r: FirewallRule) => {
    const blocks = r.allowed.length > 0 ? r.allowed : r.denied;
    return blocks
      .map((b) => (b.ports.length === 0 ? `${b.protocol}:*` : `${b.protocol}:${b.ports.join(",")}`))
      .join(" ") || "-";
  };
  const row = (r: FirewallRule) => {
    const from = r.direction === "INGRESS"
      ? [...r.sourceRanges, ...r.sourceTags, ...r.sourceServiceAccounts].join(",") || "-"
      : [...r.destinationRanges].join(",") || "-";
    const target = [...r.targetTags, ...r.targetServiceAccounts].join(",") || "ALL instances";
    const action = r.denied.length > 0 ? "DENY " : "ALLOW";
    return `  ${String(r.priority).padStart(5)}  ${r.name.padEnd(width)}  ${action}  ${describe(r).padEnd(14)}  ${from} -> ${target}${r.disabled ? "  (disabled)" : ""}`;
  };

  const panel = [
    "Ingress, in evaluation order",
    ...ingress.map(row),
    ...IMPLIED_RULES.filter((r) => r.direction === "INGRESS").map((r) => `${row(r)}   (implied)`),
    "",
    "Egress, in evaluation order",
    ...egress.map(row),
    ...IMPLIED_RULES.filter((r) => r.direction === "EGRESS").map((r) => `${row(r)}   (implied)`),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} rule problem${criticals === 1 ? "" : "s"}, evaluated lowest priority first`
        : `${rules.length} rule${rules.length === 1 ? "" : "s"}, plus the two GCP implies`,
      detail: `Lowest priority number wins, and on a tie the deny wins, which is the rule most easily carried over wrong from another cloud. The implied rules at ${MAX_PRIORITY} are shown because they are already in effect and cannot be deleted.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Evaluation order",
  };
}
