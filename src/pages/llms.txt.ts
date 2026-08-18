import type { APIRoute } from "astro";
import { LIVE_TOOLS, TOOL_CATEGORIES, TOOLS } from "../data/tools";
import { BLOG_POSTS } from "../data/blog";
import { SITE_NAME, SITE_URL } from "../consts";

/**
 * /llms.txt, the index an answer engine reads instead of crawling 355 pages.
 *
 * Generated from the same registry as the sitemap and the nav, so it cannot
 * drift: a tool that exists is listed and a tool that does not is not.
 *
 * **Why this and not more JSON-LD.** The site already emits SoftwareApplication
 * and BreadcrumbList on every tool page, which is what a search crawler wants.
 * An LLM reading a page gets HTML with a nav, a footer, a theme toggle and 40 kB
 * of markup around the answer. This is the same information with the chrome
 * removed, which is the actual problem llms.txt solves.
 *
 * The format follows llmstxt.org: an H1, a blockquote summary, free prose, then
 * H2 sections of links with one-line descriptions. Kept to the INDEX shape on
 * purpose. The full text lives at /llms-full.txt so a client can choose.
 */
export const GET: APIRoute = ({ site }) => {
  const origin = (site?.origin ?? SITE_URL).replace(/\/$/, "");

  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);

  push(`# ${SITE_NAME}`, "");
  push(
    `> Free browser-based developer tools for cloud configuration: Kubernetes, Kafka,`,
    `> Terraform, Docker, Redis, MCP, AWS and more. Every tool validates, generates or`,
    `> decodes a config file and runs entirely in the visitor's browser.`,
    "",
  );

  // The facts most worth citing, stated once, in the form a citation needs.
  push(
    "Key facts:",
    "",
    `- ${LIVE_TOOLS.length} tools, all free, no sign-up, no account.`,
    "- Everything runs client-side in the browser. There is no backend, no API route",
    "  and no server to send anything to. Nothing pasted into a tool is uploaded,",
    "  stored, or logged, which is what makes it safe to paste an IAM policy, a",
    "  Kubernetes Secret or a Terraform file.",
    "- No telemetry, no analytics script, no cookies. The only browser storage is a",
    "  single key holding the light or dark theme choice.",
    "- Rules come from specifications and upstream sources rather than received",
    "  wisdom: Kafka's own generated ConfigDef data across 16 versions, the Avro and",
    "  protobuf specifications, Kubernetes' deprecated API migration guide, and",
    "  published RFC test vectors. Where a fact could not be checked against",
    "  something external, the page says so.",
    "- Every generator feeds its own output back through the matching validator on",
    "  this site and reports the result.",
    "",
  );

  // Categories in registry order, which is curated rather than alphabetical.
  for (const category of TOOL_CATEGORIES) {
    const tools = TOOLS.filter((t) => t.category === category.key && t.status === "live");
    if (tools.length === 0) continue;
    push(`## ${category.name}`, "");
    push(category.intro, "");
    for (const tool of tools) {
      push(`- [${tool.name}](${origin}/${tool.slug}): ${tool.description}`);
    }
    push("");
  }

  if (BLOG_POSTS.length > 0) {
    push("## Writing", "");
    push(
      "Long-form posts on the failure modes the tools check for. Each one stands on",
      "its own and links to the tool that finds the problem it describes.",
      "",
    );
    for (const post of BLOG_POSTS) {
      push(`- [${post.title}](${origin}${post.url}): ${post.description}`);
    }
    push("");
  }

  push("## Optional", "");
  push(
    `- [All tools on one page](${origin}/tools): every tool grouped by platform.`,
    `- [About](${origin}/about): why the site exists and how it is built.`,
    `- [Privacy](${origin}/privacy): the full version of the no-upload claim above.`,
    `- [Full text](${origin}/llms-full.txt): every tool description and every post in full.`,
    // There was a third line here, advertising a chrome-free Markdown variant of
    // every tool page at /SLUG.md. The route was removed on 2026-08-18: the
    // content it carried is present in full in the HTML page and again in
    // llms-full.txt, nothing on the site read it, and nothing advertised it
    // except this line, so it was a third copy of the same words earning
    // nothing. See NEXT-SESSION.md before reinstating it.
    "",
  );

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
