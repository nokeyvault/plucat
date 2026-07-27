// Kubernetes naming rules, which are five different rules wearing one costume.
//
// The reason this is worth writing: the rule changes per field, and the failure
// is either a Go regex printed at you or nothing at all. A ConfigMap called
// api.internal is fine and a Service with the same name is rejected. A
// Deployment called 1st-api is fine and a Service called 1st-api is rejected. A
// CronJob is capped at 52 characters and nothing in the manifest says why. A
// label value cannot hold an image reference, which is exactly what people put
// in app.kubernetes.io/version. All of it is decidable from the pasted text.
//
// Two halves in one file because they share the character-level checker and the
// caret rendering: validateResourceNames() for metadata.name and the other name
// fields, validateLabels() for labels and annotations.
//
// Nothing here builds markup. Every user-derived string leaves as text on a
// Finding and is rendered through textContent by findings.ts.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding, Severity } from "./findings";

// ---------------------------------------------------------------------------
// The rules themselves
// ---------------------------------------------------------------------------

export type NameRuleId = "subdomain" | "label1123" | "label1035";

interface NameRule {
  /** What to call it in the output. These names are worth showing: they are
   *  what the API server's own error message says. */
  label: string;
  max: number;
  /** The regex Kubernetes applies, quoted verbatim so it can be searched for. */
  pattern: string;
  /** Whether dots are part of the alphabet. This is the whole difference
   *  between a subdomain and a label, and it is where Service names break. */
  dots: boolean;
  /** RFC 1035 labels have to start with a letter. The others take a digit. */
  letterFirst: boolean;
  where: string;
}

const RULES: Record<NameRuleId, NameRule> = {
  subdomain: {
    label: "RFC 1123 subdomain",
    max: 253,
    pattern: "[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*",
    dots: true,
    letterFirst: false,
    where: "most objects: Deployment, ConfigMap, Secret, Ingress, PVC",
  },
  label1123: {
    label: "RFC 1123 label",
    max: 63,
    pattern: "[a-z0-9]([-a-z0-9]*[a-z0-9])?",
    dots: false,
    letterFirst: false,
    where: "Namespaces, container names, volume names",
  },
  label1035: {
    label: "RFC 1035 label",
    max: 63,
    pattern: "[a-z]([-a-z0-9]*[a-z0-9])?",
    dots: false,
    letterFirst: true,
    where: "Service names",
  },
};

/** 1-based position in the string being checked, and why it is wrong. */
interface Violation {
  /** Stable id. The first violation supplies the finding id. */
  id: string;
  /** 1-based character position, or 0 when the whole string is the problem. */
  position: number;
  message: string;
}

const isAlnum = (c: string): boolean => c >= "a" && c <= "z" || c >= "0" && c <= "9";

/**
 * Every reason `name` fails `rule`, each with the exact character position.
 *
 * All of them are collected rather than stopping at the first, because the
 * common paste has two problems at once (an underscore and a capital) and
 * fixing one at a time is two round trips.
 */
const checkName = (name: string, rule: NameRule): Violation[] => {
  if (name === "") {
    return [{ id: "K8S_NAME_EMPTY", position: 0, message: "the name is empty" }];
  }

  const violations: Violation[] = [];

  if (name.length > rule.max) {
    violations.push({
      id: "K8S_NAME_TOO_LONG",
      // The first character past the limit is a real position, and it is the
      // one to cut at, so it is more useful than pointing at character 1.
      position: rule.max + 1,
      message: `${name.length} characters, and an ${rule.label} stops at ${rule.max}`,
    });
  }

  for (let i = 0; i < name.length; i++) {
    const c = name[i]!;
    const at = i + 1;
    if (isAlnum(c) || c === "-") continue;
    if (c === ".") {
      if (rule.dots) continue;
      violations.push({
        id: "K8S_NAME_DOT_IN_LABEL",
        position: at,
        message: `a dot, and an ${rule.label} is a single DNS label with no dots in it`,
      });
      continue;
    }
    if (c >= "A" && c <= "Z") {
      violations.push({
        id: "K8S_NAME_UPPERCASE",
        position: at,
        message: `"${c}" is uppercase, and object names are lowercase only`,
      });
      continue;
    }
    if (c === "_") {
      violations.push({
        id: "K8S_NAME_UNDERSCORE",
        position: at,
        message: 'an underscore, which no object name allows (a label value and a ConfigMap key do, which is where the habit comes from)',
      });
      continue;
    }
    if (c === " " || c === "\t") {
      violations.push({
        id: "K8S_NAME_WHITESPACE",
        position: at,
        message: "whitespace inside the name",
      });
      continue;
    }
    violations.push({
      id: "K8S_NAME_INVALID_CHAR",
      position: at,
      message: `"${c}" is not in the alphabet for an ${rule.label}`,
    });
  }

  const inAlphabet = (c: string) => isAlnum(c) || c === "-" || (rule.dots && c === ".");

  if (rule.dots) {
    // For a subdomain the start and end rules apply to every dot-separated
    // piece, not only to the whole string, so `api..prod` and `api.-prod` are
    // both rejected while looking harmless.
    let offset = 0;
    const pieces = name.split(".");
    pieces.forEach((piece, index) => {
      const start = offset + 1;
      if (piece === "") {
        violations.push({
          id: "K8S_NAME_EMPTY_SEGMENT",
          position: index === 0 ? 1 : Math.max(start - 1, 1),
          message:
            "a dot with nothing on one side of it: every dot-separated piece needs at least one character",
        });
      } else {
        const first = piece[0]!;
        const last = piece[piece.length - 1]!;
        if (inAlphabet(first) && !isAlnum(first)) {
          violations.push({
            id: "K8S_NAME_EDGE_CHAR",
            position: start,
            message: `"${first}" cannot start a piece of the name, which has to begin with a letter or a digit`,
          });
        }
        if (piece.length > 1 && inAlphabet(last) && !isAlnum(last)) {
          violations.push({
            id: "K8S_NAME_EDGE_CHAR",
            position: offset + piece.length,
            message: `"${last}" cannot end a piece of the name, which has to end with a letter or a digit`,
          });
        }
      }
      offset += piece.length + 1;
    });
  } else {
    const first = name[0]!;
    const last = name[name.length - 1]!;
    if (rule.letterFirst && inAlphabet(first) && !(first >= "a" && first <= "z")) {
      violations.push({
        id: "K8S_NAME_LEADING_DIGIT",
        position: 1,
        message: `"${first}" cannot start an ${rule.label}, which has to begin with a letter (a digit is fine everywhere else)`,
      });
    } else if (inAlphabet(first) && !isAlnum(first)) {
      violations.push({
        id: "K8S_NAME_EDGE_CHAR",
        position: 1,
        message: `"${first}" cannot start the name, which has to begin with a letter or a digit`,
      });
    }
    if (name.length > 1 && inAlphabet(last) && !isAlnum(last)) {
      violations.push({
        id: "K8S_NAME_EDGE_CHAR",
        position: name.length,
        message: `"${last}" cannot end the name, which has to end with a letter or a digit`,
      });
    }
  }

  return violations.sort((a, b) => a.position - b.position);
};

/**
 * Kubernetes bounds a subdomain name at 253 in total and says nothing about the
 * pieces between the dots. DNS does bound them, at 63 octets, so a name the API
 * server accepts can still fail to resolve. Reported separately from the
 * violations because the object is created either way.
 */
const oversizedSegments = (name: string): number[] =>
  name
    .split(".")
    .map((piece, index, all) => ({
      length: piece.length,
      start: all.slice(0, index).reduce((sum, p) => sum + p.length + 1, 0) + 1,
    }))
    .filter((piece) => piece.length > 63)
    .map((piece) => piece.start);

/**
 * A corrected form, but only when it is obvious and only when it validates.
 *
 * Running the candidate back through checkName is the point: a Service name
 * starting with a digit has no obvious repair, so nothing is offered rather
 * than something invented.
 */
const suggestName = (name: string, rule: NameRule): string | null => {
  let out = name.toLowerCase();
  // Spaces and underscores are what people type where a hyphen belongs.
  out = out.replace(/[\s_]+/g, "-");
  out = rule.dots ? out.replace(/[^a-z0-9.-]/g, "-") : out.replace(/[^a-z0-9-]/g, "-");

  const trimEdges = (piece: string) =>
    piece.replace(/^[^a-z0-9]+/, "").replace(/[^a-z0-9]+$/, "");

  out = rule.dots
    ? out.split(".").map(trimEdges).filter((piece) => piece !== "").join(".")
    : trimEdges(out);

  if (out.length > rule.max) out = trimEdges(out.slice(0, rule.max));
  if (out === "" || out === name) return null;
  return checkName(out, rule).length === 0 ? out : null;
};

/**
 * Port names are a fourth rule: IANA service names. 15 characters, at least
 * one letter, and no two hyphens in a row. `8080` is not a legal port name,
 * which surprises people the first time a multi-port Service is rejected.
 */
const checkPortName = (name: string): Violation[] => {
  if (name === "") {
    return [{ id: "K8S_PORT_NAME_EMPTY", position: 0, message: "the port name is empty" }];
  }
  const violations: Violation[] = [];

  if (name.length > 15) {
    violations.push({
      id: "K8S_PORT_NAME_TOO_LONG",
      position: 16,
      message: `${name.length} characters, and a port name stops at 15`,
    });
  }

  let hasLetter = false;
  for (let i = 0; i < name.length; i++) {
    const c = name[i]!;
    if (c >= "a" && c <= "z") {
      hasLetter = true;
      continue;
    }
    if (c >= "0" && c <= "9") continue;
    if (c === "-") {
      if (name[i - 1] === "-") {
        violations.push({
          id: "K8S_PORT_NAME_DOUBLE_HYPHEN",
          position: i + 1,
          message: "two hyphens in a row, which a port name does not allow",
        });
      }
      continue;
    }
    violations.push({
      id: "K8S_PORT_NAME_INVALID_CHAR",
      position: i + 1,
      message: `"${c}" is not allowed in a port name, which takes lowercase letters, digits and hyphens`,
    });
  }

  if (!hasLetter) {
    violations.push({
      id: "K8S_PORT_NAME_NO_LETTER",
      position: 0,
      message: "no letter anywhere in it, and a port name has to contain at least one",
    });
  }
  if (name.startsWith("-")) {
    violations.push({
      id: "K8S_PORT_NAME_EDGE_CHAR",
      position: 1,
      message: "a port name cannot begin with a hyphen",
    });
  }
  if (name.length > 1 && name.endsWith("-")) {
    violations.push({
      id: "K8S_PORT_NAME_EDGE_CHAR",
      position: name.length,
      message: "a port name cannot end with a hyphen",
    });
  }

  return violations.sort((a, b) => a.position - b.position);
};

/**
 * The value with a caret under each offending character, the way a compiler
 * prints one. Long values drop the caret art, since a caret 180 columns along
 * is unreadable, and give the positions in words instead.
 */
const pointerBlock = (value: string, violations: Violation[]): string => {
  const wide = value.length > 72;
  const out: string[] = [wide ? `${value.slice(0, 69)}...` : value];
  for (const v of violations) {
    if (!wide && v.position > 0 && v.position <= value.length) {
      out.push(`${" ".repeat(v.position - 1)}^ position ${v.position}: ${v.message}`);
    } else if (v.position > 0) {
      out.push(`position ${v.position}: ${v.message}`);
    } else {
      out.push(v.message);
    }
  }
  return out.join("\n");
};

// ---------------------------------------------------------------------------
// Which rule applies to which kind
// ---------------------------------------------------------------------------

/**
 * Kinds whose name is NOT the ordinary 253 character subdomain. Everything
 * absent from this table gets `subdomain`, which is the correct default: the
 * API server validates the great majority of names with NameIsDNSSubdomain.
 */
const KIND_RULE: Record<string, NameRuleId> = {
  Service: "label1035",
  Namespace: "label1123",
  Node: "subdomain",
};

/** kubectl short names, so `svc/api` in a pasted list is understood. */
const KIND_ALIAS: Record<string, string> = {
  svc: "Service",
  services: "Service",
  service: "Service",
  ns: "Namespace",
  namespace: "Namespace",
  namespaces: "Namespace",
  deploy: "Deployment",
  deployment: "Deployment",
  deployments: "Deployment",
  sts: "StatefulSet",
  statefulset: "StatefulSet",
  ds: "DaemonSet",
  daemonset: "DaemonSet",
  cj: "CronJob",
  cronjob: "CronJob",
  job: "Job",
  jobs: "Job",
  po: "Pod",
  pod: "Pod",
  pods: "Pod",
  cm: "ConfigMap",
  configmap: "ConfigMap",
  secret: "Secret",
  ing: "Ingress",
  ingress: "Ingress",
  pvc: "PersistentVolumeClaim",
  sa: "ServiceAccount",
  serviceaccount: "ServiceAccount",
};

const canonicalKind = (raw: string): string => {
  const trimmed = raw.trim();
  return KIND_ALIAS[trimmed.toLowerCase()] ?? trimmed;
};

/**
 * A limit lower than the rule's own, because a controller builds another
 * object's name out of this one. This is where the surprises live: the name
 * passes validation and the thing it generates does not.
 */
interface DerivedLimit {
  id: string;
  max: number;
  severity: Severity;
  /** Shown in the table next to the name. */
  short: string;
  detail: string;
  fix: string;
}

const derivedLimit = (
  kind: string,
  ctx: { replicas?: number },
): DerivedLimit | null => {
  switch (kind) {
    case "CronJob":
      return {
        id: "K8S_NAME_CRONJOB_52",
        max: 52,
        severity: "high",
        short: "52 (Job name headroom)",
        detail:
          "Each run's Job is named <cronjob>-<minutes since the epoch>, which adds 11 characters, and a Job name stops at 63. The API server enforces the resulting 52 on the CronJob itself, so this is rejected at apply time rather than at the first run.",
        fix: "Shorten the name to 52 characters or fewer.",
      };
    case "Job":
      return {
        id: "K8S_NAME_JOB_63",
        max: 63,
        severity: "critical",
        short: "63 (pod label)",
        detail:
          "A Job name is validated as a 253 character subdomain, so the object is created. The controller then copies the name into the job-name label on every pod it creates, and a label value stops at 63 characters, so the pods are rejected and the Job sits at 0 completions with the reason only in its events.",
        fix: "Keep the name to 63 characters or fewer. The Kubernetes documentation says the same thing: a Job name should follow the stricter DNS label rules even though the field accepts a subdomain.",
      };
    case "Deployment":
      return {
        id: "K8S_NAME_DEPLOYMENT_HEADROOM",
        max: 46,
        severity: "medium",
        short: "46 (pod name headroom)",
        detail:
          "Pod names are built as <deployment>-<pod-template-hash>-<5 characters>, which is up to 17 characters of suffix on top of the name. The API server's name generator caps a generated name at 63 by truncating the base to 58 first, so the pods are still created and their names stop containing the whole Deployment name. Anything that reads the pod name back, a log filter or a per-pod alert, loses the part that was cut.",
        fix: "Keep the name to 46 characters or fewer if you want the full name to survive into the pod name.",
      };
    case "StatefulSet": {
      // Pods are <sts>-<ordinal> and each pod name becomes a DNS label in the
      // governing Service, so the ordinal's width is part of the limit. Using
      // the declared replica count makes the number exact instead of assumed.
      const highest = Math.max((ctx.replicas ?? 10) - 1, 0);
      const digits = String(highest).length;
      return {
        id: "K8S_NAME_STATEFULSET_HEADROOM",
        max: 63 - 1 - digits,
        severity: "high",
        short: `${63 - 1 - digits} (pod DNS name)`,
        detail: `Pods are named <statefulset>-<ordinal> and each one gets a DNS record of its own, so the pod name has to be a single DNS label of 63 characters or fewer. With the highest ordinal at ${highest}, that leaves ${63 - 1 - digits} characters for the name.`,
        fix: `Shorten the name to ${63 - 1 - digits} characters or fewer.`,
      };
    }
    case "DaemonSet":
      return {
        id: "K8S_NAME_DAEMONSET_HEADROOM",
        max: 57,
        severity: "medium",
        short: "57 (pod name headroom)",
        detail:
          "Pods are named <daemonset>-<5 characters>. The generated name is capped at 63 by truncating the base to 58, so a longer name still runs and its pods no longer carry the whole name.",
        fix: "Keep the name to 57 characters or fewer to keep the pod names readable.",
      };
    case "Pod":
      return {
        id: "K8S_NAME_POD_HOSTNAME",
        max: 63,
        severity: "low",
        short: "63 (hostname)",
        detail:
          "A pod name is validated as a 253 character subdomain, but the pod's hostname defaults to its name and a hostname is a DNS label. The kubelet truncates anything past 63 characters, so the name inside the container stops matching the name in kubectl.",
        fix: "Keep the name to 63 characters, or set spec.hostname explicitly.",
      };
    default:
      return null;
  }
};

// ---------------------------------------------------------------------------
// Reading the input
// ---------------------------------------------------------------------------

const MANIFEST_HINT = /^\s*(apiVersion|kind|metadata)\s*:/m;

const unquote = (text: string): string => {
  const t = text.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1);
  }
  return t;
};

/**
 * Line attribution for values pulled out of a parsed manifest.
 *
 * js-yaml hands back objects with no positions, so the line is recovered by
 * finding the first not-yet-claimed line that reads `field: value`. Claiming
 * each line once keeps repeated values (three containers all named `app`) on
 * separate lines instead of all pointing at the first one.
 */
const makeLineFinder = (src: string) => {
  const lines = src.split("\n");
  const used = new Set<number>();

  return (field: string, value: string): number | undefined => {
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue;
      const text = lines[i]!.trim().replace(/^-\s+/, "");
      const colon = text.indexOf(":");
      if (colon < 0) continue;
      if (unquote(text.slice(0, colon)) !== field) continue;
      // Only a heuristic for attribution: a `#` inside a quoted value would be
      // cut here, which is harmless, since nothing but the line number depends
      // on it.
      const rest = unquote(text.slice(colon + 1).replace(/\s+#.*$/, ""));
      if (rest !== value) continue;
      used.add(i);
      return i + 1;
    }
    return undefined;
  };
};

interface ParsedDocs {
  docs: Record<string, any>[];
  /** Set when the input looked like YAML and did not parse. */
  parseError?: string;
}

/** Parse, flattening `kind: List` so `kubectl get -o yaml` output works. */
const parseDocs = (src: string): ParsedDocs => {
  const docs: Record<string, any>[] = [];
  try {
    loadAll(src, (doc) => {
      if (!doc || typeof doc !== "object") return;
      const record = doc as Record<string, any>;
      if (Array.isArray(record.items) && String(record.kind ?? "").endsWith("List")) {
        for (const item of record.items) {
          if (item && typeof item === "object") docs.push(item as Record<string, any>);
        }
        return;
      }
      docs.push(record);
    });
  } catch (err) {
    return { docs: [], parseError: err instanceof Error ? err.message : String(err) };
  }
  return { docs };
};

/** A scalar read out of YAML, keeping whether it arrived as a string. */
interface Scalar {
  text: string;
  /** False when YAML produced a number or a boolean. Both fields here are
   *  typed string in the Go structs, so an unquoted 1.24 is a hard error. */
  isString: boolean;
}

const scalar = (value: unknown): Scalar | null => {
  if (typeof value === "string") return { text: value, isString: true };
  if (typeof value === "number" || typeof value === "boolean") {
    return { text: String(value), isString: false };
  }
  return null;
};

// ---------------------------------------------------------------------------
// validateResourceNames
// ---------------------------------------------------------------------------

interface NameCheck {
  value: Scalar;
  /** What holds it: "Service/api", or "line 3" for a pasted list. */
  owner: string;
  /** Which field: "metadata.name", "spec.ports[0].name". */
  field: string;
  rule: NameRuleId | "portname";
  kind?: string;
  derived?: DerivedLimit | null;
  line?: number;
  /** Set for a bare list entry with no kind, where the cross-rule note applies. */
  kindless?: boolean;
}

/**
 * The API server's name generator, in two numbers.
 *
 * `names.SimpleNameGenerator` caps a generated name at 63, appends 5 random
 * alphanumeric characters, and therefore truncates the base to 58 first. Both
 * numbers are needed in three places, so they are named rather than written
 * out each time: the 63 ceiling is what makes some derived limits unreachable
 * through generateName, and the 5 is the difference between the limit on the
 * name and the budget left for the base.
 */
const GENERATED_BASE = 58;
/** Stand-in for the random part. Alphanumeric, so it is valid under every rule. */
const GENERATED_SAMPLE = "abcde";
const GENERATED_SUFFIX = GENERATED_SAMPLE.length;

const ruleLabelOf = (id: NameRuleId | "portname"): string =>
  id === "portname" ? "IANA service name" : RULES[id].label;

const limitOf = (check: NameCheck): number =>
  check.rule === "portname" ? 15 : RULES[check.rule].max;

const collectNameChecks = (
  doc: Record<string, any>,
  findLine: (field: string, value: string) => number | undefined,
  checks: NameCheck[],
  findings: Finding[],
): void => {
  const kind = canonicalKind(String(doc.kind ?? ""));
  const meta = (doc.metadata ?? {}) as Record<string, any>;
  const name = scalar(meta.name);
  const owner = `${kind || "object"}/${name?.text ?? "(unnamed)"}`;

  // One derived limit per document, shared by metadata.name and
  // metadata.generateName. Both end up as the same object's name, so measuring
  // them against two separately computed limits would be a way for the two
  // paths to drift, which is exactly how the generateName gap got in.
  const derived = derivedLimit(kind, {
    replicas: typeof doc.spec?.replicas === "number" ? doc.spec.replicas : undefined,
  });

  if (name) {
    checks.push({
      value: name,
      owner,
      field: "metadata.name",
      rule: KIND_RULE[kind] ?? "subdomain",
      kind,
      derived,
      line: findLine("name", name.text),
    });
  }

  const generate = scalar(meta.generateName);
  if (generate) {
    const rule = RULES[KIND_RULE[kind] ?? "subdomain"];
    // The generator truncates the base to 58 and appends 5 random alphanumeric
    // characters, so what has to be valid is base + 5 characters, not the base.
    const sample = `${generate.text.slice(0, GENERATED_BASE)}${GENERATED_SAMPLE}`;
    const violations = checkName(sample, rule);
    // Claimed once and reused. findLine marks each line as used so repeated
    // values land on separate lines, so calling it twice for the same field
    // gives the second caller undefined.
    const generateLine = findLine("generateName", generate.text);
    findings.push({
      id: "K8S_NAME_GENERATENAME",
      severity: violations.length > 0 ? "high" : "info",
      lens: "validity",
      title:
        violations.length > 0
          ? `${owner} generateName "${generate.text}" produces an invalid name`
          : `${owner} uses generateName, which kubectl apply does not support`,
      resource: `${owner} metadata.generateName`,
      line: generateLine,
      detail:
        "The server truncates the base to 58 characters and appends 5 random ones, so the result is always 63 characters or fewer and always ends in a letter or digit. kubectl apply cannot use it: apply needs a name to diff against, so it fails with \"resource name may not be empty\". kubectl create works, and so does a Job created from a CronJob." +
        (violations.length > 0
          ? ` Here the generated name would be invalid: ${violations.map((v) => v.message).join("; ")}.`
          : ""),
      fix:
        violations.length > 0
          ? "Fix the base so that base + 5 alphanumeric characters is a valid name."
          : "Use kubectl create, not kubectl apply, for this object.",
      evidence: `${generate.text}<5 random characters>`,
    });

    // The derived limits apply to the generated name as well, and for a while
    // they did not. A CronJob with a 55 character base returned a green verdict
    // with an info note, while the same 55 characters in metadata.name tripped
    // K8S_NAME_CRONJOB_52. The limit is real either way: the API server
    // generates the name before it validates the object, so it is the 60
    // character generated name that gets measured against 52 and rejected.
    //
    // Measured against the generated name rather than the base, and the same
    // DerivedLimit row is used, so the id and the severity match what
    // metadata.name reports. Rewriting either per kind here was rejected: two
    // tables saying the same thing is how they come to disagree.
    //
    // Which of the six rows this can actually fire on, since the arithmetic
    // decides it rather than a hand-kept list:
    //   CronJob      52, and it fires. This is an apply-time rejection.
    //   StatefulSet  63 minus the ordinal width, and it fires: the pod name is
    //                <name>-<ordinal> and has to stay one DNS label.
    //   Deployment   46, and DaemonSet 57, both fire. The pods are still
    //                created and their names stop carrying the whole name.
    //   Job          63, and Pod 63, which can never fire: the generator caps
    //                at 58 + 5, so a generated name is 63 characters at most.
    //                Left to the arithmetic rather than excluded by name, so a
    //                future row that lowers either limit is covered.
    //
    // Skipped when the sample is already invalid, matching the metadata.name
    // path: the object is rejected on the characters and headroom advice on top
    // of that is noise.
    if (violations.length === 0 && derived && sample.length > derived.max) {
      // What the base has to come down to, rather than the name: the base is
      // the only part the visitor controls.
      const baseBudget = derived.max - GENERATED_SUFFIX;
      findings.push({
        id: derived.id,
        severity: derived.severity,
        lens: "reliability",
        title: `${owner} generateName produces a ${sample.length} character name, past the ${derived.max} this kind really has`,
        resource: `${owner} metadata.generateName`,
        line: generateLine,
        detail: `${derived.detail} The name is generated rather than written: the base is truncated to ${GENERATED_BASE} characters and ${GENERATED_SUFFIX} random ones are appended, which is ${sample.length} characters here. Nothing in the manifest states that length, which is why this one is easy to miss.`,
        fix:
          baseBudget > 0
            ? `Shorten the base to ${baseBudget} characters or fewer, so the base plus the ${GENERATED_SUFFIX} random characters stays within ${derived.max}.`
            : derived.fix,
        // The caret marks where the *base* runs out, not where the name does.
        // Pointing at character derived.max + 1 of the base would be off by the
        // 5 appended characters and would read as though the base had that much
        // room.
        evidence:
          baseBudget > 0 && baseBudget < generate.text.length
            ? `${generate.text}<${GENERATED_SUFFIX} random characters>\n${" ".repeat(Math.min(baseBudget, 70))}^ character ${baseBudget + 1} of the base: with ${GENERATED_SUFFIX} characters appended, the ${derived.max} budget is already spent here`
            : `${generate.text}<${GENERATED_SUFFIX} random characters>`,
      });
    }
  }

  const namespace = scalar(meta.namespace);
  if (namespace) {
    checks.push({
      value: namespace,
      owner,
      field: "metadata.namespace",
      rule: "label1123",
      line: findLine("namespace", namespace.text),
    });
  }

  // Pod template fields. Container, initContainer and volume names are all
  // validated as DNS labels, which is stricter than the object name above them,
  // so `my_app` is a legal ConfigMap name and an illegal container name.
  const podSpec: Record<string, any> | null =
    kind === "Pod"
      ? (doc.spec ?? null)
      : kind === "CronJob"
        ? (doc.spec?.jobTemplate?.spec?.template?.spec ?? null)
        : (doc.spec?.template?.spec ?? null);

  if (podSpec) {
    const containers = [
      ...(Array.isArray(podSpec.containers) ? podSpec.containers : []),
      ...(Array.isArray(podSpec.initContainers) ? podSpec.initContainers : []),
    ];
    for (const container of containers) {
      const cname = scalar((container as Record<string, any>).name);
      if (cname) {
        checks.push({
          value: cname,
          owner,
          field: "containers[].name",
          rule: "label1123",
          line: findLine("name", cname.text),
        });
      }
      const ports = Array.isArray((container as Record<string, any>).ports)
        ? (container as Record<string, any>).ports
        : [];
      for (const port of ports) {
        const pname = scalar((port as Record<string, any>).name);
        if (pname) {
          checks.push({
            value: pname,
            owner,
            field: "containers[].ports[].name",
            rule: "portname",
            line: findLine("name", pname.text),
          });
        }
      }
    }

    for (const volume of Array.isArray(podSpec.volumes) ? podSpec.volumes : []) {
      const vname = scalar((volume as Record<string, any>).name);
      if (vname) {
        checks.push({
          value: vname,
          owner,
          field: "volumes[].name",
          rule: "label1123",
          line: findLine("name", vname.text),
        });
      }
    }
  }

  if (kind === "Service") {
    for (const port of Array.isArray(doc.spec?.ports) ? doc.spec.ports : []) {
      const pname = scalar((port as Record<string, any>).name);
      if (pname) {
        checks.push({
          value: pname,
          owner,
          field: "spec.ports[].name",
          rule: "portname",
          line: findLine("name", pname.text),
        });
      }
    }
  }
};

/** One line of a pasted list: `api`, `svc/api`, `Service: api`, with comments. */
const parseListLine = (raw: string): { kind?: string; value: string } | null => {
  let text = raw.trim();
  if (text === "" || text.startsWith("#")) return null;
  text = text.replace(/\s+#.*$/, "").trim();
  if (text === "") return null;

  const slash = text.indexOf("/");
  const colon = text.indexOf(":");

  // `svc/api` only counts as kind/name when the left side is a kind we know.
  // Otherwise it is a subdomain name with a slash in it, which is its own error.
  if (slash > 0) {
    const left = text.slice(0, slash).trim();
    if (KIND_ALIAS[left.toLowerCase()] || /^[A-Z][A-Za-z]+$/.test(left)) {
      return { kind: canonicalKind(left), value: text.slice(slash + 1).trim() };
    }
  }
  if (colon > 0) {
    const left = text.slice(0, colon).trim();
    if (KIND_ALIAS[left.toLowerCase()] || /^[A-Z][A-Za-z]+$/.test(left)) {
      return { kind: canonicalKind(left), value: unquote(text.slice(colon + 1)) };
    }
  }
  return { value: unquote(text) };
};

export const validateResourceNames = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste names one per line, optionally as kind/name so the right rule is used, or paste the manifests themselves and every name field in them is checked.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const checks: NameCheck[] = [];
  const findLine = makeLineFinder(src);
  let mode: "manifest" | "list" = "list";

  if (MANIFEST_HINT.test(src)) {
    const { docs, parseError } = parseDocs(src);
    if (parseError) {
      // Falling back to a line scan rather than giving up: a manifest that does
      // not parse is exactly when someone wants to know whether the name is the
      // problem. The note says the check was partial.
      findings.push({
        id: "K8S_NAME_YAML_UNPARSED",
        severity: "info",
        lens: "validity",
        title: "The YAML did not parse, so the names were read line by line",
        resource: "input",
        detail: `js-yaml reported: ${parseError}. Every "name:" line was still checked, but the kind each name belongs to is unknown, so the stricter Service and Namespace rules were not applied.`,
        fix: "Fix the YAML and run this again to get the per-kind rules. The YAML validator on this site names the line.",
      });
      src.split("\n").forEach((line, index) => {
        const match = /^\s*(?:-\s+)?name\s*:\s*(.+?)\s*$/.exec(line);
        if (!match) return;
        const value = unquote(match[1]!.replace(/\s+#.*$/, ""));
        if (value === "" || value.startsWith("{") || value.startsWith("&")) return;
        checks.push({
          value: { text: value, isString: true },
          owner: `line ${index + 1}`,
          field: "name",
          rule: "subdomain",
          kindless: true,
          line: index + 1,
        });
      });
    } else if (docs.length > 0) {
      mode = "manifest";
      for (const doc of docs) collectNameChecks(doc, findLine, checks, findings);
    }
  }

  if (mode === "list" && checks.length === 0) {
    src.split("\n").forEach((line, index) => {
      const parsed = parseListLine(line);
      if (!parsed) return;
      const kind = parsed.kind;
      checks.push({
        value: { text: parsed.value, isString: true },
        owner: kind ? `${kind}/${parsed.value}` : `line ${index + 1}`,
        field: kind ? "metadata.name" : "name",
        rule: kind ? (KIND_RULE[kind] ?? "subdomain") : "subdomain",
        kind,
        derived: kind ? derivedLimit(kind, {}) : null,
        kindless: !kind,
        line: index + 1,
      });
    });
  }

  // A document can carry something worth reporting and still hold no name to
  // measure: a Pod with metadata.generateName and no metadata.name is the case
  // that found this, since collectNameChecks pushes K8S_NAME_GENERATENAME as a
  // finding rather than as a row. Guarding on checks.length alone returned "No
  // names found" and dropped the findings already collected. The alternative was
  // to push the generated sample as a NameCheck, which was rejected: it would put
  // a name the visitor never wrote into the table as though they had.
  if (checks.length === 0 && findings.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No names found",
        detail:
          "Nothing here looks like a name or a manifest. Paste one name per line, or paste the objects and every metadata.name, container name, volume name and port name in them is checked.",
      },
      findings: [],
    };
  }

  let invalid = 0;
  const rows: string[][] = [
    ["NAME", "WHERE", "RULE", "LEN", "LIMIT", "VERDICT"],
  ];

  for (const check of checks) {
    const value = check.value.text;
    const ruleLabel = ruleLabelOf(check.rule);
    const violations =
      check.rule === "portname" ? checkPortName(value) : checkName(value, RULES[check.rule]);

    const limit = check.derived ? Math.min(check.derived.max, limitOf(check)) : limitOf(check);

    rows.push([
      value.length > 44 ? `${value.slice(0, 41)}...` : value,
      check.field,
      ruleLabel,
      String(value.length),
      check.derived ? check.derived.short : String(limitOf(check)),
      violations.length === 0
        ? check.derived && value.length > check.derived.max
          ? "over the derived limit"
          : "ok"
        : "invalid",
    ]);

    if (!check.value.isString) {
      findings.push({
        id: "K8S_NAME_NOT_A_STRING",
        severity: "high",
        lens: "validity",
        title: `${check.field} on ${check.owner} is not quoted, so YAML made it a ${Number.isNaN(Number(value)) ? "boolean" : "number"}`,
        resource: `${check.owner} ${check.field}`,
        line: check.line,
        detail:
          "Every one of these fields is a string in the API types. An unquoted 1.24 or true parses as a YAML number or boolean, and the API server rejects the object with a Go unmarshalling error that does not name the field.",
        fix: `Quote it: ${check.field.split(".").pop()}: "${value}".`,
      });
    }

    if (violations.length > 0) {
      invalid++;
      const primary = violations[0]!;
      const suggestion =
        check.rule === "portname" ? null : suggestName(value, RULES[check.rule]);

      findings.push({
        id: primary.id,
        severity: "high",
        lens: "validity",
        title: `${check.owner}: "${value.length > 40 ? `${value.slice(0, 37)}...` : value}" has ${primary.message}`,
        resource: `${check.owner} ${check.field}`,
        line: check.line,
        detail:
          `${check.field} on ${check.kind ? `a ${check.kind}` : "this object"} is validated as an ${ruleLabel}${
            check.rule === "portname"
              ? ": 15 characters at most, lowercase letters, digits and single hyphens, and at least one letter"
              : `, which is ${RULES[check.rule].pattern} with a maximum of ${RULES[check.rule].max} characters`
          }. ` +
          (violations.length > 1
            ? `${violations.length} things are wrong with it: ${violations.map((v) => `position ${v.position || 1}, ${v.message}`).join("; ")}.`
            : `The API server rejects it at apply time.`),
        fix: suggestion
          ? `Use ${suggestion}.`
          : primary.id === "K8S_NAME_LEADING_DIGIT"
            ? "Start it with a letter. There is no mechanical fix worth suggesting here, since prefixing or reordering changes what the name means."
            : "Correct the characters marked above.",
        evidence: pointerBlock(value, violations),
      });
      continue;
    }

    // Valid, and still worth a word when a controller lowers the limit.
    if (check.derived && value.length > check.derived.max) {
      findings.push({
        id: check.derived.id,
        severity: check.derived.severity,
        lens: check.derived.severity === "critical" ? "reliability" : "reliability",
        title: `${check.owner} is ${value.length} characters, past the ${check.derived.max} this kind really has`,
        resource: `${check.owner} ${check.field}`,
        line: check.line,
        detail: check.derived.detail,
        fix: check.derived.fix,
        evidence: `${value}\n${" ".repeat(Math.min(check.derived.max, 70))}^ character ${check.derived.max + 1}, where the headroom runs out`,
      });
    }

    for (const start of check.rule === "subdomain" ? oversizedSegments(value) : []) {
      findings.push({
        id: "K8S_NAME_SEGMENT_OVER_63",
        severity: "low",
        lens: "validity",
        title: `${check.owner} has a piece between dots longer than 63 characters`,
        resource: `${check.owner} ${check.field}`,
        line: check.line,
        detail:
          "Kubernetes bounds a subdomain name at 253 characters in total and says nothing about the pieces between the dots. DNS does bound them, at 63 octets, so this name is accepted by the API server and cannot be resolved if anything ever turns it into a hostname.",
        fix: `Split or shorten the piece starting at character ${start}.`,
      });
    }

    // The cross-rule note, only for a bare name with no kind attached. With a
    // kind we already know which rule applies and repeating it would be noise.
    if (check.kindless) {
      const notes: string[] = [];
      if (value.includes(".")) {
        notes.push(
          "it contains a dot, so it can name a ConfigMap, a Secret or a Deployment, and cannot name a Service or a Namespace: those become a single DNS label",
        );
      }
      if (/^[0-9]/.test(value)) {
        notes.push(
          "it starts with a digit, so it cannot name a Service: a Service name is an RFC 1035 label and has to start with a letter",
        );
      }
      if (value.length > 63) {
        notes.push(
          `it is ${value.length} characters, so it cannot name a Service, a Namespace or a Job, all of which stop at 63`,
        );
      }
      if (notes.length > 0) {
        findings.push({
          id: "K8S_NAME_RULE_DEPENDS_ON_KIND",
          severity: "info",
          lens: "validity",
          title: `"${value}" is valid for some kinds and not others`,
          resource: check.owner,
          line: check.line,
          detail: `Checked against the RFC 1123 subdomain rule, which is what most objects use, and it passes. ${notes.map((n) => n[0]!.toUpperCase() + n.slice(1)).join(". ")}.`,
          fix: "Write the line as kind/name, for example service/api, to have the exact rule applied.",
        });
      }
    }
  }

  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => row[column]!.length)),
  );
  const table = rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column]!),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");

  const serious = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;

  // Reached when the only thing said about the input came from a field that is
  // not itself a name, generateName so far. "0 names checked, all valid" would
  // be a true sentence that reads as a pass, and a table with a header and no
  // rows is worse than no table.
  const nothingMeasured = checks.length === 0;

  return {
    verdict: {
      ok: invalid === 0 && serious === 0,
      title: nothingMeasured
        ? serious === 0
          ? `No name to check, ${findings.length} note${findings.length === 1 ? "" : "s"} on this object`
          : `No name to check, and ${serious} thing${serious === 1 ? "" : "s"} that will still cause a failure`
        : invalid === 0
          ? serious === 0
            ? `${checks.length} name${checks.length === 1 ? "" : "s"} checked, all valid`
            : `${checks.length} name${checks.length === 1 ? "" : "s"} are valid and ${serious} will still cause a failure`
          : `${invalid} of ${checks.length} name${checks.length === 1 ? "" : "s"} would be rejected`,
      detail: nothingMeasured
        ? "Nothing here carries a metadata.name, so there was no name to measure against a rule. The name-shaped fields that are present are reported below."
        : invalid === 0 && serious === 0
          ? "Every name matches the rule for the field it sits in. What this cannot see: whether the name is already taken in that namespace, and whether anything else references the old name."
          : "Each one below carries the rule it broke and the character position that broke it. The rule differs per field, so a name being fine in one place says nothing about the next.",
    },
    findings,
    formatted: nothingMeasured ? undefined : table,
    formattedLabel: "Every name, with the rule that applies to it",
    formattedNote:
      "LIMIT is the effective limit, which for a CronJob, a Job, a StatefulSet, a DaemonSet and a Deployment is lower than the field's own maximum because a controller builds another object's name out of this one.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// Labels and annotations
// ---------------------------------------------------------------------------

/** What the API server sums across every annotation on one object. */
const ANNOTATION_BUDGET = 256 * 1024;

const RECOMMENDED = [
  "name",
  "instance",
  "version",
  "component",
  "part-of",
  "managed-by",
];

/**
 * Prefixes under the reserved domains that Kubernetes itself defines, so a key
 * using one is reported as a Kubernetes key rather than as a mistake. The list
 * exists to keep the reserved-prefix rule from firing on ordinary manifests:
 * a false positive on topology.kubernetes.io/zone would cost more trust than
 * the rule earns.
 */
const KNOWN_PREFIXES = new Set([
  "app.kubernetes.io",
  "apps.kubernetes.io",
  "batch.kubernetes.io",
  "controller.kubernetes.io",
  "deployment.kubernetes.io",
  "endpointslice.kubernetes.io",
  "kubectl.kubernetes.io",
  "node.kubernetes.io",
  "pod-security.kubernetes.io",
  "scheduler.alpha.kubernetes.io",
  "service.kubernetes.io",
  "statefulset.kubernetes.io",
  "topology.kubernetes.io",
  "volume.kubernetes.io",
  "cluster-autoscaler.kubernetes.io",
  "admissionregistration.k8s.io",
  "autoscaling.k8s.io",
  "networking.k8s.io",
  "node.k8s.io",
  "policy.k8s.io",
  "rbac.authorization.k8s.io",
  "scheduling.k8s.io",
  "snapshot.storage.k8s.io",
  "storage.k8s.io",
]);

const KNOWN_BARE_KEYS = new Set([
  "kubernetes.io/os",
  "kubernetes.io/arch",
  "kubernetes.io/hostname",
  "kubernetes.io/metadata.name",
  "kubernetes.io/change-cause",
  "kubernetes.io/description",
  "kubernetes.io/ingress.class",
  "kubernetes.io/tls-acme",
  "kubernetes.io/service-account.name",
  "kubernetes.io/egress-bandwidth",
  "kubernetes.io/ingress-bandwidth",
  "kubernetes.io/enforce-mountable-secrets",
  "kubernetes.io/limit-ranger",
  "kubernetes.io/psp",
  "kubernetes.io/cluster-service",
  "kubernetes.io/legacy-token-last-used",
]);

/**
 * The 63 character part: a label value, and the part of a key after the slash.
 * Same alphabet for both, which is why one function does both, and it is a
 * wider alphabet than a name: underscores, dots and capitals are all allowed.
 */
const checkQualifiedPart = (
  text: string,
  offset: number,
  what: "value" | "key name",
): Violation[] => {
  const violations: Violation[] = [];

  if (text.length > 63) {
    violations.push({
      id: what === "value" ? "K8S_LABEL_VALUE_TOO_LONG" : "K8S_LABEL_KEY_TOO_LONG",
      position: offset + 64,
      message: `${text.length} characters, and a label ${what} stops at 63`,
    });
  }

  const alnum = (c: string) => /[A-Za-z0-9]/.test(c);

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const at = offset + i + 1;
    if (alnum(c) || c === "-" || c === "_" || c === ".") continue;

    if (c === "/") {
      violations.push({
        id: "K8S_LABEL_VALUE_SLASH",
        position: at,
        message:
          what === "value"
            ? 'a "/", which a label value never allows, so an image reference or a URL cannot be one'
            : 'a second "/", and a key takes at most one',
      });
      continue;
    }
    if (c === "+") {
      violations.push({
        id: "K8S_LABEL_VALUE_PLUS",
        position: at,
        message: 'a "+", which is not in the alphabet (semver build metadata lands here)',
      });
      continue;
    }
    if (c === ":") {
      violations.push({
        id: "K8S_LABEL_VALUE_COLON",
        position: at,
        message: 'a ":", which is not allowed (an image tag separator lands here)',
      });
      continue;
    }
    if (c === " ") {
      violations.push({
        id: "K8S_LABEL_VALUE_SPACE",
        position: at,
        message: "a space, which no label value or key allows",
      });
      continue;
    }
    violations.push({
      id: what === "value" ? "K8S_LABEL_VALUE_INVALID_CHAR" : "K8S_LABEL_KEY_INVALID_CHAR",
      position: at,
      message: `"${c}" is not in the alphabet, which is letters, digits, "-", "_" and "."`,
    });
  }

  if (text.length > 0) {
    const first = text[0]!;
    const last = text[text.length - 1]!;
    const edgeOk = (c: string) => alnum(c);
    if (!edgeOk(first) && /[-_.]/.test(first)) {
      violations.push({
        id: what === "value" ? "K8S_LABEL_VALUE_EDGE_CHAR" : "K8S_LABEL_KEY_EDGE_CHAR",
        position: offset + 1,
        message: `"${first}" cannot start it: a label ${what} begins and ends with a letter or a digit`,
      });
    }
    if (text.length > 1 && !edgeOk(last) && /[-_.]/.test(last)) {
      violations.push({
        id: what === "value" ? "K8S_LABEL_VALUE_EDGE_CHAR" : "K8S_LABEL_KEY_EDGE_CHAR",
        position: offset + text.length,
        message: `"${last}" cannot end it: a label ${what} begins and ends with a letter or a digit`,
      });
    }
  }

  return violations.sort((a, b) => a.position - b.position);
};

const checkLabelKey = (key: string): Violation[] => {
  if (key === "") {
    return [{ id: "K8S_LABEL_KEY_EMPTY", position: 0, message: "the key is empty" }];
  }

  const slashes: number[] = [];
  for (let i = 0; i < key.length; i++) if (key[i] === "/") slashes.push(i);

  if (slashes.length > 1) {
    return [
      {
        id: "K8S_LABEL_KEY_TWO_SLASHES",
        position: slashes[1]! + 1,
        message:
          'a second "/": a key is at most one DNS subdomain prefix, a slash, and a name, so there is nowhere for a third part to go',
      },
    ];
  }

  if (slashes.length === 0) return checkQualifiedPart(key, 0, "key name");

  const cut = slashes[0]!;
  const prefix = key.slice(0, cut);
  const name = key.slice(cut + 1);
  const violations: Violation[] = [];

  if (prefix === "") {
    violations.push({
      id: "K8S_LABEL_KEY_EMPTY_PREFIX",
      position: 1,
      message: 'the key starts with "/", so the prefix before it is empty',
    });
  } else {
    if (prefix.length > 253) {
      violations.push({
        id: "K8S_LABEL_KEY_PREFIX_TOO_LONG",
        position: 254,
        message: `the prefix is ${prefix.length} characters, and it stops at 253`,
      });
    }
    // The prefix is a DNS subdomain, so it is lowercase and has no underscores,
    // while the part after the slash allows both. Same key, two alphabets.
    for (const v of checkName(prefix, RULES.subdomain)) {
      if (v.id === "K8S_NAME_TOO_LONG") continue;
      violations.push({
        ...v,
        id: "K8S_LABEL_KEY_PREFIX_INVALID",
        message: `in the prefix before the slash, ${v.message.replace("object names are", "a DNS subdomain is")}`,
      });
    }
  }

  if (name === "") {
    violations.push({
      id: "K8S_LABEL_KEY_EMPTY_NAME",
      position: cut + 1,
      message: "nothing after the slash, and the name part cannot be empty",
    });
  } else {
    violations.push(...checkQualifiedPart(name, cut + 1, "key name"));
  }

  return violations.sort((a, b) => a.position - b.position);
};

interface PairEntry {
  key: string;
  /** Absent for a matchExpressions key, where there is no value to check. */
  value?: Scalar;
  sort: "label" | "annotation";
  /** "Deployment/api", or "line 4" for a pasted list. */
  owner: string;
  path: string;
  line?: number;
  /** Selector keys are immutable on the workload kinds, which is the one thing
   *  about a label that cannot be undone. */
  immutableSelector?: boolean;
}

const pairsFromMap = (
  value: unknown,
  sort: "label" | "annotation",
  owner: string,
  path: string,
  findLine: (field: string, value: string) => number | undefined,
  immutableSelector = false,
): PairEntry[] => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const out: PairEntry[] = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const parsed = scalar(raw) ?? { text: raw === null ? "" : String(raw), isString: true };
    out.push({
      key,
      value: parsed,
      sort,
      owner,
      path,
      line: findLine(key, parsed.text),
      immutableSelector,
    });
  }
  return out;
};

const collectPairs = (
  doc: Record<string, any>,
  findLine: (field: string, value: string) => number | undefined,
  findings: Finding[],
): PairEntry[] => {
  const kind = canonicalKind(String(doc.kind ?? ""));
  const meta = (doc.metadata ?? {}) as Record<string, any>;
  const owner = `${kind || "object"}/${String(meta.name ?? "(unnamed)")}`;
  const pairs: PairEntry[] = [];

  pairs.push(...pairsFromMap(meta.labels, "label", owner, "metadata.labels", findLine));
  pairs.push(
    ...pairsFromMap(meta.annotations, "annotation", owner, "metadata.annotations", findLine),
  );

  // The annotation budget is per object, so it is measured here rather than
  // per key. This is the real difference between a label and an annotation.
  const annotations = meta.annotations;
  if (annotations && typeof annotations === "object") {
    const encoder = new TextEncoder();
    let total = 0;
    for (const [key, value] of Object.entries(annotations as Record<string, unknown>)) {
      total += encoder.encode(key).length;
      total += encoder.encode(value === null ? "" : String(value)).length;
    }
    if (total > ANNOTATION_BUDGET) {
      findings.push({
        id: "K8S_ANNOTATION_BUDGET_EXCEEDED",
        severity: "high",
        lens: "validity",
        title: `${owner} has ${total.toLocaleString()} bytes of annotations, past the 262,144 limit`,
        resource: `${owner} metadata.annotations`,
        detail:
          "The API server sums the key and the value of every annotation on an object and rejects anything over 256 KB with \"metadata.annotations: Too long\". There is no per-annotation limit, only this total.",
        fix: "Move the large value into a ConfigMap and reference it, or drop it. Nothing reads an annotation that size except the thing that wrote it.",
      });
    } else if (total > ANNOTATION_BUDGET / 2) {
      findings.push({
        id: "K8S_ANNOTATION_BUDGET_HALF",
        severity: "info",
        lens: "reliability",
        title: `${owner} is using ${total.toLocaleString()} of the 262,144 annotation bytes`,
        resource: `${owner} metadata.annotations`,
        detail:
          "kubectl apply stores the whole object as JSON in kubectl.kubernetes.io/last-applied-configuration, and that annotation counts toward the same 256 KB. An object already past half the budget can be created and then fail to apply.",
        fix: "Use kubectl apply --server-side, which does not write that annotation, or move the bulk into a ConfigMap.",
      });
    }
    if ("kubectl.kubernetes.io/last-applied-configuration" in (annotations as object)) {
      findings.push({
        id: "K8S_ANNOTATION_LAST_APPLIED",
        severity: "info",
        lens: "validity",
        title: `${owner} carries last-applied-configuration, so this came from the cluster`,
        resource: `${owner} metadata.annotations`,
        detail:
          "kubectl apply writes that annotation and uses it for the three-way merge. It holds a full copy of the object as JSON and counts toward the 256 KB annotation budget.",
        fix: "Do not commit it to source control. Server-side apply tracks the same thing in metadata.managedFields and does not write the annotation.",
      });
    }
  }

  const template = doc.spec?.template?.metadata ?? doc.spec?.jobTemplate?.spec?.template?.metadata;
  if (template && typeof template === "object") {
    pairs.push(
      ...pairsFromMap(
        (template as Record<string, any>).labels,
        "label",
        owner,
        "spec.template.metadata.labels",
        findLine,
      ),
    );
    pairs.push(
      ...pairsFromMap(
        (template as Record<string, any>).annotations,
        "annotation",
        owner,
        "spec.template.metadata.annotations",
        findLine,
      ),
    );
  }

  const selector = doc.spec?.selector;
  const immutableKinds = new Set([
    "Deployment",
    "StatefulSet",
    "DaemonSet",
    "ReplicaSet",
    "Job",
  ]);

  if (selector && typeof selector === "object") {
    const matchLabels = (selector as Record<string, any>).matchLabels;
    if (matchLabels && typeof matchLabels === "object") {
      pairs.push(
        ...pairsFromMap(
          matchLabels,
          "label",
          owner,
          "spec.selector.matchLabels",
          findLine,
          immutableKinds.has(kind),
        ),
      );
      if (immutableKinds.has(kind)) {
        findings.push({
          id: "K8S_SELECTOR_IMMUTABLE",
          severity: "info",
          lens: "reliability",
          title: `${owner} selector labels cannot be changed after it exists`,
          resource: `${owner} spec.selector`,
          detail: `spec.selector is immutable on an apps/v1 ${kind}. The keys in it, ${Object.keys(matchLabels).join(", ")}, are fixed for the life of the object: an apply that changes one is rejected, and the only way through is to delete and recreate.`,
          fix: "Keep the selector to the labels that identify the workload and never change, app.kubernetes.io/name and app.kubernetes.io/instance being the usual pair. Put anything that moves, a version or a build number, on the pod template labels only, which are free to change.",
        });
      }
    }
    const expressions = (selector as Record<string, any>).matchExpressions;
    if (Array.isArray(expressions)) {
      for (const expression of expressions) {
        const key = scalar((expression as Record<string, any>).key);
        if (key) {
          pairs.push({
            key: key.text,
            sort: "label",
            owner,
            path: "spec.selector.matchExpressions[].key",
            line: findLine("key", key.text),
          });
        }
        for (const item of Array.isArray((expression as Record<string, any>).values)
          ? (expression as Record<string, any>).values
          : []) {
          const parsed = scalar(item);
          if (parsed) {
            pairs.push({
              key: key ? key.text : "(matchExpressions)",
              value: parsed,
              sort: "label",
              owner,
              path: "spec.selector.matchExpressions[].values",
              line: findLine("values", parsed.text),
            });
          }
        }
      }
    }
    // A Service selector is a plain map, not a LabelSelector.
    if (kind === "Service") {
      pairs.push(...pairsFromMap(selector, "label", owner, "spec.selector", findLine));
    }
  }

  const podSelector = doc.spec?.podSelector;
  if (podSelector && typeof podSelector === "object") {
    pairs.push(
      ...pairsFromMap(
        (podSelector as Record<string, any>).matchLabels,
        "label",
        owner,
        "spec.podSelector.matchLabels",
        findLine,
      ),
    );
  }

  const nodeSelector =
    doc.spec?.template?.spec?.nodeSelector ?? (kind === "Pod" ? doc.spec?.nodeSelector : null);
  if (nodeSelector && typeof nodeSelector === "object") {
    pairs.push(...pairsFromMap(nodeSelector, "label", owner, "spec.nodeSelector", findLine));
  }

  return pairs;
};

/** `key=value`, `key: value`, `key=`, with comments and trailing commas. */
const parsePairLine = (raw: string, line: number): PairEntry | null => {
  let text = raw.trim();
  if (text === "" || text.startsWith("#")) return null;
  text = text.replace(/\s+#.*$/, "").replace(/,$/, "").trim();
  if (text === "" || text === "---") return null;
  // A bare `labels:` or `annotations:` header in a pasted fragment is a marker,
  // not a pair, and the sort it announces applies to the lines under it.
  if (/^(labels|annotations|matchLabels|selector|metadata|nodeSelector)\s*:$/.test(text)) {
    return null;
  }

  const equals = text.indexOf("=");
  const colon = text.indexOf(":");
  const cut =
    equals >= 0 && (colon < 0 || equals < colon) ? equals : colon >= 0 ? colon : -1;

  if (cut < 0) {
    return { key: text, value: undefined, sort: "label", owner: `line ${line}`, path: "list", line };
  }

  return {
    key: unquote(text.slice(0, cut)),
    value: { text: unquote(text.slice(cut + 1)), isString: true },
    sort: "label",
    owner: `line ${line}`,
    path: "list",
    line,
  };
};

/** Closest recommended app.kubernetes.io key, for a probable typo. */
const nearestRecommended = (name: string): string | null => {
  const target = name.toLowerCase().replace(/[^a-z]/g, "");
  for (const candidate of RECOMMENDED) {
    if (candidate.replace(/[^a-z]/g, "") === target) return candidate;
  }
  return null;
};

export const validateLabels = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste labels one per line as key=value or key: value, or paste the manifests and every label, annotation and selector in them is checked.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const findLine = makeLineFinder(src);
  let pairs: PairEntry[] = [];

  if (MANIFEST_HINT.test(src)) {
    const { docs, parseError } = parseDocs(src);
    if (parseError) {
      findings.push({
        id: "K8S_LABEL_YAML_UNPARSED",
        severity: "info",
        lens: "validity",
        title: "The YAML did not parse, so the pairs were read line by line",
        resource: "input",
        detail: `js-yaml reported: ${parseError}. Every "key: value" line was still checked as a label, so the annotation rules and the per-object annotation budget were not applied.`,
        fix: "Fix the YAML and run this again for the annotation and selector checks.",
      });
    } else {
      for (const doc of docs) pairs.push(...collectPairs(doc, findLine, findings));
    }
  }

  if (pairs.length === 0) {
    src.split("\n").forEach((line, index) => {
      const parsed = parsePairLine(line, index + 1);
      if (parsed) pairs.push(parsed);
    });
  }

  if (pairs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No labels or annotations found",
        detail:
          "Nothing here parsed as a key and a value. Paste pairs one per line, or paste the objects and metadata.labels, metadata.annotations, the pod template and the selectors are all read.",
      },
      findings: [],
    };
  }

  let invalid = 0;
  let emptyValues = 0;
  const rows: string[][] = [["KEY", "VALUE", "WHERE", "SORT", "VERDICT"]];

  for (const pair of pairs) {
    const keyViolations = checkLabelKey(pair.key);
    const value = pair.value;
    // An annotation value has no rules at all: no alphabet, no length, only the
    // 256 KB total measured per object above. That is the whole reason to reach
    // for one.
    const valueViolations =
      value && pair.sort === "label" && value.text !== ""
        ? checkQualifiedPart(value.text, 0, "value")
        : [];

    const shown = (text: string, width: number) =>
      text.length > width ? `${text.slice(0, width - 3)}...` : text;

    rows.push([
      shown(pair.key, 44),
      value === undefined ? "(key only)" : value.text === "" ? '""' : shown(value.text, 32),
      pair.path,
      pair.sort,
      keyViolations.length === 0 && valueViolations.length === 0 ? "ok" : "invalid",
    ]);

    if (keyViolations.length > 0) {
      invalid++;
      const primary = keyViolations[0]!;
      findings.push({
        id: primary.id,
        severity: "high",
        lens: "validity",
        title: `Key "${shown(pair.key, 40)}" has ${primary.message}`,
        resource: `${pair.owner} ${pair.path}`,
        line: pair.line,
        detail:
          "A key is an optional DNS subdomain prefix of up to 253 characters, a slash, and a name of up to 63 characters. The prefix follows the DNS rules, lowercase with no underscores. The name after the slash is wider: letters in either case, digits, hyphens, underscores and dots, starting and ending alphanumeric.",
        fix: "Correct the characters marked above. If the value carries a domain, it belongs before the slash, and everything after it is the name.",
        evidence: pointerBlock(pair.key, keyViolations),
      });
    }

    if (valueViolations.length > 0 && value) {
      invalid++;
      const primary = valueViolations[0]!;
      const looksLikeImage = /^[a-z0-9.-]+(:[0-9]+)?\/[^\s]+/.test(value.text) || value.text.includes("@sha256:");
      const looksLikeUrl = /^https?:\/\//.test(value.text);
      const isVersionKey = pair.key === "app.kubernetes.io/version" || pair.key.endsWith("/version") || pair.key === "version";

      findings.push({
        id: primary.id,
        severity: "high",
        lens: "validity",
        title: `Value of "${shown(pair.key, 30)}" has ${primary.message}`,
        resource: `${pair.owner} ${pair.path}`,
        line: pair.line,
        detail: looksLikeUrl
          ? "That is a URL, and a label value has no room for one: 63 characters, no slashes and no colons. Kubernetes rejects the object rather than truncating."
          : looksLikeImage
            ? "That is an image reference, and a label value cannot hold one: the slashes in the repository path and the colon before the tag are both outside the alphabet. This is the single most common thing people try to put in a label."
            : isVersionKey && value.text.includes("+")
              ? "Semver build metadata after a plus sign is not a legal label value, and app.kubernetes.io/version is where it usually lands. The same character is illegal in an image tag, so the tag and the label fail together and the error only names the label."
              : "A label value is at most 63 characters of letters, digits, hyphens, underscores and dots, starting and ending with a letter or a digit. It may also be empty, which is legal and means something different from absent.",
        fix: looksLikeImage || looksLikeUrl
          ? "Put it in an annotation. Annotations have no alphabet and no per-value length limit, and this is the difference the two exist for. Keep the tag alone in the label if you need to select on it."
          : isVersionKey && value.text.includes("+")
            ? `Replace the plus, for example ${value.text.replace(/\+/g, "_")}, which is also what a Docker tag has to do.`
            : "Correct the characters marked above, or move the value to an annotation.",
        evidence: pointerBlock(value.text, valueViolations),
      });
    }

    if (value && value.text === "" && pair.sort === "label" && pair.value !== undefined) {
      emptyValues++;
    }

    if (value && !value.isString) {
      findings.push({
        id: "K8S_LABEL_VALUE_NOT_A_STRING",
        severity: "high",
        lens: "validity",
        title: `${pair.key}: ${value.text} is unquoted, so YAML made it a ${value.text === "true" || value.text === "false" ? "boolean" : "number"}`,
        resource: `${pair.owner} ${pair.path}`,
        line: pair.line,
        detail:
          "Labels and annotations are both map[string]string. An unquoted 1.24 or true parses as a YAML number or boolean and the API server rejects the whole object with a Go unmarshalling error that never names the key.",
        fix: `Quote it: ${pair.key}: "${value.text}".`,
      });
    }

    // Reserved prefixes. Only the unrecognised keys are reported, since firing
    // on topology.kubernetes.io/zone would be a false positive on a manifest
    // that is doing nothing wrong.
    const slash = pair.key.indexOf("/");
    if (slash > 0) {
      const prefix = pair.key.slice(0, slash);
      const name = pair.key.slice(slash + 1);
      const reservedExact = prefix === "kubernetes.io" || prefix === "k8s.io";
      const reservedDomain =
        prefix.endsWith(".kubernetes.io") || prefix.endsWith(".k8s.io");

      if (reservedExact && !KNOWN_BARE_KEYS.has(pair.key)) {
        findings.push({
          id: "K8S_LABEL_RESERVED_PREFIX",
          severity: "medium",
          lens: "validity",
          title: `"${pair.key}" uses the reserved kubernetes.io prefix`,
          resource: `${pair.owner} ${pair.path}`,
          line: pair.line,
          detail:
            "The kubernetes.io/ and k8s.io/ prefixes are reserved for Kubernetes core components. Nothing stops you setting one today, and a future release is free to define the same key and overwrite or act on it.",
          fix: "Use a domain you control, for example example.com/team, or one of the app.kubernetes.io keys if it fits.",
        });
      } else if (reservedDomain && !KNOWN_PREFIXES.has(prefix)) {
        findings.push({
          id: "K8S_LABEL_RESERVED_DOMAIN",
          severity: "low",
          lens: "validity",
          title: `"${prefix}" is a Kubernetes domain, not yours`,
          resource: `${pair.owner} ${pair.path}`,
          line: pair.line,
          detail:
            "Prefixes under kubernetes.io and k8s.io belong to Kubernetes and its subprojects. This one is not a key Kubernetes defines, so it reads as an attempt to look official.",
          fix: "Use a domain you control for your own keys.",
        });
      }

      if (prefix === "app.kubernetes.io" && !RECOMMENDED.includes(name) && name !== "created-by") {
        const near = nearestRecommended(name);
        findings.push({
          id: "K8S_LABEL_APP_KEY_UNKNOWN",
          severity: near ? "medium" : "low",
          lens: "validity",
          title: near
            ? `"${pair.key}" is probably meant to be app.kubernetes.io/${near}`
            : `"${pair.key}" is not one of the recommended app.kubernetes.io keys`,
          resource: `${pair.owner} ${pair.path}`,
          line: pair.line,
          detail: `The set is name, instance, version, component, part-of and managed-by, plus created-by which is deprecated. Dashboards and tooling look for those exact keys, so a near miss is invisible: nothing errors, the object simply never appears where you expected it.`,
          fix: near
            ? `Rename it to app.kubernetes.io/${near}.`
            : "Use one of the six recommended keys, or your own domain as the prefix.",
        });
      }
    }
  }

  if (emptyValues > 0) {
    findings.push({
      id: "K8S_LABEL_VALUE_EMPTY",
      severity: "info",
      lens: "validity",
      title: `${emptyValues} label${emptyValues === 1 ? " has" : "s have"} an empty value, which is legal`,
      resource: "labels",
      detail:
        "An empty label value is valid and is not the same as the label being absent. kubectl get -l key= matches only the objects that have the key set to empty, and -l key matches any object carrying the key at all, whatever the value.",
      fix: "Nothing to change, as long as the empty value is deliberate.",
    });
  }

  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => row[column]!.length)),
  );
  const table = rows
    .map((row) =>
      row
        .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]!)))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");

  const serious = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;

  return {
    verdict: {
      ok: invalid === 0 && serious === 0,
      title:
        invalid === 0 && serious === 0
          ? `${pairs.length} key${pairs.length === 1 ? "" : "s"} checked, all valid`
          : `${invalid} of ${pairs.length} would be rejected`,
      detail:
        invalid === 0 && serious === 0
          ? "Every key and value matches the rules. What this cannot see: whether a selector actually matches a pod, which needs both objects, and whether the values mean what you intend."
          : "A rejected label takes the whole object with it, so the Deployment does not partly apply. Each finding below carries the exact character position and the rule it broke.",
    },
    findings,
    formatted: table,
    formattedLabel: "Every key and value, and where it came from",
    formattedNote:
      "Annotation values are not checked against an alphabet, because they have none: an annotation takes any string. What they do have is a shared budget of 262,144 bytes per object, counted across every key and value together.",
    formattedApply: false,
  };
};
