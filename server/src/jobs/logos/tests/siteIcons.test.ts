import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { iconsToTry, isBuilderIcon, manifestIcons, readHomePage } from "../siteIcons.js";

const PAGE = `<html><head>
<title>Home &#x2014; Estia Health</title>
<meta property="og:site_name" content="Estia Health">
<meta property="og:image" content="/img/estia-logo-square.png">
<meta property="og:image" content="/img/hero-photo.jpg">
<meta name="msapplication-TileImage" content="/tile-144.png">
<link rel="icon" href="/favicon-32.png" sizes="32x32">
<link rel="icon" href="/favicon-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/apple.png">
<link rel="mask-icon" href="/mask.svg">
<link rel="icon" type="image/svg+xml" href="https://cdn.example.com/icon.svg">
<link rel="manifest" href="/site.webmanifest">
<script type="application/ld+json">{"@type":"Organization","logo":{"@type":"ImageObject","url":"https:\\/\\/www.estiahealth.com.au\\/logo.png"}}</script>
</head><body></body></html>`;

describe("readHomePage", () => {
  const page = readHomePage(PAGE, "https://www.estiahealth.com.au/");

  it("reads the page's icons with their sizes, leaving out a mask-icon", () => {
    assert.deepEqual(page.icons, [
      { url: "https://www.estiahealth.com.au/favicon-32.png", size: 32 },
      { url: "https://www.estiahealth.com.au/favicon-192.png", size: 192 },
      { url: "https://www.estiahealth.com.au/apple.png", size: 180 },
      { url: "https://cdn.example.com/icon.svg", size: 1024 },
    ]);
    assert.equal(page.manifest, "https://www.estiahealth.com.au/site.webmanifest");
  });

  it("reads its names, decoding entities", () => {
    assert.deepEqual(page.names, ["Home — Estia Health", "Estia Health"]);
  });

  it("reads the logos it names: a social image called a logo, a tile image, its schema.org logo", () => {
    assert.deepEqual(page.logos, [
      "https://www.estiahealth.com.au/img/estia-logo-square.png",
      "https://www.estiahealth.com.au/tile-144.png",
      "https://www.estiahealth.com.au/logo.png",
    ]);
  });
});

describe("manifestIcons", () => {
  it("reads a manifest's icons, leaving out monochrome ones", () => {
    const json = {
      icons: [{ src: "/a-512.png", sizes: "512x512" }, { src: "/mono.png", sizes: "512x512", purpose: "monochrome" }, { src: 3 }],
    };
    assert.deepEqual(manifestIcons(json, "https://x.com/m/site.webmanifest"), [{ url: "https://x.com/a-512.png", size: 512 }]);
    assert.deepEqual(manifestIcons("nope", "https://x.com/"), []);
  });
});

describe("iconsToTry", () => {
  it("tries the largest first, skips icons declared too small, then the default places and the logos", () => {
    const page = readHomePage(PAGE, "https://www.estiahealth.com.au/");
    assert.deepEqual(iconsToTry(page.icons, page.logos, "https://www.estiahealth.com.au/"), [
      "https://cdn.example.com/icon.svg",
      "https://www.estiahealth.com.au/favicon-192.png",
      "https://www.estiahealth.com.au/apple.png",
      "https://www.estiahealth.com.au/apple-touch-icon.png",
      "https://www.estiahealth.com.au/img/estia-logo-square.png",
      "https://www.estiahealth.com.au/tile-144.png",
      "https://www.estiahealth.com.au/logo.png",
      "https://www.estiahealth.com.au/favicon.ico",
    ]);
  });

  it("tries at most six declared icons", () => {
    const icons = Array.from({ length: 10 }, (_, i) => ({ url: `https://x.com/i${i}.png`, size: 100 + i }));
    const urls = iconsToTry(icons, [], "https://x.com/");
    assert.equal(urls.length, 8);
    assert.equal(urls[0], "https://x.com/i9.png");
  });
});

describe("isBuilderIcon", () => {
  it("knows the icons site builders give a site without its own", () => {
    for (const url of [
      "https://www.crosby.com.au/wp-includes/images/w-logo-gray-white-bg.png",
      "https://static1.squarespace.com/universal/default-favicon.ico",
      "https://www.wix.com/favicon.ico",
      "https://assets-global.website-files.com/img/webclip.png",
    ])
      assert.ok(isBuilderIcon(url), url);
  });

  it("takes a company's own icon kept on a builder's servers", () => {
    for (const url of [
      "https://cdn.prod.website-files.com/65b8cd72835ceeacd4449a53/69a17e4f0c916c644f4de1cd_webclip%20lg.png",
      "https://kearneygroup.com.au/wp-content/uploads/2019/12/cropped-KG_favicon-1-300x300.png",
    ])
      assert.ok(!isBuilderIcon(url), url);
  });

  it("is never tried", () => {
    const icons = [{ url: "https://x.com/wp-includes/images/w-logo-blue-white-bg.png", size: 512 }];
    assert.ok(!iconsToTry(icons, [], "https://x.com/").some(isBuilderIcon));
  });
});
