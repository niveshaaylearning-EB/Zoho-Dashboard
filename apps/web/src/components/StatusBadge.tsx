const STATUS_STYLES: Record<string, { text: string; dot: string }> = {
  DRAFT: { text: "text-ink-500", dot: "bg-ink-400" },
  VALIDATING: { text: "text-amber-700", dot: "bg-amber-500" },
  READY_FOR_APPROVAL: { text: "text-blue-700", dot: "bg-blue-500" },
  APPROVED: { text: "text-accent-600", dot: "bg-accent-500" },
  SCHEDULED: { text: "text-violet-700", dot: "bg-violet-500" },
  SENDING: { text: "text-amber-700", dot: "bg-amber-500" },
  SENT: { text: "text-emerald-700", dot: "bg-emerald-500" },
  PARTIALLY_FAILED: { text: "text-orange-700", dot: "bg-orange-500" },
  FAILED: { text: "text-red-700", dot: "bg-red-500" },
  CANCELLED: { text: "text-ink-400", dot: "bg-ink-300" },
};

export function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? { text: "text-ink-500", dot: "bg-ink-400" };
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${style.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
      {status.replace(/_/g, " ")}
    </span>
  );
}
