// A made-up resume for the tests to upload and parse.
export const RESUME_TEXT = `Jack O'Brien
A-Grade Electrician | Ipswich QLD | 0400 555 303 | jack.obrien.sparky@example.com

SUMMARY
Licensed electrician (QLD Electrical Licence 123456) with 8 years in commercial and industrial work since finishing my apprenticeship. Looking for a leading hand or senior electrician role in Brisbane's west.

EXPERIENCE
Electrician / Leading Hand, Stowe Australia, Brisbane (2021 - present)
- Lead a crew of 4 on commercial fit-outs up to $3M, including the Springfield Central office tower
- Install and test switchboards, LV distribution and emergency lighting to AS/NZS 3000
- Mentor 2 apprentices through their Cert III
Electrician, Ipswich Electrical Services (2018 - 2021)
- Domestic and light commercial installs, solar PV connections and fault finding
Apprentice Electrician, Ipswich Electrical Services (2014 - 2018)

QUALIFICATIONS
Certificate III in Electrotechnology Electrician (UEE30811), TAFE Queensland, 2018
QLD Electrical Licence (unrestricted)
White Card, Working at Heights, EWP licence (yellow card), Confined Spaces
LVR and CPR (renewed 2025)
Testing and tagging

SKILLS
Switchboard installation, cable pulling and termination, PLC basics (Allen-Bradley), fault finding, reading drawings, solar PV, data cabling (Cat6)

Driver licence: Open QLD C class, own tools and ute.`;

// A one-page PDF whose page content is the given (already deflated) stream.
export function pdfWith(content: Buffer): Uint8Array {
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
