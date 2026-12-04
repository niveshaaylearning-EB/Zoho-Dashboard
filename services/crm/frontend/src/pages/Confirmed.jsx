import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Download, Search } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import { rowClickOpens } from '../components/ProspectiveClientTable';
import { CategoryChip, EmptyState, TABLE, TempBadge, TypeChip, fmtDate, fmtDateTime, fmtPhone, place } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { MultiSelect } from '../components/ui/multi-select';
import { Pagination } from '../components/ui/pagination';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import { currentUser, exportProspects, getProspectiveClients, getProspectiveHandlers, isAdmin as isAdminUser } from '../services/api';

const PAGE_SIZE = 20;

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

    const baseParams = useCallback(() => {
        const params = { status: 'Subscribed', sort_by: 'confirmed_at', sort_order: 'desc' };
        if (search) params.search = search;
        if (handler.length) params.handler = handler.join(',');
        return params;
    }, [search, handler]);

    const load = useCallback(async (p = page) => {
        setLoading(true);
        try {
            const res = await getProspectiveClients({ ...baseParams(), page: p, limit: PAGE_SIZE });
            setRows(res.data.clients || []); setTotal(res.data.total || 0); setTotalPages(res.data.totalPages || 0);
        } catch (e) { console.error(e); }
        finally { setLoading(false); }
    }, [page, baseParams]);

    useEffect(() => { setPage(1); load(1); }, [search, handler]); // eslint-disable-line react-hooks/exhaustive-deps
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
                    <table className="w-full min-w-[760px] text-left text-[13px]">
                        <colgroup><col /><col className="w-[160px]" /><col className="w-[200px]" /><col className="w-[150px]" /><col className="w-[300px]" /></colgroup>
                        <thead className={TABLE.head}>
                            <tr>{['Lead', 'Handled by', 'Confirmed on', 'Expected investment', 'Note'].map((h) => <th key={h} className={TABLE.th}>{h}</th>)}</tr>
                        </thead>
                        <tbody>
                            {loading && rows.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                                <tr key={i} className={TABLE.row}>{Array.from({ length: 5 }).map((__, j) => <td key={j} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                            )) : rows.length === 0 ? (
                                <tr><td colSpan={5}><EmptyState Icon={BadgeCheck} title="No confirmed leads yet">Press Confirm on a lead (on Leads, or inside the lead) once they subscribe; it is listed here.</EmptyState></td></tr>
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

            {openClient && <ProspectiveJourneyModal client={openClient} currentUser={user} onClose={() => setOpenClient(null)} onChanged={() => load()} />}
        </div>
    );
}
