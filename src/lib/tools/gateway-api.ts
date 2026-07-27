// Ingress to Gateway API.
//
// The routing half of this migration is mechanical: a host becomes a
// `hostnames` entry, a path becomes a path match, a backend becomes a
// `backendRef`. Nobody needs a tool for that half.
//
// The half that breaks is the annotations. An Ingress carries almost all of
// its real behaviour in `nginx.ingress.kubernetes.io/*` (or Traefik, or
// HAProxy, or ALB) keys, and the API server never validated any of them. After
// the migration the ones with no Gateway API equivalent do not error, do not
// warn and do not appear in any status: the HTTPRoute applies cleanly, gets
// `Accepted: True`, and the external auth, the rate limit, the IP allowlist or
// the nginx snippet is simply gone. That is the failure this page exists to
// catch, so every annotation is classified and the ones with no equivalent are
// named rather than dropped.
//
// The other five traps, all of which produce an object that applies and then
// behaves differently:
//
//  - **ingress-nginx redirects HTTP to HTTPS on its own.** `ssl-redirect`
//    defaults to true the moment `spec.tls` covers the host. Gateway API has no
//    such default, so an app that was HTTPS-only starts answering in plain text
//    on port 80. The redirect has to be an explicit HTTPRoute.
//  - **A route with no `sectionName` attaches to every compatible listener.**
//    Including the HTTP one. That is the other way the same app ends up served
//    unencrypted next to its own redirect.
//  - **`backendRefs[].port` is a number and only a number.** Ingress has
//    `service.port.name`; `BackendObjectReference` has no port name field at
//    all, so a named port has to be resolved against the Service by hand.
//  - **Cross-namespace references need a ReferenceGrant in the *target*
//    namespace.** Consolidating many Ingresses onto one Gateway moves the
//    Gateway away from the TLS Secrets, and a `certificateRefs` entry pointing
//    into another namespace is rejected with `ResolvedRefs: False` rather than
//    failing to apply.
//  - **`ImplementationSpecific` cannot be translated.** It means whatever the
//    controller decided, which is a fact about a binary and not about the
//    manifest, so it is reported as a decision rather than guessed at.
//
// Route-to-Gateway attachment across namespaces is deliberately *not* reported
// as a ReferenceGrant case. That one is governed by the listener's
// `allowedRoutes.namespaces`, and conflating the two sends people to write a
// grant that changes nothing.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { yamlScalar } from "./spec-form";
import { parseYaml } from "./yaml-lint";

// --- reading the input -------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The entries of a list that are actually objects.
 *
 * A bare `- ` is legal YAML and parses to null, and it is what a Helm
 * conditional renders when its branch is false, so it arrives here from real
 * charts. `rules`, `paths`, `tls` and `hosts` all need this: guarding the list
 * with Array.isArray and then reading fields off the elements is the bug that
 * turns a missing answer into "something went wrong while checking that input".
 */
const records = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const strList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v !== "")
    : [];

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

/** Newlines inside a value would end a YAML comment early. */
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ");

const dnsLabel = (raw: string, fallback: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/\*/g, "wildcard")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return cleaned === "" ? fallback : cleaned;
};

export interface IngressBackend {
  service: string;
  /** Only ever set by the dotted-name case below. Ingress has no such field. */
  namespace?: string;
  portNumber?: number;
  portName?: string;
  /** `backend.resource`, which is an object reference rather than a Service. */
  resource?: { apiGroup: string; kind: string; name: string };
}

export interface IngressPath {
  path: string;
  /** Absent is a real state: the field is required in v1 and people omit it. */
  pathType?: string;
  backend?: IngressBackend;
}

export interface IngressHostRule {
  host: string;
  paths: IngressPath[];
}

export interface IngressObject {
  name: string;
  namespace: string;
  apiVersion: string;
  className: string;
  classFromAnnotation: boolean;
  annotations: Array<[string, string]>;
  annotationMap: Record<string, string>;
  rules: IngressHostRule[];
  tls: Array<{ hosts: string[]; secretName: string }>;
  defaultBackend?: IngressBackend;
  /** Annotation values that were not strings, which the API server rejects. */
  nonStringAnnotations: string[];
}

/**
 * A Service name is a DNS-1035 label and cannot contain a dot, so
 * `name: api.payments` is not a valid Ingress backend and never routed
 * anywhere. It is written anyway, because it looks like the DNS name that
 * works from inside a pod. Gateway API can express exactly what was meant, so
 * the dotted form is read as service plus namespace rather than rejected.
 */
const splitDottedService = (raw: string): { service: string; namespace?: string } => {
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return { service: raw };
  return { service: raw.slice(0, dot), namespace: raw.slice(dot + 1).split(".")[0] };
};

const readBackend = (value: unknown): IngressBackend | undefined => {
  if (!isRecord(value)) return undefined;

  const resource = isRecord(value.resource) ? value.resource : undefined;
  if (resource) {
    return {
      service: "",
      resource: {
        apiGroup: str(resource.apiGroup),
        kind: str(resource.kind, "Resource"),
        name: str(resource.name),
      },
    };
  }

  const service = isRecord(value.service) ? value.service : undefined;
  if (!service) return undefined;

  const rawName = str(service.name);
  if (rawName === "") return undefined;
  const { service: name, namespace } = splitDottedService(rawName);

  const port = isRecord(service.port) ? service.port : undefined;
  const number =
    typeof port?.number === "number" && Number.isInteger(port.number)
      ? port.number
      : undefined;
  const portName = str(port?.name) || undefined;

  return { service: name, namespace, portNumber: number, portName };
};

export const readIngresses = (
  documents: unknown[],
): { ingresses: IngressObject[]; otherKinds: string[] } => {
  const ingresses: IngressObject[] = [];
  const otherKinds: string[] = [];

  for (const doc of documents) {
    if (!isRecord(doc)) continue;
    const kind = str(doc.kind);
    if (kind !== "Ingress") {
      if (kind !== "") otherKinds.push(kind);
      continue;
    }

    const metadata = isRecord(doc.metadata) ? doc.metadata : {};
    const spec = isRecord(doc.spec) ? doc.spec : {};

    const rawAnnotations = isRecord(metadata.annotations) ? metadata.annotations : {};
    const annotations: Array<[string, string]> = [];
    const annotationMap: Record<string, string> = {};
    const nonStringAnnotations: string[] = [];
    for (const [key, value] of Object.entries(rawAnnotations)) {
      if (typeof value === "string") {
        annotations.push([key, value]);
        annotationMap[key] = value;
        continue;
      }
      // `canary-weight: 20` with no quotes is common in pasted snippets and is
      // rejected by the API server, because annotations are map[string]string.
      // Coerce it so the conversion still runs, and report it separately.
      if (typeof value === "number" || typeof value === "boolean") {
        nonStringAnnotations.push(key);
        annotations.push([key, String(value)]);
        annotationMap[key] = String(value);
      }
    }

    const classAnnotation = annotationMap["kubernetes.io/ingress.class"] ?? "";
    const classField = str(spec.ingressClassName);

    const rules: IngressHostRule[] = records(spec.rules).map((rule) => {
      const http = isRecord(rule.http) ? rule.http : {};
      return {
        host: str(rule.host),
        paths: records(http.paths).map((entry) => ({
          path: str(entry.path),
          pathType: typeof entry.pathType === "string" ? entry.pathType : undefined,
          backend: readBackend(entry.backend),
        })),
      };
    });

    ingresses.push({
      name: str(metadata.name, "unnamed"),
      namespace: str(metadata.namespace, "default"),
      apiVersion: str(doc.apiVersion, "networking.k8s.io/v1"),
      className: classField !== "" ? classField : classAnnotation,
      classFromAnnotation: classField === "" && classAnnotation !== "",
      annotations,
      annotationMap,
      rules,
      tls: records(spec.tls).map((entry) => ({
        hosts: strList(entry.hosts),
        secretName: str(entry.secretName),
      })),
      defaultBackend: readBackend(spec.defaultBackend ?? spec.backend),
      nonStringAnnotations,
    });
  }

  return { ingresses, otherKinds };
};

// --- the annotation table ----------------------------------------------------

/**
 * What happens to an annotation on the way to Gateway API.
 *
 * `direct`    the core API expresses it, and this tool emits it
 * `extension` only an implementation-specific policy or an experimental
 *             channel resource expresses it, so it survives the migration only
 *             if the new controller happens to offer one
 * `none`      nothing expresses it. The manifest applies and the behaviour is
 *             gone. This is the class the page exists for.
 * `gateway`   it is not route behaviour at all: it configures the load
 *             balancer, so it moves onto the Gateway object or off Kubernetes
 */
export type AnnotationClass = "direct" | "extension" | "none" | "gateway";

export interface AnnotationRule {
  /** Matched against the part of the key after the controller prefix. */
  key: RegExp;
  klass: AnnotationClass;
  severity: Severity;
  /** Completes "<key> ...". */
  title: string;
  detail: string;
  fix: string;
}

const NGINX_RULES: AnnotationRule[] = [
  {
    key: /^rewrite-target$/,
    klass: "direct",
    severity: "info",
    title: "becomes a URLRewrite filter",
    detail:
      "ReplacePrefixMatch is the closest equivalent and it is not the same operation. ingress-nginx rewrites the URI to exactly the annotation's value, so anything not captured by a group in the path is discarded. ReplacePrefixMatch swaps only the part of the path that the PathPrefix match consumed and keeps the rest, which is what most people believed the annotation did.",
    fix: "Check a request with a long path against both. If the annotation had no capture group, the old behaviour sent every request to one place and the new one does not.",
  },
  {
    key: /^app-root$/,
    klass: "direct",
    severity: "info",
    title: "becomes a RequestRedirect filter on the root path",
    detail:
      "app-root redirects a request for / to the given path. A rule matching Exact / with a RequestRedirect filter and ReplaceFullPath does the same thing, and unlike the annotation it is visible in the route.",
    fix: "Nothing to change. Note that the emitted status code is 302, which is what ingress-nginx sends.",
  },
  {
    key: /^(permanent|temporal)-redirect$/,
    klass: "direct",
    severity: "info",
    title: "becomes a RequestRedirect filter",
    detail:
      "A rule carrying RequestRedirect must have no backendRefs: the API rejects the combination, so the redirect is emitted as its own rule.",
    fix: "Nothing to change.",
  },
  {
    key: /^permanent-redirect-code$/,
    klass: "extension",
    severity: "medium",
    title: "may not survive: core Gateway API allows 301 and 302 only",
    detail:
      "RequestRedirect.statusCode is an enum with exactly two members in the standard channel. 307 and 308, which are the ones that preserve the request method on a POST, are not in it.",
    fix: "If the code mattered, and with a POST it does, check whether your implementation extends the enum before you cut over.",
  },
  {
    key: /^(force-)?ssl-redirect$/,
    klass: "direct",
    severity: "high",
    title: "has no equivalent default, so the redirect must become a route",
    detail:
      "ingress-nginx sets ssl-redirect to true on its own as soon as spec.tls covers the host, so most Ingresses redirect HTTP to HTTPS without anybody writing the annotation. Gateway API has no such default. Without an explicit redirect route the app answers in plain text on port 80.",
    fix: "A redirect HTTPRoute pinned to the HTTP listener is emitted below. Keep it, or delete the HTTP listener entirely if nothing should reach port 80.",
  },
  {
    key: /^canary$|^canary-weight(-total)?$|^canary-by-header(-value|-pattern)?$/,
    klass: "direct",
    severity: "info",
    title: "becomes weighted backendRefs on the primary route",
    detail:
      "A canary Ingress is a second object shadowing the first. Gateway API has no shadowing: the split is one rule with two backendRefs and a weight each, which is why the canary Ingress disappears rather than becoming its own HTTPRoute. Weights are relative rather than percentages, so 80 and 20 is the same split as 8 and 2.",
    fix: "Check the merged rule below. A backendRef with weight 0 stays a valid reference and receives nothing, which is the safe way to park a canary.",
  },
  {
    key: /^canary-by-cookie$/,
    klass: "extension",
    severity: "medium",
    title: "has no core equivalent: HTTPRoute cannot match on a cookie",
    detail:
      "HTTPRouteMatch offers path, method, headers and query parameters. There is no cookie match type. Matching the raw Cookie header needs a RegularExpression header match, and RegularExpression support is implementation-specific.",
    fix: "Use canary-by-header if you control the client, or check whether your implementation supports RegularExpression header matches before relying on it.",
  },
  {
    key: /^server-alias$/,
    klass: "direct",
    severity: "info",
    title: "becomes extra hostnames on the HTTPRoute",
    detail:
      "The alias also has to intersect a listener hostname. A route whose hostnames match no listener is not rejected: it reports Accepted: False with reason NoMatchingListenerHostname and quietly serves nothing.",
    fix: "Add a listener for the alias, with its own certificate if it is served over HTTPS. A certificate for the primary host does not cover the alias.",
  },
  {
    key: /^upstream-vhost$/,
    klass: "direct",
    severity: "info",
    title: "becomes URLRewrite.hostname",
    detail:
      "It rewrites the Host header sent to the backend. URLRewrite carries hostname and path in one filter, so it combines with a path rewrite.",
    fix: "Nothing to change.",
  },
  {
    key: /^x-forwarded-prefix$/,
    klass: "direct",
    severity: "info",
    title: "becomes a RequestHeaderModifier filter",
    detail:
      "The header is what lets an application behind a stripped prefix build correct absolute URLs, so it usually travels with a rewrite and is usually the thing forgotten when the rewrite is reworked.",
    fix: "Nothing to change.",
  },
  {
    key: /^proxy-(read|send)-timeout$/,
    klass: "direct",
    severity: "info",
    title: "becomes rule timeouts.backendRequest",
    detail:
      "HTTPRoute timeouts are Extended support, so a conformant implementation may not have them. The value is a Gateway API Duration (30s, 1m), not the bare seconds nginx takes, and timeouts.request must be at least timeouts.backendRequest when both are set.",
    fix: "Confirm your implementation reports support for HTTPRouteTimeouts. Without it the field is accepted and ignored.",
  },
  {
    key: /^proxy-connect-timeout$/,
    klass: "extension",
    severity: "medium",
    title: "has no separate connect timeout in Gateway API",
    detail:
      "timeouts.backendRequest covers the whole backend request including the connection. There is no field that bounds the connect phase alone.",
    fix: "Fold it into backendRequest, or use the implementation's own backend policy if it has one.",
  },
  {
    key: /^proxy-body-size$/,
    klass: "none",
    severity: "high",
    title: "has no equivalent: request body size is unbounded by the route",
    detail:
      "There is no core field for a maximum body size and no standard policy for it. The old limit was often the only thing stopping a large upload from reaching an application that cannot handle one, and after the migration nothing rejects it at the edge.",
    fix: "Set the limit in the implementation's own configuration (the NGINX Gateway Fabric ClientSettingsPolicy, an Envoy filter, and so on), or enforce it in the application.",
  },
  {
    key: /^proxy-buffer|^proxy-request-buffering$|^client-body-buffer-size$|^proxy-max-temp-file-size$/,
    klass: "none",
    severity: "medium",
    title: "has no equivalent: buffering is not part of the route API",
    detail:
      "Buffering behaviour belongs to the data plane. Turning buffering off is how streaming and server-sent-event endpoints are made to work on ingress-nginx, so this one has a visible symptom: responses arrive in one lump at the end.",
    fix: "Find the equivalent knob in the new data plane before cutting over any streaming endpoint.",
  },
  {
    key: /^auth-(url|signin|signin-redirect-param|method|response-headers|request-redirect|cache-key|cache-duration|always-set-cookie|proxy-set-headers|keepalive.*|snippet)$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: external authentication is gone",
    detail:
      "auth-url is the forward-auth subrequest that ingress-nginx makes before every request, and it is how oauth2-proxy, Pomerium and most homegrown SSO sit in front of an application. Gateway API has no external auth filter in the standard channel. The HTTPRoute applies, reports Accepted: True, and the route is open.",
    fix: "Do not cut this route over until the replacement is in place. Options are the implementation's own ext_authz policy, an authenticating proxy in the request path as a backend, or holding this route on the Ingress until GEP-1494 lands.",
  },
  {
    key: /^auth-(type|secret|secret-type|realm)$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: HTTP basic auth is gone",
    detail:
      "auth-type: basic against a Secret of htpasswd entries is the usual way an internal tool gets a password. There is no basic auth filter in Gateway API, so after the migration the tool answers to anyone who can reach the Gateway.",
    fix: "Put the check in front of the workload, or keep this route on the Ingress until the replacement exists.",
  },
  {
    key: /^(configuration|server|location|stream|modsecurity)-snippet$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: raw nginx config cannot be translated",
    detail:
      "A snippet is arbitrary nginx configuration and can contain anything: an auth_request, a deny, a header, a rate limit, a rewrite. This tool cannot tell which, and neither can Gateway API. Whatever it did stops happening.",
    fix: "Read the snippet and decide case by case. Most snippets turn out to be one filter that does have an equivalent, plus one thing that does not.",
  },
  {
    key: /^enable-modsecurity$|^enable-owasp-core-rules$|^modsecurity-/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: the WAF is gone",
    detail:
      "ModSecurity runs in the ingress-nginx data plane. Nothing in Gateway API describes a WAF, and the new data plane is a different process that is not running one.",
    fix: "Move the WAF to a layer that survives the migration: a cloud WAF in front of the Gateway, or the implementation's own policy.",
  },
  {
    key: /^(whitelist|denylist)-source-range$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: the IP allowlist is gone",
    detail:
      "This is frequently the only access control on an admin path or a metrics endpoint. There is no core CIDR match and no standard policy for one, so after the migration the path is reachable from wherever the Gateway is reachable from.",
    fix: "Reproduce it in the implementation's own policy, in the cloud load balancer in front of the Gateway, or with a second Gateway on an internal address. A NetworkPolicy is not a substitute: it filters pod-to-pod traffic, not client IPs arriving through a proxy.",
  },
  {
    key: /^limit-(rps|rpm|connections|burst-multiplier|whitelist|rate|rate-after)$/,
    klass: "extension",
    severity: "high",
    title: "needs an implementation-specific policy: there is no core rate limit",
    detail:
      "Rate limiting is GEP-1731 and is not in the standard channel. Every implementation that offers it does so through its own CRD, with its own semantics for what the counter is keyed on.",
    fix: "Check what the target implementation offers before the cutover. Losing a rate limit is not visible until the traffic that it was there for arrives.",
  },
  {
    key: /^enable-cors$|^cors-/,
    klass: "extension",
    severity: "medium",
    title: "needs the experimental CORS filter or an implementation policy",
    detail:
      "HTTPCORSFilter exists in the experimental channel. If the cluster runs the standard channel CRDs the filter type is not installed, and a route referencing it is rejected rather than ignored.",
    fix: "Either install the experimental channel, use the implementation's own CORS policy, or handle CORS in the application. The failure mode after a silent loss is a browser console error and nothing on the server side.",
  },
  {
    key: /^affinity$|^affinity-mode$|^session-cookie-/,
    klass: "extension",
    severity: "medium",
    title: "needs an implementation-specific policy: session affinity is not core",
    detail:
      "BackendLBPolicy covers session persistence in the experimental channel. In the standard channel there is nothing, so requests from one client are spread across replicas from the first request after the cutover.",
    fix: "If the application keeps session state in memory, fix that or do not cut this route over yet.",
  },
  {
    key: /^load-balance$|^upstream-hash-by/,
    klass: "extension",
    severity: "low",
    title: "has no core field: the algorithm is the implementation's choice",
    detail:
      "Gateway API does not describe load balancing between the endpoints of a backend. Consistent hashing in particular is how some caches stay useful, and it is not expressible.",
    fix: "Check the implementation's backend policy. If it has none, the algorithm becomes whatever the data plane defaults to.",
  },
  {
    key: /^backend-protocol$/,
    klass: "extension",
    severity: "medium",
    title: "splits into three different answers depending on the value",
    detail:
      "GRPC and GRPCS mean the route should be a GRPCRoute, which is a separate GA kind rather than a field. HTTPS means the connection to the backend is TLS, which is BackendTLSPolicy. AJP and FCGI have no equivalent at all.",
    fix: "For GRPC, convert this route to a GRPCRoute. For HTTPS, write a BackendTLSPolicy naming the Service and the CA, and note that it validates the certificate where the annotation did not.",
  },
  {
    key: /^ssl-passthrough$/,
    klass: "extension",
    severity: "high",
    title: "needs TLSRoute, which is in the experimental channel",
    detail:
      "Passthrough is not an HTTPRoute at all: the Gateway cannot see inside the connection, so there is no path or header to match on. The listener becomes protocol TLS with mode Passthrough and the route becomes a TLSRoute.",
    fix: "Install the experimental channel, or terminate TLS at the Gateway and re-encrypt with a BackendTLSPolicy if the backend only needs the traffic encrypted rather than the certificate end to end.",
  },
  {
    key: /^use-regex$/,
    klass: "direct",
    severity: "info",
    title: "becomes a RegularExpression path match, with a different engine",
    detail:
      "PathMatchType RegularExpression is Custom support, so a conformant implementation may not have it. Where it exists the syntax is usually RE2, and nginx uses PCRE. RE2 has no lookahead, no lookbehind and no backreferences, so a pattern using any of those does not port.",
    fix: "Rewrite the pattern in RE2 terms, or split it into several PathPrefix rules. Precedence between rules is by specificity and not by the order you list them in.",
  },
  {
    key: /^ssl-ciphers$|^ssl-protocols$|^ssl-prefer-server-ciphers$/,
    klass: "extension",
    severity: "medium",
    title: "moves to listener tls.options, which is implementation-defined",
    detail:
      "tls.options is a map whose keys are namespaced to the implementation, so the values do not port between controllers and are not validated by the API.",
    fix: "Look up the implementation's key names. If the annotation was there to keep an old client working, test that client before the cutover.",
  },
  {
    key: /^default-backend$/,
    klass: "direct",
    severity: "info",
    title: "becomes a catch-all rule, which is a choice rather than a mapping",
    detail:
      "A PathPrefix rule on / is the lowest-precedence path match, so it behaves as a fallback. It is still scoped to the hostnames on its HTTPRoute, where the Ingress default backend also caught requests for hosts the Ingress did not list.",
    fix: "If the default backend was catching unknown hosts, add a second HTTPRoute with no hostnames attached to the same listener.",
  },
  {
    key: /^custom-http-errors$|^custom-headers$/,
    klass: "none",
    severity: "high",
    title: "has no equivalent: error interception is not part of the API",
    detail:
      "custom-http-errors sends selected backend status codes to the default backend instead of the client. Nothing in Gateway API intercepts a response by status code.",
    fix: "Handle it in the application, or in the implementation's own response policy if it has one.",
  },
  {
    key: /^mirror-(target|host|request-body)$/,
    klass: "direct",
    severity: "info",
    title: "becomes a RequestMirror filter",
    detail:
      "RequestMirror names a backendRef rather than a URL, so the mirror target has to be a Service in the cluster. Mirrored responses are discarded, the same as with the annotation.",
    fix: "Add the filter by hand naming the mirror Service. The annotation's URL form is not converted here because a URL and a backendRef are not the same reference.",
  },
  {
    key: /^proxy-next-upstream/,
    klass: "extension",
    severity: "medium",
    title: "is retry, which is in the experimental channel",
    detail:
      "HTTPRouteRetry landed as experimental. Until it is standard, retrying a failed backend request is whatever the data plane does by default, which is usually nothing.",
    fix: "Check the implementation. A lost retry shows up as errors during a rollout that used to be invisible.",
  },
  {
    key: /^satisfy$/,
    klass: "none",
    severity: "high",
    title: "has no equivalent, and it modified the auth annotations that also have none",
    detail:
      "satisfy: any makes the IP allowlist and the auth check alternatives rather than both requirements. Neither of the two things it combines survives the migration.",
    fix: "Rebuild the whole access rule, not just this annotation.",
  },
  {
    key: /^service-upstream$/,
    klass: "none",
    severity: "low",
    title: "has no equivalent and needs none",
    detail:
      "It made ingress-nginx send traffic to the Service ClusterIP rather than to the endpoints directly. A backendRef names the Service and the implementation decides, so the choice is no longer yours to make.",
    fix: "Nothing to do, unless the annotation was there to make a headless or ExternalName Service work.",
  },
  {
    key: /^preserve-trailing-slash$|^rewrite-log$|^http2-push-preload$|^connection-proxy-header$/,
    klass: "none",
    severity: "low",
    title: "has no equivalent",
    detail: "There is no field for it in the core API and no standard policy for it.",
    fix: "Check whether anything still depends on it. Most of these were set once and never revisited.",
  },
  {
    key: /^enable-(opentracing|opentelemetry)$|^opentelemetry-|^use-forwarded-headers$|^forwarded-for-header$/,
    klass: "gateway",
    severity: "low",
    title: "is data plane configuration, not route configuration",
    detail:
      "Tracing and the trusted-proxy settings are properties of the whole controller. In Gateway API they are set on the implementation's own configuration or on the GatewayClass parameters, not per route.",
    fix: "Move it to the controller's configuration. Getting use-forwarded-headers wrong on the new data plane changes every client IP you log.",
  },
  {
    key: /^proxy-ssl-/,
    klass: "extension",
    severity: "medium",
    title: "becomes a BackendTLSPolicy",
    detail:
      "BackendTLSPolicy is the standard way to describe the connection from the Gateway to the backend, and unlike proxy-ssl-verify: off it is built around actually validating the certificate.",
    fix: "Write the policy with the CA the backend presents. If the backend serves a self-signed certificate, that has to be in a ConfigMap the policy names.",
  },
];

const TRAEFIK_RULES: AnnotationRule[] = [
  {
    key: /^router\.middlewares$/,
    klass: "extension",
    severity: "high",
    title: "becomes an ExtensionRef filter to the same Middleware",
    detail:
      "Gateway API keeps an escape hatch: filter type ExtensionRef pointing at an implementation CRD. It works, and it is exactly as portable as the annotation was, which is to say not at all.",
    fix: "Emit one ExtensionRef filter per middleware in the chain, in order. Order matters and the annotation's comma-separated list is ordered too.",
  },
  {
    key: /^router\.entrypoints$/,
    klass: "gateway",
    severity: "low",
    title: "becomes a Gateway listener",
    detail: "An entrypoint is a port on the proxy, which is what a listener is.",
    fix: "Match the listener port to the entrypoint, and pin the route with sectionName if it should reach only one of them.",
  },
  {
    key: /^router\.tls/,
    klass: "gateway",
    severity: "low",
    title: "moves to the listener",
    detail: "TLS is configured per listener on the Gateway, not per route.",
    fix: "Set listener protocol HTTPS with tls.mode Terminate and the certificateRefs.",
  },
  {
    key: /^router\.priority$/,
    klass: "none",
    severity: "medium",
    title: "has no equivalent: Gateway API precedence is not settable",
    detail:
      "Traefik lets you override which router wins. Gateway API specifies the precedence order (Exact path, then the longest PathPrefix, then method, then most header matches, then most query matches) and gives you no way to override it.",
    fix: "Express the intent through specificity instead. A rule you want to win needs a more specific match, not a higher number.",
  },
  {
    key: /^service\./,
    klass: "extension",
    severity: "medium",
    title: "is backend behaviour, which needs a policy",
    detail:
      "Sticky sessions, the backend scheme and the server transport are all per-backend settings with no core equivalent.",
    fix: "Use BackendTLSPolicy for the scheme and the implementation's own policy for the rest.",
  },
];

const HAPROXY_RULES: AnnotationRule[] = [
  {
    key: /^rewrite-target$/,
    klass: "direct",
    severity: "info",
    title: "becomes a URLRewrite filter",
    detail: "Same mapping as the nginx annotation, and the same caveat about what is kept.",
    fix: "Compare a long path through both before cutting over.",
  },
  {
    key: /^ssl-redirect$/,
    klass: "direct",
    severity: "high",
    title: "becomes an explicit redirect route",
    detail: "Gateway API has no automatic HTTP to HTTPS redirect.",
    fix: "Keep the emitted redirect route, or drop the HTTP listener.",
  },
  {
    key: /^auth-|^oauth/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: authentication is gone",
    detail:
      "There is no auth filter in the standard channel, so the route is open after the migration and nothing reports it.",
    fix: "Put the check in the request path some other way before cutting over.",
  },
  {
    key: /^rate-limit/,
    klass: "extension",
    severity: "high",
    title: "needs an implementation-specific policy",
    detail: "Rate limiting is not in the standard channel.",
    fix: "Check what the target implementation offers.",
  },
  {
    key: /^whitelist-source-range$|^allowlist-source-range$|^denylist-source-range$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: the IP allowlist is gone",
    detail: "There is no core CIDR match and no standard policy for one.",
    fix: "Move it in front of the Gateway.",
  },
  {
    key: /^config-(backend|frontend|global|section|tcp)$/,
    klass: "none",
    severity: "critical",
    title: "has no equivalent: raw HAProxy config cannot be translated",
    detail: "The same problem as an nginx snippet: it can contain anything.",
    fix: "Read it and decide line by line.",
  },
];

const ALB_RULES: AnnotationRule[] = [
  {
    key: /^group\.name$/,
    klass: "gateway",
    severity: "low",
    title: "becomes the Gateway itself",
    detail:
      "IngressGroup was the workaround for one load balancer serving many Ingresses. Gateway API has that in the model: one Gateway, many HTTPRoutes, which is why five Ingresses here produce one Gateway.",
    fix: "The Gateway below is the group. Nothing else to carry over.",
  },
  {
    key: /^certificate-arn$/,
    klass: "gateway",
    severity: "medium",
    title: "moves to the listener, and probably changes shape",
    detail:
      "An ACM ARN is not a Kubernetes Secret. Whether a listener can reference one depends entirely on the implementation: certificateRefs is typed as an object reference, so an ARN needs an implementation-specific kind or a Secret holding a real certificate.",
    fix: "Check what the target controller accepts in certificateRefs before you plan the cutover.",
  },
  {
    key: /^scheme$|^subnets$|^security-groups$|^ip-address-type$|^load-balancer-attributes$|^tags$|^wafv2-acl-arn$|^shield-|^listen-ports$|^inbound-cidrs$|^customer-owned-ipv4-pool$/,
    klass: "gateway",
    severity: "low",
    title: "is load balancer configuration, so it moves to the Gateway",
    detail:
      "None of this is route behaviour. In Gateway API it is either a listener field or a parameter on the GatewayClass, referenced through spec.parametersRef.",
    fix: "Find the equivalent in the controller's GatewayClass parameters. The WAF ARN in particular is access control and is worth confirming before the cutover rather than after.",
  },
  {
    key: /^target-type$|^healthcheck-|^target-group-attributes$|^backend-protocol/,
    klass: "extension",
    severity: "medium",
    title: "is backend configuration, which needs a policy",
    detail:
      "Health check settings and target type have no core equivalent. Gateway API assumes the readiness probe already decides which endpoints are eligible.",
    fix: "Check the controller's own TargetGroupConfiguration or equivalent CRD.",
  },
  {
    key: /^actions\.|^conditions\./,
    klass: "extension",
    severity: "high",
    title: "is routing written in an annotation, and has to be re-expressed",
    detail:
      "The actions and conditions annotations encode fixed responses, redirects, weighted target groups and header conditions in JSON inside an annotation value. Some of that is a core filter or a header match; some of it, such as an authenticate-oidc action, has no equivalent at all.",
    fix: "Read the JSON. Redirects and weights map to filters and backendRefs; an authenticate-cognito or authenticate-oidc action does not map to anything.",
  },
];

const GENERIC_RULES: Array<AnnotationRule & { key: RegExp }> = [
  {
    key: /^cert-manager\.io\//,
    klass: "gateway",
    severity: "medium",
    title: "moves onto the Gateway, and needs a flag on cert-manager",
    detail:
      "cert-manager issues certificates for Gateway listeners through its gateway-shim, which is off unless cert-manager was started with the Gateway API feature enabled. Annotate the Ingress, get a certificate; annotate the Gateway with the shim off, get nothing at all, and no event saying why.",
    fix: "Move the annotation to the Gateway, enable the Gateway API support in cert-manager, and confirm the Certificate object appears before you delete the Ingress.",
  },
  {
    key: /^external-dns\.alpha\.kubernetes\.io\//,
    klass: "gateway",
    severity: "medium",
    title: "moves onto the Gateway or the HTTPRoute, with a source change",
    detail:
      "external-dns reads Gateway API objects only when it is started with the matching source, for example --source=gateway-httproute. With the Ingress deleted and the source not added, the records stop being managed and, depending on the policy, get deleted.",
    fix: "Add the source before the cutover and check the records with the Ingress still in place.",
  },
  {
    key: /^kubernetes\.io\/ingress\.allow-http$/,
    klass: "none",
    severity: "medium",
    title: "has no equivalent: reachability is a listener, not a flag",
    detail: "Whether port 80 answers is decided by whether the Gateway has an HTTP listener.",
    fix: "Drop the HTTP listener from the emitted Gateway if nothing should reach it.",
  },
  {
    key: /^nginx\.org\//,
    klass: "none",
    severity: "high",
    title: "belongs to the NGINX Inc controller, which is a different project",
    detail:
      "nginx.org/ annotations are read by NGINX Inc's controller and nginx.ingress.kubernetes.io/ ones by the community ingress-nginx. They do not share a mapping table, and this tool does not have one for nginx.org.",
    fix: "Check the annotation against NGINX Gateway Fabric, which is the Gateway API implementation from the same project.",
  },
  {
    key: /^ingress\.kubernetes\.io\//,
    klass: "none",
    severity: "high",
    title: "is a legacy prefix that several controllers read differently",
    detail:
      "This prefix predates the per-controller ones and was interpreted by whichever controller happened to claim the object.",
    fix: "Work out which controller was reading it, then look up that key in this table under its real prefix.",
  },
];

/** Annotations that are bookkeeping and mean nothing to a router. */
const IGNORED_ANNOTATIONS =
  /^(kubectl\.kubernetes\.io\/|meta\.helm\.sh\/|helm\.sh\/|app\.kubernetes\.io\/|argocd\.argoproj\.io\/|deployment\.kubernetes\.io\/|field\.cattle\.io\/|autoscaling\.alpha\.kubernetes\.io\/)/;

interface Prefix {
  prefix: string;
  label: string;
  rules: AnnotationRule[];
}

const PREFIXES: Prefix[] = [
  { prefix: "nginx.ingress.kubernetes.io/", label: "ingress-nginx", rules: NGINX_RULES },
  { prefix: "traefik.ingress.kubernetes.io/", label: "Traefik", rules: TRAEFIK_RULES },
  { prefix: "haproxy-ingress.github.io/", label: "HAProxy Ingress", rules: HAPROXY_RULES },
  { prefix: "alb.ingress.kubernetes.io/", label: "the AWS Load Balancer Controller", rules: ALB_RULES },
];

export interface AnnotationVerdict {
  key: string;
  controller: string;
  klass: AnnotationClass;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
}

/**
 * Classify one annotation. Returns null for the bookkeeping keys, which are
 * not behaviour and would drown the real answers if they were reported.
 *
 * An unrecognised key under a known controller prefix is reported as having no
 * equivalent rather than passed over. That is the deliberate direction to be
 * wrong in: a false "check this" costs a minute, and a missed auth annotation
 * costs an open route.
 */
export const classifyAnnotation = (key: string): AnnotationVerdict | null => {
  if (IGNORED_ANNOTATIONS.test(key)) return null;
  if (key === "kubernetes.io/ingress.class") return null; // handled as the class

  for (const { prefix, label, rules } of PREFIXES) {
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    for (const rule of rules) {
      if (rule.key.test(suffix)) {
        return {
          key,
          controller: label,
          klass: rule.klass,
          severity: rule.severity,
          title: rule.title,
          detail: rule.detail,
          fix: rule.fix,
        };
      }
    }
    return {
      key,
      controller: label,
      klass: "none",
      severity: "high",
      title: "is not in this tool's mapping table",
      detail: `It is read by ${label} and there is no entry for it here, so treat it as unmapped until you have checked. Nothing in Gateway API is going to pick it up by accident: the new controller does not read this prefix at all.`,
      fix: "Look the key up in the controller's annotation reference and decide whether it was doing anything you still need.",
    };
  }

  for (const rule of GENERIC_RULES) {
    if (rule.key.test(key)) {
      return {
        key,
        controller: "the Ingress",
        klass: rule.klass,
        severity: rule.severity,
        title: rule.title,
        detail: rule.detail,
        fix: rule.fix,
      };
    }
  }

  return null;
};

// --- the shape being built ---------------------------------------------------

type PathMatchType = "Exact" | "PathPrefix" | "RegularExpression";

interface HeaderMatch {
  name: string;
  type: "Exact" | "RegularExpression";
  value: string;
}

interface RouteMatch {
  pathType: PathMatchType;
  pathValue: string;
  headers: HeaderMatch[];
}

interface RouteBackend {
  name: string;
  namespace?: string;
  port?: number;
  /** Set when the Ingress used a port name, which HTTPRoute cannot express. */
  unresolvedPortName?: string;
  weight?: number;
  group?: string;
  kind?: string;
}

interface RouteFilter {
  type: string;
  /** Body lines under the filter's own key, already relative to zero indent. */
  body: string[];
}

/**
 * The key each filter's body hangs off. Written out rather than derived by
 * lowercasing the first letter, because that turns URLRewrite into uRLRewrite
 * and the API server rejects it as an unknown field.
 */
const FILTER_KEY: Record<string, string> = {
  URLRewrite: "urlRewrite",
  RequestRedirect: "requestRedirect",
  RequestHeaderModifier: "requestHeaderModifier",
  ResponseHeaderModifier: "responseHeaderModifier",
  RequestMirror: "requestMirror",
};

interface RouteRule {
  matches: RouteMatch[];
  filters: RouteFilter[];
  backends: RouteBackend[];
  backendRequestTimeout?: string;
  comments: string[];
}

interface RouteObject {
  name: string;
  namespace: string;
  hostnames: string[];
  sections: string[];
  rules: RouteRule[];
  gatewayName: string;
  gatewayNamespace: string;
  source: string;
}

interface Listener {
  name: string;
  protocol: "HTTP" | "HTTPS";
  port: number;
  hostname?: string;
  secretName?: string;
  secretNamespace?: string;
  /** Which Ingress asked for it, for the collision message. */
  source: string;
}

interface GatewayGroup {
  className: string;
  name: string;
  namespace: string;
  listeners: Listener[];
  routeNamespaces: string[];
  ingresses: IngressObject[];
}

// --- conversion helpers ------------------------------------------------------

/**
 * Characters that only mean something if the path is read as a regular
 * expression. `.` is absent on purpose: a literal dot in `/logo.png` is
 * ordinary, and treating it as a regex would invent a finding.
 */
const REGEX_CHARS = /[()[\]{}+?^$|\\]/;

/**
 * ingress-nginx's documented rewrite pattern appends a capture group to the
 * path so the annotation has something to put back. Under Gateway API the
 * match and the rewrite are separate fields, so the group comes off the match.
 */
const stripCaptureGroup = (path: string): string => {
  const trimmed = path
    .replace(/\(\/\|\$\)\(\.\*\)\$?$/, "")
    .replace(/\(\)\(\.\*\)\$?$/, "")
    .replace(/\/\?\(\.\*\)\$?$/, "")
    .replace(/\/?\(\.\*\)\$?$/, "");
  return trimmed === "" ? "/" : trimmed;
};

/** Split a redirect URL without `new URL`, which refuses a relative value. */
const parseRedirectTarget = (
  raw: string,
): { scheme?: string; hostname?: string; port?: number; path?: string } => {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/:?#]+)(?::(\d+))?([^?#]*)/.exec(raw.trim());
  if (m) {
    const port = m[3] === undefined ? undefined : Number(m[3]);
    return {
      scheme: m[1].toLowerCase(),
      hostname: m[2],
      port: port !== undefined && Number.isInteger(port) ? port : undefined,
      path: m[4] === "" ? undefined : m[4],
    };
  }
  const path = raw.trim();
  return path.startsWith("/") ? { path } : {};
};

const truthy = (value: string | undefined): boolean =>
  typeof value === "string" && value.trim().toLowerCase() === "true";

// --- the analyzer ------------------------------------------------------------

export const analyzeIngressToGateway = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste one or more Ingress objects. Several documents separated by --- is the useful case, because that is what turns into one Gateway.",
      },
      findings: [],
    };
  }

  const parsed = parseYaml(src);
  if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

  const { ingresses, otherKinds } = readIngresses(parsed.documents);

  if (ingresses.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No Ingress in this input",
        detail:
          otherKinds.length === 0
            ? "The YAML parses but holds no object with kind: Ingress."
            : `The YAML parses and holds ${otherKinds.length} object${otherKinds.length === 1 ? "" : "s"} (${[...new Set(otherKinds)].join(", ")}), but no Ingress.`,
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (finding: Finding) => findings.push(finding);

  if (otherKinds.length > 0) {
    const unique = [...new Set(otherKinds)];
    add({
      id: "GW_OTHER_OBJECTS_SKIPPED",
      severity: "info",
      lens: "validity",
      title: `${otherKinds.length} non-Ingress object${otherKinds.length === 1 ? "" : "s"} ignored`,
      resource: unique.join(", "),
      detail:
        "Only Ingress objects are converted. The Services and Secrets they point at are unchanged by this migration and stay exactly where they are.",
      fix: "Nothing to do. They are listed so it is clear they were seen and skipped rather than missed.",
    });
  }

  // --- annotations ---------------------------------------------------------
  // One finding per distinct key rather than per occurrence: the same
  // annotation on eight Ingresses is one decision, and eight identical cards
  // would bury the seven other decisions.
  const byKey = new Map<string, { verdict: AnnotationVerdict; on: string[] }>();
  const nonStringKeys = new Set<string>();

  for (const ing of ingresses) {
    const where = `${ing.namespace}/${ing.name}`;
    for (const key of ing.nonStringAnnotations) nonStringKeys.add(key);
    for (const [key] of ing.annotations) {
      const verdict = classifyAnnotation(key);
      if (!verdict) continue;
      const existing = byKey.get(key);
      if (existing) existing.on.push(where);
      else byKey.set(key, { verdict, on: [where] });
    }
  }

  if (nonStringKeys.size > 0) {
    add({
      id: "GW_ANNOTATION_NOT_STRING",
      severity: "low",
      lens: "validity",
      title: `${nonStringKeys.size} annotation value${nonStringKeys.size === 1 ? " is" : "s are"} not a string`,
      resource: [...nonStringKeys].join(", "),
      detail:
        "Annotations are map[string]string, so an unquoted 20 or true is rejected by the API server with a Go unmarshalling error that never names the key. This input was read anyway so the conversion could run.",
      fix: 'Quote the value: canary-weight: "20".',
    });
  }

  const noneKeys: string[] = [];
  const extensionKeys: string[] = [];

  for (const [key, { verdict, on }] of byKey) {
    if (verdict.klass === "none") noneKeys.push(key);
    if (verdict.klass === "extension") extensionKeys.push(key);

    const lens =
      verdict.severity === "critical"
        ? "security"
        : verdict.klass === "gateway"
          ? "validity"
          : "reliability";

    add({
      id:
        verdict.klass === "none"
          ? "GW_ANNOTATION_NO_EQUIVALENT"
          : verdict.klass === "extension"
            ? "GW_ANNOTATION_NEEDS_EXTENSION"
            : verdict.klass === "gateway"
              ? "GW_ANNOTATION_MOVES_TO_GATEWAY"
              : "GW_ANNOTATION_MAPPED",
      severity: verdict.severity,
      lens: verdict.klass === "direct" ? "validity" : lens,
      title: `${key} ${verdict.title}`,
      resource: on.length === 1 ? on[0] : `${on.length} Ingresses`,
      detail: verdict.detail,
      fix: verdict.fix,
      evidence: on.length > 1 ? on.join("\n") : undefined,
    });
  }

  // --- grouping into Gateways ----------------------------------------------
  // One Gateway per IngressClass, because a class is a controller and two
  // controllers cannot share a Gateway. Everything sharing a class shares a
  // Gateway, which is the point: five Ingresses give one Gateway and five
  // HTTPRoutes, not five Gateways.
  const groups = new Map<string, GatewayGroup>();

  for (const ing of ingresses) {
    const key = ing.className;
    let group = groups.get(key);
    if (!group) {
      group = {
        className: key,
        name: "",
        namespace: "",
        listeners: [],
        routeNamespaces: [],
        ingresses: [],
      };
      groups.set(key, group);
    }
    group.ingresses.push(ing);
    if (!group.routeNamespaces.includes(ing.namespace)) {
      group.routeNamespaces.push(ing.namespace);
    }
  }

  for (const group of groups.values()) {
    group.name = dnsLabel(group.className === "" ? "web-gateway" : `${group.className}-gateway`, "web-gateway");
    // A Gateway serving routes from several namespaces cannot sit in any one
    // of them without looking like it belongs to that team, so it goes in an
    // infrastructure namespace. That is a decision, and it is reported.
    group.namespace =
      group.routeNamespaces.length === 1 ? group.routeNamespaces[0] : "gateway-system";
  }

  const groupList = [...groups.values()];

  if (groupList.length > 1) {
    add({
      id: "GW_MULTIPLE_CLASSES",
      severity: "medium",
      lens: "validity",
      title: `${groupList.length} different Ingress classes, so ${groupList.length} Gateways`,
      resource: groupList.map((g) => g.className || "(no class)").join(", "),
      detail:
        "An IngressClass names a controller, and two controllers cannot share one Gateway. The Ingresses were grouped by class and each group produced its own Gateway.",
      fix: "If the classes were an accident rather than a decision, consolidate them on the Ingress side first. The migration is much simpler with one class.",
    });
  }

  const classless = groupList.find((g) => g.className === "");
  if (classless) {
    add({
      id: "GW_NO_INGRESS_CLASS",
      severity: "high",
      lens: "validity",
      title: `${classless.ingresses.length} Ingress${classless.ingresses.length === 1 ? "" : "es"} name no class`,
      resource: classless.ingresses.map((i) => `${i.namespace}/${i.name}`).join(", "),
      detail:
        'An Ingress with neither spec.ingressClassName nor the annotation is claimed by whichever IngressClass is marked as the cluster default. Gateway API has no default GatewayClass: spec.gatewayClassName is required on every Gateway and there is no fallback, so the name has to be decided here rather than inherited.',
      fix: "Run kubectl get gatewayclass and put the real name in spec.gatewayClassName below.",
    });
  }

  const fromAnnotation = ingresses.filter((i) => i.classFromAnnotation);
  if (fromAnnotation.length > 0) {
    add({
      id: "GW_CLASS_FROM_ANNOTATION",
      severity: "low",
      lens: "validity",
      title: "The class came from the deprecated kubernetes.io/ingress.class annotation",
      resource: fromAnnotation.map((i) => `${i.namespace}/${i.name}`).join(", "),
      detail:
        "It was used as the class name here because nothing else named one. Gateway API replaces both mechanisms with two objects: a cluster-scoped GatewayClass naming the controller, and a namespaced Gateway naming the class.",
      fix: "Confirm the GatewayClass name matches what the controller installed. It is rarely the same string as the old IngressClass.",
    });
  }

  const oldApi = ingresses.filter((i) => !i.apiVersion.startsWith("networking.k8s.io/v1"));
  if (oldApi.length > 0) {
    add({
      id: "GW_OLD_INGRESS_API",
      severity: "medium",
      lens: "validity",
      title: `${oldApi.length} Ingress${oldApi.length === 1 ? " uses" : "es use"} an apiVersion removed in 1.22`,
      resource: [...new Set(oldApi.map((i) => i.apiVersion))].join(", "),
      detail:
        "extensions/v1beta1 and networking.k8s.io/v1beta1 were removed in Kubernetes 1.22, so these objects are not in the cluster in this form. The conversion still ran, and note that the beta API also used spec.backend rather than spec.defaultBackend and made pathType optional.",
      fix: "Convert to networking.k8s.io/v1 first if you want to compare behaviour before and after, or migrate straight to Gateway API from here.",
    });
  }

  // --- listeners -----------------------------------------------------------
  const listenerCollisions: string[] = [];

  for (const group of groupList) {
    const used = new Set<string>();
    const byHostname = new Map<string, Listener>();

    for (const ing of group.ingresses) {
      for (const entry of ing.tls) {
        if (entry.secretName === "") continue;
        const hosts = entry.hosts.length > 0 ? entry.hosts : [""];
        for (const host of hosts) {
          const existing = byHostname.get(host);
          if (existing) {
            if (existing.secretName !== entry.secretName || existing.secretNamespace !== ing.namespace) {
              listenerCollisions.push(
                `${host || "(no hostname)"}: ${existing.secretNamespace}/${existing.secretName} from ${existing.source}, ${ing.namespace}/${entry.secretName} from ${ing.namespace}/${ing.name}`,
              );
            }
            continue;
          }
          let name = dnsLabel(host === "" ? "https" : `https-${host}`, "https");
          while (used.has(name)) name = dnsLabel(`${name}-2`, "https-2");
          used.add(name);
          const listener: Listener = {
            name,
            protocol: "HTTPS",
            port: 443,
            hostname: host === "" ? undefined : host,
            secretName: entry.secretName,
            secretNamespace: ing.namespace,
            source: `${ing.namespace}/${ing.name}`,
          };
          byHostname.set(host, listener);
          group.listeners.push(listener);
        }
      }
    }

    const tlsHosts = new Set([...byHostname.keys()].filter((h) => h !== ""));
    const hasCatchAllCert = byHostname.has("");

    // The HTTP listener exists when something still needs port 80: a host with
    // no certificate, a hostless rule, or a redirect to send back.
    const wantsRedirect = group.ingresses.some((ing) => {
      const force = truthy(ing.annotationMap["nginx.ingress.kubernetes.io/force-ssl-redirect"]);
      const ssl = ing.annotationMap["nginx.ingress.kubernetes.io/ssl-redirect"];
      const haproxy = ing.annotationMap["haproxy-ingress.github.io/ssl-redirect"];
      const alb = ing.annotationMap["alb.ingress.kubernetes.io/ssl-redirect"];
      const hasTls = ing.tls.some((t) => t.secretName !== "");
      return force || truthy(haproxy) || alb !== undefined || (hasTls && ssl !== "false");
    });

    const plainHosts = group.ingresses.some((ing) =>
      ing.rules.some((rule) => !tlsHosts.has(rule.host) && !hasCatchAllCert),
    );

    if (wantsRedirect || plainHosts || group.listeners.length === 0) {
      group.listeners.unshift({
        name: "http",
        protocol: "HTTP",
        port: 80,
        source: "the conversion",
      });
    }

    if (group.listeners.length > 64) {
      add({
        id: "GW_TOO_MANY_LISTENERS",
        severity: "high",
        lens: "validity",
        title: `${group.listeners.length} listeners on one Gateway, and the limit is 64`,
        resource: `Gateway/${group.name}`,
        detail:
          "The Gateway API schema caps spec.listeners at 64 entries, and one TLS hostname is one listener because certificateRefs is per listener. A large Ingress estate hits this.",
        fix: "Split into several Gateways, or consolidate the certificates: a single wildcard certificate covers one listener where twenty specific ones need twenty.",
      });
    }
  }

  if (listenerCollisions.length > 0) {
    add({
      id: "GW_LISTENER_HOSTNAME_COLLISION",
      severity: "high",
      lens: "validity",
      title: "Two Ingresses claim the same hostname with different TLS Secrets",
      resource: "Gateway listeners",
      detail:
        "Under Ingress this worked by accident: each object had its own spec.tls and the controller picked one certificate per SNI name. A Gateway cannot have two listeners with the same hostname on the same port, so only the first Secret was used and the second was dropped.",
      fix: "Decide which certificate is correct for the hostname, or split the hostnames. Both Secrets are named below so you can compare them.",
      evidence: listenerCollisions.join("\n"),
    });
  }

  // --- routes --------------------------------------------------------------
  const routes: RouteObject[] = [];
  const grants = new Map<string, { from: Set<string>; to: Set<string> }>();
  const grantFinding = new Set<string>();

  const needGrant = (
    targetNamespace: string,
    from: string,
    to: string,
  ) => {
    let entry = grants.get(targetNamespace);
    if (!entry) {
      entry = { from: new Set(), to: new Set() };
      grants.set(targetNamespace, entry);
    }
    entry.from.add(from);
    entry.to.add(to);
  };

  let namedPortCount = 0;
  const namedPortEvidence: string[] = [];
  let implementationSpecific: string[] = [];
  const missingPathType: string[] = [];
  const regexPaths: string[] = [];
  const resourceBackends: string[] = [];
  const canaryMerged: string[] = [];
  const canaryOrphans: string[] = [];
  const defaultBackends: string[] = [];
  const rewriteLossy: string[] = [];

  const backendFrom = (
    backend: IngressBackend | undefined,
    ing: IngressObject,
    where: string,
  ): RouteBackend | null => {
    if (!backend) return null;

    if (backend.resource) {
      resourceBackends.push(`${where}: ${backend.resource.kind}/${backend.resource.name}`);
      return {
        name: backend.resource.name || "unnamed",
        group: backend.resource.apiGroup || undefined,
        kind: backend.resource.kind,
      };
    }

    const result: RouteBackend = { name: backend.service };

    if (backend.namespace && backend.namespace !== ing.namespace) {
      result.namespace = backend.namespace;
      needGrant(
        backend.namespace,
        `HTTPRoute in ${ing.namespace}`,
        `Service ${backend.service}`,
      );
      grantFinding.add(
        `${where}: ${backend.service}.${backend.namespace} referenced from namespace ${ing.namespace}`,
      );
    }

    if (backend.portNumber !== undefined) {
      result.port = backend.portNumber;
    } else if (backend.portName) {
      result.unresolvedPortName = backend.portName;
      namedPortCount += 1;
      namedPortEvidence.push(
        `${where}: port.name ${backend.portName} on Service ${backend.service}`,
      );
    }

    return result;
  };

  for (const group of groupList) {
    const tlsListeners = group.listeners.filter((l) => l.protocol === "HTTPS");
    const hasHttp = group.listeners.some((l) => l.name === "http");

    // Certificates that now live in a different namespace from the Gateway.
    for (const listener of tlsListeners) {
      if (!listener.secretName || !listener.secretNamespace) continue;
      if (listener.secretNamespace === group.namespace) continue;
      needGrant(
        listener.secretNamespace,
        `Gateway in ${group.namespace}`,
        `Secret ${listener.secretName}`,
      );
      grantFinding.add(
        `Gateway/${group.name} in ${group.namespace} references Secret ${listener.secretName} in ${listener.secretNamespace}`,
      );
    }

    const canaries = group.ingresses.filter((ing) =>
      truthy(ing.annotationMap["nginx.ingress.kubernetes.io/canary"]),
    );
    const primaries = group.ingresses.filter(
      (ing) => !truthy(ing.annotationMap["nginx.ingress.kubernetes.io/canary"]),
    );

    for (const ing of primaries) {
      const where = `${ing.namespace}/${ing.name}`;
      const ann = ing.annotationMap;

      const rewriteTarget = ann["nginx.ingress.kubernetes.io/rewrite-target"]
        ?? ann["haproxy-ingress.github.io/rewrite-target"];
      const upstreamVhost = ann["nginx.ingress.kubernetes.io/upstream-vhost"];
      const forwardedPrefix = ann["nginx.ingress.kubernetes.io/x-forwarded-prefix"];
      const appRoot = ann["nginx.ingress.kubernetes.io/app-root"];
      const permanent = ann["nginx.ingress.kubernetes.io/permanent-redirect"];
      const temporal = ann["nginx.ingress.kubernetes.io/temporal-redirect"];
      const readTimeout = ann["nginx.ingress.kubernetes.io/proxy-read-timeout"];
      const aliases = (ann["nginx.ingress.kubernetes.io/server-alias"] ?? "")
        .split(",")
        .map((h) => h.trim())
        .filter((h) => h !== "");

      const timeout =
        readTimeout !== undefined && /^[0-9]+$/.test(readTimeout.trim())
          ? `${readTimeout.trim()}s`
          : undefined;

      // One HTTPRoute per host, because hostnames is a route-level field and
      // an Ingress with two hosts cannot become one route without applying
      // both hosts to every rule.
      const hosts = ing.rules.length === 0 ? [""] : [...new Set(ing.rules.map((r) => r.host))];

      for (const host of hosts) {
        const rules: RouteRule[] = [];

        for (const rule of ing.rules.filter((r) => r.host === host)) {
          for (const entry of rule.paths) {
            const backend = backendFrom(entry.backend, ing, where);
            const pathLabel = `${where} ${host || "(no host)"}${entry.path || "(no path)"}`;

            // pathType -------------------------------------------------------
            let pathType: PathMatchType = "PathPrefix";
            let pathValue = entry.path === "" ? "/" : entry.path;

            if (entry.pathType === undefined) {
              missingPathType.push(pathLabel);
            } else if (entry.pathType === "Exact") {
              pathType = "Exact";
            } else if (entry.pathType === "Prefix") {
              pathType = "PathPrefix";
            } else if (entry.pathType === "ImplementationSpecific") {
              implementationSpecific.push(pathLabel);
            }

            if (rewriteTarget !== undefined) {
              pathValue = stripCaptureGroup(pathValue);
            }

            if (REGEX_CHARS.test(pathValue)) {
              pathType = "RegularExpression";
              regexPaths.push(pathLabel);
            } else if (!pathValue.startsWith("/")) {
              pathValue = `/${pathValue}`;
            }

            const filters: RouteFilter[] = [];
            const comments: string[] = [];

            // A rule carrying RequestRedirect must not carry backendRefs, and
            // RequestRedirect and URLRewrite cannot both be on one rule.
            const redirectTarget = permanent ?? temporal;
            if (redirectTarget !== undefined) {
              const target = parseRedirectTarget(redirectTarget);
              const body: string[] = [];
              if (target.scheme) body.push(`scheme: ${yamlScalar(target.scheme)}`);
              if (target.hostname) body.push(`hostname: ${yamlScalar(target.hostname)}`);
              if (target.port !== undefined) body.push(`port: ${target.port}`);
              if (target.path) {
                body.push("path:", "  type: ReplaceFullPath", `  replaceFullPath: ${yamlScalar(target.path)}`);
              }
              body.push(`statusCode: ${permanent !== undefined ? 301 : 302}`);
              filters.push({ type: "RequestRedirect", body });
              rules.push({ matches: [{ pathType, pathValue, headers: [] }], filters, backends: [], comments });
              continue;
            }

            const rewriteBody: string[] = [];
            if (upstreamVhost) rewriteBody.push(`hostname: ${yamlScalar(upstreamVhost)}`);
            if (rewriteTarget !== undefined) {
              const captured = /\$\d/.test(rewriteTarget);
              const rawLiteral = rewriteTarget.replace(/\$\d+/g, "").replace(/\/+$/, "") || "/";
              const literal = rawLiteral.startsWith("/") ? rawLiteral : `/${rawLiteral}`;

              if (captured && !/^\/?\$\d+$/.test(rewriteTarget)) {
                // Something like /api/$1/x: the capture is in the middle, and
                // ReplacePrefixMatch can only swap the matched prefix.
                comments.push(
                  `rewrite-target was ${oneLine(rewriteTarget)}, which puts a capture group in the middle of the new path. ReplacePrefixMatch cannot do that.`,
                );
                rewriteLossy.push(`${where}: rewrite-target ${oneLine(rewriteTarget)} captures mid-path`);
              }

              if (pathType === "PathPrefix") {
                rewriteBody.push(
                  "path:",
                  "  type: ReplacePrefixMatch",
                  `  replacePrefixMatch: ${yamlScalar(literal)}`,
                );
              } else if (!captured) {
                // ReplacePrefixMatch requires exactly one PathPrefix match, and
                // the CRD's own CEL rule rejects the object otherwise. With no
                // capture group the annotation set the URI to a fixed value, so
                // ReplaceFullPath says the same thing and is legal here.
                rewriteBody.push(
                  "path:",
                  "  type: ReplaceFullPath",
                  `  replaceFullPath: ${yamlScalar(literal)}`,
                );
              } else {
                comments.push(
                  `rewrite-target was ${oneLine(rewriteTarget)} and this rule matches on ${pathType}. ReplacePrefixMatch is only valid beside a PathPrefix match, so no path rewrite is emitted here.`,
                );
                rewriteLossy.push(
                  `${where}: rewrite-target ${oneLine(rewriteTarget)} on a ${pathType} match`,
                );
              }

              if (!captured) {
                rewriteLossy.push(`${where}: rewrite-target ${oneLine(rewriteTarget)} has no capture group`);
              }
            }
            if (rewriteBody.length > 0) filters.push({ type: "URLRewrite", body: rewriteBody });

            if (forwardedPrefix) {
              filters.push({
                type: "RequestHeaderModifier",
                body: [
                  "set:",
                  "  - name: X-Forwarded-Prefix",
                  `    value: ${yamlScalar(forwardedPrefix)}`,
                ],
              });
            }

            rules.push({
              matches: [{ pathType, pathValue, headers: [] }],
              filters,
              backends: backend ? [backend] : [],
              backendRequestTimeout: timeout,
              comments,
            });
          }
        }

        if (appRoot) {
          rules.unshift({
            matches: [{ pathType: "Exact", pathValue: "/", headers: [] }],
            filters: [
              {
                type: "RequestRedirect",
                body: [
                  "path:",
                  "  type: ReplaceFullPath",
                  `  replaceFullPath: ${yamlScalar(appRoot)}`,
                  "statusCode: 302",
                ],
              },
            ],
            backends: [],
            comments: ["app-root: a request for / is redirected here."],
          });
        }

        if (ing.defaultBackend) {
          const backend = backendFrom(ing.defaultBackend, ing, `${where} defaultBackend`);
          defaultBackends.push(where);
          rules.push({
            matches: [{ pathType: "PathPrefix", pathValue: "/", headers: [] }],
            filters: [],
            backends: backend ? [backend] : [],
            comments: [
              "spec.defaultBackend became this catch-all. PathPrefix / is the",
              "lowest-precedence path match, so every other rule here wins over it.",
            ],
          });
        }

        if (rules.length === 0) continue;

        const hostnames = host === "" ? [] : [host, ...aliases];
        const sections: string[] = [];
        const tlsMatch = tlsListeners.find(
          (l) => (l.hostname ?? "") === host || l.hostname === undefined,
        );
        if (tlsMatch) sections.push(tlsMatch.name);
        if (!tlsMatch && hasHttp) sections.push("http");

        routes.push({
          name: dnsLabel(hosts.length === 1 ? ing.name : `${ing.name}-${host || "default"}`, "route"),
          namespace: ing.namespace,
          hostnames,
          sections,
          rules,
          gatewayName: group.name,
          gatewayNamespace: group.namespace,
          source: where,
        });
      }
    }

    // --- canary merge ------------------------------------------------------
    for (const canary of canaries) {
      const where = `${canary.namespace}/${canary.name}`;
      const weightRaw = canary.annotationMap["nginx.ingress.kubernetes.io/canary-weight"];
      const total = Number(canary.annotationMap["nginx.ingress.kubernetes.io/canary-weight-total"] ?? "100");
      const weight = Number(weightRaw);
      const header = canary.annotationMap["nginx.ingress.kubernetes.io/canary-by-header"];
      const headerValue = canary.annotationMap["nginx.ingress.kubernetes.io/canary-by-header-value"];

      let merged = false;

      for (const rule of canary.rules) {
        for (const entry of rule.paths) {
          const backend = backendFrom(entry.backend, canary, where);
          if (!backend) continue;

          const target = routes.find(
            (r) =>
              r.namespace === canary.namespace &&
              r.gatewayName === group.name &&
              (rule.host === "" ? r.hostnames.length === 0 : r.hostnames.includes(rule.host)),
          );
          if (!target) continue;

          const path = entry.path === "" ? "/" : entry.path;
          const targetRule = target.rules.find((r) => r.matches[0]?.pathValue === path);
          if (!targetRule || targetRule.backends.length === 0) continue;

          if (header) {
            // A header canary is a separate, more specific rule. Gateway API
            // orders by specificity, not by list position, so a rule with a
            // header match beats the same path without one regardless of
            // where it sits in the list.
            target.rules.unshift({
              matches: [
                {
                  pathType: targetRule.matches[0].pathType,
                  pathValue: path,
                  headers: [
                    {
                      name: header,
                      type: "Exact",
                      value: headerValue ?? "always",
                    },
                  ],
                },
              ],
              filters: [],
              backends: [backend],
              comments: [`canary-by-header from ${oneLine(where)}.`],
            });
          } else if (Number.isFinite(weight) && weight >= 0) {
            const scale = Number.isFinite(total) && total > 0 ? total : 100;
            for (const existing of targetRule.backends) {
              existing.weight = Math.max(0, scale - weight);
            }
            targetRule.backends.push({ ...backend, weight });
          } else {
            continue;
          }
          merged = true;
        }
      }

      if (merged) canaryMerged.push(where);
      else canaryOrphans.push(where);
    }
  }

  // --- findings from the walk ----------------------------------------------

  if (namedPortCount > 0) {
    add({
      id: "GW_BACKEND_PORT_NAME",
      severity: "high",
      lens: "validity",
      title: `${namedPortCount} backend${namedPortCount === 1 ? " uses" : "s use"} a port name, which HTTPRoute cannot express`,
      resource: "backendRefs[].port",
      detail:
        "Ingress has both service.port.number and service.port.name. BackendObjectReference has only port, typed as a port number, and there is no name field anywhere in it. The port has to be resolved against the Service before the route can work.",
      fix: "Look the number up and put it in: kubectl -n <namespace> get svc <name> -o jsonpath='{.spec.ports[?(@.name==\"http\")].port}'. The emitted backendRef has no port at all rather than a guess, so the route reports ResolvedRefs: False instead of applying and sending traffic somewhere unintended.",
      evidence: namedPortEvidence.join("\n"),
    });
  }

  if (implementationSpecific.length > 0) {
    add({
      id: "GW_PATHTYPE_IMPLEMENTATION_SPECIFIC",
      severity: "high",
      lens: "validity",
      title: `${implementationSpecific.length} path${implementationSpecific.length === 1 ? " uses" : "s use"} pathType ImplementationSpecific`,
      resource: "spec.rules[].http.paths[].pathType",
      detail:
        "ImplementationSpecific means whatever the controller decided, so it is a fact about a binary rather than about the manifest and cannot be translated faithfully. ingress-nginx reads the path as a PCRE regular expression when use-regex or rewrite-target is set and as a prefix otherwise; the AWS Load Balancer Controller treats it as an ALB path pattern with * wildcards; GCE treats it as a prefix. This tool assumed PathPrefix, or RegularExpression where the path contains regex syntax.",
      fix: "Decide per path which one it was, and test it. This is the mapping worth checking against real requests rather than reading.",
      evidence: implementationSpecific.join("\n"),
    });
  }

  if (missingPathType.length > 0) {
    add({
      id: "GW_PATHTYPE_MISSING",
      severity: "medium",
      lens: "validity",
      title: `${missingPathType.length} path${missingPathType.length === 1 ? " has" : "s have"} no pathType`,
      resource: "spec.rules[].http.paths[].pathType",
      detail:
        "pathType is required in networking.k8s.io/v1 and has no default, so these objects are not what the cluster holds: either they came from the beta API or the field was dropped somewhere. PathPrefix was assumed.",
      fix: "Set pathType on the Ingress first and confirm the behaviour has not changed, then convert.",
      evidence: missingPathType.join("\n"),
    });
  }

  if (regexPaths.length > 0) {
    add({
      id: "GW_PATH_REGEX",
      severity: "high",
      lens: "validity",
      title: `${regexPaths.length} path${regexPaths.length === 1 ? " is" : "s are"} a regular expression`,
      resource: "matches[].path.type",
      detail:
        "PathMatchType RegularExpression is Custom support in Gateway API, so a conformant implementation is allowed not to have it, and a route using it is then rejected rather than ignored. Where it does exist the engine is usually RE2, which has no lookahead, no lookbehind and no backreferences. nginx uses PCRE, which has all three.",
      fix: "Rewrite each pattern in RE2, or split it into PathPrefix and Exact rules. Precedence between rules is by specificity and not by the order they are listed in, so splitting does not need careful ordering.",
      evidence: regexPaths.join("\n"),
    });
  }

  if (rewriteLossy.length > 0) {
    add({
      id: "GW_REWRITE_SEMANTICS",
      severity: "medium",
      lens: "reliability",
      title: "ReplacePrefixMatch is not what rewrite-target did",
      resource: "URLRewrite",
      detail:
        "ingress-nginx sets the URI to exactly the annotation's value, so a rewrite-target of / with no capture group sends every request under the prefix to /. ReplacePrefixMatch swaps only the segment the match consumed and keeps the rest, so /api/v1/users arrives as /v1/users rather than as /. That is usually what was wanted and it is still a behaviour change. ReplacePrefixMatch also needs exactly one PathPrefix match beside it: the CRD's own validation rejects it next to an Exact or RegularExpression match, and the annotation applied to every path on the Ingress regardless of pathType.",
      fix: "Send a request with a long path through both and compare what the backend logs. A capture group in the middle of the replacement has no equivalent, and neither does a rewrite on a non-prefix match.",
      evidence: [...new Set(rewriteLossy)].join("\n"),
    });
  }

  if (resourceBackends.length > 0) {
    add({
      id: "GW_RESOURCE_BACKEND",
      severity: "medium",
      lens: "validity",
      title: `${resourceBackends.length} backend${resourceBackends.length === 1 ? " is" : "s are"} a resource reference, not a Service`,
      resource: "backend.resource",
      detail:
        "backend.resource points at an arbitrary object, which only the controller that defined the kind understands. A Gateway API backendRef can carry a group and kind too, so the shape survives, but whether the new controller knows that kind is a separate question.",
      fix: "Confirm the target implementation supports that backend kind. If it does not, the route reports ResolvedRefs: False with reason InvalidKind.",
      evidence: resourceBackends.join("\n"),
    });
  }

  if (canaryMerged.length > 0) {
    add({
      id: "GW_CANARY_MERGED",
      severity: "info",
      lens: "validity",
      title: `${canaryMerged.length} canary Ingress${canaryMerged.length === 1 ? "" : "es"} merged into the primary route`,
      resource: canaryMerged.join(", "),
      detail:
        "A canary Ingress shadows a primary one with the same host and path. Gateway API has no shadowing, so the split becomes weighted backendRefs on one rule and the canary object disappears. Weights are relative rather than percentages: the API sums them and divides.",
      fix: "Check the weights below. Note that a backendRef with weight 0 is still a valid reference and receives nothing, which is the clean way to leave a canary in place at zero traffic.",
    });
  }

  if (canaryOrphans.length > 0) {
    add({
      id: "GW_CANARY_ORPHAN",
      severity: "medium",
      lens: "validity",
      title: `${canaryOrphans.length} canary Ingress${canaryOrphans.length === 1 ? " has" : "es have"} no primary to merge into`,
      resource: canaryOrphans.join(", "),
      detail:
        "The canary annotation only means anything next to a non-canary Ingress claiming the same host and path in the same namespace. No match was found in this input, so nothing was merged and the canary produced no route.",
      fix: "Paste the primary Ingress alongside it. If there genuinely is no primary, the canary was doing nothing before the migration either.",
    });
  }

  if (defaultBackends.length > 0) {
    add({
      id: "GW_DEFAULT_BACKEND",
      severity: "medium",
      lens: "validity",
      title: `${defaultBackends.length} defaultBackend became a catch-all rule`,
      resource: defaultBackends.join(", "),
      detail:
        "There is no defaultBackend in Gateway API. A PathPrefix rule on / is the lowest-precedence path match, so it does the same job for the hostnames on its route. It does not do the other half: an Ingress default backend also caught requests for hosts the Ingress never listed, and a route scoped to hostnames cannot.",
      fix: "If that second behaviour mattered, add one more HTTPRoute with no hostnames attached to the same listener. It matches anything no other route claims.",
    });
  }

  // --- host collisions -----------------------------------------------------
  const hostOwners = new Map<string, Set<string>>();
  const pathOwners = new Map<string, Set<string>>();
  for (const ing of ingresses) {
    for (const rule of ing.rules) {
      const key = rule.host || "(no host)";
      const set = hostOwners.get(key) ?? new Set();
      set.add(`${ing.namespace}/${ing.name}`);
      hostOwners.set(key, set);
      for (const entry of rule.paths) {
        const pkey = `${key}${entry.path || "/"} (${entry.pathType ?? "no pathType"})`;
        const pset = pathOwners.get(pkey) ?? new Set();
        pset.add(`${ing.namespace}/${ing.name}`);
        pathOwners.set(pkey, pset);
      }
    }
  }

  const sharedHosts = [...hostOwners.entries()].filter(([, owners]) => owners.size > 1);
  if (sharedHosts.length > 0) {
    add({
      id: "GW_HOST_SHARED",
      severity: "info",
      lens: "validity",
      title: `${sharedHosts.length} host${sharedHosts.length === 1 ? " is" : "s are"} split across several Ingresses`,
      resource: sharedHosts.map(([host]) => host).join(", "),
      detail:
        "The controller merged these for you and nothing in the API said so. Gateway API specifies the merge instead: several HTTPRoutes attach to one listener and matching precedence is Exact path first, then the PathPrefix with the most characters, then method, then the most header matches, then the most query parameter matches. Ties go to the older creationTimestamp and then to the alphabetically first namespace and name.",
      fix: "Nothing to change, but note that rule order inside an HTTPRoute does not decide anything. A rule you expect to win needs a more specific match.",
      evidence: sharedHosts.map(([host, owners]) => `${host}: ${[...owners].join(", ")}`).join("\n"),
    });
  }

  const clashingPaths = [...pathOwners.entries()].filter(([, owners]) => owners.size > 1);
  if (clashingPaths.length > 0) {
    add({
      id: "GW_PATH_CONFLICT",
      severity: "high",
      lens: "reliability",
      title: `${clashingPaths.length} host and path pair${clashingPaths.length === 1 ? " is" : "s are"} claimed twice`,
      resource: clashingPaths.map(([key]) => key).join(", "),
      detail:
        "Two Ingresses claiming the same host and path is undefined under Ingress: the API accepts both because each is validated alone, and ingress-nginx settles it by creation timestamp with a log line most people never read. Gateway API resolves the same tie by creationTimestamp too, then alphabetically by namespace and name. Applying the converted routes in a different order than the Ingresses were created in can therefore swap which one wins.",
      fix: "Decide which one should win and make it the only claimant, before the cutover rather than after.",
      evidence: clashingPaths.map(([key, owners]) => `${key}: ${[...owners].join(", ")}`).join("\n"),
    });
  }

  // --- cross-namespace -----------------------------------------------------
  const crossNamespaceRoutes = groupList.filter((g) => g.routeNamespaces.length > 1);
  if (crossNamespaceRoutes.length > 0) {
    add({
      id: "GW_ROUTE_ATTACH_CROSS_NAMESPACE",
      severity: "high",
      lens: "validity",
      title: "Routes attach to a Gateway in another namespace, which is off by default",
      resource: crossNamespaceRoutes
        .map((g) => `Gateway/${g.name} in ${g.namespace} <- ${g.routeNamespaces.join(", ")}`)
        .join("; "),
      detail:
        "A listener's allowedRoutes.namespaces.from defaults to Same, so a Gateway created without it accepts routes only from its own namespace. Every route from anywhere else reports Accepted: False with reason NotAllowedByListeners and serves nothing. This is not a ReferenceGrant case: a grant has no effect on route attachment.",
      fix: "The emitted listeners use a Selector on kubernetes.io/metadata.name, which every namespace carries automatically since 1.21, so only the listed namespaces attach. Widen it to All only if you mean it: All lets any team in the cluster claim a hostname on your Gateway.",
    });
  }

  if (grantFinding.size > 0) {
    add({
      id: "GW_REFERENCEGRANT_NEEDED",
      severity: "high",
      lens: "validity",
      title: `${grantFinding.size} cross-namespace reference${grantFinding.size === 1 ? " needs" : "s need"} a ReferenceGrant`,
      resource: [...grants.keys()].map((ns) => `namespace ${ns}`).join(", "),
      detail:
        "Gateway API refuses a reference that crosses a namespace unless the target namespace has published a ReferenceGrant permitting it. This covers a Gateway's certificateRefs reaching a Secret and an HTTPRoute's backendRefs reaching a Service. Ingress had no such concept because it had no cross-namespace references, so this is entirely new and it is the most common reason a converted route applies cleanly and does nothing. The symptom is ResolvedRefs: False with reason RefNotPermitted on the object's status, and no event on the Secret or the Service.",
      fix: "The grants are emitted below. They belong in the target namespace, which usually means a different team applies them, so plan that before the cutover.",
      evidence: [...grantFinding].join("\n"),
    });
  }

  // --- the standing facts about the model ----------------------------------
  add({
    id: "GW_GATEWAYCLASS_IS_SEPARATE",
    severity: "info",
    lens: "validity",
    title: "An IngressClass becomes two objects, and you only create one of them",
    resource: groupList.map((g) => `GatewayClass ${g.className || "(unnamed)"}`).join(", "),
    detail:
      "GatewayClass is cluster-scoped and names the controller, which is the half the controller installs for you. Gateway is namespaced, owns the listeners and the addresses, and is the half you write. The GatewayClass below is commented out for that reason: creating a second one pointing at the same controllerName is a common way to end up with a Gateway nothing reconciles.",
    fix: "Run kubectl get gatewayclass and use the name you already have.",
  });

  add({
    id: "GW_LISTENER_ATTACHMENT",
    severity: "medium",
    lens: "security",
    title: "A route with no sectionName attaches to every compatible listener",
    resource: "parentRefs[].sectionName",
    detail:
      "parentRefs without a sectionName means the whole Gateway, so a route lands on the HTTP listener as well as the HTTPS one and the application answers unencrypted on port 80 next to its own redirect. Every route emitted here is pinned with sectionName for that reason.",
    fix: "Keep the sectionName. Remove it only when a route really should answer on every listener, and check port 80 with curl after the cutover either way.",
  });

  const redirectRoutes = groupList.filter((g) =>
    g.ingresses.some((ing) => {
      const force = truthy(ing.annotationMap["nginx.ingress.kubernetes.io/force-ssl-redirect"]);
      const ssl = ing.annotationMap["nginx.ingress.kubernetes.io/ssl-redirect"];
      return force || (ing.tls.some((t) => t.secretName !== "") && ssl !== "false");
    }),
  );
  if (redirectRoutes.length > 0) {
    add({
      id: "GW_SSL_REDIRECT_DEFAULT",
      severity: "high",
      lens: "security",
      title: "The HTTP to HTTPS redirect was a default, and there is no default here",
      resource: "Gateway listener http",
      detail:
        "ingress-nginx turns ssl-redirect on by itself as soon as spec.tls covers the host, so most Ingresses redirect without anyone writing an annotation. Gateway API does nothing of the kind. Miss this and port 80 either serves the application in the clear or returns 404, and nothing in any status says the redirect used to exist.",
      fix: "A redirect HTTPRoute pinned to the HTTP listener is emitted below. Keep it, or delete the HTTP listener so port 80 is closed rather than open and wrong.",
    });
  }

  if (ingresses.some((i) => i.tls.length > 0)) {
    add({
      id: "GW_TLS_MOVES_TO_LISTENER",
      severity: "info",
      lens: "validity",
      title: "The certificate moved from the route to the Gateway",
      resource: "spec.listeners[].tls.certificateRefs",
      detail:
        "spec.tls was per Ingress, so each team carried its own certificate. A listener is per Gateway, so the certificate is now the Gateway owner's. A listener with no hostname serves its certificate to anything that matches no more specific listener, and a wildcard listener loses to an exact one for a name they both cover: listener selection is by the most specific hostname, and only then does the route's own hostname matter.",
      fix: "Check who owns the Gateway namespace. Handing a certificate across a team boundary is a process change, not a manifest change.",
    });
  }

  // --- rendering -----------------------------------------------------------
  const documents: string[] = [];

  for (const group of groupList) {
    documents.push(renderGateway(group));
  }

  for (const [namespace, entry] of grants) {
    documents.push(renderReferenceGrant(namespace, entry));
  }

  for (const group of groupList) {
    const redirect = renderRedirectRoute(group);
    if (redirect) documents.push(redirect);
  }

  for (const route of routes) {
    documents.push(renderRoute(route));
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const highs = findings.filter((f) => f.severity === "high").length;
  const gatewayCount = groupList.length;

  const summary = `${ingresses.length} Ingress${ingresses.length === 1 ? "" : "es"} became ${gatewayCount} Gateway${gatewayCount === 1 ? "" : "s"} and ${routes.length} HTTPRoute${routes.length === 1 ? "" : "s"}${grants.size > 0 ? `, plus ${grants.size} ReferenceGrant${grants.size === 1 ? "" : "s"}` : ""}.`;

  return {
    verdict: {
      ok: criticals === 0,
      title:
        noneKeys.length > 0
          ? `Converted, and ${noneKeys.length} annotation${noneKeys.length === 1 ? " has" : "s have"} no Gateway API equivalent`
          : highs > 0
            ? `Converted, with ${highs} difference${highs === 1 ? "" : "s"} worth reading`
            : "Converted",
      detail:
        noneKeys.length > 0
          ? `${summary} The routing translates. ${noneKeys.length === 1 ? "One annotation does not, and it fails" : `${noneKeys.length} annotations do not, and they fail`} silently: ${noneKeys.slice(0, 4).join(", ")}${noneKeys.length > 4 ? `, and ${noneKeys.length - 4} more` : ""}.`
          : `${summary} ${extensionKeys.length > 0 ? `${extensionKeys.length} annotation${extensionKeys.length === 1 ? " needs" : "s need"} an implementation-specific extension or the experimental channel.` : "No annotation on this input is unmappable, which is unusual."}`,
    },
    findings,
    formatted: `${documents.join("\n---\n")}\n`,
    formattedLabel: "Gateway API manifests",
    formattedApply: false,
    formattedNote:
      "The GatewayClass is commented out because the controller installs it. Nothing here is a drop-in replacement: apply it alongside the Ingress, move one hostname's DNS at a time, and read the findings first. An annotation with no equivalent produces no error at any point in that sequence.",
  };
};

// --- renderers ---------------------------------------------------------------

/**
 * Best guess at the controllerName for a GatewayClass, purely so the commented
 * block is a useful starting point. It is commented out and the finding says
 * to check, because guessing wrong here is cheap and being confidently wrong
 * about an installed controller name is not.
 */
const CONTROLLER_NAMES: Array<[RegExp, string]> = [
  [/nginx/i, "gateway.nginx.org/nginx-gateway-controller"],
  [/traefik/i, "traefik.io/gateway-controller"],
  [/istio/i, "istio.io/gateway-controller"],
  [/haproxy/i, "haproxy.org/gateway-controller"],
  [/alb|aws/i, "gateway.k8s.aws/alb"],
  [/contour|envoy/i, "projectcontour.io/gateway-controller"],
  [/kong/i, "konghq.com/kic-gateway-controller"],
  [/cilium/i, "io.cilium/gateway-controller"],
];

const guessController = (className: string): string => {
  for (const [pattern, name] of CONTROLLER_NAMES) {
    if (pattern.test(className)) return name;
  }
  return "example.com/gateway-controller";
};

const renderGateway = (group: GatewayGroup): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);
  const className = group.className === "" ? "REPLACE-ME" : group.className;

  p("# GatewayClass is cluster-scoped and the controller almost always installs");
  p("# its own. Check before creating a second one:");
  p("#   kubectl get gatewayclass");
  p("#");
  p("# apiVersion: gateway.networking.k8s.io/v1");
  p("# kind: GatewayClass");
  p("# metadata:");
  p(`#   name: ${oneLine(className)}`);
  p("# spec:");
  p(`#   controllerName: ${guessController(group.className)}`);
  p("apiVersion: gateway.networking.k8s.io/v1");
  p("kind: Gateway");
  p("metadata:");
  p(`  name: ${yamlScalar(group.name)}`);
  p(`  namespace: ${yamlScalar(group.namespace)}`);
  p("spec:");
  p(`  gatewayClassName: ${yamlScalar(className)}`);
  p("  listeners:");

  const cross = group.routeNamespaces.length > 1;

  for (const listener of group.listeners) {
    p(`    - name: ${yamlScalar(listener.name)}`);
    p(`      protocol: ${listener.protocol}`);
    p(`      port: ${listener.port}`);
    if (listener.hostname) p(`      hostname: ${yamlScalar(listener.hostname)}`);
    if (listener.protocol === "HTTPS" && listener.secretName) {
      p("      tls:");
      p("        mode: Terminate");
      p("        certificateRefs:");
      p("          - kind: Secret");
      p(`            name: ${yamlScalar(listener.secretName)}`);
      if (listener.secretNamespace && listener.secretNamespace !== group.namespace) {
        p("            # Another namespace, so this needs a ReferenceGrant there.");
        p(`            namespace: ${yamlScalar(listener.secretNamespace)}`);
      }
    }
    p("      allowedRoutes:");
    p("        namespaces:");
    if (cross) {
      p("          # Same is the default, and it would reject every route below.");
      p("          from: Selector");
      p("          selector:");
      p("            matchExpressions:");
      p("              - key: kubernetes.io/metadata.name");
      p("                operator: In");
      p("                values:");
      for (const ns of group.routeNamespaces) p(`                  - ${yamlScalar(ns)}`);
    } else {
      p("          # Same is the default. It is written out because the day this");
      p("          # Gateway serves a second namespace, this is the line to change.");
      p("          from: Same");
    }
  }

  return out.join("\n");
};

const renderReferenceGrant = (
  namespace: string,
  entry: { from: Set<string>; to: Set<string> },
): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("# This belongs in the namespace being referenced, not in the referring one.");
  p("# Without it the reference is not an error on apply: the referring object");
  p("# reports ResolvedRefs: False with reason RefNotPermitted.");
  p("apiVersion: gateway.networking.k8s.io/v1beta1");
  p("kind: ReferenceGrant");
  p("metadata:");

  // Named after what it actually permits. A grant sitting in a namespace called
  // allow-from-gateway when its `from` is an HTTPRoute is the kind of detail
  // that makes somebody delete the wrong object six months later.
  const fromKinds = [...entry.from].map((f) => (f.startsWith("Gateway") ? "gateway" : "httproute"));
  const label =
    new Set(fromKinds).size === 1 ? `allow-from-${fromKinds[0]}` : "allow-cross-namespace";
  p(`  name: ${yamlScalar(dnsLabel(label, "allow-cross-namespace"))}`);
  p(`  namespace: ${yamlScalar(namespace)}`);
  p("spec:");
  p("  from:");
  for (const from of entry.from) {
    const isGateway = from.startsWith("Gateway");
    const ns = from.slice(from.lastIndexOf(" ") + 1);
    p("    - group: gateway.networking.k8s.io");
    p(`      kind: ${isGateway ? "Gateway" : "HTTPRoute"}`);
    p(`      namespace: ${yamlScalar(ns)}`);
  }
  p("  to:");
  for (const to of entry.to) {
    const isSecret = to.startsWith("Secret");
    const name = to.slice(to.indexOf(" ") + 1);
    p('    - group: ""');
    p(`      kind: ${isSecret ? "Secret" : "Service"}`);
    p(`      name: ${yamlScalar(name)}`);
  }

  return out.join("\n");
};

const renderRedirectRoute = (group: GatewayGroup): string | null => {
  const wants = group.ingresses.some((ing) => {
    const force = truthy(ing.annotationMap["nginx.ingress.kubernetes.io/force-ssl-redirect"]);
    const ssl = ing.annotationMap["nginx.ingress.kubernetes.io/ssl-redirect"];
    const haproxy = ing.annotationMap["haproxy-ingress.github.io/ssl-redirect"];
    return force || truthy(haproxy) || (ing.tls.some((t) => t.secretName !== "") && ssl !== "false");
  });
  if (!wants) return null;
  if (!group.listeners.some((l) => l.name === "http")) return null;

  const hostnames = [
    ...new Set(
      group.listeners
        .filter((l) => l.protocol === "HTTPS" && l.hostname)
        .map((l) => l.hostname as string),
    ),
  ];

  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("# ingress-nginx sent this redirect on its own once spec.tls covered the");
  p("# host. Gateway API has no such default, so it is a route.");
  p("apiVersion: gateway.networking.k8s.io/v1");
  p("kind: HTTPRoute");
  p("metadata:");
  p(`  name: ${yamlScalar(dnsLabel(`${group.name}-https-redirect`, "https-redirect"))}`);
  p(`  namespace: ${yamlScalar(group.namespace)}`);
  p("spec:");
  p("  parentRefs:");
  p(`    - name: ${yamlScalar(group.name)}`);
  p("      sectionName: http");
  if (hostnames.length > 0) {
    p("  hostnames:");
    for (const host of hostnames) p(`    - ${yamlScalar(host)}`);
  }
  p("  rules:");
  p("    - filters:");
  p("        - type: RequestRedirect");
  p("          requestRedirect:");
  p("            scheme: https");
  p("            # 301 and 302 are the only values the standard channel allows.");
  p("            statusCode: 301");

  return out.join("\n");
};

const renderRoute = (route: RouteObject): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p(`# From Ingress ${oneLine(route.source)}`);
  p("apiVersion: gateway.networking.k8s.io/v1");
  p("kind: HTTPRoute");
  p("metadata:");
  p(`  name: ${yamlScalar(route.name)}`);
  p(`  namespace: ${yamlScalar(route.namespace)}`);
  p("spec:");
  p("  parentRefs:");
  if (route.sections.length === 0) {
    p(`    - name: ${yamlScalar(route.gatewayName)}`);
    if (route.gatewayNamespace !== route.namespace) {
      p(`      namespace: ${yamlScalar(route.gatewayNamespace)}`);
    }
  }
  for (const section of route.sections) {
    p(`    - name: ${yamlScalar(route.gatewayName)}`);
    if (route.gatewayNamespace !== route.namespace) {
      p(`      namespace: ${yamlScalar(route.gatewayNamespace)}`);
    }
    p(`      sectionName: ${yamlScalar(section)}`);
  }

  if (route.hostnames.length > 0) {
    p("  hostnames:");
    for (const host of route.hostnames) p(`    - ${yamlScalar(host)}`);
  }

  p("  rules:");
  for (const rule of route.rules) {
    for (const comment of rule.comments) p(`    # ${oneLine(comment)}`);
    p("    - matches:");
    for (const match of rule.matches) {
      p("        - path:");
      p(`            type: ${match.pathType}`);
      p(`            value: ${yamlScalar(match.pathValue)}`);
      if (match.headers.length > 0) {
        p("          headers:");
        for (const header of match.headers) {
          p(`            - name: ${yamlScalar(header.name)}`);
          p(`              type: ${header.type}`);
          p(`              value: ${yamlScalar(header.value)}`);
        }
      }
    }

    if (rule.filters.length > 0) {
      p("      filters:");
      for (const filter of rule.filters) {
        p(`        - type: ${filter.type}`);
        p(`          ${FILTER_KEY[filter.type] ?? filter.type}:`);
        for (const line of filter.body) p(`            ${line}`);
      }
    }

    if (rule.backendRequestTimeout) {
      p("      timeouts:");
      p(`        backendRequest: ${yamlScalar(rule.backendRequestTimeout)}`);
    }

    if (rule.backends.length > 0) {
      p("      backendRefs:");
      for (const backend of rule.backends) {
        p(`        - name: ${yamlScalar(backend.name)}`);
        if (backend.group !== undefined) p(`          group: ${yamlScalar(backend.group)}`);
        if (backend.kind !== undefined) p(`          kind: ${yamlScalar(backend.kind)}`);
        if (backend.namespace) {
          p("          # Another namespace, so this needs a ReferenceGrant there.");
          p(`          namespace: ${yamlScalar(backend.namespace)}`);
        }
        if (backend.port !== undefined) {
          p(`          port: ${backend.port}`);
        } else if (backend.unresolvedPortName) {
          p(`          # The Ingress named this port ${oneLine(backend.unresolvedPortName)}.`);
          p("          # backendRefs has no port name field, so resolve it:");
          p(
            `          #   kubectl -n ${oneLine(route.namespace)} get svc ${oneLine(backend.name)} -o jsonpath='{.spec.ports[?(@.name=="${oneLine(backend.unresolvedPortName)}")].port}'`,
          );
          p("          # Left out on purpose: an unresolved reference reports");
          p("          # ResolvedRefs: False rather than routing to a guess.");
        }
        if (backend.weight !== undefined) p(`          weight: ${backend.weight}`);
      }
    }
  }

  return out.join("\n");
};
