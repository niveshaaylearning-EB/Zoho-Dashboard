import React, { useState, useMemo, useCallback, useRef, useEffect, lazy, Suspense, useTransition } from 'react';
import { api } from './api';
import AssistantWidget from './components/AssistantWidget';
import { formatNumber, formatCurrency } from './dataEngine';
import { engine, saveFile } from './engine/client';
import { TAB_FIELDS, HEADER_FIELDS, filterKey } from './engine/fields';
import { askEngine } from './engine/useEngineQuery';

// ─── HOW THIS PAGE WORKS ──────────────────────────────────────────────────────
// Sign-in and access are the Niveshaay dashboard's: every request goes through
// its /business-app gate (login + the Business analysis section).
// The dataset and every calculation live in a background worker
// (engine/worker.js), so this page never freezes: it asks for the figures the
// current tab shows, for the current filters, and keeps showing the previous
// figures (slightly dimmed) until the new ones arrive.

// ─── LAZY TAB IMPORTS ─────────────────────────────────────────────────────────
const TAB_LOADERS = {
  exec:       () => import('./tabs/Tab01_Executive'),
  aumsummary: () => import('./tabs/Tab13_AUMSummary'),
  unsub:      () => import('./tabs/Tab03_Unsubscriber'),
  movement:   () => import('./tabs/Tab02_Movement'),
  product:    () => import('./tabs/Tab03_Product'),
  retention:  () => import('./tabs/Tab04_Retention'),
  renewal:    () => import('./tabs/Tab05_Renewal'),
  discount:   () => import('./tabs/Tab06_Discount'),
  investor:   () => import('./tabs/Tab07_Investor'),
  broker:     () => import('./tabs/Tab08_Broker'),
  geo:        () => import('./tabs/Tab09_Geography'),
  migration:  () => import('./tabs/Tab11_Migration'),
  insights:   () => import('./tabs/Tab12_Insights'),
  auditlog:   () => import('./tabs/Tab15_AuditLog'),
  comparison: () => import('./tabs/Tab16_Comparison'),
  flow:       () => import('./tabs/Tab17_SubscriberFlow'),
  ltv:        () => import('./tabs/Tab20_LTV'),
  churnrisk:  () => import('./tabs/Tab22_ChurnRisk'),
};
const TAB_COMPONENTS = Object.fromEntries(Object.entries(TAB_LOADERS).map(([id, load]) => [id, lazy(load)]));

// Once the first screen is up, fetch every other tab's code while the browser
// is idle, so switching tabs never waits for a download.
function preloadTabs() {
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
  const ids = Object.keys(TAB_LOADERS);
  const next = () => {
    const id = ids.shift();
    if (!id) return;
    TAB_LOADERS[id]().catch(() => {}).finally(() => idle(next));
  };
  idle(next);
}

const TABS = [
  { id: 'exec',       num: '01', label: 'Executive Command',      icon: '⚡' },
  { id: 'aumsummary', num: '02', label: 'Revenue Overview',       icon: '🏦' },
  { id: 'unsub',      num: '03', label: 'Unsubscriber Analysis',  icon: '🚪' },
  { id: 'movement',   num: '04', label: 'Subscriber Movement',    icon: '📊' },
  { id: 'product',    num: '05', label: 'Product Intelligence',   icon: '🎯' },
  { id: 'retention',  num: '06', label: 'Retention & Churn',      icon: '🔒' },
  { id: 'renewal',    num: '07', label: 'Renewal Intelligence',   icon: '🔄' },
  { id: 'discount',   num: '08', label: 'Pricing & Offers',       icon: '🏷️' },
  { id: 'investor',   num: '09', label: 'Investor Hub',           icon: '💰' },
  { id: 'broker',     num: '10', label: 'Distribution Network',   icon: '🤝' },
  { id: 'geo',        num: '11', label: 'Geography',              icon: '🗺️' },
  { id: 'migration',  num: '12', label: 'Product Migration',      icon: '🔀' },
  { id: 'insights',   num: '13', label: 'AI Insights',            icon: '🤖' },
  { id: 'auditlog',   num: '14', label: 'Audit Log',              icon: '📋' },
  { id: 'comparison', num: '15', label: 'Comparison',             icon: '⚖️' },
  { id: 'flow',       num: '16', label: 'Subscriber Flow',        icon: '🌊' },
  { id: 'ltv',        num: '17', label: 'Lifetime Value',         icon: '💎' },
  { id: 'churnrisk',  num: '18', label: 'Risk & Recovery',        icon: '🛡️' },
];

const FILTER_FIELDS = [
  { key: 'smallcase',   label: 'Smallcase' },
  { key: 'state',       label: 'State' },
  { key: 'broker',      label: 'Broker' },
  { key: 'attribution', label: 'Source' },
  { key: 'riskProfile', label: 'Risk Profile' },
  { key: 'planType',    label: 'Plan Type' },
  { key: 'status',      label: 'Status' },
];

// Shown inside the Niveshaay dashboard, which has its own light/dark switch.
const EMBEDDED = typeof window !== 'undefined' && window.parent !== window;

// ─── THEME TOGGLE SWITCH ──────────────────────────────────────────────────────
function ThemeToggle({ theme, setTheme }) {
  const isDark = theme === 'dark';
  return (
    <button
      className="theme-toggle-btn"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      title={`Switch to ${isDark ? 'light' : 'dark'} theme`}
    >
      <span className="toggle-icon">{isDark ? '🌙' : '☀️'}</span>
      <span className="toggle-track"><span className="toggle-thumb" /></span>
    </button>
  );
}

// ─── PROGRESS BAR ─────────────────────────────────────────────────────────────
function ProgressBar({ pct, label }) {
  return (
    <div style={{ marginBottom: '0.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4, gap: 12 }}>
        <span>{label || 'Processing…'}</span><span>{pct}%</span>
      </div>
      <div style={{ background: 'var(--bg-elevated)', borderRadius: 4, height: 4, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: 'var(--accent-cyan)', transition: 'width 0.3s' }} />
      </div>
    </div>
  );
}

// ─── FILE PICK + UPLOAD (shared by the upload screen and the modal) ───────────
// The engine worker reads the file, keeps an automatic backup of the current
// data, merges, compresses and uploads — the page only shows progress.
// The same file also refreshes the hub's client lists (Communication, its Birthday Export and CRM's
// subscriber check), so one upload here covers every section. It runs alongside the upload above;
// for anyone without Communication access the hub answers 403 and it is skipped quietly.
function updateHubClientLists(file) {
  const body = new FormData();
  body.append('file', file);
  return fetch('/api/audience-file/import', { method: 'POST', body, credentials: 'same-origin' })
    .then(async (r) => {
      if (r.status === 401 || r.status === 403) return null;
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, text: `Communication and CRM were not updated: ${data.error || `error ${r.status}`}` };
      return { ok: true };
    })
    .catch(() => ({ ok: false, text: 'Communication and CRM were not updated: the server could not be reached.' }));
}

function useUpload(onDone) {
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');

  const pick = useCallback((f, invalidMsg) => {
    if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    if (!['xlsx', 'xls', 'csv'].includes(ext)) { setError(invalidMsg); return; }
    setFile(f); setError('');
  }, []);

  const start = useCallback(() => {
    if (!file || loading) return;
    setLoading(true); setError(''); setNotice(''); setProgress(0); setMessage('Reading file…');
    uploadsInFlight.add(file);
    const hub = updateHubClientLists(file);
    let businessDone = false;
    engine.upload(file, (pct, msg) => { setProgress(pct); if (msg) setMessage(msg); })
      .then(() => {
        businessDone = true;
        setProgress(100); setMessage('Updating the Communication and CRM client lists…');
        return hub;
      })
      .then((hubResult) => {
        setLoading(false); setProgress(null);
        // Business data is in; a hub problem is shown (modal stays open) rather than lost.
        if (hubResult && !hubResult.ok) setNotice(`Business data updated. ${hubResult.text}`);
        else onDone?.();
      })
      .catch(err => {
        setError(err.message || 'Failed to process file.');
        setLoading(false); setProgress(null);
      })
      .finally(() => {
        // Keep the close warning up until the hub step has finished as well.
        hub.finally(() => uploadsInFlight.delete(file));
        if (!businessDone) hub.then((r) => { if (r && !r.ok) setNotice(r.text); });
      });
  }, [file, loading, onDone]);

  return { file, loading, error, notice, progress, message, pick, start };
}

// Closing the page mid-upload would lose it — ask first.
const uploadsInFlight = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (!uploadsInFlight.size) return undefined;
    e.preventDefault();
    e.returnValue = 'An upload is still in progress — closing now will cancel it.';
    return e.returnValue;
  });
}

// ─── UPLOAD SCREEN (no data yet) ──────────────────────────────────────────────
function UploadScreen({ userName }) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const { file, loading, error, progress, message, pick, start } = useUpload();
  const handleFile = (f) => pick(f, 'Please upload a valid Excel (.xlsx, .xls) or CSV file.');

  return (
    <div className="upload-screen">
      <div className="upload-brand">
        <div className="upload-brand-logo">
          <div className="brand-icon">📊</div>
          <div>
            <div className="brand-name">Equity Business Dashboard</div>
            {userName && <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Logged in as {userName}</div>}
          </div>
        </div>
        <div className="brand-subtitle">Subscription Intelligence Platform</div>
      </div>

      <div className="upload-card">
        <div className="upload-title">Load Subscription Dataset</div>
        <div className="upload-desc">Upload your subscriber export to generate the full executive analytics dashboard across 12 intelligence modules.</div>

        <div
          className={`drop-zone ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
          onClick={() => inputRef.current?.click()}
        >
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
            onChange={e => handleFile(e.target.files[0])} />
          <span className="drop-icon">📂</span>
          <div className="drop-text"><strong>Click to browse</strong> or drag & drop</div>
          <div className="drop-hint">Supports .xlsx · .xls · .csv</div>
        </div>

        {file && (
          <div className="file-selected">
            <span>📄</span>
            <span style={{ flex: 1 }}>{file.name}</span>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{(file.size / 1024).toFixed(0)} KB</span>
          </div>
        )}
        {error && <div className="error-banner"><span>⚠️</span><span>{error}</span></div>}

        {progress !== null && <ProgressBar pct={progress} label={message} />}

        <button className="btn-primary" onClick={start} disabled={!file || loading}>
          {loading
            ? <><div className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} /> Processing...</>
            : <><span>🚀</span> Generate Intelligence Dashboard</>}
        </button>
      </div>

      <div className="upload-features">
        {[{ icon: '🔒', label: '12 Analytics Modules' }, { icon: '🔄', label: 'Auto Deduplication' }, { icon: '⚡', label: 'Instant Insights' }]
          .map(f => <div key={f.label} className="feature-badge"><span className="f-icon">{f.icon}</span><span className="f-label">{f.label}</span></div>)}
      </div>
    </div>
  );
}

// ─── FILTER BAR ───────────────────────────────────────────────────────────────
const DATE_PRESETS = [
  { label: '1M', months: 1 },
  { label: '3M', months: 3 },
  { label: '6M', months: 6 },
  { label: 'YTD', months: 'ytd' },
  { label: '1Y', months: 12 },
];

function FilterBar({ filterOptions, filters, setFilters, filtersOpen }) {
  const activeCount = Object.values(filters).filter(v => (Array.isArray(v) && v.length > 0) || (v instanceof Date)).length;
  const handleChange = (key, val) => setFilters(prev => ({ ...prev, [key]: val === '__all__' ? [] : [val] }));

  const applyPreset = (months) => {
    const to = new Date(); to.setHours(23, 59, 59, 999);
    let from;
    if (months === 'ytd') {
      from = new Date(to.getFullYear(), 0, 1);
    } else {
      from = new Date(to.getFullYear(), to.getMonth() - months, to.getDate());
      // If the day overflowed (e.g. Mar 31 → 1M back = Feb 31 → Mar 3),
      // setDate(0) rolls back to the last valid day of the intended month.
      if (from.getDate() !== to.getDate()) from.setDate(0);
    }
    setFilters(prev => ({ ...prev, dateFrom: from, dateTo: to }));
  };

  const activePreset = (() => {
    if (!filters.dateFrom || !filters.dateTo) return null;
    const ms = filters.dateTo - filters.dateFrom;
    const now = new Date(); now.setHours(23, 59, 59, 999);
    const sameDay = (a, b) => Math.abs(a - b) < 86400000;
    if (!sameDay(filters.dateTo, now)) return null;
    if (filters.dateFrom.getMonth() === 0 && filters.dateFrom.getDate() === 1 && filters.dateFrom.getFullYear() === now.getFullYear()) return 'YTD';
    const diffMonths = Math.round(ms / (30.44 * 86400000));
    if (diffMonths === 1) return '1M';
    if (diffMonths === 3) return '3M';
    if (diffMonths === 6) return '6M';
    if (diffMonths === 12) return '1Y';
    return null;
  })();

  if (!filtersOpen) return null;
  return (
    <div className="filter-bar">
      <span className="filter-label">🔍 Filters</span>
      {FILTER_FIELDS.map(f => (
        <select key={f.key} className="filter-select" value={filters[f.key]?.[0] || '__all__'}
          onChange={e => handleChange(f.key, e.target.value)} title={f.label}>
          <option value="__all__">All {f.label}s</option>
          {(filterOptions[f.key] || []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, borderLeft: '1px solid var(--border-default)', paddingLeft: 10, marginLeft: 4 }}>
        <span style={{ fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap', marginRight: 2 }}>Period:</span>
        {DATE_PRESETS.map(p => (
          <button key={p.label}
            onClick={() => applyPreset(p.months)}
            style={{
              padding: '3px 8px', fontSize: 11, borderRadius: 4, cursor: 'pointer',
              border: activePreset === p.label ? '1px solid var(--accent-cyan)' : '1px solid var(--border-default)',
              background: activePreset === p.label ? 'color-mix(in srgb, var(--accent-cyan) 15%, transparent)' : 'var(--bg-elevated)',
              color: activePreset === p.label ? 'var(--accent-cyan)' : 'var(--text-secondary)',
              fontWeight: activePreset === p.label ? 600 : 400,
            }}>
            {p.label}
          </button>
        ))}
        <input type="date" className="filter-date" title="From"
          value={filters.dateFrom ? filters.dateFrom.toISOString().slice(0, 10) : ''}
          onChange={e => setFilters(prev => ({ ...prev, dateFrom: e.target.value ? new Date(e.target.value) : undefined }))} />
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>→</span>
        <input type="date" className="filter-date" title="To"
          value={filters.dateTo ? filters.dateTo.toISOString().slice(0, 10) : ''}
          onChange={e => setFilters(prev => ({ ...prev, dateTo: e.target.value ? new Date(e.target.value) : undefined }))} />
      </div>
      {activeCount > 0 && <button className="btn-clear-filters" onClick={() => setFilters({})}>✕ Clear All ({activeCount})</button>}
    </div>
  );
}

// ─── INLINE UPLOAD MODAL ──────────────────────────────────────────────────────
function UploadModal({ onClose }) {
  const inputRef = useRef(null);
  const { file, loading, error, notice, progress, message, pick, start } = useUpload(onClose);
  const handleFile = (f) => pick(f, 'Invalid file type.');

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-bright)', borderRadius: 'var(--radius-xl)', padding: '2rem', width: 420, maxWidth: '90vw' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
          <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--accent-cyan)' }}>📤 Update Dataset</div>
          <button onClick={onClose} disabled={loading} title={loading ? 'Upload in progress' : 'Close'}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: loading ? 'default' : 'pointer', fontSize: '1.2rem' }}>✕</button>
        </div>
        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          Upload a new Excel/CSV file. It's added to the current data: rows in the new file update the matching existing ones, and nothing already loaded is removed.
        </div>
        <div
          style={{ border: '2px dashed var(--border-bright)', borderRadius: 10, padding: '1.5rem', textAlign: 'center', cursor: 'pointer', marginBottom: '1rem' }}
          onClick={() => !loading && inputRef.current?.click()}
        >
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
            onChange={e => handleFile(e.target.files[0])} />
          <div style={{ fontSize: '2rem', marginBottom: 8 }}>📂</div>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            {file ? <><strong style={{ color: 'var(--accent-cyan)' }}>📄 {file.name}</strong> ({(file.size / 1024).toFixed(0)} KB)</> : 'Click to choose file'}
          </div>
        </div>
        {error && <div className="error-banner" style={{ marginBottom: '0.75rem' }}><span>⚠️</span><span>{error}</span></div>}
        {notice && <div className="error-banner" style={{ marginBottom: '0.75rem' }}><span>⚠️</span><span>{notice}</span></div>}
        {progress !== null && <div style={{ marginBottom: '0.75rem' }}><ProgressBar pct={progress} label={message} /></div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn-primary" onClick={start} disabled={!file || loading} style={{ flex: 1 }}>
            {loading ? <><div className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> Processing...</> : '🚀 Load Dataset'}
          </button>
          <button onClick={onClose} disabled={loading} style={{ padding: '0 1rem', background: 'var(--bg-elevated)', border: '1px solid var(--border-default)', borderRadius: 8, color: 'var(--text-secondary)', cursor: loading ? 'default' : 'pointer' }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ─── TAB LOADING FALLBACK ─────────────────────────────────────────────────────
function TabFallback({ label = 'Loading module...' }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 300, color: 'var(--text-muted)', gap: 12 }}>
      <div className="spinner" style={{ width: 20, height: 20, borderWidth: 2 }} /> {label}
    </div>
  );
}

// ─── TAB ERROR BOUNDARY ───────────────────────────────────────────────────────
class TabErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(err) { return { error: err }; }
  componentDidCatch(err, info) { console.error('[Tab render error]', err, info); }
  componentDidUpdate(prev) { if (prev.tabId !== this.props.tabId) this.setState({ error: null }); }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: '2rem', color: 'var(--accent-red)', background: 'color-mix(in srgb, var(--accent-red) 8%, transparent)', borderRadius: 12, margin: '1rem', fontFamily: 'monospace', fontSize: 13 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Tab failed to render — open browser console (F12) for details</div>
          <div style={{ color: 'var(--text-muted)', wordBreak: 'break-all' }}>{String(this.state.error)}</div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ─── FULL-PAGE STATES ─────────────────────────────────────────────────────────
function CenterScreen({ children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', background: 'var(--bg-void)', padding: '2rem' }}>
      <div style={{ maxWidth: 480, width: '100%', textAlign: 'center' }}>{children}</div>
    </div>
  );
}

function LoadingScreen({ progress }) {
  return (
    <CenterScreen>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
        <div className="spinner" style={{ width: 24, height: 24, borderWidth: 3 }} />
        Loading your data — large datasets can take a little while...
      </div>
      {progress && <ProgressBar pct={progress.pct} label={progress.message} />}
    </CenterScreen>
  );
}

// ─── THEME ────────────────────────────────────────────────────────────────────
// Inside the Niveshaay dashboard: its theme (?theme= first, then its switch's
// messages). On its own: the saved choice, light by default.
function initialTheme() {
  const q = new URLSearchParams(window.location.search).get('theme');
  if (q === 'dark' || q === 'light') return q;
  try { return localStorage.getItem('nia_theme') || 'light'; } catch { return 'light'; }
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
let loadStarted = false;   // one load per page, even when React runs effects twice

export default function App() {
  const [me, setMe] = useState(null);           // { email, username, full_name, role, can_upload }
  const [meError, setMeError] = useState('');
  const [dataset, setDataset] = useState(null); // { version, meta, base, master, rowCount }
  const [progress, setProgress] = useState({ pct: 0, message: 'Connecting…' });
  const [loadError, setLoadError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [activeTab, setActiveTab] = useState('exec');
  const [filters, setFilters] = useState({});
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [theme, setTheme] = useState(initialTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('nia_theme', theme); } catch { /* private mode */ }
  }, [theme]);

  useEffect(() => {
    if (!EMBEDDED) return undefined;
    const onMessage = (e) => {
      if (e.source !== window.parent || e.data?.type !== 'niveshaay-theme') return;
      if (e.data.theme === 'dark' || e.data.theme === 'light') setTheme(e.data.theme);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // The engine's messages: load progress, then each new dataset — its summary
  // first, then the subscription rows in slices, assembled here once.
  useEffect(() => {
    let incoming = null;
    return engine.subscribe((msg) => {
      if (msg.type === 'progress') setProgress({ pct: msg.pct, message: msg.message });
      else if (msg.type === 'dataset') {
        incoming = { version: msg.version, meta: msg.meta, base: msg.base, rowCount: msg.rowCount, master: new Array(msg.masterCount) };
      } else if (msg.type === 'masterSlice') {
        if (!incoming || incoming.version !== msg.version) return;
        const { master } = incoming;
        const rows = msg.rows;
        for (let i = 0; i < rows.length; i++) master[msg.start + i] = rows[i];
      } else if (msg.type === 'masterDone') {
        if (!incoming || incoming.version !== msg.version) return;
        const ready = incoming;
        incoming = null;
        setDataset(ready);
        setLoadError('');
      } else if (msg.type === 'workerError') {
        setLoadError(msg.message);
      }
    });
  }, []);

  const startLoad = useCallback(() => {
    setLoadError('');
    setProgress({ pct: 0, message: 'Connecting…' });
    return engine.load().catch((err) => {
      // Signed out / no access: the dashboard around this page takes over.
      if (!err.auth) setLoadError(err.message || 'Could not load the data.');
    });
  }, []);

  useEffect(() => {
    if (loadStarted) return;
    loadStarted = true;
    api.getMe().then(setMe).catch((err) => setMeError(err.message || 'Could not check your access.'));
    startLoad();
  }, [startLoad]);

  const refreshUser = useCallback(async () => {
    try { const user = await api.getMe(); setMe(user); return user; } catch { return null; }
  }, []);

  let screen;
  if (meError && !me) {
    screen = (
      <CenterScreen>
        <div style={{ fontSize: '2rem', marginBottom: 12 }}>⚠️</div>
        <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--text-primary)', marginBottom: 8 }}>Couldn't open Business analysis</div>
        <div style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 20 }}>{meError}</div>
        <button className="btn-icon" style={{ color: 'var(--accent-cyan)', borderColor: 'var(--accent-cyan)', margin: '0 auto' }}
          onClick={() => window.location.reload()}>↻ Retry</button>
      </CenterScreen>
    );
  } else if (!dataset && loadError) {
    // The server has data but this browser failed to load it — say so plainly
    // instead of showing the upload prompt, which would suggest there's none.
    screen = (
      <CenterScreen>
        <div style={{ fontSize: '2rem', marginBottom: 12 }}>⚠️</div>
        <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--text-primary)', marginBottom: 8 }}>
          Couldn't load your existing data
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 20 }}>{loadError}</div>
        <button className="btn-icon" style={{ color: 'var(--accent-cyan)', borderColor: 'var(--accent-cyan)', margin: '0 auto' }}
          disabled={retrying}
          onClick={async () => { setRetrying(true); await startLoad(); setRetrying(false); }}>
          {retrying ? 'Retrying...' : '↻ Retry'}
        </button>
      </CenterScreen>
    );
  } else if (!dataset || !me) {
    screen = <LoadingScreen progress={dataset ? null : progress} />;
  } else if (!dataset.meta) {
    screen = me.can_upload
      ? <UploadScreen userName={me.username} />
      : (
        <CenterScreen>
          <div style={{ fontSize: '2rem', marginBottom: 12 }}>📂</div>
          <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--text-primary)', marginBottom: 8 }}>No data uploaded yet</div>
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            The subscriber export hasn't been uploaded. Ask an admin or the operations team to upload it.
          </div>
        </CenterScreen>
      );
  } else {
    screen = <Dashboard
      dataset={dataset} currentUser={me} activeTab={activeTab} setActiveTab={setActiveTab}
      filters={filters} setFilters={setFilters}
      filtersOpen={filtersOpen} setFiltersOpen={setFiltersOpen}
      showUploadModal={showUploadModal} setShowUploadModal={setShowUploadModal}
      refreshUser={refreshUser} theme={theme} setTheme={setTheme}
    />;
  }

  return (
    <>
      {screen}
      {me?.role === 'admin' && dataset?.meta && <AssistantWidget />}
    </>
  );
}

const ROLE_COLORS = { admin: 'var(--accent-red)', operations: 'var(--accent-gold)', editor: 'var(--accent-teal)', viewer: 'var(--text-neutral)' };

// ─── DATA FRESHNESS BANNER ────────────────────────────────────────────────────
function DataFreshnessBanner({ savedAt }) {
  if (!savedAt) return null;
  const days = Math.floor((Date.now() - new Date(savedAt)) / 86400000);
  if (days < 7) return null;
  const stale = days > 30;
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8, padding: '5px 16px', fontSize: 12,
      background: stale ? 'color-mix(in srgb, var(--accent-red) 8%, transparent)' : 'color-mix(in srgb, var(--accent-gold) 8%, transparent)',
      borderBottom: `1px solid ${stale ? 'color-mix(in srgb, var(--accent-red) 30%, transparent)' : 'color-mix(in srgb, var(--accent-gold) 30%, transparent)'}`,
      color: stale ? 'var(--accent-red)' : 'var(--accent-gold)',
    }}>
      {stale ? '🔴' : '🟡'}
      <span>
        Dataset is <strong>{days} days old</strong> — last uploaded {new Date(savedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}.
        {stale ? ' Data may be significantly outdated — please refresh.' : ' Consider uploading fresh data soon.'}
      </span>
    </div>
  );
}

// ─── THRESHOLD ALERT BANNER ───────────────────────────────────────────────────
function AlertBanner({ kpis }) {
  const [dismissed, setDismissed] = useState([]);
  if (!kpis) return null;

  const churnPct = kpis.totalUniqueSubscribers > 0
    ? Math.round(kpis.exitedSubscribers / kpis.totalUniqueSubscribers * 100) : 0;
  const ret = kpis.retentionRate;

  const all = [
    ret < 70 && { id: 'ret-crit',   type: 'error', msg: `Critical: Retention rate is ${ret}% — below 70% safety threshold. Immediate action required.` },
    ret >= 70 && ret < 80 && { id: 'ret-warn', type: 'warn', msg: `Retention rate is ${ret}% — below the 80% benchmark. Monitor closely.` },
    churnPct > 10 && { id: 'churn-crit', type: 'error', msg: `High cumulative churn: ${churnPct}% of all subscribers have exited.` },
    churnPct > 5 && churnPct <= 10 && { id: 'churn-warn', type: 'warn', msg: `Cumulative churn is ${churnPct}% of total subscriber base.` },
  ].filter(Boolean);

  const visible = all.filter(a => !dismissed.includes(a.id));
  if (!visible.length) return null;

  return (
    <div>
      {visible.map(a => (
        <div key={a.id} style={{
          display: 'flex', alignItems: 'center', gap: 8, padding: '5px 16px', fontSize: 12,
          background: a.type === 'error' ? 'color-mix(in srgb, var(--accent-red) 8%, transparent)' : 'color-mix(in srgb, var(--accent-gold) 8%, transparent)',
          borderLeft: `3px solid ${a.type === 'error' ? 'var(--accent-red)' : 'var(--accent-gold)'}`,
          color: a.type === 'error' ? 'var(--accent-red)' : 'var(--accent-gold)',
        }}>
          <span>{a.type === 'error' ? '🔴' : '🟡'}</span>
          <span style={{ flex: 1 }}>{a.msg}</span>
          <button onClick={() => setDismissed(p => [...p, a.id])}
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 4px', fontSize: 14, lineHeight: 1 }}>✕</button>
        </div>
      ))}
    </div>
  );
}

// ─── DRAGGABLE TAB NAV ────────────────────────────────────────────────────────
const TAB_ORDER_KEY = 'nia_tab_order';

function loadTabOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(TAB_ORDER_KEY) || '[]');
    if (Array.isArray(saved) && saved.length === TABS.length && saved.every(id => TABS.find(t => t.id === id))) {
      return saved.map(id => TABS.find(t => t.id === id));
    }
    // Tab list changed — reset saved order to include new tabs
    localStorage.removeItem(TAB_ORDER_KEY);
  } catch {}
  return TABS;
}

function DraggableTabNav({ activeTab, setActiveTab }) {
  const [tabs, setTabs] = useState(loadTabOrder);
  const [, startTransition] = useTransition();
  const dragIdx = useRef(null);
  const overIdx = useRef(null);

  const onDragStart = (i) => { dragIdx.current = i; };
  const onDragEnter = (i) => { overIdx.current = i; };
  const onDragOver  = (e) => { e.preventDefault(); };

  const onDrop = () => {
    const from = dragIdx.current, to = overIdx.current;
    if (from === null || to === null || from === to) return;
    const next = [...tabs];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setTabs(next);
    localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(next.map(t => t.id)));
    dragIdx.current = null; overIdx.current = null;
  };

  return (
    <nav className="tab-nav">
      {tabs.map((t, i) => (
        <button
          key={t.id}
          draggable
          onDragStart={() => onDragStart(i)}
          onDragEnter={() => onDragEnter(i)}
          onDragOver={onDragOver}
          onDrop={onDrop}
          className={`tab-btn ${activeTab === t.id ? 'active' : ''}`}
          onClick={() => startTransition(() => setActiveTab(t.id))}
          title="Drag to reorder"
          style={{ cursor: 'grab' }}
        >
          <span>{t.icon}</span>
          <span>{t.label}</span>
        </button>
      ))}
    </nav>
  );
}

// ─── FIGURES FROM THE ENGINE ──────────────────────────────────────────────────
// Asks the engine for the figures the current tab needs under the current
// filters. One request at a time, always for the latest selection (a burst of
// clicks never queues up stale work). Answers are kept per selection, so going
// back to an earlier one, or to a tab already seen, is instant.
const KEEP_SELECTIONS = 8;
const has = (entry, name) => !!entry && Object.prototype.hasOwnProperty.call(entry, name);

function useFigures(dataset, filters, activeTab) {
  const { version, master } = dataset;
  const cache = useRef({ version, entries: new Map(), errors: new Map() });
  if (cache.current.version !== version) cache.current = { version, entries: new Map(), errors: new Map() };
  const busy = useRef(false);
  const want = useRef(null);
  const prepared = useRef('');
  const [, bump] = useState(0);

  const key = useMemo(() => filterKey(filters), [filters]);
  const names = useMemo(() => [...new Set([...HEADER_FIELDS, ...(TAB_FIELDS[activeTab] || [])])], [activeTab]);

  const pump = useCallback(() => {
    if (busy.current || !want.current) return;
    const w = want.current;
    const c = cache.current;
    if (c.version !== w.version || c.errors.has(w.key)) return;
    const entry = c.entries.get(w.key);
    const missing = w.names.filter(n => !has(entry, n));
    if (!missing.length) {
      // Back on a selection already on hand: point the worker's background
      // preparation at it again (once per selection change).
      const prepKey = `${w.version}|${w.key}`;
      if (prepared.current !== prepKey) { prepared.current = prepKey; engine.prepare(w.version, w.filters, w.tab); }
      return;
    }
    prepared.current = `${w.version}|${w.key}`;
    busy.current = true;
    engine.fields(w.version, w.filters, missing, w.tab).then(({ values }) => {
      if (cache.current !== c) return;
      const next = { ...(c.entries.get(w.key) || {}) };
      for (const [n, v] of Object.entries(values)) {
        if (n === 'currentMasterIdx') {
          const rows = new Array(v.length);
          for (let i = 0; i < v.length; i++) rows[i] = w.master[v[i]];
          next.currentMaster = rows;
        } else next[n] = v;
      }
      c.entries.delete(w.key);
      c.entries.set(w.key, next);
      while (c.entries.size > KEEP_SELECTIONS) c.entries.delete(c.entries.keys().next().value);
    }).catch((err) => {
      if (cache.current !== c || err.stale || err.auth) return;
      c.errors.set(w.key, err.message || 'Could not work out these figures.');
    }).finally(() => {
      busy.current = false;
      bump(n => n + 1);
      pump();
    });
  }, []);

  useEffect(() => {
    want.current = { version, master, filters, key, names, tab: activeTab };
    pump();
  });

  const retry = useCallback(() => {
    cache.current.errors.delete(key);
    bump(n => n + 1);
  }, [key]);

  // What to show: this selection's figures once they're all here; until then
  // the most recent selection that has everything this tab needs.
  const c = cache.current;
  const entry = c.entries.get(key);
  const complete = (e) => names.every(n => has(e, n));
  let shown = complete(entry) ? entry : null;
  const pending = !shown;
  if (!shown) {
    const recent = [...c.entries.values()].reverse();
    shown = recent.find(complete) || null;
  }
  const header = has(entry, 'kpis') ? entry : [...c.entries.values()].reverse().find(e => has(e, 'kpis')) || null;
  return { values: shown, kpis: header?.kpis || null, pending, error: c.errors.get(key) || null, retry };
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
function Dashboard({ dataset, currentUser, activeTab, setActiveTab, filters, setFilters,
  filtersOpen, setFiltersOpen, showUploadModal, setShowUploadModal, refreshUser, theme, setTheme }) {

  const [goal, setGoal] = useState(() => Number(localStorage.getItem('nia_goal')) || 0);
  useEffect(() => { localStorage.setItem('nia_goal', String(goal)); }, [goal]);
  const [exporting, setExporting] = useState('');

  const { values, kpis, pending, error, retry } = useFigures(dataset, filters, activeTab);
  const { base, meta, master, version } = dataset;
  const fileName = meta?.file_name || '';
  const savedAt = meta?.uploaded_at || '';

  // After the first figures are on screen: fetch the other tabs' code and
  // the dataset-wide answers some tabs use, while nothing else is happening.
  const warmed = useRef(0);
  useEffect(() => {
    if (!values || warmed.current === version) return;
    const first = warmed.current === 0;
    warmed.current = version;
    if (first) preloadTabs();
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 500));
    idle(() => {
      askEngine('allMonthly', null, version).catch(() => {});
      askEngine('panFirstDates', null, version).catch(() => {});
    });
  }, [values, version]);

  const handleExport = useCallback(() => {
    if (exporting) return;
    setExporting('export');
    engine.exportFiltered(filters)
      .then(v => { if (v) saveFile(v.name, v.buffer); })
      .catch(err => { if (!err.auth) window.alert(err.message || 'Export failed.'); })
      .finally(() => setExporting(''));
  }, [filters, exporting]);

  // Full raw-data backup — every row exactly as uploaded, unfiltered and
  // unprocessed. Unlike "Export" above (which is a filtered/deduplicated
  // view), this file can be re-uploaded to fully restore the dataset if the
  // server ever loses it, independent of any server/hosting issue.
  const handleExportRawBackup = useCallback(() => {
    if (exporting) return;
    setExporting('backup');
    engine.exportBackup()
      .then(v => { if (v) saveFile(v.name, v.buffer); })
      .catch(err => { if (!err.auth) window.alert(err.message || 'Backup failed.'); })
      .finally(() => setExporting(''));
  }, [exporting]);

  const tabProps = useMemo(() => ({
    ...(values || {}),
    totalAUMAllTime: base.totalAUMAllTime,
    baseMaster: master,
    dataVersion: version,
    goal, setGoal, currentUser,
    filters, setFilters,
    refreshUser,
  }), [values, base, master, version, goal, currentUser, filters, setFilters, refreshUser]);

  const ActiveTab = TAB_COMPONENTS[activeTab];
  const savedAtLabel = savedAt ? new Date(savedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';

  let body;
  if (values) {
    body = <ActiveTab {...tabProps} />;
  } else if (error) {
    body = (
      <div className="error-banner" style={{ margin: '2rem auto', maxWidth: 560 }}>
        <span>⚠️</span>
        <span style={{ flex: 1 }}>{error}</span>
        <button className="btn-icon" onClick={retry}>↻ Retry</button>
      </div>
    );
  } else {
    body = <TabFallback label="Working out the figures…" />;
  }

  return (
    <div className="app-shell">
      {showUploadModal && (
        <UploadModal onClose={() => setShowUploadModal(false)} />
      )}

      {/* Header */}
      <header className="app-header">
        <div className="header-brand">
          <div className="header-brand-icon">📊</div>
          <div className="header-brand-title">
            <span className="header-brand-text">Equity Business Dashboard</span>
            <span className="header-brand-sep">·</span>
            <span className="header-brand-sub">Subscription Intelligence</span>
          </div>
        </div>

        <div className="header-meta">
          <div className="header-stat"><span>Subscribers</span><span className="hs-val">{formatNumber(kpis?.totalSignupsEver || 0)}</span></div>
          <div className="header-stat"><span>Active</span><span className="hs-val">{formatNumber(kpis?.activeSubscribers || 0)}</span></div>
          <div className="header-stat"><span>Retention</span><span className="hs-val">{kpis?.retentionRate || 0}%</span></div>
          <div className="header-stat header-stat-extra">
            <span>Dataset</span>
            <span className="hs-val" style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={fileName}>
              {fileName.replace(/\.[^.]+$/, '')}
            </span>
          </div>
          {savedAtLabel && (
            <div className="header-stat header-stat-extra"><span>Updated</span><span className="hs-val">{savedAtLabel}</span></div>
          )}
        </div>

        <div className="header-actions">
          {!EMBEDDED && <ThemeToggle theme={theme} setTheme={setTheme} />}
          <button className="btn-icon" onClick={() => setFiltersOpen(o => !o)}
            title={`${filtersOpen ? 'Hide' : 'Show'} filters`}>
            🔍 <span className="btn-label">{filtersOpen ? 'Hide' : 'Show'} Filters</span>
          </button>
          {currentUser?.can_upload && (
            <button className="btn-icon" style={{ color: 'var(--accent-cyan)', borderColor: 'var(--accent-cyan)' }}
              onClick={() => setShowUploadModal(true)} title="Upload a new data file">
              📤 <span className="btn-label">Update Data</span>
            </button>
          )}
          <button className="btn-icon" style={{ color: 'var(--accent-teal)', borderColor: 'var(--accent-teal)' }}
            onClick={handleExport} disabled={!!exporting} aria-busy={exporting === 'export' || undefined}
            title="Export filtered subscriber data as Excel">
            {exporting === 'export' ? <div className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} /> : '⬇️'} <span className="btn-label">Export</span>
          </button>
          <button className="btn-icon" style={{ color: 'var(--accent-gold)', borderColor: 'var(--accent-gold)' }}
            onClick={handleExportRawBackup} disabled={!!exporting} aria-busy={exporting === 'backup' || undefined}
            title="Download a full backup of the raw uploaded data — keep this safe; re-uploading it fully restores the dataset">
            {exporting === 'backup' ? <div className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} /> : '💾'} <span className="btn-label">Backup</span>
          </button>
          {/* Profile display — just shows who's signed in. Signing in and out
              is done in the Niveshaay dashboard. */}
          <div className="btn-icon" style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'default' }}
            title={`${currentUser?.full_name || currentUser?.username} · ${currentUser?.role}`}>
            👤 <span className="btn-label">{currentUser?.username}</span>
            <span style={{
              fontSize: '0.65rem', fontWeight: 700, padding: '1px 6px',
              borderRadius: 10, background: 'var(--bg-inset-5)',
              color: ROLE_COLORS[currentUser?.role] || 'var(--text-muted)',
              textTransform: 'uppercase', letterSpacing: '0.05em',
            }}>
              {currentUser?.role}
            </span>
          </div>
        </div>
      </header>

      <DataFreshnessBanner savedAt={savedAt} />
      <AlertBanner kpis={kpis} />

      {/* Tab Nav — drag tabs to reorder; order saved to localStorage */}
      <DraggableTabNav activeTab={activeTab} setActiveTab={setActiveTab} />

      {/* Filter Bar */}
      {base.filterOptions && (
        <FilterBar filterOptions={base.filterOptions} filters={filters} setFilters={setFilters} filtersOpen={filtersOpen} />
      )}

      {/* Active tab only — dims slightly while the engine works out new figures */}
      <main className={`tab-content${values && pending ? ' tab-content-pending' : ''}`} aria-busy={pending || undefined}>
        <TabErrorBoundary tabId={activeTab}>
          <Suspense fallback={<TabFallback />}>
            {body}
          </Suspense>
        </TabErrorBoundary>
      </main>
      {values && pending && !error && (
        <div className="recalc-chip" role="status">
          <div className="spinner" style={{ width: 12, height: 12, borderWidth: 2 }} /> Updating figures…
        </div>
      )}
      {values && pending && error && (
        <div className="recalc-chip" role="alert" style={{ color: 'var(--accent-red)' }}>
          ⚠️ {error} <button className="btn-icon" style={{ padding: '2px 8px' }} onClick={retry}>Retry</button>
        </div>
      )}

      {/* Ticker Bar */}
      <div className="ticker-bar">
        {[
          { label: 'TOTAL SUBS',    val: formatNumber((kpis?.subscriptionsEver ?? kpis?.totalSubscriptions) || 0),    cls: '' },
          { label: 'UNIQUE INV',    val: formatNumber(kpis?.totalSignupsEver || 0), cls: '' },
          { label: 'ACTIVE',        val: formatNumber(kpis?.activeSubscribers || 0),       cls: 'ticker-pos' },
          { label: 'EXITED',        val: formatNumber(kpis?.exitedSubscribers || 0),       cls: 'ticker-neg' },
          { label: 'NEW UNIQUE MTD',val: `+${formatNumber(kpis?.newUniqueEmailsMTD || 0)}`,      cls: 'ticker-pos' },
          { label: 'RENEWALS MTD',  val: `+${formatNumber(kpis?.renewalsMTD || 0)}`,       cls: 'ticker-pos' },
          { label: 'RETENTION',     val: `${kpis?.retentionRate || 0}%`,                   cls: 'ticker-pos' },
          { label: 'RENEWAL RATE',  val: `${kpis?.renewalRate || 0}%`,                     cls: 'ticker-pos' },
          { label: 'AVG PLAN',      val: formatCurrency(kpis?.avgPlanAmount || 0, true),   cls: '' },
          { label: 'PRODUCTS',      val: kpis?.totalProducts || 0,                         cls: '' },
        ].map(({ label, val, cls }) => (
          <div key={label} className="ticker-item">
            <span className="ticker-label">{label}</span>
            <span className={`ticker-val ${cls}`}>{val}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
