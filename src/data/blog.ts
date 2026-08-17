import { TOOLS, TOOL_CATEGORIES, type ToolCategory } from "./tools";

/**
 * The blog, read once and shared.
 *
 * Posts need no registration: they are markdown files under src/pages/blog and
 * Astro routes them by filename. That is still true. What was missing is that
 * NOTHING ELSE ON THE SITE COULD SEE THEM. Only /blog listed the posts, so
 * sixteen pages of prose sat off to one side with no path in from the 312 tool
 * pages or the 15 category pages that they were written to support.
 *
 * This module is the seam. It globs the same directory /blog does and resolves
 * each post's `tool` frontmatter against the registry, which gives every post a
 * category for free. A tool changing category takes its posts with it and there
 * is no second list to forget.
 *
 * `eager: true` is deliberate. These are static pages built once, the payload
 * is frontmatter rather than rendered bodies, and a lazy glob would make every
 * consumer async for no delivered byte.
 */
export interface BlogFrontmatter {
  title: string;
  description: string;
  pubDate: string;
  updatedDate?: string;
  /** Slug of the tool this post is about. Checked against the registry. */
  tool?: string;
}

interface PostModule {
  frontmatter: BlogFrontmatter;
  url?: string;
  rawContent?: () => string;
}

export interface BlogPost {
  url: string;
  title: string;
  description: string;
  pubDate: string;
  updatedDate?: string;
  /** Resolved only when the frontmatter slug is a LIVE tool, never guessed. */
  tool?: { slug: string; name: string; short: string };
  category: ToolCategory | null;
  categoryName: string | null;
}

const modules = Object.values(
  import.meta.glob<PostModule>("../pages/blog/*.md", { eager: true }),
);

/**
 * A post whose `tool` names something that is not a live tool resolves to
 * undefined rather than rendering a link. check-consistency.mjs fails on that
 * case separately, so this filter never silently hides a typo: it only stops a
 * typo from shipping as a dead link while the check is being read.
 */
const resolve = (slug: string | undefined) => {
  if (slug === undefined) return undefined;
  const tool = TOOLS.find((t) => t.slug === slug && t.status === "live");
  return tool === undefined
    ? undefined
    : { slug: tool.slug, name: tool.name, short: tool.short, category: tool.category };
};

export const BLOG_POSTS: BlogPost[] = modules
  .map((post) => {
    const tool = resolve(post.frontmatter.tool);
    const category = tool?.category ?? null;
    return {
      // Astro fills `url` for a page glob. The fallback keeps a build from
      // emitting href="undefined" if that implementation detail ever moves.
      url: post.url ?? "/blog",
      title: post.frontmatter.title,
      description: post.frontmatter.description,
      pubDate: post.frontmatter.pubDate,
      updatedDate: post.frontmatter.updatedDate,
      tool: tool && { slug: tool.slug, name: tool.name, short: tool.short },
      category,
      categoryName:
        category === null
          ? null
          : (TOOL_CATEGORIES.find((c) => c.key === category)?.name ?? null),
    };
  })
  .sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());

/** Posts written about one specific tool. Usually none or one. */
export const postsForTool = (slug: string): BlogPost[] =>
  BLOG_POSTS.filter((post) => post.tool?.slug === slug);

/** Posts about any tool in a category, newest first. */
export const postsForCategory = (category: ToolCategory): BlogPost[] =>
  BLOG_POSTS.filter((post) => post.category === category);

/** Most recent posts, for the homepage strip. */
export const recentPosts = (limit: number): BlogPost[] => BLOG_POSTS.slice(0, limit);

/**
 * Post bodies, keyed by url, with the frontmatter stripped.
 *
 * Separate from BLOG_POSTS on purpose. `rawContent` is a function, so the text
 * costs nothing until something asks for it, and only /llms-full.txt does. Every
 * other consumer wants titles and descriptions and should not carry 40,000 words
 * of markdown to get them.
 *
 * Guarded rather than assumed: `rawContent` is an Astro implementation detail,
 * and a full-text file that silently emits nothing but headings is worse than
 * one that is obviously missing.
 */
export const postBodies = (): Map<string, string> => {
  const bodies = new Map<string, string>();
  for (const post of modules) {
    if (typeof post.rawContent !== "function") continue;
    const body = post.rawContent().replace(/^---[\s\S]*?---\s*/, "").trim();
    if (body.length > 0) bodies.set(post.url ?? "", body);
  }
  return bodies;
};

export const formatPostDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
