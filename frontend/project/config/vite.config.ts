import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "../../src/site/siteFiles.ts";
import { assertLocalUrls } from "../../src/site/localOnly.ts";

// frontend/project: the app's root, where index.html and public/ are, whichever folder Vite runs from. The code is in
// frontend/src, which index.html's /src/main.tsx names. Its .env files are in the repo's project/config/env/frontend.
const root = fileURLToPath(new URL("..", import.meta.url));
const src = fileURLToPath(new URL("../../src/", import.meta.url));
const envDir = fileURLToPath(new URL("../../../project/config/env/frontend", import.meta.url));

function siteFiles(siteUrl: string | null): Plugin {
  return {
    name: "site-files",
    transformIndexHtml: (html) => html.replace("<!-- site-tags -->", absoluteTags(siteUrl)),
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "robots.txt", source: robotsTxt(siteUrl) });
      if (siteUrl) this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemapXml(siteUrl) });
    },
  };
}

// Figtree and Inter come with the app (app.css), not from Google; preloading them starts their download with the
// page's, so the text swaps to them before the first paint more often than not.
function fontPreloads(): Plugin {
  return {
    name: "font-preloads",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html, { bundle }) => {
        const fonts = Object.keys(bundle ?? {}).filter((file) => /^assets\/(inter|figtree)-latin-wght-normal-.*\.woff2$/.test(file));
        const links = fonts.map((file) => `<link rel="preload" href="/${file}" as="font" type="font/woff2" crossorigin />`).join("\n    ");
        return html.replace("<!-- font-preloads -->", links);
      },
    },
  };
}

// A visitor's first screen is the newest 30 jobs, so their request starts with the page's own, before the app's code
// has arrived. Not for someone who may be signed in (a stored Supabase session): their lists come from elsewhere. The
// app's own request for the same URL (useJobList, limit 30) takes the preloaded response.
function feedPreload(apiUrl: string): Plugin {
  const href = `${apiUrl}/api/v1/jobs?limit=30`;
  const script = `<script>try{if(!Object.keys(localStorage).some(function(k){return /^sb-.+-auth-token/.test(k)})){var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.href=${JSON.stringify(href)};document.head.appendChild(l)}}catch(e){}</script>`;
  return { name: "feed-preload", transformIndexHtml: (html) => html.replace("<!-- feed-preload -->", script) };
}

export default defineConfig(({ mode }) => {
  // Vite reads .env.production only for --mode production; every other mode (development, vitest's test) reads
  // .env.local, and must stay on the local Supabase and API.
  const env = loadEnv(mode, envDir, "VITE_");
  if (mode !== "production") {
    assertLocalUrls(
      { VITE_SUPABASE_URL: env.VITE_SUPABASE_URL, VITE_API_URL: env.VITE_API_URL, API_PROXY_TARGET: process.env.API_PROXY_TARGET },
      { required: mode === "development" ? ["VITE_SUPABASE_URL"] : [], context: `vite --mode ${mode}` },
    );
  }
  const siteUrl = siteUrlFrom(env.VITE_SITE_URL);
  const proxy = { "/api": { target: process.env.API_PROXY_TARGET ?? "http://localhost:3001", changeOrigin: true } };
  return {
    root,
    cacheDir: fileURLToPath(new URL("../../node_modules/.vite", import.meta.url)), // with the packages, not under root
    envDir,
    resolve: { alias: [{ find: /^\/src\//, replacement: src }] },
    plugins: [react(), siteFiles(siteUrl), fontPreloads(), feedPreload(env.VITE_API_URL ?? "")],
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["tests/support/setup.ts"],
      dir: src,
      include: ["**/*.test.{ts,tsx}"],
    },
  };
});
