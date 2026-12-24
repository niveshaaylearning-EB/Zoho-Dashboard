"use client";

import { useEffect } from "react";
import { api } from "@/lib/apiClient";
import type { AuthUser } from "@/lib/types";
import { readUiVersion, setUiVersion, subscribeUiVersion } from "./uiVersion";

// The newer version's moving parts that CSS cannot do alone. Mounted once in the root layout; with
// the older version (the default) it does nothing at all.
//   * Scroll reveals: page sections, cards and tables fade and rise in as they come into view
//     (Magic UI "BlurFade", in-view, once). Things already on screen when a page opens come in
//     one after another; content that arrives later (data loading) is picked up as it appears.
//   * Counting figures: [data-mx-count] figures count up once when first seen (Magic UI
//     "NumberTicker" / React Bits "CountUp"), ending on exactly the text the page rendered.
//   * Spotlight + magnet: [data-mx-spot] gets the pointer position as --mx-x / --mx-y and
//     [data-mx-magnet] drifts a few pixels toward the pointer (Motion Primitives "SpotlightCard" /
//     "Magnetic"); one pointer listener for the whole page, written once per frame.
// Reduced motion: nothing is hidden, nothing counts, nothing follows the pointer.

const REVEAL = "main .section-flat, main .card, main table, main [data-mx-reveal]";
const SKIP_REVEAL = ".mx-home, [data-mx-noreveal]";
const COUNT_MS = 1100;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function finePointer(): boolean {
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

// ---------- counting figures ----------

const NUM = /-?\d[\d,]*(?:\.\d+)?/;
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

function numberFormatter(sample: string): (n: number) => string {
  const decimals = sample.includes(".") ? sample.split(".")[1]!.length : 0;
  const grouped = sample.includes(",");
  // 1,23,456 (Indian grouping) vs 123,456; below a lakh both read the same.
  const indian = /\d,\d\d,\d{3}/.test(sample);
  const fmt = new Intl.NumberFormat(indian ? "en-IN" : "en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: grouped,
  });
  return (n) => fmt.format(n);
}

/** Starts counting; false when there is no non-zero figure to count (yet). */
function countUp(el: HTMLElement): boolean {
  // The first text node holding a number; the rest of the text (₹, Cr, %) stays as it is.
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (NUM.test(n.nodeValue ?? "")) { node = n as Text; break; }
  }
  if (!node) return false;
  const original = node.nodeValue!;
  const match = original.match(NUM)!;
  const target = Number(match[0].replace(/,/g, ""));
  if (!Number.isFinite(target) || target === 0) return false;
  const format = numberFormatter(match[0].replace("-", ""));
  const before = original.slice(0, match.index);
  const after = original.slice(match.index! + match[0].length);
  const textNode = node;
  let written = original;
  const start = performance.now();
  const frame = (now: number) => {
    // The page changed the figure itself (new data): stop and leave its value alone.
    if (textNode.nodeValue !== written) return;
    const t = Math.min(1, (now - start) / COUNT_MS);
    written = t >= 1 ? original : before + format(target * easeOutExpo(t)) + after;
    textNode.nodeValue = written;
    if (t < 1) requestAnimationFrame(frame);
  };
  written = before + format(0) + after;
  textNode.nodeValue = written;
  requestAnimationFrame(frame);
  return true;
}

// ---------- the runtime ----------

function start(): () => void {
  const reduce = reducedMotion();
  const cleanups: (() => void)[] = [];
  const seen = new WeakSet<Element>();
  const mainSeen = new WeakMap<Element, number>();   // when each page's <main> first appeared
  const counted = new WeakSet<Element>();
  const zeroWatch = new Map<Element, MutationObserver>();   // figures still 0 (data loading): count when they change

  if (!reduce) {
    let batch = 0;      // stagger for things entering together
    let batchTimer = 0;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const el = e.target as HTMLElement;
          io.unobserve(el);
          if (el.hasAttribute("data-mx-count")) {
            tryCount(el);
            continue;
          }
          el.style.setProperty("--mx-delay", `${Math.min(batch, 6) * 60}ms`);
          batch++;
          clearTimeout(batchTimer);
          batchTimer = window.setTimeout(() => { batch = 0; }, 120);
          el.classList.add("mx-in");
          // Leave no trace once it has arrived.
          window.setTimeout(() => { el.classList.remove("mx-pre", "mx-in"); el.style.removeProperty("--mx-delay"); }, 1300);
        }
      },
      { rootMargin: "0px 0px -6% 0px", threshold: 0.01 },
    );

    function tryCount(el: HTMLElement) {
      if (counted.has(el)) return;
      if (countUp(el)) {
        counted.add(el);
        zeroWatch.get(el)?.disconnect();
        zeroWatch.delete(el);
        return;
      }
      if (zeroWatch.has(el)) return;
      // Still 0 (its data is loading): count up as soon as the real figure arrives, if it is on screen.
      const mo = new MutationObserver(() => {
        const r = el.getBoundingClientRect();
        if (r.bottom > 0 && r.top < window.innerHeight) tryCount(el);
        else io.observe(el);
      });
      mo.observe(el, { characterData: true, childList: true, subtree: true });
      zeroWatch.set(el, mo);
    }

    const scan = () => {
      document.querySelectorAll<HTMLElement>(REVEAL).forEach((el) => {
        if (seen.has(el) || el.closest(SKIP_REVEAL)) return;
        // Only the outermost of nested matches moves (a table inside a card comes in with the card).
        const outer = el.parentElement?.closest(REVEAL);
        if (outer && !outer.closest(SKIP_REVEAL)) { seen.add(el); return; }
        seen.add(el);
        // What is on screen while the page itself is still coming in arrives with the page.
        const main = el.closest("main");
        if (main && !mainSeen.has(main)) mainSeen.set(main, performance.now());
        if (main && performance.now() - mainSeen.get(main)! < 500 && el.getBoundingClientRect().top < window.innerHeight) return;
        el.classList.add("mx-pre");
        io.observe(el);
      });
      document.querySelectorAll<HTMLElement>("[data-mx-count]").forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        io.observe(el);
      });
    };
    scan();
    let pending = 0;
    const mo = new MutationObserver(() => {
      if (pending) return;
      pending = requestAnimationFrame(() => { pending = 0; scan(); });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    cleanups.push(() => {
      mo.disconnect();
      io.disconnect();
      zeroWatch.forEach((w) => w.disconnect());
      zeroWatch.clear();
      cancelAnimationFrame(pending);
      document.querySelectorAll(".mx-pre").forEach((el) => el.classList.remove("mx-pre", "mx-in"));
    });
  }

  if (!reduce && finePointer()) {
    let raf = 0;
    let last: PointerEvent | null = null;
    let magnet: HTMLElement | null = null;
    const apply = () => {
      raf = 0;
      const e = last;
      if (!e) return;
      const target = e.target instanceof Element ? e.target : null;
      const spot = target?.closest<HTMLElement>("[data-mx-spot]");
      if (spot) {
        const r = spot.getBoundingClientRect();
        spot.style.setProperty("--mx-x", `${e.clientX - r.left}px`);
        spot.style.setProperty("--mx-y", `${e.clientY - r.top}px`);
      }
      // The magnet inside the hovered card drifts toward the pointer, at most 6 px.
      const m = spot?.querySelector<HTMLElement>("[data-mx-magnet]") ?? null;
      if (magnet && magnet !== m) { magnet.style.removeProperty("--mx-mx"); magnet.style.removeProperty("--mx-my"); }
      magnet = m;
      if (m) {
        const r = m.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy);
        const pull = dist < 160 ? 0.18 : 0;
        const clamp = (v: number) => Math.max(-6, Math.min(6, v * pull));
        m.style.setProperty("--mx-mx", `${clamp(dx)}px`);
        m.style.setProperty("--mx-my", `${clamp(dy)}px`);
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      last = e;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onLeave = () => {
      if (magnet) { magnet.style.removeProperty("--mx-mx"); magnet.style.removeProperty("--mx-my"); magnet = null; }
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    cleanups.push(() => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      cancelAnimationFrame(raf);
      onLeave();
    });
  }

  return () => cleanups.forEach((c) => c());
}

// The newer version is a preview for one person only: before any motion starts, the server is asked
// once per page load whether this signed-in person may have it (user.newVersion). Anyone else gets
// the older version, and a newer-version choice left in this browser is cleared.
let allowed: Promise<boolean> | null = null;
function newVersionAllowed(): Promise<boolean> {
  allowed ??= api
    .get<{ user: AuthUser }>("/api/auth/me")
    .then(({ user }) => Boolean(user.newVersion))
    .catch(() => false);
  return allowed;
}

export function MotionRuntime() {
  useEffect(() => {
    let stop: (() => void) | null = null;
    let live = true;
    const sync = () => {
      const on = readUiVersion() === "new";
      if (!on && stop) { stop(); stop = null; }
      if (!on || stop) return;
      void newVersionAllowed().then((ok) => {
        if (!live) return;
        if (!ok) { setUiVersion("old"); return; }
        if (readUiVersion() === "new" && !stop) stop = start();
      });
    };
    sync();
    const unsub = subscribeUiVersion(sync);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const restart = () => { if (stop) { stop(); stop = null; } sync(); };
    mq.addEventListener("change", restart);
    return () => { live = false; unsub(); mq.removeEventListener("change", restart); if (stop) stop(); };
  }, []);
  return null;
}
