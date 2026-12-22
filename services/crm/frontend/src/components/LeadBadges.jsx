import React from 'react';
import { BadgeCheck, CircleDashed, FileSearch, Flame, Inbox, IndianRupee, MapPin, Phone, Snowflake, Sun, TriangleAlert, Video } from 'lucide-react';
import { cn } from '../lib/utils';
import { BASKET_COLOR, LEAD_TYPE_STYLES, STATUS_TONE, splitBaskets, statusLabel } from '../lib/prospectiveOptions';

// Small, consistent visual pieces used on the list, the board, the lead panel, meetings and analytics.
// The look is deliberately quiet: neutral text, thin rings instead of solid fills, and colour only
// where it carries meaning (temperature, the status dot, today's follow-up).

const AVATAR_COLORS = [
    'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-200',
    'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-200',
    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200',
    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200',
    'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200',
    'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-200',
    'bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-200',
    'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-900/40 dark:text-fuchsia-200',
];
const hash = (s) => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
export const initials = (name) => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
};

export const Avatar = ({ name, size = 'md', className, muted }) => (
    <span className={cn('inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold',
        size === 'xs' ? 'h-5 w-5 text-[9px]' : size === 'sm' ? 'h-6 w-6 text-[10px]' : size === 'lg' ? 'h-11 w-11 text-base' : 'h-8 w-8 text-[11px]',
        muted ? 'bg-slate-100 text-slate-400 dark:bg-slate-800' : AVATAR_COLORS[hash(name) % AVATAR_COLORS.length], className)}>
        {initials(name)}
    </span>
);

// ---------------------------------------------------------------- temperature
export const TEMP = {
    'Hot': {
        Icon: Flame, dot: 'bg-rose-500', text: 'text-rose-700 dark:text-rose-300',
        pill: 'bg-rose-50 ring-rose-600/10 dark:bg-rose-900/20 dark:ring-rose-500/20',
        box: 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-300',
    },
    'Warm': {
        Icon: Sun, dot: 'bg-amber-400', text: 'text-amber-700 dark:text-amber-300',
        pill: 'bg-amber-50 ring-amber-600/10 dark:bg-amber-900/20 dark:ring-amber-500/20',
        box: 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-300',
    },
    'Cold': {
        Icon: Snowflake, dot: 'bg-sky-500', text: 'text-sky-700 dark:text-sky-300',
        pill: 'bg-sky-50 ring-sky-600/10 dark:bg-sky-900/20 dark:ring-sky-500/20',
        box: 'bg-sky-50 text-sky-600 dark:bg-sky-900/20 dark:text-sky-300',
    },
};
export const TEMP_DOT = { 'Hot': TEMP.Hot.dot, 'Warm': TEMP.Warm.dot, 'Cold': TEMP.Cold.dot };

export const TempBadge = ({ value, className, placeholder = '—' }) => (value && TEMP[value]) ? (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', TEMP[value].pill, TEMP[value].text, className)}>
        <span className={cn('h-1.5 w-1.5 rounded-full', TEMP[value].dot)} />{value}
    </span>
) : placeholder ? <span className={cn('text-xs text-slate-300 dark:text-slate-600', className)}>{placeholder}</span> : null;

// Dot + word, for pickers and option lists.
export const TempLabel = ({ value, className }) => (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', TEMP_DOT[value] || 'bg-slate-300')} />{value || 'Not set'}
    </span>
);

// ---------------------------------------------------------------- type / category / status
export const TypeChip = ({ value }) => value ? (
    <span className={cn('inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-px text-[11px] font-medium ring-1 ring-inset',
        LEAD_TYPE_STYLES[value] || 'bg-slate-50 text-slate-600 ring-slate-500/10 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600/30')}>{value}</span>
) : null;

// The equity baskets a lead is interested in, one small chip each (a coloured dot per basket).
export const CategoryChip = ({ value }) => {
    const list = splitBaskets(value);
    if (!list.length) return null;
    return (
        <>
            {list.map((b) => (
                <span key={b} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-px text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: BASKET_COLOR[b] || '#8B7C5A' }} />{b}
                </span>
            ))}
        </>
    );
};

const TONE_DOT = {
    blue: 'bg-blue-500', indigo: 'bg-indigo-500', emerald: 'bg-emerald-500', teal: 'bg-teal-500', amber: 'bg-amber-400',
    orange: 'bg-orange-500', yellow: 'bg-yellow-400', rose: 'bg-rose-500', slate: 'bg-slate-400', zinc: 'bg-zinc-500',
};

// A neutral pill with a coloured dot; Confirmed is the one status that gets a tinted pill.
export const StatusBadge = ({ value, className }) => {
    if (!value) return <span className={cn('text-[11px] text-slate-400 dark:text-slate-500', className)}>No follow-up yet</span>;
    if (value === 'Subscribed') {
        return (
            <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/15 dark:bg-emerald-900/20 dark:text-emerald-300 dark:ring-emerald-500/20', className)}>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{statusLabel(value)}
            </span>
        );
    }
    return (
        <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ring-slate-200 dark:bg-slate-900 dark:ring-slate-700',
            value === 'Not Interested' ? 'text-slate-400 dark:text-slate-500' : 'text-slate-700 dark:text-slate-200', className)}>
            <span className={cn('h-1.5 w-1.5 rounded-full', TONE_DOT[STATUS_TONE[value]] || TONE_DOT.slate)} />{statusLabel(value)}
        </span>
    );
};

// ---------------------------------------------------------------- subscriber check
// Did a confirmed lead really subscribe? Looked up in the subscriber file uploaded in Communication, by mobile
// number and e-mail (backend subscriber_check.py). Each state has its own icon and words, not just a colour.
export const SUB_CHECK = {
    subscribed: {
        label: 'Subscribed', long: 'Really subscribed', Icon: BadgeCheck,
        cls: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-900/20 dark:text-emerald-300 dark:ring-emerald-500/30',
        hint: 'Found in the subscriber file with an active basket.',
    },
    not_active: {
        label: 'In file, not subscribed', long: 'In the file, not subscribed', Icon: TriangleAlert,
        cls: 'bg-amber-50 text-amber-800 ring-amber-600/25 dark:bg-amber-900/20 dark:text-amber-300 dark:ring-amber-500/30',
        hint: 'Found in the subscriber file, but only as requested access / unsubscribed, or with no basket in the latest file.',
    },
    not_found: {
        label: 'Not in subscriber file', long: 'Not in the subscriber file', Icon: FileSearch,
        cls: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-900/20 dark:text-rose-300 dark:ring-rose-500/30',
        hint: 'No subscriber with this mobile number or e-mail in the latest file.',
    },
    unchecked: {
        label: 'Not checked yet', long: 'Not checked yet', Icon: CircleDashed,
        cls: 'bg-slate-50 text-slate-500 ring-slate-500/15 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-600/30',
        hint: 'Checked against the subscriber file daily and after each upload.',
    },
};

export const subCheckTitle = (c) => {
    const v = SUB_CHECK[c?.sub_verdict] ? c.sub_verdict : 'unchecked';
    const lines = [`${SUB_CHECK[v].long}. ${SUB_CHECK[v].hint}`];
    if (c?.sub_matched_by) lines.push(`Matched by ${c.sub_matched_by.replace('+', ' and ')}${c.sub_name_agrees === true ? ', and the first name matches' : c.sub_name_agrees === false ? ' (the first name in the file is different)' : ''}.`);
    if (c?.sub_baskets) lines.push(`In the file: ${c.sub_baskets}.`);
    if (c?.sub_first_verified_at && v === 'subscribed') lines.push(`First seen subscribed ${fmtDateTime(c.sub_first_verified_at)}.`);
    if (c?.sub_checked_at) lines.push(`Last checked ${fmtDateTime(c.sub_checked_at)}.`);
    return lines.join('\n');
};

export const SubscriberCheckBadge = ({ c, className }) => {
    const v = SUB_CHECK[c?.sub_verdict] ? c.sub_verdict : 'unchecked';
    const { Icon, label, cls } = SUB_CHECK[v];
    return (
        <span title={subCheckTitle(c)} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', cls, className)}>
            <Icon className="h-3 w-3 shrink-0" />{label}
        </span>
    );
};

// ---------------------------------------------------------------- meeting mode
const MODE_ICON = { 'Call': Phone, 'Online': Video, 'In-Person': MapPin };
const MODE_TEXT = { 'Call': 'Call', 'Online': 'Online', 'In-Person': 'In person' };
export const modeIcon = (mode) => MODE_ICON[mode] || Phone;

export const ModeChip = ({ mode, className }) => {
    const Icon = MODE_ICON[mode] || Phone;
    return (
        <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-px text-[11px] font-medium ring-1 ring-inset',
            mode === 'In-Person' ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/10 dark:bg-emerald-900/20 dark:text-emerald-300 dark:ring-emerald-500/20'
                : mode === 'Online' ? 'bg-sky-50 text-sky-700 ring-sky-600/10 dark:bg-sky-900/20 dark:text-sky-300 dark:ring-sky-500/20'
                    : 'bg-slate-50 text-slate-600 ring-slate-500/10 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600/30', className)}>
            <Icon className="h-3 w-3" />{MODE_TEXT[mode] || mode || 'Call'}
        </span>
    );
};

// ---------------------------------------------------------------- dates
export const fmtDate = (v) => {
    if (!v) return '-';
    try { return new Date(String(v).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); }
    catch { return v; }
};

export const fmtDateTime = (v) => {
    if (!v) return '-';
    try { return new Date(v.replace(' ', 'T')).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return v; }
};

// "04 Dec", with the year only when it is not this year.
export const fmtDay = (v) => {
    if (!v) return '';
    const d = new Date(String(v).slice(0, 10) + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return String(v);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
};

// '14:30' -> '2:30 PM'
export const fmtSlot = (slot) => {
    if (!slot) return '';
    const [h, m] = slot.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return '';
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

// Whole days from today to a YYYY-MM-DD value (negative = in the past).
export const dayDiff = (v) => {
    if (!v) return null;
    const d = new Date(String(v).slice(0, 10) + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return null;
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((d - t) / 86400000);
};

// "today" / "tomorrow" / "in 3 days" / "2 days ago" for a YYYY-MM-DD value
export const relativeDay = (v) => {
    const diff = dayDiff(v);
    if (diff === null) return '';
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    if (diff === -1) return 'yesterday';
    return diff > 0 ? `in ${diff} days` : `${-diff} days ago`;
};

// One quiet line for a booked follow-up: the mode icon, when (Today / Tomorrow / Thu 04 Dec / 04 Dec),
// the time, and an Overdue tag once the date has passed without a newer entry.
export const NextMeeting = ({ at, mode, className }) => {
    if (!at) return <span className={cn('text-slate-300 dark:text-slate-600', className)}>—</span>;
    const [day, time] = String(at).split(' ');
    const diff = dayDiff(day);
    const Icon = MODE_ICON[mode] || Phone;
    const slot = fmtSlot(time);
    const today = diff === 0, overdue = diff !== null && diff < 0;
    const when = today ? 'Today' : diff === 1 ? 'Tomorrow'
        : diff > 1 && diff < 7 ? `${new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })} ${fmtDay(day)}` : fmtDay(day);
    return (
        <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-xs', className)}
            title={`${MODE_TEXT[mode] || 'Call'} · ${fmtDate(day)}${slot ? ` · ${slot}` : ''} (${relativeDay(day)})`}>
            <Icon className={cn('h-3.5 w-3.5 shrink-0', today ? 'text-indigo-500' : overdue ? 'text-amber-500' : 'text-slate-400')} />
            <span className={cn('font-medium', today ? 'text-indigo-600 dark:text-indigo-300' : overdue ? 'text-slate-500 dark:text-slate-400' : 'text-slate-700 dark:text-slate-200')}>{when}</span>
            {slot && <span className="text-slate-400 dark:text-slate-500">{slot}</span>}
            {overdue && <span className="rounded-full bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-700 ring-1 ring-inset ring-amber-600/10 dark:bg-amber-900/20 dark:text-amber-300 dark:ring-amber-500/20">Overdue</span>}
        </span>
    );
};

// "Invest by 15 Jan": the date the client said they would invest; emerald once it is within a week.
export const ExpectedInvestment = ({ value, className }) => {
    if (!value) return null;
    const diff = dayDiff(value);
    const soon = diff !== null && diff >= 0 && diff <= 7;
    const past = diff !== null && diff < 0;
    return (
        <span title={`Expected investment ${fmtDate(value)} (${relativeDay(value)})`}
            className={cn('inline-flex items-center gap-1 whitespace-nowrap text-[11px]',
                soon ? 'font-medium text-emerald-700 dark:text-emerald-300' : past ? 'text-slate-400' : 'text-slate-500 dark:text-slate-400', className)}>
            <IndianRupee className={cn('h-3 w-3 shrink-0', soon ? 'text-emerald-500' : 'text-slate-400')} />Invest by {fmtDay(value)}
        </span>
    );
};

// '8320089731' / '918320089731' / '08320089731' -> '83200 89731' (display only; the stored value is untouched).
export const fmtPhone = (v) => {
    let d = String(v || '').replace(/\D/g, '');
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : String(v || '');
};

// ---------------------------------------------------------------- shared layout bits
// Table styling shared by the Leads, Physical Meetings and Not Interested tables. The header sticks under
// the app header (h-14) while the page scrolls; below lg the table scrolls sideways inside its card instead.
export const TABLE = {
    wrap: 'min-h-0 flex-1 max-lg:overflow-x-auto',
    head: 'sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95 lg:top-14',
    th: 'h-9 whitespace-nowrap px-3 text-left align-middle text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400',
    row: 'border-b border-slate-100 transition-colors hover:bg-slate-50/80 dark:border-slate-800/80 dark:hover:bg-slate-800/40',
    td: 'px-3 py-2.5 align-middle',
};

// Quiet segmented control (List / Board, Upcoming / Past, 6 / 12 / 24 months).
export const SegmentedTabs = ({ options, value, onChange, className }) => (
    <div className={cn('inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800', className)}>
        {options.map((o) => {
            const Icon = o.Icon;
            return (
                <button key={o.value} type="button" onClick={() => onChange(o.value)} title={o.title}
                    className={cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all',
                        value === o.value ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200')}>
                    {Icon && <Icon className="h-3.5 w-3.5" />}{o.label}
                </button>
            );
        })}
    </div>
);

export const EmptyState = (props) => {
    const Icon = props.Icon || Inbox;
    const { title, children, className } = props;
    return (
        <div className={cn('flex flex-col items-center justify-center px-6 py-14 text-center', className)}>
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800"><Icon className="h-5 w-5" /></span>
            <div className="text-sm font-medium text-slate-700 dark:text-slate-200">{title}</div>
            {children && <div className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">{children}</div>}
        </div>
    );
};

// Placeholder text that uploaded sheets carry for "nothing" ("Nill", "N/A", "-") reads as blank.
export const cleanText = (v) => {
    const s = String(v ?? '').trim();
    return !s || /^(nil+\.?|nill nill|n\/?a\.?|n\.a\.?|none|null|nan|nat|-+|\.|x+|not available|not applicable)$/i.test(s) ? '' : s;
};
export const place = (c) => [cleanText(c?.city), cleanText(c?.state)].filter(Boolean).join(', ');
