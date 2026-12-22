import React, { Suspense, lazy, memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, ArrowRight, BarChart3, ChevronDown, ChevronUp, Compass, Inbox, Sparkles } from 'lucide-react';
import { CountUp, prefersReducedMotion, useDarkMode, useMounted } from '../lib/motion';
import { statusLabel } from '../lib/prospectiveOptions';
import { cn } from '../lib/utils';
import { Empty, Swatch, THEME, pct } from './chartBits';

// The three charts drawn with the chart library load as a separate file, after the page is up.
const loadCharts = () => import('./LeadCharts');
const TemperatureDonut = lazy(() => loadCharts().then((m) => ({ default: m.TemperatureDonut })));
const WeeklyChart = lazy(() => loadCharts().then((m) => ({ default: m.WeeklyChart })));
const FollowUps = lazy(() => loadCharts().then((m) => ({ default: m.FollowUps })));
loadCharts();   // start the download straight away, alongside the page's data (it never blocks the list)
const ChartLoading = () => <div className="h-36 flex-1 animate-pulse rounded-lg bg-muted/60" aria-busy="true" />;

// "Pipeline at a glance": the charts above the Leads list. They show every lead the signed-in user can
// see (the same leads the tiles count), and most marks double as quick filters for the list below.
//
// Colours and shared pieces: chartBits.jsx.
const STORE_KEY = 'crm.leads.charts';
const Card = ({ title, sub, icon: Icon, right, className, children }) => (
    <section className={cn('group/card flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-soft transition-[box-shadow,border-color] duration-300 hover:border-slate-300 hover:shadow-lift motion-reduce:transition-none dark:border-slate-800 dark:hover:border-slate-700 dark:bg-slate-900', className)}>
        <header className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {Icon && <Icon className="h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover/card:text-indigo-500" />}{title}
                </h3>
                {sub && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sub}</p>}
            </div>
            {right}
        </header>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
);

// Horizontal bars in plain HTML: they grow from 0 on first show, and a row can be a quick filter.
function HBars({ rows, color, emptyText }) {
    const mounted = useMounted();
    const max = Math.max(1, ...rows.map((r) => r.value));
    if (!rows.length) return <Empty>{emptyText}</Empty>;
    return (
        <ul className="space-y-1">
            {rows.map((r, i) => {
                const body = (
                    <>
                        <span className="w-32 shrink-0 truncate text-left text-slate-600 dark:text-slate-300">{r.label}</span>
                        <span className="relative flex h-3 flex-1 items-center">
                            <span className="h-full rounded-r-[4px] transition-[width] duration-700 ease-out motion-reduce:transition-none"
                                style={{ width: mounted ? `${Math.max(r.value ? 3 : 0, (r.value / max) * 100)}%` : 0, background: color, transitionDelay: `${i * 60}ms` }} />
                        </span>
                        <span className="w-8 shrink-0 text-right font-semibold tabular-nums text-slate-800 dark:text-slate-100"><CountUp value={r.value} /></span>
                    </>
                );
                const cls = cn('flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-xs', r.active && 'bg-indigo-50 ring-1 ring-indigo-200 dark:bg-indigo-900/20 dark:ring-indigo-800');
                return (
                    <li key={r.key}>
                        {r.onClick
                            ? <button type="button" onClick={r.onClick} title={r.title} className={cn(cls, 'transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60')}>{body}</button>
                            : <div className={cls} title={r.title}>{body}</div>}
                    </li>
                );
            })}
        </ul>
    );
}

// Every lead in one bar: confirmed / open / transferred to AIF / not interested.
function Outcomes({ summary, c, onStatus, activeStatus }) {
    const mounted = useMounted();
    const total = summary?.total ?? 0;
    const parts = [
        { key: 'confirmed', label: 'Confirmed', value: summary?.confirmed ?? 0, color: c.confirmed, ink: '#FFFFFF', status: 'Subscribed' },
        { key: 'open', label: 'Open', value: summary?.open_leads ?? 0, color: c.leads, ink: '#FFFFFF', status: '__open__' },
        { key: 'aif', label: 'Transferred to AIF', value: summary?.transferred_aif ?? 0, color: c.aif, ink: c.inkOnLight, status: 'Transferred to AIF' },
        { key: 'ni', label: 'Not interested', value: summary?.not_interested ?? 0, color: c.ni, ink: c === THEME.dark ? '#F0E7CE' : c.inkOnLight, status: 'Not Interested' },
    ];
    if (!total) return <Empty>No leads yet. Add one to see the journey here.</Empty>;
    return (
        <div className="flex flex-1 flex-col justify-center gap-3">
            <div className="flex h-7 w-full gap-[2px] overflow-hidden rounded-[4px]" role="img"
                aria-label={parts.map((p) => `${p.label} ${p.value} (${pct(p.value, total)}%)`).join(', ')}>
                {parts.filter((p) => p.value > 0).map((p, i) => {
                    const share = pct(p.value, total);
                    return (
                        <button key={p.key} type="button" onClick={() => onStatus(p.status)} title={`${p.label}: ${p.value} of ${total} (${share}%) · click to show them`}
                            className="flex h-full items-center overflow-hidden rounded-[4px] px-2 text-[11px] font-semibold transition-[width,filter] duration-700 ease-out hover:brightness-110 motion-reduce:transition-none"
                            style={{ width: mounted ? `${(p.value / total) * 100}%` : '0%', minWidth: mounted ? 6 : 0, background: p.color, color: p.ink, transitionDelay: `${i * 80}ms` }}>
                            {(p.value / total) >= 0.12 ? `${share}%` : ''}
                        </button>
                    );
                })}
            </div>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                {parts.map((p) => (
                    <li key={p.key}>
                        <button type="button" onClick={() => onStatus(p.status)} title={activeStatus === p.status ? 'Click to clear this filter' : `Show ${p.label.toLowerCase()} leads`}
                            className={cn('flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60',
                                activeStatus === p.status && 'bg-indigo-50 ring-1 ring-indigo-200 dark:bg-indigo-900/20 dark:ring-indigo-800')}>
                            <Swatch color={p.color} /><span className="truncate text-slate-600 dark:text-slate-300">{p.label}</span>
                            <b className="ml-auto tabular-nums text-slate-900 dark:text-slate-100"><CountUp value={p.value} /></b>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function LeadInsights({ summary, insights, onTemp, onDue, onStatus, activeTemp, activeDue, activeStatus }) {
    const dark = useDarkMode();
    const c = dark ? THEME.dark : THEME.light;
    const animate = !prefersReducedMotion();
    const [open, setOpen] = useState(() => { try { return localStorage.getItem(STORE_KEY) !== '0'; } catch { return true; } });
    const toggle = () => setOpen((v) => { try { localStorage.setItem(STORE_KEY, v ? '0' : '1'); } catch { /* ignore */ } return !v; });

    const weekTotals = useMemo(() => (insights?.weeks || []).reduce((a, w) => ({ added: a.added + w.added, confirmed: a.confirmed + w.confirmed }), { added: 0, confirmed: 0 }), [insights]);
    const stageRows = useMemo(() => {
        const all = (insights?.stages || []).map((s) => {
            const status = s.status || '__none__';
            return {
                key: status, label: s.status ? statusLabel(s.status) : 'No follow-up yet', value: s.count, active: activeStatus === status,
                onClick: () => onStatus(status), title: activeStatus === status ? 'Click to clear this filter' : `Show open leads at “${s.status ? statusLabel(s.status) : 'No follow-up yet'}”`,
            };
        });
        if (all.length <= 6) return all;
        const rest = all.slice(5).reduce((n, r) => n + r.value, 0);
        return [...all.slice(0, 5), { key: '__other__', label: `${all.length - 5} other statuses`, value: rest, title: 'Use the Status filter to see these' }];
    }, [insights, activeStatus, onStatus]);
    const sourceRows = useMemo(() => (insights?.sources || []).map((s) => ({
        key: s.source, label: s.label, value: s.leads, title: `${s.label}: ${s.leads} lead${s.leads === 1 ? '' : 's'}, ${s.open} still open`,
    })), [insights]);
    const week = insights?.upcoming?.reduce((n, u) => n + u.count, 0) ?? 0;

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-900/20 dark:text-indigo-300">
                        <Sparkles className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Pipeline at a glance</h3>
                        {open && <p className="truncate text-xs text-slate-500 dark:text-slate-400">Every lead you can see. Click a slice, bar or name to filter the list below.</p>}
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {open && <Link to="/analytics" className="hidden items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-900/20 sm:inline-flex">Full analytics<ArrowRight className="h-3.5 w-3.5" /></Link>}
                    <button type="button" onClick={toggle} aria-expanded={open}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                        {open ? <><ChevronUp className="h-3.5 w-3.5" />Hide charts</> : <><ChevronDown className="h-3.5 w-3.5" />Show charts</>}
                    </button>
                </div>
            </div>
            {open && (
                !insights || !summary ? (
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        {[1, 2, 3, 4].map((i) => <div key={i} className={cn('h-60 animate-pulse rounded-xl bg-muted', i === 2 && 'xl:col-span-2')} />)}
                    </div>
                ) : (
                    <>
                        <div className="stagger grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                            <Card title="Open leads by temperature" icon={Compass} sub="How warm the open pipeline is">
                                <Suspense fallback={<ChartLoading />}><TemperatureDonut summary={summary} c={c} onTemp={onTemp} activeTemp={activeTemp} animate={animate} /></Suspense>
                            </Card>
                            <Card title="New leads and confirmations" icon={BarChart3} className="md:col-span-2"
                                sub={<>Last {insights.weeks.length} weeks · <b className="font-semibold text-slate-700 dark:text-slate-200"><CountUp value={weekTotals.added} /></b> added, <b className="font-semibold text-slate-700 dark:text-slate-200"><CountUp value={weekTotals.confirmed} /></b> confirmed</>}
                                right={<div className="flex shrink-0 flex-col items-end gap-1 text-[11px] text-slate-500 dark:text-slate-400 sm:flex-row sm:gap-3">
                                    <span className="inline-flex items-center gap-1.5"><Swatch color={c.leads} />Leads added</span>
                                    <span className="inline-flex items-center gap-1.5"><Swatch color={c.confirmed} />Confirmed</span>
                                </div>}>
                                <Suspense fallback={<ChartLoading />}><WeeklyChart weeks={insights.weeks} c={c} animate={animate} /></Suspense>
                            </Card>
                            <Card title="Follow-ups" icon={AlarmClock}
                                sub={<><CountUp value={week} /> in the next 7 days</>}
                                right={insights.overdue > 0 ? (
                                    <button type="button" onClick={() => onDue('overdue')}
                                        title={activeDue === 'overdue' ? 'Overdue: click to clear this filter' : 'Show overdue follow-ups'}
                                        className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-300',
                                            activeDue === 'overdue' && 'ring-1 ring-rose-300 dark:ring-rose-700')}>
                                        <span className="relative flex h-2 w-2">
                                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 motion-reduce:animate-none" style={{ background: c.overdue }} />
                                            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: c.overdue }} />
                                        </span>
                                        <CountUp value={insights.overdue} /> overdue
                                    </button>
                                ) : null}>
                                <Suspense fallback={<ChartLoading />}><FollowUps insights={insights} c={c} onDue={onDue} activeDue={activeDue} animate={animate} /></Suspense>
                            </Card>
                        </div>
                        <div className="stagger grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                            <Card title="Where every lead stands" icon={Compass} className="md:col-span-2"
                                sub={<><CountUp value={summary.total} /> leads in total · <CountUp value={pct(summary.confirmed, summary.total)} />% confirmed so far
                                    {summary.confirmed > 0 && insights.confirmed_subscribed !== undefined && (
                                        <> · <Link to="/confirmed" className="font-medium text-emerald-700 hover:underline dark:text-emerald-300" title="Confirmed leads found in the subscriber file uploaded in Communication">
                                            <CountUp value={insights.confirmed_subscribed} /> of <CountUp value={summary.confirmed} /> really subscribed</Link></>
                                    )}</>}>
                                <Outcomes summary={summary} c={c} onStatus={onStatus} activeStatus={activeStatus} />
                            </Card>
                            <Card title="Open leads by stage" icon={BarChart3} sub="Their latest follow-up status">
                                <HBars rows={stageRows} color={c.brand} emptyText="No open leads right now." />
                            </Card>
                            <Card title="Where leads come from" icon={Inbox} sub="All leads, by how they arrived">
                                <HBars rows={sourceRows} color={c.brand} emptyText="No leads yet." />
                            </Card>
                        </div>
                    </>
                )
            )}
        </div>
    );
}

// Redrawn only when its own data or filters change, not on every keystroke in the search box.
export default memo(LeadInsights);
