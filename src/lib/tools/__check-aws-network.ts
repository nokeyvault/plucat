// Harness for aws-network.ts.
//
// The two claims that carry these pages, each pinned from both directions
// because inverting either would give confidently wrong advice:
//
//   1. A security group is STATEFUL and cannot DENY. So it needs no ephemeral
//      rule, and adding a group can only widen access.
//   2. A network ACL is STATELESS and evaluates in NUMBER order, stopping at
//      the first match. So return traffic needs its own rule, and a deny does
//      NOT automatically win the way it does in IAM.

import { analyzeSecurityGroups, checkNaclReturnTraffic } from "./aws-network";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));
const out = (r: AnalysisResult) => r.formatted ?? "";

// ===========================================================================
// 1. Security groups
// ===========================================================================

ok("empty is not ok", !analyzeSecurityGroups("").verdict.ok);
ok("empty has no findings", analyzeSecurityGroups("").findings.length === 0);
ok(
  "unparseable input is reported",
  analyzeSecurityGroups("hello there").verdict.title === "No rules found",
);

const tight = analyzeSecurityGroups("inbound tcp 443 0.0.0.0/0\ninbound tcp 5432 sg-0123abcd");
ok("both rules are read", out(tight).split("\n").length === 2);
ok("a group reference is labelled", out(tight).includes("a group, not a CIDR"));
fires("a group reference", tight, "AWS_SG_GROUP_REFERENCE");
ok(
  "it says membership beats addresses",
  find(tight, "AWS_SG_GROUP_REFERENCE")?.detail.includes("follows membership") === true,
);
fires("port 443 to the world", tight, "AWS_SG_OPEN_TO_WORLD");
ok("443 is only medium", find(tight, "AWS_SG_OPEN_TO_WORLD")?.severity === "medium");
silent("443 is not sensitive", tight, "AWS_SG_SENSITIVE_PORT_TO_WORLD");
ok("a web listener alone is ok", tight.verdict.ok);

// --- the ports that are always a finding ---------------------------------

const ssh = analyzeSecurityGroups("inbound tcp 22 0.0.0.0/0");
fires("SSH to the world", ssh, "AWS_SG_SENSITIVE_PORT_TO_WORLD");
ok("it is critical", find(ssh, "AWS_SG_SENSITIVE_PORT_TO_WORLD")?.severity === "critical");
ok("it is not ok", !ssh.verdict.ok);
ok("the service is named", find(ssh, "AWS_SG_SENSITIVE_PORT_TO_WORLD")?.title.includes("22 (SSH)") === true);
ok(
  "the fix names Session Manager",
  find(ssh, "AWS_SG_SENSITIVE_PORT_TO_WORLD")?.fix.includes("Session Manager") === true,
);
ok(
  "it says these are scanned continuously",
  find(ssh, "AWS_SG_SENSITIVE_PORT_TO_WORLD")?.detail.includes("within minutes") === true,
);
fires("Postgres to the world", analyzeSecurityGroups("inbound tcp 5432 0.0.0.0/0"), "AWS_SG_SENSITIVE_PORT_TO_WORLD");
fires("RDP to the world", analyzeSecurityGroups("inbound tcp 3389 0.0.0.0/0"), "AWS_SG_SENSITIVE_PORT_TO_WORLD");
// A range that contains a sensitive port counts.
fires("a range covering 22", analyzeSecurityGroups("inbound tcp 20-25 0.0.0.0/0"), "AWS_SG_SENSITIVE_PORT_TO_WORLD");
// SSH from a specific address is not a finding.
silent("SSH from one address", analyzeSecurityGroups("inbound tcp 22 203.0.113.5/32"), "AWS_SG_SENSITIVE_PORT_TO_WORLD");

// ::/0 is the IPv6 equivalent of 0.0.0.0/0 and is just as open. A rule that
// only checks the IPv4 form misses half of a dual-stack VPC.
fires(
  "SSH open to ::/0",
  analyzeSecurityGroups("inbound tcp 22 ::/0"),
  "AWS_SG_SENSITIVE_PORT_TO_WORLD",
);

const wideOpen = analyzeSecurityGroups("inbound all 0.0.0.0/0");
fires("all ports to the world", wideOpen, "AWS_SG_ALL_PORTS_TO_WORLD");
ok("it is critical", find(wideOpen, "AWS_SG_ALL_PORTS_TO_WORLD")?.severity === "critical");
ok(
  "it says a new service inherits it",
  find(wideOpen, "AWS_SG_ALL_PORTS_TO_WORLD")?.detail.includes("inherits it") === true,
);
silent("all ports is not a named port finding", wideOpen, "AWS_SG_SENSITIVE_PORT_TO_WORLD");

const privateRange = analyzeSecurityGroups("inbound tcp 5432 10.0.0.0/8");
fires("the whole private range", privateRange, "AWS_SG_WHOLE_PRIVATE_RANGE");
ok(
  "it says a future peering widens it",
  find(privateRange, "AWS_SG_WHOLE_PRIVATE_RANGE")?.detail.includes("peering added next year") === true,
);
silent("a specific VPC CIDR", analyzeSecurityGroups("inbound tcp 5432 10.1.2.0/24"), "AWS_SG_WHOLE_PRIVATE_RANGE");

// Outbound rules must not produce inbound findings.
silent("an outbound rule to the world", analyzeSecurityGroups("outbound all 0.0.0.0/0"), "AWS_SG_ALL_PORTS_TO_WORLD");
ok("but it is still listed", out(analyzeSecurityGroups("outbound all 0.0.0.0/0")).includes("outbound"));

// --- the two properties -------------------------------------------------

fires("any rules", tight, "AWS_SG_IS_STATEFUL");
ok(
  "it says return traffic is automatic",
  find(tight, "AWS_SG_IS_STATEFUL")?.detail.includes("needs no ephemeral port rule") === true,
);
fires("any rules", tight, "AWS_SG_CANNOT_DENY");
ok(
  "it says adding a group can only widen",
  find(tight, "AWS_SG_CANNOT_DENY")?.detail.includes("only widen access") === true,
);
ok(
  "and points at a NACL for a deny",
  find(tight, "AWS_SG_CANNOT_DENY")?.fix.includes("network ACL") === true,
);

// The CLI JSON form is read too.
const json = analyzeSecurityGroups(
  JSON.stringify({
    SecurityGroups: [
      {
        IpPermissions: [
          { IpProtocol: "tcp", FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: "0.0.0.0/0" }] },
        ],
        IpPermissionsEgress: [
          { IpProtocol: "-1", IpRanges: [{ CidrIp: "0.0.0.0/0" }] },
        ],
      },
    ],
  }),
);
fires("SSH open in the CLI JSON", json, "AWS_SG_SENSITIVE_PORT_TO_WORLD");
ok("the egress rule is read as outbound", out(json).includes("outbound"));

// ===========================================================================
// 2. Network ACLs
// ===========================================================================

ok("empty is not ok", !checkNaclReturnTraffic("").verdict.ok);
ok(
  "unparseable input is reported",
  checkNaclReturnTraffic("nothing here").verdict.title === "No ACL rules found",
);

// --- the whole point: inbound service, no outbound ephemeral -------------

const oneWay = checkNaclReturnTraffic(`100 inbound allow tcp 443 0.0.0.0/0
100 outbound allow tcp 443 0.0.0.0/0
`);
fires("no outbound ephemeral", oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL");
ok("it is critical", find(oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL")?.severity === "critical");
ok("it is not ok", !oneWay.verdict.ok);
ok(
  "it says the reply goes to the ephemeral port",
  find(oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL")?.detail.includes("client's ephemeral source port") === true,
);
ok(
  "it says an outbound 443 rule does nothing",
  find(oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL")?.detail.includes("does nothing") === true,
);
ok(
  "it describes the symptom",
  find(oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL")?.detail.includes("establishes and then hangs") === true,
);
ok(
  "the fix names the full range",
  find(oneWay, "AWS_NACL_NO_OUTBOUND_EPHEMERAL")?.fix.includes("1024-65535") === true,
);

const bothWays = checkNaclReturnTraffic(`100 inbound allow tcp 443 0.0.0.0/0
200 inbound allow tcp 1024-65535 0.0.0.0/0
100 outbound allow tcp 443 0.0.0.0/0
200 outbound allow tcp 1024-65535 0.0.0.0/0
`);
silent("with an ephemeral range", bothWays, "AWS_NACL_NO_OUTBOUND_EPHEMERAL");
silent("with an ephemeral range", bothWays, "AWS_NACL_NO_INBOUND_EPHEMERAL");
ok("it is ok", bothWays.verdict.ok);
fires("with an ephemeral range", bothWays, "AWS_NACL_EPHEMERAL_COVERED");
ok(
  "it names the operating systems",
  find(bothWays, "AWS_NACL_EPHEMERAL_COVERED")?.detail.includes("32768-60999") === true,
);
ok(
  "and says the range is the CLIENT's",
  find(bothWays, "AWS_NACL_EPHEMERAL_COVERED")?.detail.includes("depends on their operating system") === true,
);

// The mirror image: outbound requests with no inbound ephemeral.
const outboundOnly = checkNaclReturnTraffic(`100 outbound allow tcp 443 0.0.0.0/0
200 outbound allow tcp 1024-65535 0.0.0.0/0
100 inbound allow tcp 443 0.0.0.0/0
`);
fires("no inbound ephemeral", outboundOnly, "AWS_NACL_NO_INBOUND_EPHEMERAL");
ok("it is high", find(outboundOnly, "AWS_NACL_NO_INBOUND_EPHEMERAL")?.severity === "high");
ok(
  "it names the package install symptom",
  find(outboundOnly, "AWS_NACL_NO_INBOUND_EPHEMERAL")?.detail.includes("package installs") === true,
);

// --- rule ordering, where a deny does NOT automatically win --------------

const shadowed = checkNaclReturnTraffic(`100 inbound deny tcp 443 0.0.0.0/0
200 inbound allow tcp 443 0.0.0.0/0
100 outbound allow tcp 1024-65535 0.0.0.0/0
`);
fires("a deny before an allow", shadowed, "AWS_NACL_FIRST_MATCH_WINS");
ok("it is high", find(shadowed, "AWS_NACL_FIRST_MATCH_WINS")?.severity === "high");
ok(
  "it says a deny does not automatically win",
  find(shadowed, "AWS_NACL_FIRST_MATCH_WINS")?.detail.includes("only if it is reached first") === true,
);
ok(
  "it contrasts with IAM",
  find(shadowed, "AWS_NACL_FIRST_MATCH_WINS")?.detail.includes("Unlike an IAM policy") === true,
);
ok(
  "the fix names the numbering convention",
  find(shadowed, "AWS_NACL_FIRST_MATCH_WINS")?.fix.includes("gaps of a hundred") === true,
);
// An allow before a deny is the normal shape and must stay silent.
silent(
  "an allow before a deny",
  checkNaclReturnTraffic("100 inbound allow tcp 443 0.0.0.0/0\n200 inbound deny tcp 443 0.0.0.0/0\n100 outbound allow tcp 1024-65535 0.0.0.0/0\n"),
  "AWS_NACL_FIRST_MATCH_WINS",
);
ok("rules are shown in number order", out(shadowed).indexOf("100") < out(shadowed).indexOf("200"));

// --- the two properties -------------------------------------------------

fires("any rules", bothWays, "AWS_NACL_IS_STATELESS");
ok(
  "it says this is the difference that matters",
  find(bothWays, "AWS_NACL_IS_STATELESS")?.detail.includes("tracks nothing") === true,
);
fires("any rules", bothWays, "AWS_NACL_DEFAULT_IS_ALLOW_ALL");
ok(
  "it warns that a custom ACL starts closed",
  find(bothWays, "AWS_NACL_DEFAULT_IS_ALLOW_ALL")?.detail.includes("blocks all traffic") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} aws network checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
