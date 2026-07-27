// Split a multi-document manifest into one file per object.
//
// Two things make this worth a page rather than a sed one-liner.
//
// First, the split is **textual**. Every other splitter loads the YAML and
// dumps it back out, which silently deletes every comment, expands every
// anchor, rewrites the quoting and reorders nothing but looks like it did.
// Here each document is the exact bytes between its separators, so what comes
// out is what went in. The parse still happens, but only to read the object's
// identity and to check the split agrees with a real YAML parser.
//
// Second, it answers the question the split is usually being done to answer:
// what is actually in this bundle, is anything defined twice, and will it
// apply in this order. `kubectl apply -f bundle.yaml` processes documents in
// file order and does not sort them, so a Deployment written above its
// Namespace fails on a fresh cluster and works on every cluster where someone
// already ran it once.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";
import { parseYaml } from "./yaml-lint";

export interface SplitDoc {
  /** The document text, exactly as written, separators removed. */
  text: string;
  /** 1-based line in the original input where this document starts. */
  line: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace: string;
  /** `# Source: chart/templates/deployment.yaml`, when helm template wrote it. */
  source?: string;
  /** Suggested filename, ordered so a plain `kubectl apply -f .` works. */
  filename: string;
  /** Did this document come out of a `kind: List` wrapper. */
  unwrapped: boolean;
}

/**
 * Apply order. Namespaces and CRDs have to exist before anything that lives
 * in them, and RBAC before the ServiceAccounts that bind to it is the other
 * ordering people get wrong. Everything unlisted sorts after these, in the
 * order it was written, because reordering objects that have no dependency is
 * churn rather than a fix.
 */
const APPLY_ORDER: string[] = [
  "Namespace",
  "ResourceQuota",
  "LimitRange",
  "PodSecurityPolicy",
  "CustomResourceDefinition",
  "ServiceAccount",
  "Secret",
  "ConfigMap",
  "StorageClass",
  "PersistentVolume",
  "PersistentVolumeClaim",
  "ClusterRole",
  "ClusterRoleBinding",
  "Role",
  "RoleBinding",
  "Service",
  "DaemonSet",
  "Deployment",
  "StatefulSet",
  "Job",
  "CronJob",
  "Ingress",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
];

const orderOf = (kind: string): number => {
  const index = APPLY_ORDER.indexOf(kind);
  return index === -1 ? APPLY_ORDER.length : index;
};

/** Kinds that exist outside any namespace, so a missing namespace is correct. */
const CLUSTER_SCOPED = new Set([
  "Namespace",
  "Node",
  "PersistentVolume",
  "StorageClass",
  "ClusterRole",
  "ClusterRoleBinding",
  "CustomResourceDefinition",
  "MutatingWebhookConfiguration",
  "ValidatingWebhookConfiguration",
  "PriorityClass",
  "IngressClass",
  "APIService",
  "RuntimeClass",
  "CSIDriver",
]);

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unnamed";

/**
 * Cut the input at every `---` that starts a line.
 *
 * In valid YAML this is unambiguous: a document separator must be at column
 * zero, and no scalar in block context may have a continuation line at column
 * zero, so nothing else can produce that pattern. The split is still checked
 * against js-yaml afterwards rather than trusted, because "unambiguous in
 * valid YAML" stops being a guarantee the moment the input is not valid.
 */
const cut = (src: string): Array<{ text: string; line: number }> => {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const chunks: Array<{ text: string; line: number }> = [];
  let current: string[] = [];
  let startLine = 1;

  const flush = () => {
    if (current.some((l) => l.trim() !== "" && !l.trim().startsWith("#"))) {
      chunks.push({ text: current.join("\n").replace(/^\n+|\n+$/g, ""), line: startLine });
    }
    current = [];
  };

  lines.forEach((line, index) => {
    // `---` optionally followed by a comment, and `...` which ends a document
    // without starting one. Both are separators; neither belongs to a document.
    if (/^---(\s.*)?$/.test(line) || line === "---") {
      flush();
      startLine = index + 2;
      return;
    }
    if (/^\.\.\.(\s.*)?$/.test(line)) {
      flush();
      startLine = index + 2;
      return;
    }
    if (current.length === 0) startLine = index + 1;
    current.push(line);
  });

  flush();
  return chunks;
};

const readIdentity = (
  doc: unknown,
): { apiVersion: string; kind: string; name: string; namespace: string } => {
  const d = (doc ?? {}) as Record<string, any>;
  return {
    apiVersion: typeof d.apiVersion === "string" ? d.apiVersion : "",
    kind: typeof d.kind === "string" ? d.kind : "",
    name: typeof d.metadata?.name === "string" ? d.metadata.name : "",
    namespace: typeof d.metadata?.namespace === "string" ? d.metadata.namespace : "",
  };
};

/** `# Source: mychart/templates/deployment.yaml` from `helm template`. */
const readHelmSource = (text: string): string | undefined => {
  const m = /^#\s*Source:\s*(\S+)\s*$/m.exec(text);
  return m ? m[1] : undefined;
};

export const splitManifests = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to split",
        detail:
          "Paste a multi-document manifest: a helm template render, a kubectl get -o yaml, or any bundle with --- separators.",
      },
      findings: [],
    };
  }

  const { verdict } = parseYaml(src);
  if (!verdict.ok) {
    return {
      verdict,
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const chunks = cut(src);

  // Cross-check. The textual split and a real parser must agree on how many
  // documents there are, or the split is not safe to hand back.
  let parsed: unknown[] = [];
  try {
    parsed = (loadAll(src) as unknown[]).filter((d) => d !== null && d !== undefined);
  } catch {
    parsed = [];
  }

  if (parsed.length !== chunks.length) {
    findings.push({
      id: "K8S_SPLIT_COUNT_MISMATCH",
      severity: "high",
      lens: "validity",
      title: `Split found ${chunks.length} documents, the parser found ${parsed.length}`,
      resource: "document",
      detail:
        "The two disagree, which means something in this file is not a plain sequence of documents: a `---` in an unusual position, or a document that parses to nothing. The output below is still the exact original text, but check the boundaries before using it.",
      fix: "Look at the document that changed count. Usually it is a stray --- inside a value, or an empty document left by a template that rendered nothing.",
    });
  }

  const docs: SplitDoc[] = [];

  chunks.forEach((chunk, index) => {
    let value: unknown;
    try {
      value = loadAll(chunk.text)[0];
    } catch {
      value = undefined;
    }

    const identity = readIdentity(value);
    const source = readHelmSource(chunk.text);

    // `kubectl get -o yaml` on more than one object wraps everything in a
    // List. Splitting the wrapper gives one file containing everything, which
    // is not what anyone wanted, so unwrap it. This is the one case where the
    // text has to be regenerated, and the note below says so.
    const wrapper = value as Record<string, any> | undefined;
    if (wrapper && wrapper.kind === "List" && Array.isArray(wrapper.items)) {
      findings.push({
        id: "K8S_SPLIT_LIST_UNWRAPPED",
        severity: "info",
        lens: "validity",
        title: `Unwrapped a List of ${wrapper.items.length} objects`,
        resource: "List",
        line: chunk.line,
        detail:
          "kubectl get -o yaml wraps multiple objects in a List. The items were extracted so each becomes its own file. These are the only documents here that were re-serialised rather than copied, so their comments and formatting come from the parser.",
        fix: "Nothing to fix. Use kubectl get -o yaml with a single resource if you want the original text preserved.",
      });

      wrapper.items.forEach((item: unknown) => {
        const id = readIdentity(item);
        docs.push({
          text: `${JSON.stringify(item, null, 2)}\n`,
          line: chunk.line,
          ...id,
          filename: "",
          unwrapped: true,
        });
      });
      return;
    }

    docs.push({
      text: chunk.text,
      line: chunk.line,
      ...identity,
      source,
      filename: "",
      unwrapped: false,
    });

    if (identity.kind === "") {
      findings.push({
        id: "K8S_SPLIT_NO_KIND",
        severity: "high",
        lens: "validity",
        title: `Document ${index + 1} has no kind`,
        resource: `document ${index + 1}`,
        line: chunk.line,
        detail:
          "Every Kubernetes object needs apiVersion and kind. A document without them is either not a manifest, or the result of a template that produced only comments and whitespace.",
        fix: "Remove the document, or add the missing fields. Helm charts often leave one behind when a conditional block renders empty.",
      });
    } else if (identity.name === "") {
      findings.push({
        id: "K8S_SPLIT_NO_NAME",
        severity: "high",
        lens: "validity",
        title: `${identity.kind} has no metadata.name`,
        resource: identity.kind,
        line: chunk.line,
        detail:
          "Without a name the object can only be created with generateName, which kubectl apply does not support. kubectl apply refuses the whole file.",
        fix: "Add metadata.name, or use kubectl create if generateName was intended.",
      });
    }
  });

  if (docs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No documents found",
        detail:
          "The input parses, but there is nothing in it except comments, blank lines or empty documents.",
      },
      findings,
    };
  }

  // Duplicates. Applying a file with the same object twice is accepted
  // without a word and the last one wins, which is how a value edited in the
  // wrong place appears to have no effect at all.
  const seen = new Map<string, SplitDoc[]>();
  for (const doc of docs) {
    if (doc.kind === "" || doc.name === "") continue;
    const key = `${doc.apiVersion}/${doc.kind}/${doc.namespace}/${doc.name}`;
    seen.set(key, [...(seen.get(key) ?? []), doc]);
  }

  for (const [, group] of seen) {
    if (group.length < 2) continue;
    const first = group[0];
    findings.push({
      id: "K8S_SPLIT_DUPLICATE",
      severity: "critical",
      lens: "reliability",
      title: `${first.kind}/${first.name} is defined ${group.length} times`,
      resource: `${first.kind}/${first.name}`,
      line: group[group.length - 1].line,
      detail: `Same kind, same namespace, same name, at lines ${group.map((d) => d.line).join(", ")}. kubectl apply processes them in order and the last one wins, with no warning and no diff. Editing the earlier copy changes nothing, which is a long afternoon to debug.`,
      fix: `Delete all but one. The one that currently takes effect is at line ${group[group.length - 1].line}.`,
      evidence: `${first.kind}/${first.name}${first.namespace ? ` in ${first.namespace}` : ""}`,
    });
  }

  // Ordering. Only report it when the file genuinely defines the dependency
  // later than it is used: an object in a namespace that this same file
  // creates further down.
  const namespaceDocs = docs.filter((d) => d.kind === "Namespace");
  for (const nsDoc of namespaceDocs) {
    const earlier = docs.filter(
      (d) => d.namespace === nsDoc.name && d.line < nsDoc.line && d.kind !== "Namespace",
    );
    if (earlier.length > 0) {
      findings.push({
        id: "K8S_SPLIT_NAMESPACE_ORDER",
        severity: "high",
        lens: "reliability",
        title: `Namespace/${nsDoc.name} is created after ${earlier.length} object${earlier.length === 1 ? "" : "s"} that live in it`,
        resource: `Namespace/${nsDoc.name}`,
        line: nsDoc.line,
        detail:
          "kubectl apply -f on a single file processes documents in the order they are written and does not sort them. On a cluster where the namespace already exists this works, which is why it survives every test and fails the first real install.",
        fix: `Move the Namespace to the top. The numbered filenames below already do this.`,
        evidence: earlier
          .slice(0, 4)
          .map((d) => `${d.kind}/${d.name} at line ${d.line}`)
          .join("\n"),
      });
    }
  }

  const crdDocs = docs.filter((d) => d.kind === "CustomResourceDefinition");
  if (crdDocs.length > 0) {
    findings.push({
      id: "K8S_SPLIT_CRD_PRESENT",
      severity: "medium",
      lens: "reliability",
      title: `${crdDocs.length} CustomResourceDefinition${crdDocs.length === 1 ? "" : "s"} in the same bundle as other objects`,
      resource: "CustomResourceDefinition",
      line: crdDocs[0].line,
      detail:
        "A CRD and a custom resource of that kind cannot be applied together in one pass. The API server has to accept the definition and register the endpoint before the resource can be validated, and within a single apply it has not yet done so. The error is `no matches for kind`, which reads like a typo.",
      fix: "Apply the CRDs first, wait with kubectl wait --for condition=established, then apply the rest. The split below puts them in the right order but they still need two applies.",
    });
  }

  // Cluster-scoped objects carrying a namespace: accepted and ignored, which
  // makes the manifest read as though it does something it does not.
  for (const doc of docs) {
    if (CLUSTER_SCOPED.has(doc.kind) && doc.namespace !== "") {
      findings.push({
        id: "K8S_SPLIT_NAMESPACE_IGNORED",
        severity: "low",
        lens: "validity",
        title: `${doc.kind}/${doc.name} sets a namespace it does not have`,
        resource: `${doc.kind}/${doc.name}`,
        line: doc.line,
        detail: `${doc.kind} is cluster-scoped. The namespace field is accepted, stored and ignored, so the manifest suggests a scoping that does not exist.`,
        fix: "Remove metadata.namespace.",
      });
    }
  }

  // Filenames, in apply order. The numeric prefix is what makes
  // `kubectl apply -f ./out/` work, since a directory is read alphabetically.
  const ordered = [...docs].sort((a, b) => {
    const byKind = orderOf(a.kind) - orderOf(b.kind);
    return byKind !== 0 ? byKind : a.line - b.line;
  });

  const used = new Set<string>();
  // Always at least two digits. A directory is read alphabetically, so `10-`
  // sorts before `2-` and the prefix stops doing the one job it has.
  const width = Math.max(2, String(ordered.length).length);
  ordered.forEach((doc, index) => {
    const kind = slug(doc.kind || "unknown");
    const name = slug(doc.name || `document-${index + 1}`);
    let stem = `${String(index + 1).padStart(width, "0")}-${kind}-${name}`;
    let n = 2;
    while (used.has(stem)) stem = `${stem}-${n++}`;
    used.add(stem);
    doc.filename = `${stem}.yaml`;
  });

  const inventory = ordered
    .map((doc) => {
      const where = CLUSTER_SCOPED.has(doc.kind)
        ? "cluster"
        : doc.namespace || "(no namespace set)";
      return `${doc.filename}\n  ${doc.kind || "?"}/${doc.name || "?"}  in ${where}${doc.source ? `\n  from ${doc.source}` : ""}`;
    })
    .join("\n\n");

  const bundle = ordered
    .map((doc) => `# ===== ${doc.filename} =====\n${doc.text.replace(/\n+$/, "")}\n`)
    .join("\n---\n");

  const reordered = ordered.some((doc, index) => docs[index] !== doc);

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `${docs.length} object${docs.length === 1 ? "" : "s"} in this bundle`,
      detail: `${new Set(ordered.map((d) => d.kind)).size} distinct kinds across ${new Set(ordered.map((d) => d.namespace).filter(Boolean)).size || "no"} namespace${new Set(ordered.map((d) => d.namespace).filter(Boolean)).size === 1 ? "" : "s"}. ${reordered ? "The files below are numbered in apply order, which is not the order they were written." : "They were already in a workable apply order."}`,
    },
    findings,
    formatted: `${bundle}\n# ===== inventory =====\n#\n${inventory
      .split("\n")
      .map((l) => `# ${l}`.trimEnd())
      .join("\n")}\n`,
    formattedLabel: "One file per object, in apply order",
    formattedApply: false,
    formattedNote:
      "Each block is the original text of that document, byte for byte: comments, anchors and quoting are untouched. Save each block to the filename in its header. The numeric prefix matters because kubectl apply -f on a directory reads it alphabetically, and that is the only ordering it gives you.",
  };
};
