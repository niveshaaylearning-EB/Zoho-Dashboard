import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, CalendarCheck, Clock, Download, Flame, Minus, Trophy, Users } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import { SegmentedTabs } from '../components/LeadBadges';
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

const SOURCE_LABEL = { portal: 'Added in the CRM', upload: 'Excel / CSV upload', whatsapp: 'WhatsApp', partner: 'From AIF team', website: 'Website forms' };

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
                    <p className="mt-0.5 text-sm text-slate-500">How the pipeline is growing and how fast leads turn into clients.</p>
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
                    <p className="text-[11px] text-muted-foreground">As of {data.as_of}. Growth compares new leads by the date they were added; conversion time runs from that date to the first Confirmed follow-up. Admins see every lead, others their own and shared leads.</p>
                </>
            )}
        </div>
    );
}
