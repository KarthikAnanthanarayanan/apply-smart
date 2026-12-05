import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { blankReason, LOGO_SIZE, makeLogo } from "../logoImage.js";

// A size x size PNG: a dark-blue disc on a clear background, unless the colour says otherwise.
async function disc(size: number, colour = "#123f8c", height = size): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${height}"><circle cx="${size / 2}" cy="${height / 2}" r="${Math.min(size, height) / 3}" fill="${colour}"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

// An .ico file holding one PNG.
function ico(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = size >= 256 ? 0 : size;
  header[7] = size >= 256 ? 0 : size;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

describe("makeLogo", () => {
  it("makes a 96x96 WebP on white, named by a hash of its bytes", async () => {
    const logo = await makeLogo(await disc(128));
    assert.ok(!("refused" in logo));
    const meta = await sharp(logo.webp).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, meta.hasAlpha], ["webp", LOGO_SIZE, LOGO_SIZE, false]);
    assert.match(logo.hash, /^[0-9a-f]{12}$/);
    const again = await makeLogo(await disc(128));
    assert.ok(!("refused" in again) && again.hash === logo.hash);
    const corner = await sharp(logo.webp).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    assert.ok(
      corner.every((value) => value > 245),
      "the clear background becomes white",
    );
  });

  it("refuses an icon under 64px or far from square", async () => {
    assert.deepEqual(await makeLogo(await disc(48)), { refused: "48x48 is too small" });
    assert.deepEqual(await makeLogo(await disc(200, "#123f8c", 100)), { refused: "200x100 isn't square enough" });
    assert.ok(!("refused" in (await makeLogo(await disc(120, "#123f8c", 100)))), "1.2 to 1 is square enough");
  });

  it("refuses an icon that shows almost nothing on white", async () => {
    assert.deepEqual(await makeLogo(await disc(128, "#ffffff")), { refused: "almost nothing on white" });
    assert.deepEqual(await makeLogo(await disc(128, "#f2f2f2")), { refused: "almost nothing on white" });
    const square = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#c8102e" } })
      .png()
      .toBuffer();
    assert.deepEqual(await makeLogo(square), { refused: "one flat colour" });
  });

  it("draws a small vector icon large, so it's taken whatever its declared size", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><rect x="4" y="4" width="16" height="16" fill="#0a7"/></svg>',
    );
    const logo = await makeLogo(svg);
    assert.ok(!("refused" in logo));
    const meta = await sharp(logo.webp).metadata();
    assert.deepEqual([meta.width, meta.height], [LOGO_SIZE, LOGO_SIZE]);
  });

  it("reads the largest image in an .ico file", async () => {
    assert.ok(!("refused" in (await makeLogo(ico(await disc(128), 128)))));
    assert.deepEqual(await makeLogo(ico(await disc(32), 32)), { refused: "32x32 is too small" });
  });

  it("refuses what isn't an image", async () => {
    assert.deepEqual(await makeLogo(Buffer.alloc(0)), { refused: "not an image" });
    assert.deepEqual(await makeLogo(Buffer.from("<html>Access denied</html>")), { refused: "not an image" });
  });
});

describe("blankReason", () => {
  const pixels = (fill: (i: number) => [number, number, number]) => {
    const rgb = Buffer.alloc(100 * 3);
    for (let i = 0; i < 100; i++) rgb.set(fill(i), i * 3);
    return rgb;
  };

  it("needs 2% of the logo to be ink", () => {
    assert.equal(blankReason(pixels((i) => (i < 2 ? [0, 0, 0] : [255, 255, 255]))), null);
    assert.equal(blankReason(pixels((i) => (i < 1 ? [0, 0, 0] : [255, 255, 255]))), "almost nothing on white");
    assert.equal(blankReason(pixels(() => [230, 230, 230])), "almost nothing on white");
  });

  it("refuses one flat colour", () => {
    assert.equal(blankReason(pixels(() => [200, 16, 46])), "one flat colour");
  });
});
