"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { NavBar } from "@/components/NavBar";
import { api, ApiError } from "@/lib/apiClient";
import { IconArrowDown, IconBack, IconChat, IconCheck, IconClip, IconClock, IconClose, IconCopy, IconInfo, IconPlus, IconSearch, IconSend, IconShield, IconTemplate } from "@/components/whatsapp/icons";
import {
  Avatar,
  Bubble,
  ClientBaskets,
  ClientLine,
  dayKey,
  dayLabel,
  duration,
  fileSize,
  fullWhen,
  GroupChip,
  Lightbox,
  NumberTag,
  prettyPhone,
  shortWhen,
  SystemLine,
  windowLeft,
  type Channel,
  type ClientStatus,
  type Message,
} from "@/components/whatsapp/parts";
import { TemplateDialog } from "@/components/whatsapp/TemplateDialog";

/**
 * WhatsApp: the chats of our two WhatsApp business numbers — one in Zoho SalesIQ, one in DoubleTick —
 * in one inbox, with replies from here. A reply always goes out from the number the chat is on.
 * Private to two people — the server (apps/api/src/config/whatsappAccess.ts) answers 404 to anyone
 * else, so nothing on this page is protected by the page itself.
 */

type Group = "all" | "pending" | "replied" | "resolved";
const GROUPS: { key: Group; label: string; hint: string }[] = [
  { key: "all", label: "All", hint: "Every chat" },
  { key: "pending", label: "Pending", hint: "Our reply is pending: the customer wrote last (new chats, and closed chats the customer wrote to again)" },
  { key: "replied", label: "Replied", hint: "We replied last; waiting for the customer" },
  { key: "resolved", label: "Resolved", hint: "Closed: nothing more needed until the customer writes again" },
];
type NumberFilter = "" | Channel;

interface NumberInfo {
  channel: Channel;
  number: string;
  service: string;
  configured: boolean;
}
interface Status {
  configured: boolean;
  numbers?: NumberInfo[];
  lastRefresh: { at: string; ok: boolean; note: string } | null;
  team: { id: string; name: string }[];
  me: string;
  stats: { avgFirstResponseSec7d: number | null; answered7d: number; waitingNow: number };
}
interface Row {
  id: string;
  channel: Channel;
  number: string;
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
  neverReplied: boolean;
  canReplyUntil: string | null;
  client: ClientStatus | null;
}
interface ListResponse {
  counts: Partial<Record<Group, number>>;
  conversations: Row[];
  next: string | null;
}
interface Chat {
  conversation: {
    id: string;
    channel: Channel;
    number: string;
    service: string;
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
    canSendTemplate: boolean;
    salesiqRequest: boolean;
    canStartOnDoubleTick: boolean;
    canClose: boolean;
    closedHere: { at: string; by: string | null } | null;
    suppressed: boolean;
    canTransfer: boolean;
    transferred: { at: string; by: string | null; leadId: number | null; created: boolean; handledBy: string | null } | null;
    client: ClientStatus | null;
    refreshedAt: string | null;
  };
  messages: Message[];
  note: string | null;
}

const CHAT_ID = /^(\d{6,30}|dt-\d{8,15})$/;
const errorText = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong");

// ── Page ────────────────────────────────────────────────────────────────────────────────────────
export default function WhatsappPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [group, setGroup] = useState<Group>("pending");
  const [number, setNumber] = useState<NumberFilter>("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [assigned, setAssigned] = useState("");
  const [list, setList] = useState<ListResponse | null>(null);
  const [listError, setListError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [newChat, setNewChat] = useState(false);

  // Selected chat in the address (?c=…), so a reload or a shared link opens the same chat.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("c");
    if (c && CHAT_ID.test(c)) setSelected(c);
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
      if (number) p.set("number", number);
      if (before) p.set("before", before);
      return `/api/whatsapp/conversations?${p}`;
    },
    [group, query, assigned, number],
  );

  const loadList = useCallback(() => {
    api
      .get<ListResponse>(listPath())
      .then((d) => {
        // Keep "Load older chats" pages already shown when the first page refreshes.
        setList((cur) => {
          if (!cur || cur.conversations.length <= d.conversations.length) return d;
          const fresh = new Set(d.conversations.map((c) => c.id));
          return { ...d, conversations: [...d.conversations, ...cur.conversations.slice(d.conversations.length).filter((c) => !fresh.has(c.id))], next: cur.next };
        });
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
  const numbers = status?.numbers ?? [];
  const dtReady = numbers.some((n) => n.channel === "doubletick" && n.configured);
  const missing = numbers.filter((n) => !n.configured);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <NavBar />
      <main className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col px-5 pb-5 pt-4">
        {/* Header */}
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="section-label">Customer conversations</p>
            <h1 className="heading-display mt-1 text-[2.1rem] leading-none text-ink-950">WhatsApp</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-600">
              {numbers.map((n) => (
                <span key={n.channel} className="inline-flex items-center gap-1.5">
                  <NumberTag channel={n.channel} number={n.number} long />
                  {!n.configured && <span className="text-red-600">not connected</span>}
                </span>
              ))}
              <span className="text-ink-500">· every reply goes out from the number the chat came in on</span>
            </div>
          </div>
          <div className="flex flex-wrap items-stretch gap-2">
            {status && (
              <>
                <Kpi value={String(status.stats.waitingNow)} label="Waiting for a reply" alert={status.stats.waitingNow > 0} />
                <Kpi value={duration(status.stats.avgFirstResponseSec7d)} label="Avg. first response · 7 days" />
                <Kpi value={String(status.stats.answered7d)} label="Chats answered · 7 days" />
              </>
            )}
            {dtReady && (
              <button type="button" onClick={() => setNewChat(true)} className="btn btn-primary btn-md self-stretch px-5">
                <IconPlus size={16} /> New chat
              </button>
            )}
          </div>
        </div>

        {status && !status.configured && <Notice>WhatsApp isn&apos;t connected on this server yet (its keys are missing), so no chats can be shown.</Notice>}
        {status?.configured && missing.length > 0 && (
          <Notice>
            {missing.map((n) => `${prettyPhone(n.number)} (${n.service})`).join(" and ")} isn&apos;t connected on this server, so its chats can&apos;t be shown.
          </Notice>
        )}
        {status?.lastRefresh && !status.lastRefresh.ok && <Notice>The last refresh didn&apos;t fully work ({status.lastRefresh.note}). It tries again every few minutes.</Notice>}

        <div className="flex min-h-0 flex-1 border border-accent-500/20 bg-surface shadow-subtle">
          {/* Inbox */}
          <section className={`min-h-0 w-full flex-col border-accent-500/15 lg:flex lg:w-[380px] lg:shrink-0 lg:border-r ${selected ? "hidden" : "flex"}`} aria-label="Chats">
            <div className="space-y-3 border-b border-ink-100 px-4 pb-0 pt-4">
              {/* Number switch */}
              <div className="grid grid-cols-3 border border-ink-150 bg-cream-100/60 p-0.5" role="radiogroup" aria-label="Business number">
                {(
                  [
                    ["", "Both numbers"],
                    ["salesiq", numbers.find((n) => n.channel === "salesiq")?.number ?? "SalesIQ"],
                    ["doubletick", numbers.find((n) => n.channel === "doubletick")?.number ?? "DoubleTick"],
                  ] as [NumberFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key || "both"}
                    type="button"
                    role="radio"
                    aria-checked={number === key}
                    onClick={() => setNumber(key)}
                    className={`flex items-center justify-center gap-1.5 px-2 py-1.5 font-display text-[12px] transition-colors ${
                      number === key ? "bg-surface text-ink-950 shadow-subtle" : "text-ink-500 hover:text-ink-900"
                    }`}
                  >
                    {key && <span className={`h-1.5 w-1.5 rounded-full ${key === "doubletick" ? "bg-gold-500" : "bg-cobalt-500"}`} />}
                    {key ? `···${label.replace(/\D/g, "").slice(-4)}` : label}
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <label className="relative block flex-1">
                  <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
                  <input className="field-input pl-9" placeholder="Search name or number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search by name or number" />
                </label>
                <select className="field-input w-[7.5rem] shrink-0" value={assigned} onChange={(e) => setAssigned(e.target.value)} aria-label="Assigned to">
                  <option value="">Everyone</option>
                  <option value="me">Mine</option>
                  <option value="none">Unassigned</option>
                  {(status?.team ?? [])
                    .filter((t) => t.id !== status?.me)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name.split(" ")[0]}
                      </option>
                    ))}
                </select>
              </div>

              <div className="-mx-4 flex gap-0 overflow-x-auto px-2" role="tablist">
                {GROUPS.map((g) => (
                  <button
                    key={g.key}
                    role="tab"
                    aria-selected={group === g.key}
                    title={g.hint}
                    onClick={() => setGroup(g.key)}
                    className={`relative shrink-0 px-2.5 pb-2.5 pt-1 font-display text-[12.5px] transition-colors ${group === g.key ? "text-ink-950" : "text-ink-500 hover:text-ink-900"}`}
                  >
                    {g.label}
                    {list?.counts?.[g.key] !== undefined && (
                      <span className={`ml-1.5 px-1.5 py-px text-[10.5px] ${group === g.key ? "bg-block text-on-block" : "bg-ink-50 text-ink-500"}`}>{list.counts[g.key]}</span>
                    )}
                    {group === g.key && <span className="absolute inset-x-2 bottom-0 h-[2px] bg-terra-500" />}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto" data-mx-noreveal="">
              {listError && <p className="p-4 text-sm text-red-600">{listError}</p>}
              {!list ? (
                <RowSkeletons />
              ) : list.conversations.length === 0 ? (
                <div className="flex flex-col items-center px-6 py-16 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-100 text-accent-500">
                    <IconChat size={22} />
                  </span>
                  <p className="mt-3 font-display text-[15px] text-ink-900">{query ? "No chat matches that search" : "Nothing here"}</p>
                  <p className="mt-1 text-[12.5px] text-ink-500">{query ? "Try a name, or the last digits of the number." : "Chats in this view will appear here."}</p>
                </div>
              ) : (
                <ul>
                  {list.conversations.map((c) => (
                    <InboxRow key={c.id} c={c} active={selected === c.id} assignee={c.assignedTo ? teamName.get(c.assignedTo) ?? "Assigned" : null} onClick={() => select(c.id)} />
                  ))}
                </ul>
              )}
              {list?.next && (
                <div className="p-3 text-center">
                  <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="btn btn-ghost btn-sm">
                    {loadingMore ? "Loading…" : "Load older chats"}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Chat */}
          <section className={`relative min-h-0 min-w-0 flex-1 flex-col ${selected ? "flex" : "hidden lg:flex"}`} aria-label="Chat">
            {selected ? (
              <ChatView
                key={selected}
                id={selected}
                team={status?.team ?? []}
                onBack={() => select(null)}
                onOpenChat={(chatId) => {
                  select(chatId);
                  loadList();
                }}
                onChanged={() => {
                  loadList();
                  loadStatus();
                }}
              />
            ) : (
              <div className="wa-wall flex flex-1 flex-col items-center justify-center p-8 text-center">
                <span className="flex h-16 w-16 items-center justify-center rounded-full bg-surface text-accent-500 shadow-subtle">
                  <IconChat size={28} />
                </span>
                <p className="mt-4 font-display text-[18px] text-ink-950">Pick a chat to read it and reply</p>
                <p className="mt-1 max-w-sm text-[13px] text-ink-600">Both business numbers are in this one inbox; a reply always goes out from the chat&apos;s own number.</p>
                {dtReady && (
                  <button type="button" onClick={() => setNewChat(true)} className="btn btn-secondary btn-sm mt-5">
                    <IconPlus size={14} /> Start a new chat
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </main>

      {newChat && (
        <TemplateDialog
          onClose={() => setNewChat(false)}
          onOpenChat={(id) => {
            setNewChat(false);
            select(id);
          }}
          onSent={(id) => {
            setNewChat(false);
            select(id);
            loadList();
          }}
        />
      )}
    </div>
  );
}

function Kpi({ value, label, alert }: { value: string; label: string; alert?: boolean }) {
  return (
    <div className={`min-w-[8.5rem] px-4 py-2.5 ${alert ? "bg-terra-500 text-on-terra" : "bg-block text-on-block"}`}>
      <p className="font-display text-[1.35rem] leading-none tracking-[-0.02em]">{value}</p>
      <p className="mt-1.5 text-[11.5px] opacity-90">{label}</p>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-start gap-2 border-l-4 border-red-600 bg-red-50 px-4 py-2.5 text-[13px] text-red-700">
      <IconInfo size={15} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function RowSkeletons() {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: 7 }, (_, i) => (
        <li key={i} className="flex gap-3 border-b border-ink-100 px-4 py-3.5">
          <span className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-ink-100" />
          <span className="flex-1 space-y-2 pt-1">
            <span className="block h-3 w-2/5 animate-pulse bg-ink-100" />
            <span className="block h-3 w-4/5 animate-pulse bg-ink-50" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function InboxRow({ c, active, assignee, onClick }: { c: Row; active: boolean; assignee: string | null; onClick: () => void }) {
  const waiting = c.group === "pending";
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={`relative flex w-full gap-3 border-b border-ink-100 px-4 py-3 text-left transition-colors ${active ? "bg-accent-100/70" : "hover:bg-cream-100/70"}`}
      >
        {active && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent-500" />}
        <Avatar name={c.name} phone={c.phone} channel={c.channel} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={`truncate text-[14px] ${waiting ? "font-semibold text-ink-950" : "font-medium text-ink-900"}`}>{c.name || prettyPhone(c.phone) || "Unknown"}</span>
            <span className={`shrink-0 text-[11px] ${waiting ? "font-semibold text-terra-500" : "text-ink-500"}`}>{shortWhen(c.lastMessageAt)}</span>
          </span>
          <span className="mt-0.5 flex items-center justify-between gap-2">
            <span className={`truncate text-[13px] ${waiting ? "text-ink-800" : "text-ink-500"}`}>
              {c.lastMessageFrom === "operator" && <span className="text-ink-400">You: </span>}
              {c.lastMessageText || "—"}
            </span>
            {waiting && c.waiting > 0 && (
              <span className="flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-full bg-terra-500 px-1.5 text-[11px] font-semibold text-on-terra" title="Customer messages since our last reply">
                {c.waiting}
              </span>
            )}
          </span>
          <ClientLine s={c.client} />
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-500">
            <GroupChip group={c.group} />
            {waiting && c.neverReplied && <GroupChip group="new" />}
            <NumberTag channel={c.channel} number={c.number} />
            {assignee && <span className="truncate">· {assignee.split(" ")[0]}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}

// ── One chat ────────────────────────────────────────────────────────────────────────────────────
// What the attach button takes: the same list the server checks (apps/api/src/whatsapp/outgoingFile.ts),
// which also looks at each file's contents. WhatsApp's own limit is 16 MB.
const ATTACH_TYPES = ["pdf", "jpg", "jpeg", "png", "mp4", "docx", "xlsx", "pptx", "doc", "xls", "ppt", "txt", "csv"];
const ATTACH_MAX = 16 * 1024 * 1024;
const MAX_CAPTION = 1000;

function attachProblem(f: File): string | null {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
  if (!ATTACH_TYPES.includes(ext)) return "Send a PDF, a photo (JPG or PNG), an MP4 video, or a Word, Excel, PowerPoint, text or CSV file.";
  if (f.size === 0) return "That file is empty.";
  if (f.size > ATTACH_MAX) return "WhatsApp takes files up to 16 MB.";
  return null;
}

function ChatView({
  id,
  team,
  onBack,
  onOpenChat,
  onChanged,
}: {
  id: string;
  team: { id: string; name: string }[];
  onBack: () => void;
  onOpenChat: (chatId: string) => void;
  onChanged: () => void;
}) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Replies shown the moment Send is pressed, until the chat has them back (sentAt: when the server took it).
  const [pending, setPending] = useState<{ id: string; text: string; at: string; sentAt?: number; fileName?: string }[]>([]);
  // A file picked with the attach button (or pasted): goes out with the typed text as its caption.
  const [attachment, setAttachment] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [sendError, setSendError] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  // A SalesIQ chat that SalesIQ turned into a request: start on the DoubleTick number instead.
  const [dtStart, setDtStart] = useState(false);
  const [image, setImage] = useState<{ src: string; name: string } | null>(null);
  const [newBelow, setNewBelow] = useState(false);
  const [closing, setClosing] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferNote, setTransferNote] = useState("");
  const [transferring, setTransferring] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const lastCount = useRef(0);

  const load = useCallback(
    (refresh: boolean) =>
      api
        .get<Chat>(`/api/whatsapp/conversations/${encodeURIComponent(id)}${refresh ? "?refresh=1" : ""}`)
        .then((d) => {
          setChat(d);
          setError("");
        })
        .catch((err) => setError(errorText(err))),
    [id],
  );
  useEffect(() => {
    // Saved messages at once, then anything new from SalesIQ / DoubleTick (that can take a few seconds).
    void load(false).then(() => load(true));
    // While the chat is open: pick up new messages (the server asks at most every 15 s).
    const t = setInterval(() => document.visibilityState === "visible" && void load(true), 10_000);
    return () => clearInterval(t);
  }, [load]);

  // Stay at the newest message when new ones arrive, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    const n = (chat?.messages.length ?? 0) + pending.length;
    if (el && n !== lastCount.current) {
      if (atBottom.current || lastCount.current === 0) el.scrollTop = el.scrollHeight;
      else if (n > lastCount.current) setNewBelow(true);
    }
    lastCount.current = n;
  }, [chat, pending]);

  // The reply box grows with its text (up to about 7 lines).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const c = chat?.conversation;
  const window24 = windowLeft(c?.canReplyUntil ?? null);

  // A pending reply goes once the chat has it (same text, sent since), or a minute after the server took it.
  useEffect(() => {
    if (!chat) return;
    setPending((list) => {
      const next = list.filter(
        (p) =>
          !chat.messages.some(
            (m) =>
              m.from === "operator" &&
              Date.parse(m.at) >= Date.parse(p.at) - 120_000 &&
              (p.fileName ? m.kind === "file" && m.file?.name === p.fileName : (m.text ?? "").trim() === p.text),
          ) &&
          !(p.sentAt && Date.now() - p.sentAt > 60_000),
      );
      return next.length === list.length ? list : next;
    });
  }, [chat]);

  function attach(f: File | null | undefined) {
    if (!f) return;
    const problem = attachProblem(f);
    setSendError(problem ?? "");
    if (!problem) {
      setAttachment(f);
      box.current?.focus();
    }
  }

  // A screenshot pasted into the reply box is attached (as a PNG), as in WhatsApp itself.
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const f = Array.from(e.clipboardData.files)[0];
    if (!f) return;
    e.preventDefault();
    attach(f.name && f.name !== "image.png" ? f : new File([f], `screenshot-${Date.now()}.png`, { type: f.type }));
  }

  async function sendFile(file: File) {
    const caption = text.trim();
    if (caption.length > MAX_CAPTION) {
      setSendError(`A message with a file can be at most ${MAX_CAPTION} characters.`);
      return;
    }
    const key = `pending-${Date.now()}`;
    setPending((list) => [...list, { id: key, text: `📎 ${file.name}${caption ? `\n${caption}` : ""}`, at: new Date().toISOString(), fileName: file.name }]);
    setText("");
    setAttachment(null);
    atBottom.current = true;
    setSending(true);
    setSendError("");
    try {
      const form = new FormData();
      form.append("caption", caption);
      form.append("file", file, file.name);
      const d = await api.postFormData<Chat>(`/api/whatsapp/conversations/${encodeURIComponent(id)}/file`, form);
      setPending((list) => list.map((p) => (p.id === key ? { ...p, sentAt: Date.now() } : p)));
      setChat(d);
      onChanged();
      if (!id.startsWith("dt-")) setTimeout(() => void load(true), 2500);
    } catch (err) {
      setPending((list) => list.filter((p) => p.id !== key));
      setAttachment((a) => a ?? file);
      setText((t) => t || caption);
      setSendError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  async function send() {
    if (attachment) {
      if (!sending) void sendFile(attachment);
      return;
    }
    const body = text.trim();
    if (!body || sending) return;
    // Shown at once, with a clock, while it goes out.
    const key = `pending-${Date.now()}`;
    setPending((list) => [...list, { id: key, text: body, at: new Date().toISOString() }]);
    setText("");
    atBottom.current = true;
    setSending(true);
    setSendError("");
    try {
      const d = await api.post<Chat>(`/api/whatsapp/conversations/${encodeURIComponent(id)}/reply`, { text: body });
      setPending((list) => list.map((p) => (p.id === key ? { ...p, sentAt: Date.now() } : p)));
      setChat(d);
      onChanged();
      // SalesIQ returns no message id: its copy of the reply arrives with the server's refresh.
      if (!id.startsWith("dt-")) setTimeout(() => void load(true), 2500);
    } catch (err) {
      setPending((list) => list.filter((p) => p.id !== key));
      setText((t) => t || body);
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

  async function transferToJay() {
    if (transferring) return;
    setTransferring(true);
    setError("");
    try {
      const d = await api.post<Chat>(`/api/whatsapp/conversations/${encodeURIComponent(id)}/transfer-to-jay`, { note: transferNote.trim() });
      setChat(d);
      setTransferOpen(false);
      setTransferNote("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setTransferring(false);
    }
  }

  async function setClosed(close: boolean) {
    if (closing) return;
    setClosing(true);
    setError("");
    try {
      const d = await api.post<Chat>(`/api/whatsapp/conversations/${encodeURIComponent(id)}/${close ? "close" : "reopen"}`, {});
      setChat(d);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setClosing(false);
    }
  }

  async function assign(userId: string) {
    try {
      await api.post(`/api/whatsapp/conversations/${encodeURIComponent(id)}/assign`, { userId: userId || null });
      await load(false);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  function jumpDown() {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setNewBelow(false);
  }

  const visible: Message[] = [
    ...(chat?.messages ?? []).filter((m) => m.kind !== "info" || m.text),
    ...pending.map(
      (p): Message => ({ id: p.id, at: p.at, from: "operator", name: null, kind: "text", text: p.text, file: null, delivered: false, isRead: null, delivery: null, errorCode: null, typedBy: null, pending: true }),
    ),
  ];
  const channel: Channel = c?.channel ?? (id.startsWith("dt-") ? "doubletick" : "salesiq");

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Chat header */}
        <header className="flex items-center justify-between gap-3 border-b border-ink-100 bg-surface px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={onBack} className="-ml-1 p-1 text-accent-500 lg:hidden" aria-label="Back to chats">
              <IconBack size={20} />
            </button>
            <Avatar name={c?.name ?? null} phone={c?.phone ?? null} size={42} channel={channel} />
            <div className="min-w-0">
              <p className="truncate font-display text-[17px] leading-tight text-ink-950">{c ? c.name || prettyPhone(c.phone) || "Unknown" : "…"}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-600">
                {c?.name && c.phone && <span>{prettyPhone(c.phone)}</span>}
                {c && (
                  <span className="inline-flex items-center gap-1">
                    on <NumberTag channel={c.channel} number={c.number} long />
                  </span>
                )}
                {c?.suppressed && (
                  <span className="inline-flex items-center gap-1 bg-red-50 px-1.5 text-red-700">
                    <IconShield size={11} /> Suppression list
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {c?.statusLabel && (
              <span className={`hidden px-2 py-0.5 font-display text-[11px] sm:inline ${c.stateKey === "end" ? "bg-ink-100 text-ink-600" : "bg-accent-100 text-accent-700"}`}>{c.statusLabel}</span>
            )}
            {c?.canTransfer && (
              <button
                type="button"
                onClick={() => setTransferOpen((v) => !v)}
                aria-expanded={transferOpen}
                className={`btn btn-sm ${c.transferred ? "btn-ghost" : "btn-secondary"}`}
                title={
                  c.transferred
                    ? `Transferred ${fullWhen(c.transferred.at)}${c.transferred.by ? ` by ${c.transferred.by}` : ""}`
                    : "Make this chat a CRM lead of Jay (interested in the equity baskets)"
                }
              >
                {c.transferred ? <IconCheck size={14} /> : <IconSend size={14} />} {c.transferred ? "Sent to Jay" : "Transfer to Jay"}
              </button>
            )}
            {c?.canClose && (
              <button type="button" onClick={() => void setClosed(true)} disabled={closing} className="btn btn-secondary btn-sm" title="Close on the dashboard only: the chat moves to Resolved, and comes back to Pending when the customer writes again">
                <IconCheck size={14} /> {closing ? "Closing…" : "Close chat"}
              </button>
            )}
            {c?.closedHere && (
              <button type="button" onClick={() => void setClosed(false)} disabled={closing} className="btn btn-ghost btn-sm" title="Move this chat back to the open chats">
                {closing ? "Reopening…" : "Reopen"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className={`p-2 transition-colors xl:hidden ${showDetails ? "bg-accent-100 text-accent-700" : "text-ink-500 hover:text-accent-500"}`}
              aria-label="Contact details"
              aria-pressed={showDetails}
            >
              <IconInfo size={18} />
            </button>
          </div>
        </header>

        {transferOpen && c && (
          <div className="border-b border-ink-100 bg-cream-100/70 px-4 py-3 text-[12.5px] text-ink-700">
            <p>
              {c.transferred ? (
                <>
                  Already transferred {fullWhen(c.transferred.at)}
                  {c.transferred.by ? ` by ${c.transferred.by}` : ""}
                  {c.transferred.created ? " as Jay's new lead" : c.transferred.handledBy ? ` (added to ${c.transferred.handledBy}'s lead)` : ""}. Sending it again adds this chat to the same lead&apos;s journey.
                </>
              ) : (
                <>
                  Make <b className="font-medium text-ink-900">{c.name || prettyPhone(c.phone) || "this customer"}</b> a CRM lead of Jay. Source: Transferred from WhatsApp ({prettyPhone(c.number)}), with their recent messages and client status. If the CRM already has them, the chat is added to that lead instead.
                </>
              )}
            </p>
            <textarea
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value.slice(0, 1000))}
              rows={2}
              placeholder="Note for Jay (optional), e.g. wants the Mid & Small Cap factsheet, call after 6 pm"
              className="field-input mt-2 w-full resize-none text-[13px]"
            />
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTransferOpen(false)} disabled={transferring}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void transferToJay()} disabled={transferring}>
                <IconSend size={14} /> {transferring ? "Transferring…" : c.transferred ? "Send again" : "Transfer to Jay"}
              </button>
            </div>
          </div>
        )}

        {/* Messages */}
        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget;
              atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              if (atBottom.current) setNewBelow(false);
            }}
            className="wa-wall h-full overflow-y-auto px-4 pb-5 pt-2 sm:px-8"
            data-mx-noreveal=""
          >
            {error && <p className="mx-auto mt-3 max-w-md bg-red-50 px-3 py-2 text-center text-[12.5px] text-red-700">{error}</p>}
            {chat?.note && <p className="mt-3 text-center text-[12px] text-ink-500">{chat.note}</p>}
            {!chat ? (
              <div className="space-y-3 pt-6" aria-hidden="true">
                {[52, 38, 64, 30].map((w, i) => (
                  <div key={i} className={`flex ${i % 2 ? "justify-end" : ""}`}>
                    <div className="h-12 animate-pulse bg-surface/80" style={{ width: `${w}%` }} />
                  </div>
                ))}
              </div>
            ) : visible.length === 0 ? (
              <p className="pt-16 text-center text-[13px] text-ink-500">No messages in this chat yet.</p>
            ) : (
              visible.map((m, i) => {
                const prev = visible[i - 1];
                const newDay = !prev || dayKey(new Date(prev.at)) !== dayKey(new Date(m.at));
                const side = (x: Message) => (x.from === "visitor" ? "them" : x.kind === "auto" ? "auto" : "us");
                const first =
                  newDay || !prev || prev.kind === "info" || prev.from === "system" || side(prev) !== side(m) || (prev.name ?? "") !== (m.name ?? "") || new Date(m.at).getTime() - new Date(prev.at).getTime() > 5 * 60_000;
                return (
                  <div key={m.id}>
                    {newDay && (
                      <div className="sticky top-2 z-[1] my-4 flex justify-center">
                        <span className="bg-surface px-3 py-1 font-display text-[11px] text-ink-600 shadow-subtle">{dayLabel(m.at)}</span>
                      </div>
                    )}
                    {m.kind === "info" || m.from === "system" ? (
                      <SystemLine m={m} />
                    ) : (
                      <Bubble chatId={id} channel={channel} m={m} first={first} onImage={(src, name) => setImage({ src, name })} />
                    )}
                  </div>
                );
              })
            )}
          </div>
          {newBelow && (
            <button type="button" onClick={jumpDown} className="absolute bottom-4 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 bg-block px-3 py-1.5 font-display text-[12px] text-on-block shadow-lg">
              <IconArrowDown size={14} /> New messages
            </button>
          )}
        </div>

        {/* Composer */}
        <footer className="border-t border-ink-100 bg-surface px-4 pb-3 pt-2.5">
          {c?.closedHere && (
            <p className="mb-2 flex items-center gap-1.5 text-[12px] text-ink-600">
              <IconCheck size={13} className="text-accent-500" />
              Closed{c.closedHere.by ? ` by ${c.closedHere.by.split(" ")[0]}` : ""} · {fullWhen(c.closedHere.at)} — it reopens when the customer writes, or when you send a message.
            </p>
          )}
          {sendError && <p className="mb-2 text-[12.5px] text-red-600">{sendError}</p>}
          {c?.salesiqRequest ? (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-cream-100/70 px-4 py-3">
              <p className="flex max-w-xl items-start gap-2 text-[13px] text-ink-700">
                <IconClock size={16} className="mt-0.5 shrink-0 text-ink-500" />
                <span>
                  <span className="font-medium text-ink-900">SalesIQ no longer takes replies in this chat.</span> Nobody accepted it in SalesIQ in time, so
                  SalesIQ turned it into a request. It opens again if the customer writes.
                  {c.canStartOnDoubleTick && c.phone ? " To reach them now, send an approved template from the DoubleTick number." : ""}
                </span>
              </p>
              {c.canStartOnDoubleTick && c.phone && (
                <button type="button" onClick={() => setDtStart(true)} className="btn btn-primary btn-sm" disabled={c.suppressed}>
                  <IconTemplate size={14} /> Send from DoubleTick
                </button>
              )}
            </div>
          ) : c && !window24 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-cream-100/70 px-4 py-3">
              <p className="flex max-w-xl items-start gap-2 text-[13px] text-ink-700">
                <IconClock size={16} className="mt-0.5 shrink-0 text-ink-500" />
                <span>
                  <span className="font-medium text-ink-900">Reply window closed.</span> WhatsApp allows free replies only within 24 hours of the customer&apos;s last message.
                  {c.canSendTemplate ? " You can still send an approved template." : " It opens again when they write."}
                </span>
              </p>
              {c.canSendTemplate && (
                <button type="button" onClick={() => setTemplateOpen(true)} className="btn btn-primary btn-sm" disabled={c.suppressed}>
                  <IconTemplate size={14} /> Send a template
                </button>
              )}
            </div>
          ) : (
            <>
              {window24 && (
                <div className="mb-2 flex items-center gap-2 text-[11.5px] text-ink-500">
                  <span className="relative h-1 w-24 overflow-hidden bg-ink-100">
                    <span className={`absolute inset-y-0 left-0 ${window24.share < 0.15 ? "bg-terra-500" : "bg-accent-500"}`} style={{ width: `${window24.share * 100}%` }} />
                  </span>
                  Reply window · {window24.label} left
                  <span className="hidden sm:inline">· goes out from {c ? prettyPhone(c.number) : "the business number"}; the chat shows who typed it</span>
                </div>
              )}
              {attachment && (
                <div className="mb-2 flex items-center gap-2 bg-cream-100/70 px-3 py-2 text-[12.5px] text-ink-700">
                  <IconClip size={14} className="shrink-0 text-ink-500" />
                  <span className="min-w-0 truncate font-medium text-ink-900">{attachment.name}</span>
                  <span className="shrink-0 text-ink-500">{fileSize(attachment.size)}</span>
                  <span className="hidden shrink-0 text-ink-400 sm:inline">· anything you type goes with it</span>
                  <button type="button" onClick={() => setAttachment(null)} disabled={sending} className="ml-auto shrink-0 p-1 text-ink-500 hover:text-ink-900" aria-label="Remove the file" title="Remove the file">
                    <IconClose size={14} />
                  </button>
                </div>
              )}
              <div className="flex items-end gap-2">
                <input
                  ref={picker}
                  type="file"
                  className="hidden"
                  accept={ATTACH_TYPES.map((x) => `.${x}`).join(",")}
                  onChange={(e) => {
                    attach(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => picker.current?.click()}
                  disabled={!c || sending}
                  className="p-2.5 text-ink-500 transition-colors hover:bg-accent-100 hover:text-accent-700"
                  title="Attach a file: PDF, photo, video, Word, Excel or PowerPoint (up to 16 MB)"
                  aria-label="Attach a file"
                >
                  <IconClip size={19} />
                </button>
                {c?.canSendTemplate && (
                  <button type="button" onClick={() => setTemplateOpen(true)} className="p-2.5 text-ink-500 transition-colors hover:bg-accent-100 hover:text-accent-700" title="Send a template" aria-label="Send a template">
                    <IconTemplate size={19} />
                  </button>
                )}
                <div className="relative flex-1">
                  <textarea
                    ref={box}
                    className="field-input block resize-none py-2.5 pr-14 leading-[1.45]"
                    rows={1}
                    placeholder={attachment ? "Add a message (optional)…" : "Write a reply…"}
                    value={text}
                    maxLength={4000}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={onKey}
                    onPaste={onPaste}
                    disabled={!c || sending}
                    aria-label="Reply"
                  />
                  {text.length > 3500 && <span className="absolute bottom-2 right-3 text-[10.5px] text-ink-500">{4000 - text.length}</span>}
                </div>
                <button type="button" onClick={() => void send()} disabled={(!text.trim() && !attachment) || sending} className="btn btn-primary btn-md h-[2.75rem] px-4" aria-label="Send">
                  <IconSend size={16} />
                  <span className="hidden sm:inline">{sending ? "Sending…" : "Send"}</span>
                </button>
              </div>
              <p className="mt-1.5 text-[11px] text-ink-400">Enter to send · Shift + Enter for a new line · paste a screenshot to attach it</p>
            </>
          )}
        </footer>
      </div>

      {/* Details */}
      {c && (
        <aside
          className={`min-h-0 w-[300px] shrink-0 flex-col overflow-y-auto border-l border-ink-100 bg-surface ${
            showDetails ? "absolute inset-y-0 right-0 z-10 flex shadow-2xl xl:static xl:shadow-none" : "hidden xl:flex"
          }`}
          aria-label="Contact details"
          data-mx-noreveal=""
        >
          <Details chat={chat!} team={team} onAssign={(v) => void assign(v)} />
        </aside>
      )}

      {templateOpen && c && (
        <TemplateDialog
          chat={{ id: c.id, phone: c.phone, name: c.name }}
          onClose={() => setTemplateOpen(false)}
          onSent={() => {
            setTemplateOpen(false);
            atBottom.current = true;
            void load(false);
            onChanged();
          }}
        />
      )}
      {dtStart && c?.phone && (
        <TemplateDialog
          initialPhone={c.phone}
          onClose={() => setDtStart(false)}
          onOpenChat={(chatId) => {
            setDtStart(false);
            onOpenChat(chatId);
          }}
          onSent={(chatId) => {
            setDtStart(false);
            onOpenChat(chatId);
          }}
        />
      )}
      {image && <Lightbox src={image.src} name={image.name} onClose={() => setImage(null)} />}
    </div>
  );
}

function Details({ chat, team, onAssign }: { chat: Chat; team: { id: string; name: string }[]; onAssign: (userId: string) => void }) {
  const c = chat.conversation;
  const [copied, setCopied] = useState(false);
  const w = windowLeft(c.canReplyUntil);
  const files = chat.messages.filter((m) => m.kind === "file").length;
  return (
    <div className="flex flex-col">
      <div className="flex flex-col items-center border-b border-ink-100 px-5 pb-5 pt-6 text-center">
        <Avatar name={c.name} phone={c.phone} size={72} />
        <p className="mt-3 font-display text-[17px] text-ink-950">{c.name || "No name on WhatsApp"}</p>
        {c.phone && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(c.phone!).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
            className="mt-1 inline-flex items-center gap-1.5 text-[13px] text-ink-600 hover:text-accent-500"
            title="Copy number"
          >
            {prettyPhone(c.phone)} <IconCopy size={12} />
            {copied && <span className="text-[11px] text-accent-500">copied</span>}
          </button>
        )}
        {c.email && <p className="mt-0.5 break-all text-[12.5px] text-ink-500">{c.email}</p>}
        {c.suppressed && (
          <p className="mt-3 flex items-start gap-1.5 bg-red-50 px-3 py-2 text-left text-[12px] text-red-700">
            <IconShield size={14} className="mt-0.5 shrink-0" /> On the suppression list (no WhatsApp): templates can&apos;t be sent to this number.
          </p>
        )}
      </div>

      <div className="space-y-4 px-5 py-5">
        <label className="block">
          <span className="section-label">Assigned to</span>
          <select className="field-input mt-1.5" value={c.assignedTo ?? ""} onChange={(e) => onAssign(e.target.value)}>
            <option value="">Nobody</option>
            {team.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>

        <div>
          <span className="section-label">Client</span>
          <div className="mt-2">
            <ClientBaskets s={c.client} />
          </div>
        </div>

        <dl className="space-y-3 text-[13px]">
          <Fact label="Business number">
            <NumberTag channel={c.channel} number={c.number} long />
          </Fact>
          <Fact label="Status">{c.statusLabel || "—"}</Fact>
          <Fact label={`${c.service} agent`}>{c.attender || "—"}</Fact>
          {c.department && <Fact label="Department">{c.department}</Fact>}
          <Fact label="Reply window">{w ? `${w.label} left` : "Closed"}</Fact>
          <Fact label="First response">{duration(c.firstResponseSec)}</Fact>
          <Fact label="Customer's last message">{fullWhen(c.lastVisitorAt)}</Fact>
          <Fact label="Chat started">{fullWhen(c.startedAt)}</Fact>
          {files > 0 && <Fact label="Photos and files">{files}</Fact>}
        </dl>
        <p className="border-t border-ink-100 pt-3 text-[11px] leading-relaxed text-ink-400">
          Photos, voice notes and videos aren&apos;t stored here: each opens straight from {c.service}. Updated {fullWhen(c.refreshedAt)}.
        </p>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-ink-500">{label}</dt>
      <dd className="min-w-0 text-right text-ink-900">{children}</dd>
    </div>
  );
}
