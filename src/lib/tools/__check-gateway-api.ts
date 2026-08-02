// Harness for the Ingress to Gateway API converter.
//
// Run:
//   npx tsx src/lib/tools/__check-gateway-api.ts
//
// Or every harness at once, which is what the deploy script does:
//   npm run harness
//
// This used to need an esbuild bundle with --define:import.meta.env='{}',
// because importing a value from findings.ts pulls in src/consts.ts, which
// read import.meta.env at module load and died before a single check ran.
// src/consts.ts now reads it with an optional chain, so a plain runner works.
//
// What is asserted, and why each one is here rather than being obvious:
//
//  1. The emitted YAML parses, and parses into the object shapes claimed. A
//     converter whose output js-yaml refuses is worse than no converter.
//  2. Every pathType lands where it should, including ImplementationSpecific,
//     which cannot be mapped and must be reported instead of guessed at.
//  3. The annotations with no equivalent are named. This is the whole product,
//     so it is checked per class rather than by counting findings.
//  4. Five Ingresses give one Gateway. The obvious wrong implementation emits
//     one Gateway per Ingress and looks fine on a single-Ingress input.
//  5. Hostile input returns a verdict. A null list entry is legal YAML and is
//     what a Helm conditional renders when its branch is false.

import { load, loadAll } from "js-yaml";
import { analyzeIngressToGateway, classifyAnnotation } from "./gateway-api";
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

const section = (title: string) => console.log(`\n${title}`);

/** Every document in the formatted output, as parsed objects. */
const docs = (result: AnalysisResult): any[] => {
  const out: any[] = [];
  loadAll(result.formatted ?? "", (doc) => {
    if (doc !== null && doc !== undefined) out.push(doc);
  });
  return out;
};

const ofKind = (result: AnalysisResult, kind: string): any[] =>
  docs(result).filter((d) => d && typeof d === "object" && d.kind === kind);

const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);

const titled = (result: AnalysisResult, id: string) =>
  result.findings.filter((f) => f.id === id);

// --- inputs ------------------------------------------------------------------

const realistic = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
    nginx.ingress.kubernetes.io/auth-url: https://auth.example.com/oauth2/auth
    nginx.ingress.kubernetes.io/auth-signin: https://auth.example.com/oauth2/start
    nginx.ingress.kubernetes.io/proxy-body-size: 50m
    nginx.ingress.kubernetes.io/limit-rps: "10"
    nginx.ingress.kubernetes.io/configuration-snippet: |
      more_set_headers "X-Robots-Tag: noindex";
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - app.example.com
      secretName: web-tls
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service:
                name: api
                port:
                  number: 8080
          - path: /health
            pathType: Exact
            backend:
              service:
                name: web
                port:
                  name: http
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
`;

const fiveIngresses = [1, 2, 3, 4, 5]
  .map(
    (n) => `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: app-${n}
  namespace: prod
spec:
  ingressClassName: nginx
  rules:
    - host: app-${n}.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: app-${n}
                port:
                  number: 80
`,
  )
  .join("---\n");

const crossNamespaceBackend = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: frontend
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /pay
            pathType: Prefix
            backend:
              service:
                name: checkout.payments
                port:
                  number: 8080
`;

const twoNamespacesWithTls = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - app.example.com
      secretName: app-tls
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: admin
  namespace: staging
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - admin.example.com
      secretName: admin-tls
  rules:
    - host: admin.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: admin
                port:
                  number: 80
`;

const canaryPair = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web-stable
                port:
                  number: 80
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web-canary
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "20"
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web-next
                port:
                  number: 80
`;

const hostile: Array<[string, string]> = [
  ["empty", ""],
  ["whitespace only", "   \n\n  \t\n"],
  ["not YAML at all", "{{{ this is not yaml: [ ["],
  ["prose", "please convert my ingress for me"],
  ["a JSON null document", "null"],
  ["a bare list", "- a\n- b\n"],
  [
    "null rules entry",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    -
`,
  ],
  [
    "null paths entry next to a real one",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          -
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`,
  ],
  [
    "null tls entry and null host",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  tls:
    -
    - hosts:
        -
      secretName: web-tls
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`,
  ],
  [
    "rules is a scalar",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web }
spec: { ingressClassName: nginx, rules: nope }
`,
  ],
  [
    "paths is a mapping",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web }
spec:
  rules:
    - host: a.example.com
      http:
        paths: { path: / }
`,
  ],
  [
    "metadata is a string",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: web
spec: {}
`,
  ],
  [
    "annotations hold a list",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target:
      - /
spec: {}
`,
  ],
  [
    "backend is a scalar",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web }
spec:
  rules:
    - host: a.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: nope
`,
  ],
  [
    "spec is null",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web }
spec:
`,
  ],
  [
    "a Service rather than an Ingress",
    `apiVersion: v1
kind: Service
metadata: { name: web }
spec: { ports: [{ port: 80 }] }
`,
  ],
  [
    "an Ingress with a name that is not a DNS label",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: "Web_App!", namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: "*.example.com"
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`,
  ],
  [
    "a path with a YAML-hostile value",
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: "app.example.com"
      http:
        paths:
          - path: "*: yes"
            pathType: ImplementationSpecific
            backend:
              service: { name: "web: svc", port: { name: "http: named" } }
`,
  ],
];

// --- 1: a realistic Ingress converts ----------------------------------------

section("1: a realistic Ingress becomes a valid Gateway plus HTTPRoute");

const main = analyzeIngressToGateway(realistic);

check(
  "the output parses as YAML",
  (() => {
    try {
      docs(main);
      return true;
    } catch (err) {
      return false;
    }
  })(),
  `js-yaml refused the output: ${(() => {
    try {
      docs(main);
      return "";
    } catch (err) {
      return err instanceof Error ? err.message.split("\n")[0] : String(err);
    }
  })()}`,
);

const gateways = ofKind(main, "Gateway");
const routes = ofKind(main, "HTTPRoute");

check("exactly one Gateway", gateways.length === 1, `got ${gateways.length}`);
check(
  "the Gateway is gateway.networking.k8s.io/v1",
  gateways[0]?.apiVersion === "gateway.networking.k8s.io/v1",
  `got ${gateways[0]?.apiVersion}`,
);
check(
  "the Gateway names the class from spec.ingressClassName",
  gateways[0]?.spec?.gatewayClassName === "nginx",
  `got ${gateways[0]?.spec?.gatewayClassName}`,
);
check(
  "the Gateway is in the Ingress's namespace when there is only one",
  gateways[0]?.metadata?.namespace === "prod",
  `got ${gateways[0]?.metadata?.namespace}`,
);

const listeners: any[] = gateways[0]?.spec?.listeners ?? [];
const https = listeners.find((l) => l.protocol === "HTTPS");
check(
  "an HTTPS listener carries the hostname from spec.tls",
  https?.hostname === "app.example.com",
  `got ${JSON.stringify(https?.hostname)}`,
);
check(
  "the TLS Secret became certificateRefs, not a route field",
  https?.tls?.certificateRefs?.[0]?.name === "web-tls" && https?.tls?.mode === "Terminate",
  `got ${JSON.stringify(https?.tls)}`,
);
check(
  "an HTTP listener exists so the redirect has somewhere to live",
  listeners.some((l) => l.protocol === "HTTP" && l.port === 80),
  `listeners were ${JSON.stringify(listeners.map((l) => l.name))}`,
);
check(
  "every listener has a unique name, which the API requires",
  new Set(listeners.map((l) => l.name)).size === listeners.length,
  JSON.stringify(listeners.map((l) => l.name)),
);

const appRoute = routes.find((r) => r.metadata?.name === "web");
check("the Ingress produced an HTTPRoute named after it", !!appRoute);
check(
  "the HTTPRoute carries the host as a hostname",
  appRoute?.spec?.hostnames?.[0] === "app.example.com",
  JSON.stringify(appRoute?.spec?.hostnames),
);
check(
  "the HTTPRoute is pinned to the HTTPS listener with sectionName",
  typeof appRoute?.spec?.parentRefs?.[0]?.sectionName === "string" &&
    appRoute.spec.parentRefs[0].sectionName !== "http",
  JSON.stringify(appRoute?.spec?.parentRefs),
);
check(
  "the HTTPRoute names the Gateway",
  appRoute?.spec?.parentRefs?.[0]?.name === gateways[0]?.metadata?.name,
  JSON.stringify(appRoute?.spec?.parentRefs),
);
check(
  "there is one rule per Ingress path",
  appRoute?.spec?.rules?.length === 3,
  `got ${appRoute?.spec?.rules?.length}`,
);

// --- 2: pathType -------------------------------------------------------------

section("2: pathType maps in all three cases");

const pathTypeInput = (pathType: string, path = "/api") => `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: ${JSON.stringify(path)}
            pathType: ${pathType}
            backend:
              service: { name: web, port: { number: 80 } }
`;

const matchTypeOf = (src: string): string | undefined => {
  const result = analyzeIngressToGateway(src);
  const route = ofKind(result, "HTTPRoute").find((r) => r.metadata?.name === "web");
  return route?.spec?.rules?.[0]?.matches?.[0]?.path?.type;
};

check(
  "Prefix becomes PathPrefix",
  matchTypeOf(pathTypeInput("Prefix")) === "PathPrefix",
  `got ${matchTypeOf(pathTypeInput("Prefix"))}`,
);
check(
  "Exact becomes Exact",
  matchTypeOf(pathTypeInput("Exact")) === "Exact",
  `got ${matchTypeOf(pathTypeInput("Exact"))}`,
);
check(
  "ImplementationSpecific falls back to PathPrefix for a plain path",
  matchTypeOf(pathTypeInput("ImplementationSpecific")) === "PathPrefix",
  `got ${matchTypeOf(pathTypeInput("ImplementationSpecific"))}`,
);
check(
  "ImplementationSpecific is reported as a decision rather than mapped silently",
  ids(analyzeIngressToGateway(pathTypeInput("ImplementationSpecific"))).includes(
    "GW_PATHTYPE_IMPLEMENTATION_SPECIFIC",
  ),
  "no GW_PATHTYPE_IMPLEMENTATION_SPECIFIC finding",
);
check(
  "Prefix and Exact do NOT produce the ImplementationSpecific finding",
  !ids(analyzeIngressToGateway(pathTypeInput("Prefix"))).includes(
    "GW_PATHTYPE_IMPLEMENTATION_SPECIFIC",
  ) &&
    !ids(analyzeIngressToGateway(pathTypeInput("Exact"))).includes(
      "GW_PATHTYPE_IMPLEMENTATION_SPECIFIC",
    ),
  "a clean pathType invented the finding",
);
check(
  "a regex path becomes RegularExpression, not PathPrefix",
  matchTypeOf(pathTypeInput("ImplementationSpecific", "/api/v[0-9]+/x")) ===
    "RegularExpression",
  `got ${matchTypeOf(pathTypeInput("ImplementationSpecific", "/api/v[0-9]+/x"))}`,
);
check(
  "a regex path is reported, with the RE2 versus PCRE difference named",
  (() => {
    const found = titled(
      analyzeIngressToGateway(pathTypeInput("ImplementationSpecific", "/api/v[0-9]+/x")),
      "GW_PATH_REGEX",
    );
    return found.length === 1 && /RE2/.test(found[0].detail);
  })(),
  "GW_PATH_REGEX missing or does not name the engine",
);
check(
  "a missing pathType is reported",
  ids(
    analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            backend:
              service: { name: web, port: { number: 80 } }
`),
  ).includes("GW_PATHTYPE_MISSING"),
  "no GW_PATHTYPE_MISSING finding",
);

// The three cases in the realistic input each landed on the right matcher.
const mainTypes = (appRoute?.spec?.rules ?? []).map(
  (r: any) => r?.matches?.[0]?.path?.type,
);
check(
  "the realistic input's Exact path stayed Exact",
  mainTypes.includes("Exact"),
  JSON.stringify(mainTypes),
);

// --- 3: annotations ----------------------------------------------------------

section("3: annotations are classified, and the silent ones are named");

const noEquivalent = titled(main, "GW_ANNOTATION_NO_EQUIVALENT").map((f) => f.title);

check(
  "auth-url produces a no-equivalent finding",
  noEquivalent.some((t) => t.startsWith("nginx.ingress.kubernetes.io/auth-url ")),
  JSON.stringify(noEquivalent),
);
check(
  "the auth-url finding is critical, because the route ends up open",
  titled(main, "GW_ANNOTATION_NO_EQUIVALENT").some(
    (f) => f.title.includes("/auth-url ") && f.severity === "critical",
  ),
  JSON.stringify(
    titled(main, "GW_ANNOTATION_NO_EQUIVALENT").map((f) => [f.title, f.severity]),
  ),
);
check(
  "auth-signin is reported too, not folded into auth-url",
  noEquivalent.some((t) => t.startsWith("nginx.ingress.kubernetes.io/auth-signin ")),
  JSON.stringify(noEquivalent),
);
check(
  "configuration-snippet produces a no-equivalent finding",
  noEquivalent.some((t) =>
    t.startsWith("nginx.ingress.kubernetes.io/configuration-snippet "),
  ),
  JSON.stringify(noEquivalent),
);
check(
  "proxy-body-size produces a no-equivalent finding",
  noEquivalent.some((t) => t.startsWith("nginx.ingress.kubernetes.io/proxy-body-size ")),
  JSON.stringify(noEquivalent),
);
check(
  "limit-rps needs an extension rather than being called impossible",
  titled(main, "GW_ANNOTATION_NEEDS_EXTENSION").some((f) =>
    f.title.startsWith("nginx.ingress.kubernetes.io/limit-rps "),
  ),
  JSON.stringify(titled(main, "GW_ANNOTATION_NEEDS_EXTENSION").map((f) => f.title)),
);
check(
  "cert-manager moves to the Gateway rather than being lost",
  titled(main, "GW_ANNOTATION_MOVES_TO_GATEWAY").some((f) =>
    f.title.startsWith("cert-manager.io/cluster-issuer "),
  ),
  JSON.stringify(titled(main, "GW_ANNOTATION_MOVES_TO_GATEWAY").map((f) => f.title)),
);
check(
  "the verdict headline names the count of unmappable annotations",
  /no Gateway API equivalent/.test(main.verdict.title) && main.verdict.ok === false,
  `verdict was ${JSON.stringify([main.verdict.ok, main.verdict.title])}`,
);
check(
  "server-snippet is separate from configuration-snippet and also critical",
  classifyAnnotation("nginx.ingress.kubernetes.io/server-snippet")?.klass === "none" &&
    classifyAnnotation("nginx.ingress.kubernetes.io/server-snippet")?.severity ===
      "critical",
  JSON.stringify(classifyAnnotation("nginx.ingress.kubernetes.io/server-snippet")),
);
check(
  "auth-snippet is classified, which is the one people forget exists",
  classifyAnnotation("nginx.ingress.kubernetes.io/auth-snippet")?.klass === "none",
  JSON.stringify(classifyAnnotation("nginx.ingress.kubernetes.io/auth-snippet")),
);
check(
  "whitelist-source-range is critical, not cosmetic",
  classifyAnnotation("nginx.ingress.kubernetes.io/whitelist-source-range")?.severity ===
    "critical",
  JSON.stringify(classifyAnnotation("nginx.ingress.kubernetes.io/whitelist-source-range")),
);
check(
  "an unknown nginx annotation is reported rather than passed over",
  classifyAnnotation("nginx.ingress.kubernetes.io/some-future-thing")?.klass === "none",
  JSON.stringify(classifyAnnotation("nginx.ingress.kubernetes.io/some-future-thing")),
);
check(
  "bookkeeping annotations are not reported at all",
  classifyAnnotation("kubectl.kubernetes.io/last-applied-configuration") === null &&
    classifyAnnotation("meta.helm.sh/release-name") === null &&
    classifyAnnotation("app.kubernetes.io/managed-by") === null,
  "a bookkeeping annotation produced a finding",
);
check(
  "an Ingress with no annotations produces no annotation findings",
  ids(analyzeIngressToGateway(pathTypeInput("Prefix"))).every(
    (id) => !id.startsWith("GW_ANNOTATION_"),
  ),
  JSON.stringify(ids(analyzeIngressToGateway(pathTypeInput("Prefix")))),
);
check(
  "the same annotation on many Ingresses is one finding, not many",
  (() => {
    const two = `${realistic}---\n${realistic.replace("name: web", "name: web2")}`;
    const result = analyzeIngressToGateway(two);
    return (
      titled(result, "GW_ANNOTATION_NO_EQUIVALENT").filter((f) =>
        f.title.includes("/auth-url "),
      ).length === 1
    );
  })(),
  "auth-url was reported more than once for two Ingresses carrying it",
);

// --- 4: rewrite-target becomes a URLRewrite filter --------------------------

section("4: rewrite-target becomes a URLRewrite filter");

const rewriteRule = (appRoute?.spec?.rules ?? []).find((r: any) =>
  (r?.filters ?? []).some((f: any) => f.type === "URLRewrite"),
);

check("some rule carries a URLRewrite filter", !!rewriteRule, "no URLRewrite filter emitted");
check(
  "the filter uses ReplacePrefixMatch",
  rewriteRule?.filters?.[0]?.urlRewrite?.path?.type === "ReplacePrefixMatch",
  JSON.stringify(rewriteRule?.filters?.[0]),
);
check(
  "the rewrite target became replacePrefixMatch: /",
  rewriteRule?.filters?.[0]?.urlRewrite?.path?.replacePrefixMatch === "/",
  JSON.stringify(rewriteRule?.filters?.[0]?.urlRewrite),
);
check(
  "the capture group came off the path match, since match and rewrite are separate now",
  rewriteRule?.matches?.[0]?.path?.value === "/api",
  `got ${JSON.stringify(rewriteRule?.matches?.[0]?.path)}`,
);
// The documented ingress-nginx pattern, a two-group path plus /$2, really is
// equivalent to PathPrefix plus ReplacePrefixMatch: the spec's own table says
// /foo/bar under prefix /foo replaced by / becomes /bar. So no behaviour-change
// finding here, because inventing one is as bad as missing a real difference.
check(
  "the documented /$2 pattern is not reported as a behaviour change",
  !ids(
    analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service: { name: api, port: { number: 80 } }
`),
  ).includes("GW_REWRITE_SEMANTICS"),
  "GW_REWRITE_SEMANTICS fired for a rewrite that is faithful",
);

// A rewrite-target with no capture group is the case that does change: nginx
// sets the URI to exactly that value and throws the rest of the path away.
const lossyRewrite = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service: { name: api, port: { number: 80 } }
`);
check(
  "a rewrite-target with no capture group is reported as a behaviour change",
  ids(lossyRewrite).includes("GW_REWRITE_SEMANTICS"),
  JSON.stringify(ids(lossyRewrite)),
);
check(
  "a capture group in the middle of the replacement is reported too",
  ids(
    analyzeIngressToGateway(
      lossyRewrite === undefined
        ? ""
        : `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /base/$2/x
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service: { name: api, port: { number: 80 } }
`,
    ),
  ).includes("GW_REWRITE_SEMANTICS"),
  "a mid-path capture group was converted without comment",
);
// The CRD's own CEL validation rejects ReplacePrefixMatch unless the rule has
// exactly one PathPrefix match, and rewrite-target applied to every path on the
// Ingress regardless of pathType. So the Exact /health path must not get one.
const exactRule = (appRoute?.spec?.rules ?? []).find(
  (r: any) => r?.matches?.[0]?.path?.type === "Exact",
);
check(
  "an Exact match never gets a ReplacePrefixMatch rewrite, which the CRD rejects",
  !(exactRule?.filters ?? []).some(
    (f: any) => f.urlRewrite?.path?.type === "ReplacePrefixMatch",
  ),
  JSON.stringify(exactRule?.filters),
);
check(
  "and the dropped rewrite is reported rather than silently omitted",
  ids(main).includes("GW_REWRITE_SEMANTICS"),
  JSON.stringify(ids(main)),
);
check(
  "a literal rewrite next to an Exact match becomes ReplaceFullPath, which is legal",
  (() => {
    const result = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /healthz
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /health
            pathType: Exact
            backend:
              service: { name: web, port: { number: 80 } }
`);
    const rule = ofKind(result, "HTTPRoute")[0]?.spec?.rules?.[0];
    return (
      rule?.filters?.[0]?.urlRewrite?.path?.type === "ReplaceFullPath" &&
      rule.filters[0].urlRewrite.path.replaceFullPath === "/healthz"
    );
  })(),
  "a literal rewrite on an Exact match did not become ReplaceFullPath",
);

check(
  "an Ingress with no rewrite-target emits no URLRewrite filter",
  (() => {
    const route = ofKind(analyzeIngressToGateway(pathTypeInput("Prefix")), "HTTPRoute")[0];
    return (route?.spec?.rules ?? []).every((r: any) => r.filters === undefined);
  })(),
  "a filter appeared with no annotation asking for one",
);

// A redirect annotation becomes RequestRedirect, and must carry no backendRefs.
const redirected = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: old
  namespace: prod
  annotations:
    nginx.ingress.kubernetes.io/permanent-redirect: https://new.example.com/home
spec:
  ingressClassName: nginx
  rules:
    - host: old.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`);
const redirectRule = ofKind(redirected, "HTTPRoute")[0]?.spec?.rules?.[0];
check(
  "permanent-redirect becomes a RequestRedirect filter with 301",
  redirectRule?.filters?.[0]?.type === "RequestRedirect" &&
    redirectRule.filters[0].requestRedirect.statusCode === 301 &&
    redirectRule.filters[0].requestRedirect.hostname === "new.example.com",
  JSON.stringify(redirectRule?.filters),
);
check(
  "a RequestRedirect rule carries no backendRefs, which the API forbids",
  redirectRule?.backendRefs === undefined,
  JSON.stringify(redirectRule?.backendRefs),
);

// --- 5: named ports ---------------------------------------------------------

section("5: a named backend port has no HTTPRoute field");

const namedPortRule = (appRoute?.spec?.rules ?? []).find(
  (r: any) => r?.matches?.[0]?.path?.value === "/health",
);
check(
  "port.name is reported as having no equivalent",
  ids(main).includes("GW_BACKEND_PORT_NAME"),
  "no GW_BACKEND_PORT_NAME finding",
);
check(
  "the backendRef has a name",
  namedPortRule?.backendRefs?.[0]?.name === "web",
  JSON.stringify(namedPortRule?.backendRefs),
);
check(
  "no port is invented for it, so the route fails loudly rather than routing to a guess",
  namedPortRule?.backendRefs?.[0]?.port === undefined,
  `got port ${JSON.stringify(namedPortRule?.backendRefs?.[0]?.port)}`,
);
check(
  "a numeric port is carried across as a number",
  (appRoute?.spec?.rules ?? []).some(
    (r: any) => r?.backendRefs?.[0]?.port === 8080,
  ),
  JSON.stringify((appRoute?.spec?.rules ?? []).map((r: any) => r?.backendRefs)),
);

// --- 6: cross-namespace and ReferenceGrant ----------------------------------

section("6: a cross-namespace reference produces a ReferenceGrant");

const crossBackend = analyzeIngressToGateway(crossNamespaceBackend);
check(
  "a dotted service name produces a ReferenceGrant finding",
  ids(crossBackend).includes("GW_REFERENCEGRANT_NEEDED"),
  JSON.stringify(ids(crossBackend)),
);
const backendGrant = ofKind(crossBackend, "ReferenceGrant")[0];
check("a ReferenceGrant object is emitted", !!backendGrant, "no ReferenceGrant in the output");
check(
  "the grant lives in the target namespace, not the referring one",
  backendGrant?.metadata?.namespace === "payments",
  `got ${backendGrant?.metadata?.namespace}`,
);
check(
  "the grant is gateway.networking.k8s.io/v1beta1, which is where ReferenceGrant still is",
  backendGrant?.apiVersion === "gateway.networking.k8s.io/v1beta1",
  `got ${backendGrant?.apiVersion}`,
);
check(
  "the grant is from an HTTPRoute in the referring namespace",
  backendGrant?.spec?.from?.[0]?.kind === "HTTPRoute" &&
    backendGrant.spec.from[0].namespace === "frontend",
  JSON.stringify(backendGrant?.spec?.from),
);
check(
  "the grant is named after what it permits, not after a guess",
  backendGrant?.metadata?.name === "allow-from-httproute",
  `got ${JSON.stringify(backendGrant?.metadata?.name)}`,
);
check(
  "the grant is to the Service by name",
  backendGrant?.spec?.to?.[0]?.kind === "Service" &&
    backendGrant.spec.to[0].name === "checkout",
  JSON.stringify(backendGrant?.spec?.to),
);
check(
  "the backendRef itself carries the namespace",
  ofKind(crossBackend, "HTTPRoute")[0]?.spec?.rules?.[0]?.backendRefs?.[0]?.namespace ===
    "payments",
  JSON.stringify(ofKind(crossBackend, "HTTPRoute")[0]?.spec?.rules?.[0]?.backendRefs),
);

const twoNs = analyzeIngressToGateway(twoNamespacesWithTls);
check(
  "a Gateway serving two namespaces needs a grant for each TLS Secret",
  ofKind(twoNs, "ReferenceGrant").length === 2,
  `got ${ofKind(twoNs, "ReferenceGrant").length}`,
);
check(
  "those grants are from the Gateway, not from a route",
  ofKind(twoNs, "ReferenceGrant").every((g) => g.spec?.from?.[0]?.kind === "Gateway"),
  JSON.stringify(ofKind(twoNs, "ReferenceGrant").map((g) => g.spec?.from)),
);
check(
  "the certificateRef names the Secret's namespace",
  (ofKind(twoNs, "Gateway")[0]?.spec?.listeners ?? [])
    .filter((l: any) => l.protocol === "HTTPS")
    .every((l: any) => typeof l.tls?.certificateRefs?.[0]?.namespace === "string"),
  JSON.stringify(ofKind(twoNs, "Gateway")[0]?.spec?.listeners),
);
check(
  "route attachment across namespaces is reported separately from the grant",
  ids(twoNs).includes("GW_ROUTE_ATTACH_CROSS_NAMESPACE"),
  JSON.stringify(ids(twoNs)),
);
check(
  "allowedRoutes selects the route namespaces rather than defaulting to Same",
  (() => {
    const listener = ofKind(twoNs, "Gateway")[0]?.spec?.listeners?.[0];
    const values = listener?.allowedRoutes?.namespaces?.selector?.matchExpressions?.[0];
    return (
      listener?.allowedRoutes?.namespaces?.from === "Selector" &&
      values?.key === "kubernetes.io/metadata.name" &&
      Array.isArray(values?.values) &&
      values.values.includes("prod") &&
      values.values.includes("staging")
    );
  })(),
  JSON.stringify(ofKind(twoNs, "Gateway")[0]?.spec?.listeners?.[0]?.allowedRoutes),
);
check(
  "a single-namespace input needs no ReferenceGrant at all",
  ofKind(main, "ReferenceGrant").length === 0 &&
    !ids(main).includes("GW_REFERENCEGRANT_NEEDED"),
  "a grant was invented for a same-namespace conversion",
);
check(
  "a single-namespace input keeps allowedRoutes at Same",
  (ofKind(main, "Gateway")[0]?.spec?.listeners ?? []).every(
    (l: any) => l.allowedRoutes?.namespaces?.from === "Same",
  ),
  JSON.stringify(ofKind(main, "Gateway")[0]?.spec?.listeners?.[0]?.allowedRoutes),
);

// --- 7: one Gateway, many routes --------------------------------------------

section("7: five Ingresses give one Gateway and five HTTPRoutes");

const five = analyzeIngressToGateway(fiveIngresses);
check(
  "one Gateway",
  ofKind(five, "Gateway").length === 1,
  `got ${ofKind(five, "Gateway").length}`,
);
check(
  "five HTTPRoutes",
  ofKind(five, "HTTPRoute").length === 5,
  `got ${ofKind(five, "HTTPRoute").length}`,
);
check(
  "each route keeps its own hostname",
  new Set(ofKind(five, "HTTPRoute").flatMap((r) => r.spec?.hostnames ?? [])).size === 5,
  JSON.stringify(ofKind(five, "HTTPRoute").map((r) => r.spec?.hostnames)),
);
check(
  "the route names are unique, or kubectl apply would overwrite",
  new Set(ofKind(five, "HTTPRoute").map((r) => r.metadata?.name)).size === 5,
  JSON.stringify(ofKind(five, "HTTPRoute").map((r) => r.metadata?.name)),
);

// Two classes are two controllers, so they cannot share a Gateway.
const twoClasses = analyzeIngressToGateway(
  fiveIngresses.replace("ingressClassName: nginx\n  rules:\n    - host: app-5", "ingressClassName: traefik\n  rules:\n    - host: app-5"),
);
check(
  "two Ingress classes give two Gateways",
  ofKind(twoClasses, "Gateway").length === 2,
  `got ${ofKind(twoClasses, "Gateway").length}`,
);
check(
  "and the split is reported",
  ids(twoClasses).includes("GW_MULTIPLE_CLASSES"),
  JSON.stringify(ids(twoClasses)),
);

// An Ingress with two hosts cannot be one HTTPRoute: hostnames is route-level.
const twoHosts = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: a.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: a, port: { number: 80 } }
    - host: b.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: b, port: { number: 80 } }
`);
check(
  "one Ingress with two hosts becomes two HTTPRoutes",
  ofKind(twoHosts, "HTTPRoute").length === 2,
  `got ${ofKind(twoHosts, "HTTPRoute").length}`,
);
check(
  "each of those routes carries exactly one hostname",
  ofKind(twoHosts, "HTTPRoute").every((r) => r.spec?.hostnames?.length === 1),
  JSON.stringify(ofKind(twoHosts, "HTTPRoute").map((r) => r.spec?.hostnames)),
);

// --- 8: host collisions and precedence --------------------------------------

section("8: shared hosts and duplicate paths");

const sharedHost = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: a, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: a, port: { number: 80 } }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: b, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service: { name: b, port: { number: 80 } }
`);
check(
  "a host split across two Ingresses is reported",
  ids(sharedHost).includes("GW_HOST_SHARED"),
  JSON.stringify(ids(sharedHost)),
);
check(
  "and the precedence rule is spelled out rather than hinted at",
  titled(sharedHost, "GW_HOST_SHARED").some((f) => /creationTimestamp/.test(f.detail)),
  JSON.stringify(titled(sharedHost, "GW_HOST_SHARED").map((f) => f.detail)),
);
check(
  "a non-colliding split does not raise the path conflict",
  !ids(sharedHost).includes("GW_PATH_CONFLICT"),
  "GW_PATH_CONFLICT fired for two different paths on one host",
);

const duplicatePath = analyzeIngressToGateway(
  sharedHost === undefined ? "" : `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: a, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: a, port: { number: 80 } }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: b, namespace: prod }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: b, port: { number: 80 } }
`,
);
check(
  "the same host and path claimed twice is a high finding",
  titled(duplicatePath, "GW_PATH_CONFLICT").some((f) => f.severity === "high"),
  JSON.stringify(ids(duplicatePath)),
);

// --- 9: canary --------------------------------------------------------------

section("9: canary Ingresses merge into weighted backendRefs");

const canary = analyzeIngressToGateway(canaryPair);
const canaryRoutes = ofKind(canary, "HTTPRoute");
check(
  "the canary Ingress does not become a second HTTPRoute",
  canaryRoutes.length === 1,
  JSON.stringify(canaryRoutes.map((r) => r.metadata?.name)),
);
const canaryRefs = canaryRoutes[0]?.spec?.rules?.[0]?.backendRefs ?? [];
check(
  "the primary rule now has two backendRefs",
  canaryRefs.length === 2,
  JSON.stringify(canaryRefs),
);
check(
  "the weights are 80 and 20",
  canaryRefs.find((b: any) => b.name === "web-stable")?.weight === 80 &&
    canaryRefs.find((b: any) => b.name === "web-next")?.weight === 20,
  JSON.stringify(canaryRefs),
);
check(
  "the merge is reported",
  ids(canary).includes("GW_CANARY_MERGED"),
  JSON.stringify(ids(canary)),
);
check(
  "a canary with no primary in the input is reported as orphaned",
  ids(
    analyzeIngressToGateway(canaryPair.split("---")[1] ?? ""),
  ).includes("GW_CANARY_ORPHAN"),
  JSON.stringify(ids(analyzeIngressToGateway(canaryPair.split("---")[1] ?? ""))),
);

// --- 10: ssl-redirect and defaultBackend ------------------------------------

section("10: the redirect that was a default, and defaultBackend");

check(
  "a TLS Ingress gets a redirect HTTPRoute even with no ssl-redirect annotation",
  ofKind(main, "HTTPRoute").some((r) =>
    (r.spec?.rules ?? []).some((rule: any) =>
      (rule.filters ?? []).some(
        (f: any) => f.type === "RequestRedirect" && f.requestRedirect?.scheme === "https",
      ),
    ),
  ),
  "no HTTPS redirect route emitted for a TLS Ingress",
);
check(
  "and the missing default is reported",
  ids(main).includes("GW_SSL_REDIRECT_DEFAULT"),
  JSON.stringify(ids(main)),
);
check(
  "the redirect route is pinned to the HTTP listener",
  ofKind(main, "HTTPRoute")
    .filter((r) => /redirect/.test(r.metadata?.name ?? ""))
    .every((r) => r.spec?.parentRefs?.[0]?.sectionName === "http"),
  JSON.stringify(
    ofKind(main, "HTTPRoute")
      .filter((r) => /redirect/.test(r.metadata?.name ?? ""))
      .map((r) => r.spec?.parentRefs),
  ),
);
check(
  "ssl-redirect: false means no redirect route",
  !ofKind(
    analyzeIngressToGateway(
      realistic.replace(
        "nginx.ingress.kubernetes.io/rewrite-target: /$2",
        'nginx.ingress.kubernetes.io/ssl-redirect: "false"',
      ),
    ),
    "HTTPRoute",
  ).some((r) => /redirect/.test(r.metadata?.name ?? "")),
  "a redirect route was emitted despite ssl-redirect: false",
);
check(
  "a plain HTTP Ingress gets no redirect route",
  !ofKind(analyzeIngressToGateway(pathTypeInput("Prefix")), "HTTPRoute").some((r) =>
    /redirect/.test(r.metadata?.name ?? ""),
  ),
  "a redirect appeared with no TLS to redirect to",
);

const withDefault = analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  ingressClassName: nginx
  defaultBackend:
    service: { name: fallback, port: { number: 80 } }
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service: { name: api, port: { number: 80 } }
`);
check(
  "defaultBackend is reported as a choice rather than a mapping",
  ids(withDefault).includes("GW_DEFAULT_BACKEND"),
  JSON.stringify(ids(withDefault)),
);
check(
  "it became a PathPrefix / rule pointing at the fallback",
  (() => {
    const rules = ofKind(withDefault, "HTTPRoute")[0]?.spec?.rules ?? [];
    const fallback = rules.find(
      (r: any) => r?.backendRefs?.[0]?.name === "fallback",
    );
    return (
      fallback?.matches?.[0]?.path?.type === "PathPrefix" &&
      fallback.matches[0].path.value === "/"
    );
  })(),
  JSON.stringify(ofKind(withDefault, "HTTPRoute")[0]?.spec?.rules),
);

// --- 11: GatewayClass -------------------------------------------------------

section("11: the GatewayClass note");

check(
  "the GatewayClass is commented out rather than emitted as an object",
  ofKind(main, "GatewayClass").length === 0 &&
    /# kind: GatewayClass/.test(main.formatted ?? ""),
  "GatewayClass was emitted as a live object, or not mentioned at all",
);
check(
  "the two-object split is explained",
  ids(main).includes("GW_GATEWAYCLASS_IS_SEPARATE"),
  JSON.stringify(ids(main)),
);
check(
  "an Ingress naming no class is reported, because there is no default GatewayClass",
  ids(
    analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`),
  ).includes("GW_NO_INGRESS_CLASS"),
  "no GW_NO_INGRESS_CLASS finding",
);
check(
  "the deprecated class annotation is picked up as the class",
  ofKind(
    analyzeIngressToGateway(`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: prod
  annotations:
    kubernetes.io/ingress.class: "nginx"
spec:
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
`),
    "Gateway",
  )[0]?.spec?.gatewayClassName === "nginx",
  "the annotation was not read as the class",
);

// --- 12: hostile input ------------------------------------------------------

section("12: hostile input returns a verdict rather than throwing");

for (const [label, src] of hostile) {
  let result: AnalysisResult | null = null;
  let threw = "";
  try {
    result = analyzeIngressToGateway(src);
  } catch (err) {
    threw = err instanceof Error ? err.message.split("\n")[0] : String(err);
  }
  check(
    `returns a verdict  ${label}`,
    threw === "" &&
      !!result &&
      !!result.verdict &&
      typeof result.verdict.ok === "boolean" &&
      typeof result.verdict.title === "string" &&
      result.verdict.title !== "",
    threw === "" ? "returned without a usable verdict" : `threw ${threw}`,
  );

  // Whatever it produced has to be YAML, or the copy button hands over
  // something kubectl refuses.
  if (result?.formatted) {
    let parseError = "";
    try {
      loadAll(result.formatted, () => {});
    } catch (err) {
      parseError = err instanceof Error ? err.message.split("\n")[0] : String(err);
    }
    check(
      `output parses      ${label}`,
      parseError === "",
      `js-yaml refused the output: ${parseError}`,
    );
  }
}

// A null entry must not invent a route or a finding out of nothing.
const nullPaths = analyzeIngressToGateway(hostile[7][1]);
check(
  "a null paths entry next to a real one gives exactly one rule",
  ofKind(nullPaths, "HTTPRoute")[0]?.spec?.rules?.length === 1,
  JSON.stringify(ofKind(nullPaths, "HTTPRoute")[0]?.spec?.rules),
);
check(
  "a null paths entry does not read as a missing pathType",
  !ids(nullPaths).includes("GW_PATHTYPE_MISSING"),
  "GW_PATHTYPE_MISSING was invented for a null list entry",
);

const nullTls = analyzeIngressToGateway(hostile[8][1]);
check(
  "a null tls entry and a null host still produce the HTTPS listener",
  (ofKind(nullTls, "Gateway")[0]?.spec?.listeners ?? []).some(
    (l: any) => l.protocol === "HTTPS" && l.tls?.certificateRefs?.[0]?.name === "web-tls",
  ),
  JSON.stringify(ofKind(nullTls, "Gateway")[0]?.spec?.listeners),
);
check(
  "a null host inside tls.hosts does not become a listener hostname",
  (ofKind(nullTls, "Gateway")[0]?.spec?.listeners ?? []).every(
    (l: any) => l.hostname === undefined || typeof l.hostname === "string",
  ),
  JSON.stringify(ofKind(nullTls, "Gateway")[0]?.spec?.listeners),
);

// A YAML-hostile path and Service name must come back out as the same strings.
const hostileScalars = analyzeIngressToGateway(hostile[hostile.length - 1][1]);
// A leading slash is added, because PathPrefix and Exact values must start with
// one. The point of the check is that the ': ' and the '*' come back as text
// rather than as a mapping or a YAML alias.
check(
  "a path containing ': ' and a leading * survives the round trip",
  ofKind(hostileScalars, "HTTPRoute")[0]?.spec?.rules?.[0]?.matches?.[0]?.path?.value ===
    "/*: yes",
  JSON.stringify(ofKind(hostileScalars, "HTTPRoute")[0]?.spec?.rules?.[0]?.matches),
);
check(
  "a Service name containing ': ' survives the round trip",
  ofKind(hostileScalars, "HTTPRoute")[0]?.spec?.rules?.[0]?.backendRefs?.[0]?.name ===
    "web: svc",
  JSON.stringify(ofKind(hostileScalars, "HTTPRoute")[0]?.spec?.rules?.[0]?.backendRefs),
);

// An object name that is not a DNS label has to be fixed, or the manifest is
// rejected on apply for a reason that has nothing to do with routing.
const badName = analyzeIngressToGateway(hostile[hostile.length - 2][1]);
check(
  "an Ingress name that is not a DNS label becomes one",
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(
    ofKind(badName, "HTTPRoute")[0]?.metadata?.name ?? "",
  ),
  `got ${JSON.stringify(ofKind(badName, "HTTPRoute")[0]?.metadata?.name)}`,
);
check(
  "a wildcard host is carried across quoted, not as a YAML alias",
  ofKind(badName, "HTTPRoute")[0]?.spec?.hostnames?.[0] === "*.example.com",
  JSON.stringify(ofKind(badName, "HTTPRoute")[0]?.spec?.hostnames),
);
check(
  "a listener name derived from a wildcard host is still a valid DNS label",
  (ofKind(badName, "Gateway")[0]?.spec?.listeners ?? []).every((l: any) =>
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l.name),
  ),
  JSON.stringify(ofKind(badName, "Gateway")[0]?.spec?.listeners?.map((l: any) => l.name)),
);

// --- 13: house style --------------------------------------------------------

section("13: no dashes of the forbidden kind anywhere in the output");

const allText = [
  main.verdict.title,
  main.verdict.detail,
  main.formatted ?? "",
  main.formattedNote ?? "",
  ...main.findings.flatMap((f) => [f.title, f.detail, f.fix, f.resource, f.evidence ?? ""]),
  ...analyzeIngressToGateway(twoNamespacesWithTls).findings.flatMap((f) => [
    f.title,
    f.detail,
    f.fix,
  ]),
].join("\n");

check(
  "no em dash, en dash or HTML entity for either",
  !/[–—]|&mdash;|&ndash;/.test(allText),
  `found ${JSON.stringify(allText.match(/[–—]|&mdash;|&ndash;/g))}`,
);
check(
  "no space before a comma",
  !/ ,/.test(allText),
  `found ${JSON.stringify(allText.match(/.{20} ,.{20}/g))}`,
);
check(
  "every finding has a non-empty fix",
  main.findings.every((f) => f.fix.trim() !== ""),
  JSON.stringify(main.findings.filter((f) => f.fix.trim() === "").map((f) => f.id)),
);
check(
  "every finding has a resource it is about",
  main.findings.every((f) => f.resource.trim() !== ""),
  JSON.stringify(main.findings.filter((f) => f.resource.trim() === "").map((f) => f.id)),
);

// A last sanity check that the whole output is one apply-able stream rather
// than documents that happen to parse individually.
check(
  "the formatted output is a single multi-document stream",
  (() => {
    const parsed: unknown[] = [];
    loadAll(main.formatted ?? "", (d) => parsed.push(d));
    return parsed.filter((d) => d !== null && d !== undefined).length === docs(main).length;
  })(),
  "document count disagreed between passes",
);
check(
  "the formatted panel does not offer to replace the input",
  main.formattedApply === false,
  `formattedApply was ${main.formattedApply}`,
);
check(
  "load() on the first document alone still works, so the leading comments are safe",
  (() => {
    try {
      const first = (main.formatted ?? "").split("\n---\n")[0];
      const value = load(first);
      return !!value && typeof value === "object" && (value as any).kind === "Gateway";
    } catch {
      return false;
    }
  })(),
  "the commented GatewayClass block broke the first document",
);

// --- result -----------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} gateway-api checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
