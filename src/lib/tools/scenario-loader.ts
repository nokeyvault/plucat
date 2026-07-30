// Loading a worked scenario into the IAM policy evaluator.
//
// The sibling of tool-examples.ts, for a tool whose input is a set of fields
// rather than one textarea. The values are read out of the rendered scenario
// card, not out of a parallel copy, for the same reason the example loader
// reads its sample out of the <pre>: what the reader sees is what loads.
//
// Two things are deliberate here.
//
// Context rows are created by clicking the component's own "add" button rather
// than by cloning its <template> directly. That button already wires the row's
// remove handler and its recompute listener, and duplicating that wiring is how
// a loaded row ends up looking right and doing nothing.
//
// Every policy field is cleared first, including the ones the scenario does not
// use. Without that, loading a scenario with no SCP after one with an SCP
// leaves the previous SCP in place and silently changes the answer, which is
// exactly the class of bug this tool exists to explain.

const KINDS = ["identity", "resource", "scp", "boundary"] as const;

/** Fire the events the evaluator listens on, so it recomputes. */
const changed = (el: HTMLElement): void => {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

export function mountToolScenarios(root: HTMLElement): void {
  const form = document.querySelector<HTMLElement>("[data-eval]");
  if (form === null) return;

  const field = <T extends HTMLElement>(name: string) =>
    form.querySelector<T>(`[data-eval-${name}]`);

  for (const button of Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-scenario-load]"),
  )) {
    button.addEventListener("click", () => {
      const card = button.closest<HTMLElement>("[data-scenario]");
      if (card === null) return;

      const text = (name: string): string =>
        card.querySelector<HTMLElement>(`[data-scenario-field="${name}"]`)?.textContent?.trim() ??
        "";

      const action = field<HTMLInputElement>("action");
      const resource = field<HTMLInputElement>("resource");
      const principal = field<HTMLInputElement>("principal");
      const sameAccount = field<HTMLInputElement>("same-account");

      if (action !== null) action.value = text("action");
      if (resource !== null) resource.value = text("resource");
      if (principal !== null) principal.value = text("principal");
      if (sameAccount !== null) {
        // The rendered text is prose, so the boolean travels in an attribute.
        // It is still one source of truth: the attribute and the words are
        // written from the same value by the component.
        const raw = card
          .querySelector<HTMLElement>('[data-scenario-field="same-account"]')
          ?.getAttribute("data-value");
        sameAccount.checked = raw !== "false";
      }

      // Policies. Clear all four, then fill the ones this scenario uses.
      for (const kind of KINDS) {
        const area = form.querySelector<HTMLTextAreaElement>(`[data-eval-policy="${kind}"]`);
        if (area === null) continue;
        const sample = card.querySelector<HTMLElement>(`[data-scenario-policy="${kind}"]`);
        area.value = sample?.textContent ?? "";
      }

      // Context keys. Remove whatever is there, then add one row per key.
      for (const row of Array.from(
        form.querySelectorAll<HTMLElement>("[data-eval-context-row]"),
      )) {
        row.querySelector<HTMLButtonElement>("[data-eval-context-remove]")?.click();
      }

      const addButton = field<HTMLButtonElement>("add-context");
      const rowHost = field("context-rows");
      for (const entry of Array.from(
        card.querySelectorAll<HTMLElement>("[data-scenario-context]"),
      )) {
        addButton?.click();
        const rows = Array.from(
          rowHost?.querySelectorAll<HTMLElement>("[data-eval-context-row]") ?? [],
        );
        const row = rows[rows.length - 1];
        if (row === undefined) continue;
        const key = row.querySelector<HTMLInputElement>("[data-eval-context-key]");
        const value = row.querySelector<HTMLInputElement>("[data-eval-context-value]");
        if (key !== null) key.value = entry.getAttribute("data-key") ?? "";
        if (value !== null) value.value = entry.getAttribute("data-value") ?? "";
        if (key !== null) changed(key);
        if (value !== null) changed(value);
      }

      // One recompute at the end, after every field is in place.
      if (action !== null) changed(action);

      // Send the reader back to the form, which is above this section.
      form.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
}
