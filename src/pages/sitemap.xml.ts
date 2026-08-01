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

// No trailing slashes: the canonical form is /foo, and a sitemap listing /foo/
// hands a crawler a URL that 301s.
//
// The legal pages are included. They were omitted, and privacy and terms being
// indexed is a small trust signal that costs nothing.
//
// changefreq is a hint and a weak one, but it should not be a lie. The blog
// claimed weekly with one old post in it.
const staticPages: Entry[] = [
  { path: "/", changefreq: "weekly", priority: "1.0" },
  // Ranked above the category pages and below the hub. It lists every live tool,
  // so it changes whenever one ships, which is more often than anything else here.
  { path: "/tools", changefreq: "weekly", priority: "0.9" },
  { path: "/blog", changefreq: "monthly", priority: "0.7" },
  { path: "/about", changefreq: "monthly", priority: "0.4" },
  { path: "/privacy", changefreq: "yearly", priority: "0.3" },
  { path: "/terms", changefreq: "yearly", priority: "0.3" },
  { path: "/contact", changefreq: "yearly", priority: "0.3" },
];

const toolPages: Entry[] = LIVE_TOOLS.map((tool) => ({
  path: `/${tool.slug}`,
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
  path: `/category/${category.key}`,
  changefreq: "monthly",
  priority: "0.8",
}));

const blogModules = import.meta.glob<{
  frontmatter: { pubDate?: string; updatedDate?: string };
  url?: string;
}>("./blog/*.md", { eager: true });

const blogPages: Entry[] = Object.values(blogModules).map((m) => ({
  path: (m.url ?? "").replace(/\/+$/, ""),
  changefreq: "monthly",
  priority: "0.6",
  lastmod: m.frontmatter.updatedDate ?? m.frontmatter.pubDate,
}));

export const GET: APIRoute = ({ site }) => {
  const origin = (site?.toString() ?? `${SITE_URL}/`).replace(/\/$/, "");

  // Every URL carries a lastmod. Without one a crawler cannot tell which of 200
  // pages changed, which matters on a site this size with a finite crawl
  // budget. A blog post supplies its own date; everything else is generated at
  // build time, so the build date is the honest answer for when this copy of
  // the page came into existence.
  const built = new Date().toISOString().slice(0, 10);
  const entries = [...staticPages, ...categoryPages, ...toolPages, ...blogPages].map(
    (e) => ({ ...e, lastmod: e.lastmod ?? built }),
  );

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
