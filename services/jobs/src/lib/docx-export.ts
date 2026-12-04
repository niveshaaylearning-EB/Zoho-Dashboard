import "server-only";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";

/** Inline **bold** support for docx runs. */
function runs(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((p) => (p.startsWith("**") && p.endsWith("**") ? new TextRun({ text: p.slice(2, -2), bold: true }) : new TextRun(p.replace(/\*([^*]+)\*/g, "$1"))));
}

/** Convert the simple Markdown we generate (headings, bullets, paragraphs) into an ATS-friendly .docx. */
export async function markdownToDocx(md: string): Promise<Buffer> {
  const children: Paragraph[] = [];
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      children.push(new Paragraph({ text: "" }));
      continue;
    }
    if (/^---+$/.test(line.trim())) continue;
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1].length === 1 ? HeadingLevel.TITLE : h[1].length === 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2;
      children.push(new Paragraph({ heading: level, children: runs(h[2]) }));
      continue;
    }
    const b = line.match(/^\s*[-*•]\s+(.*)$/);
    if (b) {
      children.push(new Paragraph({ bullet: { level: 0 }, children: runs(b[1]) }));
      continue;
    }
    children.push(new Paragraph({ children: runs(line) }));
  }
  const doc = new Document({
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [{ properties: {}, children }],
  });
  return Packer.toBuffer(doc);
}
