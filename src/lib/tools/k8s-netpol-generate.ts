// NetworkPolicy generator.
//
// The output is checked by netpol.ts, the analyzer already on this site, so
// the two cannot drift: a policy this generator emits that trips a rule shows
// up on our own page first. That matters more here than anywhere else,
// because the mistakes a NetworkPolicy invites are all silent.
//
// The three that this form is shaped around:
//
//  - **DNS.** The moment a pod is selected by any policy with an Egress
//    policyType, all its egress is denied except what is listed. Nothing
//    resolves, and every failure looks like the other service being down. The
//    DNS rule is on by default here and the form makes turning it off
//    deliberate.
//  - **AND versus OR.** `podSelector` and `namespaceSelector` inside one list
//    item are ANDed. As two separate items they are ORed. Same fields, same
//    indentation depth, completely different policy, and the wrong one is
//    usually far wider than intended.
//  - **Empty versus absent.** `podSelector: {}` selects every pod in the
//    namespace. Omitting the key entirely, inside a `from` block, means
//    something different again. An empty selector is the most powerful thing
//    you can write and it looks like a placeholder.

import {
  readBool,
  readList,
  readPairs,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface NetPolSpec {
  name: string;
  namespace: string;
  targetLabels: Array<[string, string]>;
  direction: string;
  fromPodLabels: Array<[string, string]>;
  fromNamespaceLabels: Array<[string, string]>;
  combineWith: string;
  fromCidr: string[];
  ports: string[];
  allowDns: boolean;
  toPodLabels: Array<[string, string]>;
  toCidr: string[];
  blockMetadata: boolean;
}

/** The link-local address that serves cloud instance credentials. */
export const METADATA_ENDPOINT = "169.254.169.254/32";

export const NETPOL_SECTIONS: SpecSection[] = [
  {
    legend: "Policy",
    fields: [
      { name: "name", label: "Name", value: "api-policy" },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "targetLabels",
        label: "Applies to pods with these labels",
        type: "textarea",
        rows: 2,
        value: "app=api",
        hint: "One key=value per line. Leave empty to select every pod in the namespace, which is how a default-deny is written.",
      },
      {
        name: "direction",
        label: "Direction",
        type: "select",
        value: "both",
        options: [
          { value: "ingress", label: "Ingress only: control what reaches these pods" },
          { value: "egress", label: "Egress only: control where these pods can reach" },
          { value: "both", label: "Both" },
        ],
      },
    ],
  },
  {
    legend: "Ingress: who may connect in",
    hint: "Leave everything here empty and the policy denies all inbound traffic to the selected pods.",
    fields: [
      {
        name: "fromPodLabels",
        label: "From pods with these labels",
        type: "textarea",
        rows: 2,
        value: "app=frontend",
        hint: "One key=value per line.",
      },
      {
        name: "fromNamespaceLabels",
        label: "From namespaces with these labels",
        type: "textarea",
        rows: 2,
        placeholder: "kubernetes.io/metadata.name=prod",
        hint: "Every namespace carries kubernetes.io/metadata.name automatically, so that is the reliable way to name one.",
      },
      {
        name: "combineWith",
        label: "When both are set, combine them with",
        type: "select",
        value: "and",
        options: [
          { value: "and", label: "AND: pods with those labels, in those namespaces" },
          { value: "or", label: "OR: those pods anywhere, plus everything in those namespaces" },
        ],
        hint: "This is the difference between one list item and two. OR is almost always wider than intended.",
      },
      {
        name: "fromCidr",
        label: "From these CIDR ranges",
        type: "textarea",
        rows: 2,
        placeholder: "10.0.0.0/8",
        hint: "One per line. Note that a CIDR rule sees the source address after any SNAT, which often means the node rather than the original client.",
      },
      {
        name: "ports",
        label: "On these ports",
        type: "textarea",
        rows: 2,
        value: "8080/TCP",
        hint: "One port/protocol per line. Leave empty to allow every port.",
      },
    ],
  },
  {
    legend: "Egress: where these pods may reach",
    fields: [
      {
        name: "allowDns",
        label: "Allow DNS to kube-dns",
        type: "checkbox",
        checked: true,
        hint: "Turn this off and nothing the pod does will resolve a name. This is the mistake, not an optional extra.",
      },
      {
        name: "toPodLabels",
        label: "To pods with these labels",
        type: "textarea",
        rows: 2,
        value: "app=database",
      },
      {
        name: "toCidr",
        label: "To these CIDR ranges",
        type: "textarea",
        rows: 2,
        placeholder: "0.0.0.0/0",
      },
      {
        name: "blockMetadata",
        label: "Exclude the cloud metadata endpoint from any CIDR rule",
        type: "checkbox",
        checked: true,
        hint: `Adds ${METADATA_ENDPOINT} to except. Without it, a rule allowing 0.0.0.0/0 also allows the node's instance credentials.`,
      },
    ],
  },
];

export const readNetPolSpec = (data: FormData): NetPolSpec => ({
  name: readText(data, "name", "policy"),
  namespace: readText(data, "namespace", "default"),
  targetLabels: readPairs(data, "targetLabels"),
  direction: readText(data, "direction", "both"),
  fromPodLabels: readPairs(data, "fromPodLabels"),
  fromNamespaceLabels: readPairs(data, "fromNamespaceLabels"),
  combineWith: readText(data, "combineWith", "and"),
  fromCidr: readList(data, "fromCidr"),
  ports: readList(data, "ports"),
  allowDns: readBool(data, "allowDns"),
  toPodLabels: readPairs(data, "toPodLabels"),
  toCidr: readList(data, "toCidr"),
  blockMetadata: readBool(data, "blockMetadata"),
});

const labelBlock = (pairs: Array<[string, string]>, indent: string): string[] => [
  `${indent}matchLabels:`,
  ...pairs.map(([k, v]) => `${indent}  ${k}: ${yamlScalar(v)}`),
];

const portBlock = (ports: string[], indent: string): string[] => {
  if (ports.length === 0) return [];
  const out = [`${indent}ports:`];
  for (const entry of ports) {
    const [port, protocol] = entry.split("/");
    out.push(`${indent}  - port: ${/^[0-9]+$/.test(port) ? port : yamlScalar(port)}`);
    out.push(`${indent}    protocol: ${(protocol ?? "TCP").toUpperCase()}`);
  }
  return out;
};

export const generateNetPol = (spec: NetPolSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const doesIngress = spec.direction === "ingress" || spec.direction === "both";
  const doesEgress = spec.direction === "egress" || spec.direction === "both";

  p("apiVersion: networking.k8s.io/v1");
  p("kind: NetworkPolicy");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");

  if (spec.targetLabels.length === 0) {
    p("  # An empty selector is every pod in the namespace. This is deliberate");
    p("  # here, and it is the widest thing you can write.");
    p("  podSelector: {}");
  } else {
    p("  podSelector:");
    labelBlock(spec.targetLabels, "    ").forEach(p);
  }

  // policyTypes is written out rather than left to be inferred. Inference
  // reads the presence of rule blocks, so an empty egress list with no
  // policyTypes is not a deny, it is nothing at all.
  const types = [doesIngress ? "Ingress" : null, doesEgress ? "Egress" : null].filter(Boolean);
  p(`  policyTypes: [${types.join(", ")}]`);

  if (doesIngress) {
    const hasPods = spec.fromPodLabels.length > 0;
    const hasNamespaces = spec.fromNamespaceLabels.length > 0;
    const hasCidr = spec.fromCidr.length > 0;

    if (!hasPods && !hasNamespaces && !hasCidr) {
      p("  # No sources listed, so nothing may connect in. This is a deny.");
      p("  ingress: []");
    } else {
      p("  ingress:");
      p("    - from:");

      if (spec.combineWith === "and" && hasPods && hasNamespaces) {
        // One list item: the two selectors are ANDed.
        p("        # One list item, so these are ANDed: pods with these labels,");
        p("        # and only in namespaces with those labels.");
        p("        - namespaceSelector:");
        labelBlock(spec.fromNamespaceLabels, "            ").forEach(p);
        p("          podSelector:");
        labelBlock(spec.fromPodLabels, "            ").forEach(p);
      } else {
        // Separate list items: ORed.
        if (hasNamespaces) {
          p("        - namespaceSelector:");
          labelBlock(spec.fromNamespaceLabels, "            ").forEach(p);
        }
        if (hasPods) {
          p("        - podSelector:");
          labelBlock(spec.fromPodLabels, "            ").forEach(p);
        }
      }

      for (const cidr of spec.fromCidr) {
        p("        - ipBlock:");
        p(`            cidr: ${yamlScalar(cidr)}`);
        if (spec.blockMetadata && cidr !== METADATA_ENDPOINT) {
          p("            except:");
          p(`              - ${METADATA_ENDPOINT}`);
        }
      }

      portBlock(spec.ports, "      ").forEach(p);
    }
  }

  if (doesEgress) {
    const rules: string[][] = [];

    if (spec.allowDns) {
      // kube-dns lives in kube-system and is reached on 53 over both
      // protocols. UDP alone is not enough: a response over 512 bytes, which
      // is common for SRV records and for a namespace with many services,
      // falls back to TCP.
      rules.push([
        "    # DNS. Without this rule nothing in the pod resolves a name, and",
        "    # every failure downstream looks like the other service is down.",
        "    - to:",
        "        - namespaceSelector:",
        "            matchLabels:",
        "              kubernetes.io/metadata.name: kube-system",
        "          podSelector:",
        "            matchLabels:",
        "              k8s-app: kube-dns",
        "      ports:",
        "        - port: 53",
        "          protocol: UDP",
        "        - port: 53",
        "          protocol: TCP",
      ]);
    }

    if (spec.toPodLabels.length > 0) {
      rules.push([
        "    - to:",
        "        - podSelector:",
        ...labelBlock(spec.toPodLabels, "            "),
      ]);
    }

    for (const cidr of spec.toCidr) {
      const block = ["    - to:", "        - ipBlock:", `            cidr: ${yamlScalar(cidr)}`];
      if (spec.blockMetadata && cidr !== METADATA_ENDPOINT) {
        block.push("            except:");
        block.push(`              - ${METADATA_ENDPOINT}`);
      }
      rules.push(block);
    }

    if (rules.length === 0) {
      p("  # No destinations listed, so all outbound traffic is denied.");
      p("  egress: []");
    } else {
      p("  egress:");
      rules.forEach((rule) => rule.forEach(p));
    }
  }

  return `${out.join("\n")}\n`;
};

export const netPolNotes = (spec: NetPolSpec): string[] => {
  const notes: string[] = [];
  const doesEgress = spec.direction === "egress" || spec.direction === "both";

  if (doesEgress && !spec.allowDns) {
    notes.push(
      "This policy takes over egress for the selected pods and does not allow DNS. Every name lookup fails from the moment it is applied, including the ones your application makes to services it is otherwise permitted to reach. This is the single most common way a NetworkPolicy breaks an application, and it produces connection timeouts rather than anything mentioning DNS.",
    );
  }

  if (spec.targetLabels.length === 0) {
    notes.push(
      "The podSelector is empty, so this applies to every pod in the namespace. That is correct for a deliberate default-deny and a surprise otherwise, because an empty selector looks like a field waiting to be filled in.",
    );
  }

  if (
    spec.combineWith === "or" &&
    spec.fromPodLabels.length > 0 &&
    spec.fromNamespaceLabels.length > 0
  ) {
    notes.push(
      "The two ingress selectors are separate list items, so they are ORed: any pod with those labels in any namespace, plus every pod in the named namespaces regardless of its labels. If you meant only those pods in only those namespaces, switch to AND, which puts both selectors in one list item.",
    );
  }

  if (spec.toCidr.some((c) => c === "0.0.0.0/0")) {
    notes.push(
      spec.blockMetadata
        ? `Egress to 0.0.0.0/0 is allowed with ${METADATA_ENDPOINT} excluded. That exception is what stops a compromised pod reading the node's cloud instance credentials, which on most managed clusters are enough to reach other resources in the account.`
        : `Egress to 0.0.0.0/0 includes ${METADATA_ENDPOINT}, the cloud metadata endpoint. Any process in the pod can read the node's instance credentials from it. Turn on the metadata exclusion.`,
    );
  }

  if (spec.fromCidr.length > 0) {
    notes.push(
      "An ipBlock rule matches the source address as the node sees it. Where traffic has been through a load balancer or SNAT, that is the node or the load balancer address rather than the original client, so a CIDR rule written against real client addresses often matches nothing.",
    );
  }

  notes.push(
    "NetworkPolicy is enforced by the CNI plugin, not by Kubernetes. On a cluster whose CNI does not implement it, including plain flannel, the object is accepted and stored and does nothing at all. Confirm your CNI enforces policy before relying on this.",
  );

  if (spec.ports.length === 0 && (spec.direction === "ingress" || spec.direction === "both")) {
    notes.push(
      "No ports are listed on the ingress rule, so every port on the selected pods is reachable from the permitted sources. That is often intended and worth stating.",
    );
  }

  return notes;
};
