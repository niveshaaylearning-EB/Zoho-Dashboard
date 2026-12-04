"use client";

import { useOptimistic, useTransition } from "react";
import { Bookmark, BookmarkCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toggleSaveJob } from "@/app/actions/jobs";

export function SaveButton({ jobId, saved, withLabel }: { jobId: number; saved: boolean; withLabel?: boolean }) {
  const [optimistic, setOptimistic] = useOptimistic(saved);
  const [, start] = useTransition();
  return (
    <Button
      variant={withLabel ? "outline" : "ghost"}
      size={withLabel ? "default" : "icon-sm"}
      aria-label={optimistic ? "Unsave job" : "Save job"}
      aria-pressed={optimistic}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        start(async () => {
          setOptimistic(!optimistic);
          const res = await toggleSaveJob(jobId);
          if (!res.ok) toast.error(res.error);
        });
      }}
    >
      {optimistic ? <BookmarkCheck className="text-primary" /> : <Bookmark />}
      {withLabel && (optimistic ? "Saved" : "Save Job")}
    </Button>
  );
}
