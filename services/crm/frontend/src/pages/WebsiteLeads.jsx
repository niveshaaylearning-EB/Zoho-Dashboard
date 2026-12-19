import React, { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, BarChart3, Clock, Download, Eye, FileUp, Globe, Hourglass, Inbox, ListChecks, Mail, Phone, RefreshCw, RotateCcw, Search, Target, UserPlus, Users, XCircle } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import WebsiteImport from '../components/WebsiteImport';
import { EmptyState, SegmentedTabs, TABLE, fmtDateTime, fmtPhone } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Pagination } from '../components/ui/pagination';
import { SingleSelect } from '../components/ui/single-select';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import {
    assignWebsiteLead, currentUser, exportWebsiteLeads, getTeamUsers, getWebsiteLead, getWebsiteLeadForms, getWebsiteLeads,
    getWebsiteLeadsAnalytics, getWebsiteLeadsCounts, getWebsiteLeadsSummary, ignoreWebsiteLead, isAdmin as isAdminUser, restoreWebsiteLead,
} from '../services/api';

const PAGE_SIZE = 20;
const PALETTE = ['#AC4D3B', '#014CAE', '#456233', '#CF9A2E', '#6F8A3F', '#8C6410', '#8B7C5A'];
const STATUS_LABEL = { new: 'New', assigned: 'Assigned', merged: 'Added to lead', ignored: 'Ignored' };
const STATUS_TONE = {
    new: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
    assigned: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
    merged: 'bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
    ignored: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
};
const host = (u) => { try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return u; } };
const sourceOf = (r) => r.utm_source ? [r.utm_source, r.utm_medium].filter(Boolean).join(' / ') : r.referrer ? host(r.referrer) : '';

// Submissions from the website's Zoho Forms, as they arrive. The admin turns each into an RM's lead
// (or adds it to the lead we already have, or ignores spam); the Analytics tab tracks every form.
export default function WebsiteLeads() {
    useTitle('Website Leads');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const [tab, setTab] = useState('list');
    const [summary, setSummary] = useState(null);
    const [importOpen, setImportOpen] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);   // bumped after an import: the list reloads

    useEffect(() => { getWebsiteLeadsSummary().then((r) => setSummary(r.data)).catch(() => {}); }, [tab]);

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-[280px] flex-1">
                    <h2 className="font-heading text-2xl font-bold tracking-tight">Website Leads</h2>
                    <p className="mt-0.5 text-sm text-slate-500">
                        Enquiries from the website's forms, the moment they are submitted.{' '}
                        {isAdmin ? 'Assign each to an RM and it becomes their lead, with every answer in its journey.'
                            : 'The ones assigned to you are listed here and on your Leads page.'}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    {isAdmin && (
                        <Button variant="outline" size="sm" onClick={() => setImportOpen(true)} className="h-9" title="Import past entries from a Zoho Forms export">
                            <FileUp className="mr-1 h-4 w-4" />Import past entries
                        </Button>
                    )}
                    <SegmentedTabs value={tab} onChange={setTab} options={[
                        { value: 'list', label: `Submissions${summary?.new ? ` (${summary.new} new)` : ''}`, Icon: ListChecks },
                        { value: 'analytics', label: 'Analytics', Icon: BarChart3 },
                    ]} />
                </div>
            </div>
            {isAdmin && <WebsiteImport open={importOpen} onClose={() => setImportOpen(false)}
                onDone={() => { setReloadKey((k) => k + 1); getWebsiteLeadsSummary().then((r) => setSummary(r.data)).catch(() => {}); }} />}
            {isAdmin && summary && !summary.enabled && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>The Zoho Forms webhook is not switched on yet, so no submissions arrive. On the server set CRM_ENV_ZOHO_FORMS_WEBHOOK_SECRET (32+ characters) and use the same secret in each form's webhook.</span>
                </div>
            )}
            {tab === 'list' ? <Submissions isAdmin={isAdmin} user={user} reloadKey={reloadKey} /> : <WebAnalytics key={reloadKey} />}
        </div>
    );
}

function Submissions({ isAdmin, user, reloadKey }) {
    const toast = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState('all');   // everything: a lead given to an RM stays in view (new ones first)
    const [counts, setCounts] = useState(null);
    const [form, setForm] = useState('');
    const [forms, setForms] = useState([]);
    const [search, setSearch] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [openId, setOpenId] = useState(null);
    const [openClient, setOpenClient] = useState(null);
    const [exporting, setExporting] = useState(false);

    const params = useCallback(() => ({
        status: status === 'all' ? undefined : status, form_id: form || undefined, search: search || undefined,
        date_from: from || undefined, date_to: to || undefined,
    }), [status, form, search, from, to]);

    const load = useCallback(async (p = page) => {
        setLoading(true);
        try {
            const res = await getWebsiteLeads({ ...params(), page: p, limit: PAGE_SIZE });
            setRows(res.data.rows || []); setTotal(res.data.total || 0); setTotalPages(res.data.totalPages || 0);
        } catch (e) { setRows([]); setTotal(0); setTotalPages(0); toast.error(e?.response?.data?.detail || 'Could not load submissions'); }
        finally { setLoading(false); }
    }, [page, params]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { setPage(1); load(1); }, [status, form, search, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (page > 1) load(page); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { getWebsiteLeadForms().then((r) => setForms(r.data?.forms || [])).catch(() => {}); }, []);
    const loadCounts = useCallback(() => { getWebsiteLeadsCounts(form).then((r) => setCounts(r.data)).catch(() => {}); }, [form]);
    useEffect(() => { loadCounts(); }, [loadCounts]);

    const refresh = () => { load(); loadCounts(); window.dispatchEvent(new Event('crm:refresh')); };
    useEffect(() => {   // after an import
        if (!reloadKey) return;
        refresh(); getWebsiteLeadForms().then((r) => setForms(r.data?.forms || [])).catch(() => {});
    }, [reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
    const n = (k) => (counts ? ` (${counts[k]})` : '');

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportWebsiteLeads(params())}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    const quick = async (r, action) => {
        try {
            await (action === 'ignore' ? ignoreWebsiteLead(r.id) : restoreWebsiteLead(r.id));
            toast.success(action === 'ignore' ? `${r.name || 'Submission'} ignored.` : `${r.name || 'Submission'} is back under New.`);
            refresh();
        } catch (e) { toast.error(e?.response?.data?.detail || 'Failed'); }
    };

    return (
        <div className="space-y-4">
        <CountTiles counts={counts} isAdmin={isAdmin} status={status} onPick={setStatus} />
        <div className="flex min-h-[55vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-slate-800">
                <div className="relative min-w-[150px] flex-1 sm:max-w-[190px]">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input placeholder="Search…" title="Search name, e-mail, phone or any answer" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
                </div>
                <SegmentedTabs value={status} onChange={setStatus} options={[
                    { value: 'all', label: `All${n('total')}` },
                    ...(isAdmin ? [{ value: 'new', label: `New${n('new')}` }] : []),
                    { value: 'assigned', label: `Assigned${n('assigned')}` }, { value: 'merged', label: `Added to lead${n('merged')}` },
                    ...(isAdmin ? [{ value: 'ignored', label: `Ignored${n('ignored')}` }] : []),
                ]} />
                <SingleSelect value={form} onValueChange={(v) => setForm(v === 'all' ? '' : v)} placeholder="All forms" className="h-9 w-40"
                    popoverClassName="w-[260px]" options={forms.map((f) => ({ value: f.form_id, label: `${f.form_name} (${f.count})` }))} />
                <div className="flex items-center gap-1 text-xs text-slate-500">
                    <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-[128px]" title="Received from" />
                    <span>to</span>
                    <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-[128px]" title="Received until" />
                </div>
                <span className="ml-auto text-xs text-muted-foreground">{total} submission{total === 1 ? '' : 's'}</span>
                {isAdmin && (
                    <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || !total} className="h-9" title="Download this list as Excel">
                        <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                    </Button>
                )}
                <Button variant="outline" size="sm" onClick={refresh} className="h-9" title="Reload"><RefreshCw className="h-4 w-4" /></Button>
            </div>
            <div className={TABLE.wrap}>
                <table className="w-full min-w-[900px] text-left text-[13px]">
                    <thead className={TABLE.head}>
                        <tr>{['Visitor', 'Form', 'Received', 'Came from', 'Status'].map((h) => <th key={h} className={TABLE.th}>{h}</th>)}<th className={TABLE.th}><span className="sr-only">Actions</span></th></tr>
                    </thead>
                    <tbody>
                        {loading && rows.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                            <tr key={i} className={TABLE.row}>{Array.from({ length: 6 }).map((__, j) => <td key={j} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                        )) : rows.length === 0 ? (
                            <tr><td colSpan={6}><EmptyState Icon={Globe} title="No submissions here">
                                {status === 'new' ? 'New enquiries from the website forms appear here as soon as they are submitted.' : 'Nothing matches these filters.'}
                            </EmptyState></td></tr>
                        ) : rows.map((r) => (
                            <tr key={r.id} className={cn(TABLE.row, 'cursor-pointer', r.status === 'new' && 'bg-amber-50/40 dark:bg-amber-900/10')} onClick={() => setOpenId(r.id)}>
                                <td className={TABLE.td}>
                                    <div className="font-medium text-slate-800 dark:text-slate-100">{r.name || <span className="text-slate-400">No name given</span>}</div>
                                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                                        {r.mobile && <span className="tabular-nums">{fmtPhone(r.mobile)}</span>}
                                        {r.email && <><span className="text-slate-300 dark:text-slate-600">·</span><span>{r.email}</span></>}
                                        {r.company && <><span className="text-slate-300 dark:text-slate-600">·</span><span>{r.company}</span></>}
                                    </div>
                                    {r.match_client_id && r.status === 'new' && (
                                        <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">Already in the CRM as {r.match_name}{r.match_handled_by ? ` (handled by ${r.match_handled_by})` : ''}</div>
                                    )}
                                </td>
                                <td className={cn(TABLE.td, 'max-w-[200px] truncate text-slate-600 dark:text-slate-300')} title={r.form_name}>{r.form_name}</td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{fmtDateTime(r.received_at)}</td>
                                <td className={cn(TABLE.td, 'max-w-[180px] truncate text-slate-500')} title={[r.utm_campaign, r.referrer].filter(Boolean).join(' · ')}>{sourceOf(r) || '—'}</td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap')}>
                                    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS_TONE[r.status])}>{STATUS_LABEL[r.status] || r.status}</span>
                                    {r.handled_by && <div className="mt-0.5 text-[11px] text-slate-500">{r.handled_by}{r.lead_status ? ` · ${r.lead_status === 'Subscribed' ? 'Confirmed' : r.lead_status}` : ''}</div>}
                                </td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap text-right')} onClick={(e) => e.stopPropagation()}>
                                    <Button size="sm" variant={isAdmin && r.status === 'new' ? 'default' : 'outline'} className="h-7 px-2 text-[11px]" onClick={() => setOpenId(r.id)}>
                                        {isAdmin && r.status === 'new' ? <><UserPlus className="mr-1 h-3.5 w-3.5" />Assign</> : <><Eye className="mr-1 h-3.5 w-3.5" />View</>}
                                    </Button>
                                    {isAdmin && r.status === 'new' && <Button size="sm" variant="ghost" className="ml-1 h-7 px-2 text-[11px] text-slate-500" onClick={() => quick(r, 'ignore')} title="Spam or a test"><XCircle className="h-3.5 w-3.5" /></Button>}
                                    {isAdmin && r.status === 'ignored' && <Button size="sm" variant="ghost" className="ml-1 h-7 px-2 text-[11px]" onClick={() => quick(r, 'restore')}><RotateCcw className="mr-1 h-3.5 w-3.5" />Restore</Button>}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <Pagination className="shrink-0 border-t border-slate-200 dark:border-slate-800" currentPage={page} totalPages={totalPages} totalItems={total} itemsPerPage={PAGE_SIZE}
                onPageChange={(p) => { if (p >= 1 && p <= totalPages) { if (p === 1) load(1); setPage(p); } }} />

            {openId && <SubmissionDialog id={openId} isAdmin={isAdmin} onClose={() => setOpenId(null)} onChanged={refresh}
                onOpenLead={(c) => { setOpenId(null); setOpenClient(c); }} />}
            {openClient && <ProspectiveJourneyModal client={openClient} currentUser={user} onClose={() => setOpenClient(null)} onChanged={() => { load(); loadCounts(); }} />}
        </div>
        </div>
    );
}

// All-time totals above the list; a tile with a list filter behind it sets that filter when clicked.
function CountTiles({ counts: c, isAdmin, status, onPick }) {
    if (!c) return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[88px] rounded-xl" />)}</div>;
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const tiles = [
        { key: 'all', Icon: Inbox, label: isAdmin ? 'All website leads' : 'Your website leads', value: c.total,
            sub: `${c.this_month} this month · ${c.today} today` },
        isAdmin && { key: 'new', Icon: Hourglass, label: 'Waiting for an RM', value: c.new, sub: c.new ? 'Assign them from the list below' : 'All handed out', warn: c.new > 0 },
        { key: c.merged ? null : 'assigned', Icon: UserPlus, label: 'With RMs', value: c.with_rm, sub: `${c.assigned} assigned · ${c.merged} added to existing leads` },
        { key: null, Icon: Clock, label: 'Being followed up', value: c.in_progress, sub: `${c.not_interested} not interested · ${c.transferred_aif} to AIF` },
        { key: null, Icon: Target, label: 'Confirmed', value: c.confirmed, sub: `${pct(c.confirmed, c.with_rm)}% of the leads with RMs` },
    ].filter(Boolean);
    return (
        <div className={cn('grid gap-3 sm:grid-cols-2', tiles.length === 5 ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
            {tiles.map((t) => {
                const active = t.key && status === t.key;
                const body = (
                    <>
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400"><span>{t.label}</span><t.Icon className={cn('h-4 w-4', t.warn ? 'text-amber-500' : 'text-indigo-500')} /></div>
                        <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{t.value}</div>
                        <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400" title={t.sub}>{t.sub}</div>
                    </>
                );
                const cls = cn('rounded-xl border bg-white p-4 text-left shadow-soft dark:bg-slate-900',
                    active ? 'border-indigo-400 ring-2 ring-indigo-500/20 dark:border-indigo-500' : 'border-slate-200 dark:border-slate-800',
                    t.warn && !active && 'border-amber-300 dark:border-amber-800');
                return t.key
                    ? <button key={t.label} type="button" onClick={() => onPick(t.key)} className={cn(cls, 'transition-colors hover:border-indigo-300')} title="Show these in the list">{body}</button>
                    : <div key={t.label} className={cls}>{body}</div>;
            })}
        </div>
    );
}

function SubmissionDialog({ id, isAdmin, onClose, onChanged, onOpenLead }) {
    const toast = useToast();
    const [d, setD] = useState(null);
    const [team, setTeam] = useState([]);
    const [rm, setRm] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        getWebsiteLead(id).then((r) => { setD(r.data); setRm(r.data.assigned_to || ''); }).catch((e) => { toast.error(e?.response?.data?.detail || 'Could not open it'); onClose(); });
        if (isAdmin) getTeamUsers().then((r) => setTeam((r.data?.users || []).filter((u) => u.portal_access))).catch(() => {});
    }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

    const act = async (fn, done) => {
        setBusy(true);
        try { const r = await fn(); toast.success(done(r)); onChanged(); onClose(); }
        catch (e) { toast.error(e?.response?.data?.detail || 'Failed'); }
        finally { setBusy(false); }
    };

    const tracking = d ? [['UTM source', d.utm_source], ['UTM medium', d.utm_medium], ['UTM campaign', d.utm_campaign], ['UTM term', d.utm_term],
        ['UTM content', d.utm_content], ['Referrer', d.referrer], ['Page', d.page_url]].filter(([, v]) => v) : [];

    return (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" aria-describedby={undefined}>
                <DialogHeader><DialogTitle className="flex items-center gap-2"><Globe className="h-4 w-4 text-indigo-500" />{d ? (d.name || 'Website submission') : 'Loading…'}</DialogTitle></DialogHeader>
                {!d ? <Skeleton className="h-40 w-full" /> : (
                    <div className="space-y-4 text-sm">
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                            <span><b className="text-slate-700 dark:text-slate-200">{d.form_name}</b></span>
                            <span>Received {fmtDateTime(d.received_at)}</span>
                            {d.submitted_at && <span>Submitted {fmtDateTime(d.submitted_at)}</span>}
                            <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS_TONE[d.status])}>{STATUS_LABEL[d.status]}</span>
                        </div>
                        <div className="flex flex-wrap gap-3 text-[13px]">
                            {d.mobile && <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5 text-slate-400" />{fmtPhone(d.mobile)}</span>}
                            {d.email && <span className="inline-flex items-center gap-1"><Mail className="h-3.5 w-3.5 text-slate-400" />{d.email}</span>}
                            {d.company && <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5 text-slate-400" />{d.company}</span>}
                        </div>
                        <div>
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">Every answer</div>
                            <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                                {Object.entries(d.fields || {}).map(([k, v]) => (
                                    <div key={k} className="grid grid-cols-3 gap-2 px-3 py-1.5"><dt className="text-slate-500">{k}</dt><dd className="col-span-2 whitespace-pre-wrap break-words">{v}</dd></div>
                                ))}
                            </dl>
                        </div>
                        {tracking.length > 0 && (
                            <div>
                                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">Tracking</div>
                                <dl className="grid grid-cols-3 gap-x-2 gap-y-1 text-[13px]">{tracking.map(([k, v]) => <React.Fragment key={k}><dt className="text-slate-500">{k}</dt><dd className="col-span-2 break-all">{v}</dd></React.Fragment>)}</dl>
                            </div>
                        )}
                        {d.client_id && (
                            <div className="rounded-lg bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200">
                                {d.status === 'merged' ? 'Added to an existing lead' : `Lead of ${d.handled_by || 'an RM'}`}{d.lead_status ? ` · ${d.lead_status === 'Subscribed' ? 'Confirmed' : d.lead_status}` : ''}.{' '}
                                <button className="font-medium underline" onClick={() => onOpenLead({ id: d.client_id, name: d.name })}>Open the lead</button>
                            </div>
                        )}
                        {isAdmin && d.status !== 'merged' && (
                            <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                                {d.match_client_id && d.status === 'new' && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-2 py-1.5 text-[13px] text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                                        <span>Same phone / e-mail as <b>{d.match_name}</b>{d.match_handled_by ? ` (${d.match_handled_by})` : ''}.</span>
                                        <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy}
                                            onClick={() => act(() => assignWebsiteLead(d.id, { add_to_existing: true }), () => 'Added to the existing lead.')}>Add to that lead</Button>
                                    </div>
                                )}
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[13px] text-slate-600 dark:text-slate-300">{d.status === 'assigned' ? 'Reassign to' : 'Assign to'}</span>
                                    <SingleSelect value={rm} onValueChange={(v) => setRm(v === 'all' ? '' : v)} placeholder="Choose an RM" className="h-9 w-56"
                                        popoverClassName="w-[260px]" options={team.map((u) => ({ value: u.email_id, label: u.handler_name || u.name || u.email_id }))} />
                                    <Button size="sm" className="h-9" disabled={busy || !rm}
                                        onClick={() => act(() => assignWebsiteLead(d.id, { email: rm }), (r) => `${r.data.message}. It is on their Leads page.`)}>
                                        <UserPlus className="mr-1 h-4 w-4" />{d.status === 'assigned' ? 'Reassign' : 'Assign'}
                                    </Button>
                                    {d.status === 'new' && <Button size="sm" variant="ghost" className="ml-auto h-9 text-slate-500" disabled={busy}
                                        onClick={() => act(() => ignoreWebsiteLead(d.id), () => 'Ignored.')}><XCircle className="mr-1 h-4 w-4" />Ignore (spam / test)</Button>}
                                </div>
                            </div>
                        )}
                        <div className="text-[11px] text-slate-400">Form id {d.form_id} · submission {d.submission_id}</div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

// ----------------------------------------------------------------------------- analytics
const Tile = (props) => {
    const Icon = props.icon;
    const { label, value, sub } = props;
    return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-soft dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400"><span>{label}</span><Icon className="h-4 w-4 text-indigo-500" /></div>
        <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
        {sub && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
    </div>
    );
};

const Panel = ({ title, children, className }) => (
    <div className={cn('rounded-xl border border-slate-200 bg-white p-4 shadow-soft dark:border-slate-800 dark:bg-slate-900', className)}>
        <div className="mb-3 text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</div>
        {children}
    </div>
);

const Bars = ({ items, extra }) => {
    const max = Math.max(1, ...items.map((i) => i.count));
    return (
        <div className="space-y-1.5">
            {items.map((i, idx) => (
                <div key={i.label} className="flex items-center gap-2 text-xs">
                    <span className="w-32 truncate text-slate-600 dark:text-slate-300" title={i.label}>{i.label}</span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full" style={{ width: `${(i.count / max) * 100}%`, background: PALETTE[idx % PALETTE.length] }} /></div>
                    <span className="w-8 text-right font-medium">{i.count}</span>
                    {extra && <span className="w-16 text-right text-[11px] text-slate-400">{extra(i)}</span>}
                </div>
            ))}
            {items.length === 0 && <p className="text-xs text-muted-foreground">No data yet.</p>}
        </div>
    );
};

function WebAnalytics() {
    const [days, setDays] = useState(30);
    const [data, setData] = useState(null);
    const [err, setErr] = useState('');

    useEffect(() => {
        setData(null); setErr('');
        getWebsiteLeadsAnalytics(days).then((r) => setData(r.data)).catch((e) => setErr(e?.response?.data?.detail || 'Could not load analytics.'));
    }, [days]);

    const t = data?.totals;
    const conf = (i) => (i.confirmed ? `${i.confirmed} confirmed` : '');
    const hours = (h) => (h === null || h === undefined ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`);

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-slate-500">{data ? `${data.from} to ${data.to}` : ' '}</p>
                <SegmentedTabs value={days} onChange={setDays} options={[7, 30, 90, 365].map((d) => ({ value: d, label: d === 365 ? '1 year' : `${d} days` }))} />
            </div>
            {err && <p className="rounded-md bg-red-50 p-2 text-sm text-red-600">{err}</p>}
            {!data ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div> : (
                <>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Tile icon={Inbox} label="Submissions" value={t.submissions} sub={`${t.forms} form${t.forms === 1 ? '' : 's'} · ${t.new} waiting · ${t.ignored} ignored`} />
                        <Tile icon={UserPlus} label="Became leads" value={t.became_leads} sub={`${t.lead_rate_pct}% of submissions · ${t.merged} added to existing leads`} />
                        <Tile icon={Target} label="Confirmed" value={t.confirmed} sub={`${t.conversion_pct}% of the leads they became`} />
                        <Tile icon={Clock} label="Average time to assign" value={hours(t.avg_hours_to_assign)} sub={`${t.with_mobile_pct}% left a phone · ${t.with_email_pct}% an e-mail · ${t.already_known} already known`} />
                    </div>
                    <Panel title={data.grain === 'day' ? 'Submissions per day' : 'Submissions per month'}>
                        <div className="h-60">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={data.series} margin={{ top: 5, right: 10, left: -12, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#E2D5B2" vertical={false} />
                                    <XAxis dataKey="label" tick={{ fontSize: 10 }} interval={data.series.length > 31 ? Math.ceil(data.series.length / 15) : data.series.length > 14 ? 1 : 0} />
                                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={40} />
                                    <Tooltip formatter={(v, n) => [v, n === 'submissions' ? 'Submissions' : 'Became leads']} />
                                    <Legend formatter={(v) => (v === 'submissions' ? 'Submissions' : 'Became leads')} wrapperStyle={{ fontSize: 12 }} />
                                    <Bar dataKey="submissions" fill="#AC4D3B" radius={[3, 3, 0, 0]} />
                                    <Bar dataKey="leads" fill="#456233" radius={[3, 3, 0, 0]} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </Panel>
                    <Panel title="By form">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                                <th className="py-1.5">Form</th><th className="py-1.5 text-right">Submissions</th><th className="py-1.5 text-right">Waiting</th>
                                <th className="py-1.5 text-right">Became leads</th><th className="py-1.5 text-right">Confirmed</th><th className="py-1.5 text-right">Ignored</th><th className="py-1.5 text-right">Lead rate</th>
                            </tr></thead>
                            <tbody>
                                {data.forms.map((f) => (
                                    <tr key={f.form_id} className="border-t border-slate-100 dark:border-slate-800">
                                        <td className="py-1.5">{f.form_name}</td><td className="py-1.5 text-right font-medium">{f.submissions}</td><td className="py-1.5 text-right">{f.new}</td>
                                        <td className="py-1.5 text-right">{f.leads}</td><td className="py-1.5 text-right">{f.confirmed}</td><td className="py-1.5 text-right text-slate-400">{f.ignored}</td>
                                        <td className="py-1.5 text-right text-muted-foreground">{f.submissions ? Math.round((f.leads / f.submissions) * 100) : 0}%</td>
                                    </tr>
                                ))}
                                {data.forms.length === 0 && <tr><td colSpan={7} className="py-3 text-center text-xs text-muted-foreground">No submissions in this period.</td></tr>}
                            </tbody>
                        </table>
                    </Panel>
                    <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                        <Panel title="UTM source"><Bars items={data.utm_source} extra={conf} /></Panel>
                        <Panel title="UTM medium"><Bars items={data.utm_medium} extra={conf} /></Panel>
                        <Panel title="UTM campaign"><Bars items={data.utm_campaign} extra={conf} /></Panel>
                        <Panel title="Referring site"><Bars items={data.referrer} extra={conf} /></Panel>
                        <Panel title="Page the form was on"><Bars items={data.page.map((p) => ({ ...p, label: p.label.replace(/^https?:\/\/(www\.)?/, '') }))} extra={conf} /></Panel>
                        <Panel title="What happened to the leads"><Bars items={data.lead_status.map((s) => ({ ...s, label: s.label === 'Subscribed' ? 'Confirmed' : s.label }))} /></Panel>
                        <Panel title="Leads by RM"><Bars items={data.by_rm} extra={conf} /></Panel>
                        <Panel title="Day of the week"><Bars items={data.by_weekday} /></Panel>
                        <Panel title="Hour of the day">
                            <div className="h-40">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={data.by_hour} margin={{ top: 5, right: 5, left: -22, bottom: 0 }}>
                                        <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={2} />
                                        <YAxis tick={{ fontSize: 10 }} allowDecimals={false} width={36} />
                                        <Tooltip formatter={(v) => [v, 'Submissions']} labelFormatter={(l) => `${l}:00`} />
                                        <Bar dataKey="count" fill="#014CAE" radius={[2, 2, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </Panel>
                    </div>
                    <p className="text-[11px] text-muted-foreground">Times are when the CRM received each submission (India time). UTM and referrer appear when the form sends them (add them as fields in the form's webhook).</p>
                </>
            )}
        </div>
    );
}
