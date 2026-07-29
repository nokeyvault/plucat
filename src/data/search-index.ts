// The registry, flattened for the search box in the nav.
//
// ## Why this is a module and not a JSON script tag
//
// The search used to live on the hub only, where the records could be
// serialised into a `<script type="application/json">` on that one page. Moving
// it into the nav puts it on every page, and inlining 99 kB of JSON into 184
// HTML files is **17.8 MB of markup that no browser can cache**, because inline
// content is part of the document rather than a separate resource.
//
// As a module imported by the nav script it becomes one hashed chunk under
// `/_astro/`, downloaded once on the first page and served from cache on every
// page after. That is the whole reason this file exists.
//
// ## The haystack is normalised here, at build time
//
// Lowercased and stripped of punctuation once, during the build, so the browser
// does a plain `includes()` over strings that are already in the right shape.
// That is what makes a search index unnecessary: a linear pass over a couple of
// hundred short strings is microseconds, and any search library would be larger
// than the data it searches.

import { TOOLS, TOOL_CATEGORIES } from "./tools";
import type { SearchRecord } from "../lib/tools/tool-search";

const categoryName = new Map(TOOL_CATEGORIES.map((c) => [c.key, c.name]));

const normalise = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const SEARCH_RECORDS: SearchRecord[] = TOOLS.map((tool) => ({
  slug: tool.slug,
  name: tool.name,
  tagline: tool.tagline,
  category: categoryName.get(tool.category) ?? tool.category,
  // Everything somebody might type. `keyword` carries the synonyms a name does
  // not: somebody looking for the CronJob generator may type "schedule", and
  // somebody looking for the consumer lag page may type "behind".
  haystack: normalise(
    [
      tool.name,
      tool.short,
      tool.tagline,
      tool.description,
      tool.keyword,
      categoryName.get(tool.category) ?? tool.category,
    ].join(" "),
  ),
  ...(tool.status === "live" ? {} : { soon: true }),
}));
