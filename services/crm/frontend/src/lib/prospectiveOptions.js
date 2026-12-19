// Shared option lists for Niveshaay CRM (mirrored on the backend in prospect_db.py).
export const ACTION_OPTIONS = ['Follow Up', 'Send Articles'];

// How a follow-up happens. In-Person meetings carry a city / state / venue and appear on the
// Physical Meetings page.
export const MEETING_MODE_OPTIONS = ['Call', 'Online', 'In-Person'];
export const MEETING_MODE_LABELS = { 'Call': 'Phone call', 'Online': 'Online (video)', 'In-Person': 'In person' };

export const LEAD_TYPE_OPTIONS = ['Small HNI', 'Ultra HNI', 'Family Office', 'Affluent'];
// Soft tint + thin ring (the TypeChip adds the shape).
export const LEAD_TYPE_STYLES = {
    'Small HNI': 'bg-sky-50 text-sky-700 ring-sky-600/15 dark:bg-sky-900/20 dark:text-sky-300 dark:ring-sky-500/20',
    'Ultra HNI': 'bg-violet-50 text-violet-700 ring-violet-600/15 dark:bg-violet-900/20 dark:text-violet-300 dark:ring-violet-500/20',
    'Family Office': 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-600/15 dark:bg-fuchsia-900/20 dark:text-fuchsia-300 dark:ring-fuchsia-500/20',
    'Affluent': 'bg-teal-50 text-teal-700 ring-teal-600/15 dark:bg-teal-900/20 dark:text-teal-300 dark:ring-teal-500/20',
};

// Niveshaay's equity baskets (smallcases). A lead may be interested in several; they are stored
// comma-separated in this order ("Green Energy, IPO Basket"), as the backend's BASKETS.
export const BASKET_OPTIONS = ['Green Energy', 'TechStack', 'Trends Trilogy', 'IPO Basket', 'Consumer Trends', 'Make in India', 'Mid & Small Cap'];
export const CATEGORY_OPTIONS = BASKET_OPTIONS; // the field kept its old name (category_interest)
export const splitBaskets = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
export const joinBaskets = (list) => BASKET_OPTIONS.filter((b) => list.includes(b)).join(', ');
// One colour per basket (charts and chips), from the Niveshaay palette.
export const BASKET_COLOR = {
    'Green Energy': '#456233', 'TechStack': '#014CAE', 'Trends Trilogy': '#AC4D3B', 'IPO Basket': '#CF9A2E',
    'Consumer Trends': '#8C6410', 'Make in India': '#6F8A3F', 'Mid & Small Cap': '#5C5340',
};

// Colours and icons for each temperature live in components/LeadBadges.jsx (TEMP).
export const TEMPERATURE_OPTIONS = ['Hot', 'Warm', 'Cold'];

// Journey follow-up statuses — the latest entry's status becomes the client's
// "Current Status" in the list. 'Subscribed' is shown as "Confirmed" (the stored value is kept as
// it was, so older leads read the same).
export const FOLLOW_UP_STATUS_OPTIONS = [
    'Interested',
    'Not Interested',
    'Call Back',
    'NPC',
    'Closed',
    'Subscribed',
    'Switch Off',
    'Not Reachable',
    'Busy',
    'Other',
    'Revived',
    'Transferred to AIF',
];
// What an RM records after a call or a meeting (older entries may carry NPC, Switch Off, Busy, Closed
// or Other: they still display, they are just no longer offered).
export const OUTCOME_OPTIONS = ['Interested', 'Call Back', 'Not Reachable', 'Not Interested'];
export const OUTCOME_HINT = { 'Interested': 'wants to go ahead', 'Call Back': 'asked to call later', 'Not Reachable': 'could not connect', 'Not Interested': 'closes the lead' };
export const ENTRY_KIND_LABELS = { meeting: 'Meeting booked', call: 'Call logged', outcome: 'Meeting outcome', note: 'Note', close: 'Lead closed', revive: 'Lead revived' };
export const STATUS_LABELS = { 'Subscribed': 'Confirmed' };
export const statusLabel = (s) => STATUS_LABELS[s] || s;
export const TRANSFERRED_AIF = 'Transferred to AIF';
export const CLOSED_STATUSES = ['Subscribed', 'Not Interested', TRANSFERRED_AIF];
// Closed leads that can be reopened (Revive).
export const REVIVABLE_STATUSES = ['Not Interested', TRANSFERRED_AIF];

// The final actions on a lead: what the confirmation box says, and the message afterwards.
export const CLOSE_ACTIONS = {
    confirm: {
        title: 'Confirm this lead?', confirmText: 'Confirm lead', variant: 'default',
        body: 'is closed as confirmed and moves to the Confirmed page, with its whole history. Nothing is sent to the prospect or to any other system.',
        done: (name) => `${name} confirmed — find it on the Confirmed page.`,
    },
    not_interested: {
        title: 'Mark as not interested?', confirmText: 'Mark not interested', variant: 'destructive',
        body: 'stays in the CRM, greyed out, and no reminders go out (other than a follow-up date you set below). You can revive it any time from the Not Interested page.',
        done: (name) => `${name} marked not interested.`,
    },
    transfer_aif: {
        title: 'Transfer this lead to the AIF team?', confirmText: 'Transfer to AIF', variant: 'default',
        body: 'is handed over to the AIF team: it moves to the Transferred to AIF page here (no more reminders), and the AIF team is e-mailed its details and recent history, with you copied so they can reply to you.',
        done: (name) => `${name} transferred to the AIF team.`,
    },
    revive: {
        title: 'Revive this lead?', confirmText: 'Revive lead', variant: 'default',
        body: 'comes back as an open lead with a "Revived" entry in its journey. Its history stays intact; book the next follow-up from the lead.',
        done: (name) => `${name} is open again.`,
    },
};
// What happened to the AIF team e-mail after a transfer (shown with the message above).
export const aifEmailNote = (res) => [!res?.aif_email ? ''
    : res.aif_email === 'sent' ? `The AIF team was e-mailed (${(res.aif_email_to || []).join(', ')}).`
        : `The AIF team was NOT e-mailed (${res.aif_email.replace(/^not sent: /, '')}) — please tell them yourself.`,
    // The AIF link (From AIF page): the lead is also on its way into the AIF team's CRM.
    res?.aif_link === 'queued' ? 'It is also on its way to the AIF dashboard.' : '',
    res?.aif_emails_saved === true ? 'The address list is saved for future transfers.' : res?.aif_emails_saved === false ? 'The address list could not be saved.' : ''].filter(Boolean).join(' ');

// The colour of the dot on each status pill (the pill itself stays neutral; see StatusBadge).
// Blue / indigo = moving forward, emerald / teal = won or back, amber shades = could not connect.
export const STATUS_TONE = {
    'Interested': 'blue',
    'Not Interested': 'slate',
    'Call Back': 'indigo',
    'NPC': 'amber',
    'Closed': 'zinc',
    'Subscribed': 'emerald',
    'Switch Off': 'amber',
    'Not Reachable': 'orange',
    'Busy': 'yellow',
    'Other': 'slate',
    'Revived': 'teal',
    'Transferred to AIF': 'sky',
};
