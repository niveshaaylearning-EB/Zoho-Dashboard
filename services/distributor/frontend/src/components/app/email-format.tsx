"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { blobUrl } from "@/lib/api";

export type EmailSignature = {
  text: string; mobile: string; logo_name: string | null; custom_logo: boolean; sender_name: string; as_sent: string;
};

/** The signature as it is sent (same rules as the server): name and mobile filled in; without a mobile
 * number its lines are left out, with one but no {{mobile}} in the text it goes on a line at the end. */
export function signatureAsSent(text: string, mobile: string, senderName: string): string {
  const m = mobile.trim().replace(/\s+/g, " ");
  let t = text;
  if (m && !t.replace(/ /g, "").includes("{{mobile}}")) t += "\n| {{mobile}} |";
  if (!m) t = t.split("\n").filter((l) => !/\{\{\s*mobile\s*\}\}/.test(l)).join("\n");
  return t.replace(/\{\{\s*sender_name\s*\}\}/g, senderName).replace(/\{\{\s*mobile\s*\}\}/g, m);
}

const BULLET = /^\s*[-•]\s+/;
const URL_RE = /((?:https?:\/\/|www\.)[\w.-]+\.[a-z]{2,}(?:\/[^\s]*)?)/g;

/** One line as the email shows it: **bold** and web addresses as links (plain React, nothing run as HTML). */
function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  text.split(/(\*\*.+?\*\*)/g).forEach((part, i) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    const pieces = (bold ? bold[1] : part).split(URL_RE).map((p, j) =>
      j % 2 ? <a key={j} className="text-primary underline" href={p.startsWith("http") ? p : `https://${p}`} target="_blank" rel="noreferrer">{p}</a> : p);
    out.push(bold ? <b key={i}>{pieces}</b> : <Fragment key={i}>{pieces}</Fragment>);
  });
  return <>{out}</>;
}

/** The message as the distributor sees it: paragraphs, "- " bullet lists, **bold**; {{logo}} = the logo. */
export function FormattedText({ text, logoUrl }: { text: string; logoUrl?: string | null }) {
  const blocks = text.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  return (
    <div className="text-sm leading-relaxed">
      {blocks.map((block, i) => {
        const lines = block.split("\n");
        if (logoUrl !== undefined && block.trim() === "{{logo}}")
          // eslint-disable-next-line @next/next/no-img-element
          return logoUrl ? <img key={i} src={logoUrl} alt="Logo" className="mb-3 block h-auto w-[180px]" /> : <p key={i} className="mb-3 text-muted-foreground">[logo]</p>;
        if (lines.every((l) => BULLET.test(l)))
          return <ul key={i} className="mb-3 list-disc space-y-1 pl-6">{lines.map((l, j) => <li key={j}><Inline text={l.replace(BULLET, "")} /></li>)}</ul>;
        return <p key={i} className="mb-3">{lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}<Inline text={l} /></Fragment>)}</p>;
      })}
    </div>
  );
}

/** The signature logo (uploaded, else the built-in one); `version` reloads it after a change. */
export function useSignatureLogo(version: number) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    blobUrl(`/comm/email-signature/logo?v=${version}`).then((u) => {
      made = u;
      if (live) setUrl(u);
      else URL.revokeObjectURL(u);
    }).catch(() => {});
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [version]);
  return url;
}

export const FORMAT_HINT = "Formatting: **bold**, and lines starting with \"- \" become bullet points.";
