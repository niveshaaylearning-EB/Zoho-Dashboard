"use client";

import { useEffect } from "react";
import { useTheme } from "next-themes";

/**
 * Inside the Niveshaay app: follow its light/dark switch. The frame opens with ?theme=, and later
 * switches arrive as messages — believed only from the app's own address (origin).
 */
export function HubBridge({ origin }: { origin: string }) {
  const { setTheme } = useTheme();
  useEffect(() => {
    const first = new URLSearchParams(window.location.search).get("theme");
    if (first === "dark" || first === "light") setTheme(first);
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== origin || e.data?.type !== "niveshaay-theme") return;
      if (e.data.theme === "dark" || e.data.theme === "light") setTheme(e.data.theme);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, setTheme]);
  return null;
}
