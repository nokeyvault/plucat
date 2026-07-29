// A Helm chart's metadata, values and schema, checked against each other.
//
// ## What this deliberately does not do
//
// It does not render templates. The roadmap declined a Helm chart validator on
// exactly that ground, and the objection is right: a linter that cannot render
// cannot tell you the chart produces valid Kubernetes objects. The owner
// overrode the decline on 2026-07-29, so what is built is the half that CAN be
// checked honestly, and the verdict says plainly which half that is.
//
// What can be checked without rendering turns out to be most of what goes wrong
// in a chart's metadata:
//
//   1. **`version` must be SemVer 2 and `appVersion` need not be.** They are
//      different fields with different rules, and Helm refuses a chart whose
//      `version` is not SemVer while accepting almost anything in `appVersion`.
//   2. **`values.schema.json` is enforced on `helm install`**, so a default in
//      `values.yaml` that violates the chart's own schema fails every install
//      until somebody overrides it. That is checkable here and is a real bug
//      class that no rendering is needed to find.
//   3. **`type: library` charts must have no templates that produce output**,
//      and a `dependencies` entry needs a `repository` unless it is a `file://`
//      or an alias of another chart in the same repo.
//   4. **`kubeVersion` is a constraint, not a version**, and writing `1.29` in
//      it rather than `>=1.29.0-0` is a common mistake with an unhelpful error.

import type { Finding } from "./findings";

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix });

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** SemVer 2, which is what Helm requires of `version`. */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** Walk a JSON Schema against a values tree, for the subset charts use. */
const checkAgainstSchema = (
  values: unknown,
  schema: unknown,
  path: string,
  findings: Finding[],
): void => {
  const rules = asRecord(schema);
  if (Object.keys(rules).length === 0) return;

  const where = path === "" ? "(root)" : path;

  // required
  if (Array.isArray(rules.required)) {
    const holder = asRecord(values);
    for (const key of rules.required) {
      if (typeof key !== "string") continue;
      if (!(key in holder)) {
        findings.push(finding(
          "HC010", "critical", "validity",
          `\`${path === "" ? key : `${path}.${key}`}\` is required by the schema and absent from values.yaml`,
          where,
          "values.schema.json is enforced on every `helm install` and `helm upgrade`, so a required key missing from the chart's own defaults fails every install until the user supplies it.",
          `Add \`${key}\` to values.yaml with a sensible default, or drop it from \`required\` if it genuinely has to come from the user.`,
        ));
      }
    }
  }

  const typeOf = (value: unknown): string =>
    value === null ? "null"
      : Array.isArray(value) ? "array"
        : typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number")
          : typeof value;

  if (typeof rules.type === "string" && values !== undefined) {
    const actual = typeOf(values);
    const expected = rules.type;
    const compatible =
      actual === expected ||
      (expected === "number" && actual === "integer") ||
      (expected === "integer" && actual === "integer");
    if (!compatible) {
      findings.push(finding(
        "HC011", "critical", "validity",
        `\`${where}\` is \`${actual}\` in values.yaml and the schema says \`${expected}\``,
        where,
        "The chart's own default violates the chart's own schema, so `helm install` fails with a validation error before anything is rendered.",
        `Change the default to a ${expected}, or widen the schema.`,
      ));
    }
  }

  if (typeof rules.enum === "object" && Array.isArray(rules.enum) && values !== undefined) {
    const allowed = rules.enum.map((v) => JSON.stringify(v));
    if (!allowed.includes(JSON.stringify(values))) {
      findings.push(finding(
        "HC012", "critical", "validity",
        `\`${where}\` is not one of the values the schema allows`,
        where,
        `The schema allows ${allowed.join(", ")} and values.yaml has ${JSON.stringify(values)}.`,
        "Change the default to one of the allowed values.",
      ));
    }
  }

  if (typeof rules.minimum === "number" && typeof values === "number" && values < rules.minimum) {
    findings.push(finding(
      "HC013", "critical", "validity",
      `\`${where}\` is below the schema's minimum`,
      where,
      `The schema requires at least ${rules.minimum} and values.yaml has ${values}.`,
      "Raise the default, or lower the minimum.",
    ));
  }

  const properties = asRecord(rules.properties);
  const holder = asRecord(values);
  for (const [key, childSchema] of Object.entries(properties)) {
    const childPath = path === "" ? key : `${path}.${key}`;
    if (key in holder) checkAgainstSchema(holder[key], childSchema, childPath, findings);
  }
};

export const validateChart = (
  chartRaw: unknown,
  values: unknown,
  schema: unknown,
): Finding[] => {
  const findings: Finding[] = [];
  const chart = asRecord(chartRaw);

  // apiVersion
  const apiVersion = String(chart.apiVersion ?? "");
  if (apiVersion === "") {
    findings.push(finding(
      "HC001", "critical", "validity",
      "Chart.yaml has no `apiVersion`",
      "Chart.yaml",
      "Helm requires it. `v2` is the current one; `v1` is Helm 2 and is still accepted, with dependencies living in a separate requirements.yaml.",
      "Add `apiVersion: v2`.",
    ));
  } else if (apiVersion !== "v1" && apiVersion !== "v2") {
    findings.push(finding(
      "HC002", "critical", "validity",
      `\`apiVersion: ${apiVersion}\` is not a chart apiVersion`,
      "apiVersion",
      "Only `v1` and `v2` exist. This is the chart format version and it has nothing to do with the Kubernetes API versions in the templates, which is the usual confusion.",
      "Set `apiVersion: v2`.",
    ));
  }

  if (String(chart.name ?? "") === "") {
    findings.push(finding(
      "HC003", "critical", "validity",
      "Chart.yaml has no `name`",
      "Chart.yaml",
      "Helm requires it and it has to match the directory the chart lives in.",
      "Add `name:` matching the chart's directory name.",
    ));
  }

  // version, which must be SemVer 2
  const version = String(chart.version ?? "");
  if (version === "") {
    findings.push(finding(
      "HC004", "critical", "validity",
      "Chart.yaml has no `version`",
      "Chart.yaml",
      "Helm requires a SemVer 2 version and refuses the chart without one.",
      "Add `version: 0.1.0`.",
    ));
  } else if (!SEMVER.test(version)) {
    findings.push(finding(
      "HC005", "critical", "validity",
      `\`version: ${version}\` is not valid SemVer 2`,
      "version",
      "Helm requires `version` to be SemVer 2 exactly, so `1.0` and `v1.0.0` are both rejected. `appVersion` has no such rule, which is why the two look interchangeable and are not.",
      "Write three numeric parts with no leading `v`, for example `1.0.0`.",
    ));
  }

  // appVersion, which is quoted for a reason
  if (chart.appVersion !== undefined && typeof chart.appVersion === "number") {
    findings.push(finding(
      "HC006", "high", "validity",
      "`appVersion` is a number, so YAML has already changed it",
      "appVersion",
      `\`appVersion: ${chart.appVersion}\` parses as a number, so an app version of 1.10 becomes 1.1 and one of 1.0 becomes 1. The value that reaches the template is not the one written in the file.`,
      "Quote it: `appVersion: \"1.10\"`. `helm create` quotes it by default for exactly this reason.",
    ));
  }

  // type
  const type = String(chart.type ?? "application");
  if (type !== "application" && type !== "library") {
    findings.push(finding(
      "HC007", "critical", "validity",
      `\`type: ${type}\` is not a chart type`,
      "type",
      "Only `application` and `library` exist. A library chart cannot be installed and exists only to be depended on.",
      "Set `type: application`, or remove the field, which defaults to it.",
    ));
  }

  // kubeVersion is a constraint, not a version
  const kubeVersion = chart.kubeVersion;
  if (typeof kubeVersion === "string" && kubeVersion !== "") {
    if (SEMVER.test(kubeVersion) || /^\d+\.\d+$/.test(kubeVersion)) {
      findings.push(finding(
        "HC008", "high", "validity",
        `\`kubeVersion: ${kubeVersion}\` is a version where a constraint belongs`,
        "kubeVersion",
        "kubeVersion is a SemVer CONSTRAINT, so a bare version means exactly that version and nothing else. A chart declaring `1.29` refuses to install on 1.29.4, which reads as a Helm bug and is the constraint doing what it was told.",
        'Write a range: `kubeVersion: ">=1.29.0-0"`. The `-0` matters, because a pre-release build of 1.29 sorts below `1.29.0` without it.',
      ));
    } else if (/>=\s*\d+\.\d+\.\d+\s*$/.test(kubeVersion) && !kubeVersion.includes("-0")) {
      findings.push(finding(
        "HC009", "low", "validity",
        `\`kubeVersion: ${kubeVersion}\` excludes pre-release builds`,
        "kubeVersion",
        "SemVer sorts a pre-release below its release, so `>=1.29.0` refuses `1.29.0-alpha` and, on some managed distributions, refuses builds whose version carries a suffix.",
        'Add `-0`: `">=1.29.0-0"`.',
      ));
    }
  }

  // dependencies
  if (Array.isArray(chart.dependencies)) {
    for (const raw of chart.dependencies) {
      const dependency = asRecord(raw);
      const name = String(dependency.name ?? "(unnamed)");
      if (dependency.repository === undefined && dependency.alias === undefined) {
        findings.push(finding(
          "HC020", "high", "validity",
          `Dependency \`${name}\` has no \`repository\``,
          `dependencies.${name}`,
          "`helm dependency update` cannot fetch it. A chart vendored under `charts/` needs no repository, and in that case the entry is optional entirely.",
          "Add a `repository:`, or use `file://../<path>` for a local one.",
        ));
      }
      if (dependency.version === undefined) {
        findings.push(finding(
          "HC021", "medium", "validity",
          `Dependency \`${name}\` has no \`version\` constraint`,
          `dependencies.${name}`,
          "Without one, `helm dependency update` takes the latest, so two builds of the same chart can pull different dependency versions.",
          'Pin it: `version: "~1.2.0"`.',
        ));
      }
      if (apiVersion === "v1") {
        findings.push(finding(
          "HC022", "high", "validity",
          "`dependencies` in Chart.yaml needs `apiVersion: v2`",
          "dependencies",
          "In a v1 chart, dependencies live in a separate `requirements.yaml` and the `dependencies` key in Chart.yaml is ignored silently.",
          "Set `apiVersion: v2`, or move these into requirements.yaml.",
        ));
        break;
      }
    }
  }

  // values against the schema
  if (schema !== undefined) {
    checkAgainstSchema(values, schema, "", findings);
  } else {
    findings.push(finding(
      "HC030", "info", "reliability",
      "No values.schema.json was given",
      "(schema)",
      "A schema is enforced on every install and upgrade, so it catches a bad override before anything is rendered. It is the cheapest correctness win available to a chart and most charts do not have one.",
      "Add a values.schema.json, even a partial one covering the values that must be set.",
    ));
  }

  // The limit, stated as a finding so it is impossible to miss.
  findings.push(finding(
    "HC900", "info", "validity",
    "This does not render the templates",
    "(chart)",
    "Everything above is the chart's metadata, its values and its schema checked against each other. Whether the templates produce valid Kubernetes objects is a different question, and only `helm template` answers it, because rendering needs the whole chart directory and a template engine.",
    "Run `helm template . --debug` for the other half. The Go template tester on this site renders a single template against values, which covers the common case of one file being wrong.",
  ));

  return findings;
};
