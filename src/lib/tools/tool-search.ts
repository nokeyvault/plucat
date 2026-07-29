// Find a tool by typing.
//
// The hub shows six tools per category and defers the rest to the category
// pages, which is right for browsing and wrong for someone who arrived
// knowing what they want. Search covers the whole registry, including the
// tools the hub is not currently showing, so "cronjob" finds the CronJob
// generator even though it is one of the thirty-eight Kubernetes tools behind
// a "view all" link.
//
// No index, no library, no network. Sixty-odd records is a linear scan over
// pre-normalised strings, which is microseconds, and the alternative is
// shipping a search library to save nothing.
//
// Everything is built with createElement and textContent. The query is echoed
// back in the empty state, so it is user input reaching the DOM and is
// treated exactly as carefully as anything a tool analyzes.

export interface SearchRecord {
  slug: string;
  name: string;
  tagline: string;
  category: string;
  /** name + tagline + description + keyword + category, pre-normalised. */
  haystack: string;
  /** "soon" tools are listed but not linked. */
  soon?: boolean;
}

const normalise = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const mountToolSearch = (
  root: HTMLElement,
  providedRecords?: SearchRecord[],
): void => {
  const input = root.querySelector<HTMLInputElement>("[data-search-input]");
  const results = root.querySelector<HTMLElement>("[data-search-results]");
  const list = root.querySelector<HTMLElement>("[data-search-list]");
  const summary = root.querySelector<HTMLElement>("[data-search-summary]");
  const empty = root.querySelector<HTMLElement>("[data-search-empty]");
  const dataNode = root.querySelector<HTMLScriptElement>("[data-search-data]");
  const clear = root.querySelector<HTMLButtonElement>("[data-search-clear]");

  if (!input || !results || !list) return;

  // Records come from the caller when the search lives in the nav, where they
  // are imported as a module so the browser gets ONE cached chunk instead of
  // 99 kB of JSON inlined into every page. The script-tag path is kept for a
  // single-page mount, which is how this started.
  let records: SearchRecord[] = providedRecords ?? [];
  if (providedRecords === undefined) {
    if (!dataNode) return;
    try {
      records = JSON.parse(dataNode.textContent ?? "[]") as SearchRecord[];
    } catch {
      return;
    }
  }
  if (records.length === 0) return;

  // The category sections the hub renders. They are hidden while a query is
  // active rather than filtered in place, because a partially filtered
  // category with its heading still showing reads as "this category has one
  // tool" rather than "one tool matched".
  const browseSections = Array.from(
    document.querySelectorAll<HTMLElement>("[data-hub-section]"),
  );

  const card = (record: SearchRecord): HTMLElement => {
    const wrap = document.createElement(record.soon ? "div" : "a");
    if (!record.soon) (wrap as HTMLAnchorElement).href = `/${record.slug}/`;
    wrap.className = record.soon
      ? "flex flex-col rounded-2xl border border-dashed border-ink-300 bg-ink-50/50 p-5"
      : "group flex flex-col rounded-2xl border border-ink-200 bg-white p-5 transition hover:border-brand-300";

    const title = document.createElement("h3");
    title.className = "text-sm font-bold text-ink-900";
    title.textContent = record.name;

    const tagline = document.createElement("p");
    tagline.className = record.soon
      ? "mt-1 text-xs font-medium text-ink-500"
      : "mt-1 text-xs font-medium text-brand-600";
    tagline.textContent = record.soon ? `${record.tagline} (in progress)` : record.tagline;

    const category = document.createElement("p");
    category.className = "mt-3 text-xs text-ink-500";
    category.textContent = record.category;

    wrap.append(title, tagline, category);
    return wrap;
  };

  const render = (matches: SearchRecord[], query: string) => {
    list.replaceChildren(...matches.map(card));

    if (summary) {
      summary.textContent =
        matches.length === 1 ? "1 tool" : `${matches.length} tools`;
    }

    if (empty) {
      empty.hidden = matches.length > 0;
      if (matches.length === 0) {
        // textContent, not innerHTML: this is the query the visitor typed.
        empty.textContent = `Nothing matches "${query}". Try the format, the object kind, or what you want to do with it.`;
      }
    }
  };

  const apply = () => {
    const query = input.value.trim();
    const terms = normalise(query).split(" ").filter(Boolean);
    const active = terms.length > 0;

    results.hidden = !active;
    for (const section of browseSections) section.hidden = active;
    if (clear) clear.hidden = !active;

    if (!active) return;

    // Every term must match, so a second word narrows. Matching any term
    // makes a two-word query wider than a one-word query, which is the
    // opposite of what typing more is for.
    const matches = records.filter((record) =>
      terms.every((term) => record.haystack.includes(term)),
    );

    // A name match is what the visitor almost always meant, so those sort
    // first, and an exact name match sorts above a partial one.
    const scored = matches.map((record) => {
      const name = normalise(record.name);
      const exact = name === normalise(query);
      const startsWith = name.startsWith(terms[0]);
      const inName = terms.every((term) => name.includes(term));
      return { record, rank: exact ? 0 : startsWith ? 1 : inName ? 2 : 3 };
    });
    scored.sort((a, b) => a.rank - b.rank || a.record.name.localeCompare(b.record.name));

    render(scored.map((s) => s.record), query);
  };

  input.addEventListener("input", apply);

  clear?.addEventListener("click", () => {
    input.value = "";
    apply();
    input.focus();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && input.value !== "") {
      // Stop here rather than letting Escape bubble, so the first press
      // clears the query and a second one does whatever the browser does.
      event.stopPropagation();
      input.value = "";
      apply();
    }
  });

  // "/" is the search shortcut people already have in their fingers from
  // GitHub and Slack. Ignored while typing somewhere else, or it would
  // hijack a slash meant for a path.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
    event.preventDefault();
    input.focus();
    input.select();
  });

  // Clicking away closes the panel.
  //
  // Only matters for the nav mount, where the results float over the page and
  // would otherwise sit there after the visitor has moved on. On a page mount
  // the results are a section in the flow and `[data-search-dismiss]` is absent,
  // so this does nothing, which is why it is gated on the attribute rather than
  // on a flag the caller has to remember to pass.
  const dismissable = root.querySelector("[data-search-dismiss]") !== null;
  if (dismissable) {
    document.addEventListener("click", (event) => {
      if (input.value.trim() === "") return;
      const target = event.target as Node | null;
      if (target && (results.contains(target) || input.contains(target))) return;
      // Not clearing the query: reopening on focus with the previous search
      // still there is what a visitor who clicked away by accident expects.
      results.hidden = true;
    });

    input.addEventListener("focus", () => {
      if (input.value.trim() !== "") results.hidden = false;
    });
  }

  // A query in the URL, so a search can be linked to: /?q=cronjob
  const fromUrl = new URLSearchParams(window.location.search).get("q");
  if (fromUrl) input.value = fromUrl;

  apply();
};
