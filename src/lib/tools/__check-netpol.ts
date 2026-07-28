// Harness for the NetworkPolicy viewer.
//
// The module had no harness, and two defects were sitting in it. Both came from
// the same place: `records()` returns Record<string, any>, so every field pulled
// off a parsed policy is untyped, and `ipBlock.except` was used as though YAML had
// guaranteed it to be a list of strings. Kubernetes would reject the malformed
// shapes, which is exactly why they reach a tool like this one -- someone pastes a
// policy here *because* it is wrong.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. a healthy set produces no security findings   the false-positive gate
//   2. the real checks fire on the real shapes       an analyzer that had started
//                                                    answering everything with an
//                                                    empty finding list passes 1
//   3. a junk `except` still reports 0.0.0.0/0       `except?.length` was truthy
//                                                    for `except: "10.0.0.0/8"`
//                                                    (the string's length) and for
//                                                    `except: [7]`, so the finding
//                                                    went missing on the policies
//                                                    most likely to be malformed
//   4. a genuine except still suppresses             the negative control for 3;
//                                                    without it the fix could just
//                                                    fire unconditionally, which
//                                                    is the same as no check
//   5. a junk `except` does not throw                `.some` on a string and
//                                                    `.startsWith` on a number
//                                                    both crashed the page
//   6. hostile input returns a verdict               mountWorkbench blames the
//                                                    site on a throw
//   7. no em dashes or en dashes in the output       house rule
//
// Run:
//   npx esbuild src/lib/tools/__check-netpol.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/netpol.mjs" \
//     && node "$TEMP/netpol.mjs"

import { analyzeNetworkPolicies } from "./netpol";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);
const hasId = (result: AnalysisResult, id: string): boolean => ids(result).includes(id);
const severityOf = (result: AnalysisResult, id: string): string =>
  result.findings.find((f) => f.id === id)?.severity ?? "(absent)";

/** An egress policy whose single peer is the given ipBlock body. */
const egressTo = (ipBlock: string): string =>
  `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: probe
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: web
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
${ipBlock}
`;

// ---------------------------------------------------------------------------
// 1. The false-positive gate
// ---------------------------------------------------------------------------

// A default-deny plus a narrow egress with DNS allowed. Nothing here is a
// security problem, so nothing in the security lens should be reported.
const HEALTHY = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: shop
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: web-egress
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: web
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
            cidr: 10.40.0.0/16
      ports:
        - protocol: TCP
          port: 5432
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
`;

const healthy = analyzeNetworkPolicies(HEALTHY);
// Gated on severity rather than on the security lens. A default-deny policy is
// reported as NETPOL_DENY_ALL at info severity, and that is the point of the
// pattern rather than a complaint about it -- twice here, once per policyType,
// which is also right: denying ingress and denying egress are different states.
check(
  "a narrow policy set reports nothing above info",
  healthy.findings.every((f) => f.severity === "info"),
  `reported: ${healthy.findings.map((f) => `${f.id}/${f.severity}`).join(", ") || "(none)"}`,
);
check(
  "and the default-deny pattern is acknowledged for both directions",
  healthy.findings.filter((f) => f.id === "NETPOL_DENY_ALL").length === 2,
  `reported: ${ids(healthy).join(", ") || "(none)"}`,
);
check(
  "and DNS being allowed means no missing-DNS finding",
  !hasId(healthy, "NETPOL_NO_DNS"),
  `reported: ${ids(healthy).join(", ") || "(none)"}`,
);
check("and it still renders the peers", (healthy.formatted ?? "").includes("10.40.0.0/16"), healthy.formatted);

// ---------------------------------------------------------------------------
// 2. The real checks fire on the real shapes
// ---------------------------------------------------------------------------

const worldOpen = analyzeNetworkPolicies(egressTo("            cidr: 0.0.0.0/0"));
check("0.0.0.0/0 with no except is reported", hasId(worldOpen, "NETPOL_WORLD_CIDR"), ids(worldOpen).join(", "));
check("and at high severity", severityOf(worldOpen, "NETPOL_WORLD_CIDR") === "high", severityOf(worldOpen, "NETPOL_WORLD_CIDR"));

const metadata = analyzeNetworkPolicies(egressTo("            cidr: 169.254.0.0/16"));
check("the metadata range is reported", hasId(metadata, "NETPOL_METADATA"), ids(metadata).join(", "));

// ---------------------------------------------------------------------------
// 3. A junk except list must not suppress the 0.0.0.0/0 finding
// ---------------------------------------------------------------------------

const JUNK: [string, string][] = [
  ["a number entry", "            cidr: 0.0.0.0/0\n            except: [7]"],
  ["a bare string", '            cidr: 0.0.0.0/0\n            except: "10.0.0.0/8"'],
  ["a mapping entry", "            cidr: 0.0.0.0/0\n            except:\n              - {a: 1}"],
  ["a null entry", "            cidr: 0.0.0.0/0\n            except:\n              - ~"],
  ["an empty list", "            cidr: 0.0.0.0/0\n            except: []"],
];

for (const [label, ipBlock] of JUNK) {
  const result = analyzeNetworkPolicies(egressTo(ipBlock));
  check(
    `0.0.0.0/0 is still reported when except is ${label}`,
    hasId(result, "NETPOL_WORLD_CIDR"),
    `reported: ${ids(result).join(", ") || "(none)"}`,
  );
}

// ---------------------------------------------------------------------------
// 4. The negative control: a genuine except still suppresses
// ---------------------------------------------------------------------------

// Without this, check 3 would also pass for a version that reported
// NETPOL_WORLD_CIDR unconditionally, which is the same as having no check.
const properlyExcepted = analyzeNetworkPolicies(
  egressTo("            cidr: 0.0.0.0/0\n            except:\n              - 169.254.169.254/32"),
);
check(
  "a real except list suppresses the 0.0.0.0/0 finding",
  !hasId(properlyExcepted, "NETPOL_WORLD_CIDR"),
  `reported: ${ids(properlyExcepted).join(", ") || "(none)"}`,
);
check(
  "and suppresses the metadata finding too",
  !hasId(
    analyzeNetworkPolicies(
      egressTo("            cidr: 169.254.0.0/16\n            except:\n              - 169.254.169.254/32"),
    ),
    "NETPOL_METADATA",
  ),
);

// ---------------------------------------------------------------------------
// 5. A junk except list must not throw
// ---------------------------------------------------------------------------

// `.some` on a string and `.startsWith` on a number were both live crashes, on
// the metadata branch rather than the world branch, so it needs its own cases.
const METADATA_JUNK: [string, string][] = [
  ["a number entry", "            cidr: 169.254.0.0/16\n            except: [7]"],
  ["a bare string", '            cidr: 169.254.0.0/16\n            except: "169.254.169.254/32"'],
  ["a mapping entry", "            cidr: 169.254.0.0/16\n            except:\n              - {a: 1}"],
  ["a nested list", "            cidr: 169.254.0.0/16\n            except:\n              - [1, 2]"],
  ["a boolean", "            cidr: 169.254.0.0/16\n            except: true"],
];

for (const [label, ipBlock] of METADATA_JUNK) {
  let result: AnalysisResult | undefined;
  let threw = "";
  try {
    result = analyzeNetworkPolicies(egressTo(ipBlock));
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }
  check(`except as ${label} does not throw`, threw === "", threw);
  check(
    `and the metadata finding still fires for ${label}`,
    result !== undefined && hasId(result, "NETPOL_METADATA"),
    result === undefined ? "(threw)" : ids(result).join(", "),
  );
}

// ---------------------------------------------------------------------------
// 5b. The DNS check runs on every policy set, so a malformed rule crashes it all
// ---------------------------------------------------------------------------

// This was the same defect in a worse place: the cross-cutting DNS check reached
// for `rule.ports` on unvalidated rules, so `ports: 7` or a bare `- ` under
// `egress:` took down the whole page rather than one finding.
const DNS_SHAPES: [string, string][] = [
  ["a scalar ports", "    - to:\n        - ipBlock:\n            cidr: 10.0.0.0/8\n      ports: 7"],
  ["a null rule", "    - ~"],
  ["a scalar rule", "    - 7"],
  ["a string rule", "    - hello"],
  ["a null ports entry", "    - ports:\n        - ~"],
  ["a scalar ports entry", "    - ports:\n        - 7"],
  ["a ports mapping", "    - ports:\n        port: 53"],
];

for (const [label, rules] of DNS_SHAPES) {
  const src = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: probe
  namespace: shop
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
${rules}
`;
  let threw = "";
  let ok = false;
  try {
    const result = analyzeNetworkPolicies(src);
    ok = typeof result.verdict.title === "string" && result.verdict.title !== "";
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }
  check(`the DNS check survives ${label}`, threw === "" && ok, threw || "no verdict");
}

// The negative control for 5b: a rule that really does allow UDP 53 must still
// clear the missing-DNS finding, or the check has been broken into always firing.
const realDns = analyzeNetworkPolicies(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: probe
  namespace: shop
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: {}
      ports:
        - protocol: UDP
          port: 53
`);
check("a real UDP 53 rule clears the missing-DNS finding", !hasId(realDns, "NETPOL_NO_DNS"), ids(realDns).join(", "));

// The other half of that, which mutation testing found missing: every assertion
// above only says the finding is *absent*, so disabling the check entirely passed
// all of them. This says it fires, and at critical, when egress really is
// restricted with no DNS rule.
const noDns = analyzeNetworkPolicies(egressTo("            cidr: 10.0.0.0/8"));
check("restricted egress with no DNS rule is reported", hasId(noDns, "NETPOL_NO_DNS"), ids(noDns).join(", "));
check(
  "and at critical, because the symptom points at the application",
  severityOf(noDns, "NETPOL_NO_DNS") === "critical",
  severityOf(noDns, "NETPOL_NO_DNS"),
);
// TCP 53 alone is not enough on its own to be wrong, but it must count as DNS:
// resolvers fall back to TCP for large answers and a policy allowing only TCP 53
// is a deliberate choice, not a missing rule.
const tcpDns = analyzeNetworkPolicies(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: probe
  namespace: shop
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: {}
      ports:
        - protocol: TCP
          port: 53
`);
check("a TCP 53 rule also counts as DNS", !hasId(tcpDns, "NETPOL_NO_DNS"), ids(tcpDns).join(", "));

// And a port written as the string "53" counts, because YAML quoting is the
// user's choice and the check compares through String().
const quotedDns = analyzeNetworkPolicies(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: probe
  namespace: shop
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: {}
      ports:
        - protocol: UDP
          port: "53"
`);
check("a quoted port 53 counts as DNS", !hasId(quotedDns, "NETPOL_NO_DNS"), ids(quotedDns).join(", "));

// ---------------------------------------------------------------------------
// 6. Hostile input returns a verdict rather than throwing
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  " ",
  "\n\n",
  "not yaml at all",
  "]}{[",
  "\u0000",
  "﻿kind: NetworkPolicy",
  "kind: NetworkPolicy",
  "kind: NetworkPolicy\nspec: 7",
  "kind: NetworkPolicy\nspec:\n  podSelector: 7",
  "kind: NetworkPolicy\nspec:\n  egress: 7",
  "kind: NetworkPolicy\nspec:\n  egress:\n    - to: 7",
  "kind: NetworkPolicy\nspec:\n  egress:\n    - to:\n        - ipBlock: 7",
  "kind: NetworkPolicy\nspec:\n  egress:\n    - ports: 7",
  "kind: NetworkPolicy\nspec:\n  egress:\n    - ports:\n        - protocol: 7",
  "kind: NetworkPolicy\nspec:\n  policyTypes: 7",
  "---\n---\n---",
  "a: " + "b".repeat(20000),
  "kind: NetworkPolicy\n".repeat(500),
];

for (const src of HOSTILE) {
  const label = JSON.stringify(src.length > 40 ? `${src.slice(0, 37)}...` : src);
  let ok = false;
  let detail = "";
  try {
    const result = analyzeNetworkPolicies(src);
    ok = typeof result.verdict?.title === "string" && result.verdict.title !== "";
    detail = ok ? "" : JSON.stringify(result.verdict);
  } catch (error) {
    detail = `threw ${error instanceof Error ? error.message : String(error)}`;
  }
  check(`hostile input ${label} returns a verdict`, ok, detail);
}

// ---------------------------------------------------------------------------
// 7. House rule: no em or en dashes anywhere in the output
// ---------------------------------------------------------------------------

const allText = [HEALTHY, egressTo("            cidr: 0.0.0.0/0"), egressTo("            cidr: 169.254.0.0/16")]
  .map((src) => analyzeNetworkPolicies(src))
  .flatMap((r) => [
    r.verdict.title,
    r.verdict.detail ?? "",
    r.formatted ?? "",
    ...r.findings.flatMap((f) => [f.title, f.detail, f.fix, f.resource ?? ""]),
  ])
  .join("\n");

check("no em or en dashes in any output", !/[–—]/.test(allText), JSON.stringify(allText.match(/[–—]/g)));
check("no HTML dash entities either", !/&[mn]dash;/.test(allText));

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} netpol checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
