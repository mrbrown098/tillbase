/**
 * A text slip as a PDF, with no outside library and no printer: the fallback when a shop has no printer set up (or the printer is off).
 * One page as wide as the paper (58 or 80 mm), as tall as the text, in a fixed-width font, so it looks like the slip would.
 * Only the letters of Latin-1 (Western European) are in the built-in font; anything else shows as "?". For other scripts use
 * a printer with the right character set or the screen's own print window.
 */
const MM = 72 / 25.4;

export function textToPdf(text: string, opts: { widthMm?: 58 | 80 | 210; title?: string; now?: Date } = {}): Uint8Array {
  const widthMm = opts.widthMm ?? 80;
  const chars = widthMm === 58 ? 32 : widthMm === 80 ? 48 : 90;
  const size = widthMm === 210 ? 10 : widthMm === 58 ? 8.5 : 9.5; // Courier is 0.6 em wide, so `chars` columns fit the page
  const lead = size * 1.25;
  const margin = 8;
  const width = Math.round(widthMm * MM * 10) / 10;
  const lines = text.replace(/\r/g, "").split("\n").flatMap((l) => (l.length <= chars ? [l] : l.match(new RegExp(`.{1,${chars}}`, "gu")) ?? [""]));
  const height = Math.max(60, Math.round(margin * 2 + lines.length * lead));
  const esc = (s: string) => {
    let o = "";
    for (const ch of s.normalize("NFC")) {
      const c = ch.codePointAt(0)!;
      if (c === 0x28 || c === 0x29 || c === 0x5c) o += `\\${ch}`;
      else if (c >= 0x20 && c < 0x7f) o += ch;
      else if (c >= 0xa0 && c <= 0xff) o += `\\${c.toString(8).padStart(3, "0")}`; // WinAnsi = Latin-1 in this range
      else o += "?";
    }
    return o;
  };
  const content = [`BT /F1 ${size} Tf ${lead} TL ${margin} ${height - margin - size} Td`, ...lines.map((l, i) => `${i === 0 ? "" : "T* "}(${esc(l)}) Tj`), "ET"].join("\n");
  const date = (opts.now ?? new Date()).toISOString().replace(/[-:T]|\.\d+/g, "");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    `<< /Title (${esc((opts.title ?? "Slip").slice(0, 80))}) /Producer (Tillbase) /CreationDate (D:${date}) >>`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(out, "latin1"));
}
