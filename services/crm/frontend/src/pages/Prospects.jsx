import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import {
    AlarmClock, BellPlus, CalendarCheck, Check, CheckCircle2, Download, FileText, Filter, LayoutGrid, List, MessageCircle, MoreHorizontal, Plus, Search,
    Trash2, Upload, Users, X,
} from 'lucide-react';
import ProspectiveClientTable from '../components/ProspectiveClientTable';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import LeadBoard from '../components/LeadBoard';
import ConfirmModal from '../components/ConfirmModal';
import AifRecipients from '../components/AifRecipients';
import CloseDetails from '../components/CloseDetails';
import ReferenceInput from '../components/ReferenceInput';
import ReminderNumbersDialog from '../components/ReminderNumbersDialog';
import WhatsAppIntakeDialog from '../components/WhatsAppIntakeDialog';
import BasketPicker from '../components/BasketPicker';
import HandlerSelect from '../components/HandlerSelect';
import LocationSelect from '../components/LocationSelect';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { MultiSelect } from '../components/ui/multi-select';
import { SingleSelect } from '../components/ui/single-select';
import { Pagination } from '../components/ui/pagination';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { useToast } from '../components/ui/toast';
import { SegmentedTabs, TEMP, TempLabel, fmtDate } from '../components/LeadBadges';
import {
    CATEGORY_OPTIONS, CLOSE_ACTIONS, FOLLOW_UP_STATUS_OPTIONS, aifEmailNote, LEAD_TYPE_OPTIONS, TEMPERATURE_OPTIONS, statusLabel,
} from '../lib/prospectiveOptions';
import { ALL_CITIES, INDIA_STATES, citiesOf, stateOfCity } from '../lib/indiaLocations';
import useTitle from '../lib/useTitle';
import { CountUp } from '../lib/motion';
import LeadInsights from '../components/LeadInsights';
import { cn } from '../lib/utils';
import {
    closeProspectiveClient, createProspectiveClient, currentUser, deleteProspectiveClient, deleteProspectiveClientsBulk, displayName, downloadDailyPlan,
    exportProspects, getTeamUsers, getProspectiveAccess, getProspectiveCities, getProspectiveClients, getProspectiveHandlers, getProspectiveReferences,
    getProspectiveInsights, getProspectiveStates, prefetch, getProspectiveSummary, grantProspectiveAccess, isAdmin as isAdminUser,
    revokeProspectiveAccess, updateProspectiveClient, uploadProspectiveClients,
} from '../services/api';

const PAGE_SIZES = [15, 30, 50];
const DUE_LABEL = { today: 'Due today', week: 'Due this week', overdue: 'Overdue' };
const BOARD_LIMIT = 400;
const SESSION_KEY = 'prospect_portal_filters';
const EMPTY_FILTERS = { city: [], state: [], handler: [], search: '', status: '', lead_type: [], category: [], temperature: [], due: '', referred_by: [] };
const EMPTY_FORM = {
    name: '', contact: '', email: '', state: '', city: '', handled_by: '', last_contact_date_time: '', remarks: '',
    lead_type: '', category_interest: '', lead_temperature: '', professional_background: '', referred_by: '',
};
const REQUIRED = ['name', 'contact'];
const STATUS_FILTER_OPTIONS = [
    { value: '__open__', label: 'Open leads only' },
    ...FOLLOW_UP_STATUS_OPTIONS.map((s) => ({ value: s, label: statusLabel(s) })),
    { value: '__none__', label: 'No follow-up yet' },
];

// The list request for these filters (the same for the page and for the start-up prefetch below).
const listParams = (filters, sortConfig, extra = {}) => {
    const params = { sort_by: sortConfig.key, sort_order: sortConfig.direction, ...extra };
    Object.entries(filters).forEach(([k, v]) => {
        if (Array.isArray(v)) { if (v.length) params[k] = v.join(','); }
        else if (v) params[k] = v;
    });
    return params;
};

// Called by main.jsx before the sign-in check returns: the Leads page's first requests (exactly what the
// page is about to ask for, from the same saved filters) go out at once, so the list is not waiting on
// a second round trip. The page picks them up through the shared reads in services/api.js.
export function prefetchLeadsPage() {
    const saved = readSaved();
    const filters = { ...EMPTY_FILTERS, ...(saved.filters || {}) };
    const sortConfig = saved.sortConfig || { key: 'created_at', direction: 'desc' };
    const pageSize = PAGE_SIZES.includes(saved.pageSize) ? saved.pageSize : PAGE_SIZES[0];
    const list = (saved.view || 'list') === 'board'
        ? listParams(filters, sortConfig, { page: 1, limit: BOARD_LIMIT, include_closed: false })
        : listParams(filters, sortConfig, { page: 1, limit: pageSize });
    prefetch('/prospects', list);
    prefetch('/prospects/summary', undefined, 2);
    ['/prospects/insights', '/prospects/states', '/prospects/cities', '/prospects/handlers', '/prospects/references']
        .forEach((url) => prefetch(url));
}

const readSaved = () => { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}'); } catch { return {}; } };

// The search box keeps its own text, so a keystroke redraws only the box (not the list, tiles and charts);
// the list is searched once typing pauses for 300 ms.
const SearchBox = memo(forwardRef(function SearchBox({ initial, onSearch }, ref) {
    const [text, setText] = useState(initial);
    const inputRef = useRef(null);
    useImperativeHandle(ref, () => inputRef.current, []);
    useEffect(() => { const t = setTimeout(() => onSearch(text), 300); return () => clearTimeout(t); }, [text, onSearch]);
    return (
        <>
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input ref={inputRef} placeholder="Search name, phone, e-mail, background, notes…" value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { setText(''); e.currentTarget.blur(); } }} className="h-9 pl-9 pr-9" />
            {text ? (
                <button type="button" onClick={() => { setText(''); inputRef.current?.focus(); }} aria-label="Clear search"
                    className="absolute right-2 top-2 rounded-md p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800">
                    <X className="h-4 w-4" />
                </button>
            ) : (
                <kbd className="pointer-events-none absolute right-2.5 top-2 hidden rounded border border-slate-200 bg-white px-1.5 text-[10px] font-medium leading-4 text-slate-400 sm:block dark:border-slate-700 dark:bg-slate-900">/</kbd>
            )}
        </>
    );
}));

// Segmented picker for a short list of options (temperature, type, category).
const Segmented = ({ options, value, onChange, render }) => (
    <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
            <button key={o} type="button" onClick={() => onChange(value === o ? '' : o)}
                className={cn('rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    value === o ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:text-slate-300')}>
                {render ? render(o) : o}
            </button>
        ))}
    </div>
);

const Field = ({ label, required, optional, children, className }) => (
    <div className={cn('space-y-1.5', className)}>
        <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
            {label} {required ? <span className="text-red-500">*</span> : optional ? <span className="text-muted-foreground">(optional)</span> : null}
        </label>
        {children}
    </div>
);

const Section = ({ title, children }) => (
    <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</div>
        {children}
    </div>
);

// Pipeline strip: clickable counts that double as quick filters.
const STAT_TONE = {
    indigo: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/20 dark:text-indigo-300',
    emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-300',
    amber: TEMP.Warm.box, rose: TEMP.Hot.box, sky: TEMP.Cold.box,
};
const Stat = (props) => {
    const Icon = props.icon;
    const { label, value, active, onClick, tone = 'indigo' } = props;
    return (
        <button onClick={onClick} title={active ? `${label}: click to clear this filter` : `Show ${label.toLowerCase()}`}
            className={cn('flex min-w-[9.5rem] flex-1 items-center gap-3 rounded-xl border bg-white px-3.5 py-2.5 text-left transition-colors dark:bg-slate-900',
                active ? 'border-indigo-300 bg-indigo-50/50 ring-1 ring-indigo-200 dark:border-indigo-700 dark:bg-indigo-900/20 dark:ring-indigo-800'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700')}>
            <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', STAT_TONE[tone] || STAT_TONE.indigo)}><Icon className="h-4 w-4" /></span>
            <span className="min-w-0">
                <span className="block text-lg font-semibold leading-tight tabular-nums tracking-tight text-slate-900 dark:text-slate-100"><CountUp value={value} /></span>
                <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{label}</span>
            </span>
        </button>
    );
};

export default function Prospects() {
    useTitle('Leads');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const me = (user?.email_id || '').toLowerCase();
    const saved = readSaved();
    const toast = useToast();

    const [clients, setClients] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(PAGE_SIZES.includes(saved.pageSize) ? saved.pageSize : PAGE_SIZES[0]);
    const [totalPages, setTotalPages] = useState(0);
    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState(false);
    const [filters, setFilters] = useState({ ...EMPTY_FILTERS, ...(saved.filters || {}) });
    const searchRef = useRef(null);
    const [sortConfig, setSortConfig] = useState(saved.sortConfig || { key: 'created_at', direction: 'desc' });
    const [showFilters, setShowFilters] = useState(saved.showFilters ?? false);
    const [view, setView] = useState(saved.view || 'list');
    const [summary, setSummary] = useState(null);
    const [insights, setInsights] = useState(null);
    const [states, setStates] = useState([]);
    const [cities, setCities] = useState([]);
    const [handlers, setHandlers] = useState([]);
    const [references, setReferences] = useState([]);
    const [selectedIds, setSelectedIds] = useState([]);
    const [journeyClient, setJourneyClient] = useState(null);

    // Add lead
    const [showAdd, setShowAdd] = useState(false);
    const [form, setForm] = useState(EMPTY_FORM);
    const [saving, setSaving] = useState(false);
    const [addError, setAddError] = useState('');

    // Upload / dialogs
    const fileRef = useRef(null);
    const [uploading, setUploading] = useState(false);
    const [uploadResult, setUploadResult] = useState({ open: false, success: true, message: '' });
    const [showReminderNumbers, setShowReminderNumbers] = useState(false);
    const [showIntake, setShowIntake] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);

    // Delete (admin) / final action
    const [toDelete, setToDelete] = useState(null);
    const [deleting, setDeleting] = useState(false);
    const [closing, setClosing] = useState(null);   // { client, decision }
    const [aifPick, setAifPick] = useState(null);   // Transfer to AIF: { emails, save, ready }
    const [closeExtra, setCloseExtra] = useState(null);   // Confirm / Not interested: { note, followUp, ready }
    const [closeBusy, setCloseBusy] = useState(false);

    // Share access
    const [showShare, setShowShare] = useState(false);
    const [grants, setGrants] = useState([]);
    const [teamUsers, setTeamUsers] = useState([]);
    const [grantee, setGrantee] = useState('');
    const [shareBusy, setShareBusy] = useState(false);
    const [shareError, setShareError] = useState('');

    useEffect(() => { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ filters, sortConfig, showFilters, view, pageSize })); }, [filters, sortConfig, showFilters, view, pageSize]);

    // Search waits until typing pauses (SearchBox); "/" anywhere on the page jumps to the box.
    const onSearch = useCallback((v) => setFilters((p) => (p.search === v ? p : { ...p, search: v })), []);
    useEffect(() => {
        const onKey = (e) => {
            const el = document.activeElement;
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(el?.tagName) && !el?.isContentEditable) {
                e.preventDefault(); searchRef.current?.focus();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const buildParams = useCallback((extra = {}) => listParams(filters, sortConfig, extra), [filters, sortConfig]);

    const fetchClients = useCallback(async (pageOverride = null) => {
        setLoading(true);
        try {
            const params = view === 'board'
                ? buildParams({ page: 1, limit: BOARD_LIMIT, include_closed: false })
                : buildParams({ page: pageOverride || page, limit: pageSize });
            const res = await getProspectiveClients(params);
            setClients(res.data.clients || []); setTotal(res.data.total || 0); setTotalPages(res.data.totalPages || 0); setSelectedIds([]);
        } catch (e) { console.error('Failed to fetch leads', e); toast.error('Could not load leads.'); }
        finally { setLoading(false); }
    }, [page, pageSize, buildParams, view]); // eslint-disable-line react-hooks/exhaustive-deps

    const fetchOptions = useCallback(async () => {
        try {
            const [s, c, h, r] = await Promise.all([getProspectiveStates(), getProspectiveCities(), getProspectiveHandlers(), getProspectiveReferences()]);
            setStates(s.data || []); setCities(c.data || []); setHandlers(h.data || []); setReferences((r.data || []).map((x) => x.name));
        } catch { /* filters just stay empty */ }
    }, []);
    const fetchSummary = useCallback(async () => {
        // The charts load beside the strip; if they fail the strip and the list carry on as before.
        getProspectiveInsights().then((r) => setInsights(r.data)).catch(() => {});
        try { setSummary((await getProspectiveSummary()).data); } catch { /* strip stays blank */ }
    }, []);

    useEffect(() => { setPage(1); fetchClients(1); }, [filters, sortConfig, view, pageSize]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (page > 1) fetchClients(page); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { fetchOptions(); fetchSummary(); }, [fetchOptions, fetchSummary]);

    const refreshAll = () => { fetchClients(); fetchOptions(); fetchSummary(); window.dispatchEvent(new Event('crm:refresh')); };
    const onSort = (key) => setSortConfig((prev) => ({ key, direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc' }));
    const canEditRow = (c) => isAdmin || (c.owner_email || '').toLowerCase() === me;
    const openUploadPicker = () => { document.getElementById('lead-upload-input')?.click(); };
    const setF = (patch) => setFilters((p) => ({ ...p, ...patch }));

    // Quick filters from the pipeline strip: click to apply, click again to clear (including the
    // "open leads" scope the tile switched on).
    const openOff = { status: filters.status === '__open__' ? '' : filters.status };
    const quickTemp = (t) => (filters.temperature.length === 1 && filters.temperature[0] === t
        ? setF({ temperature: [], ...openOff }) : setF({ temperature: [t], status: '__open__', due: '' }));
    const quickDue = (which) => (filters.due === which ? setF({ due: '', ...openOff }) : setF({ due: which, status: '__open__', temperature: [] }));
    const quickOpen = () => setF({ status: filters.status === '__open__' && !filters.temperature.length && !filters.due ? '' : '__open__', temperature: [], due: '' });

    // What is filtering right now, as removable chips (also visible when the filter panel is closed).
    const chips = [];
    const listChips = (key, group) => filters[key].forEach((v) => chips.push({ id: `${key}:${v}`, group, label: v, remove: () => setF({ [key]: filters[key].filter((x) => x !== v) }) }));
    listChips('temperature', 'Temperature'); listChips('lead_type', 'Type'); listChips('category', 'Basket');
    if (filters.status) chips.push({ id: 'status', group: 'Status', label: STATUS_FILTER_OPTIONS.find((o) => o.value === filters.status)?.label || filters.status, remove: () => setF({ status: '' }) });
    if (filters.due) chips.push({ id: 'due', group: 'Follow-up', label: DUE_LABEL[filters.due] || filters.due, remove: () => setF({ due: '' }) });
    listChips('handler', 'Handled by'); listChips('state', 'State'); listChips('city', 'City'); listChips('referred_by', 'Reference');

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportProspects(buildParams())} (${Number(total).toLocaleString('en-IN')} lead${total === 1 ? '' : 's'}).`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };
    // The same PDF the 9 AM WhatsApp carries: today's follow-ups, overdue ones, investments due this week.
    const [planBusy, setPlanBusy] = useState(false);
    const downloadPlan = async () => {
        setPlanBusy(true);
        try { toast.success(`Saved ${await downloadDailyPlan()}`); }
        catch (e) { toast.error(e.message); }
        finally { setPlanBusy(false); }
    };

    // ---- add ----
    const formValid = REQUIRED.every((f) => (form[f] || '').trim());
    const createLead = async () => {
        if (!formValid) { setAddError('Name and Phone are required.'); return; }
        setSaving(true); setAddError('');
        try {
            const payload = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v]));
            payload.name = form.name.trim();
            await createProspectiveClient(payload);
            setShowAdd(false); setForm(EMPTY_FORM); setPage(1); refreshAll();
            toast.success(`${payload.name} added.`);
        } catch (e) { setAddError(e?.response?.data?.detail || 'Failed to add the lead.'); }
        finally { setSaving(false); }
    };

    // ---- upload ----
    const onUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploading(true);
        try {
            const fd = new FormData(); fd.append('file', file);
            const res = await uploadProspectiveClients(fd);
            setUploadResult({ open: true, success: true, message: res.data.message });
            setFilters(EMPTY_FILTERS); setPage(1); refreshAll();
        } catch (err) { setUploadResult({ open: true, success: false, message: err?.response?.data?.detail || 'Upload failed.' }); }
        finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
    };

    // ---- temperature changed in place (list badge or board drag) ----
    const changeTemp = async (lead, temp) => {
        const prev = clients;
        setClients((p) => p.map((c) => (c.id === lead.id ? { ...c, lead_temperature: temp } : c)));
        try {
            await updateProspectiveClient(lead.id, { lead_temperature: temp });
            toast.success(temp ? `${lead.name} is now marked ${temp}.` : `${lead.name}: temperature cleared.`);
            fetchSummary();
        } catch (e) { setClients(prev); toast.error(e?.response?.data?.detail || 'Could not update the temperature.'); }
    };

    // ---- final action ----
    const confirmClose = async () => {
        if (!closing) return;
        setCloseBusy(true);
        try {
            const withDetails = closing.decision === 'confirm' || closing.decision === 'not_interested';
            const extra = closing.decision === 'transfer_aif' && aifPick ? { aif_emails: aifPick.emails, save_aif_emails: aifPick.save }
                : withDetails && closeExtra?.followUp ? { follow_up_date: closeExtra.followUp } : undefined;
            const note = closing.decision === 'transfer_aif' ? aifPick?.reason : withDetails ? closeExtra?.note : null;
            const res = await closeProspectiveClient(closing.client.id, closing.decision, note, extra);
            const parts = [CLOSE_ACTIONS[closing.decision].done(closing.client.name), aifEmailNote(res.data),
                res.data?.follow_up_date ? `Follow-up set for ${fmtDate(res.data.follow_up_date)}.` : ''].filter(Boolean);
            toast.success(parts.join(' '), 8000);
            setClosing(null); setCloseExtra(null); refreshAll();
        } catch (e) { toast.error(e?.response?.data?.detail || e.message); }
        finally { setCloseBusy(false); }
    };

    // ---- delete (admin) ----
    const confirmDelete = async () => {
        if (!toDelete) return;
        setDeleting(true);
        try {
            if (toDelete === 'bulk') { await deleteProspectiveClientsBulk(selectedIds); setSelectedIds([]); }
            else await deleteProspectiveClient(toDelete.id);
            setToDelete(null); refreshAll(); toast.info('Deleted.');
        } catch (e) { toast.error('Failed to delete: ' + (e?.response?.data?.detail || e.message)); }
        finally { setDeleting(false); }
    };

    // ---- share ----
    const loadGrants = async () => { try { setGrants((await getProspectiveAccess()).data?.grants || []); } catch (e) { setShareError(e?.response?.data?.detail || 'Failed to load the access list.'); } };
    const openShare = () => { setShareError(''); setGrantee(''); setShowShare(true); loadGrants(); getTeamUsers().then((r) => setTeamUsers(r.data?.users || [])).catch(() => setTeamUsers([])); };
    const grant = async () => { if (!grantee) return; setShareBusy(true); setShareError(''); try { await grantProspectiveAccess(grantee); setGrantee(''); await loadGrants(); } catch (e) { setShareError(e?.response?.data?.detail || 'Failed to grant access.'); } finally { setShareBusy(false); } };
    const revoke = async (email) => { setShareBusy(true); setShareError(''); try { await revokeProspectiveAccess(email); await loadGrants(); } catch (e) { setShareError(e?.response?.data?.detail || 'Failed to revoke access.'); } finally { setShareBusy(false); } };

    const activeFilterCount = ['city', 'state', 'handler', 'lead_type', 'category', 'temperature', 'referred_by'].reduce((n, k) => n + (filters[k]?.length ? 1 : 0), 0) + (filters.status ? 1 : 0) + (filters.due ? 1 : 0);
    const tempActive = (t) => filters.temperature.length === 1 && filters.temperature[0] === t;
    // The charts get the same quick filters through callbacks that never change identity (they read the
    // latest ones from a ref), so the memoised charts are not redrawn on every keystroke or list reload.
    const chartActions = useRef({});
    useLayoutEffect(() => {
        chartActions.current = {
            temp: quickTemp, due: quickDue,
            status: (s) => (s === '__open__' ? quickOpen() : setF({ status: filters.status === s ? '' : s, temperature: [], due: '' })),
        };
    });
    const onChartTemp = useCallback((t) => chartActions.current.temp(t), []);
    const onChartDue = useCallback((d) => chartActions.current.due(d), []);
    const onChartStatus = useCallback((s) => chartActions.current.status(s), []);

    return (
        <div className="space-y-4">
            {/* Title row */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h2 className="font-heading text-2xl font-bold tracking-tight">Leads</h2>
                    <p className="mt-0.5 text-sm text-slate-500">{Number(total).toLocaleString('en-IN')} lead{total === 1 ? '' : 's'}{activeFilterCount || filters.search ? ' match' : ''}{view === 'board' ? ' · open leads on the board' : ''}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <SegmentedTabs value={view} onChange={setView} options={[{ value: 'list', label: 'List', Icon: List, title: 'List view' }, { value: 'board', label: 'Board', Icon: LayoutGrid, title: 'Board view' }]} />
                    <Button variant="outline" size="sm" onClick={downloadPlan} disabled={planBusy} className="h-9"
                        title="Download today's follow-ups as a PDF: the same plan sent on WhatsApp every morning at 9">
                        <FileText className="mr-1 h-4 w-4" />{planBusy ? 'Preparing…' : "Today's plan"}
                    </Button>
                    <Button size="sm" onClick={() => { setForm(EMPTY_FORM); setAddError(''); setShowAdd(true); }} className="h-9 bg-indigo-600 text-white shadow-sm hover:bg-indigo-500"><Plus className="mr-1 h-4 w-4" />Add lead</Button>
                </div>
            </div>

            {/* Pipeline strip */}
            <div className="stagger flex gap-2 overflow-x-auto pb-1 thin-scroll">
                <Stat label="Open leads" value={summary?.open_leads} icon={Users} active={filters.status === '__open__' && !filters.temperature.length && !filters.due} onClick={quickOpen} />
                <Stat label="Hot" value={summary?.hot} icon={TEMP.Hot.Icon} tone="rose" active={tempActive('Hot')} onClick={() => quickTemp('Hot')} />
                <Stat label="Warm" value={summary?.warm} icon={TEMP.Warm.Icon} tone="amber" active={tempActive('Warm')} onClick={() => quickTemp('Warm')} />
                <Stat label="Cold" value={summary?.cold} icon={TEMP.Cold.Icon} tone="sky" active={tempActive('Cold')} onClick={() => quickTemp('Cold')} />
                <Stat label="Follow-ups today" value={summary?.due_today} icon={CalendarCheck} tone="indigo" active={filters.due === 'today'} onClick={() => quickDue('today')} />
                <Stat label="Overdue" value={summary?.overdue} icon={AlarmClock} tone="amber" active={filters.due === 'overdue'} onClick={() => quickDue('overdue')} />
                <Stat label={`Confirmed in ${new Date().toLocaleDateString('en-IN', { month: 'short' })}`} value={summary?.confirmed_this_month} icon={CheckCircle2} tone="emerald" active={filters.status === 'Subscribed'} onClick={() => setF({ status: filters.status === 'Subscribed' ? '' : 'Subscribed', temperature: [], due: '' })} />
            </div>

            <LeadInsights summary={summary} insights={insights} onTemp={onChartTemp} onDue={onChartDue} onStatus={onChartStatus}
                activeTemp={filters.temperature.length === 1 ? filters.temperature[0] : null} activeDue={filters.due || null}
                activeStatus={filters.status === '__open__' && (filters.temperature.length || filters.due) ? null : filters.status || null} />

            <div className="flex min-h-[60vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
                {/* Toolbar: search, filters, the rest behind "More" */}
                <div className="flex flex-col gap-2 border-b border-slate-200 p-3 dark:border-slate-800 sm:flex-row sm:items-center">
                    <div className="relative flex-1 sm:max-w-sm">
                        <SearchBox ref={searchRef} initial={saved.filters?.search || ''} onSearch={onSearch} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                        <Button variant="outline" size="sm" onClick={() => setShowFilters((v) => !v)} className={cn('h-9', activeFilterCount && 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-700 dark:bg-indigo-900/20 dark:text-indigo-300')}>
                            <Filter className="mr-1 h-4 w-4" />Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
                        </Button>
                        {isAdmin && selectedIds.length > 0 && view === 'list' && (
                            <Button size="sm" onClick={() => setToDelete('bulk')} className="h-9 bg-rose-600 text-white hover:bg-rose-700"><Trash2 className="mr-1 h-4 w-4" />Delete ({selectedIds.length})</Button>
                        )}
                        {isAdmin && (
                            <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || !total} className="h-9" title="Download the leads as Excel, with the filters and order you have on">
                                <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                            </Button>
                        )}
                        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
                            <PopoverTrigger asChild><Button variant="outline" size="sm" className="h-9 px-2" title="More"><MoreHorizontal className="h-4 w-4" /></Button></PopoverTrigger>
                            <PopoverContent align="end" className="w-56 p-1">
                                {[
                                    { Icon: MessageCircle, label: 'Add lead from WhatsApp', run: () => setShowIntake(true) },
                                    { Icon: Upload, label: uploading ? 'Uploading…' : 'Upload Excel / CSV', run: openUploadPicker, disabled: uploading },
                                    { Icon: Users, label: 'Share my leads', run: openShare },
                                    { Icon: BellPlus, label: 'Reminder numbers', run: () => setShowReminderNumbers(true) },
                                ].map((item) => { const Icon = item.Icon; const { label, run, disabled } = item; return (
                                    <button key={label} disabled={disabled} onClick={() => { setMoreOpen(false); run(); }}
                                        className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent disabled:opacity-50">
                                        <Icon className="h-4 w-4 text-slate-500" />{label}
                                    </button>
                                ); })}
                            </PopoverContent>
                        </Popover>
                        <input id="lead-upload-input" type="file" ref={fileRef} onChange={onUpload} accept=".xlsx,.xls,.csv" className="hidden" />
                    </div>
                </div>

                {chips.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                        {chips.map((ch) => (
                            <button key={ch.id} type="button" onClick={ch.remove} title={`Remove ${ch.group}: ${ch.label}`}
                                className="inline-flex items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2.5 pr-1.5 text-[11px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-600/10 transition-colors hover:bg-indigo-100 dark:bg-indigo-900/30 dark:text-indigo-300 dark:ring-indigo-500/20">
                                <span className="font-normal text-indigo-500 dark:text-indigo-400">{ch.group}:</span>{ch.label}<X className="h-3 w-3 opacity-60" />
                            </button>
                        ))}
                        <button type="button" onClick={() => setFilters({ ...EMPTY_FILTERS, search: filters.search })} className="ml-1 text-[11px] text-slate-500 hover:text-slate-800 hover:underline dark:text-slate-400">Clear all</button>
                    </div>
                )}

                {showFilters && (
                    <div className="grid gap-2 border-b border-slate-200 bg-muted/30 p-3 animate-in fade-in slide-in-from-top-1 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
                        <MultiSelect options={TEMPERATURE_OPTIONS.map((t) => ({ label: t, value: t }))} selected={filters.temperature} onChange={(v) => setF({ temperature: v })} placeholder="Temperature" className="h-9" />
                        <MultiSelect options={LEAD_TYPE_OPTIONS.map((t) => ({ label: t, value: t }))} selected={filters.lead_type} onChange={(v) => setF({ lead_type: v })} placeholder="Lead type" className="h-9" />
                        <MultiSelect options={CATEGORY_OPTIONS.map((t) => ({ label: t, value: t }))} selected={filters.category} onChange={(v) => setF({ category: v })} placeholder="Baskets" className="h-9" />
                        <SingleSelect value={filters.status || ''} onValueChange={(v) => setF({ status: v === 'all' ? '' : v })} options={STATUS_FILTER_OPTIONS} placeholder="All statuses" className="h-9 w-full" />
                        <MultiSelect options={handlers.map((h) => ({ label: h, value: h }))} selected={filters.handler} onChange={(v) => setF({ handler: v })} placeholder="Handled by" className="h-9" />
                        <MultiSelect options={states.map((s) => ({ label: s, value: s }))} selected={filters.state} onChange={(v) => setF({ state: v })} placeholder="State" className="h-9" />
                        <MultiSelect options={cities.map((c) => ({ label: c, value: c }))} selected={filters.city} onChange={(v) => setF({ city: v })} placeholder="City" className="h-9" />
                        <MultiSelect options={references.map((c) => ({ label: c, value: c }))} selected={filters.referred_by} onChange={(v) => setF({ referred_by: v })} placeholder="Reference" className="h-9" />
                    </div>
                )}

                {view === 'board' ? (
                    loading && clients.length === 0
                        ? <div className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-64 animate-pulse rounded-2xl bg-muted" />)}</div>
                        : <LeadBoard leads={clients} onOpen={(c) => setJourneyClient(c)} onMove={changeTemp} canEditRow={canEditRow} />
                ) : (
                    <>
                        <ProspectiveClientTable
                            clients={clients} loading={loading} sortConfig={sortConfig} onSort={onSort} selectedIds={selectedIds}
                            onSelectRow={(id, checked) => setSelectedIds((p) => (checked ? [...p, id] : p.filter((x) => x !== id)))}
                            onSelectAll={(checked) => setSelectedIds(checked ? clients.map((c) => c.id) : [])}
                            onDeleteRow={isAdmin ? (id) => setToDelete(clients.find((c) => c.id === id)) : undefined}
                            onOpenJourney={(client) => setJourneyClient(client)}
                            onClose={(client, decision) => setClosing({ client, decision })}
                            onTempChange={changeTemp}
                            canEditRow={canEditRow}
                        />
                        <Pagination className="shrink-0 border-t border-slate-200 dark:border-slate-800" currentPage={page} totalPages={totalPages} totalItems={total} itemsPerPage={pageSize}
                            pageSizeOptions={PAGE_SIZES} onPageSizeChange={setPageSize}
                            onPageChange={(p) => { if (p >= 1 && p <= totalPages) { if (p === 1) fetchClients(1); setPage(p); } }} />
                    </>
                )}
            </div>

            {journeyClient && <ProspectiveJourneyModal client={journeyClient} currentUser={user} onClose={() => setJourneyClient(null)} onChanged={refreshAll} />}

            {/* Add lead */}
            <Dialog open={showAdd} onOpenChange={(open) => { if (!saving) setShowAdd(open); }}>
                <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto" aria-describedby={undefined}>
                    <DialogHeader><DialogTitle className="font-heading">Add lead</DialogTitle></DialogHeader>
                    <div className="space-y-5 py-1">
                        <Section title="Contact">
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Field label="Name" required><Input value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="Full name" autoFocus /></Field>
                                <Field label="Phone" required><Input value={form.contact} onChange={(e) => setForm((p) => ({ ...p, contact: e.target.value }))} placeholder="WhatsApp number" inputMode="tel" /></Field>
                                <Field label="Email" optional><Input value={form.email} onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))} placeholder="Email address" /></Field>
                                <Field label="Handled by">
                                    {isAdmin ? <HandlerSelect value={form.handled_by} onChange={(v) => setForm((p) => ({ ...p, handled_by: v }))} placeholder={`Me (${displayName(user)})`} className="h-10" />
                                        : <div className="flex h-10 items-center rounded-md border border-input bg-muted/40 px-3 text-sm">{displayName(user)}</div>}
                                </Field>
                                <Field label="State" optional><LocationSelect value={form.state} onChange={(v) => setForm((p) => ({ ...p, state: v, city: citiesOf(v).includes(p.city) ? p.city : '' }))} options={INDIA_STATES} placeholder="Select state" /></Field>
                                <Field label="City" optional><LocationSelect value={form.city} onChange={(v) => setForm((p) => ({ ...p, city: v, state: p.state || stateOfCity(v) }))} options={form.state ? citiesOf(form.state) : ALL_CITIES} placeholder="Select city" /></Field>
                                <Field label="Reference" optional className="sm:col-span-2"><ReferenceInput value={form.referred_by} onChange={(v) => setForm((p) => ({ ...p, referred_by: v }))} /></Field>
                            </div>
                        </Section>
                        <Section title="Profile">
                            <div className="grid gap-3 sm:grid-cols-3">
                                <Field label="Lead temperature"><Segmented options={TEMPERATURE_OPTIONS} value={form.lead_temperature} onChange={(v) => setForm((p) => ({ ...p, lead_temperature: v }))} render={(o) => <TempLabel value={o} />} /></Field>
                                <Field label="Baskets interested" optional><BasketPicker value={form.category_interest} onChange={(v) => setForm((p) => ({ ...p, category_interest: v }))} /></Field>
                                <Field label="Lead type"><Segmented options={LEAD_TYPE_OPTIONS} value={form.lead_type} onChange={(v) => setForm((p) => ({ ...p, lead_type: v }))} /></Field>
                            </div>
                        </Section>
                        <Section title="Background">
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Field label="Professional background" optional className="sm:col-span-2">
                                    <textarea value={form.professional_background} onChange={(e) => setForm((p) => ({ ...p, professional_background: e.target.value }))}
                                        placeholder="Business or salaried, company, role, how long… a short brief for anyone who picks up this lead"
                                        className="min-h-[64px] w-full rounded-md border border-input bg-transparent p-2 text-sm" />
                                </Field>
                                <Field label="Notes" optional>
                                    <textarea value={form.remarks} onChange={(e) => setForm((p) => ({ ...p, remarks: e.target.value }))} placeholder="How the lead came in, what was discussed…"
                                        className="min-h-[64px] w-full rounded-md border border-input bg-transparent p-2 text-sm" />
                                </Field>
                                <Field label="First contact date" optional><Input type="date" value={form.last_contact_date_time} onChange={(e) => setForm((p) => ({ ...p, last_contact_date_time: e.target.value }))} /></Field>
                            </div>
                        </Section>
                    </div>
                    {addError && <p className="text-sm text-red-600">{addError}</p>}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setShowAdd(false)} disabled={saving}>Cancel</Button>
                        <Button onClick={createLead} disabled={saving || !formValid} className="bg-indigo-600 text-white hover:bg-indigo-500">{saving ? 'Saving…' : 'Add lead'}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Upload result */}
            <Dialog open={uploadResult.open} onOpenChange={(open) => setUploadResult((p) => ({ ...p, open }))}>
                <DialogContent className="max-w-sm" aria-describedby={undefined}>
                    <div className="flex flex-col items-center pb-2 pt-6">
                        <div className={cn('mb-4 flex h-14 w-14 items-center justify-center rounded-full', uploadResult.success ? 'bg-green-100 text-green-600' : 'bg-red-100 text-red-600')}>
                            {uploadResult.success ? <Check size={28} strokeWidth={3} /> : <span className="text-2xl font-bold">!</span>}
                        </div>
                        <DialogTitle className="text-center text-lg font-semibold">{uploadResult.success ? 'Upload successful' : 'Upload failed'}</DialogTitle>
                        {uploadResult.message && <p className="mt-1 text-center text-sm text-muted-foreground">{uploadResult.message}</p>}
                    </div>
                    <DialogFooter className="sm:justify-center"><Button className="w-full sm:w-24" onClick={() => setUploadResult((p) => ({ ...p, open: false }))}>OK</Button></DialogFooter>
                </DialogContent>
            </Dialog>

            <ReminderNumbersDialog open={showReminderNumbers} onOpenChange={setShowReminderNumbers} />
            <WhatsAppIntakeDialog open={showIntake} onOpenChange={setShowIntake} />

            {/* Share my leads */}
            <Dialog open={showShare} onOpenChange={(open) => { if (!shareBusy) setShowShare(open); }}>
                <DialogContent className="max-w-md" aria-describedby={undefined}>
                    <DialogHeader><DialogTitle className="flex items-center gap-2"><Users className="h-4 w-4 text-indigo-500" />Share my leads</DialogTitle></DialogHeader>
                    <p className="-mt-1 text-xs text-muted-foreground">Only you can edit the leads you add or upload. Teammates below can view them and their journey.</p>
                    {shareError && <p className="text-sm text-red-600">{shareError}</p>}
                    <div className="flex items-end gap-2">
                        <div className="flex-1">
                            <label className="mb-1 block text-xs text-muted-foreground">Grant view access to</label>
                            <SingleSelect value={grantee || ''} onValueChange={(v) => setGrantee(v === 'all' ? '' : v)}
                                options={teamUsers.filter((u) => (u.email_id || '').toLowerCase() !== me)
                                    .filter((u) => !grants.some((g) => (g.grantee_email || '').toLowerCase() === (u.email_id || '').toLowerCase()))
                                    .map((u) => ({ value: u.email_id, label: u.handler_name || u.name || u.email_id }))}
                                placeholder="Select team member" className="h-9 w-full" />
                        </div>
                        <Button size="sm" disabled={shareBusy || !grantee} onClick={grant} className="bg-indigo-600 text-white hover:bg-indigo-500">Grant</Button>
                    </div>
                    <div className="max-h-56 space-y-1.5 overflow-y-auto">
                        {grants.length === 0 ? <p className="p-1 text-sm text-muted-foreground">No one else has access yet.</p> : grants.map((g) => (
                            <div key={g.grantee_email} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
                                <div className="min-w-0"><div className="truncate text-sm font-medium">{g.name || g.grantee_email}</div><div className="truncate text-xs text-muted-foreground">{g.grantee_email}</div></div>
                                <button onClick={() => revoke(g.grantee_email)} disabled={shareBusy} className="shrink-0 text-xs text-slate-400 hover:text-red-500">Remove</button>
                            </div>
                        ))}
                    </div>
                </DialogContent>
            </Dialog>

            <ConfirmModal isOpen={!!toDelete} onClose={() => setToDelete(null)} onConfirm={confirmDelete} loading={deleting}
                title={toDelete === 'bulk' ? 'Delete selected leads' : 'Delete lead'}
                description={toDelete === 'bulk' ? <>Delete <b>{selectedIds.length}</b> selected leads and their journeys? This is permanent.</> : <>Delete <b>"{toDelete?.name}"</b> and its journey? This is permanent.</>} />

            <ConfirmModal isOpen={!!closing} onClose={() => { setClosing(null); setCloseExtra(null); }} onConfirm={confirmClose} loading={closeBusy}
                variant={CLOSE_ACTIONS[closing?.decision]?.variant || 'default'}
                confirmText={CLOSE_ACTIONS[closing?.decision]?.confirmText}
                title={CLOSE_ACTIONS[closing?.decision]?.title}
                confirmDisabled={(closing?.decision === 'transfer_aif' && !aifPick?.ready)
                    || ((closing?.decision === 'confirm' || closing?.decision === 'not_interested') && closeExtra && !closeExtra.ready)}
                description={<><b>{closing?.client?.name}</b> {CLOSE_ACTIONS[closing?.decision]?.body}
                    {closing?.decision === 'transfer_aif' && <AifRecipients onChange={setAifPick} />}
                    {(closing?.decision === 'confirm' || closing?.decision === 'not_interested') && (
                        <CloseDetails key={`${closing.client?.id}-${closing.decision}`} decision={closing.decision} onChange={setCloseExtra} />
                    )}</>} />
        </div>
    );
}
