import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Download, IndianRupee, Lock, RefreshCw, Search } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import { rowClickOpens } from '../components/ProspectiveClientTable';
import { CategoryChip, EmptyState, SUB_CHECK, SubscriberCheckBadge, TABLE, TempBadge, TypeChip, fmtDate, fmtDateTime, fmtPhone, place } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { MultiSelect } from '../components/ui/multi-select';
import { Pagination } from '../components/ui/pagination';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import { CountUp, useMounted } from '../lib/motion';
import {
    currentUser, exportProspects, getLeadBusiness, getProspectiveClients, getProspectiveHandlers, getSubscriberCheckSummary, isAdmin as isAdminUser, runSubscriberCheck,
} from '../services/api';

// ₹ in Indian grouping; big totals as lakh / crore.
const inr = (v) => `₹${Math.round(v || 0).toLocaleString('en-IN')}`;
const inrShort = (v) => {
    const n = Math.round(v || 0);
    if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
    if (n >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
    return inr(n);
};
const PLAN = { '3m': '3 months', '6m': '6 months', '1y': '1 year', '12m': '1 year' };
const planText = (d) => PLAN[String(d || '').toLowerCase()] || d || '';

// Business from confirmed leads — shown to Jay only (the server answers 404 to anyone else).
function BusinessStrip({ biz }) {
    if (!biz) return <Skeleton className="h-28 rounded-2xl" />;
    const t = biz.totals;
    const tiles = t ? [
        { label: 'Business since the leads came in', value: inrShort(t.since_lead), sub: `${t.since_payments} payments`,
          hint: 'What they paid (Payment Amount) on new subscriptions only: baskets whose first paid cycle started on or after the day each lead came in. Renewals of baskets they already had are left out.' },
        { label: 'All-time paid by these clients', value: inrShort(t.business), sub: `list price ${inrShort(t.list_value)}`,
          hint: 'What they paid (Payment Amount) on every paid cycle, including before they became leads; list price = Plan Amount.' },
        { label: 'They pay now', value: inrShort(t.current_price), sub: `list price ${inrShort(t.current_list)}`,
          hint: 'What they paid on the latest paid cycle of each basket they hold now (each at its own plan length).' },
        { label: 'Discount given', value: inrShort(t.discount), sub: `avg ${inr(t.avg_discount)} · ${t.discounted_payments} of ${t.payments} payments (${t.discounted_share_pct}%)`,
          hint: `Offer Discount on their paid cycles: ${t.discount_pct_of_list}% of list price, all time. Since the leads came in: ${inr(t.discount_since_lead)} on ${t.since_discounted_payments} of ${t.since_payments} payments${t.since_discounted_payments ? ` (avg ${inr(t.avg_discount_since_lead)})` : ''}.` },
        { label: 'Found in the file', value: `${t.found} of ${t.confirmed}`, sub: `${t.new_clients} new · ${t.existing_clients} already clients`,
          hint: `${t.new_clients} new client${t.new_clients === 1 ? '' : 's'} · ${t.existing_clients} already subscribed before the lead came in · ${t.active_clients} active now` },
    ] : [];
    return (
        <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-soft dark:border-emerald-900/60 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><IndianRupee className="h-4 w-4 text-emerald-600" />Business from confirmed leads</h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {biz.state === 'error' ? 'Could not load the business figures; try again in a minute.'
                            : biz.state === 'no_file' ? 'No subscriber file has been uploaded in Business analysis yet.'
                            : <>From what they paid (Payment Amount) and the Offer Discount on paid cycles in the Business analysis file{biz.file?.name ? <> ({biz.file.name}{biz.file.uploaded_at && <>, uploaded {fmtDateTime(biz.file.uploaded_at)}</>})</> : null}, matched by mobile number or e-mail.
                                {biz.state === 'working' && <span className="ml-1 text-indigo-600 dark:text-indigo-300">{t ? 'Updating…' : 'Working it out (about 15 seconds)…'}</span>}</>}
                    </p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400" title="Nobody else in the CRM can see these figures">
                    <Lock className="h-3 w-3" />Only you can see this
                </span>
            </div>
            {t ? (
                <div className="stagger mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                    {tiles.map((x) => (
                        <div key={x.label} className="rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-800" title={x.hint}>
                            <div className="text-lg font-semibold leading-tight tracking-tight text-slate-900 tabular-nums dark:text-slate-100">{x.value}</div>
                            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">{x.label}</div>
                            {x.sub && <div className="truncate text-[11px] text-slate-400 dark:text-slate-500">{x.sub}</div>}
                        </div>
                    ))}
                </div>
            ) : biz.state === 'working' ? <Skeleton className="mt-3 h-14 rounded-xl" /> : null}
        </div>
    );
}

function basketsTitle(b) {
    return b.baskets.map((k) => {
        const price = k.price != null
            ? `pays ${inr(k.price)}${k.duration ? ` / ${planText(k.duration)}` : ''} (list ${inr(k.list_price)}${k.last_discount > 0 ? `, ${inr(k.last_discount)} off${k.last_code ? ` with ${k.last_code}` : ''}` : ''})`
            : 'no paid cycle';
        return `${k.name}${k.active ? '' : ' (ended)'}: ${price}`
            + ` · ${k.cycles_paid} paid cycle${k.cycles_paid === 1 ? '' : 's'} · ${inr(k.business)} all-time · ${inr(k.since_lead)} since the lead`
            + (k.discount > 0 ? ` · ${inr(k.discount)} discount on ${k.discounted_payments} payment${k.discounted_payments === 1 ? '' : 's'}` : ' · no discount')
            + (k.first_start ? ` · since ${fmtDate(k.first_start)}` : '');
    }).join('\n');
}

function BusinessCell({ b, working }) {
    if (!b) return <span className="text-xs text-slate-400">{working ? '…' : '—'}</span>;
    if (!b.found) return <span className="text-xs text-slate-400" title="No one with this mobile number or e-mail in the Business analysis file">Not in the file</span>;
    const now = b.baskets.filter((k) => k.active && k.price != null);
    return (
        <div className="leading-tight" title={basketsTitle(b)}>
            <div className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{inr(b.since_lead)}</div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {inr(b.business)} all-time
                {now.length > 0 && <> · now {now.map((k) => `${inr(k.price)}${k.duration ? `/${k.duration}` : ''}`).join(' + ')}</>}
            </div>
            {b.discount > 0 && <div className="text-[11px] text-orange-600 dark:text-orange-400">{inr(b.discount)} discount · {b.discounted_payments} of {b.payments} payments</div>}
            {b.existing_client && b.first_subscribed && <div className="text-[11px] text-amber-600 dark:text-amber-400">Client since {fmtDate(b.first_subscribed)}</div>}
        </div>
    );
}

const PAGE_SIZE = 20;
const CHECK_ORDER = ['subscribed', 'not_active', 'not_found', 'unchecked'];
// Bar colours for the four results (the badges carry an icon and words as well).
const CHECK_BAR = { subscribed: 'bg-emerald-500', not_active: 'bg-amber-400', not_found: 'bg-rose-500', unchecked: 'bg-slate-300 dark:bg-slate-600' };

// Confirmed vs really subscribed: one bar of the four results, and the results as filters for the list.
function SubscriberCheckStrip({ sum, verified, onPick, isAdmin, onRun, running }) {
    const mounted = useMounted();
    if (!sum) return <Skeleton className="h-28 rounded-2xl" />;
    const total = sum.confirmed || 0;
    return (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-soft dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Did they really subscribe?</h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {sum.available
                            ? <>Each confirmed lead is looked up in the subscriber file uploaded in Communication, by mobile number and e-mail: daily, after every new upload, and right after Confirm. An open lead is confirmed automatically only when, on or after the day it came in, the person paid for their first subscription or a new basket (from the Business analysis file); renewals and existing subscriptions don't count.
                                {sum.file_updated_at && <> File updated {fmtDateTime(sum.file_updated_at)}.</>}{sum.last_run_at && <> Last checked {fmtDateTime(sum.last_run_at)}.</>}</>
                            : 'The subscriber file has not been uploaded in Communication yet, so confirmed leads cannot be checked.'}
                    </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                    <div className="text-right">
                        <div className="text-2xl font-semibold leading-none tracking-tight text-emerald-700 dark:text-emerald-300"><CountUp value={sum.verified_pct} />%</div>
                        <div className="mt-1 text-[11px] text-slate-500">really subscribed</div>
                    </div>
                    {isAdmin && (
                        <Button variant="outline" size="sm" onClick={onRun} disabled={running || !sum.available} className="h-9" title="Check every confirmed lead against the subscriber file now">
                            <RefreshCw className={cn('mr-1 h-4 w-4', running && 'animate-spin')} />{running ? 'Checking…' : 'Check now'}
                        </Button>
                    )}
                </div>
            </div>
            {total > 0 && (
                <div className="mt-3 flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="img"
                    aria-label={CHECK_ORDER.map((k) => `${SUB_CHECK[k].label} ${sum[k]}`).join(', ')}>
                    {CHECK_ORDER.filter((k) => sum[k] > 0).map((k, i) => (
                        <span key={k} className={cn('h-full transition-[width] duration-700 ease-out motion-reduce:transition-none', CHECK_BAR[k])}
                            style={{ width: mounted ? `${(sum[k] / total) * 100}%` : '0%', transitionDelay: `${i * 80}ms` }} title={`${SUB_CHECK[k].label}: ${sum[k]}`} />
                    ))}
                </div>
            )}
            <div className="stagger mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                {[{ key: '', label: 'All confirmed', value: total, Icon: BadgeCheck, cls: 'text-slate-600 dark:text-slate-300' },
                  ...CHECK_ORDER.map((k) => ({ key: k, label: SUB_CHECK[k].label, value: sum[k], Icon: SUB_CHECK[k].Icon, bar: CHECK_BAR[k] }))].map((t) => {
                    const active = verified === t.key;
                    return (
                        <button key={t.key || 'all'} type="button" onClick={() => onPick(t.key)}
                            title={t.key ? (active ? 'Click to show all confirmed leads' : `${SUB_CHECK[t.key].hint} Click to list them.`) : 'Show all confirmed leads'}
                            className={cn('flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors',
                                active ? 'border-indigo-300 bg-indigo-50/60 ring-1 ring-indigo-200 dark:border-indigo-700 dark:bg-indigo-900/20 dark:ring-indigo-800'
                                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700')}>
                            <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <t.Icon className="h-4 w-4" />{t.bar && <span className={cn('absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-slate-900', t.bar)} />}
                            </span>
                            <span className="min-w-0">
                                <span className="block text-lg font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100"><CountUp value={t.value} /></span>
                                <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{t.label}</span>
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

// Leads confirmed for onboarding (the Confirm button on Leads or inside a lead). They stay in the
// CRM — nothing is sent to the AIF dashboard — and are listed here, newest confirmation first.
export default function Confirmed() {
    useTitle('Confirmed');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const toast = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState(false);
    const [search, setSearch] = useState('');
    const [handler, setHandler] = useState([]);
    const [handlers, setHandlers] = useState([]);
    const [openClient, setOpenClient] = useState(null);
    const [verified, setVerified] = useState('');
    const [checkSum, setCheckSum] = useState(null);
    const [running, setRunning] = useState(false);
    const showBusiness = !!user?.business_view;
    const [biz, setBiz] = useState(null);
    const [bizTick, setBizTick] = useState(0);

    // Business figures (Jay only): asked again every 4 s while the server is still working them out.
    useEffect(() => {
        if (!showBusiness) return undefined;
        let live = true;
        let timer;
        getLeadBusiness().then((r) => {
            if (!live) return;
            setBiz(r.data);
            if (r.data?.state === 'working') timer = setTimeout(() => setBizTick((n) => n + 1), 4000);
        }).catch(() => { if (live) setBiz({ state: 'error', totals: null }); });
        return () => { live = false; clearTimeout(timer); };
    }, [showBusiness, bizTick]);
    const refreshBusiness = () => { if (showBusiness) setBizTick((n) => n + 1); };

    const baseParams = useCallback(() => {
        const params = { status: 'Subscribed', sort_by: 'confirmed_at', sort_order: 'desc' };
        if (search) params.search = search;
        if (handler.length) params.handler = handler.join(',');
        if (verified) params.verified = verified;
        return params;
    }, [search, handler, verified]);

    const load = useCallback(async (p = page) => {
        setLoading(true);
        try {
            const res = await getProspectiveClients({ ...baseParams(), page: p, limit: PAGE_SIZE });
            setRows(res.data.clients || []); setTotal(res.data.total || 0); setTotalPages(res.data.totalPages || 0);
        } catch (e) { console.error(e); }
        finally { setLoading(false); }
    }, [page, baseParams]);

    useEffect(() => { setPage(1); load(1); }, [search, handler, verified]); // eslint-disable-line react-hooks/exhaustive-deps
    const loadCheck = useCallback(() => { getSubscriberCheckSummary().then((r) => setCheckSum(r.data)).catch(() => setCheckSum(null)); }, []);
    useEffect(() => { loadCheck(); }, [loadCheck]);
    const runCheck = async () => {
        setRunning(true);
        try {
            const r = (await runSubscriberCheck()).data;
            setCheckSum(r.summary);
            const auto = r.result?.auto_confirmed || 0;
            toast.success(`Checked ${r.result?.checked ?? 0} confirmed lead${r.result?.checked === 1 ? '' : 's'}: ${r.summary.subscribed} really subscribed.`
                + (auto ? ` ${auto} open lead${auto === 1 ? ' was' : 's were'} confirmed automatically (subscribed on or after the lead came in).` : ''));
            load(); refreshBusiness();
        } catch (e) { toast.error(e?.response?.data?.detail || 'Could not run the check.'); }
        finally { setRunning(false); }
    };
    useEffect(() => { if (page > 1) load(page); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { getProspectiveHandlers().then((r) => setHandlers(r.data || [])).catch(() => {}); }, []);

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportProspects(baseParams())}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    return (
        <div className="space-y-4">
            <div>
                <h2 className="font-heading text-2xl font-bold tracking-tight">Confirmed</h2>
                <p className="mt-0.5 text-sm text-slate-500">Leads confirmed for onboarding with the Confirm button. They stay here in the CRM with their whole history; open one to see its journey.</p>
            </div>

            <SubscriberCheckStrip sum={checkSum} verified={verified} onPick={(k) => setVerified((v) => (v === k ? '' : k))} isAdmin={isAdmin} onRun={runCheck} running={running} />
            {showBusiness && <BusinessStrip biz={biz} />}

            <div className="flex min-h-[55vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-slate-800">
                    <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input placeholder="Search name, phone, e-mail, notes…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
                    </div>
                    <MultiSelect options={handlers.map((h) => ({ label: h, value: h }))} selected={handler} onChange={setHandler} placeholder="Handled by" className="h-9 w-48" />
                    <span className="ml-auto text-xs text-muted-foreground">{total} confirmed</span>
                    {isAdmin && (
                        <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || !total} className="h-9" title="Download this list as Excel">
                            <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                        </Button>
                    )}
                </div>
                <div className={TABLE.wrap}>
                    <table className={cn('w-full text-left text-[13px]', showBusiness ? 'min-w-[1100px]' : 'min-w-[920px]')}>
                        <colgroup><col /><col className="w-[160px]" /><col className="w-[200px]" /><col className="w-[190px]" />{showBusiness && <col className="w-[200px]" />}<col className="w-[150px]" /><col className="w-[260px]" /></colgroup>
                        <thead className={TABLE.head}>
                            <tr>{['Lead', 'Handled by', 'Confirmed on', 'Subscriber check', ...(showBusiness ? ['Business (paid)'] : []), 'Expected investment', 'Note'].map((h) => (
                                <th key={h} className={TABLE.th} title={h.startsWith('Business') ? 'What they paid on new subscriptions since the lead came in (large), all-time, what they pay now, and the discount given. Only you can see this column.' : undefined}>{h}</th>))}</tr>
                        </thead>
                        <tbody>
                            {loading && rows.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                                <tr key={i} className={TABLE.row}>{Array.from({ length: showBusiness ? 7 : 6 }).map((__, j) => <td key={j} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                            )) : rows.length === 0 ? (
                                <tr><td colSpan={showBusiness ? 7 : 6}><EmptyState Icon={BadgeCheck} title={verified ? 'No confirmed leads here' : 'No confirmed leads yet'}>Press Confirm on a lead (on Leads, or inside the lead) once they subscribe; it is listed here.</EmptyState></td></tr>
                            ) : rows.map((c) => (
                                <tr key={c.id} onClick={(e) => { if (rowClickOpens(e)) setOpenClient(c); }} className={cn('group cursor-pointer', TABLE.row)}>
                                    <td className={TABLE.td}>
                                        <button onClick={() => setOpenClient(c)} className="font-medium text-slate-800 transition-colors hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-300">{c.name}</button>
                                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                                            {c.contact && <span className="tabular-nums">{fmtPhone(c.contact)}</span>}
                                            {place(c) && <><span className="text-slate-300 dark:text-slate-600">·</span><span>{place(c)}</span></>}
                                            <TempBadge value={c.lead_temperature} placeholder="" /><TypeChip value={c.lead_type} /><CategoryChip value={c.category_interest} />
                                        </div>
                                    </td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{c.handled_by || '—'}</td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>
                                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300"><BadgeCheck className="h-3.5 w-3.5" />{fmtDateTime(c.confirmed_at)}</span>
                                        {c.confirmed_by && <div className="text-[11px] text-slate-400">by {c.confirmed_by}</div>}
                                    </td>
                                    <td className={TABLE.td}>
                                        <SubscriberCheckBadge c={c} />
                                        {c.sub_baskets && <div className="mt-0.5 max-w-[180px] truncate text-[11px] text-slate-400" title={c.sub_baskets}>{c.sub_baskets}</div>}
                                    </td>
                                    {showBusiness && <td className={TABLE.td}><BusinessCell b={biz?.leads?.[String(c.id)]} working={biz?.state === 'working'} /></td>}
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{c.expected_investment_date ? fmtDate(c.expected_investment_date) : '—'}</td>
                                    <td className={cn(TABLE.td, 'max-w-[300px] truncate text-slate-500 dark:text-slate-400')} title={c.last_note || ''}>{c.last_note || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <Pagination className="shrink-0 border-t border-slate-200 dark:border-slate-800" currentPage={page} totalPages={totalPages} totalItems={total} itemsPerPage={PAGE_SIZE}
                    onPageChange={(p) => { if (p >= 1 && p <= totalPages) { if (p === 1) load(1); setPage(p); } }} />
            </div>

            {openClient && <ProspectiveJourneyModal client={openClient} currentUser={user} onClose={() => setOpenClient(null)} onChanged={() => { load(); loadCheck(); refreshBusiness(); }} />}
        </div>
    );
}
