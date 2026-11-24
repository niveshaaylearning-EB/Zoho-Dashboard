// Status chips in the website's tag style (square, uppercase, OV Soge): ink for waiting on a
// person, green for approved/scheduled/sent, sand for in progress, terracotta for failures.
const STATUS_STYLES: Record<string, string> = {
  DRAFT: "border border-ink-300 text-ink-600",
  VALIDATING: "bg-sand text-on-sand",
  READY_FOR_APPROVAL: "bg-chip text-on-chip",
  APPROVED: "bg-block text-on-block",
  SCHEDULED: "bg-block text-on-block",
  SENDING: "bg-sand text-on-sand",
  SENT: "border border-accent-500 text-accent-600",
  PARTIALLY_FAILED: "bg-terra-100 text-terra-700",
  FAILED: "bg-terra-500 text-on-terra",
  CANCELLED: "bg-ink-100 text-ink-500",
};

export function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? "border border-ink-300 text-ink-600";
  return (
    <span className={`inline-block whitespace-nowrap px-2 py-[3px] font-display text-[10.5px] font-semibold uppercase tracking-[0.08em] ${style}`}>
      {status.replace(/_/g, " ")}
    </span>
  );
}
