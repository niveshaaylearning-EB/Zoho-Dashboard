import Link from "next/link";
import { desc, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { channelStatus } from "@/lib/notify";
import { getPrefs } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/stat-tile";
import { NotificationActions, NotificationList, type NotificationItem } from "@/components/notifications/notification-list";

export const metadata = { title: "Notifications" };

const FILTERS = [
  { key: "all", label: "All", types: null },
  { key: "unread", label: "Unread", types: null },
  { key: "jobs", label: "Job alerts", types: ["high_match", "high_salary", "remote_match", "preferred_company", "job_digest"] },
  { key: "reminders", label: "Reminders", types: ["follow_up", "interview"] },
  { key: "system", label: "Scans & system", types: ["scan", "system"] },
] as const;

export default async function NotificationsPage({ searchParams }: PageProps<"/notifications">) {
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.filter) ?? FILTERS[0];
  const db = await getDb();
  const n = schema.notifications;
  let where: SQL | undefined;
  if (filter.key === "unread") where = isNull(n.readAt);
  else if (filter.types) where = inArray(n.type, [...filter.types]);
  const [rows, [counts], prefs] = await Promise.all([
    db.select().from(n).where(where).orderBy(desc(n.createdAt)).limit(300),
    db.select({ unread: sql<number>`count(*) filter (where ${n.readAt} is null)::int`, read: sql<number>`count(*) filter (where ${n.readAt} is not null)::int` }).from(n),
    getPrefs(),
  ]);
  const ch = channelStatus();
  const np = prefs.notificationPrefs;
  const items: NotificationItem[] = rows.map((r) => ({
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body,
    href: r.href,
    createdAt: r.createdAt.toISOString(),
    readAt: r.readAt?.toISOString() ?? null,
    channelsSent: r.channelsSent,
  }));
  const channelLine = (["email", "telegram", "whatsapp"] as const).map((c) => {
    const on = np[c];
    const configured = ch[c];
    return { c, text: !configured ? "not configured" : on ? "on" : "off", ok: configured && on };
  });

  return (
    <>
      <PageHeader title="Notifications" description="Job alerts, follow-up and interview reminders, and scan problems." actions={<NotificationActions unread={counts.unread} read={counts.read} />} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-lg border p-0.5">
          {FILTERS.map((f) => (
            <Link key={f.key} href={`/notifications?filter=${f.key}`} className={cn("rounded-md px-2.5 py-1 text-xs", filter.key === f.key ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
              {f.label}
              {f.key === "unread" && counts.unread ? ` (${counts.unread})` : ""}
            </Link>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap gap-3 text-xs text-muted-foreground">
          <span>Dashboard: on</span>
          {channelLine.map((l) => (
            <span key={l.c} className={cn(l.ok && "text-foreground")}>
              {l.c[0].toUpperCase() + l.c.slice(1)}: {l.text}
            </span>
          ))}
          <Link href="/settings?tab=notifications" className="underline hover:text-foreground">
            Alert settings
          </Link>
        </div>
      </div>
      <NotificationList items={items} />
      <p className="mt-3 text-xs text-muted-foreground">
        Alerts fire once per job, for the first rule it meets: a strong match (score ≥ {np.highMatchThreshold}); an advertised salary ≥ ₹{np.highSalaryLpa} LPA with a score ≥ 50
        {np.notifyPreferredCompany ? "; a target-company opening with a score ≥ 60" : ""}
        {np.notifyRemote ? "; a remote job with a score ≥ 70" : ""}.
      </p>
    </>
  );
}
