import{m}from"./generator.TknutSAU.js";import{a as p}from"./yaml-tools.Bf-ugfJm.js";import{a as o,d as l,b as s,y as n}from"./spec-form.CZMpQR7P.js";import"./cidr.D7p-KbjA.js";import"./diagram.CgGmbGCr.js";import"./cron.D6gVhex2.js";import"./kubernetes.BHOezkat.js";import"./yaml-lint.DIcG7AsB.js";import"./js-yaml.B7BmobBU.js";import"./findings.CSKbcC-9.js";import"./consts.CZCFHQ_g.js";import"./s3-policy.8-3dLqPe.js";import"./iam.DgqTJIEc.js";import"./json-lint.b_Mef7yR.js";const u=e=>({name:s(e,"name","my-app"),description:s(e,"description","A Helm chart"),apiVersion:s(e,"apiVersion","v2"),chartType:s(e,"chartType","application"),chartVersion:s(e,"chartVersion","0.1.0"),appVersion:s(e,"appVersion","1.0.0"),image:s(e,"image","nginx"),imageTag:s(e,"imageTag"),pullPolicy:s(e,"pullPolicy","IfNotPresent"),replicaCount:l(e,"replicaCount",2),containerPort:l(e,"containerPort",8080),serviceType:s(e,"serviceType","ClusterIP"),servicePort:l(e,"servicePort",80),requireImage:o(e,"requireImage"),includeResources:o(e,"includeResources"),includeHook:o(e,"includeHook")}),d=e=>{const a=e.toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"");return a===""?"chart":a},r=(e,a)=>`# ===== ${e} =====
${a.replace(/\n+$/,"")}
`,g=(e,a)=>{const t=[],i=c=>t.push(c);return e.apiVersion==="v1"?(i("# v1 is the Helm 2 chart format. Helm 3 installs it without complaint"),i("# and keeps Helm 2 semantics with it: dependencies are read from a"),i("# separate requirements.yaml, so a dependencies: block in this file is"),i("# ignored and nothing reports that it was ignored."),i("apiVersion: v1")):(i("# v2 is the Helm 3 format. Dependencies live in this file."),i("apiVersion: v2")),i(`name: ${n(a)}`),i(`description: ${n(e.description)}`),i(""),e.chartType==="library"?(i("# A library chart is not installable. helm install refuses it, and its"),i("# templates only exist to be imported by a chart that depends on it."),i("type: library")):i("type: application"),i(""),i("# The CHART version. It versions this packaging, and helm package writes"),i("# it into the .tgz filename. Quoted, because SemVer without quotes is a"),i("# float the moment somebody shortens it to two parts."),i(`version: ${n(e.chartVersion)}`),i(""),i("# The APPLICATION version, which is a different number with a different"),i("# lifecycle. Quoted because unquoted 1.20 parses as the float 1.2, and"),i("# the trailing zero is gone before any template reads it."),i(`appVersion: ${n(e.appVersion)}`),e.apiVersion==="v1"?(i(""),i("# Dependencies for a v1 chart go in requirements.yaml next to this"),i("# file, in exactly this shape, and helm dependency update reads them"),i("# from there:"),i("#"),i("#   dependencies:"),i("#     - name: postgresql"),i('#       version: "15.5.38"'),i("#       repository: https://charts.example.com")):(i(""),i("# dependencies:"),i("#   - name: postgresql"),i('#     version: "15.5.38"'),i("#     repository: https://charts.example.com"),i("#     # A condition reads a value path. If the path does not exist the"),i("#     # dependency is enabled, so a typo here installs a database."),i("#     condition: postgresql.enabled")),t.join(`
`)},f=e=>{const a=[],t=i=>a.push(i);return t("# These are defaults. -f overrides.yaml and --set are merged over them"),t("# key by key, so a file setting one key leaves the rest of this alone."),t("#"),t("# Lists are the exception, and it is the one that surprises people: a"),t("# list in an override REPLACES the whole list here. It is never appended"),t("# to and never merged element by element."),t(""),t(`replicaCount: ${e.replicaCount}`),t(""),t("image:"),t(`  repository: ${n(e.image)}`),t("  # Empty means the template falls back to .Chart.AppVersion, so the"),t("  # deployed tag tracks the chart unless it is set here."),t(`  tag: ${n(e.imageTag)}`),t(`  pullPolicy: ${n(e.pullPolicy)}`),t(""),t("# A list, so overriding it replaces every entry below rather than adding"),t("# to them."),t("imagePullSecrets: []"),t(""),t("# nameOverride changes the chart part of the generated name."),t("# fullnameOverride replaces the whole thing, including the release name."),t('nameOverride: ""'),t('fullnameOverride: ""'),t(""),t("service:"),t(`  type: ${n(e.serviceType)}`),t(`  port: ${e.servicePort}`),t(`  targetPort: ${e.containerPort}`),t(""),e.includeResources?(t("resources:"),t("  requests:"),t("    cpu: 100m"),t("    memory: 128Mi"),t("  limits:"),t("    # No CPU limit on purpose: a CPU limit throttles rather than kills,"),t("    # and it is the usual cause of latency nobody can account for."),t("    memory: 256Mi")):(t("# An empty map still renders, because the template pipes it through"),t("# toYaml. It produces resources: {}, which is BestEffort QoS: no"),t("# requests, so the scheduler assumes zero and the kubelet evicts these"),t("# pods first under node pressure."),t("resources: {}")),a.join(`
`)},y=e=>`{{/*
Every name below is truncated to 63 characters and then has a trailing
hyphen removed. Kubernetes object names become DNS labels, which are capped
at 63 characters, and truncation can land exactly on a hyphen, which is not
a legal first or last character. So trunc without trimSuffix produces a name
the API server rejects, at install time, for a release whose name happened to
be long.
*/}}
{{- define "${e}.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The fullname pattern: release name plus chart name, unless the release name
already contains the chart name, in which case repeating it reads badly.
*/}}
{{- define "${e}.fullname" -}}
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
{{- define "${e}.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "${e}.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
Selector labels are separate from the full label set on purpose. A Deployment
selector is immutable after creation, so anything that changes between
releases, and .Chart.Version does, must stay out of it.
*/}}
{{- define "${e}.selectorLabels" -}}
app.kubernetes.io/name: {{ include "${e}.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
`,b=(e,a)=>{const t=e.requireImage?'{{ required "image.repository is required: set it with -f or --set" .Values.image.repository }}':"{{ .Values.image.repository }}";return`{{/*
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
  name: {{ include "${a}.fullname" . }}
  labels:
    {{- include "${a}.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "${a}.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "${a}.selectorLabels" . | nindent 8 }}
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
          image: "${t}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - name: http
              containerPort: {{ .Values.service.targetPort }}
              protocol: TCP
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
`},v=e=>`apiVersion: v1
kind: Service
metadata:
  name: {{ include "${e}.fullname" . }}
  labels:
    {{- include "${e}.labels" . | nindent 4 }}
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
    {{- include "${e}.selectorLabels" . | nindent 4 }}
`,w=e=>`{{/*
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
  name: {{ include "${e}.fullname" . }}-migrate
  labels:
    {{- include "${e}.labels" . | nindent 4 }}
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
      name: {{ include "${e}.fullname" . }}-migrate
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          command: ["sh", "-c", "echo replace this with your migration command"]
`,k=()=>`# Patterns here are excluded from helm package. Same syntax as .gitignore.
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
`,V=e=>{const a=d(e.name),t=[`# A Helm chart is a directory, so this is several files in one document.
# Create the directory, then save each block below at the path in its header.
# This document is not a single YAML file and kubectl will not apply it.
#
#   ${a}/
#     Chart.yaml
#     values.yaml
#     .helmignore
#     templates/
#
# helm lint ${a}
# helm template ${a} --debug
`,r(`${a}/Chart.yaml`,g(e,a)),r(`${a}/values.yaml`,f(e)),r(`${a}/templates/_helpers.tpl`,y(a)),r(`${a}/templates/deployment.yaml`,b(e,a)),r(`${a}/templates/service.yaml`,v(a))];return e.includeHook&&t.push(r(`${a}/templates/pre-upgrade-job.yaml`,w(a))),t.push(r(`${a}/.helmignore`,k())),t.join(`
`)},$=e=>{const a=[],t=d(e.name);return a.push("Only Chart.yaml and values.yaml above are checked. The files under templates/ are Go templates, not YAML: they are text that happens to look like YAML, and a template containing a range or a with block is not parseable until Helm renders it with a set of values. Running a YAML parser over them would report errors that are not errors, so they are left out of the check rather than checked badly."),t!==e.name.trim()&&a.push(`The chart name was written as ${t}. Helm requires lowercase letters, digits and dashes, and the directory has to carry the same name as the chart, so anything else was dropped rather than escaped. The name is also interpolated into the template helper names, where it sits inside a Go string literal.`),e.apiVersion==="v1"&&a.push("apiVersion: v1 is the Helm 2 chart format. Helm 3 still installs it, which is the trap: the chart keeps Helm 2 semantics, so dependencies are read from a separate requirements.yaml and a dependencies block in Chart.yaml is ignored without a warning. Charts drift into this state by being copied from an old repository, and the symptom is a subchart that never installs."),e.chartType==="library"&&a.push("type: library means this chart cannot be installed. helm install refuses it outright, and its templates exist only to be imported by a chart that declares it as a dependency. The Deployment and Service above would render for a consumer of the library, not for this chart."),a.push(`version is ${e.chartVersion} and appVersion is ${e.appVersion}. They are separate numbers with separate lifecycles: version describes this packaging and is what helm package writes into the .tgz filename, appVersion describes the code inside. Bumping the application without bumping the chart gives you two different releases with the same chart version, and no way to tell them apart in helm history.`),a.push("appVersion is quoted, and it has to be. Unquoted, 1.20 is the float 1.2, so the trailing zero is gone before any template reads it, and the image tag defaulted from .Chart.AppVersion points at a tag that does not exist. Chart versions and image tags are the two places this does real damage."),e.imageTag===""&&a.push("The image tag is empty, so the template falls back to .Chart.AppVersion. That keeps the deployed image and the chart in step, and it means bumping appVersion is a deploy. If you would rather pin them separately, set image.tag and the fallback never runs."),a.push("nindent is what stops the templates emitting broken YAML. indent 4 indents every line including the first, nindent 4 emits a newline first and then indents. After a key on its own line you need the newline, so `{{ toYaml .Values.resources | nindent 12 }}` is the idiom and `indent` in the same place concatenates the block onto the key. The parse error it produces points at the line after the mistake, which is why this one takes so long to find."),a.push("values.yaml is merged, not replaced. A -f override or a --set changes the keys it names and leaves the rest of the defaults in place. Lists do not work that way: a list in an override replaces the whole list, so overriding imagePullSecrets or a container args list discards every default entry rather than adding to it. There is no merge strategy for lists and no warning when one is dropped."),a.push("Inside a range or a with block the dot is rebound to the current item, so .Values and .Release are not reachable through it. $ is the root context and is the way back out, which is why $.Release.Name appears inside loops. Forgetting it produces `nil pointer evaluating interface {}.Values`, which reads like a missing value and is actually a scope problem."),a.push('Every generated name goes through `| trunc 63 | trimSuffix "-"`. Object names become DNS labels and those stop at 63 characters, and truncating can land exactly on a hyphen, which is not legal at the end of a label. Without the trimSuffix the chart installs for short release names and is rejected for long ones.'),e.requireImage?a.push('image.repository is wrapped in required, so a missing value fails the render with that message. Without it the value renders as an empty string and you get image: ":1.0.0", which Helm accepts, the API server accepts, and the kubelet rejects several minutes later. fail does the same thing unconditionally and is what an else branch uses to refuse an unsupported combination of values.'):a.push('Nothing is marked required, so a missing value renders as an empty string rather than failing. That is how a chart produces image: ":1.0.0" or a Deployment with an empty name: the render succeeds, the manifest is wrong, and the first sign of it is a pod that will not start. required "message" .Values.path turns that into a render-time error.'),e.includeHook&&a.push("The hook Job is not part of the release. Helm creates it, waits for it, and then stops tracking it, so helm uninstall does not delete it and helm rollback does not know it ran. The hook-delete-policy annotation is the only thing that cleans it up. before-hook-creation removes the previous run so the next upgrade does not collide with an existing Job, and hook-succeeded removes it on success while keeping a failed one around for its logs. The weight is a string even though it looks like a number."),a.push(`helm lint ${t} checks the chart structure and helm template ${t} renders it locally, and neither one talks to a cluster. So neither knows whether the apiVersion exists on your version, whether the StorageClass is real or whether an admission webhook will reject the result. helm install --dry-run does reach the API server and catches more, and still not everything. Run the rendered output through kubeconform if you want schema validation against a specific cluster version.`),a},h=document.querySelector("[data-generator]");h&&m({root:h,readSpec:e=>u(e),generate:V,notes:$,validate:e=>{const a=e.split(/\n(?=# ===== )/).filter(t=>/^# ===== [^\n]*\/(Chart|values)\.yaml =====/.test(t)).map(t=>p(t));return{ok:a.length===2&&a.every(t=>t.verdict.ok),findings:a.reduce((t,i)=>t+i.findings.length,0)}},checkedBy:"Checked by our YAML validator",filename:e=>`${e.name||"chart"}-chart.txt`});
