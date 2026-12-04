"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, ExternalLink, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { formSubmit } from "@/lib/form";
import { fmtDateTime, localInputToIso } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { APPLICATION_STAGES } from "@/lib/defaults-data";
import { deleteApplication, deleteInterview, saveApplication, saveInterview } from "@/app/actions/applications";
import { withBase } from "@/lib/base-path";

export type AppRow = {
  id: number;
  jobId: number | null;
  companyName: string;
  position: string;
  stage: string;
  appliedAt: string | null;
  source: string | null;
  jobUrl: string | null;
  salaryOffered: string | null;
  recruiterName: string | null;
  recruiterEmail: string | null;
  recruiterPhone: string | null;
  nextFollowUpAt: string | null;
  notes: string | null;
  resumeId: number | null;
  resumeVersion: string | null;
  sortOrder: number;
  score: number | null;
  interviews: { id: number; scheduledAt: string; round: string; mode: string | null; locationOrLink: string | null; interviewer: string | null; notes: string | null; outcome: string | null }[];
};

const toLocalInput = (iso: string | null, withTime = false) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${date}T${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
};

export function ApplicationDialog({
  app,
  open,
  onOpenChange,
  resumes,
  defaultStage = "interested",
}: {
  app: AppRow | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  resumes: { id: number; name: string }[];
  defaultStage?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const isNew = !app;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add application" : `${app.position} — ${app.companyName}`}</DialogTitle>
          <DialogDescription>
            {app?.jobId ? (
              <a href={withBase(`/jobs/${app.jobId}`)} className="inline-flex items-center gap-1 underline">
                View job & match analysis
              </a>
            ) : (
              "Track an application, recruiter contact and follow-ups."
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          key={app?.id ?? "new"}
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={formSubmit((fd) =>
            start(async () => {
              for (const k of ["appliedAt", "nextFollowUpAt"]) {
                const iso = localInputToIso(fd.get(k));
                fd.set(k, iso ?? "");
              }
              const res = await saveApplication(fd);
              if (res.ok) {
                toast.success("Application saved");
                onOpenChange(false);
                router.refresh();
              } else toast.error(res.error);
            }))}
        >
          {app && <input type="hidden" name="id" value={app.id} />}
          <F label="Company">
            <Input name="companyName" defaultValue={app?.companyName} required />
          </F>
          <F label="Position">
            <Input name="position" defaultValue={app?.position} required />
          </F>
          <F label="Current stage">
            <NativeSelect name="stage" defaultValue={app?.stage ?? defaultStage}>
              {APPLICATION_STAGES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </F>
          <F label="Applied date">
            <Input name="appliedAt" type="date" defaultValue={toLocalInput(app?.appliedAt ?? null)} />
          </F>
          <F label="Job source">
            <Input name="source" defaultValue={app?.source ?? ""} placeholder="e.g. LinkedIn, referral" />
          </F>
          <F label="Job URL">
            <Input name="jobUrl" type="url" defaultValue={app?.jobUrl ?? ""} />
          </F>
          <F label="Salary offered / discussed">
            <Input name="salaryOffered" defaultValue={app?.salaryOffered ?? ""} placeholder="e.g. ₹14 LPA fixed + 10% variable" />
          </F>
          <F label="Next follow-up">
            <Input name="nextFollowUpAt" type="date" defaultValue={toLocalInput(app?.nextFollowUpAt ?? null)} />
          </F>
          <F label="Recruiter name">
            <Input name="recruiterName" defaultValue={app?.recruiterName ?? ""} />
          </F>
          <F label="Recruiter email">
            <Input name="recruiterEmail" type="email" defaultValue={app?.recruiterEmail ?? ""} />
          </F>
          <F label="Recruiter phone">
            <Input name="recruiterPhone" type="tel" defaultValue={app?.recruiterPhone ?? ""} />
          </F>
          <F label="Resume submitted">
            <NativeSelect name="resumeId" defaultValue={app?.resumeId ? String(app.resumeId) : ""}>
              <option value="">—</option>
              {resumes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </NativeSelect>
            {app?.resumeVersion && <input type="hidden" name="resumeVersion" value={app.resumeVersion} />}
            {app?.resumeVersion && <p className="text-[11px] text-muted-foreground">Version: {app.resumeVersion}</p>}
          </F>
          <div className="sm:col-span-2">
            <F label="Notes">
              <Textarea name="notes" rows={3} defaultValue={app?.notes ?? ""} />
            </F>
          </div>
          <div className="flex items-center gap-2 sm:col-span-2">
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="animate-spin" />}
              {isNew ? "Add application" : "Save changes"}
            </Button>
            {app?.jobUrl && (
              <Button variant="ghost" render={<a href={app.jobUrl} target="_blank" rel="noopener noreferrer" />}>
                <ExternalLink /> Posting
              </Button>
            )}
            {app && (
              <Button
                type="button"
                variant="ghost"
                className="ml-auto text-destructive"
                onClick={() => {
                  if (!confirm("Delete this application and its interviews?")) return;
                  start(async () => {
                    const res = await deleteApplication(app.id);
                    if (res.ok) {
                      onOpenChange(false);
                      router.refresh();
                    } else toast.error(res.error);
                  });
                }}
              >
                <Trash2 /> Delete
              </Button>
            )}
          </div>
        </form>

        {app && (
          <div className="mt-2 space-y-2 border-t pt-3">
            <h3 className="text-sm font-medium">Interviews</h3>
            {app.interviews.length ? (
              <ul className="divide-y rounded-md border text-sm">
                {app.interviews.map((i) => (
                  <li key={i.id} className="flex items-start gap-2 p-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">
                        {i.round} · {fmtDateTime(i.scheduledAt)}
                      </div>
                      <div className="text-xs text-muted-foreground">{[i.mode, i.locationOrLink, i.interviewer, i.outcome && i.outcome !== "pending" ? `Outcome: ${i.outcome}` : null].filter(Boolean).join(" · ")}</div>
                      {i.notes && <div className="text-xs">{i.notes}</div>}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Delete interview"
                      onClick={() =>
                        start(async () => {
                          await deleteInterview(i.id);
                          router.refresh();
                        })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No interviews scheduled.</p>
            )}
            <form
              className="grid gap-2 sm:grid-cols-3"
              onSubmit={formSubmit((fd, form) =>
                start(async () => {
                  const iso = localInputToIso(fd.get("scheduledAt"));
                  if (!iso) return void toast.error("Enter the interview date and time.");
                  fd.set("scheduledAt", iso);
                  const res = await saveInterview(fd);
                  if (res.ok) {
                    toast.success("Interview scheduled — you'll get a reminder beforehand");
                    form.reset();
                    router.refresh();
                  } else toast.error(res.error);
                }))}
            >
              <input type="hidden" name="applicationId" value={app.id} />
              <Input name="scheduledAt" type="datetime-local" required aria-label="Date and time" />
              <NativeSelect name="round" defaultValue="HR Screening" aria-label="Round">
                <option>HR Screening</option>
                <option>First Interview</option>
                <option>Technical/Managerial Interview</option>
                <option>Final Interview</option>
                <option>Other</option>
              </NativeSelect>
              <NativeSelect name="mode" defaultValue="video" aria-label="Mode">
                <option value="video">Video</option>
                <option value="phone">Phone</option>
                <option value="in-person">In person</option>
              </NativeSelect>
              <Input name="locationOrLink" placeholder="Meeting link or address" className="sm:col-span-2" />
              <Input name="interviewer" placeholder="Interviewer" />
              <Button type="submit" variant="outline" size="sm" className="sm:col-span-3 sm:justify-self-start" disabled={pending}>
                <CalendarPlus /> Add interview
              </Button>
            </form>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
