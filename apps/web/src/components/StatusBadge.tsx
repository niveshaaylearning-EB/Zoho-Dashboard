// Brand palette for status variety (terracotta/gold/navy/olive) — red stays reserved for
// failure states since that convention is worth more than brand consistency there.
const STATUS_STYLES: Record<string, { text: string; dot: string }> = {
  DRAFT: { text: "text-ink-500", dot: "bg-ink-400" },
  VALIDATING: { text: "text-gold-600", dot: "bg-gold-500" },
  READY_FOR_APPROVAL: { text: "text-navy-600", dot: "bg-navy-500" },
  APPROVED: { text: "text-accent-600", dot: "bg-accent-500" },
  SCHEDULED: { text: "text-navy-600", dot: "bg-navy-500" },
  SENDING: { text: "text-gold-600", dot: "bg-gold-500" },
  SENT: { text: "text-olive-600", dot: "bg-olive-500" },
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
