import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Inbox, RefreshCw, Search, Send, UserPlus } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import ConfirmModal from '../components/ConfirmModal';
import { EmptyState, SegmentedTabs, TABLE, fmtDateTime, fmtPhone, place } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Pagination } from '../components/ui/pagination';
import { SingleSelect } from '../components/ui/single-select';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import { assignPartnerLead, currentUser, getPartnerConfig, getPartnerReceived, getPartnerTransferred, getTeamUsers, isAdmin as isAdminUser, retryPartnerTransfer } from '../services/api';

const PAGE_SIZE = 20;

// The AIF link: leads the AIF team's CRM sent us (the admin assigns each to an RM) and the leads we
// transferred to it, with whether each one has reached their CRM yet.
export default function FromAif() {
    useTitle('From AIF');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const toast = useToast();
    const [tab, setTab] = useState('received');
    const [config, setConfig] = useState(null);
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [team, setTeam] = useState([]);
    const [assigning, setAssigning] = useState(null);
    const [assignTo, setAssignTo] = useState('');
    const [busy, setBusy] = useState(false);
    const [retrying, setRetrying] = useState(null);
    const [openClient, setOpenClient] = useState(null);

    const loadConfig = useCallback(() => getPartnerConfig().then((r) => setConfig(r.data)).catch(() => {}), []);

    const load = useCallback(async (p = page) => {
        setLoading(true);
        try {
            const fn = tab === 'received' ? getPartnerReceived : getPartnerTransferred;
            const res = await fn({ page: p, limit: PAGE_SIZE, search: search || undefined });
            setRows(res.data.rows || []); setTotal(res.data.total || 0); setTotalPages(res.data.totalPages || 0);
        } catch (e) { setRows([]); setTotal(0); setTotalPages(0); toast.error(e?.response?.data?.detail || 'Could not load the list'); }
        finally { setLoading(false); }
    }, [page, tab, search]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { loadConfig(); }, [loadConfig]);
    useEffect(() => { setPage(1); load(1); }, [tab, search]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (page > 1) load(page); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (!isAdmin) return;
        getTeamUsers().then((r) => setTeam((r.data?.users || []).filter((u) => u.portal_access))).catch(() => setTeam([]));
    }, [isAdmin]);

    const refresh = () => { load(); loadConfig(); window.dispatchEvent(new Event('crm:refresh')); };

    const assign = async () => {
        if (!assigning || !assignTo) return;
        setBusy(true);
        try {
            const res = await assignPartnerLead(assigning.id, assignTo);
            toast.success(`${assigning.name}: ${res.data.message}. It is now on their Leads page.`);
            setAssigning(null); setAssignTo(''); refresh();
        } catch (e) { toast.error(e?.response?.data?.detail || 'Could not assign the lead'); }
        finally { setBusy(false); }
    };

    const retry = async (r) => {
        setRetrying(r.id);
        try {
            const res = await retryPartnerTransfer(r.id);
            if (res.data.sync_status === 'sent') toast.success(`${r.name} reached the ${config?.name || 'AIF'} CRM.`);
            else toast.error(res.data.last_error || 'Still not delivered; it is retried every 5 minutes.');
            refresh();
        } catch (e) { toast.error(e?.response?.data?.detail || 'Retry failed'); }
        finally { setRetrying(null); }
    };

    const partnerName = config?.name || 'Niveshaay AIF';
    const received = tab === 'received';

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 className="font-heading text-2xl font-bold tracking-tight">From AIF</h2>
                    <p className="mt-0.5 text-sm text-slate-500">
                        Leads passed between this CRM and the {partnerName} team's CRM.{' '}
                        {isAdmin ? 'A lead they send arrives here without an owner; assign it to an RM and it moves to their Leads page.'
                            : 'Leads they send are assigned by the admin; the ones given to you are listed here and on your Leads page.'}
                    </p>
                </div>
                <SegmentedTabs value={tab} onChange={setTab} options={[
                    { value: 'received', label: `Received${config?.unassigned ? ` (${config.unassigned} to assign)` : ''}`, Icon: Inbox },
                    { value: 'transferred', label: 'Sent to AIF', Icon: Send },
                ]} />
            </div>

            {isAdmin && config && (!config.connected || !config.inbound_enabled) && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>The link to the {partnerName} CRM is not set up yet, so nothing is exchanged. On the server set CRM_ENV_PARTNER_API_URL
                        (their address) and CRM_ENV_PARTNER_API_KEY (the same secret as on their side). Transfers made meanwhile are sent once it is set up.</span>
                </div>
            )}

            <div className="flex min-h-[55vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-slate-800">
                    <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input placeholder="Search name, phone, e-mail, note…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
                    </div>
                    <span className="ml-auto text-xs text-muted-foreground">{total} lead{total === 1 ? '' : 's'}</span>
                    <Button variant="outline" size="sm" onClick={refresh} className="h-9" title="Reload"><RefreshCw className="h-4 w-4" /></Button>
                </div>
                <div className={TABLE.wrap}>
                    <table className="w-full min-w-[820px] text-left text-[13px]">
                        <thead className={TABLE.head}>
                            <tr>
                                {(received ? ['Lead', 'Received', 'Their note', 'Handled by'] : ['Lead', 'Transferred', 'Note', `Reached ${partnerName}`]).map((h) => <th key={h} className={TABLE.th}>{h}</th>)}
                                <th className={TABLE.th}><span className="sr-only">Actions</span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading && rows.length === 0 ? Array.from({ length: 6 }).map((_, i) => (
                                <tr key={i} className={TABLE.row}>{Array.from({ length: 5 }).map((__, j) => <td key={j} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                            )) : rows.length === 0 ? (
                                <tr><td colSpan={5}>
                                    <EmptyState Icon={received ? Inbox : Send} title={received ? `No leads from ${partnerName} yet` : 'No leads sent to AIF yet'}>
                                        {received ? `When the ${partnerName} team transfers a lead to us, it appears here at once.` : 'Use Transfer to AIF on a lead; it is sent to their CRM straight away.'}
                                    </EmptyState>
                                </td></tr>
                            ) : rows.map((r) => (
                                <tr key={r.id} className={cn(TABLE.row, received && r.unassigned && 'bg-amber-50/40 dark:bg-amber-900/10')}>
                                    <td className={TABLE.td}>
                                        {r.client_id ? (
                                            <button onClick={() => setOpenClient({ id: r.client_id, name: r.name, owner_email: r.owner_email })}
                                                className="font-medium text-slate-800 transition-colors hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-300">{r.name}</button>
                                        ) : <span className="font-medium">{r.name}</span>}
                                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                                            {r.contact && <span className="tabular-nums">{fmtPhone(r.contact)}</span>}
                                            {r.email && <><span className="text-slate-300 dark:text-slate-600">·</span><span>{r.email}</span></>}
                                            {place(r) && <><span className="text-slate-300 dark:text-slate-600">·</span><span>{place(r)}</span></>}
                                        </div>
                                        {received && r.match_client_id && (
                                            <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300" title="Same phone number or e-mail as a lead already in the CRM">
                                                Already in the CRM as {r.match_name}{r.match_handled_by ? ` (handled by ${r.match_handled_by})` : ''}
                                            </div>
                                        )}
                                    </td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>
                                        {fmtDateTime(r.created_at)}
                                        {r.by_name && <div className="text-[11px] text-slate-400">by {r.by_name}</div>}
                                    </td>
                                    <td className={cn(TABLE.td, 'max-w-[300px] truncate text-slate-500 dark:text-slate-400')} title={r.note || ''}>{r.note || '—'}</td>
                                    {received ? (
                                        <td className={cn(TABLE.td, 'whitespace-nowrap')}>
                                            {r.unassigned ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">Not assigned</span>
                                                : <span className="text-slate-600 dark:text-slate-300">{r.handled_by || '—'}</span>}
                                        </td>
                                    ) : (
                                        <td className={cn(TABLE.td, 'whitespace-nowrap')}><SyncStatus r={r} /></td>
                                    )}
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-right')}>
                                        {received && isAdmin && (
                                            <Button size="sm" variant={r.unassigned ? 'default' : 'outline'} className="h-7 px-2 text-[11px]"
                                                onClick={() => { setAssigning(r); setAssignTo(r.owner_email || ''); }}>
                                                <UserPlus className="mr-1 h-3.5 w-3.5" />{r.unassigned ? 'Assign' : 'Reassign'}
                                            </Button>
                                        )}
                                        {!received && isAdmin && r.sync_status !== 'sent' && (
                                            <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" disabled={retrying === r.id} onClick={() => retry(r)}>
                                                <RefreshCw className={cn('mr-1 h-3.5 w-3.5', retrying === r.id && 'animate-spin')} />Retry
                                            </Button>
                                        )}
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

            <ConfirmModal isOpen={!!assigning} onClose={() => { if (!busy) setAssigning(null); }} onConfirm={assign} loading={busy} variant="default"
                confirmText="Assign" title="Assign this lead to an RM"
                description={<div className="space-y-2">
                    <div><b>{assigning?.name}</b> becomes the chosen RM's lead: it moves to their Leads page with the note from {partnerName}.</div>
                    <SingleSelect value={assignTo} onValueChange={(v) => setAssignTo(v === 'all' ? '' : v)} placeholder="Choose an RM" className="h-9"
                        popoverClassName="w-[280px]" options={team.map((u) => ({ value: u.email_id, label: u.handler_name || u.name || u.email_id }))} />
                </div>} />
        </div>
    );
}

function SyncStatus({ r }) {
    if (r.sync_status === 'sent') {
        return <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300" title={r.synced_at ? `Delivered ${fmtDateTime(r.synced_at)}` : ''}>
            <CheckCircle2 className="h-3.5 w-3.5" />Delivered</span>;
    }
    const failed = r.sync_status === 'failed';
    return <span className={cn('inline-flex items-center gap-1', failed ? 'text-rose-700 dark:text-rose-300' : 'text-slate-500')} title={r.last_error || ''}>
        {failed ? <AlertTriangle className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
        {failed ? `Not yet (tried ${r.attempts || 0}×)` : 'Waiting'}
    </span>;
}
