// Service generator.
//
// A Service is six lines and the six lines decide whether traffic arrives at
// all. What this form is built around:
//
//  - **The selector matches pod labels**, at spec.template.metadata.labels,
//    not the Deployment's own metadata.labels. Copying the wrong block gives
//    a Service with no endpoints, which reports healthy and refuses every
//    connection. This site already has a checker for that; here the form
//    simply keeps the two straight.
//  - **A NodePort cannot be any port you like.** The range is 30000 to 32767.
//    People translating a docker -p 8080:80 reach for NodePort 8080 and the
//    object is rejected.
//  - **externalTrafficPolicy: Local preserves the client IP and breaks
//    balancing.** Traffic is only sent to nodes actually running a pod, so
//    with fewer pods than nodes the load is uneven, and a node with no pod
//    blackholes its share unless the load balancer health checks catch up.
//  - **A headless Service is not a broken Service.** clusterIP: None means no
//    virtual IP and DNS returns the pod addresses directly, which is what a
//    StatefulSet needs and what a client-side load balancer wants.

import {
  readBool,
  readList,
  readNumber,
  readPairs,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface ServiceSpec {
  name: string;
  namespace: string;
  type: string;
  selectorLabels: Array<[string, string]>;
  ports: string[];
  externalName: string;
  externalTrafficPolicy: string;
  sessionAffinity: boolean;
  headless: boolean;
  publishNotReady: boolean;
}

export const NODEPORT_MIN = 30000;
export const NODEPORT_MAX = 32767;

export const SERVICE_SECTIONS: SpecSection[] = [
  {
    legend: "Service",
    fields: [
      { name: "name", label: "Name", value: "api" },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "type",
        label: "Type",
        type: "select",
        value: "ClusterIP",
        options: [
          { value: "ClusterIP", label: "ClusterIP: reachable inside the cluster" },
          { value: "NodePort", label: "NodePort: a port on every node" },
          { value: "LoadBalancer", label: "LoadBalancer: a cloud load balancer" },
          { value: "ExternalName", label: "ExternalName: a DNS alias, no proxying" },
        ],
      },
      {
        name: "selectorLabels",
        label: "Select pods with these labels",
        type: "textarea",
        rows: 2,
        value: "app.kubernetes.io/name=api",
        hint: "These must match spec.template.metadata.labels on the workload, not the Deployment's own metadata.labels.",
      },
      {
        name: "ports",
        label: "Ports",
        type: "textarea",
        rows: 3,
        value: "80:8080/TCP",
        hint: "One per line as port:targetPort/protocol. targetPort may be a name such as http, which is resolved against the container's declared port names.",
      },
      {
        name: "externalName",
        label: "External DNS name",
        placeholder: "db.example.com",
        hint: "ExternalName only. Returns a CNAME and does no proxying, so no ports and no selector apply.",
      },
    ],
  },
  {
    legend: "Behaviour",
    fields: [
      {
        name: "headless",
        label: "Headless (clusterIP: None)",
        type: "checkbox",
        hint: "No virtual IP. DNS returns the pod addresses directly, which is what a StatefulSet needs.",
      },
      {
        name: "externalTrafficPolicy",
        label: "External traffic policy",
        type: "select",
        value: "Cluster",
        options: [
          { value: "Cluster", label: "Cluster: even spread, client IP is lost" },
          { value: "Local", label: "Local: client IP preserved, uneven spread" },
        ],
        hint: "NodePort and LoadBalancer only.",
      },
      {
        name: "sessionAffinity",
        label: "Sticky sessions by client IP",
        type: "checkbox",
        hint: "Affinity is per client IP, so everything behind one NAT gateway lands on the same pod.",
      },
      {
        name: "publishNotReady",
        label: "Publish addresses of not-ready pods",
        type: "checkbox",
        hint: "Needed by some clustered databases that must find their peers before any of them is Ready.",
      },
    ],
  },
];

export const readServiceSpec = (data: FormData): ServiceSpec => ({
  name: readText(data, "name", "service"),
  namespace: readText(data, "namespace", "default"),
  type: readText(data, "type", "ClusterIP"),
  selectorLabels: readPairs(data, "selectorLabels"),
  ports: readList(data, "ports"),
  externalName: readText(data, "externalName"),
  externalTrafficPolicy: readText(data, "externalTrafficPolicy", "Cluster"),
  sessionAffinity: readBool(data, "sessionAffinity"),
  headless: readBool(data, "headless"),
  publishNotReady: readBool(data, "publishNotReady"),
});

interface ParsedPort {
  port: number;
  targetPort: string;
  protocol: string;
  nodePort?: number;
}

/** `80:8080/TCP`, `80/UDP`, `443:https`, or `80:8080:30080`. */
export const parseServicePort = (raw: string): ParsedPort | null => {
  const [spec, proto] = raw.split("/");
  const parts = spec.split(":").map((s) => s.trim());
  const port = Number(parts[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  return {
    port,
    // targetPort defaults to the service port when omitted, which is the
    // Kubernetes behaviour and a common surprise: it does not default to
    // whatever the container declared.
    targetPort: parts[1] && parts[1] !== "" ? parts[1] : String(port),
    protocol: (proto ?? "TCP").toUpperCase(),
    nodePort: parts[2] ? Number(parts[2]) : undefined,
  };
};

export const generateService = (spec: ServiceSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("apiVersion: v1");
  p("kind: Service");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");

  if (spec.type === "ExternalName") {
    p("  type: ExternalName");
    p(`  externalName: ${yamlScalar(spec.externalName || "example.com")}`);
    return `${out.join("\n")}\n`;
  }

  p(`  type: ${yamlScalar(spec.type)}`);
  if (spec.headless) {
    p("  # No virtual IP. DNS returns the pod addresses directly.");
    p("  clusterIP: None");
  }
  if (spec.publishNotReady) p("  publishNotReadyAddresses: true");
  if (spec.sessionAffinity) {
    p("  sessionAffinity: ClientIP");
    p("  sessionAffinityConfig:");
    p("    clientIP:");
    p("      timeoutSeconds: 10800");
  }
  if (spec.type === "NodePort" || spec.type === "LoadBalancer") {
    p(`  externalTrafficPolicy: ${yamlScalar(spec.externalTrafficPolicy)}`);
  }

  p("  selector:");
  if (spec.selectorLabels.length === 0) {
    p("    # No selector: this Service will have no endpoints and every");
    p("    # connection to it is refused, with no error anywhere.");
  } else {
    spec.selectorLabels.forEach(([k, v]) => p(`    ${k}: ${yamlScalar(v)}`));
  }

  p("  ports:");
  const parsed = spec.ports.map(parseServicePort).filter((x): x is ParsedPort => x !== null);
  const list = parsed.length > 0 ? parsed : [{ port: 80, targetPort: "8080", protocol: "TCP" }];
  list.forEach((port, index) => {
    // The name is required as soon as there is more than one port, and
    // omitting it on a multi-port Service is a rejected object.
    p(`    - name: ${list.length > 1 ? `port-${port.port}` : "http"}`);
    p(`      port: ${port.port}`);
    p(`      targetPort: ${/^[0-9]+$/.test(port.targetPort) ? port.targetPort : yamlScalar(port.targetPort)}`);
    p(`      protocol: ${port.protocol}`);
    if (port.nodePort !== undefined && spec.type === "NodePort") {
      p(`      nodePort: ${port.nodePort}`);
    }
  });

  return `${out.join("\n")}\n`;
};

export const serviceNotes = (spec: ServiceSpec): string[] => {
  const notes: string[] = [];
  const parsed = spec.ports.map(parseServicePort);

  if (spec.type === "ExternalName") {
    notes.push(
      "An ExternalName Service is a CNAME and nothing else. There is no proxying, no load balancing, no port mapping and no TLS handling: the client resolves the name and connects directly. That also means a Service on port 80 aliasing an HTTPS endpoint does not work, because nothing rewrites anything.",
    );
    return notes;
  }

  if (spec.selectorLabels.length === 0) {
    notes.push(
      "There is no selector, so no EndpointSlice is created and every connection is refused. A Service with no endpoints is accepted by the API server, gets a ClusterIP, resolves in DNS and looks entirely healthy in kubectl get svc. The only place it shows is kubectl get endpoints returning <none>.",
    );
  } else {
    notes.push(
      "The selector must match the pod labels at spec.template.metadata.labels. A Deployment carries labels in three places and they are usually written to look identical, so copying the wrong block gives a Service that selects nothing and reports no error.",
    );
  }

  for (const port of parsed) {
    if (!port) continue;
    if (port.nodePort !== undefined && spec.type === "NodePort") {
      if (port.nodePort < NODEPORT_MIN || port.nodePort > NODEPORT_MAX) {
        notes.push(
          `nodePort ${port.nodePort} is outside the allowed range of ${NODEPORT_MIN} to ${NODEPORT_MAX}. The object is rejected. This is what catches anyone translating a docker run -p 8080:80, where the host port could be anything.`,
        );
      }
    }
    if (!/^[0-9]+$/.test(port.targetPort)) {
      notes.push(
        `targetPort ${port.targetPort} is a name, so it is resolved against the ports declared on the container. A numeric targetPort works whether or not the container declared it; a named one that nothing declares means the endpoint is never created. Named ports are worth it because the Service then survives the container's port changing.`,
      );
    }
  }

  if (spec.ports.some((raw) => raw.includes(":") && parseServicePort(raw)?.targetPort === String(parseServicePort(raw)?.port))) {
    notes.push(
      "Where targetPort is omitted it defaults to the same value as port. It does not default to whatever the container happens to listen on, which is the assumption that produces a connection refused indistinguishable from a selector problem.",
    );
  }

  if (spec.type === "NodePort" || spec.type === "LoadBalancer") {
    if (spec.externalTrafficPolicy === "Local") {
      notes.push(
        "externalTrafficPolicy: Local preserves the client source IP, which is usually why people set it, and stops traffic being forwarded between nodes. The cost is balancing: traffic is split evenly across nodes, not across pods, so with three pods spread over ten nodes the seven without a pod drop their share until the load balancer health checks remove them.",
      );
    } else {
      notes.push(
        "externalTrafficPolicy: Cluster spreads traffic evenly but SNATs it, so the application sees the node address rather than the client's. Anything doing IP allowlisting, rate limiting per client or geolocation sees one address per node.",
      );
    }
  }

  if (spec.headless) {
    notes.push(
      "A headless Service has no ClusterIP, so kube-proxy does nothing for it. DNS returns every ready pod address as an A record, and the client picks. That is what a StatefulSet needs for stable per-pod names, and what a gRPC client wants so it can balance across connections rather than being pinned to one pod by a single TCP connection.",
    );
  }

  if (spec.sessionAffinity) {
    notes.push(
      "sessionAffinity: ClientIP is keyed on the source address as the cluster sees it. With externalTrafficPolicy: Cluster that address is the node, so every client entering through the same node is treated as one client. Behind a corporate NAT or a mobile carrier, thousands of users share one address and land on one pod.",
    );
  }

  if (spec.publishNotReady) {
    notes.push(
      "publishNotReadyAddresses puts pods into the endpoints before they are Ready. That is correct for a clustered database whose members must discover each other during startup, and wrong for anything serving user traffic, because the readiness probe stops meaning anything.",
    );
  }

  return notes;
};
