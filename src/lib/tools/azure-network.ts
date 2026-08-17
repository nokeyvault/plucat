// Azure network security group rules, read the way Azure evaluates them.
//
// An NSG is not a list of allowed traffic, it is a priority-ordered decision
// table, and three things about that surprise people who arrive from AWS
// security groups:
//
//   **First match wins, and lower priority number is higher precedence.** So a
//   deny at 200 does nothing when an allow at 100 already matched. In an AWS
//   security group there is no ordering and no deny at all, so the instinct to
//   "add a deny rule" produces a rule that is never reached.
//
//   **The default rules are already there, at 65000 and above.** In particular
//   `AllowVnetInBound` at 65000 permits everything from the whole virtual
//   network, so an NSG with no rules of its own is not closed to the VNet, it
//   is open to it. Closing that off means writing a deny at a LOWER number,
//   which is the opposite of what "add it at the end" suggests.
//
//   **Two NSGs apply and both must allow.** Inbound traffic is evaluated at the
//   subnet NSG and then at the NIC NSG; outbound is the reverse. An allow in
//   one and no allow in the other is a deny, and the portal shows each NSG
//   looking correct on its own. This is the single most common reason a rule
//   that reads right does nothing.
//
// Nothing here calls Azure. What is pasted is the rule set; what comes back is
// what those rules do, which is a different question from what is deployed.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// --- the model -----------------------------------------------------------------

export type Direction = "Inbound" | "Outbound";
export type Access = "Allow" | "Deny";

export interface NsgRule {
  name: string;
  priority: number;
  direction: Direction;
  access: Access;
  protocol: string;
  sourceAddressPrefixes: string[];
  sourcePortRanges: string[];
  destinationAddressPrefixes: string[];
  destinationPortRanges: string[];
  /** True for the rules Azure supplies rather than ones in the pasted document. */
  isDefault: boolean;
}

/**
 * The default rules every NSG carries, at priorities Azure reserves.
 *
 * These are not optional and they cannot be deleted, only overridden by a rule
 * with a lower number. `AllowVnetInBound` is the one that matters: it is why an
 * NSG with no inbound rules still admits everything from the virtual network,
 * including every other subnet in it and anything peered.
 */
export const DEFAULT_RULES: NsgRule[] = [
  {
    name: "AllowVnetInBound", priority: 65000, direction: "Inbound", access: "Allow", protocol: "*",
    sourceAddressPrefixes: ["VirtualNetwork"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["VirtualNetwork"], destinationPortRanges: ["*"], isDefault: true,
  },
  {
    name: "AllowAzureLoadBalancerInBound", priority: 65001, direction: "Inbound", access: "Allow", protocol: "*",
    sourceAddressPrefixes: ["AzureLoadBalancer"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["*"], destinationPortRanges: ["*"], isDefault: true,
  },
  {
    name: "DenyAllInBound", priority: 65500, direction: "Inbound", access: "Deny", protocol: "*",
    sourceAddressPrefixes: ["*"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["*"], destinationPortRanges: ["*"], isDefault: true,
  },
  {
    name: "AllowVnetOutBound", priority: 65000, direction: "Outbound", access: "Allow", protocol: "*",
    sourceAddressPrefixes: ["VirtualNetwork"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["VirtualNetwork"], destinationPortRanges: ["*"], isDefault: true,
  },
  {
    name: "AllowInternetOutBound", priority: 65001, direction: "Outbound", access: "Allow", protocol: "*",
    sourceAddressPrefixes: ["*"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["Internet"], destinationPortRanges: ["*"], isDefault: true,
  },
  {
    name: "DenyAllOutBound", priority: 65500, direction: "Outbound", access: "Deny", protocol: "*",
    sourceAddressPrefixes: ["*"], sourcePortRanges: ["*"],
    destinationAddressPrefixes: ["*"], destinationPortRanges: ["*"], isDefault: true,
  },
];

/** The lowest and highest priority a user rule may use. */
export const MIN_PRIORITY = 100;
export const MAX_PRIORITY = 4096;

/**
 * Service tags that mean "everything on the internet" when used as a source.
 *
 * `*`, `0.0.0.0/0` and `Internet` are the same thing in an inbound rule, and
 * only the last one reads as a restriction.
 */
export const INTERNET_SOURCES = new Set(["*", "0.0.0.0/0", "internet", "any", "::/0"]);

/** Ports where exposure to the internet is worth naming, and why. */
export const SENSITIVE_PORTS: Record<number, string> = {
  22: "SSH",
  23: "Telnet, which is unencrypted",
  135: "RPC endpoint mapper",
  445: "SMB",
  1433: "SQL Server",
  1521: "Oracle",
  3306: "MySQL",
  3389: "RDP",
  5432: "PostgreSQL",
  5985: "WinRM over HTTP",
  5986: "WinRM over HTTPS",
  6379: "Redis, which has no authentication by default",
  9200: "Elasticsearch",
  27017: "MongoDB",
};

// --- parsing ---------------------------------------------------------------------

const asArray = (value: unknown, single: unknown): string[] => {
  if (Array.isArray(value) && value.length > 0) return value.map((x) => String(x));
  if (typeof single === "string" && single !== "") return [single];
  if (Array.isArray(value)) return [];
  return [];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * One rule out of whatever shape it arrived in.
 *
 * Azure serves these three ways and people paste all three: the ARM resource
 * with a `properties` object, the flattened object `az network nsg rule list`
 * prints, and the camelCase form from the REST API. The property names differ
 * only in case and nesting, so one reader handles all of them rather than the
 * tool refusing a paste that is obviously an NSG rule.
 */
export const parseRule = (raw: unknown): NsgRule | null => {
  if (!isRecord(raw)) return null;
  const props = isRecord(raw.properties) ? raw.properties : raw;
  const get = (...names: string[]): unknown => {
    for (const n of names) {
      if (props[n] !== undefined && props[n] !== null) return props[n];
      if (raw[n] !== undefined && raw[n] !== null) return raw[n];
    }
    return undefined;
  };

  const priority = Number(get("priority"));
  const directionRaw = String(get("direction") ?? "").toLowerCase();
  const accessRaw = String(get("access") ?? "").toLowerCase();
  if (!Number.isFinite(priority) || directionRaw === "" || accessRaw === "") return null;

  return {
    name: String(raw.name ?? get("name") ?? `priority ${priority}`),
    priority,
    direction: directionRaw.startsWith("in") ? "Inbound" : "Outbound",
    access: accessRaw.startsWith("allow") ? "Allow" : "Deny",
    protocol: String(get("protocol") ?? "*"),
    sourceAddressPrefixes: asArray(get("sourceAddressPrefixes"), get("sourceAddressPrefix")),
    sourcePortRanges: asArray(get("sourcePortRanges"), get("sourcePortRange")),
    destinationAddressPrefixes: asArray(get("destinationAddressPrefixes"), get("destinationAddressPrefix")),
    destinationPortRanges: asArray(get("destinationPortRanges"), get("destinationPortRange")),
    isDefault: false,
  };
};

export interface NsgParse {
  rules: NsgRule[];
  errors: string[];
}

export const parseNsg = (input: string): NsgParse => {
  const errors: string[] = [];
  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return { rules: [], errors: [`Not valid JSON: ${(e as Error).message}`] };
  }

  // A whole NSG resource, a securityRules array, or a bare list of rules.
  let candidates: unknown[] = [];
  if (Array.isArray(doc)) {
    candidates = doc;
  } else if (isRecord(doc)) {
    const props = isRecord(doc.properties) ? doc.properties : doc;
    if (Array.isArray(props.securityRules)) candidates = props.securityRules;
    else if (Array.isArray(doc.securityRules)) candidates = doc.securityRules;
    else if (Array.isArray(doc.value)) candidates = doc.value;
    else candidates = [doc];
  }

  const rules: NsgRule[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const rule = parseRule(candidate);
    if (rule === null) errors.push(`Entry ${index + 1} has no priority, direction or access, so it is not a security rule`);
    else rules.push(rule);
  }
  return { rules, errors };
};

// --- evaluation --------------------------------------------------------------------

/** Ports named by a rule, expanded enough to test membership. */
export const portMatches = (ranges: string[], port: number): boolean => {
  for (const range of ranges) {
    const value = range.trim();
    if (value === "*") return true;
    if (value.includes("-")) {
      const [lo, hi] = value.split("-").map((x) => Number(x.trim()));
      if (Number.isFinite(lo) && Number.isFinite(hi) && port >= lo && port <= hi) return true;
      continue;
    }
    if (Number(value) === port) return true;
  }
  return false;
};

/** Whether a source prefix list admits the whole internet. */
export const isInternetSource = (prefixes: string[]): boolean =>
  prefixes.some((p) => INTERNET_SOURCES.has(p.trim().toLowerCase()));

/**
 * The rule that decides a given port, in priority order.
 *
 * Ties on priority cannot happen inside one NSG because Azure enforces
 * uniqueness, so a stable sort by priority alone is the real evaluation order.
 *
 * `matchesSource` narrows the rules considered to those whose source could
 * carry the traffic being asked about. Without it a deny scoped to a private
 * prefix would count as the decider for traffic from the internet, and an
 * internet exposure alongside it would be reported as already handled.
 */
export const decidingRule = (
  rules: NsgRule[], direction: Direction, port: number,
  matchesSource: (rule: NsgRule) => boolean = () => true,
): NsgRule | undefined =>
  [...rules]
    .filter((r) => r.direction === direction && matchesSource(r))
    .sort((a, b) => a.priority - b.priority)
    .find((r) => portMatches(r.destinationPortRanges, port));

// --- the analyzer ---------------------------------------------------------------------

export function analyzeNsgRules(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste an NSG resource, its securityRules array, or the output of az network nsg rule list." },
      findings: [],
    };
  }

  const parsed = parseNsg(input);
  const findings: Finding[] = [];

  for (const e of parsed.errors) {
    findings.push(f("NSG-PARSE", "high", "validity", e, "input",
      "A rule that cannot be read is a rule nothing checked, and the summary below is missing it.",
      "Paste the NSG resource, its securityRules array, or the JSON az network nsg rule list prints."));
  }

  if (parsed.rules.length === 0) {
    return {
      verdict: { ok: false, title: "No security rules found", detail: "Expected objects carrying priority, direction and access, either at the top level or under properties." },
      findings,
    };
  }

  const userRules = parsed.rules;
  const all = [...userRules, ...DEFAULT_RULES];
  const inbound = [...userRules].filter((r) => r.direction === "Inbound").sort((a, b) => a.priority - b.priority);
  const outbound = [...userRules].filter((r) => r.direction === "Outbound").sort((a, b) => a.priority - b.priority);

  // --- priority validity ------------------------------------------------------------
  const seenPriority = new Map<string, NsgRule>();
  for (const r of userRules) {
    if (r.priority < MIN_PRIORITY || r.priority > MAX_PRIORITY) {
      findings.push(f(
        "NSG-PRIORITY-RANGE", "critical", "validity",
        `${r.name} has priority ${r.priority}, outside the ${MIN_PRIORITY} to ${MAX_PRIORITY} range`,
        r.name,
        `Azure reserves everything below ${MIN_PRIORITY} and everything above ${MAX_PRIORITY} for its own default rules, and rejects a deployment that uses them. This one will not apply.`,
        `Renumber it inside ${MIN_PRIORITY} to ${MAX_PRIORITY}. Leave gaps, because inserting a rule between two consecutive numbers means renumbering.`,
      ));
    }
    const key = `${r.direction}:${r.priority}`;
    const first = seenPriority.get(key);
    if (first !== undefined) {
      findings.push(f(
        "NSG-DUPLICATE-PRIORITY", "critical", "validity",
        `${r.name} and ${first.name} both use priority ${r.priority} ${r.direction}`,
        r.name,
        "Priorities are unique per direction within an NSG, so this will not deploy. Until it does, which of the two applies is undefined, and a document that describes both is describing something that cannot exist.",
        "Renumber one of them.",
      ));
    } else {
      seenPriority.set(key, r);
    }
  }

  // --- THE finding: exposure to the internet -----------------------------------------
  for (const r of inbound) {
    if (r.access !== "Allow" || !isInternetSource(r.sourceAddressPrefixes)) continue;

    const exposed: string[] = [];
    for (const [portRaw, what] of Object.entries(SENSITIVE_PORTS)) {
      const port = Number(portRaw);
      if (!portMatches(r.destinationPortRanges, port)) continue;
      // Only if this rule is the one that decides. A lower-numbered deny in
      // front of it means the port is not actually reachable, and reporting it
      // anyway is the false positive that gets a tool ignored.
      // Only rules that admit the internet can decide what the internet reaches.
      // A deny scoped to a private prefix is not an answer to this question.
      const decider = decidingRule(userRules, "Inbound", port, (o) => isInternetSource(o.sourceAddressPrefixes));
      if (decider !== undefined && decider !== r) continue;
      exposed.push(`${port} (${what})`);
    }

    const allPorts = r.destinationPortRanges.some((p) => p.trim() === "*");
    if (allPorts) {
      findings.push(f(
        "NSG-INTERNET-ALL-PORTS", "critical", "security",
        `${r.name} allows every port from the internet`,
        r.name,
        `Source ${r.sourceAddressPrefixes.join(", ")} with destination port * is the whole internet to every listening service. At priority ${r.priority} it is evaluated before anything numbered higher, so a deny added afterwards at a larger number never runs.`,
        "Name the ports the service actually serves, and restrict the source to a service tag, an address prefix or an application security group. If it genuinely has to be public, that should be the load balancer's rule rather than the subnet's.",
        `priority ${r.priority}, source ${r.sourceAddressPrefixes.join(", ")}`,
      ));
    } else if (exposed.length > 0) {
      findings.push(f(
        "NSG-INTERNET-SENSITIVE-PORT", "critical", "security",
        `${r.name} exposes ${exposed.join(", ")} to the internet`,
        r.name,
        "These are management and database ports. Exposed to any source they are found within minutes by scanners, and the credential is then the only control left.",
        "Use Azure Bastion or a jump host for management access, and a private endpoint or service endpoint for data ports. If a source restriction is enough, replace * with the prefix or the service tag it should come from.",
        `priority ${r.priority}, ports ${r.destinationPortRanges.join(", ")}`,
      ));
    }
  }

  // --- rules that never run -------------------------------------------------------------
  for (const r of userRules) {
    const sameDirection = (r.direction === "Inbound" ? inbound : outbound)
      .filter((o) => o.priority < r.priority);
    const shadow = sameDirection.find((o) =>
      o.protocol === "*" || o.protocol.toLowerCase() === r.protocol.toLowerCase()
        ? o.destinationPortRanges.some((p) => p.trim() === "*")
          && o.sourceAddressPrefixes.some((p) => p.trim() === "*")
        : false);
    if (shadow !== undefined && shadow !== r) {
      findings.push(f(
        "NSG-UNREACHABLE", "high", "validity",
        `${r.name} at ${r.priority} is never reached: ${shadow.name} at ${shadow.priority} already matches everything`,
        r.name,
        "Evaluation stops at the first match and lower numbers go first, so a catch-all in front of this rule makes it dead. A deny written to close something the catch-all opened is the common shape, and it looks correct in the portal because both rules are listed.",
        `Renumber ${r.name} below ${shadow.priority}, or narrow ${shadow.name} so it stops matching this traffic.`,
        `${shadow.name} ${shadow.access} ${shadow.protocol} from ${shadow.sourceAddressPrefixes.join(", ")}`,
      ));
    }
  }

  // --- the VNet default ------------------------------------------------------------------
  const vnetDeny = inbound.find((r) =>
    r.access === "Deny"
    && r.priority < 65000
    && r.sourceAddressPrefixes.some((p) => /^(virtualnetwork|\*)$/i.test(p.trim())));
  if (vnetDeny === undefined) {
    findings.push(f(
      "NSG-VNET-OPEN-BY-DEFAULT", "medium", "security",
      "Nothing denies the virtual network, so AllowVnetInBound at 65000 admits every other subnet",
      "AllowVnetInBound",
      "An NSG with no matching rule is not closed to the VNet. The default rule at 65000 allows all traffic from VirtualNetwork, which includes every other subnet, every peered network, and anything with a VPN or ExpressRoute route into it. So lateral movement inside the network is permitted unless you write a rule against it, and the rule has to be numbered BELOW 65000 to be reached.",
      "Add a deny for VirtualNetwork at a high number inside the user range, 4000 or so, after the allows that need to keep working. Then the subnet only admits what you named.",
    ));
  }

  // --- the two-NSG rule --------------------------------------------------------------------
  findings.push(f(
    "NSG-TWO-LEVELS", "info", "validity",
    "Two NSGs can apply, and both have to allow",
    "evaluation",
    "Inbound traffic is evaluated at the subnet NSG first and then at the network interface NSG; outbound is the interface first and then the subnet. An allow in one and no allow in the other is a deny, and each NSG looks correct on its own in the portal. This page sees only what was pasted, so it cannot tell you whether the other one agrees.",
    "Check both. Effective security rules on the NIC, in the portal or via az network nic list-effective-nsg, is the flattened view that answers the question directly.",
  ));

  if (outbound.length === 0) {
    findings.push(f(
      "NSG-NO-OUTBOUND", "info", "security",
      "No outbound rules, so AllowInternetOutBound at 65001 permits all egress",
      "AllowInternetOutBound",
      "Azure's default is that anything in the subnet can reach the internet. That is convenient and it is also the path a compromised host uses to reach a command and control server or to send data out. Nothing in the pasted rules restricts it.",
      "If egress should be controlled, add outbound denies inside the user range and allow only what is needed. Expect to allow Azure service tags such as AzureMonitor and Storage, or the platform's own agents stop working.",
    ));
  }

  // --- panel -----------------------------------------------------------------------------
  const width = Math.max(...all.map((r) => r.name.length), 4);
  const row = (r: NsgRule) =>
    `  ${String(r.priority).padStart(5)}  ${r.name.padEnd(width)}  ${r.access.padEnd(5)}  ${r.protocol.padEnd(4)}  ${r.sourceAddressPrefixes.join(",") || "*"} -> ${r.destinationPortRanges.join(",") || "*"}`;

  const panel = [
    `Inbound, in evaluation order`,
    ...inbound.map(row),
    ...DEFAULT_RULES.filter((r) => r.direction === "Inbound").map((r) => `${row(r)}   (default)`),
    "",
    `Outbound, in evaluation order`,
    ...outbound.map(row),
    ...DEFAULT_RULES.filter((r) => r.direction === "Outbound").map((r) => `${row(r)}   (default)`),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} rule problem${criticals === 1 ? "" : "s"}, evaluated in priority order`
        : `${userRules.length} rule${userRules.length === 1 ? "" : "s"}, plus the six Azure supplies`,
      detail: "Lower priority number wins and evaluation stops at the first match, so a rule's position matters as much as its contents. The defaults at 65000 and above are shown because they are already in effect and cannot be deleted.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Evaluation order",
  };
}
