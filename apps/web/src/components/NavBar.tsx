"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ThemeToggle } from "@/components/ThemeToggle";
import { BackButton } from "@/components/BackButton";
import { api } from "@/lib/apiClient";
import type { AuthUser } from "@/lib/types";

const NAV_ITEMS = [
  { href: "/overview", label: "Overview" },
  { href: "/communications/new", label: "Create" },
  { href: "/audience", label: "Audience" },
  { href: "/update-clients", label: "Update Clients" },
  { href: "/subscriber-export", label: "Export Subscribers" },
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
        if (section && !(data.user.sections ?? []).includes(section)) router.replace("/");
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
      .catch(() => setUser(null));
  }, [pathname, router]);

  async function logout() {
    await api.post("/api/auth/logout");
    router.push("/login");
  }

  return (
    <header className="border-b border-ink-150 bg-surface">
      <div className="mx-auto flex min-h-14 max-w-[1440px] flex-wrap items-center justify-between gap-y-1.5 px-6 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <BackButton />
          <Link href="/" className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-accent-500 text-[10px] font-semibold text-white">
              N
            </span>
            <span className="heading-display whitespace-nowrap text-sm text-ink-950">Niveshaay</span>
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
                  className={`whitespace-nowrap rounded-md px-2 py-1.5 text-[12.5px] font-medium transition-colors ${
                    active ? "bg-ink-100 text-ink-950" : "text-ink-500 hover:text-ink-900"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-ink-400">
          {user?.isAdmin && importAvailable && (
            <Link href="/data-import" className="font-medium text-accent-600 hover:text-accent-700">
              Import data
            </Link>
          )}
          {user?.isAdmin && (
            <Link href="/ai-budget" className={`hover:text-ink-700 ${pathname === "/ai-budget" ? "text-ink-900" : ""}`}>
              AI budget
            </Link>
          )}
          {user?.isAdmin && (
            <Link href="/access-requests" className={`hover:text-ink-700 ${pathname === "/access-requests" ? "text-ink-900" : ""}`}>
              Access requests
              {pendingRequests > 0 && (
                <span className="ml-1 rounded-full bg-accent-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">{pendingRequests}</span>
              )}
            </Link>
          )}
          {user && (
            <Link href="/profile" className="hover:text-ink-700" title={`${user.email} · ${user.role} — your profile`}>
              {user.email.split("@")[0]}
            </Link>
          )}
          <ThemeToggle />
          <button onClick={logout} className="btn btn-secondary btn-sm">
            Log out
          </button>
        </div>
      </div>
      {aiBudgetPaused && pathname !== "/ai-budget" && (
        <Link href="/ai-budget" className="block bg-red-600 px-8 py-2 text-center text-xs font-medium text-white hover:bg-red-700">
          This month's Claude budget is reached — Gemini is handling everything for now. Choose whether to keep using Claude →
        </Link>
      )}
    </header>
  );
}
