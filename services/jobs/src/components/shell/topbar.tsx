"use client";

import { useState } from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { Bell, LogOut, Menu, Moon, Search, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { NavLinks } from "./nav";
import { ScanButton } from "./scan-button";
import { logout } from "@/app/actions/auth";
import { withBase } from "@/lib/base-path";

// hub: inside the Niveshaay app, whose own top bar has the theme switch and sign-out.
export function Topbar({ unread, hub = false }: { unread: number; hub?: boolean }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur md:px-5">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger render={<Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" />}>
          <Menu />
        </SheetTrigger>
        <SheetContent side="left" className="w-64 p-3">
          <SheetHeader className="px-1">
            <SheetTitle>Career Command Centre</SheetTitle>
          </SheetHeader>
          <NavLinks unread={unread} onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
      <form action={withBase("/jobs")} className="relative max-w-md flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input name="q" placeholder="Search jobs, companies, skills…" className="pl-8" aria-label="Search jobs" />
      </form>
      <div className="ml-auto flex items-center gap-1">
        <ScanButton />
        <Button variant="ghost" size="icon" aria-label="Notifications" render={<Link href="/notifications" />} className="relative">
          <Bell />
          {unread > 0 && <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />}
        </Button>
        {!hub && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Toggle dark mode"
              onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            >
              <Sun className="hidden dark:block" />
              <Moon className="dark:hidden" />
            </Button>
            <form action={logout}>
              <Button variant="ghost" size="icon" aria-label="Sign out" type="submit">
                <LogOut />
              </Button>
            </form>
          </>
        )}
      </div>
    </header>
  );
}
