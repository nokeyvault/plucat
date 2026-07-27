// cert-manager Certificate generator.
//
// The Certificate object is fifteen lines and almost none of the ways it fails
// are visible in those fifteen lines, because every one of them is about
// something outside the object: which namespace the issuer is in, whether
// Let's Encrypt can reach port 80, whether the Secret lands where the Ingress
// can read it. So this page emits the issuer as well, in the same output,
// separated by `---`. A Certificate pointing at an issuer that does not
// resolve is the usual failure, and shipping the Certificate alone would be
// shipping the half that works.
//
// The four things the form is shaped around:
//
//  - **issuerRef has no namespace field.** A `kind: Issuer` reference is
//    always resolved in the Certificate's own namespace. Copying a working
//    Certificate into a second namespace, where the Issuer does not exist, is
//    the single most common cert-manager mistake, and the symptom is a
//    Certificate that sits at Ready: False forever with no event that names
//    the namespace.
//  - **Nothing here crosses a namespace.** The Certificate writes a Secret in
//    its own namespace, and an Ingress can only mount a Secret in its own
//    namespace. All three have to agree.
//  - **HTTP01 cannot do a wildcard**, and cannot do anything at all if the
//    cluster is not reachable from the public internet on port 80. DNS01 is
//    the only solver that can issue `*.example.com`.
//  - **The production rate limits cost a week.** 50 certificates per
//    registered domain per week and 5 duplicates per week, which is why the
//    staging issuer exists and why a loop that reissues on every reconcile is
//    discovered by being locked out rather than by an alert.

import { readBool, readList, readText, yamlScalar, type SpecSection } from "./spec-form";

/**
 * `yamlScalar` with two gaps closed.
 *
 * The shared helper quotes anything that would change type or break the
 * parser, and its character class has no hyphen in it, so a value beginning
 * "- " comes back bare and `name: - item` does not parse at all. A newline or
 * a tab in a value has the same effect. Neither is reachable from this form
 * today, since these fields are single-line inputs, and both are reachable
 * from `generateCertificate`, which is a pure function taking plain strings.
 * The fuzz harness found the first one.
 *
 * This is deliberately local. Widening the shared helper would change the
 * output of every other generator, which is a separate change with its own
 * verification, not a side effect of adding a page.
 */
const scalar = (value: string): string =>
  /^-(\s|$)/.test(value) || /[\n\r\t]/.test(value) ? JSON.stringify(value) : yamlScalar(value);

export interface CertificateSpec {
  name: string;
  namespace: string;
  secretName: string;
  dnsNames: string[];
  commonName: string;
  issuerKind: string;
  issuerName: string;
  issuerNamespace: string;
  acmeEnvironment: string;
  email: string;
  solver: string;
  ingressClassName: string;
  dnsProvider: string;
  dnsSecretName: string;
  dnsSecretKey: string;
  route53Region: string;
  gcpProject: string;
  azureSubscriptionId: string;
  azureTenantId: string;
  azureClientId: string;
  azureResourceGroup: string;
  azureHostedZone: string;
  keyAlgorithm: string;
  rotationPolicy: string;
  renewBefore: string;
  usages: string;
  ingressNamespace: string;
  shimAnnotation: boolean;
}

export const CERT_MANAGER_SECTIONS: SpecSection[] = [
  {
    legend: "Certificate",
    hint: "The Certificate, the Secret it writes and the Ingress that mounts that Secret all have to be in one namespace. None of the three reaches across.",
    fields: [
      { name: "name", label: "Certificate name", value: "example-com-tls" },
      {
        name: "namespace",
        label: "Namespace",
        value: "default",
        hint: "Where the Certificate and its Secret live. This is also the namespace a kind: Issuer has to be in.",
      },
      {
        name: "secretName",
        label: "Secret to write",
        value: "example-com-tls",
        hint: "cert-manager creates this Secret with type kubernetes.io/tls and the keys tls.crt, tls.key and ca.crt. It is overwritten in place on every renewal.",
      },
      {
        name: "dnsNames",
        label: "DNS names",
        type: "textarea",
        rows: 3,
        value: "example.com\nwww.example.com",
        hint: "One per line. These become the SANs, which are the only names a browser checks. A wildcard such as *.example.com can only be issued through a DNS01 solver.",
      },
      {
        name: "commonName",
        label: "Common name",
        placeholder: "example.com",
        hint: "Optional, 64 characters maximum, and deprecated. Browsers have ignored the CN since 2017. If you set it, Let's Encrypt requires it to also appear in the DNS names above.",
      },
    ],
  },
  {
    legend: "Issuer",
    hint: "Emitted as the first document in the output, above the Certificate, because a Certificate whose issuer does not resolve is the failure this page exists to prevent.",
    fields: [
      {
        name: "issuerKind",
        label: "Kind",
        type: "select",
        value: "ClusterIssuer",
        options: [
          { value: "ClusterIssuer", label: "ClusterIssuer: cluster-scoped, usable from any namespace" },
          { value: "Issuer", label: "Issuer: namespaced, usable only from its own namespace" },
        ],
        hint: "issuerRef on a Certificate has no namespace field. A ClusterIssuer resolves from anywhere; an Issuer only ever resolves in the Certificate's own namespace.",
      },
      { name: "issuerName", label: "Issuer name", value: "letsencrypt-staging" },
      {
        name: "issuerNamespace",
        label: "Issuer namespace",
        value: "default",
        hint: "Must equal the Certificate's namespace. There is no way to point at an Issuer in another one.",
      },
      {
        name: "acmeEnvironment",
        label: "Let's Encrypt environment",
        type: "select",
        value: "staging",
        options: [
          { value: "staging", label: "Staging: untrusted certificates, generous limits" },
          { value: "production", label: "Production: trusted, 50 per domain per week" },
        ],
        hint: "Start on staging. A staging certificate is not trusted by browsers, which is the expected result and not a failure.",
      },
      {
        name: "email",
        label: "ACME account email",
        value: "platform@example.com",
        hint: "Registration contact. Let's Encrypt stopped sending expiry notification emails in June 2025, so this is not a safety net: alert on the certificate's Ready condition instead.",
      },
    ],
  },
  {
    legend: "Solver",
    hint: "How the CA is convinced you control the names. This is where most of the time goes when a certificate does not issue.",
    fields: [
      {
        name: "solver",
        label: "Challenge type",
        type: "select",
        value: "http01",
        options: [
          { value: "http01", label: "HTTP01: needs public port 80, cannot do wildcards" },
          { value: "dns01", label: "DNS01: needs provider credentials, can do wildcards" },
        ],
      },
      {
        name: "ingressClassName",
        label: "Ingress class for the challenge",
        value: "nginx",
        hint: "cert-manager creates a temporary pod, Service and Ingress on this class. The controller has to be reachable from the internet on port 80.",
      },
      {
        name: "dnsProvider",
        label: "DNS provider",
        type: "select",
        value: "cloudflare",
        options: [
          { value: "cloudflare", label: "Cloudflare" },
          { value: "route53", label: "AWS Route 53" },
          { value: "clouddns", label: "Google Cloud DNS" },
          { value: "azuredns", label: "Azure DNS" },
        ],
      },
      {
        name: "dnsSecretName",
        label: "Credentials Secret",
        value: "cloudflare-api-token",
        hint: "For a ClusterIssuer this Secret is read from cert-manager's own namespace (cert-manager by default), not from the Certificate's namespace. For an Issuer it is read from the Issuer's namespace.",
      },
      {
        name: "dnsSecretKey",
        label: "Key inside that Secret",
        value: "api-token",
        hint: "Cloudflare: api-token. Route 53: secret-access-key. Google: key.json. Azure: client-secret.",
      },
      { name: "route53Region", label: "AWS region", value: "eu-west-1" },
      { name: "gcpProject", label: "GCP project", value: "my-project" },
      { name: "azureSubscriptionId", label: "Azure subscription ID", value: "00000000-0000-0000-0000-000000000000" },
      { name: "azureTenantId", label: "Azure tenant ID", value: "00000000-0000-0000-0000-000000000000" },
      { name: "azureClientId", label: "Azure client ID", value: "00000000-0000-0000-0000-000000000000" },
      { name: "azureResourceGroup", label: "Azure resource group", value: "dns-rg" },
      { name: "azureHostedZone", label: "Azure DNS zone", value: "example.com" },
    ],
  },
  {
    legend: "Key and renewal",
    fields: [
      {
        name: "keyAlgorithm",
        label: "Key algorithm",
        type: "select",
        value: "ECDSA-256",
        options: [
          { value: "ECDSA-256", label: "ECDSA P-256: smaller, faster handshakes" },
          { value: "ECDSA-384", label: "ECDSA P-384" },
          { value: "RSA-2048", label: "RSA 2048: widest client support" },
          { value: "RSA-4096", label: "RSA 4096" },
        ],
        hint: "ECDSA is the better default. RSA 2048 is what to pick when something old has to connect: some Java 7 era clients, some payment terminals and some embedded stacks have no P-256 suite.",
      },
      {
        name: "rotationPolicy",
        label: "Private key rotation",
        type: "select",
        value: "Always",
        options: [
          { value: "Always", label: "Always: new private key on every renewal" },
          { value: "Never", label: "Never: reuse the existing private key" },
        ],
        hint: "Never was the default for years and cert-manager 1.18 changed it to Always for new Certificates, so the behaviour depends on the installed version. Set it explicitly and the ambiguity goes away.",
      },
      {
        name: "renewBefore",
        label: "Renew before expiry",
        placeholder: "720h",
        hint: "Optional Go duration, hours or smaller. Left empty, cert-manager renews two thirds of the way through the lifetime, so a 90 day Let's Encrypt certificate renews at about day 60.",
      },
      {
        name: "usages",
        label: "Key usages",
        type: "select",
        value: "default",
        options: [
          { value: "default", label: "Omit: let the issuer decide" },
          { value: "server", label: "Server: digital signature, key encipherment, server auth" },
          { value: "both", label: "Server and client auth" },
        ],
        hint: "Public ACME issuers set their own usages and ignore what the CSR asks for. Let's Encrypt removed the client authentication EKU in February 2026, so requesting it there produces nothing. This field matters for a private CA issuer.",
      },
    ],
  },
  {
    legend: "Check it against your cluster",
    hint: "Not part of the output. Used to tell you whether this certificate will end up somewhere the Ingress can actually read it.",
    fields: [
      {
        name: "ingressNamespace",
        label: "Namespace of the Ingress that uses the Secret",
        value: "default",
        hint: "A Secret cannot be read from another namespace. If these differ, the Ingress serves its controller's fallback certificate instead.",
      },
      {
        name: "shimAnnotation",
        label: "That Ingress also has a cert-manager.io/cluster-issuer annotation",
        type: "checkbox",
        hint: "The ingress-shim creates its own Certificate from that annotation. Together with a hand-written one you get two objects managing the same names.",
      },
    ],
  },
];

export const readCertificateSpec = (data: FormData): CertificateSpec => ({
  name: readText(data, "name", "certificate"),
  namespace: readText(data, "namespace", "default"),
  secretName: readText(data, "secretName", "tls"),
  dnsNames: readList(data, "dnsNames"),
  commonName: readText(data, "commonName"),
  issuerKind: readText(data, "issuerKind", "ClusterIssuer"),
  issuerName: readText(data, "issuerName", "letsencrypt-staging"),
  issuerNamespace: readText(data, "issuerNamespace", "default"),
  acmeEnvironment: readText(data, "acmeEnvironment", "staging"),
  email: readText(data, "email", "platform@example.com"),
  solver: readText(data, "solver", "http01"),
  ingressClassName: readText(data, "ingressClassName", "nginx"),
  dnsProvider: readText(data, "dnsProvider", "cloudflare"),
  dnsSecretName: readText(data, "dnsSecretName", "dns-credentials"),
  dnsSecretKey: readText(data, "dnsSecretKey", "api-token"),
  route53Region: readText(data, "route53Region", "eu-west-1"),
  gcpProject: readText(data, "gcpProject", "my-project"),
  azureSubscriptionId: readText(data, "azureSubscriptionId"),
  azureTenantId: readText(data, "azureTenantId"),
  azureClientId: readText(data, "azureClientId"),
  azureResourceGroup: readText(data, "azureResourceGroup"),
  azureHostedZone: readText(data, "azureHostedZone"),
  keyAlgorithm: readText(data, "keyAlgorithm", "ECDSA-256"),
  rotationPolicy: readText(data, "rotationPolicy", "Always"),
  renewBefore: readText(data, "renewBefore"),
  usages: readText(data, "usages", "default"),
  ingressNamespace: readText(data, "ingressNamespace", "default"),
  shimAnnotation: readBool(data, "shimAnnotation"),
});

// Every one of these tables exists so that a select value never reaches the
// output as text. `generate()` takes a plain string field, so a value with a
// colon or a leading asterisk in it would otherwise be able to produce YAML
// that does not parse. Looking the value up here means an unrecognised choice
// falls back to a known-good constant instead.

const ACME_SERVERS: Record<string, string> = {
  staging: "https://acme-staging-v02.api.letsencrypt.org/directory",
  production: "https://acme-v02.api.letsencrypt.org/directory",
};

const KEY_ALGORITHMS: Record<string, { algorithm: string; size: number }> = {
  "RSA-2048": { algorithm: "RSA", size: 2048 },
  "RSA-4096": { algorithm: "RSA", size: 4096 },
  "ECDSA-256": { algorithm: "ECDSA", size: 256 },
  "ECDSA-384": { algorithm: "ECDSA", size: 384 },
};

const USAGE_SETS: Record<string, string[]> = {
  default: [],
  server: ["digital signature", "key encipherment", "server auth"],
  both: ["digital signature", "key encipherment", "server auth", "client auth"],
};

const issuerKindOf = (spec: CertificateSpec): "Issuer" | "ClusterIssuer" =>
  spec.issuerKind === "Issuer" ? "Issuer" : "ClusterIssuer";

const hasWildcard = (spec: CertificateSpec): boolean =>
  spec.dnsNames.some((name) => name.startsWith("*."));

/**
 * The ways this pair of objects is broken, as sentences.
 *
 * All of these produce valid YAML and valid objects that the API server
 * accepts without complaint, so nothing downstream of this page would report
 * them. They are counted against the validation strip for the same reason the
 * PDB generator counts an unsatisfiable budget: a green tick on the exact
 * failure the page exists to catch is worse than no tick at all.
 */
export const certificateProblems = (spec: CertificateSpec): string[] => {
  const problems: string[] = [];
  const kind = issuerKindOf(spec);

  if (kind === "Issuer" && spec.issuerNamespace !== spec.namespace) {
    problems.push(
      `The Issuer is in ${spec.issuerNamespace} and the Certificate is in ${spec.namespace}. issuerRef has no namespace field, so this Certificate will look for an Issuer called ${spec.issuerName} in ${spec.namespace}, not find one, and stay at Ready: False.`,
    );
  }

  if (hasWildcard(spec) && spec.solver === "http01") {
    problems.push(
      "A wildcard name cannot be validated by an HTTP01 challenge. There is no single host to serve the token from, so the order fails at the authorization step. Only DNS01 can issue a wildcard.",
    );
  }

  if (spec.ingressNamespace !== spec.namespace) {
    problems.push(
      `The Secret is written into ${spec.namespace} and the Ingress is in ${spec.ingressNamespace}. An Ingress can only reference a Secret in its own namespace, so it will serve the ingress controller's default certificate instead and the browser error will name that controller rather than anything here.`,
    );
  }

  if (spec.shimAnnotation) {
    problems.push(
      "The Ingress also carries a cert-manager.io/cluster-issuer annotation, so the ingress-shim will create its own Certificate for the same host. Two Certificate objects then manage overlapping names, each renewing over the other, and both count against the duplicate certificate limit.",
    );
  }

  if (spec.commonName !== "" && spec.commonName.length > 64) {
    problems.push(
      `The common name is ${spec.commonName.length} characters. The CN field is limited to 64, so the CSR is rejected. Remove it: the name still appears in the SANs, which is where browsers read it from.`,
    );
  }

  if (spec.commonName !== "" && !spec.dnsNames.includes(spec.commonName)) {
    problems.push(
      `The common name ${spec.commonName} is not one of the DNS names. Let's Encrypt requires the CN to also be present as a SAN, so the order is refused at creation.`,
    );
  }

  if (spec.dnsNames.length === 0 && spec.commonName === "") {
    problems.push("There are no DNS names and no common name, so there is nothing to issue a certificate for.");
  }

  return problems;
};

export const generateCertificate = (spec: CertificateSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const kind = issuerKindOf(spec);
  const server = ACME_SERVERS[spec.acmeEnvironment] ?? ACME_SERVERS.staging;
  const key = KEY_ALGORITHMS[spec.keyAlgorithm] ?? KEY_ALGORITHMS["ECDSA-256"];
  const usages = USAGE_SETS[spec.usages] ?? [];

  // --- document 1: the issuer ---------------------------------------------
  p("apiVersion: cert-manager.io/v1");
  p(`kind: ${kind}`);
  p("metadata:");
  p(`  name: ${scalar(spec.issuerName)}`);
  if (kind === "Issuer") {
    p("  # An Issuer is namespaced. A Certificate's issuerRef has no namespace");
    p("  # field, so this has to be the Certificate's own namespace.");
    p(`  namespace: ${scalar(spec.issuerNamespace)}`);
  } else {
    p("  # A ClusterIssuer is cluster-scoped, so it has no namespace and every");
    p("  # namespace can reference it.");
  }
  p("spec:");
  p("  acme:");
  p(`    server: ${server}`);
  p(`    email: ${scalar(spec.email)}`);
  p("    privateKeySecretRef:");
  p("      # The ACME account key, not the certificate key. cert-manager");
  if (kind === "ClusterIssuer") {
    p("      # creates this Secret in its own namespace, cert-manager by");
    p("      # default, because a ClusterIssuer has no namespace of its own.");
  } else {
    p("      # creates this Secret in the namespace above.");
  }
  p(`      name: ${scalar(`${spec.issuerName}-account-key`)}`);
  p("    solvers:");

  if (spec.solver === "dns01") {
    p("      - dns01:");
    p("          # The challenge is a TXT record at _acme-challenge.<name>.");
    p("          # A wildcard *.example.com is validated at");
    p("          # _acme-challenge.example.com, the same record as the apex.");

    if (spec.dnsProvider === "route53") {
      p("          route53:");
      p(`            region: ${scalar(spec.route53Region)}`);
      p("            # On EKS, delete both of these and give the cert-manager");
      p("            # service account an IAM role instead (IRSA or Pod");
      p("            # Identity). Long-lived access keys in a Secret are the");
      p("            # fallback, not the recommendation.");
      p("            accessKeyIDSecretRef:");
      p(`              name: ${scalar(spec.dnsSecretName)}`);
      p("              key: access-key-id");
      p("            secretAccessKeySecretRef:");
      p(`              name: ${scalar(spec.dnsSecretName)}`);
      p(`              key: ${scalar(spec.dnsSecretKey)}`);
    } else if (spec.dnsProvider === "clouddns") {
      p("          cloudDNS:");
      p(`            project: ${scalar(spec.gcpProject)}`);
      p("            serviceAccountSecretRef:");
      p(`              name: ${scalar(spec.dnsSecretName)}`);
      p(`              key: ${scalar(spec.dnsSecretKey)}`);
    } else if (spec.dnsProvider === "azuredns") {
      p("          azureDNS:");
      p(`            subscriptionID: ${scalar(spec.azureSubscriptionId)}`);
      p(`            tenantID: ${scalar(spec.azureTenantId)}`);
      p(`            clientID: ${scalar(spec.azureClientId)}`);
      p("            clientSecretSecretRef:");
      p(`              name: ${scalar(spec.dnsSecretName)}`);
      p(`              key: ${scalar(spec.dnsSecretKey)}`);
      p(`            resourceGroupName: ${scalar(spec.azureResourceGroup)}`);
      p(`            hostedZoneName: ${scalar(spec.azureHostedZone)}`);
      p("            environment: AzurePublicCloud");
    } else {
      p("          cloudflare:");
      p("            # An API token scoped to Zone:DNS:Edit on this zone. The");
      p("            # older apiKeySecretRef takes a global key, which can do");
      p("            # anything to the account.");
      p("            apiTokenSecretRef:");
      p(`              name: ${scalar(spec.dnsSecretName)}`);
      p(`              key: ${scalar(spec.dnsSecretKey)}`);
    }
  } else {
    p("      - http01:");
    p("          ingress:");
    p("            # cert-manager creates a temporary pod, Service and Ingress");
    p("            # to serve the token at /.well-known/acme-challenge/. The CA");
    p("            # fetches it over plain HTTP on port 80, from the public");
    p("            # internet, so this only works on a cluster that is exposed.");
    p("            # On charts older than cert-manager 1.12 this field is");
    p("            # called `class` instead of `ingressClassName`.");
    p(`            ingressClassName: ${scalar(spec.ingressClassName)}`);
  }

  // --- document 2: the certificate ----------------------------------------
  p("---");
  p("apiVersion: cert-manager.io/v1");
  p("kind: Certificate");
  p("metadata:");
  p(`  name: ${scalar(spec.name)}`);
  p(`  namespace: ${scalar(spec.namespace)}`);
  p("spec:");
  p("  # cert-manager writes this Secret into the namespace above, with type");
  p("  # kubernetes.io/tls. The Ingress that mounts it has to be in that same");
  p("  # namespace: Secrets are not readable across namespaces.");
  p(`  secretName: ${scalar(spec.secretName)}`);
  p("  issuerRef:");
  p(`    name: ${scalar(spec.issuerName)}`);
  p(`    kind: ${kind}`);
  p("    # group is only needed for issuers outside cert-manager itself, but");
  p("    # writing it out makes the point that there is no namespace field");
  if (kind === "Issuer") {
    p("    # here: this Issuer is looked up in this Certificate's namespace.");
  } else {
    p("    # here: a ClusterIssuer is found from any namespace.");
  }
  p("    group: cert-manager.io");

  if (hasWildcard(spec) && spec.solver === "http01") {
    p("  # A wildcard name cannot be validated by HTTP01: there is no single");
    p("  # host to serve the token from. Switch the solver above to DNS01.");
  }
  p("  dnsNames:");
  if (spec.dnsNames.length === 0) {
    p("    # Nothing to issue. These are the SANs, and they are the only names");
    p("    # a browser looks at.");
    p("    []");
  } else {
    spec.dnsNames.forEach((name) => p(`    - ${scalar(name)}`));
  }

  if (spec.commonName !== "") {
    p("  # Deprecated, capped at 64 characters, and ignored by every browser");
    p("  # since 2017. It must also appear in dnsNames above.");
    p(`  commonName: ${scalar(spec.commonName)}`);
  }

  if (spec.renewBefore !== "") {
    p("  # Without this, renewal starts two thirds of the way through the");
    p("  # lifetime, which is day 60 of a 90 day Let's Encrypt certificate.");
    p(`  renewBefore: ${scalar(spec.renewBefore)}`);
  }

  p("  privateKey:");
  p(`    algorithm: ${key.algorithm}`);
  p(`    size: ${key.size}`);
  if (spec.rotationPolicy === "Never") {
    p("    # Never reuses the existing private key on every renewal, so the");
    p("    # key in this Secret can outlive several certificates.");
    p("    rotationPolicy: Never");
  } else {
    p("    # Always generates a fresh key on each renewal. Anything that pins");
    p("    # the public key, such as HPKP or a pinned client, breaks on the");
    p("    # renewal rather than at deploy time.");
    p("    rotationPolicy: Always");
  }

  if (usages.length > 0) {
    p("  # A public ACME CA sets its own usages and ignores these. They matter");
    p("  # when the issuer is a private CA.");
    p("  usages:");
    usages.forEach((usage) => p(`    - ${usage}`));
  }

  return `${out.join("\n")}\n`;
};

export const certificateNotes = (spec: CertificateSpec): string[] => {
  const notes: string[] = [];
  const kind = issuerKindOf(spec);
  const wildcard = hasWildcard(spec);

  // The namespace rule goes first on every render, including the correct one.
  // It is the mistake this page is most likely to prevent, and it is not
  // visible anywhere in the object, because the field that would have shown it
  // does not exist.
  if (kind === "Issuer") {
    notes.push(
      spec.issuerNamespace === spec.namespace
        ? `issuerRef has no namespace field. A kind: Issuer is always resolved in the Certificate's own namespace, which is why the Issuer above is in ${spec.namespace} and has to stay there. Copy this Certificate into another namespace and it silently looks for an Issuer of the same name there instead, finds nothing, and reports Ready: False with no mention of the namespace anywhere in the event.`
        : `The Issuer is in ${spec.issuerNamespace} and the Certificate is in ${spec.namespace}. This cannot work. issuerRef has no namespace field, so a kind: Issuer is always resolved in the Certificate's own namespace: cert-manager will look for ${spec.issuerName} in ${spec.namespace}, not find it, and leave the Certificate at Ready: False. Either move the Issuer, or change it to a ClusterIssuer, which is cluster-scoped and resolves from anywhere.`,
    );
  } else {
    notes.push(
      "A ClusterIssuer is cluster-scoped, so any namespace can reference it and this Certificate keeps working wherever it is applied. The cost is that its Secrets, both the ACME account key and any DNS credentials, are read from cert-manager's own namespace (cert-manager, unless --cluster-resource-namespace says otherwise), not from this Certificate's namespace. Putting the DNS token next to the Certificate is the usual reason a ClusterIssuer cannot see its credentials.",
    );
  }

  if (spec.ingressNamespace !== spec.namespace) {
    notes.push(
      `The Secret ${spec.secretName} is written into ${spec.namespace}, and the Ingress you named is in ${spec.ingressNamespace}. An Ingress can only reference a Secret in its own namespace, so that Ingress will fall back to the ingress controller's default certificate and the browser will show an error naming the controller, not this certificate. Certificates do not cross namespaces: if two namespaces need the same certificate, either issue it twice or copy the Secret with a tool built for it.`,
    );
  }

  if (spec.solver === "http01") {
    notes.push(
      "HTTP01 works by cert-manager creating a temporary pod, Service and Ingress, and the CA fetching a token from http://<name>/.well-known/acme-challenge/<token>. That means the name has to resolve publicly and the ingress controller has to answer on port 80 from the internet. An internal-only cluster, a load balancer that only listens on 443, or a WAF rule in front of the path all fail here, and the failure looks identical to a DNS problem.",
    );
    if (wildcard) {
      notes.push(
        "One of the DNS names is a wildcard, and HTTP01 cannot issue one. There is no single host to serve the token from, so the authorization is refused before any challenge is attempted. DNS01 is the only solver that can do a wildcard.",
      );
    }
  } else {
    notes.push(
      `DNS01 writes a TXT record at _acme-challenge.<name> and waits for it to propagate, so it needs credentials for the zone in the Secret ${spec.dnsSecretName}. It is the only solver that can issue a wildcard, and the only one that works when the cluster is not reachable from the internet. Two things make it look broken when it is not: propagation on a slow provider can take several minutes per name, and a split-horizon setup where cert-manager queries an internal resolver never sees the record it just wrote on the public zone.`,
    );
  }

  if (spec.acmeEnvironment === "production") {
    notes.push(
      "This points at Let's Encrypt production. The limits are 50 certificates per registered domain per week and 5 duplicate certificates, meaning the same exact set of names, per week. There is no appeal and no reset: hitting either means waiting out a rolling week. A reconcile loop that reissues, or a Certificate deleted and recreated a few times while debugging, burns the duplicate limit in an afternoon. Get it working on staging first.",
    );
  } else {
    notes.push(
      "This points at the Let's Encrypt staging endpoint, which is the right place to get the plumbing working. Staging certificates are signed by a root no browser trusts, so a browser warning is the expected result and not evidence of a problem. When it issues cleanly here, change the server to https://acme-v02.api.letsencrypt.org/directory. Note that switching also needs a new account key Secret, because the two environments have separate accounts.",
    );
  }

  // The issuer's name is free text and the server URL is a select, so the two
  // drift apart the moment someone switches environment without renaming. It
  // is cosmetic until an incident, when the object called letsencrypt-prod is
  // the one quietly issuing untrusted certificates.
  const namesStaging = /stag/i.test(spec.issuerName);
  const namesProduction = /prod/i.test(spec.issuerName);
  if (
    (spec.acmeEnvironment === "production" && namesStaging) ||
    (spec.acmeEnvironment === "staging" && namesProduction)
  ) {
    notes.push(
      `The issuer is called ${spec.issuerName} and points at the Let's Encrypt ${spec.acmeEnvironment} endpoint. Rename one of them. Keep both issuers as separate objects with separate account key Secrets rather than editing one in place, because the two environments are separate ACME accounts and reusing the account key Secret across them fails registration in a way that reads as a network problem.`,
    );
  }

  if (spec.shimAnnotation) {
    notes.push(
      "The Ingress also carries a cert-manager.io/cluster-issuer annotation. That annotation is the ingress-shim, and it makes cert-manager create its own Certificate object named after the Ingress TLS entry. With a hand-written Certificate as well, you get two objects issuing for the same names: they take turns writing the Secret, both count against the duplicate certificate limit, and deleting one of them appears to fix it until the other renews. Pick one. The annotation is the lower-effort route; a hand-written Certificate is the one that lets you set the key algorithm, rotation policy and renewal window.",
    );
  }

  if (spec.rotationPolicy === "Never") {
    notes.push(
      "rotationPolicy: Never reuses the existing private key on every renewal, so one key can sit in that Secret for years across a dozen certificates. It is what cert-manager did by default for most of its life, and it is not what a security review expects when it asks how often keys are rotated. Always issues a fresh key each time, at the cost of breaking anything that pins the public key.",
    );
  }

  if (spec.renewBefore === "") {
    notes.push(
      "renewBefore is not set, so cert-manager renews two thirds of the way through the lifetime. Let's Encrypt issues for 90 days, which puts renewal at about day 60 and leaves 30 days of margin for a broken solver to be noticed and fixed. Shortening that margin is usually the wrong direction: the failure you are protecting against is a DNS credential that expired months ago and nobody noticed.",
    );
  }

  if (spec.commonName !== "") {
    notes.push(
      "commonName is set. It is capped at 64 characters, which is shorter than plenty of real hostnames, and it is deprecated: browsers have read names from the SAN list and ignored the CN since around 2017. Let's Encrypt also requires the CN to appear in dnsNames, so it can never carry a name the SANs do not already have. The only reason to set it is a legacy client that reads CN, and the only cost of leaving it out is nothing.",
    );
  }

  notes.push(
    "When it does not issue, the status is spread across four objects and each one only points at the next. kubectl describe certificate <name> gives the condition and the name of the CertificateRequest; kubectl describe certificaterequest <name> gives the Order; kubectl describe order <name> lists the Challenges; kubectl describe challenge <name> finally holds the actual reason, which is usually a 404 from the token URL or a TXT record the CA could not see. Stopping at the Certificate is why this often reads as no error at all.",
  );

  notes.push(
    `The Secret ${spec.secretName} existing is not proof the certificate issued. cert-manager can write a temporary self-signed certificate so an Ingress has something to serve while the real one is being obtained, and deleting a Certificate does not delete its Secret unless cert-manager runs with --enable-certificate-owner-ref. Check the Ready condition on the Certificate, not the presence of the Secret.`,
  );

  return notes;
};
