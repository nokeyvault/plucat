// Kubernetes patch tester: what `kubectl patch --type=` actually does.
//
// Three algorithms, and the difference between them is the whole point. The
// case that costs people a workload is a list. `--type=merge` replaces a list
// wholesale, `--type=strategic` merges it by a key the API server knows about,
// and `--type=json` addresses one element by position. Picking the wrong one is
// how somebody patches an image and deletes a sidecar in the same command.
//
// The honesty constraint is LIST_RULES below. Strategic merge is not a generic
// algorithm: the merge keys come from `patchStrategy` and `patchMergeKey`
// struct tags compiled into the API server's Go types, so they exist only for
// built-in kinds. A CustomResource has no such tags, and the API server refuses
// a strategic patch against one outright. Where a path is not in the table this
// says the path is not modelled rather than guessing a key, because a
// confidently wrong merge result is worse than an admitted gap. Same stance as
// terraform.ts, where a value behind a variable produces silence rather than a
// finding.
//
// Nothing here throws to its caller. Every algorithm walks a structure a
// stranger pasted, so cycles, depth, scalars where a list belongs and pointers
// that are not strings all have to come back as a verdict. mountWorkbench and
// the mount function below both treat a throw as our bug and say so, which
// leaves the visitor with no answer at all.

import { loadAll, dump } from "js-yaml";
import { buildExcerpt, renderFindings, renderVerdict } from "./findings";
import type { AnalysisResult, Finding, Verdict } from "./findings";

export type PatchType = "strategic" | "merge" | "json";

export interface PatchOutcome extends AnalysisResult {
  /** The patched object as YAML. Absent when the patch was rejected. */
  result?: string;
  /** One line per changed path, ready to drop into a <pre>. */
  changes?: string;
  /** How many paths differ between the original and the result. */
  changeCount: number;
}

// --- limits ------------------------------------------------------------------
//
// A pasted document is untrusted input, so every walk is bounded. The depth cap
// is well past anything Kubernetes produces (a CronJob pod template bottoms out
// around fifteen) and the node budget stops a YAML alias fan-out from turning a
// small file into an exponential clone.

const MAX_DEPTH = 100;
const MAX_NODES = 200_000;
const MAX_OPS = 500;

/**
 * Thrown internally and caught at the one exported boundary, so a structural
 * refusal reaches the visitor as a verdict rather than as "something went
 * wrong".
 */
class PatchAbort extends Error {
  constructor(
    public title: string,
    public why: string,
  ) {
    super(title);
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const describe = (v: unknown): string => {
  if (v === undefined) return "absent";
  if (v === null) return "null";
  if (Array.isArray(v)) return `a list of ${v.length}`;
  if (typeof v === "object") return "a mapping";
  if (typeof v === "string") return `the string ${JSON.stringify(v)}`;
  return `the ${typeof v} ${String(v)}`;
};

const show = (value: unknown): string => {
  if (value === undefined) return "(absent)";
  if (value === null) return "null";
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return json.length > 140 ? `${json.slice(0, 137)}...` : json;
  }
  return String(value);
};

/**
 * Deep copy with a cycle guard and a node budget. `seen` is added to and
 * removed from along the current path, so a genuine ancestor reference (which
 * a YAML alias can produce) is refused while an alias used twice as a sibling,
 * which is the ordinary case, still copies.
 */
const clone = (
  value: unknown,
  depth = 0,
  seen: Set<object> = new Set(),
  budget = { n: 0 },
): unknown => {
  if (depth > MAX_DEPTH) {
    throw new PatchAbort(
      "Nested too deeply to work with",
      `Something in this input is more than ${MAX_DEPTH} levels deep. Kubernetes objects do not get anywhere near that, so this is almost certainly a YAML alias pointing back into its own subtree.`,
    );
  }
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) {
    throw new PatchAbort(
      "The document refers to itself",
      "A YAML alias points back at one of its own ancestors, so the object has no finite form. The API server rejects this too.",
    );
  }
  budget.n += 1;
  if (budget.n > MAX_NODES) {
    throw new PatchAbort(
      "Document is too large to work with",
      `Expanding it passes ${MAX_NODES.toLocaleString("en-US")} nodes. If this came from aliases, the expanded object is far larger than the file.`,
    );
  }
  seen.add(value);
  let out: unknown;
  if (Array.isArray(value)) {
    out = value.map((item) => clone(item, depth + 1, seen, budget));
  } else {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = clone(v, depth + 1, seen, budget);
    }
    out = copy;
  }
  seen.delete(value);
  return out;
};

/** Structural equality, which is what RFC 6902 `test` compares. */
const deepEqual = (a: unknown, b: unknown, depth = 0): boolean => {
  if (depth > MAX_DEPTH) return false;
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i], depth + 1));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => k in bo && deepEqual(ao[k], bo[k], depth + 1));
};

// --- the merge-key table -----------------------------------------------------
//
// These are the `patchMergeKey` / `patchStrategy` struct tags from the upstream
// Go types, transcribed for the paths people actually patch. Two details are
// worth knowing before editing this.
//
// `ports` has two different merge keys depending on where it sits:
// ContainerPort merges on `containerPort`, ServicePort merges on `port`. A
// table keyed on the field name alone would be confidently wrong for one of
// them, so every rule matches a full path and the Service rule is also gated on
// the object's kind.
//
// `metadata.finalizers` is `patchStrategy:"merge"` on a list of plain strings,
// which means a strategic patch takes the union. That is why
// `kubectl patch -p '{"metadata":{"finalizers":[]}}'` with the default type
// does nothing at all, and why removing a finalizer needs --type=merge or
// --type=json. It reads like an atomic list and is not one.

type ListStrategy =
  | { kind: "merge"; key: string }
  | { kind: "primitive" }
  | { kind: "atomic" };

interface ListRule {
  match: RegExp;
  /** Restricts the rule to specific object kinds, where the path alone is ambiguous. */
  kinds?: string[];
  strategy: ListStrategy;
  /** The Go type the tag came from, printed in findings so the claim is checkable. */
  where: string;
}

/** Every place a PodSpec can sit in a built-in workload kind. */
const POD_SPEC =
  "(?:spec|spec\\.template\\.spec|spec\\.jobTemplate\\.spec\\.template\\.spec)";
const CONTAINER = `${POD_SPEC}\\.(?:containers|initContainers|ephemeralContainers)\\[\\]`;

const LIST_RULES: ListRule[] = [
  // PodSpec
  {
    match: new RegExp(
      `^${POD_SPEC}\\.(containers|initContainers|ephemeralContainers|volumes|imagePullSecrets|resourceClaims|schedulingGates)$`,
    ),
    strategy: { kind: "merge", key: "name" },
    where: "PodSpec",
  },
  {
    match: new RegExp(`^${POD_SPEC}\\.hostAliases$`),
    strategy: { kind: "merge", key: "ip" },
    where: "PodSpec.HostAliases",
  },
  {
    match: new RegExp(`^${POD_SPEC}\\.topologySpreadConstraints$`),
    strategy: { kind: "merge", key: "topologyKey" },
    where: "PodSpec.TopologySpreadConstraints",
  },
  {
    match: new RegExp(`^${POD_SPEC}\\.(tolerations|readinessGates)$`),
    strategy: { kind: "atomic" },
    where: "PodSpec, no patchStrategy tag",
  },
  // Container
  {
    match: new RegExp(`^${CONTAINER}\\.ports$`),
    strategy: { kind: "merge", key: "containerPort" },
    where: "Container.Ports",
  },
  {
    match: new RegExp(`^${CONTAINER}\\.env$`),
    strategy: { kind: "merge", key: "name" },
    where: "Container.Env",
  },
  {
    match: new RegExp(`^${CONTAINER}\\.volumeMounts$`),
    strategy: { kind: "merge", key: "mountPath" },
    where: "Container.VolumeMounts",
  },
  {
    match: new RegExp(`^${CONTAINER}\\.volumeDevices$`),
    strategy: { kind: "merge", key: "devicePath" },
    where: "Container.VolumeDevices",
  },
  {
    match: new RegExp(`^${CONTAINER}\\.(command|args|envFrom)$`),
    strategy: { kind: "atomic" },
    where: "Container, no patchStrategy tag",
  },
  {
    match: new RegExp(`^${CONTAINER}\\.securityContext\\.capabilities\\.(add|drop)$`),
    strategy: { kind: "atomic" },
    where: "Capabilities, no patchStrategy tag",
  },
  // ObjectMeta, at any depth, because a pod template carries one too.
  {
    match: /(^|\.)metadata\.finalizers$/,
    strategy: { kind: "primitive" },
    where: 'ObjectMeta.Finalizers, patchStrategy:"merge" on a list of strings',
  },
  {
    match: /(^|\.)metadata\.ownerReferences$/,
    strategy: { kind: "merge", key: "uid" },
    where: "ObjectMeta.OwnerReferences",
  },
  {
    match: /(^|\.)status\.conditions$/,
    strategy: { kind: "merge", key: "type" },
    where: "Conditions",
  },
  // Kind-gated, where the path alone would be ambiguous.
  {
    match: /^spec\.ports$/,
    kinds: ["Service"],
    strategy: { kind: "merge", key: "port" },
    where: "ServiceSpec.Ports",
  },
  {
    match: /^spec\.(rules|tls)$/,
    kinds: ["Ingress"],
    strategy: { kind: "atomic" },
    where: "IngressSpec, listType=atomic",
  },
  {
    match: /^rules$/,
    kinds: ["Role", "ClusterRole"],
    strategy: { kind: "atomic" },
    where: "Role.Rules, no patchStrategy tag",
  },
  {
    match: /^subjects$/,
    kinds: ["RoleBinding", "ClusterRoleBinding"],
    strategy: { kind: "atomic" },
    where: "RoleBinding.Subjects, no patchStrategy tag",
  },
  {
    match: /^spec\.(ingress|egress)$/,
    kinds: ["NetworkPolicy"],
    strategy: { kind: "atomic" },
    where: "NetworkPolicySpec, no patchStrategy tag",
  },
  {
    match: /^spec\.metrics$/,
    kinds: ["HorizontalPodAutoscaler"],
    strategy: { kind: "atomic" },
    where: "HorizontalPodAutoscalerSpec.Metrics",
  },
  {
    match: /^spec\.volumeClaimTemplates$/,
    kinds: ["StatefulSet"],
    strategy: { kind: "atomic" },
    where: "StatefulSetSpec.VolumeClaimTemplates",
  },
  {
    match: /^webhooks$/,
    kinds: ["ValidatingWebhookConfiguration", "MutatingWebhookConfiguration"],
    strategy: { kind: "merge", key: "name" },
    where: "WebhookConfiguration.Webhooks",
  },
];

/** The API groups whose Go types are compiled into the API server. */
const BUILT_IN_GROUPS = new Set([
  "",
  "apps",
  "batch",
  "autoscaling",
  "policy",
  "networking.k8s.io",
  "rbac.authorization.k8s.io",
  "storage.k8s.io",
  "apiextensions.k8s.io",
  "admissionregistration.k8s.io",
  "scheduling.k8s.io",
  "node.k8s.io",
  "coordination.k8s.io",
  "certificates.k8s.io",
  "authentication.k8s.io",
  "authorization.k8s.io",
  "discovery.k8s.io",
  "events.k8s.io",
  "flowcontrol.apiserver.k8s.io",
  "resource.k8s.io",
]);

const apiGroup = (apiVersion: unknown): string => {
  if (typeof apiVersion !== "string" || apiVersion === "") return "";
  const slash = apiVersion.indexOf("/");
  return slash === -1 ? "" : apiVersion.slice(0, slash);
};

/**
 * The table applies only to built-in kinds, and that is not a detail. The merge
 * keys are Go struct tags, so a CustomResource has none, whatever its fields are
 * called. `spec.containers` on a Prometheus is not PodSpec.Containers and must
 * not be merged by name just because it looks the part.
 */
const lookupList = (path: string, ctx: Ctx): ListRule | undefined => {
  if (ctx.isCustom) return undefined;
  return LIST_RULES.find(
    (rule) => rule.match.test(path) && (!rule.kinds || rule.kinds.includes(ctx.kind)),
  );
};

// --- JSON Pointer, RFC 6901 --------------------------------------------------

const encodePointer = (tokens: string[]): string =>
  tokens.length === 0
    ? ""
    : `/${tokens.map((t) => t.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;

const parsePointer = (
  raw: unknown,
): { tokens: string[] } | { error: string; unescaped?: boolean } => {
  if (typeof raw !== "string") {
    return { error: `a JSON Pointer must be a string, and this one is ${describe(raw)}` };
  }
  if (raw === "") return { tokens: [] };
  if (!raw.startsWith("/")) {
    return {
      error: `a JSON Pointer must start with "/" or be the empty string, and this one is ${JSON.stringify(raw)}`,
    };
  }
  const tokens: string[] = [];
  for (const part of raw.slice(1).split("/")) {
    // RFC 6901 allows exactly two escapes. A bare "~" is invalid, and it is how
    // an annotation key containing a tilde gets silently mangled.
    if (/~(?![01])/.test(part)) {
      return {
        error: `the segment ${JSON.stringify(part)} contains a "~" that is not part of "~0" or "~1". A literal tilde in a key has to be written "~0"`,
        unescaped: true,
      };
    }
    // Order matters: "~01" must decode to "~1", so "~1" is expanded first.
    tokens.push(part.replace(/~1/g, "/").replace(/~0/g, "~"));
  }
  return { tokens };
};

const arrayIndex = (token: string): number | null =>
  /^(0|[1-9][0-9]*)$/.test(token) ? Number(token) : null;

interface DescendFail {
  ok: false;
  at: number;
  reason: string;
  /** A corrected pointer, when the failure looks like an unescaped "/" in a key. */
  suggestion?: string;
  outOfRange?: boolean;
}

/**
 * When a key lookup fails, check whether joining this segment with the ones
 * after it names a key that does exist. That is the annotation case:
 * `/metadata/annotations/kubernetes.io/ingress.class` should have been
 * `/metadata/annotations/kubernetes.io~1ingress.class`, and the split pointer
 * fails in a way that looks like a missing field.
 */
const suggestUnescaped = (
  node: Record<string, unknown>,
  tokens: string[],
  at: number,
): string | undefined => {
  for (let end = tokens.length; end > at + 1; end--) {
    const joined = tokens.slice(at, end).join("/");
    if (Object.prototype.hasOwnProperty.call(node, joined)) {
      return encodePointer([...tokens.slice(0, at), joined, ...tokens.slice(end)]);
    }
  }
  return undefined;
};

const descend = (
  root: unknown,
  tokens: string[],
  count: number,
): { ok: true; value: unknown } | DescendFail => {
  let node = root;
  for (let i = 0; i < count; i++) {
    const token = tokens[i] as string;
    if (Array.isArray(node)) {
      const index = arrayIndex(token);
      if (index === null) {
        return {
          ok: false,
          at: i,
          reason: `${encodePointer(tokens.slice(0, i))} is a list of ${node.length}, and ${JSON.stringify(token)} is not a list index`,
        };
      }
      if (index >= node.length) {
        return {
          ok: false,
          at: i,
          outOfRange: true,
          reason: `index ${index} is past the end of a list of ${node.length}, so the highest valid index is ${node.length - 1}`,
        };
      }
      node = node[index];
    } else if (isPlainObject(node)) {
      if (!Object.prototype.hasOwnProperty.call(node, token)) {
        return {
          ok: false,
          at: i,
          reason: `there is no key ${JSON.stringify(token)} at ${encodePointer(tokens.slice(0, i)) || "the root"}`,
          suggestion: suggestUnescaped(node, tokens, i),
        };
      }
      node = node[token];
    } else {
      return {
        ok: false,
        at: i,
        reason: `${encodePointer(tokens.slice(0, i)) || "the root"} is ${describe(node)}, so it has no member ${JSON.stringify(token)}`,
      };
    }
  }
  return { ok: true, value: node };
};

// --- shared analysis context -------------------------------------------------

interface Ctx {
  kind: string;
  resource: string;
  isCustom: boolean;
  findings: Finding[];
  seenIds: Set<string>;
}

const add = (ctx: Ctx, finding: Finding): void => {
  const key = `${finding.id}|${finding.title}`;
  if (ctx.seenIds.has(key)) return;
  ctx.seenIds.add(key);
  ctx.findings.push(finding);
};

const namesOf = (list: unknown[], key: string): string[] =>
  list
    .map((item) =>
      isPlainObject(item) && item[key] !== undefined ? String(item[key]) : null,
    )
    .filter((v): v is string => v !== null);

// --- JSON Merge Patch, RFC 7386 ----------------------------------------------

const mergePatch = (target: unknown, patch: unknown, depth = 0): unknown => {
  if (depth > MAX_DEPTH) {
    throw new PatchAbort(
      "Patch is nested too deeply",
      `The patch passes ${MAX_DEPTH} levels of nesting.`,
    );
  }
  // The whole of RFC 7386 in one branch: anything that is not a mapping,
  // including every list, replaces the target outright.
  if (!isPlainObject(patch)) return clone(patch);

  const base: Record<string, unknown> = isPlainObject(target)
    ? (clone(target) as Record<string, unknown>)
    : {};

  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete base[key];
      continue;
    }
    base[key] = mergePatch(base[key], value, depth + 1);
  }
  return base;
};

/**
 * Walk the merge patch alongside the target looking for lists it replaces, and
 * say what strategic merge would have done with the same path instead. This is
 * the destructive case the tool exists to show.
 */
const scanMergeReplacements = (
  target: unknown,
  patch: unknown,
  path: string,
  ctx: Ctx,
  depth = 0,
): void => {
  if (depth > MAX_DEPTH) return;

  if (Array.isArray(patch)) {
    if (!Array.isArray(target)) return;
    const rule = lookupList(path, ctx);
    const strategy = rule?.strategy;

    if (strategy?.kind === "merge") {
      const key = strategy.key;
      const had = namesOf(target, key);
      const kept = new Set(namesOf(patch, key));
      const lost = had.filter((name) => !kept.has(name));
      add(ctx, {
        id: "K8SPATCH_MERGE_REPLACES_LIST",
        severity: lost.length > 0 ? "critical" : "high",
        lens: lost.length > 0 ? "reliability" : "validity",
        title:
          lost.length > 0
            ? `${path} loses ${lost.length} element${lost.length === 1 ? "" : "s"}: a merge patch replaces the whole list`
            : `${path} is replaced wholesale, not merged`,
        resource: ctx.resource,
        detail: `A JSON Merge Patch replaces every list outright, so ${path} goes from ${target.length} element${target.length === 1 ? "" : "s"} to ${patch.length}.${lost.length > 0 ? ` Gone: ${lost.join(", ")}.` : ""} Strategic merge, which is what plain kubectl patch and kubectl apply use, merges this list by ${key} (${rule?.where}) and would have kept the elements the patch does not mention.`,
        fix: `Drop --type=merge to get the strategic default, or use --type=json with one targeted operation, for example replace on ${encodePointer([...path.split("."), "0", "image"])}.`,
        evidence: `before  ${show(target)}\nafter   ${show(patch)}`,
      });
    } else if (strategy?.kind === "primitive") {
      add(ctx, {
        id: "K8SPATCH_PRIMITIVE_LIST_REPLACED",
        severity: "info",
        lens: "validity",
        title: `${path} is replaced, which is what you want here`,
        resource: ctx.resource,
        detail: `${rule?.where}, so a strategic patch takes the union of the two lists and can only ever add to it. A merge patch replaces it, which is the only way this list gets shorter.`,
        fix: "Nothing to change. This is the standard way to clear a finalizer that is holding a delete open.",
      });
    } else if (strategy?.kind === "atomic") {
      add(ctx, {
        id: "K8SPATCH_ATOMIC_LIST",
        severity: "info",
        lens: "validity",
        title: `${path} is replaced by every patch type`,
        resource: ctx.resource,
        detail: `${rule?.where}, so this list has no merge key and strategic merge replaces it too. The three patch types agree here, unlike on the lists next to it.`,
        fix: "Send the complete list, including the elements you are keeping.",
      });
    } else if (ctx.isCustom && target.length > 0) {
      add(ctx, {
        id: "K8SPATCH_CUSTOM_LIST_REPLACED",
        severity: "medium",
        lens: "reliability",
        title: `${path} is replaced, and on a custom resource there is no merging alternative`,
        resource: ctx.resource,
        detail: `${path} goes from ${target.length} element${target.length === 1 ? "" : "s"} to ${patch.length}. Merge patch is what kubectl apply and Kustomize use against a custom resource, so this replacement is what they do as well, no matter how the list is named or keyed.`,
        fix: "Send the whole list, or use --server-side, which reads the listType and listMapKey markers out of the CRD's own schema and does merge.",
      });
    } else if (target.length > 0) {
      add(ctx, {
        id: "K8SPATCH_UNKNOWN_MERGE_KEY",
        severity: "medium",
        lens: "validity",
        title: `${path} is not in the merge-key table used here`,
        resource: ctx.resource,
        detail: `The list is replaced, which is correct for a merge patch. What this page cannot tell you is whether strategic merge would have merged it instead, because ${path} is outside the paths modelled here and the real answer lives in a Go struct tag.`,
        fix: `Check the field's patchStrategy in the upstream types.go, or run kubectl patch --dry-run=server against the cluster, which asks the API server rather than guessing.`,
      });
    }
    return;
  }

  if (isPlainObject(patch)) {
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) continue;
      const child = path === "" ? key : `${path}.${key}`;
      const next = isPlainObject(target) ? target[key] : undefined;
      scanMergeReplacements(next, value, child, ctx, depth + 1);
    }
  }
};

/** Keys a merge patch sets to null, which is how RFC 7386 deletes. */
const collectNullDeletes = (
  target: unknown,
  patch: unknown,
  path: string,
  out: string[],
  depth = 0,
): void => {
  if (depth > MAX_DEPTH || !isPlainObject(patch)) return;
  for (const [key, value] of Object.entries(patch)) {
    const child = path === "" ? key : `${path}.${key}`;
    if (value === null) {
      if (isPlainObject(target) && key in target) out.push(child);
      continue;
    }
    collectNullDeletes(isPlainObject(target) ? target[key] : undefined, value, child, out, depth + 1);
  }
};

// --- Strategic Merge Patch ---------------------------------------------------

const DELETE = Symbol("$patch: delete");

const stripDirectives = (map: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map)) {
    if (k === "$patch" || k.startsWith("$setElementOrder/")) continue;
    out[k] = v;
  }
  return out;
};

const reportDirective = (ctx: Ctx, key: string, path: string): void => {
  add(ctx, {
    id: "K8SPATCH_DIRECTIVE_UNMODELLED",
    severity: "high",
    lens: "validity",
    title: `The directive ${key} at ${path || "the root"} is not modelled here`,
    resource: ctx.resource,
    detail: `Strategic merge understands a handful of directives beyond $patch and $setElementOrder, including $deleteFromPrimitiveList and $retainKeys, and this page implements only the first two. The result below ignores ${key} rather than guessing at it, so the real patch will produce something different.`,
    fix: "Run kubectl patch --dry-run=server for this one, or express the same change with --type=json where every operation is explicit.",
  });
};

const strategicMerge = (
  target: unknown,
  patch: unknown,
  path: string,
  ctx: Ctx,
  depth = 0,
): unknown | typeof DELETE => {
  if (depth > MAX_DEPTH) {
    throw new PatchAbort(
      "Patch is nested too deeply",
      `The patch passes ${MAX_DEPTH} levels of nesting.`,
    );
  }

  if (Array.isArray(patch)) return strategicList(target, patch, path, ctx, depth);
  if (!isPlainObject(patch)) return clone(patch);

  const directive = patch.$patch;
  if (directive === "delete") return DELETE;
  if (directive === "replace") {
    // Replace means "take the patch as it stands", so nothing under it merges.
    return clone(stripDirectives(patch));
  }
  if (directive !== undefined && directive !== "merge") {
    reportDirective(ctx, `$patch: ${String(directive)}`, path);
  }

  const base: Record<string, unknown> = isPlainObject(target)
    ? (clone(target) as Record<string, unknown>)
    : {};

  const orders = new Map<string, unknown[]>();

  for (const [key, value] of Object.entries(patch)) {
    if (key === "$patch") continue;
    if (key.startsWith("$setElementOrder/")) {
      const field = key.slice("$setElementOrder/".length);
      if (Array.isArray(value)) orders.set(field, value);
      continue;
    }
    if (key.startsWith("$")) {
      reportDirective(ctx, key, path);
      continue;
    }

    const child = path === "" ? key : `${path}.${key}`;

    // A null value deletes, in a strategic patch exactly as in a merge patch.
    // People reach for --type=merge to delete a key and are surprised the
    // default would have done it too.
    if (value === null) {
      delete base[key];
      continue;
    }

    const merged = strategicMerge(base[key], value, child, ctx, depth + 1);
    if (merged === DELETE) delete base[key];
    else base[key] = merged;
  }

  for (const [field, order] of orders) {
    const list = base[field];
    if (!Array.isArray(list)) continue;
    const rule = lookupList(path === "" ? field : `${path}.${field}`, ctx);
    const key = rule?.strategy.kind === "merge" ? rule.strategy.key : null;
    base[field] = applyElementOrder(list, order, key);
  }

  return base;
};

/**
 * $setElementOrder names the merge keys in the order the result should hold.
 * Anything the directive does not name keeps its relative position at the end,
 * because kubectl's own patches routinely list only the elements they touched.
 */
const applyElementOrder = (
  list: unknown[],
  order: unknown[],
  mergeKey: string | null,
): unknown[] => {
  const wanted = order.map((entry) =>
    mergeKey && isPlainObject(entry) ? entry[mergeKey] : entry,
  );
  const remaining = [...list];
  const out: unknown[] = [];
  for (const want of wanted) {
    const at = remaining.findIndex((item) => {
      const value = mergeKey && isPlainObject(item) ? item[mergeKey] : item;
      return deepEqual(value, want);
    });
    if (at !== -1) out.push(...remaining.splice(at, 1));
  }
  out.push(...remaining);
  return out;
};

const strategicList = (
  target: unknown,
  patch: unknown[],
  path: string,
  ctx: Ctx,
  depth: number,
): unknown[] => {
  const rule = lookupList(path, ctx);

  if (!rule) {
    if (Array.isArray(target) && target.length > 0) {
      add(
        ctx,
        ctx.isCustom
          ? {
              id: "K8SPATCH_CUSTOM_LIST_REPLACED",
              severity: "high",
              lens: "reliability",
              title: `${path} has no merge key, because a custom resource has no Go struct to carry one`,
              resource: ctx.resource,
              detail: `${path} looks like a list that would merge on a built-in kind, and it does not: patchMergeKey is a compile-time tag on an API server type. ${target.length} element${target.length === 1 ? " is" : "s are"} replaced by ${patch.length}. This is the trap, because the field names are often copied from PodSpec and behave nothing like it.`,
              fix: "Use --type=merge or --type=json here, or --server-side, which reads listType and listMapKey from the CRD schema and does merge properly.",
            }
          : {
              id: "K8SPATCH_UNKNOWN_MERGE_KEY",
              severity: "medium",
              lens: "validity",
              title: `${path} is not in the merge-key table used here`,
              resource: ctx.resource,
              detail: `Whether strategic merge merges this list or replaces it is decided by a patchStrategy tag on a Go struct, and ${path} is outside the paths modelled here. The result below shows the JSON merge behaviour, which is a replacement, because guessing a merge key is the one thing worse than saying nothing.`,
              fix: "Check the field's patchStrategy in the upstream types.go, or run kubectl patch --dry-run=server, which asks the API server instead.",
            },
      );
    }
    return clone(patch) as unknown[];
  }

  if (rule.strategy.kind === "atomic") {
    if (Array.isArray(target) && target.length > 0) {
      add(ctx, {
        id: "K8SPATCH_ATOMIC_LIST",
        severity: "medium",
        lens: "reliability",
        title: `${path} is atomic, so strategic merge replaces it too`,
        resource: ctx.resource,
        detail: `${rule.where}. There is no merge key, so the ${target.length} element${target.length === 1 ? "" : "s"} already there ${target.length === 1 ? "is" : "are"} discarded and the patch's ${patch.length} take over. This is the list people assume the default type will merge.`,
        fix: "Send the complete list, including the elements you are keeping.",
      });
    }
    return clone(patch) as unknown[];
  }

  if (rule.strategy.kind === "primitive") {
    // Union of scalars, in original order, then whatever the patch adds. This
    // is why an empty finalizers list does nothing under the default type.
    const before = Array.isArray(target) ? (clone(target) as unknown[]) : [];
    const out = [...before];
    for (const item of patch) {
      if (!out.some((existing) => deepEqual(existing, item))) out.push(clone(item));
    }
    const dropped = before.filter((item) => !patch.some((p) => deepEqual(p, item)));
    if (dropped.length > 0) {
      add(ctx, {
        id: "K8SPATCH_PRIMITIVE_UNION",
        severity: "high",
        lens: "reliability",
        title: `${path} cannot be shortened by a strategic patch`,
        resource: ctx.resource,
        detail: `${rule.where}, so the two lists are unioned and ${dropped.join(", ")} stay${dropped.length === 1 ? "s" : ""} in place. The command reports success and the object is unchanged, which is exactly what happens to everyone trying to clear a finalizer on a namespace that will not delete.`,
        fix: `Use --type=merge to replace the list, or --type=json with a remove operation on ${encodePointer([...path.split("."), "0"])}.`,
        evidence: `before  ${show(before)}\npatch   ${show(patch)}\nafter   ${show(out)}`,
      });
    }
    return out;
  }

  const key = rule.strategy.key;

  if (!Array.isArray(target)) return clone(patch) as unknown[];

  const out = clone(target) as unknown[];
  const touched = new Set<string>();

  for (let i = 0; i < patch.length; i++) {
    const element = patch[i];
    // Array.isArray is not enough: a bare `- ` is legal YAML and parses to
    // null, so every element is checked before a field is read off it.
    if (!isPlainObject(element)) {
      add(ctx, {
        id: "K8SPATCH_LIST_ELEMENT_UNUSABLE",
        severity: "high",
        lens: "validity",
        title: `${path}[${i}] in the patch is ${describe(element)}`,
        resource: ctx.resource,
        detail: `Merging by ${key} needs each patch element to be a mapping carrying that key. A bare "- " in YAML parses to null, which is what a Helm conditional emits when its branch is false.`,
        fix: `Give the element a ${key}, or delete the empty list entry.`,
      });
      continue;
    }

    const elementDirective = element.$patch;
    const identity = element[key];

    if (identity === undefined) {
      add(ctx, {
        id: "K8SPATCH_MISSING_MERGE_KEY",
        severity: "high",
        lens: "validity",
        title: `${path}[${i}] has no ${key}, so it cannot be matched`,
        resource: ctx.resource,
        detail: `Strategic merge matches elements of ${path} on ${key} (${rule.where}). The API server rejects an element without it: "map: ... does not contain declared merge key: ${key}".`,
        fix: `Add ${key} to that patch element, naming the element you meant to change.`,
      });
      continue;
    }

    const at = out.findIndex(
      (existing) => isPlainObject(existing) && deepEqual(existing[key], identity),
    );

    if (elementDirective === "delete") {
      if (at === -1) {
        add(ctx, {
          id: "K8SPATCH_DELETE_NO_MATCH",
          severity: "medium",
          lens: "validity",
          title: `$patch: delete names ${key}=${String(identity)}, which is not in ${path}`,
          resource: ctx.resource,
          detail: `Nothing matched, so nothing was removed and the patch still succeeds. A misspelled ${key} here is silent.`,
          fix: `Check the ${key} against the live object: kubectl get -o jsonpath to list them.`,
        });
      } else {
        out.splice(at, 1);
        touched.add(String(identity));
      }
      continue;
    }

    if (at === -1) {
      // Appended, not prepended: mergeSliceWithoutSpecialElements appends the
      // patch elements it could not match. Order beyond that needs
      // $setElementOrder, which is why kubectl emits one.
      out.push(clone(stripDirectives(element)));
      continue;
    }

    touched.add(String(identity));
    if (elementDirective === "replace") {
      out[at] = clone(stripDirectives(element));
      continue;
    }
    const merged = strategicMerge(out[at], element, `${path}[]`, ctx, depth + 1);
    if (merged === DELETE) out.splice(at, 1);
    else out[at] = merged;
  }

  const untouched = namesOf(target, key).filter((name) => !touched.has(name));
  if (untouched.length > 0) {
    add(ctx, {
      id: "K8SPATCH_STRATEGIC_MERGED",
      severity: "info",
      lens: "validity",
      title: `${path} merged by ${key}, keeping ${untouched.join(", ")}`,
      resource: ctx.resource,
      detail: `${rule.where} carries patchMergeKey ${key}, so the patch only had to name the element it changes. The same patch sent with --type=merge would have replaced the list and discarded ${untouched.length} element${untouched.length === 1 ? "" : "s"}.`,
      fix: "Nothing to change. This is the behaviour you get from kubectl patch with no --type at all.",
    });
  }

  return out;
};

// --- JSON Patch, RFC 6902 ----------------------------------------------------

const JSON_PATCH_OPS = new Set(["add", "remove", "replace", "move", "copy", "test"]);

interface JsonPatchResult {
  doc?: unknown;
  rejected?: string;
}

/**
 * RFC 6902 is atomic: if any operation fails, the document is left alone. The
 * work happens on a clone so a half-applied result can never escape.
 */
const applyJsonPatch = (original: unknown, ops: unknown[], ctx: Ctx): JsonPatchResult => {
  let doc = clone(original);

  const reject = (index: number, why: string): JsonPatchResult => ({
    rejected: `operation ${index} (${opName(ops[index])}) ${why}`,
  });

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];

    if (!isPlainObject(op)) {
      add(ctx, {
        id: "K8SPATCH_OP_UNUSABLE",
        severity: "critical",
        lens: "validity",
        title: `Operation ${i} is ${describe(op)}, not an object`,
        resource: ctx.resource,
        detail:
          "A JSON Patch is a list of objects, each with an op and a path. A bare \"- \" in YAML parses to null and lands here.",
        fix: "Remove the empty entry, or give it an op and a path.",
      });
      return reject(i, "is not an object");
    }

    const name = op.op;
    if (typeof name !== "string" || !JSON_PATCH_OPS.has(name)) {
      add(ctx, {
        id: "K8SPATCH_OP_UNKNOWN",
        severity: "critical",
        lens: "validity",
        title: `Operation ${i} has op ${describe(name)}`,
        resource: ctx.resource,
        detail:
          "RFC 6902 defines exactly six: add, remove, replace, move, copy and test. Anything else is rejected by the API server before the object is touched.",
        fix: "Use one of the six.",
      });
      return reject(i, "has an op that is not one of add, remove, replace, move, copy, test");
    }

    const pointer = parsePointer(op.path);
    if ("error" in pointer) {
      add(ctx, {
        id: pointer.unescaped ? "K8SPATCH_POINTER_UNESCAPED" : "K8SPATCH_POINTER_INVALID",
        severity: "critical",
        lens: "validity",
        title: `Operation ${i}: the path is not a valid JSON Pointer`,
        resource: ctx.resource,
        detail: `${pointer.error}. JSON Pointer, RFC 6901, escapes "~" as "~0" and "/" as "~1", and nothing else. Annotation and label keys are where this bites, because almost all of them contain a slash.`,
        fix: 'Escape the key: /metadata/annotations/kubernetes.io~1ingress.class, not /metadata/annotations/kubernetes.io/ingress.class.',
      });
      return reject(i, "has an unusable path");
    }

    const tokens = pointer.tokens;

    if ((name === "add" || name === "replace" || name === "test") && !("value" in op)) {
      return reject(i, `has no value, and ${name} requires one`);
    }

    if (name === "test") {
      const found = descend(doc, tokens, tokens.length);
      const actual = found.ok ? found.value : undefined;
      const wanted = op.value;
      const passed = found.ok && deepEqual(actual, wanted);
      add(ctx, {
        id: "K8SPATCH_TEST",
        severity: passed ? "info" : "critical",
        lens: "validity",
        title: passed
          ? `test on ${op.path} passes`
          : `test on ${op.path} fails, so the whole patch is rejected`,
        resource: ctx.resource,
        detail: passed
          ? `The value there is ${show(actual)}, which matches. A test operation is the only way a JSON Patch can be made safe against a concurrent change: it is checked server side, in the same request.`
          : `${found.ok ? `The value there is ${show(actual)}` : `Nothing exists there: ${found.reason}`}, and the operation expects ${show(wanted)}. RFC 6902 is atomic, so no earlier operation in this patch is applied either.`,
        fix: passed
          ? "Nothing to change."
          : "Read the current value back before patching, or drop the test if a lost update is acceptable here.",
      });
      if (!passed) return reject(i, "failed");
      continue;
    }

    if (name === "remove" || name === "replace") {
      const found = descend(doc, tokens, tokens.length);
      if (!found.ok) {
        add(ctx, {
          id: found.outOfRange ? "K8SPATCH_POINTER_RANGE" : "K8SPATCH_JSON_MISSING_PATH",
          severity: "critical",
          lens: "validity",
          title: `Operation ${i}: ${name} on ${op.path}, which does not exist`,
          resource: ctx.resource,
          detail: `${found.reason}. remove and replace both require the target to be there already, and RFC 6902 is atomic, so the API server rejects the entire patch rather than skipping this one operation. add is the operation that does not require it.${found.suggestion ? "" : " This is the difference between the three operations that people discover during an incident."}`,
          fix: found.suggestion
            ? `The key exists but the pointer was not escaped. Use ${found.suggestion}.`
            : `Use add if the field may be absent, or gate the change on a test operation. Read the object first with kubectl get -o json to confirm the shape.`,
          evidence: found.suggestion
            ? `wrote  ${String(op.path)}\nmeant  ${found.suggestion}`
            : undefined,
        });
        if (found.suggestion) {
          add(ctx, {
            id: "K8SPATCH_POINTER_UNESCAPED",
            severity: "high",
            lens: "validity",
            title: `${op.path} splits a key that contains a slash`,
            resource: ctx.resource,
            detail: `JSON Pointer uses "/" as its separator, so a key containing one has to be written "~1". Annotation and label keys almost all contain a slash, which makes this the most common way a JSON Patch against Kubernetes fails.`,
            fix: `Write ${found.suggestion}.`,
          });
        }
        return reject(i, "targets a path that does not exist");
      }
    }

    if (name === "move" || name === "copy") {
      const from = parsePointer(op.from);
      if ("error" in from) return reject(i, `has an unusable from: ${from.error}`);
      const source = descend(doc, from.tokens, from.tokens.length);
      if (!source.ok) {
        add(ctx, {
          id: "K8SPATCH_JSON_MISSING_PATH",
          severity: "critical",
          lens: "validity",
          title: `Operation ${i}: ${name} from ${op.from}, which does not exist`,
          resource: ctx.resource,
          detail: `${source.reason}. Both move and copy require the source to be present, and a failure rejects the whole patch.`,
          fix: "Confirm the source path against the live object before patching.",
        });
        return reject(i, "has a from that does not exist");
      }
      const prefix = encodePointer(from.tokens);
      if (prefix !== "" && encodePointer(tokens).startsWith(`${prefix}/`)) {
        return reject(i, "moves a location into its own child, which RFC 6902 forbids");
      }
      const carried = clone(source.value);
      if (name === "move") {
        const removed = removeAt(doc, from.tokens);
        if (removed.error) return reject(i, removed.error);
        doc = removed.doc;
      }
      const added = addAt(doc, tokens, carried, ctx, i);
      if (added.error) return reject(i, added.error);
      doc = added.doc;
      continue;
    }

    if (name === "remove") {
      const removed = removeAt(doc, tokens);
      if (removed.error) return reject(i, removed.error);
      doc = removed.doc;
      continue;
    }

    if (name === "replace") {
      const replaced = setAt(doc, tokens, clone(op.value));
      if (replaced.error) return reject(i, replaced.error);
      doc = replaced.doc;
      continue;
    }

    // add
    const added = addAt(doc, tokens, clone(op.value), ctx, i);
    if (added.error) return reject(i, added.error);
    doc = added.doc;
  }

  return { doc };
};

const opName = (op: unknown): string =>
  isPlainObject(op) && typeof op.op === "string" ? op.op : "?";

interface Mutation {
  doc: unknown;
  error?: string;
}

const parentOf = (
  doc: unknown,
  tokens: string[],
): { parent: unknown; token: string } | { error: string } => {
  const found = descend(doc, tokens, tokens.length - 1);
  if (!found.ok) return { error: found.reason };
  return { parent: found.value, token: tokens[tokens.length - 1] as string };
};

const addAt = (
  doc: unknown,
  tokens: string[],
  value: unknown,
  ctx: Ctx,
  index: number,
): Mutation => {
  if (tokens.length === 0) return { doc: value };
  const at = parentOf(doc, tokens);
  if ("error" in at) {
    // add is the one operation that tolerates a missing target, and people read
    // that as tolerating a missing path. It does not: everything above the last
    // segment has to be there, so add cannot create spec.template.spec on an
    // object that has no spec.
    add(ctx, {
      id: "K8SPATCH_JSON_MISSING_PARENT",
      severity: "critical",
      lens: "validity",
      title: `Operation ${index}: add at ${encodePointer(tokens)} has nothing to add to`,
      resource: ctx.resource,
      detail: `${at.error}. add creates only the final segment of its path. Unlike remove and replace it does not need the target to exist, which is a different guarantee from creating the containers above it, and the whole patch is rejected either way.`,
      fix: "Add the intermediate structure in an earlier operation, or send the change as a strategic or merge patch, both of which create missing parents on the way down.",
    });
    return {
      doc,
      error: `cannot add at ${encodePointer(tokens)}: ${at.error}`,
    };
  }
  const { parent, token } = at;

  if (Array.isArray(parent)) {
    if (token === "-") {
      parent.push(value);
      return { doc };
    }
    const i = arrayIndex(token);
    if (i === null) {
      return { doc, error: `cannot add at ${encodePointer(tokens)}: ${JSON.stringify(token)} is not a list index and "-" is the token that appends` };
    }
    if (i > parent.length) {
      add(ctx, {
        id: "K8SPATCH_POINTER_RANGE",
        severity: "critical",
        lens: "validity",
        title: `Operation ${index}: index ${i} is past the end of a list of ${parent.length}`,
        resource: ctx.resource,
        detail: `add accepts an index from 0 to ${parent.length} inclusive, where ${parent.length} means "at the end". Anything larger is rejected and the whole patch fails.`,
        fix: `Use "-" to append: ${encodePointer([...tokens.slice(0, -1), "-"])}.`,
      });
      return { doc, error: `cannot add at index ${i} of a list of ${parent.length}` };
    }
    if (i < parent.length) {
      // The trap: add with an index inserts, it does not overwrite. Somebody
      // meaning to change container 0 ends up with two containers.
      add(ctx, {
        id: "K8SPATCH_JSON_ADD_INSERTS",
        severity: "medium",
        lens: "reliability",
        title: `Operation ${index}: add at ${encodePointer(tokens)} inserts, it does not overwrite`,
        resource: ctx.resource,
        detail: `The list already has ${parent.length} element${parent.length === 1 ? "" : "s"}, so the existing element at index ${i} and everything after it shift down by one. The result has ${parent.length + 1}.`,
        fix: `Use replace if you meant to change the element that is there, or "-" instead of ${i} if you meant to append.`,
      });
    }
    parent.splice(i, 0, value);
    return { doc };
  }

  if (isPlainObject(parent)) {
    parent[token] = value;
    return { doc };
  }

  return {
    doc,
    error: `cannot add at ${encodePointer(tokens)}: its parent is ${describe(parent)}`,
  };
};

const removeAt = (doc: unknown, tokens: string[]): Mutation => {
  if (tokens.length === 0) {
    return { doc, error: "cannot remove the whole document, the path was empty" };
  }
  const at = parentOf(doc, tokens);
  if ("error" in at) return { doc, error: at.error };
  const { parent, token } = at;

  if (Array.isArray(parent)) {
    const i = arrayIndex(token);
    if (i === null || i >= parent.length) {
      return {
        doc,
        error: `cannot remove ${encodePointer(tokens)}: the list has ${parent.length} element${parent.length === 1 ? "" : "s"}`,
      };
    }
    parent.splice(i, 1);
    return { doc };
  }
  if (isPlainObject(parent)) {
    if (!Object.prototype.hasOwnProperty.call(parent, token)) {
      return { doc, error: `cannot remove ${encodePointer(tokens)}: the key is not there` };
    }
    delete parent[token];
    return { doc };
  }
  return { doc, error: `cannot remove ${encodePointer(tokens)}: its parent is ${describe(parent)}` };
};

const setAt = (doc: unknown, tokens: string[], value: unknown): Mutation => {
  if (tokens.length === 0) return { doc: value };
  const at = parentOf(doc, tokens);
  if ("error" in at) return { doc, error: at.error };
  const { parent, token } = at;

  if (Array.isArray(parent)) {
    const i = arrayIndex(token);
    if (i === null || i >= parent.length) {
      return {
        doc,
        error: `cannot replace ${encodePointer(tokens)}: the list has ${parent.length} element${parent.length === 1 ? "" : "s"}`,
      };
    }
    parent[i] = value;
    return { doc };
  }
  if (isPlainObject(parent)) {
    parent[token] = value;
    return { doc };
  }
  return { doc, error: `cannot replace ${encodePointer(tokens)}: its parent is ${describe(parent)}` };
};

// --- change reporting --------------------------------------------------------

interface Change {
  path: string;
  before: unknown;
  after: unknown;
  kind: "added" | "removed" | "changed";
}

/**
 * Positional comparison, deliberately. Every other diff on this site matches
 * lists by name so a reorder reads as no change. Here the position is the
 * answer: whether a container was appended, inserted or overwritten is the
 * thing the visitor came to find out.
 */
const collectChanges = (
  before: unknown,
  after: unknown,
  path: string,
  out: Change[],
  depth = 0,
): void => {
  if (depth > MAX_DEPTH || out.length > 400) return;

  const bothArrays = Array.isArray(before) && Array.isArray(after);
  const bothMaps = isPlainObject(before) && isPlainObject(after);

  if (bothArrays) {
    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length; i++) {
      const label = elementLabel(before[i] ?? after[i], i);
      collectChanges(before[i], after[i], `${path}[${label}]`, out, depth + 1);
    }
    return;
  }

  if (bothMaps) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      collectChanges(
        before[key],
        after[key],
        path === "" ? key : `${path}.${key}`,
        out,
        depth + 1,
      );
    }
    return;
  }

  if (deepEqual(before, after)) return;
  out.push({
    path,
    before,
    after,
    kind: before === undefined ? "added" : after === undefined ? "removed" : "changed",
  });
};

const elementLabel = (element: unknown, index: number): string => {
  if (isPlainObject(element)) {
    for (const key of ["name", "containerPort", "mountPath", "port", "ip", "type"]) {
      if (element[key] !== undefined) return `${index}: ${String(element[key])}`;
    }
  }
  return String(index);
};

const renderChanges = (changes: Change[]): string => {
  if (changes.length === 0) return "";
  const lines: string[] = [];
  for (const change of changes) {
    const mark = change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~";
    lines.push(`${mark} ${change.path}`);
    if (change.kind !== "added") lines.push(`      before  ${show(change.before)}`);
    if (change.kind !== "removed") lines.push(`      after   ${show(change.after)}`);
  }
  return lines.join("\n");
};

// --- parsing -----------------------------------------------------------------

const fail = (title: string, detail: string, extra?: Partial<Verdict>): PatchOutcome => ({
  verdict: { ok: false, title, detail, ...extra },
  findings: [],
  changeCount: 0,
});

const parseOne = (
  src: string,
  label: string,
): { value: unknown } | { outcome: PatchOutcome } => {
  const docs: unknown[] = [];
  try {
    loadAll(src, (doc) => docs.push(doc));
  } catch (err) {
    const mark = (err as { mark?: { line: number; column: number } }).mark;
    const reason = (err as { reason?: string }).reason;
    const line = mark ? mark.line + 1 : undefined;
    const column = mark ? mark.column + 1 : undefined;
    return {
      outcome: fail(
        `${label} is not valid YAML`,
        reason ?? (err instanceof Error ? err.message.split("\n")[0] : String(err)),
        {
          line,
          column,
          excerpt: line === undefined ? undefined : buildExcerpt(src, line, column),
        },
      ),
    };
  }

  const real = docs.filter((doc) => doc !== undefined && doc !== null);
  if (real.length > 1) {
    return {
      outcome: fail(
        `${label} holds ${real.length} documents`,
        "kubectl patch addresses one object at a time, and so does this. Paste the single object you are patching, without the --- separators.",
      ),
    };
  }
  return { value: real[0] };
};

// --- the analyzer ------------------------------------------------------------

export const applyPatch = (
  originalSrc: string,
  patchSrc: string,
  type: PatchType,
): PatchOutcome => {
  try {
    return run(originalSrc, patchSrc, type);
  } catch (err) {
    if (err instanceof PatchAbort) return fail(err.title, err.why);
    // The contract is a verdict, never a throw: mountWorkbench turns a throw
    // into "something went wrong while checking that input", which blames the
    // site and leaves the visitor with no answer.
    return fail(
      "Could not apply that patch",
      `Something in this input could not be processed: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}. If the two documents are valid YAML, this is a bug here rather than in the patch.`,
    );
  }
};

const run = (originalSrc: string, patchSrc: string, type: PatchType): PatchOutcome => {
  if (originalSrc.trim() === "" || patchSrc.trim() === "") {
    return fail(
      "Two documents needed",
      "Paste the object you are patching on the left and the patch body on the right, then pick the --type you would pass to kubectl. The three types disagree about lists, which is the whole reason this page exists.",
    );
  }

  const originalParse = parseOne(originalSrc, "The original object");
  if ("outcome" in originalParse) return originalParse.outcome;
  const patchParse = parseOne(patchSrc, "The patch");
  if ("outcome" in patchParse) return patchParse.outcome;

  const original = originalParse.value;
  const patch = patchParse.value;

  if (!isPlainObject(original)) {
    return fail(
      "The original is not an object",
      `A patch target has to be a mapping, and this parsed as ${describe(original)}. Paste the output of kubectl get -o yaml, or the manifest itself.`,
    );
  }
  if (patch === undefined) {
    return fail(
      "The patch is empty",
      "It parsed to nothing at all. A JSON Patch is a list of operations, and the other two types are a partial object.",
    );
  }

  const kind = typeof original.kind === "string" ? original.kind : "";
  const meta = isPlainObject(original.metadata) ? original.metadata : {};
  const name = typeof meta.name === "string" ? meta.name : "(unnamed)";
  const group = apiGroup(original.apiVersion);
  const isCustom = !BUILT_IN_GROUPS.has(group);

  const ctx: Ctx = {
    kind,
    resource: `${kind || "object"}/${name}`,
    isCustom,
    findings: [],
    seenIds: new Set(),
  };

  if (kind === "") {
    ctx.findings.push({
      id: "K8SPATCH_NO_KIND",
      severity: "medium",
      lens: "validity",
      title: "The original has no kind",
      resource: ctx.resource,
      detail:
        "Strategic merge picks its merge keys from the Go type behind the kind, and several of the paths modelled here are gated on it. Without a kind, a Service port list and a container port list are indistinguishable, so those rules stay silent.",
      fix: "Include apiVersion and kind, exactly as the object has them in the cluster.",
    });
  }

  const before = clone(original);
  let after: unknown;
  let rejected: string | undefined;

  if (type === "json") {
    if (!Array.isArray(patch)) {
      return fail(
        "A JSON Patch is a list of operations",
        `--type=json takes an array, and this patch is ${describe(patch)}. The partial-object shape belongs to --type=merge and --type=strategic.`,
      );
    }
    if (patch.length === 0) {
      return fail(
        "The patch has no operations",
        "An empty array is valid JSON Patch and does nothing at all, which is rarely what anyone means.",
      );
    }
    if (patch.length > MAX_OPS) {
      return fail(
        `That is ${patch.length} operations`,
        `This page stops at ${MAX_OPS}. A patch that large is better expressed as an apply.`,
      );
    }
    const applied = applyJsonPatch(original, patch, ctx);
    if (applied.rejected) {
      rejected = applied.rejected;
    } else {
      after = applied.doc;
    }
  } else if (type === "merge") {
    if (Array.isArray(patch)) {
      return fail(
        "A merge patch is a partial object, not a list",
        "This patch parsed as an array, which is the shape --type=json takes. A JSON Merge Patch is the object with only the fields you are changing in it.",
      );
    }
    scanMergeReplacements(original, patch, "", ctx);
    const deletes: string[] = [];
    collectNullDeletes(original, patch, "", deletes);
    if (deletes.length > 0) {
      ctx.findings.push({
        id: "K8SPATCH_NULL_DELETES",
        severity: "info",
        lens: "validity",
        title: `null removes ${deletes.length} field${deletes.length === 1 ? "" : "s"}: ${deletes.join(", ")}`,
        resource: ctx.resource,
        detail:
          "In both RFC 7386 and strategic merge, a null value deletes the key rather than setting it to null. There is no way to set a field to a literal null with either type, and it is the reason a template that renders an empty value can quietly delete a field.",
        fix: "If the field should stay with an empty value, send an empty string, an empty list or an empty mapping, whichever the field takes.",
      });
    }
    after = mergePatch(original, patch);
  } else {
    if (Array.isArray(patch)) {
      return fail(
        "A strategic merge patch is a partial object, not a list",
        "This patch parsed as an array, which is the shape --type=json takes. Strategic merge takes the object with only the fields you are changing in it.",
      );
    }
    if (isCustom) {
      ctx.findings.push({
        id: "K8SPATCH_CUSTOM_RESOURCE",
        severity: "high",
        lens: "validity",
        title: `${original.apiVersion} is not a built-in group, so strategic merge does not apply to it`,
        resource: ctx.resource,
        detail:
          "Strategic merge reads patchMergeKey and patchStrategy tags off the Go structs compiled into the API server. A CustomResource has no Go struct there, so kubectl patch with the default type comes back as UnsupportedMediaType and nothing is changed. kubectl apply and Kustomize fall back to JSON merge patch against the same object, where every list is replaced.",
        fix: "Use --type=merge or --type=json against a custom resource, or --server-side, which uses the listType markers in the CRD's own schema and does merge lists.",
      });
    }
    const merged = strategicMerge(original, patch, "", ctx);
    if (merged === DELETE) {
      return fail(
        "The patch deletes the whole object",
        "$patch: delete at the root removes the object rather than a field. kubectl patch has nothing to send this to: use kubectl delete.",
      );
    }
    after = merged;
  }

  if (rejected !== undefined) {
    return {
      verdict: {
        ok: false,
        title: "The API server rejects this patch",
        detail: `${rejected.charAt(0).toUpperCase()}${rejected.slice(1)}. RFC 6902 is applied atomically, so nothing before it lands either and the object is left exactly as it was.`,
      },
      findings: ctx.findings,
      changeCount: 0,
    };
  }

  const changes: Change[] = [];
  collectChanges(before, after, "", changes);

  let yaml: string;
  try {
    yaml = dump(after, { noRefs: true, lineWidth: 120, sortKeys: false }).trimEnd();
  } catch {
    yaml = JSON.stringify(after, null, 2);
  }

  if (changes.length === 0) {
    ctx.findings.push({
      id: "K8SPATCH_NO_CHANGE",
      severity: "medium",
      lens: "validity",
      title: "The patch changes nothing",
      resource: ctx.resource,
      detail:
        "Every field the patch sets already holds that value, so the result is byte for byte the original. kubectl reports this as \"patched (no change)\" and exits zero, which is why a patch aimed at the wrong field looks like it worked.",
      fix: "Check the path against the live object. A misspelled field in a strategic or merge patch is added as a new key rather than being rejected.",
    });
  }

  const typeLabel =
    type === "json" ? "--type=json" : type === "merge" ? "--type=merge" : "--type=strategic";

  return {
    verdict: {
      ok: true,
      title:
        changes.length === 0
          ? `${typeLabel} applies and changes nothing`
          : `${typeLabel} applies, ${changes.length} path${changes.length === 1 ? "" : "s"} change`,
      detail:
        changes.length === 0
          ? "The patch is valid and the result is identical to the original. kubectl would print \"patched (no change)\"."
          : `The result is below, with every changed path listed beside it. This is the patch algorithm applied locally: it does not run admission webhooks, does not apply API server defaulting, and does not validate the result against the cluster's schema.`,
    },
    findings: ctx.findings,
    result: yaml,
    changes: renderChanges(changes),
    changeCount: changes.length,
    formatted: yaml,
    formattedLabel: "Result",
    formattedApply: false,
    formattedNote:
      "Applied in this tab. Strategic merge keys come from a table of the common built-in paths, and any path outside it is reported rather than guessed at.",
  };
};

// --- the surface -------------------------------------------------------------
//
// The two-pane markup lives in the page rather than in a component: no existing
// shell takes two documents *and* a type selector, and ManifestDiff.astro is
// hard-wired to "Current" and "Proposed" with a Swap sides button, none of
// which mean anything for an original and a patch.

const PLACEHOLDERS: Record<PatchType, string> = {
  strategic: `spec:
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.27`,
  merge: `spec:
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.27`,
  json: `- op: replace
  path: /spec/template/spec/containers/0/image
  value: nginx:1.27`,
};

export const mountPatchTester = (root: HTMLElement): void => {
  const q = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-patch-${name}]`);

  const original = q<HTMLTextAreaElement>("original");
  const patch = q<HTMLTextAreaElement>("patch");
  const type = q<HTMLSelectElement>("type");
  const results = q("results");
  const verdictHost = q("verdict");
  const output = q("output");
  const changesHost = q("changes");
  const changesPanel = q("changespanel");
  const note = q("note");
  const list = q<HTMLUListElement>("list");

  if (!original || !patch || !type || !results || !list) return;

  let current = "";

  const chosen = (): PatchType => {
    const value = type.value;
    return value === "merge" || value === "json" ? value : "strategic";
  };

  const run = () => {
    if (original.value.trim() === "" && patch.value.trim() === "") {
      original.focus();
      return;
    }

    const outcome = applyPatch(original.value, patch.value, chosen());
    current = outcome.result ?? "";

    results.hidden = false;
    if (verdictHost) renderVerdict(verdictHost, outcome.verdict);
    if (output) output.textContent = current || "No result: the patch was rejected.";
    if (changesHost) changesHost.textContent = outcome.changes || "";
    if (changesPanel) changesPanel.hidden = !outcome.changes;
    if (note) {
      note.textContent = outcome.formattedNote ?? "";
      note.hidden = !outcome.formattedNote;
    }

    renderFindings(list, outcome.findings);
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  q("run")?.addEventListener("click", run);

  // Re-running on a type change is the point of the page: the same two
  // documents under a different --type is the comparison people came for.
  type.addEventListener("change", () => {
    patch.placeholder = PLACEHOLDERS[chosen()];
    if (!results.hidden) run();
  });
  patch.placeholder = PLACEHOLDERS[chosen()];

  for (const field of [original, patch]) {
    field.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        run();
      }
    });
  }

  const copy = q<HTMLButtonElement>("copy");
  copy?.addEventListener("click", async () => {
    const label = copy.textContent;
    try {
      await navigator.clipboard.writeText(current);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      copy.textContent = label;
    }, 1800);
  });
};
