import type { APIRoute } from "astro";
import { LIVE_TOOLS, TOOL_CATEGORIES, TOOLS } from "../data/tools";
import { BLOG_POSTS, postBodies } from "../data/blog";
import { SITE_NAME, SITE_URL } from "../consts";

/**
 * /llms-full.txt, the whole site as one plain-text document.
 *
 * The companion to /llms.txt, which is an index of links. This is the content,
 * so a client that would otherwise fetch 355 pages to answer one question can
 * fetch one file instead.
 *
 * **What is in it, and what is honestly not.** Every tool contributes its name,
 * what it does, the search intent it was written for and its URL, all of which
 * come from the registry. The blog posts contribute their full text, because
 * they are markdown and the text is the page. The tool pages' own explainer
 * prose is NOT here: it lives inside .astro templates, and extracting it would
 * mean either parsing built HTML or maintaining a second copy of the copy. A
 * second copy of prose is the thing this repository has been bitten by three
 * times, so the file says what it contains rather than pretending to be
 * complete.
 */
export const GET: APIRoute = ({ site }) => {
  const origin = (site?.origin ?? SITE_URL).replace(/\/$/, "");
  const bodies = postBodies();

  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);

  push(`# ${SITE_NAME}: full text`, "");
  push(
    `> ${LIVE_TOOLS.length} free browser-based developer tools for cloud configuration,`,
    `> plus ${BLOG_POSTS.length} long-form posts. Everything runs client-side; nothing`,
    `> pasted into a tool is uploaded, stored or logged.`,
    "",
    `Source: ${origin}`,
    `Index version: ${origin}/llms.txt`,
    "",
    "This file contains every tool's description and every blog post in full. The",
    "explainer prose on individual tool pages is not included, because it lives in",
    "page templates rather than in content files and a second copy would drift.",
    "",
    "---",
    "",
  );

  push("# Tools", "");
  for (const category of TOOL_CATEGORIES) {
    const tools = TOOLS.filter((t) => t.category === category.key && t.status === "live");
    if (tools.length === 0) continue;
    push(`## ${category.name}`, "", category.intro, "");
    for (const tool of tools) {
      push(
        `### ${tool.name}`,
        "",
        `URL: ${origin}/${tool.slug}`,
        `Summary: ${tool.tagline}.`,
        `Search intent: ${tool.keyword}`,
        "",
        tool.description,
        "",
      );
    }
  }

  push("---", "", "# Writing", "");
  for (const post of BLOG_POSTS) {
    push(
      `## ${post.title}`,
      "",
      `URL: ${origin}${post.url}`,
      `Published: ${post.pubDate}${post.updatedDate ? `  Updated: ${post.updatedDate}` : ""}`,
    );
    if (post.tool) push(`Tool: ${origin}/${post.tool.slug} (${post.tool.name})`);
    push("", post.description, "");
    const body = bodies.get(post.url);
    push(body ?? "[body unavailable at build time]", "", "---", "");
  }

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
