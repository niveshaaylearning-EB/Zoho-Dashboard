import React, { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CountUp } from '../lib/motion';
import { cn } from '../lib/utils';
import { ChartTip, Empty, Swatch, dayMonth, parseDay, pct, weekday } from './chartBits';

// The Leads charts drawn with the chart library. A file of its own (React.lazy in LeadInsights.jsx), so the
// list and the rest of the page never wait for the chart library to download.

// Open leads by temperature: a donut whose slices (and legend rows) filter the list.
export function TemperatureDonut({ summary, c, onTemp, activeTemp, animate }) {
    const [hover, setHover] = useState(null);
    const open = summary?.open_leads ?? 0;
    const known = (summary?.hot ?? 0) + (summary?.warm ?? 0) + (summary?.cold ?? 0);
    const slices = [
        { name: 'Hot', value: summary?.hot ?? 0, color: c.Hot },
        { name: 'Warm', value: summary?.warm ?? 0, color: c.Warm },
        { name: 'Cold', value: summary?.cold ?? 0, color: c.Cold },
        { name: 'Not set', value: Math.max(0, open - known), color: c.none },
    ];
    const drawn = slices.filter((s) => s.value > 0);
    const focus = hover !== null ? drawn[hover] : null;
    return (
        <div className="flex flex-1 flex-col items-center gap-4 sm:flex-row">
            <div className="relative h-32 w-32 shrink-0">
                {open > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Pie data={drawn} dataKey="value" nameKey="name" innerRadius="70%" outerRadius="100%" startAngle={90} endAngle={-270}
                                stroke={c.surface} strokeWidth={2} cornerRadius={3} isAnimationActive={animate} animationDuration={900}
                                onMouseEnter={(_, i) => setHover(i)} onMouseLeave={() => setHover(null)}
                                onClick={(d) => { const n = d?.payload?.name ?? d?.name; if (n && n !== 'Not set') onTemp(n); }}>
                                {drawn.map((s, i) => (
                                    <Cell key={s.name} fill={s.color} fillOpacity={hover === null || hover === i ? 1 : 0.35}
                                        style={{ cursor: s.name === 'Not set' ? 'default' : 'pointer', transition: 'fill-opacity .2s' }} />
                                ))}
                            </Pie>
                        </PieChart>
                    </ResponsiveContainer>
                ) : (
                    <div className="h-full w-full rounded-full border-[14px] border-slate-100 dark:border-slate-800" />
                )}
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-2xl font-semibold leading-none tracking-tight text-slate-900 dark:text-slate-100"><CountUp value={focus ? focus.value : open} /></span>
                    <span className="mt-1 max-w-[5.5rem] text-center text-[10px] leading-tight text-slate-500 dark:text-slate-400">{focus ? `${focus.name} · ${pct(focus.value, open)}%` : 'open leads'}</span>
                </div>
            </div>
            <ul className="w-full min-w-0 flex-1 space-y-0.5">
                {slices.map((s) => {
                    const clickable = s.name !== 'Not set';
                    const active = activeTemp === s.name;
                    const Row = clickable ? 'button' : 'div';
                    return (
                        <li key={s.name}>
                            <Row type={clickable ? 'button' : undefined} onClick={clickable ? () => onTemp(s.name) : undefined}
                                title={clickable ? (active ? `${s.name}: click to clear this filter` : `Show ${s.name.toLowerCase()} leads`) : 'Open leads with no temperature set'}
                                onMouseEnter={() => setHover(drawn.findIndex((d) => d.name === s.name) >= 0 ? drawn.findIndex((d) => d.name === s.name) : null)}
                                onMouseLeave={() => setHover(null)}
                                className={cn('flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-xs', clickable && 'transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60',
                                    active && 'bg-indigo-50 ring-1 ring-indigo-200 dark:bg-indigo-900/20 dark:ring-indigo-800')}>
                                <Swatch color={s.color} round /><span className="whitespace-nowrap text-slate-600 dark:text-slate-300">{s.name}</span>
                                <b className="ml-auto tabular-nums text-slate-900 dark:text-slate-100"><CountUp value={s.value} /></b>
                                <span className="w-8 shrink-0 text-right tabular-nums text-slate-400">{pct(s.value, open)}%</span>
                            </Row>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

// Leads added vs confirmed per week.
export function WeeklyChart({ weeks, c, animate }) {
    const data = weeks.map((w, i) => ({ ...w, label: i === weeks.length - 1 ? 'This week' : dayMonth(w.week) }));
    const hasAny = data.some((d) => d.added || d.confirmed);
    if (!hasAny) return <Empty>No leads added in these weeks yet.</Empty>;
    return (
        <>
            <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data} margin={{ top: 4, right: 4, left: -18, bottom: 0 }} barGap={2} barCategoryGap="22%">
                        <CartesianGrid vertical={false} stroke={c.grid} strokeWidth={1} />
                        <XAxis dataKey="label" tick={{ fontSize: 10, fill: c.tick }} tickLine={false} axisLine={{ stroke: c.grid }} interval="preserveStartEnd" minTickGap={8} />
                        <YAxis tick={{ fontSize: 10, fill: c.tick }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
                        <Tooltip cursor={{ fill: c.cursor }} content={({ active, payload }) => (active && payload?.length ? (
                            <ChartTip title={payload[0].payload.label === 'This week' ? 'This week' : `Week of ${payload[0].payload.label}`}
                                rows={[{ label: 'Leads added', value: payload[0].payload.added, color: c.leads }, { label: 'Confirmed', value: payload[0].payload.confirmed, color: c.confirmed }]} />
                        ) : null)} />
                        <Bar dataKey="added" name="Leads added" fill={c.leads} radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={animate} animationDuration={800} />
                        <Bar dataKey="confirmed" name="Confirmed" fill={c.confirmed} radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={animate} animationDuration={800} animationBegin={150} />
                    </BarChart>
                </ResponsiveContainer>
            </div>
            <table className="sr-only">
                <caption>Leads added and confirmed per week</caption>
                <thead><tr><th>Week</th><th>Leads added</th><th>Confirmed</th></tr></thead>
                <tbody>{data.map((d) => <tr key={d.week}><td>{d.label}</td><td>{d.added}</td><td>{d.confirmed}</td></tr>)}</tbody>
            </table>
        </>
    );
}

// The next seven days of follow-ups; a column filters the list (today, or this week). Overdue ones are the
// button in the card's header.
export function FollowUps({ insights, c, onDue, activeDue, animate }) {
    const data = insights.upcoming.map((u, i) => ({
        key: u.date, label: i === 0 ? 'Today' : weekday(u.date), count: u.count, color: c.leads,
        due: i === 0 ? 'today' : 'week', tip: i === 0 ? 'Today' : parseDay(u.date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' }),
    }));
    const hasAny = data.some((d) => d.count);
    if (!hasAny) return <Empty>Nothing due in the next 7 days.</Empty>;
    return (
        <>
            <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data} margin={{ top: 4, right: 4, left: -18, bottom: 0 }} barCategoryGap="18%">
                        <CartesianGrid vertical={false} stroke={c.grid} strokeWidth={1} />
                        <XAxis dataKey="label" tick={{ fontSize: 10, fill: c.tick }} tickLine={false} axisLine={{ stroke: c.grid }} interval={0} />
                        <YAxis tick={{ fontSize: 10, fill: c.tick }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
                        <Tooltip cursor={{ fill: c.cursor }} content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            const rows = [{ label: 'Follow-ups', value: d.count, color: d.color }];
                            rows.hint = d.due === 'today' ? 'Click to show today’s follow-ups' : 'Click to show this week’s follow-ups';
                            return <ChartTip title={d.tip} rows={rows} />;
                        }} />
                        <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={animate} animationDuration={800}
                            onClick={(_, i) => onDue(data[i].due)} style={{ cursor: 'pointer' }}>
                            {data.map((d) => <Cell key={d.key} fill={d.color} fillOpacity={activeDue && activeDue !== d.due ? 0.4 : 1} />)}
                        </Bar>
                    </BarChart>
                </ResponsiveContainer>
            </div>
            <table className="sr-only">
                <caption>Follow-ups for the next seven days</caption>
                <thead><tr><th>Day</th><th>Follow-ups</th></tr></thead>
                <tbody>{data.map((d) => <tr key={d.key}><td>{d.tip}</td><td>{d.count}</td></tr>)}</tbody>
            </table>
        </>
    );
}
