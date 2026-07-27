// Ingress generator.
//
// An Ingress is the one Kubernetes object where most of the behaviour lives
// outside the spec: in the IngressClass, in the controller, and in a pile of
// annotations that Kubernetes itself never validates. So the failure mode is
// almost never a rejected manifest. It is an object that applies cleanly, gets
// no address, serves the wrong certificate, or routes to a path the backend
// has never heard of, with nothing in `kubectl describe` to say so.
//
// The traps this form is shaped around, all of them silent:
//
//  - **pathType is required and has no default.** It was optional in the beta
//    API, so an apiVersion bump alone produces a manifest the API server
//    rejects. Prefix, Exact and ImplementationSpecific are three different
//    matchers, and only the last one interprets a regex.
//  - **Class is set two ways.** `spec.ingressClassName` is the supported one,
//    `kubernetes.io/ingress.class` is the deprecated annotation, and when both
//    are present the API does not say which wins: the controller does, and
//    controllers disagree.
//  - **A wrong TLS secret is not an error.** ingress-nginx falls back to its
//    own self-signed certificate, so the symptom is a browser warning rather
//    than a failed apply, and the Ingress status stays empty.
//  - **Annotations belong to a controller, not to Kubernetes.** An
//    `nginx.ingress.kubernetes.io/*` annotation on a Traefik or ALB cluster is
//    ignored in silence, which reads exactly like the annotation not working.
//  - **rewrite-target discards whatever is not in a capture group.** A plain
//    Prefix path plus a rewrite is the most common way to send every request
//    to `/`.

import {
  readBool,
  readPairs,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface IngressPathRule {
  path: string;
  service: string;
  /** Kept as text because a backend port is a number *or* a name. */
  port: string;
}

export interface IngressSpec {
  name: string;
  namespace: string;
  controller: string;
  ingressClass: string;
  classMode: string;
  host: string;
  paths: IngressPathRule[];
  pathType: string;
  tls: boolean;
  tlsSecret: string;
  rewrite: boolean;
  defaultBackend: string;
  annotations: Array<[string, string]>;
}

/** Display names, so a note can say which controller it is talking about. */
const CONTROLLER_NAMES: Record<string, string> = {
  nginx: "ingress-nginx",
  traefik: "Traefik",
  alb: "the AWS Load Balancer Controller",
  haproxy: "HAProxy Ingress",
  other: "the controller you selected",
};

const controllerName = (spec: IngressSpec): string =>
  CONTROLLER_NAMES[spec.controller] ?? CONTROLLER_NAMES.other;

export const INGRESS_SECTIONS: SpecSection[] = [
  {
    legend: "Ingress",
    fields: [
      { name: "name", label: "Name", value: "web" },
      {
        name: "namespace",
        label: "Namespace",
        value: "default",
        hint: "The backend Service and the TLS Secret must both live here too. There is no cross-namespace reference in the Ingress API.",
      },
      {
        name: "controller",
        label: "Ingress controller",
        type: "select",
        value: "nginx",
        options: [
          { value: "nginx", label: "ingress-nginx (nginx.ingress.kubernetes.io)" },
          { value: "traefik", label: "Traefik" },
          { value: "alb", label: "AWS Load Balancer Controller (ALB)" },
          { value: "haproxy", label: "HAProxy Ingress" },
          { value: "other", label: "Something else" },
        ],
        hint: "Not a field in the manifest. It decides which annotations are worth emitting, because every one of them is read by exactly one controller.",
      },
      {
        name: "ingressClass",
        label: "Ingress class",
        value: "nginx",
        hint: "Must match an IngressClass object that exists: kubectl get ingressclass.",
      },
      {
        name: "classMode",
        label: "Declare the class using",
        type: "select",
        value: "field",
        options: [
          { value: "field", label: "spec.ingressClassName (supported since 1.18)" },
          { value: "annotation", label: "kubernetes.io/ingress.class (deprecated)" },
          { value: "both", label: "Both, to see the conflict" },
          { value: "none", label: "Neither: rely on the default IngressClass" },
        ],
        hint: "When both are set, which one wins is decided by the controller rather than by the API.",
      },
    ],
  },
  {
    legend: "Routing",
    fields: [
      {
        name: "host",
        label: "Host",
        value: "app.example.com",
        placeholder: "app.example.com",
        hint: "Leave empty to match any Host header. A wildcard is allowed as the leftmost label only, and covers exactly one label.",
      },
      {
        name: "paths",
        label: "Paths",
        type: "textarea",
        rows: 3,
        value: "/=web:80\n/api=api:8080",
        hint: "One path=service:port per line. A non-numeric port is emitted as port.name and must match a named port on the Service.",
      },
      {
        name: "pathType",
        label: "pathType",
        type: "select",
        value: "Prefix",
        options: [
          { value: "Prefix", label: "Prefix: whole path segments" },
          { value: "Exact", label: "Exact: the string and nothing else" },
          {
            value: "ImplementationSpecific",
            label: "ImplementationSpecific: the controller decides",
          },
        ],
        hint: "Required on every path in networking.k8s.io/v1, with no default. A regex path only works under ImplementationSpecific.",
      },
    ],
  },
  {
    legend: "TLS",
    fields: [
      {
        name: "tls",
        label: "Terminate TLS at the controller",
        type: "checkbox",
        checked: true,
      },
      {
        name: "tlsSecret",
        label: "Certificate secret name",
        value: "web-tls",
        hint: "Type kubernetes.io/tls, with tls.crt and tls.key, in this Ingress's namespace. A missing or wrong secret is not an error: the controller serves its own self-signed certificate instead.",
      },
    ],
  },
  {
    legend: "Controller behaviour",
    hint: "Everything here is controller-specific. Kubernetes neither validates nor implements any of it.",
    fields: [
      {
        name: "rewrite",
        label: "Strip the path prefix before the backend sees it",
        type: "checkbox",
        hint: "ingress-nginx only. Adds rewrite-target and gives each path the capture group the rewrite needs, which is the half that is usually missing.",
      },
      {
        name: "defaultBackend",
        label: "Default backend",
        placeholder: "fallback:80",
        hint: "service:port for requests matching no rule here. This is spec.defaultBackend, renamed from spec.backend in v1.",
      },
      {
        name: "annotations",
        label: "Extra annotations",
        type: "textarea",
        rows: 3,
        placeholder: "nginx.ingress.kubernetes.io/proxy-body-size=50m",
        hint: "One key=value per line. Values are quoted, because annotations are map[string]string and an unquoted 50 or true is a Go unmarshalling error.",
      },
    ],
  },
];

/**
 * An Ingress rule with an empty `paths` list is rejected by the API server,
 * so an empty field falls back to one path rather than emitting a document
 * that reads as finished and cannot apply.
 */
const DEFAULT_PATHS: IngressPathRule[] = [{ path: "/", service: "web", port: "80" }];

const readPathRules = (data: FormData): IngressPathRule[] => {
  const rules = readPairs(data, "paths")
    .map(([path, backend]) => {
      // Split at the first colon: a Service name can never contain one, and
      // the remainder is the port whether it is a number or a name.
      const colon = backend.indexOf(":");
      const service = (colon === -1 ? backend : backend.slice(0, colon)).trim();
      const port = colon === -1 ? "" : backend.slice(colon + 1).trim();
      return { path, service, port: port === "" ? "80" : port };
    })
    .filter((rule) => rule.service !== "");

  return rules.length === 0 ? DEFAULT_PATHS : rules;
};

export const readIngressSpec = (data: FormData): IngressSpec => ({
  name: readText(data, "name", "web"),
  namespace: readText(data, "namespace", "default"),
  controller: readText(data, "controller", "nginx"),
  ingressClass: readText(data, "ingressClass"),
  classMode: readText(data, "classMode", "field"),
  host: readText(data, "host"),
  paths: readPathRules(data),
  pathType: readText(data, "pathType", "Prefix"),
  tls: readBool(data, "tls"),
  tlsSecret: readText(data, "tlsSecret", "tls-secret"),
  rewrite: readBool(data, "rewrite"),
  defaultBackend: readText(data, "defaultBackend"),
  annotations: readPairs(data, "annotations"),
});

/** Whether the nginx rewrite annotations are worth emitting at all. */
const rewriting = (spec: IngressSpec): boolean => spec.rewrite && spec.controller === "nginx";

/**
 * Characters that only mean something if the path is read as a regular
 * expression. `.` is deliberately absent: a literal dot in `/logo.png` is
 * ordinary, and flagging it would be inventing a finding.
 */
const REGEX_CHARS = /[()[\]{}+?^$|\\]/;

/**
 * ingress-nginx rewrites the URI to exactly the annotation's value, so
 * anything from the original request that should survive has to come out of a
 * capture group in the path. This is the half people leave out, and the result
 * is every request landing on `/`.
 *
 * Both branches produce exactly two groups, so a single `/$2` works for every
 * path on the Ingress. The root path gets an empty group rather than `(/|$)`
 * because the API server requires a non-empty path to start with `/`, even
 * under ImplementationSpecific.
 */
export const withCaptureGroup = (path: string): string => {
  if (REGEX_CHARS.test(path)) return path; // already written by hand, leave it
  const base = path.replace(/\/+$/, "");
  return base === "" ? "/()(.*)" : `${base}(/|$)(.*)`;
};

/**
 * Annotation values are always quoted. Annotations are `map[string]string`
 * exactly like a ConfigMap, so an unquoted `50` or `true` is rejected with a
 * Go unmarshalling error that never names the key. This is the same call the
 * .env converter made: quote all of them rather than deciding case by case
 * which ones look like strings already.
 */
const annotationValue = (value: string): string =>
  `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const backendBlock = (service: string, port: string, indent: string): string[] => {
  const numeric = /^[0-9]+$/.test(port);
  return [
    `${indent}service:`,
    `${indent}  name: ${yamlScalar(service)}`,
    `${indent}  port:`,
    // port.number and port.name are mutually exclusive, and the API server
    // rejects an object carrying both.
    numeric ? `${indent}    number: ${port}` : `${indent}    name: ${yamlScalar(port)}`,
  ];
};

/** Classification of a host string, used by both the notes and the explainer. */
export type HostShape = "empty" | "plain" | "wildcard" | "invalid-wildcard";

export const hostShape = (host: string): HostShape => {
  if (host === "") return "empty";
  if (!host.includes("*")) return "plain";
  // IsWildcardDNS1123Subdomain: the value has to start with "*." and the
  // remainder has to be an ordinary subdomain. So one wildcard, leftmost.
  return /^\*\.[^*]+$/.test(host) ? "wildcard" : "invalid-wildcard";
};

export const generateIngress = (spec: IngressSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const hasClass = spec.ingressClass !== "";
  const wantsField = hasClass && (spec.classMode === "field" || spec.classMode === "both");
  const wantsAnnotation =
    hasClass && (spec.classMode === "annotation" || spec.classMode === "both");
  const doesRewrite = rewriting(spec);

  const annotations: Array<[string, string]> = [];
  if (wantsAnnotation) annotations.push(["kubernetes.io/ingress.class", spec.ingressClass]);
  if (doesRewrite) annotations.push(["nginx.ingress.kubernetes.io/rewrite-target", "/$2"]);
  annotations.push(...spec.annotations);

  p("apiVersion: networking.k8s.io/v1");
  p("kind: Ingress");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);

  if (annotations.length > 0) {
    p("  annotations:");
    if (wantsAnnotation && spec.classMode === "both") {
      p("    # Both this and spec.ingressClassName below are set. Which one the");
      p("    # controller honours is not defined by the API. Keep one.");
    }
    annotations.forEach(([key, value]) => p(`    ${key}: ${annotationValue(value)}`));
  }

  p("spec:");

  if (wantsField) {
    p(`  ingressClassName: ${yamlScalar(spec.ingressClass)}`);
  } else if (spec.classMode === "none" || !hasClass) {
    p("  # No class is named, so this is served only if an IngressClass is");
    p('  # marked ingressclass.kubernetes.io/is-default-class: "true".');
  }

  if (spec.defaultBackend !== "") {
    const colon = spec.defaultBackend.indexOf(":");
    const service = (colon === -1 ? spec.defaultBackend : spec.defaultBackend.slice(0, colon)).trim();
    const port = colon === -1 ? "80" : spec.defaultBackend.slice(colon + 1).trim() || "80";
    p("  # spec.backend in the beta API. Renamed here, and it only catches");
    p("  # requests that match no rule on this Ingress.");
    p("  defaultBackend:");
    backendBlock(service, port, "    ").forEach(p);
  }

  if (spec.tls) {
    p("  tls:");
    if (spec.host === "") {
      // hosts is optional, and omitting it makes the secret the controller's
      // default certificate for anything that matches no other tls entry.
      p("    # No hosts listed, so this certificate is used for any request");
      p("    # that does not match another entry.");
      p(`    - secretName: ${yamlScalar(spec.tlsSecret)}`);
    } else {
      p("    - hosts:");
      p(`        - ${yamlScalar(spec.host)}`);
      p(`      secretName: ${yamlScalar(spec.tlsSecret)}`);
    }
  }

  p("  rules:");
  if (spec.host === "") {
    p("    # No host, so this rule matches every Host header that reaches the");
    p("    # controller, including its load balancer address.");
    p("    - http:");
  } else {
    p(`    - host: ${yamlScalar(spec.host)}`);
    p("      http:");
  }
  p("        paths:");

  for (const rule of spec.paths) {
    const path = doesRewrite ? withCaptureGroup(rule.path) : rule.path;
    // A rewritten path is a regex, and only ImplementationSpecific is read as
    // one. Leaving it on Prefix would compare those characters literally.
    const pathType = doesRewrite ? "ImplementationSpecific" : spec.pathType;
    p(`          - path: ${yamlScalar(path)}`);
    // yamlScalar rather than raw. A <select> constrains this in a browser,
    // but generate() takes a string and must never emit unparseable YAML.
    p(`            pathType: ${yamlScalar(pathType)}`);
    p("            backend:");
    backendBlock(rule.service, rule.port, "              ").forEach(p);
  }

  return `${out.join("\n")}\n`;
};

export const ingressNotes = (spec: IngressSpec): string[] => {
  const notes: string[] = [];
  const doesRewrite = rewriting(spec);
  const shape = hostShape(spec.host);

  notes.push(
    "pathType is required on every path in networking.k8s.io/v1 and has no default, which is why bumping a beta Ingress to v1 produces a manifest the API server rejects. Prefix matches on whole path segments split by /, so /api matches /api, /api/ and /api/v1 but not /apiary. Exact matches the string and nothing else, so /api does not match /api/. ImplementationSpecific hands the decision to the controller, which is what a regex path needs and what makes the manifest non-portable.",
  );

  const literalRegex = spec.paths.filter((rule) => REGEX_CHARS.test(rule.path));
  if (!doesRewrite && spec.pathType !== "ImplementationSpecific" && literalRegex.length > 0) {
    notes.push(
      `The path ${literalRegex[0].path} contains regular expression characters and pathType is ${spec.pathType}. Under Prefix and Exact the path is compared as text, so those characters are matched literally and the rule matches nothing. A regex path is only interpreted as one under ImplementationSpecific, and on ingress-nginx it additionally needs either rewrite-target or nginx.ingress.kubernetes.io/use-regex set to true.`,
    );
  }

  if (spec.ingressClass === "" && spec.classMode !== "none") {
    notes.push(
      "No class name was given, so neither spec.ingressClassName nor the annotation could be written. Fill the class field in, or switch the class mode to Neither so the choice is deliberate.",
    );
  } else if (spec.classMode === "field") {
    notes.push(
      `spec.ingressClassName is the supported way to name a controller, added in 1.18. The IngressClass object called ${spec.ingressClass} has to exist: check with kubectl get ingressclass. If it does not, no controller claims this Ingress, it never gets an ADDRESS, and nothing anywhere reports an error.`,
    );
  } else if (spec.classMode === "annotation") {
    notes.push(
      "kubernetes.io/ingress.class has been deprecated since 1.18. Some controllers still read it, some ignore it outright, and which ones do is a version-by-version question rather than a rule. Use spec.ingressClassName unless you are pinned to a controller build that predates it.",
    );
  } else if (spec.classMode === "both") {
    notes.push(
      "Both spec.ingressClassName and the deprecated kubernetes.io/ingress.class annotation are set. The API does not define which one wins: each controller decided for itself, and they do not agree. In the worst case two controllers each claim the Ingress and the same host is served from two load balancers with different certificates. Set exactly one.",
    );
  } else {
    notes.push(
      'Neither the field nor the annotation names a class, so this Ingress is picked up only if the cluster has an IngressClass marked ingressclass.kubernetes.io/is-default-class: "true". Plenty of clusters have none. Either way the object applies cleanly and simply never gets an address.',
    );
  }

  if (spec.tls) {
    notes.push(
      `spec.tls points at the Secret ${spec.tlsSecret}. It has to exist in namespace ${spec.namespace}, the same namespace as this Ingress, because an Ingress cannot reference a Secret in another one. It has to be of type kubernetes.io/tls and carry both tls.crt and tls.key. If it is missing, in the wrong namespace or the wrong type, ingress-nginx does not fail: it serves its own default self-signed certificate, so the site answers on 443 with a browser warning and the Ingress status says nothing at all.`,
    );
  } else {
    notes.push(
      "There is no spec.tls, so the controller serves this host over plain HTTP, session cookies and request bodies included. Our own Kubernetes validator reports that below, which is the honest result rather than a generator hiding its output from itself.",
    );
  }

  if (shape === "wildcard") {
    const bare = spec.host.slice(2);
    notes.push(
      `${spec.host} is a wildcard host, and a wildcard stands for exactly one label, on the left. It matches a.${bare}. It does not match ${bare}, because that is one label short, and it does not match a.b.${bare}, because that is one label too many. Add a second rule for the apex if you need it. The certificate follows the same rule: a ${spec.host} certificate does not cover ${bare}.`,
    );
  } else if (shape === "invalid-wildcard") {
    notes.push(
      `${spec.host} is not a valid Ingress host. A wildcard has to be the leftmost label and there may be only one of them, so *.example.com and *.eu.example.com are accepted while a.*.example.com, *example.com and *.*.example.com are all rejected by the API server.`,
    );
  } else if (shape === "empty") {
    notes.push(
      "The rule carries no host, so it matches any Host header that reaches the controller, including the load balancer's own DNS name and its address. That is right for a catch-all and rarely right for an application, and it will collide with every other hostless rule on the same controller.",
    );
  }

  notes.push(
    `Ingress annotations belong to a controller, not to Kubernetes. nginx.ingress.kubernetes.io/rewrite-target is read by ingress-nginx and by nothing else: on Traefik or on an AWS ALB it is ignored in silence, with no error, no event and no log line, so the Ingress looks correct and behaves as though the annotation were absent. Watch the prefix too. ingress-nginx and NGINX Inc's own controller are separate projects using nginx.ingress.kubernetes.io/ and nginx.org/, and annotations do not carry across.`,
  );

  if (doesRewrite) {
    const sample = spec.paths.find((rule) => rule.path !== "/") ?? spec.paths[0];
    notes.push(
      `rewrite-target is set to /$2 and every path has been given the capture group it needs: ${sample.path} became ${withCaptureGroup(sample.path)}, with pathType ImplementationSpecific. This is the part that gets left out. ingress-nginx rewrites the URI to exactly the annotation value, so a plain Prefix path of /api with a rewrite-target of / sends every request to / and the rest of the URL is thrown away. The two groups are what carry it through: /api/v1/x arrives at the backend as /v1/x.`,
    );
  } else if (spec.rewrite) {
    notes.push(
      `Path rewriting was asked for, but the selected controller is ${controllerName(spec)}, which does not read nginx annotations, so nothing has been emitted for it. On Traefik the equivalent is a Middleware with stripPrefix or replacePathRegex, referenced from traefik.ingress.kubernetes.io/router.middlewares. On HAProxy Ingress it is haproxy-ingress.github.io/rewrite-target. The AWS Load Balancer Controller has no rewrite at all: an ALB can redirect but not rewrite, so the backend sees the full path and the prefix has to be handled in the application.`,
    );
  }

  if (spec.defaultBackend !== "") {
    notes.push(
      "spec.defaultBackend takes requests that match none of the rules on this Ingress. It was spec.backend in extensions/v1beta1 and networking.k8s.io/v1beta1 and was renamed in v1, so an old manifest copied forward is either rejected by server-side field validation as an unknown field or, with validation turned off, applied with no default backend at all. It is also scoped to this object: a request for a host that no Ingress claims still lands on the controller's own default backend.",
    );
  }

  const named = spec.paths.filter((rule) => !/^[0-9]+$/.test(rule.port));
  if (named.length > 0) {
    notes.push(
      `The backend port ${named[0].port} is not a number, so it is emitted as port.name. That name has to match the name of a port on the Service, not on the container, and a Service port name is an IANA_SVC_NAME: at most 15 characters, lowercase alphanumeric and hyphens, with at least one letter. A name matching nothing produces an Ingress with no endpoints behind it rather than an error.`,
    );
  }

  notes.push(
    "Two Ingresses claiming the same host and path is undefined behaviour. The API accepts both, because each object is validated on its own. ingress-nginx settles it by creation timestamp, oldest wins, and logs that the path is already defined by the other Ingress. Other controllers choose differently. Splitting one host across several Ingresses is normal and supported, as long as no two of them claim the same path.",
  );

  notes.push(
    `The backend Services have to be in namespace ${spec.namespace}, alongside the Ingress: there is no cross-namespace backend in this API. That, and the annotation sprawl above, is why Gateway API exists. Ingress is feature-frozen at v1, so anything past host and path routing is controller-specific, and new routing work is going into HTTPRoute instead.`,
  );

  return notes;
};
