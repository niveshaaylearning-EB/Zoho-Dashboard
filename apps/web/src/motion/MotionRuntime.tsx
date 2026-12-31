"use client";

import { startTransition, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/apiClient";
import type { AuthUser } from "@/lib/types";
import { readUiVersion, setUiVersion, subscribeUiVersion } from "./uiVersion";

// The newer version's moving parts that CSS cannot do alone. Mounted once in the root layout; with
// the older version (the default) it does nothing at all. Ideas from Motion Primitives, Magic UI,
// React Bits, GSAP and Motion, written here from scratch (nothing of theirs is installed):
//   * Page arrival: a page's blocks come in one after another (GSAP-style stagger / Magic UI
//     "BlurFade"); what is below the fold comes in as it scrolls into view; content that turns up
//     later (data loading) fades in where it lands.
//   * Table rows: the first rows of a table ripple in once when it first fills (Magic UI
//     "AnimatedList"); sorting and filtering later never animate.
//   * Page changes: a soft cross-fade between pages (Motion "AnimatePresence", via the browser's
//     View Transitions; Chrome/Edge).
//   * Counting figures: [data-mx-count] figures count up once when first seen (Magic UI
//     "NumberTicker").
//   * Section menu: one highlight slides between the items under the pointer (Motion Primitives
//     "AnimatedBackground").
//   * Click sparks (React Bits "ClickSpark") on buttons and links.
//   * Section frames: a shimmering "Opening …" until the section has loaded, then it fades in.
//   * Home cards: a light that follows the pointer and a magnetic "Open →".
// Performance: one observer for the whole page that looks only at what was just added; every
// animation is transform/opacity, runs once and leaves nothing behind; no work at all when idle.
// Reduced motion: nothing is hidden, nothing moves.

const REVEAL = ".section-flat, .card, table, [data-mx-reveal]";
const SKIP = ".mx-home, [data-mx-noreveal], [role='dialog']";
const COUNT_MS = 1100;
const ARRIVAL_MS = 900;     // things that appear this soon after a page opens are part of its arrival
const MAX_STAGGER = 8;
const ROWS = 14;
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

// Hub pages that may cross-fade (first part of the address). Anything else (API files, downloads,
// the section apps) is left to the browser.
const HUB_PAGES = new Set([
  "", "access-requests", "ai-budget", "analytics", "audience", "birthday-export", "business-analysis", "campaign-export", "communication", "communications",
  "content", "crm", "data-import", "distributor", "email-tracker", "expo", "jobs", "meet-greet", "overview", "profile",
  "subscriber-export", "suppression-list", "templates", "test-recipients", "update-clients", "whatsapp",
]);

type Router = ReturnType<typeof useRouter>;
type StartVT = (cb: () => Promise<void> | void) => { finished: Promise<void>; ready: Promise<void> };

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function finePointer(): boolean {
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}
function rise(el: Element, delay: number, distance = 14, duration = 560) {
  (el as HTMLElement).animate(
    [{ opacity: 0, transform: `translate3d(0, ${distance}px, 0)` }, { opacity: 1, transform: "none" }],
    { duration, delay, easing: EASE_OUT, fill: "backwards" },
  );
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

function start(router: () => Router): () => void {
  const cleanups: (() => void)[] = [];
  if (reducedMotion()) return () => {};

  // ---------- arrival, reveals, rows, figures, frames ----------
  const seen = new WeakSet<Element>();
  const rowsDone = new WeakSet<Element>();
  const counted = new WeakSet<Element>();
  const zeroWatch = new Map<Element, MutationObserver>();   // figures still 0 (data loading): count when they change
  let currentMain: Element | null = null;
  let mainSince = 0;

  let batch = 0;      // stagger for things scrolling in together
  let batchTimer = 0;
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLElement;
        io.unobserve(el);
        if (el.hasAttribute("data-mx-count")) { tryCount(el); continue; }
        if (el.tagName === "TBODY") { rippleRows(el, 0); continue; }
        el.style.setProperty("--mx-delay", `${Math.min(batch, 6) * 70}ms`);
        batch++;
        clearTimeout(batchTimer);
        batchTimer = window.setTimeout(() => { batch = 0; }, 140);
        el.classList.add("mx-in");
        el.querySelectorAll("tbody").forEach((tb) => { if (!rowsDone.has(tb)) rippleRows(tb, 120); });
        // Leave no trace once it has arrived.
        window.setTimeout(() => { el.classList.remove("mx-pre", "mx-in"); el.style.removeProperty("--mx-delay"); }, 1400);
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

  /** The first rows of a table that has just filled ripple in, once. */
  function rippleRows(tbody: Element, base: number) {
    if (rowsDone.has(tbody)) return;
    const rows = (tbody as HTMLTableSectionElement).rows;
    if (!rows || rows.length === 0) return;
    rowsDone.add(tbody);
    const h = window.innerHeight;
    let j = 0;
    for (let i = 0; i < rows.length && j < ROWS; i++) {
      const r = rows[i]!.getBoundingClientRect();
      if (r.top > h) break;
      if (r.bottom < 0) continue;
      rise(rows[i]!, base + j * 32, 8, 420);
      j++;
    }
  }

  const inView = (r: DOMRect) => r.bottom > 0 && r.top < window.innerHeight && r.width > 0;
  const skip = (el: Element) => Boolean(el.closest(SKIP));

  /** A new page: its blocks come in one after another. */
  function arrive(main: Element) {
    currentMain = main;
    mainSince = performance.now();
    if (skip(main)) return;
    // The page's blocks: main's children, or its one wrapper's children.
    let holder: Element = main;
    while (holder.children.length === 1 && holder.firstElementChild!.children.length > 1) holder = holder.firstElementChild!;
    const blocks = Array.from(holder.children).filter((c) => !(c instanceof HTMLScriptElement) && !skip(c));
    let k = 0;
    const rects = blocks.map((b) => b.getBoundingClientRect());
    blocks.forEach((b, i) => {
      seen.add(b);
      b.querySelectorAll(REVEAL).forEach((x) => seen.add(x));
      const r = rects[i]!;
      if (r.width === 0 && r.height === 0) return;
      if (inView(r)) {
        rise(b, 60 + Math.min(k, MAX_STAGGER) * 70);
        b.querySelectorAll("tbody").forEach((tb) => rippleRows(tb, 160 + Math.min(k, MAX_STAGGER) * 70));
        k++;
      } else if (r.top >= window.innerHeight) {
        b.classList.add("mx-pre");
        io.observe(b);
      }
    });
  }

  function process(added: Set<Element>) {
    const main = document.querySelector("main");
    if (main && main !== currentMain) arrive(main);
    const arriving = performance.now() - mainSince < ARRIVAL_MS;

    const candidates: Element[] = [];
    const bodies = new Set<Element>();
    const frames: HTMLIFrameElement[] = [];
    added.forEach((n) => {
      if (!n.isConnected) return;
      if (n instanceof HTMLIFrameElement) frames.push(n);
      else n.querySelectorAll?.("iframe").forEach((f) => frames.push(f));
      if (!n.closest("main")) return;
      if (n.matches(REVEAL)) candidates.push(n);
      n.querySelectorAll(REVEAL).forEach((x) => candidates.push(x));
      if (n.tagName === "TR" && n.parentElement?.tagName === "TBODY") bodies.add(n.parentElement);
      else if (n.tagName === "TBODY") bodies.add(n);
      else n.querySelectorAll("tbody").forEach((tb) => bodies.add(tb));
      if (n.hasAttribute("data-mx-count")) { if (!seen.has(n)) { seen.add(n); io.observe(n); } }
      n.querySelectorAll("[data-mx-count]").forEach((x) => { if (!seen.has(x)) { seen.add(x); io.observe(x); } });
    });

    // Only the outermost new block moves (a table inside a card comes in with the card).
    const fresh = candidates.filter((el) => {
      if (seen.has(el) || skip(el)) return false;
      const outer = el.parentElement?.closest(REVEAL);
      seen.add(el);
      return !(outer && !skip(outer) && candidates.includes(outer));
    });
    const rects = fresh.map((el) => el.getBoundingClientRect());
    let k = 0;
    fresh.forEach((el, i) => {
      const r = rects[i]!;
      el.querySelectorAll("tbody").forEach((tb) => bodies.delete(tb));
      if (inView(r)) {
        // On screen: part of the arrival (staggered) or data that just loaded (a quick fade).
        if (arriving) rise(el, 80 + Math.min(k++, MAX_STAGGER) * 70);
        else rise(el, 0, 8, 380);
        el.querySelectorAll("tbody").forEach((tb) => rippleRows(tb, 120));
      } else if (r.top >= window.innerHeight) {
        el.classList.add("mx-pre");
        io.observe(el);
      }
    });
    // Tables that just got their first rows (data arrived).
    bodies.forEach((tb) => {
      if (rowsDone.has(tb) || skip(tb)) return;
      const r = tb.getBoundingClientRect();
      if (inView(r)) rippleRows(tb, 0);
      else if (r.top >= window.innerHeight) io.observe(tb);
    });
    frames.forEach((f) => watchFrame(f));
  }

  // ---------- section frames: "Opening …" until loaded ----------
  const loaders = new Map<HTMLIFrameElement, HTMLElement>();
  function frameIsLoading(f: HTMLIFrameElement): boolean {
    const src = f.getAttribute("src");
    if (!src || src === "about:blank") return false;
    try {
      // Same address as the hub (the live site): we can see whether it has loaded.
      const href = f.contentWindow?.location.href;
      return !href || href === "about:blank";
    } catch {
      return false;   // can't tell (another address): show nothing rather than guess
    }
  }
  function placeLoader(f: HTMLIFrameElement, box: HTMLElement) {
    const r = f.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }
  function dropLoader(f: HTMLIFrameElement, fade: boolean) {
    const box = loaders.get(f);
    if (!box) return;
    loaders.delete(f);
    if (!fade) { box.remove(); return; }
    box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: "ease-out", fill: "forwards" }).finished.then(() => box.remove(), () => box.remove());
    f.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: EASE_OUT });
  }
  function watchFrame(f: HTMLIFrameElement, force = false) {
    if (loaders.has(f) || !(force || frameIsLoading(f))) return;
    const box = document.createElement("div");
    box.className = "mx-frame-loader";
    box.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "font-display";
    label.textContent = `Opening ${f.title || "section"}…`;
    box.appendChild(label);
    placeLoader(f, box);
    document.body.appendChild(box);
    loaders.set(f, box);
    f.addEventListener("load", () => dropLoader(f, true), { once: true });
    window.setTimeout(() => dropLoader(f, true), 6000);
  }
  const onResize = () => loaders.forEach((box, f) => (f.isConnected ? placeLoader(f, box) : dropLoader(f, false)));
  window.addEventListener("resize", onResize);

  let pending = 0;
  const added = new Set<Element>();
  const mo = new MutationObserver((records) => {
    for (const rec of records) {
      if (rec.type === "attributes") {
        // A frame given its address now: it is loading.
        if (rec.target instanceof HTMLIFrameElement && rec.target.getAttribute("src")) { loaders.get(rec.target) || watchFrame(rec.target, true); }
        continue;
      }
      rec.addedNodes.forEach((n) => { if (n.nodeType === 1) added.add(n as Element); });
      if (rec.removedNodes.length) loaders.forEach((_, f) => { if (!f.isConnected) dropLoader(f, false); });
    }
    if (pending || added.size === 0) return;
    // Before the next paint, so nothing is seen in its final place first.
    pending = requestAnimationFrame(() => {
      pending = 0;
      const batchNow = new Set(added);
      added.clear();
      process(batchNow);
    });
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  // What is already on screen when the newer version starts stays exactly where it is (no second
  // entrance); only its figures count up, and a section still loading gets its "Opening …".
  currentMain = document.querySelector("main");
  mainSince = 0;
  document.querySelectorAll(REVEAL).forEach((el) => seen.add(el));
  document.querySelectorAll("tbody").forEach((tb) => { if ((tb as HTMLTableSectionElement).rows.length) rowsDone.add(tb); });
  process(new Set(document.querySelectorAll("iframe, [data-mx-count]")));
  cleanups.push(() => {
    mo.disconnect();
    io.disconnect();
    zeroWatch.forEach((w) => w.disconnect());
    zeroWatch.clear();
    cancelAnimationFrame(pending);
    window.removeEventListener("resize", onResize);
    loaders.forEach((_, f) => dropLoader(f, false));
    document.querySelectorAll(".mx-pre").forEach((el) => el.classList.remove("mx-pre", "mx-in"));
  });

  // ---------- page changes: a soft cross-fade ----------
  const vt = (document as Document & { startViewTransition?: StartVT }).startViewTransition;
  if (vt) {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (document.documentElement.dataset.vt) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      if (!HUB_PAGES.has(url.pathname.split("/")[1] ?? "")) return;
      // Ours to move: the link itself is told not to (Next's Link checks this), and the same
      // address is opened inside the cross-fade instead.
      e.preventDefault();
      const href = url.pathname + url.search + url.hash;
      const html = document.documentElement;
      html.dataset.vt = "page";
      const done = () => { if (html.dataset.vt === "page") delete html.dataset.vt; };
      try {
        const t = vt.call(document, () => new Promise<void>((resolve) => {
          startTransition(() => router().push(href));
          // The new page is in place once the address has changed; never hold the old picture
          // longer than 700 ms (a slow page then just appears when it is ready).
          const t0 = performance.now();
          const check = () => (window.location.pathname === url.pathname || performance.now() - t0 > 700 ? resolve() : window.setTimeout(check, 16));
          check();
        }));
        t.finished.then(done, done);
        t.ready.catch(() => {});
      } catch {
        done();
        router().push(href);
      }
    };
    window.addEventListener("click", onClick, true);
    cleanups.push(() => window.removeEventListener("click", onClick, true));
  }

  // ---------- click sparks ----------
  const onSpark = (e: MouseEvent) => {
    if (e.detail === 0) return;   // keyboard "clicks" have no position
    const t = (e.target as Element | null)?.closest?.("button, a[href], [role='button'], summary");
    if (!t || (t as HTMLButtonElement).disabled) return;
    const box = document.createElement("div");
    box.className = "mx-spark";
    box.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
    const n = 8;
    for (let i = 0; i < n; i++) {
      const line = document.createElement("i");
      const turn = (i / n) * 360;
      box.appendChild(line);
      line.animate(
        [
          { transform: `rotate(${turn}deg) translate3d(4px, 0, 0) scaleX(1)`, opacity: 1 },
          { transform: `rotate(${turn}deg) translate3d(20px, 0, 0) scaleX(0)`, opacity: 0.6 },
        ],
        { duration: 420, easing: EASE_OUT, fill: "forwards" },
      );
    }
    document.body.appendChild(box);
    window.setTimeout(() => box.remove(), 460);
  };
  document.addEventListener("click", onSpark, { passive: true });
  cleanups.push(() => document.removeEventListener("click", onSpark));

  if (finePointer()) {
    // ---------- section menu: the sliding highlight ----------
    let ind: HTMLElement | null = null;
    let indNav: Element | null = null;
    const onOver = (e: PointerEvent) => {
      const a = (e.target as Element | null)?.closest?.("header nav > a") as HTMLElement | null;
      const nav = a?.parentElement ?? null;
      if (!a || !nav) return;
      if (indNav !== nav || !ind?.isConnected) {
        ind?.remove();
        ind = document.createElement("span");
        ind.className = "mx-nav-ind mx-jump";
        ind.setAttribute("aria-hidden", "true");
        nav.appendChild(ind);
        indNav = nav;
      }
      const wasOff = !ind.classList.contains("mx-on");
      // Appearing: jump straight to the item; already showing: glide to it.
      ind.classList.toggle("mx-jump", wasOff);
      ind.style.transform = `translate3d(${a.offsetLeft}px, ${a.offsetTop}px, 0) scale(${a.offsetWidth / 100}, ${a.offsetHeight / 100})`;
      if (wasOff) {
        const el = ind;
        requestAnimationFrame(() => { el.classList.add("mx-on"); requestAnimationFrame(() => el.classList.remove("mx-jump")); });
      }
    };
    const onOut = (e: PointerEvent) => {
      if (!ind || !indNav) return;
      const to = e.relatedTarget as Node | null;
      if (to && indNav.contains(to)) return;
      if ((e.target as Element | null)?.closest?.("header nav") !== indNav) return;
      ind.classList.remove("mx-on");
    };
    document.addEventListener("pointerover", onOver, { passive: true });
    document.addEventListener("pointerout", onOut, { passive: true });
    cleanups.push(() => {
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      ind?.remove();
    });

    // ---------- home cards: the pointer light and the magnet ----------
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
        const light = spot.querySelector<HTMLElement>(".mx-spot");
        // Moved, never repainted.
        if (light) light.style.transform = `translate3d(${e.clientX - r.left}px, ${e.clientY - r.top}px, 0)`;
      }
      // The magnet inside the hovered card drifts toward the pointer, at most 6 px.
      const m = spot?.querySelector<HTMLElement>("[data-mx-magnet]") ?? null;
      if (magnet && magnet !== m) { magnet.style.removeProperty("transform"); }
      magnet = m;
      if (m) {
        const r = m.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const pull = Math.hypot(dx, dy) < 160 ? 0.18 : 0;
        const clamp = (v: number) => Math.max(-6, Math.min(6, v * pull));
        m.style.transform = `translate3d(${clamp(dx)}px, ${clamp(dy)}px, 0)`;
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      // Only over the home cards: anywhere else a mouse move costs nothing.
      if (!(e.target instanceof Element) || !e.target.closest("[data-mx-spot]")) {
        if (magnet) { magnet.style.removeProperty("transform"); magnet = null; }
        return;
      }
      last = e;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    cleanups.push(() => {
      document.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
      if (magnet) { magnet.style.removeProperty("transform"); }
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
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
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
        if (readUiVersion() === "new" && !stop) stop = start(() => routerRef.current);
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
