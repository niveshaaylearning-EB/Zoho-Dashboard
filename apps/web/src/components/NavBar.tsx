"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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

export function NavBar() {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then((data) => setUser(data.user))
      .catch(() => setUser(null));
  }, []);

  async function logout() {
    await api.post("/api/auth/logout");
    router.push("/login");
  }

  return (
    <header className="border-b border-ink-150 bg-white">
      <div className="mx-auto flex min-h-14 max-w-7xl flex-wrap items-center justify-between gap-y-1.5 px-8 py-2">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
          <Link href="/" className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-accent-500 text-[10px] font-semibold text-white">
              N
            </span>
            <span className="heading-display whitespace-nowrap text-sm text-ink-950">Niveshaay</span>
          </Link>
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
                  className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                    active ? "bg-ink-100 text-ink-950" : "text-ink-500 hover:text-ink-900"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-3 text-xs text-ink-400">
          {user && (
            <Link href="/profile" className="hover:text-ink-700">
              {user.email} <span className="text-ink-300">·</span> {user.role}
            </Link>
          )}
          <button onClick={logout} className="btn btn-secondary btn-sm">
            Log out
          </button>
        </div>
      </div>
    </header>
  );
}
