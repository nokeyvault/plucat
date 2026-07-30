// The two Terraform JSON documents: state, and the output of
// `terraform show -json`.
//
// These two pages are the strongest argument on this site for a tool that makes
// no network call at all, because both documents contain every secret the
// configuration touches, in plaintext:
//
//   - State stores the resolved value of every attribute. `sensitive = true`
//     controls what Terraform PRINTS and has no effect on what it writes.
//   - `terraform show -json` does not redact either. The human-readable plan
//     prints `(sensitive value)`; the JSON carries the value and a separate
//     boolean saying it was meant to be hidden.
//
// So both analyzers report secrets by attribute path and never by value, and
// neither ever puts an attribute value into a finding.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const badJson = (e: unknown, what: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: `Not valid JSON`,
    detail: `${
      e instanceof Error ? e.message : String(e)
    }. ${what} is JSON, so a copied-and-truncated paste is the usual cause.`,
  },
  findings: [],
});

const SECRET_KEY =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|certificate_body|cert_pem)/i;

/** A value worth calling a secret: a non-empty string that is not a placeholder. */
const looksSet = (v: unknown): boolean =>
  typeof v === "string" && v.trim() !== "" && !/^(<[^>]*>|changeme|xxx+|\*+)$/i.test(v);

/**
 * Every attribute path under an object whose leaf key looks like a credential
 * and whose value is set. Paths only: the values are deliberately dropped here
 * rather than filtered out later, so there is no route by which one reaches a
 * finding.
 */
const secretPaths = (value: unknown, prefix = ""): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => secretPaths(v, `${prefix}[${i}]`));
  }
  if (value === null || typeof value !== "object") return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix === "" ? k : `${prefix}.${k}`;
    if (SECRET_KEY.test(k) && looksSet(v)) out.push(path);
    else out.push(...secretPaths(v, path));
  }
  return out;
};

// ---------------------------------------------------------------------------
// 1. State file viewer
// ---------------------------------------------------------------------------

interface StateInstance {
  attributes?: Record<string, unknown>;
  index_key?: unknown;
  status?: string;
  deposed?: string;
  tainted?: boolean;
  schema_version?: number;
}

interface StateResource {
  module?: string;
  mode?: string;
  type?: string;
  name?: string;
  provider?: string;
  instances?: StateInstance[];
}

export const viewState = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "read",
      "Paste a terraform.tfstate. Nothing leaves your browser, which is the point of doing it here.",
    );
  }

  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(src) as Record<string, unknown>;
  } catch (e) {
    return badJson(e, "State");
  }

  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return {
      verdict: {
        ok: false,
        title: "Not a state file",
        detail: "A state file is a JSON object with version, serial and resources.",
      },
      findings: [],
    };
  }

  const version = doc.version;
  const resources = Array.isArray(doc.resources) ? (doc.resources as StateResource[]) : [];

  if (version === undefined && !Array.isArray(doc.resources)) {
    return {
      verdict: {
        ok: false,
        title: "This JSON is not a state file",
        detail:
          "There is no version and no resources array. If this came from terraform show -json, that is a plan or a state SNAPSHOT in a different shape, and the plan viewer reads it.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  let instanceCount = 0;
  let managed = 0;
  const allSecrets: { address: string; paths: string[] }[] = [];

  for (const r of resources) {
    const modulePrefix = r.module === undefined || r.module === "" ? "" : `${r.module}.`;
    const isData = r.mode === "data";
    const address = `${modulePrefix}${isData ? "data." : ""}${r.type ?? "?"}.${r.name ?? "?"}`;
    const instances = Array.isArray(r.instances) ? r.instances : [];
    instanceCount += instances.length;
    if (!isData) managed += instances.length;

    rows.push(
      `${address.padEnd(52)} ${String(instances.length).padStart(3)} instance${
        instances.length === 1 ? " " : "s"
      }  ${isData ? "data" : "managed"}`,
    );

    const paths: string[] = [];
    for (const [i, inst] of instances.entries()) {
      const label = instances.length === 1 ? "" : `[${JSON.stringify(inst.index_key ?? i)}]`;
      paths.push(...secretPaths(inst.attributes ?? {}).map((p) => `${label}${p}`));

      if (inst.tainted === true) {
        add({
          id: "TF_STATE_TAINTED",
          severity: "high",
          lens: "reliability",
          title: `${address}${label} is marked tainted`,
          resource: address,
          detail:
            "A tainted instance is destroyed and recreated on the next apply, with no change to the configuration to explain why. It gets marked when a provisioner fails, and it stays marked until somebody clears it.",
          fix: `Run terraform untaint '${address}${label}' if the resource is actually fine, or let the next apply replace it deliberately.`,
        });
      }

      if (inst.deposed !== undefined) {
        add({
          id: "TF_STATE_DEPOSED",
          severity: "high",
          lens: "cost",
          title: `${address}${label} has a deposed object left behind`,
          resource: address,
          detail:
            "A deposed object is the old instance from a create_before_destroy replacement whose destroy step did not finish. It still exists in the cloud and is still being billed, and Terraform will try to destroy it again on the next apply.",
          fix: "Run apply again to let Terraform finish the destroy. If it keeps failing, find out why the delete is refused before removing it from state, or the object is orphaned and billed forever.",
        });
      }
    }

    if (paths.length > 0) allSecrets.push({ address, paths });
  }

  // --- the headline: what is in here in plaintext ---------------------------

  if (allSecrets.length > 0) {
    const total = allSecrets.reduce((n, s) => n + s.paths.length, 0);
    add({
      id: "TF_STATE_PLAINTEXT_SECRETS",
      severity: "critical",
      lens: "security",
      title: `${total} attribute${total === 1 ? "" : "s"} across ${
        allSecrets.length
      } resource${allSecrets.length === 1 ? "" : "s"} hold what looks like a credential, in plaintext`,
      resource: allSecrets.map((s) => s.address).join(", ").slice(0, 120),
      detail:
        "State records the resolved value of every attribute. Marking a variable or an output sensitive changes what Terraform prints and nothing about what it writes here, so read access to this file is read access to all of these values.",
      fix:
        "Treat read access to state as equivalent to read access to these secrets: encrypt the backend at rest, restrict the bucket or the workspace, and rotate anything that has been in a state file kept somewhere less protected than the secrets themselves.",
      evidence: allSecrets
        .slice(0, 6)
        .map((s) => `${s.address}: ${s.paths.slice(0, 4).join(", ")}`)
        .join("\n"),
    });
  }

  // --- format and lineage --------------------------------------------------

  if (typeof version === "number" && version < 4) {
    add({
      id: "TF_STATE_OLD_FORMAT",
      severity: "high",
      lens: "validity",
      title: `State format version ${version}, and the current format is 4`,
      resource: "version",
      detail:
        "Terraform upgrades the format on write and refuses to read a format newer than it knows. Version 3 and below come from 0.11 or earlier, and the upgrade is one-way.",
      fix:
        "Upgrade through the intermediate Terraform versions in order rather than jumping, and take a copy of the file first, because there is no downgrade.",
    });
  }

  const tfVersion = typeof doc.terraform_version === "string" ? doc.terraform_version : undefined;
  if (tfVersion !== undefined) {
    add({
      id: "TF_STATE_WRITTEN_BY",
      severity: "info",
      lens: "reliability",
      title: `Last written by Terraform ${tfVersion}`,
      resource: "terraform_version",
      detail:
        "Terraform refuses to operate on state written by a NEWER version than itself. So once one person runs a newer binary, everybody else is blocked until they upgrade too, and the error names the version rather than the person.",
      fix:
        "Pin the version everyone uses, with required_version and a .terraform-version or a container image, so this cannot happen by accident.",
    });
  }

  if (typeof doc.serial === "number") {
    add({
      id: "TF_STATE_SERIAL",
      severity: "info",
      lens: "reliability",
      title: `Serial ${doc.serial}, lineage ${
        typeof doc.lineage === "string" ? doc.lineage.slice(0, 8) : "(none)"
      }`,
      resource: "serial",
      detail:
        "The serial increments on every write and the lineage identifies this state's history. Restoring an older copy sets the serial backwards, and a backend that tracks it will refuse the write. A state from terraform state push with a different lineage is rejected outright unless forced.",
      fix:
        "When restoring a backup, use terraform state push rather than copying the file into place, so the serial and lineage are handled.",
    });
  }

  if (instanceCount > 500) {
    add({
      id: "TF_STATE_LARGE",
      severity: "medium",
      lens: "cost",
      title: `${instanceCount} instances in one state file`,
      resource: "resources",
      detail:
        "Every plan reads and refreshes all of it, so plan time grows with the file rather than with the change. Past a few hundred instances a one-line change takes minutes, and the blast radius of a bad apply is the whole file.",
      fix:
        "Split by lifecycle into separate states and join them with terraform_remote_state or data sources, rather than splitting by team.",
    });
  }

  if (resources.length === 0) {
    add({
      id: "TF_STATE_EMPTY",
      severity: "info",
      lens: "validity",
      title: "The resources array is empty",
      resource: "resources",
      detail:
        "This is a valid, initialised state that manages nothing. It is what you get after a destroy, and also what you get if terraform init pointed at the wrong key and created a fresh one, which is the case worth ruling out.",
      fix:
        "If you expected resources here, check the backend key and the workspace before applying anything.",
    });
  }

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title: `${resources.length} resource${resources.length === 1 ? "" : "s"}, ${instanceCount} instance${
        instanceCount === 1 ? "" : "s"
      }, ${managed} managed`,
      detail:
        allSecrets.length > 0
          ? "This file holds credentials in plaintext. It was read in your browser and nothing was uploaded."
          : "Nothing here was uploaded anywhere. The instance count, not the resource count, is what plan time tracks.",
    },
    findings,
    formatted:
      rows.length === 0 ? undefined : `address${" ".repeat(45)} instances  mode\n${rows.join("\n")}`,
    formattedLabel: "Resources in state",
    formattedNote:
      "Attribute values are deliberately not shown. Where a credential was found, only its path is reported.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Plan JSON viewer
// ---------------------------------------------------------------------------

interface Change {
  actions?: string[];
  before?: unknown;
  after?: unknown;
  after_unknown?: unknown;
  before_sensitive?: unknown;
  after_sensitive?: unknown;
  replace_paths?: unknown[];
}

interface ResourceChange {
  address?: string;
  type?: string;
  name?: string;
  module_address?: string;
  action_reason?: string;
  change?: Change;
}

const ACTION_LABEL: Record<string, string> = {
  "no-op": "no change",
  create: "create",
  read: "read",
  update: "update in place",
  delete: "destroy",
  "create,delete": "replace, new one first",
  "delete,create": "replace, destroy first",
};

/** Every path under `*_sensitive` whose leaf is `true`. */
const sensitivePaths = (value: unknown, prefix = ""): string[] => {
  if (value === true) return prefix === "" ? ["(whole object)"] : [prefix];
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => sensitivePaths(v, `${prefix}[${i}]`));
  }
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    sensitivePaths(v, prefix === "" ? k : `${prefix}.${k}`),
  );
};

export const viewPlanJson = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "read",
      "Paste the output of terraform show -json plan.tfplan. Nothing leaves your browser, which matters because this document is not redacted.",
    );
  }

  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(src) as Record<string, unknown>;
  } catch (e) {
    return badJson(e, "Plan JSON");
  }

  const changes = Array.isArray(doc.resource_changes)
    ? (doc.resource_changes as ResourceChange[])
    : undefined;

  if (changes === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No resource_changes in this document",
        detail:
          "terraform show -json on a saved plan produces an object with resource_changes. Running it with no plan file gives you state instead, which the state viewer reads.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  const counts = new Map<string, number>();
  const destroys: string[] = [];
  const replaces: { address: string; because: string[]; reason?: string }[] = [];
  const unknowns: string[] = [];
  const sensitive: { address: string; paths: string[] }[] = [];

  for (const rc of changes) {
    const address = rc.address ?? `${rc.type ?? "?"}.${rc.name ?? "?"}`;
    const actions = rc.change?.actions ?? [];
    const key = actions.join(",");
    if (key === "no-op") continue;

    counts.set(key, (counts.get(key) ?? 0) + 1);
    rows.push(`${(ACTION_LABEL[key] ?? key).padEnd(24)} ${address}`);

    if (actions.includes("delete") && !actions.includes("create")) destroys.push(address);

    if (actions.includes("create") && actions.includes("delete")) {
      const paths = (rc.change?.replace_paths ?? []).map((p) =>
        Array.isArray(p) ? p.join(".") : String(p),
      );
      replaces.push({ address, because: paths, reason: rc.action_reason });
    }

    const unknownPaths = sensitivePaths(rc.change?.after_unknown);
    if (unknownPaths.length > 0) unknowns.push(address);

    const sensitivePathList = [
      ...new Set([
        ...sensitivePaths(rc.change?.before_sensitive),
        ...sensitivePaths(rc.change?.after_sensitive),
      ]),
    ];
    if (sensitivePathList.length > 0) sensitive.push({ address, paths: sensitivePathList });
  }

  // --- the security point, which is the reason to read this in a browser ----

  if (sensitive.length > 0) {
    const total = sensitive.reduce((n, s) => n + s.paths.length, 0);
    add({
      id: "TF_PLAN_SENSITIVE_NOT_REDACTED",
      severity: "critical",
      lens: "security",
      title: `${total} attribute${
        total === 1 ? "" : "s"
      } marked sensitive, and this JSON contains their values`,
      resource: sensitive.map((s) => s.address).join(", ").slice(0, 120),
      detail:
        "The human-readable plan prints (sensitive value). The JSON does not: it carries the real value under before or after, and records the fact that it is sensitive as a separate boolean alongside. So a plan JSON pasted into a chat, attached to a ticket, or archived as a CI artifact leaks everything the plan touched.",
      fix:
        "Treat plan JSON as a credential. Do not archive it as a build artifact, do not attach it to tickets, and if one has been shared, rotate what it contained.",
      evidence: sensitive
        .slice(0, 6)
        .map((s) => `${s.address}: ${s.paths.slice(0, 4).join(", ")}`)
        .join("\n"),
    });
  }

  // --- destroys and replacements -------------------------------------------

  if (destroys.length > 0) {
    add({
      id: "TF_PLAN_DESTROY",
      severity: "high",
      lens: "reliability",
      title: `${destroys.length} resource${destroys.length === 1 ? "" : "s"} will be destroyed`,
      resource: destroys.join(", ").slice(0, 120),
      detail:
        "A destroy is not reversible by re-running apply. If any of these hold data, that data goes with them, and prevent_destroy is the only thing that stops an accidental one.",
      fix:
        "Check each against what you intended to change. Add lifecycle { prevent_destroy = true } to anything holding data you cannot recreate.",
      evidence: destroys.slice(0, 10).join("\n"),
    });
  }

  for (const r of replaces) {
    add({
      id: r.because.length > 0 ? "TF_PLAN_REPLACE_BECAUSE" : "TF_PLAN_REPLACE",
      severity: "high",
      lens: "reliability",
      title:
        r.because.length > 0
          ? `${r.address} is replaced because ${r.because.join(", ")} changed`
          : `${r.address} is replaced, and the plan does not say which attribute forces it`,
      resource: r.address,
      detail:
        r.because.length > 0
          ? "The attributes named here are the ones the provider cannot change in place. Replacing means a destroy and a create, so anything that depended on this resource's id changes too."
          : `The plan records the replacement${
              r.reason === undefined ? "" : ` with reason ${r.reason}`
            } but no replace_paths, which happens when it was forced from outside the diff, for example by -replace or by a tainted object.`,
      fix:
        r.because.length > 0
          ? "If the change is not worth a replacement, revert that attribute. If the resource must survive, check whether the provider offers an in-place alternative before applying."
          : "Check for a -replace flag in how the plan was produced, and for a tainted instance in state.",
    });
  }

  // --- drift, which is a separate section people miss -----------------------

  const drift = Array.isArray(doc.resource_drift) ? (doc.resource_drift as ResourceChange[]) : [];
  if (drift.length > 0) {
    add({
      id: "TF_PLAN_DRIFT",
      severity: "medium",
      lens: "reliability",
      title: `${drift.length} resource${
        drift.length === 1 ? " has" : "s have"
      } changed outside Terraform`,
      resource: drift
        .map((d) => d.address ?? "?")
        .join(", ")
        .slice(0, 120),
      detail:
        "This is the resource_drift section, which records what refresh found different from state. It is reported separately from the planned changes, so a plan can show no changes and still list drift, and the drift is silently corrected on the next apply.",
      fix:
        "Find out who or what changed these. If a console change was deliberate, bring it into the configuration; if a controller owns the field, use lifecycle { ignore_changes = [...] } so it stops appearing.",
      evidence: drift.map((d) => d.address ?? "?").slice(0, 10).join("\n"),
    });
  }

  if (unknowns.length > 0) {
    add({
      id: "TF_PLAN_UNKNOWN_AFTER_APPLY",
      severity: "info",
      lens: "reliability",
      title: `${unknowns.length} resource${
        unknowns.length === 1 ? " has" : "s have"
      } values not known until apply`,
      resource: unknowns.join(", ").slice(0, 120),
      detail:
        "Anything under after_unknown is decided by the provider at apply time. Where such a value feeds another resource's argument, that argument cannot be planned either, which is why a plan sometimes cannot tell you whether a downstream resource will be replaced.",
      fix:
        "Nothing to change. It is worth knowing when a plan says it will update in place and the apply turns out to replace something downstream.",
    });
  }

  if (rows.length === 0) {
    add({
      id: "TF_PLAN_NO_CHANGES",
      severity: "info",
      lens: "validity",
      title: "No changes in this plan",
      resource: "resource_changes",
      detail:
        drift.length > 0
          ? "Every resource_changes entry is a no-op. There is drift recorded separately, which will be corrected on apply without appearing as a planned change."
          : "Every resource_changes entry is a no-op, so state matches the configuration and matches reality as far as refresh could see.",
      fix: "Nothing to do.",
    });
  }

  const summary = [...counts.entries()]
    .map(([k, n]) => `${n} to ${ACTION_LABEL[k] ?? k}`)
    .join(", ");

  return {
    verdict: {
      ok: destroys.length === 0 && replaces.length === 0 && sensitive.length === 0,
      title: rows.length === 0 ? "No changes" : summary,
      detail:
        sensitive.length > 0
          ? "This document is not redacted. It was read in your browser and nothing was uploaded."
          : "Read the replacements first. A replace is a destroy and a create, and the attribute forcing it is named where the provider reports one.",
    },
    findings,
    formatted: rows.length === 0 ? undefined : `action${" ".repeat(19)} address\n${rows.join("\n")}`,
    formattedLabel: "Planned changes",
    formattedNote:
      "Attribute values are deliberately not shown, because a plan JSON carries sensitive values unredacted.",
    formattedApply: false,
  };
};
