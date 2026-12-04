"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bell,
  Bookmark,
  Building2,
  FileText,
  IndianRupee,
  KanbanSquare,
  LayoutDashboard,
  Radar,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/jobs", label: "Discover Jobs", icon: Search },
  { href: "/recommended", label: "Recommended Jobs", icon: Sparkles },
  { href: "/saved", label: "Saved Jobs", icon: Bookmark },
  { href: "/tracker", label: "Application Tracker", icon: KanbanSquare },
  { href: "/resumes", label: "Resume Studio", icon: FileText },
  { href: "/companies", label: "Company Intelligence", icon: Building2 },
  { href: "/salary", label: "Salary Intelligence", icon: IndianRupee },
  { href: "/notifications", label: "Notifications", icon: Bell },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/sources", label: "Sources & Scans", icon: Radar },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function NavLinks({ unread, onNavigate }: { unread: number; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-0.5">
      {NAV.map((item) => {
        const active = item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(item.href + "/");
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors",
              active ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span className="truncate">{item.label}</span>
            {item.href === "/notifications" && unread > 0 && (
              <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] font-medium leading-4 text-primary-foreground tabular">{unread > 99 ? "99+" : unread}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
