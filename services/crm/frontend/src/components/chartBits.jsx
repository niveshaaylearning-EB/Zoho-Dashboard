import React from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../lib/utils';

// Shared pieces of the Leads charts (LeadInsights.jsx and the chart file LeadCharts.jsx, loaded on its own).
//
// Colours: the Niveshaay palette, stepped per mode and checked with the dataviz validator against the
// card surface (light #FCF7EA, dark #24301D): temperature Hot/Warm/Cold, and leads (blue) vs confirmed
// (green) vs transferred to AIF (amber) clear the colour-blind separation checks; "Not set" and "Not
// interested" are neutral context. Every colour also has its name and number printed beside it.
export const THEME = {
    light: {
        Hot: '#C0574A', Warm: '#CF9A2E', Cold: '#014CAE', none: '#C9BA92',
        leads: '#014CAE', confirmed: '#4E8A2F', aif: '#CF9A2E', ni: '#C9BA92', brand: '#AC4D3B', overdue: '#C0574A',
        grid: '#E2D5B2', tick: '#8B7C5A', surface: '#FCF7EA', cursor: 'rgba(172, 77, 59, 0.07)', inkOnLight: '#1B2414',
    },
    dark: {
        Hot: '#D9503F', Warm: '#BF9330', Cold: '#4A86D6', none: '#4A4535',
        leads: '#4A86D6', confirmed: '#5E9A3A', aif: '#C8922A', ni: '#4A4535', brand: '#D0604F', overdue: '#D9503F',
        grid: '#2C3A23', tick: '#A3956F', surface: '#24301D', cursor: 'rgba(240, 231, 206, 0.06)', inkOnLight: '#1B2414',
    },
};

export const pct = (n, of) => (of ? Math.round((n / of) * 100) : 0);
export const parseDay = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
export const dayMonth = (s) => parseDay(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
export const weekday = (s) => parseDay(s).toLocaleDateString('en-IN', { weekday: 'short' });

export const Empty = ({ children }) => (
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
        <Inbox className="h-5 w-5 text-slate-300 dark:text-slate-600" />{children}
    </div>
);

export const Swatch = ({ color, round }) => <span className={cn('inline-block h-2.5 w-2.5 shrink-0', round ? 'rounded-full' : 'rounded-[2px]')} style={{ background: color }} />;

export const ChartTip = ({ title, rows }) => (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lift dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-1 font-semibold text-slate-800 dark:text-slate-100">{title}</div>
        {rows.map((r) => (
            <div key={r.label} className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                {r.color && <Swatch color={r.color} />}<span>{r.label}</span><b className="ml-auto pl-3 tabular-nums text-slate-900 dark:text-slate-100">{r.value}</b>
            </div>
        ))}
        {rows.hint && <div className="mt-1 text-[11px] text-slate-400">{rows.hint}</div>}
    </div>
);
