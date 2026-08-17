import type { APIRoute, GetStaticPaths } from "astro";
import { LIVE_TOOLS, TOOL_CATEGORIES, TOOLS } from "../data/tools";
import { TOOL_MISTAKES } from "../data/tool-mistakes";
import { TOOL_EXAMPLES } from "../data/tool-examples";
import { TOOL_SCENARIOS } from "../data/tool-scenarios";
import { relatedTools } from "../data/related";
import { SITE_NAME, SITE_URL } from "../consts";

/**
 * A `.md` variant of every tool page, at `/SLUG.md`.
 *
 * **Why this exists.** `/llms.txt` is an index and `/llms-full.txt` is the whole
 * site in one document, which is 300 kB and growing. Neither answers "give me
 * the page I am looking at, without the chrome". An answer engine that lands on
 * a tool page gets a nav, a footer, a theme toggle, a scenario loader and 40 kB
 * of markup around three paragraphs of substance. This is those paragraphs.
 *
 * **Why it is generated from the registry rather than from the .astro file.**
 * The explainer prose on a tool page lives inside its template as a TypeScript
 * object, so extracting it would mean either parsing Astro files at build time
 * or duplicating the copy into a data file and keeping the two in step. Both are
 * worse than what is here. Everything below comes from data the build already
 * enforces the existence of: `npm run check` fails when a live tool has no
 * registry entry, and mistakes coverage is at 100% of live tools, so no page
 * generated here can come out empty.
 *
 * **What this deliberately does not include.** The explainer sections, because
 * of the above, and the tool itself, because it is interactive. A reader who
 * wants either follows the canonical link at the top, which is the first line of
 * the document for exactly that reason.
 *
 * The route file is `[slug].md.ts` rather than `[slug].ts` so the emitted path
 * carries the extension: a client asking for `/jq-filter-tester.md` gets
 * Markdown, and `/jq-filter-tester/` still gets the page. `check-consistency`
 * counts `.astro` files when it looks for tool pages, so this dynamic route is
 * not mistaken for one.
 */
export const getStaticPaths: GetStaticPaths = () =>
  LIVE_TOOLS.map((tool) => ({ params: { slug: tool.slug } }));

/** Markdown needs the pipe escaped inside a table cell, and nothing else. */
const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** A fenced block, with the fence long enough to survive a backtick in the body. */
const fence = (body: string, language = ""): string => {
  const longest = (body.match(/`+/g) ?? []).reduce((a, b) => Math.max(a, b.length), 0);
  const bar = "`".repeat(Math.max(3, longest + 1));
  return `${bar}${language}\n${body}\n${bar}`;
};

export const GET: APIRoute = ({ params, site }) => {
  const origin = (site?.origin ?? SITE_URL).replace(/\/$/, "");
  const tool = TOOLS.find((t) => t.slug === params.slug && t.status === "live");
  if (tool === undefined) return new Response("Not found", { status: 404 });

  const category = TOOL_CATEGORIES.find((c) => c.key === tool.category);
  const mistakes = TOOL_MISTAKES[tool.slug] ?? [];
  const examples = TOOL_EXAMPLES[tool.slug] ?? [];
  const scenarios = TOOL_SCENARIOS[tool.slug] ?? [];

  const out: string[] = [];
  const push = (...lines: string[]) => out.push(...lines);

  push(`# ${tool.name}`, "");
  push(`> ${tool.tagline === undefined || tool.tagline === "" ? "" : `${tool.tagline}. `}${tool.description}`, "");
  push(`- Canonical page: ${origin}/${tool.slug}/`);
  push(`- Category: ${category?.name ?? tool.category}`);
  push(`- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.`);
  push("");

  // --- worked examples ------------------------------------------------------
  //
  // These carry an `expectFinding` the build verifies against the real engine,
  // so every claim below is one something enforces rather than prose.
  if (examples.length > 0) {
    push("## Worked examples", "");
    push(
      "Each of these is checked against the tool's own engine at build time: the",
      "input really does produce the finding named, or the build fails.",
      "",
    );
    for (const example of examples) {
      push(`### ${example.label}`, "");
      push(example.shows, "");
      push(fence(example.input), "");
      push(`Produces: \`${example.expectFinding}\``, "");
    }
  }

  if (scenarios.length > 0) {
    push("## Worked scenarios", "");
    for (const scenario of scenarios) {
      push(`### ${scenario.label}`, "");
      push(scenario.shows, "");
      if (scenario.kind === "form") {
        const fields = Object.entries(scenario.fields)
          .map(([name, value]) => `${name}: ${String(value)}`)
          .join("\n");
        push(fence(fields), "");
        if (scenario.expectFinding !== undefined) {
          push(`Produces: \`${scenario.expectFinding}\``, "");
        }
      }
    }
  }

  // --- the mistakes, which are the citable part -----------------------------
  if (mistakes.length > 0) {
    push("## Common mistakes", "");
    for (const m of mistakes) {
      push(`### ${m.mistake}`, "");
      push(`**Why it goes wrong.** ${m.why}`, "");
      push(`**Instead.** ${m.instead}`, "");
    }
  }

  // --- where to go next -----------------------------------------------------
  const seeAlso = tool.seeAlso ?? [];
  if (seeAlso.length > 0) {
    push("## Related, and why", "");
    push("| Tool | Why |", "|---|---|");
    for (const link of seeAlso) {
      const target = TOOLS.find((t) => t.slug === link.to);
      if (target === undefined) continue;
      push(`| [${cell(target.name)}](${origin}/${target.slug}.md) | ${cell(link.why)} |`);
    }
    push("");
  }

  const related = relatedTools(tool.slug, 5).related.filter(
    (t) => !seeAlso.some((link) => link.to === t.slug),
  );
  if (related.length > 0) {
    push(`## Others in ${category?.name ?? tool.category}`, "");
    for (const other of related) {
      push(`- [${other.name}](${origin}/${other.slug}.md): ${other.description}`);
    }
    push("");
  }

  push("---", "");
  push(
    `${SITE_NAME}. Every tool here runs in the browser with no backend, so nothing`,
    `pasted into one leaves the machine it was pasted on. The index of all tools in`,
    `this format is at ${origin}/llms.txt.`,
    "",
  );

  return new Response(out.join("\n"), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
