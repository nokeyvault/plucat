// The two "why did nothing happen" questions in Kubernetes scheduling.
//
// "Which objects does this selector match" and "which nodes will accept this
// pod" are the same shape of question: a list of requirements evaluated against
// a map of key/value pairs. Both fail silently. A selector that matches nothing
// is a perfectly valid object, and a pod with no node that tolerates it sits in
// Pending behind an event nobody reads. Both are fully determinable from the
// manifests, which is what makes them worth a page.
//
// The two tools share this file because they share the matcher. Node affinity
// is a label selector with two extra operators (Gt and Lt), so encoding the
// matcher once lets the taint tool answer the question people actually have,
// which is not "does this pod tolerate the taint" but "will this pod land on
// that node". Those are different questions, and the gap between them is
// exactly where tolerations get mistaken for attraction.
//
// Nothing here renders. Both entry points return an AnalysisResult and the
// shared renderer puts it on the page through textContent, because the input
// is a stranger's manifest and is attacker-controlled by definition.

import { loadAll } from "js-yaml";
import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";

type Doc = Record<string, any>;

const s = (n: number) => (n === 1 ? "" : "s");

/** Double-quoted YAML scalar. Used for values that came from the input. */
const yq = (value: string) => JSON.stringify(value);

// ---------------------------------------------------------------------------
// Reading documents
// ---------------------------------------------------------------------------

const strMap = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    }
  }
  return out;
};

const WORKLOAD_KINDS = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
]);

/** The pod spec, wherever this kind keeps it. */
const podSpecOf = (doc: Doc): Doc | null => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return doc.spec ?? null;
  if (kind === "CronJob") return doc.spec?.jobTemplate?.spec?.template?.spec ?? null;
  if (WORKLOAD_KINDS.has(kind)) return doc.spec?.template?.spec ?? null;
  return null;
};

/** Pod labels, which is what a workload selector and a Service both match. */
const podLabelsOf = (doc: Doc): Record<string, string> => {
  const kind = String(doc.kind ?? "");
  if (kind === "Pod") return strMap(doc.metadata?.labels);
  if (kind === "CronJob") {
    return strMap(doc.spec?.jobTemplate?.spec?.template?.metadata?.labels);
  }
  return strMap(doc.spec?.template?.metadata?.labels);
};

const nsOf = (doc: Doc) => String(doc.metadata?.namespace ?? "default");
const nameOf = (doc: Doc) => String(doc.metadata?.name ?? "(unnamed)");

const fail = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

type ParseOutcome =
  | { ok: true; docs: Doc[] }
  | { ok: false; result: AnalysisResult };

const readDocs = (
  src: string,
  emptyTitle: string,
  emptyDetail: string,
): ParseOutcome => {
  if (src.trim() === "") {
    return { ok: false, result: fail(emptyTitle, emptyDetail) };
  }

  const docs: Doc[] = [];
  try {
    loadAll(src, (doc) => {
      if (doc && typeof doc === "object") docs.push(doc as Doc);
    });
  } catch (err) {
    // js-yaml carries a mark with a 0-based line and column. Turning it into a
    // caret excerpt is the difference between "bad YAML" and a usable answer.
    const mark = (err as { mark?: { line?: number; column?: number } }).mark;
    const line = typeof mark?.line === "number" ? mark.line + 1 : undefined;
    const column = typeof mark?.column === "number" ? mark.column + 1 : undefined;
    return {
      ok: false,
      result: {
        verdict: {
          ok: false,
          title: "Could not parse the YAML",
          detail: err instanceof Error ? err.message : String(err),
          line,
          column,
          excerpt: line === undefined ? undefined : buildExcerpt(src, line, column),
        },
        findings: [],
      },
    };
  }

  if (docs.length === 0) {
    return {
      ok: false,
      result: fail(
        "Nothing to read",
        "That parsed as YAML but contained no objects. A document that is only comments, or only a scalar, has nothing to check.",
      ),
    };
  }

  return { ok: true, docs };
};

// ---------------------------------------------------------------------------
// Label key and value validity
// ---------------------------------------------------------------------------
//
// Both are qualified names, and both are silently truncated in nobody's mind
// until the API server rejects the object. The rules are short enough to encode
// exactly, so they are encoded exactly rather than approximated by a regex that
// is right most of the time.

const NAME_SEGMENT = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

const labelKeyError = (key: string): string | null => {
  if (key === "") return "the key is empty";
  const slash = key.indexOf("/");
  let name = key;
  if (slash !== -1) {
    if (key.indexOf("/", slash + 1) !== -1) return "a key may contain at most one /";
    const prefix = key.slice(0, slash);
    name = key.slice(slash + 1);
    if (prefix === "") return "the prefix before / is empty";
    if (prefix.length > 253) return "the prefix before / is longer than 253 characters";
    if (!DNS_SUBDOMAIN.test(prefix)) {
      return `the prefix "${prefix}" is not a lowercase DNS subdomain`;
    }
  }
  if (name === "") return "the name after / is empty";
  if (name.length > 63) return "the name part is longer than 63 characters";
  if (!NAME_SEGMENT.test(name)) {
    return `"${name}" must start and end with a letter or digit, with -, _ and . allowed in between`;
  }
  return null;
};

const labelValueError = (value: string): string | null => {
  // An empty label value is legal, and is not the same as an absent label.
  if (value === "") return null;
  if (value.length > 63) return "a label value is limited to 63 characters";
  if (!NAME_SEGMENT.test(value)) {
    return `"${value}" must start and end with a letter or digit, with -, _ and . allowed in between`;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Requirements: the matcher both tools run on
// ---------------------------------------------------------------------------

type ReqOperator = "In" | "NotIn" | "Exists" | "DoesNotExist" | "Gt" | "Lt";

interface Requirement {
  key: string;
  operator: ReqOperator;
  values: string[];
  /**
   * True when this came from matchLabels or from a flat equality map. The
   * semantics are identical to In with one value, but the message should read
   * as equality because that is how it was written.
   */
  equality: boolean;
}

const describeRequirement = (r: Requirement): string => {
  if (r.equality) return `${r.key}=${r.values[0] ?? ""}`;
  switch (r.operator) {
    case "In":
      return `${r.key} In (${r.values.join(", ")})`;
    case "NotIn":
      return `${r.key} NotIn (${r.values.join(", ")})`;
    case "Exists":
      return `${r.key} Exists`;
    case "DoesNotExist":
      return `${r.key} DoesNotExist`;
    default:
      return `${r.key} ${r.operator} ${r.values[0] ?? ""}`;
  }
};

interface ReqOutcome {
  ok: boolean;
  reason: string;
  /**
   * Set when a NotIn or DoesNotExist requirement was satisfied only because the
   * key is absent. That is correct Kubernetes behaviour and it surprises people,
   * so it is worth naming when it actually decided the result.
   */
  satisfiedByAbsence?: boolean;
}

/**
 * One requirement against one label map, following
 * k8s.io/apimachinery/pkg/labels Requirement.Matches exactly.
 *
 * The detail worth getting right: In needs the key to be present, and NotIn
 * returns true when the key is absent. They are not each other's negation on an
 * object that does not carry the label at all.
 */
const matchRequirement = (
  r: Requirement,
  labels: Record<string, string>,
): ReqOutcome => {
  const present = Object.prototype.hasOwnProperty.call(labels, r.key);
  const actual = labels[r.key];

  switch (r.operator) {
    case "In": {
      if (!present) {
        return {
          ok: false,
          reason: r.equality
            ? `${r.key} is absent from the labels, and the selector wants "${r.values[0] ?? ""}"`
            : `${r.key} is absent from the labels, and In never matches a key that is not there`,
        };
      }
      if (!r.values.includes(actual)) {
        return {
          ok: false,
          reason: r.equality
            ? `${r.key} is "${actual}" but the selector wants "${r.values[0] ?? ""}"`
            : `${r.key} is "${actual}", which is not in (${r.values.join(", ")})`,
        };
      }
      return { ok: true, reason: `${r.key} is "${actual}"` };
    }
    case "NotIn": {
      if (!present) {
        return {
          ok: true,
          reason: `${r.key} is absent, and NotIn matches an object that does not carry the key at all`,
          satisfiedByAbsence: true,
        };
      }
      if (r.values.includes(actual)) {
        return {
          ok: false,
          reason: `${r.key} is "${actual}", which is excluded by NotIn (${r.values.join(", ")})`,
        };
      }
      return { ok: true, reason: `${r.key} is "${actual}", which is not excluded` };
    }
    case "Exists":
      return present
        ? { ok: true, reason: `${r.key} is present` }
        : { ok: false, reason: `${r.key} is absent, and Exists requires the key` };
    case "DoesNotExist":
      return present
        ? {
            ok: false,
            reason: `${r.key} is present with value "${actual}", and DoesNotExist requires it to be missing`,
          }
        : {
            ok: true,
            reason: `${r.key} is absent`,
            satisfiedByAbsence: true,
          };
    case "Gt":
    case "Lt": {
      if (!present) {
        return {
          ok: false,
          reason: `${r.key} is absent, and ${r.operator} requires the key`,
        };
      }
      const left = Number(actual);
      const right = Number(r.values[0]);
      if (!Number.isInteger(left)) {
        return {
          ok: false,
          reason: `${r.key} is "${actual}", which ${r.operator} cannot read as an integer`,
        };
      }
      const ok = r.operator === "Gt" ? left > right : left < right;
      return {
        ok,
        reason: ok
          ? `${r.key} is ${left}, which is ${r.operator === "Gt" ? "greater" : "less"} than ${right}`
          : `${r.key} is ${left}, which is not ${r.operator === "Gt" ? "greater" : "less"} than ${right}`,
      };
    }
  }
};

interface SelectorOutcome {
  ok: boolean;
  failures: string[];
  passes: string[];
  satisfiedByAbsence: string[];
}

const matchAll = (
  requirements: Requirement[],
  labels: Record<string, string>,
): SelectorOutcome => {
  const failures: string[] = [];
  const passes: string[] = [];
  const satisfiedByAbsence: string[] = [];

  // Every requirement is ANDed. matchLabels and matchExpressions are not two
  // alternatives, they are one flat list of conditions that must all hold.
  for (const r of requirements) {
    const outcome = matchRequirement(r, labels);
    if (outcome.ok) {
      passes.push(outcome.reason);
      if (outcome.satisfiedByAbsence) satisfiedByAbsence.push(outcome.reason);
    } else {
      failures.push(outcome.reason);
    }
  }

  return { ok: failures.length === 0, failures, passes, satisfiedByAbsence };
};

const showLabels = (labels: Record<string, string>): string => {
  const entries = Object.entries(labels);
  if (entries.length === 0) return "(no labels)";
  return entries.map(([k, v]) => `${k}=${v}`).join(", ");
};

// ---------------------------------------------------------------------------
// Parsing the two selector shapes
// ---------------------------------------------------------------------------

type SelectorState = "absent" | "empty" | "present";

interface ParsedSelector {
  state: SelectorState;
  requirements: Requirement[];
  errors: string[];
}

const SET_OPERATORS = new Set(["In", "NotIn", "Exists", "DoesNotExist"]);
const NODE_OPERATORS = new Set([...SET_OPERATORS, "Gt", "Lt"]);

/**
 * A metav1.LabelSelector: matchLabels, matchExpressions, or both.
 *
 * `allowOrdering` widens the operator set to the NodeSelectorRequirement one,
 * which adds Gt and Lt. That difference is real: node affinity accepts them and
 * a LabelSelector does not, and using Gt in a Deployment selector is rejected.
 */
const parseSetSelector = (value: unknown, allowOrdering = false): ParsedSelector => {
  const errors: string[] = [];
  const requirements: Requirement[] = [];

  if (value === undefined || value === null) {
    return { state: "absent", requirements, errors };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    errors.push("A label selector must be a map holding matchLabels and/or matchExpressions.");
    return { state: "present", requirements, errors };
  }

  const obj = value as Doc;
  for (const key of Object.keys(obj)) {
    if (key !== "matchLabels" && key !== "matchExpressions") {
      errors.push(
        `"${key}" is not a field of a label selector. The only two are matchLabels and matchExpressions.`,
      );
    }
  }

  const ml = obj.matchLabels;
  if (ml !== undefined && ml !== null) {
    if (typeof ml !== "object" || Array.isArray(ml)) {
      errors.push("matchLabels must be a map of label keys to label values.");
    } else {
      for (const [k, v] of Object.entries(ml as Doc)) {
        if (v === null || typeof v === "object") {
          errors.push(`matchLabels["${k}"] must be a string. A nested map or list is not a label value.`);
          continue;
        }
        const keyError = labelKeyError(k);
        if (keyError) errors.push(`matchLabels key "${k}" is not a valid label key: ${keyError}.`);
        const valueError = labelValueError(String(v));
        if (valueError) errors.push(`matchLabels["${k}"] is not a valid label value: ${valueError}.`);
        requirements.push({ key: k, operator: "In", values: [String(v)], equality: true });
      }
    }
  }

  const me = obj.matchExpressions;
  if (me !== undefined && me !== null) {
    if (!Array.isArray(me)) {
      errors.push("matchExpressions must be a list of {key, operator, values} maps.");
    } else {
      me.forEach((raw: unknown, i: number) => {
        const at = `matchExpressions[${i}]`;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          errors.push(`${at} must be a map with key, operator and optionally values.`);
          return;
        }
        const expr = raw as Doc;
        const key = expr.key === undefined || expr.key === null ? "" : String(expr.key);
        const op = expr.operator === undefined || expr.operator === null ? "" : String(expr.operator);

        let values: string[] | null;
        if (expr.values === undefined || expr.values === null) values = [];
        else if (Array.isArray(expr.values)) values = expr.values.map((v: unknown) => String(v));
        else values = null;

        if (values === null) {
          errors.push(`${at}.values must be a list, even when it holds one item.`);
          return;
        }

        if (key === "") {
          errors.push(`${at} has no key. Every requirement names exactly one label key.`);
        } else {
          const keyError = labelKeyError(key);
          if (keyError) errors.push(`${at}.key "${key}" is not a valid label key: ${keyError}.`);
        }

        const allowed = allowOrdering ? NODE_OPERATORS : SET_OPERATORS;
        if (!allowed.has(op)) {
          const list = allowOrdering
            ? "In, NotIn, Exists, DoesNotExist, Gt, Lt"
            : "In, NotIn, Exists, DoesNotExist";
          const extra =
            !allowOrdering && (op === "Gt" || op === "Lt")
              ? ` Gt and Lt exist only in node affinity, not in a label selector.`
              : "";
          errors.push(`${at}.operator is "${op}", which is not one of ${list}.${extra}`);
          return;
        }

        // The two rules that get objects rejected. They are stated as a pair
        // because people remember that values is conditional and not which way.
        if ((op === "In" || op === "NotIn") && values.length === 0) {
          errors.push(
            `${at} uses ${op} with an empty values list. For In and NotIn the values list must hold at least one item.`,
          );
        }
        if ((op === "Exists" || op === "DoesNotExist") && values.length > 0) {
          errors.push(
            `${at} uses ${op} with ${values.length} value${s(values.length)}. For Exists and DoesNotExist the values list must be empty, and the API server rejects the object rather than ignoring them.`,
          );
        }
        if (op === "Gt" || op === "Lt") {
          if (values.length !== 1) {
            errors.push(`${at} uses ${op}, which takes exactly one value.`);
          } else if (!/^-?\d+$/.test(values[0])) {
            errors.push(`${at} uses ${op} with "${values[0]}", which is not an integer.`);
          }
        }

        for (const v of values) {
          const valueError = labelValueError(v);
          if (valueError) errors.push(`${at}.values contains an invalid label value: ${valueError}.`);
        }

        requirements.push({
          key,
          operator: op as ReqOperator,
          values,
          equality: false,
        });
      });
    }
  }

  return {
    state: requirements.length === 0 && errors.length === 0 ? "empty" : "present",
    requirements,
    errors,
  };
};

/**
 * A flat map[string]string selector: a Service's spec.selector, a nodeSelector.
 * These fields have no matchExpressions and no matchLabels wrapper, and writing
 * one there is the single most common confusion between the two shapes.
 */
const parseEqualitySelector = (value: unknown): ParsedSelector => {
  const errors: string[] = [];
  const requirements: Requirement[] = [];

  if (value === undefined || value === null) {
    return { state: "absent", requirements, errors };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    errors.push("This field is a flat map of label keys to values.");
    return { state: "present", requirements, errors };
  }

  const obj = value as Doc;
  for (const [k, v] of Object.entries(obj)) {
    if (k === "matchLabels" || k === "matchExpressions") {
      errors.push(
        `This field is a flat map[string]string, so "${k}" here is read as a label key whose value is a map. The API server rejects it while unmarshalling. Only a spec.selector on a workload, a PodDisruptionBudget or a NetworkPolicy takes matchLabels and matchExpressions.`,
      );
      continue;
    }
    if (v === null || typeof v === "object") {
      errors.push(`"${k}" must have a string value here. This field cannot hold a nested map or list.`);
      continue;
    }
    const keyError = labelKeyError(k);
    if (keyError) errors.push(`"${k}" is not a valid label key: ${keyError}.`);
    const valueError = labelValueError(String(v));
    if (valueError) errors.push(`the value of "${k}" is not a valid label value: ${valueError}.`);
    requirements.push({ key: k, operator: "In", values: [String(v)], equality: true });
  }

  return {
    state: requirements.length === 0 && errors.length === 0 ? "empty" : "present",
    requirements,
    errors,
  };
};

// ---------------------------------------------------------------------------
// Selector sites and targets
// ---------------------------------------------------------------------------

type Scope = "pod" | "node" | "namespace" | "any";

interface SelectorSite {
  id: string;
  owner: string;
  kind: string;
  namespace: string;
  path: string;
  form: "set" | "equality";
  scope: Scope;
  state: SelectorState;
  requirements: Requirement[];
  errors: string[];
  /** What an empty selector means for this particular field. */
  emptyMatchesAll: boolean;
  emptyMeaning: string;
  absentMeaning: string;
  /** Set when the API server rejects an empty selector on this field outright. */
  emptyRejected?: string;
  /** The owner's own metadata.labels, for the "copied the wrong block" case. */
  ownerLabels?: Record<string, string>;
  /** The owner's pod template labels, when it has a pod template. */
  templateLabels?: Record<string, string>;
  /** True when absence of the field is itself a validity problem. */
  requiredField: boolean;
  /** Extra note shown under this site in the report. */
  note?: string;
}

interface Target {
  id: string;
  kind: string;
  namespace: string;
  scope: Scope;
  labels: Record<string, string>;
  /** For a workload target, the object's own labels rather than its pods'. */
  ownerLabels?: Record<string, string>;
}

interface SiteRequest {
  parent: Doc | undefined;
  field: string;
  path: string;
  owner: string;
  kind: string;
  namespace: string;
  form: "set" | "equality";
  scope: Scope;
  emptyMatchesAll: boolean;
  emptyMeaning: string;
  absentMeaning: string;
  emptyRejected?: string;
  requiredField?: boolean;
  ownerLabels?: Record<string, string>;
  templateLabels?: Record<string, string>;
  note?: string;
  allowOrdering?: boolean;
}

const addSite = (sites: SelectorSite[], req: SiteRequest): void => {
  const parent = req.parent;
  const present =
    parent !== undefined &&
    parent !== null &&
    typeof parent === "object" &&
    Object.prototype.hasOwnProperty.call(parent, req.field);

  // A field that was never written is only worth a site when its absence is
  // itself the answer, as it is for a workload's required spec.selector.
  if (!present && !req.requiredField) return;

  const raw = present ? (parent as Doc)[req.field] : undefined;
  const parsed =
    req.form === "set"
      ? parseSetSelector(raw, req.allowOrdering)
      : parseEqualitySelector(raw);

  sites.push({
    id: `${req.owner} ${req.path}`,
    owner: req.owner,
    kind: req.kind,
    namespace: req.namespace,
    path: req.path,
    form: req.form,
    scope: req.scope,
    state: parsed.state,
    requirements: parsed.requirements,
    errors: parsed.errors,
    emptyMatchesAll: req.emptyMatchesAll,
    emptyMeaning: req.emptyMeaning,
    absentMeaning: req.absentMeaning,
    emptyRejected: req.emptyRejected,
    ownerLabels: req.ownerLabels,
    templateLabels: req.templateLabels,
    requiredField: req.requiredField === true,
    note: req.note,
  });
};

const SELECTOR_WORKLOADS = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
]);

const collectSites = (docs: Doc[]): SelectorSite[] => {
  const sites: SelectorSite[] = [];

  for (const doc of docs) {
    const kind = String(doc.kind ?? "");
    const namespace = nsOf(doc);
    const owner = kind === "" ? "(pasted selector)" : `${kind}/${namespace}/${nameOf(doc)}`;
    const ownerLabels = strMap(doc.metadata?.labels);

    if (SELECTOR_WORKLOADS.has(kind)) {
      addSite(sites, {
        parent: doc.spec,
        field: "selector",
        path: "spec.selector",
        owner,
        kind,
        namespace,
        form: "set",
        scope: "pod",
        requiredField: true,
        emptyMatchesAll: true,
        emptyMeaning:
          "An empty selector would match every pod in the namespace, which is why the API server refuses it here.",
        absentMeaning:
          "spec.selector is required in apps/v1. The extensions/v1beta1 versions defaulted it from the pod template; apps/v1 removed that defaulting, so an absent selector is rejected.",
        emptyRejected: `empty selector is invalid for ${kind.toLowerCase()}`,
        ownerLabels,
        templateLabels: podLabelsOf(doc),
        note: "spec.selector is immutable on this kind after creation.",
      });
    }

    if (kind === "Job") {
      // A Job selector is generated by the controller and setting one by hand
      // needs manualSelector: true. Getting it wrong makes one Job adopt
      // another's pods, so the site is registered only when it was written.
      addSite(sites, {
        parent: doc.spec,
        field: "selector",
        path: "spec.selector",
        owner,
        kind,
        namespace,
        form: "set",
        scope: "pod",
        emptyMatchesAll: true,
        emptyMeaning: "An empty selector matches every pod in the namespace.",
        absentMeaning:
          "A Job selector is normally absent: the controller generates one from a controller-uid label.",
        ownerLabels,
        templateLabels: podLabelsOf(doc),
        note:
          doc.spec?.manualSelector === true
            ? "manualSelector is true, so this selector is used as written."
            : "A hand-written Job selector is ignored unless spec.manualSelector is true, and the controller overwrites it.",
      });
    }

    if (kind === "Service") {
      addSite(sites, {
        parent: doc.spec,
        field: "selector",
        path: "spec.selector",
        owner,
        kind,
        namespace,
        form: "equality",
        scope: "pod",
        emptyMatchesAll: false,
        emptyMeaning:
          "An empty Service selector is treated as no selector at all: the endpoints controller stops managing it, and the Service gets no endpoints. It does not mean every pod.",
        absentMeaning:
          "A Service with no selector never gets endpoints automatically. That is right for a hand-written EndpointSlice and wrong otherwise.",
        ownerLabels,
        note: "A Service selector is equality only: a flat map, with no matchLabels wrapper and no matchExpressions.",
      });
    }

    if (kind === "PodDisruptionBudget") {
      addSite(sites, {
        parent: doc.spec,
        field: "selector",
        path: "spec.selector",
        owner,
        kind,
        namespace,
        form: "set",
        scope: "pod",
        emptyMatchesAll: true,
        emptyMeaning:
          "In policy/v1 an empty selector selects every pod in the namespace. In policy/v1beta1 it selected none, which is the same YAML with the opposite effect.",
        absentMeaning: "A null selector matches no pods, in both policy/v1 and policy/v1beta1.",
        ownerLabels,
      });
    }

    if (kind === "NetworkPolicy") {
      addSite(sites, {
        parent: doc.spec,
        field: "podSelector",
        path: "spec.podSelector",
        owner,
        kind,
        namespace,
        form: "set",
        scope: "pod",
        requiredField: true,
        emptyMatchesAll: true,
        emptyMeaning:
          "An empty podSelector selects every pod in the policy's namespace, which is how a default-deny policy is written.",
        absentMeaning: "spec.podSelector is required on a NetworkPolicy.",
        ownerLabels,
      });
    }

    const podSpec = podSpecOf(doc);
    if (podSpec) {
      const path =
        kind === "Pod"
          ? "spec.nodeSelector"
          : kind === "CronJob"
            ? "spec.jobTemplate.spec.template.spec.nodeSelector"
            : "spec.template.spec.nodeSelector";
      addSite(sites, {
        parent: podSpec,
        field: "nodeSelector",
        path,
        owner,
        kind,
        namespace,
        form: "equality",
        scope: "node",
        emptyMatchesAll: true,
        emptyMeaning: "An empty nodeSelector places no constraint, so every node qualifies.",
        absentMeaning: "No nodeSelector, so every node qualifies.",
        ownerLabels,
        note: "nodeSelector is equality only. In, NotIn and Exists on node labels need spec.affinity.nodeAffinity instead.",
      });
    }

    // A bare selector pasted on its own, with no kind around it. The tool is
    // more useful if you can drop in the three lines you are staring at.
    if (kind === "") {
      if (doc.matchLabels !== undefined || doc.matchExpressions !== undefined) {
        addSite(sites, {
          parent: { selector: doc },
          field: "selector",
          path: "(pasted selector)",
          owner: "(pasted selector)",
          kind: "",
          namespace: "",
          form: "set",
          scope: "any",
          emptyMatchesAll: true,
          emptyMeaning: "An empty selector matches everything.",
          absentMeaning: "Nothing to match with.",
        });
      } else if (doc.selector !== undefined) {
        const inner = doc.selector;
        const setShaped =
          inner !== null &&
          typeof inner === "object" &&
          !Array.isArray(inner) &&
          ((inner as Doc).matchLabels !== undefined ||
            (inner as Doc).matchExpressions !== undefined);
        addSite(sites, {
          parent: doc,
          field: "selector",
          path: "selector",
          owner: "(pasted selector)",
          kind: "",
          namespace: "",
          form: setShaped ? "set" : "equality",
          scope: "any",
          emptyMatchesAll: setShaped,
          emptyMeaning: setShaped
            ? "An empty selector matches everything."
            : "An empty flat map holds no requirements.",
          absentMeaning: "A null selector matches nothing.",
        });
      }
    }
  }

  return sites;
};

const collectTargets = (docs: Doc[]): Target[] => {
  const targets: Target[] = [];

  for (const doc of docs) {
    const kind = String(doc.kind ?? "");
    const namespace = nsOf(doc);

    if (kind === "Pod") {
      targets.push({
        id: `Pod/${namespace}/${nameOf(doc)}`,
        kind,
        namespace,
        scope: "pod",
        labels: strMap(doc.metadata?.labels),
      });
      continue;
    }

    if (WORKLOAD_KINDS.has(kind)) {
      targets.push({
        id: `${kind}/${namespace}/${nameOf(doc)} pods`,
        kind,
        namespace,
        scope: "pod",
        labels: podLabelsOf(doc),
        ownerLabels: strMap(doc.metadata?.labels),
      });
      continue;
    }

    if (kind === "Node") {
      const labels = strMap(doc.metadata?.labels);
      // The kubelet always sets this one, and a pasted Node usually has it
      // stripped. Synthesising it stops a hostname nodeSelector reading as a
      // mismatch that would not happen on a real cluster.
      if (!("kubernetes.io/hostname" in labels)) {
        labels["kubernetes.io/hostname"] = nameOf(doc);
      }
      targets.push({
        id: `Node/${nameOf(doc)}`,
        kind,
        namespace: "",
        scope: "node",
        labels,
      });
      continue;
    }

    if (kind === "Namespace") {
      const labels = strMap(doc.metadata?.labels);
      // Every namespace carries this label from 1.21 onward, set by the
      // NamespaceDefaultLabelName feature. A namespaceSelector on it is common.
      if (!("kubernetes.io/metadata.name" in labels)) {
        labels["kubernetes.io/metadata.name"] = nameOf(doc);
      }
      targets.push({
        id: `Namespace/${nameOf(doc)}`,
        kind,
        namespace: "",
        scope: "namespace",
        labels,
      });
      continue;
    }

    if (kind === "" && doc.labels !== undefined && doc.selector === undefined) {
      targets.push({
        id: "(pasted labels)",
        kind: "",
        namespace: "",
        scope: "any",
        labels: strMap(doc.labels),
      });
      continue;
    }

    if (kind !== "" && doc.metadata?.labels) {
      targets.push({
        id: `${kind}/${namespace}/${nameOf(doc)}`,
        kind,
        namespace,
        scope: "any",
        labels: strMap(doc.metadata.labels),
      });
    }
  }

  return targets;
};

const inScope = (site: SelectorSite, target: Target): boolean => {
  if (site.scope !== "any" && target.scope !== "any" && site.scope !== target.scope) {
    return false;
  }
  // A selector on a namespaced object only ever considers objects in its own
  // namespace. Node and Namespace targets are cluster scoped and are exempt.
  if (site.scope === "pod" && target.scope === "pod" && site.namespace !== "") {
    return site.namespace === target.namespace;
  }
  return true;
};

// ---------------------------------------------------------------------------
// Tool one: label selector tester
// ---------------------------------------------------------------------------

export const testLabelSelector = (src: string): AnalysisResult => {
  const parsed = readDocs(
    src,
    "Nothing to test",
    "Paste a selector and the objects it is supposed to match, separated by ---. A selector on its own can be checked for validity, and a set of labels on its own has nothing to be checked against.",
  );
  if (!parsed.ok) return parsed.result;

  const docs = parsed.docs;
  const sites = collectSites(docs);
  const targets = collectTargets(docs);

  if (sites.length === 0) {
    return fail(
      "No selector found",
      "Nothing here carries a selector. Paste a Deployment, Service, PodDisruptionBudget or NetworkPolicy, or just the matchLabels and matchExpressions block on its own.",
    );
  }

  const findings: Finding[] = [];
  const lines: string[] = [];
  let dead = 0;
  let counted = 0;
  let invalidSites = 0;

  for (const site of sites) {
    const header = `${site.owner}  ${site.path}  (${site.form === "set" ? "set-based" : "equality-only"})`;
    lines.push(header, "-".repeat(header.length));

    // --- structural validity ------------------------------------------------

    if (site.errors.length > 0) {
      invalidSites++;
      lines.push("  INVALID: the API server would reject this object.");
      for (const message of site.errors) lines.push(`    ${message}`);
      lines.push("");

      const isShapeConfusion = site.errors.some((e) => e.includes("flat map[string]string"));
      findings.push({
        id: isShapeConfusion ? "SEL_WRONG_SELECTOR_SHAPE" : "SEL_INVALID",
        severity: "critical",
        lens: "validity",
        title: isShapeConfusion
          ? `${site.id} uses the set-based shape on a field that is a flat map`
          : `${site.id} is not a valid selector`,
        resource: site.id,
        detail: isShapeConfusion
          ? "There are two selector shapes in Kubernetes and they are not interchangeable. A Service selector and a nodeSelector are map[string]string. A workload's spec.selector, a PodDisruptionBudget selector and a NetworkPolicy podSelector are a LabelSelector, with matchLabels and matchExpressions. Putting one where the other belongs fails at unmarshalling time with an error that names a Go type, not your field."
          : "These are the API server's own validation rules for a label selector. The object is rejected at apply time, so nothing here ever ran.",
        fix: site.errors.join(" "),
        evidence: site.errors.length > 1 ? site.errors.join("\n") : undefined,
      });
      continue;
    }

    // --- empty and null, which are opposites --------------------------------

    if (site.state === "absent") {
      lines.push(`  ${site.requiredField ? "ABSENT" : "not set"}: matches nothing.`, `  ${site.absentMeaning}`, "");
      if (site.requiredField) {
        invalidSites++;
        findings.push({
          id: "SEL_REQUIRED_SELECTOR_ABSENT",
          severity: "critical",
          lens: "validity",
          title: `${site.id} is required and is not set`,
          resource: site.id,
          detail: site.absentMeaning,
          fix:
            site.templateLabels && Object.keys(site.templateLabels).length > 0
              ? `Add spec.selector.matchLabels holding the pod template labels: ${showLabels(site.templateLabels)}.`
              : "Add spec.selector with the labels the pod template carries.",
        });
      } else {
        findings.push({
          id: "SEL_NULL_MATCHES_NOTHING",
          severity: "medium",
          lens: "reliability",
          title: `${site.id} is null or absent, so it matches nothing`,
          resource: site.id,
          detail: `A null selector and an empty selector are not the same thing. Null matches nothing; {} matches everything. ${site.absentMeaning}`,
          fix: "Write {} if you meant everything, and a real selector if you meant something specific. Leaving the field out is the third, different option.",
        });
      }
      continue;
    }

    if (site.state === "empty") {
      if (site.emptyRejected) {
        invalidSites++;
        lines.push(`  INVALID: ${site.emptyRejected}.`, "");
        findings.push({
          id: "SEL_EMPTY_REJECTED",
          severity: "critical",
          lens: "validity",
          title: `${site.id} is empty, which this kind rejects`,
          resource: site.id,
          detail: `The API server refuses an empty selector on a ${site.kind} with the message "${site.emptyRejected}". An empty selector would match every pod in the namespace, so the controller would try to adopt all of them.`,
          fix: "Give the selector at least one requirement, matching the labels on the pod template.",
        });
        continue;
      }

      counted++;
      const scoped = targets.filter((t) => inScope(site, t));
      lines.push(
        `  empty selector: matches ${site.emptyMatchesAll ? "EVERYTHING" : "nothing"}.`,
        `  ${site.emptyMeaning}`,
      );
      if (site.emptyMatchesAll) {
        for (const target of scoped) lines.push(`    MATCH     ${target.id}`);
      } else {
        dead++;
      }
      lines.push("");

      findings.push({
        id: site.emptyMatchesAll ? "SEL_EMPTY_MATCHES_ALL" : "SEL_EMPTY_MATCHES_NOTHING",
        severity: site.emptyMatchesAll ? "high" : "medium",
        lens: "reliability",
        title: site.emptyMatchesAll
          ? `${site.id} is empty, so it matches every object in scope`
          : `${site.id} is empty, so it matches nothing`,
        resource: site.id,
        detail: `${site.emptyMeaning} The pair worth holding on to: {} and null are opposites, and they are one character apart in a diff.`,
        fix: site.emptyMatchesAll
          ? "Confirm that selecting everything is what was meant. If it was a placeholder, fill it in before this reaches a cluster with other workloads in the namespace."
          : "Write the labels you meant to select.",
      });
      continue;
    }

    // --- the ordinary case: requirements against objects --------------------

    counted++;
    lines.push(`  requirements (all must hold): ${site.requirements.map(describeRequirement).join(" AND ")}`);
    if (site.note) lines.push(`  note: ${site.note}`);

    const scoped = targets.filter((t) => inScope(site, t));
    const results = scoped.map((target) => ({
      target,
      outcome: matchAll(site.requirements, target.labels),
    }));
    const matched = results.filter((r) => r.outcome.ok);

    const width = Math.max(0, ...scoped.map((t) => t.id.length));
    for (const { target, outcome } of results) {
      lines.push(
        outcome.ok
          ? `    MATCH     ${target.id.padEnd(width)}  ${showLabels(target.labels)}`
          : `    no match  ${target.id.padEnd(width)}  ${outcome.failures[0]}`,
      );
      for (const extra of outcome.failures.slice(1)) {
        lines.push(`              ${" ".repeat(width)}  ${extra}`);
      }
    }
    // Found before the in-scope report below, because the cross-namespace case
    // is the one where nothing is in scope at all: the object that satisfies the
    // selector is exactly the one inScope filtered out.
    const crossNs =
      site.scope === "pod"
        ? targets.find(
            (t) =>
              t.scope === "pod" &&
              t.namespace !== site.namespace &&
              matchAll(site.requirements, t.labels).ok,
          )
        : undefined;

    lines.push(`  matches ${matched.length} of ${scoped.length} object${s(scoped.length)} in scope`);
    if (matched.length === 0 && crossNs) {
      lines.push(
        `  out of scope: ${crossNs.id} satisfies every requirement, in namespace ${crossNs.namespace}`,
      );
    }
    lines.push("");

    // A workload's selector must match its own pod template, or the object is
    // rejected. This is checked directly rather than through the target list,
    // because the template is part of the same document.
    if (site.templateLabels && SELECTOR_WORKLOADS.has(site.kind)) {
      const own = matchAll(site.requirements, site.templateLabels);
      if (!own.ok) {
        invalidSites++;
        findings.push({
          id: "SEL_TEMPLATE_MISMATCH",
          severity: "critical",
          lens: "validity",
          title: `${site.id} does not match its own pod template labels`,
          resource: site.id,
          detail: `The API server checks this at apply time and rejects the object with "selector does not match template labels". ${own.failures[0]}.`,
          fix: `Make spec.template.metadata.labels satisfy the selector, or change the selector. On a ${site.kind} the selector is immutable after creation, so on a live object the fix is to change the template labels, or to delete and recreate the workload.`,
          evidence: `pod template labels: ${showLabels(site.templateLabels)}\nselector: ${site.requirements.map(describeRequirement).join(" AND ")}`,
        });
      }
    }

    // scoped.length > 0 stays as the gate for the other empty-match findings:
    // with nothing in the input to compare against, "matches nothing" would be a
    // statement about the paste and not about the selector, and a selector on its
    // own is a supported input. Dropping the guard outright was rejected for
    // that reason, so the cross-namespace candidate opens the block instead.
    if (matched.length === 0 && (scoped.length > 0 || crossNs)) {
      dead++;

      // Rank by how much of the selector each object satisfied, so the report
      // names the one key that is wrong rather than saying "no match".
      const ranked = [...results].sort(
        (a, b) => b.outcome.passes.length - a.outcome.passes.length,
      );
      const best = ranked[0];

      const ownLabelMatch = results.find(
        (r) => r.target.ownerLabels && matchAll(site.requirements, r.target.ownerLabels).ok,
      );

      if (ownLabelMatch) {
        findings.push({
          id: "SEL_MATCHES_OWNER_NOT_PODS",
          severity: "critical",
          lens: "reliability",
          title: `${site.id} matches the ${ownLabelMatch.target.kind}'s own labels, not its pods`,
          resource: site.id,
          detail: `The selector is satisfied by metadata.labels on ${ownLabelMatch.target.kind}/${ownLabelMatch.target.namespace}/${ownLabelMatch.target.id}, and not by spec.template.metadata.labels. A pod selector matches pod labels. Those two blocks are usually written to look identical, which is what makes copying the wrong one so easy and so invisible in review.`,
          fix: `Select the pod template labels instead: ${showLabels(ownLabelMatch.target.labels)}.`,
          evidence: `object labels: ${showLabels(ownLabelMatch.target.ownerLabels ?? {})}\npod labels:    ${showLabels(ownLabelMatch.target.labels)}`,
        });
      } else if (crossNs) {
        findings.push({
          id: "SEL_CROSS_NAMESPACE_ONLY",
          severity: "critical",
          lens: "reliability",
          title: `${site.id} matches nothing in namespace ${site.namespace}`,
          resource: site.id,
          detail: `${crossNs.id} satisfies every requirement, but it is in namespace ${crossNs.namespace}. A selector on a namespaced object never reaches outside its own namespace, and there is no field that widens it.`,
          fix: `Move the selecting object into namespace ${crossNs.namespace}, or label something in ${site.namespace}.`,
        });
      } else if (best && best.outcome.passes.length > 0) {
        findings.push({
          id: "SEL_NEAR_MISS",
          severity: "high",
          lens: "reliability",
          title: `${site.id} matches nothing: ${best.outcome.failures[0]}`,
          resource: site.id,
          detail: `${best.target.id} satisfies ${best.outcome.passes.length} of ${site.requirements.length} requirement${s(site.requirements.length)}. Every requirement is ANDed, matchLabels with matchExpressions and each expression with the next, so one failing key is the same as no match at all.`,
          fix: best.outcome.failures.join(". ") + ".",
          evidence: `labels on ${best.target.id}: ${showLabels(best.target.labels)}`,
        });
      } else {
        findings.push({
          id: "SEL_MATCHES_NOTHING",
          severity: "high",
          lens: "reliability",
          title: `${site.id} matches none of the ${scoped.length} object${s(scoped.length)} in scope`,
          resource: site.id,
          detail:
            "No object here satisfies a single requirement. The object is still valid and still applies cleanly, which is the whole problem: nothing reports an empty match.",
          fix: `Compare the selector with the labels that are actually present: ${scoped.map((t) => `${t.id} has ${showLabels(t.labels)}`).join("; ")}.`,
        });
      }
    }

    // Two workload selectors matching the same pods fight over them, and the
    // symptom is pods being deleted by a controller nobody was looking at.
    if (SELECTOR_WORKLOADS.has(site.kind) && matched.length > 1) {
      const others = matched.filter((m) => !m.target.id.startsWith(`${site.kind}/${site.namespace}/${site.owner.split("/").pop()}`));
      if (others.length > 0) {
        findings.push({
          id: "SEL_OVERLAPPING_WORKLOAD",
          severity: "high",
          lens: "reliability",
          title: `${site.id} selects ${matched.length} pod sets, not just its own`,
          resource: site.id,
          detail: `It matches ${matched.map((m) => m.target.id).join(", ")}. Two controllers whose selectors overlap adopt each other's pods and delete them to hold their replica counts, which reads as pods restarting for no reason.`,
          fix: "Add a distinguishing label, app.kubernetes.io/instance or similar, to each pod template and to each selector.",
        });
      }
    }

    // Only reported when it actually decided a match, so it is never a lecture
    // about a rule the input did not exercise.
    const absenceMatch = matched.find((m) => m.outcome.satisfiedByAbsence.length > 0);
    if (absenceMatch) {
      findings.push({
        id: "SEL_MATCHED_BY_ABSENT_KEY",
        severity: "info",
        lens: "reliability",
        title: `${site.id} matches ${absenceMatch.target.id} because a key is missing`,
        resource: site.id,
        detail: `${absenceMatch.outcome.satisfiedByAbsence[0]}. NotIn and DoesNotExist both match objects that never carried the key, so a set-based exclusion also catches everything unlabelled. That is deliberate in Kubernetes and it is not the reading most people give it.`,
        fix: "If only objects that carry the key should be considered, AND an Exists requirement on the same key next to the NotIn.",
      });
    }

    if (site.kind === "Job" && site.state === "present" && docs.some((d) => String(d.kind ?? "") === "Job" && d.spec?.manualSelector !== true)) {
      findings.push({
        id: "SEL_JOB_MANUAL_SELECTOR",
        severity: "medium",
        lens: "validity",
        title: `${site.id} is set without spec.manualSelector`,
        resource: site.id,
        detail:
          "The Job controller generates a selector from a unique controller-uid label and overwrites what you wrote unless spec.manualSelector is true. Setting it by hand is how one Job ends up adopting a previous Job's pods and reporting them as its own completions.",
        fix: "Remove spec.selector and let the controller generate it, or set spec.manualSelector: true and accept that the uniqueness is now yours to guarantee.",
      });
    }
  }

  for (const site of sites) {
    if (site.note?.startsWith("spec.selector is immutable")) {
      findings.push({
        id: "SEL_IMMUTABLE",
        severity: "info",
        lens: "validity",
        title: `${site.owner} spec.selector cannot be changed after creation`,
        resource: site.owner,
        detail:
          "On a Deployment, StatefulSet, DaemonSet or ReplicaSet the selector is immutable. An apply that changes it is rejected with a field-is-immutable error, and the only way through is to delete the object and recreate it, which means the pods go away.",
        fix: "Get the selector right before the first apply. If it has to change on a live Deployment, create the replacement alongside it and cut traffic over rather than editing in place.",
      });
      break;
    }
  }

  const verdictTitle =
    invalidSites > 0
      ? `${invalidSites} selector${s(invalidSites)} the API server would reject`
      : targets.length === 0
        ? "No objects to match against"
        : dead === 0
          ? `Every selector matches at least one object`
          : `${dead} of ${counted} selector${s(counted)} match nothing`;

  const verdictDetail =
    invalidSites > 0
      ? "These fail validation at apply time, so the matching question is moot until they are fixed."
      : targets.length === 0
        ? "The selectors here are valid. Add the objects they are meant to select, as Pods or as workloads with a pod template, to see which ones match."
        : dead === 0
          ? "Each selector is satisfied by something in this input. Note what that does not say: a match here is a match against the objects you pasted, not against everything in the namespace."
          : "A selector that matches nothing is a valid object. It applies cleanly, reports no error, and quietly does nothing, which is why this is worth checking from the manifest.";

  return {
    verdict: {
      ok:
        invalidSites === 0 &&
        dead === 0 &&
        targets.length > 0 &&
        findings.every((f) => f.severity !== "critical"),
      title: verdictTitle,
      detail: verdictDetail,
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Match report",
    formattedNote:
      "Every requirement is ANDed. An empty selector {} matches everything; a null or absent selector matches nothing. A selector on a namespaced object only ever sees its own namespace.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// Tool two: taints and tolerations
// ---------------------------------------------------------------------------

const EFFECTS = new Set(["NoSchedule", "PreferNoSchedule", "NoExecute"]);

const WELL_KNOWN_TAINTS: Record<string, string> = {
  "node.kubernetes.io/not-ready":
    "the node's Ready condition is False. Added and removed by the node lifecycle controller, never by hand.",
  "node.kubernetes.io/unreachable":
    "the node controller cannot reach the kubelet, so Ready is Unknown. Usually a network partition rather than a dead node.",
  "node.kubernetes.io/memory-pressure": "the kubelet reported memory pressure.",
  "node.kubernetes.io/disk-pressure": "the kubelet reported disk pressure.",
  "node.kubernetes.io/pid-pressure": "the kubelet reported PID exhaustion.",
  "node.kubernetes.io/unschedulable": "the node is cordoned, which is spec.unschedulable: true.",
  "node.kubernetes.io/network-unavailable": "the node's network is not configured yet, usually a CNI that has not finished.",
  "node-role.kubernetes.io/control-plane":
    "the standard control plane taint, which keeps ordinary workloads off the control plane nodes.",
  "node-role.kubernetes.io/master":
    "the pre-1.24 spelling of the control plane taint. A cluster upgraded across 1.24 can carry both, and a toleration for only one of them stops working on a node that has the other.",
};

interface TaintDef {
  key: string;
  value: string;
  effect: string;
  /** Synthesised taints are labelled so the report does not claim you wrote them. */
  implicit?: string;
  errors: string[];
}

interface TolerationDef {
  key: string;
  operator: string;
  value: string;
  effect: string;
  tolerationSeconds?: number;
  /** Set when Kubernetes adds this toleration rather than the author. */
  implicit?: string;
  errors: string[];
}

interface NodeDef {
  id: string;
  name: string;
  labels: Record<string, string>;
  taints: TaintDef[];
  unschedulable: boolean;
}

interface AffinityTerm {
  expressions: Requirement[];
  fields: Requirement[];
  /** A field key other than metadata.name, which cannot be evaluated here. */
  unreadableFields: string[];
  errors: string[];
}

interface PodDef {
  id: string;
  kind: string;
  namespace: string;
  tolerations: TolerationDef[];
  nodeSelector: Record<string, string>;
  hasNodeSelector: boolean;
  requiredTerms: AffinityTerm[] | null;
  hasPreferredAffinity: boolean;
  nodeName: string;
  hostNetwork: boolean;
}

const describeTaint = (t: TaintDef): string =>
  `${t.key}${t.value === "" ? "" : `=${t.value}`}:${t.effect}`;

const describeToleration = (t: TolerationDef): string => {
  const key = t.key === "" ? "(any key)" : t.key;
  const effect = t.effect === "" ? "(any effect)" : t.effect;
  const body =
    t.operator === "Exists" ? `${key} Exists` : `${key}=${t.value}`;
  const seconds = t.tolerationSeconds === undefined ? "" : ` for ${t.tolerationSeconds}s`;
  return `${body}:${effect}${seconds}`;
};

/**
 * Follows k8s.io/api/core/v1 Toleration.ToleratesTaint exactly.
 *
 * The three rules people misremember, in order: an empty effect matches every
 * effect for that key, an empty key with Exists matches every taint, and Equal
 * compares the value while Exists ignores it entirely.
 */
const tolerates = (tol: TolerationDef, taint: TaintDef): boolean => {
  if (tol.effect !== "" && tol.effect !== taint.effect) return false;
  if (tol.key !== "" && tol.key !== taint.key) return false;
  if (tol.operator === "Exists") return true;
  // An absent operator defaults to Equal, which is why a toleration written
  // with only a key and a value still compares the value.
  return tol.value === taint.value;
};

const parseTaints = (raw: unknown): TaintDef[] => {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: unknown, i: number) => {
    const errors: string[] = [];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { key: "", value: "", effect: "", errors: [`spec.taints[${i}] must be a map with key and effect.`] };
    }
    const t = item as Doc;
    const key = t.key === undefined || t.key === null ? "" : String(t.key);
    const value = t.value === undefined || t.value === null ? "" : String(t.value);
    const effect = t.effect === undefined || t.effect === null ? "" : String(t.effect);

    if (key === "") errors.push(`spec.taints[${i}] has no key, which is required on a taint.`);
    else {
      const keyError = labelKeyError(key);
      if (keyError) errors.push(`spec.taints[${i}].key "${key}" is not a valid qualified name: ${keyError}.`);
    }
    const valueError = labelValueError(value);
    if (valueError) errors.push(`spec.taints[${i}].value is invalid: ${valueError}.`);
    if (!EFFECTS.has(effect)) {
      errors.push(
        `spec.taints[${i}].effect is "${effect}", which is not one of NoSchedule, PreferNoSchedule, NoExecute. A taint has no default effect and is rejected without one.`,
      );
    }
    return { key, value, effect, errors };
  });
};

const parseTolerations = (raw: unknown, path: string): TolerationDef[] => {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: unknown, i: number) => {
    const errors: string[] = [];
    const at = `${path}[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { key: "", operator: "Equal", value: "", effect: "", errors: [`${at} must be a map.`] };
    }
    const t = item as Doc;
    const key = t.key === undefined || t.key === null ? "" : String(t.key);
    const value = t.value === undefined || t.value === null ? "" : String(t.value);
    const effect = t.effect === undefined || t.effect === null ? "" : String(t.effect);
    // An absent operator is Equal, not Exists. Getting that backwards makes a
    // key-only toleration look like it tolerates any value of that key.
    const operator = t.operator === undefined || t.operator === null ? "Equal" : String(t.operator);
    const seconds =
      t.tolerationSeconds === undefined || t.tolerationSeconds === null
        ? undefined
        : Number(t.tolerationSeconds);

    if (operator !== "Equal" && operator !== "Exists") {
      errors.push(`${at}.operator is "${operator}". The only two are Equal and Exists, and an absent operator means Equal.`);
    }
    if (operator === "Exists" && value !== "") {
      errors.push(
        `${at} uses operator Exists with value "${value}". The value must be empty with Exists, and the API server rejects the pod rather than ignoring it.`,
      );
    }
    if (key === "" && operator !== "Exists") {
      errors.push(
        `${at} has an empty key with operator ${operator}. An empty key is only allowed with Exists, because it means "every taint key" and there is no value to compare against.`,
      );
    }
    if (key !== "") {
      const keyError = labelKeyError(key);
      if (keyError) errors.push(`${at}.key "${key}" is not a valid qualified name: ${keyError}.`);
    }
    if (effect !== "" && !EFFECTS.has(effect)) {
      errors.push(`${at}.effect is "${effect}", which is not one of NoSchedule, PreferNoSchedule, NoExecute. An empty effect is allowed and means all three.`);
    }
    if (seconds !== undefined) {
      if (!Number.isFinite(seconds)) {
        errors.push(`${at}.tolerationSeconds is not a number.`);
      } else if (effect !== "NoExecute") {
        errors.push(
          `${at} sets tolerationSeconds with effect "${effect === "" ? "(empty)" : effect}". tolerationSeconds only exists for NoExecute, because it counts down an eviction, and the API server requires effect to be NoExecute when it is set.`,
        );
      }
    }

    return { key, operator, value, effect, tolerationSeconds: seconds, errors };
  });
};

/** The tolerations the DaemonSet controller adds to every DaemonSet pod. */
const daemonSetTolerations = (hostNetwork: boolean): TolerationDef[] => {
  const make = (key: string, effect: string): TolerationDef => ({
    key,
    operator: "Exists",
    value: "",
    effect,
    errors: [],
    implicit: "added by the DaemonSet controller",
  });
  const list = [
    make("node.kubernetes.io/not-ready", "NoExecute"),
    make("node.kubernetes.io/unreachable", "NoExecute"),
    make("node.kubernetes.io/disk-pressure", "NoSchedule"),
    make("node.kubernetes.io/memory-pressure", "NoSchedule"),
    make("node.kubernetes.io/pid-pressure", "NoSchedule"),
    make("node.kubernetes.io/unschedulable", "NoSchedule"),
  ];
  if (hostNetwork) list.push(make("node.kubernetes.io/network-unavailable", "NoSchedule"));
  return list;
};

const parseAffinityTerms = (raw: unknown): AffinityTerm[] | null => {
  if (!raw || typeof raw !== "object") return null;
  const required = (raw as Doc).requiredDuringSchedulingIgnoredDuringExecution;
  if (!required || typeof required !== "object") return null;
  const terms = (required as Doc).nodeSelectorTerms;
  if (!Array.isArray(terms)) return [];

  return terms.map((raw: unknown) => {
    const errors: string[] = [];
    const unreadableFields: string[] = [];
    if (!raw || typeof raw !== "object") {
      return { expressions: [], fields: [], unreadableFields, errors: ["A nodeSelectorTerm must be a map."] };
    }
    const term = raw as Doc;
    const parsedExpr = parseSetSelector({ matchExpressions: term.matchExpressions }, true);
    errors.push(...parsedExpr.errors);

    const fields: Requirement[] = [];
    if (Array.isArray(term.matchFields)) {
      const parsedFields = parseSetSelector({ matchExpressions: term.matchFields }, true);
      errors.push(...parsedFields.errors.map((e) => e.replace("matchExpressions", "matchFields")));
      for (const req of parsedFields.requirements) {
        // metadata.name is the only field selector the scheduler supports here,
        // and it is the only one this tool can evaluate from a manifest.
        if (req.key === "metadata.name") fields.push(req);
        else unreadableFields.push(req.key);
      }
    }

    return { expressions: parsedExpr.requirements, fields, unreadableFields, errors };
  });
};

interface NodeVerdict {
  node: NodeDef;
  schedulable: boolean;
  undetermined: boolean;
  blockingTaints: TaintDef[];
  softTaints: TaintDef[];
  affinityFailures: string[];
  selectorFailures: string[];
  /** Tolerated NoExecute taints that will still evict, and when. */
  timedEvictions: string[];
  notes: string[];
}

const tolerationYaml = (taints: TaintDef[]): string => {
  const out = ["tolerations:"];
  for (const t of taints) {
    out.push(`  - key: ${yq(t.key)}`);
    if (t.value === "") {
      out.push(`    operator: "Exists"`);
    } else {
      out.push(`    operator: "Equal"`, `    value: ${yq(t.value)}`);
    }
    out.push(`    effect: ${yq(t.effect)}`);
  }
  return out.join("\n");
};

export const testTaintTolerations = (src: string): AnalysisResult => {
  const parsed = readDocs(
    src,
    "Nothing to schedule",
    "Paste your Nodes and your pods together, separated by ---. A Node carries spec.taints, a pod carries spec.tolerations, and the answer needs both.",
  );
  if (!parsed.ok) return parsed.result;

  const docs = parsed.docs;
  const findings: Finding[] = [];

  // --- nodes ---------------------------------------------------------------

  const nodes: NodeDef[] = docs
    .filter((d) => String(d.kind ?? "") === "Node")
    .map((d) => {
      const name = nameOf(d);
      const labels = strMap(d.metadata?.labels);
      if (!("kubernetes.io/hostname" in labels)) labels["kubernetes.io/hostname"] = name;
      const taints = parseTaints(d.spec?.taints);
      const unschedulable = d.spec?.unschedulable === true;
      if (unschedulable && !taints.some((t) => t.key === "node.kubernetes.io/unschedulable")) {
        // Cordoning a node adds this taint. Without synthesising it, a cordoned
        // node in the input would look like it accepts everything.
        taints.push({
          key: "node.kubernetes.io/unschedulable",
          value: "",
          effect: "NoSchedule",
          implicit: "added because spec.unschedulable is true",
          errors: [],
        });
      }
      return { id: `Node/${name}`, name, labels, taints, unschedulable };
    });

  // --- pods ----------------------------------------------------------------

  const pods: PodDef[] = [];
  for (const doc of docs) {
    const kind = String(doc.kind ?? "");
    const spec = podSpecOf(doc);
    if (!spec) continue;

    const namespace = nsOf(doc);
    const path =
      kind === "Pod"
        ? "spec.tolerations"
        : kind === "CronJob"
          ? "spec.jobTemplate.spec.template.spec.tolerations"
          : "spec.template.spec.tolerations";

    const written = parseTolerations(spec.tolerations, path);
    const hostNetwork = spec.hostNetwork === true;
    const tolerations = [...written];

    if (kind === "DaemonSet") {
      for (const implicit of daemonSetTolerations(hostNetwork)) {
        if (!written.some((w) => w.key === implicit.key && (w.effect === "" || w.effect === implicit.effect))) {
          tolerations.push(implicit);
        }
      }
    }

    // The DefaultTolerationSeconds admission plugin adds these to every pod
    // that does not already tolerate the key. This is the whole reason a pod
    // takes five minutes to move after its node stops answering.
    for (const key of ["node.kubernetes.io/not-ready", "node.kubernetes.io/unreachable"]) {
      if (!tolerations.some((t) => (t.key === key || t.key === "") && (t.effect === "" || t.effect === "NoExecute"))) {
        tolerations.push({
          key,
          operator: "Exists",
          value: "",
          effect: "NoExecute",
          tolerationSeconds: 300,
          errors: [],
          implicit: "added automatically by the DefaultTolerationSeconds admission plugin",
        });
      }
    }

    pods.push({
      id: kind === "Pod" ? `Pod/${namespace}/${nameOf(doc)}` : `${kind}/${namespace}/${nameOf(doc)} pods`,
      kind,
      namespace,
      tolerations,
      nodeSelector: strMap(spec.nodeSelector),
      hasNodeSelector: spec.nodeSelector !== undefined && spec.nodeSelector !== null,
      requiredTerms: parseAffinityTerms(spec.affinity?.nodeAffinity),
      hasPreferredAffinity:
        Array.isArray(spec.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution) &&
        spec.affinity.nodeAffinity.preferredDuringSchedulingIgnoredDuringExecution.length > 0,
      nodeName: spec.nodeName === undefined || spec.nodeName === null ? "" : String(spec.nodeName),
      hostNetwork,
    });
  }

  if (nodes.length === 0 && pods.length === 0) {
    return fail(
      "No Nodes and no pods found",
      "Nothing here has kind: Node, and nothing carries a pod spec. Paste at least one of each: `kubectl get node <name> -o yaml` gives you the taints.",
    );
  }

  // --- validity findings ---------------------------------------------------

  let invalid = 0;

  for (const node of nodes) {
    for (const taint of node.taints) {
      for (const message of taint.errors) {
        invalid++;
        findings.push({
          id: "TAINT_INVALID",
          severity: "critical",
          lens: "validity",
          title: `${node.id} has a taint the API server would reject`,
          resource: node.id,
          detail: message,
          fix: "A taint needs a key and one of the three effects. There is no default effect and an unknown one is not ignored.",
        });
      }
    }
    if (node.unschedulable) {
      findings.push({
        id: "NODE_CORDONED",
        severity: "medium",
        lens: "reliability",
        title: `${node.id} is cordoned`,
        resource: node.id,
        detail:
          "spec.unschedulable: true adds a node.kubernetes.io/unschedulable:NoSchedule taint, which is counted here. Pods already running stay put, because NoSchedule never evicts. That is why a cordon alone does not empty a node.",
        fix: "kubectl uncordon to take the taint off, or kubectl drain if the intent was to move the pods.",
      });
    }
  }

  for (const pod of pods) {
    for (const tol of pod.tolerations) {
      for (const message of tol.errors) {
        invalid++;
        findings.push({
          id: "TOLERATION_INVALID",
          severity: "critical",
          lens: "validity",
          title: `${pod.id} has a toleration the API server would reject`,
          resource: pod.id,
          detail: message,
          fix: "Fix the toleration before applying. A rejected pod spec on a Deployment means the ReplicaSet cannot create pods, and the failure shows up as an event on the ReplicaSet rather than anywhere obvious.",
        });
      }
    }

    // The blanket toleration. Legitimate for a DaemonSet, alarming anywhere
    // else, because it also covers not-ready, unreachable and control-plane.
    const blanket = pod.tolerations.find(
      (t) => t.key === "" && t.operator === "Exists" && t.effect === "" && !t.implicit,
    );
    if (blanket) {
      findings.push({
        id: "TOLERATION_BLANKET",
        severity: pod.kind === "DaemonSet" ? "medium" : "high",
        lens: "security",
        title: `${pod.id} tolerates every taint on every node`,
        resource: pod.id,
        detail:
          "An empty key with operator Exists and no effect matches every taint that exists or will ever exist. That includes node-role.kubernetes.io/control-plane, so these pods can land on control plane nodes, and it includes not-ready and unreachable with no tolerationSeconds, so they will never be evicted from a node that has stopped answering.",
        fix:
          pod.kind === "DaemonSet"
            ? "This is the normal way to run a node agent everywhere, and it is worth being deliberate about: name the taints instead if the agent does not need the control plane nodes."
            : "List the taint keys this workload actually needs to tolerate. A blanket toleration is a node placement policy with no boundary.",
        evidence: `tolerations:\n  - operator: "Exists"`,
      });
    }

    const controlPlane = pod.tolerations.filter(
      (t) =>
        !t.implicit &&
        (t.key === "node-role.kubernetes.io/control-plane" || t.key === "node-role.kubernetes.io/master"),
    );
    if (controlPlane.length === 1) {
      findings.push({
        id: "TOLERATION_CONTROL_PLANE_ONE_SPELLING",
        severity: "medium",
        lens: "reliability",
        title: `${pod.id} tolerates only "${controlPlane[0].key}"`,
        resource: pod.id,
        detail:
          "The control plane taint was renamed from node-role.kubernetes.io/master to node-role.kubernetes.io/control-plane in 1.24. Clusters built before that and upgraded through it can have nodes carrying either, so a toleration for one spelling silently stops applying on half the nodes.",
        fix: "Tolerate both keys, each with operator Exists and effect NoSchedule, until every node is known to carry the new one.",
      });
    }
    for (const t of controlPlane) {
      findings.push({
        id: "TOLERATION_CONTROL_PLANE",
        severity: "medium",
        lens: "security",
        title: `${pod.id} can schedule onto control plane nodes`,
        resource: pod.id,
        detail: `It tolerates ${t.key}, which is the taint that keeps ordinary workloads off the control plane. On a managed cluster the control plane is not yours to schedule on; on a self-managed one, a workload that starves the API server takes the cluster with it.`,
        fix: "Remove the toleration unless this is a cluster component that has to run there, and pair it with a nodeSelector or nodeAffinity so it only runs there.",
      });
      break;
    }

    for (const t of pod.tolerations) {
      if (!t.implicit && t.tolerationSeconds === 0) {
        findings.push({
          id: "TOLERATION_SECONDS_ZERO",
          severity: "info",
          lens: "reliability",
          title: `${pod.id} sets tolerationSeconds: 0`,
          resource: pod.id,
          detail:
            "Zero means evict immediately once the taint appears, which is different from omitting the field. Omitted means stay forever.",
          fix: "Keep it if instant eviction is wanted. For the not-ready and unreachable taints, zero turns a brief network blip into a full rescheduling of the workload.",
        });
      }
    }
  }

  // --- scheduling ----------------------------------------------------------

  const lines: string[] = [];
  const verdicts = new Map<string, NodeVerdict[]>();

  for (const pod of pods) {
    const perNode: NodeVerdict[] = [];

    for (const node of nodes) {
      const untolerated = node.taints.filter((t) => !pod.tolerations.some((tol) => tolerates(tol, t)));
      const blockingTaints = untolerated.filter((t) => t.effect === "NoSchedule" || t.effect === "NoExecute");
      const softTaints = untolerated.filter((t) => t.effect === "PreferNoSchedule");

      const timedEvictions: string[] = [];
      for (const taint of node.taints) {
        if (taint.effect !== "NoExecute") continue;
        const match = pod.tolerations.find((tol) => tolerates(tol, taint));
        if (match && match.tolerationSeconds !== undefined) {
          timedEvictions.push(
            `${describeTaint(taint)} is tolerated for ${match.tolerationSeconds}s${match.implicit ? ` (${match.implicit})` : ""}, then the pod is evicted`,
          );
        }
      }

      // Tolerating the taint is only half of it. nodeSelector and required
      // nodeAffinity are separate gates and both have to pass.
      const selectorOutcome = matchAll(
        Object.entries(pod.nodeSelector).map(([key, value]) => ({
          key,
          operator: "In" as ReqOperator,
          values: [value],
          equality: true,
        })),
        node.labels,
      );

      const affinityFailures: string[] = [];
      let undetermined = false;
      if (pod.requiredTerms !== null) {
        if (pod.requiredTerms.length === 0) {
          affinityFailures.push("requiredDuringScheduling has an empty nodeSelectorTerms list, which matches no node");
        } else {
          let anyTermPassed = false;
          const reasons: string[] = [];
          for (const term of pod.requiredTerms) {
            if (term.unreadableFields.length > 0) {
              undetermined = true;
              continue;
            }
            if (term.expressions.length === 0 && term.fields.length === 0) {
              reasons.push("a nodeSelectorTerm with no matchExpressions and no matchFields matches nothing");
              continue;
            }
            const exprOutcome = matchAll(term.expressions, node.labels);
            const fieldOutcome = matchAll(term.fields, { "metadata.name": node.name });
            if (exprOutcome.ok && fieldOutcome.ok) {
              anyTermPassed = true;
              break;
            }
            reasons.push(...exprOutcome.failures, ...fieldOutcome.failures);
          }
          if (!anyTermPassed && !undetermined) {
            affinityFailures.push(...(reasons.length > 0 ? [reasons[0]] : ["no nodeSelectorTerm is satisfied"]));
          }
        }
      }

      perNode.push({
        node,
        schedulable:
          blockingTaints.length === 0 && selectorOutcome.ok && affinityFailures.length === 0,
        undetermined,
        blockingTaints,
        softTaints,
        affinityFailures,
        selectorFailures: selectorOutcome.failures,
        timedEvictions,
        notes: [],
      });
    }

    verdicts.set(pod.id, perNode);
  }

  // --- the report ----------------------------------------------------------

  if (nodes.length > 0) {
    lines.push("NODES", "=====");
    for (const node of nodes) {
      lines.push(`${node.id}  ${showLabels(node.labels)}`);
      if (node.taints.length === 0) {
        lines.push("  no taints: this node accepts anything that its labels satisfy.");
      }
      for (const taint of node.taints) {
        const known = WELL_KNOWN_TAINTS[taint.key];
        lines.push(
          `  taint ${describeTaint(taint)}${taint.implicit ? `  [${taint.implicit}]` : ""}`,
        );
        if (known) lines.push(`    ${known}`);
      }
      lines.push("");
    }
  }

  lines.push("CAN THIS POD SCHEDULE HERE", "==========================");
  for (const pod of pods) {
    lines.push(pod.id);
    const written = pod.tolerations.filter((t) => !t.implicit);
    lines.push(
      `  tolerations: ${written.length === 0 ? "(none written)" : written.map(describeToleration).join(", ")}`,
    );
    const implicit = pod.tolerations.filter((t) => t.implicit);
    if (implicit.length > 0) {
      lines.push(`  added by Kubernetes: ${implicit.map(describeToleration).join(", ")}`);
    }
    if (pod.hasNodeSelector) lines.push(`  nodeSelector: ${showLabels(pod.nodeSelector)}`);
    if (pod.requiredTerms !== null) {
      lines.push(`  required nodeAffinity: ${pod.requiredTerms.length} term${s(pod.requiredTerms.length)}`);
    }
    if (!pod.hasNodeSelector && pod.requiredTerms === null) {
      lines.push("  no nodeSelector and no nodeAffinity: nothing pulls this pod towards any node.");
    }

    const perNode = verdicts.get(pod.id) ?? [];
    const width = Math.max(0, ...nodes.map((n) => n.id.length));
    for (const v of perNode) {
      if (v.undetermined) {
        lines.push(`    unknown   ${v.node.id.padEnd(width)}  nodeAffinity uses a matchFields key this tool cannot read`);
        continue;
      }
      if (v.schedulable) {
        const extras = [
          ...v.softTaints.map((t) => `${describeTaint(t)} makes it a last resort, not a refusal`),
          ...v.timedEvictions,
        ];
        lines.push(
          `    SCHEDULES ${v.node.id.padEnd(width)}${extras.length > 0 ? `  ${extras.join("; ")}` : ""}`,
        );
      } else {
        const why = [
          ...v.blockingTaints.map((t) => `${describeTaint(t)} is not tolerated`),
          ...v.selectorFailures.map((f) => `nodeSelector: ${f}`),
          ...v.affinityFailures.map((f) => `nodeAffinity: ${f}`),
        ];
        lines.push(`    BLOCKED   ${v.node.id.padEnd(width)}  ${why[0]}`);
        for (const extra of why.slice(1)) {
          lines.push(`              ${" ".repeat(width)}  ${extra}`);
        }
      }
    }
    lines.push("");
  }

  // --- scheduling findings -------------------------------------------------

  let stuck = 0;

  for (const pod of pods) {
    const perNode = verdicts.get(pod.id) ?? [];
    const usable = perNode.filter((v) => v.schedulable);
    const unknown = perNode.some((v) => v.undetermined);

    if (nodes.length > 0 && usable.length === 0 && !unknown) {
      stuck++;

      // Name the node it came closest on, and give the exact YAML for it.
      const ranked = [...perNode].sort(
        (a, b) =>
          a.blockingTaints.length + a.affinityFailures.length + a.selectorFailures.length -
          (b.blockingTaints.length + b.affinityFailures.length + b.selectorFailures.length),
      );
      const closest = ranked[0];
      const affinityBlocked =
        closest.blockingTaints.length === 0 &&
        (closest.affinityFailures.length > 0 || closest.selectorFailures.length > 0);

      findings.push({
        id: "POD_UNSCHEDULABLE",
        severity: "critical",
        lens: "reliability",
        title: `${pod.id} cannot schedule on any node in this input`,
        resource: pod.id,
        detail: affinityBlocked
          ? `Every node refuses it, and on ${closest.node.id} the taints are all tolerated: it is the label constraints that fail. ${[...closest.selectorFailures, ...closest.affinityFailures][0]}. Tolerating a taint and being allowed by nodeSelector or nodeAffinity are two separate gates, and both have to pass.`
          : `On ${closest.node.id} the blocking taint is ${describeTaint(closest.blockingTaints[0])}. A pod with nothing to schedule on sits in Pending with a FailedScheduling event, and the Deployment reports no error of its own.`,
        fix: affinityBlocked
          ? `Fix the label constraint, or label the node. Adding a toleration will not help here: tolerations only permit, they never attract.`
          : `Add the toleration for ${closest.node.id}:\n${tolerationYaml(closest.blockingTaints)}`,
        evidence: affinityBlocked ? undefined : tolerationYaml(closest.blockingTaints),
      });
    }

    if (unknown) {
      findings.push({
        id: "AFFINITY_NOT_READABLE",
        severity: "info",
        lens: "validity",
        title: `${pod.id} uses a nodeAffinity matchFields key this tool cannot evaluate`,
        resource: pod.id,
        detail:
          "matchFields is evaluated against node fields rather than labels, and metadata.name is the only one the scheduler supports. Anything else here is left undecided rather than guessed at.",
        fix: "Nothing to change if the field is right. The taint and toleration parts of this report are unaffected.",
      });
    }

    // The misconception the whole tool exists for: a toleration on a pod with
    // no placement rule permits the tainted node and does not prefer it.
    if (!pod.hasNodeSelector && pod.requiredTerms === null && !pod.hasPreferredAffinity) {
      const tolerated = nodes.filter(
        (n) =>
          n.taints.length > 0 &&
          n.taints.every((t) => pod.tolerations.some((tol) => tolerates(tol, t))) &&
          n.taints.some((t) => !t.implicit),
      );
      const alsoOpen = usable.filter((v) => v.node.taints.length === 0);
      if (tolerated.length > 0 && alsoOpen.length > 0 && pod.kind !== "DaemonSet") {
        findings.push({
          id: "TOLERATION_IS_NOT_ATTRACTION",
          severity: "high",
          lens: "reliability",
          title: `${pod.id} tolerates ${tolerated[0].id} but nothing sends it there`,
          resource: pod.id,
          detail: `A toleration is permission, not attraction. This pod is allowed on ${tolerated.map((n) => n.name).join(", ")}, and it is equally allowed on ${alsoOpen.map((v) => v.node.name).join(", ")}, which have no taints at all. The scheduler will pick on its usual scoring, so the pod usually lands on the ordinary nodes and the dedicated ones sit idle.`,
          fix: `Add the placement rule as well:\n\nnodeSelector:\n  ${Object.entries(tolerated[0].labels).filter(([k]) => k !== "kubernetes.io/hostname")[0]?.join(": ") ?? "your-node-label: value"}\n\nor spec.affinity.nodeAffinity for anything more than equality. The taint keeps other pods off; the affinity brings this one on.`,
        });
      }
    }

    // A pod pinned to a node with spec.nodeName bypasses the scheduler, so the
    // question changes from "will it schedule" to "will it be evicted".
    if (pod.nodeName !== "") {
      const node = nodes.find((n) => n.name === pod.nodeName);
      if (node) {
        const untolerated = node.taints.filter((t) => !pod.tolerations.some((tol) => tolerates(tol, t)));
        const noExecute = untolerated.filter((t) => t.effect === "NoExecute");
        const noSchedule = untolerated.filter((t) => t.effect === "NoSchedule");
        if (noExecute.length > 0) {
          findings.push({
            id: "POD_EVICTED_NOW",
            severity: "critical",
            lens: "reliability",
            title: `${pod.id} is on ${node.id} and does not tolerate a NoExecute taint there`,
            resource: pod.id,
            detail: `${describeTaint(noExecute[0])} evicts running pods, not only new ones. With no matching toleration the pod is removed as soon as the taint is applied, with no tolerationSeconds grace.`,
            fix: `Add the toleration, with tolerationSeconds if a grace period is wanted:\n${tolerationYaml(noExecute)}`,
          });
        } else if (noSchedule.length > 0) {
          findings.push({
            id: "POD_STAYS_DESPITE_TAINT",
            severity: "info",
            lens: "reliability",
            title: `${pod.id} keeps running on ${node.id} despite ${describeTaint(noSchedule[0])}`,
            resource: pod.id,
            detail:
              "NoSchedule applies to placement only. A pod already running on the node stays there, which is why tainting a node does not drain it and why the same pod would not be placed there again if it were deleted.",
            fix: "Use NoExecute, or drain the node, if the intent was to move what is already running.",
          });
        }
      }
    }
  }

  // A NoExecute taint in the input is an eviction that has already happened or
  // is about to. Only reported against the pods actually present.
  for (const node of nodes) {
    for (const taint of node.taints) {
      if (taint.effect !== "NoExecute" || taint.implicit) continue;
      const exposed = pods.filter((p) => !p.tolerations.some((tol) => tolerates(tol, taint)));
      if (exposed.length === 0) continue;
      findings.push({
        id: "TAINT_NOEXECUTE_EVICTS",
        severity: "high",
        lens: "reliability",
        title: `${describeTaint(taint)} on ${node.id} evicts running pods`,
        resource: node.id,
        detail: `NoExecute is the only effect that touches pods that are already running. ${exposed.map((p) => p.id).join(", ")} ${exposed.length === 1 ? "does" : "do"} not tolerate it, so ${exposed.length === 1 ? "it is" : "they are"} removed from this node rather than simply being kept off it in future.`,
        fix: `Use NoSchedule if the intent was to stop new pods landing, or add a toleration with tolerationSeconds to give the workload a window:\n${tolerationYaml([taint])}`,
      });
    }
  }

  // Reported at low severity because the node list here is whatever was pasted,
  // which is rarely the whole cluster.
  for (const pod of pods) {
    for (const tol of pod.tolerations) {
      if (tol.implicit || tol.key === "") continue;
      const used = nodes.some((n) => n.taints.some((t) => tolerates(tol, t)));
      if (!used && nodes.length > 0) {
        findings.push({
          id: "TOLERATION_MATCHES_NO_TAINT",
          severity: "low",
          lens: "reliability",
          title: `${pod.id} tolerates ${describeToleration(tol)}, which no node here carries`,
          resource: pod.id,
          detail:
            "The toleration does nothing against the nodes in this input. That is fine if the tainted nodes were not pasted, and it is worth a look if it was written expecting the pod to be placed somewhere, because a toleration never places anything.",
          fix: "Confirm the taint key and value against `kubectl get nodes -o custom-columns=NAME:.metadata.name,TAINTS:.spec.taints`, and remove the toleration if the taint it was written for is gone.",
        });
      }
    }
  }

  if (pods.length > 0) {
    findings.push({
      id: "TOLERATION_DEFAULT_NOT_READY",
      severity: "info",
      lens: "reliability",
      title: "Every pod here already tolerates not-ready and unreachable for 300 seconds",
      resource: pods.map((p) => p.id).join(", "),
      detail:
        "The DefaultTolerationSeconds admission plugin adds node.kubernetes.io/not-ready:NoExecute and node.kubernetes.io/unreachable:NoExecute with tolerationSeconds: 300 to any pod that does not already tolerate those keys. This is why a pod on a node that dies takes five minutes to appear elsewhere: nothing is stuck, the default toleration is holding it in place.",
      fix: "Set both tolerations explicitly with a shorter tolerationSeconds on workloads that must move faster. Lowering it everywhere turns a brief network blip into a cluster-wide reschedule, so it is a per-workload decision.",
    });
  }

  const seen = new Set<string>();
  for (const node of nodes) {
    for (const taint of node.taints) {
      if (WELL_KNOWN_TAINTS[taint.key] && !seen.has(taint.key)) seen.add(taint.key);
    }
  }
  if (seen.size > 0) {
    lines.push("WELL-KNOWN TAINTS IN THIS INPUT", "===============================");
    for (const key of seen) lines.push(`${key}`, `  ${WELL_KNOWN_TAINTS[key]}`);
  }

  const title =
    invalid > 0
      ? `${invalid} taint or toleration the API server would reject`
      : nodes.length === 0
        ? "No Node objects to schedule against"
        : pods.length === 0
          ? "No pods to place"
          : stuck === 0
            ? `Every pod has at least one node it can schedule on`
            : `${stuck} pod${s(stuck)} cannot schedule on any node here`;

  const detail =
    invalid > 0
      ? "These fail validation at apply time. The placement answer below assumes they are fixed as written."
      : nodes.length === 0
        ? "The tolerations here are readable, but a toleration on its own permits nothing in particular. Paste the Node objects, taints included, to see where these pods can land."
        : pods.length === 0
          ? "The taints here are readable. Paste a Pod, Deployment or DaemonSet alongside them to see what they let through."
          : stuck === 0
            ? "Each pod tolerates the taints on at least one node and passes that node's label constraints. Being allowed onto a node is not the same as being sent there: that is nodeSelector and nodeAffinity, and it is checked separately below."
            : "A pod with nowhere to go stays Pending. The Deployment reports no error, and the reason is a FailedScheduling event on the pod, which is one kubectl describe away and easy to never look at.";

  return {
    verdict: {
      ok:
        invalid === 0 &&
        stuck === 0 &&
        nodes.length > 0 &&
        pods.length > 0 &&
        findings.every((f) => f.severity !== "critical"),
      title,
      detail,
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Placement report",
    formattedNote:
      "Tolerations permit, they never attract: sending a pod to a node is nodeSelector or nodeAffinity, and both gates have to pass. NoSchedule and PreferNoSchedule affect placement only; NoExecute also removes pods that are already running.",
    formattedApply: false,
  };
};
