// Kubernetes Secret decoding.
//
// This is the tool people currently solve with a pipeline of kubectl, jq and
// base64 -d, or by pasting a Secret into whatever decoder search returns. The
// second option is the reason this one exists: a Kubernetes Secret is the
// single worst thing to paste into someone else's website, and doing it in the
// browser costs nothing.
//
// It also takes the opportunity to say the thing the manifest format
// encourages people to forget, which is that base64 is an encoding and not
// encryption.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseYaml } from "./yaml-lint";

interface SecretDoc {
  apiVersion?: string;
  kind?: string;
  type?: string;
  metadata?: { name?: string; namespace?: string };
  data?: Record<string, unknown>;
  stringData?: Record<string, unknown>;
}

interface Entry {
  key: string;
  value: string;
  /** Came from `stringData`, so it was never even encoded. */
  plain: boolean;
  /** base64 that did not decode. */
  broken: boolean;
  secretName: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Decode base64 without throwing on the input a human actually pastes. */
const decodeBase64 = (value: string): string | null => {
  const cleaned = value.replace(/\s/g, "");
  if (cleaned === "") return "";
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null;

  try {
    const binary = atob(cleaned);
    // Kubernetes values are bytes, and most are UTF-8 text. Decode as UTF-8 so
    // non-ASCII passwords come back correctly rather than as mojibake.
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
};

/** Expected keys for the built-in Secret types, so a typo is catchable. */
const TYPE_KEYS: Record<string, { keys: string[]; note: string }> = {
  "kubernetes.io/tls": {
    keys: ["tls.crt", "tls.key"],
    note: "A TLS secret must carry exactly tls.crt and tls.key. Ingress controllers look for those names and silently serve their default certificate when they are missing.",
  },
  "kubernetes.io/dockerconfigjson": {
    keys: [".dockerconfigjson"],
    note: "A docker-registry secret must carry .dockerconfigjson, with the leading dot. Without it, image pulls fall back to anonymous and fail on a private registry.",
  },
  "kubernetes.io/basic-auth": {
    keys: ["username", "password"],
    note: "A basic-auth secret expects username and password.",
  },
  "kubernetes.io/ssh-auth": {
    keys: ["ssh-privatekey"],
    note: "An ssh-auth secret expects ssh-privatekey.",
  },
  "kubernetes.io/service-account-token": {
    keys: ["token"],
    note: "A service account token secret expects a token key.",
  },
};

/** Values worth calling out once decoded. */
const SHAPES: Array<{ test: RegExp; label: string; severity: Severity; why: string }> = [
  {
    test: /^(AKIA|ASIA)[0-9A-Z]{16}$/,
    label: "an AWS access key id",
    severity: "critical",
    why: "If this manifest is in git, the key is compromised and rotating it is the only remedy.",
  },
  {
    test: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    label: "a private key",
    severity: "critical",
    why: "A private key in a manifest is a private key in your git history, in every clone, and in every CI cache.",
  },
  {
    test: /^gh[pousr]_[A-Za-z0-9]{16,}$/,
    label: "a GitHub token",
    severity: "critical",
    why: "GitHub tokens are scanned for publicly and revoked automatically if this repository is ever made public. Rotate it.",
  },
  {
    test: /^xox[baprs]-[A-Za-z0-9-]+$/,
    label: "a Slack token",
    severity: "critical",
    why: "Slack tokens grant workspace access and are frequently long-lived.",
  },
  {
    test: /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./,
    label: "a JWT",
    severity: "high",
    why: "A JWT is itself base64, so it survives this round trip looking unchanged. Check its expiry: service account tokens issued this way used to never expire.",
  },
  {
    test: /^(postgres|postgresql|mysql|mongodb(\+srv)?|redis|amqp):\/\/[^\s]*:[^\s]*@/,
    label: "a connection string with a password in it",
    severity: "critical",
    why: "The credential is embedded in the URL, so it leaks anywhere the URL is logged, and connection strings are logged constantly.",
  },
];

// --- entry point -----------------------------------------------------------

export const decodeK8sSecret = (src: string): AnalysisResult => {
  const trimmed = src.trim();

  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to decode",
        detail:
          "Paste a Secret manifest, or a single base64 value on its own line.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const entries: Entry[] = [];

  // A bare base64 blob is a legitimate thing to paste here: it is what you get
  // from `kubectl get secret x -o jsonpath='{.data.password}'`.
  const looksLikeBareBase64 =
    !trimmed.includes(":") &&
    !trimmed.includes("\n") &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) &&
    trimmed.length >= 4;

  if (looksLikeBareBase64) {
    const decoded = decodeBase64(trimmed);
    if (decoded === null) {
      return {
        verdict: {
          ok: false,
          title: "Not valid base64",
          detail:
            "The input has no YAML structure and does not decode as base64 either. If it came from kubectl, check nothing was truncated.",
        },
        findings: [],
      };
    }
    return {
      verdict: {
        ok: true,
        title: "Decoded",
        detail: `A single base64 value, ${decoded.length} character${decoded.length === 1 ? "" : "s"} once decoded.`,
      },
      findings: shapeFindings("value", decoded, "value"),
      formatted: decoded,
      formattedLabel: "Decoded value",
      formattedApply: false,
    };
  }

  const { verdict, documents } = parseYaml(trimmed);
  if (!verdict.ok) return { verdict, findings: [] };

  const secrets = documents.filter(
    (doc): doc is SecretDoc => isRecord(doc) && doc.kind === "Secret",
  );

  if (secrets.length === 0) {
    const kinds = documents
      .filter(isRecord)
      .map((d) => (typeof d.kind === "string" ? d.kind : "?"));
    return {
      verdict: {
        ok: false,
        title: "No Secret in this manifest",
        detail:
          kinds.length > 0
            ? `The YAML parses, but the documents in it are: ${kinds.join(", ")}. This tool reads objects with kind: Secret.`
            : "The YAML parses but contains no Kubernetes objects.",
      },
      findings: [],
    };
  }

  for (const secret of secrets) {
    const name = secret.metadata?.name ?? "secret";

    if (isRecord(secret.data)) {
      for (const [key, value] of Object.entries(secret.data)) {
        const raw = typeof value === "string" ? value : String(value ?? "");
        const decoded = decodeBase64(raw);
        entries.push({
          key,
          value: decoded ?? raw,
          plain: false,
          broken: decoded === null,
          secretName: name,
        });

        if (decoded === null) {
          findings.push({
            id: "SECRET_BAD_BASE64",
            severity: "high",
            lens: "validity",
            title: `"${key}" is not valid base64`,
            resource: `${name}.data.${key}`,
            detail:
              "Everything under data must be base64. The API server rejects a Secret with a value that is not, so this manifest will not apply. A value pasted in as plain text is the usual cause.",
            fix: `Either base64-encode the value, or move it to stringData, where Kubernetes encodes it for you.`,
          });
        } else {
          findings.push(...shapeFindings(key, decoded, `${name}.data.${key}`));
        }
      }
    }

    if (isRecord(secret.stringData)) {
      for (const [key, value] of Object.entries(secret.stringData)) {
        const raw = typeof value === "string" ? value : String(value ?? "");
        entries.push({ key, value: raw, plain: true, broken: false, secretName: name });
        findings.push(...shapeFindings(key, raw, `${name}.stringData.${key}`));
      }

      findings.push({
        id: "SECRET_STRINGDATA",
        severity: "medium",
        lens: "security",
        title: "This Secret uses stringData, so the values are in plain text",
        resource: name,
        detail:
          "stringData is a convenience: Kubernetes encodes it on the way in. The manifest itself carries the raw value, so anyone reading the file, the git history, or a CI log has the secret.",
        fix: "Use Sealed Secrets, External Secrets Operator, or your cloud's secret store with a CSI driver, so the value never enters the repository.",
      });
    }

    // Type-specific key expectations.
    const type = typeof secret.type === "string" ? secret.type : "Opaque";
    const expectation = TYPE_KEYS[type];
    if (expectation) {
      const present = new Set([
        ...Object.keys(isRecord(secret.data) ? secret.data : {}),
        ...Object.keys(isRecord(secret.stringData) ? secret.stringData : {}),
      ]);
      const missing = expectation.keys.filter((key) => !present.has(key));
      if (missing.length > 0) {
        findings.push({
          id: "SECRET_TYPE_KEYS_MISSING",
          severity: "high",
          lens: "validity",
          title: `type ${type} is missing ${missing.join(" and ")}`,
          resource: name,
          detail: expectation.note,
          fix: `Add ${missing.join(" and ")}, or change the type to Opaque if this is not really a ${type} secret.`,
        });
      }
    }

    if (
      !isRecord(secret.data) &&
      !isRecord(secret.stringData)
    ) {
      findings.push({
        id: "SECRET_EMPTY",
        severity: "medium",
        lens: "validity",
        title: `Secret "${name}" has no data`,
        resource: name,
        detail:
          "Neither data nor stringData is present. That is legal and creates an empty Secret, which usually means a templating step did not run.",
        fix: "Check whether this manifest was meant to be rendered by Helm or Kustomize first.",
      });
    }
  }

  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No values to decode",
        detail: "The Secret objects in this manifest carry no data.",
      },
      findings,
    };
  }

  // The point of the tool, said once, at the top.
  findings.push({
    id: "SECRET_BASE64_IS_NOT_ENCRYPTION",
    severity: "medium",
    lens: "security",
    title: "base64 is an encoding, not encryption",
    resource: "manifest",
    detail:
      "You just decoded these values with no key and no credentials, in a browser tab. Anyone with the manifest, the git history, or read access to the namespace can do exactly the same. A Secret protects values from being printed by accident, not from being read.",
    fix: "For values that matter, encrypt at rest in etcd, restrict get and list on Secrets with RBAC, and keep the plaintext out of the repository entirely with Sealed Secrets or an external secret store.",
  });

  const width = Math.max(...entries.map((e) => e.key.length), 3);
  const decoded = entries
    .map((entry) => {
      const marker = entry.plain ? "  (stringData, was never encoded)" : "";
      const value = entry.broken ? "<not valid base64>" : entry.value;
      return value.includes("\n")
        ? `${entry.key}:${marker}\n${value
            .split("\n")
            .map((line) => `  ${line}`)
            .join("\n")}`
        : `${entry.key.padEnd(width)}  ${value}${marker}`;
    })
    .join("\n");

  const names = [...new Set(entries.map((e) => e.secretName))];

  return {
    verdict: {
      ok: true,
      title: `Decoded ${entries.length} value${entries.length === 1 ? "" : "s"}`,
      detail: `From ${names.length === 1 ? `Secret "${names[0]}"` : `${names.length} Secrets`}. The decoded values are below, and they were decoded in this browser tab: nothing was sent anywhere.`,
    },
    findings,
    formatted: decoded,
    formattedLabel: "Decoded values",
    formattedNote:
      "Keep in mind where this window is. These are plaintext credentials on your screen.",
    formattedApply: false,
  };
};

/** Recognise what a decoded value appears to be, and say why it matters. */
const shapeFindings = (key: string, value: string, resource: string): Finding[] => {
  const out: Finding[] = [];
  const trimmed = value.trim();

  for (const shape of SHAPES) {
    if (!shape.test.test(trimmed)) continue;
    out.push({
      id: "SECRET_RECOGNISED_CREDENTIAL",
      severity: shape.severity,
      lens: "security",
      title: `"${key}" looks like ${shape.label}`,
      resource,
      detail: shape.why,
      fix: "Confirm this manifest is not committed anywhere. If it is, treat the credential as compromised and rotate it, because removing it from a later commit does not remove it from the history.",
    });
    break;
  }

  if (out.length === 0 && trimmed !== "" && trimmed.length < 8 && /password|passwd|secret/i.test(key)) {
    out.push({
      id: "SECRET_SHORT_VALUE",
      severity: "medium",
      lens: "security",
      title: `"${key}" is only ${trimmed.length} characters`,
      resource,
      detail:
        "Short enough to brute force, and short values in a field named like this are usually placeholders that reached production.",
      fix: "Generate a long random value, and store it somewhere that is not a manifest.",
    });
  }

  return out;
};
