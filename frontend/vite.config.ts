import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "./src/site/siteFiles";
import { assertLocalUrls } from "./src/site/localOnly";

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

export default defineConfig(({ mode }) => {
  // Vite reads .env.production only for --mode production; every other mode (development, vitest's test) reads
  // .env.local, and must stay on the local Supabase and API.
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (mode !== "production") {
    assertLocalUrls(
      { VITE_SUPABASE_URL: env.VITE_SUPABASE_URL, VITE_API_URL: env.VITE_API_URL, API_PROXY_TARGET: process.env.API_PROXY_TARGET },
      { required: mode === "development" ? ["VITE_SUPABASE_URL"] : [], context: `vite --mode ${mode}` },
    );
  }
  const siteUrl = siteUrlFrom(env.VITE_SITE_URL);
  const proxy = { "/api": { target: process.env.API_PROXY_TARGET ?? "http://localhost:3001", changeOrigin: true } };
  return {
    plugins: [react(), siteFiles(siteUrl)],
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
    },
  };
});
