import type { APIRoute } from "astro";
import { LIVE_TOOLS, TOOL_CATEGORIES, TOOLS } from "../data/tools";
import { SITE_URL } from "../consts";

// Self-maintaining: tool URLs come from the registry and blog posts from the
// markdown files, so neither can be forgotten when one is added.

interface Entry {
  path: string;
  changefreq: string;
  priority: string;
  lastmod?: string;
}

const staticPages: Entry[] = [
  { path: "/", changefreq: "weekly", priority: "1.0" },
  { path: "/blog/", changefreq: "weekly", priority: "0.7" },
  { path: "/about/", changefreq: "monthly", priority: "0.4" },
];

const toolPages: Entry[] = LIVE_TOOLS.map((tool) => ({
  path: `/${tool.slug}/`,
  changefreq: "monthly",
  priority: "0.9",
}));

// Category pages sit between the hub and the tools, and target the "kubernetes
// tools" style of search the hub was never going to answer well.
//
// The filter has to match `getStaticPaths` in category/[category].astro exactly,
// because that page is what these URLs resolve to. It did not: this listed every
// declared category while the page only builds the ones holding at least one
// tool, so declaring `kafka` in the registry before its first tool existed put a
// URL in the sitemap that returned a 404. The header above says this file is
// self-maintaining, and for tools and blog posts it is; categories were the gap.
const categoryPages: Entry[] = TOOL_CATEGORIES.filter((category) =>
  TOOLS.some((tool) => tool.category === category.key),
).map((category) => ({
  path: `/category/${category.key}/`,
  changefreq: "monthly",
  priority: "0.8",
}));

const blogModules = import.meta.glob<{
  frontmatter: { pubDate?: string; updatedDate?: string };
  url?: string;
}>("./blog/*.md", { eager: true });

const blogPages: Entry[] = Object.values(blogModules).map((m) => ({
  path: `${m.url}/`.replace(/\/+$/, "/"),
  changefreq: "monthly",
  priority: "0.6",
  lastmod: m.frontmatter.updatedDate ?? m.frontmatter.pubDate,
}));

export const GET: APIRoute = ({ site }) => {
  const origin = (site?.toString() ?? `${SITE_URL}/`).replace(/\/$/, "");
  const entries = [...staticPages, ...categoryPages, ...toolPages, ...blogPages];

  const urls = entries
    .map((e) => {
      const lastmod = e.lastmod ? `\n    <lastmod>${e.lastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${origin}${e.path}</loc>${lastmod}\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`;
    })
    .join("\n");

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  );
};
