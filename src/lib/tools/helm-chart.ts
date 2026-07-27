// Helm chart scaffold generator.
//
// A chart is a directory, not a file, so this emits one text document with a
// `# ===== path =====` header per file, the way k8s-split.ts formats a bundle.
// The visitor creates the directory and saves each block at the path in its
// header.
//
// The reason this is a page rather than a snippet is that Go templating is not
// YAML-aware and not Jinja. It produces text, and the YAML parser only sees the
// result, so every mistake below is a text mistake that surfaces as a parse
// error somewhere else, or as a value that quietly changed type:
//
//  - **`indent` versus `nindent`.** `nindent` emits a leading newline first.
//    Using `indent` after a `key:` on its own line concatenates the block onto
//    that line, and using `nindent` inline inserts a newline where none should
//    be. This is the single most common Helm authoring bug.
//  - **`version` is the chart, `appVersion` is the application.** They are
//    independent, and `appVersion` is a string: unquoted `1.20` is the float
//    1.2 and the trailing zero is gone before any template reads it.
//  - **`apiVersion: v1` is the Helm 2 chart format.** Helm 3 installs it
//    without complaint, and it keeps Helm 2 semantics, so dependencies are
//    read from requirements.yaml and a `dependencies:` block in Chart.yaml is
//    ignored with no error.
//  - **values.yaml is merged, except lists, which are replaced.** An override
//    file that sets one element of a list discards every default element.
//  - **Names become DNS labels**, which is why every helper ends in
//    `| trunc 63 | trimSuffix "-"`: truncation can land on a hyphen, and a
//    name ending in a hyphen is rejected.
//  - **A hook resource is not part of the release.** Without a delete policy
//    it is never cleaned up, and `helm uninstall` leaves it behind.

import { readBool, readNumber, readText, yamlScalar, type SpecSection } from "./spec-form";

export interface HelmChartSpec {
  name: string;
  description: string;
  apiVersion: string;
  chartType: string;
  chartVersion: string;
  appVersion: string;
  image: string;
  imageTag: string;
  pullPolicy: string;
  replicaCount: number;
  containerPort: number;
  serviceType: string;
  servicePort: number;
  requireImage: boolean;
  includeResources: boolean;
  includeHook: boolean;
}

export const HELM_CHART_SECTIONS: SpecSection[] = [
  {
    legend: "Chart",
    hint: "Chart.yaml describes the packaging. None of it describes what runs.",
    fields: [
      {
        name: "name",
        label: "Chart name",
        value: "my-app",
        hint: "Lowercase letters, digits and dashes. The directory has to carry the same name, and so do the template helpers.",
      },
      {
        name: "description",
        label: "Description",
        value: "A Helm chart for my-app",
        wide: true,
      },
      {
        name: "apiVersion",
        label: "Chart apiVersion",
        type: "select",
        value: "v2",
        options: [
          { value: "v2", label: "v2: Helm 3" },
          { value: "v1", label: "v1: Helm 2 format, still installable by Helm 3" },
        ],
        hint: "v1 keeps Helm 2 semantics, so dependencies come from requirements.yaml and a dependencies block here does nothing.",
      },
      {
        name: "chartType",
        label: "Chart type",
        type: "select",
        value: "application",
        options: [
          { value: "application", label: "application: installs things" },
          { value: "library", label: "library: template definitions only" },
        ],
        hint: "A library chart cannot be installed. It exists to be imported by other charts and renders nothing itself.",
      },
      {
        name: "chartVersion",
        label: "Chart version",
        value: "0.1.0",
        hint: "SemVer 2, and it versions this packaging, not your code. helm package puts it in the .tgz filename.",
      },
      {
        name: "appVersion",
        label: "App version",
        value: "1.0.0",
        hint: "The version of the application inside. Independent of the chart version, and always quoted.",
      },
    ],
  },
  {
    legend: "Defaults in values.yaml",
    hint: "These are defaults, not settings. Anything here can be replaced by -f or --set at install time.",
    fields: [
      { name: "image", label: "Image repository", value: "nginx" },
      {
        name: "imageTag",
        label: "Image tag",
        placeholder: "leave empty to use appVersion",
        hint: "Empty means the template falls back to .Chart.AppVersion, which is why appVersion has to be a string.",
      },
      {
        name: "pullPolicy",
        label: "Image pull policy",
        type: "select",
        value: "IfNotPresent",
        options: ["IfNotPresent", "Always", "Never"],
      },
      { name: "replicaCount", label: "Replica count", type: "number", min: 0, value: 2 },
      { name: "containerPort", label: "Container port", type: "number", min: 1, max: 65535, value: 8080 },
      {
        name: "serviceType",
        label: "Service type",
        type: "select",
        value: "ClusterIP",
        options: ["ClusterIP", "NodePort", "LoadBalancer"],
      },
      { name: "servicePort", label: "Service port", type: "number", min: 1, max: 65535, value: 80 },
    ],
  },
  {
    legend: "Template behaviour",
    fields: [
      {
        name: "requireImage",
        label: "Make the image repository mandatory with required",
        type: "checkbox",
        checked: true,
        hint: "required fails the render with your message. Without it a missing value renders as an empty string and the manifest is wrong rather than rejected.",
      },
      {
        name: "includeResources",
        label: "Ship default requests and limits in values.yaml",
        type: "checkbox",
        checked: true,
        hint: "The template pipes the block through toYaml | nindent 12 either way. This decides whether the default is a real block or an empty map.",
      },
      {
        name: "includeHook",
        label: "Add a pre-upgrade hook Job",
        type: "checkbox",
        hint: "Shows the hook weight and the delete policy. A hook without a delete policy is never cleaned up, by anything.",
      },
    ],
  },
];

export const readHelmChartSpec = (data: FormData): HelmChartSpec => ({
  name: readText(data, "name", "my-app"),
  description: readText(data, "description", "A Helm chart"),
  apiVersion: readText(data, "apiVersion", "v2"),
  chartType: readText(data, "chartType", "application"),
  chartVersion: readText(data, "chartVersion", "0.1.0"),
  appVersion: readText(data, "appVersion", "1.0.0"),
  image: readText(data, "image", "nginx"),
  imageTag: readText(data, "imageTag"),
  pullPolicy: readText(data, "pullPolicy", "IfNotPresent"),
  replicaCount: readNumber(data, "replicaCount", 2),
  containerPort: readNumber(data, "containerPort", 8080),
  serviceType: readText(data, "serviceType", "ClusterIP"),
  servicePort: readNumber(data, "servicePort", 80),
  requireImage: readBool(data, "requireImage"),
  includeResources: readBool(data, "includeResources"),
  includeHook: readBool(data, "includeHook"),
});

/**
 * The chart name as Helm and Go templating will accept it.
 *
 * Two constraints meet here. Helm requires a chart name of lowercase
 * alphanumerics and dashes, and the directory has to match it. And the name is
 * interpolated into `{{- define "name.fullname" -}}`, which is a Go string
 * literal: a quote or a backslash there produces a chart that fails to parse,
 * not a chart with an odd name. So anything outside the allowed set is dropped
 * rather than escaped, because the escaped version would be an invalid chart
 * name anyway.
 */
const chartName = (name: string): string => {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned === "" ? "chart" : cleaned;
};

/** One file in the bundle, headed by the path it should be saved to. */
const file = (path: string, body: string): string =>
  `# ===== ${path} =====\n${body.replace(/\n+$/, "")}\n`;

const chartYaml = (spec: HelmChartSpec, chart: string): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  if (spec.apiVersion === "v1") {
    p("# v1 is the Helm 2 chart format. Helm 3 installs it without complaint");
    p("# and keeps Helm 2 semantics with it: dependencies are read from a");
    p("# separate requirements.yaml, so a dependencies: block in this file is");
    p("# ignored and nothing reports that it was ignored.");
    p("apiVersion: v1");
  } else {
    p("# v2 is the Helm 3 format. Dependencies live in this file.");
    p("apiVersion: v2");
  }
  p(`name: ${yamlScalar(chart)}`);
  p(`description: ${yamlScalar(spec.description)}`);
  p("");
  if (spec.chartType === "library") {
    p("# A library chart is not installable. helm install refuses it, and its");
    p("# templates only exist to be imported by a chart that depends on it.");
    p("type: library");
  } else {
    p("type: application");
  }
  p("");
  p("# The CHART version. It versions this packaging, and helm package writes");
  p("# it into the .tgz filename. Quoted, because SemVer without quotes is a");
  p("# float the moment somebody shortens it to two parts.");
  p(`version: ${yamlScalar(spec.chartVersion)}`);
  p("");
  p("# The APPLICATION version, which is a different number with a different");
  p("# lifecycle. Quoted because unquoted 1.20 parses as the float 1.2, and");
  p("# the trailing zero is gone before any template reads it.");
  p(`appVersion: ${yamlScalar(spec.appVersion)}`);

  if (spec.apiVersion === "v1") {
    p("");
    p("# Dependencies for a v1 chart go in requirements.yaml next to this");
    p("# file, in exactly this shape, and helm dependency update reads them");
    p("# from there:");
    p("#");
    p("#   dependencies:");
    p("#     - name: postgresql");
    p('#       version: "15.5.38"');
    p("#       repository: https://charts.example.com");
  } else {
    p("");
    p("# dependencies:");
    p("#   - name: postgresql");
    p('#     version: "15.5.38"');
    p("#     repository: https://charts.example.com");
    p("#     # A condition reads a value path. If the path does not exist the");
    p("#     # dependency is enabled, so a typo here installs a database.");
    p("#     condition: postgresql.enabled");
  }

  return out.join("\n");
};

const valuesYaml = (spec: HelmChartSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("# These are defaults. -f overrides.yaml and --set are merged over them");
  p("# key by key, so a file setting one key leaves the rest of this alone.");
  p("#");
  p("# Lists are the exception, and it is the one that surprises people: a");
  p("# list in an override REPLACES the whole list here. It is never appended");
  p("# to and never merged element by element.");
  p("");
  p(`replicaCount: ${spec.replicaCount}`);
  p("");
  p("image:");
  p(`  repository: ${yamlScalar(spec.image)}`);
  p("  # Empty means the template falls back to .Chart.AppVersion, so the");
  p("  # deployed tag tracks the chart unless it is set here.");
  p(`  tag: ${yamlScalar(spec.imageTag)}`);
  p(`  pullPolicy: ${yamlScalar(spec.pullPolicy)}`);
  p("");
  p("# A list, so overriding it replaces every entry below rather than adding");
  p("# to them.");
  p("imagePullSecrets: []");
  p("");
  p("# nameOverride changes the chart part of the generated name.");
  p("# fullnameOverride replaces the whole thing, including the release name.");
  p('nameOverride: ""');
  p('fullnameOverride: ""');
  p("");
  p("service:");
  p(`  type: ${yamlScalar(spec.serviceType)}`);
  p(`  port: ${spec.servicePort}`);
  p(`  targetPort: ${spec.containerPort}`);
  p("");
  if (spec.includeResources) {
    p("resources:");
    p("  requests:");
    p("    cpu: 100m");
    p("    memory: 128Mi");
    p("  limits:");
    p("    # No CPU limit on purpose: a CPU limit throttles rather than kills,");
    p("    # and it is the usual cause of latency nobody can account for.");
    p("    memory: 256Mi");
  } else {
    p("# An empty map still renders, because the template pipes it through");
    p("# toYaml. It produces resources: {}, which is BestEffort QoS: no");
    p("# requests, so the scheduler assumes zero and the kubelet evicts these");
    p("# pods first under node pressure.");
    p("resources: {}");
  }

  return out.join("\n");
};

const helpersTpl = (chart: string): string =>
  `{{/*
Every name below is truncated to 63 characters and then has a trailing
hyphen removed. Kubernetes object names become DNS labels, which are capped
at 63 characters, and truncation can land exactly on a hyphen, which is not
a legal first or last character. So trunc without trimSuffix produces a name
the API server rejects, at install time, for a release whose name happened to
be long.
*/}}
{{- define "${chart}.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The fullname pattern: release name plus chart name, unless the release name
already contains the chart name, in which case repeating it reads badly.
*/}}
{{- define "${chart}.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Three different scopes appear here and they are not interchangeable:
  .Values  what is in values.yaml, after every override is merged
  .Chart   what is in Chart.yaml, so .Chart.Version and .Chart.AppVersion
  .Release the install itself: .Release.Name, .Release.Namespace,
           .Release.Service, .Release.IsUpgrade
*/}}
{{- define "${chart}.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "${chart}.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
Selector labels are separate from the full label set on purpose. A Deployment
selector is immutable after creation, so anything that changes between
releases, and .Chart.Version does, must stay out of it.
*/}}
{{- define "${chart}.selectorLabels" -}}
app.kubernetes.io/name: {{ include "${chart}.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
`;

const deploymentYaml = (spec: HelmChartSpec, chart: string): string => {
  // The image reference is one line and it is where `required` earns its
  // place: without it a missing repository renders as an empty string and the
  // result is `image: ":1.0.0"`, which fails at the kubelet rather than at
  // render time.
  const repository = spec.requireImage
    ? `{{ required "image.repository is required: set it with -f or --set" .Values.image.repository }}`
    : `{{ .Values.image.repository }}`;

  return `{{/*
Go templating is not YAML-aware. It produces text, and the YAML parser only
ever sees the result, so indentation here is this file's problem and not the
template engine's. That is what nindent exists for:

  indent 4   indents every line by 4, including the first
  nindent 4  emits a NEWLINE first, then indents every line by 4

After a "key:" on its own line you want nindent, because the block has to
start on the next line. Using indent there concatenates the block onto the
key line, and the error you get is about the line after it.

{{- and -}} trim the whitespace on that side of the action, which is how a
control line disappears instead of leaving a blank line behind. Get one wrong
and the file still parses for the values you tested, then stops parsing for
the values somebody else uses.
*/}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "${chart}.fullname" . }}
  labels:
    {{- include "${chart}.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "${chart}.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "${chart}.selectorLabels" . | nindent 8 }}
    spec:
      {{- /*
        Inside with and range the dot is REBOUND to the current item, so
        .Values is not reachable here: the dot below is the list itself.
        $ is the root context and is the way back out, e.g.
        $.Release.Name or $.Values.image.repository.
      */}}
      {{- with .Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      containers:
        - name: {{ .Chart.Name }}
          image: "${repository}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - name: http
              containerPort: {{ .Values.service.targetPort }}
              protocol: TCP
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
`;
};

const serviceYaml = (chart: string): string =>
  `apiVersion: v1
kind: Service
metadata:
  name: {{ include "${chart}.fullname" . }}
  labels:
    {{- include "${chart}.labels" . | nindent 4 }}
spec:
  type: {{ .Values.service.type }}
  ports:
    # targetPort names the container port rather than repeating the number,
    # so changing service.targetPort in values.yaml moves both ends at once.
    - port: {{ .Values.service.port }}
      targetPort: http
      protocol: TCP
      name: http
  selector:
    {{- include "${chart}.selectorLabels" . | nindent 4 }}
`;

const hookYaml = (chart: string): string =>
  `{{/*
A hook resource is NOT tracked as part of the release. Helm creates it, waits
for it, and then forgets it: helm uninstall does not delete it, helm rollback
does not know about it, and the next upgrade collides with the object left
behind unless a delete policy says otherwise.

  before-hook-creation  delete the previous one before creating this one
  hook-succeeded        delete it once it succeeds
  hook-failed           delete it even when it fails, which throws the logs
                        away with it

Weights order hooks within the same phase, lowest first, and they are strings
even though they look like numbers.
*/}}
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ include "${chart}.fullname" . }}-migrate
  labels:
    {{- include "${chart}.labels" . | nindent 4 }}
  annotations:
    "helm.sh/hook": pre-upgrade
    "helm.sh/hook-weight": "-5"
    "helm.sh/hook-delete-policy": before-hook-creation,hook-succeeded
spec:
  # A hook Job that retries hides the failure: Helm waits for the Job, and a
  # backoffLimit above zero means it waits through every retry before failing
  # the upgrade.
  backoffLimit: 0
  template:
    metadata:
      name: {{ include "${chart}.fullname" . }}-migrate
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          command: ["sh", "-c", "echo replace this with your migration command"]
`;

const helmignore = (): string =>
  `# Patterns here are excluded from helm package. Same syntax as .gitignore.
# Without it the .tgz picks up whatever is sitting in the directory, which is
# how a values-prod.yaml full of real credentials ends up in a chart museum.
.DS_Store
.git/
.gitignore
.idea/
.vscode/
*.swp
*.tmp
*.orig
*.tgz
`;

export const generateHelmChart = (spec: HelmChartSpec): string => {
  const chart = chartName(spec.name);

  const blocks = [
    `# A Helm chart is a directory, so this is several files in one document.
# Create the directory, then save each block below at the path in its header.
# This document is not a single YAML file and kubectl will not apply it.
#
#   ${chart}/
#     Chart.yaml
#     values.yaml
#     .helmignore
#     templates/
#
# helm lint ${chart}
# helm template ${chart} --debug
`,
    file(`${chart}/Chart.yaml`, chartYaml(spec, chart)),
    file(`${chart}/values.yaml`, valuesYaml(spec)),
    file(`${chart}/templates/_helpers.tpl`, helpersTpl(chart)),
    file(`${chart}/templates/deployment.yaml`, deploymentYaml(spec, chart)),
    file(`${chart}/templates/service.yaml`, serviceYaml(chart)),
  ];

  if (spec.includeHook) {
    blocks.push(file(`${chart}/templates/pre-upgrade-job.yaml`, hookYaml(chart)));
  }

  blocks.push(file(`${chart}/.helmignore`, helmignore()));

  return blocks.join("\n");
};

export const helmChartNotes = (spec: HelmChartSpec): string[] => {
  const notes: string[] = [];
  const chart = chartName(spec.name);

  notes.push(
    "Only Chart.yaml and values.yaml above are checked. The files under templates/ are Go templates, not YAML: they are text that happens to look like YAML, and a template containing a range or a with block is not parseable until Helm renders it with a set of values. Running a YAML parser over them would report errors that are not errors, so they are left out of the check rather than checked badly.",
  );

  if (chart !== spec.name.trim()) {
    notes.push(
      `The chart name was written as ${chart}. Helm requires lowercase letters, digits and dashes, and the directory has to carry the same name as the chart, so anything else was dropped rather than escaped. The name is also interpolated into the template helper names, where it sits inside a Go string literal.`,
    );
  }

  if (spec.apiVersion === "v1") {
    notes.push(
      "apiVersion: v1 is the Helm 2 chart format. Helm 3 still installs it, which is the trap: the chart keeps Helm 2 semantics, so dependencies are read from a separate requirements.yaml and a dependencies block in Chart.yaml is ignored without a warning. Charts drift into this state by being copied from an old repository, and the symptom is a subchart that never installs.",
    );
  }

  if (spec.chartType === "library") {
    notes.push(
      "type: library means this chart cannot be installed. helm install refuses it outright, and its templates exist only to be imported by a chart that declares it as a dependency. The Deployment and Service above would render for a consumer of the library, not for this chart.",
    );
  }

  notes.push(
    `version is ${spec.chartVersion} and appVersion is ${spec.appVersion}. They are separate numbers with separate lifecycles: version describes this packaging and is what helm package writes into the .tgz filename, appVersion describes the code inside. Bumping the application without bumping the chart gives you two different releases with the same chart version, and no way to tell them apart in helm history.`,
  );

  notes.push(
    "appVersion is quoted, and it has to be. Unquoted, 1.20 is the float 1.2, so the trailing zero is gone before any template reads it, and the image tag defaulted from .Chart.AppVersion points at a tag that does not exist. Chart versions and image tags are the two places this does real damage.",
  );

  if (spec.imageTag === "") {
    notes.push(
      "The image tag is empty, so the template falls back to .Chart.AppVersion. That keeps the deployed image and the chart in step, and it means bumping appVersion is a deploy. If you would rather pin them separately, set image.tag and the fallback never runs.",
    );
  }

  notes.push(
    "nindent is what stops the templates emitting broken YAML. indent 4 indents every line including the first, nindent 4 emits a newline first and then indents. After a key on its own line you need the newline, so `{{ toYaml .Values.resources | nindent 12 }}` is the idiom and `indent` in the same place concatenates the block onto the key. The parse error it produces points at the line after the mistake, which is why this one takes so long to find.",
  );

  notes.push(
    "values.yaml is merged, not replaced. A -f override or a --set changes the keys it names and leaves the rest of the defaults in place. Lists do not work that way: a list in an override replaces the whole list, so overriding imagePullSecrets or a container args list discards every default entry rather than adding to it. There is no merge strategy for lists and no warning when one is dropped.",
  );

  notes.push(
    "Inside a range or a with block the dot is rebound to the current item, so .Values and .Release are not reachable through it. $ is the root context and is the way back out, which is why $.Release.Name appears inside loops. Forgetting it produces `nil pointer evaluating interface {}.Values`, which reads like a missing value and is actually a scope problem.",
  );

  notes.push(
    "Every generated name goes through `| trunc 63 | trimSuffix \"-\"`. Object names become DNS labels and those stop at 63 characters, and truncating can land exactly on a hyphen, which is not legal at the end of a label. Without the trimSuffix the chart installs for short release names and is rejected for long ones.",
  );

  if (spec.requireImage) {
    notes.push(
      "image.repository is wrapped in required, so a missing value fails the render with that message. Without it the value renders as an empty string and you get image: \":1.0.0\", which Helm accepts, the API server accepts, and the kubelet rejects several minutes later. fail does the same thing unconditionally and is what an else branch uses to refuse an unsupported combination of values.",
    );
  } else {
    notes.push(
      "Nothing is marked required, so a missing value renders as an empty string rather than failing. That is how a chart produces image: \":1.0.0\" or a Deployment with an empty name: the render succeeds, the manifest is wrong, and the first sign of it is a pod that will not start. required \"message\" .Values.path turns that into a render-time error.",
    );
  }

  if (spec.includeHook) {
    notes.push(
      "The hook Job is not part of the release. Helm creates it, waits for it, and then stops tracking it, so helm uninstall does not delete it and helm rollback does not know it ran. The hook-delete-policy annotation is the only thing that cleans it up. before-hook-creation removes the previous run so the next upgrade does not collide with an existing Job, and hook-succeeded removes it on success while keeping a failed one around for its logs. The weight is a string even though it looks like a number.",
    );
  }

  notes.push(
    `helm lint ${chart} checks the chart structure and helm template ${chart} renders it locally, and neither one talks to a cluster. So neither knows whether the apiVersion exists on your version, whether the StorageClass is real or whether an admission webhook will reject the result. helm install --dry-run does reach the API server and catches more, and still not everything. Run the rendered output through kubeconform if you want schema validation against a specific cluster version.`,
  );

  return notes;
};
