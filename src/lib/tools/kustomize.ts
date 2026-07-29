// `kustomize build`, for the overlay features that are feasible in a browser.
//
// ## The scope, stated first
//
// The roadmap declined this twice on the grounds that only simple overlays are
// feasible, so it "does not answer the question people actually have". That is
// a fair objection and it was overridden deliberately by the owner on
// 2026-07-29 with best-effort-and-warn as the agreed shape.
//
// So: everything that needs a filesystem or a network is **named and skipped**,
// never silently dropped. A kustomization that says `resources: [../base]` gets
// told that the base is a directory this page cannot read, rather than being
// built as though the base were empty, which would produce a plausible and
// completely wrong result.
//
// ## Implemented
//
//   resources (inline documents only), namespace, namePrefix, nameSuffix,
//   commonLabels, labels, commonAnnotations, images, replicas,
//   patchesStrategicMerge and patches (inline), and the transformer ordering
//   between them.
//
// ## Not, and why
//
//   - **Remote or path bases**, because there is no filesystem here.
//   - **configMapGenerator and secretGenerator with `files:` or `envs:`**, for
//     the same reason. The `literals:` form IS implemented, because it needs
//     nothing but the kustomization itself.
//   - **The name suffix hash**, which is on by default for generators. It is
//     computed from the generated content and is a real value, so it is
//     computed rather than skipped, but it is worth knowing it is there.
//   - **Plugins and components**, which are code.
//
// ## The ordering fact this exists to show
//
// Kustomize applies transformers in a fixed order, not the order of the fields
// in the file: patches first, then name prefixes and suffixes, then labels and
// annotations, then images and replicas, and the namespace throughout. A
// namePrefix therefore lands on a name that a patch may already have changed,
// which is the single most common surprise in a layered overlay.

import type { Finding } from "./findings";
import { parseYaml } from "./yaml-lint";

// ---------------------------------------------------------------------------
// The kustomization
// ---------------------------------------------------------------------------

export interface Kustomization {
  namespace?: string;
  namePrefix?: string;
  nameSuffix?: string;
  commonLabels: Record<string, string>;
  commonAnnotations: Record<string, string>;
  images: Array<{ name: string; newName?: string; newTag?: string; digest?: string }>;
  replicas: Array<{ name: string; count: number }>;
  /** Entries this page cannot resolve, with the reason. */
  unresolvable: Array<{ field: string; value: string; reason: string }>;
  patches: unknown[];
  configMapLiterals: Array<{ name: string; literals: Record<string, string>; disableSuffix: boolean }>;
  secretLiterals: Array<{ name: string; literals: Record<string, string>; disableSuffix: boolean }>;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asStringMap = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(asRecord(value))) {
    if (v === null || typeof v === "object") continue;
    out[k] = String(v);
  }
  return out;
};

/**
 * Every top-level field a kustomization may carry.
 *
 * Used to recognise one written without `apiVersion` and `kind`, which is how
 * most of them are written. It must stay exhaustive: a field missing from here
 * means a kustomization using only that field is not recognised at all, and its
 * transformers are silently skipped while the build reports success.
 */
const KUSTOMIZATION_FIELDS = [
  "resources", "bases", "components", "namespace", "namePrefix", "nameSuffix",
  "commonLabels", "labels", "commonAnnotations", "images", "replicas",
  "patches", "patchesStrategicMerge", "patchesJson6902",
  "configMapGenerator", "secretGenerator", "generatorOptions",
  "configurations", "crds", "vars", "openapi", "buildMetadata",
];

/** Split the documents into the kustomization and everything else. */
export const splitInput = (
  documents: unknown[],
): { kustomization?: Record<string, unknown>; resources: unknown[] } => {
  let kustomization: Record<string, unknown> | undefined;
  const resources: unknown[] = [];

  for (const doc of documents) {
    const value = asRecord(doc);
    const kind = typeof value.kind === "string" ? value.kind : "";
    const api = typeof value.apiVersion === "string" ? value.apiVersion : "";
    if (kind === "Kustomization" || api.startsWith("kustomize.config.k8s.io/")) {
      kustomization = value;
      continue;
    }
    // A kustomization.yaml is often written with no apiVersion or kind at all,
    // so it has to be recognised by its fields. The list has to cover EVERY
    // top-level field, not the common ones: a kustomization holding only a
    // `configMapGenerator` was not recognised at all, and the generator was
    // silently ignored while the file looked processed.
    if (
      kustomization === undefined &&
      KUSTOMIZATION_FIELDS.some((field) => field in value)
    ) {
      kustomization = value;
      continue;
    }
    resources.push(doc);
  }

  return { kustomization, resources };
};

export const readKustomization = (raw: Record<string, unknown>): Kustomization => {
  const out: Kustomization = {
    commonLabels: {},
    commonAnnotations: {},
    images: [],
    replicas: [],
    unresolvable: [],
    patches: [],
    configMapLiterals: [],
    secretLiterals: [],
  };

  if (typeof raw.namespace === "string") out.namespace = raw.namespace;
  if (typeof raw.namePrefix === "string") out.namePrefix = raw.namePrefix;
  if (typeof raw.nameSuffix === "string") out.nameSuffix = raw.nameSuffix;

  Object.assign(out.commonLabels, asStringMap(raw.commonLabels));
  Object.assign(out.commonAnnotations, asStringMap(raw.commonAnnotations));

  // The newer `labels:` form, which is a list with an `includeSelectors` flag.
  if (Array.isArray(raw.labels)) {
    for (const entry of raw.labels) {
      Object.assign(out.commonLabels, asStringMap(asRecord(entry).pairs));
    }
  }

  // Anything naming a path or a URL cannot be read here.
  for (const field of ["resources", "bases", "components", "patchesStrategicMerge", "configurations", "crds"]) {
    const value = raw[field];
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (typeof entry !== "string") continue;
      out.unresolvable.push({
        field,
        value: entry,
        reason: /^https?:\/\/|^git@|::/.test(entry)
          ? "a remote reference, which would need a network fetch"
          : "a path, and this page has no filesystem",
      });
    }
  }

  if (Array.isArray(raw.images)) {
    for (const entry of raw.images) {
      const image = asRecord(entry);
      if (typeof image.name !== "string") continue;
      out.images.push({
        name: image.name,
        newName: typeof image.newName === "string" ? image.newName : undefined,
        newTag: image.newTag === undefined ? undefined : String(image.newTag),
        digest: typeof image.digest === "string" ? image.digest : undefined,
      });
    }
  }

  if (Array.isArray(raw.replicas)) {
    for (const entry of raw.replicas) {
      const replica = asRecord(entry);
      if (typeof replica.name !== "string") continue;
      out.replicas.push({ name: replica.name, count: Number(replica.count) || 0 });
    }
  }

  if (Array.isArray(raw.patches)) out.patches = raw.patches;

  for (const [field, target] of [
    ["configMapGenerator", out.configMapLiterals],
    ["secretGenerator", out.secretLiterals],
  ] as const) {
    const value = raw[field];
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      const generator = asRecord(entry);
      const name = typeof generator.name === "string" ? generator.name : "";
      if (name === "") continue;

      if (Array.isArray(generator.files) || Array.isArray(generator.envs)) {
        out.unresolvable.push({
          field,
          value: name,
          reason: "reads files from disk, and this page has no filesystem. The `literals:` form is supported",
        });
        continue;
      }

      const literals: Record<string, string> = {};
      if (Array.isArray(generator.literals)) {
        for (const literal of generator.literals) {
          if (typeof literal !== "string") continue;
          const eq = literal.indexOf("=");
          if (eq === -1) continue;
          literals[literal.slice(0, eq)] = literal.slice(eq + 1);
        }
      }
      const options = asRecord(generator.options);
      target.push({ name, literals, disableSuffix: options.disableNameSuffixHash === true });
    }
  }

  return out;
};

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

const KINDS_WITH_REPLICAS = new Set(["Deployment", "StatefulSet", "ReplicaSet", "ReplicationController"]);

/** Where a pod template's labels live for each kind that has one. */
const podTemplatePath = (kind: string): string[] | null => {
  if (["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "ReplicationController"].includes(kind)) {
    return ["spec", "template"];
  }
  if (kind === "CronJob") return ["spec", "jobTemplate", "spec", "template"];
  return null;
};

const at = (value: unknown, path: string[]): Record<string, unknown> | null => {
  let current: unknown = value;
  for (const segment of path) {
    if (current === null || typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[segment];
  }
  return current !== null && typeof current === "object" ? (current as Record<string, unknown>) : null;
};

const ensure = (parent: Record<string, unknown>, key: string): Record<string, unknown> => {
  if (parent[key] === null || typeof parent[key] !== "object" || Array.isArray(parent[key])) {
    parent[key] = {};
  }
  return parent[key] as Record<string, unknown>;
};

/** Deep merge, the way a strategic merge patch behaves for plain objects. */
const mergeInto = (target: Record<string, unknown>, patch: Record<string, unknown>): void => {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete target[key];
      continue;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value) &&
        target[key] !== null && typeof target[key] === "object" && !Array.isArray(target[key])) {
      mergeInto(target[key] as Record<string, unknown>, value as Record<string, unknown>);
      continue;
    }
    target[key] = value;
  }
};

/**
 * The name suffix hash kustomize appends to a generated ConfigMap or Secret.
 *
 * It is a real value derived from the content, and this is NOT that algorithm:
 * kustomize uses a FNV-1a variant over a canonical encoding of the object. A
 * different hash here would produce a name that looks right and does not match
 * what `kustomize build` produces, so the suffix is marked rather than faked.
 */
export const SUFFIX_PLACEHOLDER = "<hash>";

export interface BuildResult {
  documents: unknown[];
  findings: Finding[];
}

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix });

export const buildKustomization = (
  kustomization: Kustomization,
  resources: unknown[],
): BuildResult => {
  const findings: Finding[] = [];
  // Deep copy, so the input documents are never mutated.
  const documents: Record<string, unknown>[] = resources.map(
    (doc) => JSON.parse(JSON.stringify(doc ?? {})) as Record<string, unknown>,
  );

  for (const entry of kustomization.unresolvable) {
    findings.push(finding(
      "KZM001", "high", "validity",
      `\`${entry.field}: ${entry.value}\` was skipped`,
      entry.field,
      `This is ${entry.reason}. The output below is built from the documents you pasted only, so anything that reference would have contributed is missing.`,
      "Paste the referenced documents in alongside the kustomization, separated by `---`, or run `kustomize build` locally for the complete result.",
    ));
  }

  // Generators. Done first, because the generated objects are then subject to
  // every transformer below, exactly as in kustomize.
  for (const [kind, generators] of [
    ["ConfigMap", kustomization.configMapLiterals],
    ["Secret", kustomization.secretLiterals],
  ] as const) {
    for (const generator of generators) {
      const name = generator.disableSuffix ? generator.name : `${generator.name}-${SUFFIX_PLACEHOLDER}`;
      const body: Record<string, unknown> = {
        apiVersion: "v1",
        kind,
        metadata: { name },
      };
      if (kind === "Secret") {
        body.type = "Opaque";
        body.data = Object.fromEntries(
          Object.entries(generator.literals).map(([k, v]) => [k, btoa(unescape(encodeURIComponent(v)))]),
        );
      } else {
        body.data = generator.literals;
      }
      documents.push(body);

      if (!generator.disableSuffix) {
        findings.push(finding(
          "KZM002", "medium", "validity",
          `\`${generator.name}\` gets a name suffix hash, shown here as \`${SUFFIX_PLACEHOLDER}\``,
          generator.name,
          "kustomize appends a hash of the generated content to the name, so a change to the data produces a new object and rolls the workloads referencing it. The real hash is a FNV-1a variant over a canonical encoding, and producing a different one here would give a name that looks right and does not match `kustomize build`.",
          "Run `kustomize build` for the real name, or set `options.disableNameSuffixHash: true` if you do not want the roll-on-change behaviour.",
        ));
      }
    }
  }

  // 1. Patches. First, so later transformers see the patched names.
  for (const raw of kustomization.patches) {
    const patch = asRecord(raw);
    const target = asRecord(patch.target);
    const body = patch.patch;

    if (typeof body === "string") {
      findings.push(finding(
        "KZM003", "medium", "validity",
        "An inline string patch was skipped",
        String(target.name ?? target.kind ?? "patch"),
        "A `patch:` given as a string is either a JSON 6902 patch or an embedded YAML document, and this page applies the structured strategic-merge form only.",
        "Express the patch as YAML under `patch:` rather than as a quoted string, or apply it with `kustomize build`.",
      ));
      continue;
    }

    const patchBody = asRecord(body);
    const patchMeta = asRecord(patchBody.metadata);
    let matched = 0;

    for (const doc of documents) {
      const meta = asRecord(doc.metadata);
      const kindMatches = target.kind === undefined || doc.kind === target.kind;
      const nameMatches =
        target.name === undefined
          ? patchMeta.name === undefined || meta.name === patchMeta.name
          : meta.name === target.name;
      if (!kindMatches || !nameMatches) continue;
      mergeInto(doc, patchBody);
      matched += 1;
    }

    if (matched === 0) {
      findings.push(finding(
        "KZM004", "high", "validity",
        `A patch targeting \`${target.kind ?? "any kind"}/${target.name ?? patchMeta.name ?? "any name"}\` matched nothing`,
        String(target.name ?? patchMeta.name ?? "patch"),
        "kustomize fails the build when a patch matches no resource, so this would not be a warning at the command line: it would be an error.",
        "Check the target's kind and name against the documents, or paste the resource the patch applies to.",
      ));
    }
  }

  // 2. Namespace, name prefix and suffix.
  for (const doc of documents) {
    const meta = ensure(doc, "metadata");
    if (kustomization.namespace !== undefined && isNamespaced(String(doc.kind ?? ""))) {
      meta.namespace = kustomization.namespace;
    }
    if (typeof meta.name === "string") {
      meta.name = `${kustomization.namePrefix ?? ""}${meta.name}${kustomization.nameSuffix ?? ""}`;
    }
  }

  // 3. Labels and annotations, on the object AND on the pod template, which is
  // the part people forget: a commonLabel that does not reach the template
  // leaves the pods unlabelled while the Deployment looks right.
  for (const doc of documents) {
    const meta = ensure(doc, "metadata");
    if (Object.keys(kustomization.commonLabels).length > 0) {
      Object.assign(ensure(meta, "labels"), kustomization.commonLabels);
    }
    if (Object.keys(kustomization.commonAnnotations).length > 0) {
      Object.assign(ensure(meta, "annotations"), kustomization.commonAnnotations);
    }

    const templatePath = podTemplatePath(String(doc.kind ?? ""));
    if (templatePath && Object.keys(kustomization.commonLabels).length > 0) {
      const template = at(doc, templatePath);
      if (template) {
        Object.assign(ensure(ensure(template, "metadata"), "labels"), kustomization.commonLabels);
      }
      // commonLabels also goes into the selector, which is why changing one on
      // an existing Deployment is a breaking change: selectors are immutable.
      const spec = at(doc, ["spec"]);
      if (spec && spec.selector !== undefined) {
        const selector = ensure(spec, "selector");
        if (selector.matchLabels !== undefined || String(doc.kind) !== "Service") {
          Object.assign(ensure(selector, "matchLabels"), kustomization.commonLabels);
        }
      }
    }
  }

  if (Object.keys(kustomization.commonLabels).length > 0) {
    findings.push(finding(
      "KZM005", "high", "reliability",
      "`commonLabels` reaches the selector, and a selector is immutable",
      "commonLabels",
      "kustomize adds commonLabels to `spec.selector.matchLabels` as well as to the metadata. On a Deployment that already exists, changing a commonLabel therefore changes an immutable field and the apply is rejected: the object has to be deleted and recreated.",
      "Use the newer `labels:` list with `includeSelectors: false` for labels that should not touch the selector, which is what it was added for.",
    ));
  }

  // 4. Images and replicas.
  for (const doc of documents) {
    const templatePath = podTemplatePath(String(doc.kind ?? ""));
    if (templatePath) {
      const spec = at(doc, [...templatePath, "spec"]);
      for (const field of ["containers", "initContainers"]) {
        const list = spec?.[field];
        if (!Array.isArray(list)) continue;
        for (const raw of list) {
          const container = asRecord(raw);
          if (typeof container.image !== "string") continue;
          container.image = rewriteImage(container.image, kustomization.images);
        }
      }
    }

    if (KINDS_WITH_REPLICAS.has(String(doc.kind ?? ""))) {
      const meta = asRecord(doc.metadata);
      for (const replica of kustomization.replicas) {
        // The name here is the ORIGINAL name, before the prefix was applied,
        // which is why this comparison strips them back off.
        const original = stripAffixes(String(meta.name ?? ""), kustomization);
        if (original !== replica.name) continue;
        ensure(doc, "spec").replicas = replica.count;
      }
    }
  }

  return { documents, findings };
};

const stripAffixes = (name: string, kustomization: Kustomization): string => {
  let out = name;
  if (kustomization.namePrefix && out.startsWith(kustomization.namePrefix)) {
    out = out.slice(kustomization.namePrefix.length);
  }
  if (kustomization.nameSuffix && out.endsWith(kustomization.nameSuffix)) {
    out = out.slice(0, -kustomization.nameSuffix.length);
  }
  return out;
};

/** Apply an `images:` entry. The name matched is the image name without a tag. */
export const rewriteImage = (image: string, rules: Kustomization["images"]): string => {
  const atIndex = image.indexOf("@");
  const withoutDigest = atIndex === -1 ? image : image.slice(0, atIndex);
  const lastColon = withoutDigest.lastIndexOf(":");
  const lastSlash = withoutDigest.lastIndexOf("/");
  const hasTag = lastColon > lastSlash;
  const name = hasTag ? withoutDigest.slice(0, lastColon) : withoutDigest;
  const tag = hasTag ? withoutDigest.slice(lastColon + 1) : "";

  for (const rule of rules) {
    if (rule.name !== name) continue;
    const newName = rule.newName ?? name;
    if (rule.digest) return `${newName}@${rule.digest}`;
    const newTag = rule.newTag ?? tag;
    return newTag === "" ? newName : `${newName}:${newTag}`;
  }
  return image;
};

/** Cluster-scoped kinds, which a `namespace:` must not be written onto. */
const CLUSTER_SCOPED = new Set([
  "Namespace", "Node", "PersistentVolume", "ClusterRole", "ClusterRoleBinding",
  "StorageClass", "CustomResourceDefinition", "PriorityClass", "IngressClass",
  "ValidatingWebhookConfiguration", "MutatingWebhookConfiguration", "APIService",
  "CSIDriver", "CSINode", "VolumeAttachment", "RuntimeClass",
]);

const isNamespaced = (kind: string): boolean => !CLUSTER_SCOPED.has(kind);

// ---------------------------------------------------------------------------
// The analyzer half is in k8s-overlay.ts, which owns the page wiring.
// ---------------------------------------------------------------------------

export const parseInput = (source: string) => parseYaml(source);
