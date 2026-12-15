"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import {
  LayoutDashboard,
  Database,
  Radar,
  ShieldCheck,
  Copy,
  KanbanSquare,
  Send,
  Mail,
  MailCheck,
  Upload,
  Download,
  Settings,
  LogOut,
  Menu,
  UserRound,
} from "lucide-react";
import { api, clearSession, EMBEDDED, getToken, getUser, setSession, type User } from "@/lib/api";
import { WhatsAppSetup } from "@/components/app/whatsapp-setup";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/prospects", label: "Prospect Database", icon: Database },
  { href: "/discovery", label: "Discovery Control", icon: Radar },
  { href: "/verification", label: "Verification Queue", icon: ShieldCheck },
  { href: "/duplicates", label: "Duplicates", icon: Copy },
  { href: "/pipeline", label: "Sales Pipeline", icon: KanbanSquare },
  { href: "/communications", label: "Send Communication", icon: Send },
  { href: "/email-templates", label: "Email Templates", icon: Mail },
  { href: "/sent-emails", label: "Sent Emails", icon: MailCheck },
  { href: "/imports", label: "Imports", icon: Upload },
  { href: "/exports", label: "Exports & Reports", icon: Download },
  { href: "/settings", label: "Settings & Compliance", icon: Settings },
];

const UserCtx = createContext<User | null>(null);
const SetUserCtx = createContext<(u: User) => void>(() => {});
export const useCurrentUser = () => useContext(UserCtx);
/** Replace the signed-in user's profile everywhere (e.g. after changing the WhatsApp number). */
export const useSetCurrentUser = () => useContext(SetUserCtx);

export function hasRole(user: User | null, ...roles: string[]) {
  return !!user && (user.role === "admin" || roles.includes(user.role));
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (EMBEDDED) {
      // Signed in by the Niveshaay app; /auth/me identifies who (a 401 goes back to its login).
      api<User>("/auth/me").then((u) => {
        setUser(u);
        setReady(true);
      }).catch(() => {});
      return;
    }
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    setUser(getUser());
    setReady(true);
    // Refresh the stored profile (e.g. WhatsApp number) from the server.
    api<User>("/auth/me").then((u) => {
      const token = getToken();
      if (token) setSession(token, u);
      setUser(u);
    }).catch(() => {});
  }, [router]);

  useEffect(() => setOpen(false), [pathname]);

  const updateUser = (u: User) => {
    const t = getToken();
    if (t) setSession(t, u);
    setUser(u);
  };

  if (!ready) return null;
  // Compulsory once: until the server confirms a verified number, nothing else is shown (the API refuses data too).
  // null = server says no verified number (undefined = old cached profile, wait for /auth/me).
  if (user && user.whatsapp_verified_at === null) {
    return <WhatsAppSetup user={user} onDone={updateUser} />;
  }

  const nav = (
    <nav className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground",
              active && "bg-sidebar-accent font-medium text-sidebar-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <UserCtx.Provider value={user}>
     <SetUserCtx.Provider value={updateUser}>
      <div className="flex min-h-screen">
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r bg-sidebar p-3 lg:flex">
          <Brand />
          <div className="mt-4 flex-1 overflow-y-auto">{nav}</div>
          <UserBox user={user} />
        </aside>
        {open && (
          <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setOpen(false)}>
            <aside className="flex h-full w-64 flex-col bg-sidebar p-3" onClick={(e) => e.stopPropagation()}>
              <Brand />
              <div className="mt-4 flex-1 overflow-y-auto">{nav}</div>
              <UserBox user={user} />
            </aside>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col lg:pl-60">
          <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b bg-background/90 px-4 backdrop-blur lg:hidden">
            <Button variant="ghost" size="icon-sm" onClick={() => setOpen(true)} aria-label="Open navigation">
              <Menu />
            </Button>
            <Brand compact />
          </header>
          <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">{children}</main>
        </div>
      </div>
     </SetUserCtx.Provider>
    </UserCtx.Provider>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2 px-1">
      <div className="grid size-7 place-items-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">N</div>
      <div className="leading-tight">
        <div className="text-sm font-semibold">Niveshaay</div>
        {!compact && <div className="text-[11px] text-muted-foreground">Distributor Intelligence</div>}
      </div>
    </div>
  );
}

function UserBox({ user }: { user: User | null }) {
  const router = useRouter();
  // Embedded: profile, WhatsApp number and sign-out all live in the Niveshaay app's top bar.
  if (EMBEDDED) {
    return (
      <div className="mt-3 border-t px-1 pt-3">
        <div className="flex items-center gap-1.5 truncate text-sm font-medium"><UserRound className="size-3.5 shrink-0" aria-hidden />{user?.full_name}</div>
        <div className="truncate text-xs text-muted-foreground">Distributor role: {user?.role}</div>
      </div>
    );
  }
  return (
    <div className="mt-3 border-t pt-3">
      <Link href="/profile" className="block rounded-lg px-1 py-1 hover:bg-sidebar-accent" title="My profile">
        <div className="flex items-center gap-1.5 truncate text-sm font-medium"><UserRound className="size-3.5 shrink-0" aria-hidden />{user?.full_name}</div>
        <div className="truncate text-xs text-muted-foreground">{user?.email} · {user?.role}</div>
        {user?.whatsapp_phone && <div className="truncate text-xs text-muted-foreground">WhatsApp {user.whatsapp_phone}</div>}
      </Link>
      <Button
        variant="ghost"
        size="sm"
        className="mt-2 w-full justify-start"
        onClick={() => {
          clearSession();
          router.replace("/login");
        }}
      >
        <LogOut /> Sign out
      </Button>
    </div>
  );
}
