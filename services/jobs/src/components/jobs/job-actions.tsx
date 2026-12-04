"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, Bot, CheckCircle2, ExternalLink, KanbanSquare, Loader2, MoreHorizontal, RefreshCcw, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { SaveButton } from "./save-button";
import { checkJobStillOpen, deleteJob, reanalyzeJob, saveJobNotes, setJobRejected } from "@/app/actions/jobs";
import { trackJob } from "@/app/actions/applications";

export function JobActions({
  jobId,
  applyUrl,
  saved,
  userStatus,
  tracked,
}: {
  jobId: number;
  applyUrl: string;
  saved: boolean;
  userStatus: string;
  tracked: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);

  const run = (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    start(async () => {
      try {
        await fn();
      } finally {
        setBusy(null);
        router.refresh();
      }
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button render={<a href={applyUrl} target="_blank" rel="noopener noreferrer" />}>
        <ExternalLink /> Apply Now
      </Button>
      <SaveButton jobId={jobId} saved={saved} withLabel />
      <Button
        variant="outline"
        disabled={pending || userStatus === "applied"}
        onClick={() =>
          run("applied", async () => {
            const res = await trackJob(jobId, "applied");
            if (res.ok) toast.success("Marked as applied and added to the tracker");
            else toast.error(res.error);
          })
        }
      >
        {busy === "applied" ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
        {userStatus === "applied" ? "Applied" : "Mark as Applied"}
      </Button>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          run("track", async () => {
            const res = await trackJob(jobId, "interested");
            if (!res.ok) toast.error(res.error);
            else toast.success(res.existed ? "Already in your tracker" : "Added to Application Tracker");
          })
        }
      >
        <KanbanSquare /> {tracked ? "In Tracker" : "Add to Tracker"}
      </Button>
      {userStatus === "rejected" ? (
        <Button variant="outline" disabled={pending} onClick={() => run("unreject", async () => void (await setJobRejected(jobId, false)))}>
          <RotateCcw /> Restore
        </Button>
      ) : (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            run("reject", async () => {
              await setJobRejected(jobId, true);
              toast("Job rejected — hidden from lists");
            })
          }
        >
          <Ban /> Reject Job
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="More actions" />}>
          {pending && busy && ["ai", "check", "delete"].includes(busy) ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            onClick={() =>
              run("ai", async () => {
                toast.info("Analysing with AI…");
                const res = await reanalyzeJob(jobId);
                if (res.ok) toast.success("AI analysis updated");
                else toast.error(res.error);
              })
            }
          >
            <Bot /> Re-analyse with AI
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              run("check", async () => {
                const res = await checkJobStillOpen(jobId);
                if (res.ok) toast(res.status === "closed" ? "Posting appears closed" : "Posting check done", { description: res.detail });
                else toast.error(res.error);
              })
            }
          >
            <RefreshCcw /> Check if still open
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              if (!confirm("Delete this job permanently? Applications linked to it are kept.")) return;
              run("delete", async () => {
                const res = await deleteJob(jobId);
                if (res.ok) {
                  toast("Job deleted");
                  router.push("/jobs");
                } else toast.error(res.error);
              });
            }}
          >
            <Trash2 /> Delete job
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function NotesEditor({ jobId, initial }: { jobId: number; initial: string }) {
  const [value, setValue] = useState(initial);
  const [pending, start] = useTransition();
  const dirty = value !== initial;
  return (
    <div className="space-y-2">
      <Textarea value={value} onChange={(e) => setValue(e.target.value)} rows={4} placeholder="Your notes on this role: contacts, referral, questions to ask…" />
      <Button
        size="sm"
        variant="outline"
        disabled={!dirty || pending}
        onClick={() =>
          start(async () => {
            const res = await saveJobNotes(jobId, value);
            if (res.ok) toast.success("Notes saved");
            else toast.error(res.error);
          })
        }
      >
        {pending && <Loader2 className="animate-spin" />} Save notes
      </Button>
    </div>
  );
}
