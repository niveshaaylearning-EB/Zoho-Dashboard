"use client";

import { useEffect, useState, type MouseEvent } from "react";

export type Theme = "light" | "dark";

/** The current theme (saved in this browser; light by default, as in the brandbook). */
export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** Theme that updates when the toggle is used — for pages that embed another screen in a frame. */
export function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    setTheme(currentTheme());
    const onChange = () => setTheme(currentTheme());
    window.addEventListener("themechange", onChange);
    return () => window.removeEventListener("themechange", onChange);
  }, []);
  return theme;
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem("theme", theme);
  } catch {
    /* private mode: the choice just isn't remembered */
  }
  // Embedded screens (Email tracker, Distributor) switch with the page.
  document.querySelectorAll("iframe").forEach((f) => f.contentWindow?.postMessage({ type: "niveshaay-theme", theme }, "*"));
  window.dispatchEvent(new Event("themechange"));
}

/** The newer version only: the new theme spreads out in a circle from the switch (styles in
 * motion/motion.css). The older version, browsers without view transitions and reduced motion
 * switch at once, exactly as before. */
function switchTheme(theme: Theme, e: MouseEvent) {
  const html = document.documentElement;
  const vt = (document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } }).startViewTransition;
  if (html.dataset.ui !== "new" || !vt || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    applyTheme(theme);
    return;
  }
  const x = e.clientX || window.innerWidth - 40;
  const y = e.clientY || 30;
  html.style.setProperty("--mx-cx", `${x}px`);
  html.style.setProperty("--mx-cy", `${y}px`);
  html.style.setProperty("--mx-r", `${Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))}px`);
  html.dataset.vt = "theme";
  const done = () => {
    delete html.dataset.vt;
    ["--mx-cx", "--mx-cy", "--mx-r"].forEach((p) => html.style.removeProperty(p));
  };
  try {
    vt.call(document, () => applyTheme(theme)).finished.then(done, done);
  } catch {
    done();
    applyTheme(theme);
  }
}

export function ThemeToggle() {
  const theme = useTheme();
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={(e) => switchTheme(next, e)}
      className="flex h-7 w-7 items-center justify-center rounded-md border border-ink-200 bg-surface text-ink-600 transition-colors hover:border-ink-300 hover:text-ink-900"
      title={`Switch to ${next} mode`}
      aria-label={`Switch to ${next} mode`}
    >
      {theme === "dark" ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}
