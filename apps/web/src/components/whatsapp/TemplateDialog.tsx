"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { IconAlert, IconChat, IconClose, IconSend, IconShield, IconTemplate } from "./icons";
import { prettyPhone, shortWhen } from "./parts";

/**
 * Send an approved WhatsApp template from the DoubleTick number: to any number ("New chat"), or in a
 * DoubleTick chat whose 24-hour reply window has closed. Two clicks to send (review, then confirm);
 * the server checks the suppression list, the template and its values again.
 */

interface Template {
  name: string;
  language: string;
  variables: string[];
  text: string;
}
interface Lookup {
  phone: string;
  suppressed: boolean;
  chats: { id: string; channel: string; name: string | null; lastMessageAt: string | null }[];
}
interface ChatReply {
  conversation: { id: string };
}

const errorText = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong");
const pretty = (name: string) => name.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function TemplateDialog({
  chat,
  onClose,
  onSent,
  onOpenChat,
  initialPhone,
}: {
  /** Sending inside this DoubleTick chat; without it, the dialog starts a new chat. */
  chat?: { id: string; phone: string | null; name: string | null };
  onClose: () => void;
  onSent: (chatId: string) => void;
  onOpenChat?: (chatId: string) => void;
  /** New chat only: the number to start with (e.g. a SalesIQ chat that no longer takes replies). */
  initialPhone?: string;
}) {
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [fromNumber, setFromNumber] = useState("");
  const [loadError, setLoadError] = useState("");
  const [phone, setPhone] = useState(initialPhone ?? "");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [picked, setPicked] = useState<string>("");
  const [values, setValues] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .get<{ templates: Template[]; number: string }>("/api/whatsapp/templates")
      .then((d) => {
        setTemplates(d.templates);
        setFromNumber(d.number);
        if (d.templates.length === 1) setPicked(d.templates[0]!.name);
      })
      .catch((err) => setLoadError(errorText(err)));
    first.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !sending && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sending]);

  // New chat: look the number up after a pause in typing (existing chats, suppression list).
  useEffect(() => {
    if (chat) return;
    setLookup(null);
    setLookupError("");
    setConfirming(false);
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) return;
    const t = setTimeout(() => {
      api
        .get<Lookup>(`/api/whatsapp/lookup?phone=${encodeURIComponent(phone)}`)
        .then(setLookup)
        .catch((err) => setLookupError(errorText(err)));
    }, 400);
    return () => clearTimeout(t);
  }, [phone, chat]);

  const template = templates?.find((t) => t.name === picked) ?? null;
  useEffect(() => {
    setValues(template ? template.variables.map(() => "") : []);
    setConfirming(false);
  }, [template]);

  const preview = useMemo(() => {
    if (!template) return "";
    return template.variables.reduce((txt, v, i) => txt.replaceAll(`{{${v}}}`, values[i]?.trim() || `[${v}]`), template.text);
  }, [template, values]);

  const target = chat ? chat.phone : lookup?.phone ?? null;
  const ready = Boolean(template && target && values.every((v) => v.trim()) && !(lookup?.suppressed ?? false));

  async function send() {
    if (!ready || !template) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setSending(true);
    setSendError("");
    try {
      const body = { template: template.name, values: values.map((v) => v.trim()) };
      const d = chat
        ? await api.post<ChatReply>(`/api/whatsapp/conversations/${encodeURIComponent(chat.id)}/template`, body)
        : await api.post<ChatReply>("/api/whatsapp/new-chat", { ...body, phone });
      onSent(d.conversation.id);
    } catch (err) {
      setSendError(errorText(err));
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={chat ? "Send a template" : "New chat"} className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-950/50 p-4 pt-[6vh]">
      <div className="w-full max-w-[920px] bg-surface shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-ink-100 bg-block px-6 py-4 text-on-block">
          <div>
            <p className="flex items-center gap-2 font-display text-[19px]">
              <IconTemplate size={18} /> {chat ? "Send a template" : "New chat"}
            </p>
            <p className="mt-0.5 text-[12.5px] opacity-85">
              An approved WhatsApp template from {fromNumber ? prettyPhone(fromNumber) : "the DoubleTick number"} — the only kind of message WhatsApp allows when the customer
              hasn&apos;t written in the last 24 hours.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={sending} className="p-1 opacity-80 hover:opacity-100" aria-label="Close">
            <IconClose size={20} />
          </button>
        </div>

        <div className="grid gap-0 md:grid-cols-[1fr_360px]">
          <div className="space-y-5 p-6">
            {/* 1. Number */}
            <section>
              <p className="section-label mb-2">1 · To</p>
              {chat ? (
                <p className="text-[15px] text-ink-950">
                  {chat.name ? `${chat.name} · ` : ""}
                  {prettyPhone(chat.phone)}
                </p>
              ) : (
                <>
                  <input
                    ref={first}
                    className="field-input text-[15px]"
                    inputMode="tel"
                    placeholder="Mobile number, e.g. 98765 43210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    aria-label="Mobile number"
                  />
                  <p className="mt-1 text-[11.5px] text-ink-500">Indian numbers can be typed without +91; others need their country code.</p>
                  {lookupError && <p className="mt-2 text-[12.5px] text-red-600">{lookupError}</p>}
                  {lookup?.suppressed && (
                    <p className="mt-2 flex items-start gap-2 bg-red-50 px-3 py-2 text-[12.5px] text-red-700">
                      <IconShield size={15} className="mt-0.5 shrink-0" /> This number is on the suppression list (no WhatsApp), so nothing can be sent to it.
                    </p>
                  )}
                  {lookup && lookup.chats.length > 0 && (
                    <div className="mt-2 border border-ink-100 bg-cream-100/60 p-2">
                      <p className="px-1 pb-1 text-[11.5px] text-ink-600">This number already has a chat:</p>
                      {lookup.chats.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenChat?.(c.id)}
                          className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-[13px] hover:bg-accent-100"
                        >
                          <span className="flex items-center gap-2">
                            <IconChat size={14} className="text-accent-500" />
                            {c.name || lookup.phone} · on {c.channel === "doubletick" ? "the DoubleTick number" : "the SalesIQ number"}
                          </span>
                          <span className="text-[11.5px] text-ink-500">{shortWhen(c.lastMessageAt)} · Open</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            {/* 2. Template */}
            <section>
              <p className="section-label mb-2">2 · Template</p>
              {loadError ? (
                <p className="text-[13px] text-red-600">{loadError}</p>
              ) : !templates ? (
                <div className="space-y-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-12 animate-pulse bg-ink-50" />
                  ))}
                </div>
              ) : templates.length === 0 ? (
                <p className="text-[13px] text-ink-600">No approved utility templates on the DoubleTick number yet.</p>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {templates.map((t) => (
                    <label
                      key={t.name}
                      className={`flex cursor-pointer items-start gap-3 border px-3 py-2.5 transition-colors ${
                        picked === t.name ? "border-accent-500 bg-accent-100/60" : "border-ink-100 hover:border-accent-500/60"
                      }`}
                    >
                      <input type="radio" name="template" className="mt-1 accent-[rgb(var(--c-accent-500))]" checked={picked === t.name} onChange={() => setPicked(t.name)} />
                      <span className="min-w-0">
                        <span className="block font-display text-[13.5px] text-ink-950">{pretty(t.name)}</span>
                        <span className="block truncate text-[12px] text-ink-500">
                          {t.variables.length ? `${t.variables.length} value${t.variables.length > 1 ? "s" : ""} to fill` : "No values to fill"} · {t.text.replace(/\s+/g, " ").slice(0, 80)}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </section>

            {/* 3. Values */}
            {template && template.variables.length > 0 && (
              <section>
                <p className="section-label mb-2">3 · Values</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {template.variables.map((v, i) => (
                    <label key={`${template.name}-${i}`} className="block">
                      <span className="field-label">{pretty(v)}</span>
                      <input
                        className="field-input"
                        value={values[i] ?? ""}
                        maxLength={300}
                        onChange={(e) => {
                          const next = [...values];
                          next[i] = e.target.value;
                          setValues(next);
                          setConfirming(false);
                        }}
                      />
                    </label>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Preview */}
          <div className="flex flex-col border-t border-ink-100 bg-cream-50 md:border-l md:border-t-0">
            <p className="section-label px-5 pt-5">Preview</p>
            <div className="wa-wall flex-1 px-5 py-4">
              {template ? (
                <div className="ml-auto max-w-[95%] bg-accent-100 px-3 py-2 text-[13.5px] leading-[1.45] text-ink-950 shadow-subtle">
                  <p className="whitespace-pre-wrap break-words">{preview}</p>
                  <p className="mt-1 text-right text-[10.5px] text-ink-500">now</p>
                </div>
              ) : (
                <p className="pt-8 text-center text-[12.5px] text-ink-500">Pick a template to see the message.</p>
              )}
            </div>
            <div className="space-y-2 border-t border-ink-100 p-5">
              {sendError && (
                <p className="flex items-start gap-1.5 text-[12.5px] text-red-600">
                  <IconAlert size={14} className="mt-0.5 shrink-0" /> {sendError}
                </p>
              )}
              <button
                type="button"
                onClick={() => void send()}
                disabled={!ready || sending}
                className={`btn btn-md w-full ${confirming ? "border border-terra-700 bg-terra-700 text-on-terra" : "btn-primary"}`}
              >
                <IconSend size={15} />
                {sending ? "Sending…" : confirming ? `Confirm: send to ${prettyPhone(target)}` : "Review and send"}
              </button>
              <p className="text-center text-[11px] text-ink-500">{confirming ? "Click again to send it now." : "Nothing is sent until you confirm."}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
