"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { API_URL } from "@/components/whatsapp/parts";

/**
 * One email's body exactly as it was sent — its own layout, fonts, colours, tables, signature and
 * pictures — inside a sealed frame:
 *  - sandbox without "allow-scripts": nothing in an email can ever run; forms can't submit, and the
 *    frame can't navigate this page. (allow-same-origin only lets this page measure the frame's height.)
 *  - a Content-Security-Policy inside it: no scripts, frames, plugins or connections; pictures and
 *    fonts only. Pictures embedded in the email (cid:) come from our own attachment route.
 *  - links open in a new tab, with no opener and no referrer.
 * The email's styles stay inside the frame, so they never touch the dashboard around it.
 */

export interface FrameAttachment {
  id: string;
  contentId: string | null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Tags that have no business in an email shown here (the sandbox and the policy block them anyway).
const STRIP_BLOCK = /<(script|iframe|frame|frameset|object|embed|applet|noscript|template)\b[\s\S]*?<\/\1\s*>/gi;
const STRIP_SINGLE = /<\/?(script|iframe|frame|frameset|object|embed|applet|base|form|portal)\b[^>]*>/gi;
const STRIP_META = /<meta\b[^>]*http-equiv\s*=\s*["']?(refresh|content-security-policy|set-cookie)[^>]*>/gi;
const STRIP_LINK = /<link\b(?![^>]*rel\s*=\s*["']?stylesheet)[^>]*>/gi;

const POLICY =
  "default-src 'none'; img-src 'self' https: http: data:; style-src 'unsafe-inline' https:; font-src https: data:; media-src 'self'; form-action 'none'; frame-src 'none'";

const BASE_STYLE = `
html,body{margin:0;padding:0;background:#ffffff;color:#1d1d1f}
body{padding:2px 2px 6px;font-family:-apple-system,"Segoe UI",Calibri,Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;overflow-wrap:anywhere;word-break:break-word}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap;font-family:inherit;margin:0}
a{color:#0b57d0}
blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #d8d2c4;color:#555}
`;

export function buildSrcDoc(body: string, bodyType: string, messageId: string, attachments: FrameAttachment[]): string {
  let html =
    bodyType === "text"
      ? `<pre>${escapeHtml(body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</pre>`
      : body.replace(STRIP_BLOCK, "").replace(STRIP_SINGLE, "").replace(STRIP_META, "").replace(STRIP_LINK, "");
  // Pictures embedded in the email (signatures, logos): cid:… → this email's attachment.
  const byCid = new Map(attachments.filter((a) => a.contentId).map((a) => [a.contentId!.toLowerCase(), a.id]));
  html = html.replace(/(["'(])cid:([^"')\s>]+)/gi, (whole, lead: string, cid: string) => {
    const att = byCid.get(decodeURIComponent(cid).toLowerCase());
    return att ? `${lead}${API_URL}/api/email/attachment?m=${encodeURIComponent(messageId)}&a=${encodeURIComponent(att)}` : whole;
  });
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
    `<meta name="referrer" content="no-referrer"><base target="_blank">` +
    `<style>${BASE_STYLE}</style></head><body>${html}</body></html>`
  );
}

export function EmailFrame({ body, bodyType, messageId, attachments }: { body: string; bodyType: string; messageId: string; attachments: FrameAttachment[] }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const srcDoc = useMemo(() => buildSrcDoc(body, bodyType, messageId, attachments), [body, bodyType, messageId, attachments]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const doc = frame.contentDocument;
      if (!doc?.body) return;
      const h = Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
      setHeight((old) => (Math.abs(old - h) > 2 ? Math.min(h + 4, 20_000) : old));
    };
    const onLoad = () => {
      const doc = frame.contentDocument;
      if (!doc) return;
      // Every link: a new tab, no opener, no referrer.
      for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      measure();
      observer?.disconnect();
      observer = new ResizeObserver(measure);
      observer.observe(doc.body);
      // Pictures that load later change the height.
      for (const img of Array.from(doc.images)) if (!img.complete) img.addEventListener("load", measure, { once: true });
    };
    frame.addEventListener("load", onLoad);
    // Already loaded before this ran (a fast srcdoc): set it up now.
    if (frame.contentDocument?.readyState === "complete" && frame.contentDocument.body?.childNodes.length) onLoad();
    return () => {
      frame.removeEventListener("load", onLoad);
      observer?.disconnect();
    };
  }, [srcDoc]);

  return (
    <iframe
      ref={ref}
      title="Email"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      className="block w-full border-0 bg-white"
      style={{ height }}
      loading="lazy"
    />
  );
}
