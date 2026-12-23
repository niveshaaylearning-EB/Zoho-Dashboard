/**
 * Fast .xlsx writer for the big exports (Backup, Export, the upload's
 * automatic backup).
 *
 * It writes exactly the cells that XLSX.utils.json_to_sheet + XLSX.write
 * write (same header order, cell types, escaping, date numbers and styles;
 * the sheet XML is byte-for-byte the same), but streams the sheet a slice of
 * rows at a time and lets the browser's own zlib do the compression, instead
 * of building one huge worksheet object and string. 237k rows × 38 columns
 * goes from many minutes to a few seconds.
 *
 * Everything except the sheet itself (styles, theme, workbook, …) comes from
 * SheetJS: a one-cell workbook is written with XLSX.write and its parts are
 * copied as they are.
 */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ── The same helpers SheetJS uses ────────────────────────────────────────────
const BASEDATE = new Date(1899, 11, 30, 0, 0, 0);
function datenum(v) {
  const epoch = v.getTime();
  const dnthresh = BASEDATE.getTime() + (v.getTimezoneOffset() - BASEDATE.getTimezoneOffset()) * 60000;
  return (epoch - dnthresh) / (24 * 60 * 60 * 1000);
}

const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' };
const NEEDS_ESCAPE = /[&<>'"\u0000-\u0008\u000b-\u001f]/;
const ENTITY_RE = /[&<>'"]/g;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f]/g;
function escapexml(text) {
  const s = text + '';
  if (!NEEDS_ESCAPE.test(s)) return s;
  return s.replace(ENTITY_RE, c => ENTITY[c])
    .replace(CONTROL_RE, c => '_x' + ('000' + c.charCodeAt(0).toString(16)).slice(-4) + '_');
}
const WT_RE = /(^\s|\s$|\n)/;

function encodeCol(c) {
  let s = '';
  for (++c; c; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(((c - 1) % 26) + 65) + s;
  return s;
}

// ── Zip ──────────────────────────────────────────────────────────────────────
/** The entries of a small, stored (uncompressed) zip, in file order. */
function readStoredZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0; --i) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('template is not a zip');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = [];
  for (let n = 0; n < count; ++n) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad template zip');
    const method = dv.getUint16(p + 10, true);
    const time = dv.getUint16(p + 12, true);
    const date = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const nameBytes = u8.slice(p + 46, p + 46 + nameLen);
    if (method !== 0) throw new Error('template zip is compressed');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    out.push({ name: dec.decode(nameBytes), nameBytes, time, date, crc, data: u8.subarray(start, start + csize), local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out.sort((a, b) => a.local - b.local);
}

function localHeader(e) {
  const h = new Uint8Array(30 + e.nameBytes.length);
  const dv = new DataView(h.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(6, 0, true);
  dv.setUint16(8, e.method, true);
  dv.setUint16(10, e.time, true);
  dv.setUint16(12, e.date, true);
  dv.setUint32(14, e.crc, true);
  dv.setUint32(18, e.csize, true);
  dv.setUint32(22, e.usize, true);
  dv.setUint16(26, e.nameBytes.length, true);
  dv.setUint16(28, 0, true);
  h.set(e.nameBytes, 30);
  return h;
}
function centralHeader(e) {
  const h = new Uint8Array(46 + e.nameBytes.length);
  const dv = new DataView(h.buffer);
  dv.setUint32(0, 0x02014b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(6, 20, true);
  dv.setUint16(8, 0, true);
  dv.setUint16(10, e.method, true);
  dv.setUint16(12, e.time, true);
  dv.setUint16(14, e.date, true);
  dv.setUint32(16, e.crc, true);
  dv.setUint32(20, e.csize, true);
  dv.setUint32(24, e.usize, true);
  dv.setUint16(28, e.nameBytes.length, true);
  dv.setUint32(42, e.offset, true);
  h.set(e.nameBytes, 46);
  return h;
}

/**
 * Raw-deflates what `produce` writes, using the browser's gzip stream: the
 * gzip body is a raw deflate stream and its trailer carries the CRC-32 and
 * size, so nothing is checksummed or compressed in JavaScript.
 */
async function deflate(produce) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const result = new Response(cs.readable).blob();
  let usize = 0;
  await produce(async (bytes) => {
    usize += bytes.length;
    await writer.ready;
    writer.write(bytes);
  });
  await writer.close();
  const blob = await result;
  const total = blob.size;
  if (total < 18) throw new Error('unexpected gzip output');
  const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
  if (head[0] !== 0x1f || head[1] !== 0x8b || head[2] !== 8 || head[3] !== 0) throw new Error('unexpected gzip header');
  // Trailer: CRC-32 then size, little-endian.
  const tdv = new DataView(await blob.slice(total - 8).arrayBuffer());
  const crc = tdv.getUint32(0, true);
  if (tdv.getUint32(4, true) !== (usize >>> 0)) throw new Error('gzip size mismatch');
  if (usize > 0xfffffffe) throw new Error('sheet too large for a zip without ZIP64');
  return { blob: blob.slice(10, total - 8), crc, csize: total - 18, usize };
}

// ── The sheet ────────────────────────────────────────────────────────────────
const hasOwn = Object.prototype.hasOwnProperty;

/** Header order and what kinds of values occur (json_to_sheet's first pass). */
function scan(rows) {
  const hdr = [];
  const seen = new Map();
  let hasDate = false;
  let plain = true;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (const k of Object.keys(row)) {
      if (!seen.has(k)) { seen.set(k, hdr.length); hdr.push(k); }
      const v = row[k];
      if (v && typeof v === 'object') {
        if (v instanceof Date) hasDate = true;
        else plain = false; // a cell object: leave this to SheetJS
      }
    }
  }
  return { hdr, hasDate, plain };
}

// A string that needs none of the escaping / xml:space handling below.
const SPECIAL = /[&<>'"\u0000-\u0008\u000b-\u001f\n]|^\s|\s$/;

function cellXml(v, ref, dateStyle) {
  let vv;
  let attrs;
  switch (typeof v) {
    case 'string':
      if (v.length > 32767) throw new Error('Text length must not exceed 32767 characters');
      if (!SPECIAL.test(v)) return `<c r="${ref}" t="str"><v>${v}</v></c>`;
      vv = escapexml(v);
      attrs = ` r="${ref}" t="str"`;
      break;
    case 'number':
      vv = escapexml('' + v);
      attrs = ` r="${ref}"`;
      break;
    case 'boolean':
      vv = v ? '1' : '0';
      attrs = ` r="${ref}" t="b"`;
      break;
    default:
      if (v instanceof Date) {
        vv = escapexml('' + datenum(v));
        attrs = ` r="${ref}" s="${dateStyle}"`;
        break;
      }
      return ''; // null, undefined and anything else: no cell
  }
  const vTag = WT_RE.test(vv) ? `<v xml:space="preserve">${vv}</v>` : `<v>${vv}</v>`;
  // SheetJS tests the whole <v> tag, which starts with < and ends with >:
  // only a newline inside can match.
  return vv.includes('\n') ? `<c${attrs} xml:space="preserve">${vTag}</c>` : `<c${attrs}>${vTag}</c>`;
}

// (Same reasoning: the cells start with < and end with >.)
function rowXml(r, cells) {
  return cells.includes('\n') ? `<row r="${r}" xml:space="preserve">${cells}</row>` : `<row r="${r}">${cells}</row>`;
}

// Hands the thread back between slices (a message, not setTimeout, so there
// is no 4 ms clamp), so the dashboard's own requests are answered while a
// big export runs.
function yieldToEvents() {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
    ch.port2.postMessage(0);
  });
}

/**
 * The workbook as a Blob, or null when this writer can't promise the same
 * result as SheetJS (the caller then uses SheetJS).
 */
export async function writeRowsXlsx(rows, sheetName, XLSX, onProgress = () => {}) {
  if (typeof CompressionStream === 'undefined') return null;
  const { hdr, hasDate, plain } = scan(rows);
  if (!plain || !hdr.length) return null;

  const lastCol = encodeCol(hdr.length - 1);
  const ref = `A1:${lastCol}${rows.length + 1}`;

  // Template: the same workbook parts SheetJS writes for this sheet.
  // (A small range, so SheetJS doesn't walk 9M empty cells; the real range
  // is put in afterwards.)
  const TREF = 'A1:B1';
  const tws = { '!ref': TREF, A1: { t: 's', v: '' } };
  if (hasDate) tws.B1 = { t: 'n', v: 0, z: XLSX.SSF?._table?.[14] ?? 'm/d/yy' };
  const twb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(twb, tws, sheetName);
  const tbuf = XLSX.write(twb, { bookType: 'xlsx', type: 'array', compression: false });
  const template = readStoredZip(new Uint8Array(tbuf instanceof ArrayBuffer ? tbuf : tbuf.buffer));
  const sheetEntry = template.find(e => /^xl\/worksheets\/sheet1\.xml$/i.test(e.name));
  if (!sheetEntry) return null;
  const sheetText = new TextDecoder().decode(sheetEntry.data);
  const open = sheetText.indexOf('<sheetData>');
  const close = sheetText.indexOf('</sheetData>');
  if (open < 0 || close < 0) return null;
  const withRef = (x) => x.split(`"${TREF}"`).join(`"${ref}"`);
  const prefix = withRef(sheetText.slice(0, open + '<sheetData>'.length));
  const suffix = withRef(sheetText.slice(close));
  // The date style index SheetJS gave the template's date cell.
  let dateStyle = 1;
  if (hasDate) {
    const m = /<c r="B1" s="(\d+)"/.exec(sheetText);
    if (!m) return null;
    dateStyle = +m[1];
  }

  const cols = hdr.map((_, c) => encodeCol(c));
  const enc = new TextEncoder();
  const SLICE = 1000;
  let lastYield = performance.now();
  const sheet = await deflate(async (write) => {
    let header = '';
    for (let c = 0; c < hdr.length; c++) header += cellXml(hdr[c], cols[c] + '1', dateStyle);
    await write(enc.encode(prefix + rowXml(1, header)));
    for (let i = 0; i < rows.length; i += SLICE) {
      const end = Math.min(i + SLICE, rows.length);
      let s = '';
      for (let j = i; j < end; j++) {
        const row = rows[j];
        const rr = j + 2;
        let cells = '';
        for (let c = 0; c < hdr.length; c++) {
          const k = hdr[c];
          if (!hasOwn.call(row, k)) continue;
          cells += cellXml(row[k], cols[c] + rr, dateStyle);
        }
        if (cells) s += rowXml(rr, cells);
      }
      await write(enc.encode(s));
      onProgress(end / rows.length);
      if (performance.now() - lastYield > 40) { await yieldToEvents(); lastYield = performance.now(); }
    }
    await write(enc.encode(suffix));
  });

  // Assemble: template parts as they are, the streamed sheet in its place.
  const parts = [];
  const central = [];
  let offset = 0;
  for (const t of template) {
    const isSheet = t === sheetEntry;
    const e = isSheet
      ? { nameBytes: t.nameBytes, time: t.time, date: t.date, method: 8, crc: sheet.crc, csize: sheet.csize, usize: sheet.usize, offset }
      : { nameBytes: t.nameBytes, time: t.time, date: t.date, method: 0, crc: t.crc, csize: t.data.length, usize: t.data.length, offset };
    const lh = localHeader(e);
    parts.push(lh, isSheet ? sheet.blob : t.data);
    offset += lh.length + e.csize;
    central.push(centralHeader(e));
  }
  if (offset > 0xfffffffe) throw new Error('workbook too large for a zip without ZIP64');
  const cdSize = central.reduce((n, h) => n + h.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, central.length, true);
  edv.setUint16(10, central.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  return new Blob([...parts, ...central, eocd], { type: XLSX_TYPE });
}
