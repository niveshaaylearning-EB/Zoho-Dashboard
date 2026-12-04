import React, { useCallback, useEffect, useState } from 'react';
import { Download, RotateCcw, Search, UserX } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import { rowClickOpens } from '../components/ProspectiveClientTable';
import ConfirmModal from '../components/ConfirmModal';
import { CategoryChip, EmptyState, TABLE, TempBadge, TypeChip, fmtDateTime, fmtPhone, place } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { MultiSelect } from '../components/ui/multi-select';
import { Pagination } from '../components/ui/pagination';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import { currentUser, exportProspects, getProspectiveClients, getProspectiveHandlers, isAdmin as isAdminUser, reviveProspectiveClient } from '../services/api';

const PAGE_SIZE = 20;

// Leads marked Not Interested. Nothing is ever deleted here: a lead that comes back months later is
// revived from this page (or from its row on Leads) and goes straight back into the open list.
export default function NotInterested() {
    useTitle('Not Interested');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const me = (user?.email_id || '').toLowerCase();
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
    const [reviving, setReviving] = useState(null);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);

    const baseParams = useCallback(() => {
        const params = { status: 'Not Interested', sort_by: 'last_contact_date_time', sort_order: 'desc' };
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

    const canEdit = (c) => isAdmin || (c.owner_email || '').toLowerCase() === me;

    const revive = async () => {
        if (!reviving) return;
        setBusy(true);
        try {
            await reviveProspectiveClient(reviving.id, note.trim() || undefined);
            toast.success(`${reviving.name} is open again. Find it on the Leads page and book the next follow-up.`, 8000);
            setReviving(null); setNote(''); load();
        } catch (e) { toast.error('Failed to revive: ' + (e?.response?.data?.detail || e.message)); }
        finally { setBusy(false); }
    };

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportProspects(baseParams())}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    return (
        <div className="space-y-4">
            <div>
                <h2 className="font-heading text-2xl font-bold tracking-tight">Not Interested</h2>
                <p className="mt-0.5 text-sm text-slate-500">Leads that said no. Nothing is deleted: when someone comes back, revive the lead and its whole history comes with it.</p>
            </div>

            <div className="flex min-h-[55vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-slate-800">
                    <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input placeholder="Search name, phone, e-mail, notes…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
                    </div>
                    <MultiSelect options={handlers.map((h) => ({ label: h, value: h }))} selected={handler} onChange={setHandler} placeholder="Handled by" className="h-9 w-48" />
                    <span className="ml-auto text-xs text-muted-foreground">{total} lead{total === 1 ? '' : 's'}</span>
                    {isAdmin && (
                        <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || !total} className="h-9" title="Download this list as Excel">
                            <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                        </Button>
                    )}
                </div>
                <div className={TABLE.wrap}>
                    <table className="w-full min-w-[760px] text-left text-[13px]">
                        <colgroup><col /><col className="w-[160px]" /><col className="w-[220px]" /><col className="w-[320px]" /><col className="w-[110px]" /></colgroup>
                        <thead className={TABLE.head}>
                            <tr>
                                {['Lead', 'Handled by', 'Marked not interested', 'Reason / last note'].map((h) => <th key={h} className={TABLE.th}>{h}</th>)}
                                <th className={TABLE.th}><span className="sr-only">Actions</span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading && rows.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                                <tr key={i} className={TABLE.row}>{Array.from({ length: 5 }).map((__, j) => <td key={j} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                            )) : rows.length === 0 ? (
                                <tr><td colSpan={5}><EmptyState Icon={UserX} title="No leads marked not interested">Leads marked not interested on the Leads page land here and can be revived any time.</EmptyState></td></tr>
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
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{fmtDateTime(c.last_entry_at)}{c.last_entry_by && <div className="text-[11px] text-slate-400">by {c.last_entry_by}</div>}</td>
                                    <td className={cn(TABLE.td, 'max-w-[320px] truncate text-slate-500 dark:text-slate-400')} title={c.last_note || ''}>{c.last_note || '—'}</td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-right')}>
                                        {canEdit(c) ? (
                                            <Button size="sm" onClick={() => { setReviving(c); setNote(''); }}
                                                className="h-7 rounded-md bg-teal-50 px-2 text-[11px] font-medium text-teal-700 ring-1 ring-inset ring-teal-600/15 hover:bg-teal-100 dark:bg-teal-900/20 dark:text-teal-300 dark:ring-teal-500/20">
                                                <RotateCcw className="mr-1 h-3.5 w-3.5" />Revive
                                            </Button>
                                        ) : <span className="text-[11px] text-slate-400">View only</span>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <Pagination className="shrink-0 border-t border-slate-200 dark:border-slate-800" currentPage={page} totalPages={totalPages} totalItems={total} itemsPerPage={PAGE_SIZE}
                    onPageChange={(p) => { if (p >= 1 && p <= totalPages) { if (p === 1) load(1); setPage(p); } }} />
            </div>

            {openClient && <ProspectiveJourneyModal client={openClient} currentUser={user} onClose={() => setOpenClient(null)} onChanged={() => load()} />}

            <ConfirmModal isOpen={!!reviving} onClose={() => { if (!busy) setReviving(null); }} onConfirm={revive} loading={busy} variant="default" confirmText="Revive lead"
                title="Revive this lead?"
                description={<div className="space-y-2">
                    <div><b>{reviving?.name}</b> comes back as an open lead with a "Revived" entry in its journey. Its history stays intact.</div>
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why now? (optional) e.g. called back after 6 months, wants to invest in Cat III"
                        className="min-h-[60px] w-full rounded-md border border-slate-300 bg-transparent p-2 text-sm font-normal text-slate-700 dark:border-slate-700 dark:text-slate-200" />
                </div>} />
        </div>
    );
}
