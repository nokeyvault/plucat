// IPv4 CIDR maths, with the cloud-specific rules that make a block usable or
// not.
//
// The arithmetic is the easy half. What makes this worth a page is the set of
// things that are perfectly valid CIDR and still wrong in a VPC: host bits
// left set, a prefix outside the /16-to-/28 window AWS accepts, a range that
// collides with the default VPC or with Docker's bridge, and two blocks that
// overlap so they can never be peered. Every one of those is discovered later
// than it should be.

import type { AnalysisResult, Finding, Severity } from "./findings";
import type { Diagram } from "./diagram";

export interface Cidr {
  raw: string;
  /** Address as written, before masking. */
  address: number;
  prefix: number;
  /** Network address after masking off the host bits. */
  network: number;
  broadcast: number;
  line: number;
}

// --- conversion ------------------------------------------------------------

export const toInt = (ip: string): number | null => {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    // Leading zeros are ambiguous: some parsers read 010 as octal.
    if (part.length > 1 && part.startsWith("0")) return null;
    value = value * 256 + octet;
  }
  return value;
};

export const toIp = (value: number): string =>
  [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");

export const maskOf = (prefix: number): number =>
  prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;

// --- well-known ranges -----------------------------------------------------

interface Range {
  cidr: string;
  label: string;
}

const contains = (range: string, network: number, broadcast: number): boolean => {
  const [ip = "", prefixText = ""] = range.split("/");
  const base = toInt(ip);
  if (base === null) return false;
  const mask = maskOf(Number(prefixText));
  const start = (base & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return network >= start && broadcast <= end;
};

const PRIVATE_RANGES: Range[] = [
  { cidr: "10.0.0.0/8", label: "RFC 1918 private" },
  { cidr: "172.16.0.0/12", label: "RFC 1918 private" },
  { cidr: "192.168.0.0/16", label: "RFC 1918 private" },
];

const SPECIAL_RANGES: Array<Range & { severity: Severity; why: string; fix: string }> = [
  {
    cidr: "127.0.0.0/8",
    label: "loopback",
    severity: "critical",
    why: "This is the loopback range. It never leaves the host and cannot be routed.",
    fix: "Use an RFC 1918 range: 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16.",
  },
  {
    cidr: "169.254.0.0/16",
    label: "link-local",
    severity: "critical",
    why: "Link-local. In AWS this range also carries the instance metadata service at 169.254.169.254, so using it inside a VPC breaks credential retrieval.",
    fix: "Use an RFC 1918 range instead.",
  },
  {
    cidr: "224.0.0.0/4",
    label: "multicast",
    severity: "critical",
    why: "Multicast address space, not usable for host addressing.",
    fix: "Use an RFC 1918 range instead.",
  },
  {
    cidr: "240.0.0.0/4",
    label: "reserved",
    severity: "critical",
    why: "Reserved for future use and not routable.",
    fix: "Use an RFC 1918 range instead.",
  },
  {
    cidr: "0.0.0.0/8",
    label: '"this network"',
    severity: "critical",
    why: "Reserved to mean the local network. Not usable for addressing.",
    fix: "Use an RFC 1918 range instead.",
  },
  {
    cidr: "100.64.0.0/10",
    label: "carrier-grade NAT (RFC 6598)",
    severity: "medium",
    why: "Legal in a VPC, and AWS itself uses this range for EKS pod networking and some managed services. Using it for your own subnets risks a collision with those.",
    fix: "Prefer RFC 1918 space unless you are deliberately extending a CGNAT design.",
  },
  {
    cidr: "198.18.0.0/15",
    label: "benchmarking (RFC 2544)",
    severity: "medium",
    why: "Reserved for network benchmarking. Some appliances treat traffic in this range specially.",
    fix: "Use an RFC 1918 range instead.",
  },
  {
    cidr: "192.0.2.0/24",
    label: "documentation (TEST-NET-1)",
    severity: "low",
    why: "Reserved for documentation and examples. Fine in a diagram, surprising in a running network.",
    fix: "Use an RFC 1918 range for real infrastructure.",
  },
  {
    cidr: "203.0.113.0/24",
    label: "documentation (TEST-NET-3)",
    severity: "low",
    why: "Reserved for documentation and examples.",
    fix: "Use an RFC 1918 range for real infrastructure.",
  },
];

/** Ranges that are private and legal, and still a bad idea in practice. */
const COLLISION_RANGES: Array<Range & { severity: Severity; why: string; fix: string }> = [
  {
    cidr: "172.31.0.0/16",
    label: "the AWS default VPC range",
    severity: "high",
    why: "Every AWS account gets a default VPC on 172.31.0.0/16 in every region. Anything you build here can never be peered with a default VPC, and that includes accounts you have not created yet.",
    fix: "Pick a different range. The default VPC is the single most common thing people discover they need to peer with.",
  },
  {
    cidr: "172.17.0.0/16",
    label: "the Docker default bridge",
    severity: "high",
    why: "Docker creates its bridge network on 172.17.0.0/16 by default. A VPC or subnet here means containers cannot reach those addresses, because the host resolves them locally first. It presents as intermittent, host-specific connectivity failures.",
    fix: "Avoid 172.17.0.0/16 entirely, or reconfigure the Docker daemon's bip on every host.",
  },
  {
    cidr: "10.0.0.0/16",
    label: "the range every tutorial uses",
    severity: "low",
    why: "Perfectly valid, and the most likely block to already exist in a partner's network, an acquisition, or another team's VPC. Overlapping ranges cannot be peered, and renumbering a live VPC means rebuilding it.",
    fix: "If this network will ever be peered or connected to an office, pick something less contended: 10.42.0.0/16 collides with far less than 10.0.0.0/16.",
  },
];

// --- parsing ---------------------------------------------------------------

export const parseCidr = (raw: string, line: number): Cidr | string => {
  const value = raw.trim();

  if (value.includes(":")) {
    return "IPv6 is not supported yet. This calculator does IPv4 only.";
  }

  const [ip = "", prefixText, ...extra] = value.split("/");
  if (extra.length > 0) return "There is more than one / in this line.";

  const address = toInt(ip);
  if (address === null) {
    return /^\d{1,3}(\.\d{1,3}){0,3}$/.test(ip)
      ? "That is not a complete IPv4 address. It needs four octets, each 0 to 255, with no leading zeros."
      : "That is not an IPv4 address.";
  }

  if (prefixText === undefined) {
    return "No prefix length. Add one, for example /24, or /32 for a single address.";
  }
  if (!/^\d{1,2}$/.test(prefixText)) {
    return `"${prefixText}" is not a prefix length. It is the number of network bits, 0 to 32.`;
  }

  const prefix = Number(prefixText);
  if (prefix > 32) return "A prefix length cannot be greater than 32.";

  const mask = maskOf(prefix);
  const network = (address & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;

  return { raw: value, address, prefix, network, broadcast, line };
};

// --- checks ----------------------------------------------------------------

const finding = (
  id: string,
  severity: Severity,
  title: string,
  detail: string,
  fix: string,
  cidr: Cidr,
): Finding => ({
  id,
  severity,
  lens: "validity",
  title,
  resource: cidr.raw,
  line: cidr.line,
  detail,
  fix,
});

const checkCidr = (cidr: Cidr): Finding[] => {
  const out: Finding[] = [];
  const canonical = `${toIp(cidr.network)}/${cidr.prefix}`;

  // Host bits set is the one people hit constantly, because it looks correct.
  if (cidr.address !== cidr.network) {
    out.push(
      finding(
        "CIDR_HOST_BITS_SET",
        "high",
        `Host bits are set: this block is really ${canonical}`,
        `${toIp(cidr.address)} is a host inside the block, not the block itself. AWS, Azure and GCP all reject a CIDR written this way, and Terraform passes it straight through, so the error appears at apply time.`,
        `Write it as ${canonical}.`,
        cidr,
      ),
    );
  }

  for (const range of SPECIAL_RANGES) {
    if (contains(range.cidr, cidr.network, cidr.broadcast)) {
      out.push(
        finding(
          "CIDR_RESERVED_RANGE",
          range.severity,
          `Inside ${range.cidr}, which is ${range.label}`,
          range.why,
          range.fix,
          cidr,
        ),
      );
    }
  }

  const isPrivate = PRIVATE_RANGES.some((range) =>
    contains(range.cidr, cidr.network, cidr.broadcast),
  );
  const isSpecial = SPECIAL_RANGES.some((range) =>
    contains(range.cidr, cidr.network, cidr.broadcast),
  );

  if (!isPrivate && !isSpecial) {
    out.push(
      finding(
        "CIDR_PUBLIC_RANGE",
        "high",
        "This is public address space, allocated to somebody else",
        "It is not in any RFC 1918 private range, so these addresses belong to a real organisation on the internet. Using them internally means anything you host at those addresses becomes unreachable for your own network.",
        "Use 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16 unless you own this range.",
        cidr,
      ),
    );
  }

  if (isPrivate) {
    for (const range of COLLISION_RANGES) {
      if (contains(range.cidr, cidr.network, cidr.broadcast)) {
        out.push(
          finding(
            "CIDR_CONTENDED_RANGE",
            range.severity,
            `Overlaps ${range.cidr}, ${range.label}`,
            range.why,
            range.fix,
            cidr,
          ),
        );
      }
    }
  }

  // Cloud provider limits.
  if (cidr.prefix < 16) {
    out.push(
      finding(
        "CIDR_TOO_LARGE_FOR_VPC",
        "medium",
        `/${cidr.prefix} is larger than a VPC can be`,
        "AWS, Azure and GCP all cap a VPC or VNet at /16. A block this size has to be split across several networks.",
        "Use /16 as the largest single network, and allocate several if you need more.",
        cidr,
      ),
    );
  }

  if (cidr.prefix > 28 && cidr.prefix < 31) {
    out.push(
      finding(
        "CIDR_TOO_SMALL_FOR_SUBNET",
        "medium",
        `/${cidr.prefix} is smaller than a subnet can be`,
        "AWS rejects any subnet smaller than /28. Since it also reserves five addresses in every subnet, a /28 already has only 11 usable, so there is very little room below this.",
        "Use /28 as the smallest subnet, and /27 or larger if anything will scale.",
        cidr,
      ),
    );
  }

  if (cidr.prefix === 28) {
    out.push(
      finding(
        "CIDR_MINIMUM_SUBNET",
        "info",
        "A /28 has 11 usable addresses in AWS, not 16",
        "AWS reserves five addresses in every subnet: the network address, the VPC router, DNS, one held for future use, and the broadcast address. It is the smallest subnet allowed and it fills up faster than people expect.",
        "Fine for a NAT gateway or a handful of endpoints. Not for anything that scales.",
        cidr,
      ),
    );
  }

  return out;
};

/** Do two blocks share any address? */
const overlaps = (a: Cidr, b: Cidr): boolean =>
  a.network <= b.broadcast && b.network <= a.broadcast;

// --- rendering -------------------------------------------------------------

// A host range like "10.42.0.1 - 10.42.255.254" is 25 characters, so the value
// column has to be wide enough for it or the note runs into the value.
const row = (label: string, value: string, note = ""): string =>
  `  ${label.padEnd(16)}${note === "" ? value : value.padEnd(30)}${note}`;

const describe = (cidr: Cidr): string => {
  const total = cidr.prefix === 0 ? 4294967296 : 2 ** (32 - cidr.prefix);
  const usable = total <= 2 ? total : total - 2;
  const aws = total <= 5 ? 0 : total - 5;
  const mask = maskOf(cidr.prefix);
  const canonical = `${toIp(cidr.network)}/${cidr.prefix}`;

  const lines: string[] = [
    canonical + (cidr.address !== cidr.network ? `   (you wrote ${cidr.raw})` : ""),
  ];

  lines.push(row("network", toIp(cidr.network)));
  lines.push(
    row(
      "broadcast",
      toIp(cidr.broadcast),
      cidr.prefix >= 31 ? "not reserved at this size" : "",
    ),
  );
  lines.push(row("netmask", toIp(mask)));
  lines.push(row("wildcard", toIp(~mask >>> 0), "for ACLs and route filters"));

  if (cidr.prefix <= 30) {
    lines.push(
      row(
        "host range",
        `${toIp(cidr.network + 1)} - ${toIp(cidr.broadcast - 1)}`,
        "standard networking",
      ),
    );
    lines.push(
      row(
        "usable in AWS",
        `${toIp(cidr.network + 4)} - ${toIp(cidr.broadcast - 1)}`,
        "first four and last are reserved",
      ),
    );
  }

  lines.push(row("addresses", total.toLocaleString("en-US")));
  lines.push(
    row("usable hosts", usable.toLocaleString("en-US"), "network and broadcast removed"),
  );
  lines.push(
    row("usable in AWS", aws.toLocaleString("en-US"), "AWS reserves five per subnet"),
  );

  const kind = PRIVATE_RANGES.find((range) =>
    contains(range.cidr, cidr.network, cidr.broadcast),
  );
  lines.push(row("type", kind ? "private" : "public", kind ? kind.cidr : ""));

  // How it splits, which is the question right after "how big is it".
  if (cidr.prefix <= 28) {
    lines.push("", "  splits into:");
    for (const step of [1, 2, 3]) {
      const child = cidr.prefix + step;
      if (child > 28) break;
      const count = 2 ** step;
      const size = 2 ** (32 - child);
      const examples = Array.from({ length: Math.min(count, 3) }, (_, i) =>
        `${toIp(cidr.network + i * size)}/${child}`,
      ).join(", ");
      lines.push(
        `    ${String(count).padStart(4)} x /${child}   ${String(size - 5).padStart(9)} usable each   ${examples}${count > 3 ? ", ..." : ""}`,
      );
    }
  }

  return lines.join("\n");
};

// --- entry point -----------------------------------------------------------

/**
 * The picture that goes with the arithmetic.
 *
 * One block gets its 32 bits split into the network and host portions, which is
 * what a prefix length actually means and the thing people arrive not knowing.
 * Several blocks get laid out on a shared address axis, where an overlap stops
 * being a sentence in a findings list and becomes two bars in the same column.
 */
const buildCidrDiagram = (parsed: Cidr[]): Diagram | undefined => {
  if (parsed.length === 0) return undefined;

  if (parsed.length === 1) {
    const only = parsed[0]!;
    const hostBits = 32 - only.prefix;
    const size = 2 ** hostBits;

    return {
      start: "bit 1",
      end: "bit 32",
      segments: [
        {
          label: `${only.prefix} network bits`,
          size: only.prefix,
          tone: "sky",
          divisions: only.prefix,
          title: `The /${only.prefix} prefix: these bits are fixed for every address in the block`,
        },
        ...(hostBits > 0
          ? [
              {
                label: `${hostBits} host bits`,
                size: hostBits,
                tone: "brand" as const,
                divisions: hostBits,
                title: `${size.toLocaleString("en-US")} addresses`,
              },
            ]
          : []),
      ],
      caption: `A /${only.prefix} fixes the first ${only.prefix} bits and leaves ${hostBits} free, which is ${size.toLocaleString("en-US")} addresses from ${toIp(only.network)} to ${toIp(only.broadcast)}. Every extra host bit doubles the block.`,
    };
  }

  // Shared axis across everything pasted, so position is comparable.
  const axisStart = Math.min(...parsed.map((c) => c.network));
  const axisEnd = Math.max(...parsed.map((c) => c.broadcast));
  const axisSize = axisEnd - axisStart + 1;

  // A block that contains another is the VPC-and-subnet case, and is worth
  // colouring differently so the containment is visible at a glance rather
  // than inferred from bar widths.
  const containsAnother = parsed.map((a, i) =>
    parsed.some(
      (b, j) =>
        i !== j && b.network >= a.network && b.broadcast <= a.broadcast &&
        (b.network !== a.network || b.broadcast !== a.broadcast),
    ),
  );

  const rows = parsed.map((cidr, index) => ({
    label: `${toIp(cidr.network)}/${cidr.prefix}`,
    spans: [
      {
        start: cidr.network - axisStart,
        size: cidr.broadcast - cidr.network + 1,
        tone: containsAnother[index] ? ("violet" as const) : ("sky" as const),
        title: `${toIp(cidr.network)} to ${toIp(cidr.broadcast)}${
          containsAnother[index] ? " — contains another block on this list" : ""
        }`,
      },
    ],
  }));

  const anyNesting = containsAnother.some(Boolean);

  // Worth stating outright, because it is the reason overlap detection here
  // reduces to containment: two CIDR blocks are both power-of-two aligned, so
  // they are either disjoint or one sits wholly inside the other. A partial
  // overlap is arithmetically impossible.
  const caption = `Each row is one block on a shared address axis.${
    anyNesting
      ? " The purple rows contain another block on this list, which is what a VPC and its subnets look like."
      : " None of these contain each other."
  } Two CIDR blocks can only ever be disjoint or nested, never partly overlapping, because both are aligned to a power of two.`;

  return {
    start: toIp(axisStart),
    end: toIp(axisEnd),
    segments: [],
    tracks: { axisStart: 0, axisSize, rows },
    legend: anyNesting
      ? [
          { label: "Block", tone: "sky" },
          { label: "Contains another", tone: "violet" },
        ]
      : [{ label: "Address range", tone: "sky" }],
    caption,
  };
};

export const analyzeCidrs = (src: string): AnalysisResult => {
  const lines = src.split("\n");
  const parsed: Cidr[] = [];
  const findings: Finding[] = [];
  let nonEmpty = 0;

  lines.forEach((raw, index) => {
    const value = raw.trim();
    if (value === "" || value.startsWith("#")) return;
    nonEmpty++;

    const result = parseCidr(value, index + 1);
    if (typeof result === "string") {
      findings.push({
        id: "CIDR_INVALID",
        severity: "high",
        lens: "validity",
        title: "Not a valid IPv4 CIDR block",
        resource: value.length > 60 ? `${value.slice(0, 57)}...` : value,
        line: index + 1,
        detail: result,
        fix: "Write it as address/prefix, for example 10.0.0.0/16.",
      });
      return;
    }

    parsed.push(result);
    findings.push(...checkCidr(result));
  });

  if (nonEmpty === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to calculate",
        detail: "Paste one or more CIDR blocks, one per line.",
      },
      findings: [],
    };
  }

  // Overlap detection across everything pasted. This is the reason to paste a
  // whole allocation table rather than one block at a time.
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i]!;
      const b = parsed[j]!;
      if (!overlaps(a, b)) continue;

      const aInsideB = a.network >= b.network && a.broadcast <= b.broadcast;
      const bInsideA = b.network >= a.network && b.broadcast <= a.broadcast;
      const nested = aInsideB || bInsideA;

      findings.push({
        // Nesting is what a VPC and its subnets look like, so it is reported
        // as information rather than as a problem. A partial overlap is never
        // intentional.
        id: nested ? "CIDR_NESTED" : "CIDR_OVERLAP",
        severity: nested ? "info" : "high",
        lens: "validity",
        title: nested
          ? `${toIp(a.network)}/${a.prefix} and ${toIp(b.network)}/${b.prefix} are nested`
          : `${toIp(a.network)}/${a.prefix} overlaps ${toIp(b.network)}/${b.prefix}`,
        resource: `${a.raw} and ${b.raw}`,
        line: a.line,
        detail: nested
          ? "One block sits entirely inside the other. That is correct for a subnet inside its VPC, and a mistake if these were meant to be two separate networks."
          : "These blocks share addresses. Two networks that overlap can never be peered, connected over a transit gateway, or reached across a VPN at the same time, and the only fix once they exist is to rebuild one of them.",
        fix: nested
          ? "If one is the VPC and the other a subnet inside it, nothing to do."
          : "Renumber one of them now, while it is a line in a config file rather than a running network.",
      });
    }
  }

  const broken = nonEmpty - parsed.length;
  const serious = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;
  const conflicts = findings.filter((f) => f.id === "CIDR_OVERLAP").length;
  const nestedCount = findings.filter((f) => f.id === "CIDR_NESTED").length;

  // The overlap sentence has to match what was actually found. Claiming
  // "none of them overlap" while reporting nested blocks is the kind of small
  // contradiction that costs a reader their trust in everything else.
  const overlapNote =
    parsed.length < 2
      ? ""
      : conflicts > 0
        ? ` ${conflicts} pair${conflicts === 1 ? "" : "s"} overlap, which is the finding to deal with first.`
        : nestedCount > 0
          ? ` ${nestedCount} pair${nestedCount === 1 ? " is" : "s are"} nested, which is what a VPC and its subnets look like. Nothing conflicts.`
          : " None of them overlap.";

  const verdict =
    broken > 0
      ? {
          ok: false,
          title: `${broken} of ${nonEmpty} lines are not valid CIDR blocks`,
          detail: "Each one is named below, with what is wrong with it.",
        }
      : serious > 0
        ? {
            ok: false,
            title: `${nonEmpty} block${nonEmpty === 1 ? "" : "s"}, ${serious} with a problem`,
            detail: `The arithmetic is below. The findings are the things that are valid CIDR and still wrong for a cloud network.${overlapNote}`,
          }
        : {
            ok: true,
            title: `${nonEmpty} valid block${nonEmpty === 1 ? "" : "s"}`,
            detail: `All well-formed and in private address space.${overlapNote} The breakdown is below.`,
          };

  return {
    verdict,
    findings,
    diagram: buildCidrDiagram(parsed),
    formatted: parsed.length ? parsed.map(describe).join("\n\n") : undefined,
    formattedLabel: "Breakdown",
    formattedNote:
      "Usable host counts are given twice: the standard figure, and the AWS one, which is five lower because AWS reserves the first four addresses and the last in every subnet.",
    formattedApply: false,
  };
};
