// Client-side behaviour shared by every free tool page.
//
// The markup lives in ToolWorkbench.astro and is addressed purely through
// data-* attributes; a tool page supplies only its analyze() function and its
// sample inputs. Everything runs locally: no fetch, no upload, no storage.

import {
  countBySeverity,
  renderFindings,
  renderVerdict,
  toMarkdown,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  type AnalysisResult,
  type Finding,
  type Severity,
} from "./findings";
import { renderDiagram } from "./diagram";
import { mountToolExamples } from "./tool-examples";
import { formatJson, formatYaml } from "./text-format";

export interface WorkbenchOptions {
  /** The element carrying data-tool-root. */
  root: HTMLElement;
  /** Used in the exported report heading and the download filename. */
  toolName: string;
  /**
   * Pure function: input text in, verdict plus findings out. It should report
   * a parse failure as a failing verdict rather than by throwing, so the user
   * gets a line number instead of a stack trace.
   *
   * May return a promise. WebCrypto is async and there is no synchronous way
   * to reach it, so the hash tool would otherwise need its own mount path.
   */
  analyze: (input: string) => AnalysisResult | Promise<AnalysisResult>;
  /** Suggested filename stem for the download, e.g. "terraform-scan". */
  exportName: string;
  /**
   * Run on an empty box instead of focusing it.
   *
   * Off by default, because for every tool that reads a pasted document an empty
   * input is nothing to do. The reference pages are the exception: their text box
   * is a *filter*, so empty is a real question meaning "everything", and the
   * question itself lives in the selectors above it.
   */
  allowEmpty?: boolean;
}

const TILE_STYLE: Record<Severity, string> = {
  critical: "border-red-200 bg-red-50 text-red-900",
  high: "border-orange-200 bg-orange-50 text-orange-900",
  medium: "border-amber-200 bg-amber-500/10 text-amber-900",
  low: "border-sky-200 bg-sky-50 text-sky-900",
  info: "border-ink-300 bg-ink-50 text-ink-800",
};

const FILTER_ON =
  "rounded-full border border-brand-500 bg-brand-500 px-3.5 py-1.5 text-xs font-semibold text-ink-900 transition";
const FILTER_OFF =
  "rounded-full border border-ink-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-ink-700 transition hover:bg-ink-50";

export const mountWorkbench = (opts: WorkbenchOptions): void => {
  const { root, analyze, toolName, exportName } = opts;

  // Worked examples are wired from here rather than from ToolExamples.astro or
  // from Tool.astro, and that is not a stylistic choice. Astro emitted neither:
  // a script inside ToolExamples.astro was dropped because that component's
  // whole template is one conditional expression, and a script in Tool.astro
  // was dropped because a layout wrapping <Base> has no place to put one. Both
  // builds reported success while every "Load this" button was inert.
  //
  // This module already ships on every page that has a workbench, because the
  // page's own script imports it, so the loader is guaranteed to arrive with
  // the tool it drives. Tools built on something other than the workbench will
  // need their own call; there are none today.
  const exampleRoot = document.querySelector<HTMLElement>("[data-tool-examples]");
  if (exampleRoot !== null) mountToolExamples(exampleRoot);

  const q = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-tool-${name}]`);

  const input = q<HTMLTextAreaElement>("input");
  const results = q("results");
  const summary = q("summary");
  const filters = q("filters");
  const search = q<HTMLInputElement>("search");
  const list = q<HTMLUListElement>("list");
  const clean = q("clean");
  const none = q("none");
  const error = q("error");
  const headline = q("count");
  const fileInput = q<HTMLInputElement>("file");
  const dropzone = q("dropzone");
  const verdictHost = q("verdict");
  const diagramHost = q("diagram");
  const placeholder = q("placeholder");
  const isSplit = root.dataset.toolLayout === "split";
  const formattedPanel = q("formatted");
  const formattedLabel = q("formattedlabel");
  const formattedNote = q("formattednote");
  const formattedCode = q("formattedcode");

  if (!input || !results || !list) return;

  // --- Format the input ----------------------------------------------------
  //
  // Present only where the page asked for it, because "beautify this" is not
  // universally safe: an MCP stdio log is many JSON documents one per line and
  // reflowing it destroys the framing the tool is checking, and a
  // `.properties` file is not JSON at all.
  //
  // It reformats the INPUT rather than producing a separate panel, so the
  // thing you then run is the thing you are looking at. Malformed input is
  // left exactly as typed: a formatter that silently rewrites a broken
  // document loses the error position the validator is about to report.
  const formatButton = root.querySelector<HTMLElement>("[data-tool-format]");

  if (formatButton !== null) {
    const language = formatButton.dataset.toolFormat === "yaml" ? "yaml" : "json";

    // Captured ONCE, at mount. Reading it inside flash() meant a second click
    // within the reset window captured the flashed text as the label to
    // restore, and the button was left permanently reading "Formatted".
    const idleLabel = formatButton.textContent ?? "Format";
    let resetTimer = 0;

    const flash = (message: string, ok: boolean) => {
      window.clearTimeout(resetTimer);
      formatButton.textContent = message;
      formatButton.classList.toggle("text-red-700", !ok);
      formatButton.classList.toggle("text-emerald-700", ok);
      resetTimer = window.setTimeout(() => {
        formatButton.textContent = idleLabel;
        formatButton.classList.remove("text-red-700", "text-emerald-700");
      }, 2200);
    };

    formatButton.addEventListener("click", async () => {
      const source = input.value;
      if (source.trim() === "") return;

      let result;
      if (language === "json") {
        result = formatJson(source);
      } else {
        // Imported on click rather than at module scope: js-yaml is a 44 kB
        // chunk and a page whose button is never pressed must not ship it.
        const { loadAll, dump } = await import("js-yaml");
        result = formatYaml(source, loadAll, dump);
      }

      if (result.ok && result.text !== undefined) {
        input.value = result.text;
        flash("Formatted", true);
      } else {
        // Naming the line matters: "not valid" alone sends people looking at
        // the wrong end of a long document. The input is left exactly as
        // typed, so the validator can still report the real position.
        flash(result.reason ?? "Not valid", false);
      }
    });
  }

  let findings: Finding[] = [];
  let current: AnalysisResult | null = null;
  let severityFilter: Severity | "all" = "all";

  // --- results rendering ---------------------------------------------------

  const applyFilter = () => {
    const term = (search?.value ?? "").trim().toLowerCase();
    let visible = 0;

    for (const card of Array.from(
      list.querySelectorAll<HTMLElement>("li[data-severity]"),
    )) {
      const bySeverity =
        severityFilter === "all" || card.dataset.severity === severityFilter;
      const byTerm =
        term === "" || (card.dataset.haystack ?? "").includes(term);
      const show = bySeverity && byTerm;
      card.hidden = !show;
      if (show) visible++;
    }

    if (none) none.hidden = visible !== 0 || findings.length === 0;
  };

  const renderSummary = () => {
    if (!summary) return;
    const counts = countBySeverity(findings);
    summary.replaceChildren();

    for (const severity of SEVERITY_ORDER) {
      const tile = document.createElement("div");
      tile.className = `rounded-lg border px-4 py-3 text-center ${TILE_STYLE[severity]}`;
      const n = document.createElement("p");
      n.className = "text-2xl font-extrabold";
      n.textContent = String(counts[severity]);
      const label = document.createElement("p");
      label.className = "mt-0.5 text-xs font-medium";
      label.textContent = SEVERITY_LABEL[severity];
      tile.append(n, label);
      summary.append(tile);
    }
  };

  const renderFilters = () => {
    if (!filters) return;
    const counts = countBySeverity(findings);
    filters.replaceChildren();

    const make = (value: Severity | "all", text: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = value === severityFilter ? FILTER_ON : FILTER_OFF;
      button.setAttribute("aria-pressed", String(value === severityFilter));
      button.textContent = text;
      button.addEventListener("click", () => {
        severityFilter = value;
        renderFilters();
        applyFilter();
      });
      return button;
    };

    filters.append(make("all", `All ${findings.length}`));
    for (const severity of SEVERITY_ORDER) {
      if (counts[severity] === 0) continue;
      filters.append(
        make(severity, `${SEVERITY_LABEL[severity]} ${counts[severity]}`),
      );
    }
  };

  const showError = (message: string) => {
    findings = [];
    current = null;
    results.hidden = false;
    if (placeholder) placeholder.hidden = true;
    list.replaceChildren();
    if (summary) summary.replaceChildren();
    if (filters) filters.replaceChildren();
    if (verdictHost) verdictHost.replaceChildren();
    if (diagramHost) renderDiagram(diagramHost, null);
    if (formattedPanel) formattedPanel.hidden = true;
    if (clean) clean.hidden = true;
    if (none) none.hidden = true;
    if (headline) headline.textContent = "Could not read that input";
    if (error) {
      error.hidden = false;
      error.textContent = message;
    }
  };

  const run = async () => {
    const text = input.value.trim();
    if (text === "" && opts.allowEmpty !== true) {
      input.focus();
      return;
    }

    if (error) error.hidden = true;

    try {
      current = await analyze(input.value);
      findings = current.findings;
    } catch (err) {
      // A rule throwing is a bug on our side, not bad input: say so plainly
      // rather than blaming what the visitor pasted.
      showError(
        `Something went wrong while checking that input: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }

    severityFilter = "all";
    if (search) search.value = "";

    results.hidden = false;
    if (placeholder) placeholder.hidden = true;

    if (verdictHost) renderVerdict(verdictHost, current.verdict);
    if (diagramHost) renderDiagram(diagramHost, current.diagram ?? null);

    // The cleaned-up source, offered only when it would actually change
    // something. A "formatted" panel identical to the input is just noise.
    if (formattedPanel) {
      const hasFormatted = typeof current.formatted === "string";
      formattedPanel.hidden = !hasFormatted;
      if (hasFormatted) {
        if (formattedCode) formattedCode.textContent = current.formatted!;
        if (formattedLabel) {
          formattedLabel.textContent = current.formattedLabel ?? "Formatted";
        }
        // Hidden when the panel renders the input rather than correcting it.
        const applyButton = q<HTMLButtonElement>("formattedapply");
        if (applyButton) applyButton.hidden = current.formattedApply === false;
        if (formattedNote) {
          formattedNote.textContent = current.formattedNote ?? "";
          formattedNote.hidden = !current.formattedNote;
        }
      }
    }

    renderSummary();
    renderFilters();
    renderFindings(list, findings);

    if (clean) clean.hidden = findings.length !== 0;
    if (headline) {
      headline.textContent =
        findings.length === 0
          ? "No issues found"
          : `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
    }

    applyFilter();

    // In the split layout the results are already beside the input, so
    // scrolling to them would drag the page away from what you just typed.
    if (!isSplit) results.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // --- input wiring --------------------------------------------------------

  q("run")?.addEventListener("click", () => void run());

  q("clear")?.addEventListener("click", () => {
    input.value = "";
    findings = [];
    results.hidden = true;
    if (placeholder) placeholder.hidden = false;
    input.focus();
  });

  // Cmd/Ctrl+Enter from inside the textarea runs the scan.
  input.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
    }
  });

  search?.addEventListener("input", applyFilter);

  // --- file input and drag-and-drop ---------------------------------------
  // Files are read with FileReader in the page; nothing is transmitted.

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      input.value = String(reader.result ?? "");
      void run();
    };
    reader.onerror = () => showError(`Could not read ${file.name}.`);
    reader.readAsText(file);
  };

  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) readFile(file);
    fileInput.value = "";
  });

  if (dropzone) {
    const setDragging = (on: boolean) => {
      dropzone.classList.toggle("ring-2", on);
      dropzone.classList.toggle("ring-brand-500/40", on);
      dropzone.classList.toggle("border-brand-400", on);
    };

    dropzone.addEventListener("dragover", (event) => {
      event.preventDefault();
      setDragging(true);
    });
    dropzone.addEventListener("dragleave", () => setDragging(false));
    dropzone.addEventListener("drop", (event) => {
      event.preventDefault();
      setDragging(false);
      const file = (event as DragEvent).dataTransfer?.files?.[0];
      if (file) readFile(file);
    });
  }

  // --- export --------------------------------------------------------------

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

  const copyButton = q<HTMLButtonElement>("copy");
  copyButton?.addEventListener("click", () => {
    void copyTo(copyButton, toMarkdown(toolName, findings, current?.verdict));
  });

  const formattedCopy = q<HTMLButtonElement>("formattedcopy");
  formattedCopy?.addEventListener("click", () => {
    if (current?.formatted) void copyTo(formattedCopy, current.formatted);
  });

  // Replace what is in the editor with the formatted version and re-run, so
  // the findings that were only about whitespace disappear in front of you.
  q("formattedapply")?.addEventListener("click", () => {
    if (!current?.formatted) return;
    input.value = current.formatted;
    void run();
  });

  q("download")?.addEventListener("click", () => {
    const blob = new Blob([toMarkdown(toolName, findings, current?.verdict)], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${exportName}.md`;
    link.click();
    URL.revokeObjectURL(url);
  });
};
