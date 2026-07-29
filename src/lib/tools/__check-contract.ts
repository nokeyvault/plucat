// Contract harness: an analyzer returns a failing verdict, it does not throw.
//
// The rule is in README.md. This pins the one input that kept breaking it: a
// null entry inside a list. A bare `- ` is legal YAML and parses to null, and
// it is exactly what a Helm conditional renders when its branch is false, so
// it arrives from real charts rather than from fuzzing. In JSON the same shape
// is `"Statement": [null]`.
//
// When one of these threw, mountWorkbench caught it and showed "Something went
// wrong while checking that input", so the site blamed itself and the visitor
// got no verdict at all.
//
// Three separate things are asserted, because "it did not throw" is the
// weakest of them and on its own would pass for an analyzer that had started
// returning nonsense:
//
//   1. no throw          every analyzer returns a verdict
//   2. no drift          dropping a null entry gives the SAME result as an
//                        input that never had one, so the skip cannot quietly
//                        change a total or a QoS class
//   3. no invention      a null entry does not manufacture a finding, and
//                        where dropping it could change the answer, it is
//                        reported rather than skipped in silence
//
// Run:
//   npx esbuild src/lib/tools/__check-contract.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/contract.mjs" \
//     && node "$TEMP/contract.mjs"

import { analyzeNetworkPolicies } from "./netpol";
import { analyzeRbac } from "./rbac";
import { analyzeK8sResources } from "./k8s-resources";
import { analyzeK8sTiming } from "./k8s-timing";
import { analyzeServiceWiring } from "./k8s-service";
import { analyzeIamPolicy } from "./iam";
import { analyzeS3Policy } from "./s3-policy";
import { evaluate } from "./iam-evaluate";
import {
  analyzeProtobufAvro,
  analyzeProtobufBinary,
  analyzeProtobufJson,
} from "./protobuf-analyze";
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

/** Contract 1: returns a verdict rather than throwing. */
const returnsVerdict = (label: string, run: () => AnalysisResult | { outcome: string }) => {
  try {
    const result = run();
    const has =
      "outcome" in result
        ? typeof result.outcome === "string"
        : !!result.verdict && typeof result.verdict.ok === "boolean";
    check(`no throw  ${label}`, has, "returned without a usable verdict");
  } catch (err) {
    check(
      `no throw  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
};

/** Contract 2: the null-bearing input gives the same result as the clean one. */
const noDrift = (label: string, run: (src: string) => AnalysisResult, dirty: string, clean: string) => {
  try {
    const a = JSON.stringify(run(dirty));
    const b = JSON.stringify(run(clean));
    check(`no drift  ${label}`, a === b, "the null entry changed the result");
  } catch (err) {
    check(
      `no drift  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
};

// --- inputs -----------------------------------------------------------------

const netpolNullRule = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: p, namespace: prod }
spec:
  podSelector: { matchLabels: { app: api } }
  policyTypes: [Ingress]
  ingress:
    -
`;

const netpolNullPeer = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: p, namespace: prod }
spec:
  podSelector: {}
  policyTypes: [Ingress]
  ingress:
    - from:
        -
      ports:
        -
`;

const rbacBound = (roleBody: string, subjects = `  - kind: ServiceAccount
    name: sa
    namespace: prod`) => `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: r, namespace: prod }
${roleBody}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: b, namespace: prod }
roleRef: { kind: Role, name: r, apiGroup: rbac.authorization.k8s.io }
subjects:
${subjects}
`;

const realRule = `rules:
  - apiGroups: [""]
    resources: [secrets]
    verbs: [get, list]`;

const ruleWithNullFirst = `rules:
  -
  - apiGroups: [""]
    resources: [secrets]
    verbs: [get, list]`;

const deployment = (containers: string) => `apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  replicas: 2
  template:
    spec:
      containers:
${containers}
`;

const realContainer = `        - name: real
          image: nginx
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { cpu: 100m, memory: 128Mi }`;

const svc = (podBody: string) => `apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    - port: 80
      targetPort: 8080
---
apiVersion: v1
kind: Pod
metadata: { name: p, namespace: prod, labels: { app: api } }
spec:
  containers:
${podBody}
`;

const svcContainer = `    - name: real
      image: nginx
      ports:
        - containerPort: 8080`;

const iamReq = {
  action: "s3:GetObject",
  resource: "arn:aws:s3:::b/k",
  principal: "arn:aws:iam::111122223333:role/r",
  sameAccount: true,
  context: {},
};

// --- contract 1: no throw ----------------------------------------------------

console.log("\ncontract 1: an analyzer returns a verdict, it does not throw");

returnsVerdict("netpol, null ingress rule", () => analyzeNetworkPolicies(netpolNullRule));
returnsVerdict("netpol, null peer and null port", () => analyzeNetworkPolicies(netpolNullPeer));
returnsVerdict("netpol, null in ipBlock except", () =>
  analyzeNetworkPolicies(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: p, namespace: prod }
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              -
`),
);
returnsVerdict("netpol, null in policyTypes", () =>
  analyzeNetworkPolicies(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: p, namespace: prod }
spec:
  podSelector: {}
  policyTypes:
    -
  ingress: []
`),
);

returnsVerdict("rbac, null rule in a bound role", () => analyzeRbac(rbacBound(`rules:
  -
`)));
returnsVerdict("rbac, null in verbs", () => analyzeRbac(rbacBound(`rules:
  - apiGroups: [""]
    resources: [secrets]
    verbs:
      -
`)));
returnsVerdict("rbac, null in resources", () => analyzeRbac(rbacBound(`rules:
  - apiGroups: [""]
    resources:
      -
    verbs: [get]
`)));
returnsVerdict("rbac, null in apiGroups", () => analyzeRbac(rbacBound(`rules:
  - apiGroups:
      -
    resources: [pods]
    verbs: [create]
`)));
returnsVerdict("rbac, verbs is a scalar not a list", () => analyzeRbac(rbacBound(`rules:
  - apiGroups: [""]
    resources: [secrets]
    verbs: get
`)));
returnsVerdict("rbac, null subject", () => analyzeRbac(rbacBound(realRule, "  -")));

returnsVerdict("k8s-resources, null container", () =>
  analyzeK8sResources(deployment(`        -\n${realContainer}`)),
);
returnsVerdict("k8s-timing, null container", () =>
  analyzeK8sTiming(deployment(`        -`)),
);
returnsVerdict("k8s-service, null service port", () =>
  analyzeServiceWiring(`apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    -
`),
);
returnsVerdict("k8s-service, null container and null containerPort", () =>
  analyzeServiceWiring(svc(`    -\n${svcContainer}\n      ports:\n        -`)),
);

returnsVerdict("iam, null statement", () =>
  analyzeIamPolicy(`{"Version":"2012-10-17","Statement":[null]}`),
);
returnsVerdict("iam, null in Action", () =>
  analyzeIamPolicy(
    `{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":[null],"Resource":"*"}]}`,
  ),
);
returnsVerdict("s3-policy, null statement", () =>
  analyzeS3Policy(`{"Version":"2012-10-17","Statement":[null]}`),
);
returnsVerdict("s3-policy, null in Principal AWS", () =>
  analyzeS3Policy(
    `{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":[null]},"Action":"s3:GetObject","Resource":"arn:aws:s3:::b/*"}]}`,
  ),
);
returnsVerdict("iam-evaluate, null statement", () =>
  evaluate([{ kind: "identity", text: `{"Version":"2012-10-17","Statement":[null]}` }], iamReq),
);
returnsVerdict("iam-evaluate, document is JSON null", () =>
  evaluate([{ kind: "identity", text: `null` }], iamReq),
);
returnsVerdict("iam-evaluate, null in a resource policy", () =>
  evaluate([{ kind: "resource", text: `{"Version":"2012-10-17","Statement":[null]}` }], {
    ...iamReq,
    sameAccount: false,
  }),
);

// --- contract 2: no drift ----------------------------------------------------
//
// The dropped entry must not move a number. k8s-resources is the one that
// matters most: coercing a null container to {} instead of dropping it would
// add a container with no requests and no limits, which demotes a Guaranteed
// pod to Burstable and answers the page's headline question wrongly.

console.log("\ncontract 2: dropping a null entry does not change the result");

noDrift(
  "k8s-resources, a null container next to a real one",
  analyzeK8sResources,
  deployment(`        -\n${realContainer}`),
  deployment(realContainer),
);
noDrift(
  "rbac, a null rule next to a real one",
  analyzeRbac,
  rbacBound(ruleWithNullFirst),
  rbacBound(realRule),
);
// k8s-service is deliberately absent here. It was tried, and it is insensitive
// to the choice: a null container, a coerced empty container, a null port entry
// and a coerced empty port entry all produce a result identical to the clean
// input, because a container that names no port contributes nothing to the
// matching either way. An assertion that cannot fail is worse than no
// assertion, because it reads as coverage. Its no-throw check above is real and
// is what guards it.

// --- contract 3: no invention ------------------------------------------------

console.log("\ncontract 3: a null entry neither invents a verdict nor hides one");

// `ingress: []` is the deliberate default-deny pattern and is reported as
// such. `ingress: [- ]` is not that: it is a list with an unusable entry, and
// the API server rejects it outright. Filtering the null out of the rule list
// rather than skipping it inside the loop would collapse the second into the
// first and produce a confident NETPOL_DENY_ALL about a policy that will never
// be admitted.
const nullRuleResult = analyzeNetworkPolicies(netpolNullRule);
check(
  "netpol  a null rule does not read as a deliberate default-deny",
  !nullRuleResult.findings.some((f) => f.id === "NETPOL_DENY_ALL"),
  "NETPOL_DENY_ALL was reported for `ingress: [- ]`",
);

// A null peer is not an absent `from`, which is the allow-from-anywhere case.
const nullPeerResult = analyzeNetworkPolicies(netpolNullPeer);
check(
  "netpol  a null peer is not reported as allow-from-anywhere",
  !nullPeerResult.findings.some((f) => f.id === "NETPOL_ALLOW_ALL_PEERS"),
  "NETPOL_ALLOW_ALL_PEERS was reported for a `from` list holding only a null",
);

// A null subject names nobody, so it must not surface as a subject called
// Unknown that somebody then goes looking for.
const nullSubject = analyzeRbac(rbacBound(realRule, "  -"));
check(
  "rbac    a null subject does not appear as an Unknown subject",
  !JSON.stringify(nullSubject).includes("Unknown"),
  "a subject named Unknown reached the output",
);

// The exception to "drop it quietly". A statement that cannot be read might
// have been the Deny that decides the answer, so iam-evaluate reports it. This
// is the assertion that stops somebody "tidying" it into a silent filter.
const evalNull = evaluate(
  [{ kind: "identity", text: `{"Version":"2012-10-17","Statement":[null]}` }],
  iamReq,
);
check(
  "iam-evaluate  an unreadable statement is reported, not skipped in silence",
  evalNull.errors.some((e) => /could not be evaluated/i.test(e)),
  `errors were: ${JSON.stringify(evalNull.errors)}`,
);
check(
  "iam-evaluate  an unreadable statement does not read as an empty policy",
  !evalNull.errors.some((e) => /has no Statement array/i.test(e)),
  "the policy was reported as having no statements at all",
);

// --- the protobuf analyzers ---------------------------------------------------
//
// Contract 1 only, because these take a .proto and a byte string rather than a
// YAML document, so there is no null-list-entry case to drift on. The reason
// they are here at all is that the pure modules under them have their own
// hostile-input coverage while the three analyzers the PAGES actually call had
// none, and a throw from one of these is what makes the site show "something
// went wrong" instead of a verdict.

const HOSTILE_PROTO = [
  "",
  "   ",
  "message",
  "syntax = \"proto3\";",
  "syntax = \"proto3\"; message M {",
  "syntax = \"proto3\"; message M { }",
  "syntax = \"proto3\"; message M { string a = 19000; }",
  "syntax = \"proto3\"; message M { Nope n = 1; }",
  "syntax = \"proto3\"; enum E { A = 1; }",
  "\u0000",
  "}}}}",
];

const HOSTILE_PAYLOAD = ["", "  ", "zzzz", "08", "ff ff ff", "AAAAACo=", "0a ff ff ff 7f"];
const HOSTILE_DOC = ["", "{", "null", "[]", "{\"a\":1}", "not json at all"];

for (const schema of HOSTILE_PROTO) {
  for (const payload of HOSTILE_PAYLOAD) {
    returnsVerdict(`protobuf-binary  ${JSON.stringify(schema.slice(0, 24))} / ${JSON.stringify(payload)}`, () =>
      analyzeProtobufBinary({ schema, payload, messageName: "", stripWireHeader: "auto" }),
    );
  }
  for (const document of HOSTILE_DOC) {
    returnsVerdict(`protobuf-json  ${JSON.stringify(schema.slice(0, 24))} / ${JSON.stringify(document)}`, () =>
      analyzeProtobufJson({ schema, document, messageName: "" }),
    );
  }
  returnsVerdict(`protobuf-avro  ${JSON.stringify(schema.slice(0, 24))}`, () =>
    analyzeProtobufAvro({ schema, messageName: "" }),
  );
}

// A message name that does not exist must not throw either: the picker can hold
// a stale value after the schema is edited, which is a real sequence on a page.
returnsVerdict("protobuf-binary  a message name that is not in the file", () =>
  analyzeProtobufBinary({
    schema: 'syntax = "proto3"; message M { string a = 1; }',
    payload: "0a 01 78",
    messageName: "NotThere",
    stripWireHeader: "auto",
  }),
);
returnsVerdict("protobuf-avro  a message name that is not in the file", () =>
  analyzeProtobufAvro({ schema: 'syntax = "proto3"; message M { string a = 1; }', messageName: "NotThere" }),
);

// --- result ------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} contract checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
