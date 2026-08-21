import type { ButtonHTMLAttributes, ReactNode } from "react";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "sm",
  busy,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  busy?: boolean;
}) {
  const variantClass = {
    primary: "btn-primary",
    secondary: "btn-secondary",
    ghost: "btn-ghost",
    danger: "btn-danger",
  }[variant];
  const sizeClass = size === "md" ? "btn-md" : "btn-sm";

  return (
    <button className={`btn ${variantClass} ${sizeClass} ${className}`} disabled={busy || rest.disabled} {...rest}>
      {busy ? "Working…" : children}
    </button>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-8 flex items-start justify-between gap-6">
      <div>
        <h1 className="text-[1.375rem] font-semibold tracking-tight text-ink-950">{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-500">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2 pt-0.5">{actions}</div>}
    </div>
  );
}

export function Section({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section-flat">
      {title && (
        <div className="mb-4 flex items-center justify-between">
          <h2 className="section-label">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="field-label">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-ink-400">{hint}</p>}
    </div>
  );
}

const WIZARD_STEPS = ["Basics", "Audience", "Content", "Review & Send"];

export function StepBar({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <div className="mb-6 flex items-center gap-2 text-xs font-medium">
      {WIZARD_STEPS.map((label, i) => {
        const n = i + 1;
        const state = n === step ? "current" : n < step ? "done" : "upcoming";
        return (
          <div key={label} className="flex items-center gap-2">
            {i > 0 && <span className="text-ink-200">→</span>}
            <span
              className={
                state === "current"
                  ? "text-ink-950"
                  : state === "done"
                    ? "text-ink-400"
                    : "text-ink-300"
              }
            >
              {n}. {label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-sm text-ink-400">{children}</p>;
}

export function Banner({ tone = "error", children }: { tone?: "error" | "success"; children: ReactNode }) {
  const toneClass =
    tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-600";
  return <div className={`mb-6 rounded-md border px-3.5 py-2.5 text-sm ${toneClass}`}>{children}</div>;
}

export function StatTile({ label, value, tone }: { label: string; value: number | string; tone?: string }) {
  return (
    <div className="flex-1 border-l border-ink-150 px-5 py-4 first:border-l-0 first:pl-0">
      <p className="text-[11px] font-medium uppercase tracking-wider text-ink-400">{label}</p>
      <p className={`mt-1.5 text-2xl font-semibold tracking-tight ${tone ?? "text-ink-950"}`}>{value}</p>
    </div>
  );
}

export function BarRow({ label, value, max, tone = "bg-ink-800" }: { label: string; value: number; max: number; tone?: string }) {
  const pct = max > 0 ? Math.max((value / max) * 100, value > 0 ? 2 : 0) : 0;
  return (
    <div className="flex items-center gap-3 py-1.5 text-[13px]">
      <span className="w-36 shrink-0 truncate text-ink-600">{label}</span>
      <div className="h-1.5 flex-1 rounded-full bg-ink-100">
        <div className={`h-1.5 rounded-full ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="w-10 shrink-0 text-right font-medium text-ink-900">{value}</span>
    </div>
  );
}
