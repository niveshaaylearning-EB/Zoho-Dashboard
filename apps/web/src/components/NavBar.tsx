"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ThemeToggle } from "@/components/ThemeToggle";
import { BackButton } from "@/components/BackButton";
import { api, ApiError } from "@/lib/apiClient";
import type { AuthUser } from "@/lib/types";

const NAV_ITEMS = [
  { href: "/overview", label: "Overview" },
  { href: "/communications/new", label: "Create" },
  { href: "/audience", label: "Audience" },
  { href: "/update-clients", label: "Update Clients" },
  { href: "/subscriber-export", label: "Export Subscribers" },
  { href: "/birthday-export", label: "Birthday Export" },
  { href: "/campaign-export", label: "Campaign Export" },
  { href: "/suppression-list", label: "Suppression List" },
  { href: "/test-recipients", label: "Test Recipients" },
  { href: "/content", label: "Content" },
  { href: "/communications", label: "History" },
  { href: "/analytics", label: "Analytics" },
  { href: "/templates", label: "Templates" },
];

// Which home-page section a page belongs to. Pages that belong to no section (home, profile,
// admin pages) return null. Everything not listed is a Communication page.
const UNSECTIONED = new Set(["/", "/profile", "/access-requests", "/ai-budget", "/data-import", "/login"]);
function sectionOf(pathname: string): string | null {
  if (UNSECTIONED.has(pathname)) return null;
  if (pathname === "/email-tracker" || pathname.startsWith("/email-tracker/")) return "EMAIL_TRACKER";
  if (pathname === "/distributor" || pathname.startsWith("/distributor/")) return "DISTRIBUTOR";
  if (pathname === "/expo" || pathname.startsWith("/expo/")) return "EXPO";
  if (pathname === "/meet-greet" || pathname.startsWith("/meet-greet/")) return "MEET_GREET";
  if (pathname === "/crm" || pathname.startsWith("/crm/")) return "CRM";
  if (pathname === "/business-analysis" || pathname.startsWith("/business-analysis/")) return "BUSINESS_ANALYSIS";
  // Not a grantable section: only the Jobs owner (user.jobs) may be here.
  if (pathname === "/jobs" || pathname.startsWith("/jobs/")) return "JOBS";
  // Not a grantable section either: only its two people (user.whatsapp).
  if (pathname === "/whatsapp" || pathname.startsWith("/whatsapp/")) return "WHATSAPP";
  // The same two people only (user.emailInbox).
  if (pathname === "/email" || pathname.startsWith("/email/")) return "EMAIL";
  return "COMMUNICATION";
}

export function NavBar() {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [pendingRequests, setPendingRequests] = useState(0);
  // Admin only: Claude paused because this month's AI budget was reached — shown as a banner on
  // every page until the admin chooses on /ai-budget (keep Claude with a new limit, or Gemini).
  const [aiBudgetPaused, setAiBudgetPaused] = useState(false);
  // Admin only, and only on a new server waiting for its one-time data import.
  const [importAvailable, setImportAvailable] = useState(false);

  useEffect(() => {
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then((data) => {
        setUser(data.user);
        // A WhatsApp number is compulsory (login codes go there too). Accounts from before it was
        // collected at access-request time add it once, on their profile, before anything else.
        if ((!data.user.whatsappPhone || !data.user.phoneVerified) && pathname !== "/profile") router.replace("/profile");
        // A section page opened without that section (typed URL, old bookmark): back to home.
        // Convenience only — the section's API already refuses to return any of its data.
        const section = sectionOf(pathname ?? "/");
        if (
          section === "JOBS"
            ? !data.user.jobs
            : section === "WHATSAPP"
              ? !data.user.whatsapp
              : section === "EMAIL"
                ? !data.user.emailInbox
                : section && !(data.user.sections ?? []).includes(section)
        )
          router.replace("/");
        if (data.user.isAdmin) {
          api
            .get<{ users: { status: string }[] }>("/api/access-requests")
            .then((d) => setPendingRequests(d.users.filter((u) => u.status === "PENDING").length))
            .catch(() => setPendingRequests(0));
          api
            .get<{ mode: string }>("/api/ai-budget")
            .then((d) => setAiBudgetPaused(d.mode === "PAUSED"))
            .catch(() => setAiBudgetPaused(false));
          api
            .get<{ available: boolean }>("/api/data-import")
            .then((d) => setImportAvailable(d.available))
            .catch(() => setImportAvailable(false));
        }
      })
      .catch((err) => {
        setUser(null);
        // Signed out or session expired (sessions last 12 hours): go to sign-in, then come back here.
        if (err instanceof ApiError && err.status === 401 && pathname !== "/login") {
          router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        }
      });
  }, [pathname, router]);

  async function logout() {
    await api.post("/api/auth/logout");
    router.push("/login");
  }

  return (
    <header className="border-b border-accent-500/20 bg-cream-50">
      <div className="mx-auto flex min-h-16 max-w-[1440px] flex-wrap items-center justify-between gap-y-1.5 px-6 py-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <BackButton />
          <Link href="/" className="flex items-center gap-2">
            <span className="brand-logo h-9 text-accent-500" role="img" aria-label="Niveshaay" />
          </Link>
          {/* The menu below is all Communication pages, so it only appears inside that section. */}
          {sectionOf(pathname ?? "/") === "COMMUNICATION" && (
          <nav className="flex flex-wrap items-center gap-0.5">
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/communications"
                  ? pathname === "/communications" || /^\/communications\/(?!new$)[^/]+$/.test(pathname ?? "")
                  : pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`whitespace-nowrap border-b-2 px-2 py-1.5 font-display text-[14px] transition-colors ${
                    active ? "border-terra-500 text-ink-950" : "border-transparent text-ink-600 hover:text-terra-500"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          )}
        </div>
        <div className="flex items-center gap-3">
          {user?.isAdmin && importAvailable && (
            <Link href="/data-import" className="font-display text-[13.5px] text-accent-500 underline underline-offset-4">
              Import data
            </Link>
          )}
          <ThemeToggle />
          {user && <AccountMenu user={user} pendingRequests={pendingRequests} onLogout={logout} pathname={pathname ?? "/"} />}
        </div>
      </div>
      {aiBudgetPaused && pathname !== "/ai-budget" && (
        <Link href="/ai-budget" className="block bg-red-600 px-8 py-2 text-center text-xs font-medium text-surface hover:bg-red-700">
          This month's Claude budget is reached — Gemini is handling everything for now. Choose whether to keep using Claude →
        </Link>
      )}
    </header>
  );
}

/** The account menu (top right): admin pages, profile and log out, tucked away so the section's own
 * menu always has room on one line. */
function AccountMenu({ user, pendingRequests, onLogout, pathname }: { user: AuthUser; pendingRequests: number; onLogout: () => void; pathname: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const initials = (user.name || user.email).split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  const item = "flex items-center justify-between px-4 py-2.5 font-display text-[14px] text-ink-800 hover:bg-accent-100 hover:text-accent-600";

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 border border-accent-500 py-1 pl-1 pr-2.5 text-accent-500 transition-colors hover:bg-accent-100"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="flex h-6 w-6 items-center justify-center bg-accent-500 font-display text-[11px] font-semibold text-on-accent">{initials}</span>
        <span className="font-display text-[13.5px]">{user.name?.split(" ")[0] || user.email.split("@")[0]}</span>
        {pendingRequests > 0 && <span className="rounded-full bg-terra-500 px-1.5 text-[10px] font-semibold text-on-terra">{pendingRequests}</span>}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-64 border border-accent-500/30 bg-surface py-1 shadow-[0_12px_32px_rgba(44,46,43,0.14)]">
          <div className="border-b border-accent-500/15 px-4 py-3">
            <p className="font-display text-[15px] text-ink-950">{user.name}</p>
            <p className="truncate text-xs text-ink-500">
              {user.email} · {user.isAdmin ? "Admin" : user.role.charAt(0) + user.role.slice(1).toLowerCase()}
            </p>
          </div>
          <Link href="/profile" className={item} role="menuitem">
            Profile
          </Link>
          {user.isAdmin && (
            <>
              <Link href="/access-requests" className={item} role="menuitem">
                Access requests
                {pendingRequests > 0 && <span className="rounded-full bg-gold-500 px-1.5 text-[10px] font-semibold text-ink-950">{pendingRequests}</span>}
              </Link>
              <Link href="/ai-budget" className={item} role="menuitem">
                AI budget
              </Link>
            </>
          )}
          <button type="button" onClick={onLogout} className={`${item} w-full border-t border-accent-500/15 text-left`} role="menuitem">
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
