import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateRawSync, deflateSync } from "node:zlib";
import { detectFormat, docxSizeProblem, READERS, readers } from "../extractText.js";
import { pdfWith } from "./resumeText.js";

// The start of a zip holding the named entry: enough for detectFormat, which only reads entry names.
function zipWith(entry: string): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(26), Buffer.from(entry)]));
}

describe("detectFormat", () => {
  it("reads PDFs and Word documents from their bytes", () => {
    assert.equal(detectFormat(new Uint8Array(Buffer.from("%PDF-1.7\n")))?.extension, "pdf");
    assert.equal(detectFormat(zipWith("word/document.xml"))?.extension, "docx");
  });

  it("rejects spreadsheets, slide decks and other files", () => {
    assert.equal(detectFormat(zipWith("xl/workbook.xml")), null);
    assert.equal(detectFormat(zipWith("ppt/presentation.xml")), null);
    assert.equal(detectFormat(new Uint8Array(Buffer.from("\xd0\xcf\x11\xe0", "latin1"))), null); // legacy .doc
    assert.equal(detectFormat(new Uint8Array(Buffer.from("plain text resume"))), null);
  });
});

// A zip record's header: its signature, then zeros to its size.
function header(signature: number, size: number) {
  const h = Buffer.alloc(size);
  h.writeUInt32LE(signature, 0);
  return h;
}

// A zip of the given parts, each deflated. declaredSize overrides the size the zip claims for a part.
function zip(parts: { name: string; content: Buffer; declaredSize?: number }[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, content, declaredSize } of parts) {
    const data = deflateRawSync(content);
    const nameBytes = Buffer.from(name);
    const local = header(0x04034b50, 30);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declaredSize ?? content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = header(0x02014b50, 46);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(declaredSize ?? content.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

describe("docxSizeProblem", () => {
  const big = Buffer.alloc(30 * 1024 * 1024, "a"); // deflates to about 30 KB

  it("passes a document of ordinary size", () => {
    assert.equal(docxSizeProblem(zip([{ name: "word/document.xml", content: Buffer.from("<w:document/>") }])), null);
  });

  it("refuses a part that unzips to more than the limit (a zip bomb)", () => {
    assert.match(docxSizeProblem(zip([{ name: "word/document.xml", content: big }])) ?? "", /too large/);
  });

  it("refuses a part that unzips to more than the small size it declares, without unzipping all of it", () => {
    const bomb = zip([{ name: "word/document.xml", content: big, declaredSize: 1024 }]);
    assert.match(docxSizeProblem(bomb) ?? "", /too large/);
  });

  it("refuses a zip whose end record points the zip library at another directory than the one checked", () => {
    const ok = Buffer.from(zip([{ name: "word/document.xml", content: Buffer.from("<w:document/>") }]));
    const end = ok.length - 22;
    // A zip64 marker: the library would read the zip64 directory instead.
    const zip64 = Buffer.from(ok);
    zip64.writeUInt16LE(0xffff, end + 10);
    assert.match(docxSizeProblem(new Uint8Array(zip64)) ?? "", /can't read|isn't one/);
    // Bytes between the directory and the end record: the library would shift every offset by them.
    const shifted = Buffer.concat([ok.subarray(0, end), Buffer.alloc(64), ok.subarray(end)]);
    assert.match(docxSizeProblem(new Uint8Array(shifted)) ?? "", /isn't one/);
  });

  it("checks every directory header the zip library reads, not just as many as the end record counts", () => {
    const bomb = Buffer.from(zip([{ name: "word/document.xml", content: big, declaredSize: 10 }]));
    for (const count of [0, 1]) {
      const lying = Buffer.from(bomb);
      lying.writeUInt16LE(count, lying.length - 22 + 8);
      lying.writeUInt16LE(count, lying.length - 22 + 10);
      const twoHeaders =
        count === 1
          ? zip([
              { name: "a.xml", content: Buffer.from("x") },
              { name: "word/document.xml", content: big, declaredSize: 10 },
            ])
          : null;
      if (twoHeaders) Buffer.from(twoHeaders.buffer).writeUInt16LE(1, twoHeaders.byteLength - 22 + 10);
      assert.match(docxSizeProblem(new Uint8Array(twoHeaders ?? lying)) ?? "", /too large/, `count ${count}`);
    }
  });

  it("refuses parts that together unzip to more than the limit", () => {
    const parts = Array.from({ length: 6 }, (_, i) => ({ name: `word/part${i}.xml`, content: big.subarray(0, 18 * 1024 * 1024) }));
    assert.match(docxSizeProblem(zip(parts)) ?? "", /too large/);
  });
});

const PDF = { mime: "application/pdf", extension: "pdf" } as const;

describe("readers", () => {
  it("reads a PDF's text in a worker thread", async () => {
    const pdf = pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
    assert.match(await readers.read(pdf, PDF), /Registered nurse/);
  });

  it("keeps its readers: a file read after the first doesn't wait for a thread to start", async () => {
    await readers.read(pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET"))), PDF);
    const started = performance.now();
    assert.match(
      await readers.read(pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET"))), PDF),
      /Registered nurse/,
    );
    assert.ok(performance.now() - started < 200, "a warm reader answers in well under the time a thread takes to start");
  });

  it("reads many files at once, more than it has readers, each once", async () => {
    const texts = await Promise.all(
      Array.from({ length: READERS * 3 }, (_, i) =>
        readers.read(pdfWith(deflateSync(Buffer.from(`BT /F1 12 Tf 10 700 Td (Nurse ${i}) Tj ET`))), PDF),
      ),
    );
    texts.forEach((text, i) => assert.match(text, new RegExp(`Nurse ${i}\\b`)));
  });
});
