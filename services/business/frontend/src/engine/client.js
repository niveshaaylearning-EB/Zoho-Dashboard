// The page's side of the engine worker (engine/worker.js): starts it, sends it
// requests and hands back promises. Nothing heavy ever runs here.
import { API_BASE, reportAuth } from '../api';

let worker = null;
let seq = 0;
const pending = new Map();          // reqId → { resolve, reject, onProgress }
const listeners = new Set();        // (msg) => void — dataset / progress / master slices

function start() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.postMessage({ type: 'init', api: API_BASE });
  worker.onmessage = ({ data }) => {
    if (data.type === 'reply') {
      const p = pending.get(data.reqId);
      if (!p) return;
      pending.delete(data.reqId);
      if (data.ok) p.resolve(data.value);
      else {
        const err = new Error(data.error || (data.stale ? 'stale' : 'Request failed'));
        err.stale = !!data.stale;
        err.auth = data.auth;
        p.reject(err);
      }
      return;
    }
    if (data.type === 'uploadProgress') {
      pending.get(data.reqId)?.onProgress?.(data.pct, data.message);
      return;
    }
    if (data.type === 'auth') {
      reportAuth(data.status);
      return;
    }
    if (data.type === 'download') {
      saveFile(data.name, data.buffer);
      return;
    }
    for (const fn of listeners) fn(data);
  };
  worker.onerror = (e) => {
    for (const fn of listeners) fn({ type: 'workerError', message: e.message || 'The data engine stopped unexpectedly.' });
  };
  return worker;
}

function request(msg, transfer, onProgress) {
  start();
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject, onProgress });
    worker.postMessage({ ...msg, reqId }, transfer || []);
  });
}

export function saveFile(name, buffer) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export const engine = {
  subscribe(fn) { start(); listeners.add(fn); return () => listeners.delete(fn); },
  load: () => request({ type: 'load' }),
  fields: (version, filters, names, activeTab) => request({ type: 'fields', version, filters, names, activeTab }),
  // No answer: the worker just prepares that selection's other figures while idle.
  prepare: (version, filters, activeTab) => { start(); worker.postMessage({ type: 'prepare', version, filters, activeTab }); },
  query: (name, args) => request({ type: 'query', name, args }),
  exportFiltered: (filters) => request({ type: 'exportFiltered', filters }),
  exportBackup: () => request({ type: 'exportBackup' }),
  upload: async (file, onProgress) => {
    const buffer = await file.arrayBuffer();
    return request({ type: 'upload', buffer, fileName: file.name }, [buffer], onProgress);
  },
};
