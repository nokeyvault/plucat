// Semantic diff of two sets of Kubernetes manifests.
//
// `diff` on two YAML files is nearly useless here and everyone knows it. Key
// order is not meaningful, so a round trip through any tool reshuffles the file
// and every line shows as changed. Worse, anything pulled back with
// `kubectl get` carries a large amount of material the cluster added itself —
// status, resourceVersion, managedFields, and a long tail of defaulted fields
// nobody wrote — which buries the one line that actually differs.
//
// So this compares objects rather than text: match by kind, namespace and name,
// walk the trees, and report field paths. The noise list below is what makes
// the output readable, and it is the part worth arguing about rather than the
// diffing itself.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";

/**
 * Written by the cluster, never by you. Comparing these produces a diff on
 * every object every time and tells you nothing.
 */
const CLUSTER_OWNED = new Set([
  "status",
  "metadata.creationTimestamp",
  "metadata.resourceVersion",
  "metadata.uid",
  "metadata.generation",
  "metadata.managedFields",
  "metadata.selfLink",
  "metadata.annotations.kubectl.kubernetes.io/last-applied-configuration",
  "metadata.annotations.deployment.kubernetes.io/revision",
  "spec.template.metadata.creationTimestamp",
]);

/**
 * Fields the API server fills in when you omit them. A file-versus-cluster
 * comparison shows every one of these as "added", which is true and useless,
 * so they are collected separately rather than mixed into the real changes.
 */
const SERVER_DEFAULTED = [
  /\.terminationMessagePath$/,
  /\.terminationMessagePolicy$/,
  /\.imagePullPolicy$/,
  /\.dnsPolicy$/,
  /\.restartPolicy$/,
  /\.schedulerName$/,
  /\.securityContext$/,
  /\.serviceAccount$/,
  /\.terminationGracePeriodSeconds$/,
  /\.revisionHistoryLimit$/,
  /\.progressDeadlineSeconds$/,
  /\.strategy\./,
  /\.protocol$/,
  /\.clusterIPs?$/,
  /\.sessionAffinity$/,
  /\.ipFamil/,
  /\.internalTrafficPolicy$/,
  /\.allocateLoadBalancerNodePorts$/,
  /\.nodePort$/,
];

const isNoise = (path: string): boolean =>
  CLUSTER_OWNED.has(path) ||
  [...CLUSTER_OWNED].some((prefix) => path.startsWith(`${prefix}.`));

const isDefaulted = (path: string): boolean =>
  SERVER_DEFAULTED.some((re) => re.test(path));

type Change = {
  path: string;
  before: unknown;
  after: unknown;
  kind: "changed" | "added" | "removed";
};

const show = (value: unknown): string => {
  if (value === undefined) return "(absent)";
  if (value === null) return "null";
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return json.length > 120 ? `${json.slice(0, 117)}...` : json;
  }
  return String(value);
};

/** Depth-first comparison producing dotted paths. Arrays compare by index. */
const walk = (
  before: unknown,
  after: unknown,
  path: string,
  out: Change[],
): void => {
  if (isNoise(path)) return;

  const bothObjects =
    before && after &&
    typeof before === "object" && typeof after === "object" &&
    Array.isArray(before) === Array.isArray(after);

  if (!bothObjects) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    out.push({
      path,
      before,
      after,
      kind:
        before === undefined ? "added" : after === undefined ? "removed" : "changed",
    });
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    // Lists of named things — containers, ports, env — are matched by name so
    // that reordering them is not reported as every element changing.
    const named =
      before.every((v) => v && typeof v === "object" && "name" in (v as object)) &&
      after.every((v) => v && typeof v === "object" && "name" in (v as object));

    if (named) {
      const byName = (list: unknown[]) =>
        new Map(list.map((v) => [String((v as Record<string, unknown>).name), v]));
      const b = byName(before);
      const a = byName(after);
      for (const key of new Set([...b.keys(), ...a.keys()])) {
        walk(b.get(key), a.get(key), `${path}[${key}]`, out);
      }
      return;
    }

    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length; i++) {
      walk(before[i], after[i], `${path}[${i}]`, out);
    }
    return;
  }

  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    walk(b[key], a[key], path === "" ? key : `${path}.${key}`, out);
  }
};

const identify = (doc: Record<string, any>): string => {
  const kind = String(doc.kind ?? "Unknown");
  const name = String(doc.metadata?.name ?? "(unnamed)");
  const ns = doc.metadata?.namespace ? `${doc.metadata.namespace}/` : "";
  return `${kind}/${ns}${name}`;
};

const parse = (src: string, side: string): { docs: Map<string, Record<string, any>>; error?: string } => {
  const docs = new Map<string, Record<string, any>>();
  try {
    loadAll(src, (doc) => {
      if (doc && typeof doc === "object" && (doc as any).kind) {
        docs.set(identify(doc as Record<string, any>), doc as Record<string, any>);
      }
    });
  } catch (err) {
    return { docs, error: `${side}: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { docs };
};

/** Changes worth calling out beyond the raw path list. */
const flag = (key: string, change: Change): Finding | null => {
  const p = change.path;

  if (/\.image$/.test(p) && change.kind === "changed") {
    return {
      id: "K8SDIFF_IMAGE",
      severity: "info",
      lens: "reliability",
      title: `${key}: image changes`,
      resource: key,
      detail: `${show(change.before)} becomes ${show(change.after)}. This is the change that actually ships code, so it is worth confirming it is the one you meant.`,
      fix: "Check the tag is a real immutable version rather than a moving one.",
    };
  }

  if (/replicas$/.test(p)) {
    return {
      id: "K8SDIFF_REPLICAS",
      severity: "medium",
      lens: "cost",
      title: `${key}: replicas ${show(change.before)} to ${show(change.after)}`,
      resource: key,
      detail:
        "A replica change is a capacity and cost change. If an HPA also manages this object, setting replicas here makes the two fight on every apply and the value will not stick.",
      fix: "If an HPA manages this workload, remove spec.replicas from the manifest entirely.",
    };
  }

  if (/resources\.(requests|limits)\./.test(p)) {
    return {
      id: "K8SDIFF_RESOURCES",
      severity: "medium",
      lens: "cost",
      title: `${key}: ${p.split(".").slice(-2).join(" ")} ${show(change.before)} to ${show(change.after)}`,
      resource: key,
      detail:
        "Requests decide what the cluster reserves and therefore what it costs; limits decide when the container is throttled or killed. Changing either moves both the bill and the failure mode.",
      fix: "The resource calculator on this site adds these up across every replica if you want the total.",
    };
  }

  if (/securityContext\./.test(p) || /\.privileged$/.test(p)) {
    const weakened =
      change.after === true || change.after === 0 || change.after === "0" ||
      (change.kind === "removed");
    return {
      id: "K8SDIFF_SECURITY",
      severity: weakened ? "high" : "low",
      lens: "security",
      title: `${key}: security context changes at ${p.split(".").pop()}`,
      resource: key,
      detail: `${show(change.before)} becomes ${show(change.after)}.${weakened ? " This looks like a loosening rather than a tightening, which is worth a second read before it applies." : ""}`,
      fix: "Confirm the change was intended. Security context changes rarely belong in the same commit as a feature.",
    };
  }

  return null;
};

export const diffManifests = (beforeSrc: string, afterSrc: string): AnalysisResult => {
  if (beforeSrc.trim() === "" || afterSrc.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Two sides needed",
        detail:
          "Paste the current manifests on the left and the proposed ones on the right. Objects are matched by kind, namespace and name, so the order they appear in does not matter.",
      },
      findings: [],
    };
  }

  const before = parse(beforeSrc, "Left");
  const after = parse(afterSrc, "Right");

  if (before.error || after.error) {
    return {
      verdict: {
        ok: false,
        title: "Could not parse one side",
        detail: before.error ?? after.error ?? "",
      },
      findings: [],
    };
  }

  if (before.docs.size === 0 && after.docs.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "No Kubernetes objects found",
        detail: "Neither side contains anything with a kind. Paste manifests, separated by --- if there are several.",
      },
      findings: [],
    };
  }

  const keys = [...new Set([...before.docs.keys(), ...after.docs.keys()])].sort();

  const findings: Finding[] = [];
  const lines: string[] = [];
  let changedCount = 0;
  let defaultedTotal = 0;

  for (const key of keys) {
    const b = before.docs.get(key);
    const a = after.docs.get(key);

    if (!a) {
      changedCount++;
      lines.push(`- ${key}   REMOVED`, "");
      findings.push({
        id: "K8SDIFF_REMOVED",
        severity: "high",
        lens: "reliability",
        title: `${key} is removed`,
        resource: key,
        detail:
          "It exists on the left and not on the right. Applying the right-hand set will not delete it — kubectl apply does not remove objects that are simply absent — so it will linger unless pruned or deleted explicitly.",
        fix: "Delete it deliberately, or use kubectl apply --prune or a GitOps tool that tracks ownership.",
      });
      continue;
    }

    if (!b) {
      changedCount++;
      lines.push(`+ ${key}   ADDED`, "");
      findings.push({
        id: "K8SDIFF_ADDED",
        severity: "info",
        lens: "reliability",
        title: `${key} is new`,
        resource: key,
        detail: "It appears only on the right, so applying will create it.",
        fix: "Nothing to fix if that was the intent.",
      });
      continue;
    }

    const changes: Change[] = [];
    walk(b, a, "", changes);

    const real = changes.filter((c) => !isDefaulted(c.path));
    const defaulted = changes.length - real.length;
    defaultedTotal += defaulted;

    if (real.length === 0) {
      lines.push(
        `  ${key}   no change${defaulted > 0 ? `  (${defaulted} defaulted field${defaulted === 1 ? "" : "s"} ignored)` : ""}`,
        "",
      );
      continue;
    }

    changedCount++;
    lines.push(`~ ${key}`);
    for (const change of real) {
      const mark = change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~";
      lines.push(`    ${mark} ${change.path}`);
      if (change.kind !== "added") lines.push(`        before  ${show(change.before)}`);
      if (change.kind !== "removed") lines.push(`        after   ${show(change.after)}`);

      const finding = flag(key, change);
      if (finding) findings.push(finding);
    }
    if (defaulted > 0) {
      lines.push(`    (${defaulted} defaulted field${defaulted === 1 ? "" : "s"} ignored)`);
    }
    lines.push("");
  }

  const identical = keys.length - changedCount;

  return {
    verdict: {
      ok: changedCount === 0,
      title:
        changedCount === 0
          ? "No semantic difference"
          : `${changedCount} of ${keys.length} object${keys.length === 1 ? "" : "s"} differ`,
      detail:
        changedCount === 0
          ? `All ${keys.length} object${keys.length === 1 ? " is" : "s are"} equivalent once key order and cluster-managed fields are set aside. A text diff may still show differences; none of them mean anything.`
          : `${identical} unchanged. Objects are matched by kind, namespace and name, and lists of named things — containers, ports, env vars — are matched by name so reordering them is not reported as a change.${defaultedTotal > 0 ? ` ${defaultedTotal} field${defaultedTotal === 1 ? "" : "s"} the API server fills in ${defaultedTotal === 1 ? "was" : "were"} ignored.` : ""}`,
    },
    findings,
    formatted: lines.join("\n").trimEnd() || "No differences.",
    formattedLabel: "Differences",
    formattedNote:
      "status, resourceVersion, uid, generation and managedFields are always ignored — the cluster writes those, not you. Fields the API server defaults are counted but not listed, so a file-versus-cluster comparison stays readable.",
    formattedApply: false,
  };
};
