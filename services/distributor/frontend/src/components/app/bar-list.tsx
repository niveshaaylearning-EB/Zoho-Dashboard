"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Row = { label: string; value: number; target?: number };

/** Single-series horizontal bar chart (one hue, no legend needed — the card title names the series). */
export function HBarChart({ data, valueLabel = "Prospects" }: { data: Row[]; valueLabel?: string }) {
  const height = Math.max(120, data.length * 30 + 30);
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 36, bottom: 4, left: 4 }} barCategoryGap={6}>
          <CartesianGrid horizontal={false} stroke="var(--border)" strokeDasharray="0" />
          <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
          <YAxis
            type="category"
            dataKey="label"
            width={190}
            tick={{ fontSize: 12, fill: "var(--foreground)" }}
            axisLine={false}
            tickLine={false}
            interval={0}
          />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12, color: "var(--popover-foreground)" }}
            formatter={(v: number) => [v.toLocaleString("en-IN"), valueLabel]}
          />
          <Bar
            dataKey="value"
            fill="var(--chart-1)"
            radius={[0, 4, 4, 0]}
            maxBarSize={18}
            label={{ position: "right", fontSize: 11, fill: "var(--muted-foreground)" }}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Metro progress against target: a meter per row, labelled with count / target. */
export function TargetMeters({ rows }: { rows: { label: string; value: number; target: number; verified: number }[] }) {
  return (
    <div className="space-y-3">
      {rows.map((r) => {
        const pct = r.target ? Math.min(100, (100 * r.value) / r.target) : 0;
        return (
          <div key={r.label}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{r.label}</span>
              <span className="tabular-nums text-muted-foreground">
                {r.value.toLocaleString("en-IN")} / {r.target.toLocaleString("en-IN")}
                <span className="ml-2 text-xs">({r.verified.toLocaleString("en-IN")} ARN-verified)</span>
              </span>
            </div>
            <div
              className="h-2 overflow-hidden rounded-full bg-muted"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={r.target}
              aria-valuenow={r.value}
              aria-label={`${r.label} prospects vs target`}
            >
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
