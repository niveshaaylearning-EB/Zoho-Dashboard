// The Business analysis engine, in a background worker: it downloads and holds
// the subscriber dataset (~240k rows) and does ALL the heavy work — building
// the subscription master, every analysis, the comparison, Excel exports and
// uploads — so the page itself never freezes, however big the data or the
// calculation. The page asks for figures (engine/client.js); only what the
// current screen shows crosses over.
//
// Results are kept per filter selection, so going back to a selection, or
// switching tabs, is instant; after answering, the worker quietly prepares the
// other tabs' figures for the current selection in the background.
import * as XLSX from 'xlsx';
import {
  buildCurrentSubscriptionMaster, getFilterOptions, mergeUploadedData, normalizeData,
  parseExcelDate, getMonthlyMovement, getUnsubscriberAnalysis, filterRawByExitDate,
  getPricingLoyalty,
} from '../dataEngine.js';
import { readFirstSheetRows } from '../workers/xlsxStream.js';
import { writeRowsXlsx } from './xlsxWrite.js';
import { DerivedSet, filterKey, TAB_FIELDS, HEADER_FIELDS, unsubForPage, computePeriod } from './fields.js';
import { dateText } from '../localeFormat.js';
// === d?.toLocaleDateString('en-IN'), reusing one formatter.
const localDate = (d) => (d == null ? undefined : dateText(d, 'en-IN'));

let API = '/business-app/api';
let raw = null;            // the dataset (array of row objects)
let master = null;         // current subscription master (one row per subscription)
let masterIndex = null;    // master row → its position (sent to the page once)
let meta = null;           // { session_id, file_name, uploaded_at, row_count }
let version = 0;           // bumps on every new dataset; stale answers are dropped by the page
const sets = new Map();    // filter key → DerivedSet (most recent last)
const MAX_SETS = 6;
let datasetCache = new Map(); // dataset-wide answers (allMonthly, first dates, …)

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

class AuthError extends Error { constructor(status) { super(status === 401 ? 'Signed out' : 'No access'); this.status = status; } }

async function apiFetch(path, init) {
  const res = await fetch(`${API}${path}`, { credentials: 'same-origin', ...init });
  if (res.status === 401 || res.status === 403) {
    post({ type: 'auth', status: res.status });
    throw new AuthError(res.status);
  }
  return res;
}

async function errorText(res) {
  try {
    const d = await res.json();
    if (typeof d?.detail === 'string') return d.detail;
    if (typeof d?.error === 'string') return d.error;
  } catch { /* not JSON */ }
  return `Request failed (${res.status})`;
}

// ─── Dataset ──────────────────────────────────────────────────────────────────
function setDataset(rows, newMeta) {
  version += 1;
  raw = rows;
  sets.clear();
  datasetCache = new Map();
  background.length = 0;
  meta = newMeta;
  master = raw.length ? buildCurrentSubscriptionMaster(raw) : [];
  masterIndex = new Map();
  master.forEach((r, i) => masterIndex.set(r, i));
  const base = {
    filterOptions: master.length ? getFilterOptions(master) : null,
    // The always-unfiltered AUM headline; the same sum the unfiltered KPIs make.
    totalAUMAllTime: raw.length ? setFor({}).get('kpis').totalAUM : 0,
  };
  post({ type: 'dataset', version, meta, base, masterCount: master.length, rowCount: raw.length });
  // The master rows go over once per dataset, in slices, so the page never
  // stalls on one huge hand-over; per selection only their positions follow.
  const SLICE = 4000;
  for (let i = 0; i < master.length; i += SLICE) {
    post({ type: 'masterSlice', version, start: i, rows: master.slice(i, i + SLICE) });
  }
  post({ type: 'masterDone', version });
}

async function load() {
  post({ type: 'progress', stage: 'meta', pct: 2, message: 'Checking the latest data…' });
  const metaRes = await apiFetch('/data/meta');
  if (!metaRes.ok) throw new Error(await errorText(metaRes));
  const m = await metaRes.json();
  if (!m.session_id) {
    setDataset([], null);
    return;
  }
  post({ type: 'progress', stage: 'download', pct: 5, message: 'Downloading the dataset…' });
  // The browser keeps the last copy and only re-downloads it when a new file
  // has been uploaded since (ETag), so a repeat visit skips this step.
  const res = await apiFetch('/data/rows');
  if (!res.ok) throw new Error(await errorText(res));
  const total = Number(res.headers.get('X-Rows-Bytes')) || Number(m.bytes) || 0;
  const reader = res.body.getReader();
  let buf = new Uint8Array(total > 0 ? total : 64 * 1024 * 1024);
  let size = 0;
  let lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > buf.length) {
      const bigger = new Uint8Array(Math.max(buf.length * 2, size + value.length));
      bigger.set(buf.subarray(0, size));
      buf = bigger;
    }
    buf.set(value, size);
    size += value.length;
    if (total) {
      const pct = 5 + Math.floor((size / total) * 60);
      if (pct !== lastPct) { lastPct = pct; post({ type: 'progress', stage: 'download', pct, message: 'Downloading the dataset…' }); }
    }
  }
  post({ type: 'progress', stage: 'parse', pct: 68, message: 'Reading the dataset…' });
  const text = new TextDecoder().decode(buf.subarray(0, size));
  buf = null;
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('The server sent data in an unexpected format.');
  post({ type: 'progress', stage: 'prepare', pct: 85, message: 'Preparing the dashboard…' });
  setDataset(rows, {
    session_id: m.session_id,
    file_name: m.file_name || '',
    uploaded_at: m.uploaded_at || '',
    row_count: m.row_count ?? rows.length,
  });
}

// ─── Figures per selection ────────────────────────────────────────────────────
function setFor(filters) {
  const key = filterKey(filters);
  let set = sets.get(key);
  if (set) {
    sets.delete(key);        // most recently used goes last
    sets.set(key, set);
    return set;
  }
  set = new DerivedSet(raw, master, filters);
  sets.set(key, set);
  while (sets.size > MAX_SETS) sets.delete(sets.keys().next().value);
  return set;
}

function fieldValues(set, names) {
  const values = {};
  const transfer = [];
  for (const n of names) {
    if (n === 'currentMaster') {
      const fm = set.get('filteredMaster');
      const idx = new Int32Array(fm.length);
      for (let i = 0; i < fm.length; i++) idx[i] = masterIndex.get(fm[i]);
      values.currentMasterIdx = idx;
      transfer.push(idx.buffer);
    } else {
      values[n] = set.get(n);
    }
  }
  return { values, transfer };
}

// Background preparation: one figure at a time, so a new request is never
// stuck behind more than the figure being worked on.
const background = [];     // [{ key, set, name }]
let backgroundTimer = null;
function prepareInBackground(set, key, activeTab) {
  background.length = 0;
  const order = [activeTab, 'exec', ...Object.keys(TAB_FIELDS)];
  const seen = new Set();
  for (const tab of order) {
    for (const n of TAB_FIELDS[tab] || []) {
      const name = n === 'currentMaster' ? 'filteredMaster' : n;
      if (seen.has(name)) continue;
      seen.add(name);
      background.push({ key, set, name });
    }
  }
  scheduleBackground();
}
function scheduleBackground() {
  if (backgroundTimer !== null || !background.length) return;
  backgroundTimer = setTimeout(() => {
    backgroundTimer = null;
    const job = background.shift();
    if (job && sets.get(job.key) === job.set && !job.set.has(job.name)) {
      try { job.set.get(job.name); } catch { /* shown if the page asks for it */ }
    }
    scheduleBackground();
  }, 0);
}

// ─── Questions about the whole dataset ────────────────────────────────────────
function cached(key, fn) {
  if (!datasetCache.has(key)) datasetCache.set(key, fn());
  return datasetCache.get(key);
}

const QUERIES = {
  // Movement tab: who exited in a month (the original drill-down, unchanged).
  // asUploaded: the chart bar's version, which read the rows as uploaded.
  exitedInMonth({ from, to, asUploaded }) {
    const src2 = asUploaded ? (raw || []) : normalizeData(raw || []);
    return src2.filter(r => {
      const exitDate = parseExcelDate(r['Cycle End Date'] || r['Exit Date']);
      const status = String(r['Latest Subscription Status'] || r['Cycle Level Status'] || '').toUpperCase();
      return exitDate && exitDate.getTime() >= from && exitDate.getTime() <= to && status === 'UNSUBSCRIBED';
    }).map(r => ({
      name: r.Name || r.name || '—',
      pan: String(r.PAN || '').trim().toUpperCase(),
      product: r['Smallcase Name'] || '—',
      broker: r['Broker Name'] || r['Broker'] || '—',
      date: localDate(parseExcelDate(r['Cycle End Date'] || r['Exit Date'])) || '—',
      cycle: r['Cycle Number'] || '—',
    }));
  },
  // Unsubscriber tab's own exit-date filter.
  unsubByExit({ exitFrom, exitTo }) {
    const key = `unsub:${exitFrom ? exitFrom.getTime() : ''}:${exitTo ? exitTo.getTime() : ''}`;
    return cached(key, () => unsubForPage(getUnsubscriberAnalysis(
      filterRawByExitDate(raw, { dateFrom: exitFrom, dateTo: exitTo })
    )));
  },
  // Renewal tab: the movement table over the full dataset.
  allMonthly() {
    return cached('allMonthly', () => getMonthlyMovement(raw || []));
  },
  // Renewal tab (tenure): each investor's earliest subscription date across
  // every row of the dataset.
  panFirstDates() {
    return cached('panFirstDates', () => {
      const panFirstDate = new Map();
      for (const r of raw || []) {
        const pan = String(r.PAN || r.pan || '').trim().toUpperCase();
        if (!pan) continue;
        const d = parseExcelDate(r['First Subscription Date']) || parseExcelDate(r['Subscription Start Date']);
        if (!d) continue;
        if (!panFirstDate.has(pan) || d < panFirstDate.get(pan)) panFirstDate.set(pan, d);
      }
      return panFirstDate;
    });
  },
  // Cancellation tab drill-down when the filters leave no subscriptions: the
  // dataset's rows with that reason (exact, or starts-with for chart labels).
  rawByReason({ reason, prefix }) {
    const rows = normalizeData(raw || []);
    if (prefix) {
      return rows.filter(r => {
        const cancelReason = r['Cancellation Reason'] || '';
        return cancelReason === reason || cancelReason.startsWith(reason.replace('…', ''));
      });
    }
    return rows.filter(r => (r['Cancellation Reason'] || '') === reason);
  },
  // Pricing & Offers → Price & Loyalty, per selection (the last few kept).
  pricingLoyalty({ filters }) {
    const key = filterKey(filters || {});
    let pl = datasetCache.get('pricing');
    if (!pl) { pl = new Map(); datasetCache.set('pricing', pl); }
    if (pl.has(key)) { const v = pl.get(key); pl.delete(key); pl.set(key, v); return v; }
    const v = getPricingLoyalty(raw || [], filters || {});
    pl.set(key, v);
    while (pl.size > MAX_SETS) pl.delete(pl.keys().next().value);
    return v;
  },
  comparison({ aFrom, aTo, bFrom, bTo }) {
    const allMonthly = QUERIES.allMonthly();
    const a = computePeriod(raw, master, allMonthly, aFrom, aTo);
    const b = computePeriod(raw, master, allMonthly, bFrom, bTo);
    return { a, b };
  },
};

function workbookBuffer(rows, sheetName) {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return out instanceof ArrayBuffer ? out : out.buffer;
}

// The workbook file: the streaming writer (same cells, seconds instead of
// minutes, compressed), SheetJS when that writer can't be used.
async function workbookFile(rows, sheetName) {
  try {
    const blob = await writeRowsXlsx(rows, sheetName, XLSX);
    if (blob) return blob;
  } catch (err) {
    if (/^Text length/.test(err?.message || '')) throw err; // SheetJS would refuse too
  }
  return workbookBuffer(rows, sheetName);
}
// A Blob is passed as it is; an ArrayBuffer is handed over (transferred).
const fileTransfer = (file) => (file instanceof ArrayBuffer ? [file] : []);
const today = () => new Date().toISOString().slice(0, 10);

// ─── Upload ───────────────────────────────────────────────────────────────────
const isZip = (buffer) => {
  const b = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  return b[0] === 0x50 && b[1] === 0x4b;
};

// The same reading as the original upload worker: stream .xlsx sheets,
// XLSX.read for .xls / .csv and unusual .xlsx files.
async function parseFile(buffer, onProgress) {
  onProgress(10, 'Reading file…');
  if (isZip(buffer)) {
    let rows = null;
    try { rows = await readFirstSheetRows(buffer, XLSX, onProgress); } catch { rows = null; }
    if (rows) return rows;
  }
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true, dense: false });
  onProgress(40, 'Parsing sheets…');
  const ws = wb.Sheets[wb.SheetNames[0]];
  onProgress(60, 'Converting rows…');
  return XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
}

// The merged rows as one gzip-compressed JSON array (~10× smaller to send),
// written a slice at a time so no 260 MB string is ever built.
async function gzipRows(rows, onProgress) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const blob = new Response(cs.readable).blob();
  const enc = new TextEncoder();
  const SLICE = 2000;
  await writer.write(enc.encode('['));
  for (let i = 0; i < rows.length; i += SLICE) {
    let s = '';
    const end = Math.min(i + SLICE, rows.length);
    for (let j = i; j < end; j++) s += (j ? ',' : '') + JSON.stringify(rows[j]);
    await writer.write(enc.encode(s));
    onProgress(end / rows.length);
  }
  await writer.write(enc.encode(']'));
  await writer.close();
  return blob;
}

function sendUpload(body, fileName, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/data/upload`);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Content-Encoding', 'gzip');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(fileName));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status === 401 || xhr.status === 403) {
        let detail = '';
        try { detail = JSON.parse(xhr.responseText)?.detail || ''; } catch { /* not JSON */ }
        // 403 from the engine itself (e.g. no upload rights) is a message, not a sign-out.
        if (xhr.status === 401 || !detail) { post({ type: 'auth', status: xhr.status }); return reject(new AuthError(xhr.status)); }
        return reject(new Error(detail));
      }
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data || {});
      reject(new Error((data && (data.detail || data.error)) || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Cannot reach the server. Check the connection and try again.'));
    xhr.send(body);
  });
}

async function upload({ reqId, buffer, fileName }) {
  const p = (pct, message) => post({ type: 'uploadProgress', reqId, pct: Math.round(pct), message });
  const rows = await parseFile(buffer, (pct, message) => p(pct * 0.4, message));
  if (!rows.length) throw new Error('File appears empty or has no data rows.');
  // Automatic backup of the data about to be merged/replaced, downloaded
  // before anything changes (as before).
  if (raw?.length) {
    p(42, 'Saving a backup of the current data…');
    const buf = await workbookFile(raw, 'FlatFee');
    post({ type: 'download', name: `NIA_AutoBackup_${today()}.xlsx`, buffer: buf }, fileTransfer(buf));
  }
  p(50, 'Merging with the current data…');
  // A new upload is often partial: merge it, new rows winning (mergeUploadedData).
  const merged = mergeUploadedData(raw, rows);
  const body = await gzipRows(merged, f => p(52 + f * 18, 'Compressing…'));
  p(70, 'Uploading to the server…');
  const res = await sendUpload(body, fileName, f => p(70 + f * 25, 'Uploading to the server…'));
  p(96, 'Preparing the dashboard…');
  setDataset(merged, {
    session_id: res.session_id || null,
    file_name: fileName,
    uploaded_at: new Date().toISOString(),
    row_count: res.row_count ?? merged.length,
  });
  return { row_count: merged.length };
}

// ─── Messages ─────────────────────────────────────────────────────────────────
self.onmessage = async ({ data }) => {
  const { type, reqId } = data;
  try {
    if (type === 'init') {
      API = data.api || API;
      return;
    }
    if (type === 'load') {
      await load();
      post({ type: 'reply', reqId, ok: true });
      return;
    }
    if (type === 'fields') {
      if (data.version !== version || !raw) return post({ type: 'reply', reqId, ok: false, stale: true });
      const set = setFor(data.filters || {});
      const names = [...new Set([...HEADER_FIELDS, ...data.names])];
      const { values, transfer } = fieldValues(set, names);
      post({ type: 'reply', reqId, ok: true, value: { key: filterKey(data.filters || {}), version, values } }, transfer);
      prepareInBackground(set, filterKey(data.filters || {}), data.activeTab);
      return;
    }
    if (type === 'prepare') {
      // The page already has this selection's figures for its tab: just keep
      // preparing the other tabs' figures for it in the background.
      if (data.version !== version || !raw) return;
      const key = filterKey(data.filters || {});
      prepareInBackground(setFor(data.filters || {}), key, data.activeTab);
      return;
    }
    if (type === 'query') {
      const fn = QUERIES[data.name];
      if (!fn) throw new Error(`Unknown request: ${data.name}`);
      post({ type: 'reply', reqId, ok: true, value: fn(data.args || {}) });
      return;
    }
    if (type === 'exportFiltered') {
      const rows = setFor(data.filters || {}).get('filteredMaster');
      if (!rows?.length) return post({ type: 'reply', reqId, ok: true, value: null });
      const buf = await workbookFile(rows, 'Subscribers');
      post({ type: 'reply', reqId, ok: true, value: { name: `NIA_Subscribers_${today()}.xlsx`, buffer: buf } }, fileTransfer(buf));
      return;
    }
    if (type === 'exportBackup') {
      if (!raw?.length) return post({ type: 'reply', reqId, ok: true, value: null });
      const buf = await workbookFile(raw, 'FlatFee');
      post({ type: 'reply', reqId, ok: true, value: { name: `NIA_Backup_${today()}.xlsx`, buffer: buf } }, fileTransfer(buf));
      return;
    }
    if (type === 'upload') {
      const value = await upload(data);
      post({ type: 'reply', reqId, ok: true, value });
      return;
    }
    throw new Error(`Unknown message: ${type}`);
  } catch (err) {
    post({ type: 'reply', reqId, ok: false, auth: err instanceof AuthError ? err.status : undefined, error: err?.message || String(err) });
  }
};
