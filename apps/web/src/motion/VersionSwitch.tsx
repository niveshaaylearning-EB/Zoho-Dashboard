"use client";

import { setUiVersion, useUiVersion, type UiVersion } from "./uiVersion";

const OPTIONS: { v: UiVersion; label: string; hint: string }[] = [
  { v: "old", label: "Older version", hint: "The dashboard as it has always looked" },
  { v: "new", label: "Newer version", hint: "The same dashboard with smooth motion and animations" },
];

// Home page: pick the older or the newer version of the dashboard (saved on this browser).
export function VersionSwitch({ className = "" }: { className?: string }) {
  const current = useUiVersion();
  return (
    <div role="group" aria-label="Dashboard version" className={`mx-switch inline-flex border border-accent-500 ${className}`}>
      {OPTIONS.map((o) => {
        const on = current === o.v;
        return (
          <button
            key={o.v}
            type="button"
            aria-pressed={on}
            title={o.hint}
            onClick={() => setUiVersion(o.v)}
            className={`px-3 py-1.5 font-display text-[12.5px] transition-colors ${
              on ? "bg-accent-500 text-on-accent" : "text-accent-500 hover:bg-accent-100"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
