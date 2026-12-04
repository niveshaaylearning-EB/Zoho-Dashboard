"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Download, FileUp, Loader2, Pencil, Sparkles, Star, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { formSubmit } from "@/lib/form";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { RESUME_TRACKS } from "@/lib/defaults-data";
import { cn } from "@/lib/utils";
import { deleteDocument, deleteResume, runResumeReview, updateDocument, updateResumeMeta, uploadResume } from "@/app/actions/resumes";
import { withBase } from "@/lib/base-path";

type Review = {
  summary?: string;
  strengths?: string[];
  relevant_experience?: string[];
  weaknesses?: string[];
  improvements?: string[];
  ats_issues?: string[];
  best_fit_tracks?: string[];
  model?: string;
  at?: string;
};

export type ResumeItem = {
  id: number;
  name: string;
  track: string;
  fileName: string | null;
  isDefault: boolean;
  createdAt: string;
  textLength: number;
  hasFile: boolean;
  analysis: Review | null;
};

export type DocItem = {
  id: number;
  kind: string;
  title: string;
  content: string;
  createdAt: string;
  jobId: number | null;
  model: string | null;
};

export function ResumeStudio({ resumes, docs, aiReady }: { resumes: ResumeItem[]; docs: DocItem[]; aiReady: boolean }) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <UploadCard />
        <TrackCoverage resumes={resumes} />
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Your resumes ({resumes.length})</h2>
        {resumes.length ? (
          <div className="grid gap-4 xl:grid-cols-2">
            {resumes.map((r) => (
              <ResumeCard key={r.id} r={r} aiReady={aiReady} />
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">Upload your first resume to enable tailoring, comparisons and AI review.</p>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">Generated documents ({docs.length})</h2>
          <p className="text-xs text-muted-foreground">
            Tailored resumes and cover letters are generated from a job&apos;s page. Always review before sending — the AI is instructed to use only facts from your resume and profile.
          </p>
        </div>
        {docs.length ? (
          <ul className="divide-y rounded-lg border">
            {docs.map((d) => (
              <DocRow key={d.id} d={d} />
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
            No documents yet. Open a job in <Link href="/recommended" className="underline">Recommended Jobs</Link> and choose “Generate Tailored Resume” or “Generate Cover Letter”.
          </p>
        )}
      </section>
    </div>
  );
}

function UploadCard() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">Upload a resume</CardTitle>
        <CardDescription className="text-xs">PDF or DOCX, up to 5 MB. Text-based PDFs only — scanned images can&apos;t be read.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-3 sm:grid-cols-[1fr_1fr_200px_auto] sm:items-end"
          onSubmit={formSubmit((fd, form) =>
            start(async () => {
              const res = await uploadResume(fd);
              if (res.ok) {
                toast.success("Resume uploaded");
                form.reset();
                router.refresh();
              } else toast.error(res.error);
            }))}
        >
          <div className="space-y-1">
            <Label htmlFor="resume-file" className="text-xs text-muted-foreground">
              File
            </Label>
            <Input id="resume-file" name="file" type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required />
          </div>
          <div className="space-y-1">
            <Label htmlFor="resume-name" className="text-xs text-muted-foreground">
              Name (optional)
            </Label>
            <Input id="resume-name" name="name" placeholder="e.g. Wealth – Dec 2026" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="resume-track" className="text-xs text-muted-foreground">
              Track
            </Label>
            <NativeSelect id="resume-track" name="track" defaultValue="general">
              {RESUME_TRACKS.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <FileUp />} Upload
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function TrackCoverage({ resumes }: { resumes: ResumeItem[] }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">Resume tracks</CardTitle>
        <CardDescription className="text-xs">Each job is matched to a track; keeping one resume per track makes tailoring faster.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-1 text-xs">
          {RESUME_TRACKS.map((t) => {
            const n = resumes.filter((r) => r.track === t.key).length;
            return (
              <li key={t.key} className="flex items-center justify-between">
                <span>{t.label}</span>
                <span className={cn("tabular", n ? "text-foreground" : "text-muted-foreground")}>{n ? `${n} resume${n > 1 ? "s" : ""}` : "none"}</span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function ResumeCard({ r, aiReady }: { r: ResumeItem; aiReady: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(r.name);
  const [reviewing, setReviewing] = useState(false);
  const a = r.analysis;

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success?: string) =>
    start(async () => {
      const res = await fn();
      if (res.ok) {
        if (success) toast.success(success);
        router.refresh();
      } else toast.error(res.error ?? "Something went wrong");
    });

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {renaming ? (
              <form
                className="flex items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  setRenaming(false);
                  if (name.trim() && name !== r.name) run(() => updateResumeMeta(r.id, { name: name.trim() }));
                }}
              >
                <Input value={name} onChange={(e) => setName(e.target.value)} className="h-7" autoFocus aria-label="Resume name" />
                <Button type="submit" size="icon-xs" variant="ghost" aria-label="Save name">
                  <Check />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Cancel"
                  onClick={() => {
                    setName(r.name);
                    setRenaming(false);
                  }}
                >
                  <X />
                </Button>
              </form>
            ) : (
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <span className="truncate">{r.name}</span>
                {r.isDefault && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Default resume" />}
                <Button size="icon-xs" variant="ghost" aria-label="Rename" onClick={() => setRenaming(true)}>
                  <Pencil />
                </Button>
              </CardTitle>
            )}
            <CardDescription className="text-xs">
              {r.fileName ?? "—"} · uploaded {fmtDate(r.createdAt)} · {r.textLength.toLocaleString("en-IN")} characters read
            </CardDescription>
          </div>
          <NativeSelect value={r.track} onChange={(e) => run(() => updateResumeMeta(r.id, { track: e.target.value }), "Track updated")} className="h-7 w-44 text-xs" aria-label="Resume track">
            {RESUME_TRACKS.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !aiReady}
            onClick={() => {
              setReviewing(true);
              toast.info("Reviewing resume… (about a minute)");
              start(async () => {
                const res = await runResumeReview(r.id);
                setReviewing(false);
                if (res.ok) {
                  toast.success("Review ready");
                  router.refresh();
                } else toast.error(res.error);
              });
            }}
          >
            {reviewing ? <Loader2 className="animate-spin" /> : <Sparkles />} {a ? "Re-run AI review" : "AI review"}
          </Button>
          {!r.isDefault && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => updateResumeMeta(r.id, { isDefault: true }), "Set as default")}>
              <Star /> Make default
            </Button>
          )}
          {r.hasFile && (
            <Button size="sm" variant="ghost" render={<a href={withBase(`/api/resumes/${r.id}/file`)} />}>
              <Download /> Original
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-destructive"
            disabled={pending}
            onClick={() => {
              if (confirm(`Delete “${r.name}”? Generated documents are kept.`)) run(() => deleteResume(r.id), "Resume deleted");
            }}
          >
            <Trash2 /> Delete
          </Button>
        </div>
        {!aiReady && <p className="text-[11px] text-muted-foreground">AI review needs ANTHROPIC_API_KEY on the server.</p>}

        {a && (
          <div className="space-y-2 rounded-md border bg-muted/20 p-3 text-xs">
            {a.summary && <p>{a.summary}</p>}
            <ReviewList title="Strengths" items={a.strengths} />
            <ReviewList title="Most relevant experience" items={a.relevant_experience} />
            <ReviewList title="Weaknesses" items={a.weaknesses} />
            <ReviewList title="Suggested improvements" items={a.improvements} />
            <ReviewList title="ATS issues" items={a.ats_issues} />
            {a.best_fit_tracks?.length ? (
              <div>
                <span className="font-medium">Best-fit tracks: </span>
                {a.best_fit_tracks.join(", ")}
              </div>
            ) : null}
            <p className="text-[11px] text-muted-foreground">
              AI review{a.model ? ` by ${a.model}` : ""}
              {a.at ? ` · ${fmtDateTime(a.at)}` : ""}. Suggestions only — keep every claim factual.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ReviewList({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return (
    <div>
      <div className="font-medium">{title}</div>
      <ul className="ml-4 list-disc space-y-0.5">
        {items.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
    </div>
  );
}

function DocRow({ d }: { d: DocItem }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.content);
  const [pending, start] = useTransition();
  const fmt = d.kind === "cover_letter" ? "txt" : "md";
  return (
    <li className="p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => setOpen((o) => !o)}>
          {d.title}
        </button>
        <span className="text-xs text-muted-foreground">{fmtDateTime(d.createdAt)}</span>
        {d.jobId && (
          <Link href={`/jobs/${d.jobId}`} className="text-xs text-muted-foreground underline hover:text-foreground">
            Job
          </Link>
        )}
        <a href={withBase(`/api/documents/${d.id}?format=docx`)} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <Download className="size-3" /> DOCX
        </a>
        <a href={withBase(`/api/documents/${d.id}?format=${fmt}`)} className="text-xs text-muted-foreground hover:text-foreground">
          {fmt.toUpperCase()}
        </a>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Edit document"
          onClick={() => {
            setOpen(true);
            setEditing((e) => !e);
          }}
        >
          <Pencil />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Delete document"
          disabled={pending}
          onClick={() => {
            if (!confirm("Delete this document?")) return;
            start(async () => {
              const res = await deleteDocument(d.id);
              if (res.ok) router.refresh();
              else toast.error(res.error);
            });
          }}
        >
          <Trash2 />
        </Button>
      </div>
      {open &&
        (editing ? (
          <div className="mt-2 space-y-2">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={18} className="font-mono text-xs" />
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const res = await updateDocument(d.id, text);
                    if (res.ok) {
                      toast.success("Saved");
                      setEditing(false);
                      router.refresh();
                    } else toast.error(res.error);
                  })
                }
              >
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setText(d.content);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <pre className="mt-2 max-h-[480px] overflow-auto rounded bg-muted p-3 font-sans text-xs whitespace-pre-wrap">{d.content}</pre>
        ))}
    </li>
  );
}
