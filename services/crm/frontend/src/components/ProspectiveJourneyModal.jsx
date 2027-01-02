import React, { useCallback, useEffect, useState } from 'react';
import {
    ArrowRightLeft,
    Briefcase, CalendarClock, CalendarPlus, CheckCircle2, ClipboardCheck, Download, History, Loader2, Lock, Mail, MapPin, MessageCircle, Pencil,
    Phone, PhoneCall, Plus, RotateCcw, StickyNote, Trash2, UserCheck, UserX, Video, X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useToast } from './ui/toast';
import HandlerSelect from './HandlerSelect';
import LocationSelect from './LocationSelect';
import ConfirmModal from './ConfirmModal';
import AifRecipients from './AifRecipients';
import CloseDetails from './CloseDetails';
import ReferenceInput from './ReferenceInput';
import BasketPicker from './BasketPicker';
import {
    Avatar, CategoryChip, ExpectedInvestment, ModeChip, NextMeeting, SegmentedTabs, StatusBadge, SubscriberCheckBadge, TEMP_DOT, TempBadge, TempLabel, TypeChip,
    dayDiff, fmtDate, fmtDateTime, fmtDay, fmtPhone, fmtSlot, relativeDay, place, cleanText,
} from './LeadBadges';
import { cn } from '../lib/utils';
import { ALL_CITIES, INDIA_STATES, citiesOf, stateOfCity } from '../lib/indiaLocations';
import {
    CATEGORY_OPTIONS, CLOSED_STATUSES, CLOSE_ACTIONS, REVIVABLE_STATUSES, aifEmailNote, ENTRY_KIND_LABELS, LEAD_TYPE_OPTIONS, MEETING_MODE_OPTIONS, OUTCOME_HINT, OUTCOME_OPTIONS, TEMPERATURE_OPTIONS,
} from '../lib/prospectiveOptions';
import {
    addProspectiveJourneyEntry, closeProspectiveClient, deleteProspectiveJourneyEntry, exportLead, getProspectiveJourney, markFollowUpDone, updateProspectiveClient,
} from '../services/api';

// 30-minute slots, 10:00 AM – 7:00 PM. Every button shows its start time the same way ("11:30 AM").
const SLOTS = [];
for (let h = 10; h < 19; h++) for (const m of [0, 30]) SLOTS.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const MODE_ICON = { 'Call': Phone, 'Online': Video, 'In-Person': MapPin };
const MODE_LABEL = { 'Call': 'Phone call', 'Online': 'Online', 'In-Person': 'In person' };
const MODE_SENTENCE = { 'Call': 'phone call', 'Online': 'online meeting', 'In-Person': 'meeting' };
const EMPTY_MEETING = { follow_up_date: '', time_slot: '', meeting_mode: 'Call', meeting_state: '', meeting_city: '', meeting_venue: '', meeting_link: '', message: '', notify_client: true };
const EMPTY_OUTCOME = { status: '', message: '', temperature: '', expected: '', callback: '' };
const TEMP_TOP = { 'Hot': 'from-rose-400 via-orange-300 to-amber-200', 'Warm': 'from-amber-400 via-yellow-300 to-lime-200', 'Cold': 'from-sky-400 via-cyan-300 to-blue-200' };
const WA_PREFIX = /^\[WhatsApp\]\s*/i;

const Seg = ({ options, value, onChange, render, small }) => (
    <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
            <button key={o} type="button" onClick={() => onChange(value === o ? '' : o)}
                className={cn('rounded-md border font-medium transition-colors', small ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
                    value === o ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')}>
                {render ? render(o) : o}
            </button>
        ))}
    </div>
);

const Label = ({ children, required, hint }) => (
    <label className="mb-1 block text-xs text-slate-500 dark:text-slate-400">
        {children} {required && <span className="text-red-500">*</span>} {hint && <span className="text-slate-400">({hint})</span>}
    </label>
);

// Outcome / temperature now / expected investment / notes: the same fields after a meeting and after a
// call the RM made on their own. `callback` adds an optional date-only "call back on".
const OutcomeFields = ({ form, setForm, withCallback }) => {
    const set = (patch) => setForm((p) => ({ ...p, ...patch }));
    const closesLead = form.status === 'Not Interested';
    return (
        <div className="space-y-3">
            <div>
                <Label required>Outcome</Label>
                <div className="flex flex-wrap gap-1.5">
                    {OUTCOME_OPTIONS.map((o) => (
                        <button key={o} type="button" onClick={() => set({ status: form.status === o ? '' : o })} title={OUTCOME_HINT[o]}
                            className={cn('inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                                form.status === o
                                    ? (o === 'Not Interested' ? 'border-slate-700 bg-slate-700 text-white' : 'border-indigo-600 bg-indigo-600 text-white shadow-sm')
                                    : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')}>
                            {o}<span className={cn('text-[10px] font-normal', form.status === o ? 'text-white/80' : 'text-slate-400')}>{OUTCOME_HINT[o]}</span>
                        </button>
                    ))}
                </div>
                {closesLead && <p className="mt-1.5 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400"><Lock className="h-3 w-3" />This closes the lead (no reminders go out). It can be revived from the Not Interested tab.</p>}
            </div>
            {!closesLead && (
                <div className={cn('grid gap-3', withCallback ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
                    <div>
                        <Label hint="optional">Temperature now</Label>
                        <Seg options={TEMPERATURE_OPTIONS} value={form.temperature} onChange={(v) => set({ temperature: v })} render={(o) => <TempLabel value={o} />} />
                    </div>
                    <div>
                        <Label hint="optional">Expected investment by</Label>
                        <Input type="date" min={todayStr()} value={form.expected} onChange={(e) => set({ expected: e.target.value })} className="h-9 bg-white dark:bg-slate-900" />
                        <p className="mt-1 text-[11px] text-slate-400">You get a WhatsApp nudge 7 days and 2 days before.</p>
                    </div>
                    {withCallback && (
                        <div>
                            <Label hint="optional">Call back on</Label>
                            <Input type="date" min={todayStr()} value={form.callback} onChange={(e) => set({ callback: e.target.value })} className="h-9 bg-white dark:bg-slate-900" />
                            <p className="mt-1 text-[11px] text-slate-400">Shows as the next follow-up; nothing is sent to the prospect.</p>
                        </div>
                    )}
                </div>
            )}
            <div>
                <Label required>Notes</Label>
                <textarea value={form.message} onChange={(e) => set({ message: e.target.value })} placeholder="What was discussed, what matters for the next meeting…"
                    className="min-h-[64px] w-full rounded-md border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
        </div>
    );
};

// Is this booked meeting over? (the slot ended, or the day has passed)
const meetingEnded = (e, now) => {
    if (!e.follow_up_date) return false;
    const diff = dayDiff(e.follow_up_date);
    if (diff === null) return false;
    if (diff < 0) return true;
    if (diff > 0 || !e.time_slot) return false;
    const [h, m] = e.time_slot.split(':').map(Number);
    return now.getHours() * 60 + now.getMinutes() >= h * 60 + m + 30;
};

const KIND_TONE = {
    meeting: 'bg-indigo-500 text-white', call: 'bg-sky-500 text-white', outcome: 'bg-violet-500 text-white',
    note: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200', revive: 'bg-teal-500 text-white',
};

// One row of the journey timeline: a dot with the entry's icon, then the content.
const TimelineEntry = ({ e, meetingOf, isAdmin, busy, onDelete, now }) => {
    const kind = e.entry_kind || 'note';
    const closedEntry = kind === 'close' || CLOSED_STATUSES.includes(e.follow_up_status);
    const Icon = closedEntry ? (e.follow_up_status === 'Subscribed' ? CheckCircle2 : Lock)
        : kind === 'revive' ? RotateCcw : kind === 'outcome' ? ClipboardCheck : kind === 'call' ? PhoneCall
            : kind === 'meeting' ? (MODE_ICON[e.meeting_mode] || Phone) : StickyNote;
    const tone = closedEntry ? (e.follow_up_status === 'Subscribed' ? 'bg-emerald-500 text-white' : 'bg-slate-300 text-slate-700') : KIND_TONE[kind] || KIND_TONE.note;
    const viaWhatsApp = WA_PREFIX.test(e.message || '');
    const message = (e.message || '').replace(WA_PREFIX, '');
    const awaiting = kind === 'meeting' && !e.outcome_id && !closedEntry && meetingEnded(e, now);
    const closeFollowUp = closedEntry && e.follow_up_date;
    const title = closedEntry ? (closeFollowUp ? 'Lead closed · follow up on' : 'Lead closed') : kind === 'outcome' && meetingOf
        ? `Outcome of the ${MODE_SENTENCE[meetingOf.meeting_mode] || 'meeting'} on ${fmtDay(meetingOf.follow_up_date)}`
        : kind === 'note' && meetingOf && meetingOf.follow_up_date ? `Follow-up of ${fmtDay(meetingOf.follow_up_date)} done`
            : ENTRY_KIND_LABELS[kind] || 'Note';
    return (
        <div className="relative pl-10">
            <span className={cn('absolute left-1.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-full ring-4 ring-white dark:ring-slate-900', tone)}><Icon className="h-3 w-3" /></span>
            <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-soft dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{title}</span>
                    {e.follow_up_date && (
                        <span className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                            <CalendarClock className="h-3.5 w-3.5 text-indigo-500" />{fmtDate(e.follow_up_date)}{e.time_slot ? ` · ${fmtSlot(e.time_slot)}` : ''}
                            <span className="text-slate-400">({relativeDay(e.follow_up_date)})</span>
                        </span>
                    )}
                    {kind === 'meeting' && e.follow_up_date && <ModeChip mode={e.meeting_mode} />}
                    {e.meeting_mode === 'In-Person' && (e.meeting_city || e.meeting_venue) && (
                        <span className="text-xs text-slate-500">{[e.meeting_venue, e.meeting_city, e.meeting_state].filter(Boolean).join(', ')}</span>
                    )}
                    {e.meeting_mode === 'Online' && e.meeting_link && (
                        <a href={e.meeting_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:underline"><Video className="h-3 w-3" />Join link</a>
                    )}
                    {e.follow_up_status && <StatusBadge value={e.follow_up_status} />}
                    {e.lead_temperature && <TempBadge value={e.lead_temperature} placeholder="" />}
                    {e.expected_investment_date && <ExpectedInvestment value={e.expected_investment_date} />}
                    {kind === 'meeting' && e.outcome_status && <span className="text-[11px] text-slate-500">Outcome: <span className="font-medium text-slate-700 dark:text-slate-200">{e.outcome_status}</span></span>}
                    {awaiting && <span className="rounded-full bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-700 ring-1 ring-inset ring-amber-600/10 dark:bg-amber-900/20 dark:text-amber-300">Awaiting outcome</span>}
                    {closeFollowUp && (e.outcome_id
                        ? <span className="rounded-full bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/10 dark:bg-emerald-900/20 dark:text-emerald-300">Follow-up done</span>
                        : <span className="rounded-full bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-700 ring-1 ring-inset ring-amber-600/10 dark:bg-amber-900/20 dark:text-amber-300">Follow-up pending</span>)}
                    {isAdmin && <button onClick={() => onDelete(e)} disabled={busy} className="ml-auto text-slate-300 hover:text-red-500" title="Delete entry"><Trash2 className="h-4 w-4" /></button>}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{message}</p>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-400">
                    <span>{e.created_by} · {fmtDateTime(e.created_at)}</span>
                    {viaWhatsApp && <span className="inline-flex items-center gap-1 text-emerald-600"><MessageCircle className="h-3 w-3" />via WhatsApp</span>}
                    {e.client_notified_at && <span className="inline-flex items-center gap-1 text-emerald-600" title={`Prospect notified ${fmtDateTime(e.client_notified_at)}`}><MessageCircle className="h-3 w-3" />prospect notified</span>}
                </p>
            </div>
        </div>
    );
};

export default function ProspectiveJourneyModal({ client, currentUser, onClose, onChanged }) {
    const isAdmin = currentUser?.role === 'admin';
    const me = (currentUser?.email_id || '').toLowerCase();
    const toast = useToast();

    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [err, setErr] = useState('');
    const [notice, setNotice] = useState('');
    const [tab, setTab] = useState('call');
    const [callForm, setCallForm] = useState(EMPTY_OUTCOME);
    const [meeting, setMeeting] = useState(EMPTY_MEETING);
    const [outcome, setOutcome] = useState(EMPTY_OUTCOME);
    const [skipped, setSkipped] = useState([]);
    const [editing, setEditing] = useState(false);
    const [edit, setEdit] = useState({});
    const [closing, setClosing] = useState(null);     // 'confirm' | 'not_interested' | 'transfer_aif' | 'revive'
    const [aifPick, setAifPick] = useState(null);     // Transfer to AIF: { emails, save, ready }
    const [closeExtra, setCloseExtra] = useState(null);   // Confirm / Not interested: { note, followUp, ready }
    const [doneOpen, setDoneOpen] = useState(false);  // marking a closed lead's follow-up done
    const [doneNote, setDoneNote] = useState('');

    const load = useCallback(async () => {
        setErr('');
        try { setData((await getProspectiveJourney(client.id)).data); }
        catch (e) { setErr(e.response?.data?.detail || 'Failed to load the lead.'); }
        finally { setLoading(false); }
    }, [client.id]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { const onKey = (e) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);

    const c = { ...client, ...(data?.client || {}) };
    const entries = data?.entries || [];
    const status = data?.client?.current_status ?? client.current_status;
    const isClosed = CLOSED_STATUSES.includes(status);
    const canEdit = isAdmin || (c?.owner_email || '').toLowerCase() === me;
    const now = new Date();
    const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
    // The pending follow-up (newest dated entry without an outcome) and meetings that ended without one.
    const pending = data ? entries.filter((e) => e.follow_up_date && !e.outcome_id).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)[0] : null;
    const nextAt = data ? (pending ? `${pending.follow_up_date}${pending.time_slot ? ` ${pending.time_slot}` : ''}` : null) : client.next_meeting_at;
    const nextMode = data ? pending?.meeting_mode : client.next_meeting_mode;
    const awaiting = entries.filter((e) => e.entry_kind === 'meeting' && !e.outcome_id && !skipped.includes(e.id) && meetingEnded(e, now));
    const ask = !isClosed && canEdit ? awaiting[0] : null;
    // A follow-up asked for when the lead was confirmed / marked not interested: shown, and ticked off here.
    const closeFu = pending && pending.entry_kind === 'close' ? pending : null;
    const showNext = (!isClosed || !!closeFu) && nextAt;

    // ---- edit lead ----
    const startEdit = () => {
        setEdit({
            name: c.name || '', handled_by: c.handled_by || '', city: cleanText(c.city), state: cleanText(c.state), contact: c.contact || '', email: c.email || '',
            remarks: c.remarks || '', lead_type: c.lead_type || '', category_interest: c.category_interest || '', lead_temperature: c.lead_temperature || '',
            professional_background: c.professional_background || '', expected_investment_date: (c.expected_investment_date || '').slice(0, 10),
            referred_by: c.referred_by || '',
        });
        setEditing(true);
    };
    const editValid = ['name', 'contact'].every((f) => (edit[f] || '').trim()) && (!isAdmin || (edit.handled_by || '').trim());
    const saveEdit = async () => {
        if (!editValid) return;
        setBusy(true); setErr('');
        try {
            await updateProspectiveClient(client.id, {
                name: edit.name.trim(), city: edit.city.trim() || null, state: edit.state.trim() || null, contact: edit.contact.trim(), email: edit.email.trim() || null,
                remarks: edit.remarks || null, lead_type: edit.lead_type || null, category_interest: edit.category_interest || null,
                lead_temperature: edit.lead_temperature || null, professional_background: edit.professional_background || null,
                expected_investment_date: edit.expected_investment_date || '', referred_by: (edit.referred_by || '').trim() || null,
                ...(isAdmin ? { handled_by: (edit.handled_by || '').trim() } : {}),
            });
            setEditing(false); await load(); onChanged && onChanged();
        } catch (e) { setErr(e.response?.data?.detail || 'Failed to update the lead.'); }
        finally { setBusy(false); }
    };

    const describeResult = (res, verb) => {
        const parts = [];
        if (res?.client_notified === 'queued') parts.push('The prospect is being told on WhatsApp that the meeting is booked.');
        else if (res?.client_notified && res.client_notified.startsWith('skipped')) parts.push(`Prospect not notified (${res.client_notified.replace('skipped: ', '')}).`);
        if (res?.expected_investment_date) parts.push(`You will get a nudge 7 days and 2 days before ${fmtDate(res.expected_investment_date)}.`);
        return parts.length ? parts.join(' ') : verb;
    };

    const send = async (payload, verb, after) => {
        setBusy(true); setErr(''); setNotice('');
        try {
            const res = await addProspectiveJourneyEntry(client.id, payload);
            setNotice(describeResult(res.data, verb));
            after && after();
            await load(); onChanged && onChanged();
        } catch (e) { setErr(e.response?.data?.detail || 'Failed to save.'); }
        finally { setBusy(false); }
    };

    // ---- after a meeting ----
    const outcomeValid = !busy && outcome.status && outcome.message.trim();
    const submitOutcome = () => ask && send({
        entry_kind: 'outcome', outcome_for: ask.id, follow_up_status: outcome.status, message: outcome.message.trim(),
        lead_temperature: outcome.temperature || null, expected_investment_date: outcome.expected || null,
    }, 'Outcome recorded.', () => setOutcome(EMPTY_OUTCOME));

    // ---- a call the RM made on their own ----
    const callValid = !busy && callForm.status && callForm.message.trim() && (!callForm.callback || callForm.callback >= todayStr());
    const submitCall = () => send({
        entry_kind: 'call', follow_up_status: callForm.status, message: callForm.message.trim(),
        follow_up_date: callForm.status === 'Not Interested' ? null : (callForm.callback || null),
        lead_temperature: callForm.temperature || null, expected_investment_date: callForm.expected || null,
    }, callForm.status === 'Not Interested' ? 'Call logged; the lead is now marked not interested.' : 'Call logged.', () => setCallForm(EMPTY_OUTCOME));

    // ---- a meeting booked from the portal ----
    const dateValid = meeting.follow_up_date && meeting.follow_up_date >= todayStr();
    const inPerson = meeting.meeting_mode === 'In-Person';
    const online = meeting.meeting_mode === 'Online';
    const locationValid = !inPerson || (meeting.meeting_city && meeting.meeting_state);
    const linkValid = !online || (meeting.meeting_link || '').trim().length > 8;
    const meetingValid = !busy && meeting.message.trim() && dateValid && meeting.time_slot && locationValid && linkValid;
    const submitMeeting = () => send({
        entry_kind: 'meeting', message: meeting.message.trim(), follow_up_date: meeting.follow_up_date, time_slot: meeting.time_slot, meeting_mode: meeting.meeting_mode,
        meeting_city: inPerson ? meeting.meeting_city : null, meeting_state: inPerson ? meeting.meeting_state : null, meeting_venue: inPerson ? meeting.meeting_venue : null,
        meeting_link: online ? meeting.meeting_link.trim() : null, notify_client: meeting.notify_client,
    }, 'Meeting booked.', () => setMeeting(EMPTY_MEETING));

    const doClose = async () => {
        if (!closing) return;
        setBusy(true); setErr(''); setNotice('');
        try {
            const withDetails = closing === 'confirm' || closing === 'not_interested';
            const extra = closing === 'transfer_aif' && aifPick ? { aif_emails: aifPick.emails, save_aif_emails: aifPick.save }
                : withDetails && closeExtra?.followUp ? { follow_up_date: closeExtra.followUp } : undefined;
            const note = closing === 'transfer_aif' ? aifPick?.reason : withDetails ? closeExtra?.note : null;
            const res = await closeProspectiveClient(client.id, closing, note, extra);
            setNotice([CLOSE_ACTIONS[closing].done(c.name), aifEmailNote(res.data),
                res.data?.follow_up_date ? `Follow-up set for ${fmtDate(res.data.follow_up_date)}.` : ''].filter(Boolean).join(' '));
            setClosing(null); setCloseExtra(null); await load(); onChanged && onChanged();
        } catch (e) { setErr(e.response?.data?.detail || 'Failed.'); }
        finally { setBusy(false); }
    };

    const doFollowUpDone = async () => {
        if (!closeFu) return;
        setBusy(true); setErr(''); setNotice('');
        try {
            await markFollowUpDone(client.id, closeFu.id, doneNote.trim());
            setNotice('Follow-up marked done.');
            setDoneOpen(false); setDoneNote(''); await load(); onChanged && onChanged();
        } catch (e) { setErr(e.response?.data?.detail || 'Failed to mark the follow-up done.'); }
        finally { setBusy(false); }
    };

    const removeEntry = async (entry) => {
        if (!window.confirm('Delete this journey entry?')) return;
        setBusy(true); setErr('');
        try { await deleteProspectiveJourneyEntry(entry.id); await load(); onChanged && onChanged(); }
        catch (e) { setErr(e.response?.data?.detail || 'Failed to delete the entry.'); }
        finally { setBusy(false); }
    };

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportLead(client.id)}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    return (
        <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-2 backdrop-blur-sm animate-in fade-in sm:items-center sm:p-4"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div className={cn('my-4 flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl animate-in zoom-in-95 fade-in dark:border-slate-800 dark:bg-slate-900',
                status === 'Not Interested' && 'grayscale-[30%]')}>
                <div className={cn('h-1.5 w-full bg-gradient-to-r', TEMP_TOP[c.lead_temperature] || 'from-indigo-400 via-violet-300 to-slate-200')} />

                {/* Header */}
                <div className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 p-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                            <Avatar name={c.name} size="lg" muted={status === 'Not Interested'} />
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h2 className="truncate font-heading text-xl font-bold text-slate-900 dark:text-slate-100">{c.name}</h2>
                                    <TempBadge value={c.lead_temperature} placeholder="" /><TypeChip value={c.lead_type} /><CategoryChip value={c.category_interest} long />
                                    <StatusBadge value={status} />
                                    {status === 'Subscribed' && <SubscriberCheckBadge c={c} />}
                                </div>
                                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                                    {c.contact && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" />{fmtPhone(c.contact)}</span>}
                                    {c.email && <span className="inline-flex items-center gap-1 break-all"><Mail className="h-3 w-3" />{c.email}</span>}
                                    {place(c) && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{place(c)}</span>}
                                    {c.handled_by && <span>Handled by <span className="font-medium text-slate-700 dark:text-slate-200">{c.handled_by}</span></span>}
                                    {c.referred_by && <span className="inline-flex items-center gap-1" title="Who referred this lead"><UserCheck className="h-3 w-3" />Referred by <span className="font-medium text-slate-700 dark:text-slate-200">{c.referred_by}</span></span>}
                                    {c.created_at && (
                                        <span className="inline-flex items-center gap-1" title={`Added ${fmtDateTime(c.created_at)}`}>
                                            <CalendarClock className="h-3 w-3" />Added <span className="font-medium text-slate-700 dark:text-slate-200">{fmtDate(c.created_at)}</span>
                                            <span className="text-slate-400">({relativeDay(c.created_at)})</span>
                                        </span>
                                    )}
                                    {c.source === 'whatsapp' && <span className="inline-flex items-center gap-1 text-emerald-600"><MessageCircle className="h-3 w-3" />via WhatsApp</span>}
                                    {c.source === 'whatsapp_chat' && <span className="inline-flex items-center gap-1 text-emerald-600" title={c.remarks || undefined}><MessageCircle className="h-3 w-3" />{c.remarks || 'Transferred from WhatsApp'}</span>}
                                    {c.source === 'email_chat' && <span className="inline-flex items-center gap-1 text-violet-600" title={c.remarks || undefined}><Mail className="h-3 w-3" />{c.remarks || 'Transferred from Email'}</span>}
                                </div>
                                {showNext || c.expected_investment_date ? (
                                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                                        {showNext && <span className="inline-flex items-center gap-1.5 text-xs text-slate-500"><span>Next follow-up</span><NextMeeting at={nextAt} mode={nextMode} /></span>}
                                        <ExpectedInvestment value={c.expected_investment_date} />
                                    </div>
                                ) : null}
                                {c.professional_background && (
                                    <p className="mt-2 flex items-start gap-1.5 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                                        <Briefcase className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" /><span className="whitespace-pre-wrap">{c.professional_background}</span>
                                    </p>
                                )}
                                {c.remarks && <p className="mt-1.5 whitespace-pre-wrap text-xs text-slate-500 dark:text-slate-400">{c.remarks}</p>}
                            </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                            <Button variant="outline" size="sm" onClick={doExport} disabled={exporting} className="h-8 w-8 p-0" title="Download this lead and its journey as Excel">
                                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                            </Button>
                            {canEdit && !editing && <Button variant="outline" size="sm" onClick={startEdit} className="h-8"><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>}
                            <button onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800" aria-label="Close"><X className="h-5 w-5" /></button>
                        </div>
                    </div>
                    {canEdit && !isClosed && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-dashed border-slate-200 pt-3 dark:border-slate-800">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Final action</span>
                            <Button size="sm" onClick={() => setClosing('confirm')} disabled={busy} className="h-8 bg-emerald-600 text-white hover:bg-emerald-500"><CheckCircle2 className="mr-1 h-4 w-4" />Confirm for onboarding</Button>
                            <Button size="sm" variant="outline" onClick={() => setClosing('not_interested')} disabled={busy} className="h-8 text-slate-600"><UserX className="mr-1 h-4 w-4" />Not interested</Button>
                            <Button size="sm" variant="outline" onClick={() => setClosing('transfer_aif')} disabled={busy} className="h-8 text-sky-700 dark:text-sky-300" title="The AIF team is e-mailed the lead and its history"><ArrowRightLeft className="mr-1 h-4 w-4" />Transfer to AIF</Button>
                        </div>
                    )}
                    {isClosed && (
                        <div className={cn('mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs', status === 'Subscribed' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300' : status === 'Transferred to AIF' ? 'bg-sky-50 text-sky-700 dark:bg-sky-900/20 dark:text-sky-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800')}>
                            <span>{status === 'Subscribed' ? 'Confirmed for onboarding: listed on the Confirmed page.'
                                : status === 'Transferred to AIF' ? 'Transferred to the AIF team: listed on the Transferred to AIF page, no reminders go out.'
                                    : closeFu ? 'Not interested: kept for reference. Only the follow-up below is reminded.'
                                        : 'Not interested: kept for reference, no reminders go out.'}</span>
                            {REVIVABLE_STATUSES.includes(status) && canEdit && (
                                <Button size="sm" onClick={() => setClosing('revive')} disabled={busy} className="h-7 bg-teal-600 text-white hover:bg-teal-500"><RotateCcw className="mr-1 h-3.5 w-3.5" />Revive lead</Button>
                            )}
                        </div>
                    )}
                </div>

                <div className="thin-scroll space-y-5 overflow-y-auto p-4 sm:p-5">
                    {closeFu && (
                        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 animate-in fade-in dark:border-amber-900/40 dark:bg-amber-900/10">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
                                    <CalendarClock className="h-4 w-4 text-amber-600" />
                                    Follow up on {fmtDay(closeFu.follow_up_date)} <span className="text-xs font-normal text-slate-500">({relativeDay(closeFu.follow_up_date)})</span>
                                </div>
                                {canEdit && !doneOpen && (
                                    <Button size="sm" variant="outline" onClick={() => setDoneOpen(true)} disabled={busy} className="h-7 bg-white dark:bg-slate-900"><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Mark done</Button>
                                )}
                            </div>
                            <p className="text-[11px] text-slate-500">Set when the lead was {closeFu.follow_up_status === 'Subscribed' ? 'confirmed' : 'marked not interested'}. It stays in Due today / Overdue and the daily plan until it is marked done; the lead stays {closeFu.follow_up_status === 'Subscribed' ? 'confirmed' : 'closed'}.</p>
                            {canEdit && doneOpen && (
                                <div className="space-y-2">
                                    <textarea value={doneNote} maxLength={2000} onChange={(e) => setDoneNote(e.target.value)} placeholder="What happened? (optional)"
                                        className="min-h-[56px] w-full rounded-md border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
                                    <div className="flex justify-end gap-2">
                                        <Button size="sm" variant="outline" onClick={() => { setDoneOpen(false); setDoneNote(''); }} disabled={busy} className="h-8">Cancel</Button>
                                        <Button size="sm" onClick={doFollowUpDone} disabled={busy} className="h-8 bg-emerald-600 text-white hover:bg-emerald-500">
                                            {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving…</> : <><CheckCircle2 className="mr-1 h-4 w-4" />Mark done</>}
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                    {err && <div className="rounded-lg border border-red-100 bg-red-50 p-2.5 text-sm text-red-600 animate-in fade-in dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300">{err}</div>}
                    {notice && <div className="rounded-lg border border-emerald-100 bg-emerald-50 p-2.5 text-sm text-emerald-700 animate-in fade-in dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300">{notice}</div>}

                    {editing && (
                        <div className="space-y-3 rounded-xl border border-indigo-200 p-3 animate-in fade-in slide-in-from-top-1 dark:border-indigo-900/50 sm:p-4">
                            <div className="flex items-center gap-1.5 text-sm font-semibold"><Pencil className="h-4 w-4 text-indigo-500" />Edit lead</div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {[['name', 'Name', true], ...(isAdmin ? [['handled_by', 'Handled by', true]] : []), ['contact', 'Phone', true], ['email', 'Email', false]].map(([f, label, req]) => (
                                    <div key={f}>
                                        <Label required={req}>{label}</Label>
                                        {f === 'handled_by' ? <HandlerSelect value={edit.handled_by || ''} onChange={(v) => setEdit({ ...edit, handled_by: v })} className="h-9" />
                                            : <Input value={edit[f] || ''} onChange={(e) => setEdit({ ...edit, [f]: e.target.value })} className="h-9" />}
                                    </div>
                                ))}
                                <div><Label>State</Label><LocationSelect value={edit.state} onChange={(v) => setEdit({ ...edit, state: v, city: citiesOf(v).includes(edit.city) ? edit.city : '' })} options={INDIA_STATES} className="h-9" placeholder="Select state" /></div>
                                <div><Label>City</Label><LocationSelect value={edit.city} onChange={(v) => setEdit({ ...edit, city: v, state: edit.state || stateOfCity(v) })} options={edit.state ? citiesOf(edit.state) : ALL_CITIES} className="h-9" placeholder="Select city" /></div>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-3">
                                <div><Label>Temperature</Label><Seg small options={TEMPERATURE_OPTIONS} value={edit.lead_temperature} onChange={(v) => setEdit({ ...edit, lead_temperature: v })} render={(o) => <TempLabel value={o} />} /></div>
                                <div><Label>Baskets interested</Label><BasketPicker small value={edit.category_interest} onChange={(v) => setEdit({ ...edit, category_interest: v })} /></div>
                                <div><Label>Lead type</Label><Seg small options={LEAD_TYPE_OPTIONS} value={edit.lead_type} onChange={(v) => setEdit({ ...edit, lead_type: v })} /></div>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <div><Label hint="optional">Expected investment by</Label>
                                    <Input type="date" value={edit.expected_investment_date || ''} onChange={(e) => setEdit({ ...edit, expected_investment_date: e.target.value })} className="h-9" /></div>
                                <div><Label hint="optional">Reference</Label>
                                    <ReferenceInput value={edit.referred_by} onChange={(v) => setEdit({ ...edit, referred_by: v })} className="h-9" placeholder="Who referred this lead?" /></div>
                            </div>
                            <div><Label>Professional background</Label>
                                <textarea value={edit.professional_background || ''} onChange={(e) => setEdit({ ...edit, professional_background: e.target.value })} className="min-h-[56px] w-full rounded-md border border-slate-300 bg-transparent p-2 text-sm dark:border-slate-700" /></div>
                            <div><Label>Notes</Label>
                                <textarea value={edit.remarks || ''} onChange={(e) => setEdit({ ...edit, remarks: e.target.value })} className="min-h-[56px] w-full rounded-md border border-slate-300 bg-transparent p-2 text-sm dark:border-slate-700" /></div>
                            <div className="flex justify-end gap-2">
                                <Button variant="outline" size="sm" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
                                <Button size="sm" disabled={busy || !editValid} onClick={saveEdit} className="bg-indigo-600 text-white hover:bg-indigo-500">{busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving…</> : 'Save'}</Button>
                            </div>
                        </div>
                    )}

                    {/* After a booked meeting: how did it go? */}
                    {ask && (
                        <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 animate-in fade-in dark:border-amber-900/40 dark:bg-amber-900/10 sm:p-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
                                    <ClipboardCheck className="h-4 w-4 text-amber-600" />
                                    How did the {MODE_SENTENCE[ask.meeting_mode] || 'meeting'} on {fmtDay(ask.follow_up_date)}{ask.time_slot ? ` at ${fmtSlot(ask.time_slot)}` : ''} go?
                                </div>
                                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                                    {awaiting.length > 1 && <span>{awaiting.length - 1} more waiting</span>}
                                    <button type="button" onClick={() => setSkipped((s) => [...s, ask.id])} className="hover:text-slate-800 hover:underline">Skip for now</button>
                                </div>
                            </div>
                            <OutcomeFields form={outcome} setForm={setOutcome} />
                            <div className="flex items-center justify-between gap-3">
                                <span className="text-[11px] text-slate-500">You can also answer the WhatsApp message the CRM sent you after the meeting.</span>
                                <Button size="sm" disabled={!outcomeValid} onClick={submitOutcome} className="bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50">
                                    {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving…</> : <><ClipboardCheck className="mr-1 h-4 w-4" />Save outcome</>}
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Add follow-up: a call made on one's own, or a meeting booked from here */}
                    {canEdit && !isClosed && (
                        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-900/40 sm:p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-sm font-semibold"><Plus className="h-4 w-4 text-indigo-500" />Add follow-up</div>
                                <SegmentedTabs value={tab} onChange={setTab} options={[
                                    { value: 'call', label: 'Log a call', Icon: PhoneCall, title: 'You called the lead yourself: write how it went' },
                                    { value: 'meeting', label: 'Schedule a meeting', Icon: CalendarPlus, title: 'Book a phone call, online or in-person meeting from here' },
                                ]} />
                            </div>
                            {tab === 'call' ? (
                                <>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">For a call you made on your own. The outcome becomes the lead's status; the temperature and expected investment date update the lead.</p>
                                    <OutcomeFields form={callForm} setForm={setCallForm} withCallback />
                                    <div className="flex justify-end">
                                        <Button size="sm" disabled={!callValid} onClick={submitCall} className="bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50">
                                            {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving…</> : <><PhoneCall className="mr-1 h-4 w-4" />Save call</>}
                                        </Button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">The prospect is told on WhatsApp, both of you are reminded 30 minutes before, and after the slot the CRM asks you how it went.</p>
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                        <div>
                                            <Label required>Meeting date</Label>
                                            <Input type="date" min={todayStr()} value={meeting.follow_up_date} onChange={(e) => setMeeting({ ...meeting, follow_up_date: e.target.value, time_slot: '' })} className="h-9 bg-white dark:bg-slate-900" />
                                            {meeting.follow_up_date && !dateValid && <p className="mt-1 text-[11px] text-red-500">Past dates are not allowed.</p>}
                                        </div>
                                        <div>
                                            <Label>How</Label>
                                            <div className="flex gap-1">
                                                {MEETING_MODE_OPTIONS.map((m) => { const Icon = MODE_ICON[m]; return (
                                                    <button key={m} type="button" onClick={() => setMeeting({ ...meeting, meeting_mode: m })}
                                                        className={cn('inline-flex flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors',
                                                            meeting.meeting_mode === m ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')}>
                                                        <Icon className="h-3.5 w-3.5" />{MODE_LABEL[m]}
                                                    </button>); })}
                                            </div>
                                        </div>
                                    </div>
                                    {inPerson && (
                                        <div className="grid gap-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 animate-in fade-in dark:border-emerald-900/40 dark:bg-emerald-900/10 sm:grid-cols-3">
                                            <div><Label required>State</Label>
                                                <LocationSelect value={meeting.meeting_state} onChange={(v) => setMeeting({ ...meeting, meeting_state: v, meeting_city: citiesOf(v).includes(meeting.meeting_city) ? meeting.meeting_city : '' })} options={INDIA_STATES} className="h-9 bg-white dark:bg-slate-900" placeholder="Select state" /></div>
                                            <div><Label required>City</Label>
                                                <LocationSelect value={meeting.meeting_city} onChange={(v) => setMeeting({ ...meeting, meeting_city: v, meeting_state: meeting.meeting_state || stateOfCity(v) })} options={meeting.meeting_state ? citiesOf(meeting.meeting_state) : ALL_CITIES} className="h-9 bg-white dark:bg-slate-900" placeholder="Select city" /></div>
                                            <div><Label hint="optional">Venue</Label>
                                                <Input value={meeting.meeting_venue} onChange={(e) => setMeeting({ ...meeting, meeting_venue: e.target.value })} placeholder="Office, café, client's home…" className="h-9 bg-white dark:bg-slate-900" /></div>
                                        </div>
                                    )}
                                    {online && (
                                        <div className="rounded-lg border border-sky-200 bg-sky-50/40 p-3 animate-in fade-in dark:border-sky-900/40 dark:bg-sky-900/10">
                                            <Label required hint="Zoom / Google Meet; sent to the prospect with the booking and again 30 min before">Meeting link</Label>
                                            <Input value={meeting.meeting_link} onChange={(e) => setMeeting({ ...meeting, meeting_link: e.target.value })} placeholder="https://meet.google.com/… or https://zoom.us/j/…" className="h-9 bg-white dark:bg-slate-900" inputMode="url" />
                                        </div>
                                    )}
                                    <div>
                                        <Label required hint="30 min, 10 AM – 7 PM">Time slot</Label>
                                        {!dateValid ? <p className="rounded-md border border-dashed border-slate-200 bg-white p-3 text-xs text-slate-400 dark:border-slate-800 dark:bg-slate-900">Pick a date first, then choose a slot.</p> : (
                                            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                                                {SLOTS.map((s) => (
                                                    <button key={s} type="button" onClick={() => setMeeting({ ...meeting, time_slot: s })}
                                                        className={cn('rounded-md border px-1 py-1.5 text-[11px] font-medium transition-all',
                                                            meeting.time_slot === s ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')}>
                                                        {fmtSlot(s)}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div>
                                        <Label required>Notes</Label>
                                        <textarea value={meeting.message} onChange={(e) => setMeeting({ ...meeting, message: e.target.value })} placeholder="What the meeting is for, what to prepare…"
                                            className="min-h-[64px] w-full rounded-md border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                                            <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={meeting.notify_client} onChange={(e) => setMeeting({ ...meeting, notify_client: e.target.checked })} />
                                            WhatsApp the prospect that the meeting is booked (and remind both of you 30 min before)
                                        </label>
                                        <Button size="sm" disabled={!meetingValid} onClick={submitMeeting} className="bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50">
                                            {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving…</> : <><CalendarPlus className="mr-1 h-4 w-4" />Book meeting</>}
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                    {!canEdit && <p className="rounded-md border border-dashed border-slate-200 p-3 text-xs text-slate-400 dark:border-slate-800">View only: follow-ups are added by the owner of this lead.</p>}

                    {/* Timeline */}
                    <div>
                        <div className="mb-3 flex items-center gap-1.5 text-sm font-semibold"><History className="h-4 w-4 text-slate-400" />Journey <span className="text-xs font-normal text-muted-foreground">({entries.length})</span></div>
                        {loading ? <div className="flex items-center gap-2 p-4 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div> : (
                            <div className="timeline stagger space-y-3">
                                {entries.length === 0 && <p className="relative ml-10 rounded-xl border border-dashed border-slate-200 p-4 text-center text-sm text-slate-400 dark:border-slate-800">No follow-ups yet. Log the first call or book a meeting above.</p>}
                                {entries.map((e) => <TimelineEntry key={e.id} e={e} meetingOf={e.outcome_for ? byId[e.outcome_for] : null} isAdmin={isAdmin} busy={busy} onDelete={removeEntry} now={now} />)}
                                <div className="relative pl-10 text-xs text-slate-500">
                                    <span className={cn('absolute left-3 top-1 h-3 w-3 rounded-full ring-4 ring-white dark:ring-slate-900', TEMP_DOT[c.lead_temperature] || 'bg-slate-300')} />
                                    <span className="font-medium text-slate-700 dark:text-slate-200">Lead added</span>
                                    {c.created_at ? ` ${fmtDateTime(c.created_at)} (${relativeDay(c.created_at)})` : ''}
                                    {c.source ? ` · ${{ portal: 'in the CRM', upload: 'by Excel / CSV upload', whatsapp: 'from WhatsApp' }[c.source] || c.source}` : ''}
                                    {c.owner_email ? ` · by ${c.owner_email}` : ''}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <ConfirmModal isOpen={!!closing} onClose={() => { setClosing(null); setCloseExtra(null); }} onConfirm={doClose} loading={busy}
                variant={CLOSE_ACTIONS[closing]?.variant || 'default'}
                confirmText={CLOSE_ACTIONS[closing]?.confirmText}
                title={CLOSE_ACTIONS[closing]?.title}
                confirmDisabled={(closing === 'transfer_aif' && !aifPick?.ready)
                    || ((closing === 'confirm' || closing === 'not_interested') && closeExtra && !closeExtra.ready)}
                description={<><b>{c.name}</b> {CLOSE_ACTIONS[closing]?.body}
                    {closing === 'transfer_aif' && <AifRecipients onChange={setAifPick} />}
                    {(closing === 'confirm' || closing === 'not_interested') && <CloseDetails key={closing} decision={closing} onChange={setCloseExtra} />}</>} />
        </div>
    );
}
