import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, CalendarCheck, Clock, Download, Flame, Minus, Trophy, Users } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import { SUB_CHECK, SegmentedTabs, fmtDateTime } from '../components/LeadBadges';
import { CountUp, useMounted } from '../lib/motion';
import useTitle from '../lib/useTitle';
import { BASKET_COLOR } from '../lib/prospectiveOptions';
import { cn } from '../lib/utils';
import { exportAnalytics, getAnalyticsSummary } from '../services/api';

const TEMP_COLORS = { Hot: '#C0574A', Warm: '#CF9A2E', Cold: '#014CAE', 'Not set': '#C9BA92' };
const PALETTE = ['#AC4D3B', '#014CAE', '#456233', '#CF9A2E', '#6F8A3F', '#8C6410', '#8B7C5A'];
// Tailwind only ships classes it can see, so the tile icon tones are spelled out here.
const TILE_TONE = {
    indigo: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/20 dark:text-indigo-300',
    sky: 'bg-sky-50 text-sky-600 dark:bg-sky-900/20 dark:text-sky-300',
    amber: 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-300',
    emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-300',
    violet: 'bg-violet-50 text-violet-600 dark:bg-violet-900/20 dark:text-violet-300',
    rose: 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-300',
};

const Growth = ({ pct }) => {
    if (pct === null || pct === undefined) return <span className="text-xs text-muted-foreground">no comparison</span>;
    const up = pct > 0, flat = pct === 0;
    const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
    return <span className={cn('inline-flex items-center gap-0.5 text-xs font-semibold', flat ? 'text-slate-500' : up ? 'text-emerald-600' : 'text-red-600')}><Icon className="h-3.5 w-3.5" />{Math.abs(pct)}%</span>;
};

const Tile = (props) => {
    const Icon = props.icon;
    const { label, value, sub, tone = 'indigo' } = props;
    return (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-soft dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{label}</span>
                <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', TILE_TONE[tone] || TILE_TONE.indigo)}><Icon className="h-3.5 w-3.5" /></span>
            </div>
            <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-slate-100">{value}</div>
            {sub && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
        </div>
    );
};

const Panel = ({ title, children, className }) => (
    <div className={cn('rounded-xl border border-slate-200 bg-white p-4 shadow-soft dark:border-slate-800 dark:bg-slate-900', className)}>
        <div className="mb-3 text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</div>
        {children}
    </div>
);

const Bars = ({ items, colorFor }) => {
    const max = Math.max(1, ...items.map((i) => i.count));
    return (
        <div className="space-y-1.5">
            {items.map((i, idx) => (
                <div key={i.label} className="flex items-center gap-2 text-xs">
                    <span className="w-28 truncate text-slate-600 dark:text-slate-300" title={i.label}>{i.label}</span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full" style={{ width: `${(i.count / max) * 100}%`, background: colorFor ? colorFor(i.label, idx) : PALETTE[idx % PALETTE.length] }} /></div>
                    <span className="w-8 text-right font-medium">{i.count}</span>
                </div>
            ))}
            {items.length === 0 && <p className="text-xs text-muted-foreground">No data yet.</p>}
        </div>
    );
};

const CHECK_ORDER = ['subscribed', 'not_active', 'not_found', 'unchecked'];
const CHECK_BAR = { subscribed: 'bg-emerald-500', not_active: 'bg-amber-400', not_found: 'bg-rose-500', unchecked: 'bg-slate-300 dark:bg-slate-600' };

// Confirmed in the CRM vs really in the subscriber file (backend subscriber_check.py), overall and per RM.
function SubscriberCheck({ s }) {
    const mounted = useMounted();
    const total = s.confirmed || 0;
    return (
        <Panel title="Confirmed vs really subscribed">
            <p className="-mt-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
                {s.available
                    ? <>Confirmed leads looked up in the subscriber file uploaded in Communication, by mobile number and e-mail.{s.file_updated_at && <> File updated {fmtDateTime(s.file_updated_at)}.</>}{s.last_run_at && <> Last checked {fmtDateTime(s.last_run_at)}.</>}</>
                    : 'The subscriber file has not been uploaded in Communication yet.'}
            </p>
            {total === 0 ? <p className="text-xs text-muted-foreground">No confirmed leads yet.</p> : (
                <div className="grid gap-4 lg:grid-cols-5">
                    <div className="space-y-3 lg:col-span-2">
                        <div className="flex items-end gap-6">
                            <div><div className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100"><CountUp value={s.subscribed} /><span className="text-lg text-slate-400"> / <CountUp value={total} /></span></div>
                                <div className="text-xs text-slate-500">confirmed leads really subscribed</div></div>
                            <div><div className="text-3xl font-semibold tracking-tight text-emerald-700 dark:text-emerald-300"><CountUp value={s.verified_pct} />%</div><div className="text-xs text-slate-500">verified</div></div>
                        </div>
                        <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="img"
                            aria-label={CHECK_ORDER.map((k) => `${SUB_CHECK[k].label} ${s[k]}`).join(', ')}>
                            {CHECK_ORDER.filter((k) => s[k] > 0).map((k, i) => (
                                <span key={k} className={cn('h-full transition-[width] duration-700 ease-out motion-reduce:transition-none', CHECK_BAR[k])}
                                    style={{ width: mounted ? `${(s[k] / total) * 100}%` : '0%', transitionDelay: `${i * 80}ms` }} title={`${SUB_CHECK[k].label}: ${s[k]}`} />
                            ))}
                        </div>
                        <ul className="space-y-1 text-sm">
                            {CHECK_ORDER.map((k) => {
                                const Icon = SUB_CHECK[k].Icon;
                                return (
                                    <li key={k} className="flex items-center gap-2" title={SUB_CHECK[k].hint}>
                                        <span className={cn('h-2.5 w-2.5 rounded-[2px]', CHECK_BAR[k])} /><Icon className="h-3.5 w-3.5 text-slate-400" />
                                        <span className="text-slate-600 dark:text-slate-300">{SUB_CHECK[k].long}</span>
                                        <b className="ml-auto tabular-nums">{s[k]}</b><span className="w-10 text-right text-xs tabular-nums text-slate-400">{total ? Math.round((s[k] / total) * 100) : 0}%</span>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                    <div className="overflow-x-auto lg:col-span-3">
                        <table className="w-full min-w-[520px] text-sm">
                            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                                <th className="py-1.5">Handled by</th><th className="py-1.5 text-right">Confirmed</th><th className="py-1.5 text-right">Subscribed</th>
                                <th className="py-1.5 text-right">In file, not subscribed</th><th className="py-1.5 text-right">Not in file</th><th className="py-1.5 text-right">Not checked</th><th className="py-1.5 text-right">Verified</th>
                            </tr></thead>
                            <tbody>
                                {s.by_rm.map((r) => (
                                    <tr key={r.label} className="border-t border-slate-100 dark:border-slate-800">
                                        <td className="py-1.5">{r.label}</td><td className="py-1.5 text-right font-medium tabular-nums">{r.confirmed}</td>
                                        <td className="py-1.5 text-right tabular-nums">{r.subscribed}</td><td className="py-1.5 text-right tabular-nums">{r.not_active}</td>
                                        <td className="py-1.5 text-right tabular-nums">{r.not_found}</td><td className="py-1.5 text-right tabular-nums">{r.unchecked}</td>
                                        <td className="py-1.5 text-right">
                                            <span className="inline-flex items-center gap-2"><span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800 sm:inline-block"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${r.verified_pct}%` }} /></span>
                                                <span className="w-12 tabular-nums text-muted-foreground">{r.verified_pct}%</span></span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </Panel>
    );
}

const SOURCE_LABEL = { portal: 'Added in the CRM', upload: 'Excel / CSV upload', whatsapp: 'WhatsApp', partner: 'From AIF team', website: 'Website forms', whatsapp_chat: 'Transferred from WhatsApp', email_chat: 'Transferred from Email' };

// Lead tracking across the whole CRM: every source end to end, the website forms and the AIF link.
function Tracking({ t, series, months }) {
    const web = t.website, aif = t.aif;
    return (
        <>
            <div className="pt-2">
                <h3 className="text-lg font-semibold tracking-tight">Lead tracking</h3>
                <p className="text-sm text-slate-500">Where every lead came from and how each source converts. "Last {months} months" counts leads added in that time; the rest is all time.</p>
            </div>
            <Panel title="Lead sources">
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-sm">
                        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                            <th className="py-1.5">Source</th><th className="py-1.5 text-right">Leads</th><th className="py-1.5 text-right">Last {months} months</th>
                            <th className="py-1.5 text-right">Open</th><th className="py-1.5 text-right">Confirmed</th><th className="py-1.5 text-right">Not interested</th>
                            <th className="py-1.5 text-right">To AIF</th><th className="py-1.5 text-right">Conversion</th>
                        </tr></thead>
                        <tbody>
                            {t.sources.map((r) => (
                                <tr key={r.source} className="border-t border-slate-100 dark:border-slate-800">
                                    <td className="py-1.5">{SOURCE_LABEL[r.source] || r.label}</td><td className="py-1.5 text-right font-medium">{r.leads}</td>
                                    <td className="py-1.5 text-right">{r.in_period}</td><td className="py-1.5 text-right">{r.open}</td><td className="py-1.5 text-right">{r.confirmed}</td>
                                    <td className="py-1.5 text-right">{r.not_interested}</td><td className="py-1.5 text-right">{r.transferred_aif}</td>
                                    <td className="py-1.5 text-right text-muted-foreground">{r.conversion_pct}%</td>
                                </tr>
                            ))}
                            {t.sources.length === 0 && <tr><td colSpan={8} className="py-3 text-center text-xs text-muted-foreground">No data yet.</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Panel>
            <div className="grid gap-3 lg:grid-cols-3">
                {web && (
                    <Panel title={`Website forms, last ${months} months`} className="lg:col-span-2">
                        <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                            <span><b className="tabular-nums">{web.submissions}</b> <span className="text-slate-500">submissions</span></span>
                            <span><b className="tabular-nums">{web.became_leads}</b> <span className="text-slate-500">became leads ({web.lead_rate_pct}%)</span></span>
                            <span><b className="tabular-nums">{web.confirmed}</b> <span className="text-slate-500">confirmed</span></span>
                            <span><b className="tabular-nums">{web.new}</b> <span className="text-slate-500">waiting</span></span>
                            <Link to="/website-leads" className="ml-auto text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">Open Website Leads →</Link>
                        </div>
                        <div className="grid gap-4 md:grid-cols-2">
                            <div className="h-48">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={series} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#E2D5B2" vertical={false} />
                                        <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={months > 12 ? 3 : 1} />
                                        <YAxis tick={{ fontSize: 10 }} allowDecimals={false} width={36} />
                                        <Tooltip formatter={(v, n) => [v, n === 'web_submissions' ? 'Submissions' : 'Became leads']} />
                                        <Bar dataKey="web_submissions" fill="#AC4D3B" radius={[3, 3, 0, 0]} />
                                        <Bar dataKey="web_leads" fill="#456233" radius={[3, 3, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="space-y-3">
                                <div><div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">By form</div><Bars items={web.forms.map((f) => ({ label: f.label, count: f.submissions }))} /></div>
                                <div><div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">By UTM source</div><Bars items={web.utm_source} /></div>
                            </div>
                        </div>
                    </Panel>
                )}
                {aif && (
                    <Panel title={`AIF link, last ${months} months`}>
                        <div className="space-y-2 text-sm">
                            {[['Transferred to AIF', aif.sent], ['…delivered to their dashboard', aif.delivered], ['Received from AIF', aif.received],
                              ['…assigned to an RM', aif.received_assigned], ['…confirmed', aif.received_confirmed]].map(([k, v]) => (
                                <div key={k} className="flex items-center justify-between border-b border-slate-100 pb-1.5 dark:border-slate-800"><span className="text-slate-600 dark:text-slate-300">{k}</span><b className="tabular-nums">{v}</b></div>
                            ))}
                            <Link to="/from-aif" className="inline-block pt-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">Open From AIF →</Link>
                        </div>
                    </Panel>
                )}
            </div>
        </>
    );
}

const pctText = (v) => `${v}%`;
const fmtDay = (d) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const SectionHead = ({ title, children }) => (
    <div className="pt-2">
        <h3 className="text-lg font-semibold tracking-tight">{title}</h3>
        {children && <p className="text-sm text-slate-500">{children}</p>}
    </div>
);
const Stat = ({ label, value, sub, tone }) => (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-soft dark:border-slate-800 dark:bg-slate-900">
        <div className="text-xs text-slate-500 dark:text-slate-400">{label}</div>
        <div className={cn('mt-0.5 text-xl font-semibold tabular-nums', tone === 'amber' && 'text-amber-600', tone === 'red' && 'text-red-600')}>{value}</div>
        {sub && <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{sub}</div>}
    </div>
);

// Leads per group with how they turned out; the bar shows the conversion rate.
const ConvTable = ({ rows, first, empty = 'No data yet.' }) => (
    <table className="w-full text-sm">
        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
            <th className="py-1.5">{first}</th><th className="py-1.5 text-right">Leads</th><th className="py-1.5 text-right">Confirmed</th><th className="w-28 py-1.5 pl-3">Conversion</th>
        </tr></thead>
        <tbody>
            {rows.map((r) => (
                <tr key={r.label} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="max-w-[160px] truncate py-1.5" title={r.label}>{r.label === 'Subscribed' ? 'Confirmed' : r.label}</td>
                    <td className="py-1.5 text-right font-medium tabular-nums">{r.leads}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.confirmed}</td>
                    <td className="py-1.5 pl-3">
                        <div className="flex items-center gap-1.5">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, r.conversion_pct)}%` }} /></div>
                            <span className="w-10 text-right text-[11px] tabular-nums text-muted-foreground">{pctText(r.conversion_pct)}</span>
                        </div>
                    </td>
                </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={4} className="py-3 text-center text-xs text-muted-foreground">{empty}</td></tr>}
        </tbody>
    </table>
);

const ACTIVITY_SERIES = [['calls', 'Calls', '#014CAE'], ['meetings', 'Meetings booked', '#AC4D3B'], ['outcomes', 'Meeting outcomes', '#456233'], ['notes', 'Notes', '#C9BA92']];
const OUTCOME_SERIES = [['conversions', 'Confirmed', '#456233'], ['not_interested', 'Not interested', '#AC4D3B'], ['transferred_aif', 'To AIF', '#014CAE']];

// Everything else the lead data tells: references, outcomes, which segments convert, places, the team's activity, pipeline health.
function Insights({ ins, series, months }) {
    const ref = ins.references, act = ins.activity, hl = ins.health;
    const tick = months > 12 ? 3 : 1;
    return (
        <>
            <SectionHead title="References">Leads that came through someone, and how each reference's leads are doing (all time).</SectionHead>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Leads with a reference" value={ref.leads_with_reference} sub={`${ref.share_pct}% of all leads`} />
                <Stat label="People referring" value={ref.referrers} />
                <Stat label="Confirmed from references" value={ref.confirmed} sub={`${ref.conversion_pct}% conversion`} />
                <Stat label="Conversion without a reference" value={pctText(ref.no_reference_conversion_pct)} sub="for comparison" />
            </div>
            <Panel title="Leads by reference">
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[720px] text-sm">
                        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                            <th className="py-1.5">Reference</th><th className="py-1.5 text-right">Leads</th><th className="py-1.5 text-right">Last {months} months</th>
                            <th className="py-1.5 text-right">Open</th><th className="py-1.5 text-right">Confirmed</th><th className="py-1.5 text-right">Not interested</th>
                            <th className="py-1.5 text-right">To AIF</th><th className="py-1.5 text-right">Conversion</th><th className="py-1.5 text-right">Last referred</th>
                        </tr></thead>
                        <tbody>
                            {ref.rows.map((r) => (
                                <tr key={r.label} className="border-t border-slate-100 dark:border-slate-800">
                                    <td className="py-1.5 font-medium">{r.label}</td><td className="py-1.5 text-right font-medium tabular-nums">{r.leads}</td>
                                    <td className="py-1.5 text-right tabular-nums">{r.in_period}</td><td className="py-1.5 text-right tabular-nums">{r.open}</td>
                                    <td className="py-1.5 text-right tabular-nums">{r.confirmed}</td><td className="py-1.5 text-right tabular-nums">{r.not_interested}</td>
                                    <td className="py-1.5 text-right tabular-nums">{r.transferred_aif}</td><td className="py-1.5 text-right text-muted-foreground">{pctText(r.conversion_pct)}</td>
                                    <td className="py-1.5 text-right text-muted-foreground">{fmtDay(r.last_at)}</td>
                                </tr>
                            ))}
                            {ref.rows.length === 0 && <tr><td colSpan={9} className="py-3 text-center text-xs text-muted-foreground">No lead has a reference yet. Fill in "Reference" when adding or editing a lead.</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Panel>

            <SectionHead title="Outcomes and activity">What happened to leads each month, and the follow-up work behind it (last {months} months).</SectionHead>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Stat label="Calls logged" value={act.calls} />
                <Stat label="Meetings booked" value={act.meetings} />
                <Stat label="Meeting outcomes" value={act.outcomes} />
                <Stat label="Notes" value={act.notes} />
                <Stat label="Leads worked on" value={act.leads_touched} />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
                {[['Outcomes per month', OUTCOME_SERIES], ['Follow-up activity per month', ACTIVITY_SERIES]].map(([title, defs]) => (
                    <Panel key={title} title={title}>
                        <div className="h-56">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={series} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#E2D5B2" vertical={false} />
                                    <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={tick} />
                                    <YAxis tick={{ fontSize: 10 }} allowDecimals={false} width={36} />
                                    <Tooltip formatter={(v, n) => [v, (defs.find((d) => d[0] === n) || [])[1] || n]} />
                                    <Legend formatter={(v) => (defs.find((d) => d[0] === v) || [])[1] || v} wrapperStyle={{ fontSize: 11 }} />
                                    {defs.map(([key, , color]) => <Bar key={key} dataKey={key} stackId="a" fill={color} />)}
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </Panel>
                ))}
            </div>
            <div className="grid gap-3 lg:grid-cols-3">
                <Panel title="How meetings were held"><Bars items={act.meeting_modes} /></Panel>
                <Panel title="Results of calls and meetings"><Bars items={act.results.map((r) => ({ ...r, label: r.label === 'Subscribed' ? 'Confirmed' : r.label }))} /></Panel>
                <Panel title="Who is doing the follow-ups" className="lg:row-span-1">
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                                <th className="py-1.5">Person</th><th className="py-1.5 text-right" title="Calls">Calls</th><th className="py-1.5 text-right" title="Meetings booked">Meet.</th>
                                <th className="py-1.5 text-right" title="Leads worked on">Leads</th><th className="py-1.5 text-right">Conf.</th>
                            </tr></thead>
                            <tbody>
                                {act.people.map((r) => (
                                    <tr key={r.label} className="border-t border-slate-100 dark:border-slate-800" title={`${r.entries} entries · ${r.outcomes} outcomes · ${r.notes} notes${r.last_at ? ` · last ${r.last_at}` : ''}`}>
                                        <td className="max-w-[120px] truncate py-1.5">{r.label}</td><td className="py-1.5 text-right tabular-nums">{r.calls}</td>
                                        <td className="py-1.5 text-right tabular-nums">{r.meetings}</td><td className="py-1.5 text-right tabular-nums">{r.leads}</td>
                                        <td className="py-1.5 text-right tabular-nums">{r.confirmed}</td>
                                    </tr>
                                ))}
                                {act.people.length === 0 && <tr><td colSpan={5} className="py-3 text-center text-xs text-muted-foreground">No follow-ups in this period.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </Panel>
            </div>

            <SectionHead title="Which leads convert">Leads and confirmations by temperature, type and basket (all time).</SectionHead>
            <div className="grid gap-3 lg:grid-cols-3">
                <Panel title="By temperature"><ConvTable rows={ins.segments.temperature} first="Temperature" /></Panel>
                <Panel title="By lead type"><ConvTable rows={ins.segments.lead_type} first="Lead type" /></Panel>
                <Panel title="By basket"><ConvTable rows={ins.segments.basket} first="Basket" /></Panel>
            </div>

            <SectionHead title="Where leads are">The states and cities with the most leads (all time).</SectionHead>
            <div className="grid gap-3 lg:grid-cols-2">
                <Panel title="By state"><ConvTable rows={ins.places.state} first="State" /></Panel>
                <Panel title="By city"><ConvTable rows={ins.places.city} first="City" /></Panel>
            </div>

            <SectionHead title="Open pipeline health">Every lead still open, whenever it was added: how old it is, whether it is being followed up, and when money is expected.</SectionHead>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Stat label="Open leads" value={hl.open} sub={hl.avg_age_days !== null ? `${hl.avg_age_days} days old on average` : undefined} />
                <Stat label="Never followed up" value={hl.never_followed_up} tone={hl.never_followed_up ? 'amber' : undefined} sub="no entry in the journey yet" />
                <Stat label="Untouched for 30+ days" value={hl.untouched_30_days} tone={hl.untouched_30_days ? 'amber' : undefined} sub="no follow-up in a month" />
                <Stat label="Follow-up overdue" value={hl.overdue_followups} tone={hl.overdue_followups ? 'red' : undefined} sub="reminder date has passed" />
                <Stat label="Investment expected this month" value={(hl.expected.find((x) => x.label === 'This month') || {}).count || 0}
                    sub={`${(hl.expected.find((x) => x.label === 'Next 3 months') || {}).count || 0} in the next 3 months`} />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
                <Panel title="Age of open leads"><Bars items={hl.age} /></Panel>
                <Panel title="Expected investment date (open leads)"><Bars items={hl.expected} colorFor={(l) => (l === 'Date passed' ? '#C0574A' : l === 'Not set' ? '#C9BA92' : '#456233')} /></Panel>
            </div>
        </>
    );
}

export default function Analytics() {
    useTitle('Analytics');
    const toast = useToast();
    const [months, setMonths] = useState(12);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState('');
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        setLoading(true); setErr('');
        getAnalyticsSummary(months).then((r) => setData(r.data)).catch((e) => setErr(e?.response?.data?.detail || 'Could not load analytics.')).finally(() => setLoading(false));
    }, [months]);

    const doExport = async () => {
        setExporting(true);
        try { toast.success(`Saved ${await exportAnalytics(months)}`); }
        catch (e) { toast.error(e.message); }
        finally { setExporting(false); }
    };

    const h = data?.headline, conv = data?.conversion, bd = data?.breakdown;
    const days = (v) => (v === null || v === undefined ? '—' : v < 1 ? 'same day' : `${Math.round(v)} day${Math.round(v) === 1 ? '' : 's'}`);

    return (
        <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h2 className="text-2xl font-bold tracking-tight">Analytics</h2>
                    <p className="mt-0.5 text-sm text-slate-500">How the pipeline is growing, where leads come from, who refers them, and how fast they turn into clients.</p>
                </div>
                <div className="flex items-center gap-2">
                    <SegmentedTabs value={months} onChange={setMonths} options={[6, 12, 24].map((m) => ({ value: m, label: `${m} months` }))} />
                    <Button variant="outline" size="sm" onClick={doExport} disabled={exporting || loading} className="h-9" title="Download this page as an Excel report">
                        <Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing…' : 'Export'}
                    </Button>
                </div>
            </div>
            {err && <p className="rounded-md bg-red-50 p-2 text-sm text-red-600">{err}</p>}

            {loading || !data ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
            ) : (
                <>
                    {/* KPI tiles */}
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Tile icon={Users} label="Total leads" value={h.total_leads.toLocaleString('en-IN')} sub={`${h.open_leads} open · ${h.confirmed} confirmed · ${h.not_interested} not interested`} />
                        <Tile icon={CalendarCheck} label="This month" value={h.this_month} sub={<span className="inline-flex items-center gap-1.5">vs last month ({h.last_month}) <Growth pct={h.mom_growth_pct} /></span>} tone="sky" />
                        <Tile icon={Trophy} label="Year on year" value={h.last_12_months} sub={<span className="inline-flex items-center gap-1.5">last 12 months vs previous ({h.previous_12_months}) <Growth pct={h.yoy_12m_growth_pct} /></span>} tone="amber" />
                        <Tile icon={Flame} label="Conversion rate" value={`${h.conversion_rate_pct}%`} sub={`${h.confirmed} of ${h.total_leads} leads confirmed`} tone="emerald" />
                        <Tile icon={Clock} label="Average time to convert" value={days(conv.avg_days)} sub={conv.count ? `median ${days(conv.median_days)} · fastest ${days(conv.fastest_days)} · slowest ${days(conv.slowest_days)} (${conv.count} conversions)` : 'No conversions yet'} tone="violet" />
                        <Tile icon={Trophy} label="Best month" value={h.best_month ? h.best_month.leads : '—'} sub={h.best_month ? `${h.best_month.label} had the most new leads` : 'No leads yet'} tone="rose" />
                        <Tile icon={CalendarCheck} label="Same month last year" value={h.same_month_last_year} sub={<span className="inline-flex items-center gap-1.5">this month vs a year ago <Growth pct={h.yoy_growth_pct} /></span>} tone="sky" />
                        <Tile icon={Users} label="Next 7 days" value={data.upcoming_7_days.meetings} sub={`meetings booked · ${data.upcoming_7_days.in_person} in person`} tone="emerald" />
                    </div>

                    {data.subscriber_check && <SubscriberCheck s={data.subscriber_check} />}

                    {/* Charts */}
                    <div className="grid gap-3 lg:grid-cols-3">
                        <Panel title="New leads per month" className="lg:col-span-2">
                            <div className="h-64">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={data.series} margin={{ top: 5, right: 10, left: -12, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#E2D5B2" vertical={false} />
                                        <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={months > 12 ? 2 : 0} />
                                        <YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={44} />
                                        <Tooltip formatter={(v, name) => [v, name === 'leads' ? 'New leads' : name === 'leads_last_year' ? 'Same month last year' : 'Confirmed']} labelStyle={{ fontWeight: 600 }} />
                                        <Legend formatter={(v) => (v === 'leads' ? 'New leads' : v === 'leads_last_year' ? 'Same month last year' : 'Confirmed')} wrapperStyle={{ fontSize: 12 }} />
                                        <Bar dataKey="leads" fill="#AC4D3B" radius={[4, 4, 0, 0]} />
                                        <Bar dataKey="leads_last_year" fill="#E8BBAE" radius={[4, 4, 0, 0]} />
                                        <Bar dataKey="conversions" fill="#456233" radius={[4, 4, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </Panel>
                        <Panel title="Month-on-month growth">
                            <div className="h-64">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={data.series} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#E2D5B2" vertical={false} />
                                        <XAxis dataKey="label" tick={{ fontSize: 10 }} interval={months > 12 ? 3 : 1} />
                                        <YAxis tick={{ fontSize: 11 }} unit="%" width={56} />
                                        <Tooltip formatter={(v) => [v === null ? '—' : `${v}%`, 'MoM growth']} />
                                        <Line type="monotone" dataKey="mom_growth_pct" stroke="#014CAE" strokeWidth={2} dot={{ r: 2 }} connectNulls />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        </Panel>
                    </div>

                    {/* Breakdowns */}
                    <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                        <Panel title="Lead temperature">
                            <div className="flex items-center gap-2">
                                <div className="h-32 w-32 shrink-0">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart><Pie data={bd.temperature} dataKey="count" nameKey="label" innerRadius={32} outerRadius={56} paddingAngle={2}>
                                            {bd.temperature.map((e, i) => <Cell key={i} fill={TEMP_COLORS[e.label] || PALETTE[i % PALETTE.length]} />)}
                                        </Pie><Tooltip /></PieChart>
                                    </ResponsiveContainer>
                                </div>
                                <div className="flex-1"><Bars items={bd.temperature} colorFor={(l, i) => TEMP_COLORS[l] || PALETTE[i]} /></div>
                            </div>
                        </Panel>
                        <Panel title="Lead type"><Bars items={bd.lead_type} /></Panel>
                        <Panel title="Baskets interested"><Bars items={bd.category} colorFor={(l) => BASKET_COLOR[l] || '#C9BA92'} /></Panel>
                        <Panel title="Current status"><Bars items={bd.status.map((s) => ({ ...s, label: s.label === 'Subscribed' ? 'Confirmed' : s.label }))} /></Panel>
                    </div>

                    <div className="grid gap-3 lg:grid-cols-3">
                        <Panel title="Leads by relationship manager" className="lg:col-span-2">
                            <table className="w-full text-sm">
                                <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="py-1.5">Handled by</th><th className="py-1.5 text-right">Leads</th><th className="py-1.5 text-right">Confirmed</th><th className="py-1.5 text-right">Conversion</th></tr></thead>
                                <tbody>
                                    {bd.handler.map((r) => (
                                        <tr key={r.label} className="border-t border-slate-100 dark:border-slate-800">
                                            <td className="py-1.5">{r.label}</td><td className="py-1.5 text-right font-medium">{r.count}</td><td className="py-1.5 text-right">{r.confirmed}</td>
                                            <td className="py-1.5 text-right text-muted-foreground">{r.count ? Math.round((r.confirmed / r.count) * 100) : 0}%</td>
                                        </tr>
                                    ))}
                                    {bd.handler.length === 0 && <tr><td colSpan={4} className="py-3 text-center text-xs text-muted-foreground">No data yet.</td></tr>}
                                </tbody>
                            </table>
                        </Panel>
                        <Panel title="Where leads come from"><Bars items={bd.source.map((s) => ({ ...s, label: SOURCE_LABEL[s.label] || s.label }))} /></Panel>
                    </div>

                    {data.tracking && <Tracking t={data.tracking} series={data.series} months={months} />}
                    {data.insights && <Insights ins={data.insights} series={data.series} months={months} />}
                    <p className="text-[11px] text-muted-foreground">As of {data.as_of}. Growth compares new leads by the date they were added; conversion time runs from that date to the first Confirmed follow-up. Admins see every lead, others their own and shared leads.</p>
                </>
            )}
        </div>
    );
}
