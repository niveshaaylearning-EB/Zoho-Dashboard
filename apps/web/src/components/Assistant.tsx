"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";

/**
 * The dashboard assistant's chat window: a small "Ask" button at the bottom right of every
 * signed-in page. Answers come from the data of the sections this person has (the API decides
 * that, never this page). The conversation lives only in this browser tab (sessionStorage) and is
 * not stored on the server.
 */

type Status = { enabled: boolean; sections: string[]; limitReached: boolean; spentInr?: number; capInr?: number };
type Message = { role: "user" | "assistant"; content: string; steps?: string[]; error?: boolean };

const STORE = "assistant-chat";
const HIDDEN_ON = ["/login"];

const SUGGESTIONS: Record<string, string> = {
  "Business analysis": "How many new clients came in June 2026?",
  CRM: "How many leads came in November 2026?",
  "Email tracker": "How many client emails are pending a reply?",
  Distributor: "How many distributors are in the pipeline, by stage?",
  Communication: "How many rebalance emails were sent this month?",
  Expo: "Which upcoming events have the highest score?",
};

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

// ---- a tiny, safe markdown renderer (bold, code, lists, tables, headings) — never raw HTML ----

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith("**") ? <strong key={m.index} className="font-semibold">{t.slice(2, -2)}</strong> : <code key={m.index} className="bg-ink-950/5 px-1">{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) {
        const cells = lines[i]!.trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={blocks.length} className="my-2 overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            {head && (
              <thead>
                <tr>{head.map((c, j) => <th key={j} className="border-b border-ink-950/20 px-2 py-1 text-left font-semibold">{inline(c)}</th>)}</tr>
              </thead>
            )}
            <tbody>
              {body.map((r, k) => (
                <tr key={k} className="border-b border-ink-950/10">{r.map((c, j) => <td key={j} className="px-2 py-1 tabular-nums">{inline(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={blocks.length} className={`my-1.5 space-y-0.5 pl-5 ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((t, k) => <li key={k}>{inline(t)}</li>)}
        </List>,
      );
      continue;
    }
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(<p key={blocks.length} className="mb-1 mt-2 font-semibold">{inline(h[1]!)}</p>);
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(\||[-*•]\s|\d+[.)]\s|#{1,4}\s)/.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(<p key={blocks.length} className="my-1.5">{para.map((p, k) => <Fragment key={k}>{k > 0 && <br />}{inline(p)}</Fragment>)}</p>);
  }
  return <>{blocks}</>;
}

// ---- the window ----

export function Assistant() {
  const pathname = usePathname();
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hidden = HIDDEN_ON.includes(pathname);

  // Signed in? (401 → no button.) Checked again after navigation, e.g. right after signing in.
  useEffect(() => {
    if (hidden) return;
    let live = true;
    api
      .get<Status>("/api/assistant/status")
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [hidden, pathname]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORE);
      if (saved) setMessages(JSON.parse(saved) as Message[]);
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(messages.slice(-40)));
    } catch {
      /* ignore */
    }
  }, [messages]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const send = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question || busy) return;
      const history = messages.filter((m) => !m.error).map(({ role, content }) => ({ role, content }));
      setMessages((m) => [...m, { role: "user", content: question }]);
      setDraft("");
      setBusy(true);
      try {
        const r = await api.post<{ answer: string; steps: string[]; costInr?: number }>("/api/assistant/ask", { question, history });
        setMessages((m) => [...m, { role: "assistant", content: r.answer, steps: r.steps }]);
        if (r.costInr != null) setStatus((s) => (s && s.spentInr != null ? { ...s, spentInr: s.spentInr + r.costInr! } : s));
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : "Couldn't reach the dashboard — check your connection and try again.";
        setMessages((m) => [...m, { role: "assistant", content: msg, error: true }]);
      } finally {
        setBusy(false);
      }
    },
    [busy, messages],
  );

  if (hidden || !status?.enabled) return null;

  // Examples in this order of preference, for the sections this person has.
  const suggestions = Object.keys(SUGGESTIONS).filter((s) => status.sections.includes(s)).map((s) => SUGGESTIONS[s]!).slice(0, 3);

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Ask the dashboard assistant"
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 border border-accent-500 bg-accent-500 px-4 py-2.5 font-display text-[13px] font-medium text-on-accent shadow-[0_6px_20px_-8px_rgb(0_0_0/0.45)] transition-colors hover:bg-accent-600 print:hidden"
        >
          <span aria-hidden className="text-base leading-none">✦</span> Ask
        </button>
      )}
      {open && (
        <section
          role="dialog"
          aria-label="Dashboard assistant"
          className="fixed inset-x-0 bottom-0 z-40 flex h-[85vh] flex-col border border-accent-500/30 bg-surface text-ink-900 shadow-[0_18px_50px_-12px_rgb(0_0_0/0.45)] sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[min(620px,calc(100vh-6rem))] sm:w-[400px] print:hidden"
        >
          <header className="flex items-center justify-between gap-2 border-b border-accent-500/20 bg-accent-500 px-4 py-3 text-on-accent">
            <div>
              <p className="font-display text-[15px] font-medium leading-tight">Ask the dashboard</p>
              <p className="text-xs opacity-80">Answers from {status.sections.length ? status.sections.join(", ") : "your sections"}</p>
            </div>
            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button type="button" onClick={() => setMessages([])} className="whitespace-nowrap px-2 py-1 text-xs underline-offset-2 hover:underline" disabled={busy}>
                  New chat
                </button>
              )}
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="px-2 py-1 text-lg leading-none hover:opacity-80">
                ×
              </button>
            </div>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[13.5px] leading-relaxed" aria-live="polite">
            {messages.length === 0 && (
              <div className="space-y-3 text-ink-700">
                <p>Ask about the numbers in your dashboard — for example:</p>
                <div className="flex flex-col items-start gap-1.5">
                  {suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => void send(s)} className="border border-accent-500/40 px-2.5 py-1.5 text-left text-[13px] text-accent-600 hover:bg-accent-100" disabled={status.limitReached}>
                      {s}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-ink-500">It reads only data from your own sections, can&apos;t change anything, and never shows contact details.</p>
              </div>
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="ml-8 bg-accent-500/10 px-3 py-2 text-ink-900">{m.content}</div>
              ) : (
                <div key={i} className={m.error ? "border-l-2 border-red-500 pl-3 text-red-700" : "pr-2"}>
                  {m.error ? <p>{m.content}</p> : <Markdown text={m.content} />}
                  {m.steps && m.steps.length > 0 && (
                    <details className="mt-1 text-xs text-ink-500">
                      <summary className="cursor-pointer select-none">How I worked this out ({m.steps.length})</summary>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {m.steps.map((s, k) => <li key={k}>{s}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              ),
            )}
            {busy && (
              <p className="flex items-center gap-2 text-ink-500">
                <span className="inline-block h-2 w-2 animate-pulse bg-accent-500" aria-hidden /> Looking it up…
              </p>
            )}
          </div>

          <form
            className="border-t border-accent-500/20 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            {status.limitReached ? (
              <p className="text-[13px] text-ink-700">This month&apos;s assistant limit has been reached. It starts again on the 1st.</p>
            ) : (
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send(draft);
                    }
                  }}
                  rows={2}
                  maxLength={2000}
                  placeholder="Ask a question…"
                  aria-label="Your question"
                  className="min-h-[2.75rem] flex-1 resize-none border border-ink-950/20 bg-transparent px-2.5 py-2 text-[13.5px] outline-none placeholder:text-ink-400 focus:border-accent-500"
                />
                <button type="submit" className="btn btn-md border border-accent-500 bg-accent-500 text-on-accent hover:bg-accent-600" disabled={busy || !draft.trim()}>
                  Ask
                </button>
              </div>
            )}
            {status.spentInr != null && status.capInr != null && (
              <p className="mt-2 text-[11px] text-ink-500">
                Admin: {inr(status.spentInr)} of {inr(status.capInr)} used this month
              </p>
            )}
          </form>
        </section>
      )}
    </>
  );
}
