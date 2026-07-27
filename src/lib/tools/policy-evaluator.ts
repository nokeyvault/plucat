// Behaviour for the IAM Policy Evaluator.
//
// The markup contract is the data-eval-* attributes in PolicyEvaluator.astro.
// Everything here is rendering; the decision itself is iam-evaluate.ts, which
// is a pure function and is where the logic is tested.
//
// Re-evaluates on every keystroke. A decision that lags behind the policy you
// are editing is worse than no decision, and the evaluation is microseconds.

import {
  POLICY_LABEL,
  evaluate,
  type Evaluation,
  type PolicyInput,
  type PolicyKind,
  type StatementTrace,
} from "./iam-evaluate";

const OUTCOME_STYLE: Record<Evaluation["outcome"], string> = {
  allowed: "border-emerald-200 bg-emerald-50 text-emerald-900",
  denied: "border-red-200 bg-red-50 text-red-900",
  conditional: "border-amber-200 bg-amber-500/10 text-amber-900",
};

const OUTCOME_MARK: Record<Evaluation["outcome"], string> = {
  allowed: "M20 6 9 17l-5-5",
  denied: "M18 6 6 18M6 6l12 12",
  conditional: "M12 8v5M12 17h.01",
};

const EFFECT_CHIP: Record<"Allow" | "Deny", string> = {
  Allow: "bg-emerald-500/15 text-emerald-800",
  Deny: "bg-red-500/15 text-red-800",
};

const CONDITION_NOTE: Record<StatementTrace["condition"], string> = {
  none: "",
  met: "condition met",
  unmet: "condition not met, so this statement does not apply",
  unknown: "condition could not be evaluated",
};

export const mountPolicyEvaluator = (root: HTMLElement): void => {
  const q = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-eval-${name}]`);

  const action = q<HTMLInputElement>("action");
  const resource = q<HTMLInputElement>("resource");
  const principal = q<HTMLInputElement>("principal");
  const sameAccount = q<HTMLInputElement>("same-account");
  const verdictHost = q("verdict");
  const traceHost = q<HTMLUListElement>("trace");
  const traceEmpty = q("trace-empty");
  const errorHost = q<HTMLUListElement>("errors");
  const showAll = q<HTMLInputElement>("show-all");
  const contextRows = q("context-rows");
  const contextTemplate = q<HTMLTemplateElement>("context-template");

  if (!action || !resource || !principal || !traceHost) return;

  const policyFields = Array.from(
    root.querySelectorAll<HTMLTextAreaElement>("[data-eval-policy]"),
  );

  const readContext = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const row of Array.from(
      contextRows?.querySelectorAll<HTMLElement>("[data-eval-context-row]") ?? [],
    )) {
      const key = row.querySelector<HTMLInputElement>("[data-eval-context-key]")?.value.trim();
      const value = row.querySelector<HTMLInputElement>("[data-eval-context-value]")?.value.trim();
      if (key) out[key] = value ?? "";
    }
    return out;
  };

  const renderVerdict = (result: Evaluation) => {
    if (!verdictHost) return;
    verdictHost.replaceChildren();

    const box = document.createElement("div");
    box.className = `rounded-2xl border p-5 shadow-sm ${OUTCOME_STYLE[result.outcome]}`;

    const head = document.createElement("div");
    head.className = "flex items-center gap-2.5";

    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2.6");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.setAttribute("class", "h-5 w-5 shrink-0");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", OUTCOME_MARK[result.outcome]);
    icon.append(path);

    const title = document.createElement("p");
    title.className = "text-lg font-bold tracking-tight";
    title.textContent = result.headline;

    head.append(icon, title);

    const detail = document.createElement("p");
    detail.className = "mt-2 text-sm leading-relaxed";
    detail.textContent = result.detail;

    box.append(head, detail);
    verdictHost.append(box);
  };

  const renderErrors = (errors: string[]) => {
    if (!errorHost) return;
    errorHost.replaceChildren(
      ...errors.map((message) => {
        const li = document.createElement("li");
        li.className =
          "rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs leading-relaxed text-red-900";
        li.textContent = message;
        return li;
      }),
    );
  };

  const renderTrace = (traces: StatementTrace[]) => {
    const visible = showAll?.checked
      ? traces
      : traces.filter((t) => t.matches || t.condition === "unmet");

    if (traceEmpty) {
      traceEmpty.hidden = traces.length > 0;
      if (traces.length > 0 && visible.length === 0) {
        traceEmpty.hidden = false;
        traceEmpty.textContent =
          "No statement matched this request, which is why the answer is the implicit deny. Tick the box above to see every statement and why each one missed.";
      } else if (traces.length === 0) {
        traceEmpty.textContent =
          "Paste a policy to see every statement evaluated against this request.";
      }
    }

    traceHost.replaceChildren(
      ...visible.map((trace) => {
        const li = document.createElement("li");
        li.className = `px-5 py-3 ${trace.matches ? "" : "opacity-60"}`;

        const head = document.createElement("div");
        head.className = "flex flex-wrap items-center gap-2";

        const effect = document.createElement("span");
        effect.className = `rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${EFFECT_CHIP[trace.effect]}`;
        effect.textContent = trace.effect;

        const sid = document.createElement("span");
        sid.className = "font-mono text-xs font-semibold text-ink-900";
        sid.textContent = trace.sid;

        const source = document.createElement("span");
        source.className = "ml-auto text-[11px] text-ink-500";
        source.textContent = POLICY_LABEL[trace.kind as PolicyKind];

        head.append(effect, sid, source);

        const reasons = document.createElement("p");
        reasons.className = "mt-1 text-xs leading-relaxed text-ink-600";
        const note = CONDITION_NOTE[trace.condition];
        reasons.textContent = [trace.reasons.join(", "), note]
          .filter(Boolean)
          .join(" — ");

        li.append(head, reasons);

        if (trace.missingKeys.length > 0) {
          const missing = document.createElement("p");
          missing.className = "mt-1 font-mono text-[11px] text-amber-800";
          missing.textContent = `no value supplied for ${trace.missingKeys.join(", ")}`;
          li.append(missing);
        }

        return li;
      }),
    );
  };

  const run = () => {
    const policies: PolicyInput[] = policyFields.map((field) => ({
      kind: field.dataset.evalPolicy as PolicyKind,
      text: field.value,
    }));

    const result = evaluate(policies, {
      action: action.value.trim(),
      resource: resource.value.trim(),
      principal: principal.value.trim(),
      sameAccount: sameAccount?.checked ?? true,
      context: readContext(),
    });

    renderVerdict(result);
    renderErrors(result.errors);
    renderTrace(result.traces);
  };

  // --- wiring --------------------------------------------------------------

  root.addEventListener("input", run);
  root.addEventListener("change", run);

  q("add-context")?.addEventListener("click", () => {
    if (!contextRows || !contextTemplate) return;
    const row = contextTemplate.content.firstElementChild?.cloneNode(true);
    if (!(row instanceof HTMLElement)) return;

    row.querySelector("[data-eval-context-remove]")?.addEventListener("click", () => {
      row.remove();
      run();
    });

    contextRows.append(row);
    row.querySelector<HTMLInputElement>("[data-eval-context-key]")?.focus();
    run();
  });

  run();
};
