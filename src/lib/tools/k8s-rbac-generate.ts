// RBAC Role and RoleBinding generator.
//
// Checked by rbac.ts, the escalation analyzer already on this site, so
// choosing a dangerous verb makes the generator report the escalation path on
// its own page rather than in someone's cluster. That is the whole argument
// for generators checking themselves, and RBAC is where it pays best: the
// difference between a safe role and cluster-admin is one word in a list.
//
// What this form is shaped around:
//
//  - **apiGroups: [""] is the core group.** Pods, Services, Secrets and
//    ConfigMaps all live there. Writing "core" or "v1" is accepted by the API
//    server, matches nothing, and grants nothing, silently.
//  - **A ClusterRole bound by a RoleBinding is namespaced.** This is the
//    right way to reuse one role definition across namespaces and it reads
//    like a mistake, so people write per-namespace Roles instead.
//  - **resourceNames does not restrict list or watch.** A rule with
//    resourceNames and the list verb grants list over everything, because the
//    name is not known until after the list is returned.

import { readList, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface RbacSpec {
  name: string;
  namespace: string;
  scope: string;
  apiGroups: string[];
  resources: string[];
  verbs: string[];
  resourceNames: string[];
  subjectKind: string;
  subjectName: string;
  subjectNamespace: string;
  bindingScope: string;
}

/** Verbs that let the holder increase their own access. */
export const ESCALATING_VERBS = new Set(["escalate", "bind", "impersonate"]);

export const RBAC_SECTIONS: SpecSection[] = [
  {
    legend: "Role",
    fields: [
      { name: "name", label: "Name", value: "app-reader" },
      {
        name: "scope",
        label: "Scope",
        type: "select",
        value: "Role",
        options: [
          { value: "Role", label: "Role: one namespace" },
          { value: "ClusterRole", label: "ClusterRole: cluster-wide, or reusable per namespace" },
        ],
      },
      {
        name: "namespace",
        label: "Namespace",
        value: "default",
        hint: "Used by the Role and by a RoleBinding. Ignored for a ClusterRole.",
      },
    ],
  },
  {
    legend: "What it grants",
    hint: 'One per line. For apiGroups, an empty line means the core group: use "" for pods, services, secrets and configmaps.',
    fields: [
      {
        name: "apiGroups",
        label: "API groups",
        type: "textarea",
        rows: 2,
        value: '""',
        hint: 'Literally two quote characters for core. "core" and "v1" are accepted and match nothing.',
      },
      {
        name: "resources",
        label: "Resources",
        type: "textarea",
        rows: 2,
        value: "pods\npods/log",
        hint: "Plural and lowercase, as the API serves them. Subresources use a slash.",
      },
      {
        name: "verbs",
        label: "Verbs",
        type: "textarea",
        rows: 3,
        value: "get\nlist\nwatch",
        hint: "get, list, watch, create, update, patch, delete, deletecollection. Also escalate, bind and impersonate, each of which grants more than it looks.",
      },
      {
        name: "resourceNames",
        label: "Restrict to named resources",
        type: "textarea",
        rows: 2,
        placeholder: "my-configmap",
        hint: "Optional. Has no effect on list, watch, create or deletecollection.",
      },
    ],
  },
  {
    legend: "Binding",
    fields: [
      {
        name: "subjectKind",
        label: "Subject kind",
        type: "select",
        value: "ServiceAccount",
        options: ["ServiceAccount", "User", "Group"],
      },
      { name: "subjectName", label: "Subject name", value: "app" },
      {
        name: "subjectNamespace",
        label: "Subject namespace",
        value: "default",
        hint: "Required for a ServiceAccount, and the reason a binding that looks right grants nothing.",
      },
      {
        name: "bindingScope",
        label: "Binding kind",
        type: "select",
        value: "RoleBinding",
        options: [
          { value: "RoleBinding", label: "RoleBinding: takes effect in one namespace" },
          { value: "ClusterRoleBinding", label: "ClusterRoleBinding: takes effect everywhere" },
        ],
      },
    ],
  },
];

export const readRbacSpec = (data: FormData): RbacSpec => ({
  name: readText(data, "name", "role"),
  namespace: readText(data, "namespace", "default"),
  scope: readText(data, "scope", "Role"),
  apiGroups: readList(data, "apiGroups"),
  resources: readList(data, "resources"),
  verbs: readList(data, "verbs"),
  resourceNames: readList(data, "resourceNames"),
  subjectKind: readText(data, "subjectKind", "ServiceAccount"),
  subjectName: readText(data, "subjectName", "app"),
  subjectNamespace: readText(data, "subjectNamespace", "default"),
  bindingScope: readText(data, "bindingScope", "RoleBinding"),
});

/** `""` typed into a textarea arrives as two quote characters. */
const normaliseGroup = (group: string): string =>
  group === '""' || group === "''" || group.toLowerCase() === "core" ? "" : group;

export const generateRbac = (spec: RbacSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const groups = (spec.apiGroups.length > 0 ? spec.apiGroups : ['""']).map(normaliseGroup);
  const clusterScoped = spec.scope === "ClusterRole";

  p("apiVersion: rbac.authorization.k8s.io/v1");
  p(`kind: ${yamlScalar(spec.scope)}`);
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  if (!clusterScoped) p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("rules:");
  p("  - apiGroups:");
  groups.forEach((group) => p(`      - ${group === "" ? '""' : yamlScalar(group)}`));
  p("    resources:");
  (spec.resources.length > 0 ? spec.resources : ["pods"]).forEach((resource) =>
    p(`      - ${yamlScalar(resource)}`),
  );
  p("    verbs:");
  (spec.verbs.length > 0 ? spec.verbs : ["get"]).forEach((verb) => p(`      - ${yamlScalar(verb)}`));
  if (spec.resourceNames.length > 0) {
    p("    resourceNames:");
    spec.resourceNames.forEach((n) => p(`      - ${yamlScalar(n)}`));
  }

  p("---");
  p("apiVersion: rbac.authorization.k8s.io/v1");
  p(`kind: ${yamlScalar(spec.bindingScope)}`);
  p("metadata:");
  p(`  name: ${yamlScalar(`${spec.name}-binding`)}`);
  if (spec.bindingScope === "RoleBinding") p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("roleRef:");
  p("  apiGroup: rbac.authorization.k8s.io");
  p(`  kind: ${yamlScalar(spec.scope)}`);
  p(`  name: ${yamlScalar(spec.name)}`);
  p("subjects:");
  p(`  - kind: ${yamlScalar(spec.subjectKind)}`);
  p(`    name: ${yamlScalar(spec.subjectName)}`);
  if (spec.subjectKind === "ServiceAccount") {
    p(`    namespace: ${yamlScalar(spec.subjectNamespace)}`);
  } else {
    p("    apiGroup: rbac.authorization.k8s.io");
  }

  return `${out.join("\n")}\n`;
};

export const rbacNotes = (spec: RbacSpec): string[] => {
  const notes: string[] = [];
  const verbs = spec.verbs.map((v) => v.toLowerCase());
  const resources = spec.resources.map((r) => r.toLowerCase());
  const groups = spec.apiGroups.map((g) => g.toLowerCase());

  // The silent one: a group name that matches nothing.
  const badGroup = spec.apiGroups.find(
    (g) => g.toLowerCase() === "core" || g.toLowerCase() === "v1",
  );
  if (badGroup) {
    notes.push(
      `"${badGroup}" is not an API group. The core group is the empty string, written as "" in YAML. The rule is accepted, stored and matches nothing, so this Role grants no access at all and reports no error.`,
    );
  }

  if (spec.scope === "ClusterRole" && spec.bindingScope === "RoleBinding") {
    notes.push(
      `A ClusterRole bound by a RoleBinding grants its permissions only inside ${spec.namespace}. This is the intended way to define a role once and apply it per namespace, and it reads like a mistake, which is why people write near-identical Roles in every namespace instead.`,
    );
  }

  if (spec.bindingScope === "ClusterRoleBinding") {
    notes.push(
      "A ClusterRoleBinding applies in every namespace and to cluster-scoped resources. There is no way to narrow it afterwards: the namespace field on a ClusterRoleBinding does not exist. If this should apply to one namespace, use a RoleBinding.",
    );
  }

  if (verbs.includes("*") || resources.includes("*") || groups.includes("*")) {
    notes.push(
      "A wildcard here covers resources that do not exist yet. Any CRD installed later is automatically included, which is how a role written for one operator ends up granting access to the next one.",
    );
  }

  for (const verb of verbs) {
    if (ESCALATING_VERBS.has(verb)) {
      notes.push(
        verb === "escalate"
          ? "The escalate verb removes the privilege check that normally stops you granting permissions you do not have. Anyone with it on roles can write themselves a cluster-admin role."
          : verb === "bind"
            ? "The bind verb allows creating a binding to any role, including cluster-admin, without holding those permissions. It is equivalent to cluster-admin with one extra step."
            : "The impersonate verb allows acting as any user or group, including system:masters. It is cluster-admin, reached by a different route, and it does not appear in a review of who is bound to cluster-admin.",
      );
    }
  }

  if (resources.some((r) => r === "secrets") && verbs.some((v) => ["get", "list", "*"].includes(v))) {
    notes.push(
      "Reading Secrets in a namespace includes the ServiceAccount tokens stored there. Those tokens are credentials for whatever their ServiceAccounts can do, so this grant is the union of every ServiceAccount's access in that namespace, not just the ability to read configuration.",
    );
  }

  if (resources.some((r) => r === "pods") && verbs.some((v) => ["create", "*"].includes(v))) {
    notes.push(
      "Creating pods allows mounting any ServiceAccount in the namespace, so this is at least equal to the most privileged ServiceAccount there. On a cluster without a policy engine it also allows a hostPath mount of the node filesystem.",
    );
  }

  if (
    spec.resourceNames.length > 0 &&
    verbs.some((v) => ["list", "watch", "create", "deletecollection"].includes(v))
  ) {
    notes.push(
      "resourceNames has no effect on list, watch, create or deletecollection. For list and watch the name is not known until the response is built, so those verbs are granted over every resource of that type. The rule looks restricted and is not.",
    );
  }

  if (spec.subjectKind === "ServiceAccount") {
    notes.push(
      `The subject namespace matters: this binds serviceaccount ${spec.subjectNamespace}/${spec.subjectName}. Omitting it, or naming the wrong one, produces a binding that applies cleanly and grants nothing, because no subject matches.`,
    );
  }

  return notes;
};
