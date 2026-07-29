// @ts-check
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

// Public site URL. Override per deploy with the SITE env var so canonicals and
// the sitemap are right on a preview or staging host.
const site = process.env.SITE || "https://cloudopstoolkit.com";

export default defineConfig({
  site,
  // Same conventions as the Nuvozy marketing site: trailing slashes everywhere
  // (the dev server 404s on an unslashed internal link, so a mismatch is
  // caught before it ships) and inlined CSS so there is no render-blocking
  // stylesheet request.
  trailingSlash: "always",
  build: { inlineStylesheets: "always" },
  vite: { plugins: [tailwindcss()] },
});
