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

// The AIF categories Niveshaay runs (Category II and Category III).
export const CATEGORY_OPTIONS = ['Category II', 'Category III', 'Both'];
export const CATEGORY_SHORT = { 'Category II': 'Cat II', 'Category III': 'Cat III', 'Both': 'Cat II + III' };

// Colours and icons for each temperature live in components/LeadBadges.jsx (TEMP).
export const TEMPERATURE_OPTIONS = ['Hot', 'Warm', 'Cold'];

// Journey follow-up statuses — the latest entry's status becomes the client's
// "Current Status" in the list. 'Subscribed' is shown as "Confirmed" (it is the value the AIF
// dashboard's Onboarding page and tranche filing already understand).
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
];
// What an RM records after a call or a meeting (older entries may carry NPC, Switch Off, Busy, Closed
// or Other: they still display, they are just no longer offered).
export const OUTCOME_OPTIONS = ['Interested', 'Call Back', 'Not Reachable', 'Not Interested'];
export const OUTCOME_HINT = { 'Interested': 'wants to go ahead', 'Call Back': 'asked to call later', 'Not Reachable': 'could not connect', 'Not Interested': 'closes the lead' };
export const ENTRY_KIND_LABELS = { meeting: 'Meeting booked', call: 'Call logged', outcome: 'Meeting outcome', note: 'Note', close: 'Lead closed', revive: 'Lead revived' };
export const STATUS_LABELS = { 'Subscribed': 'Confirmed' };
export const statusLabel = (s) => STATUS_LABELS[s] || s;
export const CLOSED_STATUSES = ['Subscribed', 'Not Interested'];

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
};
