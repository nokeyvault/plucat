// Flux HelmRelease generator.
//
// This page emits **two** objects, a source and the HelmRelease, because a
// HelmRelease on its own does nothing at all. It names a source by
// `chart.spec.sourceRef`, and if that source is not in the cluster the release
// sits in "chart reconciliation failed" with no other symptom. Emitting only
// the HelmRelease would be emitting the half that cannot work alone.
//
// The four defaults this form is shaped around, in the order they cost people
// time:
//
//  - **sourceRef.namespace defaults to the HelmRelease's namespace.** The
//    source almost always lives in flux-system and the release almost never
//    does, so an omitted namespace points at a HelmRepository that does not
//    exist. Nothing is misspelled and nothing is invalid; the release simply
//    never resolves a chart.
//  - **`interval` and `chart.spec.interval` are different clocks.** The first
//    is how often the release is reconciled, the second is how often the
//    source is checked for a new chart version. People set one and wonder why
//    the other behaves as it does.
//  - **`version` is a semver range**, so a HelmRelease can upgrade itself with
//    no git change at all. The default when it is omitted is `*`.
//  - **Remediation is off**: `retries` defaults to 0, so a failed upgrade
//    leaves the release in a failed state and helm-controller retries the same
//    upgrade forever.
//
// API versions: source.toolkit.fluxcd.io/v1 and helm.toolkit.fluxcd.io/v2.
// v2beta1 and v2beta2 are the older spellings of the same kind and are what
// most blog posts still show.

import {
  readBool,
  readList,
  readNumber,
  readPairs,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface FluxReleaseSpec {
  sourceKind: string;
  sourceName: string;
  sourceNamespace: string;
  sourceUrl: string;
  sourceInterval: string;
  gitBranch: string;
  ociRef: string;

  name: string;
  namespace: string;
  chart: string;
  version: string;
  interval: string;
  chartInterval: string;
  qualifySourceRef: boolean;

  targetNamespace: string;
  storageNamespace: string;
  createNamespace: boolean;

  installRetries: number;
  upgradeRetries: number;
  remediationStrategy: string;
  driftDetection: string;
  suspend: boolean;

  values: Array<[string, string]>;
  valuesFrom: string[];
  dependsOn: string[];
}

export const FLUX_SECTIONS: SpecSection[] = [
  {
    legend: "Source",
    hint: "Emitted as its own document above the HelmRelease. A HelmRelease whose source is missing never resolves a chart, and says so nowhere obvious.",
    fields: [
      {
        name: "sourceKind",
        label: "Source kind",
        type: "select",
        value: "HelmRepository",
        options: [
          { value: "HelmRepository", label: "HelmRepository: a chart index, or an OCI registry" },
          { value: "GitRepository", label: "GitRepository: a chart directory in a git repo" },
          { value: "OCIRepository", label: "OCIRepository: one chart artifact, referenced by chartRef" },
        ],
      },
      { name: "sourceName", label: "Source name", value: "podinfo" },
      {
        name: "sourceNamespace",
        label: "Source namespace",
        value: "flux-system",
        hint: "Where the source object lives. This is the namespace sourceRef has to name, and the one people leave out.",
      },
      {
        name: "sourceUrl",
        label: "URL",
        value: "https://stefanprodan.github.io/podinfo",
        wide: true,
        hint: "An oci:// URL on a HelmRepository also needs type: oci, which is added for you.",
      },
      {
        name: "gitBranch",
        label: "Branch",
        value: "main",
        hint: "A branch tracks its tip, so what is deployed changes when somebody merges.",
      },
      {
        name: "ociRef",
        label: "Tag or semver range",
        value: "6.9.2",
        hint: "Goes in ref.tag, or ref.semver when it is a range. It does not go on the end of the URL.",
      },
      {
        name: "sourceInterval",
        label: "Source interval",
        value: "1h",
        hint: "How often the index or the git repository is re-fetched. A chart version missing from the cached index cannot be selected.",
      },
    ],
  },
  {
    legend: "HelmRelease",
    fields: [
      { name: "name", label: "Name", value: "podinfo" },
      {
        name: "namespace",
        label: "Namespace",
        value: "apps",
        hint: "Where the HelmRelease object lives. It is also the default for sourceRef.namespace, targetNamespace, storageNamespace and dependsOn.",
      },
      { name: "chart", label: "Chart name, or path in the git repository", value: "podinfo" },
      {
        name: "version",
        label: "Chart version",
        value: ">=6.0.0",
        hint: "A semver range, so this release can upgrade itself with no git change. An exact version is the reproducible choice.",
      },
      {
        name: "interval",
        label: "Reconcile interval",
        value: "10m",
        hint: "How often the release itself is reconciled: values re-applied, drift checked, state compared.",
      },
      {
        name: "chartInterval",
        label: "Chart interval",
        value: "5m",
        hint: "How often the source is checked for a new chart version. A different clock from the one above.",
      },
      {
        name: "qualifySourceRef",
        label: "Write the source namespace into sourceRef",
        type: "checkbox",
        checked: true,
        hint: "Left out, it defaults to this HelmRelease's namespace, so a source in flux-system is never found.",
      },
    ],
  },
  {
    legend: "Namespaces",
    hint: "Three different namespaces can appear on one HelmRelease, and only one of them is where the object lives.",
    fields: [
      {
        name: "targetNamespace",
        label: "targetNamespace",
        placeholder: "defaults to the HelmRelease namespace",
        hint: "Where the chart's resources are created. Setting this also changes the Helm release name to targetNamespace-name.",
      },
      {
        name: "storageNamespace",
        label: "storageNamespace",
        placeholder: "defaults to the HelmRelease namespace",
        hint: "Where Flux keeps the Helm release Secret. It does not follow targetNamespace.",
      },
      {
        name: "createNamespace",
        label: "Create the target namespace on install",
        type: "checkbox",
        checked: true,
        hint: "Without it the install fails outright when the namespace is absent.",
      },
    ],
  },
  {
    legend: "Failure handling",
    hint: "All of this is off by default. A HelmRelease with no remediation retries a failing upgrade forever and stays failed in between.",
    fields: [
      {
        name: "installRetries",
        label: "install.remediation.retries",
        type: "number",
        min: -1,
        value: 3,
        hint: "Failed installs are remediated by uninstalling, then retried. -1 means no limit.",
      },
      {
        name: "upgradeRetries",
        label: "upgrade.remediation.retries",
        type: "number",
        min: -1,
        value: 3,
        hint: "0, the default, means a failed upgrade is left failed.",
      },
      {
        name: "remediationStrategy",
        label: "upgrade.remediation.strategy",
        type: "select",
        value: "rollback",
        options: [
          { value: "rollback", label: "rollback: return to the previous release" },
          { value: "uninstall", label: "uninstall: remove the release entirely" },
          { value: "", label: "Omit (rollback, the default)" },
        ],
        hint: "rollback needs a previous release to exist. There is none when the first install is the thing that failed.",
      },
      {
        name: "driftDetection",
        label: "driftDetection.mode",
        type: "select",
        value: "enabled",
        options: [
          { value: "", label: "Omit (disabled, the default)" },
          { value: "enabled", label: "enabled: correct drift on every reconcile" },
          { value: "warn", label: "warn: report drift and change nothing" },
        ],
        hint: "Flux's equivalent of Argo CD selfHeal. Off unless you turn it on.",
      },
      {
        name: "suspend",
        label: "suspend: true",
        type: "checkbox",
        hint: "Stops reconciliation. A suspended release keeps its last Ready condition, so most dashboards show it as healthy.",
      },
    ],
  },
  {
    legend: "Values and ordering",
    fields: [
      {
        name: "values",
        label: "Inline values",
        type: "textarea",
        rows: 3,
        value: "replicaCount=2\ningress.enabled=false",
        hint: "One key=value per line. Dots nest, the same as helm --set. Escape a literal dot as \\.",
      },
      {
        name: "valuesFrom",
        label: "valuesFrom",
        type: "textarea",
        rows: 2,
        placeholder: "ConfigMap/podinfo-values",
        hint: "Kind/name per line, ConfigMap or Secret. Editing one of these does not trigger a reconcile on its own.",
      },
      {
        name: "dependsOn",
        label: "dependsOn",
        type: "textarea",
        rows: 2,
        placeholder: "redis\nflux-system/ingress-nginx",
        hint: "Other HelmReleases that must be Ready first, as name or namespace/name. Helm has no ordering of its own.",
      },
    ],
  },
];

export const readFluxReleaseSpec = (data: FormData): FluxReleaseSpec => ({
  sourceKind: readText(data, "sourceKind", "HelmRepository"),
  sourceName: readText(data, "sourceName", "chart-source"),
  sourceNamespace: readText(data, "sourceNamespace", "flux-system"),
  sourceUrl: readText(data, "sourceUrl", "https://example.com/charts"),
  sourceInterval: readText(data, "sourceInterval", "1h"),
  gitBranch: readText(data, "gitBranch", "main"),
  ociRef: readText(data, "ociRef", "latest"),

  name: readText(data, "name", "release"),
  namespace: readText(data, "namespace", "default"),
  chart: readText(data, "chart", "chart"),
  version: readText(data, "version", "*"),
  interval: readText(data, "interval", "10m"),
  chartInterval: readText(data, "chartInterval", "5m"),
  qualifySourceRef: readBool(data, "qualifySourceRef"),

  targetNamespace: readText(data, "targetNamespace"),
  storageNamespace: readText(data, "storageNamespace"),
  createNamespace: readBool(data, "createNamespace"),

  installRetries: readNumber(data, "installRetries", 0),
  upgradeRetries: readNumber(data, "upgradeRetries", 0),
  remediationStrategy: readText(data, "remediationStrategy"),
  driftDetection: readText(data, "driftDetection"),
  suspend: readBool(data, "suspend"),

  values: readPairs(data, "values"),
  valuesFrom: readList(data, "valuesFrom"),
  dependsOn: readList(data, "dependsOn"),
});

// --- helpers ---------------------------------------------------------------

/**
 * yamlScalar with the one shape it leaves bare that a dash makes unsafe.
 *
 * Its special-character list does not contain `-`, because a dash is only an
 * indicator at the start of a token: `-5` and `-----BEGIN CERTIFICATE-----`
 * are both perfectly good plain scalars. A value of exactly `-`, or one
 * starting `- `, is not, and `key: -` is a document that does not parse. The
 * fuzz over this schema found it. It is fixed here rather than in the shared
 * helper because widening that rule would change the output of every other
 * generator for a case only this one has been checked against.
 */
const scalar = (value: string): string =>
  /^-(\s|$)/.test(value) ? `"${value}"` : yamlScalar(value);

/** A HelmRepository pointed at a registry rather than at an index.yaml. */
const isOciHelmRepo = (spec: FluxReleaseSpec): boolean =>
  spec.sourceKind === "HelmRepository" && /^oci:\/\//i.test(spec.sourceUrl.trim());

/**
 * An OCIRepository is referenced by `chartRef`, not by `chart.spec.sourceRef`,
 * and the two are mutually exclusive. That also means there is no `version`
 * and no `chart.spec.interval` on the HelmRelease: both live on the
 * OCIRepository instead.
 */
const usesChartRef = (spec: FluxReleaseSpec): boolean => spec.sourceKind === "OCIRepository";

/** `ref.semver` when the value is a range, `ref.tag` when it is one tag. */
const ociRefKey = (value: string): string => (/[*^~><=|\s]|\bx\b/.test(value) ? "semver" : "tag");

/**
 * Seconds in a Go duration string, or null when it is not one. Used to compare
 * the three clocks against each other, which is the only reason we parse them:
 * a chart interval shorter than the index refresh is not an error, it just
 * cannot do what the person setting it expects.
 */
const durationSeconds = (raw: string): number | null => {
  const text = raw.trim();
  if (text === "") return null;
  const units: Record<string, number> = { h: 3600, m: 60, s: 1, ms: 0.001 };
  const pattern = /([0-9]+(?:\.[0-9]+)?)(ms|h|m|s)/g;
  let total = 0;
  let consumed = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    total += Number(match[1]) * units[match[2]];
    consumed += match[0].length;
    match = pattern.exec(text);
  }
  // Only trust the number when the whole string was made of unit groups, so
  // "10 minutes" and "1hr" are reported as unknown rather than as 10 or 1.
  return consumed === text.length ? total : null;
};

/**
 * Whole retry counts only. -1 is meaningful to helm-controller and means no
 * limit, so it is clamped rather than dropped; 3.5 would be accepted as YAML
 * and rejected by the API server, which is a worse way to find out.
 */
const retries = (value: number): number => Math.max(-1, Math.trunc(value));

// --- inline values ---------------------------------------------------------
//
// Helm values are not a string map, unlike a ConfigMap, so numbers and
// booleans are emitted bare. Quoting `replicaCount: "2"` would hand a string
// to a chart template that does arithmetic on it, and that failure surfaces
// inside the chart rather than here.

interface ValueNode {
  leaf?: string;
  children: Map<string, ValueNode>;
}

/**
 * `image.tag` into ["image", "tag"], the same nesting helm --set does, with
 * `\.` as the escape for a literal dot.
 *
 * Written as a loop rather than a split on a negative lookbehind on purpose:
 * lookbehind is a *parse-time* syntax error in Safari before 16.4, which would
 * take out the whole module rather than this one function.
 */
const splitValuePath = (key: string): string[] => {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < key.length; i += 1) {
    if (key[i] === "\\" && key[i + 1] === ".") {
      current += ".";
      i += 1;
    } else if (key[i] === ".") {
      parts.push(current);
      current = "";
    } else {
      current += key[i];
    }
  }
  parts.push(current);
  return parts.filter((part) => part !== "");
};

const valueScalar = (raw: string): string => {
  // Bare only when the number survives the round trip. That is what rejects
  // 0644, which YAML reads as octal 420, and 1.10, which is a float that
  // arrives as 1.1: an image tag written that way reaches the chart as the
  // wrong string. Both were found by fuzzing this field rather than reasoned
  // about, which is why the test matters more than the rule.
  if (/^-?[0-9]+(\.[0-9]+)?$/.test(raw) && String(Number(raw)) === raw) return raw;
  if (/^(true|false|null)$/.test(raw)) return raw;
  return scalar(raw);
};

const buildValueTree = (pairs: Array<[string, string]>): ValueNode => {
  const root: ValueNode = { children: new Map() };
  for (const [key, value] of pairs) {
    const path = splitValuePath(key);
    if (path.length === 0) continue;
    let node = root;
    for (const segment of path) {
      let next = node.children.get(segment);
      if (!next) {
        next = { children: new Map() };
        node.children.set(segment, next);
      }
      node = next;
    }
    // A later line wins, and a nested key wins over a scalar at the same path:
    // `a=1` followed by `a.b=2` produces the map, because emitting both would
    // produce a duplicate key.
    node.leaf = value;
  }
  return root;
};

const renderValueTree = (node: ValueNode, indent: string): string[] => {
  const lines: string[] = [];
  node.children.forEach((child, key) => {
    if (child.children.size > 0) {
      lines.push(`${indent}${scalar(key)}:`);
      lines.push(...renderValueTree(child, `${indent}  `));
    } else {
      lines.push(`${indent}${scalar(key)}: ${valueScalar(child.leaf ?? "")}`);
    }
  });
  return lines;
};

/** "ConfigMap/api-values" into a kind and a name, defaulting to ConfigMap. */
const readValuesFrom = (entry: string): { kind: string; name: string } => {
  const slash = entry.indexOf("/");
  if (slash === -1) return { kind: "ConfigMap", name: entry };
  const kind = entry.slice(0, slash).trim();
  const name = entry.slice(slash + 1).trim();
  if (name === "") return { kind: "ConfigMap", name: entry };
  return /^secret$/i.test(kind)
    ? { kind: "Secret", name }
    : /^configmap$/i.test(kind)
      ? { kind: "ConfigMap", name }
      : { kind: "ConfigMap", name: entry };
};

/** "flux-system/redis" into a namespace and a name; the namespace is optional. */
const readDependency = (entry: string): { name: string; namespace: string } => {
  const slash = entry.indexOf("/");
  if (slash === -1) return { name: entry, namespace: "" };
  const namespace = entry.slice(0, slash).trim();
  const name = entry.slice(slash + 1).trim();
  return name === "" ? { name: entry, namespace: "" } : { name, namespace };
};

// --- generation ------------------------------------------------------------

export const generateFluxRelease = (spec: FluxReleaseSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const oci = isOciHelmRepo(spec);
  const chartRef = usesChartRef(spec);
  const sourceMismatch = spec.sourceNamespace.trim() !== spec.namespace.trim();

  // The source document comes first, and the file opens with --- so that a
  // multi-document file looks like one from the first line.
  p("---");
  p("# The source is emitted with the release on purpose. A HelmRelease that");
  p("# names a source which is not in the cluster never resolves a chart, and");
  p("# the only symptom is that nothing is installed.");
  p("apiVersion: source.toolkit.fluxcd.io/v1");
  p(`kind: ${scalar(spec.sourceKind)}`);
  p("metadata:");
  p(`  name: ${scalar(spec.sourceName)}`);
  p(`  namespace: ${scalar(spec.sourceNamespace)}`);
  p("spec:");
  p(`  url: ${scalar(spec.sourceUrl)}`);

  if (spec.sourceKind === "HelmRepository") {
    if (oci) {
      p("  # An oci:// URL needs this. Without it source-controller looks for");
      p("  # an index.yaml that a registry does not serve.");
      p("  type: oci");
      p("  # No interval: a registry has no index to poll, so this object is a");
      p("  # static reference and the chart version is resolved below instead.");
    } else {
      p("  # How often index.yaml is re-fetched. A chart version that is not in");
      p("  # the cached index cannot be selected, whatever the chart interval says.");
      p(`  interval: ${scalar(spec.sourceInterval)}`);
    }
  } else if (spec.sourceKind === "GitRepository") {
    p(`  interval: ${scalar(spec.sourceInterval)}`);
    p("  ref:");
    p(`    branch: ${scalar(spec.gitBranch)}`);
  } else {
    p(`  interval: ${scalar(spec.sourceInterval)}`);
    p("  # The tag belongs here. A tag on the end of the URL is read as part");
    p("  # of the repository path and the pull fails.");
    p("  ref:");
    p(`    ${ociRefKey(spec.ociRef)}: ${scalar(spec.ociRef)}`);
  }

  p("---");
  p("# helm.toolkit.fluxcd.io/v2 is the current API. v2beta1 and v2beta2 are");
  p("# the same kind under older names and are what most examples still show.");
  p("apiVersion: helm.toolkit.fluxcd.io/v2");
  p("kind: HelmRelease");
  p("metadata:");
  p(`  name: ${scalar(spec.name)}`);
  p(`  namespace: ${scalar(spec.namespace)}`);
  p("spec:");
  p("  # The reconcile interval of the release itself, which is a different");
  p("  # clock from the chart interval below.");
  p(`  interval: ${scalar(spec.interval)}`);
  if (spec.suspend) {
    p("  # Nothing is reconciled while this is true, and the last Ready");
    p("  # condition is kept, so dashboards go on showing the release healthy.");
    p("  suspend: true");
  }

  if (chartRef) {
    p("  # chartRef and chart are mutually exclusive. With an OCIRepository the");
    p("  # version lives on the source, so there is no semver range here.");
    p("  chartRef:");
    p("    kind: OCIRepository");
    p(`    name: ${scalar(spec.sourceName)}`);
    if (spec.qualifySourceRef) {
      p(`    namespace: ${scalar(spec.sourceNamespace)}`);
    } else if (sourceMismatch) {
      p("    # namespace omitted, so it defaults to this HelmRelease's");
      p(`    # namespace. The OCIRepository is in ${spec.sourceNamespace}, so this does not resolve.`);
    }
  } else {
    p("  chart:");
    p("    spec:");
    p(`      chart: ${scalar(spec.chart)}`);
    if (spec.sourceKind === "GitRepository") {
      p("      # version is ignored for a chart from git: the chart is whatever");
      p("      # the branch above contains.");
      p("      # ChartVersion, the default, only rebuilds when Chart.yaml changes,");
      p("      # so a template-only commit is never picked up.");
      p("      reconcileStrategy: Revision");
    } else {
      p("      # A range, so this upgrades itself with no git change. Omitted it");
      p("      # is *, which is every version ever published.");
      p(`      version: ${scalar(spec.version)}`);
    }
    p("      sourceRef:");
    p(`        kind: ${scalar(spec.sourceKind)}`);
    p(`        name: ${scalar(spec.sourceName)}`);
    if (spec.qualifySourceRef) {
      p("        # Without this line the namespace defaults to the HelmRelease's");
      p("        # own, which is the single most common way this object fails.");
      p(`        namespace: ${scalar(spec.sourceNamespace)}`);
    } else if (sourceMismatch) {
      p("        # namespace omitted, so it defaults to this HelmRelease's");
      p(`        # namespace. The source is in ${spec.sourceNamespace}, so this does not resolve.`);
    }
    p("      # How often the source is checked for a new chart version.");
    p(`      interval: ${scalar(spec.chartInterval)}`);
  }

  if (spec.targetNamespace !== "") {
    p("  # Where the chart's resources go. This also renames the Helm release");
    p("  # to targetNamespace-name unless releaseName is set explicitly.");
    p(`  targetNamespace: ${scalar(spec.targetNamespace)}`);
  }
  if (spec.storageNamespace !== "") {
    p("  # Where the sh.helm.release.v1 Secret is kept. It does not follow");
    p("  # targetNamespace, and deleting it by hand orphans the release.");
    p(`  storageNamespace: ${scalar(spec.storageNamespace)}`);
  }

  if (spec.dependsOn.length > 0) {
    p("  # Helm has no ordering between releases, so this is where it is said.");
    p("  # An omitted namespace here defaults to this HelmRelease's namespace.");
    p("  dependsOn:");
    spec.dependsOn.forEach((entry) => {
      const dep = readDependency(entry);
      p(`    - name: ${scalar(dep.name)}`);
      if (dep.namespace !== "") p(`      namespace: ${scalar(dep.namespace)}`);
    });
  }

  const installRetries = retries(spec.installRetries);
  const upgradeRetries = retries(spec.upgradeRetries);

  p("  install:");
  if (spec.createNamespace) {
    p("    # Without this the first install fails when the namespace is absent.");
    p("    createNamespace: true");
  }
  p("    remediation:");
  p("      # A failed install is remediated by uninstalling, then retried.");
  p(`      retries: ${installRetries}`);
  p("  upgrade:");
  p("    remediation:");
  p(`      retries: ${upgradeRetries}`);
  if (spec.remediationStrategy !== "") {
    if (spec.remediationStrategy === "rollback") {
      p("      # rollback needs a previous release to return to. There is none");
      p("      # when the install itself was what failed.");
    }
    p(`      strategy: ${scalar(spec.remediationStrategy)}`);
  }

  if (spec.driftDetection !== "") {
    p("  # Off by default. This is the Flux equivalent of Argo CD selfHeal:");
    p("  # enabled corrects a kubectl edit, warn only reports it.");
    p("  driftDetection:");
    p(`    mode: ${scalar(spec.driftDetection)}`);
    if (spec.driftDetection === "enabled") {
      p("    ignore:");
      p("      # An HPA writes spec.replicas. Without this, drift correction");
      p("      # and the HPA overwrite each other on every reconcile.");
      p("      - paths: [\"/spec/replicas\"]");
      p("        target:");
      p("          kind: Deployment");
    }
  }

  if (spec.valuesFrom.length > 0) {
    p("  # Read at reconcile time. Editing one of these does not trigger");
    p("  # anything on its own: the change lands on the next interval.");
    p("  valuesFrom:");
    spec.valuesFrom.forEach((entry) => {
      const ref = readValuesFrom(entry);
      p(`    - kind: ${ref.kind}`);
      p(`      name: ${scalar(ref.name)}`);
    });
  }

  const values = renderValueTree(buildValueTree(spec.values), "    ");
  if (values.length > 0) {
    p("  values:");
    values.forEach(p);
  }

  return `${out.join("\n")}\n`;
};

// --- notes -----------------------------------------------------------------

export const fluxReleaseNotes = (spec: FluxReleaseSpec): string[] => {
  const notes: string[] = [];
  const oci = isOciHelmRepo(spec);
  const chartRef = usesChartRef(spec);
  const refField = chartRef ? "chartRef" : "chart.spec.sourceRef";
  const sourceMismatch = spec.sourceNamespace.trim() !== spec.namespace.trim();

  // First, always, because it is the failure that produces no error message.
  if (spec.qualifySourceRef) {
    notes.push(
      `${refField}.namespace is set to ${spec.sourceNamespace} explicitly. Left out it defaults to the HelmRelease's own namespace, ${spec.namespace}, and a ${spec.sourceKind} in ${spec.sourceNamespace} is then simply not found. This is the most common Flux mistake: nothing is misspelled, the objects are all valid, and the release sits in "chart reconciliation failed" while the chart it wants is sitting in the cluster under a different namespace.`,
    );
  } else if (sourceMismatch) {
    notes.push(
      `${refField} has no namespace, so it resolves against ${spec.namespace}, the HelmRelease's own namespace. The ${spec.sourceKind} is in ${spec.sourceNamespace}. These do not match, so this release will never find its chart. Flux does not report a missing namespace, it reports a missing source, and the object it names looks correct in every listing.`,
    );
  } else {
    notes.push(
      `The source and the HelmRelease are both in ${spec.namespace}, so an omitted ${refField}.namespace happens to resolve. That stops being true the moment either object moves, which is why the namespace is written out here rather than relied on.`,
    );
  }

  // Cross-namespace refs are also a permission boundary, not only a lookup.
  if (sourceMismatch) {
    notes.push(
      "A cross-namespace source reference can be disabled cluster-wide: helm-controller and source-controller take a --no-cross-namespace-refs flag, and multi-tenant installations set it. Where that is on, this reference is rejected with an access-denied condition rather than a not-found one, and the fix is a source in the same namespace rather than a namespace field.",
    );
  }

  if (!chartRef) {
    const chartClock = durationSeconds(spec.chartInterval);
    const releaseClock = durationSeconds(spec.interval);
    notes.push(
      `interval (${spec.interval}) and chart.spec.interval (${spec.chartInterval}) are different clocks. The first is how often the release itself is reconciled, so it governs values being re-applied and drift being looked at. The second is how often the source is checked for a chart version matching the range. Setting only the first is the usual case, and then the chart interval inherits it.`,
    );
    if (chartClock !== null && releaseClock !== null && chartClock < releaseClock) {
      notes.push(
        `The chart is checked more often (${spec.chartInterval}) than the release is reconciled (${spec.interval}). A new chart version is therefore fetched promptly and then waits for the next release reconcile before anything is upgraded, so the effective time to deploy is the longer of the two.`,
      );
    }
  }

  if (spec.sourceKind === "HelmRepository" && !oci) {
    const indexClock = durationSeconds(spec.sourceInterval);
    const chartClock = durationSeconds(spec.chartInterval);
    notes.push(
      `There is a third clock: the HelmRepository's own interval (${spec.sourceInterval}), which is how often index.yaml is re-fetched. Chart versions are resolved against that cached index, so a version published five minutes ago is invisible until the index is refreshed.`,
    );
    if (indexClock !== null && chartClock !== null && chartClock < indexClock) {
      notes.push(
        `Because of that, a chart interval of ${spec.chartInterval} against an index refreshed every ${spec.sourceInterval} does not give you a five-minute upgrade window. The index is the limit, and shortening only the chart interval adds reconciles that resolve to the same version.`,
      );
    }
  }

  if (oci) {
    notes.push(
      "The URL is oci://, so the HelmRepository carries type: oci. Without that field source-controller treats it as an HTTP repository and fails looking for an index.yaml, which a registry does not serve. An OCI HelmRepository is a static reference with no index to poll, so its interval does no work and the version is resolved when the chart reconciles.",
    );
  }

  if (chartRef) {
    notes.push(
      "An OCIRepository is referenced through chartRef, not chart.spec.sourceRef, and the two fields are mutually exclusive. That moves the version to the source: ref.tag or ref.semver on the OCIRepository decides which chart is pulled, and there is no version range on the HelmRelease to override it. It also means the chart interval is the OCIRepository's interval.",
    );
    notes.push(
      "The tag goes in ref, never on the end of the URL. oci://ghcr.io/example/charts/podinfo:6.9.2 is read as a repository path ending in a colon and the pull fails with a name-resolution error that does not mention the tag.",
    );
  } else if (spec.sourceKind === "GitRepository") {
    notes.push(
      `chart.spec.version does nothing for a chart from git, so it is not emitted. The chart is whatever ${spec.gitBranch} contains at chart path ${spec.chart}, which means the deployed version changes when someone merges and there is no record here of what is running.`,
    );
    notes.push(
      "reconcileStrategy: Revision is set deliberately. The default, ChartVersion, only produces a new chart artifact when the version in Chart.yaml changes, so a commit that edits a template and nothing else is packaged, ignored, and never deployed. Revision makes every commit a new artifact and appends the revision to the chart version.",
    );
  } else {
    const pinned = /^[0-9]+\.[0-9]+\.[0-9]+(\+|-|$)/.test(spec.version.trim());
    notes.push(
      pinned
        ? `version is pinned to ${spec.version}, so this release upgrades only when this file changes. That is the reproducible choice and it means chart updates are a pull request rather than something that happens on its own.`
        : `version is the range ${spec.version}, which is a semver expression rather than a version. Any chart the source publishes that satisfies it is picked up and installed, so this release can upgrade itself in production with no git change and no review. Omit the field entirely and the default is *, which is every version ever published.`,
    );
  }

  const installRetries = retries(spec.installRetries);
  const upgradeRetries = retries(spec.upgradeRetries);

  if (upgradeRetries === 0) {
    notes.push(
      "upgrade.remediation.retries is 0, which is the default. A failed upgrade is left exactly where it failed: the release stays in a failed state, the previous version is not restored, and helm-controller retries the same upgrade on every interval indefinitely. Nothing escalates and nothing gives up.",
    );
  } else if (spec.remediationStrategy === "rollback" || spec.remediationStrategy === "") {
    notes.push(
      `Upgrade failures are remediated by rolling back${upgradeRetries === -1 ? ", with no retry limit" : ` and retrying up to ${upgradeRetries} times`}. A rollback needs a previous successful release stored in the storage namespace, so it does nothing on a release whose first install failed, and it does nothing once Helm's revision history has aged out. History is capped by maxHistory, which defaults to 5.`,
    );
  } else {
    notes.push(
      "upgrade.remediation.strategy is uninstall, so a failed upgrade removes the release rather than returning it to the previous version. That is the right choice for something with no state and the wrong one for anything holding a PersistentVolumeClaim, because the uninstall takes the chart's resources with it.",
    );
  }

  if (installRetries === 0) {
    notes.push(
      "install.remediation.retries is 0. A failed first install stays failed, and because there is no previous release the only remediation available to Helm is an uninstall. Setting a retry count here matters more than it looks: a chart that fails once on a slow image pull otherwise needs a person.",
    );
  }

  if (!spec.createNamespace) {
    notes.push(
      `install.createNamespace is not set, so the install fails outright if ${spec.targetNamespace || spec.namespace} does not already exist. Note that it only applies on install: it does not create the namespace on an upgrade, and it does not remove it on an uninstall.`,
    );
  }

  if (spec.driftDetection === "") {
    notes.push(
      "driftDetection is off, which is the default. A kubectl edit against something this chart installed is not reverted and is not reported: helm-controller compares against the stored release only when it is upgrading, so between chart versions the cluster can differ from the chart indefinitely. This is the field that corresponds to Argo CD selfHeal.",
    );
  } else if (spec.driftDetection === "warn") {
    notes.push(
      "driftDetection.mode is warn, so drift is recorded as an event and a log line and nothing is changed. That is useful for finding out how much manual editing is happening before you turn correction on, and it is not a control.",
    );
  } else {
    notes.push(
      "driftDetection.mode is enabled, so a manual change to anything the chart installed is corrected on the next reconcile. The ignore rule for /spec/replicas is there because an HPA writes that field: without it, the correction and the autoscaler overwrite each other continuously. Anything else a controller or a mutating webhook writes back needs the same treatment.",
    );
  }

  if (spec.valuesFrom.length > 0) {
    notes.push(
      "valuesFrom is read when the release reconciles. Changing the ConfigMap or Secret does not trigger anything by itself, so the new values land at the next interval, or immediately if you run flux reconcile helmrelease. If a values change needs to be deployed at a known time, that reconcile is the step people forget.",
    );
    notes.push(
      "Values from a Secret are also written into the Helm release Secret in the storage namespace, in cleartext, because that is how Helm stores the values it rendered with. Anyone who can read Secrets in that namespace can read them, whatever the source Secret's own RBAC says.",
    );
  }

  if (spec.suspend) {
    notes.push(
      "suspend: true stops reconciliation entirely. The last Ready condition is left in place, so kubectl get helmrelease and most dashboards go on showing this release as ready while nothing is being applied. flux get helmreleases shows the suspension, which is the only place it is obvious.",
    );
  }

  const target = spec.targetNamespace || spec.namespace;
  const storage = spec.storageNamespace || spec.namespace;
  notes.push(
    `Three namespaces are in play. The HelmRelease object is in ${spec.namespace}. The chart's resources go to ${target}. The Helm release Secret is stored in ${storage}. They default to the same value and are frequently set to different ones, and only the first is the namespace kubectl needs to find this object.`,
  );

  if (spec.targetNamespace !== "" && spec.targetNamespace !== spec.namespace) {
    notes.push(
      `Setting targetNamespace also changes the Helm release name: with no explicit releaseName it becomes ${spec.targetNamespace}-${spec.name}. Chart templates that build resource names from .Release.Name therefore rename everything, which on an existing release is an uninstall and a reinstall rather than a rename. The name is also capped at 53 characters.`,
    );
  }

  notes.push(
    `Flux keeps the release state in a Secret named sh.helm.release.v1.<release>.v<revision> in ${storage}, which is exactly what helm itself does. Deleting it by hand to clean up a stuck release orphans everything the chart installed: helm-controller then finds no release, tries to install, and fails on resources that already exist and are not owned by it.`,
  );

  if (spec.dependsOn.length > 0) {
    notes.push(
      "dependsOn waits for the named HelmReleases to report Ready before this one is installed, which is the only ordering available since Helm has none across releases. An entry with no namespace resolves against this HelmRelease's namespace, the same rule as sourceRef. A dependency that never becomes Ready holds this release indefinitely, and a cycle holds both sides with no error beyond a pending condition.",
    );
  }

  notes.push(
    "helm.toolkit.fluxcd.io/v2 is the current API version. v2beta1 and v2beta2 are earlier names for the same kind and still appear in most examples online: the fields here are compatible with v2beta2, but driftDetection and install.createNamespace do not exist in v2beta1.",
  );

  return notes;
};
