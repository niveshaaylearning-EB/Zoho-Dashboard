"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formSubmit } from "@/lib/form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { importJobFromUrl } from "@/app/actions/jobs";

export function ImportJobDialog({ triggerLabel = "Import from URL" }: { triggerLabel?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [needsPaste, setNeedsPaste] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setNeedsPaste(null);
      }}
    >
      <DialogTrigger render={<Button />}>
        <Link2 /> {triggerLabel}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import a job posting</DialogTitle>
          <DialogDescription>
            Paste the link from LinkedIn, Naukri, Indeed, a company careers page or any other site. Pages that publish structured job data are read automatically; otherwise paste the description.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={formSubmit((fd) =>
            start(async () => {
              const res = await importJobFromUrl(fd);
              if (res.ok) {
                toast.success(res.message);
                setOpen(false);
                setNeedsPaste(null);
                if (res.jobId) router.push(`/jobs/${res.jobId}`);
                else router.refresh();
              } else if ("needsPaste" in res) {
                setNeedsPaste(res.error);
              } else toast.error(res.error);
            }))}
        >
          <div className="space-y-1.5">
            <Label htmlFor="imp-url">Job posting URL</Label>
            <Input id="imp-url" name="url" type="url" required placeholder="https://…" />
          </div>
          {needsPaste && (
            <>
              <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{needsPaste}</p>
              <div className="space-y-1.5">
                <Label htmlFor="imp-text">Job description</Label>
                <Textarea id="imp-text" name="text" required rows={8} placeholder="Copy the full job description from the page and paste it here." />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Input name="title" placeholder="Job title (optional)" />
                <Input name="company" placeholder="Company (optional with AI)" />
                <Input name="location" placeholder="Location (optional)" />
                <Input name="salary" placeholder="Salary as shown (optional)" />
              </div>
            </>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="animate-spin" />}
              {needsPaste ? "Import with pasted text" : "Import"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
