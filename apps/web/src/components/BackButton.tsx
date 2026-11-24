"use client";

import { usePathname, useRouter } from "next/navigation";

/** One level up the address: /expo/events/123 → /expo/events; a section's own page → home. */
function parentOf(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts.length <= 1 ? "/" : `/${parts.slice(0, -1).join("/")}`;
}

/**
 * "Back" on every page except home: goes to the previous page when there is one in this tab,
 * otherwise one level up (so it still works on a page opened from a link or a new tab).
 */
export function BackButton() {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  if (pathname === "/") return null;

  function goBack() {
    const cameFromHere = typeof document !== "undefined" && document.referrer.startsWith(window.location.origin);
    if (window.history.length > 1 && cameFromHere) router.back();
    else router.push(parentOf(pathname));
  }

  return (
    <button
      type="button"
      onClick={goBack}
      className="flex h-7 items-center gap-1 rounded-md border border-ink-200 bg-surface px-2 text-xs font-medium text-ink-600 transition-colors hover:border-ink-300 hover:text-ink-900"
      title="Go back"
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M15 18l-6-6 6-6" />
      </svg>
      Back
    </button>
  );
}
