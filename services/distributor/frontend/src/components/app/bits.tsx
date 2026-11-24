"use client";

import { CheckCircle2, AlertTriangle, XCircle, Circle, Clock } from "lucide-react";
import { cn } from "@/lib/utils";

type Tone = "good" | "warning" | "critical" | "neutral" | "pending";

const TONE_CLASS: Record<Tone, string> = {
  good: "text-status-good border-status-good/30 bg-status-good/10",
  warning: "text-status-warning border-status-warning/30 bg-status-warning/10",
  critical: "text-status-critical border-status-critical/30 bg-status-critical/10",
  neutral: "text-status-neutral border-border bg-muted",
  pending: "text-status-neutral border-border bg-background",
};
const TONE_ICON: Record<Tone, typeof Circle> = { good: CheckCircle2, warning: AlertTriangle, critical: XCircle, neutral: Circle, pending: Clock };

const STATUS_TONE: Record<string, Tone> = {
  "Verified Active": "good",
  "Verified Expired": "warning",
  "Suspended / Terminated": "critical",
  "Not Found": "critical",
  "Not Applicable": "neutral",
  "Pending Verification": "pending",
  "Manually Confirmed": "good",
  "Deliverability Checked": "good",
  "Publicly Listed": "good",
  "Format Validated": "warning",
  Unverified: "pending",
  Invalid: "critical",
  Verified: "good",
  "Partially Verified": "warning",
  Approved: "good",
  Rejected: "critical",
  Flagged: "warning",
  "Pending Review": "pending",
  "High Priority": "good",
  "Medium Priority": "warning",
  "Low Priority": "neutral",
  completed: "good",
  running: "warning",
  queued: "pending",
  paused: "neutral",
  pause_requested: "neutral",
  stop_requested: "neutral",
  stopped: "neutral",
  failed: "critical",
  Configured: "good",
  "Not configured": "neutral",
  sent: "good",
  skipped: "warning",
  active: "pending",
  waiting: "warning",
};

/** Status chip: colour is always paired with an icon and the text label. */
export function StatusBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  const tone = STATUS_TONE[status] ?? "neutral";
  const Icon = TONE_ICON[tone];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", TONE_CLASS[tone], className)}>
      <Icon className="size-3" aria-hidden />
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function NativeSelect({
  value,
  onChange,
  options,
  placeholder,
  className,
  ...rest
}: {
  value: string | number | null | undefined;
  onChange: (v: string) => void;
  options: (string | { value: string | number; label: string })[];
  placeholder?: string;
  className?: string;
} & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange">) {
  return (
    <select
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "h-8 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30",
        className,
      )}
      {...rest}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) =>
        typeof o === "string" ? (
          <option key={o} value={o}>
            {o}
          </option>
        ) : (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ),
      )}
    </select>
  );
}

export function fmtDate(v: string | null | undefined, withTime = false): string {
  if (!v) return "—";
  const d = new Date(v.endsWith("Z") || v.includes("+") ? v : `${v}Z`);
  if (isNaN(d.getTime())) return v;
  return withTime
    ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, className }: { label: string; value: React.ReactNode; sub?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", className)}>
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{children}</div>;
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children?: React.ReactNode }) {
  if (!href) return <span className="text-muted-foreground">—</span>;
  const safe = /^https?:\/\//i.test(href) ? href : `https://${href}`;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">
      {children ?? href.replace(/^https?:\/\//, "")}
    </a>
  );
}
