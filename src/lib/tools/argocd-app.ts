// Argo CD Application generator.
//
// The manifest is short and four of its defaults are the opposite of what
// people assume, which is why this is a page rather than a snippet:
//
//  - The Application object must be created in **Argo CD's own namespace**,
//    not in the namespace it deploys to. Applied anywhere else it is stored
//    happily and Argo never sees it, so nothing happens and nothing reports
//    an error.
//  - `prune` is **false** by default. Deleting a manifest from git does not
//    delete the resource from the cluster. It stays, forever, and the
//    Application still shows Synced.
//  - `selfHeal` is **false** by default. A kubectl edit against a
//    GitOps-managed resource is not reverted; the app just reads OutOfSync,
//    which most dashboards show as a colour rather than a page.
//  - Without the `resources-finalizer.argocd.argoproj.io` finalizer, deleting
//    the Application leaves every resource it created running.
//
// The last one is the expensive one: a deleted Application that leaves a full
// environment behind is a bill nobody is looking at any more.

import { readBool, readList, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface ArgoAppSpec {
  name: string;
  argocdNamespace: string;
  project: string;
  repoUrl: string;
  path: string;
  targetRevision: string;
  destinationNamespace: string;
  destinationServer: string;
  automated: boolean;
  prune: boolean;
  selfHeal: boolean;
  createNamespace: boolean;
  cascadeDelete: boolean;
  ignoreReplicas: boolean;
  helmValueFiles: string[];
}

export const ARGO_APP_SECTIONS: SpecSection[] = [
  {
    legend: "Application",
    hint: "This object is created in Argo CD's namespace, not in the namespace it deploys to.",
    fields: [
      { name: "name", label: "Application name", value: "api" },
      {
        name: "argocdNamespace",
        label: "Argo CD namespace",
        value: "argocd",
        hint: "Where Argo CD runs. An Application created anywhere else is ignored silently.",
      },
      {
        name: "project",
        label: "AppProject",
        value: "default",
        hint: "The default project permits any repo and any destination. A real project is how those are restricted.",
      },
    ],
  },
  {
    legend: "Source",
    fields: [
      { name: "repoUrl", label: "Repository URL", value: "https://github.com/example/infra.git", wide: true },
      { name: "path", label: "Path in the repository", value: "manifests/api" },
      {
        name: "targetRevision",
        label: "Target revision",
        value: "HEAD",
        hint: "HEAD tracks the branch tip, so the deployed version changes without anything changing here.",
      },
      {
        name: "helmValueFiles",
        label: "Helm value files",
        type: "textarea",
        rows: 2,
        placeholder: "values-prod.yaml",
        hint: "Optional, one per line. Only used when the path contains a Helm chart.",
      },
    ],
  },
  {
    legend: "Destination",
    fields: [
      {
        name: "destinationServer",
        label: "Cluster API server",
        value: "https://kubernetes.default.svc",
        hint: "This literal string means the cluster Argo CD itself runs in.",
      },
      { name: "destinationNamespace", label: "Namespace", value: "production" },
      {
        name: "createNamespace",
        label: "Create the namespace if it does not exist",
        type: "checkbox",
        checked: true,
        hint: "Without this the first sync fails on every object at once, because the namespace is not there.",
      },
    ],
  },
  {
    legend: "Sync policy",
    hint: "Every option here is off by default in Argo CD. None of them are on unless you put them on.",
    fields: [
      {
        name: "automated",
        label: "Automated sync",
        type: "checkbox",
        checked: true,
        hint: "Off means every change waits for someone to press Sync.",
      },
      {
        name: "prune",
        label: "Prune resources deleted from git",
        type: "checkbox",
        checked: true,
        hint: "Off means deleting a file leaves the resource running in the cluster forever.",
      },
      {
        name: "selfHeal",
        label: "Revert manual changes",
        type: "checkbox",
        checked: true,
        hint: "Off means a kubectl edit sticks and the app just reads OutOfSync.",
      },
      {
        name: "cascadeDelete",
        label: "Delete resources when the Application is deleted",
        type: "checkbox",
        checked: true,
        hint: "Adds the finalizer. Without it, deleting the Application orphans everything it created.",
      },
      {
        name: "ignoreReplicas",
        label: "Ignore replica counts changed by an HPA",
        type: "checkbox",
        checked: true,
        hint: "Without this, an HPA and Argo CD fight over spec.replicas forever.",
      },
    ],
  },
];

export const readArgoAppSpec = (data: FormData): ArgoAppSpec => ({
  name: readText(data, "name", "app"),
  argocdNamespace: readText(data, "argocdNamespace", "argocd"),
  project: readText(data, "project", "default"),
  repoUrl: readText(data, "repoUrl", "https://github.com/example/infra.git"),
  path: readText(data, "path", "."),
  targetRevision: readText(data, "targetRevision", "HEAD"),
  destinationNamespace: readText(data, "destinationNamespace", "default"),
  destinationServer: readText(data, "destinationServer", "https://kubernetes.default.svc"),
  automated: readBool(data, "automated"),
  prune: readBool(data, "prune"),
  selfHeal: readBool(data, "selfHeal"),
  createNamespace: readBool(data, "createNamespace"),
  cascadeDelete: readBool(data, "cascadeDelete"),
  ignoreReplicas: readBool(data, "ignoreReplicas"),
  helmValueFiles: readList(data, "helmValueFiles"),
});

export const generateArgoApp = (spec: ArgoAppSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("apiVersion: argoproj.io/v1alpha1");
  p("kind: Application");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p("  # Argo CD's own namespace. An Application created in the namespace it");
  p("  # deploys to is stored without complaint and never reconciled.");
  p(`  namespace: ${yamlScalar(spec.argocdNamespace)}`);
  if (spec.cascadeDelete) {
    p("  finalizers:");
    p("    # Without this, deleting the Application leaves every resource");
    p("    # it created running in the cluster.");
    p("    - resources-finalizer.argocd.argoproj.io");
  }
  p("spec:");
  p(`  project: ${yamlScalar(spec.project)}`);
  p("  source:");
  p(`    repoURL: ${yamlScalar(spec.repoUrl)}`);
  p(`    path: ${yamlScalar(spec.path)}`);
  p(`    targetRevision: ${yamlScalar(spec.targetRevision)}`);
  if (spec.helmValueFiles.length > 0) {
    p("    helm:");
    p("      valueFiles:");
    spec.helmValueFiles.forEach((file) => p(`        - ${yamlScalar(file)}`));
  }
  p("  destination:");
  p(`    server: ${yamlScalar(spec.destinationServer)}`);
  p(`    namespace: ${yamlScalar(spec.destinationNamespace)}`);

  p("  syncPolicy:");
  if (spec.automated) {
    p("    automated:");
    p(`      prune: ${spec.prune}`);
    p(`      selfHeal: ${spec.selfHeal}`);
  }
  const options: string[] = [];
  if (spec.createNamespace) options.push("CreateNamespace=true");
  if (options.length > 0) {
    p("    syncOptions:");
    options.forEach((option) => p(`      - ${option}`));
  }
  p("    retry:");
  p("      limit: 5");
  p("      backoff:");
  p("        duration: 5s");
  p("        factor: 2");
  p("        maxDuration: 3m");

  if (spec.ignoreReplicas) {
    p("  ignoreDifferences:");
    p("    # An HPA writes spec.replicas. Without this, Argo CD sees the");
    p("    # difference from git, writes the git value back, and the HPA");
    p("    # changes it again. The two fight indefinitely.");
    p("    - group: apps");
    p("      kind: Deployment");
    p("      jsonPointers:");
    p("        - /spec/replicas");
  }

  return `${out.join("\n")}\n`;
};

export const argoAppNotes = (spec: ArgoAppSpec): string[] => {
  const notes: string[] = [];

  notes.push(
    `This Application goes in the ${spec.argocdNamespace} namespace, where Argo CD runs, not in ${spec.destinationNamespace}. Argo CD only watches its own namespace for Application objects by default. Applied to the target namespace it is accepted, stored and never reconciled, and the only symptom is that nothing happens.`,
  );

  if (spec.targetRevision.trim().toUpperCase() === "HEAD" || spec.targetRevision.trim() === "main" || spec.targetRevision.trim() === "master") {
    notes.push(
      `targetRevision is ${spec.targetRevision.trim()}, which tracks the tip of a branch. What is deployed therefore changes when someone merges, with no change to this object and no record here of what is running. That is the intent for a development environment and a problem for production, where a tag or a commit SHA gives you something to roll back to.`,
    );
  }

  if (!spec.automated) {
    notes.push(
      "Automated sync is off, so this is GitOps only in the sense that git is the source. Every change waits for someone to press Sync in the UI or run argocd app sync. That is a reasonable choice for production, and it means drift accumulates silently until the next manual sync.",
    );
  } else {
    if (!spec.prune) {
      notes.push(
        "prune is false, which is the Argo CD default. Deleting a manifest from git does not delete the resource from the cluster: it keeps running and the Application still reports Synced, because Argo only compares the things git still declares. Orphaned Services, PVCs and LoadBalancers accumulate this way and nobody finds them until the bill.",
      );
    }
    if (!spec.selfHeal) {
      notes.push(
        "selfHeal is false, which is also the default. A kubectl edit against a managed resource is not reverted. The Application reads OutOfSync, which on most dashboards is a colour rather than an alert, so a hotfix applied by hand during an incident quietly becomes permanent until the next sync overwrites it without warning.",
      );
    }
  }

  if (!spec.createNamespace) {
    notes.push(
      `CreateNamespace=true is not set, so the first sync fails on every object at once if ${spec.destinationNamespace} does not already exist. The error is a wall of "namespaces not found" that looks much worse than the missing namespace it is.`,
    );
  }

  if (!spec.cascadeDelete) {
    notes.push(
      "There is no resources-finalizer.argocd.argoproj.io finalizer, so deleting this Application deletes only the Application. Every Deployment, Service, PVC and LoadBalancer it created keeps running, unmanaged, with nothing left pointing at them. This is the single most expensive Argo CD default.",
    );
  }

  if (!spec.ignoreReplicas) {
    notes.push(
      "There is no ignoreDifferences for spec.replicas. If any Deployment in this path is also scaled by an HPA, Argo CD sees the replica count differ from git, writes the git value back, and the HPA scales it again. With selfHeal on, that loop runs continuously. The same applies to anything else a controller mutates in place, including webhook-injected sidecars.",
    );
  }

  if (spec.project === "default") {
    notes.push(
      "The default AppProject permits any source repository and any destination cluster and namespace. It is fine for one team and it is not a boundary: anyone who can create an Application in the Argo CD namespace can deploy anything, anywhere the Argo CD service account can reach.",
    );
  }

  notes.push(
    "The retry backoff applies to a failed sync, not to a failing workload. A sync that applies cleanly is Synced even if every pod then crash-loops, because Synced compares manifests. Health is a separate status, and alerting on Synced alone reports success for a completely broken deploy.",
  );

  return notes;
};
