"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellRing, Briefcase, CalendarClock, CheckCheck, IndianRupee, Laptop, ListChecks, Radar, Star, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { clearReadNotifications, markNotificationsRead } from "@/app/actions/settings";

export type NotificationItem = {
  id: number;
  type: string;
  title: string;
  body: string | null;
  href: string | null;
  createdAt: string;
  readAt: string | null;
  channelsSent: Record<string, string>;
};

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  high_match: Star,
  high_salary: IndianRupee,
  remote_match: Laptop,
  preferred_company: Briefcase,
  job_digest: ListChecks,
  follow_up: BellRing,
  interview: CalendarClock,
  scan: Radar,
  system: TriangleAlert,
};

export function NotificationActions({ unread, read }: { unread: number; read: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="flex gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending || !unread}
        onClick={() =>
          start(async () => {
            const res = await markNotificationsRead("all");
            if (!res.ok) toast.error(res.error);
            router.refresh();
          })
        }
      >
        <CheckCheck /> Mark all read
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={pending || !read}
        onClick={() => {
          if (!confirm(`Delete ${read} read notification(s)?`)) return;
          start(async () => {
            const res = await clearReadNotifications();
            if (!res.ok) toast.error(res.error);
            router.refresh();
          });
        }}
      >
        <Trash2 /> Clear read
      </Button>
    </div>
  );
}

export function NotificationList({ items }: { items: NotificationItem[] }) {
  const router = useRouter();
  const [, start] = useTransition();
  const markRead = (id: number) =>
    start(async () => {
      await markNotificationsRead([id]);
      router.refresh();
    });

  if (!items.length) return <p className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">Nothing here yet. Alerts appear after scans find strong matches, and before follow-ups and interviews.</p>;

  return (
    <ul className="divide-y rounded-lg border">
      {items.map((n) => {
        const Icon = ICONS[n.type] ?? BellRing;
        const unread = !n.readAt;
        const channels = Object.entries(n.channelsSent ?? {});
        const content = (
          <>
            <Icon className={cn("mt-0.5 size-4 shrink-0", unread ? "text-primary" : "text-muted-foreground")} />
            <div className="min-w-0 flex-1">
              <div className={cn("text-sm", unread && "font-medium")}>{n.title}</div>
              {n.body && <div className="mt-0.5 line-clamp-3 text-xs whitespace-pre-line text-muted-foreground">{n.body}</div>}
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                <span>{fmtDateTime(n.createdAt)}</span>
                {channels.map(([ch, status]) => (
                  <span key={ch} className={cn(status !== "sent" && "text-destructive")} title={status}>
                    {ch}: {status === "sent" ? "sent" : status.startsWith("failed") ? "failed (hover for details)" : status}
                  </span>
                ))}
              </div>
            </div>
            {unread && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
          </>
        );
        return (
          <li key={n.id} className={cn(unread && "bg-primary/[0.03]")}>
            {n.href ? (
              <Link href={n.href} onClick={() => unread && markRead(n.id)} className="flex items-start gap-3 p-3 hover:bg-muted/40">
                {content}
              </Link>
            ) : (
              <button onClick={() => unread && markRead(n.id)} className="flex w-full items-start gap-3 p-3 text-left hover:bg-muted/40">
                {content}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
