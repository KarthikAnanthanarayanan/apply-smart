import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "./src/site/siteFiles";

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
  const siteUrl = siteUrlFrom(loadEnv(mode, process.cwd(), "VITE_").VITE_SITE_URL);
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
