"use client";

import { useSyncExternalStore } from "react";
import { UI_VERSION_KEY } from "./uiVersionScript";

// Which look the dashboard uses on this browser: the older version (default; the dashboard exactly as
// it was) or the newer version with motion. Saved in localStorage and applied as
// <html data-ui="new"> before the page paints (layout.tsx), so a page never flashes the other look.
// Everything the newer version adds (motion.css, MotionRuntime) only acts under that attribute.
export type UiVersion = "old" | "new";

const KEY = UI_VERSION_KEY;
const EVENT = "ui-version-change";

export function readUiVersion(): UiVersion {
  return typeof document !== "undefined" && document.documentElement.getAttribute("data-ui") === "new" ? "new" : "old";
}

export function setUiVersion(v: UiVersion): void {
  try {
    if (v === "new") localStorage.setItem(KEY, "new");
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  if (v === "new") document.documentElement.setAttribute("data-ui", "new");
  else document.documentElement.removeAttribute("data-ui");
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  // Switched in another tab: follow it here too.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {
      /* ignore */
    }
    if (saved === "new") document.documentElement.setAttribute("data-ui", "new");
    else document.documentElement.removeAttribute("data-ui");
    onChange();
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export const subscribeUiVersion = subscribe;

export function useUiVersion(): UiVersion {
  return useSyncExternalStore(subscribe, readUiVersion, () => "old");
}
