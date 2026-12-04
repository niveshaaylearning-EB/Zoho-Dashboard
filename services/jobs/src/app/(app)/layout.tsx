import { BriefcaseBusiness } from "lucide-react";
import { requireAuth } from "@/lib/auth";
import { hubMode } from "@/lib/hub-auth";
import { unreadCount } from "@/lib/notify";
import { NavLinks } from "@/components/shell/nav";
import { Topbar } from "@/components/shell/topbar";

export const dynamic = "force-dynamic";
// Server actions on these pages (scan now, AI analysis, document generation) can run for minutes.
// On serverless hosts this is the function time limit; raise or lower it to your plan's maximum.
export const maxDuration = 300;

export default async function AppLayout({ children }: LayoutProps<"/">) {
  await requireAuth();
  const unread = await unreadCount();
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar p-3 md:flex">
        <div className="mb-4 flex items-center gap-2 px-1.5 pt-1">
          <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <BriefcaseBusiness className="size-4" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">Career Command</div>
            <div className="text-[11px] text-muted-foreground">Finance & Ops job search</div>
          </div>
        </div>
        <NavLinks unread={unread} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar unread={unread} hub={hubMode()} />
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-3 md:p-5">{children}</main>
      </div>
    </div>
  );
}
