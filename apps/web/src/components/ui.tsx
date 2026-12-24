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
    <div className="mb-9 flex flex-wrap items-end justify-between gap-6">
      <div className="max-w-3xl">
        <h1 className="heading-display text-[2.15rem] leading-[1.1] text-ink-950">{title}</h1>
        {description && <p className="mt-2 text-[15px] leading-relaxed text-ink-600">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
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
    tone === "success" ? "border-emerald-600 bg-emerald-50 text-emerald-700" : "border-red-600 bg-red-50 text-red-700";
  return <div className={`mb-6 border-l-4 px-4 py-3 text-sm ${toneClass}`}>{children}</div>;
}

// A solid green figure tile with sand type, like the website's "₹2041.92 Cr" tiles. A red tone
// (something needs attention) turns the tile terracotta instead.
export function StatTile({ label, value, tone }: { label: string; value: number | string; tone?: string }) {
  const alert = tone?.includes("red");
  return (
    <div className={`px-5 py-4 ${alert ? "bg-terra-500 text-on-terra" : "bg-block text-on-block"}`}>
      {/* data-mx-count: the newer version counts the figure up once (motion/MotionRuntime); no effect otherwise. */}
      <p data-mx-count="" className="font-display text-[2rem] leading-none tracking-[-0.02em]">{value}</p>
      <p className="mt-2 text-[13px] opacity-90">{label}</p>
    </div>
  );
}

export function BarRow({ label, value, max, tone = "bg-cobalt-500" }: { label: string; value: number; max: number; tone?: string }) {
  const pct = max > 0 ? Math.max((value / max) * 100, value > 0 ? 2 : 0) : 0;
  return (
    <div className="flex items-center gap-3 py-1.5 text-[13px]">
      <span className="w-36 shrink-0 truncate text-ink-600">{label}</span>
      <div className="h-2 flex-1 bg-ink-100">
        <div className={`h-2 ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="w-10 shrink-0 text-right font-medium text-ink-900">{value}</span>
    </div>
  );
}
