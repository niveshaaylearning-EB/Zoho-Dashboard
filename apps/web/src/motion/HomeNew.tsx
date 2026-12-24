"use client";

import type { CSSProperties } from "react";
import Link from "next/link";
import { EmptyState } from "@/components/ui";
import { VersionSwitch } from "./VersionSwitch";

// The NEWER VERSION of the home page: the same sections, links, colours and words as the older one
// (app/page.tsx), with motion — the headline rises in word by word, the gold highlight sweeps in,
// the section blocks come in one after another, and with a mouse each block gets a light that
// follows the pointer, a small lift, a line tracing its border and a gently magnetic "Open →"
// (styles in motion.css). Nothing keeps moving once the page has arrived.

type Card = { key: string; label: string; description: string; href: string; box: string; btn: string };

// Each word its own inline block (so it can rise in on its own); ordinary spaces between them keep
// the headline wrapping exactly as before.
function Words({ text, from }: { text: string; from: number }) {
  const words = text.split(" ").filter(Boolean);
  return (
    <>
      {words.map((w, i) => (
        <span key={i}>
          <span className="mx-word" style={{ "--i": from + i } as CSSProperties}>{w}</span>
          {i < words.length - 1 ? " " : ""}
        </span>
      ))}
    </>
  );
}

export function HomeNew({ greetingLine, loaded, cards }: { greetingLine: string; loaded: boolean; cards: Card[] }) {
  const greetWords = greetingLine.split(" ").length;
  return (
    <main className="mx-home relative mx-auto max-w-6xl px-8 py-14">
      <div className="mx-glow" aria-hidden="true"><span /><span /></div>
      <VersionSwitch className="mx-fade absolute right-8 top-5 z-10" />
      <h1 className="heading-display relative z-[1] text-[3rem] leading-[1.05] text-accent-500" aria-label={`${greetingLine} Where would you like to start?`}>
        <span aria-hidden="true">
          <Words text={greetingLine} from={0} />
          <br />
          <span className="text-ink-950">
            <Words text="Where would you like" from={greetWords} />{" "}
            <span className="brand-highlight mx-highlight" style={{ "--mx-hl-delay": `${380 + (greetWords + 4) * 55}ms` } as CSSProperties}>
              <Words text="to start" from={greetWords + 4} />
            </span>
            <span className="mx-word" style={{ "--i": greetWords + 6 } as CSSProperties}>?</span>
          </span>
        </span>
      </h1>

      {loaded && cards.length === 0 ? (
        <div className="mx-fade relative z-[1] mt-10" style={{ "--mx-delay": "300ms" } as CSSProperties}>
          <EmptyState>You don&apos;t have access to any section yet. Ask the admin to add one for you.</EmptyState>
        </div>
      ) : (
        <div className="relative z-[1] mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
          {cards.map((c, i) => (
            <Link
              key={c.key}
              href={c.href}
              data-mx-spot=""
              style={{ "--i": i } as CSSProperties}
              className={`mx-card group relative flex min-h-[15rem] flex-col justify-between overflow-hidden px-8 py-8 transition-colors ${c.box}`}
            >
              {/* The pointer light and the border trace (motion.css); purely decorative. */}
              <span className="mx-spot" aria-hidden="true" />
              <span className="mx-edge mx-edge-t" aria-hidden="true" />
              <span className="mx-edge mx-edge-r" aria-hidden="true" />
              <span className="mx-edge mx-edge-b" aria-hidden="true" />
              <span className="mx-edge mx-edge-l" aria-hidden="true" />
              <div className="relative">
                <p className="font-display text-[11px] font-semibold uppercase tracking-[0.16em] opacity-80">{String(i + 1).padStart(2, "0")}</p>
                <h2 className="heading-serif mt-3 text-[2.6rem] leading-none">{c.label}</h2>
              </div>
              <div className="relative mt-6 flex items-end justify-between gap-6">
                <p className="max-w-sm text-[14px] leading-relaxed opacity-90">{c.description}</p>
                <span data-mx-magnet="" className={`mx-magnet shrink-0 border border-current px-3 py-1.5 font-display text-[13px] transition-colors ${c.btn}`}>
                  Open <span className="mx-arrow">→</span>
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
