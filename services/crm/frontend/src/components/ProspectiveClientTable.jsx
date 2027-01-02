import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowRightLeft, CheckCircle2, Globe, Lock, Mail, MessageCircle, RotateCcw, Trash2, UserX, Users } from 'lucide-react';
import { Skeleton } from './ui/skeleton';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { cn } from '../lib/utils';
import {
    Avatar, CategoryChip, EmptyState, ExpectedInvestment, NextMeeting, StatusBadge, SubscriberCheckBadge, TABLE, TempBadge, TempLabel, TypeChip, dayDiff, fmtDate,
    fmtDay, fmtPhone, place, relativeDay,
} from './LeadBadges';
import { TEMPERATURE_OPTIONS } from '../lib/prospectiveOptions';

// wa.me link for a lead's number: digits only, India code added to 10-digit numbers.
const whatsappLink = (raw) => {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 10) d = `91${d}`;
    return d.length >= 11 ? `https://wa.me/${d}` : null;
};

// Column keys are what the API sorts by (next_meeting and current_status are derived server-side).
const COLUMNS = [
    { key: 'name', label: 'Lead', sortable: true },
    { key: 'lead_temperature', label: 'Temperature', sortable: true },
    { key: 'handled_by', label: 'Handled by', sortable: true },
    { key: 'created_at', label: 'Added', sortable: true },
    { key: 'next_meeting', label: 'Next follow-up', sortable: true },
    { key: 'current_status', label: 'Status', sortable: true },
];
const ACTION = 'inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors';
const DASH = <span className="text-slate-300 dark:text-slate-600">—</span>;

// When the lead came in (a website form: when it was submitted). Kept narrow so the table still fits the
// page: "Today" / "Yesterday" / "21 Dec" (the year only when it is not this year), the time under it, and
// the full date, time and how long ago on hover. Rows brought in with a date only show the date alone.
const AddedOn = ({ v }) => {
    const raw = String(v || '');
    const d = raw ? new Date(raw.replace(' ', 'T')) : null;
    if (!d || Number.isNaN(d.getTime())) return DASH;
    const dateOnly = /[ T]00:00(:00(\.0+)?)?$/.test(raw);
    const diff = dayDiff(raw);
    const day = diff === 0 ? 'Today' : diff === -1 ? 'Yesterday' : fmtDay(raw);
    const full = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const time = dateOnly ? '' : d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    const ago = relativeDay(raw);
    return (
        <div className="flex flex-col gap-0.5 leading-tight" title={`Added ${full}${time ? `, ${time}` : ''}${ago ? ` (${ago})` : ''}`}>
            <span className="tabular-nums text-slate-700 dark:text-slate-200">{day}</span>
            {time && <span className="text-[11px] tabular-nums text-slate-400 dark:text-slate-500">{time}</span>}
        </div>
    );
};

// A click anywhere on a row opens the lead, except on things that do their own job (checkbox, WhatsApp
// link, temperature picker and its popover, Confirm / Not interested / delete) or when text was selected.
export const rowClickOpens = (e) => {
    if (e.defaultPrevented) return false;
    if (e.target.closest?.('button, a, input, label, select, textarea, [role="dialog"], [data-radix-popper-content-wrapper]')) return false;
    return !(window.getSelection?.()?.toString());
};

// Click the temperature badge to change it in place (owner / admin only). When nothing is set, a quiet
// "Set" appears with the row's other actions instead of a placeholder on every row.
const TempPicker = ({ value, onChange, disabled }) => {
    const [open, setOpen] = useState(false);
    if (disabled) return <TempBadge value={value} placeholder="—" />;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button className={cn('rounded-full outline-none ring-indigo-300 focus-visible:ring-2', !value && 'row-actions')} title="Change temperature">
                    {value ? <TempBadge value={value} className="transition-shadow hover:ring-indigo-300" />
                        : <span className="inline-flex items-center rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-[11px] text-slate-400 transition-colors hover:border-slate-400 hover:text-slate-600 dark:border-slate-600 dark:hover:text-slate-300">Set</span>}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-36 p-1">
                {TEMPERATURE_OPTIONS.map((t) => (
                    <button key={t} onClick={() => { setOpen(false); if (t !== value) onChange(t); }}
                        className={cn('flex w-full items-center rounded-md px-2 py-1.5 text-sm hover:bg-accent', t === value && 'bg-accent/60')}>
                        <TempLabel value={t} />
                    </button>
                ))}
                {value && <button onClick={() => { setOpen(false); onChange(null); }} className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent">Clear</button>}
            </PopoverContent>
        </Popover>
    );
};

const SkeletonRow = () => (
    <tr className={TABLE.row}>
        <td className={TABLE.td}><Skeleton className="h-3.5 w-3.5" /></td>
        <td className={TABLE.td}>
            <div className="flex items-center gap-2.5"><Skeleton className="h-8 w-8 rounded-full" /><div className="space-y-1.5"><Skeleton className="h-3.5 w-36" /><Skeleton className="h-3 w-48" /></div></div>
        </td>
        <td className={TABLE.td}><Skeleton className="h-5 w-14 rounded-full" /></td>
        <td className={TABLE.td}><Skeleton className="h-3.5 w-24" /></td>
        <td className={TABLE.td}><Skeleton className="h-3.5 w-20" /></td>
        <td className={TABLE.td}><Skeleton className="h-3.5 w-32" /></td>
        <td className={TABLE.td}><Skeleton className="h-5 w-20 rounded-full" /></td>
        <td className={TABLE.td} />
    </tr>
);

// The latest journey note, without the "[WhatsApp]" marker the intake adds.
const noteText = (v) => String(v || '').replace(/^\[WhatsApp\]\s*/i, '').trim();

export default function ProspectiveClientTable({
    clients, loading, sortConfig, onSort, selectedIds = [], onSelectRow, onSelectAll, onDeleteRow, onOpenJourney, onClose, onTempChange, canEditRow,
}) {
    const isAllSelected = clients.length > 0 && selectedIds.length === clients.length;
    const colCount = COLUMNS.length + 2;

    return (
        <div className={TABLE.wrap}>
            <table className="w-full min-w-[960px] text-left text-[13px]">
                <colgroup>
                    <col className="w-10" /><col /><col className="w-[124px]" /><col className="w-[150px]" /><col className="w-[96px]" />
                    <col className="w-[200px]" /><col className="w-[210px]" /><col className="w-[232px]" />
                </colgroup>
                <thead className={TABLE.head}>
                    <tr>
                        <th className={cn(TABLE.th, 'w-10')}>
                            <input type="checkbox" className="h-3.5 w-3.5 cursor-pointer rounded accent-indigo-600" checked={isAllSelected} aria-label="Select all"
                                onChange={(e) => onSelectAll && onSelectAll(e.target.checked)} />
                        </th>
                        {COLUMNS.map((col) => {
                            const active = sortConfig?.key === col.key;
                            return (
                                <th key={col.key} onClick={() => col.sortable && onSort && onSort(col.key)}
                                    className={cn(TABLE.th, 'select-none', col.sortable && 'cursor-pointer hover:text-slate-800 dark:hover:text-slate-200', active && 'text-slate-800 dark:text-slate-200')}>
                                    <span className="inline-flex items-center gap-1">
                                        {col.label}
                                        {active && (sortConfig.direction === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                                    </span>
                                </th>
                            );
                        })}
                        <th className={cn(TABLE.th, 'text-right')}><span className="sr-only">Actions</span></th>
                    </tr>
                </thead>
                <tbody className="stagger">
                    {loading && clients.length === 0 ? (
                        Array.from({ length: 10 }).map((_, i) => <SkeletonRow key={i} />)
                    ) : clients.length === 0 ? (
                        <tr><td colSpan={colCount}>
                            <EmptyState Icon={Users} title="No leads match">Clear a filter, click <b>Add lead</b>, or send one in on WhatsApp.</EmptyState>
                        </td></tr>
                    ) : clients.map((c) => {
                        const isSelected = selectedIds.includes(c.id);
                        const closed = c.current_status === 'Not Interested' || c.current_status === 'Transferred to AIF';
                        const transferred = c.current_status === 'Transferred to AIF';
                        const confirmed = c.current_status === 'Subscribed';
                        const editable = canEditRow ? canEditRow(c) : true;
                        // "New" = typed in or sent on WhatsApp within the last week. Uploaded sheets and the migration
                        // stamp hundreds of rows with one date, so those never get the pill.
                        const added = dayDiff(c.created_at);
                        const isNew = added !== null && added >= -7 && added <= 0 && ['portal', 'whatsapp'].includes(c.source) && !closed && !confirmed;
                        const wa = whatsappLink(c.contact);
                        const note = noteText(c.last_note);
                        return (
                            <tr key={c.id} onClick={(e) => { if (onOpenJourney && rowClickOpens(e)) onOpenJourney(c); }}
                                className={cn('group', TABLE.row, onOpenJourney && 'cursor-pointer', isSelected && 'bg-indigo-50/60 hover:bg-indigo-50/80 dark:bg-indigo-900/15 dark:hover:bg-indigo-900/20', closed && 'opacity-50')}>
                                <td className="w-10 p-0 align-middle">
                                    {/* The label fills the cell so a click near the box ticks it instead of opening the lead. */}
                                    <label className="flex cursor-pointer items-center justify-center px-3 py-4">
                                        <input type="checkbox" className="h-3.5 w-3.5 cursor-pointer rounded accent-indigo-600" checked={isSelected} aria-label={`Select ${c.name || 'lead'}`}
                                            onChange={(e) => onSelectRow && onSelectRow(c.id, e.target.checked)} />
                                    </label>
                                </td>
                                <td className={TABLE.td}>
                                    <div className="flex items-center gap-2.5">
                                        <Avatar name={c.name} muted={closed} />
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5">
                                                <button onClick={() => onOpenJourney && onOpenJourney(c)} title={c.created_at ? `Added ${fmtDate(c.created_at)} (${relativeDay(c.created_at)})` : 'Open lead'}
                                                    className={cn('truncate text-left font-medium transition-colors hover:text-indigo-600 dark:hover:text-indigo-300',
                                                        closed ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900 dark:text-slate-100')}>
                                                    {c.name || '—'}
                                                </button>
                                                {isNew && <span className="rounded-full bg-indigo-50 px-1.5 py-px text-[10px] font-semibold text-indigo-600 ring-1 ring-inset ring-indigo-600/10 dark:bg-indigo-900/30 dark:text-indigo-300 dark:ring-indigo-500/20">New</span>}
                                                {c.source === 'website' && (
                                                    <span title={c.website_form ? `Came in through the website form "${c.website_form}" (Website Leads)` : 'Came in through a website form (Website Leads)'}
                                                        className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-sky-50 px-1.5 py-px text-[10px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-600/10 dark:bg-sky-900/30 dark:text-sky-300 dark:ring-sky-500/20">
                                                        <Globe className="h-2.5 w-2.5" />Website{c.website_form ? <span className="font-medium">&nbsp;·&nbsp;{c.website_form}</span> : null}
                                                    </span>
                                                )}
                                                {c.source === 'whatsapp_chat' && (
                                                    <span title={c.remarks || 'Transferred from the WhatsApp inbox'}
                                                        className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/10 dark:bg-emerald-900/30 dark:text-emerald-300 dark:ring-emerald-500/20">
                                                        <MessageCircle className="h-2.5 w-2.5" />From WhatsApp
                                                    </span>
                                                )}
                                                {c.source === 'email_chat' && (
                                                    <span title={c.remarks || 'Transferred from the Email section'}
                                                        className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-violet-50 px-1.5 py-px text-[10px] font-semibold text-violet-700 ring-1 ring-inset ring-violet-600/10 dark:bg-violet-900/30 dark:text-violet-300 dark:ring-violet-500/20">
                                                        <Mail className="h-2.5 w-2.5" />From Email
                                                    </span>
                                                )}
                                                {wa && (
                                                    <a href={wa} target="_blank" rel="noopener noreferrer" title={`WhatsApp ${fmtPhone(c.contact)}`}
                                                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-300 transition-colors hover:bg-emerald-50 hover:text-emerald-600 dark:text-slate-600 dark:hover:bg-emerald-900/20 dark:hover:text-emerald-400">
                                                        <MessageCircle className="h-3.5 w-3.5" />
                                                    </a>
                                                )}
                                            </div>
                                            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                                                {c.contact && <span className="tabular-nums">{fmtPhone(c.contact)}</span>}
                                                {place(c) && <><span className="text-slate-300 dark:text-slate-600">·</span><span className="truncate">{place(c)}</span></>}
                                                {(c.lead_type || c.category_interest) && (
                                                    <span className="ml-0.5 flex min-w-0 flex-wrap gap-1"><TypeChip value={c.lead_type} /><CategoryChip value={c.category_interest} /></span>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap')}>
                                    <TempPicker value={c.lead_temperature} disabled={!editable || closed || confirmed || !onTempChange} onChange={(t) => onTempChange(c, t)} />
                                </td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap text-slate-600 dark:text-slate-300')}>{c.handled_by || DASH}</td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap')}><AddedOn v={c.created_at} /></td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap')}>
                                    {closed || confirmed ? (c.next_meeting_kind === 'close' && c.next_meeting_at
                                        ? <NextMeeting at={c.next_meeting_at} mode={c.next_meeting_mode} /> : DASH) : (
                                        <div className="flex flex-col gap-0.5">
                                            <NextMeeting at={c.next_meeting_at} mode={c.next_meeting_mode} />
                                            <ExpectedInvestment value={c.expected_investment_date} />
                                        </div>
                                    )}
                                </td>
                                <td className={cn(TABLE.td, 'min-w-0')}>
                                    <div className="flex flex-col items-start gap-0.5">
                                        <StatusBadge value={c.current_status} />
                                        {confirmed && <SubscriberCheckBadge c={c} />}
                                        {note && <span className="max-w-[190px] truncate text-[11px] text-slate-400 dark:text-slate-500" title={note}>{note}</span>}
                                    </div>
                                </td>
                                <td className={cn(TABLE.td, 'whitespace-nowrap text-right')}>
                                    <span className="inline-flex items-center justify-end gap-1">
                                        {confirmed ? (
                                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" />Confirmed</span>
                                        ) : closed ? (
                                            <span className="inline-flex items-center gap-1">
                                            {transferred && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-300"><ArrowRightLeft className="h-3.5 w-3.5" />With AIF team</span>}
                                            {editable && onClose && (
                                                <button onClick={() => onClose(c, 'revive')} title="Revive: reopen this lead"
                                                    className={cn(ACTION, 'bg-teal-50 text-teal-700 ring-1 ring-inset ring-teal-600/15 hover:bg-teal-100 dark:bg-teal-900/20 dark:text-teal-300 dark:ring-teal-500/20')}>
                                                    <RotateCcw className="h-3.5 w-3.5" />Revive
                                                </button>
                                            )}
                                            </span>
                                        ) : editable && onClose ? (
                                            <span className="row-actions inline-flex items-center gap-1">
                                                <button onClick={() => onClose(c, 'confirm')} title="Confirm: the lead subscribed — it moves to the Confirmed list"
                                                    className={cn(ACTION, 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/15 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-300 dark:ring-emerald-500/20')}>
                                                    <CheckCircle2 className="h-3.5 w-3.5" />Confirm
                                                </button>
                                                <button onClick={() => onClose(c, 'not_interested')} title="Mark not interested (kept in the CRM, greyed out)"
                                                    className={cn(ACTION, 'text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200')}>
                                                    <UserX className="h-3.5 w-3.5" />Not interested
                                                </button>
                                                <button onClick={() => onClose(c, 'transfer_aif')} title="Transfer to the AIF team: they are e-mailed the lead and its history"
                                                    className={cn(ACTION, 'text-sky-700 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-sky-900/20')}>
                                                    <ArrowRightLeft className="h-3.5 w-3.5" />To AIF
                                                </button>
                                            </span>
                                        ) : (
                                            <span className="row-actions inline-flex items-center gap-1 text-[11px] text-slate-400" title="View only: this lead belongs to a colleague"><Lock className="h-3 w-3" />View only</span>
                                        )}
                                        {onDeleteRow && (
                                            <button onClick={() => onDeleteRow(c.id)} title="Delete lead (admin)"
                                                className="row-actions rounded-md p-1 text-slate-300 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-600 dark:hover:bg-rose-900/20 dark:hover:text-rose-400">
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        )}
                                    </span>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
