import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Download, MapPin, MessageCircle, Search } from 'lucide-react';
import ProspectiveJourneyModal from '../components/ProspectiveJourneyModal';
import { rowClickOpens } from '../components/ProspectiveClientTable';
import { EmptyState, SegmentedTabs, StatusBadge, TABLE, TempBadge, TypeChip, fmtDate, fmtPhone } from '../components/LeadBadges';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { MultiSelect } from '../components/ui/multi-select';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import useTitle from '../lib/useTitle';
import { cn } from '../lib/utils';
import { currentUser, exportMeetings, getMeetingLocations, getMeetings, getProspectiveHandlers, isAdmin as isAdminUser } from '../services/api';

const SCOPES = [['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']];
const COLUMNS = ['Date', 'Time', 'Lead', 'Handled by', 'City / State', 'Venue', 'Status', 'Notes'];

export default function Meetings() {
    useTitle('Physical Meetings');
    const user = currentUser();
    const isAdmin = isAdminUser(user);
    const toast = useToast();
    const [scope, setScope] = useState('upcoming');
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState(false);
    const [search, setSearch] = useState('');
    const [city, setCity] = useState([]);
    const [state, setState] = useState([]);
    const [handler, setHandler] = useState([]);
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [locations, setLocations] = useState({ cities: [], states: [] });
    const [handlers, setHandlers] = useState([]);
    const [openClient, setOpenClient] = useState(null);

    const params = useCallback(() => {
        const p = { scope, mode: 'In-Person' };
        if (search) p.search = search;
        if (city.length) p.city = city.join(',');
        if (state.length) p.state = state.join(',');
        if (handler.length) p.handler = handler.join(',');
        if (from) p.from = from;
        if (to) p.to = to;
        return p;
    }, [scope, search, city, state, handler, from, to]);

    const load = useCallback(async () => {
        setLoading(true);
        try { setRows((await getMeetings(params())).data?.meetings || []); }
        catch (e) { console.error(e); setRows([]); }
        finally { setLoading(false); }
    }, [params]);

    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        getMeetingLocations().then((r) => setLocations(r.data || { cities: [], states: [] })).catch(() => {});
        getProspectiveHandlers().then((r) => setHandlers(r.data || [])).catch(() => {});
    }, []);

    const todayRows = rows.filter((r) => r.is_today);
    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportMeetings(params())}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h2 className="font-heading text-2xl font-bold tracking-tight">Physical Meetings</h2>
                    <p className="mt-0.5 text-sm text-slate-500">In-person meetings booked on lead follow-ups: where, when and with whom.</p>
                </div>
                <div className="flex items-center gap-2">
                    <SegmentedTabs value={scope} onChange={setScope} options={SCOPES.map(([value, label]) => ({ value, label }))} />
                    <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || !rows.length} className="h-9" title="Download this list as Excel, with the filters you have on">
                        <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                    </Button>
                </div>
            </div>

            {scope !== 'past' && todayRows.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {todayRows.map((r) => (
                        <button key={r.entry_id} onClick={() => setOpenClient({ id: r.client_id, name: r.name })}
                            className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-left transition-colors hover:border-emerald-400 dark:border-emerald-900/50 dark:bg-emerald-900/10">
                            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />Today · {r.slot_label}</span><TempBadge value={r.lead_temperature} placeholder="" /></div>
                            <div className="mt-1 truncate text-sm font-medium">{r.name}</div>
                            <div className="truncate text-xs text-slate-500"><MapPin className="mr-0.5 inline h-3 w-3" />{[r.meeting_venue, r.meeting_city].filter(Boolean).join(', ')} · {r.handled_by || '—'}</div>
                        </button>
                    ))}
                </div>
            )}

            <div className="flex min-h-[55vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-soft dark:border-slate-800 dark:bg-slate-900">
                {/* Filters wrap onto a second line when the window is narrow instead of spilling out of the card. */}
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-slate-800">
                    <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input placeholder="Search lead, phone, venue, notes…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
                    </div>
                    <MultiSelect options={locations.states.map((s) => ({ label: s, value: s }))} selected={state} onChange={setState} placeholder="State" className="h-9 w-40" />
                    <MultiSelect options={locations.cities.map((c) => ({ label: c, value: c }))} selected={city} onChange={setCity} placeholder="City" className="h-9 w-40" />
                    <MultiSelect options={handlers.map((h) => ({ label: h, value: h }))} selected={handler} onChange={setHandler} placeholder="Handled by" className="h-9 w-44" />
                    <div className="flex items-center gap-1.5">
                        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-[150px]" title="From" aria-label="From date" />
                        <span className="text-xs text-muted-foreground">to</span>
                        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-[150px]" title="To" aria-label="To date" />
                    </div>
                </div>
                <div className={TABLE.wrap}>
                    <table className="w-full min-w-[900px] text-left text-[13px]">
                        <colgroup>
                            <col className="w-[120px]" /><col className="w-[120px]" /><col /><col className="w-[150px]" /><col className="w-[160px]" />
                            <col className="w-[180px]" /><col className="w-[150px]" /><col className="w-[260px]" />
                        </colgroup>
                        <thead className={TABLE.head}>
                            <tr>{COLUMNS.map((h) => <th key={h} className={TABLE.th}>{h}</th>)}</tr>
                        </thead>
                        <tbody>
                            {loading && rows.length === 0 ? Array.from({ length: 8 }).map((_, i) => (
                                <tr key={i} className={TABLE.row}>{COLUMNS.map((h) => <td key={h} className={TABLE.td}><Skeleton className="h-3.5 w-full" /></td>)}</tr>
                            )) : rows.length === 0 ? (
                                <tr><td colSpan={COLUMNS.length}>
                                    <EmptyState Icon={MapPin} title={`No in-person meetings ${scope === 'upcoming' ? 'coming up' : 'found'}`}>Book one from a lead's follow-up by choosing <b>In person</b>.</EmptyState>
                                </td></tr>
                            ) : rows.map((r) => (
                                <tr key={r.entry_id} onClick={(e) => { if (rowClickOpens(e)) setOpenClient({ id: r.client_id, name: r.name }); }}
                                    className={cn('cursor-pointer', TABLE.row, r.is_today && 'bg-emerald-50/40 hover:bg-emerald-50/60 dark:bg-emerald-900/10', !r.is_latest && 'opacity-60')}>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap font-medium text-slate-800 dark:text-slate-100')}>
                                        {fmtDate(r.follow_up_date)}
                                        {r.is_today && <span className="ml-1.5 rounded-full bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/15 dark:bg-emerald-900/20 dark:text-emerald-300">Today</span>}
                                    </td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap tabular-nums text-slate-600 dark:text-slate-300')}>{r.slot_label}</td>
                                    <td className={TABLE.td}>
                                        <button onClick={() => setOpenClient({ id: r.client_id, name: r.name })} className="font-medium text-slate-900 transition-colors hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-300">{r.name}</button>
                                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400"><span className="tabular-nums">{fmtPhone(r.contact)}</span><TypeChip value={r.lead_type} /><TempBadge value={r.lead_temperature} placeholder="" /></div>
                                    </td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{r.handled_by || '—'}</td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{[r.meeting_city, r.meeting_state].filter(Boolean).join(', ') || '—'}</td>
                                    <td className={cn(TABLE.td, 'max-w-[180px] truncate text-slate-600 dark:text-slate-300')} title={r.meeting_venue || ''}>{r.meeting_venue || '—'}</td>
                                    <td className={cn(TABLE.td, 'whitespace-nowrap')}><StatusBadge value={r.follow_up_status} />{r.client_notified_at && <MessageCircle className="ml-1.5 inline h-3 w-3 text-emerald-500" title="Prospect notified" />}</td>
                                    <td className={cn(TABLE.td, 'max-w-[260px] truncate text-slate-500 dark:text-slate-400')} title={r.message}>{r.message}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="border-t border-slate-200 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">{rows.length} meeting{rows.length === 1 ? '' : 's'}{!isAdmin ? ' (your leads and leads shared with you)' : ''}</div>
            </div>

            {openClient && <ProspectiveJourneyModal client={openClient} currentUser={user} onClose={() => setOpenClient(null)} onChanged={load} />}
        </div>
    );
}
