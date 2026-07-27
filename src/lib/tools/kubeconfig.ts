// Read a kubeconfig without handing it to anybody.
//
// A kubeconfig is the highest-value file most engineers have on disk. It is
// frequently a complete, unrevocable credential for a production cluster, and
// the usual way to inspect one is to paste it into whatever "kubeconfig
// viewer" a search returns. That is the entire reason this page exists in a
// browser: the parse is easy, the not-uploading is the product.
//
// Three things here are worth more than the field listing:
//
//  - Client certificate expiry, read from the certificate itself. A cluster
//    admin cert that expires in nine days is invisible in the file and the
//    failure is a flat "Unauthorized" with no hint of a date.
//  - Kubernetes has no certificate revocation. None. A leaked client cert is
//    valid until it expires and the only remedy is rotating the cluster CA,
//    which invalidates every other cert at the same time. Very few people
//    know this, and it changes what "I accidentally shared my kubeconfig"
//    means.
//  - An `exec` credential plugin runs a command on your machine, with your
//    privileges, every time kubectl is invoked. A kubeconfig from an
//    untrusted source is arbitrary code execution, not just a set of
//    endpoints.

import type { AnalysisResult, Finding } from "./findings";
import { parseYaml } from "./yaml-lint";
import { daysUntil, parsePem, type CertificateInfo } from "./x509";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const asList = (value: unknown): Array<Record<string, any>> =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const pad = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - text.length));

/** Certificate expiry inside this window is worth acting on now. */
const EXPIRY_WARNING_DAYS = 30;

interface Described {
  name: string;
  lines: string[];
}

export const analyzeKubeconfig = (src: string, now = new Date()): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to read",
        detail:
          "Paste a kubeconfig. It is parsed in this tab and nothing is sent anywhere, which is the only reasonable way to inspect one.",
      },
      findings: [],
    };
  }

  const { verdict, documents } = parseYaml(src);
  if (!verdict.ok) return { verdict, findings: [] };

  const config = documents.find(isRecord) as Record<string, any> | undefined;
  if (!config) {
    return {
      verdict: {
        ok: false,
        title: "Not a kubeconfig",
        detail: "The YAML parses but contains no mapping.",
      },
      findings: [],
    };
  }

  if (config.kind !== undefined && config.kind !== "Config") {
    return {
      verdict: {
        ok: false,
        title: `This is a ${config.kind}, not a kubeconfig`,
        detail: "A kubeconfig has kind: Config, with clusters, contexts and users.",
      },
      findings: [],
    };
  }

  const clusters = asList(config.clusters);
  const contexts = asList(config.contexts);
  const users = asList(config.users);
  const currentContext = typeof config["current-context"] === "string" ? config["current-context"] : "";

  if (clusters.length === 0 && contexts.length === 0 && users.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Not a kubeconfig",
        detail: "There are no clusters, contexts or users in this file.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const clusterNames = new Set(clusters.map((c) => String(c.name)));
  const userNames = new Set(users.map((u) => String(u.name)));

  // --- structural integrity ------------------------------------------------

  if (currentContext !== "" && !contexts.some((c) => String(c.name) === currentContext)) {
    findings.push({
      id: "KUBECONFIG_CURRENT_CONTEXT_MISSING",
      severity: "high",
      lens: "validity",
      title: `current-context is ${currentContext}, which is not defined here`,
      resource: "current-context",
      detail:
        'Every kubectl command without an explicit --context fails with "context was not found", and the message names the context rather than saying the config is inconsistent.',
      fix:
        contexts.length > 0
          ? `Set it to one of: ${contexts.map((c) => String(c.name)).join(", ")}.`
          : "Add a context, or unset current-context.",
    });
  }

  if (currentContext === "" && contexts.length > 0) {
    findings.push({
      id: "KUBECONFIG_NO_CURRENT_CONTEXT",
      severity: "medium",
      lens: "validity",
      title: "No current-context is set",
      resource: "current-context",
      detail:
        "kubectl refuses to run without one and does not pick a default, even when there is only one context to pick.",
      fix: `Run kubectl config use-context ${String(contexts[0].name)}.`,
    });
  }

  for (const context of contexts) {
    const name = String(context.name);
    const body = isRecord(context.context) ? context.context : {};
    const cluster = typeof body.cluster === "string" ? body.cluster : "";
    const user = typeof body.user === "string" ? body.user : "";

    if (cluster !== "" && !clusterNames.has(cluster)) {
      findings.push({
        id: "KUBECONFIG_DANGLING_CLUSTER",
        severity: "high",
        lens: "validity",
        title: `Context ${name} points at cluster ${cluster}, which is not defined`,
        resource: `context/${name}`,
        detail:
          "This is what a merged kubeconfig looks like when one of the source files was lost. The context exists, looks complete in kubectl config get-contexts, and cannot connect.",
        fix: "Add the cluster entry, or delete the context.",
      });
    }
    if (user !== "" && !userNames.has(user)) {
      findings.push({
        id: "KUBECONFIG_DANGLING_USER",
        severity: "high",
        lens: "validity",
        title: `Context ${name} points at user ${user}, which is not defined`,
        resource: `context/${name}`,
        detail:
          "kubectl will connect and send no credentials at all, so every request is anonymous. The error is a 403 naming system:anonymous, which reads like an RBAC problem rather than a missing user.",
        fix: "Add the user entry, or delete the context.",
      });
    }
    if (body.namespace === undefined) {
      findings.push({
        id: "KUBECONFIG_NO_NAMESPACE",
        severity: "info",
        lens: "reliability",
        title: `Context ${name} has no namespace, so it uses "default"`,
        resource: `context/${name}`,
        detail:
          "Not a fault, but worth seeing written down. A context named prod that silently operates on the default namespace is how a command lands in the wrong place.",
        fix: `Set a namespace: kubectl config set-context ${name} --namespace=<ns>.`,
      });
    }
  }

  const referencedClusters = new Set(
    contexts.map((c) => (isRecord(c.context) ? String(c.context.cluster ?? "") : "")),
  );
  const referencedUsers = new Set(
    contexts.map((c) => (isRecord(c.context) ? String(c.context.user ?? "") : "")),
  );
  const orphanClusters = [...clusterNames].filter((n) => !referencedClusters.has(n));
  const orphanUsers = [...userNames].filter((n) => !referencedUsers.has(n));

  if (orphanClusters.length + orphanUsers.length > 0) {
    findings.push({
      id: "KUBECONFIG_ORPHANED_ENTRIES",
      severity: "low",
      lens: "security",
      title: `${orphanClusters.length + orphanUsers.length} entries are defined but never used`,
      resource: "config",
      detail:
        "No context references them. Orphaned user entries matter more than they look: they still contain live credentials, so the file grants more than the contexts suggest, and they survive every cleanup that works from the context list.",
      fix: "Delete them with kubectl config unset, or rebuild the file from the contexts you actually use.",
      evidence: [
        ...orphanClusters.map((n) => `cluster: ${n}`),
        ...orphanUsers.map((n) => `user: ${n}`),
      ].join("\n"),
    });
  }

  // --- clusters ------------------------------------------------------------

  const clusterRows: Described[] = [];

  for (const cluster of clusters) {
    const name = String(cluster.name);
    const body = isRecord(cluster.cluster) ? cluster.cluster : {};
    const server = typeof body.server === "string" ? body.server : "";
    const lines: string[] = [`server           ${server || "(none)"}`];

    if (body["insecure-skip-tls-verify"] === true) {
      lines.push("tls              NOT VERIFIED");
      findings.push({
        id: "KUBECONFIG_INSECURE_TLS",
        severity: "high",
        lens: "security",
        title: `Cluster ${name} skips TLS verification`,
        resource: `cluster/${name}`,
        detail:
          "The client accepts any certificate, so anything that can intercept the connection can read and rewrite every request, including the bearer token or client certificate sent with it. On a cluster reached over the internet this is not a reduced guarantee, it is no guarantee.",
        fix: "Set certificate-authority-data to the cluster CA. This flag is nearly always a workaround for a self-signed API server certificate, and embedding the CA fixes that properly.",
      });
    } else if (
      body["certificate-authority-data"] === undefined &&
      body["certificate-authority"] === undefined
    ) {
      lines.push("ca               system trust store");
      findings.push({
        id: "KUBECONFIG_NO_CA",
        severity: "info",
        lens: "security",
        title: `Cluster ${name} has no CA, so the system trust store is used`,
        resource: `cluster/${name}`,
        detail:
          "Correct for a managed endpoint with a publicly trusted certificate, and a problem for a self-signed one, where it will simply fail to connect.",
        fix: "Nothing, if the API server certificate is publicly trusted.",
      });
    } else if (typeof body["certificate-authority"] === "string") {
      lines.push(`ca               file: ${body["certificate-authority"]}`);
      findings.push({
        id: "KUBECONFIG_EXTERNAL_FILE",
        severity: "medium",
        lens: "reliability",
        title: `Cluster ${name} reads its CA from a path on disk`,
        resource: `cluster/${name}`,
        detail:
          "The kubeconfig is not self-contained. Copied to another machine or into a container image it looks complete and fails to connect, because the referenced file is not there.",
        fix: "Run kubectl config view --flatten to inline every referenced file into one portable config.",
        evidence: String(body["certificate-authority"]),
      });
    } else {
      const ca = parsePem(String(body["certificate-authority-data"] ?? ""));
      lines.push(`ca               embedded${ca ? `, expires ${ca.notAfter.toISOString().slice(0, 10)}` : ""}`);
      if (ca) {
        const days = daysUntil(ca.notAfter, now);
        if (days < 0) {
          findings.push({
            id: "KUBECONFIG_CA_EXPIRED",
            severity: "critical",
            lens: "reliability",
            title: `The CA for cluster ${name} expired ${Math.abs(days)} days ago`,
            resource: `cluster/${name}`,
            detail:
              "Nothing in this file can connect to that cluster. A cluster CA is usually valid for ten years, so this normally means the cluster was rebuilt and this config was not updated.",
            fix: "Fetch a fresh kubeconfig from the cluster.",
          });
        } else if (days < 90) {
          findings.push({
            id: "KUBECONFIG_CA_EXPIRING",
            severity: "high",
            lens: "reliability",
            title: `The CA for cluster ${name} expires in ${days} days`,
            resource: `cluster/${name}`,
            detail:
              "Rotating a cluster CA invalidates every client certificate signed by it at the same moment, so this is a scheduled outage rather than a background task.",
            fix: "Plan the rotation. Every kubeconfig issued against this CA needs reissuing with it.",
          });
        }
      }
    }

    if (server.startsWith("http://")) {
      findings.push({
        id: "KUBECONFIG_PLAINTEXT_SERVER",
        severity: "critical",
        lens: "security",
        title: `Cluster ${name} is reached over plain HTTP`,
        resource: `cluster/${name}`,
        detail:
          "Every request, and the credential attached to it, crosses the network in clear text. Anything on the path reads the token and can then use it.",
        fix: "Use https. If this is a kubectl proxy on localhost it is fine, and worth a comment in the file saying so.",
      });
    }

    if (typeof body.server === "string" && /^https:\/\/(localhost|127\.0\.0\.1)/.test(server)) {
      lines.push("scope            local (kind, minikube or a proxy)");
    }

    clusterRows.push({ name, lines });
  }

  // --- users ---------------------------------------------------------------

  const userRows: Described[] = [];
  let certificateCount = 0;
  let embeddedCredentials = 0;

  for (const user of users) {
    const name = String(user.name);
    const body = isRecord(user.user) ? user.user : {};
    const lines: string[] = [];

    // Client certificate. The expiry is the whole reason this tool parses
    // ASN.1 rather than listing fields.
    const certData = body["client-certificate-data"];
    if (typeof certData === "string") {
      certificateCount += 1;
      embeddedCredentials += 1;
      const cert: CertificateInfo | null = parsePem(certData);

      if (!cert) {
        lines.push("auth             client certificate (unreadable)");
        findings.push({
          id: "KUBECONFIG_CERT_UNREADABLE",
          severity: "medium",
          lens: "validity",
          title: `The client certificate for ${name} could not be parsed`,
          resource: `user/${name}`,
          detail:
            "The value is not a certificate this parser recognises. Most often the base64 is truncated, or a private key was pasted into the certificate field.",
          fix: "Check the value is a full PEM certificate. A private key belongs in client-key-data.",
        });
      } else {
        const days = daysUntil(cert.notAfter, now);
        lines.push(`auth             client certificate`);
        lines.push(`subject CN       ${cert.subjectCommonName ?? "(none)"}`);
        if (cert.subjectOrganisations.length > 0) {
          lines.push(`groups (O)       ${cert.subjectOrganisations.join(", ")}`);
        }
        lines.push(`issued by        ${cert.issuerCommonName ?? "(unknown)"}`);
        lines.push(
          `valid            ${cert.notBefore.toISOString().slice(0, 10)} to ${cert.notAfter.toISOString().slice(0, 10)}  (${days < 0 ? `expired ${Math.abs(days)}d ago` : `${days}d left`})`,
        );

        if (days < 0) {
          findings.push({
            id: "KUBECONFIG_CERT_EXPIRED",
            severity: "critical",
            lens: "reliability",
            title: `The certificate for ${name} expired ${Math.abs(days)} days ago`,
            resource: `user/${name}`,
            detail:
              'Every request with this identity is rejected. The API server returns "Unauthorized" with nothing about a date in it, so this reads like an RBAC or a credential problem rather than an expiry.',
            fix: "Reissue the certificate, or switch this user to an exec plugin so credentials are fetched fresh each time.",
          });
        } else if (days <= EXPIRY_WARNING_DAYS) {
          findings.push({
            id: "KUBECONFIG_CERT_EXPIRING",
            severity: "high",
            lens: "reliability",
            title: `The certificate for ${name} expires in ${days} days`,
            resource: `user/${name}`,
            detail:
              "Nothing warns you. There is no renewal notice, no event and no log line, and if this identity is used by automation it stops on that date with an authentication error.",
            fix: "Reissue it now. A CertificateSigningRequest with signerName kubernetes.io/kube-apiserver-client is the in-cluster route.",
          });
        }

        // Group membership from the certificate O field is how a cert becomes
        // cluster-admin, and it is invisible unless you decode the cert.
        const admin = cert.subjectOrganisations.some((o) =>
          /^(system:masters|masters)$/i.test(o),
        );
        if (admin) {
          findings.push({
            id: "KUBECONFIG_SYSTEM_MASTERS",
            severity: "critical",
            lens: "security",
            title: `${name} is in system:masters, which bypasses RBAC entirely`,
            resource: `user/${name}`,
            detail:
              "system:masters is hard-coded into the API server's authorisation, above RBAC. Every request is allowed, no Role or binding can restrict it, and the access does not appear in any RBAC audit because there is nothing to audit. The group comes from the certificate's Organisation field, so it is invisible in the kubeconfig itself.",
            fix: "Use a normal user bound to cluster-admin instead, which is revocable by deleting a binding. A system:masters certificate can only be stopped by rotating the cluster CA.",
            evidence: `O=${cert.subjectOrganisations.join(", ")}`,
          });
        }
      }
    }

    if (typeof body["client-certificate"] === "string" || typeof body["client-key"] === "string") {
      lines.push("auth             client certificate (from a file on disk)");
      findings.push({
        id: "KUBECONFIG_EXTERNAL_FILE",
        severity: "medium",
        lens: "reliability",
        title: `User ${name} reads its certificate from a path on disk`,
        resource: `user/${name}`,
        detail:
          "The kubeconfig is not self-contained, so it works on this machine and nowhere else. There is nothing in the file to say which machine.",
        fix: "Run kubectl config view --flatten to inline the referenced files.",
      });
    }

    if (typeof body["client-key-data"] === "string") {
      embeddedCredentials += 1;
    }

    if (typeof body.token === "string") {
      embeddedCredentials += 1;
      lines.push("auth             bearer token (embedded)");
      const token = body.token;

      // A service account token is a JWT, and its exp is readable without
      // verifying anything. Legacy tokens have no exp at all and never expire.
      const parts = token.split(".");
      if (parts.length === 3) {
        try {
          const payload = JSON.parse(
            atob(parts[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parts[1].length / 4) * 4, "=")),
          );
          if (typeof payload.exp === "number") {
            const expiry = new Date(payload.exp * 1000);
            const days = daysUntil(expiry, now);
            lines.push(`token expiry     ${expiry.toISOString().slice(0, 10)} (${days < 0 ? "expired" : `${days}d left`})`);
            if (days < 0) {
              findings.push({
                id: "KUBECONFIG_TOKEN_EXPIRED",
                severity: "critical",
                lens: "reliability",
                title: `The bearer token for ${name} has expired`,
                resource: `user/${name}`,
                detail: "The API server rejects it. Bound service account tokens are short-lived by design.",
                fix: "Fetch a new one, or use an exec plugin so it is refreshed automatically.",
              });
            }
          } else {
            findings.push({
              id: "KUBECONFIG_TOKEN_NO_EXPIRY",
              severity: "high",
              lens: "security",
              title: `The token for ${name} has no expiry`,
              resource: `user/${name}`,
              detail:
                "A legacy service account token is valid forever, cannot be revoked except by deleting the Secret that holds it, and is a complete credential for whatever that ServiceAccount can do. These stopped being created automatically in 1.24.",
              fix: "Use a bound token from the TokenRequest API, which expires and is tied to a pod's lifetime.",
            });
          }
        } catch {
          // Not a readable JWT. Nothing to claim about it, so nothing said.
        }
      }
    }

    if (typeof body.password === "string") {
      embeddedCredentials += 1;
      lines.push("auth             username and password");
      findings.push({
        id: "KUBECONFIG_BASIC_AUTH",
        severity: "critical",
        lens: "security",
        title: `User ${name} uses a static password`,
        resource: `user/${name}`,
        detail:
          "Basic authentication was removed from the API server in 1.19. If this still works, the cluster is older than that and has other problems. The password is in plain text in this file either way.",
        fix: "Move to a client certificate or an OIDC provider through an exec plugin.",
      });
    }

    // The one that makes a kubeconfig executable rather than merely sensitive.
    if (isRecord(body.exec)) {
      const command = String(body.exec.command ?? "(none)");
      const args = Array.isArray(body.exec.args) ? body.exec.args.map(String) : [];
      lines.push(`auth             exec plugin: ${command}`);
      if (args.length > 0) lines.push(`plugin args      ${args.join(" ")}`);

      findings.push({
        id: "KUBECONFIG_EXEC_PLUGIN",
        severity: "high",
        lens: "security",
        title: `User ${name} runs \`${command}\` on every kubectl command`,
        resource: `user/${name}`,
        detail:
          "An exec credential plugin is a program that runs locally, as you, every time kubectl needs a credential. That is how aws eks get-token and gke-gcloud-auth-plugin work and it is entirely normal. It also means a kubeconfig received from anyone else is arbitrary code execution on your machine, not just a list of endpoints, and nothing about opening the file warns you.",
        fix: `Confirm you know what ${command} is before using this config. If it came from someone else, read the exec block first.`,
        evidence: `command: ${command}${args.length > 0 ? `\nargs: ${args.join(" ")}` : ""}`,
      });

      if (body.exec.apiVersion === "client.authentication.k8s.io/v1alpha1") {
        findings.push({
          id: "KUBECONFIG_EXEC_ALPHA",
          severity: "high",
          lens: "validity",
          title: `The exec plugin for ${name} uses the v1alpha1 API`,
          resource: `user/${name}`,
          detail:
            "client.authentication.k8s.io/v1alpha1 was removed in Kubernetes 1.24. kubectl refuses to use the plugin and reports that no Auth Provider is found, which does not point at the version.",
          fix: "Change the exec apiVersion to client.authentication.k8s.io/v1beta1 or v1.",
        });
      }
    }

    if (isRecord(body["auth-provider"])) {
      const provider = String(body["auth-provider"].name ?? "unknown");
      lines.push(`auth             auth-provider: ${provider}`);
      findings.push({
        id: "KUBECONFIG_AUTH_PROVIDER",
        severity: /^(gcp|azure)$/.test(provider) ? "critical" : "high",
        lens: "validity",
        title: `The ${provider} auth-provider is deprecated`,
        resource: `user/${name}`,
        detail:
          /^(gcp|azure)$/.test(provider)
            ? `The in-tree ${provider} auth provider was removed from kubectl in 1.26. It fails with "no Auth Provider found for name", and the config looks unchanged.`
            : "In-tree auth providers are deprecated in favour of exec credential plugins, which are maintained outside the kubectl release cycle.",
        fix:
          provider === "gcp"
            ? "Install gke-gcloud-auth-plugin and re-run gcloud container clusters get-credentials, which rewrites the entry as an exec block."
            : provider === "azure"
              ? "Run kubelogin convert-kubeconfig to rewrite this as an exec block."
              : "Replace it with an exec credential plugin.",
      });
    }

    if (lines.length === 0) lines.push("auth             none (requests are anonymous)");

    userRows.push({ name, lines });
  }

  // The headline security statement about the file as a whole.
  if (embeddedCredentials > 0) {
    findings.push({
      id: "KUBECONFIG_IS_A_CREDENTIAL",
      severity: "critical",
      lens: "security",
      title: `This file is a working credential for ${clusters.length} cluster${clusters.length === 1 ? "" : "s"}`,
      resource: "config",
      detail:
        certificateCount > 0
          ? "It carries embedded credentials, and at least one is a client certificate. Kubernetes has no certificate revocation: there is no CRL and no OCSP, and the API server does not check either. A leaked client certificate is valid until the day it expires, and the only way to stop it is to rotate the cluster CA, which invalidates every other certificate at the same time."
          : "It carries embedded credentials. Anyone who has this file has whatever access it grants, from anywhere the API server is reachable.",
      fix: "Treat it as you would a private key: not in git, not in a ticket, not in Slack. If it has already been shared, rotating is the only remedy, and for a client certificate that means rotating the CA.",
    });
  }

  // --- the readable summary ------------------------------------------------

  const width = 18;
  const out: string[] = [];

  out.push(`contexts (${contexts.length})`);
  out.push("");
  for (const context of contexts) {
    const name = String(context.name);
    const body = isRecord(context.context) ? context.context : {};
    const marker = name === currentContext ? " *" : "  ";
    out.push(`${marker} ${name}`);
    out.push(`     ${pad("cluster", width)} ${String(body.cluster ?? "(none)")}`);
    out.push(`     ${pad("user", width)} ${String(body.user ?? "(none)")}`);
    out.push(`     ${pad("namespace", width)} ${String(body.namespace ?? "default (implied)")}`);
    out.push("");
  }
  if (currentContext !== "") out.push(`  * current-context`);
  out.push("");

  out.push(`clusters (${clusters.length})`);
  out.push("");
  for (const row of clusterRows) {
    out.push(`   ${row.name}`);
    for (const line of row.lines) out.push(`     ${line}`);
    out.push("");
  }

  out.push(`users (${users.length})`);
  out.push("");
  for (const row of userRows) {
    out.push(`   ${row.name}`);
    for (const line of row.lines) out.push(`     ${line}`);
    out.push("");
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;

  return {
    verdict: {
      ok: criticals === 0,
      title: `${contexts.length} context${contexts.length === 1 ? "" : "s"}, ${clusters.length} cluster${clusters.length === 1 ? "" : "s"}, ${users.length} user${users.length === 1 ? "" : "s"}`,
      detail:
        currentContext !== ""
          ? `Current context is ${currentContext}. Certificate expiry is read from the certificates themselves, not from anything the file states.`
          : "No current context is set. Certificate expiry is read from the certificates themselves, not from anything the file states.",
    },
    findings,
    formatted: `${out.join("\n").replace(/\n{3,}/g, "\n\n")}\n`,
    formattedLabel: "What is in this file",
    formattedApply: false,
    formattedNote:
      "Certificates are parsed locally to read their validity period and subject. No signature is verified, no chain is walked and no revocation is checked, because none of those can be done without the network. Nothing here was uploaded.",
  };
};
