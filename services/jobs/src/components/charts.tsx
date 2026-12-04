"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Table2 } from "lucide-react";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type Datum = { label: string; value: number; href?: string };

const axisTick = { fill: "var(--viz-ink-2)", fontSize: 11 };

function ChartTooltip({ active, payload, label, unit }: { active?: boolean; payload?: { value: number }[]; label?: string; unit: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md">
      <div className="text-muted-foreground">{label}</div>
      <div className="font-medium text-popover-foreground tabular">
        {payload[0].value.toLocaleString("en-IN")} {unit}
      </div>
    </div>
  );
}

/** Card wrapper with a chart/table toggle: every chart has a table-view twin. */
export function ChartCard({
  title,
  description,
  data,
  valueLabel = "Jobs",
  children,
  empty,
}: {
  title: string;
  description?: string;
  data: Datum[];
  valueLabel?: string;
  children: React.ReactNode;
  empty?: string;
}) {
  const [table, setTable] = useState(false);
  const total = data.reduce((a, d) => a + d.value, 0);
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        {description && <CardDescription className="text-xs">{description}</CardDescription>}
        <CardAction>
          <Button variant="ghost" size="icon-xs" onClick={() => setTable((t) => !t)} aria-label={table ? "Show chart" : "Show table"} title={table ? "Show chart" : "Show as table"}>
            {table ? <BarChart3 /> : <Table2 />}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {total === 0 ? (
          <div className="flex h-[200px] items-center justify-center rounded-md border border-dashed text-center text-xs text-muted-foreground">
            {empty ?? "No data yet — run a scan to discover jobs."}
          </div>
        ) : table ? (
          <div className="max-h-[240px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Category</th>
                  <th className="py-1 text-right font-medium">{valueLabel}</th>
                  <th className="py-1 text-right font-medium">Share</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular">
                {data.map((d) => (
                  <tr key={d.label}>
                    <td className="py-1">{d.label}</td>
                    <td className="py-1 text-right">{d.value.toLocaleString("en-IN")}</td>
                    <td className="py-1 text-right text-muted-foreground">{total ? Math.round((d.value / total) * 100) : 0}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

/** Single-series columns over time (one colour; the title names the series, so no legend). */
export function TimeColumns({ data, unit = "jobs" }: { data: Datum[]; unit?: string }) {
  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -6 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis
            dataKey="label"
            tick={axisTick}
            tickLine={false}
            axisLine={{ stroke: "var(--viz-axis)" }}
            interval="preserveStartEnd"
            minTickGap={24}
            tickFormatter={(v: string) => new Date(v + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
          />
          <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={40} />
          <Tooltip
            cursor={{ fill: "var(--viz-grid)", opacity: 0.6 }}
            content={({ active, payload, label }) => (
              <ChartTooltip
                active={active}
                payload={payload as unknown as { value: number }[]}
                label={label ? new Date(String(label) + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : ""}
                unit={unit}
              />
            )}
          />
          <Bar dataKey="value" fill="var(--viz-series-1)" radius={[4, 4, 0, 0]} maxBarSize={18} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Ranked horizontal bars for nominal categories: one colour, sorted by value, value labels at bar ends. */
export function RankedBars({ data, unit = "jobs", muted = [] }: { data: Datum[]; unit?: string; muted?: string[] }) {
  const height = Math.max(120, data.length * 26 + 16);
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 36, bottom: 0, left: 0 }} barCategoryGap={4}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="label" tick={axisTick} tickLine={false} axisLine={false} width={118} interval={0} />
          <Tooltip
            cursor={{ fill: "var(--viz-grid)", opacity: 0.6 }}
            content={({ active, payload, label }) => <ChartTooltip active={active} payload={payload as unknown as { value: number }[]} label={String(label ?? "")} unit={unit} />}
          />
          <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={16}>
            {data.map((d) => (
              <Cell key={d.label} fill={muted.includes(d.label) ? "var(--viz-muted-fill)" : "var(--viz-series-1)"} />
            ))}
            <LabelList dataKey="value" position="right" style={{ fill: "var(--viz-ink-2)", fontSize: 11 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Ordered categories in their natural order (salary bands, experience): one colour, columns. */
export function OrderedColumns({ data, unit = "jobs", muted = [] }: { data: Datum[]; unit?: string; muted?: string[] }) {
  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 16, right: 4, bottom: 0, left: -6 }} barCategoryGap={4}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="label" tick={{ ...axisTick, fontSize: 10 }} tickLine={false} axisLine={{ stroke: "var(--viz-axis)" }} interval={0} />
          <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={40} />
          <Tooltip
            cursor={{ fill: "var(--viz-grid)", opacity: 0.6 }}
            content={({ active, payload, label }) => <ChartTooltip active={active} payload={payload as unknown as { value: number }[]} label={String(label ?? "")} unit={unit} />}
          />
          <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={36}>
            {data.map((d) => (
              <Cell key={d.label} fill={muted.includes(d.label) ? "var(--viz-muted-fill)" : "var(--viz-series-1)"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Application funnel: ordinal one-hue ramp (validated), counts + step conversion as direct labels. */
export function Funnel({ data }: { data: Datum[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <ol className="space-y-2">
      {data.map((d, i) => {
        const prev = i > 0 ? data[i - 1].value : null;
        const conv = prev ? Math.round((d.value / prev) * 100) : null;
        return (
          <li key={d.label} className="grid grid-cols-[96px_1fr_auto] items-center gap-2 text-xs">
            <span className="text-muted-foreground">{d.label}</span>
            <div className="h-5 rounded-[4px] bg-muted/50" title={`${d.label}: ${d.value}`}>
              <div className="h-full rounded-[4px]" style={{ width: `${Math.max(d.value ? 2 : 0, (d.value / max) * 100)}%`, background: `var(--viz-ord-${i + 1})` }} />
            </div>
            <span className="w-20 text-right tabular">
              <span className="font-medium">{d.value}</span>
              {conv != null && <span className="ml-1 text-muted-foreground">({conv}%)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
