import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateRawSync, deflateSync } from "node:zlib";
import { detectFormat, docxSizeProblem, extractTextIsolated, READERS } from "../extractText.js";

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

// A zip of the given parts, each deflated. declaredSize overrides the size the zip claims for a part.
function zip(parts: { name: string; content: Buffer; declaredSize?: number }[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, content, declaredSize } of parts) {
    const data = deflateRawSync(content);
    const nameBytes = Buffer.from(name);
    const header = (signature: number, size: number) => {
      const h = Buffer.alloc(size);
      h.writeUInt32LE(signature, 0);
      return h;
    };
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

// A one-page PDF whose page content is the given (already deflated) stream.
function pdfWith(content: Buffer): Uint8Array {
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, Buffer.from("\nendstream")]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  const chunks = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = chunks[0]!.length;
  objects.forEach((object, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    chunks.push(chunk);
    length += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}

const PDF = { mime: "application/pdf", extension: "pdf" } as const;

describe("extractTextIsolated", () => {
  it("reads a PDF's text in a worker thread", async () => {
    const pdf = pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
    assert.match(await extractTextIsolated(pdf, PDF), /Registered nurse/);
  });

  it("fails a PDF whose content unpacks to more than the memory allowed, instead of taking the process with it", async () => {
    const line = Buffer.from("BT /F1 12 Tf 10 10 Td (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) Tj ET\n".repeat(10_000));
    const bomb = pdfWith(deflateSync(Buffer.concat(Array.from({ length: 300 }, () => line))));
    await assert.rejects(extractTextIsolated(bomb, PDF, { heapMb: 32 }), /too much memory/);
  });

  it("fails a file that takes longer than the time allowed", async () => {
    const pdf = pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
    await assert.rejects(extractTextIsolated(pdf, PDF, { timeoutMs: 1 }), /took longer/);
  });

  it("keeps its readers: a file read after the first doesn't wait for a thread to start", async () => {
    const pdf = () => pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
    await extractTextIsolated(pdf(), PDF);
    const started = performance.now();
    assert.match(await extractTextIsolated(pdf(), PDF), /Registered nurse/);
    assert.ok(performance.now() - started < 200, "a warm reader answers in well under the time a thread takes to start");
  });

  it("reads many files at once, more than it has readers, each once", async () => {
    const texts = await Promise.all(
      Array.from({ length: READERS * 3 }, (_, i) =>
        extractTextIsolated(pdfWith(deflateSync(Buffer.from(`BT /F1 12 Tf 10 700 Td (Nurse ${i}) Tj ET`))), PDF),
      ),
    );
    texts.forEach((text, i) => assert.match(text, new RegExp(`Nurse ${i}\\b`)));
  });

  it("replaces readers that were stopped, and the next file is read", async () => {
    const pdf = () => pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
    // A warm reader can now and then answer inside 1ms; every other one is stopped and replaced.
    const stopped = await Promise.allSettled(Array.from({ length: READERS }, () => extractTextIsolated(pdf(), PDF, { timeoutMs: 1 })));
    const late = stopped.filter((r) => r.status === "rejected");
    assert.ok(late.length > 0 && late.every((r) => /took longer/.test(String(r.reason))));
    assert.match(await extractTextIsolated(pdf(), PDF), /Registered nurse/);
  });
});
