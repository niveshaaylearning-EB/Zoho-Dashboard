import type { MediaKind } from "../integrations/doubletick/client.js";

/**
 * Files that can be sent from the WhatsApp chat's attach button. Each one is recognised by its
 * extension AND its first bytes (what the file really is), never by the type the browser reports, so
 * a renamed program or web page can't go out as a "PDF". The page's file picker offers the same list
 * (ATTACH_TYPES in apps/web/src/app/whatsapp/page.tsx). Sizes follow WhatsApp's own limits: 16 MB for
 * a video or a document, 5 MB for a photo (a larger photo goes as a document instead).
 */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

type Check = (b: Buffer) => boolean;
const starts = (...sig: number[]): Check => (b) => sig.every((x, i) => b[i] === x);
const zip = starts(0x50, 0x4b, 0x03, 0x04); // .docx / .xlsx / .pptx are zip files
const ole = starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1); // old .doc / .xls / .ppt
const mp4: Check = (b) => b.length > 12 && b.toString("latin1", 4, 8) === "ftyp";
// Plain text: no NUL byte in the first 8 KB (UTF-8 text never has one).
const text: Check = (b) => !b.subarray(0, 8192).includes(0);

const TYPES: Record<string, { mime: string; kind: MediaKind; check: Check }> = {
  pdf: { mime: "application/pdf", kind: "document", check: starts(0x25, 0x50, 0x44, 0x46, 0x2d) }, // %PDF-
  jpg: { mime: "image/jpeg", kind: "image", check: starts(0xff, 0xd8, 0xff) },
  jpeg: { mime: "image/jpeg", kind: "image", check: starts(0xff, 0xd8, 0xff) },
  png: { mime: "image/png", kind: "image", check: starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  mp4: { mime: "video/mp4", kind: "video", check: mp4 },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "document", check: zip },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "document", check: zip },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "document", check: zip },
  doc: { mime: "application/msword", kind: "document", check: ole },
  xls: { mime: "application/vnd.ms-excel", kind: "document", check: ole },
  ppt: { mime: "application/vnd.ms-powerpoint", kind: "document", check: ole },
  txt: { mime: "text/plain", kind: "document", check: text },
  csv: { mime: "text/csv", kind: "document", check: text },
};

export interface OutgoingFile {
  name: string;
  mime: string;
  kind: MediaKind;
  size: number;
}

/**
 * Checks a file picked in the chat. Returns its safe name, real type and how WhatsApp should show it,
 * or a reason it can't be sent.
 */
export function checkOutgoingFile(originalName: string, data: Buffer): OutgoingFile | { error: string } {
  if (data.length === 0) return { error: "That file is empty." };
  if (data.length > MAX_FILE_BYTES) return { error: "WhatsApp takes files up to 16 MB." };
  // Only letters, digits, spaces and . _ - ( ) in the name the customer sees; no folders.
  const base = originalName.split(/[\\/]/).pop() ?? "";
  const name = base.normalize("NFC").replace(/[^\p{L}\p{N} ._()-]+/gu, "_").replace(/\s+/g, " ").trim().slice(-120);
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  const t = TYPES[ext];
  if (!t) return { error: "Send a PDF, a photo (JPG or PNG), an MP4 video, or a Word, Excel, PowerPoint, text or CSV file." };
  if (!t.check(data)) return { error: `That file isn't really a .${ext} file, so it wasn't sent.` };
  const kind: MediaKind = t.kind === "image" && data.length > MAX_PHOTO_BYTES ? "document" : t.kind;
  return { name: name.length > ext.length + 1 ? name : `file.${ext}`, mime: t.mime, kind, size: data.length };
}
