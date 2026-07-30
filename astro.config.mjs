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
  build: { inlineStylesheets: "always" },
  vite: { plugins: [tailwindcss()] },
});
