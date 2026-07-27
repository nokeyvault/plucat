// .env to ConfigMap and Secret.
//
// The conversion itself is trivial and every result for this search does it.
// What none of them do is the part that actually costs people an afternoon:
//
//  - `envFrom` silently drops any key that is not a valid shell identifier.
//    Not an error, not a rejected manifest: the key is skipped, an
//    InvalidVariableNames event is written to the pod, and the application
//    starts with the variable simply absent. A key with a dot or a dash in it
//    is the usual cause, and dots are extremely common in .env files that
//    came from a Spring or a Symfony application.
//  - ConfigMap values must be strings. `PORT=8080` emitted unquoted becomes a
//    YAML integer and the API server rejects the object with `cannot
//    unmarshal number into Go struct field ... of type string`. So does
//    `DEBUG=true`, and so does anything YAML reads as a boolean, which
//    includes `no`, `off` and `y`.
//  - Kubernetes expands `$(OTHER_VAR)` inside env values. A password
//    containing that sequence is rewritten before the container sees it.
//
// On the Secret half: the values are written to `stringData`, not base64 into
// `data`. Base64 would be worse, not better. It reads as protection, it is
// not, and this project has already decided once that the Secret decoder does
// not encode for exactly that reason. `stringData` at least looks like what it
// is, which is your credentials in a file. The output says so, loudly, and
// names what to use instead.

import type { AnalysisResult, Finding, Severity } from "./findings";

export interface EnvEntry {
  key: string;
  value: string;
  line: number;
  /** Was the value written in quotes in the source. */
  quoted: boolean;
}

// --- parsing ---------------------------------------------------------------

/**
 * Read a .env file the way dotenv does, which is not the way a shell does.
 * The differences that matter: `export` is tolerated and dropped, surrounding
 * quotes are stripped, escape sequences are only interpreted inside double
 * quotes, and an unquoted `#` starts a comment where a quoted one does not.
 */
export const parseEnvFile = (
  src: string,
): { entries: EnvEntry[]; bad: Array<{ line: number; text: string; reason: string }> } => {
  const entries: EnvEntry[] = [];
  const bad: Array<{ line: number; text: string; reason: string }> = [];
  const lines = src.replace(/\r\n/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const withoutExport = trimmed.replace(/^export\s+/, "");
    const eq = withoutExport.indexOf("=");

    if (eq === -1) {
      bad.push({
        line: i + 1,
        text: trimmed,
        reason: "No `=` on this line, so there is no key and no value.",
      });
      continue;
    }

    const key = withoutExport.slice(0, eq).trim();
    let rest = withoutExport.slice(eq + 1);

    if (key === "") {
      bad.push({ line: i + 1, text: trimmed, reason: "The key is empty." });
      continue;
    }

    // Leading whitespace before the value is not part of it. Trailing is,
    // for an unquoted value, only up to the comment.
    rest = rest.replace(/^[ \t]+/, "");

    let value: string;
    let quoted = false;
    const startLine = i + 1;

    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0];
      quoted = true;
      let body = rest.slice(1);
      let closed = false;

      // A quoted value may run over several lines, which is how multi-line
      // certificates and private keys end up in a .env file.
      for (;;) {
        const end = findClosing(body, quote);
        if (end !== -1) {
          body = body.slice(0, end);
          closed = true;
          break;
        }
        i += 1;
        if (i >= lines.length) break;
        body += `\n${lines[i]}`;
      }

      if (!closed) {
        bad.push({
          line: startLine,
          text: trimmed,
          reason: `The ${quote === '"' ? "double" : "single"} quote is never closed.`,
        });
        continue;
      }

      // Escapes are a double-quote feature only. Inside single quotes a
      // backslash is a backslash, which is why Windows paths belong there.
      value =
        quote === '"'
          ? body
              .replace(/\\n/g, "\n")
              .replace(/\\r/g, "\r")
              .replace(/\\t/g, "\t")
              .replace(/\\"/g, '"')
              .replace(/\\\\/g, "\\")
          : body;
    } else {
      // Unquoted: strip an inline comment, then trailing whitespace.
      const hash = rest.search(/(^|\s)#/);
      value = (hash === -1 ? rest : rest.slice(0, hash)).replace(/[ \t]+$/, "");
    }

    entries.push({ key, value, line: startLine, quoted });
  }

  return { entries, bad };
};

/** Index of the closing quote, skipping ones that are escaped. */
const findClosing = (body: string, quote: string): number => {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && quote === '"') {
      i += 1;
      continue;
    }
    if (body[i] === quote) return i;
  }
  return -1;
};

// --- key rules -------------------------------------------------------------

/** What a ConfigMap or Secret will accept as a key. */
const VALID_CONFIGMAP_KEY = /^[-._a-zA-Z0-9]+$/;

/**
 * What `envFrom` will accept. Anything else is skipped without failing the
 * pod, which is the whole point of this tool.
 */
const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Values YAML reads as something other than a string. ConfigMap data is
 * `map[string]string`, so any of these unquoted makes the API server reject
 * the object. The output always quotes, so this list drives an explanation
 * rather than a fix.
 */
const YAML_NON_STRING =
  /^(true|false|yes|no|on|off|y|n|null|~|[+-]?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?|0[oOxXbB][0-9a-fA-F]+)$/;

// --- secret classification -------------------------------------------------

interface Signal {
  reason: string;
  severity: Severity;
}

/**
 * Key names that mean the value is a credential. Kept to strong signals: a
 * wrong guess here moves a harmless value into a Secret, which is only
 * clutter, but the reverse is the bad direction so the value patterns below
 * catch what the names miss.
 */
const SECRET_KEY_PATTERNS: Array<{ test: RegExp; reason: string }> = [
  { test: /(^|_)(PASSWORD|PASSWD|PWD)($|_)/i, reason: "the key names a password" },
  { test: /(^|_)SECRET($|_)|SECRET_KEY|CLIENT_SECRET/i, reason: "the key names a secret" },
  { test: /(^|_)(TOKEN|APIKEY|API_KEY|ACCESS_KEY|SECRET_ACCESS_KEY)($|_)/i, reason: "the key names a token or API key" },
  { test: /PRIVATE_KEY|_PEM$|(^|_)CREDENTIALS?($|_)/i, reason: "the key names a private key or credentials" },
  { test: /(^|_)(DSN|DATABASE_URL|DB_URL|CONNECTION_STRING)($|_)/i, reason: "a connection string usually embeds a password" },
  { test: /(^|_)SALT($|_)|(^|_)PASSPHRASE($|_)/i, reason: "the key names a salt or passphrase" },
];

/** Value shapes that are a credential whatever the key is called. */
const SECRET_VALUE_PATTERNS: Array<{ test: RegExp; reason: string; severity: Severity }> = [
  {
    test: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    reason: "the value is a PEM private key",
    severity: "critical",
  },
  {
    test: /^(AKIA|ASIA)[0-9A-Z]{16}$/,
    reason: "the value is an AWS access key id",
    severity: "critical",
  },
  {
    test: /^gh[pousr]_[A-Za-z0-9]{16,}$/,
    reason: "the value is a GitHub token",
    severity: "critical",
  },
  {
    test: /^xox[baprs]-[A-Za-z0-9-]+$/,
    reason: "the value is a Slack token",
    severity: "critical",
  },
  {
    test: /^(postgres|postgresql|mysql|mongodb(\+srv)?|redis|amqp|rediss):\/\/[^\s]*:[^\s]*@/,
    reason: "the value is a connection string with a password in it",
    severity: "critical",
  },
  {
    test: /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./,
    reason: "the value is a JWT",
    severity: "high",
  },
];

const classify = (entry: EnvEntry): Signal | null => {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test.test(entry.value)) {
      return { reason: pattern.reason, severity: pattern.severity };
    }
  }
  for (const pattern of SECRET_KEY_PATTERNS) {
    if (pattern.test.test(entry.key)) {
      // A key called PUBLIC_KEY or a value that is obviously a placeholder is
      // not worth moving. Placeholders are what .env.example files are full of.
      if (/PUBLIC/i.test(entry.key)) return null;
      if (entry.value === "" || /^(changeme|xxx+|your[-_]|<.*>|\$\{.*\})$/i.test(entry.value)) {
        return null;
      }
      return { reason: pattern.reason, severity: "high" };
    }
  }
  return null;
};

// --- YAML emission ---------------------------------------------------------

/**
 * Emit a value as a YAML string. Every value is quoted or written as a block
 * scalar, with no exceptions and no cleverness about which ones "look like"
 * strings already. ConfigMap and Secret data are both map[string]string, so
 * the entire class of "8080 became an integer and the apply failed" is worth
 * removing rather than handling case by case.
 */
const emitValue = (value: string, indent: string): string => {
  if (value === "") return '""';

  if (value.includes("\n")) {
    // `|-` strips the final newline, `|` keeps exactly one. Which one is
    // right depends on whether the source value ended with a newline, and for
    // a PEM key it does and it matters.
    const chomp = value.endsWith("\n") ? "|" : "|-";
    const body = value
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => `${indent}  ${line}`)
      .join("\n");
    return `${chomp}\n${body}`;
  }

  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
};

const buildObject = (
  kind: "ConfigMap" | "Secret",
  name: string,
  entries: EnvEntry[],
): string => {
  const field = kind === "Secret" ? "stringData" : "data";
  const body = entries
    .map((entry) => `  ${entry.key}: ${emitValue(entry.value, "  ")}`)
    .join("\n");

  return [
    "apiVersion: v1",
    `kind: ${kind}`,
    "metadata:",
    `  name: ${name}`,
    kind === "Secret" ? "type: Opaque" : null,
    `${field}:`,
    body,
  ]
    .filter((line) => line !== null)
    .join("\n");
};

// --- entry point -----------------------------------------------------------

/** etcd refuses an object over 1 MiB, and that covers keys, values and metadata. */
const SIZE_LIMIT = 1024 * 1024;

export const convertEnvFile = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a .env file. Credentials are separated into a Secret automatically, and nothing leaves this tab.",
      },
      findings: [],
    };
  }

  const { entries, bad } = parseEnvFile(src);
  const findings: Finding[] = [];

  for (const line of bad) {
    findings.push({
      id: "ENV_UNPARSEABLE_LINE",
      severity: "medium",
      lens: "validity",
      title: `Line ${line.line} is not a KEY=VALUE pair`,
      resource: `line ${line.line}`,
      line: line.line,
      detail: `${line.reason} It was skipped, so whatever it was meant to set is missing from the output.`,
      fix: "Write it as KEY=VALUE, or delete it.",
      evidence: line.text.slice(0, 120),
    });
  }

  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No variables found",
        detail:
          bad.length > 0
            ? "Every line was a comment, blank, or something other than KEY=VALUE."
            : "Every line was a comment or blank.",
      },
      findings,
    };
  }

  // Duplicates. dotenv keeps the last, so anyone reading the file top to
  // bottom reads the wrong value.
  const byKey = new Map<string, EnvEntry[]>();
  for (const entry of entries) {
    byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry]);
  }
  const unique: EnvEntry[] = [];
  for (const [key, group] of byKey) {
    unique.push(group[group.length - 1]);
    if (group.length > 1) {
      findings.push({
        id: "ENV_DUPLICATE_KEY",
        severity: "high",
        lens: "validity",
        title: `${key} is set ${group.length} times`,
        resource: key,
        line: group[group.length - 1].line,
        detail: `Lines ${group.map((e) => e.line).join(", ")}. The last one wins, both in dotenv and in a YAML map, so the earlier values have no effect. A ConfigMap with a duplicate key would not even parse.`,
        fix: `Keep the value from line ${group[group.length - 1].line} and delete the rest.`,
      });
    }
  }

  const secrets: EnvEntry[] = [];
  const config: EnvEntry[] = [];
  const reasons = new Map<string, string>();

  for (const entry of unique) {
    const signal = classify(entry);
    if (signal) {
      secrets.push(entry);
      reasons.set(entry.key, signal.reason);
      findings.push({
        id: "ENV_CREDENTIAL_DETECTED",
        severity: signal.severity,
        lens: "security",
        title: `${entry.key} was moved to the Secret`,
        resource: entry.key,
        line: entry.line,
        detail: `Moved because ${signal.reason}. A ConfigMap is readable by anything with get on ConfigMaps in the namespace, it is dumped by default in most debug tooling, and it is the thing people paste into a support ticket.`,
        fix: "Check the split before applying. Moving a value the other way is one line, and this is a guess made from the name and the shape of the value.",
      });
      continue;
    }
    config.push(entry);
  }

  // The silent one. This is the finding the page exists for.
  for (const entry of unique) {
    if (!VALID_CONFIGMAP_KEY.test(entry.key)) {
      findings.push({
        id: "ENV_KEY_REJECTED",
        severity: "critical",
        lens: "validity",
        title: `\`${entry.key}\` is not a valid ConfigMap key`,
        resource: entry.key,
        line: entry.line,
        detail:
          "Keys may contain only letters, digits, `-`, `_` and `.`. The API server rejects the whole object, so nothing in this ConfigMap is created.",
        fix: "Rename the variable, or mount it through a volume with a key-to-path mapping instead.",
      });
      continue;
    }

    if (!VALID_ENV_NAME.test(entry.key)) {
      findings.push({
        id: "ENV_KEY_SKIPPED_BY_ENVFROM",
        severity: "high",
        lens: "reliability",
        title: `\`${entry.key}\` is dropped silently by envFrom`,
        resource: entry.key,
        line: entry.line,
        detail:
          "envFrom turns every key into an environment variable, and a variable name must match [A-Za-z_][A-Za-z0-9_]*. This key does not, so the kubelet skips it, records an InvalidVariableNames event on the pod, and starts the container anyway. The application sees the variable as unset, which usually surfaces as a default value being used in production.",
        fix: `Either rename it to \`${entry.key.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1")}\`, or reference it explicitly with env.valueFrom.configMapKeyRef, which has no such restriction.`,
        evidence: `envFrom:\n  - configMapRef:\n      name: app-config   # ${entry.key} never arrives`,
      });
    }

    if (entry.key.length > 253) {
      findings.push({
        id: "ENV_KEY_TOO_LONG",
        severity: "high",
        lens: "validity",
        title: `\`${entry.key.slice(0, 32)}...\` is longer than 253 characters`,
        resource: entry.key,
        line: entry.line,
        detail: "ConfigMap and Secret keys are limited to 253 characters.",
        fix: "Shorten it.",
      });
    }
  }

  for (const entry of unique) {
    if (YAML_NON_STRING.test(entry.value) && entry.value !== "") {
      findings.push({
        id: "ENV_VALUE_NEEDS_QUOTES",
        severity: "info",
        lens: "validity",
        title: `${entry.key} would become a ${/^(true|false|yes|no|on|off|y|n)$/i.test(entry.value) ? "boolean" : "number"} if unquoted`,
        resource: entry.key,
        line: entry.line,
        detail:
          "ConfigMap and Secret data are both map[string]string. An unquoted value that YAML reads as a number or a boolean makes the API server reject the object with a Go unmarshalling error that never mentions which key caused it. The output below quotes every value, so this is already handled.",
        fix: "Nothing to do here. Worth knowing when hand-editing the result: the quotes are load-bearing.",
      });
    }

    if (/\$\([A-Za-z_][A-Za-z0-9_]*\)/.test(entry.value)) {
      findings.push({
        id: "ENV_DOLLAR_EXPANSION",
        severity: "high",
        lens: "reliability",
        title: `${entry.key} contains $(...), which Kubernetes expands`,
        resource: entry.key,
        line: entry.line,
        detail:
          "Kubernetes performs its own $(VAR) substitution on env values before the container starts, using the other variables in the same container. A literal $( in a password or a connection string is rewritten, and if the name does not resolve it is left as-is, so the same value behaves differently depending on what else is set.",
        fix: "Escape it as $$( to get a literal $(, or mount the value from a volume, where no expansion happens.",
        evidence: entry.value.slice(0, 80),
      });
    }

    if (/^\s|\s$/.test(entry.value) && !entry.quoted) {
      findings.push({
        id: "ENV_TRAILING_WHITESPACE",
        severity: "medium",
        lens: "validity",
        title: `${entry.key} has whitespace at the edge of its value`,
        resource: entry.key,
        line: entry.line,
        detail:
          "It survives into the ConfigMap and into the container, and it is invisible in every diff and every kubectl describe. Tokens and hostnames fail in ways that look like the value is simply wrong.",
        fix: "Trim it, or quote the value in the source .env so the intent is explicit.",
      });
    }
  }

  const totalBytes = unique.reduce(
    (sum, e) => sum + e.key.length + new TextEncoder().encode(e.value).length,
    0,
  );
  if (totalBytes > SIZE_LIMIT * 0.9) {
    findings.push({
      id: "ENV_SIZE_LIMIT",
      severity: totalBytes > SIZE_LIMIT ? "critical" : "high",
      lens: "validity",
      title: `${(totalBytes / 1024).toFixed(0)} KiB of data, against a 1 MiB object limit`,
      resource: "ConfigMap",
      detail:
        "etcd refuses any object over 1 MiB and that budget covers keys, values, annotations and the last-applied-configuration annotation that kubectl apply writes, which is a full second copy of the object.",
      fix: "Split across several ConfigMaps, or mount the large values from a volume backed by something else.",
    });
  }

  if (secrets.length > 0) {
    findings.push({
      id: "ENV_SECRET_IS_NOT_ENCRYPTION",
      severity: "high",
      lens: "security",
      title: "The Secret below holds your credentials in plain text",
      resource: "Secret",
      detail:
        "stringData is written out as-is, and data would be base64, which is an encoding and not encryption. Either way the file that comes out of this tool is as sensitive as the .env that went in. A Secret is protected by RBAC and by encryption at rest if the cluster has it enabled, not by the manifest format.",
      fix: "Do not commit this file. Apply it once and delete it, or use Sealed Secrets, the External Secrets Operator or SOPS so what lands in git is already encrypted.",
    });
  }

  const parts: string[] = [];
  if (config.length > 0) parts.push(buildObject("ConfigMap", "app-config", config));
  if (secrets.length > 0) parts.push(buildObject("Secret", "app-secrets", secrets));

  const usage = [
    "# Wire it up. envFrom takes every key; env takes one and can rename it.",
    "#",
    "#   envFrom:",
    config.length > 0 ? "#     - configMapRef:" : null,
    config.length > 0 ? "#         name: app-config" : null,
    secrets.length > 0 ? "#     - secretRef:" : null,
    secrets.length > 0 ? "#         name: app-secrets" : null,
    "#",
    "# A ConfigMap or Secret consumed this way is read once, at container start.",
    "# Editing it later changes nothing until the pod restarts, and nothing",
    "# restarts the pod for you. Mounted as a volume it does update in place,",
    "# after a delay of up to the kubelet sync period.",
  ].filter((line) => line !== null);

  const critical = findings.filter((f) => f.severity === "critical").length;

  return {
    verdict: {
      ok: critical === 0,
      title:
        critical > 0
          ? `${critical} key${critical === 1 ? "" : "s"} the API server will refuse`
          : `${unique.length} variable${unique.length === 1 ? "" : "s"} converted`,
      detail:
        critical > 0
          ? "The manifests below are generated anyway so the rest is usable, but they will not apply until the flagged keys are fixed."
          : `${config.length} went to the ConfigMap and ${secrets.length} to the Secret, split by what the name and the value look like. Check the split: it is a judgement, not a guarantee.`,
    },
    findings,
    formatted: `${parts.join("\n---\n")}\n\n${usage.join("\n")}\n`,
    formattedLabel:
      secrets.length > 0 && config.length > 0
        ? "ConfigMap and Secret"
        : secrets.length > 0
          ? "Secret"
          : "ConfigMap",
    formattedApply: false,
    formattedNote:
      "Every value is quoted or written as a block scalar, because ConfigMap and Secret data are string maps and an unquoted 8080 or true is rejected. Secret values are in stringData rather than base64 data: the file is plain text either way, and base64 only makes it look otherwise.",
  };
};
