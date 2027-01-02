"use client";

import { useState } from "react";
import { IconAlert, IconBolt, IconCheck, IconChecks, IconClock, IconClose, IconDownload, IconFile } from "./icons";

/** Shared pieces of the WhatsApp section: types, formatting, avatars, number tags, ticks, bubbles. */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Channel = "salesiq" | "doubletick";

export interface MessageFile {
  name?: string | null;
  type?: string | null;
  size?: number | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  media?: string | null;
}
export interface Message {
  id: string;
  at: string;
  from: "visitor" | "operator" | "bot" | "system";
  name: string | null;
  kind: "text" | "file" | "info" | "other" | "auto";
  text: string | null;
  file: MessageFile | null;
  delivered: boolean;
  isRead: boolean | null;
  delivery: "sent" | "delivered" | "read" | "failed" | null;
  errorCode: string | null;
  typedBy: string | null;
  /** On this page only: a reply just sent, shown before SalesIQ / DoubleTick have it back. */
  pending?: boolean;
}

// ── Formatting (India time) ─────────────────────────────────────────────────────────────────────
const TZ = "Asia/Kolkata";
export const dayKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
export function shortWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return d.toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  if (dayKey(d) === dayKey(new Date(Date.now() - 86_400_000))) return "Yesterday";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-IN", { timeZone: TZ, day: "numeric", month: "short", ...(sameYear ? {} : { year: "2-digit" }) });
}
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return "Today";
  if (dayKey(d) === dayKey(new Date(Date.now() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
}
export function fullWhen(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}
export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "—";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
  return `${Math.round(sec / 86_400)} days`;
}
export function windowLeft(until: string | null): { label: string; share: number } | null {
  if (!until) return null;
  const left = new Date(until).getTime() - Date.now();
  if (left <= 0) return null;
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  return { label: h ? `${h} h ${m} min` : `${m} min`, share: Math.min(1, left / (24 * 3_600_000)) };
}
export function fileSize(bytes: number | null | undefined): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
/** +919876543210 → +91 98765 43210 (Indian numbers); others unchanged. */
export function prettyPhone(p: string | null | undefined): string {
  if (!p) return "";
  const d = p.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return p.startsWith("+") ? p : `+${d}`;
}
export const lastFour = (n: string | null | undefined) => (n ?? "").replace(/\D/g, "").slice(-4);

// ── Avatar ──────────────────────────────────────────────────────────────────────────────────────
const TONES = [
  "bg-accent-100 text-accent-700",
  "bg-gold-100 text-gold-600",
  "bg-terra-100 text-terra-700",
  "bg-cobalt-100 text-cobalt-500",
  "bg-navy-100 text-navy-600",
  "bg-sky-100 text-navy-600",
];
function toneOf(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return TONES[Math.abs(h) % TONES.length]!;
}
export function initials(name: string | null | undefined, phone?: string | null): string {
  const n = (name ?? "").trim();
  if (!n) return lastFour(phone).slice(-2) || "?";
  return n
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export function Avatar({ name, phone, size = 40, channel }: { name: string | null; phone: string | null; size?: number; channel?: Channel }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className={`flex h-full w-full items-center justify-center rounded-full font-display ${toneOf(name || phone || "?")}`}
        style={{ fontSize: Math.round(size * 0.36) }}
      >
        {initials(name, phone)}
      </span>
      {channel && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-surface ${channel === "doubletick" ? "bg-gold-500" : "bg-cobalt-500"}`}
          title={channel === "doubletick" ? "DoubleTick number" : "SalesIQ number"}
        />
      )}
    </span>
  );
}

// ── Number tag ──────────────────────────────────────────────────────────────────────────────────
export function NumberTag({ channel, number, long = false }: { channel: Channel; number: string; long?: boolean }) {
  const tone = channel === "doubletick" ? "bg-gold-100 text-gold-600" : "bg-cobalt-100 text-cobalt-500";
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap px-1.5 py-px font-display text-[10.5px] font-semibold tracking-[0.04em] ${tone}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${channel === "doubletick" ? "bg-gold-500" : "bg-cobalt-500"}`} />
      {long ? `${prettyPhone(number)} · ${channel === "doubletick" ? "DoubleTick" : "SalesIQ"}` : lastFour(number)}
    </span>
  );
}

export const GROUP_META: Record<string, { label: string; tone: string }> = {
  pending: { label: "Pending", tone: "bg-terra-500 text-on-terra" },
  new: { label: "New", tone: "bg-gold-500 text-ink-950" },
  replied: { label: "Replied", tone: "bg-accent-100 text-accent-700" },
  resolved: { label: "Resolved", tone: "bg-ink-100 text-ink-600" },
};
export function GroupChip({ group }: { group: string }) {
  const g = GROUP_META[group] ?? { label: group, tone: "bg-ink-100 text-ink-600" };
  return <span className={`px-1.5 py-px font-display text-[10px] font-semibold uppercase tracking-[0.07em] ${g.tone}`}>{g.label}</span>;
}

// ── Delivery ticks ──────────────────────────────────────────────────────────────────────────────
export function Ticks({ m, channel }: { m: Message; channel: Channel }) {
  if (m.pending) return <IconClock size={12} className="text-ink-400" aria-label="Sending" />;
  if (channel === "doubletick") {
    if (m.delivery === "failed")
      return (
        <span className="inline-flex items-center gap-0.5 text-red-600" title={`WhatsApp didn't deliver this message${m.errorCode ? ` (error ${m.errorCode})` : ""}`}>
          <IconAlert size={12} /> Not delivered
        </span>
      );
    if (m.delivery === "read") return <IconChecks size={15} className="text-cobalt-500" aria-label="Read" />;
    if (m.delivery === "delivered") return <IconChecks size={15} className="text-ink-500" aria-label="Delivered" />;
    if (m.delivery === "sent") return <IconCheck size={13} className="text-ink-500" aria-label="Sent" />;
    return <IconClock size={12} className="text-ink-400" aria-label="Sending" />;
  }
  // SalesIQ says whether WhatsApp has the message, not whether it was delivered or read: one tick.
  if (m.delivered) return <IconCheck size={13} className="text-ink-500" aria-label="Sent to WhatsApp" />;
  if (m.typedBy)
    return (
      <span className="inline-flex items-center gap-0.5 text-red-600" title="SalesIQ kept this message; it was not passed to WhatsApp">
        <IconAlert size={12} /> Not sent to WhatsApp
      </span>
    );
  return null;
}

// ── Bubbles ─────────────────────────────────────────────────────────────────────────────────────
export function SystemLine({ m }: { m: Message }) {
  return (
    <div className="my-3 flex justify-center">
      <span className="max-w-[80%] bg-surface/80 px-3 py-1 text-center text-[11.5px] text-ink-500 shadow-subtle">
        {m.text} · {timeOf(m.at)}
      </span>
    </div>
  );
}

export function Bubble({ chatId, channel, m, first, onImage }: { chatId: string; channel: Channel; m: Message; first: boolean; onImage: (src: string, name: string) => void }) {
  const ours = m.from === "operator" || m.from === "bot";
  const auto = m.kind === "auto";
  const fileUrl = `${API_URL}/api/whatsapp/conversations/${encodeURIComponent(chatId)}/files/${encodeURIComponent(m.id)}`;
  const box = auto
    ? "border border-dashed border-ink-300 bg-surface/70 text-ink-700"
    : ours
      ? "bg-accent-100 text-ink-950 shadow-subtle"
      : "border border-ink-100 bg-surface text-ink-950 shadow-subtle";
  return (
    <div className={`flex ${ours ? "justify-end" : "justify-start"} ${first ? "mt-3" : "mt-1"}`}>
      <div className={`relative max-w-[min(75%,560px)] px-3 pb-1.5 pt-2 text-[14px] leading-[1.45] ${box}`}>
        {first && !auto && (
          <span
            aria-hidden="true"
            className={`absolute top-0 h-2.5 w-2.5 ${ours ? "-right-2.5 bg-accent-100" : "-left-2.5 bg-surface"}`}
            style={{ clipPath: ours ? "polygon(0 0, 100% 0, 0 100%)" : "polygon(0 0, 100% 0, 100% 100%)" }}
          />
        )}
        {ours && first && (
          <p className="mb-0.5 flex items-center gap-1 text-[11.5px] font-medium text-accent-700">
            {auto ? (
              <>
                <IconBolt size={11} /> Automated message
              </>
            ) : (
              <>
                {m.from === "bot" ? "Bot" : m.name || "Agent"}
                {m.typedBy && <span className="font-normal text-ink-500">· typed by {m.typedBy}</span>}
              </>
            )}
          </p>
        )}
        {m.kind === "file" && <Media url={fileUrl} file={m.file} onImage={onImage} />}
        {m.text && <p className={`whitespace-pre-wrap break-words ${m.kind === "other" ? "italic text-ink-500" : ""}`}>{m.text}</p>}
        <p className="mt-0.5 flex items-center justify-end gap-1 text-[10.5px] text-ink-500">
          {timeOf(m.at)}
          {ours && !auto && <Ticks m={m} channel={channel} />}
        </p>
      </div>
    </div>
  );
}

function Media({ url, file, onImage }: { url: string; file: MessageFile | null; onImage: (src: string, name: string) => void }) {
  const [broken, setBroken] = useState(false);
  const type = file?.type ?? "";
  const media = file?.media ?? (type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "document");
  const name = file?.name || (media === "image" ? "Photo" : media === "video" ? "Video" : media === "audio" ? "Voice note" : "File");
  if (broken) {
    return <p className="mb-1 bg-ink-50 px-3 py-2 text-[12.5px] italic text-ink-500">This {media === "document" ? "file" : media} is no longer available.</p>;
  }
  if (media === "image" || media === "sticker") {
    const ratio = file?.width && file?.height ? file.width / file.height : undefined;
    return (
      <button type="button" onClick={() => onImage(url, name)} className="mb-1 block bg-ink-50" style={ratio ? { aspectRatio: String(ratio), maxHeight: 320, maxWidth: "100%" } : undefined}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={name} loading="lazy" onError={() => setBroken(true)} className={`block max-h-80 max-w-full object-contain ${media === "sticker" ? "h-32 w-32" : "h-full w-full"}`} />
      </button>
    );
  }
  if (media === "video") {
    return <video controls preload="metadata" playsInline src={url} onError={() => setBroken(true)} className="mb-1 block max-h-80 max-w-full bg-ink-950" />;
  }
  if (media === "audio") {
    return (
      <div className="mb-1 flex min-w-[240px] items-center gap-2">
        <audio controls preload="none" src={url} onError={() => setBroken(true)} className="h-9 w-full min-w-[220px]" />
        {file?.duration ? <span className="shrink-0 text-[11px] text-ink-500">{duration(file.duration)}</span> : null}
      </div>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="mb-1 flex min-w-[220px] items-center gap-3 border border-ink-100 bg-surface/70 px-3 py-2 transition-colors hover:border-accent-500">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center bg-accent-100 text-accent-700">
        <IconFile size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink-950">{name}</span>
        <span className="block text-[11px] text-ink-500">{[fileSize(file?.size), (type.split("/")[1] ?? "").toUpperCase()].filter(Boolean).join(" · ")}</span>
      </span>
      <IconDownload size={16} className="shrink-0 text-accent-500" />
    </a>
  );
}

export function Lightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  return (
    <div role="dialog" aria-label={name} className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/85 p-6" onClick={onClose}>
      <button type="button" onClick={onClose} className="absolute right-5 top-5 p-2 text-cream-50 hover:text-gold-300" aria-label="Close">
        <IconClose size={22} />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={name} className="max-h-full max-w-full object-contain shadow-2xl" onClick={(e) => e.stopPropagation()} />
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-5 right-5 inline-flex items-center gap-1.5 bg-surface px-3 py-1.5 font-display text-[13px] text-accent-500 hover:bg-accent-100"
      >
        <IconDownload size={14} /> Open full size
      </a>
    </div>
  );
}

// ── Client status (from the client file and the uploaded subscription file) ─────────────────────
export type ClientBasketState = "active" | "past" | "requested";
export interface ClientBasket {
  basket: string;
  state: ClientBasketState;
  since: string | null;
  until: string | null;
}
export interface ClientStatus {
  kind: ClientBasketState | "none";
  baskets: ClientBasket[];
  name?: string | null;
  emails?: string[];
  /** Mobiles on file: only in the Email section (its lookup is by email address). */
  phones?: string[];
  since?: string | null;
  lastPayment?: { basket: string; date: string | null; amount: number | null; list: number | null; duration: string | null } | null;
  totalPaid?: number;
  payments?: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2025-06-16" -> "16 Jun 2025" (a calendar day: no time zone shift). */
export function dayText(d: string | null): string {
  const m = d ? /^(\d{4})-(\d{2})-(\d{2})/.exec(d) : null;
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "—";
}
const CLIENT_TONE: Record<ClientBasketState | "none", string> = {
  active: "bg-olive-100 text-olive-600",
  past: "bg-gold-100 text-ink-800",
  requested: "bg-ink-100 text-ink-600",
  none: "bg-ink-50 text-ink-500",
};
const CLIENT_LABEL: Record<ClientBasketState | "none", string> = { active: "Active", past: "Past client", requested: "Requested access", none: "Not a client" };
const names = (bs: ClientBasket[]) => (bs.length <= 2 ? bs.map((b) => b.basket).join(", ") : `${bs[0]!.basket}, ${bs[1]!.basket} +${bs.length - 2}`);

/** One line under a chat in the inbox: active and in which baskets, or the last basket and date. */
export function ClientLine({ s }: { s: ClientStatus | null | undefined }) {
  if (!s) return null;
  const of = (st: ClientBasketState) => s.baskets.filter((b) => b.state === st);
  let detail = "";
  if (s.kind === "active") detail = names(of("active"));
  else if (s.kind === "past") {
    const past = of("past");
    detail = `${names(past)} · till ${dayText(past[0]?.until ?? null)}`;
  } else if (s.kind === "requested") {
    const req = of("requested");
    detail = `${names(req)}${req[0]?.until ? ` · ${dayText(req[0].until)}` : ""}`;
  }
  const full = s.baskets.map((b) => `${b.basket}: ${CLIENT_LABEL[b.state].toLowerCase()}`).join("\n");
  return (
    <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px]" title={full || undefined}>
      <span className={`shrink-0 px-1.5 py-px font-display text-[10px] font-semibold uppercase tracking-[0.07em] ${CLIENT_TONE[s.kind]}`}>{CLIENT_LABEL[s.kind]}</span>
      {detail && <span className="truncate text-ink-600">{detail}</span>}
    </span>
  );
}

const rupees = (n: number | null | undefined) => (n == null ? "—" : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const PLAN: Record<string, string> = { "1m": "1 month", "3m": "3 months", "6m": "6 months", "1y": "1 year", "12m": "1 year" };
/** "2019-06-16" -> "6 yrs 7 mos" up to today. */
function tenure(d: string | null | undefined): string {
  const m = d ? /^(\d{4})-(\d{2})/.exec(d) : null;
  if (!m) return "";
  const now = new Date();
  const months = (now.getFullYear() - Number(m[1])) * 12 + (now.getMonth() + 1 - Number(m[2]));
  if (months < 1) return "this month";
  const y = Math.floor(months / 12), mo = months % 12;
  return [y ? `${y} yr${y > 1 ? "s" : ""}` : "", mo ? `${mo} mo${mo > 1 ? "s" : ""}` : ""].filter(Boolean).join(" ");
}
function ClientFact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-[12.5px]">
      <dt className="shrink-0 text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words text-right text-ink-900">{children}</dd>
    </div>
  );
}

/** The chat's client (name, registered email, since when, payments) and every basket, for the side panel. */
export function ClientBaskets({ s }: { s: ClientStatus | null | undefined }) {
  if (!s) return <p className="text-[12.5px] text-ink-400">Looking this number up in the client file…</p>;
  if (s.kind === "none") return <p className="text-[12.5px] text-ink-500">This number isn&apos;t in the client file.</p>;
  const lp = s.lastPayment;
  return (
    <div className="space-y-3">
      <dl className="space-y-2">
        {s.name && <ClientFact label="Name on file">{s.name}</ClientFact>}
        <ClientFact label={s.emails && s.emails.length > 1 ? "Registered emails" : "Registered email"}>
          {s.emails?.length ? s.emails.map((e) => <span key={e} className="block break-all">{e}</span>) : "—"}
        </ClientFact>
        {!!s.phones?.length && (
          <ClientFact label={s.phones.length > 1 ? "Mobiles on file" : "Mobile on file"}>
            {s.phones.map((p) => (
              <span key={p} className="block whitespace-nowrap">
                {prettyPhone(`+91${p}`)}
              </span>
            ))}
          </ClientFact>
        )}
        {s.since && (
          <ClientFact label="Client since">
            {dayText(s.since)}
            <span className="block text-ink-500">{tenure(s.since)}</span>
          </ClientFact>
        )}
        {lp && (
          <ClientFact label="Last payment">
            {rupees(lp.amount)}
            {lp.list != null && lp.amount != null && lp.list !== lp.amount && <span className="text-ink-500"> (list {rupees(lp.list)})</span>}
            <span className="block text-ink-500">
              {lp.basket} · {dayText(lp.date)}
              {lp.duration ? ` · ${PLAN[lp.duration.toLowerCase()] ?? lp.duration} plan` : ""}
            </span>
          </ClientFact>
        )}
        {!!s.payments && (
          <ClientFact label="Paid in all">
            {rupees(s.totalPaid)}
            <span className="block text-ink-500">
              {s.payments} payment{s.payments > 1 ? "s" : ""}
            </span>
          </ClientFact>
        )}
      </dl>
    <ul className="space-y-2 border-t border-ink-100 pt-3">
      {s.baskets.map((b) => (
        <li key={b.basket} className="text-[12.5px]">
          <span className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink-900">{b.basket}</span>
            <span className={`px-1.5 py-px font-display text-[10px] font-semibold uppercase tracking-[0.07em] ${CLIENT_TONE[b.state]}`}>{CLIENT_LABEL[b.state]}</span>
          </span>
          <span className="block text-ink-500">
            {b.state === "active" && `Since ${dayText(b.since)} · current cycle ends ${dayText(b.until)}`}
            {b.state === "past" && `${dayText(b.since)} to ${dayText(b.until)} · last active ${dayText(b.until)}`}
            {b.state === "requested" && (b.until ? `Last requested ${dayText(b.until)}` : "Requested access, never subscribed")}
          </span>
        </li>
      ))}
    </ul>
    </div>
  );
}
