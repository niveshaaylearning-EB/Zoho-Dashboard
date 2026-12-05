"use client";

import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The browser's Navigation API (all current browsers); only the one field used here. */
type NavigationLike = { canGoBack?: boolean };

/**
 * Back to the screen this page was opened from, as it was (same list, filters, page and scroll).
 * `navigation.canGoBack` covers only this frame's own earlier pages, so it is false when the page
 * was opened directly (an alert link, a fresh load): then, and in a browser without the Navigation
 * API, go to `fallback` instead of leaving Jobs.
 */
export function BackButton({ fallback = "/jobs" }: { fallback?: string }) {
  const router = useRouter();
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
        if (nav?.canGoBack === true) router.back();
        else router.push(fallback);
      }}
    >
      <ChevronLeft /> Back
    </Button>
  );
}
