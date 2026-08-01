// @ts-check
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

// Public site URL. Override per deploy with the SITE env var so canonicals and
// the sitemap are right on a preview or staging host.
const site = process.env.SITE || "https://www.cloudopstoolkit.com";

export default defineConfig({
  site,
  // No trailing slash, and www is canonical. Neither is a ranking factor; what
  // matters is that one form is canonical and everything agrees on it: the
  // canonical tag, og:url, the sitemap, every internal link and the server.
  trailingSlash: "never",
  // Directory output, foo/index.html. "file" was tried and put ".html" into
  // every canonical, because Astro.url.pathname then ends in it. Serving /foo
  // without a redirect is handled in .htaccess instead: DirectorySlash Off
  // stops mod_dir adding the slash back, and a rewrite maps /foo to the file.
  // Stylesheets are EXTERNAL, not inlined. This was "always" until 2026-08-01,
  // with no recorded reason, and the measurement against it is lopsided:
  //
  // The bundle is 51.6 kB and was byte-identical on all 350 pages, so the site
  // shipped roughly 18 MB of duplicated CSS that no browser could cache between
  // two page views. It was also the single largest thing on most pages: the open
  // performance item about "95 pages over 120 kB of HTML" was mostly this file,
  // counted 95 times.
  //
  // Inlining buys one thing, a first paint with no extra round trip, and it buys
  // it only for a visitor who views exactly one page. Everyone who clicks a
  // second link pays the 51.6 kB again. On a 351-page site whose whole shape is
  // "arrive from search on one tool, then find the next one", that is the wrong
  // side of the trade.
  //
  // "auto" rather than "never" so a genuinely small page-specific block still
  // gets inlined instead of costing a request of its own.
  build: { inlineStylesheets: "auto" },
  vite: { plugins: [tailwindcss()] },
});
