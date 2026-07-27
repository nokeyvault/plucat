// Shared behaviour for the tools that produce values instead of reading input.
//
// The markup contract is the `data-values-*` attributes in
// ValueGenerator.astro. Each tool supplies only readSpec, generate and notes,
// the same shape as mountFormGenerator, so the two feel the same to work on.
//
// Every value is written with textContent. Nothing generated here is
// user-derived, but the rule in this codebase is that nothing reaches innerHTML
// regardless, and a generator is not worth making an exception for.

export interface ValueGeneratorOptions<S> {
  root: HTMLElement;
  /** Build the spec from the current form state. */
  readSpec: (data: FormData, root: HTMLElement) => S;
  /** The values themselves. Called fresh on every change and every click. */
  generate: (spec: S) => string[];
  /** Caveats shown under the output, same as the form generators. */
  notes: (spec: S) => string[];
  /**
   * Optional label shown beside each value, e.g. the UUID version or the
   * decoded timestamp. Kept out of the copied text.
   */
  annotate?: (value: string, spec: S) => string | null;
  /**
   * Optional quality strip under the output: entropy, strength, whatever the
   * tool can honestly say about what it just produced.
   */
  strength?: (spec: S) => { ok: boolean; message: string } | null;
  /** Show or hide fields that do not apply to the current choices. */
  syncVisibility?: (spec: S, show: (name: string, visible: boolean) => void) => void;
  filename: (spec: S) => string;
}

export const mountValueGenerator = <S>(opts: ValueGeneratorOptions<S>): void => {
  const { root } = opts;
  const form = root.querySelector<HTMLFormElement>("[data-values-form]");
  const list = root.querySelector<HTMLElement>("[data-values-list]");
  const notesList = root.querySelector<HTMLElement>("[data-values-notes]");
  const strengthEl = root.querySelector<HTMLElement>("[data-values-strength]");

  if (!form || !list) return;

  let values: string[] = [];

  const show = (name: string, visible: boolean) => {
    const el = root.querySelector<HTMLElement>(`[data-field="${name}"]`);
    if (el) el.hidden = !visible;
  };

  /** Copy `text`, flashing confirmation on the button that asked for it. */
  const copyTo = async (button: HTMLButtonElement, text: string) => {
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      button.textContent = original;
    }, 1800);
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

  const renderStrength = (spec: S) => {
    if (!strengthEl) return;
    const result = opts.strength?.(spec) ?? null;

    strengthEl.hidden = result === null;
    if (!result) return;

    strengthEl.className = `flex items-start gap-2 border-t border-ink-200 px-5 py-3 text-xs font-semibold ${
      result.ok ? "bg-emerald-500/10 text-emerald-800" : "bg-amber-500/10 text-amber-900"
    }`;
    strengthEl.textContent = result.message;
  };

  const render = (spec: S) => {
    list.replaceChildren(
      ...values.map((value) => {
        const li = document.createElement("li");
        li.className = "flex items-center gap-3 px-5 py-3";

        const code = document.createElement("code");
        code.className =
          "min-w-0 flex-1 break-all font-mono text-[13px] leading-relaxed text-ink-900";
        code.textContent = value;
        li.append(code);

        const note = opts.annotate?.(value, spec) ?? null;
        if (note) {
          const badge = document.createElement("span");
          badge.className = "shrink-0 font-mono text-[11px] text-ink-500";
          badge.textContent = note;
          li.append(badge);
        }

        const copy = document.createElement("button");
        copy.type = "button";
        copy.className =
          "shrink-0 rounded-lg border border-ink-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-700 transition hover:bg-ink-50";
        copy.textContent = "Copy";
        copy.addEventListener("click", () => void copyTo(copy, value));
        li.append(copy);

        return li;
      }),
    );
  };

  const update = () => {
    const spec = opts.readSpec(new FormData(form), root);
    opts.syncVisibility?.(spec, show);

    values = opts.generate(spec);
    render(spec);
    renderStrength(spec);
    renderNotes(opts.notes(spec));
  };

  // Changing an option rerolls, which is what people expect: the values on
  // screen should always match the options next to them.
  form.addEventListener("input", update);
  form.addEventListener("change", update);

  // Enter inside the options should reroll rather than submit and reload.
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    update();
  });

  root.querySelector("[data-values-run]")?.addEventListener("click", update);

  const copyAll = root.querySelector<HTMLButtonElement>("[data-values-copy]");
  copyAll?.addEventListener("click", () => void copyTo(copyAll, values.join("\n")));

  root.querySelector("[data-values-download]")?.addEventListener("click", () => {
    const blob = new Blob([`${values.join("\n")}\n`], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = opts.filename(opts.readSpec(new FormData(form), root));
    link.click();
    URL.revokeObjectURL(url);
  });

  update();
};
