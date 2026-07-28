// Shared behaviour for the form-driven generators.
//
// Both generators do the same four things: read a form, regenerate on every
// keystroke, run the output back through the matching analyzer, and offer it
// for copy or download. That last step is the important one. It turns "our
// defaults are good" into a claim checked in front of the visitor, and it
// means a generator and its analyzer cannot drift, because a new rule the
// generator trips shows up on our own page first.
//
// The markup contract is the `data-generator-*` attributes in
// ToolGenerator.astro and S3PolicyGenerator.astro.

import { analyzeCidrs } from "./cidr";
import {
  DEFAULT_PLAN_SPEC,
  generateSubnetPlan,
  planCidrList,
  subnetPlanDiagram,
  subnetPlanNotes,
  type SubnetPlanSpec,
} from "./cidr-plan";
import { renderDiagram, type Diagram } from "./diagram";
import { analyzeCron } from "./cron";
import {
  DEFAULT_CRON_SPEC,
  buildCronExpression,
  cronNotes,
  generateCron,
  type CronSpec,
} from "./cron-generate";
import { analyzeKubernetes } from "./kubernetes";
import {
  DEFAULT_SPEC,
  generateManifests,
  generatorNotes,
  type EnvVar,
  type GeneratorSpec,
} from "./k8s-generate";
import {
  DEFAULT_S3_SPEC,
  analyzeS3Policy,
  generateS3Policy,
  s3PolicyNotes,
  type S3Access,
  type S3PolicySpec,
} from "./s3-policy";

export interface FormGeneratorOptions<S> {
  root: HTMLElement;
  /** Build the spec from the current form state. */
  readSpec: (data: FormData, root: HTMLElement) => S;
  generate: (spec: S) => string;
  notes: (spec: S) => string[];
  /**
   * Runs the output back through the matching analyzer. Gets the spec too,
   * because some generators wrap their real payload in something else (a cron
   * expression inside a CronJob manifest) and need to check the payload.
   */
  validate: (output: string, spec: S) => { ok: boolean; findings: number };
  /** Prefix for the validation strip, e.g. "Checked by our YAML validator". */
  checkedBy: string;
  filename: (spec: S) => string;
  /** Show or hide fields that do not apply to the current choices. */
  syncVisibility?: (spec: S, show: (name: string, visible: boolean) => void) => void;
  /** Extra wiring that needs to re-run the generator, e.g. repeatable rows. */
  onMount?: (root: HTMLElement, update: () => void) => void;
  /**
   * Optional to-scale bar drawn above the output, for generators whose result
   * is really a shape. Rendered into [data-generator-diagram]; return null and
   * the container hides itself.
   */
  diagram?: (spec: S) => Diagram | null;
}

const num = (value: FormDataEntryValue | null, fallback: number): number => {
  const parsed = Number(String(value ?? "").trim());
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

const text = (value: FormDataEntryValue | null, fallback = ""): string =>
  String(value ?? fallback);

export const mountFormGenerator = <S>(opts: FormGeneratorOptions<S>): void => {
  const { root } = opts;
  const form = root.querySelector<HTMLFormElement>("[data-generator-form]");
  const output = root.querySelector<HTMLElement>("[data-generator-output]");
  const validation = root.querySelector<HTMLElement>("[data-generator-validation]");
  const notesList = root.querySelector<HTMLElement>("[data-generator-notes]");
  const diagramHost = root.querySelector<HTMLElement>("[data-generator-diagram]");

  if (!form || !output) return;

  let generated = "";

  const show = (name: string, visible: boolean) => {
    const el = root.querySelector<HTMLElement>(`[data-field="${name}"]`);
    if (el) el.hidden = !visible;
  };

  const renderValidation = (findings: number, ok: boolean) => {
    if (!validation) return;
    validation.replaceChildren();

    const good = ok && findings === 0;
    validation.className = `flex items-start gap-2 border-t border-ink-200 px-5 py-3 text-xs font-semibold ${
      good ? "bg-emerald-500/10 text-emerald-800" : "bg-amber-500/10 text-amber-900"
    }`;

    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2.4");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.setAttribute("class", "mt-0.5 h-4 w-4 shrink-0");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", good ? "M20 6 9 17l-5-5" : "M12 8v5M12 17h.01");
    icon.append(path);

    const label = document.createElement("span");
    label.textContent = good
      ? `${opts.checkedBy}: valid, and no findings.`
      : ok
        ? `${opts.checkedBy}: valid, ${findings} finding${findings === 1 ? "" : "s"} from the options you chose. See the notes below.`
        : `${opts.checkedBy}: the generated output did not parse. That is a bug on our side, please tell us.`;

    validation.append(icon, label);
  };

  const renderNotes = (notes: string[]) => {
    if (!notesList) return;
    notesList.replaceChildren(
      ...notes.map((note) => {
        const li = document.createElement("li");
        li.className =
          "rounded-lg border border-ink-200 bg-ink-50 px-4 py-3 text-xs leading-relaxed text-ink-600";
        li.textContent = note;
        return li;
      }),
    );
  };

  const update = () => {
    const spec = opts.readSpec(new FormData(form), root);
    opts.syncVisibility?.(spec, show);

    generated = opts.generate(spec);
    output.textContent = generated;

    if (diagramHost) renderDiagram(diagramHost, opts.diagram?.(spec) ?? null);

    const result = opts.validate(generated, spec);
    renderValidation(result.findings, result.ok);
    renderNotes(opts.notes(spec));
  };

  form.addEventListener("input", update);
  form.addEventListener("change", update);

  // Enter inside the form regenerates rather than submitting. There is no
  // action attribute and every button is type="button", so a submit would be a
  // GET to the current URL, which puts the field values in the query string and
  // therefore in browser history and the host's access log. That breaks the one
  // promise this site makes.
  //
  // This was safe by accident rather than by design until now. HTML implicit
  // submission only fires when a form holds exactly one single-line text field,
  // and all of these hold two or more, so Enter did nothing. The first
  // single-field generator would have quietly reintroduced it, with no visible
  // symptom beyond a page reload. `workbench.ts` and `value-generator.ts`
  // already did this; this was the one mount that did not.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    update();
  });

  opts.onMount?.(root, update);

  const copyButton = root.querySelector<HTMLButtonElement>("[data-generator-copy]");
  copyButton?.addEventListener("click", async () => {
    const original = copyButton.textContent;
    try {
      await navigator.clipboard.writeText(generated);
      copyButton.textContent = "Copied";
    } catch {
      copyButton.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      copyButton.textContent = original;
    }, 1800);
  });

  root.querySelector("[data-generator-download]")?.addEventListener("click", () => {
    const blob = new Blob([generated], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = opts.filename(opts.readSpec(new FormData(form), root));
    link.click();
    URL.revokeObjectURL(url);
  });

  update();
};

// --- Kubernetes manifests --------------------------------------------------

const readEnvRows = (root: HTMLElement): EnvVar[] =>
  Array.from(
    root.querySelector("[data-env-rows]")?.querySelectorAll<HTMLElement>("[data-env-row]") ?? [],
  ).map((row) => ({
    name: row.querySelector<HTMLInputElement>("[data-env-name]")?.value ?? "",
    value: row.querySelector<HTMLInputElement>("[data-env-value]")?.value ?? "",
    fromSecret:
      row.querySelector<HTMLInputElement>("[data-env-secret]")?.checked ?? false,
  }));

export const mountGenerator = (root: HTMLElement): void => {
  mountFormGenerator<GeneratorSpec>({
    root,
    checkedBy: "Checked by our Kubernetes YAML validator",
    readSpec: (data, host) => {
      const portRaw = String(data.get("port") ?? "").trim();
      return {
        ...DEFAULT_SPEC,
        kind: text(data.get("kind"), "Deployment") as GeneratorSpec["kind"],
        name: text(data.get("name"), "my-app"),
        namespace: text(data.get("namespace"), "default"),
        replicas: num(data.get("replicas"), 2),
        schedule: text(data.get("schedule"), "0 3 * * *"),

        image: text(data.get("image"), "nginx:1.27.3"),
        port: portRaw === "" ? null : num(data.get("port"), 8080),
        env: readEnvRows(host),

        cpuRequest: text(data.get("cpuRequest")).trim(),
        cpuLimit: text(data.get("cpuLimit")).trim(),
        memRequest: text(data.get("memRequest")).trim(),
        memLimit: text(data.get("memLimit")).trim(),

        probes: data.get("probes") !== null,
        probePath: text(data.get("probePath"), "/healthz"),

        harden: data.get("harden") !== null,
        runAsUser: num(data.get("runAsUser"), 10001),
        serviceAccount: data.get("serviceAccount") !== null,

        service: text(data.get("service"), "ClusterIP") as GeneratorSpec["service"],
        servicePort: num(data.get("servicePort"), 80),

        ingressHost: text(data.get("ingressHost")).trim(),
        ingressPath: text(data.get("ingressPath"), "/"),
        ingressClass: text(data.get("ingressClass")).trim(),
        ingressTls: data.get("ingressTls") !== null,

        storage: data.get("storage") !== null,
        storageSize: text(data.get("storageSize"), "10Gi"),
        storageClass: text(data.get("storageClass")).trim(),
        storageMount: text(data.get("storageMount"), "/data"),

        hpa: data.get("hpa") !== null,
        hpaMin: num(data.get("hpaMin"), 2),
        hpaMax: num(data.get("hpaMax"), 10),
        hpaCpu: num(data.get("hpaCpu"), 70),

        pdb: data.get("pdb") !== null,
      };
    },
    generate: generateManifests,
    notes: generatorNotes,
    validate: (output) => {
      const result = analyzeKubernetes(output);
      return { ok: result.verdict.ok, findings: result.findings.length };
    },
    filename: (spec) => `${spec.name || "manifest"}.yaml`,
    syncVisibility: (spec, show) => {
      const scalable = spec.kind === "Deployment" || spec.kind === "StatefulSet";
      const batch = spec.kind === "CronJob" || spec.kind === "Job";

      show("replicas", scalable && !spec.hpa);
      show("schedule", spec.kind === "CronJob");
      show("networking", !batch);
      show("probePath", spec.probes);
      show("runAsUser", spec.harden);
      show("ingressPath", spec.ingressHost !== "");
      show("ingressClass", spec.ingressHost !== "");
      show("ingressTls", spec.ingressHost !== "");
      show("storageFields", spec.storage);
      show("hpaToggle", scalable);
      show("hpaFields", scalable && spec.hpa);
      show("pdbToggle", scalable);
    },
    onMount: (host, update) => {
      const rows = host.querySelector<HTMLElement>("[data-env-rows]");
      const template = host.querySelector<HTMLTemplateElement>("[data-env-template]");

      host.querySelector("[data-env-add]")?.addEventListener("click", () => {
        if (!rows || !template) return;
        const row = template.content.firstElementChild?.cloneNode(true);
        if (!(row instanceof HTMLElement)) return;

        row.querySelector("[data-env-remove]")?.addEventListener("click", () => {
          row.remove();
          update();
        });
        row.addEventListener("input", update);
        row.addEventListener("change", update);

        rows.append(row);
        row.querySelector<HTMLInputElement>("[data-env-name]")?.focus();
        update();
      });
    },
  });
};

// --- S3 bucket policies ----------------------------------------------------

export const mountS3Generator = (root: HTMLElement): void => {
  mountFormGenerator<S3PolicySpec>({
    root,
    checkedBy: "Checked by our bucket policy analyzer",
    readSpec: (data) => ({
      ...DEFAULT_S3_SPEC,
      bucket: text(data.get("bucket"), "my-bucket"),
      access: text(data.get("access"), "private") as S3Access,
      distributionArn: text(data.get("distributionArn")).trim(),
      principals: text(data.get("principals")).trim(),
      allowWrite: data.get("allowWrite") !== null,
      allowList: data.get("allowList") !== null,
      enforceTls: data.get("enforceTls") !== null,
      enforceKms: data.get("enforceKms") !== null,
      kmsKeyArn: text(data.get("kmsKeyArn")).trim(),
      vpceId: text(data.get("vpceId")).trim(),
      orgId: text(data.get("orgId")).trim(),
    }),
    generate: generateS3Policy,
    notes: s3PolicyNotes,
    validate: (output) => {
      const result = analyzeS3Policy(output);
      return { ok: result.verdict.ok, findings: result.findings.length };
    },
    filename: () => "bucket-policy.json",
    syncVisibility: (spec, show) => {
      show("distributionArn", spec.access === "cloudfront");
      show("principals", spec.access === "cross-account");
      show("allowWrite", spec.access === "cross-account");
      show("allowList", spec.access === "cross-account");
      show("kmsKeyArn", spec.enforceKms);
    },
  });
};

// --- cron expressions ------------------------------------------------------

export const mountCronGenerator = (root: HTMLElement): void => {
  mountFormGenerator<CronSpec>({
    root,
    checkedBy: "Checked by our cron explainer",
    readSpec: (data) => ({
      ...DEFAULT_CRON_SPEC,
      frequency: text(data.get("frequency"), "daily") as CronSpec["frequency"],
      every: num(data.get("every"), 15),
      hour: Number(data.get("hour") ?? 3) || 0,
      minute: Number(data.get("minute") ?? 0) || 0,
      weekdays: data.getAll("weekdays").map((d) => Number(d)).filter(Number.isFinite),
      day: num(data.get("day"), 1),
      month: num(data.get("month"), 1),
      asCronJob: data.get("asCronJob") !== null,
      jobName: text(data.get("jobName"), "nightly-job"),
      namespace: text(data.get("namespace"), "default"),
      image: text(data.get("image"), "alpine:3.21"),
      timeZone: text(data.get("timeZone")).trim(),
    }),
    generate: generateCron,
    notes: cronNotes,
    // The expression is what matters, so it is checked directly rather than by
    // parsing it back out of a manifest.
    validate: (output, spec) => {
      const cron = analyzeCron(buildCronExpression(spec));
      if (!spec.asCronJob) {
        return { ok: cron.verdict.ok, findings: cron.findings.length };
      }
      const manifest = analyzeKubernetes(output);
      return {
        ok: cron.verdict.ok && manifest.verdict.ok,
        findings: cron.findings.length + manifest.findings.length,
      };
    },
    filename: (spec) => (spec.asCronJob ? `${spec.jobName || "cronjob"}.yaml` : "schedule.txt"),
    syncVisibility: (spec, show) => {
      show("every", spec.frequency === "minutes" || spec.frequency === "hours");
      show("hour", spec.frequency !== "minutes" && spec.frequency !== "hours");
      show("minute", spec.frequency !== "minutes");
      show("weekdays", spec.frequency === "weekly");
      show("day", spec.frequency === "monthly" || spec.frequency === "yearly");
      show("month", spec.frequency === "yearly");
      show("cronJobFields", spec.asCronJob);
    },
  });
};

// --- VPC subnet plans ------------------------------------------------------

export const mountSubnetPlanner = (root: HTMLElement): void => {
  mountFormGenerator<SubnetPlanSpec>({
    root,
    checkedBy: "Checked by our CIDR calculator",
    readSpec: (data) => ({
      ...DEFAULT_PLAN_SPEC,
      vpc: text(data.get("vpc"), "10.42.0.0/16"),
      azs: num(data.get("azs"), 3),
      publicTier: data.get("publicTier") !== null,
      privateTier: data.get("privateTier") !== null,
      databaseTier: data.get("databaseTier") !== null,
      sizing: text(data.get("sizing"), "auto") as SubnetPlanSpec["sizing"],
      prefix: num(data.get("prefix"), 24),
      region: text(data.get("region"), "eu-west-1"),
      terraform: data.get("terraform") !== null,
    }),
    generate: generateSubnetPlan,
    notes: subnetPlanNotes,
    diagram: subnetPlanDiagram,
    // Every generated block goes back through the calculator, which is what
    // proves the plan has no overlaps rather than asserting it.
    validate: (_output, spec) => {
      const list = planCidrList(spec);
      if (list === "") return { ok: false, findings: 0 };
      const result = analyzeCidrs(list);
      const real = result.findings.filter((f) => f.id !== "CIDR_NESTED");
      return { ok: result.verdict.ok || real.length === 0, findings: real.length };
    },
    filename: () => "subnet-plan.txt",
    syncVisibility: (spec, show) => {
      show("prefix", spec.sizing === "fixed");
    },
  });
};
