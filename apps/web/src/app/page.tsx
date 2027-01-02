"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SECTIONS } from "@crm/shared";
import { api } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { EmptyState } from "@/components/ui";
import type { AuthUser } from "@/lib/types";
import { setUiVersion, useUiVersion } from "@/motion/uiVersion";
import { VersionSwitch } from "@/motion/VersionSwitch";
import { HomeNew } from "@/motion/HomeNew";

// Main home page — one block per section the signed-in user has been given (Access requests).
// Hiding a block is only for tidiness: each section's server routes refuse anyone without it.
// Each section block gets its own brand colour, as the website alternates its feature blocks.
const BLOCK_TONES = [
  { box: "bg-block text-on-block hover:bg-block-hover", btn: "group-hover:bg-on-block group-hover:text-block" },
  { box: "bg-terra-500 text-on-terra hover:bg-terra-600", btn: "group-hover:bg-on-terra group-hover:text-terra-600" },
  { box: "bg-sand text-on-sand hover:bg-gold-500", btn: "group-hover:bg-on-sand group-hover:text-sand" },
  { box: "bg-chip text-on-chip hover:opacity-95", btn: "group-hover:bg-on-chip group-hover:text-chip" },
];

const SECTION_HREF: Record<string, string> = {
  COMMUNICATION: "/communication",
  EMAIL_TRACKER: "/email-tracker",
  DISTRIBUTOR: "/distributor",
  CRM: "/crm",
  BUSINESS_ANALYSIS: "/business-analysis",
  EXPO: "/expo",
  MEET_GREET: "/meet-greet",
  JOBS: "/jobs",
  WHATSAPP: "/whatsapp",
  EMAIL: "/email",
};

const JOBS_CARD = {
  key: "JOBS",
  label: "Jobs",
  description: "Your private job search: openings, match scores, salaries, applications, resumes and cover letters. Only you can see this.",
};

const WHATSAPP_CARD = {
  key: "WHATSAPP",
  label: "WhatsApp",
  description: "The WhatsApp chats of both business numbers (SalesIQ and DoubleTick): read every conversation, reply from the same number, and start new chats with approved templates.",
};

const EMAIL_CARD = {
  key: "EMAIL",
  label: "Email",
  description: "The research.smallcase@ mailbox: Inbox, Queries, Complaints and every folder, each email as it was sent, replies in the same thread, and who each sender is in the client file.",
};

function greeting(): string {
  const h = Number(new Date().toLocaleString("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function HomePage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then((d) => setUser(d.user))
      .then(() => setLoaded(true))
      // Not signed in: the top bar sends you to sign-in; don't flash "no access" meanwhile.
      .catch(() => setUser(null));
  }, []);

  const visible: { key: string; label: string; description: string }[] = SECTIONS.filter((s) => user?.sections?.includes(s.key));
  // Jobs is private to one person and is not a section anyone can be given: its card appears only
  // when the server says this is that person (user.jobs), and /jobs-app refuses everyone else.
  if (user?.jobs) visible.push(JOBS_CARD);
  // WhatsApp: the same, for its two people (user.whatsapp); /api/whatsapp refuses everyone else.
  // For them it is the first card (asked 2026-12-25).
  if (user?.whatsapp) visible.unshift(WHATSAPP_CARD);
  // Email: the same two people (user.emailInbox); /api/email refuses everyone else. Next to WhatsApp.
  if (user?.emailInbox) visible.splice(user?.whatsapp ? 1 : 0, 0, EMAIL_CARD);
  const firstName = user?.name?.split(" ")[0];
  // Older version (default) or newer version with motion: picked with the switch at the top right.
  // The newer version is a preview for one person only (user.newVersion, from the server); anyone
  // else always gets the older version, and a newer-version choice left in this browser is cleared.
  const version = useUiVersion();
  const allowNew = Boolean(user?.newVersion);
  useEffect(() => {
    if (loaded && !allowNew && version === "new") setUiVersion("old");
  }, [loaded, allowNew, version]);

  if (version === "new" && allowNew) {
    return (
      <div>
        <NavBar />
        <HomeNew
          greetingLine={`${greeting()}${firstName ? `, ${firstName}` : ""}.`}
          loaded={loaded}
          cards={visible.map((s, i) => ({ ...s, href: SECTION_HREF[s.key]!, ...BLOCK_TONES[i % BLOCK_TONES.length]! }))}
        />
      </div>
    );
  }

  return (
    <div>
      <NavBar />
      <main className="mx-home-old relative mx-auto max-w-6xl px-8 py-14">
        {allowNew && <VersionSwitch className="absolute right-8 top-5" />}
        {/* Headline in the website's style: light OV Soge with a gold-highlighted phrase. */}
        <h1 className="heading-display text-[3rem] leading-[1.05] text-accent-500">
          {greeting()}
          {firstName ? `, ${firstName}` : ""}.
          <br />
          <span className="text-ink-950">
            Where would you like <span className="brand-highlight">to start</span>?
          </span>
        </h1>

        {loaded && visible.length === 0 ? (
          <div className="mt-10">
            <EmptyState>You don&apos;t have access to any section yet. Ask the admin to add one for you.</EmptyState>
          </div>
        ) : (
          <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
            {visible.map((section, i) => (
              <Link
                key={section.key}
                href={SECTION_HREF[section.key]}
                className={`group relative flex min-h-[15rem] flex-col justify-between overflow-hidden px-8 py-8 transition-colors ${BLOCK_TONES[i % BLOCK_TONES.length].box}`}
              >
                <div>
                  <p className="font-display text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">{String(i + 1).padStart(2, "0")}</p>
                  <h2 className="heading-serif mt-3 text-[2.6rem] leading-none">{section.label}</h2>
                </div>
                <div className="mt-6 flex items-end justify-between gap-6">
                  <p className="max-w-sm text-[14px] leading-relaxed opacity-90">{section.description}</p>
                  <span className={`shrink-0 border border-current px-3 py-1.5 font-display text-[13px] transition-colors ${BLOCK_TONES[i % BLOCK_TONES.length].btn}`}>
                    Open →
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
