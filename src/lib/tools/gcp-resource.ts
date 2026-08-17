// GCP resource names, in all four forms they arrive in.
//
// Google identifies a resource four different ways and every one of them shows
// up in something you will paste: a relative resource name in an IAM policy, a
// full resource name with a service host in an audit log, a self link in an API
// response, and a service account email that encodes a project in a fifth way
// again. They are not interchangeable, and two distinctions cost real time:
//
//   **A project ID and a project NUMBER are both valid in a resource name and
//   are not the same string.** `projects/my-app-prod` and `projects/764086051850`
//   can name the same project, and some APIs accept only one. Audit logs and
//   IAM bindings return numbers, most documentation shows IDs, and the default
//   Compute service account is built from the NUMBER while the App Engine one
//   is built from the ID. That is the single most confusing corner of GCP
//   naming and it has no error message.
//
//   **A zone is not a region.** `us-central1-a` is a zone inside the region
//   `us-central1`. A resource name with a region where a zone belongs resolves
//   to nothing, and the error names the resource rather than the location.
//
// Nothing here calls Google. It reads the name and says what it is, which is a
// different question from whether the resource exists.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export type NameForm =
  | "relative"
  | "full"
  | "selfLink"
  | "serviceAccount"
  | "bigquery"
  | "bucket"
  | "unknown";

export interface ParsedGcpName {
  form: NameForm;
  /** collection/id pairs in order, e.g. [["projects","p"],["zones","z"]]. */
  segments: Array<[string, string]>;
  /** The service host, from a full resource name or a self link. */
  service?: string;
  /** The project as written, whichever of ID or number it was. */
  project?: string;
  /** True when the project segment is all digits, which makes it a NUMBER. */
  projectIsNumber?: boolean;
  location?: string;
  /** "zone", "region", "global", "multi-region" or undefined. */
  locationKind?: string;
  /** The last collection and id, which is the resource itself. */
  collection?: string;
  id?: string;
  raw: string;
}

/** Multi-region and dual-region location names, which are neither zone nor region. */
export const MULTI_REGIONS = new Set(["us", "eu", "asia", "global", "nam4", "eur4", "nam-eur-asia1"]);

/** Default service accounts, and which of ID or number each one is built from. */
export const DEFAULT_SERVICE_ACCOUNTS: Array<{ suffix: string; label: string; usesNumber: boolean }> = [
  { suffix: "-compute@developer.gserviceaccount.com", label: "the default Compute Engine service account", usesNumber: true },
  { suffix: "@cloudservices.gserviceaccount.com", label: "the Google APIs service agent", usesNumber: true },
  { suffix: "@appspot.gserviceaccount.com", label: "the default App Engine service account", usesNumber: false },
  { suffix: "@cloudbuild.gserviceaccount.com", label: "the Cloud Build service account", usesNumber: true },
];

const ZONE = /^([a-z]+-[a-z]+\d+)-([a-z])$/;
const REGION = /^[a-z]+-[a-z]+\d+$/;

/** Zone, region, multi-region or global, from the shape of the string alone. */
export const locationKind = (value: string): string | undefined => {
  if (value === "global") return "global";
  if (MULTI_REGIONS.has(value)) return "multi-region";
  if (ZONE.test(value)) return "zone";
  if (REGION.test(value)) return "region";
  return undefined;
};

/**
 * Split a path into collection/id pairs.
 *
 * Google's relative resource names alternate: a plural collection then an id,
 * repeated. A trailing collection with no id is a COLLECTION reference rather
 * than a malformed name, which is legal and means "all of them", so it is kept
 * with an empty id rather than dropped.
 */
export const pairs = (path: string): Array<[string, string]> => {
  const parts = path.split("/").filter((p) => p !== "");
  const out: Array<[string, string]> = [];
  for (let i = 0; i < parts.length; i += 2) {
    out.push([parts[i], parts[i + 1] ?? ""]);
  }
  return out;
};

export const parseGcpName = (raw: string): ParsedGcpName => {
  const value = raw.trim();
  const base: ParsedGcpName = { form: "unknown", segments: [], raw: value };
  if (value === "") return base;

  // A service account email, which encodes a project and nothing else.
  if (/^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(value)) {
    const local = value.slice(0, value.indexOf("@"));
    const domain = value.slice(value.indexOf("@") + 1);
    // Where the project lives depends on the domain, and the two conventions
    // disagree about which identifier they use.
    //
    // A user-managed account carries the project ID in the DOMAIN:
    //   app@my-project.iam.gserviceaccount.com
    // The default Compute account carries the project NUMBER in the LOCAL part,
    // with a -compute suffix:
    //   764086051850-compute@developer.gserviceaccount.com
    // Reading the whole local part as the project would give
    // "764086051850-compute", which is neither an ID nor a number and matches
    // nothing you could look up.
    const managed = domain.endsWith(".iam.gserviceaccount.com");
    const numberPrefix = /^(\d+)-/.exec(local);
    const project = managed
      ? domain.slice(0, -".iam.gserviceaccount.com".length)
      : numberPrefix !== null ? numberPrefix[1] : local;
    return {
      ...base,
      form: "serviceAccount",
      project,
      projectIsNumber: /^\d+$/.test(project),
      id: local,
      collection: "serviceAccounts",
    };
  }

  // BigQuery, the one that uses a colon and a dot instead of slashes.
  if (/^[a-z0-9][a-z0-9-]*:[A-Za-z0-9_]+(\.[A-Za-z0-9_$]+)?$/.test(value)) {
    const [project, rest] = value.split(":");
    const [dataset, table] = rest.split(".");
    return {
      ...base,
      form: "bigquery",
      project,
      projectIsNumber: /^\d+$/.test(project),
      segments: table === undefined
        ? [["projects", project], ["datasets", dataset]]
        : [["projects", project], ["datasets", dataset], ["tables", table]],
      collection: table === undefined ? "datasets" : "tables",
      id: table ?? dataset,
    };
  }

  // A Cloud Storage bucket URI, which carries no project at all.
  if (/^gs:\/\//.test(value)) {
    const rest = value.slice(5);
    const bucket = rest.split("/")[0];
    return {
      ...base,
      form: "bucket",
      segments: [["buckets", bucket]],
      collection: "buckets",
      id: bucket,
    };
  }

  // Everything from here is a slash-separated path, so anything without a slash
  // or with whitespace in it is not one. Without this the fallback swallowed any
  // string at all and reported it as a relative resource name with a single
  // segment, which is a confident answer to a question nobody asked.
  if (!value.includes("/") || /\s/.test(value)) return base;

  let form: NameForm = "relative";
  let service: string | undefined;
  let path = value;

  if (value.startsWith("//")) {
    form = "full";
    const rest = value.slice(2);
    const slash = rest.indexOf("/");
    service = slash === -1 ? rest : rest.slice(0, slash);
    path = slash === -1 ? "" : rest.slice(slash + 1);
  } else if (/^https?:\/\//.test(value)) {
    form = "selfLink";
    try {
      const url = new URL(value);
      service = url.host;
      // A self link carries the API and version before the resource path:
      // /compute/v1/projects/... . Everything up to the first "projects" is
      // API routing rather than part of the name.
      const parts = url.pathname.split("/").filter(Boolean);
      const start = parts.findIndex((p) => p === "projects" || p === "organizations" || p === "folders");
      path = start === -1 ? parts.join("/") : parts.slice(start).join("/");
    } catch {
      return base;
    }
  }

  const segments = pairs(path);
  if (segments.length === 0) return { ...base, form, service };

  const projectPair = segments.find(([c]) => c === "projects");
  const locationPair = segments.find(([c]) => c === "zones" || c === "regions" || c === "locations");
  const last = segments[segments.length - 1];

  return {
    form,
    segments,
    service,
    project: projectPair?.[1],
    projectIsNumber: projectPair === undefined ? undefined : /^\d+$/.test(projectPair[1]),
    location: locationPair?.[1],
    locationKind: locationPair === undefined ? undefined : locationKind(locationPair[1]),
    collection: last[0],
    id: last[1] === "" ? undefined : last[1],
    raw: value,
  };
};

const FORM_LABEL: Record<NameForm, string> = {
  relative: "a relative resource name",
  full: "a full resource name",
  selfLink: "a self link",
  serviceAccount: "a service account email",
  bigquery: "a BigQuery reference",
  bucket: "a Cloud Storage URI",
  unknown: "not a shape this recognises",
};

export function parseGcpResourceName(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to parse", detail: "Paste a resource name: projects/p/zones/z/instances/i, //compute.googleapis.com/..., a self link, or a service account email." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let parsedCount = 0;
  let last: ParsedGcpName | undefined;

  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;

    const parsed = parseGcpName(line);
    last = parsed;

    if (parsed.form === "unknown") {
      findings.push(f(
        "GCPNAME-UNRECOGNISED", "high", "validity",
        `"${line.slice(0, 60)}" is not a resource name shape this recognises`,
        line.slice(0, 60),
        "The four shapes are a relative name (projects/p/zones/z/instances/i), a full name (//service.googleapis.com/ plus a relative name), a self link (an https URL from an API response) and a service account email. BigQuery references and gs:// URIs are handled too, because they are the two that do not follow the pattern at all.",
        "Check the string is complete: a truncated name usually ends mid-segment and looks like this.",
        `line ${index + 1}`,
      ));
      continue;
    }
    parsedCount += 1;

    // --- THE distinction: project ID against project number -----------------------
    if (parsed.projectIsNumber === true) {
      findings.push(f(
        "GCPNAME-PROJECT-NUMBER", "info", "validity",
        `The project is given as a NUMBER, ${parsed.project}, not an ID`,
        parsed.project ?? "",
        "Both are valid and they are not the same string. IAM policies and audit logs return numbers; almost all documentation shows IDs; and some APIs accept only one of the two. A number in a place expecting an ID fails with a not-found rather than a validation error, because the string is a legal project identifier and simply does not match.",
        "gcloud projects describe PROJECT_NUMBER prints the ID, and gcloud projects list shows both. Store whichever one your tooling needs rather than converting at each call site.",
        `line ${index + 1}`,
      ));
    }

    // --- zone against region ---------------------------------------------------------
    if (parsed.location !== undefined) {
      const collection = parsed.segments.find(([c]) => c === "zones" || c === "regions")?.[0];
      if (collection === "zones" && parsed.locationKind === "region") {
        findings.push(f(
          "GCPNAME-REGION-IN-ZONE", "critical", "validity",
          `zones/${parsed.location} names a region, not a zone`,
          parsed.location,
          "A zone is a region plus a letter: us-central1-a is a zone inside us-central1. A region where a zone belongs resolves to nothing, and the error names the resource rather than the location, so it reads as the instance not existing.",
          `Use a zone: ${parsed.location}-a, ${parsed.location}-b or ${parsed.location}-c, depending on where the resource actually is.`,
          `line ${index + 1}`,
        ));
      }
      if (collection === "regions" && parsed.locationKind === "zone") {
        findings.push(f(
          "GCPNAME-ZONE-IN-REGION", "critical", "validity",
          `regions/${parsed.location} names a zone, not a region`,
          parsed.location,
          "The trailing letter makes it a zone. A regional resource cannot live in one, and the request fails as though the resource were missing.",
          `Use ${parsed.location.replace(/-[a-z]$/, "")}.`,
          `line ${index + 1}`,
        ));
      }
      if (parsed.locationKind === undefined) {
        findings.push(f(
          "GCPNAME-UNKNOWN-LOCATION", "medium", "validity",
          `"${parsed.location}" is not a zone, a region or a multi-region`,
          parsed.location,
          "A region is two words and a digit, us-central1 or europe-west4. A zone adds a letter. A multi-region is one of a short list: us, eu, asia. Anything else is a typo or a location name from another cloud.",
          "Check it against gcloud compute zones list or gcloud compute regions list.",
          `line ${index + 1}`,
        ));
      }
    }

    // --- service accounts and their two conventions ------------------------------------
    if (parsed.form === "serviceAccount") {
      const known = DEFAULT_SERVICE_ACCOUNTS.find((sa) => parsed.raw.endsWith(sa.suffix));
      if (known !== undefined) {
        findings.push(f(
          "GCPNAME-DEFAULT-SA", "medium", "security",
          `This is ${known.label}, built from the project ${known.usesNumber ? "NUMBER" : "ID"}`,
          parsed.raw,
          `Default service accounts carry broad permissions: the Compute Engine one is granted Editor on the project unless that was disabled, which means anything running as it can change almost everything. It is also why the two default accounts look inconsistent: the Compute one uses the project number and the App Engine one uses the project ID.`,
          "Create a dedicated service account per workload with only the roles it needs, and disable the automatic Editor grant on the default accounts. A workload running as a default account is a workload with more access than anyone chose.",
          `line ${index + 1}`,
        ));
      } else if (!parsed.raw.includes(".iam.gserviceaccount.com")) {
        findings.push(f(
          "GCPNAME-SA-DOMAIN", "medium", "validity",
          "A user-managed service account address ends in .iam.gserviceaccount.com",
          parsed.raw,
          "The plain gserviceaccount.com domain belongs to Google-managed accounts and service agents. An address on it that is not one of those is usually a typo, and the binding it appears in grants nothing.",
          "Write it as NAME@PROJECT_ID.iam.gserviceaccount.com. The project part is the ID, not the number, for accounts you created.",
          `line ${index + 1}`,
        ));
      }
    }

    if (parsed.form === "bucket") {
      findings.push(f(
        "GCPNAME-BUCKET-GLOBAL", "info", "validity",
        `Bucket names carry no project and are globally unique`,
        parsed.id ?? "",
        "A Cloud Storage bucket name is unique across all of Google Cloud, not within a project, which is why it is the one resource whose name says nothing about who owns it. It is also a DNS name, so it is lowercase, 3 to 63 characters, and cannot look like an IP address.",
        "A bucket name that is taken is usually taken by somebody else. Prefix with your organisation rather than hunting for a free short name.",
        `line ${index + 1}`,
      ));
    }

    const shown = parsed.segments.length > 0
      ? parsed.segments.map(([c, i]) => `${c}/${i}`).join("  ")
      : parsed.raw;
    rows.push(`  ${FORM_LABEL[parsed.form].padEnd(28)} ${shown}`);
  }

  if (parsedCount === 0) {
    return {
      verdict: { ok: false, title: "Nothing recognised", detail: "Paste a relative resource name, a full resource name, a self link, or a service account email." },
      findings,
    };
  }

  // The breakdown is shown only for a SINGLE name. With several pasted, a block
  // describing one of them sits under a table describing all of them and reads
  // as a summary of the lot, which is the kind of quietly wrong output that is
  // worse than no output.
  const one = parsedCount === 1 ? last : undefined;
  const panel = [
    ...rows,
    ...(one !== undefined ? [""] : []),
    ...(one !== undefined && one.form !== "unknown"
      ? [
        `  Form        ${FORM_LABEL[one.form]}`,
        `  Service     ${one.service ?? "(not carried by this form)"}`,
        `  Project     ${one.project ?? "(none)"}${one.projectIsNumber === true ? "   a NUMBER, not an ID" : one.project !== undefined ? "   an ID" : ""}`,
        `  Location    ${one.location ?? "(none)"}${one.locationKind !== undefined ? `   a ${one.locationKind}` : ""}`,
        `  Collection  ${one.collection ?? "(none)"}`,
        `  Resource    ${one.id ?? "(a collection, no id)"}`,
      ]
      : []),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} name${criticals === 1 ? "" : "s"} that will not resolve`
        : `${parsedCount} name${parsedCount === 1 ? "" : "s"} read`,
      detail: "This reads the shape of the name. Whether the resource exists, and whether you may see it, are questions for the API.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Parsed",
  };
}
