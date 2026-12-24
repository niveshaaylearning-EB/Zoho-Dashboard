"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState } from "@/components/ui";
import { api, ApiError } from "@/lib/apiClient";

/**
 * WhatsApp: the chats of our WhatsApp business number from Zoho SalesIQ, with replies from here.
 * Private to two people — the server (apps/api/src/config/whatsappAccess.ts) answers 404 to anyone
 * else, so nothing on this page is protected by the page itself.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

type Group = "all" | "new" | "unanswered" | "pending" | "resolved";
const GROUPS: { key: Group; label: string; hint: string }[] = [
  { key: "all", label: "All", hint: "Every chat" },
  { key: "new", label: "New", hint: "Open, nobody has replied yet" },
  { key: "unanswered", label: "Unanswered", hint: "The customer is waiting: they wrote last, or the chat closed with no reply on WhatsApp" },
  { key: "pending", label: "Pending", hint: "We replied last; waiting for the customer" },
  { key: "resolved", label: "Resolved", hint: "Closed after an agent replied" },
];
const GROUP_CHIP: Record<string, string> = {
  new: "bg-terra-500 text-on-terra",
  unanswered: "bg-gold-500 text-ink-950",
  pending: "bg-accent-100 text-accent-700",
  resolved: "bg-ink-100 text-ink-600",
};

interface Status {
  configured: boolean;
  lastRefresh: { at: string; ok: boolean; note: string } | null;
  team: { id: string; name: string }[];
  me: string;
  stats: { avgFirstResponseSec7d: number | null; answered7d: number; waitingNow: number };
}
interface Row {
  id: string;
  name: string | null;
  phone: string | null;
  stateKey: string | null;
  statusLabel: string | null;
  attender: string | null;
  lastMessageAt: string | null;
  lastMessageText: string | null;
  lastMessageFrom: string | null;
  waiting: number;
  firstResponseSec: number | null;
  assignedTo: string | null;
  group: string;
  canReplyUntil: string | null;
}
interface ListResponse {
  counts: Partial<Record<Group, number>>;
  conversations: Row[];
  next: string | null;
}
interface Message {
  id: string;
  at: string;
  from: "visitor" | "operator" | "bot" | "system";
  name: string | null;
  kind: "text" | "file" | "info" | "other";
  text: string | null;
  file: { name?: string; type?: string; size?: number; width?: number; height?: number } | null;
  delivered: boolean;
  isRead: boolean | null;
  typedBy: string | null;
}
interface Chat {
  conversation: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    stateKey: string | null;
    statusLabel: string | null;
    attender: string | null;
    department: string | null;
    startedAt: string | null;
    lastVisitorAt: string | null;
    firstResponseSec: number | null;
    waiting: number;
    assignedTo: string | null;
    canReplyUntil: string | null;
    refreshedAt: string | null;
  };
  messages: Message[];
  note: string | null;
}

// ── Formatting (India time) ─────────────────────────────────────────────────────────────────────
const TZ = "Asia/Kolkata";
const dayKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
function shortWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const today = dayKey(new Date());
  const yesterday = dayKey(new Date(Date.now() - 86_400_000));
  if (dayKey(d) === today) return d.toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  if (dayKey(d) === yesterday) return "Yesterday";
  return d.toLocaleDateString("en-IN", { timeZone: TZ, day: "numeric", month: "short" });
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return "Today";
  if (dayKey(d) === dayKey(new Date(Date.now() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-IN", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
function duration(sec: number | null): string {
  if (sec === null || sec === undefined) return "—";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
  return `${Math.round(sec / 86_400)} days`;
}
function windowLeft(until: string | null): string {
  if (!until) return "";
  const left = new Date(until).getTime() - Date.now();
  if (left <= 0) return "";
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  return h ? `${h} h ${m} min` : `${m} min`;
}
const initials = (name: string | null | undefined) =>
  (name ?? "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

function errorText(err: unknown): string {
  return err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong";
}

// ── Page ────────────────────────────────────────────────────────────────────────────────────────
export default function WhatsappPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [group, setGroup] = useState<Group>("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [assigned, setAssigned] = useState("");
  const [list, setList] = useState<ListResponse | null>(null);
  const [listError, setListError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  // Selected chat in the address (?c=…), so a reload or a shared link opens the same chat.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("c");
    if (c && /^\d{6,30}$/.test(c)) setSelected(c);
  }, []);
  const select = useCallback((id: string | null) => {
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("c", id);
    else url.searchParams.delete("c");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  const loadStatus = useCallback(() => {
    api
      .get<Status>("/api/whatsapp/status")
      .then(setStatus)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    loadStatus();
    const t = setInterval(() => document.visibilityState === "visible" && loadStatus(), 60_000);
    return () => clearInterval(t);
  }, [loadStatus]);

  // Search: wait for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const listPath = useCallback(
    (before?: string) => {
      const p = new URLSearchParams({ group, limit: "50" });
      if (query) p.set("q", query);
      if (assigned) p.set("assigned", assigned);
      if (before) p.set("before", before);
      return `/api/whatsapp/conversations?${p}`;
    },
    [group, query, assigned],
  );

  const loadList = useCallback(() => {
    api
      .get<ListResponse>(listPath())
      .then((d) => {
        setList(d);
        setListError("");
      })
      .catch((err) => setListError(errorText(err)));
  }, [listPath]);
  useEffect(() => {
    setList(null);
    loadList();
  }, [loadList]);
  // Keep the inbox fresh while the page is open (reads our own database; cheap).
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && loadList(), 15_000);
    return () => clearInterval(t);
  }, [loadList]);

  async function loadMore() {
    if (!list?.next) return;
    setLoadingMore(true);
    try {
      const d = await api.get<ListResponse>(listPath(list.next));
      setList((cur) => (cur ? { ...d, conversations: [...cur.conversations, ...d.conversations] } : d));
    } catch (err) {
      setListError(errorText(err));
    } finally {
      setLoadingMore(false);
    }
  }

  const teamName = useMemo(() => new Map((status?.team ?? []).map((t) => [t.id, t.name])), [status]);

  return (
    <div>
      <NavBar />
      <main className="mx-auto max-w-[1440px] px-6 py-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="heading-display text-[2.15rem] leading-[1.1] text-ink-950">WhatsApp</h1>
            <p className="mt-1 text-[14px] text-ink-600">Chats on our WhatsApp business number, from Zoho SalesIQ. Replies go out from the same number.</p>
          </div>
          {status && (
            <div className="flex flex-wrap gap-2 text-[13px]">
              <Stat label="Waiting for a reply" value={String(status.stats.waitingNow)} alert={status.stats.waitingNow > 0} />
              <Stat label="Avg. first response (7 days)" value={duration(status.stats.avgFirstResponseSec7d)} />
              <Stat label="Chats answered (7 days)" value={String(status.stats.answered7d)} />
            </div>
          )}
        </div>

        {status && !status.configured && (
          <Banner>SalesIQ isn&apos;t connected on this server yet (its keys are missing), so no chats can be shown.</Banner>
        )}
        {status?.lastRefresh && !status.lastRefresh.ok && (
          <Banner>The last refresh from SalesIQ didn&apos;t work ({status.lastRefresh.note}). It tries again every few minutes.</Banner>
        )}

        <div className="grid gap-0 border border-accent-500/20 bg-surface lg:grid-cols-[400px_1fr]" style={{ height: "calc(100vh - 13.5rem)", minHeight: 520 }}>
          {/* Inbox */}
          <section className={`flex min-h-0 flex-col border-accent-500/20 lg:border-r ${selected ? "hidden lg:flex" : "flex"}`} aria-label="Chats">
            <div className="space-y-2 border-b border-accent-500/20 p-3">
              <div className="flex flex-wrap gap-1" role="tablist">
                {GROUPS.map((g) => (
                  <button
                    key={g.key}
                    role="tab"
                    aria-selected={group === g.key}
                    title={g.hint}
                    onClick={() => setGroup(g.key)}
                    className={`border px-2 py-1 font-display text-[12px] transition-colors ${
                      group === g.key ? "border-accent-500 bg-accent-500 text-on-accent" : "border-ink-200 text-ink-600 hover:border-accent-500 hover:text-accent-500"
                    }`}
                  >
                    {g.label}
                    {list?.counts?.[g.key] !== undefined && <span className="ml-1 opacity-75">{list.counts[g.key]}</span>}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  className="field-input"
                  placeholder="Search name or number"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search by name or number"
                />
                <select className="field-input w-36 shrink-0" value={assigned} onChange={(e) => setAssigned(e.target.value)} aria-label="Assigned to">
                  <option value="">Everyone</option>
                  <option value="me">Mine</option>
                  <option value="none">Unassigned</option>
                  {(status?.team ?? [])
                    .filter((t) => t.id !== status?.me)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto" data-mx-noreveal="">
              {listError && <p className="p-4 text-sm text-red-600">{listError}</p>}
              {!list ? (
                <EmptyState>Loading…</EmptyState>
              ) : list.conversations.length === 0 ? (
                <EmptyState>{query ? "No chat matches that search." : "No chats here."}</EmptyState>
              ) : (
                <ul>
                  {list.conversations.map((c) => (
                    <li key={c.id}>
                      <button
                        onClick={() => select(c.id)}
                        className={`flex w-full gap-3 border-b border-ink-100 px-3 py-3 text-left transition-colors ${
                          selected === c.id ? "bg-accent-100" : "hover:bg-cream-100"
                        }`}
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center bg-block font-display text-[12px] text-on-block">{initials(c.name)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="truncate font-medium text-ink-950">{c.name || c.phone || "Unknown"}</span>
                            <span className="shrink-0 text-[11px] text-ink-500">{shortWhen(c.lastMessageAt)}</span>
                          </span>
                          <span className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] text-ink-600">
                              {c.lastMessageFrom === "operator" && <span className="text-ink-400">Us: </span>}
                              {c.lastMessageText || "—"}
                            </span>
                            {c.waiting > 0 && c.group !== "resolved" && (
                              <span className="shrink-0 bg-terra-500 px-1.5 text-[11px] font-semibold text-on-terra" title="Customer messages since our last reply">
                                {c.waiting}
                              </span>
                            )}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-500">
                            <span className={`px-1.5 py-px font-display text-[10px] uppercase tracking-[0.06em] ${GROUP_CHIP[c.group] ?? ""}`}>{c.group}</span>
                            {c.phone && <span>{c.phone}</span>}
                            {c.assignedTo && <span>· {teamName.get(c.assignedTo) ?? "Assigned"}</span>}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {list?.next && (
                <div className="p-3 text-center">
                  <Button onClick={loadMore} busy={loadingMore}>
                    Load older chats
                  </Button>
                </div>
              )}
            </div>
          </section>

          {/* Chat */}
          <section className={`min-h-0 flex-col ${selected ? "flex" : "hidden lg:flex"}`} aria-label="Chat">
            {selected ? (
              <ChatView
                key={selected}
                id={selected}
                team={status?.team ?? []}
                onBack={() => select(null)}
                onChanged={() => {
                  loadList();
                  loadStatus();
                }}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-ink-500">Pick a chat on the left to read it and reply.</div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

function Stat({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <div className={`px-4 py-2 ${alert ? "bg-terra-500 text-on-terra" : "bg-block text-on-block"}`}>
      <p className="font-display text-[1.25rem] leading-none">{value}</p>
      <p className="mt-1 text-[11.5px] opacity-90">{label}</p>
    </div>
  );
}

// ── One chat ────────────────────────────────────────────────────────────────────────────────────
function ChatView({ id, team, onBack, onChanged }: { id: string; team: { id: string; name: string }[]; onBack: () => void; onChanged: () => void }) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const lastCount = useRef(0);

  const load = useCallback(
    (refresh: boolean) =>
      api
        .get<Chat>(`/api/whatsapp/conversations/${id}${refresh ? "?refresh=1" : ""}`)
        .then((d) => {
          setChat(d);
          setError("");
        })
        .catch((err) => setError(errorText(err))),
    [id],
  );
  useEffect(() => {
    // Saved messages at once, then anything new from SalesIQ (that can take a few seconds).
    void load(false).then(() => load(true));
    // While the chat is open: pick up new messages (the server asks SalesIQ at most every 15 s).
    const t = setInterval(() => document.visibilityState === "visible" && void load(true), 10_000);
    return () => clearInterval(t);
  }, [load]);

  // Stay at the newest message when new ones arrive, unless the person scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    const n = chat?.messages.length ?? 0;
    if (el && n !== lastCount.current && (atBottom.current || lastCount.current === 0)) el.scrollTop = el.scrollHeight;
    lastCount.current = n;
  }, [chat]);

  const c = chat?.conversation;
  const until = c?.canReplyUntil ?? null;
  const left = windowLeft(until);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setSendError("");
    try {
      const d = await api.post<Chat>(`/api/whatsapp/conversations/${id}/reply`, { text: body });
      setChat(d);
      setText("");
      atBottom.current = true;
      onChanged();
    } catch (err) {
      setSendError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  async function assign(userId: string) {
    try {
      await api.post(`/api/whatsapp/conversations/${id}/assign`, { userId: userId || null });
      await load(false);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const visible = (chat?.messages ?? []).filter((m) => m.kind !== "info" || m.text);

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-accent-500/20 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <button onClick={onBack} className="btn btn-ghost btn-sm lg:hidden" aria-label="Back to chats">
            ←
          </button>
          <div className="min-w-0">
            <p className="truncate font-display text-[17px] text-ink-950">{c?.name || c?.phone || "…"}</p>
            <p className="mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-600">
              {c?.phone && <span>{c.phone}</span>}
              {c?.email && <span>{c.email}</span>}
              {c?.statusLabel && <span>{c.statusLabel}</span>}
              {c?.attender && <span>SalesIQ agent: {c.attender}</span>}
              {c && <span>First response: {duration(c.firstResponseSec)}</span>}
            </p>
          </div>
        </div>
        {c && (
          <label className="flex items-center gap-2 text-[12.5px] text-ink-600">
            Assigned to
            <select className="field-input w-36 py-1" value={c.assignedTo ?? ""} onChange={(e) => void assign(e.target.value)}>
              <option value="">Nobody</option>
              {team.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto bg-cream-50 px-4 py-4"
        data-mx-noreveal=""
      >
        {error && <Banner>{error}</Banner>}
        {chat?.note && <p className="mb-3 text-center text-[12px] text-ink-500">{chat.note}</p>}
        {!chat ? (
          <EmptyState>Loading…</EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState>No messages in this chat yet.</EmptyState>
        ) : (
          visible.map((m, i) => {
            const prev = visible[i - 1];
            const newDay = !prev || dayKey(new Date(prev.at)) !== dayKey(new Date(m.at));
            return (
              <div key={m.id}>
                {newDay && (
                  <p className="my-3 text-center">
                    <span className="bg-surface px-2 py-0.5 text-[11px] text-ink-500">{dayLabel(m.at)}</span>
                  </p>
                )}
                <Bubble chatId={id} m={m} />
              </div>
            );
          })
        )}
      </div>

      <footer className="border-t border-accent-500/20 p-3">
        {sendError && <p className="mb-2 text-[13px] text-red-600">{sendError}</p>}
        {c && !until ? (
          <p className="text-[13px] text-ink-600">
            The reply box is closed: WhatsApp only allows a reply within 24 hours of the customer&apos;s last message. It opens again when they write.
          </p>
        ) : (
          <div className="flex items-end gap-2">
            <textarea
              className="field-input max-h-40 min-h-[2.75rem] resize-y"
              rows={2}
              placeholder="Type a reply — Enter to send, Shift+Enter for a new line"
              value={text}
              maxLength={4000}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              disabled={!c || sending}
              aria-label="Reply"
            />
            <Button variant="primary" size="md" onClick={() => void send()} busy={sending} disabled={!text.trim()}>
              Send
            </Button>
          </div>
        )}
        {left && <p className="mt-1.5 text-[11.5px] text-ink-500">Reply window open for {left} more. Replies go out from the business number; the chat shows who typed them.</p>}
      </footer>
    </>
  );
}

function Bubble({ chatId, m }: { chatId: string; m: Message }) {
  if (m.kind === "info" || m.from === "system") {
    return (
      <p className="my-2 text-center text-[11.5px] text-ink-500">
        {m.text} · {timeOf(m.at)}
      </p>
    );
  }
  const ours = m.from === "operator" || m.from === "bot";
  const fileUrl = `${API_URL}/api/whatsapp/conversations/${chatId}/files/${encodeURIComponent(m.id)}`;
  const isImage = m.kind === "file" && /^image\//.test(m.file?.type ?? "");
  return (
    <div className={`my-1.5 flex ${ours ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[75%] px-3 py-2 text-[14px] leading-snug ${ours ? "bg-accent-100 text-ink-950" : "border border-ink-100 bg-surface text-ink-950"}`}>
        {ours && (
          <p className="mb-0.5 text-[11px] font-medium text-accent-700">
            {m.from === "bot" ? "Bot" : m.name || "Agent"}
            {m.typedBy && <span className="font-normal text-ink-500"> · typed by {m.typedBy} on the dashboard</span>}
          </p>
        )}
        {m.kind === "file" &&
          (isImage ? (
            <a href={fileUrl} target="_blank" rel="noopener noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={fileUrl} alt={m.file?.name ?? "Image"} loading="lazy" className="mb-1 max-h-72 max-w-full object-contain" />
            </a>
          ) : (
            <a href={fileUrl} className="underline" target="_blank" rel="noopener noreferrer">
              📎 {m.file?.name || "File"}
            </a>
          ))}
        {m.text && <p className="whitespace-pre-wrap break-words">{m.text}</p>}
        <p className="mt-0.5 text-right text-[10.5px] text-ink-500">
          {timeOf(m.at)}
          {/* SalesIQ says whether WhatsApp has the message (its WhatsApp id), not whether the
              customer read it — so one tick only. */}
          {ours &&
            (m.delivered ? (
              <span title="Sent to WhatsApp"> ✓</span>
            ) : !m.typedBy ? null : (
              <span className="text-red-600" title="SalesIQ kept this message; it was not passed to WhatsApp">
                {" "}
                ! not sent to WhatsApp
              </span>
            ))}
        </p>
      </div>
    </div>
  );
}
