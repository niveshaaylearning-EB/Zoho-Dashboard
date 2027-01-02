"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { NavBar } from "@/components/NavBar";
import { api, ApiError } from "@/lib/apiClient";
import { IconBack, IconCheck, IconClip, IconClose, IconFile, IconInfo, IconSearch, IconSend, IconShield } from "@/components/whatsapp/icons";
import { API_URL, Avatar, ClientBaskets, ClientLine, fileSize, fullWhen, shortWhen, type ClientStatus } from "@/components/whatsapp/parts";
import { EmailFrame } from "@/components/email/EmailFrame";
import {
  IconAlertOctagon,
  IconArchive,
  IconBan,
  IconChevron,
  IconFlag,
  IconFolderMove,
  IconHelp,
  IconHourglass,
  IconInbox,
  IconLayers,
  IconMail,
  IconMailOpen,
  IconPaperPlane,
  IconPencil,
  IconRefresh,
  IconReply,
  IconReplyAll,
  IconTrash,
  IconUser,
} from "@/components/email/icons";

/**
 * Email: the research.smallcase@niveshaay.com mailbox — its folders, each email exactly as it was
 * sent, replies from the same mailbox in the same thread, and who each sender is in the client file.
 * Private to two people — the server (apps/api/src/config/emailAccess.ts) answers 404 to anyone
 * else, so nothing on this page is protected by the page itself.
 */

type FolderKey = "inbox" | "complaints" | "queries" | "confirmation" | "subscription" | "sent" | "drafts" | "archive" | "junk" | "deleted";
interface Folder {
  key: FolderKey;
  name: string;
  unread: number;
  total: number;
}
interface Person {
  name: string | null;
  address: string | null;
}
interface Item {
  id: string;
  conversationId: string;
  subject: string;
  from: Person;
  to: Person[];
  cc: Person[];
  counterpart: Person;
  at: string | null;
  preview: string;
  isRead: boolean;
  hasAttachments: boolean;
  flagged: boolean;
  important: boolean;
  isDraft: boolean;
  folder: FolderKey | null;
  fromUs: boolean;
  client?: ClientStatus | null;
  clientPending?: boolean;
}
interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
  inline: boolean;
  contentId: string | null;
  kind: string;
}
interface ThreadMessage extends Item {
  replyTo: Person[];
  body: string;
  bodyType: string;
  attachments: Attachment[];
  copies: { id: string; folder: FolderKey | null; isRead: boolean }[];
}
interface Transfer {
  at: string;
  by: string | null;
  leadId: number | null;
  created: boolean;
  handledBy: string | null;
}
interface Thread {
  mailbox: string;
  conversationId: string;
  subject: string;
  messages: ThreadMessage[];
  more: boolean;
  person: Person | null;
  client: ClientStatus | null;
  clientPending: boolean;
  suppressed: boolean;
  canTransfer: boolean;
  transfer: Transfer | null;
}
interface Status {
  mailbox: string;
  signedIn: boolean;
  canSend: boolean;
}

const FOLDER_ICON: Record<FolderKey, (p: { size?: number; className?: string }) => ReactNode> = {
  inbox: IconInbox,
  complaints: IconAlertOctagon,
  queries: IconHelp,
  confirmation: IconHourglass,
  subscription: IconLayers,
  sent: IconPaperPlane,
  drafts: IconPencil,
  archive: IconArchive,
  junk: IconBan,
  deleted: IconTrash,
};
const FOLDER_GROUPS: { label: string; keys: FolderKey[] }[] = [
  { label: "Client mail", keys: ["inbox", "complaints", "queries", "confirmation", "subscription"] },
  { label: "Ours", keys: ["sent", "drafts", "archive"] },
  { label: "Other", keys: ["junk", "deleted"] },
];

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || `Something went wrong (${err.status}).`;
  return "Couldn't reach the server. Check the connection and try again.";
}
const who = (p: Person | null | undefined) => p?.name || p?.address || "Unknown sender";
const attachmentUrl = (m: string, a: string, download = false) =>
  `${API_URL}/api/email/attachment?m=${encodeURIComponent(m)}&a=${encodeURIComponent(a)}${download ? "&download=1" : ""}`;
const number = (n: number) => n.toLocaleString("en-IN");
function without<T>(o: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...o };
  delete copy[key];
  return copy;
}

export default function EmailPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folder, setFolder] = useState<FolderKey>("inbox");
  const [items, setItems] = useState<Item[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [signatureOpen, setSignatureOpen] = useState(false);
  const listKey = `${folder}|${query}|${unreadOnly ? 1 : 0}`;
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;

  const loadFolders = useCallback(async (fresh = false) => {
    try {
      const d = await api.get<{ mailbox: string; folders: Folder[] }>(`/api/email/folders${fresh ? "?fresh=1" : ""}`);
      setFolders(d.folders);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    api.get<Status>("/api/email/status").then(setStatus).catch(() => setStatus(null));
    void loadFolders();
    const t = setInterval(() => void loadFolders(), 30_000);
    return () => clearInterval(t);
  }, [loadFolders]);

  // Search waits until typing pauses.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 450);
    return () => clearTimeout(t);
  }, [search]);

  const listUrl = useCallback(
    (cursor?: string | null) => {
      const p = new URLSearchParams({ folder });
      if (cursor) p.set("cursor", cursor);
      if (query) p.set("q", query);
      if (unreadOnly && !query) p.set("unread", "1");
      return `/api/email/messages?${p.toString()}`;
    },
    [folder, query, unreadOnly],
  );

  // A new folder, search or filter: its first page.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setItems([]);
    setNext(null);
    api
      .get<{ items: Item[]; next: string | null }>(listUrl())
      .then((d) => {
        if (!live) return;
        setItems(d.items);
        setNext(d.next);
      })
      .catch((err) => live && setError(errorText(err)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [listUrl]);

  // Every 45 seconds (and sooner while senders are still being looked up in the client file):
  // the first page again, merged with what is on screen, so new emails appear at the top.
  const refreshTop = useCallback(async () => {
    const key = listKeyRef.current;
    try {
      const d = await api.get<{ items: Item[]; next: string | null }>(listUrl());
      if (key !== listKeyRef.current) return;
      setItems((old) => {
        const fresh = new Map(d.items.map((i) => [i.id, i]));
        const rest = old.filter((i) => !fresh.has(i.id));
        return [...d.items, ...rest.filter((i) => (i.at ?? "") < (d.items[d.items.length - 1]?.at ?? "9"))];
      });
    } catch {
      /* the next poll tries again */
    }
  }, [listUrl]);
  const pendingClients = items.some((i) => i.clientPending);
  useEffect(() => {
    const t = setInterval(() => void refreshTop(), pendingClients ? 15_000 : 45_000);
    return () => clearInterval(t);
  }, [refreshTop, pendingClients]);

  async function loadMore() {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    const key = listKey;
    try {
      const d = await api.get<{ items: Item[]; next: string | null }>(listUrl(next));
      if (key !== listKeyRef.current) return;
      setItems((old) => [...old, ...d.items.filter((i) => !old.some((o) => o.id === i.id))]);
      setNext(d.next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoadingMore(false);
    }
  }

  function pickFolder(k: FolderKey) {
    setFolder(k);
    setSelected(null);
    setSearch("");
    setQuery("");
  }

  const current = folders.find((f) => f.key === folder);
  const count = (k: FolderKey) => folders.find((f) => f.key === k)?.unread ?? 0;

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <NavBar />
      <main className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col px-5 pb-5 pt-4">
        {/* Header */}
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="section-label">Client emails</p>
            <h1 className="heading-display mt-1 text-[2.1rem] leading-none text-ink-950">Email</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-600">
              <span className="inline-flex items-center gap-1.5 bg-accent-100 px-2 py-0.5 font-display text-[12px] text-accent-700">
                <IconMail size={13} /> {status?.mailbox || "research.smallcase@niveshaay.com"}
              </span>
              <span className="text-ink-500">· replies go out from this address, in the same thread</span>
            </div>
          </div>
          <div className="flex flex-wrap items-stretch gap-2">
            <button type="button" onClick={() => setSignatureOpen(true)} className="btn btn-secondary btn-md self-stretch px-4">
              <IconPencil size={15} /> Signature
            </button>
            <Kpi value={number(count("inbox"))} label="Unread in Inbox" />
            <Kpi value={number(count("queries"))} label="Unread queries" />
            <Kpi value={number(count("complaints"))} label="Unread complaints" alert={count("complaints") > 0} />
          </div>
        </div>

        {status && !status.signedIn && (
          <Notice>The mailbox isn&apos;t signed in on the server, so emails can&apos;t be shown. It needs one sign-in on the server.</Notice>
        )}
        {status?.signedIn && !status.canSend && <Notice>Replies are off: the mailbox sign-in doesn&apos;t include permission to send.</Notice>}
        {error && <Notice>{error}</Notice>}

        <div className="flex min-h-0 flex-1 overflow-hidden border border-accent-500/20 bg-surface shadow-subtle">
          {/* Folders */}
          <nav className="hidden w-[214px] shrink-0 flex-col overflow-y-auto border-r border-accent-500/15 bg-cream-100/50 py-3 md:flex" aria-label="Folders">
            {FOLDER_GROUPS.map((g) => (
              <div key={g.label} className="mb-3">
                <p className="px-4 pb-1.5 font-display text-[10.5px] uppercase tracking-[0.14em] text-ink-400">{g.label}</p>
                {g.keys.map((k) => {
                  const f = folders.find((x) => x.key === k);
                  if (folders.length && !f) return null;
                  const Icon = FOLDER_ICON[k];
                  const active = folder === k;
                  const hot = k === "complaints" && (f?.unread ?? 0) > 0;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => pickFolder(k)}
                      aria-current={active ? "page" : undefined}
                      className={`group relative flex w-full items-center gap-2.5 px-4 py-2 text-left font-display text-[13.5px] transition-colors ${
                        active ? "bg-surface text-ink-950 shadow-subtle" : "text-ink-700 hover:bg-surface/70 hover:text-ink-950"
                      }`}
                    >
                      {active && <span className="absolute inset-y-1 left-0 w-[3px] bg-terra-500" />}
                      <Icon size={16} className={active ? "text-accent-500" : "text-ink-400 group-hover:text-accent-500"} />
                      <span className="min-w-0 flex-1 truncate">{f?.name ?? k}</span>
                      {!!f?.unread && k !== "sent" && k !== "drafts" && (
                        <span
                          className={`min-w-[1.4rem] px-1.5 py-px text-center text-[10.5px] font-semibold ${
                            hot ? "bg-terra-500 text-on-terra" : active ? "bg-block text-on-block" : "bg-accent-100 text-accent-700"
                          }`}
                        >
                          {f.unread > 99_999 ? "99k+" : number(f.unread)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* List */}
          <section className={`min-h-0 w-full flex-col border-accent-500/15 lg:flex lg:w-[400px] lg:shrink-0 lg:border-r ${selected ? "hidden" : "flex"}`} aria-label="Emails">
            <div className="space-y-3 border-b border-ink-100 px-4 pb-3 pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-display text-[18px] leading-tight text-ink-950">{current?.name ?? "…"}</p>
                  {current && (
                    <p className="text-[11.5px] text-ink-500">
                      {number(current.total)} email{current.total === 1 ? "" : "s"}
                      {current.unread > 0 && ` · ${number(current.unread)} unread`}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <select className="field-input w-[9.5rem] md:hidden" value={folder} onChange={(e) => pickFolder(e.target.value as FolderKey)} aria-label="Folder">
                    {folders.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      void refreshTop();
                      void loadFolders(true);
                    }}
                    className="p-2 text-ink-500 transition-colors hover:bg-cream-100 hover:text-accent-500"
                    title="Check for new emails"
                    aria-label="Check for new emails"
                  >
                    <IconRefresh size={16} />
                  </button>
                </div>
              </div>
              <div className="flex gap-2">
                <label className="relative block flex-1">
                  <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
                  <input
                    className="field-input pl-9"
                    placeholder={`Search ${current?.name ?? "this folder"}`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search emails"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setUnreadOnly((u) => !u)}
                  aria-pressed={unreadOnly}
                  disabled={Boolean(query)}
                  className={`shrink-0 border px-3 font-display text-[12.5px] transition-colors disabled:opacity-40 ${
                    unreadOnly ? "border-block bg-block text-on-block" : "border-ink-150 text-ink-600 hover:border-accent-500 hover:text-accent-500"
                  }`}
                >
                  Unread
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading && <ListSkeleton />}
              {!loading && items.length === 0 && (
                <div className="flex flex-col items-center px-8 py-16 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent-100 text-accent-500">
                    <IconMailOpen size={24} />
                  </span>
                  <p className="mt-4 font-display text-[15px] text-ink-900">{query ? "Nothing matches that search" : unreadOnly ? "All caught up" : "No emails here"}</p>
                  <p className="mt-1 text-[12.5px] text-ink-500">{query ? "Try another word, a name or an email address." : unreadOnly ? "Every email in this folder has been read." : ""}</p>
                </div>
              )}
              <ul>
                {items.map((i) => (
                  <li key={i.id}>
                    <ListRow item={i} active={selected === i.id} onOpen={() => setSelected(i.id)} />
                  </li>
                ))}
              </ul>
              {next && !loading && (
                <div className="p-4">
                  <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="btn btn-secondary btn-sm w-full justify-center">
                    {loadingMore ? "Loading…" : "Load older emails"}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Reader */}
          <section className={`min-h-0 min-w-0 flex-1 flex-col ${selected ? "flex" : "hidden lg:flex"}`} aria-label="Email">
            {selected ? (
              <ThreadView
                key={selected}
                id={selected}
                conv={items.find((i) => i.id === selected)?.conversationId ?? null}
                folder={folder}
                folders={folders}
                canSend={Boolean(status?.canSend)}
                onBack={() => setSelected(null)}
                onRead={(ids, isRead) => {
                  setItems((list) => list.map((i) => (ids.includes(i.id) ? { ...i, isRead } : i)));
                  void loadFolders(true);
                }}
                onFlag={(id, flagged) => setItems((list) => list.map((i) => (i.id === id ? { ...i, flagged } : i)))}
                onGone={(id) => {
                  setItems((list) => list.filter((i) => i.id !== id));
                  setSelected(null);
                  void loadFolders(true);
                }}
                onSent={() => void loadFolders(true)}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center bg-cream-100/40 px-8 text-center">
                <span className="relative flex h-20 w-20 items-center justify-center rounded-full bg-surface text-accent-500 shadow-subtle">
                  <IconMail size={34} />
                  {count("inbox") + count("queries") + count("complaints") > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-6 min-w-[1.5rem] items-center justify-center rounded-full bg-terra-500 px-1.5 text-[11px] font-semibold text-on-terra">
                      {count("queries") + count("complaints") > 99 ? "99+" : count("queries") + count("complaints") || count("inbox")}
                    </span>
                  )}
                </span>
                <p className="mt-5 font-display text-[19px] text-ink-950">Pick an email to read it</p>
                <p className="mt-1.5 max-w-sm text-[13px] text-ink-500">
                  Emails show exactly as they were sent, with signatures and pictures. Beside each one you see who the sender is in the client file.
                </p>
              </div>
            )}
          </section>
        </div>
      </main>
      {signatureOpen && <SignatureDialog onClose={() => setSignatureOpen(false)} />}
    </div>
  );
}

// ── The saved signature ──────────────────────────────────────────────────────────────────────────
function SignatureDialog({ onClose }: { onClose: () => void }) {
  const [sig, setSig] = useState<{ html: string; from: string | null; updatedAt: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .get<{ html: string; from: string | null; updatedAt: string | null }>("/api/email/signature")
      .then(setSig)
      .catch((err) => setError(errorText(err)));
  }, []);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setSig(await api.post("/api/email/signature/refresh", {}));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Signature" className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/50 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-[720px] overflow-y-auto border border-accent-500/20 bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 border-b border-ink-100 px-6 py-4">
          <div>
            <p className="section-label">Replies</p>
            <h2 className="mt-1 font-display text-[20px] text-ink-950">Signature</h2>
            <p className="mt-1 text-[12.5px] text-ink-500">
              Added under every reply (untick &ldquo;Add signature&rdquo; to leave it out). It is the Outlook signature of research.smallcase@, logo included.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-ink-500 hover:text-ink-900" aria-label="Close">
            <IconClose size={18} />
          </button>
        </div>
        <div className="bg-cream-100/50 px-6 py-5">
          {error && <p className="mb-3 text-[12.5px] text-red-600">{error}</p>}
          {!sig && !error && <p className="text-[13px] text-ink-500">Loading…</p>}
          {sig && !sig.html && <p className="text-[13px] text-ink-500">No signature saved yet. Update it from Outlook below.</p>}
          {sig?.html && (
            <div className="border border-ink-100 bg-white p-3 shadow-subtle">
              <EmailFrame body={sig.html} bodyType="html" messageId="signature" attachments={[]} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 px-6 py-4">
          <p className="text-[12px] text-ink-500">
            {sig?.from ? `Copied from the sent email of ${fullWhen(sig.from)}.` : ""} To change it, change the signature in Outlook, send any email from research.smallcase@, then update here.
          </p>
          <button type="button" onClick={() => void refresh()} disabled={busy} className="btn btn-primary btn-sm">
            <IconRefresh size={14} /> {busy ? "Updating…" : "Update from Outlook"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── The list ─────────────────────────────────────────────────────────────────────────────────────
function ListRow({ item: i, active, onOpen }: { item: Item; active: boolean; onOpen: () => void }) {
  const p = i.counterpart;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`relative flex w-full gap-3 border-b border-ink-100 px-4 py-3 text-left transition-colors ${
        active ? "bg-accent-100/60" : i.isRead ? "hover:bg-cream-100/70" : "bg-cream-100/45 hover:bg-cream-100"
      }`}
    >
      {active && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent-500" />}
      {!i.isRead && !active && <span className="absolute left-1.5 top-[1.45rem] h-1.5 w-1.5 rounded-full bg-terra-500" aria-label="Unread" />}
      <Avatar name={p.name || p.address} phone={null} size={38} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-[13.5px] ${i.isRead ? "text-ink-800" : "font-semibold text-ink-950"}`}>
            {i.fromUs && <span className="font-normal text-ink-500">To: </span>}
            {who(p)}
          </span>
          <span className={`shrink-0 text-[11px] ${i.isRead ? "text-ink-400" : "font-semibold text-accent-600"}`}>{shortWhen(i.at)}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${i.isRead ? "text-ink-700" : "font-medium text-ink-900"}`}>
            {i.isDraft && <span className="mr-1 text-terra-600">[Draft]</span>}
            {i.subject || "(no subject)"}
          </span>
          {i.important && <span className="shrink-0 text-[11px] font-bold text-terra-600" title="High importance">!</span>}
          {i.hasAttachments && <IconClip size={13} className="shrink-0 text-ink-400" />}
          {i.flagged && <IconFlag size={13} filled className="shrink-0 text-terra-500" />}
        </span>
        <span className="mt-0.5 block truncate text-[12px] text-ink-500">{i.preview || " "}</span>
        {i.client && i.client.kind !== "none" && <ClientLine s={i.client} />}
      </span>
    </button>
  );
}

function ListSkeleton() {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: 8 }).map((_, n) => (
        <li key={n} className="flex gap-3 border-b border-ink-100 px-4 py-3.5">
          <span className="h-[38px] w-[38px] shrink-0 animate-pulse rounded-full bg-ink-100" />
          <span className="flex-1 space-y-2 pt-1">
            <span className="block h-3 w-2/5 animate-pulse bg-ink-100" />
            <span className="block h-3 w-4/5 animate-pulse bg-ink-100/80" />
            <span className="block h-2.5 w-3/5 animate-pulse bg-ink-100/60" />
          </span>
        </li>
      ))}
    </ul>
  );
}

// ── One conversation ─────────────────────────────────────────────────────────────────────────────
type Mode = "reply" | "replyAll";

function ThreadView({
  id,
  conv,
  folder,
  folders,
  canSend,
  onBack,
  onRead,
  onFlag,
  onGone,
  onSent,
}: {
  id: string;
  conv: string | null;
  folder: FolderKey;
  folders: Folder[];
  canSend: boolean;
  onBack: () => void;
  onRead: (ids: string[], isRead: boolean) => void;
  onFlag: (id: string, flagged: boolean) => void;
  onGone: (id: string) => void;
  onSent: () => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [full, setFull] = useState<Record<string, { body: string; bodyType: string } | "loading">>({});
  const [mode, setMode] = useState<Mode | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [withSignature, setWithSignature] = useState(true);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState("");
  const [busy, setBusy] = useState(false);
  const [showClient, setShowClient] = useState(true);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferNote, setTransferNote] = useState("");
  const [transferring, setTransferring] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const markedRead = useRef(false);
  // The parent's callbacks change every render; the loader must not (it would reload in a loop).
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;

  const load = useCallback(
    async (quiet = false) => {
      try {
        const t = await api.get<Thread>(`/api/email/thread?id=${encodeURIComponent(id)}${conv ? `&conv=${encodeURIComponent(conv)}` : ""}`);
        setThread(t);
        if (!quiet) {
          // The newest email is open, and any not read yet; older ones are one line each.
          const last = t.messages[t.messages.length - 1];
          setOpen(new Set([...(last ? [last.id] : []), ...t.messages.filter((m) => !m.isRead).map((m) => m.id)]));
        }
        // Opening a conversation reads it (every copy: Inbox and Queries/Complaints).
        if (!markedRead.current) {
          markedRead.current = true;
          const unread = t.messages.flatMap((m) => m.copies.filter((c) => !c.isRead).map((c) => c.id));
          if (unread.length) {
            api
              .post("/api/email/read", { ids: unread.slice(0, 100), isRead: true })
              .then(() => onReadRef.current(unread, true))
              .catch(() => undefined);
          }
        }
      } catch (err) {
        setError(errorText(err));
      }
    },
    [id, conv],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Senders not yet looked up in the client file: ask again shortly.
  useEffect(() => {
    if (!thread?.clientPending) return;
    const t = setTimeout(() => void load(true), 12_000);
    return () => clearTimeout(t);
  }, [thread, load]);

  // The newest email in view once loaded.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && thread) el.scrollTop = 0;
  }, [thread?.messages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 120), 320)}px`;
  }, [text, mode]);

  const messages = thread?.messages ?? [];
  const selected = messages.find((m) => m.id === id || m.copies.some((c) => c.id === id)) ?? messages[messages.length - 1];
  // Replies go to the newest email from the other side (replying to our own would address ourselves).
  const lastIncoming = [...messages].reverse().find((m) => !m.fromUs && !m.isDraft);
  const replyTarget = messages.find((m) => m.id === target) ?? lastIncoming ?? messages[messages.length - 1];

  function startReply(m: Mode, messageId?: string) {
    setMode(m);
    setTarget(messageId ?? replyTarget?.id ?? null);
    setSent("");
    setTimeout(() => {
      box.current?.focus();
      box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 30);
  }

  const recipients = useMemo(() => {
    const t = replyTarget;
    if (!t || !thread) return [];
    const own = thread.mailbox.toLowerCase();
    const base = t.replyTo.length ? t.replyTo : [t.from];
    const all = mode === "replyAll" ? [...base, ...t.to, ...t.cc] : base;
    const seen = new Set<string>();
    return all.filter((p) => p.address && p.address !== own && !seen.has(p.address) && seen.add(p.address));
  }, [replyTarget, thread, mode]);

  async function send() {
    if (!replyTarget || !text.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      const form = new FormData();
      form.append("id", replyTarget.id);
      form.append("text", text);
      form.append("replyAll", mode === "replyAll" ? "1" : "0");
      form.append("signature", withSignature ? "1" : "0");
      for (const f of files) form.append("files", f, f.name);
      const out = await api.postFormData<{ ok: boolean; to: Person[] }>("/api/email/reply", form);
      setSent(`Sent to ${out.to.map((p) => p.name || p.address).join(", ") || "the sender"}.`);
      setText("");
      setFiles([]);
      setMode(null);
      onSent();
      // The sent email joins the conversation once the mailbox has filed it.
      setTimeout(() => void load(true), 3000);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  // Interested in the equity baskets: the thread becomes a CRM lead of Jay.
  async function transferToJay() {
    if (transferring || !thread) return;
    setTransferring(true);
    setError("");
    try {
      const out = await api.post<{ message: string; transfer: Transfer | null }>("/api/email/transfer-to-jay", {
        id,
        ...(thread.conversationId ? { conv: thread.conversationId } : {}),
        note: transferNote.trim(),
      });
      setThread((t) => t && { ...t, transfer: out.transfer });
      setSent(out.message);
      setTransferOpen(false);
      setTransferNote("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setTransferring(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    const picked = [...files, ...Array.from(list)].slice(0, 10);
    const total = picked.reduce((s, f) => s + f.size, 0);
    if (picked.some((f) => f.size > 25 * 1024 * 1024) || total > 25 * 1024 * 1024) {
      setError("Files can be at most 25 MB together.");
      return;
    }
    setError("");
    setFiles(picked);
  }

  async function showFull(m: ThreadMessage) {
    if (full[m.id]) {
      setFull((f) => without(f, m.id));
      return;
    }
    setFull((f) => ({ ...f, [m.id]: "loading" }));
    try {
      const b = await api.get<{ body: string; bodyType: string }>(`/api/email/body?id=${encodeURIComponent(m.id)}`);
      setFull((f) => ({ ...f, [m.id]: b }));
    } catch (err) {
      setFull((f) => without(f, m.id));
      setError(errorText(err));
    }
  }

  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const selectedId = selected?.copies.find((c) => c.folder === folder)?.id ?? id;
  // The customer: whoever last wrote to us (Transfer to Jay needs someone outside our mailbox).
  const customer = lastIncoming?.from?.address && lastIncoming.from.address.toLowerCase() !== thread?.mailbox.toLowerCase() ? lastIncoming.from : null;
  const flagged = Boolean(selected?.flagged);

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Header */}
        <header className="border-b border-ink-100 bg-surface px-5 pb-3 pt-4">
          <div className="flex items-start gap-3">
            <button type="button" onClick={onBack} className="-ml-1 mt-1 p-1 text-accent-500 lg:hidden" aria-label="Back to emails">
              <IconBack size={20} />
            </button>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-[21px] leading-snug text-ink-950">{thread ? thread.subject || "(no subject)" : "…"}</h2>
              {thread && (
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-500">
                  <span>
                    {messages.length} email{messages.length === 1 ? "" : "s"}
                  </span>
                  {[...new Set(messages.flatMap((m) => m.copies.map((c) => c.folder)).filter(Boolean))].map((f) => (
                    <span key={f} className="bg-cream-100 px-1.5 py-px font-display text-[10.5px] uppercase tracking-[0.06em] text-ink-600">
                      {folders.find((x) => x.key === f)?.name ?? f}
                    </span>
                  ))}
                  {thread.suppressed && (
                    <span className="inline-flex items-center gap-1 bg-terra-100 px-1.5 py-px text-[11px] text-terra-700" title="On the suppression list for email: no campaign emails. Replies to their own emails still go.">
                      <IconShield size={12} /> On the suppression list
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>
          {thread && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <ToolButton onClick={() => startReply("reply")} disabled={!canSend} primary>
                <IconReply size={15} /> Reply
              </ToolButton>
              <ToolButton onClick={() => startReply("replyAll")} disabled={!canSend}>
                <IconReplyAll size={15} /> Reply all
              </ToolButton>
              <span className="mx-1 h-5 w-px bg-ink-150" />
              <label className="relative inline-flex items-center">
                <IconFolderMove size={15} className="pointer-events-none absolute left-2.5 text-ink-500" />
                <select
                  className="h-8 appearance-none border border-ink-150 bg-surface pl-8 pr-3 font-display text-[12.5px] text-ink-700 hover:border-accent-500 disabled:opacity-50"
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    const to = e.target.value as FolderKey;
                    if (!to) return;
                    void act(async () => {
                      await api.post("/api/email/move", { id: selectedId, folder: to });
                      onGone(id);
                    });
                  }}
                  aria-label="Move to folder"
                >
                  <option value="">Move to…</option>
                  {folders
                    .filter((f) => f.key !== folder && f.key !== "drafts" && f.key !== "sent")
                    .map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.name}
                      </option>
                    ))}
                </select>
              </label>
              <ToolButton
                onClick={() =>
                  void act(async () => {
                    await api.post("/api/email/flag", { id: selectedId, flagged: !flagged });
                    onFlag(id, !flagged);
                    setThread((t) => t && { ...t, messages: t.messages.map((m) => (m.id === selected?.id ? { ...m, flagged: !flagged } : m)) });
                  })
                }
                disabled={busy}
                active={flagged}
              >
                <IconFlag size={15} filled={flagged} /> {flagged ? "Flagged" : "Flag"}
              </ToolButton>
              <ToolButton
                onClick={() =>
                  void act(async () => {
                    const ids = selected?.copies.map((c) => c.id) ?? [id];
                    await api.post("/api/email/read", { ids, isRead: false });
                    onRead(ids, false);
                    onBack();
                  })
                }
                disabled={busy}
              >
                <IconMail size={15} /> Mark unread
              </ToolButton>
              {thread.canTransfer && customer && (
                <ToolButton
                  onClick={() => setTransferOpen((v) => !v)}
                  active={transferOpen}
                  title={
                    thread.transfer
                      ? `Transferred ${fullWhen(thread.transfer.at)}${thread.transfer.by ? ` by ${thread.transfer.by}` : ""}`
                      : "Make this sender a CRM lead of Jay (interested in the equity baskets)"
                  }
                >
                  {thread.transfer ? <IconCheck size={15} /> : <IconSend size={15} />} {thread.transfer ? "Sent to Jay" : "Transfer to Jay"}
                </ToolButton>
              )}
              <button
                type="button"
                onClick={() => setShowClient((s) => !s)}
                className={`ml-auto hidden h-8 items-center gap-1.5 border px-3 font-display text-[12.5px] transition-colors xl:inline-flex ${
                  showClient ? "border-block bg-block text-on-block" : "border-ink-150 text-ink-700 hover:border-accent-500"
                }`}
                aria-pressed={showClient}
              >
                <IconUser size={15} /> Client
              </button>
            </div>
          )}
        </header>

        {transferOpen && thread && customer && (
          <div className="border-b border-ink-100 bg-cream-100/70 px-5 py-3 text-[12.5px] text-ink-700">
            <p>
              {thread.transfer ? (
                <>
                  Already transferred {fullWhen(thread.transfer.at)}
                  {thread.transfer.by ? ` by ${thread.transfer.by}` : ""}
                  {thread.transfer.created ? " as Jay's new lead" : thread.transfer.handledBy ? ` (added to ${thread.transfer.handledBy}'s lead)` : ""}. Sending it
                  again adds this thread to the same lead&apos;s journey.
                </>
              ) : (
                <>
                  Make <b className="font-medium text-ink-900">{thread.client?.name || customer.name || customer.address}</b> a CRM lead of Jay. Source: Transferred from
                  Email ({thread.mailbox}), with the subject, their recent emails and client status. If the CRM already has them, the thread is added to that lead instead.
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
                <IconSend size={14} /> {transferring ? "Transferring…" : thread.transfer ? "Send again" : "Transfer to Jay"}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 border-b border-red-200 bg-red-50 px-5 py-2 text-[12.5px] text-red-700">
            <IconInfo size={14} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError("")} aria-label="Dismiss" className="text-red-600">
              <IconClose size={14} />
            </button>
          </div>
        )}
        {sent && (
          <div className="flex items-center gap-2 border-b border-olive-100 bg-olive-100/60 px-5 py-2 text-[12.5px] text-olive-600">
            <IconPaperPlane size={14} /> <span className="flex-1">{sent}</span>
            <button type="button" onClick={() => setSent("")} aria-label="Dismiss">
              <IconClose size={14} />
            </button>
          </div>
        )}

        {/* Conversation */}
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-cream-100/40 px-4 py-4 sm:px-6">
          {!thread && !error && <ThreadSkeleton />}
          <div className="mx-auto max-w-[900px] space-y-3">
            {messages.map((m) => (
              <MessageCard
                key={m.id}
                m={m}
                open={open.has(m.id)}
                full={full[m.id]}
                mailbox={thread?.mailbox ?? ""}
                canSend={canSend}
                onToggle={() =>
                  setOpen((s) => {
                    const n = new Set(s);
                    if (n.has(m.id)) n.delete(m.id);
                    else n.add(m.id);
                    return n;
                  })
                }
                onShowFull={() => void showFull(m)}
                onReply={(mode) => startReply(mode, m.fromUs ? undefined : m.id)}
              />
            ))}
            {thread?.more && <p className="py-2 text-center text-[12px] text-ink-500">Older emails of this conversation aren&apos;t shown (it has more than 40).</p>}

            {/* Reply */}
            {thread && mode && (
              <div className="border border-accent-500/30 bg-surface shadow-subtle">
                <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5 text-[12.5px]">
                  {mode === "replyAll" ? <IconReplyAll size={15} className="text-accent-500" /> : <IconReply size={15} className="text-accent-500" />}
                  <span className="text-ink-500">{mode === "replyAll" ? "Reply all to" : "Reply to"}</span>
                  {recipients.map((p) => (
                    <span key={p.address} className="bg-accent-100 px-2 py-0.5 text-accent-700" title={p.address ?? undefined}>
                      {p.name || p.address}
                    </span>
                  ))}
                  <span className="ml-auto text-[11.5px] text-ink-400">from {thread.mailbox}</span>
                </div>
                <textarea
                  ref={box}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={onKey}
                  placeholder="Write your reply…"
                  className="block w-full resize-none bg-surface px-4 py-3 text-[14px] leading-relaxed text-ink-950 outline-none placeholder:text-ink-400"
                  aria-label="Reply"
                />
                {files.length > 0 && (
                  <div className="flex flex-wrap gap-2 px-4 pb-3">
                    {files.map((f, n) => (
                      <span key={`${f.name}-${n}`} className="inline-flex items-center gap-1.5 border border-ink-150 bg-cream-100/60 px-2 py-1 text-[12px] text-ink-800">
                        <IconFile size={13} className="text-ink-500" /> <span className="max-w-[14rem] truncate">{f.name}</span>
                        <span className="text-ink-400">{fileSize(f.size)}</span>
                        <button type="button" onClick={() => setFiles((l) => l.filter((_, i) => i !== n))} aria-label={`Remove ${f.name}`} className="text-ink-400 hover:text-red-600">
                          <IconClose size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2 border-t border-ink-100 bg-cream-100/40 px-3 py-2">
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <button type="button" onClick={() => fileInput.current?.click()} className="inline-flex h-8 items-center gap-1.5 px-2.5 font-display text-[12.5px] text-ink-600 hover:bg-surface hover:text-accent-500">
                    <IconClip size={15} /> Attach
                  </button>
                  <label className="inline-flex cursor-pointer select-none items-center gap-1.5 px-1.5 text-[12.5px] text-ink-600" title="The saved signature (Outlook's, with the logo) goes under your text">
                    <input type="checkbox" checked={withSignature} onChange={(e) => setWithSignature(e.target.checked)} className="accent-[rgb(var(--c-accent-500))]" />
                    Add signature
                  </label>
                  <span className="hidden text-[11px] text-ink-400 xl:inline">Ctrl + Enter to send</span>
                  <div className="ml-auto flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMode(null);
                        setText("");
                        setFiles([]);
                      }}
                      className="btn btn-ghost btn-sm"
                      disabled={sending}
                    >
                      Discard
                    </button>
                    <button type="button" onClick={() => void send()} className="btn btn-primary btn-sm" disabled={!text.trim() || sending || !canSend}>
                      <IconPaperPlane size={14} /> {sending ? "Sending…" : "Send"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {thread && !mode && canSend && lastIncoming && (
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => startReply("reply")} className="inline-flex items-center gap-2 border border-ink-150 bg-surface px-4 py-2.5 font-display text-[13px] text-ink-700 shadow-subtle transition-colors hover:border-accent-500 hover:text-accent-500">
                  <IconReply size={15} /> Reply
                </button>
                <button type="button" onClick={() => startReply("replyAll")} className="inline-flex items-center gap-2 border border-ink-150 bg-surface px-4 py-2.5 font-display text-[13px] text-ink-700 shadow-subtle transition-colors hover:border-accent-500 hover:text-accent-500">
                  <IconReplyAll size={15} /> Reply all
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Who this is in the client file */}
      {thread && showClient && (
        <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-l border-accent-500/15 bg-surface xl:block" aria-label="Client">
          <div className="flex flex-col items-center border-b border-ink-100 px-5 pb-5 pt-6 text-center">
            <Avatar name={thread.client?.name || thread.person?.name || thread.person?.address || null} phone={null} size={64} />
            <p className="mt-3 font-display text-[17px] leading-tight text-ink-950">{thread.client?.name || thread.person?.name || "Unknown"}</p>
            <p className="mt-1 break-all text-[12px] text-ink-500">{thread.person?.address}</p>
          </div>
          <div className="px-5 py-4">
            <p className="section-label mb-3">Client</p>
            {thread.clientPending ? (
              <p className="text-[12.5px] text-ink-400">Looking this address up in the client file…</p>
            ) : thread.client && thread.client.kind !== "none" ? (
              <ClientBaskets s={thread.client} />
            ) : (
              <p className="text-[12.5px] text-ink-500">This address isn&apos;t in the client file. The client may have written from another email.</p>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

function MessageCard({
  m,
  open,
  full,
  mailbox,
  canSend,
  onToggle,
  onShowFull,
  onReply,
}: {
  m: ThreadMessage;
  open: boolean;
  full: { body: string; bodyType: string } | "loading" | undefined;
  mailbox: string;
  canSend: boolean;
  onToggle: () => void;
  onShowFull: () => void;
  onReply: (mode: Mode) => void;
}) {
  const shown = full && full !== "loading" ? full : { body: m.body, bodyType: m.bodyType };
  const referenced = useMemo(() => {
    const html = shown.body.toLowerCase();
    return new Set(m.attachments.filter((a) => a.contentId && html.includes(`cid:${a.contentId.toLowerCase()}`)).map((a) => a.id));
  }, [m.attachments, shown.body]);
  const files = m.attachments.filter((a) => !referenced.has(a.id) && !(a.inline && a.type.startsWith("image/") && a.size < 15_000));
  const others = [...m.to, ...m.cc].filter((p) => p.address !== mailbox);

  if (!open) {
    return (
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 border border-ink-100 bg-surface px-4 py-2.5 text-left shadow-subtle transition-colors hover:border-accent-500/40">
        <Avatar name={m.fromUs ? "Niveshaay" : m.from.name || m.from.address} phone={null} size={30} />
        <span className={`w-40 shrink-0 truncate text-[13px] ${m.isRead ? "text-ink-800" : "font-semibold text-ink-950"}`}>{m.fromUs ? "Niveshaay (us)" : who(m.from)}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-500">{m.preview}</span>
        {m.hasAttachments && <IconClip size={13} className="shrink-0 text-ink-400" />}
        <span className="shrink-0 text-[11.5px] text-ink-400">{shortWhen(m.at)}</span>
      </button>
    );
  }

  return (
    <article className={`border bg-surface shadow-subtle ${m.fromUs ? "border-accent-500/25" : "border-ink-100"}`}>
      <header className="flex items-start gap-3 px-4 pb-3 pt-3.5">
        <button type="button" onClick={onToggle} className="shrink-0" aria-label="Collapse">
          <Avatar name={m.fromUs ? "Niveshaay" : m.from.name || m.from.address} phone={null} size={40} />
        </button>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2 text-[13.5px]">
            <span className="font-semibold text-ink-950">{who(m.from)}</span>
            <span className="break-all text-[12px] text-ink-500">&lt;{m.from.address}&gt;</span>
            {m.fromUs && <span className="bg-accent-100 px-1.5 py-px font-display text-[10px] uppercase tracking-[0.07em] text-accent-700">Us</span>}
            {m.important && <span className="bg-terra-100 px-1.5 py-px font-display text-[10px] uppercase tracking-[0.07em] text-terra-700">Important</span>}
          </p>
          {others.length > 0 && (
            <p className="mt-0.5 truncate text-[12px] text-ink-500" title={others.map((p) => p.address).join(", ")}>
              to {[...m.to, ...m.cc].map((p) => (p.address === mailbox ? "us" : p.name || p.address)).join(", ")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="mr-1 text-[11.5px] text-ink-500" title={fullWhen(m.at)}>
            {fullWhen(m.at)}
          </span>
          {canSend && !m.fromUs && (
            <>
              <IconBtn label="Reply" onClick={() => onReply("reply")}>
                <IconReply size={15} />
              </IconBtn>
              <IconBtn label="Reply all" onClick={() => onReply("replyAll")}>
                <IconReplyAll size={15} />
              </IconBtn>
            </>
          )}
        </div>
      </header>

      <div className="px-4 pb-2">
        {shown.body ? (
          <div className="overflow-hidden rounded-sm border border-ink-100/70 bg-white p-2">
            <EmailFrame body={shown.body} bodyType={shown.bodyType} messageId={m.id} attachments={m.attachments} />
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-[13.5px] text-ink-800">{m.preview || "(no text)"}</p>
        )}
        <button
          type="button"
          onClick={onShowFull}
          className="mt-1.5 inline-flex items-center gap-1 px-1 py-0.5 text-[11.5px] text-ink-500 hover:text-accent-500"
          title={full ? "Show only this email's own text" : "Show the earlier emails quoted inside this one"}
        >
          <span className="bg-cream-100 px-1.5 leading-[1.1rem] tracking-widest">···</span>
          {full === "loading" ? "Loading…" : full ? "Hide quoted text" : "Show quoted text"}
        </button>
      </div>

      {files.length > 0 && (
        <div className="border-t border-ink-100 px-4 py-3">
          <p className="mb-2 flex items-center gap-1.5 text-[11.5px] text-ink-500">
            <IconClip size={13} /> {files.length} attachment{files.length === 1 ? "" : "s"}
          </p>
          <div className="flex flex-wrap gap-2.5">
            {files.map((a) => (
              <AttachmentTile key={a.id} messageId={m.id} a={a} />
            ))}
          </div>
        </div>
      )}
    </article>
  );
}

function AttachmentTile({ messageId, a }: { messageId: string; a: Attachment }) {
  const url = attachmentUrl(messageId, a.id);
  const ext = (a.name.split(".").pop() ?? "").slice(0, 4).toUpperCase();
  const image = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(a.type) && a.kind === "fileAttachment";
  const tone = /pdf/.test(a.type) ? "bg-terra-500 text-on-terra" : /sheet|excel|csv/.test(a.type) ? "bg-olive-500 text-cream-50" : /word|document/.test(a.type) ? "bg-cobalt-500 text-cream-50" : "bg-ink-700 text-cream-50";
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex w-[210px] items-center gap-2.5 border border-ink-150 bg-surface p-2 transition-colors hover:border-accent-500 hover:shadow-subtle"
      title={`${a.name} · ${fileSize(a.size)}`}
    >
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" loading="lazy" className="h-10 w-10 shrink-0 bg-ink-50 object-cover" />
      ) : (
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center font-display text-[10px] font-semibold tracking-wide ${tone}`}>{ext || "FILE"}</span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-ink-900 group-hover:text-accent-600">{a.name}</span>
        <span className="block text-[11px] text-ink-400">{fileSize(a.size)}</span>
      </span>
      <IconChevron size={14} className="shrink-0 text-ink-300 group-hover:text-accent-500" />
    </a>
  );
}

function ThreadSkeleton() {
  return (
    <div className="mx-auto max-w-[900px] space-y-3" aria-hidden="true">
      {[0, 1].map((n) => (
        <div key={n} className="border border-ink-100 bg-surface p-4 shadow-subtle">
          <div className="flex gap-3">
            <span className="h-10 w-10 animate-pulse rounded-full bg-ink-100" />
            <span className="flex-1 space-y-2 pt-1">
              <span className="block h-3 w-1/3 animate-pulse bg-ink-100" />
              <span className="block h-2.5 w-1/4 animate-pulse bg-ink-100/70" />
            </span>
          </div>
          <div className="mt-4 space-y-2">
            <span className="block h-3 w-full animate-pulse bg-ink-100/70" />
            <span className="block h-3 w-11/12 animate-pulse bg-ink-100/70" />
            <span className="block h-3 w-3/5 animate-pulse bg-ink-100/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Small pieces ─────────────────────────────────────────────────────────────────────────────────
function ToolButton({
  children,
  onClick,
  disabled,
  primary,
  active,
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  active?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex h-8 items-center gap-1.5 border px-3 font-display text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
        primary
          ? "border-block bg-block text-on-block hover:bg-block-hover"
          : active
            ? "border-terra-500 bg-terra-100 text-terra-700"
            : "border-ink-150 bg-surface text-ink-700 hover:border-accent-500 hover:text-accent-500"
      }`}
    >
      {children}
    </button>
  );
}

function IconBtn({ children, label, onClick }: { children: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className="p-1.5 text-ink-500 transition-colors hover:bg-cream-100 hover:text-accent-500">
      {children}
    </button>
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

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="mb-3 flex items-start gap-2 border-l-4 border-red-600 bg-red-50 px-4 py-2.5 text-[13px] text-red-700">
      <IconInfo size={15} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
