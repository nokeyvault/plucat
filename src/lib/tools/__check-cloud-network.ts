// Harness for azure-network.ts and gcp-network.ts.
//
// Two firewall models with similar vocabulary and different arithmetic, which
// is exactly the pair worth checking together: the assertions that matter are
// the ones where the two clouds DISAGREE, because that is where a rule carried
// across from the other one is silently wrong.
//
//   Azure: first match wins, lower number first, ties impossible.
//   GCP:   lowest number first, and on a TIE the deny wins.
//
// Both halves are asserted in both directions on every rule that could produce
// a false positive, because a firewall tool that cries wolf is a firewall tool
// nobody reads. The two cases that earn that most: an Azure deny in front of an
// exposed port must suppress the exposure finding, and a GCP SSH rule
// restricted to the Identity-Aware Proxy range is the RECOMMENDED shape rather
// than public exposure.

import {
  analyzeNsgRules, parseNsg, parseRule, portMatches as nsgPortMatches,
  isInternetSource, decidingRule as nsgDecider, DEFAULT_RULES,
  MIN_PRIORITY, MAX_PRIORITY,
} from "./azure-network";
import {
  analyzeFirewallRules, parseFirewall, parseFirewallRule,
  portMatches as gcpPortMatches, isPublicSource, decidingRule as gcpDecider,
  IMPLIED_RULES, DEFAULT_PRIORITY,
} from "./gcp-network";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// =============================================================================
// Azure NSG
// =============================================================================

const nsgRule = (over: Record<string, unknown>) => ({
  name: String(over.name ?? "rule"),
  properties: {
    priority: 100, direction: "Inbound", access: "Allow", protocol: "Tcp",
    sourceAddressPrefix: "*", sourcePortRange: "*",
    destinationAddressPrefix: "*", destinationPortRange: "443",
    ...over,
  },
});
const nsg = (...rules: Array<Record<string, unknown>>) =>
  analyzeNsgRules(JSON.stringify({ properties: { securityRules: rules.map(nsgRule) } }));

ok("empty input is not an error", analyzeNsgRules("").findings.length === 0);
ok("unparseable JSON is reported", ids(analyzeNsgRules("{oops")).includes("NSG-PARSE"));

// --- the three paste shapes -------------------------------------------------------
{
  // ARM resource, nested under properties.
  const a = parseNsg(JSON.stringify({ properties: { securityRules: [nsgRule({ name: "x" })] } }));
  ok("an ARM NSG resource parses", a.rules.length === 1 && a.rules[0].name === "x");
  // A bare securityRules array.
  const b = parseNsg(JSON.stringify([nsgRule({ name: "y" })]));
  ok("a bare rule array parses", b.rules.length === 1 && b.rules[0].name === "y");
  // The flattened shape az CLI prints, with no properties wrapper at all.
  const c = parseNsg(JSON.stringify([{
    name: "z", priority: 120, direction: "Inbound", access: "Allow", protocol: "Tcp",
    sourceAddressPrefix: "10.0.0.0/8", destinationPortRange: "22",
  }]));
  ok("the flattened az CLI shape parses", c.rules.length === 1 && c.rules[0].priority === 120);
  ok("and its source survives the flattening", c.rules[0].sourceAddressPrefixes[0] === "10.0.0.0/8");
}
{
  // The plural fields win over the singular ones when both exist, which is what
  // Azure does: sourceAddressPrefixes is the list form of sourceAddressPrefix.
  const r = parseRule({
    priority: 100, direction: "Inbound", access: "Allow",
    sourceAddressPrefixes: ["10.0.0.0/8", "192.168.0.0/16"], sourceAddressPrefix: "",
    destinationPortRanges: ["80", "443"],
  });
  ok("the plural prefix list is read", r?.sourceAddressPrefixes.length === 2);
  ok("and the plural port list too", r?.destinationPortRanges.length === 2);
}
ok("an object with no priority is not a rule", parseRule({ name: "x" }) === null);

// --- port matching ------------------------------------------------------------------
ok("* matches every port", nsgPortMatches(["*"], 3389));
ok("an exact port matches", nsgPortMatches(["443"], 443));
ok("and does not match its neighbour", !nsgPortMatches(["443"], 444));
ok("a range matches inside", nsgPortMatches(["8000-8100"], 8080));
ok("a range does not match outside", !nsgPortMatches(["8000-8100"], 8101));
ok("a list matches any member", nsgPortMatches(["80", "443", "8080"], 8080));

ok("* is an internet source", isInternetSource(["*"]));
ok("0.0.0.0/0 is an internet source", isInternetSource(["0.0.0.0/0"]));
ok("the Internet service tag is one", isInternetSource(["Internet"]));
ok("a private prefix is not", !isInternetSource(["10.0.0.0/8"]));
ok("VirtualNetwork is not", !isInternetSource(["VirtualNetwork"]));

// --- exposure, and the false positive it must not produce -------------------------------
fires("RDP open to the internet", nsg({ name: "rdp", priority: 100, destinationPortRange: "3389" }), "NSG-INTERNET-SENSITIVE-PORT");
silent("RDP from a private prefix", nsg({ name: "rdp", priority: 100, destinationPortRange: "3389", sourceAddressPrefix: "10.0.0.0/8" }), "NSG-INTERNET-SENSITIVE-PORT");
silent("HTTPS open to the internet", nsg({ name: "https", priority: 100, destinationPortRange: "443" }), "NSG-INTERNET-SENSITIVE-PORT");
fires("every port open to the internet", nsg({ name: "all", priority: 100, destinationPortRange: "*", protocol: "*" }), "NSG-INTERNET-ALL-PORTS");
{
  // THE false positive to avoid: a deny at a LOWER number means the allow behind
  // it never decides, so the port is not exposed and must not be reported.
  const r = nsg(
    { name: "deny-rdp", priority: 100, access: "Deny", destinationPortRange: "3389" },
    { name: "allow-rdp", priority: 200, access: "Allow", destinationPortRange: "3389" },
  );
  silent("an allow behind a deny", r, "NSG-INTERNET-SENSITIVE-PORT");
  // And the same two rules the other way round IS an exposure, because first
  // match wins and the allow is now the one that decides.
  const swapped = nsg(
    { name: "allow-rdp", priority: 100, access: "Allow", destinationPortRange: "3389" },
    { name: "deny-rdp", priority: 200, access: "Deny", destinationPortRange: "3389" },
  );
  fires("an allow in front of a deny", swapped, "NSG-INTERNET-SENSITIVE-PORT");
  ok("which is the whole first-match-wins rule, in both directions", true);

  // A deny scoped to a PRIVATE prefix does not stop internet traffic, so it must
  // not suppress the exposure finding even though it sits at a lower priority and
  // matches the same port. Ignoring the source here was a real bug: the deny
  // counted as the decider and the exposure went unreported.
  const privateDeny = nsg(
    { name: "deny-rdp-internal", priority: 100, access: "Deny", destinationPortRange: "3389", sourceAddressPrefix: "10.0.0.0/8" },
    { name: "allow-rdp-world", priority: 200, access: "Allow", destinationPortRange: "3389" },
  );
  fires("an internet allow behind a deny scoped to a private prefix", privateDeny, "NSG-INTERNET-SENSITIVE-PORT");
}

// --- unreachable rules -----------------------------------------------------------------
fires("a deny behind a catch-all allow", nsg(
  { name: "allow-all", priority: 100, protocol: "*", destinationPortRange: "*" },
  { name: "deny-sql", priority: 200, access: "Deny", destinationPortRange: "1433" },
), "NSG-UNREACHABLE");
silent("a deny in front of a catch-all allow", nsg(
  { name: "deny-sql", priority: 100, access: "Deny", destinationPortRange: "1433" },
  { name: "allow-all", priority: 200, protocol: "*", destinationPortRange: "*" },
), "NSG-UNREACHABLE");
{
  // A catch-all in the OTHER direction shadows nothing, and reporting it would
  // be a false positive on the most ordinary NSG there is.
  silent("an outbound catch-all against an inbound rule", nsg(
    { name: "allow-out", priority: 100, direction: "Outbound", protocol: "*", destinationPortRange: "*" },
    { name: "deny-in-sql", priority: 200, access: "Deny", destinationPortRange: "1433" },
  ), "NSG-UNREACHABLE");
}

// --- priority validity ------------------------------------------------------------------
fires("a priority below the user range", nsg({ name: "low", priority: 50 }), "NSG-PRIORITY-RANGE");
fires("a priority above the user range", nsg({ name: "high", priority: 5000 }), "NSG-PRIORITY-RANGE");
silent("a priority at the bottom of the range", nsg({ name: "ok", priority: MIN_PRIORITY }), "NSG-PRIORITY-RANGE");
silent("a priority at the top of the range", nsg({ name: "ok", priority: MAX_PRIORITY }), "NSG-PRIORITY-RANGE");
fires("two inbound rules at one priority", nsg(
  { name: "a", priority: 100 }, { name: "b", priority: 100 },
), "NSG-DUPLICATE-PRIORITY");
silent("the same priority in different directions", nsg(
  { name: "a", priority: 100 }, { name: "b", priority: 100, direction: "Outbound" },
), "NSG-DUPLICATE-PRIORITY");

// --- the defaults ---------------------------------------------------------------------------
ok("there are six default rules", DEFAULT_RULES.length === 6);
ok("AllowVnetInBound sits at 65000", DEFAULT_RULES.find((r) => r.name === "AllowVnetInBound")?.priority === 65000);
ok("DenyAllInBound sits at 65500", DEFAULT_RULES.find((r) => r.name === "DenyAllInBound")?.priority === 65500);
ok("every default is above the user range", DEFAULT_RULES.every((r) => r.priority > MAX_PRIORITY));
fires("no deny for the VNet", nsg({ name: "https", priority: 100 }), "NSG-VNET-OPEN-BY-DEFAULT");
silent("a deny for the VNet inside the user range", nsg(
  { name: "https", priority: 100 },
  { name: "deny-vnet", priority: 4000, access: "Deny", sourceAddressPrefix: "VirtualNetwork", destinationPortRange: "*" },
), "NSG-VNET-OPEN-BY-DEFAULT");
fires("every NSG", nsg({ name: "https", priority: 100 }), "NSG-TWO-LEVELS");
{
  const r = nsg({ name: "https", priority: 100 });
  ok("the panel shows the defaults as well as the pasted rules", (r.formatted ?? "").includes("AllowVnetInBound"));
  ok("and marks them as defaults", (r.formatted ?? "").includes("(default)"));
  ok("the deciding rule for an unmatched port is undefined", nsgDecider([], "Inbound", 443) === undefined);
}

// =============================================================================
// GCP VPC firewall
// =============================================================================

const fw = (...rules: Array<Record<string, unknown>>) => analyzeFirewallRules(JSON.stringify(rules));

ok("empty input is not an error", analyzeFirewallRules("").findings.length === 0);
ok("unparseable JSON is reported", ids(analyzeFirewallRules("{oops")).includes("GCPFW-PARSE"));

// --- parsing ---------------------------------------------------------------------------------
{
  // IPProtocol is the API spelling and protocol is the Terraform one. A reader
  // that knows only one produces a rule with no protocol, which then matches
  // nothing and reports nothing, which looks exactly like a clean result.
  const api = parseFirewallRule({ name: "a", allowed: [{ IPProtocol: "tcp", ports: ["22"] }] });
  ok("the IPProtocol spelling parses", api?.allowed[0].protocol === "tcp");
  const tf = parseFirewallRule({ name: "b", allow: [{ protocol: "tcp", ports: ["22"] }] });
  ok("the Terraform allow/protocol spelling parses", tf?.allowed[0].protocol === "tcp");
  const snake = parseFirewallRule({ name: "c", allow: [{ protocol: "tcp" }], source_ranges: ["0.0.0.0/0"], target_tags: ["web"] });
  ok("snake_case fields parse", snake?.sourceRanges[0] === "0.0.0.0/0" && snake?.targetTags[0] === "web");
}
ok("a missing priority defaults to 1000", parseFirewallRule({ name: "d", allowed: [{ IPProtocol: "tcp" }] })?.priority === DEFAULT_PRIORITY);
ok("an object with neither allowed nor denied is not a rule", parseFirewallRule({ name: "e", priority: 100 }) === null);
{
  const wrapped = parseFirewall(JSON.stringify({ items: [{ name: "f", allowed: [{ IPProtocol: "tcp" }] }] }));
  ok("an items wrapper parses", wrapped.rules.length === 1);
}

// --- port matching, where GCP differs from Azure -------------------------------------------------
{
  // An EMPTY ports list means every port of that protocol. Reading it as "no
  // ports" makes an allow-everything rule look like it matches nothing, which
  // is the most dangerous possible direction for this to be wrong in.
  ok("an empty ports list matches every port", gcpPortMatches([], 3389));
  ok("an exact port matches", gcpPortMatches(["22"], 22));
  ok("and does not match its neighbour", !gcpPortMatches(["22"], 23));
  ok("a range matches inside", gcpPortMatches(["8000-8100"], 8080));
  ok("a range does not match outside", !gcpPortMatches(["8000-8100"], 7999));
}
ok("0.0.0.0/0 is public", isPublicSource(["0.0.0.0/0"]));
ok("::/0 is public", isPublicSource(["::/0"]));
ok("the IAP range is not public", !isPublicSource(["35.235.240.0/20"]));

// --- THE difference: a priority tie goes to the deny ----------------------------------------------
{
  const rules = [
    { name: "allow-ssh", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
    { name: "deny-ssh", priority: 1000, direction: "INGRESS", denied: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
  ];
  const parsed = parseFirewall(JSON.stringify(rules)).rules;
  ok("at equal priority the deny decides", gcpDecider(parsed, "INGRESS", "tcp", 22)?.name === "deny-ssh");
  // And a lower-numbered allow beats a higher-numbered deny, because the number
  // comes first and only ties fall through to the deny rule.
  const lowerAllow = parseFirewall(JSON.stringify([
    { name: "allow-ssh", priority: 900, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
    { name: "deny-ssh", priority: 1000, direction: "INGRESS", denied: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
  ])).rules;
  ok("a lower-numbered allow still wins", gcpDecider(lowerAllow, "INGRESS", "tcp", 22)?.name === "allow-ssh");
  // A disabled rule decides nothing.
  const disabled = parseFirewall(JSON.stringify([
    { name: "deny-ssh", priority: 900, direction: "INGRESS", denied: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], disabled: true },
    { name: "allow-ssh", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
  ])).rules;
  ok("a disabled rule decides nothing", gcpDecider(disabled, "INGRESS", "tcp", 22)?.name === "allow-ssh");

  fires("an allow and a deny at one priority", fw(...rules), "GCPFW-PRIORITY-TIE");
  silent("two allows at one priority", fw(
    { name: "a", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["80"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"] },
    { name: "b", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"] },
  ), "GCPFW-PRIORITY-TIE");
}

// --- exposure, and the false positive that matters most here -----------------------------------------
fires("SSH open to the world", fw({ name: "ssh", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] }), "GCPFW-PUBLIC-SENSITIVE-PORT");
{
  // 35.235.240.0/20 is Identity-Aware Proxy. An SSH rule restricted to it is the
  // recommended configuration, and reporting it as public exposure would tell
  // somebody who did the right thing that they did the wrong thing.
  const r = fw({ name: "ssh-iap", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["35.235.240.0/20"], targetTags: ["web"] });
  silent("SSH restricted to the IAP range", r, "GCPFW-PUBLIC-SENSITIVE-PORT");
  silent("SSH restricted to the IAP range", r, "GCPFW-PUBLIC-ALL");
}
silent("HTTPS open to the world", fw({ name: "https", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] }), "GCPFW-PUBLIC-SENSITIVE-PORT");
fires("protocol all from anywhere", fw({ name: "all", direction: "INGRESS", allowed: [{ IPProtocol: "all" }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] }), "GCPFW-PUBLIC-ALL");
fires("tcp with no ports from anywhere", fw({ name: "alltcp", direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] }), "GCPFW-PUBLIC-ALL");
{
  // A deny at the same priority wins the tie, so the port is not reachable and
  // must not be reported as exposed.
  const r = fw(
    { name: "allow-rdp", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["3389"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["win"] },
    { name: "deny-rdp", priority: 1000, direction: "INGRESS", denied: [{ IPProtocol: "tcp", ports: ["3389"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["win"] },
  );
  silent("an allow tied with a deny", r, "GCPFW-PUBLIC-SENSITIVE-PORT");

  // Two rules, same port, same priority, DIFFERENT sources. The IAP one is
  // correct and the world one is not, and treating either as the decider for the
  // other is wrong. This is the case that found the bug.
  const both = fw(
    { name: "ssh-iap", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["35.235.240.0/20"], targetTags: ["bastion"] },
    { name: "ssh-world", priority: 1000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"] },
  );
  fires("a public SSH rule beside an IAP one", both, "GCPFW-PUBLIC-SENSITIVE-PORT");
  const reported = both.findings.filter((x) => x.id === "GCPFW-PUBLIC-SENSITIVE-PORT");
  ok("and only the public one is reported", reported.length === 1 && reported[0].resource === "ssh-world");
}
silent("a disabled public rule", fw({ name: "ssh", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"], targetTags: ["web"], disabled: true }), "GCPFW-PUBLIC-SENSITIVE-PORT");
fires("a disabled rule", fw({ name: "ssh", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"], disabled: true }), "GCPFW-DISABLED");

// --- targeting -----------------------------------------------------------------------------------
fires("a rule with no target", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"] }), "GCPFW-NO-TARGET");
silent("a rule targeting a tag", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"] }), "GCPFW-NO-TARGET");
silent("a rule targeting a service account", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetServiceAccounts: ["app@p.iam.gserviceaccount.com"] }), "GCPFW-NO-TARGET");
fires("a rule mixing tags and service accounts", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"], targetServiceAccounts: ["a@p.iam.gserviceaccount.com"] }), "GCPFW-TAGS-AND-SA");
fires("source tags", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceTags: ["front"], targetTags: ["back"] }), "GCPFW-SOURCE-TAGS");
silent("source ranges", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["back"] }), "GCPFW-SOURCE-TAGS");

// --- validity -------------------------------------------------------------------------------------
fires("both allowed and denied in one rule", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], denied: [{ IPProtocol: "udp" }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-ALLOW-AND-DENY");
fires("a priority above 65535", fw({ name: "x", priority: 70000, direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-PRIORITY-RANGE");
silent("a priority at 65535", fw({ name: "x", priority: 65535, direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-PRIORITY-RANGE");
fires("an egress rule with a source", fw({ name: "x", direction: "EGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-EGRESS-SOURCE");
silent("an egress rule with a destination", fw({ name: "x", direction: "EGRESS", allowed: [{ IPProtocol: "tcp" }], destinationRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-EGRESS-SOURCE");

// --- the implied rules -------------------------------------------------------------------------------
ok("there are two implied rules", IMPLIED_RULES.length === 2);
ok("both sit at 65535", IMPLIED_RULES.every((r) => r.priority === 65535));
ok("egress is implicitly allowed", IMPLIED_RULES.find((r) => r.direction === "EGRESS")?.allowed.length === 1);
ok("ingress is implicitly denied", IMPLIED_RULES.find((r) => r.direction === "INGRESS")?.denied.length === 1);
fires("no egress rules", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-NO-EGRESS-RULES");
silent("an egress rule present", fw(
  { name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] },
  { name: "y", direction: "EGRESS", denied: [{ IPProtocol: "all" }], destinationRanges: ["0.0.0.0/0"], targetTags: ["a"] },
), "GCPFW-NO-EGRESS-RULES");
fires("no logging anywhere", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] }), "GCPFW-NO-LOGGING");
silent("logging enabled", fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"], logConfig: { enable: true } }), "GCPFW-NO-LOGGING");
{
  const r = fw({ name: "x", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["a"] });
  ok("the panel shows the implied rules", (r.formatted ?? "").includes("default-deny-ingress"));
  ok("and marks them as implied", (r.formatted ?? "").includes("(implied)"));
  ok("an untargeted rule is shown as applying to everything", (fw({ name: "y", direction: "INGRESS", allowed: [{ IPProtocol: "tcp" }], sourceRanges: ["10.0.0.0/8"] }).formatted ?? "").includes("ALL instances"));
}

// --- house style, both halves -----------------------------------------------------------------------
{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    nsg({ name: "rdp", priority: 100, destinationPortRange: "3389" }, { name: "all", priority: 200, protocol: "*", destinationPortRange: "*" }),
    nsg({ name: "https", priority: 100 }),
    fw({ name: "ssh", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["22"] }], sourceRanges: ["0.0.0.0/0"] }),
    fw({ name: "ok", direction: "INGRESS", allowed: [{ IPProtocol: "tcp", ports: ["443"] }], sourceRanges: ["10.0.0.0/8"], targetTags: ["web"], logConfig: { enable: true } }),
  ];
  const all = results.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
  ok("every result carries a panel", results.every((r) => (r.formatted ?? "").trim() !== ""));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} azure-network and gcp-network checks pass`);
