"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, FileSearch, FileText, Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { compareResume, generateDocument } from "@/app/actions/resumes";
import { withBase } from "@/lib/base-path";

type Doc = { id: number; kind: string; title: string; createdAt: string; content: string };
type ResumeOpt = { id: number; name: string; track: string };

export function DocumentsPanel({
  jobId,
  resumes,
  recommendedTrack,
  docs,
  aiReady,
}: {
  jobId: number;
  resumes: ResumeOpt[];
  recommendedTrack: string | null;
  docs: Doc[];
  aiReady: boolean;
}) {
  const router = useRouter();
  const preferred = resumes.find((r) => r.track === recommendedTrack) ?? resumes[0];
  const [resumeId, setResumeId] = useState<string>(preferred ? String(preferred.id) : "");
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [compare, setCompare] = useState<Awaited<ReturnType<typeof compareResume>> | null>(null);

  const generate = (kind: "tailored_resume" | "cover_letter") => {
    setBusy(kind);
    start(async () => {
      const fd = new FormData();
      fd.set("kind", kind);
      fd.set("jobId", String(jobId));
      if (resumeId) fd.set("resumeId", resumeId);
      toast.info(kind === "tailored_resume" ? "Writing tailored resume… (can take a minute)" : "Writing cover letter…");
      const res = await generateDocument(fd);
      setBusy(null);
      if (res.ok) {
        toast.success("Document generated");
        setOpen(res.documentId);
        router.refresh();
      } else toast.error(res.error);
    });
  };

  return (
    <div className="space-y-3">
      {resumes.length ? (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="doc-resume">
            Base resume{recommendedTrack ? ` (recommended track: ${recommendedTrack.replace(/_/g, " ")})` : ""}
          </label>
          <NativeSelect id="doc-resume" value={resumeId} onChange={(e) => setResumeId(e.target.value)}>
            {resumes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.track.replace(/_/g, " ")}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Upload a resume in <a className="underline" href={withBase("/resumes")}>Resume Studio</a> to tailor it for this job. A cover letter can still be written from your profile.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending || !aiReady || !resumes.length} onClick={() => generate("tailored_resume")}>
          {busy === "tailored_resume" ? <Loader2 className="animate-spin" /> : <FileText />} Generate Tailored Resume
        </Button>
        <Button size="sm" variant="outline" disabled={pending || !aiReady} onClick={() => generate("cover_letter")}>
          {busy === "cover_letter" ? <Loader2 className="animate-spin" /> : <Mail />} Generate Cover Letter
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || !resumeId}
          onClick={() => {
            setBusy("compare");
            start(async () => {
              const res = await compareResume(Number(resumeId), jobId);
              setBusy(null);
              if (!res.ok) toast.error(res.error);
              setCompare(res);
            });
          }}
        >
          {busy === "compare" ? <Loader2 className="animate-spin" /> : <FileSearch />} Compare resume
        </Button>
      </div>
      {!aiReady && <p className="text-xs text-muted-foreground">AI generation needs ANTHROPIC_API_KEY on the server. Keyword comparison works without it.</p>}

      {compare?.ok && (
        <div className="space-y-2 rounded-md border p-3 text-xs">
          <div className="font-medium">
            Keyword coverage: {compare.gap.coverage != null ? `${compare.gap.coverage}%` : "n/a"} ({compare.gap.matched.length} matched, {compare.gap.missing.length} missing)
          </div>
          {compare.gap.missing.length > 0 && <div>Missing skill areas: {compare.gap.missing.join(", ")}</div>}
          {compare.ai && (
            <>
              <p className="text-muted-foreground">{compare.ai.fit_summary}</p>
              {compare.ai.truthful_additions.length > 0 && (
                <div>
                  <div className="font-medium">Keywords you can add truthfully</div>
                  <ul className="ml-4 list-disc">{compare.ai.truthful_additions.map((s) => <li key={s}>{s}</li>)}</ul>
                </div>
              )}
              {compare.ai.genuine_gaps.length > 0 && (
                <div>
                  <div className="font-medium">Genuine gaps (don&apos;t claim these)</div>
                  <ul className="ml-4 list-disc">{compare.ai.genuine_gaps.map((s) => <li key={s}>{s}</li>)}</ul>
                </div>
              )}
              {compare.ai.suggestions.length > 0 && (
                <div>
                  <div className="font-medium">Suggestions</div>
                  <ul className="ml-4 list-disc">{compare.ai.suggestions.map((s) => <li key={s}>{s}</li>)}</ul>
                </div>
              )}
            </>
          )}
          {compare.note && <p className="text-muted-foreground">{compare.note}</p>}
        </div>
      )}

      {docs.length > 0 && (
        <ul className="divide-y rounded-md border">
          {docs.map((d) => (
            <li key={d.id} className="p-2.5 text-xs">
              <div className="flex items-center gap-2">
                <button className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => setOpen(open === d.id ? null : d.id)}>
                  {d.kind === "tailored_resume" ? "Tailored resume" : "Cover letter"} · {fmtDateTime(d.createdAt)}
                </button>
                <a href={withBase(`/api/documents/${d.id}?format=docx`)} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                  <Download className="size-3" /> DOCX
                </a>
                <a href={withBase(`/api/documents/${d.id}?format=${d.kind === "cover_letter" ? "txt" : "md"}`)} className="text-muted-foreground hover:text-foreground">
                  {d.kind === "cover_letter" ? "TXT" : "MD"}
                </a>
              </div>
              {open === d.id && <pre className="mt-2 max-h-96 overflow-auto rounded bg-muted p-3 font-sans text-xs whitespace-pre-wrap">{d.content}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
