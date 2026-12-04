import { Bot, Calculator, CircleDashed } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatLpa } from "@/lib/parse/salary";
import { LABEL_TEXT, labelFor } from "@/lib/matching/rules";
import { WORK_MODE_LABEL } from "@/lib/format";

const TONE: Record<string, string> = {
  excellent: "bg-emerald-50 text-emerald-800 ring-emerald-600/20 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-400/20",
  good: "bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-400/20",
  moderate: "bg-amber-50 text-amber-900 ring-amber-600/20 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-400/20",
  low: "bg-muted text-muted-foreground ring-border",
};

/** Match score: number + tier label in text (tier is never conveyed by colour alone). */
export function ScoreBadge({ score, method, compact }: { score: number | null | undefined; method?: string | null; compact?: boolean }) {
  if (score == null)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <CircleDashed className="size-3" /> Not scored
      </span>
    );
  const label = labelFor(score);
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset tabular", TONE[label])}
      title={`${LABEL_TEXT[label]} · scored by ${method === "ai" ? "AI" : "rules"}`}
    >
      {score}%
      {!compact && <span className="font-normal">{LABEL_TEXT[label].replace(" Match", "")}</span>}
      {method === "ai" ? <Bot className="size-3 opacity-70" aria-label="AI analysed" /> : method ? <Calculator className="size-3 opacity-70" aria-label="Rule-based" /> : null}
    </span>
  );
}

export function SalaryText({ min, max, type, className }: { min: number | null; max: number | null; type: string; className?: string }) {
  if (type === "undisclosed" || max == null) return <span className={cn("text-muted-foreground", className)}>Not disclosed</span>;
  return (
    <span className={cn("whitespace-nowrap", className)}>
      {formatLpa(min, max)}
      {type === "estimated" && (
        <span className="ml-1 rounded bg-muted px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground" title="Estimated by the job board — not advertised by the employer">
          est.
        </span>
      )}
    </span>
  );
}

export function ModeBadge({ mode }: { mode: string }) {
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-[11px]", mode === "remote" ? "bg-primary/10 font-medium text-foreground" : "bg-muted text-muted-foreground")}>
      {WORK_MODE_LABEL[mode] ?? mode}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  if (status === "open") return null;
  return <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{status === "closed" ? "Closed" : status}</span>;
}
