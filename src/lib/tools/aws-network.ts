// Two tools about why traffic does or does not reach an instance.
//
//   analyzeSecurityGroups - security groups are STATEFUL and cannot deny, so
//                           the only question they answer is what is allowed
//                           inbound. The rule people get wrong is that a group
//                           referencing another group is not a CIDR.
//   checkNaclReturnTraffic - network ACLs are STATELESS, so the return packet
//                           needs its own rule on the ephemeral port range.
//                           That single asymmetry is behind most of the
//                           "the security group is open and it still times out"
//                           questions there are.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const codeLines = (src: string): { text: string; line: number }[] =>
  src.split("\n").flatMap((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) return [];
    return [{ text, line: i + 1 }];
  });

/** Ports whose exposure to the internet is a finding rather than a choice. */
const SENSITIVE_PORTS: Record<number, string> = {
  22: "SSH",
  23: "Telnet",
  445: "SMB",
  1433: "SQL Server",
  1521: "Oracle",
  3306: "MySQL",
  3389: "RDP",
  5432: "PostgreSQL",
  5601: "Kibana",
  6379: "Redis",
  9200: "Elasticsearch",
  27017: "MongoDB",
  2375: "the Docker daemon, unauthenticated",
  2376: "the Docker daemon",
  11211: "memcached",
};

interface Rule {
  direction: "inbound" | "outbound";
  protocol: string;
  from: number;
  to: number;
  source: string;
  line: number;
  raw: string;
}

/**
 * Read rules from several shapes: the AWS CLI's JSON, Terraform-ish lines, and
 * a plain `tcp 22 0.0.0.0/0` shorthand. Being generous here matters because
 * nobody has the format to hand when they are debugging a timeout.
 */
const readRules = (src: string): Rule[] => {
  const rules: Rule[] = [];

  // The CLI JSON form.
  try {
    const doc: unknown = JSON.parse(src);
    const groups = Array.isArray(doc)
      ? doc
      : ((doc as Record<string, unknown>).SecurityGroups as unknown[]) ?? [doc];
    for (const g of groups) {
      if (g === null || typeof g !== "object") continue;
      const group = g as Record<string, unknown>;
      for (const [key, direction] of [
        ["IpPermissions", "inbound"],
        ["IpPermissionsEgress", "outbound"],
      ] as const) {
        const perms = group[key];
        if (!Array.isArray(perms)) continue;
        for (const p of perms as Record<string, unknown>[]) {
          const protocol = String(p.IpProtocol ?? "-1");
          const from = Number(p.FromPort ?? 0);
          const to = Number(p.ToPort ?? 65535);
          const sources = [
            ...((p.IpRanges as { CidrIp?: string }[] | undefined) ?? []).map((r) => r.CidrIp ?? ""),
            ...((p.Ipv6Ranges as { CidrIpv6?: string }[] | undefined) ?? []).map((r) => r.CidrIpv6 ?? ""),
            ...((p.UserIdGroupPairs as { GroupId?: string }[] | undefined) ?? []).map((r) => r.GroupId ?? ""),
          ].filter((s) => s !== "");
          for (const source of sources) {
            rules.push({ direction, protocol, from, to, source, line: 1, raw: `${protocol} ${from}-${to} ${source}` });
          }
        }
      }
    }
    if (rules.length > 0) return rules;
  } catch {
    // Not JSON, fall through to the line forms.
  }

  for (const { text, line } of codeLines(src)) {
    // `inbound tcp 22 0.0.0.0/0`, `tcp 80-443 sg-123`, `egress all 0.0.0.0/0`
    const m =
      /^(?:(inbound|ingress|outbound|egress)\s+)?(tcp|udp|icmp|all|-1)\s+(\d+)(?:\s*-\s*(\d+))?\s+(\S+)/i.exec(
        text,
      );
    if (m === null) {
      const allPorts = /^(?:(inbound|ingress|outbound|egress)\s+)?(all|-1)\s+(\S+)$/i.exec(text);
      if (allPorts !== null) {
        rules.push({
          direction: /out|egress/i.test(allPorts[1] ?? "inbound") ? "outbound" : "inbound",
          protocol: "-1",
          from: 0,
          to: 65535,
          source: allPorts[3]!,
          line,
          raw: text,
        });
      }
      continue;
    }
    rules.push({
      direction: /out|egress/i.test(m[1] ?? "inbound") ? "outbound" : "inbound",
      protocol: m[2]!.toLowerCase(),
      from: Number(m[3]),
      to: m[4] === undefined ? Number(m[3]) : Number(m[4]),
      source: m[5]!,
      line,
      raw: text,
    });
  }

  return rules;
};

const isWorld = (source: string): boolean => source === "0.0.0.0/0" || source === "::/0";
const isGroupRef = (source: string): boolean => /^sg-[0-9a-f]+$/i.test(source);

// ---------------------------------------------------------------------------
// 1. Security groups
// ---------------------------------------------------------------------------

export const analyzeSecurityGroups = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste the JSON from aws ec2 describe-security-groups, or one rule per line: tcp 22 0.0.0.0/0",
    );
  }

  const rules = readRules(src);
  if (rules.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No rules found",
        detail:
          "Looking for describe-security-groups JSON, or lines like inbound tcp 22 0.0.0.0/0. A port range is written 80-443.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  let openSensitive = 0;

  for (const r of rules) {
    const ports = r.protocol === "-1" || r.protocol === "all" ? "all" : r.from === r.to ? String(r.from) : `${r.from}-${r.to}`;
    rows.push(
      `${r.direction.padEnd(9)} ${r.protocol.padEnd(5)} ${ports.padEnd(12)} ${
        isGroupRef(r.source) ? `${r.source} (a group, not a CIDR)` : r.source
      }`,
    );

    if (r.direction !== "inbound") continue;

    if (isWorld(r.source)) {
      const named = Object.entries(SENSITIVE_PORTS).filter(
        ([p]) => Number(p) >= r.from && Number(p) <= r.to,
      );
      if (r.protocol === "-1" || r.protocol === "all" || (r.from === 0 && r.to === 65535)) {
        openSensitive++;
        add({
          id: "AWS_SG_ALL_PORTS_TO_WORLD",
          severity: "critical",
          lens: "security",
          title: "Every port is open to the entire internet",
          resource: r.raw,
          line: r.line,
          detail:
            "A rule with all protocols and 0.0.0.0/0 means anything on the internet can reach any port anything in this group listens on, now and in future. It is the rule that turns an unrelated software change into an exposure, because a new service picking up a port inherits it.",
          fix:
            "List the ports the group actually serves. If it genuinely fronts the internet, that is a load balancer's job, and the instances behind it should accept traffic only from the balancer's group.",
        });
      } else if (named.length > 0) {
        openSensitive++;
        add({
          id: "AWS_SG_SENSITIVE_PORT_TO_WORLD",
          severity: "critical",
          lens: "security",
          title: `${named.map(([p, n]) => `${p} (${n})`).join(", ")} open to the entire internet`,
          resource: r.raw,
          line: r.line,
          detail:
            "These are scanned continuously. A database or an admin port on 0.0.0.0/0 is found within minutes of being opened, whatever the instance is called and however temporary the change was meant to be.",
          fix:
            "For SSH and RDP, use Session Manager, which needs no inbound rule at all. For a database, allow only the application's security group.",
        });
      } else {
        add({
          id: "AWS_SG_OPEN_TO_WORLD",
          severity: "medium",
          lens: "security",
          title: `Port ${ports} is open to the entire internet`,
          resource: r.raw,
          line: r.line,
          detail:
            "Correct for a public web listener and worth confirming for anything else. The rule cannot be narrowed later without noticing what depends on it, so it is worth being deliberate now.",
          fix: "Narrow the source where you can, or put a load balancer in front and reference its group.",
        });
      }
    }

    if (isGroupRef(r.source)) {
      add({
        id: "AWS_SG_GROUP_REFERENCE",
        severity: "info",
        lens: "validity",
        title: `${r.source} is a group reference, which is the right shape`,
        resource: r.source,
        line: r.line,
        detail:
          "It allows traffic from anything currently in that group, and it follows membership rather than addresses, so it keeps working when instances are replaced and it needs no updating when the subnet changes. This is what to use instead of a VPC CIDR.",
        fix: "Nothing to change.",
      });
    }

    if (/^10\.0\.0\.0\/8$|^172\.16\.0\.0\/12$|^192\.168\.0\.0\/16$/.test(r.source)) {
      add({
        id: "AWS_SG_WHOLE_PRIVATE_RANGE",
        severity: "medium",
        lens: "security",
        title: `${r.source} is the whole private range, not just your VPC`,
        resource: r.source,
        line: r.line,
        detail:
          "It covers every peered VPC, every VPN and every Direct Connect network reachable from here, present and future. A peering added next year silently widens this rule without anybody editing it.",
        fix: "Use the VPC's own CIDR, or better, reference the source security group.",
      });
    }
  }

  add({
    id: "AWS_SG_IS_STATEFUL",
    severity: "info",
    lens: "validity",
    title: "Security groups are stateful, so return traffic is automatic",
    resource: "stateful",
    detail:
      "An allowed inbound connection's replies are allowed out regardless of the outbound rules, and vice versa. This is why a security group needs no ephemeral port rule, and it is exactly the assumption that makes a network ACL confusing, because those are not stateful.",
    fix: "Nothing to change. If traffic is being dropped despite an open group, look at the network ACL next.",
  });

  add({
    id: "AWS_SG_CANNOT_DENY",
    severity: "info",
    lens: "validity",
    title: "There is no deny rule in a security group",
    resource: "deny",
    detail:
      "Everything is an allow, and the result is the union of every rule in every group attached to the interface. So adding a group can only widen access, never narrow it, and blocking one address specifically has to be done with a network ACL.",
    fix: "Use a network ACL for a deny. Use security groups for the allow list.",
  });

  return {
    verdict: {
      ok: openSensitive === 0,
      title: `${rules.length} rule${rules.length === 1 ? "" : "s"}${openSensitive > 0 ? `, ${openSensitive} open to the internet` : ""}`,
      detail:
        "The result is the union of every rule in every attached group. Nothing here can deny.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Rules",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Network ACL return traffic
// ---------------------------------------------------------------------------

const EPHEMERAL_RANGES: { label: string; from: number; to: number }[] = [
  { label: "Linux", from: 32768, to: 60999 },
  { label: "Windows Server 2008 and later", from: 49152, to: 65535 },
  { label: "an NLB or a NAT gateway", from: 1024, to: 65535 },
  { label: "Elastic Load Balancing", from: 1024, to: 65535 },
];

export const checkNaclReturnTraffic = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "check",
      "Paste the ACL rules, one per line: inbound allow tcp 443 0.0.0.0/0, and the outbound ones too.",
    );
  }

  interface AclRule {
    direction: "inbound" | "outbound";
    action: "allow" | "deny";
    from: number;
    to: number;
    source: string;
    number: number;
    line: number;
    raw: string;
  }

  const rules: AclRule[] = [];
  for (const { text, line } of codeLines(src)) {
    const m =
      /^(?:(\d+)\s+)?(inbound|ingress|outbound|egress)\s+(allow|deny)\s+(?:tcp|udp|all|-1)?\s*(\d+)(?:\s*-\s*(\d+))?\s+(\S+)/i.exec(
        text,
      );
    if (m === null) continue;
    rules.push({
      number: m[1] === undefined ? rules.length * 100 + 100 : Number(m[1]),
      direction: /out|egress/i.test(m[2]!) ? "outbound" : "inbound",
      action: m[3]!.toLowerCase() as "allow" | "deny",
      from: Number(m[4]),
      to: m[5] === undefined ? Number(m[4]) : Number(m[5]),
      source: m[6]!,
      line,
      raw: text,
    });
  }

  if (rules.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No ACL rules found",
        detail:
          "Each line needs a direction, an action and a port: inbound allow tcp 443 0.0.0.0/0. A rule number at the front is optional.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const inbound = rules.filter((r) => r.direction === "inbound").sort((a, b) => a.number - b.number);
  const outbound = rules.filter((r) => r.direction === "outbound").sort((a, b) => a.number - b.number);

  const rows: string[] = [
    "inbound",
    ...inbound.map((r) => `  ${String(r.number).padStart(5)}  ${r.action.padEnd(5)} ${r.from === r.to ? r.from : `${r.from}-${r.to}`}  ${r.source}`),
    "",
    "outbound",
    ...outbound.map((r) => `  ${String(r.number).padStart(5)}  ${r.action.padEnd(5)} ${r.from === r.to ? r.from : `${r.from}-${r.to}`}  ${r.source}`),
  ];

  /** Does any allow rule cover this port before a deny does? */
  const allows = (list: AclRule[], port: number): boolean => {
    for (const r of list) {
      if (port < r.from || port > r.to) continue;
      return r.action === "allow";
    }
    return false;
  };

  // The whole point: an inbound service port needs outbound ephemeral coverage.
  const servicePorts = inbound
    .filter((r) => r.action === "allow" && r.to - r.from < 1000)
    .flatMap((r) => (r.from === r.to ? [r.from] : [r.from]));

  const ephemeralCovered = EPHEMERAL_RANGES.filter((e) =>
    outbound.some((r) => r.action === "allow" && r.from <= e.from && r.to >= e.to),
  );

  if (servicePorts.length > 0 && ephemeralCovered.length === 0) {
    add({
      id: "AWS_NACL_NO_OUTBOUND_EPHEMERAL",
      severity: "critical",
      lens: "reliability",
      title: "Inbound traffic is allowed and the replies are not",
      resource: "ephemeral ports",
      detail:
        "A network ACL is STATELESS, so the reply to an allowed inbound connection needs its own outbound rule. The reply goes to the client's ephemeral source port, not back out through 443, so an outbound rule for the service port does nothing. The symptom is a connection that establishes and then hangs, with a security group that is plainly correct.",
      fix:
        "Add an outbound allow for 1024-65535, which covers every client's ephemeral range. Narrower is possible and rarely worth it, since the range depends on the client's operating system rather than on yours.",
    });
  }

  // And the mirror image: outbound requests need inbound ephemeral coverage.
  const outboundService = outbound.filter((r) => r.action === "allow" && r.to - r.from < 1000);
  const inboundEphemeral = EPHEMERAL_RANGES.some((e) =>
    inbound.some((r) => r.action === "allow" && r.from <= e.from && r.to >= e.to),
  );
  if (outboundService.length > 0 && !inboundEphemeral) {
    add({
      id: "AWS_NACL_NO_INBOUND_EPHEMERAL",
      severity: "high",
      lens: "reliability",
      title: "Outbound requests are allowed and their responses are not",
      resource: "ephemeral ports",
      detail:
        "The same asymmetry in the other direction. An instance calling an external API on 443 receives the response on its own ephemeral source port, so an inbound allow for 443 does not cover it. This is the one that breaks package installs and API calls from a private subnet.",
      fix: "Add an inbound allow for 1024-65535 from the addresses you send requests to.",
    });
  }

  if (ephemeralCovered.length > 0) {
    add({
      id: "AWS_NACL_EPHEMERAL_COVERED",
      severity: "info",
      lens: "validity",
      title: `The outbound ephemeral range covers ${ephemeralCovered.map((e) => e.label).join(", ")}`,
      resource: "1024-65535",
      detail:
        "The range that matters is the CLIENT's, so it depends on their operating system rather than yours: Linux uses 32768-60999, Windows Server uses 49152-65535, and load balancers and NAT gateways use the whole of 1024-65535. Allowing 1024-65535 covers every case.",
      fix: "Nothing to change.",
    });
  }

  // Rule ordering is by number and stops at the first match.
  const denyBeforeAllow: string[] = [];
  for (const list of [inbound, outbound]) {
    for (const [i, r] of list.entries()) {
      if (r.action !== "deny") continue;
      const laterAllow = list.slice(i + 1).find((o) => o.from <= r.to && o.to >= r.from && o.action === "allow");
      if (laterAllow !== undefined) denyBeforeAllow.push(`${r.number} denies before ${laterAllow.number} allows`);
    }
  }
  if (denyBeforeAllow.length > 0) {
    add({
      id: "AWS_NACL_FIRST_MATCH_WINS",
      severity: "high",
      lens: "validity",
      title: "A lower-numbered deny shadows a higher-numbered allow",
      resource: denyBeforeAllow.join(", "),
      detail:
        "Network ACL rules are evaluated in ascending number order and stop at the first match. Unlike an IAM policy, a deny does not automatically win: it wins only if it is reached first. So a later allow for the same traffic is dead, and a later deny after an allow is equally dead.",
      fix:
        "Renumber so the specific rules come first. The usual convention is to leave gaps of a hundred so a rule can be inserted between two without renumbering everything.",
    });
  }

  add({
    id: "AWS_NACL_IS_STATELESS",
    severity: "info",
    lens: "validity",
    title: "This is the one difference from a security group that matters",
    resource: "stateless",
    detail:
      "A security group tracks connections, so allowing traffic in allows the replies out automatically. A network ACL tracks nothing and evaluates each packet on its own, which is why every conversation needs rules in both directions. Almost every question about a connection that hangs despite an open security group is this.",
    fix:
      "If a security group is correct and traffic still does not flow, the ACL's other direction is the next thing to check.",
  });

  add({
    id: "AWS_NACL_DEFAULT_IS_ALLOW_ALL",
    severity: "info",
    lens: "validity",
    title: "The default ACL allows everything, and a custom one denies everything",
    resource: "default",
    detail:
      "A VPC's default network ACL has allow-all rules in both directions, so it is invisible until somebody edits it. A network ACL created by hand starts with nothing but the implicit final deny, so attaching one to a subnet blocks all traffic until rules are added, which is a surprising way to take a subnet offline.",
    fix: "Check which kind you have before assuming the ACL is not involved.",
  });

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title:
        bad.length === 0
          ? `${rules.length} rules, both directions covered`
          : `${bad.length} problem${bad.length === 1 ? "" : "s"} that would drop return traffic`,
      detail:
        "A network ACL evaluates each packet on its own, so every conversation needs a rule in each direction.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Rules in evaluation order",
    formattedNote: "Lowest number first, and the first match decides.",
    formattedApply: false,
  };
};
